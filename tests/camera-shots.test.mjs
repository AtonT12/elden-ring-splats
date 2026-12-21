import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './_engine.mjs';

const ER = await loadEngine();
const C = ER.core;

function eyeFor(p) {
  const cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
  return [
    p.target[0] + p.dist * cp * Math.sin(p.yaw),
    p.target[1] + p.dist * sp,
    p.target[2] + p.dist * cp * Math.cos(p.yaw)
  ];
}

function assertFits(p, bounds, aspect) {
  const eye = eyeFor(p);
  const view = C.mat4.create(), proj = C.mat4.create(), mvp = C.mat4.create();
  C.mat4.lookAt(view, eye, p.target, [0, 1, 0]);
  C.mat4.perspective(proj, ER.camera.FOV, aspect, ER.camera.NEAR, ER.camera.FAR);
  C.mat4.multiply(mvp, proj, view);
  const limit = 1 - p.padding + 1e-6;
  for (let level = 0; level < 2; level++) {
    const y = level ? bounds.yMin : bounds.yMax;
    for (let i = 0; i < 24; i++) {
      const a = i / 24 * Math.PI * 2;
      const x = bounds.cx + Math.cos(a) * bounds.radius;
      const z = bounds.cz + Math.sin(a) * bounds.radius;
      const cx = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
      const cy = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
      const cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
      assert.ok(cw > 0, 'bounds sample behind camera');
      assert.ok(Math.abs(cx / cw) <= limit, `x outside at aspect ${aspect}`);
      assert.ok(Math.abs(cy / cw) <= limit, `y outside at aspect ${aspect}`);
    }
  }
}

test('fitPreset contains the full cylinder at extreme aspects and varying yaw', () => {
  for (const id of ['erdtree', 'limgrave', 'caelid']) {
    const scene = ER.sdf.scenes[id];
    for (const shotName of Object.keys(scene.shots)) {
      const base = scene.shots[shotName];
      if (base.fit === false) {
        const fixed = ER.camera.resolveShot(scene, shotName, 1.6);
        const portrait = ER.camera.resolveShot(scene, shotName, 0.46);
        assert.ok(Number.isFinite(fixed.dist), 'fixed shot must have finite distance');
        assert.ok(fixed.maxDist >= 62);
        assert.ok(portrait.dist > fixed.dist * 1.25,
          `${id}.${shotName} must widen for a portrait stage`);
        assert.ok(portrait.maxDist >= portrait.dist * 1.25);
        continue;
      }
      for (const aspect of [0.46, 1, 1.78, 2.67]) {
        const narrow = ER.camera.fitPreset(base, scene.bounds, 0.46, base.padding);
        const wide = ER.camera.fitPreset(base, scene.bounds, 2.67, base.padding);
        assert.ok(narrow.dist >= wide.dist - 1e-6);
        for (let i = 0; i < 8; i++) {
          const p = ER.camera.fitPreset(
            Object.assign({}, base, { yaw: base.yaw + i / 8 * Math.PI * 2 }),
            scene.bounds, aspect, base.padding
          );
          assert.ok(Number.isFinite(p.dist) && p.dist >= ER.camera.MIN_D);
          assertFits(p, scene.bounds, aspect);
        }
      }
    }
  }
});

test('resolveShot falls back to hero and preserves source presets', () => {
  const scene = ER.sdf.scenes.limgrave;
  const before = JSON.stringify(scene.shots.hero);
  const hero = ER.camera.resolveShot(scene, 'hero', 1.6);
  const missing = ER.camera.resolveShot(scene, 'does-not-exist', 1.6);
  assert.ok(hero.maxDist >= 62);
  assert.ok(missing.maxDist >= 62);
  assert.equal(JSON.stringify(scene.shots.hero), before);
});

test('continent overview (radius 55) fits at portrait and landscape aspects', () => {
  const scene = {
    bounds: { cx: 0, cz: -3, radius: 55, yMin: -4.2, yMax: 24.5 },
    shots: { overview: { yaw: 0, pitch: 0.36, dist: 110, target: [0, 2, -4], padding: 0.06, focus: 'hero', fit: true } },
    anchors: { hero: [0, 2, -4] }
  };
  const portrait = ER.camera.resolveShot(scene, 'overview', 0.46);
  const landscape = ER.camera.resolveShot(scene, 'overview', 1.78);
  for (const p of [portrait, landscape]) {
    assert.ok(Number.isFinite(p.dist), 'dist must be finite');
    assert.ok(p.maxDist >= p.dist * 1.25, 'maxDist must cover dist*1.25');
  }
  assertFits(portrait, scene.bounds, 0.46);
  assertFits(landscape, scene.bounds, 1.78);
  assert.ok(Number.isFinite(portrait.dist) && portrait.dist > landscape.dist,
    `portrait dist ${portrait.dist} must exceed landscape ${landscape.dist}`);
  assert.ok(portrait.dist < 600, `portrait dist ${portrait.dist} must be below search hi 600`);
});

test('camera manual state, maxDist and auto ease-in behave as specified', () => {
  const cam = ER.camera.create({ yaw: 0, pitch: 0.1, dist: 20, target: [0, 2, 0] });
  assert.equal(cam.manual, false);
  cam.drag(5, 0);
  assert.equal(cam.manual, true);
  cam.reset({ yaw: 0, pitch: 0.1, dist: 20, target: [0, 2, 0] }, 10);
  assert.equal(cam.manual, false);

  cam.maxDist = 80;
  cam.wheel(100000);
  assert.equal(cam.tDist, 80);

  const cam2 = ER.camera.create({ yaw: 0, pitch: 0.1, dist: 20, target: [0, 2, 0] });
  cam2.auto = true;
  cam2.autoHold = 0;
  const y0 = cam2.yaw;
  cam2.update(1 / 60);
  const first = cam2.yaw - y0;
  for (let i = 0; i < 120; i++) cam2.update(1 / 60);
  const y1 = cam2.yaw;
  cam2.update(1 / 60);
  const later = cam2.yaw - y1;
  assert.ok(first > 0 && first < later * 0.5);
});
