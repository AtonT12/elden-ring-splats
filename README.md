# SPLATLANDS

**Procedural gaussian-splat continent of the Lands Between.**

![Lands Between — overview of the combined continent, captured from the live app at 1600×900](docs/screenshots/lands-overview.jpg)

The app now boots one combined scene, `lands` (label `LANDS BETWEEN`, sub `THE THREE REALMS`): three regions on one continuous continent — Erdtree centre-north, Limgrave west, Caelid east — joined by a lowland plain with a three-way road, under one shared sky/sun/lighting. Rendered in real time with zero assets: no external meshes, no textures, no PLY/SPLAT files (the default splat mode draws no mesh at all; the opt-in `?repr=hybrid` adds procedural meshes — see Hybrid representation below). Every splat is sampled in your browser from signed distance fields, and the whole pipeline is deterministic: the same `realm` + `seed` + `count` always yields the identical cloud (an 8-hex content hash is shown in the footer, so any frame is shareable as a URL). Default splat count is **600,000** (slider/URL range 150,000–900,000; `?count=` clamps 50,000–900,000 for harnesses). The old scenes `erdtree`/`limgrave`/`caelid` remain in `sdf.scenes` for tests/legacy harnesses only.

## Current status

`rekindle-webgpu` has completed the three.js WebGPU/TSL migration and the GPU-bake milestone (M1.1–M1.9, M2.1–M2.4 — see `.plan/HANDOFF.md` for the full ledger), and the app now boots the combined `lands` continent by default:

- **Renderer**: TSL splat material (vertex-shader lighting, 5 anim modes), world-space sky, explicit-RT post chain (additive 16-frame Halton accumulation → composite → final), `RenderPipeline`-free, tiered quality q0–q3 with startup benchmark + fps auto-step + dynamic resolution (`renderScale` 0.5–1.0); q4 *Ascended* is manual-only (auto never raises above q3), WebGL2 fallback capped at tier 2 (`?backend=webgl`).
- **Bake**: CPU reference bake split out of `push()` (`bakeLight`/`finishPoint`); GPU path packs per-point params (`packCloud`: `alb/wx` + `wpar` weathering params + `bakeAux` noAO/shadow masks) and runs one TSL compute dispatch — cone AO + sun transmittance + GPU weathering + light synthesis (`bakeCloudGPU`/`finishPointTSL` in `bakeGPU.js`) — then overwrites only the display `col`, keeping the CPU-recorded hash. `?bake=cpu|gpu|both` (default `gpu`; WebGL fallback stays CPU); `both` records `window.__bakediff` against `baselines/bake-compare.json`. Deterministic: same `realm|seed|count|sun` always yields the identical cloud **in every bake mode** — GPU-baked products never enter the hash, and the CPU path still matches `baselines/hash.json` exactly.
- **Sun**: `?sunAzimuth/?sunElevation` (or the drawer sliders) drive one shared sun through bake lighting, sky uniforms and the transmittance march; sun changes trigger a debounced rebuild, and the build cache key includes bake mode + effective sun.
- **Gen**: per-emitter worker pool (`src/gen/worker.js` + `pool.js`, ordered splice, hash-identical to single-thread; `?workers=off` disables it).
- **`lands` construction**: 58 materials (cap raised 32→64; realm mats namespaced `KEY@tag` — `@erd`/`@lim`/`@cae` — plus shared `FAR`/`FAR_DEEP`/`FAR_CLOUD`/`PLAIN`/`PLAIN_DK`/`ROAD`); 43 emitters (weights sum 476 = wrapped realm emitters 251 + world ground 140/skirt 11/far 6/cloudsea 3 + lowland content 65: crossroads 7, lake 10, chapel 9, graveyard 7, saplings 9, copse 8, stoneRing 7, boulders 8). Realm emitters are wrapped with translated `push` proxies and `tag:name` ids (`erd:trunk`, `lim:castle`, `cae:heroTree`, `erd:motes`, `lim:rain`, `cae:ash` …) so per-emitter RNG streams stay distinct; a world-level heightfield/edge/terrainMat/macro/wetness blend each realm's exact local `ground`/`terrainMat` (additive exports on the old scenes) into a lowland plain. Bounds `{cx:0, cz:-3, radius:55, yMin:-4.2, yMax:30}`; far ridges out to ~169.
- **Engine/scale updates for the continent**: material cap 64 (splat vertex-shader material-id clamp 0–63); camera FAR 520, `fitPreset` search up to 600, pan limits derived from bounds (`panRadius = radius*0.72`, `panYMax = max(14, yMax*0.70)`); chunked LOD far-prefix forced on for large-radius scenes (`radius > 30`) at q2+ with per-shot `lodDist = max(45, round(dist*1.6))` (overview ≈171 so it stays full-footprint; region shots ≈63–80 downscale distant regions), cover/bench/debug/WebGL still suppress it; fog raymarch `maxDist = max(60, halfSpan*2.2)` (old realms 60, lands ≈125), q3 fogSteps 24 / q4 48; bake voxel-field AABB excludes FAR-prefix materials (`boundsFromCloud`) and field/volume auto-coarsen resolution 0.5→1.0 when horizontal span >70 (`fieldRes`/`volumeResFor`); `volumeDensity` auto-res.

