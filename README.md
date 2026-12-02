# SPLATLANDS

**Procedural gaussian-splat dioramas of the Lands Between.**

![Erdtree — the Gilded Bough, captured from the live app at 1600×900](docs/screenshots/erdtree.jpg)

Three realms — *Erdtree*, *Limgrave*, *Caelid* — rendered in real time with zero assets: no meshes, no textures, no PLY/SPLAT files. Every splat is sampled in your browser from signed distance fields, and the whole pipeline is deterministic: the same `realm` + `seed` + `count` always yields the identical cloud (an 8-hex content hash is shown in the footer, so any frame is shareable as a URL).

## Current cinematic-overhaul status

This branch carries the complete Route B cinematic overhaul. Gate A was approved after expanding the floating islands, filling the outer land, and fixing a heightfield truncation bug that could leave one side of an island missing. The Erdtree vertical slice established the material/weather/grade/post language; Limgrave and Caelid now share it through their own palettes, weather and cinematic shots.

All three realms have:

- hierarchical procedural landmarks and real openings/arches,
- a material hierarchy with roughness, metalness, wetness and emissive response,
- baked weathering, AO and per-realm color grading,
- a full-frame cinematic stage with a floating bottom dock and a collapsed advanced panel,
- real progress reporting and a latest-intent build queue with no stale-scene overwrites.

| Limgrave — Stormveil March | Caelid — the Scarlet Waste |
| --- | --- |
| ![Limgrave — Stormveil March](docs/screenshots/limgrave.jpg) | ![Caelid — the Scarlet Waste](docs/screenshots/caelid.jpg) |

Route C remains metadata/LOD scaffolding only: bounds, zones, anchors, shots and the procedural generators are reusable, but there is no streaming, continuous terrain or first-person mode. The branch is not merged yet.

## Run

```bash
npm install   # single dependency: express (static dev server)
npm run dev   # → http://localhost:3000
```

There is no build step. `index.html` loads nine classic `<script>` tags whose **load order is the dependency order**, all hanging on a global `window.ER` namespace:

```text
core → geometry → materials → sdf → sample → camera → render → ui → main
```

## Controls

| Input | Action |
| --- | --- |
| drag / scroll | orbit & zoom |
| right-drag | pan |
| bottom dock | switch realm and hero/wide/detail shot |
| `1` `2` `3` | switch realm |
| `V` | cycle the shots available in the current realm |
| `H` | open/collapse the advanced panel (collapsed by default) |
| `R` / double-click | reset the current shot |
| `Space` | pause animation |

The floating panel exposes seed, splat count (default **150,000**, range 50,000–300,000), pixel-art view, post toggles and live stats (FPS, generation/sort time, cloud hash). Everything is also deep-linkable via query params:

```text
?realm=caelid&seed=aster&count=150000&px=3      # share a composition
?shot=hero|wide|detail                          # cinematic camera preset
?view=normals|ao|depth                          # debug views
?pa=1&dith=0.6&px=3                             # pixel-art pipeline
?selftest=1                                     # in-browser GPU consistency check
?quality=0..3  ?sortHz=15  ?bloom=0  ?dof=0     # feature switches
?aa=0  ?grain=0  ?vignette=0  ?hdr=0           # post/fallback switches
```

For repeatable captures use:

```text
/?realm=erdtree&seed=aster&count=150000&freeze=1&autostart=1&capture=1&quality=3&shot=hero
```

`freeze=1` freezes camera, splat animation, sky time and post grain. `bench=1&benchFrames=240&quality=3&freeze=1` runs a fixed-camera GPU timing loop and writes `window.__bench`.

## How it works

Each realm in `js/sdf.js` is a declarative definition: weighted emitters (ground, trunk, canopy, motes…), material tables, anchors, bounds, cinematic shots, and a cheap analytic **macro SDF** used at bake time for ambient-occlusion probes and soft-shadow stepping.

Shared deterministic geometry lives in `js/geometry.js`: curved swept tubes, eroded ellipsoids, ruined walls with real openings, branch skeletons, weighted segment spending and exclusion-aware scattering. `scene.prepare(B)` now builds shared landmark and forest structure — the Erdtree skeleton, Limgrave pine forest, Caelid deadwood and scarlet cluster seeds — from `B.structRng`, so changing the splat count never rearranges the layout.

