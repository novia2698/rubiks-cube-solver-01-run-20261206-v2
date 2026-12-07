# Rubik's Cube Solver — make.fun rubiks-cube-solver-01

[![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/novia2698/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/novia2698/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A two-phase (Kociemba-style) 3x3x3 solver in a single `main.ts` (Node 22,
no dependencies), built for the make.fun bounty "Build the best Rubik's
Cube solver" ($150 over 50 paid places; entries close 8 December 2026
07:00 WIB). Each instance is a 54-letter facelet string scrambled by
16–18 half-turn-metric moves; the program answers all 10 instances of a
set in one run, writing `/output/<id>/solution.txt` for each
`/input/<id>/cube.txt`, aiming well inside the paid places rather than
merely solving.

## How it works

- Cubie model (corner/edge permutation + orientation) parsed from the
  Kociemba-order facelet string.
- Phase 1 coordinates — corner twist (2187), edge flip (2048), slice-edge
  positions (495) — drive the cube into the subgroup
  `<U,D,R2,L2,F2,B2>`; phase 2 coordinates — corner permutation, UD-edge
  permutation, slice-edge permutation — finish inside that subgroup.
  Move tables and BFS pruning tables (twist×slice, flip×slice,
  corner×slice-perm, edge×slice-perm) are generated at startup.
- Search is target-bound: first find a solution of at most 20 moves,
  then keep lowering the target while a fixed node budget lasts.
  Phase-2 finishes are optimal for their prefix (IDA*) and cached by
  subgroup state.
- The same search runs on 12 conjugates of the scramble — six whole-cube
  orientations (different subgroup axes) times the cube and its inverse —
  screened with an equal budget share, with the remaining budget spent
  improving the most promising variants. Solutions are mapped back and
  verified against the original cube before being written.
- Work is bounded by node count, never by the clock, so both grader
  executions produce byte-identical output. On the kit's practice set it
  averages about 19 moves per cube in roughly 16 seconds locally
  (60-second wall), versus about 21–22 for the house baseline.

## Run

```sh
node main.ts   # reads /input/i001..i010/cube.txt, writes /output/<id>/solution.txt
```

`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the directories for
local testing.

Built for [make.fun](https://make.fun/?ref=bpr1tvsc) — referral `bpr1tvsc`.