The combined continent has:

- hierarchical procedural landmarks and real openings/arches,
- a material hierarchy with roughness, metalness, wetness and emissive response,
- baked weathering, AO and per-realm color grading,
- one shared sky/sun/lighting across all three regions,
- a full-frame cinematic stage with a floating bottom dock and a collapsed controls drawer,
- real progress reporting and a latest-intent build queue with no stale-scene overwrites.

| Erdtree — the Gilded Bough | Limgrave — Stormveil March | Caelid — the Scarlet Waste |
| --- | --- | --- |
| ![Erdtree — the Gilded Bough](docs/screenshots/lands-erdtree.jpg) | ![Limgrave — Stormveil March](docs/screenshots/lands-limgrave.jpg) | ![Caelid — the Scarlet Waste](docs/screenshots/lands-caelid.jpg) |

Screenshots above are captures from the current branch
(`?realm=lands&shot=overview|erdtree|limgrave|caelid&seed=aster&count=600000&freeze=1&quality=3`
at 1600×900, 600k hash `96D71BBE`). The 150k determinism baseline is `baselines/hash.json`.

The continent is still one generated cloud for the default `?repr=splat` mode: there is no streaming or first-person mode — `?repr=hybrid` adds the opt-in chunked mesh path described below.

## Look and lowland pass

A beautification pass over the same three realms, same style, same scale, same road network:

- **Sky/atmosphere** (`src/render/sky/skyNode.js`): the gradient now splits on signed elevation instead of a slow `h` ramp, so the frame actually contains a horizon band, an indigo zenith and a blue-black abyss. A sun-azimuth lobe warms only the horizon on the sun side; below the horizon the same fbm reads as a cloud **sea** with perspective (the old `r.y+0.15` projection inverted for `r.y < -0.15` and smeared the lower half of the frame into streaks). One fbm call, unchanged cost.
- **Light**: the sun moved from 51° behind the camera to 34° behind the continent, slightly right, so the overview is back-lit with the glow in frame, the Erdtree shot gets the sunset, and the two ruin shots look away from it into a cool sky. Fog extinction is cool blue-grey against warm in-scatter; far ridges and cloud sea are cool and low-contrast (aerial perspective).
- **Erdtree**: trunk 13 → 16.5 units with a heavier crown shoulder, three bough tiers → four reaching further out, flatter and larger canopy pads, brighter gold, and a point budget to match (canopy 17→26, leaf clusters 5→9).
- **Materials**: grazing-angle rim is now weighted by `(1 - roughness)` — unweighted it fired on every ground splat and, being additive and albedo-independent, swamped the terrain's own colour. Brick-seam detail fades out with depth (it aliased into a halftone dot grid past ~30 units). Stone/roof/bark radii were raised so the surfel lattice closes at the default 600k. Ground normal jitter was halved (it was feeding the rim and reading as pink speckle).
- **GPU bake AO**: the continent's span forces the bake field to res 1.0, and at that coarseness a ground point reads its own surface as an occluder — the plain rendered at ~7% of its albedo on the default GPU bake (CPU: `207,171,106` vs GPU: `51,43,40` at the same pixel). `lands.aoAmt = 0.40` eases it without touching the field resolution.
- **Lowland content**: the plain between the realms was bare turf with a road on it. It now carries a waystone at the three-way fork, a lake with a wandering shoreline in the southern foreground, a ruined chapel (SW) and a walled graveyard (SE), a nine-stone ring (NE), nine golden saplings, three pine copses, and boulder fields with road-verge cairns. Every element hangs off the road network, nothing sits on a road or inside a realm, and every material is reused from a realm so the table stays at 58 entries.

