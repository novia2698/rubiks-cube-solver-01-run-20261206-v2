// Rubik's Cube solver for make.fun rubiks-cube-solver-01.
// Two-phase (Kociemba-style) search written from scratch for this entry:
// phase 1 drives twist/flip/slice coordinates into the subgroup
// <U,D,R2,L2,F2,B2>, phase 2 solves inside that subgroup.  After a first
// solution is found, the search keeps enumerating phase-1 prefixes in
// increasing depth and optimally finishing each promising one, keeping the
// shortest total found.  Work is bounded by a fixed node budget (never by
// the clock), so repeated runs produce byte-identical output.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
// Corner order URF UFL ULB UBR DFR DLF DBL DRB; edge order
// UR UF UL UB DR DF DL DB FR FL BL BR (the kit's cubie numbering).
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six clockwise quarter turns (U R F D L B) as cubie permutations:
// new[to] = old[perm[to]], orientation delta added at the destination.
const QUARTER = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
const solvedCubie = (): Cubie => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});
const cloneCubie = (c: Cubie): Cubie => ({ cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() });

function applyQuarter(c: Cubie, face: number): void {
  const m = QUARTER[face];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const f = m.cp[i]; cp[i] = c.cp[f]; co[i] = (c.co[f] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = m.ep[i]; ep[i] = c.ep[f]; eo[i] = (c.eo[f] + m.eo[i]) & 1; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}
// Move number = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
function applyMove(c: Cubie, move: number): void {
  const face = (move / 3) | 0;
  for (let k = 0; k <= move % 3; k++) applyQuarter(c, face);
}
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

function parseFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  const c = solvedCubie();
  const seenC = new Set<number>(), seenE = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const d = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === d);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}
const isSolved = (c: Cubie): boolean =>
  c.cp.every((v, i) => v === i) && c.co.every((v) => v === 0) &&
  c.ep.every((v, i) => v === i) && c.eo.every((v) => v === 0);

// ---- Phase-1 coordinates: twist (2187), flip (2048), slice (495) ----
const twistOf = (co: number[]): number => { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; };
const flipOf = (eo: number[]): number => { let t = 0; for (let i = 0; i < 11; i++) t = t * 2 + eo[i]; return t; };
const sliceMaskOf = (ep: number[]): number => { let m = 0; for (let i = 0; i < 12; i++) if (ep[i] >= 8) m |= 1 << i; return m; };
const SLICE_MASKS: number[] = [0b111100000000]; // slice edges home -> index 0
const SLICE_INDEX = new Int16Array(4096).fill(-1);
SLICE_INDEX[SLICE_MASKS[0]] = 0;
for (let m = 0; m < 4096; m++) {
  let bits = 0; for (let i = 0; i < 12; i++) bits += (m >> i) & 1;
  if (bits === 4 && SLICE_INDEX[m] < 0) { SLICE_INDEX[m] = SLICE_MASKS.length; SLICE_MASKS.push(m); }
}
const sliceOf = (ep: number[]): number => SLICE_INDEX[sliceMaskOf(ep)];

function buildCoordMove(size: number, make: (v: number) => Cubie, extract: (c: Cubie) => number): Int32Array {
  const table = new Int32Array(size * 18);
  for (let v = 0; v < size; v++) {
    const base = make(v);
    for (let m = 0; m < 18; m++) {
      const c = cloneCubie(base); applyMove(c, m);
      table[v * 18 + m] = extract(c);
    }
  }
  return table;
}
const twistMove = buildCoordMove(2187, (v) => {
  const c = solvedCubie(); let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; sum += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3; return c;
}, (c) => twistOf(c.co));
const flipMove = buildCoordMove(2048, (v) => {
  const c = solvedCubie(); let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v & 1; sum += c.eo[i]; v >>= 1; }
  c.eo[11] = sum & 1; return c;
}, (c) => flipOf(c.eo));
const sliceMove = buildCoordMove(495, (v) => {
  const c = solvedCubie(); const mask = SLICE_MASKS[v];
  let sliceEdge = 8, otherEdge = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = (mask >> i) & 1 ? sliceEdge++ : otherEdge++;
  return c;
}, (c) => sliceOf(c.ep));