`js/materials.js` gives every material a stable ID and normalized render parameters (roughness, metalness, wetness, emissive, weather). A cloud carries `mat:Uint16Array`; the renderer packs IDs into the unused `Dp.w` channel and looks up up to **32** materials via a uniform table.

`js/sample.js`:
- allocates exact emitter quotas (`weight × importance`, with optional minimum shares),
- records per-emitter `produced/trimmed/refilled/cloned` statistics,
- bakes AO, soft shadows, moss/dust/wear/erosion and wetness into color,
- creates a full-point content hash over position, normal, color, alpha and material ID,
- forwards real generation progress to the UI.

`js/render.js` uses one instanced gaussian draw with view-dependent material specular computed in the vertex stage, a 4096-bucket two-segment depth sort (more precision near the subject), analytic height fog, sky, moon/cloud passes, HDR-sensitive bloom, ACES, per-realm grade, optional FXAA/grain/vignette/DOF (with a per-shot DOF scale), and the Bayer-dithered 16-color pixel path. GPU resources are rebuilt after WebGL context restoration.

`js/ui.js` + `js/main.js` own presentation. `ER.ui.computeLayout` is a pure full-stage layout function: the panel floats over the scene, the CSS frame covers the stage, and pixel mode keeps integer block sizes. The bottom dock switches realm and the shots that exist in the current scene. `ER.ui.latestQueue` implements the build contract: every intent bumps a token, changes made during a build merge field-by-field, only the newest result may update the cache, renderer and UI, and superseded builds are discarded.

The heightfield generator collects the full valid grid before spending its point quota, then samples uniformly across it; this prevents a straight truncation across one side of a large island.

## File map

| File | Role |
| --- | --- |
| `js/core.js` | math, noise, PRNGs, mini mat4, event bus |
| `js/geometry.js` | reusable procedural geometry, branch trees, scatter, emitter budget helpers |
| `js/materials.js` | material identity/defaults and packed render parameters |
| `js/sdf.js` | shape generators + the three realm definitions (the “art”) |
| `js/sample.js` | cloud sampling, quota contract, `prepare` hook, light/weather baking |
| `js/camera.js` | orbital camera, fitted shots, portrait widening, inertia, eased reset |
| `js/render.js` | raw WebGL2 renderer — material lighting, sorting, sky and post |
| `js/ui.js` | full-frame layout, dock, panel, real loading UI, latest-intent queue |
| `js/main.js` | assembly: boot, build queue, LRU cache, frame loop, bench, selftest |
| `scripts/emitter-report.mjs` | read-only per-emitter quota/production report into `artifacts/` |

## Tests & checks

- `npm test` — pure-node tests: determinism, structural invariants, sampler/quota contracts, material IDs, camera fitting and portrait widening, coastal coverage, full-stage layout, and the latest-intent build queue.
- `npm run lint` — syntax pass over every source file.
- `?selftest=1` — verifies what only a real GPU context can prove (matrices, sort monotonicity, material IDs, shader programs, post targets, permutation integrity, panel/dock state, full-stage canvas); results surface in the page title for headless runs.

Current branch baseline: **42 Node tests passing**, browser selftest **22/22**. WebGL context loss/restore is verified in-browser: the overlay appears, resources rebuild to the same 8 textures / 5 framebuffers / 2 buffers, and the cloud hash is unchanged.

At 150k splats, full-frame 1440×900, quality 3:

| Realm | Frame | FPS | Sort | Generation |
| --- | --- | --- | --- | --- |
| Erdtree | 1.98 ms | 504 | 0.60 ms | 0.99 s |
| Limgrave | 3.32 ms | 302 | 0.65 ms | 0.73 s |
| Caelid | 2.25 ms | 444 | 0.58 ms | 1.12 s |

All three are within the 1.25× Gate A frame-time baseline despite the larger internal buffer, and generation stays under the 2 s absolute budget. Two identical Limgrave detail captures produced byte-identical PNGs and the same HASH. The final matrix and raw performance record live in `artifacts/splatlands/final/`.
