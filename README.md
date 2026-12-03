# SPLATLANDS

**Procedural gaussian-splat dioramas of the Lands Between.**

![Erdtree — the Gilded Bough, captured from the live app at 1600×900](docs/screenshots/erdtree.jpg)

Three realms — *Erdtree*, *Limgrave*, *Caelid* — rendered in real time with zero assets: no meshes, no textures, no PLY/SPLAT files. Every splat is sampled in your browser from signed distance fields, and the whole pipeline is deterministic: the same `realm` + `seed` + `count` always yields the identical cloud (an 8-hex content hash is shown in the footer, so any frame is shareable as a URL).

## Current status

This branch has completed the full SPLATLANDS hole-fix and pipeline plan (phases 0–6,
one commit per phase on `splatlands-cecullar-combination`): baseline infrastructure with
coverage view and batch benchmarks, render-side hole fixes (solid radius gain, backface
fade, density scaling, cover boost), low-discrepancy sampling with rebuilt baselines,
the composite → final post pipeline, the opt-in B-lite surface path, on-demand looping
with animation-aware sorting, and static accumulation AA plus sun shafts.

All three realms have:

- hierarchical procedural landmarks and real openings/arches,
- a material hierarchy with roughness, metalness, wetness and emissive response,
- baked weathering, AO and per-realm color grading,
- a full-frame cinematic stage with a floating bottom dock and a collapsed advanced panel,
- real progress reporting and a latest-intent build queue with no stale-scene overwrites.

| Limgrave — Stormveil March | Caelid — the Scarlet Waste |
| --- | --- |
| ![Limgrave — Stormveil March](docs/screenshots/limgrave.jpg) | ![Caelid — the Scarlet Waste](docs/screenshots/caelid.jpg) |

Screenshots above are fresh captures from the current branch
(`?realm=…&seed=aster&count=150000&freeze=1&autostart=1&capture=1&quality=3&shot=hero`
at 1600×900, hashes `1A3A4D1B` / `11E14C63` / `5F596285` matching
`baselines/hash.json`). Per-realm hero/wide/detail references plus the Erdtree
coverage view live in `baselines/screenshots/` under the same settings.

Route C remains metadata/LOD scaffolding only: bounds, zones, anchors, shots and the procedural generators are reusable, but there is no streaming, continuous terrain or first-person mode.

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
?view=normals|ao|depth|cover                    # debug views (cover shows raw alpha)
?pa=1&dith=0.6&px=3                             # pixel-art pipeline
?selftest=1                                     # in-browser GPU consistency check
?quality=0..3  ?sortHz=15  ?bloom=0  ?dof=0     # feature switches
?aa=0  ?grain=0  ?vignette=0  ?hdr=0           # post/fallback switches
?gain=1.6 ?back=1 ?dens=1 ?comp=1 ?ofloor=0.5 ?cb=1.5  # hole-fix tuning
?surf=classic|smooth                            # B-lite surface path (smooth opt-in)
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

`js/render.js` uses one instanced gaussian draw with view-dependent material specular computed in the vertex stage, a 4096-bucket two-segment depth sort (more precision near the subject, animation-aware via `sortPosition`), analytic height fog, sky, moon/cloud passes, HDR-sensitive bloom, ACES, per-realm grade, optional FXAA/grain/vignette/DOF (with a per-shot DOF scale), and the Bayer-dithered 16-color pixel path. The pipeline is splat → composite (`R.progComposite` to `R.ldrFbo`) → final (`R.progFinal` to screen): composite does sky/alpha compositing with `uCoverBoost`, fixed micro-clarity, bloom, exposure/ACES/gamma/grade and debug early-returns; final does display-space FXAA → grain → vignette → palette quant (vignette before quant, so pixel mode outputs pure palette colors). Solid materials get `uSolidGain` (default 1.6), backfaces fade via `uBack`, density scales via `R.density`, small quads are energy-compensated, and anisotropy is floored by `uOriFloor`. `?surf=smooth` opts into the B-lite surface path (far → depth shell → additive accumulate/resolve → volume, order-independent, cover from the classic path, smooth forces `coverBoost=1.0`); classic is the default and pixel-identical. Static frames accumulate up to 16 Halton-jittered HDR samples into a history buffer (`R.accumReset` on any camera/param/resize/animate change); Erdtree/Caelid add a 12-tap sun radial shaft (`R.shaft`, Limgrave off). GPU resources are rebuilt after WebGL context restoration.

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
| `scripts/baseline.mjs` | regenerate `baselines/hash.json` for the three realms |
| `scripts/emitter-report.mjs` | read-only per-emitter quota/production report into `artifacts/` |
| `baselines/` | committed hashes, ROI, bench/cover attribution, hero/wide/detail screenshots |
| `tests/slow/` | 150k hash + 75k budget contract (`npm run test:slow`, `npm run test:all`) |

## Tests & checks

- `npm test` — pure-node tests: determinism, structural invariants, sampler/quota contracts, material IDs, camera fitting and portrait widening, coastal coverage, full-stage layout, latest-intent build queue, strict URL parsing, solid/doubleSided flags, LDS uniformity, B-lite classification, on-demand scheduling, quality traversal.
- `npm run test:slow` — 3×150k baseline-hash match + 75k budget contract (about 2.5–3 min, not in `npm test`).
- `npm run test:all` — both suites.
- `npm run lint` — syntax pass over every source file.
- `?selftest=1` — verifies what only a real GPU context can prove (matrices, sort monotonicity via `sortPosition`, material IDs, shader programs, LDR/history targets, coverBoost upload, coverage metric, panel/dock state, full-stage canvas); results surface in the page title for headless runs.

Current branch baseline: **59 Node tests passing**, browser selftest **24/24** (verified headless: `SELFTEST PASS 24 FAIL 0`, cover erdtree hole 0.2%). WebGL context loss/restore is verified in-browser: the overlay appears, resources rebuild to the same 5 textures / 3 framebuffers / 2 buffers (classic; smooth adds depth+accum lazily, history is counted in the base), and the cloud hash is unchanged except for the single phase-2 rebuild.

At 150k splats, full-frame 1440×900, quality 3 (throughput, the batch `gl.finish()` metric — latency with per-frame readback is kept only for README continuity):

| Realm | Throughput | FPS | Sort | Generation |
| --- | --- | --- | --- | --- |
| Erdtree | 11.59 ms | 86 | 1.83 ms | 1.43 s |
| Limgrave | 8.27 ms | 121 | 2.15 ms | 0.93 s |
| Caelid | 9.24 ms | 108 | 1.77 ms | 1.17 s |

Budget is an absolute 5 ms throughput ceiling at Q3 (the old 1.25× relative gate no longer applies after the 1.6× solid gain roughly doubles quad area); generation stays under the 2 s browser absolute budget (Node does the same 150k in about 53 s per scene, used only for relative regression). Hole rate after phases 1–2 is at or under 15% of the phase-0 baseline and under 3% absolute on ground ROI; `?surf=smooth` targets under 1%. Two identical Limgrave detail captures produced byte-identical PNGs and the same HASH. The final matrix and raw performance record live in `baselines/` (`bench.json`, `cover-attribution.json`, `roi.json`).
