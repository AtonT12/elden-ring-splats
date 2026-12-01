# SPLATLANDS

**Procedural gaussian-splat dioramas of the Lands Between.**

Three realms — *Erdtree*, *Limgrave*, *Caelid* — rendered in real time with zero assets: no meshes, no textures, no PLY/SPLAT files. Every splat is sampled in your browser from signed distance fields, and the whole pipeline is deterministic: the same `realm` + `seed` + `count` always yields the identical cloud (an 8-hex content hash is shown in the footer, so any frame is shareable as a URL).

## Current visual-overhaul status

This branch carries a larger cinematic overhaul of the procedural dioramas:

- **Gate A approved** after expanding the floating islands, filling the outer land, and fixing a heightfield truncation bug that could leave one side of an island missing.
- **Erdtree vertical slice complete and awaiting Gate B visual sign-off**: hierarchical tree skeleton, roots, layered canopy, rebuilt ruins/gate/path/rubble, material parameter hierarchy, weathering, improved AO, cinematic grade and a reworked 16-color palette.
- **Limgrave and Caelid currently have the new island scale and outer content** (expanded pine/dead-tree fields, stones and outer ruins). Their final material, weather and palette passes are the next stage.
- Presentation UI and final mobile/full-frame integration are not complete yet.

The branch is intentionally not merged while Gate B is pending.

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
| `1` `2` `3` | switch realm |
| `V` | cycle available cinematic shots (hero / wide / detail where present) |
| `H` | collapse panel |
| `R` / double-click | reset the current shot |
| `Space` | pause animation |

The UI exposes seed, splat count (default **150,000**, range 50,000–300,000), pixel-art view and live stats (FPS, generation/sort time, cloud hash). Everything is also deep-linkable via query params:

```text
?realm=caelid&seed=aster&count=150000&px=3      # share a composition
?shot=hero|wide|detail                          # cinematic camera preset
?view=normals|ao|depth                          # debug views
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

Shared deterministic geometry lives in `js/geometry.js`: curved swept tubes, eroded ellipsoids, ruined walls with real openings, branch skeletons, weighted segment spending and exclusion-aware scattering. Erdtree builds one shared tree skeleton in `scene.prepare(B)` so roots, trunk, boughs and canopy all agree and changing the splat count never rearranges the landmark.

`js/materials.js` gives every material a stable ID and normalized render parameters. A cloud carries `mat:Uint16Array`; the renderer packs IDs into the unused `Dp.w` channel and looks up up to 32 materials via a uniform table.

`js/sample.js`:
- allocates exact emitter quotas (`weight × importance`, with optional minimum shares),
- records per-emitter `produced/trimmed/refilled/cloned` statistics,
- bakes AO, soft shadows, moss/dust/wear/erosion and wetness into color,
- creates a full-point content hash over position, normal, color, alpha and material ID.

`js/render.js` uses one instanced gaussian draw with view-dependent material specular computed in the vertex stage, a 4096-bucket two-segment depth sort (more precision near the subject), analytic height fog, sky, moon/cloud passes, HDR-sensitive bloom, ACES, per-realm grade, optional FXAA/grain/vignette, and the Bayer-dithered 16-color pixel path. GPU resources are rebuilt after WebGL context restoration.

The heightfield generator collects the full valid grid before spending its point quota, then samples uniformly across it; this prevents a straight truncation across one side of a large island.

## File map

| File | Role |
| --- | --- |
| `js/core.js` | math, noise, PRNGs, mini mat4, event bus |
| `js/geometry.js` | reusable procedural geometry, branch trees, scatter, emitter budget helpers |
| `js/materials.js` | material identity/defaults and packed render parameters |
| `js/sdf.js` | shape generators + the three realm definitions (the “art”) |
| `js/sample.js` | cloud sampling, quota contract, `prepare` hook, light/weather baking |
| `js/camera.js` | orbital camera, fitted shots, inertia, eased reset |
| `js/render.js` | raw WebGL2 renderer — material lighting, sorting, sky and post |
| `js/ui.js` | panel & loading UI; emits to the bus only |
| `js/main.js` | assembly: boot, state machine, LRU cloud cache, frame loop, bench, selftest |
| `scripts/emitter-report.mjs` | read-only per-emitter quota/production report into `artifacts/` |

## Tests & checks

- `npm test` — pure-node tests (determinism, structural invariants, sampler/quota contracts, material IDs, camera fitting, coastal coverage). DOM/WebGL modules are excluded by design.
- `npm run lint` — syntax pass over every source file.
- `?selftest=1` — verifies what only a real GPU context can prove (matrices, sort monotonicity, material IDs, shader programs, post targets, permutation integrity); results surface in the page title for headless runs.

Current branch baseline: **34 Node tests passing**, browser selftest **18/18**. WebGL context loss/restore is manually verified. At 150k splats, render timing remains comfortably above 60 FPS on the reference desktop GPU; generation currently sits around 0.5–1.0 s depending on software/GPU JIT state, under the 2 s absolute budget.
