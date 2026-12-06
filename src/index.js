/* index.js — pure-module barrel used by the tests and by the app shell.
   Deliberately excludes render/, ui/ (DOM) and main.js so `node --test` never
   touches a browser API. */
export { C, bus, flags, frameDelayInputs, nextFrameDelay } from './core/index.js';
export { geometry } from './art/geometry.js';
export { materials } from './art/materials.js';
export { sdf } from './art/sdf/index.js';
export { build, quotas, sortPosition } from './gen/sample.js';
export { camera } from './camera/camera.js';
export { computeLayout, mergeIntent, latestQueue } from './ui/layout.js';
