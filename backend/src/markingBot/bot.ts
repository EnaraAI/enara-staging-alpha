// Marking bot core (docs/marking-bot/MARKING_BOT.md): one teacher's conversation, whatever the channel. A teacher saves a class list
// once (each student gets a fixed number), opens a NAMED exam (class, question type, name, question, model answer), and every paper
// sent goes to that open exam only, until it is closed or another is opened; every result shows the exam's name. Results are kept per
// exam and per student number, so one student's papers in several exams never mix. Papers are typed text, PDF, Word or .txt; photos
// get a "coming soon" (handwriting is not read yet). Quick marking (owner, 19 Dec 2026): with no exam open, a paper that carries its
// own question at the top is marked at once, with no class list or exam (the question is remembered for the next papers). A paper's text is kept only while the bot waits to hear whose paper it is.
import type { BotDeps, BotInput, BotOutput, Button, ChatRec, ClassRec, ExamRec, MarkOutcome, PendingPaper, QueuedPaper, ResultRec, Student } from './types';
import { matchStudent, parseRoster, pickFromReply } from './roster';
import { MIN_WORDS_WITHOUT_NAME, parseQuick, quickKind, splitChunks, splitPapers, wordCount, type Paper } from './papers';
import { B, KINDS, T, examLine, historyText, quickResultText, resultText } from './text';
import { QUEUE_RETRY_MS } from './queue';
import path from 'path';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const FILE_TYPES = ['.pdf', '.docx', '.txt'];
const MARK_CONCURRENCY = 3;
const MAX_TEXT = 20_000;
/** The pending-paper marker for quick marking (no exam). */
const QUICK = 'quick';

const say = (text: string, buttons?: Button[][]): BotOutput => (buttons ? { text, buttons } : { text });
const rows = (buttons: Button[], perRow = 2): Button[][] => {
  const out: Button[][] = [];
  for (let i = 0; i < buttons.length; i += perRow) out.push(buttons.slice(i, i + perRow));
  return out;
};
const menu = (chat: ChatRec, hasClass: boolean): Button[][] =>
  chat.openExamId ? [[B.close, B.sheet], [B.exam, B.student]] : hasClass ? [[B.exam, B.cls], [B.exams, B.student]] : [[B.cls]];

