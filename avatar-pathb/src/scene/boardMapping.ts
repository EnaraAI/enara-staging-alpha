import { Vector3 } from 'three';

/**
 * Where the whiteboard sits in the world (metres). The board is a plane on the
 * wall (z ≈ 0) facing +z, i.e. facing the student/camera.
 *
 * Board coordinates are normalised: u,v ∈ [0,1], origin at the TOP-LEFT corner,
 * v grows downwards (like the canvas). This is the coordinate system the Lesson
 * Stream uses for `at`, so the same event works on any screen size.
 */
export interface BoardPlacement {
  center: { x: number; y: number; z: number };
  width: number;
  height: number;
}

/** 16:9, 2.4 m wide, bottom edge ~0.75 m, top edge ~2.1 m. */
export const BOARD: BoardPlacement = {
  center: { x: -0.5, y: 1.42, z: 0.03 },
  width: 2.4,
  height: 1.35,
};

export type UV = [number, number];

/** Board (u,v) → world position on the board surface. */
export function boardToWorld(uv: UV, p: BoardPlacement = BOARD, out = new Vector3()): Vector3 {
  const [u, v] = uv;
  return out.set(
    p.center.x - p.width / 2 + u * p.width,
    p.center.y + p.height / 2 - v * p.height,
    p.center.z,
  );
}

/** World position (projected onto the board plane) → board (u,v). Not clamped. */
export function worldToBoard(w: { x: number; y: number }, p: BoardPlacement = BOARD): UV {
  return [
    (w.x - (p.center.x - p.width / 2)) / p.width,
    (p.center.y + p.height / 2 - w.y) / p.height,
  ];
}

/** Board normal (unit vector pointing away from the wall, towards the room). */
export const BOARD_NORMAL = new Vector3(0, 0, 1);

export function insideBoard(uv: UV): boolean {
  return uv[0] >= 0 && uv[0] <= 1 && uv[1] >= 0 && uv[1] <= 1;
}
