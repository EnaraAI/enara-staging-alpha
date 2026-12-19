import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RolePlaySceneCard, type SceneCardData } from './RolePlaySceneCard';
import { ALL_PARTS, newerBoard, SmartScreen } from './SmartScreen';
import { markLiveCall, PREPARING_START, preparingAfterLine, preparingAfterSpeech, preparingAfterTurn, type PreparingState } from '../../services/liveCallUi';
import { EnaraMark } from '../brand/EnaraLogo';
import { X, Loader2, AlertCircle, RefreshCw, Mic, MicOff, Volume2, VolumeX, Captions, CaptionsOff, Clock } from 'lucide-react';
import { createClient, AnamEvent } from '@anam-ai/js-sdk';
import { Assessment } from '../../types';
import {
  avatarFetch,
  lmsNewTabTarget,
  fetchMyTutorFace,
  setMyTutorFace,
  type TutorFace,
  type TutorFaceChoice,
} from '../../services/apiService';
import { toast } from '../../services/toastService';
import { FaceGallery } from './FaceGallery';
import { AvatarVoice, SentenceSplitter, TranscriptionUnavailableError, languageOfText, type VoiceLanguage } from '../../services/avatarVoice';
import { UtteranceRecorder, base64 } from '../../services/utteranceRecorder';
import { markRelayDown, relayBase } from '../../services/relay';
import { notCaughtLine } from '../../services/voiceText';
import { SpeechChunkCleaner, stripMarkdownForSpeech } from '../../services/speechText';
import { cueAtSeconds, cueTag, isExpressiveCue } from '../../services/expressiveCues';
import { WebAudioSink } from '../../services/webAudioSink';
import type { AvatarRoomHandle, AvatarRoomInfo } from '../../services/avatarRoom';
import { classifyMicError, isInFrame, micMessage } from '../../services/micCheck';
import { MicProblemNotice, useMicGate, type MicProblem } from '../MicCheck';
import { OpenInNewTab } from '../OpenInNewTab';
import { MicOffNotice } from './MicOffNotice';
import { LiveUsageLine, NO_CALLS_LEFT, clock, noCallsLeft, useLiveUsage } from './LiveUsage';
import { fetchMyLiveUsage, type LiveUsage } from '../../services/apiService';
import { myAccessibility, useA11y } from '../../services/accessibility';
import { SymbolBoard } from '../AccessibilityStudent';

interface LiveAvatarModalProps {
  isOpen: boolean;
  onClose: () => void;
  lessonTitle?: string;
  subject?: string;
  initialAvatarId?: string;
  isStudent?: boolean;
  courseId?: string;
  lessonId?: string;
  assessments?: Assessment[];
  /** LMS Phase 8: the page "Open in a new tab" lands on (default: My learning for students). */
  newTabPage?: string;
}

// 'voice': the video avatar couldn't connect, so the tutor talks without a face.
type AvatarProvider = 'anam' | 'tavus' | 'voice';

type AvatarSessionResponse = {
  session_id: string;
  // 'video' (older servers: 'anam') is the lip-synced face.
  provider: AvatarProvider | 'video';
  session_token?: string;
  conversation_url?: string;
  fallback_reason?: string | null;
  // 'server' (older servers: 'elevenlabs'): ENARA listens and speaks, the video is only the face.
  speech?: 'server' | 'avatar' | 'anam' | 'elevenlabs';
  // avatarSpeaking: record each finished sentence as a short clip for pronunciation feedback (adults only; the server decides).
  pronunciation?: boolean;
  // Live call controls whose switch is on (absent: none).
  features?: LiveCallFeatures;
  // liveExpressive: this call's face takes cues; a drawing's panel pulses when it opens, on the side the face is turned to.
  expressive?: { panel?: 'left' | 'right' };
  // avatarLiveTutor: the call's avatar room (LiveKit address and a subscribe-only viewer token). ENARA listens and speaks; the
  // room shows the teacher and carries its voice once it arrives (until then, and whenever it is away, ENARA's voice plays here).
  avatar_room?: AvatarRoomInfo;
};

// The server's live call switches (ENARA_ENGINE_V2 liveMute, ...): off means the call looks as before.
// smartScreen: the board next to the tutor (in place of the Visual Aid panel), changing with each sentence.
// joinSpeech (liveJoinSpeech): a sentence said in two breaths reaches the tutor as one turn.
type LiveCallFeatures = { mute?: boolean; captions?: boolean; timeUsed?: boolean; smartScreen?: boolean; joinSpeech?: boolean };

// liveTimeUsed: the warning shows this long before the call's maximum length.
const CALL_END_WARNING_SECONDS = 120;

// liveCaptions: one caption line (the tutor's spoken words, or what was heard from the learner). An open
// line still grows: the tutor's current turn, or the learner's words while they are talking.
type CaptionLine = { id: number; who: 'tutor' | 'learner'; text: string; open: boolean };
// ourListen without ElevenLabs: shown while ENARA's own listening is still coming up (a cold start takes about half a minute).
const LISTEN_WAITING = 'جاري التجهيز… Getting ready to listen';
const CAPTION_LINES = 4;
const CAPTION_CHARS = 220;
const CAPTIONS_KEY = 'enara.liveCaptions';
const readCaptionsChoice = (): boolean => {
  try {
    return localStorage.getItem(CAPTIONS_KEY) === 'on';
  } catch {
    return false;
  }
};

const MIC_PERMISSION_DENIED_REASON = 'CONNECTION_CLOSED_CODE_MICROPHONE_PERMISSION_DENIED';

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Shown in the visual panel while a requested drawing is being made.
const DRAWING_PLACEHOLDER =
  '<div style="font-family:system-ui,sans-serif;color:#475569;display:flex;align-items:center;justify-content:center;height:90vh;font-size:15px">Drawing a visual for you… / جاري الرسم…</div>';

