import { Schema, model, Document } from 'mongoose';

// A live-avatar call: which lesson it is about and which voice it speaks. Kept
// server-side so the browser only holds the session id.
export interface IAvatarSession extends Document {
  id: string;
  userId: string;
  studentId?: string;
  courseId?: string;
  lessonId?: string;
  lessonTitle?: string;
  subject?: string;
  language: 'english' | 'arabic';
  // Set when the student explicitly asks for a language ("speak Arabic"); replies
  // stay in it whatever language they then speak, until they ask for the other.
  pinnedLanguage?: 'english' | 'arabic';
  // The chosen face's gender; the tutor's voice matches it.
  voiceGender?: 'woman' | 'man';
  // 'server': ENARA listens and speaks; 'avatar': the video tutor does both.
  speech?: 'server' | 'avatar';
  avatarId?: string;
  // Latest visual aid for the side panel; replaced after each answer that needs one.
  artifactHtml?: string;
  // Visuals drawn in this call (asked for, chosen by the tutor, or the automatic first one).
  visualsShown?: number;
  // Student turns so far, the turn the last visual was drawn on, and a counter
  // so only the newest visual is saved (an older, slower one never overwrites it).
  turnCount?: number;
  lastVisualTurn?: number;
  visualSeq?: number;
  // Tutor-started turns are free; these bound them. The opening happens once;
  // each opening or paid turn allows up to two nudges.
  openingUsed?: boolean;
  freeNudgesLeft?: number;
  // Characters spoken with ElevenLabs in this call (capped per call).
  spokenChars?: number;
  endedAt?: Date;
  // Usage metering (services/avatarUsage.ts). Tenant and role are copied from
  // the authenticated user at start. lastActivityAt is the latest server-seen
  // request for the call. usageEndAt/usageEndBasis are frozen once by the first
  // finalizer; usageFinalizedAt is set after the ledger row is stored.
  institutionId?: string;
  role?: string;
  lastActivityAt?: Date;
  usageEndAt?: Date;
  usageEndBasis?: 'explicit_end' | 'last_activity' | 'none';
  usageFinalizedAt?: Date;
  // Browser heartbeats while the Anam stream is connected (evidence of a live
  // connection, not Anam's billing record) and Anam's own session ids, kept
  // for reconciling against Anam account usage. Ids only, no content.
  lastHeartbeatAt?: Date;
  providerSessionIds?: string[];
  // Deletion time. Unset until usage is finalized, so a call is never deleted
  // before it is metered (see services/avatarUsage.ts).
  retentionExpiresAt?: Date;
  // avatarSpeaking: the last pronunciation feedback (summary and focus words only; the audio is never stored) and recent reply latencies (ms).
  lastPronunciation?: { summary: string; words: string[]; at: Date };
  latencyMs?: number[];
  // liveExpressive: the call's Director Notes band, and whether Anam took Cara 4.1 Express (false: today's call).
  expressive?: { on: boolean; band?: 'adult' | 'teen' | 'child'; cara4?: boolean };
  // avatarLiveTutor: the avatar gateway's room for this call (the room name only; the viewer token goes to the browser once and is not kept),
  // the next sentence number for it (increasing across the call), the barge-in count (a reply started before the latest barge-in sends
  // nothing more), the teacher starts ("avs": at the call's start and each time the teacher left) and the last one, and how many
  // replies fell back to local TTS.
  avatarRoom?: string;
  // Whose avatar time this call is: Anam's video tutor, or our own (the gateway's teacher, or a voice-only lesson: no Anam on the server).
  avatarProvider?: 'anam' | 'avatar_gateway';
  voiceOnly?: boolean;
  avatarSeq?: number;
  avatarEpoch?: number;
  avatarStarts?: number;
  avatarStartedAt?: Date;
  // The last teacher start's outcome ('busy': all the gateway's teachers were in lessons; 'limited': the room's starts this hour).
  avatarTeacher?: 'ok' | 'busy' | 'limited' | 'failed';
  // smartScreen: the teacher video's shape asked for this call ("1:1" on a phone), sent again with every restart.
  avatarAspect?: string;
  // smartScreen proof lessons: this call has the board although the switch is off (ciSmartScreenOverride), and its last drawing's
  // record (which model drew it and how long it took), shown to that test call only.
  smartScreenTest?: boolean;
  boardLog?: { model: string; by: 'primary' | 'fallback' | 'none'; ms: number; firstMs?: number; kind: string; parts: number; question?: string };
  avatarFallbacks?: number;
  createdAt: Date;
}

const avatarSessionSchema = new Schema<IAvatarSession>(
  {
    id: { type: String, required: true, unique: true },
    userId: { type: String, required: true, index: true },
    studentId: String,
    courseId: String,
    lessonId: String,
    lessonTitle: String,
    subject: String,
    language: { type: String, enum: ['english', 'arabic'], default: 'english' },
    artifactHtml: String,
    visualsShown: { type: Number, default: 0 },
    turnCount: { type: Number, default: 0 },
    lastVisualTurn: Number,
    visualSeq: { type: Number, default: 0 },
    pinnedLanguage: { type: String, enum: ['english', 'arabic'] },
    voiceGender: { type: String, enum: ['woman', 'man'] },
    speech: { type: String, enum: ['server', 'avatar'] },
    avatarId: String,
    openingUsed: { type: Boolean, default: false },
    freeNudgesLeft: { type: Number, default: 0 },
    spokenChars: { type: Number, default: 0 },
    endedAt: Date,
    institutionId: String,
    role: String,
    lastActivityAt: Date,
    usageEndAt: Date,
    usageEndBasis: { type: String, enum: ['explicit_end', 'last_activity', 'none'] },
    usageFinalizedAt: Date,
    lastHeartbeatAt: Date,
    providerSessionIds: { type: [String], default: undefined },
    retentionExpiresAt: Date,
    lastPronunciation: { type: new Schema({ summary: String, words: [String], at: Date }, { _id: false }), default: undefined },
    latencyMs: { type: [Number], default: undefined },
    expressive: { type: new Schema({ on: Boolean, band: { type: String, enum: ['adult', 'teen', 'child'] }, cara4: Boolean }, { _id: false }), default: undefined },
    avatarRoom: String,
    avatarProvider: { type: String, enum: ['anam', 'avatar_gateway'] },
    voiceOnly: Boolean,
    avatarSeq: Number,
    avatarEpoch: Number,
    avatarStarts: Number,
    avatarStartedAt: Date,
    avatarTeacher: { type: String, enum: ['ok', 'busy', 'limited', 'failed'] },
    avatarAspect: String,
    smartScreenTest: Boolean,
    boardLog: { type: Object, default: undefined },
    avatarFallbacks: Number,
  },
  { timestamps: true }
);

// Deleted once retentionExpiresAt passes, which is set only after the call's
// usage is metered. (Replaces a 24 h TTL on createdAt that could delete a call
// before it was metered; migration 2026-10-29-avatar-session-retention.)
avatarSessionSchema.index({ retentionExpiresAt: 1 }, { expireAfterSeconds: 0 });

export const AvatarSession = model<IAvatarSession>('AvatarSession', avatarSessionSchema);
