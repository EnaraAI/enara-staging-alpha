// smartScreen: what the live tutor's board shows. The server turns the tutor's board tags into these steps and sends them
// with the sentence they belong to; each one applies when that sentence starts, so the board changes as the tutor says it.

export type BoardOp =
  // A new topic: the board is wiped; `title` is its first line ("Solve the equation:").
  | { op: 'clear'; title?: string; steps?: number }
  // A new line of working (an equation step, a sentence); `mark` is the part of it to colour as it is talked about.
  | { op: 'write'; text: string; note?: string; mark?: string }
  // Colour part of a line already on the board (the last one when `step` is left out).
  | { op: 'mark'; step?: number; mark: string }
  // A rule to remember, in its own card.
  | { op: 'rule'; text: string }
  // A list that grows point by point as the tutor counts.
  | { op: 'point'; text: string }
  // A picture: one of ENARA's images, or a drawing made for this lesson.
  | { op: 'image'; src: string; alt: string }
  // A drawing as a whole page (it replaces the former Visual Aid panel; sandboxed).
  | { op: 'html'; html: string; alt?: string }
  // The learner's turn: a line still to be filled in ("x = ?"), and what the answer box asks for.
  | { op: 'ask'; text: string; prompt?: string }
  // The answer is right: the asked line is filled in and ticked, with a word of praise.
  | { op: 'correct'; text: string; praise?: string }
  // Not quite: the asked line stays open, with a kind word.
  | { op: 'retry'; praise?: string };

export type BoardItem =
  | { kind: 'step'; n: number; text: string; note?: string; mark?: string; state?: 'ask' | 'ok' }
  | { kind: 'rule'; text: string }
  | { kind: 'point'; text: string }
  | { kind: 'image'; src: string; alt: string }
  | { kind: 'html'; html: string; alt?: string };

export type Board = {
  title?: string;
  // How many steps the tutor plans for this topic ("Step 2 of 4"), when it says so.
  steps?: number;
  items: BoardItem[];
  // The item being talked about now (its index), outlined on the board.
  focus?: number;
  // A short word of praise, shown in a corner of the board.
  praise?: string;
  // What the answer box asks for while it is the learner's turn.
  prompt?: string;
  lang: 'ar' | 'en';
};

export const EMPTY_BOARD: Board = { items: [], lang: 'en' };

const ARABIC = /[؀-ۿ]/;

export function boardLanguage(texts: string[], fallback: Board['lang']): Board['lang'] {
  const text = texts.join(' ');
  if (ARABIC.test(text)) return 'ar';
  return /[A-Za-z]/.test(text) ? 'en' : fallback;
}

function opText(op: BoardOp): string[] {
  switch (op.op) {
    case 'clear': return op.title ? [op.title] : [];
    case 'write': return [op.text, op.note ?? ''];
    case 'rule': case 'point': case 'ask': return [op.text];
    default: return [];
  }
}

/** The board after `ops` (one sentence's worth). Pure: the caller keeps each board for the learner's "back a step". */
export function applyBoardOps(board: Board, ops: BoardOp[]): Board {
  let next: Board = { ...board, items: [...board.items], praise: undefined };
  const lastStep = () => {
    for (let i = next.items.length - 1; i >= 0; i--) if (next.items[i].kind === 'step') return i;
    return -1;
  };
  const steps = () => next.items.filter((i) => i.kind === 'step').length;
  for (const op of ops) {
    switch (op.op) {
      case 'clear':
        next = { items: [], title: op.title, steps: op.steps, lang: boardLanguage(opText(op), next.lang) };
        break;
      case 'write':
        next.items.push({ kind: 'step', n: steps() + 1, text: op.text, note: op.note, mark: op.mark });
        next.focus = next.items.length - 1;
        break;
      case 'mark': {
        const at = op.step ? next.items.findIndex((i) => i.kind === 'step' && i.n === op.step) : lastStep();
        const item = next.items[at];
        if (item?.kind === 'step') {
          next.items[at] = { ...item, mark: op.mark };
          next.focus = at;
        }
        break;
      }
      case 'rule':
        next.items.push({ kind: 'rule', text: op.text });
        next.focus = undefined;
        break;
      case 'point':
        next.items.push({ kind: 'point', text: op.text });
        next.focus = next.items.length - 1;
        break;
      case 'image':
        next.items.push({ kind: 'image', src: op.src, alt: op.alt });
        next.focus = next.items.length - 1;
        break;
      case 'html':
        next.items = next.items.filter((i) => i.kind !== 'html');
        next.items.push({ kind: 'html', html: op.html, alt: op.alt });
        next.focus = next.items.length - 1;
        break;
      case 'ask':
        next.items.push({ kind: 'step', n: steps() + 1, text: op.text, state: 'ask' });
        next.focus = next.items.length - 1;
        next.prompt = op.prompt;
        break;
      case 'correct': {
        const at = next.items.findIndex((i) => i.kind === 'step' && i.state === 'ask');
        const item = next.items[at];
        if (item?.kind === 'step') next.items[at] = { ...item, text: op.text, state: 'ok' };
        next.focus = undefined;
        next.prompt = undefined;
        next.praise = op.praise;
        break;
      }
      case 'retry':
        next.praise = op.praise;
        break;
    }
    if (op.op !== 'clear') next.lang = boardLanguage(opText(op), next.lang);
  }
  return next;
}

/** "Step 3 of 4": the outlined step (or the last one) and how many steps are on the board. */
export function boardStep(board: Board): { at: number; of: number } | null {
  const steps = board.items.filter((i) => i.kind === 'step') as Extract<BoardItem, { kind: 'step' }>[];
  if (!steps.length) return null;
  const focused = board.focus !== undefined ? board.items[board.focus] : undefined;
  return { at: focused?.kind === 'step' ? focused.n : steps[steps.length - 1].n, of: Math.max(steps.length, board.steps ?? 0) };
}
