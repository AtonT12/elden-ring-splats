/* gate.mjs — shared coverage gate math (§2 main口径).
   hole ≤ max(old*1.5, 0.003); thin ≤ max(old*1.15, old+0.01).
   relaxed=true doubles both limits (q0/q1 fallback tiers, M1.6).
   Used by cover.mjs (probe path) and app-cover.mjs (real-app path). */
export function gateCheck(cov, old, relaxed) {
  const k = relaxed ? 2 : 1;
  const holeLim = k * Math.max(old.hole * 1.5, 0.003);
  const thinLim = k * Math.max(old.thin * 1.15, old.thin + 0.01);
  const ok = cov.hole <= holeLim && cov.thin <= thinLim;
  return { ok, holeLim, thinLim };
}