export async function handle(input: BotInput, deps: BotDeps): Promise<BotOutput[]> {
  const key = `${input.channel}:${input.chatId}`;
  let chat = await deps.store.getChat(key);
  if (!chat) {
    chat = { key, channel: input.channel, chatId: input.chatId, step: 'idle', draft: {}, papersUsed: 0, pending: [], ...(input.startParam ? { source: input.startParam.slice(0, 64) } : {}) };
    await deps.store.createChat(chat);
  }
  const c = chat;
  const set = async (fields: Partial<Pick<ChatRec, 'step' | 'draft'>> & { openExamId?: string | null }) => {
    const next = { step: fields.step ?? c.step, draft: fields.draft ?? c.draft, ...('openExamId' in fields ? { openExamId: fields.openExamId } : {}) };
    await deps.store.saveChat(key, next);
    c.step = next.step; c.draft = next.draft;
    if ('openExamId' in fields) c.openExamId = fields.openExamId ?? undefined;
  };
  const classes = () => deps.store.listClasses(key);
  const ownClass = async (id: string) => { const x = await deps.store.getClass(id); return x && x.chatKey === key ? x : null; };
  const ownExam = async (id: string) => { const x = await deps.store.getExam(id); return x && x.chatKey === key ? x : null; };
  const cmd = input.command;
  const act = input.action ?? '';

  // Commands and menu buttons work from any step.
  if (cmd === 'start') {
    await set({ step: 'idle', draft: {} });
    if (!c.openExamId) deps.grader.warm();
    return [say(T.welcome(deps.freePapers), menu(c, (await classes()).length > 0))];
  }
  if (cmd === 'help' || act === 'm:help') return [say(T.help, menu(c, (await classes()).length > 0))];
  if (cmd === 'cancel' || act === 'cancel') { await set({ step: 'idle', draft: {} }); return [say(T.cancelled, menu(c, (await classes()).length > 0))]; }
  if (cmd === 'class' || act === 'm:class') { await set({ step: 'class_name', draft: {} }); return [say(T.askClassName, [[B.cancel]])]; }
  if (cmd === 'exam' || act === 'm:exam') return startExam();
  if (cmd === 'close' || act === 'm:close') return closeExam();
  if (cmd === 'sheet' || act === 'm:sheet') {
    if (c.openExamId) { const e = await ownExam(c.openExamId); if (e) return sheetFor(e); }
    return listExams();
  }
  if (cmd === 'exams' || act === 'm:exams') return listExams();
  if (cmd === 'student' || act === 'm:student') return startStudent();
  if (cmd) return [say(T.unknown, menu(c, (await classes()).length > 0))];
  if (act === 'q:new') { await set({ step: 'quick_question', draft: {} }); return [say(T.quickAskQuestion, [[B.cancel]])]; }
  if (act.startsWith('x:')) { const e = await ownExam(act.slice(2)); return e ? sheetFor(e) : [say(T.noExams)]; }
  if (act.startsWith('s:') || act === 'drop' || (c.step === 'pick_student' && !input.file && !input.photo && input.text)) return answerWhose();

  if (input.photo) return [say(T.photoSoon)];

  switch (c.step) {
    case 'class_name': {
      const name = (input.text ?? '').trim().slice(0, 60);
      if (!name) return [say(T.askClassName, [[B.cancel]])];
      await set({ step: 'class_list', draft: { className: name } });
      return [say(T.askRoster(name), [[B.cancel]])];
    }
    case 'class_list': {
      const students = parseRoster(input.text ?? '');
      if (!students.length) return [say(T.rosterEmpty, [[B.cancel]])];
      const cls: ClassRec = { id: deps.newId(), chatKey: key, name: c.draft.className ?? 'فصل', students, createdAt: deps.now() };
      await deps.store.addClass(cls);
      await set({ step: 'idle', draft: {} });
      return [say(T.classSaved(cls), [[B.exam]])];
    }
    case 'exam_class': {
      const cls = act.startsWith('c:') ? await ownClass(act.slice(2)) : null;
      if (!cls) return startExam();
      await set({ step: 'exam_kind', draft: { classId: cls.id } });
      return [say(T.pickKind, KINDS.map((k) => [{ id: k.id, label: k.label }]))];
    }
    case 'exam_kind': {
      const k = KINDS.find((x) => x.id === act);
      if (!k) return [say(T.pickKind, KINDS.map((x) => [{ id: x.id, label: x.label }]))];
      await set({ step: 'exam_name', draft: { ...c.draft, kind: k.kind, lang: k.lang } });
      return [say(T.askExamName, [[B.cancel]])];
    }
    case 'exam_name': {
      const name = (input.text ?? '').trim().slice(0, 80);
      if (!name) return [say(T.askExamName, [[B.cancel]])];
      await set({ step: 'exam_question', draft: { ...c.draft, examName: name } });
      return [say(T.askQuestion, [[B.cancel]])];
    }
    case 'exam_question': {
      const q = (await textOf(input)) ?? '';
      if (!q.trim()) return [say(T.askQuestion, [[B.cancel]])];
      await set({ step: 'exam_model', draft: { ...c.draft, question: q.trim().slice(0, MAX_TEXT) } });
      return [say(T.askModel, [[B.skip], [B.cancel]])];
    }
    case 'exam_model': {
      if (act === 'skip') return openExam(undefined);
      const m = (await textOf(input)) ?? '';
      if (!m.trim()) return [say(T.askModel, [[B.skip], [B.cancel]])];
      return openExam(m.trim().slice(0, MAX_TEXT));
    }
    case 'student_class': {
      const cls = act.startsWith('h:') ? await ownClass(act.slice(2)) : null;
      if (!cls) return startStudent();
      await set({ step: 'student_find', draft: { classId: cls.id } });
      return [say(T.askStudent, [[B.cancel]])];
    }
    case 'student_find': {
      const cls = c.draft.classId ? await ownClass(c.draft.classId) : null;
      if (!cls) return startStudent();
      const s = act.startsWith('s:') ? cls.students.find((x) => x.no === Number(act.slice(2))) : pickFromReply(input.text ?? '', cls.students);
      if (!s) return [say(T.notInList, [[B.cancel]])];
      await set({ step: 'idle', draft: {} });
      return [say(await history(cls, s), menu(c, true))];
    }
    case 'quick_question': {
      const q = ((await textOf(input)) ?? '').trim();
      if (!q) return [say(T.quickAskQuestion, [[B.cancel]])];
      const parsed = parseQuick(q);
      const question = (parsed.question ?? q).slice(0, 2000);
      await set({ step: 'idle', draft: { quickQuestion: question } });
      const waiting = c.pending.filter((p) => p.examId === QUICK);
      const out: BotOutput[] = [];
      let queued = 0;
      for (const p of waiting) {
        await deps.store.removePending(key, p.id);
        if (c.papersUsed >= deps.freePapers) { out.push(say(T.cap(deps.freePapers, deps.signupUrl))); break; }
        const r = await quickMark(question, p.text, p.hint);
        if (r) out.push(r); else queued++;
      }
      c.pending = c.pending.filter((p) => p.examId !== QUICK);
      if (queued) out.push(say(T.queued(queued)));
      return out.length ? out : [say(T.quickQuestionSaved)];
    }
    default:
      if (act) return [say(T.unknown, menu(c, (await classes()).length > 0))];
      return receivePapers();
  }

  // --- exams -------------------------------------------------------------------------------------------------------------------
  async function startExam(): Promise<BotOutput[]> {
    const list = await classes();
    if (!list.length) { await set({ step: 'class_name', draft: {} }); return [say(`${T.needClass}\n${T.askClassName}`, [[B.cancel]])]; }
    if (list.length === 1) {
      await set({ step: 'exam_kind', draft: { classId: list[0].id } });
      return [say(`${list[0].name}\n${T.pickKind}`, KINDS.map((k) => [{ id: k.id, label: k.label }]))];
    }
    await set({ step: 'exam_class', draft: {} });
    return [say(T.pickClass, rows(list.slice(0, 20).map((x) => ({ id: `c:${x.id}`, label: x.name }))))];
  }

  async function openExam(modelAnswer: string | undefined): Promise<BotOutput[]> {
    const d = c.draft;
    const cls = d.classId ? await ownClass(d.classId) : null;
    if (!cls || !d.kind || !d.lang || !d.examName || !d.question) return startExam();
    const previous = c.openExamId ? await ownExam(c.openExamId) : null;
    if (previous && previous.status === 'open') await deps.store.setExamStatus(previous.id, 'closed');
    const now = deps.now();
    const exam: ExamRec = { id: deps.newId(), chatKey: key, classId: cls.id, name: d.examName, kind: d.kind, lang: d.lang, date: now.toISOString().slice(0, 10), question: d.question, ...(modelAnswer ? { modelAnswer } : {}), status: 'open', createdAt: now };
    await deps.store.addExam(exam);
    await set({ step: 'idle', draft: {}, openExamId: exam.id });
    deps.grader.warm();
    return [say(T.examOpened(exam, cls, previous?.status === 'open' ? previous : null), [[B.close, B.sheet]])];
  }

  async function closeExam(): Promise<BotOutput[]> {
    const e = c.openExamId ? await ownExam(c.openExamId) : null;
    if (!e) return [say(T.noOpenExam, menu(c, (await classes()).length > 0))];
    await deps.store.setExamStatus(e.id, 'closed');
    await set({ step: 'idle', draft: {}, openExamId: null });
    const cls = await ownClass(e.classId);
    const results = await deps.store.resultsForExam(e.id);
    const scored = results.filter((r) => !r.held);
    const avg = scored.length ? `${(scored.reduce((n, r) => n + r.points, 0) / scored.length).toFixed(1)} من ${scored[0].max}` : '-';
    const out = say(T.closed(e, scored.length, cls?.students.length ?? results.length, avg, results.filter((r) => r.flagged).length), menu(c, true));
    return cls ? [{ ...out, file: await sheetFile(e, cls, results) }] : [out];
  }

  async function sheetFor(e: ExamRec): Promise<BotOutput[]> {
    const cls = await ownClass(e.classId);
    if (!cls) return [say(T.noExams)];
    const results = await deps.store.resultsForExam(e.id);
    return [{ text: `${examLine(e, cls)}\n${T.sheetCaption(e, results.length, cls.students.length)}`, file: await sheetFile(e, cls, results) }];
  }

  async function sheetFile(e: ExamRec, cls: ClassRec, results: ResultRec[]) {
    const safe = e.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 40) || 'exam';
    return { name: `${safe}-${e.date}.xlsx`, body: await deps.sheet(e, cls, results), mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  }

  async function listExams(): Promise<BotOutput[]> {
    const list = await deps.store.listExams(key, 10);
    if (!list.length) return [say(T.noExams, menu(c, (await classes()).length > 0))];
    return [say(T.pickExam, list.map((e) => [{ id: `x:${e.id}`, label: `${e.status === 'open' ? '🟢 ' : ''}${e.name} (${e.date})` }]))];
  }

  // --- students ----------------------------------------------------------------------------------------------------------------
  async function startStudent(): Promise<BotOutput[]> {
    const open = c.openExamId ? await ownExam(c.openExamId) : null;
    const list = await classes();
    const only = open ? await ownClass(open.classId) : list.length === 1 ? list[0] : null;
    if (!list.length) return [say(T.needClass, [[B.cls]])];
    if (only) { await set({ step: 'student_find', draft: { classId: only.id } }); return [say(`${only.name}\n${T.askStudent}`, [[B.cancel]])]; }
    await set({ step: 'student_class', draft: {} });
    return [say(T.pickStudentClass, rows(list.slice(0, 20).map((x) => ({ id: `h:${x.id}`, label: x.name }))))];
  }

  async function history(cls: ClassRec, s: Student): Promise<string> {
    const results = await deps.store.resultsForStudent(key, cls.id, s.no);
    if (!results.length) return T.noHistory(s.name);
    const rowsOut: { exam: ExamRec; r: ResultRec }[] = [];
    for (const r of results) { const e = await deps.store.getExam(r.examId); if (e) rowsOut.push({ exam: e, r }); }
    rowsOut.sort((a, b) => a.exam.createdAt.getTime() - b.exam.createdAt.getTime());
    return historyText(`${s.no}. ${s.name}`, rowsOut);
  }

  // --- papers ------------------------------------------------------------------------------------------------------------------
  async function textOf(i: BotInput): Promise<string | null> {
    if (!i.file) return i.text ?? null;
    const ext = path.extname(i.file.name).toLowerCase();
    if (!FILE_TYPES.includes(ext) || i.file.size > MAX_FILE_BYTES) return null;
    return deps.readText(await i.file.download(), i.file.name);
  }

  async function receivePapers(): Promise<BotOutput[]> {
    const exam = c.openExamId ? await ownExam(c.openExamId) : null;
    if (!exam || exam.status !== 'open') return quickPapers();
    const cls = await ownClass(exam.classId);
    if (!cls) return [say(T.noOpenExam)];
    let text = input.text ?? '';
    let opts: { caption?: string; fileName?: string } = {};
    if (input.file) {
      const ext = path.extname(input.file.name).toLowerCase();
      if (!FILE_TYPES.includes(ext)) return [say(T.fileType)];
      if (input.file.size > MAX_FILE_BYTES) return [say(T.fileBig)];
      const read = await deps.readText(await input.file.download(), input.file.name).catch(() => null);
      if (read === null) return [say(T.fileType)];
      if (!read.trim()) return [say(T.fileNoText)];
      text = read;
      opts = { caption: input.text, fileName: input.file.name };
    }
    const papers = splitPapers(text, opts);
    if (!papers.length) return [say(T.notAPaper)];
    if (!input.file && papers.length === 1 && papers[0].id.no === undefined && !papers[0].id.name && wordCount(papers[0].body) < MIN_WORDS_WITHOUT_NAME) return [say(T.notAPaper)];

    const left = deps.freePapers - c.papersUsed;
    if (left <= 0) return [say(T.cap(deps.freePapers, deps.signupUrl))];
    const batch = papers.slice(0, left);
    const out: BotOutput[] = [];
    const unmatched: PendingPaper[] = [];
    const matched: { p: Paper; s: Student }[] = [];
    for (const p of batch) {
      const m = matchStudent(p.id, cls.students);
      if (m.student) matched.push({ p, s: m.student });
      else unmatched.push({ id: deps.newId(), examId: exam.id, text: p.body.slice(0, MAX_TEXT), hint: p.hint, candidates: m.candidates });
    }
    let queued = 0;
    for (let i = 0; i < matched.length; i += MARK_CONCURRENCY) {
      const part = await Promise.all(matched.slice(i, i + MARK_CONCURRENCY).map(({ p, s }) => markAndSave(exam, cls, s, p.body)));
      for (const r of part) { if (r) out.push(r); else queued++; }
    }
    if (queued) out.push(say(T.queued(queued)));
    if (unmatched.length) {
      const wasWaiting = c.step === 'pick_student' && c.pending.length > 0;
      await deps.store.pushPending(key, unmatched);
      c.pending.push(...unmatched);
      if (!wasWaiting) { await set({ step: 'pick_student' }); out.push(await askWhose(c.pending[0])); }
    }
    if (papers.length > batch.length) out.push(say(T.cap(deps.freePapers, deps.signupUrl)));
    return out;
  }

  // --- quick marking ---------------------------------------------------------------------------------------------------------
  async function quickPapers(): Promise<BotOutput[]> {
    let text = input.text ?? '';
    if (input.file) {
      const ext = path.extname(input.file.name).toLowerCase();
      if (!FILE_TYPES.includes(ext)) return [say(T.fileType)];
      if (input.file.size > MAX_FILE_BYTES) return [say(T.fileBig)];
      const read = await deps.readText(await input.file.download(), input.file.name).catch(() => null);
      if (read === null) return [say(T.fileType)];
      if (!read.trim()) return [say(T.fileNoText)];
      // A caption can carry the question for a file ("السؤال: ...").
      text = input.text && /^\s*(?:السؤال|سؤال|question)/i.test(input.text) ? `${input.text}\n\n${read}` : read;
    }
    const pieces = splitChunks(text).map(parseQuick);
    if (!pieces.length) return [say(T.quickHow)];
    // Only a question: keep it for the papers that follow.
    if (pieces.length === 1 && pieces[0].question && !pieces[0].answer) {
      await set({ step: 'idle', draft: { quickQuestion: pieces[0].question } });
      return [say(T.quickQuestionSaved)];
    }
    if (!input.file && pieces.length === 1 && !pieces[0].question && !pieces[0].name && wordCount(pieces[0].answer) < MIN_WORDS_WITHOUT_NAME) return [say(T.quickHow)];
    let question = c.draft.quickQuestion;
    const out: BotOutput[] = [];
    const waiting: PendingPaper[] = [];
    let queued = 0;
    for (const p of pieces) {
      if (p.question) question = p.question;
      if (!p.answer.trim()) continue;
      if (c.papersUsed >= deps.freePapers) { out.push(say(T.cap(deps.freePapers, deps.signupUrl))); break; }
      if (!question) { waiting.push({ id: deps.newId(), examId: QUICK, text: p.answer.slice(0, MAX_TEXT), hint: p.name ?? '', candidates: [] }); continue; }
      const r = await quickMark(question, p.answer, p.name ?? '');
      if (r) out.push(r); else queued++;
    }
    if (queued) out.push(say(T.queued(queued)));
    if (question && question !== c.draft.quickQuestion) await set({ step: c.step, draft: { ...c.draft, quickQuestion: question } });
    if (waiting.length) {
      await deps.store.pushPending(key, waiting);
      c.pending.push(...waiting);
      await set({ step: 'quick_question', draft: {} });
      out.push(say(T.quickAskQuestion, [[B.cancel]]));
    }
    return out.length ? out : [say(T.quickHow)];
  }

  /** Marks a quick paper; null when Mishkat is not ready (the paper is queued and marked in the background). */
  async function quickMark(question: string, answer: string, name: string): Promise<BotOutput | null> {
    const mark = await deps.grader.mark(quickExam(key, question, answer, deps.now()), answer);
    if (mark.status !== 'ok') { await enqueue(deps, c, { mode: 'quick', question, name, text: answer }); return null; }
    return quickOutput(deps, c, question, name, mark);
  }

  /** Marks and saves an exam paper; null when Mishkat is not ready (the paper is queued and marked in the background). */
  async function markAndSave(exam: ExamRec, cls: ClassRec, s: Student, body: string): Promise<BotOutput | null> {
    if (!body.trim()) return say(`${examLine(exam, cls)}\n👤 ${s.no}. ${s.name}\n${T.emptyPaper}`);
    const mark = await deps.grader.mark(exam, body);
    if (mark.status !== 'ok') { await enqueue(deps, c, { mode: 'exam', examId: exam.id, studentNo: s.no, text: body }); return null; }
    return saveExamMark(deps, c, exam, cls, s, mark);
  }

  async function askWhose(p: PendingPaper): Promise<BotOutput> {
    const exam = await ownExam(p.examId);
    const cls = exam ? await ownClass(exam.classId) : null;
    const students = cls?.students ?? [];
    const pick = p.candidates.length ? students.filter((s) => p.candidates.includes(s.no)) : students.length <= 12 ? students : [];
    const preview = p.text.replace(/\s+/g, ' ').slice(0, 80);
    return say(`${exam ? examLine(exam, cls) : ''}\n${T.whose(p.hint, preview)}`.trim(), [...rows(pick.map((s) => ({ id: `s:${s.no}`, label: `${s.no}. ${s.name}`.slice(0, 40) }))), [B.drop]]);
  }

  async function answerWhose(): Promise<BotOutput[]> {
    const p = c.pending[0];
    if (!p) { await set({ step: 'idle' }); return [say(T.unknown, menu(c, true))]; }
    const next = async (out: BotOutput[]) => {
      await deps.store.removePending(key, p.id);
      c.pending.shift();
      if (c.pending.length) out.push(await askWhose(c.pending[0]));
      else await set({ step: 'idle' });
      return out;
    };
    if (act === 'drop') return next([say(T.dropped)]);
    const exam = await ownExam(p.examId);
    const cls = exam ? await ownClass(exam.classId) : null;
    if (!exam || !cls) return next([]);
    const s = act.startsWith('s:') ? cls.students.find((x) => x.no === Number(act.slice(2))) : pickFromReply(input.text ?? '', cls.students);
    if (!s) return [say(T.notInList), await askWhose(p)];
    if (c.papersUsed >= deps.freePapers) return next([say(T.cap(deps.freePapers, deps.signupUrl))]);
    // The paper belongs to the exam it was sent under, even if the teacher has opened another one since.
    const r = await markAndSave(exam, cls, s, p.text);
    return next([r ?? say(T.queued(1))]);
  }
}

