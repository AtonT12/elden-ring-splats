/* accum.js — 16-frame Halton running average (static scenes) + helpers.
   Mirrors js/render.js halton() + R.accumK semantics exactly. The GPU blit
   (CONSTANT_ALPHA running average into a history target) lives in the
   pipeline (Task 5); this module owns the schedule + counter so it is
   unit-testable without a browser. */

export function halton(i, b) {
  let f = 0, inv = 1 / b, cur = inv;
  while (i > 0) { f += (i % b) * cur; i = Math.floor(i / b); cur *= inv; }
  return f;
}

/* Weight of the incoming frame at step k (0-based). k>=16 means frozen
   (legacy R.accumK caps at 16 and staticAcc goes false). */
export function accumWeight(k) {
  return k < 16 ? 1 / (k + 1) : 0;
}

export function createAccumState() {
  return {
    k: 0,
    reset() { this.k = 0; },
    /* Returns the weight for this frame, then advances (capped at 16). */
    push() {
      const w = accumWeight(this.k);
      if (this.k < 16) this.k += 1;
      return w;
    }
  };
}
