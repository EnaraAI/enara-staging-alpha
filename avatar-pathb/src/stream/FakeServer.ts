import { Director } from './Director';
import type { LessonEvent } from './types';
import { clock } from '../clock';

/**
 * Stands in for the ENARA server + Director + transport in this prototype.
 * It streams events ahead of the (fake) speech, in seq order, exactly as a real
 * server would stream them over the WebRTC data channel / WebSocket.
 */

/** The owner's demo script, written the way the LLM would write it (document, protocol §1). Product Arabic is formal (fusha). */
export const DEMO_SCRIPT: string[] = [
  // 1. greet (talking)
  'أهلًا بك! [[mood happy]] سنحلّ اليوم معًا معادلة من الدرجة الثانية. [[mood neutral]]',
  // 2. "المعادلة" + x^2+3x=10 at [0.3,0.2], APPEAR mode (default): the board writes, the teacher presents
  'هذه هي المعادلة [[write id=t1 at=0.56,0.20 text="المعادلة"]] على السبورة [[write id=eq1 at=0.30,0.20 math="x^2+3x=10"]] أمامكم.',
  // 3. a drawn graph and a small table (rough.js, stroke reveal)
  'وهذا منحنى الدالة [[draw chart id=g1 at=0.04,0.40 size=0.30,0.52 fn="x^2+3x-10" x=-6,3]] مع جدول لبعض القيم. [[draw table id=tb1 at=0.37,0.44 size=0.2,0.16 rows="x,-5,0,2;y,0,-10,0"]]',
  // 4. highlight + point at the x² term, then look at the student
  'انظروا إلى هذا الحد، [[highlight eq1 part="x^2"]] إنه الحد التربيعي. [[look student]] هل الأمر واضح؟',
  // 5. one short step in HAND mode: the teacher writes x = 2 under the equation (tier A only)
  'سأكتب أحد الحلّين بيدي: [[write id=s1 at=0.33,0.30 math="x=2" mode=hand]] وهو يحقق المعادلة.',
  // 6. thinking pose (blocking: the speech waits for it)
  '[[gesture thinking est_ms=1800 blocking=true]] [[mood thinking]] حسنًا، دعني أفكّر قليلًا. [[mood neutral]]',
  // 7. hand-over: a dashed zone on the right of the board for the student → listening
  'والآن جرّب أنت: [[board.handover zone=right]] اكتب الخطوة التالية في هذه المساحة.',
];

export const REPLY_AFTER_SUBMIT = 'أحسنت! [[mood happy]] [[highlight z1]] هذا بالضبط ما كنت أنتظره. [[mood neutral]]';
export const REPLY_AFTER_QUESTION = 'سؤال جيد! [[mood happy]] لنعد إلى المعادلة [[point eq1]] مرة أخرى. [[mood neutral]]';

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
    clock.setTimeout(() => this.send(this.director.cancel(utt, word)), 120);
  }

  abort(): void {
    this.runId++;
  }
}

const sleep = (ms: number) => clock.sleep(ms);