## Hybrid mesh + splats (`?repr=hybrid`)

`?repr=splat` (the default) is unchanged. `?repr=hybrid` moves the static world onto an opaque mesh and keeps the splats for what they are good at:

- **Chunked terrain**: 10 land chunks of 40 m anchored at the Limgrave slice, chosen by the scene coast and coast-clipped so no plate hangs over the abyss; 0.5 m `hi` / 1 m `lo` terrain grids per chunk with per-chunk distance LOD (60 m), frustum culling, shared boundary vertices with central-difference normals across seams and a 0.7 m downward boundary skirt that hides hi↔lo LOD slits.
- **Landmarks**: the Limgrave 40 m slice (ruined wall + round tower, boulder, living tree with foliage, 12 000 **instanced** grass blades — one InstancedMesh over a 5-vertex blade template with per-instance matrix/tint), the Limgrave keep (block, crenellation, main tower + cone roof, broken tower, gatehouse, curtain walls), the Erdtree trunk + buttress roots + foot-city ring (8 towers, chord walls, cathedral, bridges; canopy/boughs stay splats), a Caelid cluster (boulders, dead tree, ruined wall) + the Caelid hero dead tree with a 12-tree dead grove + the Caelid stoneworks (10 leaning monoliths, the 2-wall ruin, 5 outer ruin slabs), and the lowland architecture (crossroads waystone, chapel, graveyard, 9-stone ring). Parametric, deterministic, own `mesh|…` RNG stream; `MESH_SCHEMA` 2; per-chunk and aggregate 8-hex mesh hash; the cloud RNG and splat baselines are untouched.
- **Material**: one `NodeMaterial` for every chunk — world-space triplanar detail per vertex layer (rock / soil / grass / masonry / bark), brick seams / strata / bark striation in both albedo and a finite-difference detail normal, matte GGX specular, distance-faded detail; lit with the splat bake's own `LIGHT` balance and `ALBEDO_MEAN` so the mesh sits at the splat world's exposure.
- **Shadow**: manual light-space orthographic depth map (the feature chunks rendered from the sun into a 1024/2048 HalfFloat RT, nearest-sampled, 3×3 PCF, normal offset), re-rendered only when the sun or mesh changes.
- **Composition**: the opaque mesh draws into the splat target before the transparent splats (which depth-test against it), writes view normal / depth / rough / metal into the G-buffer so GTAO, volumetric fog, TAA, DOF and SSGI/SSR see it, and outputs alpha 1 so the composite treats it as full cover.
- **Hybrid quota reallocation**: when the cloud is built for `?repr=hybrid`, the quota weights move budget away from the replaced ground emitter before sampling (ground ×0.30; erd:canopy ×2.2, erd:leafClusters ×2.0, lim:pines ×1.6, copse ×2.0) — 150k: ground 48029→16259, erd:canopy 7828→19256. Masking (terrain materials inside land chunks, keep/city/lowland/stone boxes, slice/Caelid/Erdtree volumes, ROT_BARK dead trees, FAR/FAR_DEEP ridges) plus `compactCloud` then drops the remaining replaced splats; per-chunk `meshBudget { total, masked }` is recorded on the cloud — a diagnostic only, since far/deadwood splats outside the chunk grid are counted in `meshMask` but not attributed to a chunk.
- **Splat canopy shadows**: canopy/leaf splats are clustered into coarse proxy spheres rendered cast-only into the same shadow map, so splat canopies cast a sun shadow without meshing them.
- **World edge**: a low-poly far ridge ring mesh (replacing the FAR/FAR_DEEP splat ridges) carries the horizon out past the coast; the cloud-sea splats stay.
- **Caveats**: the mesh terrain is flat PBR without the splat bake's weathering/AO; the coastline is clipped at the mesh grid (jagged edge); the far ring is opaque and its ridge tops sit lower than the translucent splat ridges it replaces (harder, lower horizon silhouette); instanced grass casts no shadow-map shadow; small scenery (monoliths, ruins, town props) stays splats.

