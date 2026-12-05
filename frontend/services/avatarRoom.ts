// avatarLiveTutor: the live call's avatar room on the avatar gateway (LiveKit), watched with a subscribe-only viewer token.
// The teacher is the participant "teacher" with a video and an audio track; it says {"t":"say","on":true|false} over data
// messages. Loaded only when a call has a room (a dynamic import), so no other page pays for LiveKit.
import { Room, RoomEvent, Track, type Participant, type RemoteTrack } from 'livekit-client';

export interface AvatarRoomInfo { url: string; token: string }

export interface AvatarRoomEvents {
  /** The teacher's video and audio are both here (true), or one of them went away / the teacher left (false). */
  onTeacher(ready: boolean): void;
  /** The teacher started or stopped saying a sentence (its data messages). */
  onSaying?(on: boolean): void;
  /** The room connection ended (not by disconnect()). */
  onDisconnected?(): void;
}

export interface AvatarRoomHandle {
  setMuted(muted: boolean): void;
  disconnect(): void;
}

const TEACHER = 'teacher';

/** Joins the room; the teacher's video and audio elements go into the box the call shows (created when they arrive). */
export async function joinAvatarRoom(info: AvatarRoomInfo, box: () => HTMLElement | null, events: AvatarRoomEvents): Promise<AvatarRoomHandle> {
  const room = new Room({ adaptiveStream: true });
  const elements = new Set<HTMLMediaElement>();
  let muted = false;
  let video = false;
  let audio = false;
  let ready = false;
  let leaving = false;
  const update = () => {
    const now = video && audio;
    if (now === ready) return;
    ready = now;
    events.onTeacher(now);
  };
  const isTeacher = (p?: Participant) => p?.identity === TEACHER;

  room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub, participant) => {
    if (!isTeacher(participant)) return;
    const el = track.attach();
    el.dataset.teacher = track.kind;
    if (track.kind === Track.Kind.Video) {
      el.className = 'absolute inset-0 w-full h-full object-cover object-[center_25%] bg-black';
      (el as HTMLVideoElement).playsInline = true;
      el.muted = true;
      video = true;
    } else if (track.kind === Track.Kind.Audio) {
      el.muted = muted;
      audio = true;
    }
    elements.add(el);
    box()?.appendChild(el);
    update();
  });
  room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, _pub, participant) => {
    if (!isTeacher(participant)) return;
    for (const el of track.detach()) {
      elements.delete(el);
      el.remove();
    }
    if (track.kind === Track.Kind.Video) video = false;
    if (track.kind === Track.Kind.Audio) audio = false;
    update();
  });
  room.on(RoomEvent.ParticipantDisconnected, (participant) => {
    if (!isTeacher(participant)) return;
    video = false;
    audio = false;
    update();
  });
  room.on(RoomEvent.DataReceived, (payload: Uint8Array, participant) => {
    if (!isTeacher(participant)) return;
    try {
      const msg = JSON.parse(new TextDecoder().decode(payload)) as { t?: unknown; on?: unknown };
      if (msg.t === 'say' && typeof msg.on === 'boolean') events.onSaying?.(msg.on);
    } catch {
      // not ours
    }
  });
  room.on(RoomEvent.Disconnected, () => {
    video = false;
    audio = false;
    update();
    if (!leaving) events.onDisconnected?.();
  });

  await room.connect(info.url, info.token, { autoSubscribe: true });
  // Autoplay: the call starts from the learner's click; if the browser still holds the sound back, the next tap starts it.
  try {
    await room.startAudio();
  } catch {
    // retried below
  }
  if (!room.canPlaybackAudio) {
    const resume = () => void room.startAudio().catch(() => {});
    document.addEventListener('pointerdown', resume, { once: true });
  }

  return {
    setMuted(m: boolean) {
      muted = m;
      for (const el of elements) if (el.dataset.teacher === 'audio') el.muted = m;
    },
    disconnect() {
      leaving = true;
      for (const el of elements) el.remove();
      elements.clear();
      void room.disconnect().catch(() => {});
    },
  };
}