// ---- Phase-2 coordinates: corner perm (40320), UD-edge perm (40320),
// slice-edge perm (24).  Phase-2 moves keep the cube inside the subgroup.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POPCOUNT = new Uint8Array(256);
for (let i = 1; i < 256; i++) POPCOUNT[i] = POPCOUNT[i >> 1] + (i & 1);
function permRank(p: ArrayLike<number>): number {
  let rank = 0, seen = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    const v = p[i];
    const smallerUnseen = v - POPCOUNT[seen & ((1 << v) - 1)];
    rank += smallerUnseen * FACT[n - 1 - i];
    seen |= 1 << v;
  }
  return rank;
}
function permRankRange(p: ArrayLike<number>, start: number, n: number, offset: number): number {
  let rank = 0, seen = 0;
  for (let i = 0; i < n; i++) {
    const v = p[start + i] - offset;
    rank += (v - POPCOUNT[seen & ((1 << v) - 1)]) * FACT[n - 1 - i];
    seen |= 1 << v;
  }
  return rank;
}
function permUnrank(rank: number, n: number): number[] {
  const rest = Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const idx = (rank / FACT[i]) | 0; rank %= FACT[i];
    out.push(rest.splice(idx, 1)[0]);
  }
  return out;
}
function buildP2Move(size: number, make: (v: number) => Cubie, extract: (c: Cubie) => number): Int32Array {
  const table = new Int32Array(size * 10);
  for (let v = 0; v < size; v++) {
    const base = make(v);
    for (let k = 0; k < 10; k++) {
      const c = cloneCubie(base); applyMove(c, P2_MOVES[k]);
      table[v * 10 + k] = extract(c);
    }
  }
  return table;
}
const cpMove = buildP2Move(40320, (v) => { const c = solvedCubie(); c.cp = permUnrank(v, 8); return c; },
  (c) => permRank(c.cp));
const epMove = buildP2Move(40320, (v) => {
  const c = solvedCubie(); const p = permUnrank(v, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i]; return c;
}, (c) => permRank(c.ep.slice(0, 8)));
const spMove = buildP2Move(24, (v) => {
  const c = solvedCubie(); const p = permUnrank(v, 4);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i]; return c;
}, (c) => permRank(c.ep.slice(8, 12).map((x) => x - 8)));

// ---- Pruning tables by BFS from the goal coordinate pair ----
function bfsPrune(sizeA: number, sizeB: number, moveA: Int32Array, moveB: Int32Array, moves: number): Int8Array {
  const dist = new Int8Array(sizeA * sizeB).fill(-1);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  dist[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0, b = cur % sizeB;
    const d = dist[cur] + 1;
    const aBase = a * moves, bBase = b * moves;
    for (let m = 0; m < moves; m++) {
      const next = moveA[aBase + m] * sizeB + moveB[bBase + m];
      if (dist[next] < 0) { dist[next] = d; queue[tail++] = next; }
    }
  }
  return dist;
}
const twistSlicePrune = bfsPrune(2187, 495, twistMove, sliceMove, 18);
const flipSlicePrune = bfsPrune(2048, 495, flipMove, sliceMove, 18);
const cpSlicePrune = bfsPrune(40320, 24, cpMove, spMove, 10);
const epSlicePrune = bfsPrune(40320, 24, epMove, spMove, 10);

const h1 = (t: number, f: number, s: number): number =>
  Math.max(twistSlicePrune[t * 495 + s], flipSlicePrune[f * 495 + s]);
const h2 = (cp: number, ep: number, sp: number): number =>
  Math.max(cpSlicePrune[cp * 24 + sp], epSlicePrune[ep * 24 + sp]);

// Face order tried in phase 1; opposite-face moves are tried in one order
// only (they commute), same face never twice in a row.
const P1_ORDER = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
const faceOf = (m: number): number => (m / 3) | 0;
const allowedAfter = (move: number, prevFace: number): boolean => {
  const f = faceOf(move);
  return f !== prevFace && prevFace !== f + 3;
};