| Hybrid overview | Hybrid Limgrave slice | Hybrid close-up |
| --- | --- | --- |
| ![Hybrid overview](docs/screenshots/hybrid-overview.jpg) | ![Hybrid Limgrave](docs/screenshots/hybrid-limgrave.jpg) | ![Hybrid Limgrave close-up](docs/screenshots/hybrid-limgrave-mid.jpg) |

| Hybrid Erdtree | Hybrid Caelid |
| --- | --- |
| ![Hybrid Erdtree](docs/screenshots/hybrid-erdtree.jpg) | ![Hybrid Caelid](docs/screenshots/hybrid-caelid.jpg) |

Captures above: `?repr=hybrid&count=150000&quality=3&bake=cpu&freeze=1` (mesh hash `07AC742A`, 11 chunks, 16-frame static accumulation, hybrid cloud hash `37820F22`; `?repr=splat` keeps `F9361D07`). Visual gate: `node tests/visual/hybrid-capture.mjs --repr=hybrid --cam=shot|eye|mid --shots=overview,limgrave,erdtree,caelid --count=150000 --quality=3 --bake=cpu --out=artifacts/hybrid` (or `--repr=splat` for the A/B; the harness asserts hash format, mesh presence + chunk count, splat count bounds, accumK and `pageErrors` — the hash values themselves are printed, not pinned). Tests: `node --test tests/mesh-builder.test.mjs tests/pack.test.mjs tests/lands.test.mjs`.

### Hybrid performance record (SwiftShader — not a real-GPU claim)

Measured on `?repr=hybrid&realm=lands&shot=overview&count=150000&quality=3&bake=cpu&freeze=1` at 1600×900; the WebGPU backend reports `webgpu google swiftshader` (`R.isSoftware = true`):

| metric | value |
| --- | --- |
| hybrid cloud splats after mask + compaction | 78,657 (built 150,000; masked: terrain 19,306, props 1,287, erd 6,912, far 2,007, keep 9,998, city 6,178, caelidTrees 8,270, lowland 9,903, caelidStone 7,482; 212 canopy shadow proxies) |
| mesh chunks / hi vertices / hi indices | 11 chunks, 48,306 verts, 218,670 indices |
| lo LOD vertices / indices | 4,187 / 17,412 |
| instanced grass | 12,000 instances over a 5-vertex template (1 draw) |
| mesh build (node: lands chunks + far ring + instances) | 97 ms |
| three `renderer.info.memory` | 33 geometries, 32 textures |
| render calls / triangles over 16 static accumulation draws | 277 calls, 8,191,570 triangles |
| `R.drawMs` / 16-draw wall average | 0.4 ms dispatch / 0.6 ms (async GPU submission only) |

No real-GPU frame time, bandwidth or memory numbers exist for this build: every run here resolves to SwiftShader, so only the relative build/dispatch numbers above are recorded.

## Run

```bash
npm install   # three 0.187.0 + vite 7 + playwright (+ @vitejs/plugin-basic-ssl for --https)
npm run dev   # → vite dev server (use npm run dev:https on LAN)
npm run build && npm start   # vite build + preview on $PORT
```

