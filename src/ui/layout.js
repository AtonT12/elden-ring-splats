/* layout.js — pure layout + build-intent helpers. No DOM, no bus: the app
   shell wires these to the canvas and the build queue. */

export function computeLayout(o) {
  o = o || {};
  var sw = Math.max(1, Math.floor(o.sw || 1));
  var sh = Math.max(1, Math.floor(o.sh || 1));
  var pixelArt = !!o.pixelArt;
  var res = o.res || { w: 1024, h: 576 };
  var rw = Math.max(1, Math.floor(res.w || 1));
  var rh = Math.max(1, Math.floor(res.h || 1));
  var iw, ih, cssW, cssH, scale;

  if (pixelArt) {
    var px = Math.max(2, Math.floor(o.px || 3));
    iw = Math.max(1, Math.ceil(sw / px));
    ih = Math.max(1, Math.ceil(sh / px));
    cssW = iw * px;
    cssH = ih * px;
    scale = px;
  } else {
    var s = Math.min(rw / sw, rh / sh);
    iw = Math.max(1, Math.round(sw * s));
    ih = Math.max(1, Math.round(sh * s));
    if (iw > rw) { iw = rw; ih = Math.max(1, Math.round(iw * sh / sw)); }
    if (ih > rh) { ih = rh; iw = Math.max(1, Math.round(ih * sw / sh)); }
    cssW = sw;
    cssH = sh;
    scale = Math.min(cssW / iw, cssH / ih);
  }
  return { iw: iw, ih: ih, cssW: cssW, cssH: cssH, scale: scale };
}

export function mergeIntent(base, change) {
  var out = {}, k;
  base = base || {};
  change = change || {};
  for (k in base) if (Object.prototype.hasOwnProperty.call(base, k)) out[k] = base[k];
  for (k in change) if (Object.prototype.hasOwnProperty.call(change, k)) out[k] = change[k];
  return out;
}

/* Runs one build at a time. Every submit bumps the token; only a result
   whose token is still current may reach apply(). Later intent changes are
   merged field-by-field and start immediately after the running build. */
export function latestQueue(run, apply, initial) {
  var q = {
    token: 0, building: false, pending: null,
    intent: mergeIntent({}, initial || {}),
    onError: null
  };
  var idle = [];
  function notify() {
    if (q.building || q.pending) return;
    var waiters = idle;
    idle = [];
    waiters.forEach(function (fn) { fn(); });
  }
  function start(snapshot, token) {
    q.building = true;
    var p;
    try { p = run(snapshot, token); }
    catch (e) { p = Promise.reject(e); }
    Promise.resolve(p).then(function (result) {
      q.building = false;
      if (token === q.token) apply(result, snapshot, token);
      if (q.pending) {
        q.pending = null;
        start(mergeIntent({}, q.intent), q.token);
      } else {
        notify();
      }
    }, function (err) {
      q.building = false;
      if (token === q.token && typeof q.onError === 'function') q.onError(err);
      if (q.pending) {
        q.pending = null;
        start(mergeIntent({}, q.intent), q.token);
      } else {
        notify();
      }
    });
  }
  function submit(change) {
    q.token++;
    q.intent = mergeIntent(q.intent, change || {});
    if (q.building) q.pending = mergeIntent(q.pending, change || {});
    else start(mergeIntent({}, q.intent), q.token);
    return q.token;
  }
  function whenIdle() {
    return new Promise(function (resolve) {
      if (!q.building && !q.pending) resolve();
      else idle.push(resolve);
    });
  }
  return { state: q, submit: submit, whenIdle: whenIdle };
}