// Full cubie move tables for all 18 moves, for allocation-free finishing.
const MOVE_TABLES = Array.from({ length: 18 }, (_, m) => {
  const c = solvedCubie(); applyMove(c, m);
  return { cp: c.cp, co: c.co, ep: c.ep, eo: c.eo };
});
// ALLOWED[prevFace+1][move]: no same face twice, opposite faces in one order.
const ALLOWED: boolean[][] = Array.from({ length: 7 }, (_, pf) =>
  Array.from({ length: 18 }, (_, m) => allowedAfter(m, pf - 1)));

const FACE_OF = Array.from({ length: 18 }, (_, m) => (m / 3) | 0);
const scratch = {
  cpA: new Uint8Array(8), coA: new Uint8Array(8), epA: new Uint8Array(12), eoA: new Uint8Array(12),
  cpB: new Uint8Array(8), coB: new Uint8Array(8), epB: new Uint8Array(12), eoB: new Uint8Array(12),
};
class Solver {
  nodes = 0;
  budget: number;
  best: number[] = [];
  bestLen = 99;
  p1Path: number[] = [];
  p2Path: number[] = [];
  cube: Cubie;
  // Phase-2 results by subgroup state: proven shortest finish, or a lower
  // bound that no finish at or under it exists.
  p2Cache = new Map<number, { len: number; moves: number[] | null }>();
  cap = Infinity;
  constructor(cube: Cubie, budget: number) { this.cube = cube; this.budget = budget; }

  phase2(cp: number, ep: number, sp: number, limit: number, prevFace: number): number[] | null {
    const key = (cp * 40320 + ep) * 24 + sp;
    const cached = this.p2Cache.get(key);
    if (cached) {
      if (cached.moves) return cached.len <= limit ? cached.moves : null;
      if (limit <= cached.len) return null;
    }
    const startH = h2(cp, ep, sp);
    if (startH > limit) return null;
    for (let bound = startH; bound <= limit; bound++) {
      this.p2Path.length = 0;
      if (this.p2dfs(cp, ep, sp, bound, prevFace)) {
        const moves = this.p2Path.slice();
        this.p2Cache.set(key, { len: moves.length, moves });
        return moves;
      }
      if (this.nodes > this.cap) return null;
    }
    this.p2Cache.set(key, { len: limit, moves: null });
    return null;
  }
  p2dfs(cp: number, ep: number, sp: number, depthLeft: number, prevFace: number): boolean {
    if (cp === 0 && ep === 0 && sp === 0) return true;
    if (depthLeft === 0) return false;
    if (Math.max(cpSlicePrune[cp * 24 + sp], epSlicePrune[ep * 24 + sp]) > depthLeft) return false;
    this.nodes++;
    const allowed = ALLOWED[prevFace + 1];
    for (let k = 0; k < 10; k++) {
      const move = P2_MOVES[k];
      if (!allowed[move]) continue;
      this.p2Path.push(move);
      if (this.p2dfs(cpMove[cp * 10 + k], epMove[ep * 10 + k], spMove[sp * 10 + k], depthLeft - 1, FACE_OF[move])) return true;
      this.p2Path.pop();
      if (this.nodes > this.cap) return false;
    }
    return false;
  }