`index.html` is a thin shell over a single ESM entry (`<script type="module" src="/src/main.js">`; `dev/app.html` is the same shell with a dev marker). Module layout:

```text
src/core → src/art → src/gen → src/camera → src/render → src/ui → src/main.js
```

## Controls

Four camera shots on the one `lands` scene: `overview` (default, establishing fit; 1600×900 16:9 fit dist ≈106.9, portrait 0.46 fit ≈337.2), `erdtree` (dist 50), `limgrave` (dist 40), `caelid` (dist 39). Dock, drawer Region tabs, keys `1`–`4` and `V` cycle switch these camera shots (no rebuild).

| Input | Action |
| --- | --- |
| drag / scroll | orbit & zoom |
| right-drag | pan |
| bottom dock / drawer Region tabs | switch region shot (overview / erdtree / limgrave / caelid) |
| `1` `2` `3` `4` | switch region shot |
| `V` | cycle the region shots |
| `H` | open/close the controls drawer (collapsed by default) |
| `Q` / `B` | cycle quality tier / cycle bake source (cpu → gpu → both) |
| `R` / double-click | reset the current shot |
| `Space` | pause animation |

The drawer exposes region tabs, seed, splat count (default **600,000**, range 150,000–900,000), rune size, quality tier (Q0–Q4 segments; Q4 Ascended manual only, auto never raises above q3), pixel-art resolution, animate/auto-orbit/splat/dither toggles, a bake-source segment (cpu/gpu/both, default GPU; WebGL fallback stays CPU), sun azimuth/elevation sliders, a debug-view toggle, and live stats (FPS, frame/sort/gen time, internal res, cloud hash). Everything is also deep-linkable via query params:

```text
?realm=lands&shot=overview|erdtree|limgrave|caelid&seed=aster&count=600000&px=3
?realm=erdtree|limgrave|caelid            # legacy: lands + that region's shot (no rebuild)
?shot=hero|wide                            # legacy: overview; ?shot=detail → region shot (erdtree if no realm)
?view=normals|ao|depth|cover               # debug views (cover shows raw alpha)
?pa=1&dith=0.6&px=3                        # pixel-art pipeline (quant step deferred to M3)
?selftest=1                                # in-browser consistency check
?quality=0..4  ?sortHz=15  ?bake=cpu|gpu|both   # tier / sort / bake
?backend=webgl|webgpu                      # force a backend (?backend=webgl caps tiers at 2)
?sunAzimuth=180 ?sunElevation=45           # movable sun (bake + sky + transmittance)
?workers=off                               # disable the gen worker pool
?dof=0 ?bloom=0 ?aa=0 ?grain=0 ?vignette=0 # feature switches
?gain=1.6 ?back=1 ?dens=1 ?comp=1 ?ofloor=0.5 ?cb=1.5  # hole-fix tuning
?surf=classic|smooth                       # B-lite surface path (smooth opt-in)
```

URL mapping: `?realm=lands&shot=overview|erdtree|limgrave|caelid`; legacy `?realm=erdtree|limgrave|caelid` → lands + that region's shot; legacy `?shot=hero|wide` → overview, `?shot=detail` → region shot (erdtree if no realm). `?realm=…` no longer rebuilds old realms.

For repeatable captures use:

```text
/?realm=lands&shot=overview&seed=aster&count=600000&freeze=1&quality=3
```

`freeze=1` freezes camera, splat animation, sky time and post grain. `bench=1&benchFrames=240&quality=3&freeze=1` runs a fixed-camera GPU timing loop and writes `window.__bench`. `cover=1` writes `window.__cover` (the coverage gate readout).

## How it works

