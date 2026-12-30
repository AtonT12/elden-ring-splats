/* _engine.mjs — loads the pure ES modules and hands the tests the same
   `ER.*` shaped object the classic scripts used to expose. */
export async function loadEngine() {
  const m = await import('../src/index.js');
  return {
    core: m.C,
    bus: m.bus,
    flags: m.flags,
    geometry: m.geometry,
    materials: m.materials,
    sdf: m.sdf,
    sample: { build: m.build, quotas: m.quotas, sortPosition: m.sortPosition },
    camera: m.camera,
    ui: {
      computeLayout: m.computeLayout,
      mergeIntent: m.mergeIntent,
      latestQueue: m.latestQueue
    }
  };
}