// --- shared by the conversation and the background queue ---------------------------------------------------------------------
function quickExam(key: string, question: string, answer: string, now: Date): ExamRec {
  const { kind, lang } = quickKind(answer);
  return { id: QUICK, chatKey: key, classId: '', name: T.quickName, kind, lang, date: now.toISOString().slice(0, 10), question, status: 'open', createdAt: now };
}

/** A held paper (no score) is not counted against the free papers. */
async function count(deps: BotDeps, c: ChatRec, held: boolean) { if (!held) c.papersUsed = await deps.store.addPapersUsed(c.key, 1); }

async function quickOutput(deps: BotDeps, c: ChatRec, question: string, name: string, mark: Extract<MarkOutcome, { status: 'ok' }>): Promise<BotOutput> {
  await count(deps, c, mark.held);
  return { text: quickResultText(question, name, mark), buttons: [[B.quickNew, B.exam]] };
}

async function saveExamMark(deps: BotDeps, c: ChatRec, exam: ExamRec, cls: ClassRec, s: Student, mark: Extract<MarkOutcome, { status: 'ok' }>): Promise<BotOutput> {
  const r: ResultRec = {
    examId: exam.id, chatKey: c.key, classId: cls.id, studentNo: s.no, studentName: s.name, points: mark.held ? 0 : mark.points, max: mark.max,
    criteria: mark.held ? [] : mark.criteria, flagged: mark.flagged, flagReasons: mark.flagReasons, held: mark.held, words: mark.words, engine: mark.engine, updatedAt: deps.now(),
  };
  const replaced = await deps.store.upsertResult(r);
  await count(deps, c, mark.held);
  return { text: resultText(exam, cls, r, replaced) };
}