`lands` in `src/art/sdf/index.js` is a combined declarative definition: the three old realm definitions (`erdtree`/`limgrave`/`caelid`, kept in `sdf.scenes` for tests/legacy harnesses) wrapped with translated `push` proxies and `tag:name` emitter ids, plus world ground/skirt/far/cloudsea emitters, namespaced materials (`@erd`/`@lim`/`@cae` + shared `FAR`/`PLAIN`/`ROAD`…), and a world heightfield/terrainMat/macro/wetness that blends each realm's exact local `ground`/`terrainMat` (additive exports on the old scenes) into a lowland plain — one shared bounds, sky, sun and lighting.

Shared deterministic code lives in `src/core/` (math, noise, PRNGs incl. the integer `ihash` the GPU noise mirrors bit-exactly, mat4, bus, flags, schedule) and `src/art/geometry.js` (curved swept tubes, eroded ellipsoids, ruined walls with real openings, branch skeletons, weighted segment spending). `scene.prepare(B)` builds shared landmark and forest structure from `B.structRng`, so changing the splat count never rearranges the layout.

`src/art/materials.js` gives every material a stable ID and normalized render parameters (roughness, metalness, wetness, emissive, weather). A cloud carries `mat:Uint16Array`; the renderer looks up to **64** materials from a uniform table (splat vertex-shader material-id clamp 0–63).

`src/gen/sample.js` builds clouds (emitter quotas, `prepare` hook, per-emitter produced/trimmed/refilled/cloned stats) and delegates lighting to `src/gen/bakeCPU.js` (`bakeLight`: key/AO-macro/shadow-march; `finishPoint`: kd/ka balance, glow, jit, variance, weathering; `bakePoint`: the composition used by tests). All light/noise constants live in one table, `src/gen/bakeTerms.js`, shared with the GPU path. The cloud hash covers position/normal/color/alpha/material; GPU-baked products never enter it.

M2 generation path: `packCloud` (`src/gen/pack.js`, adds `wpar`/`bakeAux` to the M2.1 `alb/wx`) → voxel density field (`src/gen/field.js` JS reference + `src/gen/fieldNode.js` TSL compute mirror, u32 fixed-point scatter, default res 0.5 auto-coarsened to 1.0 when horizontal span >70 via `fieldRes`/`volumeResFor`; bake AABB excludes FAR-prefix materials via `boundsFromCloud`, `volumeDensity` auto-res) → one-pass GPU synthesis (`src/gen/bakeGPU.js`: cone AO + sun-transmittance march + weathering via a bit-exact TSL `noise2`, incl. per-point noAO/shadow masks). `?bake=gpu` (the default) builds the CPU reference once (hash recorded, RNG order preserved), then the GPU overwrites only the display `col` — no second rebuild, no injection into `push()`. `?bake=both` additionally diffs CPU vs GPU per splat (color over all points, AO over non-noAO, shadow over shadow points; masked points must read exactly 1) into `window.__bakediff`, gated by `baselines/bake-compare.json`. Emitters build in parallel via `src/gen/worker.js` + `src/gen/pool.js` (per-emitter seeded streams, ordered splice, hash-identical to single-thread).

`src/render/` holds the WebGPU/TSL renderer: splat nodes (`splat/`: buffers with 5 `StorageBufferAttribute`s, covariance from normals, windowed Gaussian kernel, `CountingSort` vendor fork with `dispose()`, animation-aware binning, CPU fallback), world-space sky (`sky/`), and the explicit-RT post chain (`post/`: additive splat accumulation with Halton jitter → composite with `uCoverBoost`/bloom/ACES/grade/shafts → final AA/grain/vignette). `renderer.js` is the `R.*` facade over it all (async upload/draw, `coverRead`/`benchFrame`/`orderRead` readbacks, `R.diagnose()`), plus the quality tiers (`tiers.js`: q0–q3 table + manual-only q4, startup benchmark, fps auto-step, `renderScale` controller) with a WebGL2 fallback capped at tier 2. For large-radius scenes chunked LOD far-prefix is forced on at q2+ (`radius > 30`) with per-shot `lodDist` (overview ≈171 full-footprint; region shots ≈63–80), and fog raymarch `maxDist` scales with scene span (lands ≈125; q3 fogSteps 24 / q4 48).

