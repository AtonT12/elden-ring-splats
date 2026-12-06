/* schedule.js — frame pacing. Pure functions so the pause/wake wiring stays
   unit-testable without loading the app shell. */

export var now = (typeof performance !== 'undefined' && performance.now)
  ? function () { return performance.now(); }
  : function () { return Date.now(); };

/* -1 means "stop the rAF loop"; 0 means "next frame"; >0 is a soft delay. */
export function nextFrameDelay(s) {
  var active = !!(s.tween || Math.abs(s.vYaw || 0) > 1e-4 || Math.abs(s.vPitch || 0) > 1e-4 ||
    Math.abs(s.distDelta || 0) > 1e-2 || s.dirtySort || s.needsDraw || s.forceDraw);
  if (s.isSoftware) {
    if (active) return 110;
    if (s.animating || s.auto) return 420;
    return -1;
  }
  if (s.animating || s.auto || active) return 0;
  return -1;
}

/* Live state -> nextFrameDelay inputs. Paused freezes ALL ambient motion:
   `animating` and `auto` are both gated on !app.paused, so an idle-paused
   scene reaches delay -1 and the rAF loop actually stops instead of
   busy-spinning at display rate. */
export function frameDelayInputs(a, c, r) {
  return {
    animating: !a.paused && r.opts.animate > 0.5,
    auto: c.auto && !a.paused,
    tween: !!c.tween,
    vYaw: c.vYaw, vPitch: c.vPitch, distDelta: c.tDist - c.dist,
    dirtySort: a.dirtySort, needsDraw: a.needsDraw, forceDraw: a.forceDraw,
    isSoftware: r.isSoftware
  };
}
