import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { BOARD, boardToWorld, insideBoard, worldToBoard } from '../src/scene/boardMapping';

describe('board ↔ world mapping', () => {
  const { center: c, width: W, height: H } = BOARD;
  it('maps the corners (top-left origin, v grows downwards)', () => {
    const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9));
    close(boardToWorld([0, 0]).toArray(), [c.x - W / 2, c.y + H / 2, c.z]);
    close(boardToWorld([1, 1]).toArray(), [c.x + W / 2, c.y - H / 2, c.z]);
    const mid = boardToWorld([0.5, 0.5]);
    expect(mid.x).toBeCloseTo(c.x);
    expect(mid.y).toBeCloseTo(c.y);
  });
  it('maps the demo point [0.3, 0.2] onto the board plane', () => {
    const w = boardToWorld([0.3, 0.2]);
    expect(w.x).toBeCloseTo(c.x - W / 2 + 0.3 * W, 6);
    expect(w.y).toBeCloseTo(c.y + H / 2 - 0.2 * H, 6);
    expect(w.z).toBe(c.z);
  });
  it('round-trips world → board → world', () => {
    for (const uv of [[0.1, 0.9], [0.37, 0.21], [0.99, 0.01]] as [number, number][]) {
      const back = worldToBoard(boardToWorld(uv));
      expect(back[0]).toBeCloseTo(uv[0], 9);
      expect(back[1]).toBeCloseTo(uv[1], 9);
    }
  });
  it('keeps the 16:9 aspect and reuses an output vector', () => {
    expect(W / H).toBeCloseTo(16 / 9, 2);
    const out = new Vector3();
    expect(boardToWorld([0.5, 0.5], BOARD, out)).toBe(out);
  });
  it('detects points outside the board', () => {
    expect(insideBoard([0.5, 0.5])).toBe(true);
    expect(insideBoard([1.2, 0.5])).toBe(false);
    expect(insideBoard(worldToBoard({ x: c.x + W, y: c.y }))).toBe(false);
  });
});