`src/ui/` (drawer, dock, theme tokens, self-hosted fonts, inline SVG icons) talks to the rest only through the bus; `computeLayout`/`mergeIntent`/`latestQueue` stay pure and unit-tested. `src/main.js` assembles the `lands` boot (one combined scene; legacy `?realm=`/`?shot=` URL mapping, no old-realm rebuilds), the LRU build queue, input, the frame loop, bench/cover harnesses and selftest (`?selftest=1` verifies math, sort-order permutation, material IDs, the coverage metric and drawer/dock DOM; results surface in the page title for headless runs).

## File map

| File | Role |
| --- | --- |
| `src/core/` | math, noise, PRNGs, bus, flags, schedule, color |
| `src/art/geometry.js` + `sdf/` | reusable procedural geometry; the three realm definitions plus the combined `lands` scene (the “art”; old scenes kept in `sdf.scenes` for tests/legacy) |
| `src/art/materials.js` | material identity/defaults, 64-entry uniform table source (cap 64) |
| `src/gen/sample.js` | cloud build, quotas, `prepare` hook, `createBuilder` (worker entry point) |
| `src/gen/bakeCPU.js` + `bakeTerms.js` | CPU light bake (`bakeLight`/`finishPoint`/`bakePoint`), shared constant table |
| `src/gen/field.js` + `fieldNode.js` + `volume.js` | voxel density field: JS reference + TSL compute mirror; auto-coarsen res 0.5→1.0 when span >70 (`fieldRes`/`volumeResFor`, `volumeDensity` auto-res); bake AABB excludes FAR-prefix |
| `src/gen/pack.js` | pack clouds into GPU-upload buffers |
| `src/gen/worker.js` + `pool.js` | per-emitter worker builds + ordered splice |
| `src/gen/anim.js` + `animNode.js` | 5 animation modes, CPU mirror + TSL node |
| `src/camera/camera.js` | orbital camera, per-shot fit (`fitPreset` search up to 600, FAR 520), pan limits derived from bounds, inertia, eased reset |
| `src/render/splat/` | TSL splat nodes, buffers, covariance, kernel, `CountingSort` vendor fork, sorter; material-id clamp 0–63 |
| `src/render/sky/` | world-space sky, sun/moon, shared params (`sunDirFromAzEl/resolveSunDir`) |
| `src/render/post/` | composite / final / accum passes, pipeline assembly; fog `maxDist` scales with span |
| `src/render/renderer.js` + `tiers.js` | `R.*` facade over three.js; quality tiers + auto/step + renderScale; chunked LOD far-prefix for large-radius scenes (per-shot `lodDist`) |
| `src/ui/` | drawer, dock, theme tokens, self-hosted fonts (`fonts/`), inline SVG icons |
| `src/main.js` | `lands` boot + legacy URL mapping, build queue, LRU cache, frame loop, bench/cover/selftest |
| `src/index.js` | pure-module barrel used by node tests |
| `tests/*.test.mjs` | 148 pure-node tests (incl. `tests/lands.test.mjs`, 11 tests; tiers, bake, field, pack, worker, sky, ui, …) |
| `tests/lands.test.mjs` | combined-`lands` construction: materials, emitters, bounds, coverage, macro/wetness and shot contracts |
| `tests/slow/` | 150k hash + 75k budget contracts (`npm run test:slow`) |
| `tests/visual/` | browser gates: capture/cover/app-cover/bake-smoke/bake-compare/ui/backend/tiers-smoke/… |
| `tests/visual/lands-capture.mjs` | 4-shot `lands` capture harness (`npm run lands-capture`, defaults 600000 q3 1600×900 → `artifacts/lands/`) |
| `baselines/` | committed hashes, ROI, cover-legacy, visual thresholds, bench.json, bake-compare.json |
| `dev/` | `app.html` (dev mirror), `legacy.html` (old WebGL2 entry, reference only), probe/min harnesses |

## Tests & checks