  tryFinish(p1Len: number): void {
    if (p1Len >= this.bestLen) return;
    let cp = scratch.cpA, co = scratch.coA, ep = scratch.epA, eo = scratch.eoA;
    let ncp = scratch.cpB, nco = scratch.coB, nep = scratch.epB, neo = scratch.eoB;
    cp.set(this.cube.cp); co.set(this.cube.co); ep.set(this.cube.ep); eo.set(this.cube.eo);
    for (let i = 0; i < p1Len; i++) {
      const mt = MOVE_TABLES[this.p1Path[i]];
      for (let j = 0; j < 8; j++) { const f = mt.cp[j]; ncp[j] = cp[f]; nco[j] = (co[f] + mt.co[j]) % 3; }
      for (let j = 0; j < 12; j++) { const f = mt.ep[j]; nep[j] = ep[f]; neo[j] = (eo[f] + mt.eo[j]) & 1; }
      [cp, ncp] = [ncp, cp]; [co, nco] = [nco, co]; [ep, nep] = [nep, ep]; [eo, neo] = [neo, eo];
    }
    const cpC = permRankRange(cp, 0, 8, 0);
    const epC = permRankRange(ep, 0, 8, 0);
    const spC = permRankRange(ep, 8, 4, 8);
    if (p1Len + h2(cpC, epC, spC) >= this.bestLen) return;
    const prevFace = p1Len > 0 ? FACE_OF[this.p1Path[p1Len - 1]] : -1;
    const finish = this.phase2(cpC, epC, spC, this.bestLen - 1 - p1Len, prevFace);
    if (finish && p1Len + finish.length < this.bestLen) {
      this.best = this.p1Path.slice(0, p1Len).concat(finish);
      this.bestLen = this.best.length;
    }
  }

  p1dfs(t: number, f: number, s: number, depthLeft: number, depth: number, prevFace: number): void {
    if (depthLeft === 0) {
      if (t === 0 && f === 0 && s === 0) this.tryFinish(depth);
      return;
    }
    if (Math.max(twistSlicePrune[t * 495 + s], flipSlicePrune[f * 495 + s]) > depthLeft) return;
    if (this.nodes > this.cap) return;
    this.nodes++;
    const allowed = ALLOWED[prevFace + 1];
    const tBase = t * 18, fBase = f * 18, sBase = s * 18;
    for (let move = 0; move < 18; move++) {
      if (!allowed[move]) continue;
      this.p1Path[depth] = move;
      this.p1dfs(twistMove[tBase + move], flipMove[fBase + move], sliceMove[sBase + move],
        depthLeft - 1, depth + 1, FACE_OF[move]);
      if (this.nodes > this.cap) return;
    }
  }

  // Search for a solution of total length at most `target`, spending at
  // most until the node cap.  Phase-1 depths ascend; a leaf is only
  // finished when its phase-2 lower bound fits the target.
  searchTarget(t: number, f: number, s: number, target: number, cap: number): boolean {
    this.cap = cap;
    const savedBest = this.best, savedLen = this.bestLen;
    this.bestLen = target + 1;
    const minP1 = h1(t, f, s);
    for (let p1Depth = minP1; p1Depth <= Math.min(target, 16); p1Depth++) {
      if (this.nodes > cap) break;
      this.p1dfs(t, f, s, p1Depth, 0, -1);
      if (this.bestLen <= target) return true;
    }
    if (this.bestLen > target) { this.best = savedBest; this.bestLen = savedLen; return false; }
    return true;
  }

  attempt(target: number, cap: number): boolean {
    const t = twistOf(this.cube.co), f = flipOf(this.cube.eo), s = sliceOf(this.cube.ep);
    return this.searchTarget(t, f, s, target, cap);
  }
  improve(cap: number): void {
    while (this.bestLen > 16 && this.bestLen < 99 && this.nodes < cap) {
      if (!this.attempt(this.bestLen - 1, cap)) break;
    }
  }
  solve(): number[] {
    if (isSolved(this.cube)) return [];
    const t = twistOf(this.cube.co), f = flipOf(this.cube.eo), s = sliceOf(this.cube.ep);
    const B = this.budget;
    // First a solution at most 20 moves, then keep lowering the target
    // while budget remains.  If 20 proves hard, relax the target so an
    // answer is always produced.
    if (!this.searchTarget(t, f, s, 20, B * 0.4)) {
      if (!this.searchTarget(t, f, s, 21, B * 0.75)) {
        this.searchTarget(t, f, s, 26, B * 4);
      }
    }
    while (this.bestLen > 16 && this.nodes < B) {
      if (!this.searchTarget(t, f, s, this.bestLen - 1, B)) break;
    }
    return this.best;
  }
}

