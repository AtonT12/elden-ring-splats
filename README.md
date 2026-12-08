# SPLATLANDS

**Procedural gaussian-splat dioramas of the Lands Between.**

![Erdtree — the Gilded Bough, captured from the live app at 1600×900](docs/screenshots/erdtree.jpg)

Three realms — *Erdtree*, *Limgrave*, *Caelid* — rendered in real time with zero assets: no meshes, no textures, no PLY/SPLAT files. Every splat is sampled in your browser from signed distance fields, and the whole pipeline is deterministic: the same `realm` + `seed` + `count` always yields the identical cloud (an 8-hex content hash is shown in the footer, so any frame is shareable as a URL).

## Current status

`rekindle-webgpu` has completed the three.js WebGPU/TSL migration and the GPU-bake milestone (M1.1–M1.9, M2.1–M2.4 — see `.plan/HANDOFF.md` for the full ledger):

- **Renderer**: TSL splat material (vertex-shader lighting, 5 anim modes), world-space sky, explicit-RT post chain (additive 16-frame Halton accumulation → composite → final), `RenderPipeline`-free, tiered quality q0–q3 with startup benchmark + fps auto-step + dynamic resolution (`renderScale` 0.5–1.0), WebGL2 fallback capped at tier 2 (`?backend=webgl`).
- **Bake**: CPU reference bake split out of `push()` (`bakeLight`/`finishPoint`); GPU path packs per-point params (`packCloud`: `alb/wx` + `wpar` weathering params + `bakeAux` noAO/shadow masks) and runs one TSL compute dispatch — cone AO + sun transmittance + GPU weathering + light synthesis (`bakeCloudGPU`/`finishPointTSL` in `bakeGPU.js`) — then overwrites only the display `col`, keeping the CPU-recorded hash. `?bake=cpu|gpu|both` (default `cpu` until M3 GTAO lands); `both` records `window.__bakediff` against `baselines/bake-compare.json`. Deterministic: same `realm|seed|count|sun` always yields the identical cloud **in every bake mode** — GPU-baked products never enter the hash, and the CPU path still matches `baselines/hash.json` exactly.
- **Sun**: `?sunAzimuth/?sunElevation` (or the drawer sliders) drive one shared sun through bake lighting, sky uniforms and the transmittance march; sun changes trigger a debounced rebuild, and the build cache key includes bake mode + effective sun.
- **Gen**: per-emitter worker pool (`src/gen/worker.js` + `pool.js`, ordered splice, hash-identical to single-thread; `?workers=off` disables it).

All three realms have:

- hierarchical procedural landmarks and real openings/arches,
- a material hierarchy with roughness, metalness, wetness and emissive response,
- baked weathering, AO and per-realm color grading,
- a full-frame cinematic stage with a floating bottom dock and a collapsed controls drawer,
- real progress reporting and a latest-intent build queue with no stale-scene overwrites.

| Limgrave — Stormveil March | Caelid — the Scarlet Waste |
| --- | --- |
| ![Limgrave — Stormveil March](docs/screenshots/limgrave.jpg) | ![Caelid — the Scarlet Waste](docs/screenshots/caelid.jpg) |

Screenshots above are captures from the current branch
(`?realm=…&seed=aster&count=150000&freeze=1&quality=3&shot=hero`
at 1600×900, hashes `1A3A4D1B` / `11E14C63` / `5F596285` matching
`baselines/hash.json`).

Route C remains metadata/LOD scaffolding only: bounds, zones, anchors, shots and the procedural generators are reusable, but there is no streaming, continuous terrain or first-person mode.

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

| Input | Action |
| --- | --- |
| drag / scroll | orbit & zoom |
| right-drag | pan |
| bottom dock | switch realm and hero/wide/detail shot |
| `1` `2` `3` | switch realm |
| `V` | cycle the shots available in the current realm |
| `H` | open/close the controls drawer (collapsed by default) |
| `Q` / `B` | cycle quality tier / cycle bake source (cpu → gpu → both) |
| `R` / double-click | reset the current shot |
| `Space` | pause animation |

The drawer exposes seed, splat count (default **150,000**, range 50,000–300,000), rune size, quality tier (Q0–Q3 segments), pixel-art / dither / splat-view / animate / auto-orbit toggles, a bake-source segment (cpu/gpu/both), sun azimuth/elevation sliders, a debug-view toggle, and live stats (FPS, frame/sort/gen time, internal res, cloud hash). Everything is also deep-linkable via query params:

```text
?realm=caelid&seed=aster&count=150000&px=3      # share a composition
?shot=hero|wide|detail                          # cinematic camera preset
?view=normals|ao|depth|cover                    # debug views (cover shows raw alpha)
?pa=1&dith=0.6&px=3                             # pixel-art pipeline (quant step deferred to M3)
?selftest=1                                     # in-browser consistency check
?quality=0..3  ?sortHz=15  ?bake=cpu|gpu|both  # tier / sort / bake
?backend=webgl|webgpu                           # force a backend (?backend=webgl caps tiers at 2)
?sunAzimuth=180 ?sunElevation=45                # movable sun (bake + sky + transmittance)
?workers=off                                    # disable the gen worker pool
?dof=0 ?bloom=0 ?aa=0 ?grain=0 ?vignette=0      # feature switches
?gain=1.6 ?back=1 ?dens=1 ?comp=1 ?ofloor=0.5 ?cb=1.5  # hole-fix tuning
?surf=classic|smooth                            # B-lite surface path (smooth opt-in)
```

For repeatable captures use:

```text
/?realm=erdtree&seed=aster&count=150000&freeze=1&quality=3&shot=hero
```

`freeze=1` freezes camera, splat animation, sky time and post grain. `bench=1&benchFrames=240&quality=3&freeze=1` runs a fixed-camera GPU timing loop and writes `window.__bench`. `cover=1` writes `window.__cover` (the coverage gate readout).

## How it works

Each realm in `src/art/sdf/` is a declarative definition: weighted emitters (ground, trunk, canopy, motes…), material tables, anchors, bounds, cinematic shots, and a cheap analytic **macro SDF** used at bake time for ambient-occlusion probes and soft-shadow stepping.

Shared deterministic code lives in `src/core/` (math, noise, PRNGs incl. the integer `ihash` the GPU noise mirrors bit-exactly, mat4, bus, flags, schedule) and `src/art/geometry.js` (curved swept tubes, eroded ellipsoids, ruined walls with real openings, branch skeletons, weighted segment spending). `scene.prepare(B)` builds shared landmark and forest structure from `B.structRng`, so changing the splat count never rearranges the layout.

`src/art/materials.js` gives every material a stable ID and normalized render parameters (roughness, metalness, wetness, emissive, weather). A cloud carries `mat:Uint16Array`; the renderer looks up to **32** materials from a uniform table.

`src/gen/sample.js` builds clouds (emitter quotas, `prepare` hook, per-emitter produced/trimmed/refilled/cloned stats) and delegates lighting to `src/gen/bakeCPU.js` (`bakeLight`: key/AO-macro/shadow-march; `finishPoint`: kd/ka balance, glow, jit, variance, weathering; `bakePoint`: the composition used by tests). All light/noise constants live in one table, `src/gen/bakeTerms.js`, shared with the GPU path. The cloud hash covers position/normal/color/alpha/material; GPU-baked products never enter it.

M2 generation path: `packCloud` (`src/gen/pack.js`, adds `wpar`/`bakeAux` to the M2.1 `alb/wx`) → voxel density field (`src/gen/field.js` JS reference + `src/gen/fieldNode.js` TSL compute mirror, u32 fixed-point scatter, default res 0.5) → one-pass GPU synthesis (`src/gen/bakeGPU.js`: cone AO + sun-transmittance march + weathering via a bit-exact TSL `noise2`, incl. per-point noAO/shadow masks). `?bake=gpu` builds the CPU reference once (hash recorded, RNG order preserved), then the GPU overwrites only the display `col` — no second rebuild, no injection into `push()`. `?bake=both` additionally diffs CPU vs GPU per splat (color over all points, AO over non-noAO, shadow over shadow points; masked points must read exactly 1) into `window.__bakediff`, gated by `baselines/bake-compare.json`. Emitters build in parallel via `src/gen/worker.js` + `src/gen/pool.js` (per-emitter seeded streams, ordered splice, hash-identical to single-thread).

`src/render/` holds the WebGPU/TSL renderer: splat nodes (`splat/`: buffers with 5 `StorageBufferAttribute`s, covariance from normals, windowed Gaussian kernel, `CountingSort` vendor fork with `dispose()`, animation-aware binning, CPU fallback), world-space sky (`sky/`), and the explicit-RT post chain (`post/`: additive splat accumulation with Halton jitter → composite with `uCoverBoost`/bloom/ACES/grade/shafts → final AA/grain/vignette). `renderer.js` is the `R.*` facade over it all (async upload/draw, `coverRead`/`benchFrame`/`orderRead` readbacks, `R.diagnose()`), plus the quality tiers (`tiers.js`: q0–q3 table, startup benchmark, fps auto-step, `renderScale` controller) with a WebGL2 fallback capped at tier 2.

