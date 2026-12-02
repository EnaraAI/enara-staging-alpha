import type { LessonEvent } from '../stream/types';

/** The small event-log panel: one JSON line per event, in the document's exact shape. */
export class EventLog {
  private max = 400;
  constructor(private el: HTMLOListElement) {}

  add(dir: 'in' | 'out' | 'note', ev: LessonEvent | null, note?: string): void {
    const li = document.createElement('li');
    li.className = dir;
    li.textContent = dir === 'note' ? `${note ?? ''}${ev ? ` [seq ${ev.seq}]` : ''}` : JSON.stringify(ev);
    this.el.appendChild(li);
    while (this.el.childElementCount > this.max) this.el.firstElementChild!.remove();
    this.el.scrollTop = this.el.scrollHeight;
  }

  clear(): void {
    this.el.textContent = '';
  }
}