- `npm test` — 148 pure-node tests pass (includes new `tests/lands.test.mjs`, 11 tests): tiers/scale reducers, bake formula + RNG order + finishPoint seam, field scatter/quantization budget, pack layout, worker ordering/determinism, sky params + sun math, sampling/quotas, camera shots, ui layout/surface contracts, …
- `npm run test:slow` — 3 suite tests pass (lands + old 150k hashes, 75k budget contract incl. lands at both seeds; CPU reference; GPU-baked products never enter the hash). `npm run lint` — 124/124 files parse.
- `npm run test:all` — both suites.
- `?selftest=1` — verifies what only a real GPU context can prove (math, sort-order permutation, material IDs, coverage metric, drawer/dock DOM); results surface in the page title for headless runs. On lands (150k q3, bake cpu, SwiftShader): `SELFTEST PASS 22 FAIL 0 — all checks green`.
- Deterministic baselines: `baselines/hash.json` has a new `lands` 150k entry — hash `3883D080`, rad `F1B47BC8`, hash2 `70CF09F7`, 35 fill rows (quota=produced, cloned 0). Old three entries byte-identical (erdtree `6905A0D5/51E90536/35A04E85`, limgrave `A5CDD8BA/076377F2/8CDA5039`, caelid `C2D069B7/1BAAE375/0C424742`).
- Browser gates (`tests/visual/`): hybrid (`?repr=hybrid`) uses `hybrid-capture` (four shots + `--cam=eye|mid`, mesh hash + chunk count + cloud hash + pageErrors); `lands-capture` captures the 4 shots (defaults 600000 q3 1600×900) into `artifacts/lands/`; `baselines/roi.json` + `COVER_ROI.lands` = `[0.22, 0.30, 0.78, 0.50]`; `baselines/cover-legacy.json` has a recorded `lands` row at default 600,000 q3 overview (hole 0.00006, thin 0.5423, mean 0.8604; 150k recorded-only: hole 0.0015, thin 0.7500, mean 0.7569); `app-cover` defaults to lands at 600000 and gates hole ≤ max(old×1.5, 0.3%), thin ≤ max(old×1.15, old+1pt) — verified `PASS lands 600000 q3 hole=0.0001 (lim 0.0030) thin=0.5423 (lim 0.6237) mean=0.8604`, `--record` re-baselines; `bake-compare` now targets lands 150k both-mode (`baselines/bake-compare.json`: meanAbs 0.0232 / p95 0.0896 / aoMean 0.4043 / shMean 0.2362, thresholds +0.01/+0.03/+0.02/+0.02, masks 0, excludedFAR=noAOCount=4172, shadowCount 53243) and gates green; `bake-smoke` green on lands 50k (cpu/gpu hash equal `2B6EDAFC`, sun latest-wins + rebake, gpu cover sane, WebGL fallback cpu, default gpu); `smoke-app`, `ui` (ui-check), `backend-smoke` (WebGL2) pass on lands; `tiers-smoke`/`capture`/`cover` probe/post-regress/other experimental harnesses were not re-run on this branch.

Current single-machine baseline (`baselines/bench.json`): the historical 150k q3 rows are kept, and a lands row is recorded separately at default 600,000 q3, benchFrames=16 on SwiftShader — latency ~16,922 ms (per-frame 1px drain dominated), throughput ~193.2 ms, sort ~0.05 ms, gen ~16,485 ms (includes the default GPU bake on SwiftShader). Relative single-machine numbers only, never device claims.

Coverage gate (v4 §2, `baselines/cover-legacy.json`): hole ≤ max(old×1.5, 0.3%), thin ≤ max(old×1.15, old+1pt); `baselines/bake-compare.json` gates CPU↔GPU divergence (meanAbs/p95 + AO/shadow means, FAR/noAO scoped out). Thresholds are self-consistent (record-once + eyeball on re-record), not legacy absolutes — except the CPU `hash.json`, whose old three entries must never change (the `lands` 150k entry is additive).