async function enqueue(deps: BotDeps, c: ChatRec, q: Pick<QueuedPaper, 'mode' | 'examId' | 'studentNo' | 'question' | 'name' | 'text'>) {
  const now = deps.now();
  deps.grader.warm();
  await deps.store.enqueue({ id: deps.newId(), chatKey: c.key, channel: c.channel, chatId: c.chatId, ...q, text: q.text.slice(0, MAX_TEXT), attempts: 0, nextAt: new Date(now.getTime() + QUEUE_RETRY_MS[0]), createdAt: now });
}

/**
 * One queued paper, tried again (background queue). The messages to send when it was marked; null when Mishkat is still not ready.
 * A paper whose exam or class is gone is dropped silently ([]); the free-paper cap was checked when the paper came in.
 */
export async function markQueued(q: QueuedPaper, deps: BotDeps): Promise<BotOutput[] | null> {
  const c = await deps.store.getChat(q.chatKey);
  if (!c) return [];
  if (q.mode === 'quick') {
    const question = q.question ?? '';
    const mark = await deps.grader.mark(quickExam(q.chatKey, question, q.text, deps.now()), q.text);
    return mark.status === 'ok' ? [await quickOutput(deps, c, question, q.name ?? '', mark)] : null;
  }
  const exam = q.examId ? await deps.store.getExam(q.examId) : null;
  const cls = exam ? await deps.store.getClass(exam.classId) : null;
  const s = cls?.students.find((x) => x.no === q.studentNo);
  if (!exam || exam.chatKey !== q.chatKey || !cls || !s) return [];
  const mark = await deps.grader.mark(exam, q.text);
  return mark.status === 'ok' ? [await saveExamMark(deps, c, exam, cls, s, mark)] : null;
}
