# SPLATLANDS

**Procedural gaussian-splat dioramas of the Lands Between.**

Three realms — *Erdtree*, *Limgrave*, *Caelid* — rendered in real time with zero assets: no meshes, no textures, no PLY/SPLAT files. Every splat is sampled in your browser from signed distance fields, and the whole pipeline is deterministic: the same `realm` + `seed` + `count` always yields the identical cloud (an 8-hex content hash is shown in the footer, so any frame is shareable as a URL).

## Run

```bash
npm install   # single dependency: express (static dev server)
npm run dev   # → http://localhost:3000
```

There is no build step. Any static file server works — `index.html` loads seven classic `<script>` tags whose **load order is the dependency order**, all hanging off a global `window.ER` namespace.

## Controls

| Input | Action |
| --- | --- |
| drag / scroll | orbit & zoom |
| `1` `2` `3` | switch realm |
| `H` | collapse panel |
| `R` / double-click | reset camera |
| `Space` | pause animation |

The UI exposes seed, splat count (default 75 000), pixel-art view and live stats (FPS, gen/sort time, cloud hash). Everything is also deep-linkable via query params:

```
?realm=caelid&seed=aster&count=90000&px=3          # share a composition
?view=normals|ao|depth                              # debug views
?selftest=1                                        # in-browser GPU consistency check
?quality=0..3  ?sortHz=15  ?bloom=0  ?dof=0  ...    # feature switches
```

## How it works

Each realm in `js/sdf.js` is a declarative definition: weighted emitters (ground, trunk, canopy, motes…), material tables, and a cheap analytic **macro SDF** used at bake time for ambient-occlusion probes and soft-shadow stepping. `js/sample.js` spends the point budget across emitters (largest-remainder allocation keeps counts exact) and bakes lighting into vertex color, so the runtime pays nothing for AO/shadows. `js/render.js` packs the entire cloud into a 2048-wide `RGBA32F` data texture; depth ordering writes only a small index texture (1024-bucket counting sort, throttled while the camera moves), and the whole scene is **one instanced draw call**. A second fullscreen pass composites the procedural sky, bloom, ACES grade and the optional pixel-art mode (Bayer-8 dither → 16-color palette).

| File | Role |
| --- | --- |
| `js/core.js` | math, noise, PRNGs, mini mat4, event bus |
| `js/sdf.js` | shape generators + the three realm definitions (the "art") |
| `js/sample.js` | cloud sampling & light baking |
| `js/camera.js` | orbital camera with inertia & eased resets |
| `js/render.js` | raw WebGL2 renderer — two passes, no depth buffer |
| `js/ui.js` | panel & loading UI; emits to the bus only |
| `js/main.js` | assembly: boot, state machine, LRU cloud cache, frame loop, adaptive quality |

Software renderers (SwiftShader/llvmpipe) get automatic fallbacks: reduced quality, slower timer-driven frames.

## Tests & checks

- `node --test tests/` — pure-node unit tests (determinism, structural invariants, sampler contracts, camera clamps) that evaluate the engine scripts inside a `vm` sandbox; DOM/WebGL-dependent modules are deliberately excluded.
- `npm run lint` — syntax pass over every file (`node --check`).
- `?selftest=1` — verifies what only a real GPU context can prove (matrix invariants, sort monotonicity, permutation integrity); results surface in the page title for headless runs.