// ---- Whole-cube rotations and the inverse cube, for search diversity ----
// Facelet geometry: position and outward normal of each of the 54 facelets.
const FACELET_POS: number[][] = [];
const FACELET_NORMAL: number[][] = [];
for (let face = 0; face < 6; face++) {
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    let pos: number[], normal: number[];
    if (face === 0) { pos = [c - 1, 1, r - 1]; normal = [0, 1, 0]; }
    else if (face === 1) { pos = [1, 1 - r, 1 - c]; normal = [1, 0, 0]; }
    else if (face === 2) { pos = [c - 1, 1 - r, 1]; normal = [0, 0, 1]; }
    else if (face === 3) { pos = [c - 1, -1, 1 - r]; normal = [0, -1, 0]; }
    else if (face === 4) { pos = [-1, 1 - r, c - 1]; normal = [-1, 0, 0]; }
    else { pos = [1 - c, 1 - r, -1]; normal = [0, 0, -1]; }
    FACELET_POS.push(pos); FACELET_NORMAL.push(normal);
  }
}
const FACE_DIR = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
type VecFn = (v: number[]) => number[];
const BASE_ROTATIONS: VecFn[] = [
  ([x, y, z]) => [x, y, z],
  ([x, y, z]) => [x, -z, y],
  ([x, y, z]) => [x, -y, -z],
  ([x, y, z]) => [x, z, -y],
  ([x, y, z]) => [-y, x, z],
  ([x, y, z]) => [y, -x, z],
];
// All 24 whole-cube rotations (signed axis permutations, determinant +1),
// the six axis representatives first.
const ALL_ROTATIONS: VecFn[] = [...BASE_ROTATIONS];
{
  const seen = new Set(ALL_ROTATIONS.map((r) =>
    [r([1, 0, 0]), r([0, 1, 0]), r([0, 0, 1])].flat().join(',')));
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const permSign = (p: number[]): number =>
    (p[0] - p[1]) * (p[0] - p[2]) * (p[1] - p[2]) > 0 ? 1 : -1;
  for (const p of perms) for (let mask = 0; mask < 8; mask++) {
    const signs = [0, 1, 2].map((i) => (mask >> i) & 1 ? -1 : 1);
    if (permSign(p) * signs[0] * signs[1] * signs[2] !== 1) continue;
    const rot: VecFn = (v) => [signs[0] * v[p[0]], signs[1] * v[p[1]], signs[2] * v[p[2]]];
    const key = [rot([1, 0, 0]), rot([0, 1, 0]), rot([0, 0, 1])].flat().join(',');
    if (!seen.has(key)) { seen.add(key); ALL_ROTATIONS.push(rot); }
  }
}
const ROTATION_COUNT = 6;
const ROTATIONS = ALL_ROTATIONS.slice(0, ROTATION_COUNT);
function rotateFacelets(s: string, rot: VecFn): { facelets: string; moveMap: number[] } {
  const out = new Array(54).fill('?');
  const indexOf = (pos: number[], normal: number[]): number => {
    for (let i = 0; i < 54; i++) {
      const p = FACELET_POS[i], n = FACELET_NORMAL[i];
      if (p[0] === pos[0] && p[1] === pos[1] && p[2] === pos[2] &&
          n[0] === normal[0] && n[1] === normal[1] && n[2] === normal[2]) return i;
    }
    return -1;
  };
  for (let i = 0; i < 54; i++) {
    out[indexOf(rot(FACELET_POS[i]), rot(FACELET_NORMAL[i]))] = s[i];
  }
  // Relabel colours so centres are standard again.
  const relabel: Record<string, string> = {};
  for (let face = 0; face < 6; face++) relabel[out[9 * face + 4]] = FACES[face];
  const facelets = out.map((ch) => relabel[ch]).join('');
  // A move on face F of the rotated cube is a move on the original face
  // whose direction rotates to F's direction.
  const moveMap: number[] = [];
  for (let m = 0; m < 18; m++) {
    const dir = FACE_DIR[(m / 3) | 0];
    let origFace = 0;
    for (let f = 0; f < 6; f++) {
      const rd = rot(FACE_DIR[f]);
      if (rd[0] === dir[0] && rd[1] === dir[1] && rd[2] === dir[2]) origFace = f;
    }
    moveMap.push(origFace * 3 + (m % 3));
  }
  return { facelets, moveMap };
}
function cubieToFacelets(c: Cubie): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++)
    out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++)
    out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}
