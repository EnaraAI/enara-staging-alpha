// Marking bot: the Mongo store (collections marking_bot_*). The bot keeps its own small records: a teacher here has no school account
// yet, so the platform's classes and students (institution-scoped) do not fit; they can be linked when the teacher makes an account.
// No answer text is stored, except a paper waiting for "whose paper is this?" (removed once answered; chats expire after 90 days idle).
import { Schema, model, models, type Model } from 'mongoose';
import type { BotStore, ChatRec, ClassRec, ExamRec, PendingPaper, QueuedPaper, ResultRec } from './types';

const IDLE_TTL_S = 90 * 24 * 3600;

const chatSchema = new Schema<ChatRec & { updatedAt?: Date }>(
  {
    key: { type: String, required: true, unique: true },
    channel: { type: String, required: true },
    chatId: { type: String, required: true },
    step: { type: String, default: 'idle' },
    draft: { type: Schema.Types.Mixed, default: {} },
    openExamId: String,
    papersUsed: { type: Number, default: 0 },
    source: String,
    pending: { type: [{ id: String, examId: String, text: String, hint: String, candidates: [Number], _id: false }], default: [] },
  },
  { collection: 'marking_bot_chats', versionKey: false, timestamps: true, minimize: false },
);
chatSchema.index({ updatedAt: 1 }, { expireAfterSeconds: IDLE_TTL_S });

const classSchema = new Schema<ClassRec>(
  { id: { type: String, required: true, unique: true }, chatKey: { type: String, required: true, index: true }, name: String, students: [{ no: Number, name: String, _id: false }], createdAt: Date },
  { collection: 'marking_bot_classes', versionKey: false },
);

const examSchema = new Schema<ExamRec>(
  {
    id: { type: String, required: true, unique: true }, chatKey: { type: String, required: true, index: true }, classId: String, name: String,
    kind: String, lang: String, date: String, question: String, modelAnswer: String, status: { type: String, default: 'open' }, createdAt: Date,
  },
  { collection: 'marking_bot_exams', versionKey: false },
);

const resultSchema = new Schema<ResultRec>(
  {
    examId: { type: String, required: true }, chatKey: { type: String, required: true }, classId: String, studentNo: Number, studentName: String,
    points: Number, max: Number, criteria: [{ id: String, title: String, points: Number, max: Number, reason: String, _id: false }],
    flagged: Boolean, flagReasons: [String], held: Boolean, words: Number, engine: String, updatedAt: Date,
  },
  { collection: 'marking_bot_results', versionKey: false },
);
resultSchema.index({ examId: 1, studentNo: 1 }, { unique: true });
resultSchema.index({ chatKey: 1, classId: 1, studentNo: 1 });

// Papers waiting for Mishkat (queue.ts). The answer text stays only until the paper is marked; a row is gone after 2 days in any case.
const queueSchema = new Schema<QueuedPaper & { lockedUntil?: Date }>(
  {
    id: { type: String, required: true, unique: true }, chatKey: { type: String, required: true, index: true }, channel: String, chatId: String,
    mode: String, examId: String, studentNo: Number, question: String, name: String, text: String, attempts: { type: Number, default: 0 },
    nextAt: { type: Date, required: true }, lockedUntil: Date, createdAt: { type: Date, required: true },
  },
  { collection: 'marking_bot_queue', versionKey: false },
);
queueSchema.index({ nextAt: 1 });
queueSchema.index({ createdAt: 1 }, { expireAfterSeconds: 2 * 24 * 3600 });
const LOCK_MS = 5 * 60_000;

const get = <T>(name: string, schema: Schema<T>): Model<T> => (models[name] as Model<T>) ?? model<T>(name, schema);
export const MarkingBotChat = get('MarkingBotChat', chatSchema);
export const MarkingBotClass = get('MarkingBotClass', classSchema);
export const MarkingBotExam = get('MarkingBotExam', examSchema);
export const MarkingBotResult = get('MarkingBotResult', resultSchema);
export const MarkingBotQueue = get('MarkingBotQueue', queueSchema);

