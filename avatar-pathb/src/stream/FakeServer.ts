import { Director } from './Director';
import type { LessonEvent } from './types';

/**
 * Stands in for the ENARA server + Director + transport in this prototype.
 * It streams events ahead of the (fake) speech, in seq order, exactly as a real
 * server would stream them over the WebRTC data channel / WebSocket.
 */

/** The owner's demo script, written the way the LLM would write it (document, protocol §1). */
export const DEMO_SCRIPT: string[] = [
  // 1. greet (talking)
  'أهلاً يا بطل! [[mood happy]] النهارده هنتعلّم مع بعض إزاي نحلّ معادلة من الدرجة التانية. [[mood neutral]]',
  // 2. write "المعادلة" then x^2+3x=10 at [0.3,0.2] (the arm follows the ink with IK)
  'تعالوا نكتب المعادلة [[write id=t1 at=0.56,0.20 text="المعادلة"]] على السبورة [[write id=eq1 at=0.30,0.20 math="x^2+3x=10"]] كده بالظبط.',
  // 3. point at the x² term, then look at the student
  'ده اسمه الحد التربيعي [[highlight eq1 part="x^2"]] بصّوا على الحد ده [[point eq1 part="x^2"]] كويس. [[look student]] واضح لحد هنا؟',
  // 4. thinking pose (blocking: the speech waits for it)
  '[[gesture thinking est_ms=2200 blocking=true]] [[mood thinking]] طيب، خلّيني أفكّر في أسهل خطوة نبدأ بيها. [[mood neutral]]',
  // 5. hand-over: a dashed zone on the right of the board for the student → listening
  'دلوقتي جرّب إنت [[board.handover zone=right]] واكتب الخطوة الجاية في المساحة دي.',
];

export const REPLY_AFTER_SUBMIT = 'برافو عليك! [[mood happy]] [[highlight z1]] ده بالظبط اللي كنت مستنيه. [[mood neutral]]';
export const REPLY_AFTER_QUESTION = 'سؤال حلو! [[mood happy]] خلّينا نرجع للمعادلة [[point eq1]] تاني. [[mood neutral]]';

export class FakeServer {
  readonly director = new Director();
  private runId = 0;
  /** Simulated server think time after the student's turn (document: < 1.5 s total). */
  replyDelayMs = 1200;

  constructor(
    private send: (ev: LessonEvent) => void,
    private waitUttEnd: (utt: string) => Promise<boolean>,
    /** The Director knows the board state: it starts the next sentence once the hand is free. */
    private waitBoardIdle: () => Promise<void> = async () => {},
  ) {}

  /** Speak a list of marked-up utterances; stops if cancelled/aborted. */
  async play(lines: string[]): Promise<boolean> {
    const run = ++this.runId;
    for (const line of lines) {
      if (run !== this.runId) return false;
      const d = this.director.direct(line);
      d.warnings.forEach((w) => console.warn('[director]', w));
      for (const ev of d.events) this.send(ev);
      const cancelled = await this.waitUttEnd(d.utt);
      if (cancelled || run !== this.runId) return false;
      await this.waitBoardIdle();
      await sleep(350);
    }
    return true;
  }

  /** The server answers the student's turn after its think time. */
  async reply(line: string): Promise<boolean> {
    const run = ++this.runId;
    await sleep(this.replyDelayMs);
    if (run !== this.runId) return false;
    return this.play([line]);
  }

  /** student.interrupt → the server stops the current utterance with utt.cancel. */
  interrupt(utt: string, word: number): void {
    this.runId++;
    setTimeout(() => this.send(this.director.cancel(utt, word)), 120);
  }

  abort(): void {
    this.runId++;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