function inverseFacelets(s: string): string {
  const c = parseFacelets(s);
  if (!c) return s;
  const inv = solvedCubie();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return cubieToFacelets(inv);
}
const invertMove = (m: number): number => ((m / 3) | 0) * 3 + [2, 1, 0][m % 3];

function solveFacelets(facelets: string, budget: number): string {
  const original = parseFacelets(facelets.trim());
  if (!original) return '';
  if (isSolved(original)) return '';
  type Variant = { solver: Solver; moveMap: number[]; inverse: boolean };
  const variants: Variant[] = [];
  for (const rot of ROTATIONS) {
    for (const inverse of [false, true]) {
      const base = inverse ? inverseFacelets(facelets.trim()) : facelets.trim();
      const { facelets: rotated, moveMap } = rotateFacelets(base, rot);
      const cube = parseFacelets(rotated);
      if (cube) variants.push({ solver: new Solver(cube, budget), moveMap, inverse });
    }
  }
  const toOriginal = (v: Variant): number[] => {
    let moves = v.solver.best.map((m) => v.moveMap[m]);
    if (v.inverse) moves = moves.reverse().map(invertMove);
    return moves;
  };
  const valid = (moves: number[]): boolean => {
    const check = cloneCubie(original);
    for (const m of moves) applyMove(check, m);
    return isSolved(check);
  };
  // Screen every variant at target 20 with an equal share of half the
  // budget, then spend the rest improving the most promising variants.
  const screenCap = Math.floor(budget * SCREEN_FRACTION / variants.length);
  for (const v of variants) v.solver.attempt(SCREEN_TARGET, screenCap);
  let found = variants.filter((v) => v.solver.bestLen <= SCREEN_TARGET && valid(toOriginal(v)));
  if (found.length === 0) {
    for (const v of variants) v.solver.attempt(21, screenCap * 2);
    found = variants.filter((v) => v.solver.bestLen <= 21 && valid(toOriginal(v)));
  }
  if (found.length === 0) {
    // Guaranteed-answer fallback on the plain orientation.
    const plain = variants[0];
    plain.solver.attempt(26, budget * 4);
    found = [plain];
  }
  found.sort((a, b) => a.solver.bestLen - b.solver.bestLen || a.solver.nodes - b.solver.nodes);
  const top = found.slice(0, TOP_COUNT);
  const spent = variants.reduce((sum, v) => sum + v.solver.nodes, 0);
  const remaining = Math.max(0, budget - spent);
  for (const v of top) v.solver.improve(v.solver.nodes + Math.floor(remaining / top.length));
  let bestMoves: number[] | null = null;
  for (const v of variants) {
    if (v.solver.bestLen >= 99) continue;
    const moves = toOriginal(v);
    if (valid(moves) && (!bestMoves || moves.length < bestMoves.length)) bestMoves = moves;
  }
  return bestMoves ? bestMoves.map(moveName).join(' ') : '';
}

const NODE_BUDGET = 2500000;
const SCREEN_FRACTION = 0.5;
const SCREEN_TARGET = 20;
const TOP_COUNT = 3;

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR || process.env.INPUT_DIR ||
    (existsSync('/input') ? '/input' : 'input');
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || process.env.OUTPUT_DIR ||
    (existsSync('/output') || inputDir === '/input' ? '/output' : 'output');
  let ids: string[] = [];
  try {
    ids = readdirSync(inputDir, { withFileTypes: true })
      .filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch { ids = []; }
  if (ids.length === 0) ids = Array.from({ length: 10 }, (_, i) => 'i' + String(i + 1).padStart(3, '0'));
  for (const id of ids) {
    let facelets = '';
    try { facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8'); } catch { facelets = ''; }
    const answer = facelets ? solveFacelets(facelets, NODE_BUDGET) : '';
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), answer ? answer + '\n' : '\n');
  }
}
main();
