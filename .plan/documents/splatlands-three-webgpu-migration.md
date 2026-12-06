# SPLATLANDS → three.js WebGPU/TSL 迁移与视觉升级计划（v2）

## Context（为什么做）

当前渲染器是手写 WebGL2（[js/render.js](file:///d:/Codes/elden-ring-splats/js/render.js)，50KB），画面能看但有结构性天花板：

- **天空是屏幕空间的**：`skyAt(vec2 uv)` 只吃屏幕坐标，太阳是常量 `scene.sunUv`，云只按 `cam.yaw*0.62` 平移 → 一转镜头就穿帮。
- **没有 G-buffer**：法线/深度在顶点着色器里用完即弃，SSAO / SSGI / SSR / 屏幕空间阴影无从谈起。
- **AO 与阴影是 CPU 烤死的**：[sample.js](file:///d:/Codes/elden-ring-splats/js/sample.js#L88-L122) 用解析 macro SDF 做 5 次 AO 抽头 + 7 步太阳阴影，再和风化（苔/尘/磨损/侵蚀都依赖 `ao`）一起乘进颜色 → 太阳不能动、粒子不投影、烘焙占生成时间的大头。
- **泛光/体积光/景深都是廉价近似**：8 抽头阈值 bloom、只对天空积分的"光柱"、靠放大 splat 假装景深。
- **各向异性是法线投影近似**，不是真 3D 协方差，掠射面（岛底、远山）会拉丝。
- **一动就没有抗锯齿**：16 帧累积只在 `animate<0.5` 时启用。
- **CPU 排序 ~2ms/帧**，生成 + 烘焙全在主线程（150k 约 1–1.4s）。

目标：迁到 **three.js `WebGPURenderer` + TSL**，以官方 `GaussianSplat` 为基座 fork 扩展；**优先把 AO/阴影烘焙搬上 GPU，CPU 与 GPU 两条路径并行、可切换、可对比**；随后加延迟 G-buffer、运行时阴影、体积雾、TRAA、真景深与内容/美术升级。视觉保持艾尔登法环的暗调，加强色彩对比。

### 已定决策
1. 路线 B：three.js WebGPU + TSL，放弃"零依赖 / 无构建 / 纯 WebGL2"。
2. hash、baselines、59 个测试可改。
3. 目标硬件：**集显级**（大多数笔记本流畅），画质分级，允许更高上限。
4. 构建：**Vite + ES Module，JavaScript**。
5. splat 基座：**fork 官方 `GaussianSplat` 并扩展**。
6. **M1 等价移植保留但压缩到最短**（探针 + 最小可用）。
7. **AO/阴影烘焙提前到 M2 迁到 GPU，CPU 路径并行保留**（不做替换）。
8. 几何采样先留在 CPU（后续可进 Worker）。

### 版本基线
锁定 `three@0.186.x`（npm 最新补丁 0.186.1）。已核实 r186 `examples/jsm/objects/GaussianSplat.js`：`BIN_COUNT=4096`、`KERNEL_2D_SIZE=0.3`、`SPLAT_KERNEL_CUTOFF=2`、`MAX_SCREEN_SPACE_SPLAT_SIZE=1024`，依赖 `gpgpu/CountingSort.js`；`Storage3DTexture` 存在但**仅 WebGPU 后端可用**。r187 升级单列任务。

---

## 目标模块布局

```
index.html            <canvas> + 加载 UI 骨架（关键 CSS 内联）+ <script type="module" src="/src/main.js">
vite.config.js        build.target es2022；manualChunks 拆 three；optimizeDeps 预构建 three/webgpu、three/tsl
src/
  core/   math.js rng.js noise.js color.js bus.js flags.js index.js
  art/    geometry.js materials.js sdf/{gen,erdtree,limgrave,caelid,index}.js
  gen/    sample.js anim.js pack.js bakeCPU.js bakeGPU.js field.js（worker.js 后续）
  camera/ camera.js
  render/ renderer.js tiers.js debug.js
          splat/{GaussianSplat.js, CountingSort.js, splatBuffers.js, splatNodes.js, splatMaterial.js, sort.js}
          sky/skyNode.js  post/{composite.js, final.js, accum.js, pipeline.js}
  ui/     ui.js layout.js styles.css
  main.js
tests/   _engine.mjs（改为 import barrel）+ *.test.mjs + visual/capture.mjs
```

| 旧文件 | 新位置 | 改动 |
|---|---|---|
| `js/core.js` | `src/core/*` | 拆开但仍导出命名空间对象 `C`，调用点（`C.clamp`/`C.noise2`/`C.mat4`）不改 |
| `js/geometry.js` `js/materials.js` `js/camera.js` | `src/art/geometry.js` `src/art/materials.js` `src/camera/camera.js` | 只改头尾：去 IIFE，`var C = ER.core` → `import`，末尾 `ER.x = {...}` → `export` |
| `js/sdf.js`（99KB） | `src/art/sdf/*` | 按三个 realm 拆三文件 + `gen.js` |
| `js/sample.js` | `src/gen/sample.js` + `anim.js` + `pack.js` + `bakeCPU.js` | `sortPosition` → `anim.js`；`B.push` 的光照段拆到 `bakeCPU.js`；`packCloud()` 负责 cloud → GPU buffer |
| `js/render.js` | `src/render/**` | 重写 |
| `js/ui.js` | `src/ui/ui.js` + `layout.js` | `computeLayout` / `mergeIntent` / `latestQueue` 拆成纯模块 |
| `js/main.js` | `src/main.js` | URL 解析抽成纯函数 `parseQuery(search)` |

### 全局耦合处理
- `ER.flags`（[main.js](file:///d:/Codes/elden-ring-splats/js/main.js#L77) 写；[sdf.js](file:///d:/Codes/elden-ring-splats/js/sdf.js) 3 处 `far`、[sample.js](file:///d:/Codes/elden-ring-splats/js/sample.js#L119) `softshadow`、[render.js](file:///d:/Codes/elden-ring-splats/js/render.js#L700) `fog2` 读）→ `src/core/flags.js` 可变对象。
- `ER.ui.debug` 被 [sample.js](file:///d:/Codes/elden-ring-splats/js/sample.js#L46) 反向依赖 → `build(scene, seed, count, { onProgress, onWarn })` 注入。
- `ER.bus` / `ER.geometry` / `ER.materials.normalize`（sample 与 render 必须同一模块实例）/ `ER.sample.sortPosition` / `ER.sdf.scenes` → 全部 import。
- `ER.app` → `window.__splatlands`（dev 或 `?debug=1`）。

---

## M0 · 渲染器探针（先降风险）

临时页面把真实 150k cloud 灌进**原版** `GaussianSplat`，逐项验证并记录目标集显机帧时间：

1. WebGPU 与 `forceWebGL` 两条路都能画。
2. WebGL 后端 storage buffer 走 PBO 后，vertex 阶段 `texelFetch` 正常。
3. `renderer.getArrayBufferAsync(order)` 可读回排序结果。
4. pass 的 HalfFloat alpha 能累积覆盖率。
5. **双附件 MRT + 混合**的读回对比（WebGPU 与 forceWebGL 各一次）。
6. `Storage3DTexture` 在 WebGPU 可写可采样；WebGL 后端不可用时的替代（2D 图集 / storage buffer 手动三线性）。

产出：go / no-go 结论 + 帧时间基线 + 上述各项的结论表。

---

## M1 · 最小移植（压缩版）

| 步骤 | 内容 | 验收 |
|---|---|---|
| M1.1 脚手架 | Vite + `three@0.186.x`；删 `express`/`server.js`（`dev`/`build`/`preview`）；CSS 抽到 `src/ui/styles.css` | `npm run dev` 出图 |
| M1.2 纯模块 ESM 化 | `core/geometry/materials/sdf/sample/camera` + `ui/layout.js`；`tests/_engine.mjs` → `await import('../src/index.js')`（barrel 不含 render/ui/main） | 纯逻辑测试通过，`baselines/hash.json` **不变** |
| M1.3 fork + 最小着色 | vendor `GaussianSplat.js`（删 SH）、`CountingSort.js`、`splatBuffers.js`；TSL 实现：真 3D 协方差、颜色/alpha、5 种动画、解析高度雾、rim + GGX spec、solid/背面淡出、覆盖率合成 | 150k 正确排序绘制，三个 realm 都能看 |
| M1.4 天空 + 最小后期 | 屏幕空间天空（保持现状行为）、8-tap bloom、exposure/ACES/gamma/grade、颗粒/暗角 | 与旧渲染器同参数截图对比 |
| M1.5 门面层 | `src/render/renderer.js` 暴露 main.js 现有 API（`init/resize/applySky/upload/sort/draw/accumReset/setQuality/opts/features/w/h/count/scene/sortMs/isSoftware/renderer/diagnose/contextLost` + `contextlost/contextrestored`） | 全部 URL 参数与 UI 功能可用 |
| M1.6 档位 + 自动降级 + 动态分辨率 + WebGL2 回退 | 见档位表 | 集显目标机达标 |

### M1 完成定义（最小可用）
真 3D 协方差；per-splat spec/rim/高度雾/背面淡出/solidGain/density/comp/oriFloor/orient/maxPx；覆盖率合成 + coverBoost；屏幕空间天空；8-tap bloom + shafts；exposure/ACES/gamma/grade；颗粒/暗角；5 种动画；realm/shot/seed/count 切换 + LRU 缓存 + 加载 UI；档位 + 自动升降 + 按需 rAF；WebGL2 回退（CPU 排序）；`freeze/capture`。

### M1 欠账清单（M3 之前补齐，不阻塞升级）
像素画路径（`pa/px/dith` + 16 色 Bayer）、调试视图 0–4 + splatView、静态 16 帧累积 + `accumReset` 的完整语义、bench/selftest 重写、假焦段 DOF。

### 直接删除
`?surf=smooth`（depth shell + additive + resolve，被真协方差取代）、SH 全链路（`updateSphericalHarmonics`、SH 打包）、`R.glCounts` 精确资源计数、`hdr=0` 手工 FBO、两段式近/远桶映射。

---

## M2 · AO/阴影烘焙迁到 GPU（CPU 与 GPU 并行）

### 2.1 拆分烘焙（前置重构）
把 [sample.js](file:///d:/Codes/elden-ring-splats/js/sample.js#L65-L217) 的 `B.push` 拆成两段：

- **几何 + 材质 + 风化**（CPU，保留）：位置/法线/半径/alpha/材质 id/相位/动画模式；风化（苔/尘/磨损/侵蚀）**继续用 CPU macro AO 作为驱动量**，避免与 GPU AO 循环依赖。
- **光照**（可 CPU 可 GPU）：`kd = (0.08+0.92·key)(0.5+0.5·sh)·ao`、`ka = (0.34+0.48·sky+bounce)(0.44+0.56·sh)·ao`、`color = albedo·(lc·kd + ac·ka)` + glow。

cloud 新增：`alb[]`（未受光 albedo）、`aoCPU[]`、`shCPU[]`（CPU macro SDF 结果）、`col[]`（最终合成色）。最终色在 CPU 或 GPU 合成，两条路径共用同一套公式（TSL 与 JS 各一份，常量表放 `anim.js` 式的共享模块）。

### 2.2 GPU 烘焙的三块
1. **光空间透射率图（太阳软阴影）**：正交光相机拟合 `scene.bounds`，把所有 splat 以 α 累积渲染成 `T = exp(-Σα)`（天然软阴影），2048²（档位可降）；静态场景上传时渲染一次，动画时每 N 帧。每个 splat 在 compute 里做 1–4 tap 采样 → `sh`。**这张图同时是 M3 运行时阴影的基础，一次投入两处收益。**
2. **粗体素密度场（大尺度天空遮蔽）**：compute 把 splat（半径/alpha）泼进 96³–128³ 网格（`Storage3DTexture`，三线性），再对每个 splat 沿法线半球做 5–8 个锥形抽头 → `ao`。细接触阴影交给 M3 的 GTAO。
3. **compute 合成光照**：按 2.1 的公式把 `alb·(lc·kd + ac·ka)` + glow 写进 color buffer。

### 2.3 不移植 macro SDF 到 TSL（明确决策）
三个 realm 的 `macro`（[sdf.js](file:///d:/Codes/elden-ring-splats/js/sdf.js#L983) / [L1513](file:///d:/Codes/elden-ring-splats/js/sdf.js#L1513) / [L1937](file:///d:/Codes/elden-ring-splats/js/sdf.js#L1937)）依赖 `ground(x,z)`，而它建立在 `C.fbm2 / C.ridged2 / C.snoise2` 之上。移植意味着把噪声库与三个 realm 的解析场再写一遍 TSL 版本，且会与美术改动漂移。**改为 splat 派生场**（realm 无关、任何新 emitter 自动可用），CPU macro 路径作为参考与回退长期保留。

### 2.4 双路径与对比
- `?bake=cpu|gpu|both`：默认 `gpu`（WebGPU）或 `cpu`（WebGL2 回退 / 无 `Storage3DTexture`）。
- `both` 模式：两路都算，输出**差异调试视图**（AO 差、阴影差、合成色差）+ 数值面板（平均绝对差、95 分位、直方图）。
- 门禁：三个 realm 的 AO/阴影平均绝对差低于探针后确定的阈值；画面无明显漏光/过暗；烘焙耗时从 ~1.2s 降到几十毫秒（CPU 侧仅保留几何+风化）。

---

## M3 · 延迟管线

- **G-buffer**：同 pass MRT α 加权累积（见下方论证），解析后喂 `GTAONode(depth, normal, camera)`（`resolutionScale=0.5`）；AO 结果下一帧在 vertex node 按 splat 屏幕坐标采样。
- **运行时阴影**：复用 M2 的光空间透射率图，per-splat 采样；太阳可动，可做时间流逝。
- **体积雾**：半分辨率 8–32 步 raymarch（高度雾密度 × 阴影图）+ 双边上采样，在天空合成前叠加 → 真 god rays 穿过树冠。
- **天空世界化**：`skyAt` 改吃视线方向，太阳/月亮由 `sunDir` 投影（需同步调整 `sunUv`/`moon.pos` 这类美术参数）。
- **mip-chain bloom** 替换 8-tap。
- **补齐 M1 欠账**：像素画路径、调试视图、静态累积、bench/selftest 重写。

> **MRT + alpha 混合的论证**：所有附件共用同一 blend（`SRC_ALPHA, ONE_MINUS_SRC_ALPHA`），而这正是需要的**按 α 加权前向累积**——写 `vec4(n, α)` 得到 Σ wᵢnᵢ，alpha 附件得到覆盖率，解析 = rgb/alpha。因此不需要 per-attachment blend，也不需要额外 depth-only pass；只有 SSR/阴影需要"最近表面"时才加 depthTest+depthWrite 的 `surface` 材质变体（共用同一 vertexNode）。

## M4 · TRAA + 真 bokeh DOF + SSGI/SSR + GPU 粒子

- TRAA：MSAA 关、`setViewOffset` 抖动；速度用 G-buffer 深度重投影 + 动画 splat 的 per-splat 速度。风险：半透明/雨丝鬼影 → 低覆盖率区降历史权重；用 Limgrave 雨景 A/B。
- DOF：`DepthOfFieldNode` 吃 G-buffer 深度。
- SSGI/SSR：按覆盖率在 splat beauty 与 G-buffer 着色之间混合。
- GPU 粒子：compute 写 storage buffer（雨/余烬/尘），不进 CPU cloud。

## M5 · 内容/美术升级（暗调 + 强对比）

叶簇树冠（新 emitter + 风动画 mode 6）、风吹草地（mode 7 + gust 噪声）、shader 侧砖缝/风化（world-pos varying + triplanar 细节，拿到 sub-splat 细节）、分层视差山脊 + 云海、水面（平面 emitter + 动画法线 + SSR）、动态布料（顶点波）。
风险：GPU 烘焙与 CPU 烘焙观感不一致 → 双路径 A/B（已具备）。

## M6 · GPU 生成 / 排序上限

compute 化 emitter；风险：跨厂商浮点差异破坏确定性 → CPU 生成保留为参考实现，先移植 heightfield 单个 emitter 做统计对比。排序上限：binCount 4096→16384、分块 LOD 排序。

---

## fork GaussianSplat 的扩展点

**每 splat 数据**（`StorageBufferAttribute`，64 B/splat，150k ≈ 9.6 MB）：

| buffer | 内容 |
|---|---|
| `center` vec4 | `pos.xyz` + `rad`（用空闲 w） |
| `normal` vec4 | `nor.xyz` + `ani`（动画模式） |
| `color` vec4 | `col.rgb`（线性、**不 clamp**，保 HDR 自发光）+ `alp` |
| `extra` vec4 | `pha`, `ao`, `ori`, `matId` |

- **不存协方差，存法线**：`covFromNormalNode()` 在 vertex 阶段现算 Σ = r²[(1−k)I + k(I−NNᵀ)]，k 由 `ori·orient` 与 `oriFloor` 决定，保留 `?orient=0 / ofloor=` 即时生效。
- **材质表**：`uniformArray`（`params` Float32Array(128)、`flagsF`）按 `matId` 索引；`solid` → 半径乘 `uSolidGain` + 背面 `smoothstep(-0.18, 0.08, facing)` 淡出；`doubleSided` → 翻转法线。
- **动画单一真源**：`src/gen/anim.js` 导出 5 个模式的常量表，TSL `animCenterNode()` 与 JS `animCPU()` 读同一张表；`sort.setBinNode()` 与 vertex node 共用同一 `uTime`。CPU 版必须**无分配**（现有 `sortPosition` 每次返回新数组）。
- **maxPx 钳制**：fork 的 `MAX_SCREEN_SPACE_SPLAT_SIZE=1024` 无档位上限，必须把 `maxPx` 重新实现进 vertex node 的 σ 钳制 + 面积补偿（现状 `areaK`）。fork 的 quad 是 ±2σ，比现状 ±1px 更省 overdraw。
- **MRT 预留**：`splatMaterial.js` 一次性定义 `mrtNode = mrt({ output, normal, depth, albedo, material })`，单目标时多余附件被忽略。

---

## 画质档位（集显优先）

| 档 | 内部分辨率 | splat 上限 | maxPx | 排序 | 烘焙来源 | Bloom | G-buffer | GTAO | 阴影图 | 体积雾 | TRAA |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 Ember（软件/无 WebGPU） | 640×360 | 60k | 20 | CPU 8Hz | CPU | 关 | 关 | 关 | 1024 一次性 | 关 | 关 |
| 1 Kindled（低端核显） | 960×540 | 100k | 26 | CPU 10Hz | CPU | 8-tap | 关 | 关 | 1024 | 关 | 关 |
| 2 Golden（主流核显） | 1280×720 | 150k | 34 | GPU 15Hz | GPU | 8-tap | 开 | 0.5× / 8 样本 | 2048 | 1/2 分辨率 12 步 | 关 |
| 3 Erdtree（独显 / Apple M） | 1600×900 | 220k | 42 | GPU 20Hz | GPU | mip-chain | 开 | 0.5× / 12 样本 | 2048 | 1/2 分辨率 20 步 | 开 |
| 4 Ascended（M3+） | 2560×1440 | 300k | 64 | GPU 30Hz | GPU | mip-chain | 开 | 1.0× / 16 样本 | 4096 | 1/2 分辨率 32 步 | 开 + SSGI/SSR |

M1 只落地"分辨率 / maxPx / 排序 / Bloom"几列（沿用 [render.js](file:///d:/Codes/elden-ring-splats/js/render.js#L1170-L1198) 现有数值）；烘焙来源在 M2 落地；G-buffer 及之后在 M3/M4。splat 上限 M1 只作建议值，沿用 `R.density = clamp(sqrt(150000/n), 0.6, 1.8)` 尺寸补偿。

**自动选档**：① `navigator.gpu` 缺失 / adapter 为 null / `isFallbackAdapter` → `forceWebGL` + 档 0–1；② 适配器字符串启发（Intel UHD/HD/Iris→1，Arc→2，Apple→2（`deviceMemory≥8`→3），AMD APU→2，NVIDIA/RX→3）；③ 启动 1.5s 基准（固定 hero、`animate=0`）：>22ms 降一档、<8ms 升一档；④ 运行时 `lowFor/highFor`（fps<34 持续 3s 降、>56 持续 6s 升）+ **动态分辨率**（目标 16.7ms，档 0/1 目标 33ms；每 0.5s 调 `renderScale` ±0.05，范围 [0.5,1.0]，仅步长变化时 `pass.setSize`）；⑤ `?quality=N` 固定档位并关闭自动。

**WebGL2 回退**：无 compute → `updateSort` 自动走 `enableWebGLBuffers()` + `_sortCPU()`（动画感知 bin 函数，150k 约 3–6ms；档 0/1 用静态位置键），每次上传 ~600KB order buffer；`Storage3DTexture` 不可用 → 烘焙走 CPU 路径；档位封顶 2；`?backend=webgl|webgpu` 强制切换。

---

## 验证策略

**保留（纯逻辑，直接 import ESM）**：`splatlands` / `geometry` / `materials` / `sampling` / `camera-shots` / `phase1` / `phase2` / `phase4` / `ui-layout`（改 import `src/ui/layout.js`）/ `tests/slow/*`。

**替换 / 新增**：
- `phase5` 的"sortPosition 复现 VS 五模式" → `tests/anim.test.mjs`（断言 `anim.js` 常量表驱动的 JS 镜像）；"R.sort 单调" → `tests/sort.test.mjs`。
- `phase6`（对 render.js/main.js 做源码正则）→ `tests/tiers.test.mjs`（档位表单调性 + `setQuality` 不覆盖用户开关）。
- 新增 `tests/bake.test.mjs`：CPU 烘焙拆段后 `alb/aoCPU/shCPU/col` 的不变量（长度、有限性、`col` 与公式一致）；`tests/pack.test.mjs`（`packCloud` 长度/有限性/`rad` 一致性）。
- **GPU 烘焙对比**：`tests/visual/bake-compare.mjs` 跑 `?bake=both`，输出 AO/阴影/合成色的平均绝对差与 95 分位，写入 `baselines/bake-compare.json` 作为门禁。
- **selftest 重写**：GL 资源计数 → `renderer.backend.isWebGLBackend` + `renderer.info.memory` + pass 目标存在性；排序单调性 → `await renderer.getArrayBufferAsync(orderAttribute)` 读回后断言。
- **bench 重写**：throughput = N 帧 + `device.queue.onSubmittedWorkDone()`；latency = 单帧 + 1 像素异步读回；保留 `window.__bench` 键（`hdr` → `backend`）。
- `baselines/hash.json`：M1.2 后应**不变**；M2 拆烘焙后重新生成，并把 hash 覆盖扩展到 `rad/alp/ao/ori/ani/pha`。

**视觉回归**：`tests/visual/capture.mjs`（Playwright + Chromium `--enable-unsafe-webgpu`），固定 `?realm=&seed=aster&count=150000&shot=hero&freeze=1&quality=2&capture=1`，等 `window.__ready` 后截图；比较用**降采样 L1 + SSIM 阈值**（不要求逐像素一致），并记录数值指标（ROI 覆盖率沿用 `coverStats` + `baselines/roi.json`、平均亮度、16 色直方图）。基线存 `baselines/visual/`。

**WebGL2 回退验证**：同一套 capture 加 `&backend=webgl` 再跑（阈值放宽），断言 `backend.isWebGLBackend === true`、排序走 CPU、烘焙走 CPU；另在默认无 WebGPU 的无头 Chromium 里跑一次覆盖自然回退。

---

## 风险 Top 6 与缓解

1. **集显上的 WebGPURenderer**：Dawn/Chrome 在 Intel iGPU 通常可用，Safari/Firefox 覆盖不均；WebGL 后端有性能坑（vertex 阶段 PBO `texelFetch`、无 compute）。→ M0 探针在目标机实测两条路；自动回退 + `?backend=`；回退路径档位封顶 2。
2. **GPU 烘焙与 CPU 烘焙观感不一致**（体素场分辨率有限，细接触 AO 缺失）→ 双路径并行 + 差异视图 + 数值门禁；细接触 AO 交给 M3 GTAO；必要时对 hero 地标单独补 TSL 解析场。
3. **`Storage3DTexture` 仅 WebGPU** → WebGL2 回退直接用 CPU 烘焙（本来就要保留）。
4. **MRT + alpha 混合**（M3）→ α 加权累积论证 + M0 探针双附件读回实测。
5. **GPU 计数排序桶内顺序不确定**（atomicAdd 散射）→ 静止画面细微闪烁；binCount 提到 8192/16384、静态累积、freeze/bench 走确定性 CPU 排序。
6. **TSL 调试困难 + 包体积 + API 抖动** → `renderer.compileAsync` 预编译、`renderer.debug.getShaderAsync()` 导出生成码、`/dev/nodes.html` 单节点试验台、所有 `Fn().setName()`、`?only=sky` 单 pass 开关；`manualChunks` + 重型 addon 按档位动态 import；精确锁版本 + vendor fork + 视觉回归作为升级门禁。

---

## 关键文件

- 待重写：[js/render.js](file:///d:/Codes/elden-ring-splats/js/render.js)
- 需改造：[js/sample.js](file:///d:/Codes/elden-ring-splats/js/sample.js)（`B.push` 拆烘焙、`sortPosition`、`ER.flags`、`ER.ui.debug`）、[js/main.js](file:///d:/Codes/elden-ring-splats/js/main.js)（`ER.flags`、build queue、bench、coverStats、loop、selftest）、[js/sdf.js](file:///d:/Codes/elden-ring-splats/js/sdf.js)（三处 `ER.flags.far`）、[tests/_engine.mjs](file:///d:/Codes/elden-ring-splats/tests/_engine.mjs)
- 参考实现（vendor 后扩展）：three r186 `examples/jsm/objects/GaussianSplat.js`、`examples/jsm/gpgpu/CountingSort.js`

## 开放问题（M0/M1 期间确认）
1. GPU 烘焙的 AO/阴影差异阈值定多少（探针后定）。
2. 体素密度场分辨率（96³ vs 128³）与场景 bounds 的关系，是否需要按 realm 分别设置。
3. 天空：M1/M2 保持屏幕空间，M3 改射线方向（需同步调整 `sunUv`/`moon.pos`）。
4. 是否删除 `server.js`/express（建议删，Vite only）。
5. 测试运行器：保留 `node --test`（建议）还是引入 Vitest。