export const LiveAvatarModal: React.FC<LiveAvatarModalProps> = ({
  isOpen,
  onClose,
  lessonTitle = 'Business English',
  subject = 'Academic',
  courseId,
  lessonId,
  isStudent = false,
  newTabPage,
}) => {
  const [provider, setProvider] = useState<AvatarProvider | null>(null);
  const [tavusUrl, setTavusUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [artifactHtml, setArtifactHtml] = useState<string | null>(null);
  // smartScreen: how many parts of the board's drawing the tutor has revealed, and the sentences still waiting to start that reveal
  // the next one (the server marks them board: 'next'; each takes effect as its sentence starts).
  const [boardRevealed, setBoardRevealed] = useState(0);
  const pendingRevealsRef = useRef<string[]>([]);
  // smartScreen (7 Dec 2026: the real tutor wrote no board tags, so the board stayed empty and then jumped to the end): this reply's
  // board, whether its tutor tags, and how many of its sentences have started. Untagged, the board counts up one part per new sentence
  // (the reply's first sentence, the "I'll draw it" one, excepted).
  const replyBoardRef = useRef<{ on: boolean; base: number; tagged: boolean; started: number }>({ on: false, base: 0, tagged: false, started: 0 });
  // liveRolePlay: the scene card ({ scene } from /query-stream; null outside a scene).
  const [scene, setScene] = useState<SceneCardData | null>(null);
  const [status, setStatus] = useState('');
  // Anam's STT/voice language is fixed for the whole session and there's no
  // auto-detect from a cold start, so we ask up front instead of requiring
  // the student to say "speak Arabic" in English first.
  // 'auto': the server picks the opening language (the student's last call's).
  const [languageChoice, setLanguageChoice] = useState<'english' | 'arabic' | 'auto' | null>(null);
  // Mic / new tab: a short mic probe on "Start call", before any voice or
  // avatar SDK starts; its error (and any later one) picks the message, and
  // "blocked by the LMS frame" offers "Open in a new tab".
  const mic = useMicGate('avatar', { showOnLoad: true });
  const micRef = useRef(mic);
  micRef.current = mic;
  // No microphone (owner, 7 Dec 2026): a missing or refused microphone no longer stops the call. The call starts anyway (face,
  // voice, board), nothing listens, the learner types in the board's answer box, and a small notice offers to try the mic again.
  // null: the microphone works (or the call has not started).
  const [noMic, setNoMicState] = useState<MicProblem | null>(null);
  const noMicRef = useRef<MicProblem | null>(null);
  const setNoMic = useCallback((p: MicProblem | null) => {
    noMicRef.current = p;
    setNoMicState(p);
  }, []);
  const [micRetrying, setMicRetrying] = useState(false);
  // A microphone error during the call (the voice's own, or the video tutor's): the call goes on with typed answers.
  const micFailed = useCallback((p: MicProblem) => {
    micRef.current.fail(p);
    setNoMic(p);
    voiceRef.current?.setMicMuted(true);
  }, [setNoMic]);
  const newTabTarget = useCallback(() => lmsNewTabTarget({ page: newTabPage ?? (isStudent ? 'courses' : null) }), [isStudent, newTabPage]);

  const sessionIdRef = useRef<string | null>(null);
  const anamClientRef = useRef<any>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const closingRef = useRef(false);
  const fallbackStartedRef = useRef(false);
  const startVoiceOnlyRef = useRef<() => Promise<void>>(async () => {});
  // "Try again" waits a few seconds between attempts (the server limits call starts).
  const [retryWaitUntil, setRetryWaitUntil] = useState(0);
  const [, setRetryTick] = useState(0);
  const answeringRef = useRef(false);
  const lastUserMessageRef = useRef<string>('');
  const anamLanguageRef = useRef<'english' | 'arabic'>('english');
  const lastHeardLanguageRef = useRef<'english' | 'arabic' | null>(null);
  const notCaughtAtRef = useRef(0);
  const switchingLanguageRef = useRef(false);
  // Always points at the latest switchAnamLanguage closure so
  // streamEnaraAnswerToAnam (defined earlier) can call it without being
  // re-created every time switchAnamLanguage's own deps change.
  const switchAnamLanguageRef = useRef<(target: string) => Promise<void>>(async () => {});
  // Restarts the call after a dropped connection; set once `start` exists.
  const restartRef = useRef<() => Promise<void>>(async () => {});
  // Once per call: restart it so the server hands back the video tutor's own
  // voice and listening (it has marked ENARA's voice as refused).
  const voiceSwitchedRef = useRef(false);
  const switchToAvatarVoice = useCallback(() => {
    if (voiceSwitchedRef.current || closingRef.current) return;
    voiceSwitchedRef.current = true;
    setStatus('Switching voice…');
    void restartRef.current();
  }, []);
  const reconnectsRef = useRef<number[]>([]);
  const speechModeRef = useRef<'anam' | 'elevenlabs'>('anam');
  const voiceRef = useRef<AvatarVoice | null>(null);
  // avatarSpeaking: the last seconds of the microphone, and when the current sentence started (first live text).
  const clipRecorderRef = useRef<UtteranceRecorder | null>(null);
  const hearingSinceRef = useRef<number | null>(null);
  const voiceHistoryRef = useRef<{ role: 'user' | 'assistant'; content: string }[]>([]);
  const voiceTurnRef = useRef(0);
  const [myTutor, setMyTutor] = useState<{ current: TutorFace | null; chosen: boolean; options: TutorFaceChoice[] } | null>(null);
  const [tutorPickerOpen, setTutorPickerOpen] = useState(false);
  const [tutorSaving, setTutorSaving] = useState<string | null>(null);
  const anamReadyRef = useRef(false);
  const [features, setFeatures] = useState<LiveCallFeatures>({});
  const featuresRef = useRef<LiveCallFeatures>({});
  featuresRef.current = features;
  // liveTimeUsed: before the call, the learner's calls today (null when the switch is off); during it, the
  // usage read when this call started, when it started, and a once-a-second tick for the clock.
  // (read again each time the modal opens)
  const { usage: startUsage } = useLiveUsage(isOpen && isStudent);
  const [callUsage, setCallUsage] = useState<LiveUsage | null>(null);
  const [callStartedAt, setCallStartedAt] = useState<number | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  // liveMute: the learner's microphone (the tutor hears nothing) and the tutor's
  // voice (the tutor keeps talking, face moving, unheard). Kept across reconnects
  // within a call; a new call starts with both on.
  const [micMuted, setMicMuted] = useState(false);
  // ourVoice: the server is waiting for the teacher's voice (its GPU wakes in up to about 2 minutes): {wait: 'voice'} lines.
  // Shown only before the tutor's first sound of the call (services/liveCallUi.ts, P2): later sentences send the same lines while
  // the tutor is talking.
  const [teacherPreparing, setTeacherPreparing] = useState(false);
  const preparingRef = useRef<PreparingState>(PREPARING_START);
  const setPreparing = useCallback((next: PreparingState) => {
    if (next === preparingRef.current) return;
    preparingRef.current = next;
    setTeacherPreparing(next.shown);
  }, []);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const micMutedRef = useRef(false);
  const voiceMutedRef = useRef(false);
  const voiceSinkRef = useRef<WebAudioSink | null>(null);
  // avatarLiveTutor: the room handle, whether the teacher's video and voice are here now (replies then go to the room) and
  // have been at least once, the box its video goes into, and a barge-in still being passed on to the room.
  const avatarRoomRef = useRef<AvatarRoomHandle | null>(null);
  const teacherReadyRef = useRef(false);
  const teacherSeenRef = useRef(false);
  const roomBoxRef = useRef<HTMLDivElement | null>(null);
  const roomInterruptRef = useRef<Promise<void> | null>(null);
  const teacherRetryRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [roomOn, setRoomOn] = useState(false);
  const [roomTeacher, setRoomTeacher] = useState(false);
  // liveCaptions: off until the learner turns them on; the choice is remembered in this browser.
  // Accessibility (LMS_ACCESSIBILITY_ENABLED; set by the teacher): captions start on, the tutor waits longer, and "your turn"
  // shows on the screen. Nothing changes without settings.
  const a11y = useA11y();
  const a11yRef = useRef(a11y);
  a11yRef.current = a11y;
  const [yourTurn, setYourTurn] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(() => {
    const mine = myAccessibility();
    return readCaptionsChoice() || (mine.enabled && !!mine.settings?.captionsDefault);
  });
  useEffect(() => {
    if (a11y?.captionsDefault) setCaptionsOn(true);
  }, [a11y?.captionsDefault]);
  const [captions, setCaptions] = useState<CaptionLine[]>([]);
  const captionIdRef = useRef(0);
  // mode 'append': add to the speaker's open line; 'replace': the speaker's open line becomes text (live
  // recognition); 'close': end the speaker's open line. Clean words only (no Markdown, citations or LaTeX).
  const caption = useCallback((who: CaptionLine['who'], text: string, mode: 'append' | 'replace' | 'close') => {
    const clean = mode === 'close' ? '' : stripMarkdownForSpeech(text).replace(/\s+/g, ' ').trim();
    if (mode !== 'close' && !clean) return;
    setCaptions((lines) => {
      const last = lines[lines.length - 1];
      const own = last && last.who === who && last.open ? last : null;
      if (mode === 'close') return own ? [...lines.slice(0, -1), { ...own, open: false }] : lines;
      // The other speaker's open line ends when this one speaks.
      const closed = lines.map((l) => (l.open && l.who !== who ? { ...l, open: false } : l));
      const next = own
        ? [...closed.slice(0, -1), { ...own, text: mode === 'append' ? `${own.text} ${clean}` : clean }]
        : [...closed, { id: ++captionIdRef.current, who, text: clean, open: true }];
      return next.slice(-CAPTION_LINES);
    });
  }, []);
  // liveExpressive: the last cue sent and the video tutor's own confirmations, as data attributes on the video's frame
  // (read by the screenshot run; nothing is shown).
  const videoFrameRef = useRef<HTMLDivElement | null>(null);
  const markExpression = (key: 'cueSent' | 'cueApplied' | 'personaTurn' | 'personaDone' | 'gestureSent', value: string) => {
    const el = videoFrameRef.current;
    if (el) el.dataset[key] = `${value}@${Date.now()}`;
  };
  // liveExpressive: Anam cannot turn the face to the drawing, so the panel sits on the side the face is turned to and
  // pulses ("Look here") for a moment when it opens; the tutor also says "Look at the picture".
  const [expressiveUi, setExpressiveUi] = useState<{ panel: 'left' | 'right' } | null>(null);
  const [lookPulse, setLookPulse] = useState(false);
  const panelOpenRef = useRef(false);
  useEffect(() => {
    const opened = Boolean(artifactHtml) && !panelOpenRef.current;
    panelOpenRef.current = Boolean(artifactHtml);
    if (!opened || !expressiveUi) return;
    setLookPulse(true);
    const t = setTimeout(() => setLookPulse(false), 2600);
    return () => clearTimeout(t);
  }, [artifactHtml, expressiveUi]);
  // Created on the student's click, so the browser lets it play sound later.
  const audioCtxRef = useRef<AudioContext | null>(null);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // While Anam's stream is connected, tell the server once a minute (usage
  // metering evidence; no content is sent).
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const nudgesRef = useRef(0);
  const answerSpokenTurnRef = useRef<
    (text: string | null, language: VoiceLanguage | undefined, kind?: 'turn' | 'opening' | 'nudge') => Promise<void>
  >(async () => {});

  const unlockAudio = () => {
    try {
      audioCtxRef.current ??= new AudioContext();
      void audioCtxRef.current.resume();
    } catch {
      // No Web Audio: voice-only fallback won't be available.
    }
  };

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const startPolling = useCallback((sessionId: string) => {
    stopPolling();
    pollRef.current = setInterval(async () => {
      try {
        const res = await avatarFetch(`/artifact/${sessionId}`);
        if (!res.ok) return;
        const data = await res.json();
        if (data.html) setArtifactHtml((prev) => (newerBoard(prev, data.html) ? data.html : prev));
      } catch {
        // Visual aids are optional; do not interrupt tutoring.
      }
    }, 2000);
  }, [stopPolling]);

  const stopAnam = useCallback(async () => {
    if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
    silenceTimerRef.current = null;
    if (heartbeatRef.current) clearInterval(heartbeatRef.current);
    heartbeatRef.current = null;
    voiceRef.current?.stop();
    voiceRef.current = null;
    voiceSinkRef.current = null;
    avatarRoomRef.current?.disconnect();
    avatarRoomRef.current = null;
    teacherReadyRef.current = false;
    teacherSeenRef.current = false;
    roomInterruptRef.current = null;
    if (teacherRetryRef.current) clearInterval(teacherRetryRef.current);
    teacherRetryRef.current = null;
    clipRecorderRef.current?.stop();
    clipRecorderRef.current = null;
    const client = anamClientRef.current;
    anamClientRef.current = null;
    if (!client) return;
    try {
      await client.stopStreaming();
    } catch {
      // best effort
    }
  }, []);

  const endServerSession = useCallback(async () => {
    const sessionId = sessionIdRef.current;
    sessionIdRef.current = null;
    if (!sessionId) return;
    try {
      await avatarFetch(`/session/${sessionId}`, { method: 'DELETE' });
    } catch {
      // best effort
    }
  }, []);

  const resetUi = useCallback(() => {
    micRef.current.clear();
    setNoMic(null);
    setMicRetrying(false);
    setExpressiveUi(null);
    voiceSwitchedRef.current = false;
    setProvider(null);
    setRoomOn(false);
    setRoomTeacher(false);
    setTavusUrl(null);
    setArtifactHtml(null);
    setScene(null);
    setError(null);
    setStatus('');
    fallbackStartedRef.current = false;
    answeringRef.current = false;
    lastUserMessageRef.current = '';
    anamLanguageRef.current = 'english';
    lastHeardLanguageRef.current = null;
    switchingLanguageRef.current = false;
    setLanguageChoice(null);
    setFeatures({});
    setCaptions([]);
    setCallUsage(null);
    setCallStartedAt(null);
    micMutedRef.current = false;
    voiceMutedRef.current = false;
    setMicMuted(false);
    setVoiceMuted(false);
  }, [setNoMic]);

  const switchToTavus = useCallback(async (reason: string) => {
    const sessionId = sessionIdRef.current;
    if (!sessionId || fallbackStartedRef.current || closingRef.current) return;

    fallbackStartedRef.current = true;
    setLoading(true);
    setStatus('Reconnecting tutor…');

    try {
      await stopAnam();

      const res = await avatarFetch(`/session/${sessionId}/fallback`, { method: 'POST', body: { reason } });

      if (!res.ok) throw new Error(`Fallback failed (${res.status})`);

      const data = await res.json();
      if (!data.conversation_url) throw new Error('Fallback did not return a Tavus URL');

      setProvider('tavus');
      setTavusUrl(data.conversation_url);
      setStatus('Connected');
      setLoading(false);
    } catch (e) {
      console.error('[AVATAR] Tavus fallback failed', e);
      // No backup video: the call can still go on by voice.
      if (speechModeRef.current === 'elevenlabs' && sessionIdRef.current && !closingRef.current) {
        await startVoiceOnlyRef.current();
        return;
      }
      setError('The AI tutor is temporarily unavailable. Please try again.');
      setLoading(false);
    }
  }, [stopAnam]);

  const streamEnaraAnswerToAnam = useCallback(async (messageHistory: any[]) => {
    const client = anamClientRef.current;
    const sessionId = sessionIdRef.current;
    if (!client || !sessionId || answeringRef.current) return;

    const last = messageHistory?.[messageHistory.length - 1];
    if (!last || last.role !== 'user' || !last.content?.trim()) return;

    const dedupeKey = `${messageHistory.length}:${last.content.trim()}`;
    if (lastUserMessageRef.current === dedupeKey) return;
    lastUserMessageRef.current = dedupeKey;

    answeringRef.current = true;
    let talkStream: any = null;
    let pendingLanguageSwitch: string | null = null;
    // liveCaptions: what the video tutor heard, then its answer as it is streamed to its voice.
    caption('learner', last.content, 'replace');
    caption('learner', '', 'close');

    try {
      const messages = messageHistory.map((msg: any) => ({
        role: msg.role === 'user' ? 'user' : 'assistant',
        content: msg.content,
      }));

      talkStream = client.createTalkMessageStream();

      const res = await avatarFetch('/query-stream', {
        method: 'POST',
        body: { session_id: sessionId, messages },
      });

      if (!res.ok || !res.body) throw new Error(`ENARA query failed (${res.status})`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      // Anam speaks what it is given: words only, no Markdown symbols, citation markers or LaTeX.
      const speech = new SpeechChunkCleaner();

      const handleLine = (trimmed: string) => {
        if (!trimmed) return;
        const data = JSON.parse(trimmed);
        if (data.visual === 'drawing') setArtifactHtml(DRAWING_PLACEHOLDER);
        if ('scene' in data) setScene(data.scene ?? null);
        // liveExpressive: the cue goes into the talk stream only (the video tutor reads it; it is never spoken or shown).
        if (isExpressiveCue(data.cue) && talkStream?.isActive()) {
          const before = speech.flush();
          if (before) {
            talkStream.streamMessageChunk(before, false);
            caption('tutor', before, 'append');
          }
          talkStream.streamMessageChunk(cueTag(data.cue), false);
          markExpression('cueSent', data.cue);
          return;
        }
        if (data.content && talkStream?.isActive()) {
          const words = speech.push(data.content);
          if (words) {
            talkStream.streamMessageChunk(words, false);
            caption('tutor', words, 'append');
          }
        } else if (data.language_switch) {
          // The current answer keeps speaking in the current voice; the
          // switch only takes effect once this turn is fully spoken.
          pendingLanguageSwitch = data.language_switch;
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) handleLine(line.trim());
      }

      if (buffer.trim()) handleLine(buffer.trim());

      const rest = speech.flush();
      if (rest && talkStream?.isActive()) {
        talkStream.streamMessageChunk(rest, false);
        caption('tutor', rest, 'append');
      }
      caption('tutor', '', 'close');
      if (talkStream?.isActive()) talkStream.endMessage();
    } catch (e) {
      console.error('[AVATAR] ENARA answer streaming failed', e);
      try {
        if (talkStream?.isActive()) talkStream.endMessage();
        await client.talk('Sorry, I had trouble answering that. Please try again.');
        caption('tutor', 'Sorry, I had trouble answering that. Please try again.', 'append');
        caption('tutor', '', 'close');
      } catch {
        // If Anam itself is broken, the connection handler will trigger fallback.
      }
    } finally {
      answeringRef.current = false;
      if (pendingLanguageSwitch) {
        void switchAnamLanguageRef.current(pendingLanguageSwitch);
      }
    }
  }, [caption]);

  // ElevenLabs mode: one spoken turn. The reply streams in as text, is cut into
  // sentences, and each sentence is spoken as soon as it is complete. A new
  // utterance (the student talking over the avatar) supersedes the current turn.
  // The tutor speaks up by itself: it opens the call, and nudges a student who
  // goes quiet after one of its questions (at most twice in a row).
  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
    silenceTimerRef.current = null;
  }, []);

  const answerSpokenTurn = useCallback(async (
    text: string | null,
    language: VoiceLanguage | undefined,
    kind: 'turn' | 'opening' | 'nudge' = 'turn',
  ) => {
    const voice = voiceRef.current;
    const sessionId = sessionIdRef.current;
    if (!voice || !sessionId) return;
    clearSilenceTimer();
    setYourTurn(false);
    if (kind === 'turn') nudgesRef.current = 0;
    const turn = ++voiceTurnRef.current;
    const current = () => turn === voiceTurnRef.current && !closingRef.current;
    // smartScreen: an unfinished reply's reveals go with it.
    pendingRevealsRef.current = [];
    replyBoardRef.current = { on: false, base: 0, tagged: false, started: 0 };
    setPreparing(preparingAfterTurn(preparingRef.current));
    caption('tutor', '', 'close');
    setStatus(kind !== 'turn' ? 'Speaking…' : language === 'arabic' ? 'Thinking… (Arabic)' : 'Thinking… (English)');

    const messages =
      kind === 'turn' && text
        ? [...voiceHistoryRef.current, { role: 'user' as const, content: text }]
        : [...voiceHistoryRef.current];
    const splitter = new SentenceSplitter();
    let reply = '';
    // Sentences whose audio arrives inside the reply (server-side speech).
    const inlineSentences = new Map<number, { push(chunk: Uint8Array): void; end(): void }>();
    const endInline = () => {
      inlineSentences.forEach((sentence) => sentence.end());
      inlineSentences.clear();
    };
    let voiceDown = false;
    try {
      // avatarLiveTutor: a barge-in reaches the room before the next reply starts (at most 1.5 s), so the new reply is never
      // dropped with the old one.
      const roomInterrupt = roomInterruptRef.current;
      if (roomInterrupt) {
        await Promise.race([roomInterrupt, new Promise((r) => setTimeout(r, 1500))]);
        if (roomInterruptRef.current === roomInterrupt) roomInterruptRef.current = null;
        if (!current()) return;
      }
      // avatarLiveTutor: the reply's speech goes to the room only while the teacher's video and voice are here.
      const toRoom = teacherReadyRef.current;
      const res = await avatarFetch('/query-stream', {
        method: 'POST',
        body: { session_id: sessionId, messages, language, kind, speak: true, ...(toRoom ? { avatar: true } : {}) },
      });
      if (!res.ok || !res.body) throw new Error(`ENARA query failed (${res.status})`);
      // An older server sends text only: the browser then speaks each sentence itself.
      const inline = res.headers.get('X-Enara-Speech') === 'inline';

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const handleLine = (line: string) => {
        if (!line.trim()) return;
        const data = JSON.parse(line);
        if (data.visual === 'drawing') { // smartScreen: a new drawing builds up from nothing
          setArtifactHtml(DRAWING_PLACEHOLDER); setBoardRevealed(0);
          if (current()) replyBoardRef.current = { ...replyBoardRef.current, on: true, base: replyBoardRef.current.started };
        }
        // smartScreen: the board as it is being drawn (its title, then each finished part), on the reply itself.
        if (typeof data.boardPage === 'string') {
          const page = data.boardPage as string;
          setArtifactHtml((prev) => (prev === DRAWING_PLACEHOLDER || newerBoard(prev, page) ? page : prev));
          if (current() && !replyBoardRef.current.on) replyBoardRef.current = { ...replyBoardRef.current, on: true, base: replyBoardRef.current.started };
        }
        if ('scene' in data) setScene(data.scene ?? null);
        // liveExpressive: ENARA speaks, so the cue goes to the face over the data channel, timed from the turn's start.
        if (isExpressiveCue(data.cue)) {
          try {
            anamClientRef.current?.sendDirectorNoteCue(data.cue, { atSeconds: cueAtSeconds(reply.length) });
            markExpression('cueSent', data.cue);
          } catch {
            // No face (voice only) or an older engine: the call goes on without the cue.
          }
          return;
        }
        if (data.content) {
          reply += data.content;
          if (!inline) for (const sentence of splitter.push(data.content)) voice.say(sentence);
        }
        if (inline && typeof data.say === 'string') {
          // avatarLiveTutor: the room speaks this one (its own audio track): nothing plays here, the time still counts.
          if (typeof data.avatar === 'number') voice.sayRemote(data.say, data.avatar, data.s);
          else inlineSentences.set(data.s, voice.sayInline(data.say));
          // avatarGestures: the sentence's body gesture (the server removed the model's tags; never shown or spoken). Recorded on the
          // video's frame; the body avatar's /api/speak takes it as `gesture` next to its clip once that avatar is connected here.
          if (typeof data.gesture === 'string') markExpression('gestureSent', data.gesture);
          // smartScreen: this sentence reveals the board's next part (the server took the tag out of the tutor's text) as it starts.
          if (data.board === 'next') { pendingRevealsRef.current.push(data.say.trim()); replyBoardRef.current.tagged = true; }
        }
        // ourVoice: the teacher's voice is still waking up: say so instead of silence; it goes when the sentence plays.
        setPreparing(preparingAfterLine(preparingRef.current, data));
        if (inline && typeof data.audio === 'string') inlineSentences.get(data.s)?.push(decodeBase64(data.audio));
        // avatarLiveTutor: a room sentence sent in pieces: its real length, once it is all in the room.
        if (inline && typeof data.avatar_s === 'number' && typeof data.s === 'number') voice.remoteSeconds(data.s, data.avatar_s);
        if (data.voice === 'unavailable') voiceDown = true;
        // avatarLiveTutor: the room failed this reply: ENARA's voice plays the rest here; a stopped room speaks nothing more of it.
        if (data.avatar === 'fallback' && data.stopped) voice.cancelRemote();
        if (inline && typeof data.said === 'number') {
          inlineSentences.get(data.said)?.end();
          inlineSentences.delete(data.said);
        }
      };
      while (current()) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!current()) break;
        setStatus('Speaking…');
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        lines.forEach(handleLine);
      }
      if (!current()) {
        void reader.cancel().catch(() => {});
        return;
      }
      handleLine(buffer);
      setPreparing(preparingAfterTurn(preparingRef.current, !!reply));
      endInline();
      // ENARA's voice was refused: carry on with the video tutor's voice.
      if (voiceDown) {
        if (reply) voiceHistoryRef.current = [...messages, { role: 'assistant' as const, content: reply }].slice(-12);
        switchToAvatarVoice();
        return;
      }
      if (!inline) for (const sentence of splitter.flush()) voice.say(sentence);
      if (reply) voiceHistoryRef.current = [...messages, { role: 'assistant' as const, content: reply }].slice(-12);
      await voice.finishTurn();
      // Accessibility (visualAlerts): the tutor has finished; the student's turn shows on the screen.
      if (current() && a11yRef.current?.visualAlerts) setYourTurn(true);
      // smartScreen: the reply is over: the whole drawing stays on the board (parts the tutor did not get to included).
      if (current()) { pendingRevealsRef.current = []; setBoardRevealed(ALL_PARTS); }
      // Ended on a question: if the student stays quiet, help them along.
      // One nudge per student turn, after a longer pause: thinking time first.
      if (current() && /[?؟]\s*$/.test(reply) && nudgesRef.current < 1 && !micMutedRef.current) {
        silenceTimerRef.current = setTimeout(() => {
          // Microphone off: the learner can't answer, so no nudge.
          if (!current() || micMutedRef.current) return;
          nudgesRef.current += 1;
          void answerSpokenTurnRef.current(null, undefined, 'nudge');
        }, 22_000 + (a11yRef.current?.extraWaitSeconds ?? 0) * 1000);
      }
    } catch (e) {
      setPreparing(preparingAfterTurn(preparingRef.current));
      console.error('[AVATAR] Spoken answer failed', e);
      if (!current()) return;
      if (kind !== 'turn') return;
      voice.say(language === 'arabic' ? 'آسف، حصلت مشكلة. ممكن تسأل تاني؟' : 'Sorry, I had trouble answering that. Please try again.');
      await voice.finishTurn();
    } finally {
      // A broken stream must not leave a sentence waiting for audio forever.
      endInline();
      if (current()) setStatus(voice.waitingToListen ? LISTEN_WAITING : 'Listening…');
    }
  }, [caption, clearSilenceTimer, switchToAvatarVoice]);

  useEffect(() => {
    answerSpokenTurnRef.current = answerSpokenTurn;
  }, [answerSpokenTurn]);

  // smartScreen: a written answer reaches the tutor like something said (and, said over the tutor, stops its reply).
  const answerTyped = useCallback((text: string) => {
    const voice = voiceRef.current;
    if (!voice) {
      // The video tutor listens itself (no ENARA voice in this call): the written answer goes to it as if said.
      try {
        anamClientRef.current?.sendUserMessage(text);
      } catch {
        // not connected (yet)
      }
      return;
    }
    voice.answerTyped();
    caption('learner', text, 'replace');
    caption('learner', '', 'close');
    void answerSpokenTurn(text, languageOfText(text));
  }, [answerSpokenTurn, caption]);

  // ElevenLabs listening and speaking, into either Anam (lip-sync) or the browser.
  const startVoice = useCallback((sink: import('../../services/avatarVoice').AudioSink, interrupt: () => void) => {
    if (!sessionIdRef.current) return;
    const voice = new AvatarVoice(sessionIdRef.current, sink, {
      onUtterance: (text, language) => {
        lastHeardLanguageRef.current = language;
        caption('learner', text, 'replace');
        caption('learner', '', 'close');
        // avatarSpeaking: one English sentence as a short clip for pronunciation feedback (fire and forget; never blocks the answer).
        const rec = clipRecorderRef.current; const since = hearingSinceRef.current; hearingSinceRef.current = null;
        if (rec && language === 'english' && sessionIdRef.current) {
          const clip = rec.lastClip(since ? (Date.now() - since) / 1000 + 0.6 : 4);
          if (clip) void avatarFetch(`/session/${sessionIdRef.current}/pronunciation`, { method: 'POST', body: { audio: base64(clip), reference_text: text } }).catch(() => {});
        }
        void answerSpokenTurn(text, language);
      },
      // Misheard as another language: ask again in the call's language, at
      // most every 8 s, and never send it to the tutor.
      onNotCaught: () => {
        const now = Date.now();
        if (now - notCaughtAtRef.current < 8000 || !voiceRef.current) return;
        notCaughtAtRef.current = now;
        voiceRef.current.say(notCaughtLine(lastHeardLanguageRef.current ?? anamLanguageRef.current));
        void voiceRef.current.finishTurn();
      },
      // The student is talking: no nudge.
      onHearing: (text) => { clearSilenceTimer(); setYourTurn(false); hearingSinceRef.current ??= Date.now(); caption('learner', text, 'replace'); },
      // liveCaptions: each sentence as its audio starts.
      onSpeaking: (text) => {
        setPreparing(preparingAfterSpeech(preparingRef.current));
        caption('tutor', text, 'append');
        // smartScreen: the next part appears as its sentence starts (with any earlier one whose sentence was skipped).
        const reply = replyBoardRef.current;
        reply.started += 1;
        const pending = pendingRevealsRef.current;
        const at = pending.indexOf(text.trim());
        if (at >= 0) {
          const due = pending.splice(0, at + 1).length;
          setBoardRevealed((n) => Math.min(ALL_PARTS, n + due));
        } else if (reply.on && !reply.tagged) {
          // No tags from the tutor: one part per sentence that started since the board did (the first sentence of the reply excepted).
          const due = reply.started - reply.base - (reply.base === 0 ? 1 : 0);
          if (due > 0) setBoardRevealed((n) => Math.min(ALL_PARTS, Math.max(n, due)));
        }
      },
      onInterrupt: interrupt,
      onVoiceUnavailable: () => switchToAvatarVoice(),
      onError: (message) => setError(message),
      // ourListen without ElevenLabs: our listening is still coming up; the learner sees it and can write meanwhile.
      onListenWaiting: (waiting) => setStatus(waiting ? LISTEN_WAITING : 'Listening…'),
    });
    voiceRef.current = voice;
    voice.setExtraWait((a11yRef.current?.extraWaitSeconds ?? 0) * 1000);
    voice.setJoinSpeech(!!featuresRef.current.joinSpeech);
    // liveMute: a reconnect keeps the learner's microphone choice. No microphone: nothing listens (the learner types).
    if (micMutedRef.current || noMicRef.current) voice.setMicMuted(true);
    voice
      .startListening()
      .then(() => {
        setStatus(voice.waitingToListen ? LISTEN_WAITING : 'Listening…');
        // The tutor opens the call; a reconnect carries on instead.
        if (voiceHistoryRef.current.length === 0) void answerSpokenTurn(null, undefined, 'opening');
      })
      .catch((e) => {
        // ourVoice: no listening on this server yet: the tutor still opens the lesson, and the learner answers in writing (the board's
        // answer box) instead of the call ending on a microphone error.
        if (e instanceof TranscriptionUnavailableError) {
          setStatus('Listening…');
          if (voiceHistoryRef.current.length === 0) void answerSpokenTurn(null, undefined, 'opening');
          return;
        }
        console.error('[AVATAR] Voice start failed', e);
        // The call goes on without listening: the tutor still opens the lesson and the learner types (the notice offers the mic again).
        micFailed(classifyMicError(e, isInFrame()));
        if (voiceRef.current !== voice || closingRef.current) return;
        setStatus('Listening…');
        if (voiceHistoryRef.current.length === 0) void answerSpokenTurn(null, undefined, 'opening');
      });
  }, [answerSpokenTurn, caption, clearSilenceTimer, micFailed, switchToAvatarVoice]);

  // The video avatar refused the call: carry on as a voice-only tutor.
  const startVoiceOnly = useCallback(async () => {
    await stopAnam();
    const ctx = audioCtxRef.current;
    if (!ctx || !sessionIdRef.current) {
      setError('The video tutor is unavailable right now. Please try again later.');
      setLoading(false);
      return;
    }
    void ctx.resume().catch(() => {});
    const sink = new WebAudioSink(ctx);
    sink.setMuted(voiceMutedRef.current);
    voiceSinkRef.current = sink;
    setProvider('voice');
    setLoading(false);
    setStatus('Voice only');
    startVoice(sink, () => {
      sink.stopPlayback();
      // avatarLiveTutor: the learner talked over the tutor: the room stops too (the server drops the rest of the reply).
      const sessionId = sessionIdRef.current;
      if (avatarRoomRef.current && sessionId) {
        roomInterruptRef.current = avatarFetch(`/session/${sessionId}/interrupt`, { method: 'POST' }).then(() => undefined, () => undefined);
      }
    });
  }, [startVoice, stopAnam]);

  // avatarLiveTutor: the teacher is not in the room (it left: idle or its time limit; or its start was refused: all the gateway's
  // teachers busy): ask for it. The server decides how often a start may go out (60 s apart; longer after the gateway's 429), so
  // a refusal here just means "not yet"; ENARA's own voice carries the lesson meanwhile.
  const requestTeacher = useCallback((sessionId: string) => {
    if (sessionIdRef.current !== sessionId || closingRef.current || teacherReadyRef.current || !avatarRoomRef.current) return;
    void avatarFetch(`/session/${sessionId}/avatar-teacher`, { method: 'POST' }).catch(() => {});
  }, []);

  // avatarLiveTutor: the call goes on as a voice call (ENARA listens and speaks; the visual panel, captions and controls as
  // always) and the room is joined next to it. Its teacher replaces the voice card once its video and voice arrive.
  const startAvatarRoom = useCallback(async (info: AvatarRoomInfo) => {
    const sessionId = sessionIdRef.current;
    if (!sessionId) return;
    setRoomOn(true);
    try {
      const { joinAvatarRoom } = await import('../../services/avatarRoom');
      if (sessionIdRef.current !== sessionId || closingRef.current) return;
      const handle = await joinAvatarRoom(info, () => roomBoxRef.current, {
        onTeacher: (ready) => {
          if (sessionIdRef.current !== sessionId) return;
          teacherReadyRef.current = ready;
          setRoomTeacher(ready);
          if (ready) {
            teacherSeenRef.current = true;
            return;
          }
          // Anything the room still had queued will not be heard: ENARA's voice takes over until the teacher is back.
          voiceRef.current?.cancelRemote();
          if (teacherSeenRef.current) requestTeacher(sessionId);
        },
        onDisconnected: () => {
          teacherReadyRef.current = false;
          setRoomTeacher(false);
          voiceRef.current?.cancelRemote();
        },
      });
      if (sessionIdRef.current !== sessionId || closingRef.current) {
        handle.disconnect();
        return;
      }
      handle.setMuted(voiceMutedRef.current);
      avatarRoomRef.current = handle;
      // Usage metering evidence while the room is open (no content is sent).
      const beat = () => {
        if (sessionIdRef.current !== sessionId || avatarRoomRef.current !== handle) return;
        void avatarFetch(`/session/${sessionId}/heartbeat`, { method: 'POST', body: {} }).catch(() => {});
      };
      if (heartbeatRef.current) clearInterval(heartbeatRef.current);
      beat();
      heartbeatRef.current = setInterval(beat, 60_000);
      // While the teacher is away (still starting, refused because every teacher is busy, or gone), ask again every 60 s.
      if (teacherRetryRef.current) clearInterval(teacherRetryRef.current);
      teacherRetryRef.current = setInterval(() => requestTeacher(sessionId), 60_000);
    } catch (e) {
      console.error('[AVATAR] avatar room failed', e);
      // The call goes on by voice, as before.
      if (sessionIdRef.current === sessionId) setRoomOn(false);
    }
  }, [requestTeacher]);

  useEffect(() => {
    startVoiceOnlyRef.current = startVoiceOnly;
  }, [startVoiceOnly]);

  // Check Enara's relay while the call is being set up, not after.
  useEffect(() => {
    void relayBase();
  }, []);

  const startAnam = useCallback(async (sessionToken: string, allowRelay = true): Promise<void> => {
    anamReadyRef.current = false;
    const elevenlabs = speechModeRef.current === 'elevenlabs';
    // The video service's signalling goes through Enara's relay when it answers.
    const relay = allowRelay ? await relayBase() : null;
    // In ElevenLabs mode the microphone goes to ElevenLabs, not to Anam. No microphone: the video tutor asks for none either.
    const client = createClient(sessionToken, {
      ...(elevenlabs || noMicRef.current ? { disableInputAudio: true } : {}),
      // SDK 4.29.1 reads the gateway only under `api` (a top-level apiGateway is ignored, so calls went direct).
      ...(relay ? { api: { apiGateway: { enabled: true, baseUrl: `${relay}/v`, wsPath: '/v/ws' } } } : {}),
    });
    anamClientRef.current = client;
    // liveMute: a new video connection (reconnect, language switch) keeps the microphone off.
    if (!elevenlabs && micMutedRef.current) {
      try {
        client.muteInputAudio();
      } catch {
        // applied again once the session is ready
      }
    }

    client.addListener(AnamEvent.CONNECTION_ESTABLISHED, () => {
      setStatus('Connected');
    });

    client.addListener(AnamEvent.SESSION_READY, () => {
      setLoading(false);
      setStatus('Connected');
      if (!elevenlabs && micMutedRef.current) {
        try {
          client.muteInputAudio();
        } catch {
          // best effort
        }
      }
      const beat = () => {
        const sessionId = sessionIdRef.current;
        if (!sessionId || anamClientRef.current !== client) return;
        let providerSessionId: string | null = null;
        try {
          providerSessionId = client.getActiveSessionId();
        } catch {
          // not available
        }
        void avatarFetch(`/session/${sessionId}/heartbeat`, { method: 'POST', body: { provider_session_id: providerSessionId } }).catch(() => {});
      };
      if (heartbeatRef.current) clearInterval(heartbeatRef.current);
      beat();
      heartbeatRef.current = setInterval(beat, 60_000);
      if (!elevenlabs || !sessionIdRef.current) return;

      anamReadyRef.current = true;
      const sink = client.createAgentAudioInputStream({ encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 });
      startVoice(sink, () => {
        try {
          client.interruptPersona();
        } catch {
          // best effort
        }
      });
    });

    if (!elevenlabs) client.addListener(AnamEvent.MESSAGE_HISTORY_UPDATED, streamEnaraAnswerToAnam);
    // liveExpressive: when the video tutor confirms a cue, and when each spoken reply starts (screenshot run timing).
    let lastPersonaId = '';
    client.addListener(AnamEvent.DIRECTOR_NOTE_CUE_APPLIED, (e: { cueTag?: string }) => markExpression('cueApplied', String(e?.cueTag ?? '')));
    client.addListener(AnamEvent.MESSAGE_STREAM_EVENT_RECEIVED, (e: { id?: string; role?: string; cueTag?: string; endOfSpeech?: boolean }) => {
      if (e?.role === 'user' || !e?.id) return;
      if (e.id !== lastPersonaId) {
        lastPersonaId = e.id;
        markExpression('personaTurn', e.cueTag ?? '');
      }
      if (e.endOfSpeech) markExpression('personaDone', e.id);
    });

    client.addListener(AnamEvent.TALK_STREAM_INTERRUPTED, () => {
      answeringRef.current = false;
    });

    client.addListener(AnamEvent.CONNECTION_CLOSED, async (reason: unknown) => {
      console.warn('[AVATAR] video connection closed', reason);
      if (String(reason) === MIC_PERMISSION_DENIED_REASON) {
        // The video tutor needs no microphone: connect again with its input off; the learner types.
        micFailed(isInFrame() ? 'blocked_in_frame' : 'denied');
        if (!closingRef.current && anamClientRef.current === client) void restartRef.current();
        else setLoading(false);
        return;
      }
      if (closingRef.current || anamClientRef.current !== client) return;
      // Closed before the call started through the relay: try once directly.
      if (!anamReadyRef.current && relay) {
        markRelayDown();
        void startAnam(sessionToken, false).catch(() => void startVoiceOnly());
        return;
      }
      // Closed before the call even started: Anam is refusing sessions (for
      // example an account limit), so reconnecting won't help.
      if (!anamReadyRef.current) {
        if (speechModeRef.current === 'elevenlabs') {
          void startVoiceOnly();
        } else {
          setError('The video tutor is unavailable right now. Please try again later.');
          setLoading(false);
        }
        return;
      }
      // Anam's video connection can drop mid-call: reconnect (keeping the
      // conversation) a few times before falling back.
      const now = Date.now();
      reconnectsRef.current = reconnectsRef.current.filter((t) => now - t < 5 * 60 * 1000);
      if (reconnectsRef.current.length < 3) {
        reconnectsRef.current.push(now);
        void restartRef.current();
        return;
      }
      await switchToTavus(`anam_connection_closed:${String(reason)}`);
    });

    try {
      await client.streamToVideoElement('enara-anam-video');
    } catch (error) {
      // Already handled (closed and retried directly, or the call ended).
      if (anamClientRef.current !== client) return;
      if (!relay) throw error;
      // The relay couldn't start the video: connect directly instead.
      markRelayDown();
      anamClientRef.current = null;
      void client.stopStreaming().catch(() => {});
      await startAnam(sessionToken, false);
    }
  }, [micFailed, startVoice, startVoiceOnly, streamEnaraAnswerToAnam, switchToTavus]);

  // Anam has no mid-call language switch: the adapter decides (from the
  // transcript) that the student wants Arabic/English, and this tears down
  // the current Anam client and starts a fresh one with the matching
  // voice/STT. The current turn already finished speaking before this runs.
  const switchAnamLanguage = useCallback(async (target: string) => {
    const sessionId = sessionIdRef.current;
    const desired = target === 'arabic' ? 'arabic' : 'english';
    if (
      !sessionId ||
      provider !== 'anam' ||
      switchingLanguageRef.current ||
      desired === anamLanguageRef.current ||
      closingRef.current
    ) {
      return;
    }

    switchingLanguageRef.current = true;
    setStatus(desired === 'arabic' ? 'Switching to Arabic…' : 'Switching to English…');

    try {
      const res = await avatarFetch(`/session/${sessionId}/language`, {
        method: 'POST',
        body: { target_language: desired },
      });
      if (!res.ok) throw new Error(`Language switch failed (${res.status})`);

      const data = await res.json();
      if (!data.session_token) return;

      anamLanguageRef.current = desired;
      await stopAnam();
      await startAnam(data.session_token);
    } catch (e) {
      console.error('[AVATAR] video language switch failed', e);
      setStatus('Connected');
      // Non-fatal: the current voice keeps working, and the next turn will
      // retry the switch if the student is still speaking the other language.
    } finally {
      switchingLanguageRef.current = false;
    }
  }, [provider, startAnam, stopAnam]);

  useEffect(() => {
    switchAnamLanguageRef.current = switchAnamLanguage;
  }, [switchAnamLanguage]);

  const start = useCallback(async (preferredLanguage: 'english' | 'arabic' | undefined, reconnect = false) => {
    closingRef.current = false;
    fallbackStartedRef.current = false;
    anamLanguageRef.current = preferredLanguage || 'english';
    switchingLanguageRef.current = false;
    setLoading(true);
    setError(null);
    if (!reconnect) { setArtifactHtml(null); setScene(null); setBoardRevealed(0); pendingRevealsRef.current = []; }
    if (!reconnect) setPreparing(PREPARING_START); // a new call: the voice may be waking again
    setTavusUrl(null);
    setProvider(null);
    setStatus(reconnect ? 'Reconnecting…' : 'Starting session…');

    // A fresh start ("Try again") first closes whatever call is still open, so
    // half-started calls don't pile up and block the next one.
    if (!reconnect && sessionIdRef.current) {
      stopPolling();
      await stopAnam();
      await endServerSession();
    }

    // liveTimeUsed: today's usage before this call (read alongside the start; a call that hasn't got going isn't counted).
    const usageRead = isStudent ? fetchMyLiveUsage() : Promise.resolve(null);
    try {
      const res = await avatarFetch('/session', {
        method: 'POST',
        body: {
          course_id: courseId,
          lesson_id: lessonId,
          subject,
          lesson_title: lessonTitle,
          preferred_language: preferredLanguage,
          // smartScreen: a phone-sized screen gets the small square teacher tile (the server asks the room for that shape).
          ...(typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1023px)').matches ? { screen: 'narrow' } : {}),
        },
      });

      if (!res.ok) throw new Error(`Session start failed (${res.status})`);

      const data: AvatarSessionResponse = await res.json();
      sessionIdRef.current = data.session_id;
      setFeatures(data.features ?? {});
      featuresRef.current = data.features ?? {};
      setExpressiveUi(data.expressive ? { panel: data.expressive.panel === 'left' ? 'left' : 'right' } : null);
      if (data.features?.timeUsed) {
        setCallStartedAt(Date.now());
        void usageRead.then(setCallUsage);
      }
      // 'server' (and the older 'elevenlabs'): ENARA speaks and listens itself.
      speechModeRef.current = data.speech === 'server' || data.speech === 'elevenlabs' ? 'elevenlabs' : 'anam';
      // A reconnect continues the same conversation.
      if (!reconnect) {
        voiceHistoryRef.current = [];
        reconnectsRef.current = [];
      }
      startPolling(data.session_id);
      // avatarSpeaking: the server says when pronunciation clips may be recorded (adult learner, provider ready).
      if (data.pronunciation && !clipRecorderRef.current && !noMicRef.current) {
        const rec = new UtteranceRecorder();
        rec.start().then(() => { clipRecorderRef.current = rec; }, () => rec.stop());
      }

      if (data.avatar_room && speechModeRef.current === 'elevenlabs') {
        await startVoiceOnly();
        void startAvatarRoom(data.avatar_room);
        return;
      }

      // A server without the video tutor whose own teacher could not come (busy, or no room): the lesson goes on in ENARA's voice.
      if (data.provider === 'voice' && speechModeRef.current === 'elevenlabs') {
        await startVoiceOnly();
        setStatus(data.fallback_reason === 'teacher_unavailable' ? 'Teacher busy · voice lesson' : 'Voice lesson');
        return;
      }

      if ((data.provider === 'video' || data.provider === 'anam') && data.session_token) {
        setProvider('anam');
        try {
          await startAnam(data.session_token);
        } catch (e) {
          console.error('[AVATAR] video startup failed', e);
          // The video didn't start: carry on as a voice-only tutor when the
          // voice is ours (ElevenLabs) instead of a backup video service.
          if (speechModeRef.current === 'elevenlabs') await startVoiceOnly();
          else await switchToTavus('anam_client_start_failed');
        }
        return;
      }

      if (data.provider === 'tavus' && data.conversation_url) {
        setProvider('tavus');
        setTavusUrl(data.conversation_url);
        setStatus('Connected');
        setLoading(false);
        return;
      }

      throw new Error('Invalid avatar session response');
    } catch (e) {
      console.error('[AVATAR] Session startup failed', e);
      setError('Could not start the AI tutor. Please try again.');
      setLoading(false);
    }
  }, [courseId, endServerSession, isStudent, lessonId, lessonTitle, startAnam, startAvatarRoom, startPolling, startVoiceOnly, stopAnam, stopPolling, subject, switchToTavus]);

  useEffect(() => {
    restartRef.current = async () => {
      stopPolling();
      await stopAnam();
      await endServerSession();
      await start(anamLanguageRef.current, true);
    };
  }, [endServerSession, start, stopAnam, stopPolling]);

  const handleClose = useCallback(async () => {
    closingRef.current = true;
    stopPolling();
    await stopAnam();
    await endServerSession();
    resetUi();
    onClose();
  }, [endServerSession, onClose, resetUi, stopAnam, stopPolling]);

  // liveTimeUsed: the call clock ticks once a second while a call is on.
  useEffect(() => {
    if (!callStartedAt) return;
    const t = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [callStartedAt]);

  // liveMute: microphone off/on. With the video tutor listening, its input is
  // muted; with ENARA listening, the transcription session closes (nothing is
  // sent) until the microphone is on again.
  const toggleMic = useCallback(() => {
    const muted = !micMutedRef.current;
    micMutedRef.current = muted;
    setMicMuted(muted);
    if (muted) clearSilenceTimer();
    if (speechModeRef.current === 'elevenlabs') {
      voiceRef.current?.setMicMuted(muted);
      return;
    }
    const client = anamClientRef.current;
    try {
      if (muted) client?.muteInputAudio();
      else client?.unmuteInputAudio();
    } catch {
      // not connected yet: applied when the session is ready
    }
  }, [clearSilenceTimer]);

  // No microphone: "Try the microphone again" (a microphone plugged in later, or now allowed). It works: listening starts in this
  // same call (the video tutor, which listens itself, reconnects keeping the conversation). Still not: the notice stays, with the
  // new reason.
  const retryMic = useCallback(async () => {
    if (micRetrying) return;
    setMicRetrying(true);
    try {
      const status = await micRef.current.check();
      if (closingRef.current) return;
      if (status !== 'ok') {
        setNoMic(status);
        return;
      }
      setNoMic(null);
      micRef.current.clear();
      micMutedRef.current = false;
      setMicMuted(false);
      if (speechModeRef.current === 'elevenlabs') {
        voiceRef.current?.setMicMuted(false);
      } else if (anamClientRef.current) {
        void restartRef.current();
      }
    } finally {
      setMicRetrying(false);
    }
  }, [micRetrying, setNoMic]);

  // liveMute: tutor voice off/on. The tutor keeps talking (the face keeps
  // moving); only what the learner hears is silenced: the video's sound, or
  // the browser's own playback in a voice-only call.
  const toggleVoice = useCallback(() => {
    const muted = !voiceMutedRef.current;
    voiceMutedRef.current = muted;
    setVoiceMuted(muted);
    voiceSinkRef.current?.setMuted(muted);
    avatarRoomRef.current?.setMuted(muted);
  }, []);

  // liveCaptions: on/off, remembered in this browser.
  const toggleCaptions = useCallback(() => {
    setCaptionsOn((on) => {
      try {
        localStorage.setItem(CAPTIONS_KEY, on ? 'off' : 'on');
      } catch {
        // storage blocked: the choice lasts for this page only
      }
      return !on;
    });
  }, []);

  useEffect(() => {
    if (provider !== 'anam') return;
    const video = document.getElementById('enara-anam-video') as HTMLVideoElement | null;
    if (video) video.muted = voiceMuted;
  }, [provider, voiceMuted]);

  useEffect(() => {
    if (isOpen) {
      // Wait for the student to pick English/Arabic first -- Anam's STT/voice
      // language can't be auto-detected and is fixed once the session opens.
      if (languageChoice) {
        void start(languageChoice === 'auto' ? undefined : languageChoice);
      }
    } else {
      closingRef.current = true;
      stopPolling();
      void stopAnam();
      void endServerSession();
      resetUi();
    }

    return () => {
      closingRef.current = true;
      stopPolling();
      void stopAnam();
      void endServerSession();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, languageChoice]);

  // Anam has no server-side "end this session" API — the only way to stop billing
  // is the browser actually disconnecting. Without this, closing the tab/navigating
  // away while connected leaves the Anam session running (and billing) indefinitely.
  useEffect(() => {
    if (!isOpen) return;

    const forceDisconnect = () => {
      const client = anamClientRef.current;
      if (client) {
        try {
          client.stopStreaming();
        } catch {
          // best effort — page is unloading
        }
      }
      // Tell the server the call ended, so its usage is metered from this end.
      const sessionId = sessionIdRef.current;
      if (sessionId) {
        sessionIdRef.current = null;
        void avatarFetch(`/session/${sessionId}`, { method: 'DELETE', keepalive: true }).catch(() => {});
      }
    };

    window.addEventListener('pagehide', forceDisconnect);
    window.addEventListener('beforeunload', forceDisconnect);
    return () => {
      window.removeEventListener('pagehide', forceDisconnect);
      window.removeEventListener('beforeunload', forceDisconnect);
    };
  }, [isOpen]);

  // Students pick their own tutor face before the call (the voice follows it).
  // The first time, the choice opens by itself; they can skip it.
  useEffect(() => {
    if (!isOpen || !isStudent) return;
    let cancelled = false;
    fetchMyTutorFace()
      .then(t => {
        if (cancelled) return;
        setMyTutor(t);
        if (!t.chosen && t.options.length > 1) setTutorPickerOpen(true);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isOpen, isStudent]);

  const pickTutor = async (face: TutorFaceChoice | null) => {
    setTutorSaving(face?.id || 'school');
    try {
      await setMyTutorFace(face ? face.id : null);
      setMyTutor(await fetchMyTutorFace());
      setTutorPickerOpen(false);
    } catch (err) {
      toast.error('Could not save your tutor', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setTutorSaving(null);
    }
  };

  // P3: the partner demo's bar folds into a side tab while the call is open (components/DemoBar.tsx).
  useEffect(() => {
    if (!isOpen) return;
    markLiveCall(true);
    return () => markLiveCall(false);
  }, [isOpen]);

  if (!isOpen) return null;

  // liveTimeUsed: this call's clock, today's totals (read when the call started, plus this call) and the warning
  // before the call's maximum length (none without a maximum).
  const callUnderway = !loading && (provider === 'anam' || provider === 'voice');
  const callSeconds = callStartedAt ? Math.max(0, (clockNow - callStartedAt) / 1000) : 0;
  const todayMinutes = callUsage ? Math.floor((callUsage.secondsUsedToday + callSeconds) / 60) : null;
  const callsLeft = callUsage ? Math.max(0, callUsage.callsLeftToday - (callUnderway ? 1 : 0)) : null;
  const endsIn = callUsage?.maxCallSeconds ? callUsage.maxCallSeconds - callSeconds : null;
  const showEnding = !!features.timeUsed && callUnderway && endsIn !== null && endsIn <= CALL_END_WARNING_SECONDS;
  // smartScreen: the board takes the Visual Aid's place for the whole call: on the left of the tutor (the tutor points
  // that way), below a small tutor on a phone. The tutor's video keeps the room's shape (desktop 1240:1080, phone square).
  const smart = !!features.smartScreen && (provider === 'voice' || provider === 'anam');
  const board = {
    html: artifactHtml && artifactHtml !== DRAWING_PLACEHOLDER ? artifactHtml : null,
    drawing: artifactHtml === DRAWING_PLACEHOLDER,
    revealed: boardRevealed,
  };

  return (
    <>
    {tutorPickerOpen && myTutor && (
      <FaceGallery
        title="Choose your tutor"
        subtitle="Pick the face you'd like to learn with. The voice matches the face."
        faces={myTutor.options}
        selectedIds={myTutor.chosen && myTutor.current ? [myTutor.current.avatarId] : []}
        busyId={tutorSaving}
        onPick={pickTutor}
        onClose={() => setTutorPickerOpen(false)}
        extraAction={{
          label: myTutor.chosen ? "Use my school's tutor" : 'Skip for now',
          onClick: () => (myTutor.chosen ? void pickTutor(null) : setTutorPickerOpen(false)),
        }}
      />
    )}
    <div className={`fixed inset-0 z-[120] flex items-center justify-center ${smart ? 'p-0 sm:p-4' : 'p-4'} bg-black/70 backdrop-blur-sm`}>
      {/* smartScreen: the whole phone screen (the board needs the room). */}
      <div className={`relative w-full max-w-7xl ${smart ? 'h-full sm:h-[90vh] sm:rounded-3xl' : 'h-[90vh] rounded-3xl'} bg-slate-900 overflow-hidden shadow-2xl border border-white/10 flex flex-col`}>

        {/* Header */}
        <div className={`flex items-center justify-between px-5 ${smart ? 'py-2 sm:py-4' : 'py-4'} border-b border-white/10 shrink-0`}>
          <div>
            <p className="text-white font-bold text-sm">Enara AI Tutor</p>
            <p className="text-slate-400 text-xs">
              {lessonTitle}
              {/* liveMute: never "Listening…" while the learner's microphone is off. */}
              {/* No microphone: never "Listening…" either. */}
              {((features.mute && micMuted) || noMic) && status === 'Listening…' ? ' · Microphone off · الميكروفون مُغلَق' : status ? ` · ${status}` : ''}
            </p>
          </div>
          <button
            onClick={() => void handleClose()}
            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-all"
          >
            <X size={18} />
          </button>
        </div>

        {teacherPreparing && (
          <div role="status" aria-live="polite" data-testid="teacher-preparing" className="shrink-0 flex items-center justify-center gap-2 px-4 py-1.5 bg-slate-800 border-b border-teal-400/30 text-white text-xs sm:text-sm">
            <Loader2 size={16} className="animate-spin text-teal-400" />
            <span lang="ar" dir="rtl">المدرّس بيجهّز…</span>
            <span className="text-slate-300">· Your teacher is getting ready…</span>
          </div>
        )}

        {/* Call controls, each behind its own switch (video or voice-only call; the backup video has its own) */}
        {(features.mute || features.captions || features.timeUsed) && (provider === 'anam' || provider === 'voice') && (
          <div className={`flex flex-wrap items-center gap-2 ${smart ? 'px-3 sm:px-5 py-1.5 sm:py-2' : 'px-5 py-2'} border-b border-white/10 shrink-0`} role="group" aria-label="Call controls · أدوات المكالمة">
            {features.mute && (<>
            <button
              type="button"
              data-testid="live-mic-toggle"
              data-state={micMuted || noMic ? 'off' : 'on'}
              // No microphone: the button tries the microphone again (as the notice's button does).
              onClick={noMic ? () => void retryMic() : toggleMic}
              aria-label={micMuted || noMic
                ? 'Microphone off: the tutor cannot hear you. Turn it on · الميكروفون مُغلَق: لا يسمعك المعلّم. شغِّله'
                : 'Microphone on: the tutor can hear you. Turn it off · الميكروفون يعمل: يسمعك المعلّم. أغلِقه'}
              className={`flex items-center gap-2 h-9 px-3 rounded-lg text-xs font-bold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-300 ${
                micMuted || noMic ? 'bg-rose-600 text-white hover:bg-rose-500' : 'bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              {micMuted || noMic ? <MicOff size={16} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
              <span className={smart ? 'hidden sm:inline' : undefined}>{micMuted || noMic ? 'Microphone off' : 'Microphone on'}</span>
              <span lang="ar" dir="rtl" className={smart ? 'hidden sm:inline' : undefined}>{micMuted || noMic ? 'الميكروفون مُغلَق' : 'الميكروفون يعمل'}</span>
            </button>
            <button
              type="button"
              data-testid="live-voice-toggle"
              data-state={voiceMuted ? 'off' : 'on'}
              onClick={toggleVoice}
              aria-label={voiceMuted
                ? 'Tutor voice off: you cannot hear the tutor. Turn it on · صوت المعلّم مكتوم: لا تسمع المعلّم. شغِّله'
                : 'Tutor voice on: you can hear the tutor. Turn it off · صوت المعلّم يعمل: تسمع المعلّم. اكتمه'}
              className={`flex items-center gap-2 h-9 px-3 rounded-lg text-xs font-bold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-300 ${
                voiceMuted ? 'bg-rose-600 text-white hover:bg-rose-500' : 'bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              {voiceMuted ? <VolumeX size={16} aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}
              <span className={smart ? 'hidden sm:inline' : undefined}>{voiceMuted ? 'Tutor voice off' : 'Tutor voice on'}</span>
              <span lang="ar" dir="rtl" className={smart ? 'hidden sm:inline' : undefined}>{voiceMuted ? 'صوت المعلّم مكتوم' : 'صوت المعلّم يعمل'}</span>
            </button>
            </>)}
            {features.captions && (
              <button
                type="button"
                data-testid="live-captions-toggle"
                data-state={captionsOn ? 'on' : 'off'}
                onClick={toggleCaptions}
                aria-label={captionsOn
                  ? 'Captions on: the tutor’s words and yours are written on the screen. Turn them off · التسميات التوضيحية مُفعَّلة: تُكتب كلمات المعلّم وكلماتك على الشاشة. أوقِفها'
                  : 'Captions off. Turn them on to see the tutor’s words and yours written on the screen · التسميات التوضيحية مُتوقِّفة. فعِّلها لترى كلمات المعلّم وكلماتك مكتوبةً على الشاشة'}
                className={`flex items-center gap-2 h-9 px-3 rounded-lg text-xs font-bold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-300 ${
                  captionsOn ? 'bg-teal-600 text-white hover:bg-teal-500' : 'bg-white/10 text-white hover:bg-white/20'
                }`}
              >
                {captionsOn ? <Captions size={16} aria-hidden="true" /> : <CaptionsOff size={16} aria-hidden="true" />}
                <span className={smart ? 'hidden sm:inline' : undefined}>{captionsOn ? 'Captions on' : 'Captions off'}</span>
                <span lang="ar" dir="rtl" className={smart ? 'hidden sm:inline' : undefined}>{captionsOn ? 'التسميات التوضيحية مُفعَّلة' : 'التسميات التوضيحية مُتوقِّفة'}</span>
              </button>
            )}
            {features.timeUsed && (
              <>
              {/* Phone (owner, 7 Dec 2026): one short line next to the buttons instead of two long ones under them. */}
              {smart && (
                <p aria-hidden="true" className="sm:hidden ml-auto m-0 text-[11px] leading-tight text-slate-300 text-right tabular-nums">
                  {clock(callSeconds)}{callsLeft !== null && <> · {callsLeft} left · <span lang="ar" dir="rtl">متبقية {callsLeft}</span></>}
                </p>
              )}
              <div data-testid="live-call-usage" className={`ml-auto text-[11px] sm:text-xs leading-tight text-slate-300 text-right ${smart ? 'hidden sm:block' : ''}`}>
                <p className="m-0">
                  This call <span data-testid="live-call-clock">{clock(callSeconds)}</span>
                  {todayMinutes !== null && <> · Today <span data-testid="live-call-today">{todayMinutes}</span> min</>}
                  {callsLeft !== null && <> · Calls left today <span data-testid="live-call-left">{callsLeft}</span></>}
                </p>
                <p className="m-0" lang="ar" dir="rtl">
                  هذه المكالمة {clock(callSeconds)}
                  {todayMinutes !== null && <> · اليوم {todayMinutes} دقيقة</>}
                  {callsLeft !== null && <> · المكالمات المتبقية اليوم: {callsLeft}</>}
                </p>
              </div>
              </>
            )}
          </div>
        )}

        {/* No microphone: a small notice (the call goes on; the learner types), with "Try the microphone again". */}
        {noMic && (provider === 'anam' || provider === 'voice') && (
          <MicOffNotice
            problem={noMic}
            retrying={micRetrying}
            onRetry={() => void retryMic()}
            extra={noMic === 'blocked_in_frame' ? (
              <OpenInNewTab
                target={newTabTarget}
                feature="avatar"
                arabic
                label="Open in a new tab · افتح في علامة تبويب جديدة"
                className="h-8 px-3 rounded-lg bg-teal-600 hover:bg-teal-500 text-white font-semibold disabled:opacity-60"
              />
            ) : undefined}
          />
        )}

        {yourTurn && a11y?.visualAlerts && !showEnding && (
          <div data-testid="a11y-your-turn" role="status" className="a11y-alert flex items-center gap-3 px-5 py-2 bg-sky-400 text-slate-900 text-sm font-bold shrink-0">
            <Mic size={16} aria-hidden="true" />
            <span lang="en">Your turn: speak or type your answer.</span>
            <span aria-hidden="true">·</span>
            <span lang="ar" dir="rtl">دورك: تكلّم أو اكتب إجابتك.</span>
          </div>
        )}

        {showEnding && endsIn !== null && (
          <div data-testid="live-call-ending" data-a11y-alert={a11y?.visualAlerts ? 'on' : undefined} className={`${a11y?.visualAlerts ? 'a11y-alert ' : ''}flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2 bg-amber-400 text-slate-900 text-sm font-bold shrink-0`}>
            <Clock size={16} aria-hidden="true" />
            {endsIn > 0 ? (
              <>
                <span role="alert">
                  About 2 minutes left in this call. · <span lang="ar" dir="rtl">تبقّت دقيقتان تقريبًا على نهاية هذه المكالمة.</span>
                </span>
                <span aria-hidden="true" data-testid="live-call-ending-clock">{clock(endsIn)}</span>
              </>
            ) : (
              <span role="alert">
                This call has reached its maximum length. Start a new call to continue. · <span lang="ar" dir="rtl">بلغت هذه المكالمة حدَّها الأقصى. ابدأ مكالمة جديدة للمتابعة.</span>
              </span>
            )}
          </div>
        )}

        {/* Accessibility (typeInsteadOfSpeaking): a typed answer goes to the tutor like something said. The smart board has its own box. */}
        {(a11y?.typeInsteadOfSpeaking || a11y?.symbolBoard) && callUnderway && !smart && <A11yTypedAnswer onAnswer={answerTyped} typed={!!a11y?.typeInsteadOfSpeaking} />}

        {/* Body */}
        <div className={`flex-1 relative flex flex-col ${smart ? 'bg-[#071530] lg:flex-row-reverse' : `bg-black ${expressiveUi?.panel === 'left' ? 'lg:flex-row-reverse' : 'lg:flex-row'}`} overflow-hidden`}>

          {!languageChoice && !loading && !error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 text-white z-20 bg-black">
              {myTutor && (
                <div className="flex items-center gap-4 bg-white/5 border border-white/10 rounded-xl px-4 py-3">
                  {myTutor.current?.imageUrl ? (
                    <img src={myTutor.current.imageUrl} alt="" className="w-14 h-16 rounded-lg object-cover" />
                  ) : (
                    <img src="/tutor/default-head.jpg" alt="" className="w-14 h-16 rounded-lg object-cover" />
                  )}
                  <div className="text-left">
                    <p className="text-xs text-slate-400 m-0">Your tutor</p>
                    <p className="font-bold m-0">{myTutor.current?.name || "Your school's tutor"}</p>
                  </div>
                  {myTutor.options.length > 1 && (
                    <button
                      onClick={() => setTutorPickerOpen(true)}
                      className="ml-2 px-3 h-9 rounded-md border border-white/20 text-sm font-semibold hover:bg-white/10"
                    >
                      Change
                    </button>
                  )}
                </div>
              )}
              {/* No language choice: the tutor follows whichever language the
                  student speaks. The click also lets the browser play sound. */}
              {/* liveTimeUsed: no calls left today: the button says so instead of a failed start. */}
              {noCallsLeft(startUsage) ? (
                <button
                  type="button"
                  disabled
                  data-testid="live-start-no-calls"
                  className="px-8 py-3 bg-slate-700 text-slate-200 text-base font-bold rounded-xl cursor-not-allowed"
                >
                  {NO_CALLS_LEFT.en} · <span lang="ar" dir="rtl">{NO_CALLS_LEFT.ar}</span>
                </button>
              ) : (
              <button
                onClick={() => {
                  unlockAudio();
                  // The mic probe runs before the call (and its SDKs) start. No microphone (or a refused one): the call starts
                  // anyway and the learner types (owner, 7 Dec 2026).
                  void mic.check().then((status) => {
                    setNoMic(status === 'ok' ? null : status);
                    if (status !== 'ok') mic.clear();
                    setLanguageChoice('auto');
                  });
                }}
                className="px-8 py-3 bg-teal-600 hover:bg-teal-500 text-white text-base font-bold rounded-xl transition-all"
              >
                Start call
              </button>
              )}
              <LiveUsageLine usage={startUsage} className="text-slate-300 text-center max-w-md px-4" />
              <p className="text-sm text-slate-400 m-0">
                Speak English or Arabic. <span dir="rtl">تكلم عربي أو إنجليزي</span>
              </p>
              {mic.problem && (
                <div className="max-w-md w-full px-4">
                  <MicProblemNotice problem={mic.problem} feature="avatar" arabic tone="dark" target={newTabTarget} />
                </div>
              )}
            </div>
          )}

          {loading && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-white z-20 bg-black/60">
              <Loader2 size={32} className="animate-spin text-teal-400" />
              <p className="text-sm text-slate-400">{status || 'Starting session...'}</p>
            </div>
          )}

          {error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 text-white z-30 bg-black">
              <AlertCircle size={32} className="text-rose-400" />
              {mic.problem && !noMic ? (
                <div className="max-w-md w-full px-4">
                  <MicProblemNotice problem={mic.problem} feature="avatar" arabic tone="dark" target={newTabTarget} />
                </div>
              ) : (
                <p className="text-sm text-slate-400">{error}</p>
              )}
              <button
                disabled={loading || Date.now() < retryWaitUntil}
                onClick={() => {
                  const until = Date.now() + 5000;
                  setRetryWaitUntil(until);
                  setTimeout(() => setRetryTick((n) => n + 1), 5000);
                  // Probe the mic again first; without one the call still starts (the learner types).
                  void mic.check().then((status) => {
                    setNoMic(status === 'ok' ? null : status);
                    if (status !== 'ok') mic.clear();
                    void start(languageChoice && languageChoice !== 'auto' ? languageChoice : undefined);
                  });
                }}
                className="flex items-center gap-2 px-5 py-2.5 bg-teal-600 hover:bg-teal-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-bold rounded-xl transition-all"
              >
                <RefreshCw size={14} /> Try Again
              </button>
            </div>
          )}

          <div
            ref={videoFrameRef}
            data-testid="live-avatar-frame"
            data-layout={smart ? 'smart-screen' : undefined}
            className={`relative transition-all duration-500 shrink-0 ${
              smart ? 'flex flex-row justify-center lg:justify-start lg:flex-col gap-2 lg:gap-3 p-2 lg:p-3 lg:ps-0 h-[200px] sm:h-[220px] lg:h-full w-full lg:w-[34%]'
                : artifactHtml ? 'h-[38%] lg:h-full w-full lg:w-[34%]' : 'h-full w-full'
            }`}
          >
            {/* smartScreen: the tutor's video in its own box (the room's shape); otherwise this wrapper adds nothing. */}
            <div
              data-testid={smart ? 'live-avatar-video' : undefined}
              className={smart ? 'relative shrink-0 h-full aspect-square lg:h-auto lg:w-full lg:aspect-[1240/1080] rounded-xl overflow-hidden bg-slate-900' : 'contents'}
            >
            {/* liveRolePlay: the scene card, in a corner of the tutor's video (never over the Visual Aid; collapsed on a phone). */}
            <RolePlaySceneCard card={scene} defaultLang={languageChoice === 'arabic' ? 'ar' : 'en'} />
            {/* avatarLiveTutor: the room's teacher (video and voice), over the voice card once both have arrived. */}
            {provider === 'voice' && roomOn && (
              <div ref={roomBoxRef} data-testid="live-avatar-room" data-teacher={roomTeacher ? 'here' : 'away'} className={`absolute inset-0 bg-black ${roomTeacher ? '' : 'hidden'}`} />
            )}
            {provider === 'voice' && !(roomOn && roomTeacher) && (
              <div className={`w-full h-full flex flex-col items-center justify-center bg-slate-900 text-center ${smart ? 'gap-2 px-2' : 'gap-4 px-6'}`}>
                {/* smartScreen (owner, 7 Dec 2026): until the live video arrives, the tile shows the default teacher's still (head and
                    shoulders, the same framing as the live video) instead of the logo; a chosen character keeps its own picture. */}
                {smart && !myTutor?.current?.imageUrl ? (
                  <>
                    <img src="/tutor/default-head.jpg" alt="" data-testid="live-avatar-still" className="absolute inset-0 w-full h-full object-cover" />
                    <span className="absolute bottom-1.5 inset-x-1.5 text-center text-[11px] leading-tight text-white bg-black/55 rounded-md px-1.5 py-1">
                      {roomOn ? <>Video connecting… · <span lang="ar" dir="rtl">جاري توصيل الفيديو…</span></> : <>Voice only · <span lang="ar" dir="rtl">صوت فقط</span></>}
                    </span>
                  </>
                ) : myTutor?.current?.imageUrl ? (
                  <img src={myTutor.current.imageUrl} alt="" className={`${smart ? 'w-16 h-16 lg:w-24 lg:h-24' : 'w-28 h-28'} rounded-full object-cover border border-teal-400/40`} />
                ) : (
                  <div className={`${smart ? 'w-16 h-16 lg:w-24 lg:h-24' : 'w-28 h-28'} rounded-full bg-teal-600/20 border border-teal-400/40 grid place-items-center`}>
                    <EnaraMark className="w-12 h-12 text-teal-300" />
                  </div>
                )}
                <p className={`text-white font-bold ${smart ? 'hidden lg:block' : ''}`}>{myTutor?.current?.name || 'Enara tutor'} · voice</p>
                <p className={`text-slate-300 text-sm max-w-xs ${smart ? 'hidden lg:block' : ''}`}>
                  {roomOn
                    ? 'Your tutor’s video is on its way. Until it arrives, your tutor talks by voice. Everything else works as usual.'
                    : "The video avatar can't connect right now, so your tutor is talking without a face. Everything else works as usual."}
                </p>
              </div>
            )}

            {provider === 'anam' && (
              <video
                id="enara-anam-video"
                autoPlay
                playsInline
                className="w-full h-full object-cover object-[center_25%] bg-black"
              />
            )}


            </div>

            {/* liveCaptions: the last few lines, inside the tutor's pane (never over the visual aid), in the call's language.
                smartScreen: under the tutor's video (next to it on a phone), not over it. */}
            {features.captions && captionsOn && (provider === 'anam' || provider === 'voice') && (() => {
              const lead = [...captions].reverse().find((l) => l.who === 'tutor') ?? captions[captions.length - 1];
              const arabic = !!lead && languageOfText(lead.text) === 'arabic';
              return (
                <div
                  data-testid="live-captions"
                  role="log"
                  aria-live="polite"
                  aria-label={arabic ? 'التسميات التوضيحية' : 'Captions'}
                  dir={arabic ? 'rtl' : 'ltr'}
                  lang={arabic ? 'ar' : 'en'}
                  className={`${smart
                    ? "relative flex-1 min-h-0 min-w-0 bg-[#0b1f42] px-3 py-2 lg:px-4 lg:py-3 text-[13px] lg:text-base before:content-[''] before:absolute before:inset-x-0 before:top-0 before:h-[2.8em] before:z-[1] before:rounded-t-xl before:bg-gradient-to-b before:from-[#0b1f42] before:via-[#0b1f42]/80 before:to-transparent"
                    : 'absolute inset-x-2 bottom-2 sm:inset-x-6 sm:bottom-4 z-10 max-h-[60%] bg-black/75 px-3 py-2 text-sm sm:text-base'
                  } overflow-hidden flex flex-col justify-end gap-1 rounded-xl text-white leading-snug pointer-events-none`}
                >
                  {captions.length === 0 ? (
                    <p className="m-0 text-xs text-slate-300">Captions will appear here · <span lang="ar" dir="rtl">ستظهر التسميات التوضيحية هنا</span></p>
                  ) : (
                    captions.map((line) => (
                      <p key={line.id} data-testid="live-caption-line" data-who={line.who} className="m-0">
                        <span className={`font-bold ${line.who === 'tutor' ? 'text-teal-300' : 'text-amber-200'}`}>
                          {line.who === 'tutor' ? (arabic ? 'المعلّم' : 'Tutor') : arabic ? 'أنت' : 'You'}
                          {': '}
                        </span>
                        <span dir="auto" data-testid="live-caption-text">
                          {line.text.length > CAPTION_CHARS ? `…${line.text.slice(-CAPTION_CHARS).replace(/^\S*\s/, '')}` : line.text}
                        </span>
                      </p>
                    ))
                  )}
                </div>
              );
            })()}

            {provider === 'tavus' && tavusUrl && (
              <iframe
                src={tavusUrl}
                allow="camera; microphone; autoplay; display-capture"
                className="w-full h-full border-0"
                title="Enara AI Tutor"
              />
            )}
          </div>

          {/* smartScreen: the board (a drawing goes onto it instead of the Visual Aid panel). */}
          {smart && (
            <SmartScreen
              board={board}
              lang={anamLanguageRef.current === 'arabic' ? 'ar' : 'en'}
              listening={status === 'Listening…' && !micMuted && !noMic}
              onAnswer={answerTyped}
              className="flex-1 m-2 mt-0 lg:m-3"
            />
          )}

          {/* Visual artifact panel */}
          {artifactHtml && !smart && (
            <div
              data-testid="visual-aid-panel"
              data-panel-side={expressiveUi?.panel ?? 'right'}
              className={`flex-1 min-h-0 min-w-0 bg-white transition-all duration-500 flex flex-col ${lookPulse ? 'ring-4 ring-inset ring-teal-400 animate-pulse' : ''}`}
            >
              <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 shrink-0">
                <p className="text-slate-700 font-semibold text-sm">
                  Visual Aid
                  {lookPulse && (
                    <span data-testid="visual-aid-look" className="ml-2 px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 text-xs font-bold">
                      Look here · <span dir="rtl">انظر هنا</span>
                    </span>
                  )}
                </p>
                <button
                  onClick={() => setArtifactHtml(null)}
                  aria-label="Close visual aid"
                  className="p-1 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-slate-700 transition-all"
                >
                  <X size={14} />
                </button>
              </div>
              <div className="flex-1 min-h-0">
                <iframe
                  srcDoc={artifactHtml}
                  className="w-full h-full border-0"
                  sandbox=""
                  title="Visual Aid"
                />
              </div>
            </div>
          )}

        </div>
      </div>
    </div>
    </>
  );
};

/** Accessibility: the typed answer bar of a live call (no smart board), both languages. Week 2: the symbol board above it (set by
 * the teacher); its sentence is sent as the answer. */
function A11yTypedAnswer({ onAnswer, typed = true }: { onAnswer: (text: string) => void; typed?: boolean }) {
  const [text, setText] = useState('');
  const send = () => {
    const t = text.trim();
    if (!t) return;
    onAnswer(t);
    setText('');
  };
  return (
    <>
    <SymbolBoard wrapClass="px-4 pt-2 bg-slate-800 shrink-0" onSend={onAnswer} dark testId="a11y-live-symbol-board" maxHeight="max-h-48" />
    {typed && <form data-testid="a11y-live-typed" className="flex items-center gap-2 px-4 py-2 bg-slate-800 shrink-0" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <input data-testid="a11y-live-typed-input" value={text} onChange={(e) => setText(e.target.value)} dir="auto"
        aria-label="Type your answer · اكتب إجابتك" placeholder="Type your answer · اكتب إجابتك"
        className="h-10 min-w-0 flex-1 rounded-lg bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-300" />
      <button type="submit" data-testid="a11y-live-typed-send" className="h-10 rounded-lg bg-teal-600 px-4 text-sm font-semibold text-white hover:bg-teal-500">
        <span lang="en">Send</span> · <span lang="ar">إرسال</span>
      </button>
    </form>}
    </>
  );
}