const clean = <T>(doc: unknown): T => { const o = { ...(doc as Record<string, unknown>) }; delete o._id; return o as T; };

export const mongoBotStore: BotStore = {
  async getChat(key) { const d = await MarkingBotChat.findOne({ key }).lean(); return d ? clean<ChatRec>(d) : null; },
  async createChat(chat) { await MarkingBotChat.updateOne({ key: chat.key }, { $setOnInsert: chat }, { upsert: true }); },
  async saveChat(key, f) {
    const $set: Record<string, unknown> = { step: f.step, draft: f.draft };
    if (f.source !== undefined) $set.source = f.source;
    const update: Record<string, unknown> = { $set };
    if (f.openExamId === null) update.$unset = { openExamId: 1 };
    else if (f.openExamId !== undefined) $set.openExamId = f.openExamId;
    await MarkingBotChat.updateOne({ key }, update);
  },
  async addPapersUsed(key, n) { const d = await MarkingBotChat.findOneAndUpdate({ key }, { $inc: { papersUsed: n } }, { new: true }).lean(); return d?.papersUsed ?? n; },
  async pushPending(key, papers: PendingPaper[]) { await MarkingBotChat.updateOne({ key }, { $push: { pending: { $each: papers, $slice: -20 } } }); },
  async removePending(key, id) { await MarkingBotChat.updateOne({ key }, { $pull: { pending: { id } } }); },
  async addClass(c) { await MarkingBotClass.create(c); },
  async getClass(id) { const d = await MarkingBotClass.findOne({ id }).lean(); return d ? clean<ClassRec>(d) : null; },
  async listClasses(chatKey) { return (await MarkingBotClass.find({ chatKey }).sort({ createdAt: 1 }).lean()).map((d) => clean<ClassRec>(d)); },
  async addExam(e) { await MarkingBotExam.create(e); },
  async getExam(id) { const d = await MarkingBotExam.findOne({ id }).lean(); return d ? clean<ExamRec>(d) : null; },
  async listExams(chatKey, limit) { return (await MarkingBotExam.find({ chatKey }).sort({ createdAt: -1 }).limit(limit).lean()).map((d) => clean<ExamRec>(d)); },
  async setExamStatus(id, status) { await MarkingBotExam.updateOne({ id }, { $set: { status } }); },
  async upsertResult(r) {
    const before = await MarkingBotResult.findOneAndUpdate({ examId: r.examId, studentNo: r.studentNo }, { $set: r }, { upsert: true, new: false }).lean();
    return !!before;
  },
  async resultsForExam(examId) { return (await MarkingBotResult.find({ examId }).sort({ studentNo: 1 }).lean()).map((d) => clean<ResultRec>(d)); },
  async resultsForStudent(chatKey, classId, studentNo) { return (await MarkingBotResult.find({ chatKey, classId, studentNo }).lean()).map((d) => clean<ResultRec>(d)); },
  async enqueue(q) { await MarkingBotQueue.create(q); },
  async claimDue(now, limit) {
    const out: QueuedPaper[] = [];
    for (let i = 0; i < limit; i++) {
      const d = await MarkingBotQueue.findOneAndUpdate(
        { nextAt: { $lte: now }, $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: { $lte: now } }] },
        { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) } },
        { sort: { nextAt: 1 }, new: true },
      ).lean();
      if (!d) break;
      const q = clean<QueuedPaper & { lockedUntil?: Date }>(d);
      delete q.lockedUntil;
      out.push(q);
    }
    return out;
  },
  async retryQueued(id, attempts, nextAt) { await MarkingBotQueue.updateOne({ id }, { $set: { attempts, nextAt }, $unset: { lockedUntil: 1 } }); },
  async removeQueued(id) { await MarkingBotQueue.deleteOne({ id }); },
};
