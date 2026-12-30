/* camera.js — orbit rig with inertia, dolly, pan and tweened resets.
   Scale note: FAR is 520 so portrait overview of a ~55-radius continent
   (dist ~333 at aspect 0.46) plus far ridges behind the target (to
   horizontal radius ~169, up to ~500 from the eye) stays in frustum.
   Pan limits are bounds-derived via resolveShot (panRadius/panYMax on the
   preset); presets without them (existing small realms / direct create())
   keep the legacy 9 / [-1,14] clamps. MAX_D/MIN_D/pitch/FOV are unchanged —
   zoom-out headroom for large shots comes from preset.maxDist. */
  import { C } from '../core/index.js';
var mat4 = C.mat4;

  var MIN_D = 10, MAX_D = 62;
  var MIN_P = -0.38, MAX_P = 1.34;
  var FOV = 42 * Math.PI / 180;
  var NEAR = 0.4, FAR = 520;

  function easeInOut(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function fitPreset(preset, bounds, aspect, padding) {
    padding = padding === undefined ? 0.1 : padding;
    aspect = aspect || 1.6;
    var view = mat4.create(), proj = mat4.create(), mvp = mat4.create();
    var limit = 1 - padding - 0.005;
    var samples = [];
    for (var level = 0; level < 2; level++) {
      var y = level ? bounds.yMin : bounds.yMax;
      for (var i = 0; i < 96; i++) {
        var a = i / 96 * Math.PI * 2;
        samples.push(bounds.cx + Math.cos(a) * bounds.radius, y,
          bounds.cz + Math.sin(a) * bounds.radius);
      }
    }
    function fits(dist) {
      var cp = Math.cos(preset.pitch), sp = Math.sin(preset.pitch);
      var eye = [
        preset.target[0] + dist * cp * Math.sin(preset.yaw),
        preset.target[1] + dist * sp,
        preset.target[2] + dist * cp * Math.cos(preset.yaw)
      ];
      mat4.lookAt(view, eye, preset.target, [0, 1, 0]);
      mat4.perspective(proj, FOV, aspect, 0.4, FAR);
      mat4.multiply(mvp, proj, view);
      for (var k = 0; k < samples.length; k += 3) {
        var x = samples[k], yy = samples[k + 1], z = samples[k + 2];
        var cw = mvp[3] * x + mvp[7] * yy + mvp[11] * z + mvp[15];
        if (cw <= 0.001) return false;
        var nx = (mvp[0] * x + mvp[4] * yy + mvp[8] * z + mvp[12]) / cw;
        var ny = (mvp[1] * x + mvp[5] * yy + mvp[9] * z + mvp[13]) / cw;
        if (Math.abs(nx) > limit || Math.abs(ny) > limit) return false;
      }
      return true;
    }
    var lo = MIN_D, hi = 600;
    if (!fits(hi)) return Object.assign({}, preset, { dist: hi });
    if (fits(lo)) return Object.assign({}, preset, { dist: lo });
    for (var step = 0; step < 28; step++) {
      var mid = (lo + hi) * 0.5;
      if (fits(mid)) hi = mid;
      else lo = mid;
    }
    return Object.assign({}, preset, { dist: hi });
  }

  function resolveShot(scene, name, aspect) {
    var base = scene.shots && scene.shots[name] ? scene.shots[name]
      : (scene.shots && scene.shots.hero) || scene.camera;
    var a = aspect && aspect > 0 ? aspect : 1.6;
    var fitted;
    if (base.fit === false) {
      fitted = Object.assign({}, base);
      // Fixed cinematic framing is authored for landscape. A portrait stage
      // keeps the same subject but needs more distance to avoid crop.
      if (a < 1.6) {
        fitted.dist *= C.clamp(Math.pow(1.6 / Math.max(0.35, a), 0.38), 1, 1.9);
      }
    } else {
      fitted = fitPreset(base, scene.bounds, a, base.padding);
    }
    fitted.maxDist = Math.max(MAX_D, fitted.dist * 1.25);
    /* Bounds-derived pan limits (guard missing bounds: create() then
       falls back to the legacy 9 / 14). */
    if (scene.bounds) {
      if (Number.isFinite(scene.bounds.radius)) fitted.panRadius = scene.bounds.radius * 0.72;
      if (Number.isFinite(scene.bounds.yMax)) fitted.panYMax = Math.max(14, scene.bounds.yMax * 0.70);
    }
    return fitted;
  }

  function create(preset) {
    var cam = {
      yaw: preset.yaw, pitch: preset.pitch, dist: preset.dist, tDist: preset.dist,
      target: [preset.target[0], preset.target[1], preset.target[2]],
      vYaw: 0, vPitch: 0,
      auto: true, autoHold: 0, autoBlend: 0, paused: false,
      manual: false, maxDist: preset.maxDist || MAX_D,
      panRadius: preset.panRadius || 9, panYMax: preset.panYMax || 14,
      tween: null,
      _eye: [0, 0, 0], _view: mat4.create(), _proj: mat4.create(),
      aspect: 16 / 9
    };

    cam.eye = function () {
      var cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
      cam._eye[0] = cam.target[0] + cam.dist * cp * Math.sin(cam.yaw);
      cam._eye[1] = cam.target[1] + cam.dist * sp;
      cam._eye[2] = cam.target[2] + cam.dist * cp * Math.cos(cam.yaw);
      return cam._eye;
    };

    cam.view = function () {
      mat4.lookAt(cam._view, cam.eye(), cam.target, [0, 1, 0]);
      return cam._view;
    };

    cam.proj = function (aspect) {
      cam.aspect = aspect || cam.aspect;
      return mat4.perspective(cam._proj, FOV, cam.aspect, NEAR, FAR);
    };

    cam.drag = function (dx, dy) {
      cam.tween = null;
      cam.manual = true;
      cam.yaw -= dx * 0.0052;
      cam.pitch += dy * 0.0042;
      if (cam.pitch < MIN_P) cam.pitch = MIN_P;
      if (cam.pitch > MAX_P) cam.pitch = MAX_P;
      cam.vYaw = -dx * 0.00042;
      cam.vPitch = dy * 0.00034;
      cam.autoHold = 1.4;
    };

    cam.wheel = function (dy) {
      cam.manual = true;
      cam.tDist *= Math.exp(dy * 0.0011);
      if (cam.tDist < MIN_D) cam.tDist = MIN_D;
      if (cam.tDist > cam.maxDist) cam.tDist = cam.maxDist;
    };

    cam.pan = function (dx, dy) {
      cam.manual = true;
      var cp = Math.cos(cam.yaw), sp = Math.sin(cam.yaw);
      // camera right / up in world space
      var rx = cp, rz = -sp;
      var k = cam.dist * 0.0013;
      cam.target[0] += -dx * k * rx;
      cam.target[2] += -dx * k * rz;
      cam.target[1] += dy * k;
      var rad = Math.hypot(cam.target[0], cam.target[2]);
      if (rad > cam.panRadius) {
        cam.target[0] *= cam.panRadius / rad;
        cam.target[2] *= cam.panRadius / rad;
      }
      if (cam.target[1] < -1) cam.target[1] = -1;
      if (cam.target[1] > cam.panYMax) cam.target[1] = cam.panYMax;
      cam.autoHold = 1.4;
    };

    cam.release = function () { /* inertia carries on in update */ };

    // hold the camera still for a frame (used by ?freeze=1)
    cam.snap = function (presetObj) {
      cam.tween = null;
      cam.manual = false;
      cam.autoBlend = 0;
      cam.yaw = presetObj.yaw;
      cam.pitch = presetObj.pitch;
      cam.dist = presetObj.dist;
      cam.tDist = presetObj.dist;
      cam.target = presetObj.target.slice();
      if (presetObj.panRadius !== undefined) cam.panRadius = presetObj.panRadius;
      if (presetObj.panYMax !== undefined) cam.panYMax = presetObj.panYMax;
      cam.vYaw = cam.vPitch = 0;
    };

    cam.reset = function (presetObj, ms) {
      cam.manual = false;
      cam.autoBlend = 0;
      if (presetObj.panRadius !== undefined) cam.panRadius = presetObj.panRadius;
      if (presetObj.panYMax !== undefined) cam.panYMax = presetObj.panYMax;
      var from = {
        yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist,
        target: cam.target.slice()
      };
      // take the short way round
      var dy = presetObj.yaw - cam.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      cam.tween = {
        t: 0, ms: ms || 650, from: from,
        to: {
          yaw: cam.yaw + dy, pitch: presetObj.pitch, dist: presetObj.dist,
          target: presetObj.target.slice()
        }
      };
      cam.vYaw = cam.vPitch = 0;
      cam.tDist = presetObj.dist;
    };

    cam.update = function (dt) {
      if (cam.tween) {
        var tw = cam.tween;
        tw.t += dt * 1000;
        var k = Math.min(1, tw.t / tw.ms), e = easeInOut(k);
        cam.yaw = C.lerp(tw.from.yaw, tw.to.yaw, e);
        cam.pitch = C.lerp(tw.from.pitch, tw.to.pitch, e);
        cam.dist = C.lerp(tw.from.dist, tw.to.dist, e);
        cam.target[0] = C.lerp(tw.from.target[0], tw.to.target[0], e);
        cam.target[1] = C.lerp(tw.from.target[1], tw.to.target[1], e);
        cam.target[2] = C.lerp(tw.from.target[2], tw.to.target[2], e);
        if (k >= 1) cam.tween = null;
        cam.tDist = cam.dist;
        return true;
      }

      var moved = false;
      if (Math.abs(cam.vYaw) > 1e-5 || Math.abs(cam.vPitch) > 1e-5) {
        cam.yaw += cam.vYaw * dt * 60;
        cam.pitch += cam.vPitch * dt * 60;
        if (cam.pitch < MIN_P) { cam.pitch = MIN_P; cam.vPitch = 0; }
        if (cam.pitch > MAX_P) { cam.pitch = MAX_P; cam.vPitch = 0; }
        var damp = Math.pow(0.0016, dt);
        cam.vYaw *= damp; cam.vPitch *= damp;
        moved = true;
      }

      if (cam.auto && !cam.paused) {
        if (cam.autoHold > 0) {
          cam.autoHold -= dt;
          cam.autoBlend = 0;
        } else {
          cam.autoBlend = Math.min(1, cam.autoBlend + dt / 1.2);
          cam.yaw += 0.075 * cam.autoBlend * dt;
          moved = true;
        }
      }

      if (Math.abs(cam.tDist - cam.dist) > 1e-3) {
        cam.dist += (cam.tDist - cam.dist) * Math.min(1, dt * 10);
        moved = true;
      }
      return moved;
    };

    return cam;
  }

  export var camera = {
    create: create, fitPreset: fitPreset, resolveShot: resolveShot,
    FOV: FOV, NEAR: NEAR, FAR: FAR, MIN_D: MIN_D, MAX_D: MAX_D
  };