`src/ui/` (drawer, dock, theme tokens, self-hosted fonts, inline SVG icons) talks to the rest only through the bus; `computeLayout`/`mergeIntent`/`latestQueue` stay pure and unit-tested. `src/main.js` assembles boot, realm switching, the LRU build queue, input, the frame loop, bench/cover harnesses and selftest (`?selftest=1` verifies math, sort-order permutation, material IDs, the coverage metric and drawer/dock DOM; results surface in the page title for headless runs).

## File map

| File | Role |
| --- | --- |
| `src/core/` | math, noise, PRNGs, bus, flags, schedule, color |
| `src/art/geometry.js` + `sdf/` | reusable procedural geometry; the three realm definitions (the “art”) |
| `src/art/materials.js` | material identity/defaults, 32-entry uniform table source |
| `src/gen/sample.js` | cloud build, quotas, `prepare` hook, `createBuilder` (worker entry point) |
| `src/gen/bakeCPU.js` + `bakeTerms.js` | CPU light bake (`bakeLight`/`finishPoint`/`bakePoint`), shared constant table |
| `src/gen/field.js` + `fieldNode.js` | voxel density field: JS reference + TSL compute mirror |
| `src/gen/pack.js` | pack clouds into GPU-upload buffers |
| `src/gen/worker.js` + `pool.js` | per-emitter worker builds + ordered splice |
| `src/gen/anim.js` + `animNode.js` | 5 animation modes, CPU mirror + TSL node |
| `src/camera/camera.js` | orbital camera, fitted shots, inertia, eased reset |
| `src/render/splat/` | TSL splat nodes, buffers, covariance, kernel, `CountingSort` vendor fork, sorter |
| `src/render/sky/` | world-space sky, sun/moon, per-realm params (`sunDirFromAzEl/resolveSunDir`) |
| `src/render/post/` | composite / final / accum passes, pipeline assembly |
| `src/render/renderer.js` + `tiers.js` | `R.*` facade over three.js; quality tiers + auto/step + renderScale |
| `src/ui/` | drawer, dock, theme tokens, self-hosted fonts (`fonts/`), inline SVG icons |
| `src/main.js` | assembly: boot, build queue, LRU cache, frame loop, bench/cover/selftest |
| `src/index.js` | pure-module barrel used by node tests |
| `tests/*.test.mjs` | 110 pure-node tests (tiers, bake, field, pack, worker, sky, ui, …) |
| `tests/slow/` | 150k hash + 75k budget contracts (`npm run test:slow`) |
| `tests/visual/` | browser gates: capture/cover/app-cover/bake-smoke/bake-compare/ui/backend/tiers-smoke/… |
| `baselines/` | committed hashes, ROI, cover-legacy, visual thresholds, bench.json, bake-compare.json |
| `dev/` | `app.html` (dev mirror), `legacy.html` (old WebGL2 entry, reference only), probe/min harnesses |
## Tests & checks

- `npm test` — 110 pure-node tests: tiers/scale reducers, bake formula + RNG order + finishPoint seam, field scatter/quantization budget, pack layout, worker ordering/determinism, sky params + sun math, sampling/quotas, camera shots, ui layout/surface contracts, …
- `npm run test:slow` — 3×150k `hash`/`radHash` matches + 75k budget contract (CPU reference; GPU-baked products never enter the hash).
- `npm run test:all` — both suites. `npm run lint` — syntax pass over every source file (95/95).
- `?selftest=1` — verifies what only a real GPU context can prove (math, sort-order permutation, material IDs, coverage metric, drawer/dock DOM); results surface in the page title for headless runs.
- Browser gates (`tests/visual/`): capture (9 shots L1+PIN), cover (3 realms), app-cover full matrix 12/12 + webgl smoke (`--quality`, `--bake cpu|gpu|both`), tiers-smoke, backend-smoke (`--backend=webgl` caps tiers at 2), bake-smoke (`?bake=gpu` + cpu/gpu hash equality + mask gates + movable sun + webgl fallback), bake-compare (`?bake=both` vs `baselines/bake-compare.json`, mask-aware), ui-check (3 viewports, zero external fonts), plus post-regress/composite-scale/sorter-leak pins.

Current single-machine baseline (SwiftShader, `baselines/bench.json`, q3 1600×900): latency ~429–443 ms, throughput ~147–155 ms, sort ~0.05 ms, gen ~382–537 ms per realm — warmup+drain semantics, drain-dominated on software rendering; treat as relative numbers only, never as device claims.

Coverage gate (v4 §2, `baselines/cover-legacy.json`): hole ≤ max(old×1.5, 0.3%), thin ≤ max(old×1.15, old+1pt); `baselines/bake-compare.json` gates CPU↔GPU divergence (meanAbs/p95 + AO/shadow means, FAR/noAO scoped out). Thresholds are self-consistent (record-once + eyeball on re-record), not legacy absolutes — except the CPU `hash.json`, which must never change.