# SPLATLANDS → three.js WebGPU/TSL 迁移与视觉升级计划（v3 · 审查修订版）

> 审查方法：逐条对照仓库代码（`js/render.js` `js/sample.js` `js/sdf.js` `js/main.js` `tests/*` `baselines/*`）与 three 源码（`three@0.186.1`、`three@0.187.0` 的 npm tarball 实读，含 `examples/jsm/objects/GaussianSplat.js`、`examples/jsm/tsl/display/*`）。
> 标记：**【修订】** 与 v2 不同；**【新增】** v2 没有；**【降级/删除】**；未标记 = 沿用 v2。
> 冲突裁决原则：**空洞 / 点状色块（coverage）修复 > 新视觉特性 > 帧率微优化**。

---

## 0. 审查结论

v2 的总体路线（three WebGPU + TSL、fork `GaussianSplat`、CPU/GPU 双路径、档位 + 回退）成立，`GaussianSplat` 的常量（`BIN_COUNT=4096`、`KERNEL_2D_SIZE=0.3`、`SPLAT_KERNEL_CUTOFF=2`、`MAX_SCREEN_SPACE_SPLAT_SIZE=1024`）、`CountingSort`、`Storage3DTexture` 仅 WebGPU 等事实均已核实无误。但有 5 处 P0 问题会让目标落空或造成回归，另有 P1/P2 若干。

### P0（不改会回归或目标落空）

**F1 · 空洞/点状色块回归没有门禁。**
v2 把 `view=cover` / `coverStats` 放进 M3 欠账，M1 验收只是"与旧渲染器截图对比"。但 M1.3 同时改了三件直接决定覆盖率的事，而 `solidGain 1.6 / coverBoost 1.5 / density / comp / oriFloor` 全是针对旧近似调出来的：

1. **椭圆模型**：旧实现 `ratio = clamp(1 − 0.52·sinθ, oriFloor, 1)`，`major = px / max(ratio, oriFloor+0.04)`，面积近似恒定（掠射时 0.5 × 1.85 ≈ 0.93）。真 3D 圆盘 `Σ = r²(I − (1−t²)NNᵀ)` 的投影面积 ∝ √(cos²θ + t²sin²θ)，掠射时降到 t（oriFloor = 0.5 → 减半）→ 远处地面、墙侧面覆盖下降，正是空洞来源。
2. **核函数**：fork 的片元是 `exp(−r²/2)` 且 `r² > 4` 硬 `discard`，边缘 α 仍有 13.5%；旧核 `exp(−4.35·r²)` 边缘只有 1.3%。大 splat 上硬边就是"色块/圆盘边缘"。
3. **尺度**：旧核 σ = 0.339 × 半边长；fork 的 `KERNEL_2D_SIZE = 0.3 px²` 让最小 σ 从 ≈0.22 px 变成 ≈0.55 px（雨丝、远山脊明显变糊，且 `alphaScale` 会把它们压暗）。

→ **v3**：coverage 视图 + `coverStats` + `roi.json` 提前到 M0/M1 作为**硬门禁**（§2）；fork 增加 `covMode: 'areaPreserve' | 'physical'`（默认 `areaPreserve`，复刻旧面积行为）、带窗口归一化的核、显式 σ 映射（§6）。

**F2 · GPU 阴影设计有原理错误（2.2-①）。**
v2 用光空间 2D 图 `T = exp(−Σα)`，让每个 splat 采样当 `sh`。问题：① 2D 图是整条光线的**总**透射率，不含深度，无法区分"遮挡在前还是在后"——实体壳的第一层 splat 会被自己和同列所有表面遮蔽（自阴影 / 全黑）；② α≈0.98 的实体壳，`exp(−Σα)` 只衰减到 0.37，应为 ∏(1−αᵢ)。"这张图同时是 M3 运行时阴影的基础"也因此不成立。
→ **v3**：用 3D 密度场沿光线做 7 步行进（复用 CPU 的 `SUN_T` 步长表），产出 **3D 太阳透射率体**；它同时供 M2 烘焙、M3 运行时阴影、M3 体积雾（一次投入三处收益）。

**F3 · M2 的"烘焙 1.2 s → 几十毫秒"在 v2 设计下达不到；"循环依赖"也不成立。**
v2 让风化继续吃 CPU macro AO。但 CPU 烘焙里 AO 才是大头：按 `baselines/hash.json` 的 fill 计数估算（Erdtree 150k）：AO 抽头每点 5 次（hero 区 +2）≈ **83 万次** macro 调用；太阳阴影只有 `ground` emitter（19%）× 7 ≈ **20 万次**。迁走阴影最多省 ~20%。
所谓循环依赖：AO 只依赖几何（pos / normal / rad / alpha），风化只写颜色，依赖关系是 `密度场 → AO → 风化 → 光照` 的 DAG，并不循环。
→ **v3**：M2 拆成 M2a（GPU 光照 + 阴影，目标 = 太阳可动）与 M2b（风化也上 GPU，只需移植 `noise2` 一个函数，**不是**移植 macro SDF），gen 时间指标改由 Worker 并行（M2c）承担。

**F4 · 烘焙拆分会破坏确定性，且 v2 的光照公式与现有 CPU 实现不等价。**
- `B.push` 里 `jit = 0.970 + B.rng()*0.060` 在光照段内抽取，之后才是 `rJit / aJit / pha`。若光照搬走时跳过 `jit` 的抽取，其后所有 rad/alp/pha 都会变。→ 拆分必须保持 RNG 调用顺序（`jit` 预抽并存入 albedo 系数）。
- 现有 CPU 顺序是：`glow` 先把光照项 `lr` 朝 `c0*2.45+0.12` 插值 → `c0·lr·jit` → 乘 `vary/strata/bark` → **苔/尘向常量色插值（在光照之后）** → 乘 `wear/erosion/wetness`。v2 写的 `alb·(lc·kd+ac·ka)+glow` 与此不等价，`?bake=both` 会出现系统性色差。
→ **v3**：CPU 路径保持 bit-exact（`baselines/hash.json` **不需要重生成**，v2 里要重生成）；GPU 合成按相同运算顺序，额外存 `mossAmt / dustAmt / postMul / glowG`（§5 M2.1）。

**F5 · "删除 `?surf=smooth`，被真协方差取代"不成立。**
smooth 路径解决的是顺序无关（加性累积 + resolve）与空洞（README：目标 < 1%），真协方差并不解决这两件事；而它的 `FS_ACCUM / FS_RESOLVE` 恰好就是 M3 G-buffer 需要的东西。另外 `ER.materials.classifyPoint`（pass 0/1/2）目前只被 `phase4.test` 引用、运行时没有消费者，v2 保留测试却没有消费者——它正是 far / surface / volume 三类绘制的分类器。
→ **v3**：不删，降级为"M3 G-buffer 的基础"，`classifyPoint` 在 M3 接入。

### P1（会影响预算与排期）

| # | 发现 | v3 处理 |
|---|---|---|
| F6 | **G-buffer 做成"同 pass MRT"在集显预算不成立。** `baselines/bench.json`：UHD 上旧 Erdtree 11.59 ms（~0.97 MP）；README 记录 solidGain 1.6 使 quad 面积约翻倍。MRT 每多一个 RGBA16F 附件，每个半透明 fragment 多一次读-混合-写。v2 档 2 同时开 G-buffer + GTAO + 体积雾 + bloom，放不下。 | G-buffer 改**独立 pass**：只画 surface 类、加性累积（顺序无关→免排序）、半分辨率；beauty 仍单附件。档 2 默认关 G-buffer/GTAO/雾（§7）。 |
| F7 | **性能瓶颈是填充率（overdraw + blend），不是 2 ms 的 CPU 排序。** v2 的杠杆（GPU 排序、档位、动态分辨率）没有触及 overdraw。 | M0 先做 pass 级归因；新增杠杆：核窗口 + 紧致包围、`TAAUNode`/`FSR1Node`（three 内置）做上采样、surface 写深度 + volume 深度测试（§5 M0 / M3）。 |
| F8 | **天空世界化放 M3，但 M1.4 先做一版注定丢弃的屏幕空间天空；且 `scene.light` 与 `sunUv` 目前不一致。** `light` 仰角：Erdtree ≈ 51°、Limgrave ≈ 38°、Caelid ≈ 41°；而 hero 镜头 FOV 42° + 俯视 pitch 0.08–0.20 rad，视野上沿仰角仅约 16° / 11° / 9.5°。直接用 `light` 当太阳方向，太阳盘会落到画面外。 | M1.4 直接做世界空间天空；引入 `sky.sunDir`（缺省 = `light`，可独立覆盖）和 `moon.dir`；不再做屏幕空间版本。 |
| F9 | **bench 与 coverage 视图延后到 M3，和"性能上限"目标矛盾**——没有 bench 无法验收 M1.6 档位。 | bench 进 M0，`view=cover` + `coverStats` 进 M1a；像素画 / splatView / 静态累积仍可延后。 |
| F10 | **生成并行被忽略。** 每个 emitter 的 RNG 是独立种子 `fnv1a(scene｜seed｜emitter｜target)`，emitter 间无共享可变状态 → 可在 Worker 池按 emitter 并行，结果按 emitter 顺序拼接，**bit-exact**。比 M6 的 GPU 生成便宜且不破坏确定性。 | 提前为 M2c；M6 的 GPU 生成降级。 |

### P2（细节与遗漏）

| # | 发现 | v3 处理 |
|---|---|---|
| F11 | **版本基线过期**：npm `latest` 已是 `0.187.0`（2026-10-30）；`0.186.1`（2026-09-24）不是最新。`GaussianSplat.js` r186→r187 只有 `EPSILON` 常量重构，无语义变化。`PostProcessing` 自 r183 起更名 `RenderPipeline`。 | 基线改 `0.187.0`；管线类用 `RenderPipeline`。 |
| F12 | **测试迁移遗漏**：`phase5` 的 `nextFrameDelay` / `frameDelayInputs`（"paused auto-orbit busy-spin"回归测试）依赖加载 `main.js`，v2 替换清单没覆盖。 | 抽到 `src/core/schedule.js`，新增 `tests/schedule.test.mjs`。 |
| F13 | **部署**：`server.js` 绑定 `0.0.0.0` 且读 `PORT`，像是 PaaS 部署；删 express 后 `npm start` 仍需可用。WebGPU 需要 secure context，局域网 `http://192.168.x.x` 真机测试会**静默回退 WebGL**。 | `start` = `vite preview --host 0.0.0.0 --port ${PORT:-3000}`；dev 提供 https 选项（§4）。 |
| F14 | **sort 范围**：fork 的 bin 映射用整个 `boundingSphere` 的线性范围；我们 cloud 含 FAR 山脊（半径 56–98），球半径≈100 → 4096 bin ≈ 0.048 单位/bin（≈ 1/3 个 splat 半径 0.14）；旧两段式近段约 0.035。v2"直接删除两段式"偏早。 | M0 量化排序误差再决定；`setBinNode` 改用 `scene.bounds` 拟合范围，FAR 类单独绘制。 |
| F15 | **官方参考遗漏**：`examples/jsm/lighting/vxgi/VXGIVolume.js` 已有"稠密体素 + mip 链 + `Storage3DTexture` compute"实现（WebGPU-only）；`TAAUNode`（时域抗锯齿上采样）、`OITPassNode`（加权混合 OIT）、`GodraysNode`（**需要 three 阴影贴图，不能直接用于 splat**）。 | 作为参考/备选写进 M2/M3/M4。 |
| F16 | **性能口径不一致**：README 写"Q3 绝对 5 ms throughput 上限"，`bench.json` 记录 8.3–11.6 ms。 | 统一口径（§2）：以同机 `bench.json` 为 1.0×。 |
| F17 | **GTAO/TRAA 输入要求**：`GTAONode(depthNode, normalNode, camera)` 要**透视深度**与 **view-space 法线**；`TRAANode(beauty, depth, velocity, camera)` 的 velocity 默认来自场景 MRT，我们的自定义 `vertexNode` 不会产生，必须自写。v2 存的是世界法线 / 线性深度。 | G-buffer 解析时写 view-space 法线与透视深度；自建 velocity（§5 M4）。 |

---

## 1. Context（为什么做）

当前渲染器是手写 WebGL2（`js/render.js`，50 KB），画面能看但有结构性天花板：

- **天空是屏幕空间的**：`skyAt(vec2 uv)` 只吃屏幕坐标，太阳是常量 `scene.sunUv`，云只按 `cam.yaw*0.62` 平移 → 转镜头就穿帮。
- **没有 G-buffer**：法线/深度在顶点着色器里用完即弃，SSAO / SSGI / SSR / 屏幕空间阴影无从谈起。
- **AO 与阴影是 CPU 烤死的**：`sample.js` 的 `B.push` 用解析 macro SDF 做 5 次 AO 抽头 + 7 步太阳阴影，再和风化（苔/尘/磨损/侵蚀都依赖 `ao`）一起乘进颜色 → 太阳不能动、粒子不投影。
- **泛光 / 体积光 / 景深是廉价近似**：8 抽头阈值 bloom、只对天空积分的"光柱"、靠放大 splat 假装景深。
- **各向异性是法线投影近似**，不是真 3D 协方差（covariance）。
- **运动中没有时域抗锯齿**：16 帧累积只在 `animate<0.5` 时启用（显示空间 FXAA 仍在）。
- **性能**：集显上 Erdtree 150k 约 11.6 ms，**主要是 fragment 填充率与混合**（solidGain 1.6 使 quad 面积约翻倍）；CPU 排序 ~2 ms 摊在 15 Hz，不是上限瓶颈。生成 + 烘焙全在主线程（150k 约 1–1.4 s）。

目标：迁到 **three.js `WebGPURenderer` + TSL**，以官方 `GaussianSplat` 为基座 fork 扩展；**先保证覆盖率不回归**，再把 AO/阴影烘焙搬上 GPU（CPU 与 GPU 并行、可切换、可对比），随后加 G-buffer、运行时阴影、体积雾、时域抗锯齿、真景深与内容升级。视觉保持艾尔登法环的暗调，加强色彩对比。

### 已定决策
1. 路线 B：three.js WebGPU + TSL，放弃"零依赖 / 无构建 / 纯 WebGL2"。
2. hash、baselines、59 个测试可改。**【修订】** 但 CPU 路径 bit-exact 不变，`baselines/hash.json` 在 M1.2 与 M2.1 后必须**保持不变**，作为免费的回归基准。
3. 目标硬件：**集显级**（大多数笔记本流畅），画质分级，允许更高上限。
4. 构建：**Vite + ES Module，JavaScript**。
5. splat 基座：**fork 官方 `GaussianSplat` 并扩展**。
6. M1 等价移植保留，但**【修订】**拆为 M1a（WebGPU 等价 + 覆盖率门禁）与 M1b（档位/回退）。
7. AO/阴影烘焙在 M2 迁 GPU，CPU 路径并行保留。**【修订】** 前提（"循环依赖""几十毫秒"）已更正，见 F2/F3，需你复核（§10 决策 2）。
8. 几何采样先留 CPU，**【修订】** 并在 M2c 用 Worker 池并行（保持确定性）。

### 版本基线【修订】
锁定 **`three@0.187.0`**（2026-10-30）。已实读 r186.1 / r187.0：`GaussianSplat.js` 常量与 API 一致，`CountingSort.js`、`Storage3DTexture`（仅 WebGPU 后端）、`RenderPipeline`、`TRAANode / TAAUNode / GTAONode / DepthOfFieldNode / SSGINode / SSRNode / BloomNode / FSR1Node / OITPassNode / VXGIVolume` 均存在。2026 年发版节奏约 6–10 周一版（0.183 Feb → 0.184 Apr → 0.185 Jun → 0.186 Sep → 0.187 Oct）：**每个里程碑结束评估一次升级**，以视觉回归 + 覆盖率门禁为准入，不在里程碑中途升级。

---

## 2. 门禁与口径【新增】

| 项 | 口径 | 门禁（建议值；M0 在同机复测旧渲染器后固化） |
|---|---|---|
| **覆盖率** | `?view=cover` 读回 + `coverStats`；ROI 取 `baselines/roi.json`；固定 `realm × seed=aster × count=150000 × shot=hero × freeze=1 × quality=2`；另在 50k / 300k 各测一次（旧 counts 证据是 pre-ROI，需重测） | `hole ≤ max(旧×1.5, 0.3%)`；`thin ≤ max(旧×1.15, 旧+1pt)`。旧参考（`cover-attribution.json`，solidGain 1.6）：Erdtree 0.18% / 20.9%，Limgrave 0% / 1.5%，Caelid 0% / 3.2% |
| **性能** | `bench.json` 同口径（batch + 1 像素读回同步的 throughput；latency 单列）；同机、同分辨率、同 count | WebGPU ≤ 旧 ×1.15；WebGL 回退 ≤ 旧 ×1.3；README "5 ms 上限"与 bench 8.3–11.6 ms 不一致，统一以 `bench.json` 为 1.0× |
| **确定性** | `baselines/hash.json`（150k）+ 新增 `hash2`（覆盖 rad/alp/ao/ori/ani/pha，**另起一个键，不改旧键**） | M1.2、M2.1、M2c 后全部不变；GPU 烘焙产物**不入** hash（跨厂商浮点不保证 bit-exact） |
| **视觉** | 降采样 L1 + SSIM；ROI 亮度、16 色直方图 | 阈值在 M1a 首次通过后固化 |
| **每档位** | 覆盖率在该档位 splat 上限下复测（低 count 空洞会显著变大） | 档 0/1 允许放宽，但须记录并由 `density` 补偿覆盖 |

---

## 3. 目标模块布局【修订】

```
index.html            <canvas> + 加载 UI 骨架（关键 CSS 内联）+ <script type="module" src="/src/main.js">
vite.config.js        build.target es2022；manualChunks 拆 three；optimizeDeps 预构建 three/webgpu、three/tsl；
                      dev 可选 https（@vitejs/plugin-basic-ssl）
src/
  core/   math.js rng.js noise.js color.js bus.js flags.js schedule.js index.js      # 【新增】schedule.js = nextFrameDelay + frameDelayInputs
  art/    geometry.js materials.js sdf/{gen,erdtree,limgrave,caelid,index}.js
  gen/    sample.js anim.js pack.js bakeCPU.js bakeTerms.js worker.js pool.js        # 【新增】bakeTerms.js 共享常量；worker/pool 提前
          bakeGPU.js field.js（M2 起）
  camera/ camera.js
  render/ renderer.js tiers.js debug.js
          splat/{GaussianSplat.js, CountingSort.js, splatBuffers.js, splatNodes.js,
                 kernel.js, covariance.js, splatMaterial.js, sort.js}               # 【新增】kernel/covariance 单独成文件，便于测试
          sky/skyNode.js                                                           # 【修订】世界空间
          gbuffer/{pass.js, resolve.js}                                            # 【新增】M3：独立加性 G-buffer
          post/{composite.js, final.js, accum.js, pipeline.js}                     # pipeline 用 RenderPipeline
  ui/     ui.js layout.js styles.css
  main.js
tests/   _engine.mjs（改为 import barrel）+ *.test.mjs + visual/{capture,bake-compare,cover}.mjs
```

| 旧文件 | 新位置 | 改动 |
|---|---|---|
| `js/core.js` | `src/core/*` | 拆开但仍导出命名空间对象 `C`，调用点不改；`nextFrameDelay` 移到 `schedule.js` |
| `js/geometry.js` `js/materials.js` `js/camera.js` | `src/art/*` `src/camera/camera.js` | 只改头尾：去 IIFE、`import`、`export` |
| `js/sdf.js`（99 KB） | `src/art/sdf/*` | 三个 realm 各一文件 + `gen.js` |
| `js/sample.js` | `src/gen/{sample,anim,pack,bakeCPU,bakeTerms}.js` | `sortPosition` → `anim.js`（**无分配版**）；`B.push` 光照段拆到 `bakeCPU.js`（**保持 RNG 调用顺序**）；`packCloud()` 负责 cloud → GPU buffer |
| `js/render.js` | `src/render/**` | 重写 |
| `js/ui.js` | `src/ui/{ui,layout}.js` | `computeLayout` / `mergeIntent` / `latestQueue` 拆成纯模块 |
| `js/main.js` | `src/main.js` + `core/schedule.js` | URL 解析抽成纯函数 `parseQuery(search)`；`frameDelayInputs` 抽出 |
| `server.js` | **【修订】** 删除 | `start` 改 `vite preview --host 0.0.0.0 --port ${PORT:-3000}`（保持 PaaS 可用）；dev 提供 `--https` |

### 全局耦合处理
- `ER.flags`（`main.js` 写；`sdf.js` 3 处 `far`、`sample.js` `softshadow`、`render.js` `fog2` 读）→ `src/core/flags.js` 可变对象。
- `ER.ui.debug` 被 `sample.js` 反向依赖 → `build(scene, seed, count, { onProgress, onWarn })` 注入。
- `ER.bus` / `ER.geometry` / `ER.materials.normalize`（sample 与 render 必须同一模块实例）/ `ER.sample.sortPosition` / `ER.sdf.scenes` → 全部 import。
- `ER.app` → `window.__splatlands`（dev 或 `?debug=1`）。

---

## 4. M0 · 渲染器探针 + 旧渲染器基线（先降风险）【修订：扩充，含量化 go/no-go】

粗估：1–2 天（含在目标机上的反复实测）。

**0.0 旧渲染器 pass 级归因（新增，最先做）**：在目标机用现有 `?bench=1&benchFrames=120&quality=3&freeze=1` 跑三个 realm，再依次加 `dof=0 / bloom=0 / aa=0 / grain=0 / vignette=0`，以及 `gain=1.0 / cb=1.0`，得到 splat 与后期的分摊、对 fill 的敏感度。这就是之后所有比较的 1.0×。
**0.1 覆盖率基线（新增）**：同机用旧渲染器跑 `?view=cover`，复测 50k / 150k / 300k，写入 `baselines/cover-legacy.json`。

**探针页：真实 150k cloud 灌进原版 `GaussianSplat`**，逐项验证并记录目标集显机帧时间：

1. WebGPU 与 `forceWebGL` 两条路都能画。
2. WebGL 后端 storage buffer 走 PBO 后，vertex 阶段 `texelFetch` 正常。
3. `renderer.getArrayBufferAsync(order)` 可读回排序结果。
4. pass 的 HalfFloat alpha 能累积覆盖率。
5. **双附件 MRT + 混合**读回对比（WebGPU 与 forceWebGL 各一次）；**加性（ONE, ONE）双附件**同测（G-buffer 用）。
6. `Storage3DTexture` 在 WebGPU 可写可采样；WebGL 后端替代（2D 图集 / storage buffer 手动三线性）。
7. **【新增】覆盖率 / 核函数 / 协方差对齐探针**：给原版 `GaussianSplat` 打补丁（σ 映射 + `areaPreserve` + 窗口核），在 hero 镜头测 `coverStats`，与 0.1 对比。**这是 F1 的最小验证，必须在 M1 之前有结论。**
8. **【新增】排序误差探针**：统计相邻 splat 的深度逆序率与最大逆序距离，对比 ① fork 默认（boundingSphere 线性范围）② `scene.bounds` 拟合范围 ③ 旧两段式；决定 F14。
9. **【新增】资源限制**：记录 `device.limits.maxStorageBuffersPerShaderStage`（顶点阶段读取）与 WebGL 后端 vertex texture 单元数；v3 顶点阶段计划占用 5 个（center / normal / color / extra / order）。
10. **【新增】`TAAUNode` @ 0.67 倍率的成本/收益**（UHD）：对比旧 Q2→Q3 的画质与帧时间。

**go / no-go（量化）**：① 目标机 WebGPU 路径在 0.7 同参数下 throughput ≤ 旧 ×1.15，且覆盖率满足 §2；② WebGL 回退可画（条目 2、3、5 通过）；③ 条目 7 在可接受调参范围内（`covMode`、σ 映射、核窗口）能进入 §2 门禁。任一不满足 → 暂停并回到 v2 的"保持 WebGL2 + 局部升级"备选方案评估。

产出：go / no-go 结论 + 帧时间基线 + 条目结论表。

---

## 5. 里程碑

### M1a · WebGPU 等价移植（覆盖率不回归）【修订】

粗估：L。

| 步骤 | 内容 | 验收 |
|---|---|---|
| M1.1 脚手架 | Vite + `three@0.187.0`；删 `express`/`server.js`；`start` = preview；CSS 抽到 `src/ui/styles.css` | `npm run dev` 出图；`npm start` 可在 `$PORT` 服务 `dist/` |
| M1.2 纯模块 ESM 化 | `core/geometry/materials/sdf/sample/camera` + `ui/layout.js` + `core/schedule.js`；`tests/_engine.mjs` → `await import('../src/index.js')`（barrel 不含 render/ui/main） | 纯逻辑测试通过，`baselines/hash.json` **不变** |
| M1.3a fork + 覆盖率对齐 | vendor `GaussianSplat.js`（删 SH）、`CountingSort.js`；TSL 实现 §6 的协方差 / 核 / σ 映射 / `covMode` / 去 `rgb.clamp` | **§2 覆盖率门禁通过**（这是 M1 的第一道闸，不过不往下做） |
| M1.3b 着色 | 颜色/alpha、5 种动画、解析高度雾、rim + GGX spec、solid / 背面淡出、覆盖率合成 + coverBoost | 150k 正确排序绘制，三个 realm 都能看 |
| M1.4 世界空间天空 + 最小后期 | **【修订】**世界空间 `skyNode`（`sky.sunDir` / `moon.dir`，缺省 = `light`，允许 per-realm 覆盖以保持太阳在画面内）；8-tap bloom、exposure/ACES/gamma/grade、颗粒/暗角；**`view=cover` + `coverStats` + `bench`（来自 M0）** | 与旧渲染器同参数截图 L1+SSIM；覆盖率门禁持续通过 |
| M1.5 门面层 | `src/render/renderer.js` 暴露 main.js 现有 API（`init/resize/applySky/upload/sort/draw/accumReset/setQuality/opts/features/w/h/count/scene/sortMs/isSoftware/renderer/diagnose/contextLost` + `contextlost/contextrestored`） | 全部 URL 参数与 UI 功能可用（`surf` 除外，见 M3） |

### M1b · 档位 + 回退 + 动态分辨率

粗估：M。

| 步骤 | 内容 | 验收 |
|---|---|---|
| M1.6 档位 + 自动降级 | 见 §7 | 集显目标机达标；各档位覆盖率达标 |
| M1.7 动态分辨率 | **【修订】**以 `PassNode.setResolutionScale` + `TAAUNode`（M0.10 通过时）或 `FSR1Node` 上采样，而不是只 `setSize`；每 0.5 s 调 ±0.05，范围 [0.5, 1.0] | 目标帧时间稳定；缩放变化不重置覆盖率 |
| M1.8 WebGL2 回退 | CPU 排序、CPU 烘焙、档位封顶 2 | `?backend=webgl` 全功能 |

### M1 完成定义（最小可用）
真 3D 协方差（`covMode` 可切）；per-splat spec/rim/高度雾/背面淡出/solidGain/density/comp/oriFloor/orient/maxPx；覆盖率合成 + coverBoost；**世界空间天空**；8-tap bloom + shafts；exposure/ACES/gamma/grade；颗粒/暗角；5 种动画；realm/shot/seed/count 切换 + LRU 缓存 + 加载 UI；档位 + 自动升降 + 按需 rAF；WebGL2 回退；`freeze/capture`；**coverage 视图 + bench**。

### M1 欠账清单（M3 之前补齐，不阻塞升级）【修订】
像素画路径（`pa/px/dith` + 16 色 Bayer）、调试视图 0–3 + splatView、静态 16 帧累积 + `accumReset` 的完整语义、selftest 重写、假焦段 DOF。
（`view=4 cover` 与 `bench` 已**移出**欠账。）

### 删除 / 降级【修订】
- **删除**：SH 全链路、`R.glCounts` 精确资源计数、`hdr=0` 手工 FBO。
- **降级（不删）**：`?surf=smooth` 保留思路，作为 M3 G-buffer 的实现基础（见 F5）；两段式近/远桶映射先不删，等 M0.8 数据。
- `ER.materials.classifyPoint` 保留，M3 接入。

---

### M2 · AO/阴影烘焙迁到 GPU（CPU 与 GPU 并行）【修订】

粗估：L。**目标重新定义**：太阳可动 + 烘焙与运行时共用同一套数据；**不再以"CPU 烘焙耗时"为指标**（见 F3）。

#### 2.1 拆分烘焙（前置重构，纯重构，hash 不变）
把 `B.push` 拆成两段，**保持 `B.rng` 调用顺序不变**（`jit` 在光照段内抽取，必须预抽）：

- **几何 + 材质 + 风化量**（CPU，保留）：位置 / 法线（含 `nJit`）/ 半径 / alpha / 材质 id / 相位 / 动画模式；风化强度 `mossAmt / dustAmt / postMul`。
- **光照**（CPU 或 GPU，同一公式）：`kd=(0.08+0.92·key)(0.5+0.5·sh)·ao`，`ka=(0.34+0.48·sky+bounce)(0.44+0.56·sh)·ao`。

**GPU 合成必须对齐 CPU 运算顺序**（F4）：

```
lr = lc·kd + ac·ka                         # 逐通道
lr = lerp(lr, c0·(2.45,1.68,1.06)+(0.12,0.08,0.04), g)   # glow 先改光照项，依赖 c0
col = c0 · lr · mult                       # mult = jit·tv·strata·bark（标量，光照无关）
col = lerp(col, mossColor, mossAmt)        # 苔：光照之后
col = lerp(col, dustColor, dustAmt)        # 尘：光照之后
col *= postMul                             # wear 提亮 · erosion 变暗 · wetness 变暗 的乘积
```

cloud 新增（M2 起）：`alb: vec4 (c0.rgb, mult)`、`wx: vec4 (mossAmt, dustAmt, postMul, glowG)`；`bake=both` 时再保留 `aoCPU / shCPU`（对比用）。顶点阶段仍只读原有 5 个 storage buffer，`alb/wx` 只在 compute 里绑定。公式常量放 `src/gen/bakeTerms.js`，JS 与 TSL 各一份实现读同一张表。

#### 2.2 GPU 烘焙（三块）【修订】
1. **3D 密度场**：compute 把 splat（`α·π(σ·cutoff)²` 面积权重）散射进 96³–128³ 网格（按 `scene.bounds` 取 0.25 单位体素：Erdtree ≈ 128×108×128）。WebGPU 无浮点原子 → 先用 `u32` 定点 `atomicAdd` 到 storage buffer，再 compute 转成 `Storage3DTexture`（三线性采样）。全局增益 `g` 通过 `?bake=both` 对 CPU 结果拟合。数据结构可参考官方 `VXGIVolume`（稠密体素 + mip 链）。
2. **AO**：每 splat 沿法线半球 5–8 个锥形抽头，**只使用 ≥ 0.5 单位的距离**（体素 0.25 解析不了 CPU 的 0.02–0.24 抽头）；细接触 AO 交给 M3 GTAO。
3. **3D 太阳透射率体 + 阴影**：沿光方向行进密度场，得到 `T(p)=exp(−τ_sun(p))` 的 3D 纹理（太阳移动时重算）；烘焙时每 splat 采 1 tap（或复用 CPU 的 7 步 `SUN_T`）。**M3 运行时阴影与体积雾直接采样这张体**（修正 v2 的 2D 透射率图）。
4. **compute 合成光照**：按 §2.1 公式写进 `color` buffer。

#### 2.3 拆为 M2a / M2b / M2c
- **M2a**：2.1 + 2.2(1,3,4)（光照 + 阴影上 GPU，风化量仍 CPU）。验收：`?bake=gpu` 太阳可拖动、阴影随之变化；与 CPU 差异在门禁内。
- **M2b**：风化上 GPU。只移植 `noise2`（hash + smoothstep 双线性）一个函数，加上 3 处调用（`lowNoise / highNoise / eroNoise`，种子与坐标按原样）；AO 此时来自 GPU，CPU 不再需要 macro AO → gen 时间显著下降。CPU 路径保留为参考与回退。
- **M2c**：**Worker 池并行生成**（`gen/worker.js`、`pool.js`）。每个 worker 自行 `import` 同一批 ESM、各自执行 `scene.prepare`（确定性）、按 emitter 分配，返回 TypedArray（transfer）后**按 emitter 顺序拼接**。验收：`hash.json` 与单线程一致。

#### 2.4 不移植 macro SDF 到 TSL（沿用 v2 决策）
三个 realm 的 `macro` 依赖 `ground(x,z)`，建立在 `fbm2/ridged2/snoise2` 之上，移植 = 重写噪声库 + 三套解析场，且与美术改动漂移。改为 **splat 派生场**（realm 无关、任何新 emitter 自动可用）。注意与 M2b 的区别：M2b 只移植 `noise2` 一个函数，不涉及 SDF。

#### 2.5 双路径与对比
- `?bake=cpu|gpu|both`：默认 `gpu`（WebGPU）或 `cpu`（WebGL2 回退 / 无 `Storage3DTexture`）。
- `both`：两路都算，输出**差异调试视图**（AO 差、阴影差、合成色差）+ 数值面板（平均绝对差、95 分位、直方图）。
- 门禁：三个 realm 的 AO/阴影平均绝对差低于探针后确定的阈值；画面无明显漏光/过暗；**覆盖率门禁继续通过**。
- **过渡期默认**：在 M3 GTAO 就绪前，hero 地标的接触 AO 会比 CPU 版弱 → `?bake` 默认仍用 `cpu`，直到 GTAO 落地再切 `gpu`。

---

### M3 · 延迟管线【修订】

粗估：L。

- **G-buffer（独立 pass）**：只画 surface 类（`classifyPoint === 1`）、**加性累积**（ONE, ONE，顺序无关→不需要排序）、**半分辨率**。附件：RGBA16F `(Σα·n_view, Σα)` 与 RG16F `(Σα·depth_persp, Σα)`；resolve 得 `normalNode`（view-space）与 `depthNode`（透视深度），喂 `GTAONode(depthNode, normalNode, camera)`（`resolutionScale = 0.5`）。beauty pass 仍单附件。
  依据：`FS_ACCUM / FS_RESOLVE` 已验证该结构；半分辨率 + 只画 surface 使 G-buffer 成本约为同 pass MRT 的 1/4–1/3（M0.5 实测后落表）。
- **surface/volume/far 三类绘制（可选，按 overdraw 实测收益决定）**：far（pass 0）先画；surface 写深度；volume 深度测试并保持自身排序。复用 `classifyPoint` 与 phase4 测试。
- **运行时阴影**：采样 M2 的 **3D 太阳透射率体**，per-splat；太阳可动，可做时间流逝。
- **体积雾**：半分辨率 8–32 步 raymarch（高度雾密度 × 太阳透射率体）+ 双边上采样，在天空合成前叠加 → 真 god rays 穿过树冠。
  （three 的 `GodraysNode` 依赖 three 阴影贴图，**不适用**；仅作参考。）
- **mip-chain bloom**：用 `BloomNode` 替换 8-tap。
- **补齐 M1 欠账**：像素画路径、调试视图、静态累积、selftest 重写。

> **MRT 论证（修订）**：v2 的"同 pass α 加权 MRT"在数学上成立（所有附件共用 `SRC_ALPHA, ONE_MINUS_SRC_ALPHA` 即得 Σwᵢnᵢ 与覆盖率），但在集显上与 beauty 共享 fragment 成本，预算不成立（F6）。独立加性 pass 在顺序无关的前提下更便宜，同时避免 beauty 排序抖动污染 G-buffer。代价：G-buffer 不含体积类（canopy/雨/雾）——GTAO 因此不会把树冠当硬遮挡，这与"体积类由密度场 AO 负责"的分工一致。

### M4 · 时域抗锯齿 + 景深 + SSGI/SSR + GPU 粒子【修订】

粗估：L。

- **TAAU / TRAA**：`renderScale < 1` 用 `TAAUNode`，`=1` 用 `TRAANode`；MSAA 关、`setViewOffset` 抖动。**velocity 自建**（F17）：静态 splat 用上一帧 viewProj 重投影；动画 splat 用上一帧时间重算位置（共用 `anim.js` 常量表）。风险：半透明 / 雨丝鬼影 → 低覆盖率区降历史权重；用 Limgrave 雨景 A/B。
- **保底方案**：保留旧"静态 16 帧 Halton 累积"，运动中用 `SMAANode`/FXAA。
- **DOF**：保留 per-splat 顶点阶段 DOF（对半透明体积正确）；`DepthOfFieldNode` 只作用于 surface（G-buffer 深度）。
- **SSGI/SSR**：按覆盖率在 splat beauty 与 G-buffer 着色之间混合。
- **GPU 粒子**：compute 写 storage buffer（雨/余烬/尘），不进 CPU cloud。
- **可选实验**：`OITPassNode`（加权混合 OIT）接管 volume 类，目的是降低排序频率；与排序结果做 A/B，色彩外溢明显则放弃。

### M5 · 内容/美术升级（暗调 + 强对比）

叶簇树冠（新 emitter + 风动画 mode 6）、风吹草地（mode 7 + gust 噪声）、shader 侧砖缝/风化（world-pos varying + triplanar 细节，拿到 sub-splat 细节）、分层视差山脊 + 云海、水面（平面 emitter + 动画法线 + SSR）、动态布料（顶点波）。
**【新增】** 每个新 emitter 必须过 §2 覆盖率门禁（叶簇、草地最容易产生点状色块）；风险：GPU 烘焙与 CPU 烘焙观感不一致 → 双路径 A/B（已具备）。

### M6 · GPU 生成 / 排序上限【降级】
先看 M2c 的 Worker 并行后 gen 是否已达标；达标则 **GPU 生成不做**。若仍需：compute 化 emitter，风险是跨厂商浮点差异破坏确定性 → CPU 生成保留为参考实现，先移植 heightfield 单个 emitter 做统计对比。排序上限：binCount 4096→16384、分块 LOD 排序（依据 M0.8）。

---

## 6. fork GaussianSplat 的扩展点【修订】

**每 splat 数据**（`StorageBufferAttribute`，64 B/splat，150k ≈ 9.6 MB，300k ≈ 19.2 MB）：

| buffer | 内容 |
|---|---|
| `center` vec4 | `pos.xyz` + `rad`（用空闲 w） |
| `normal` vec4 | `nor.xyz` + `ani`（动画模式） |
| `color` vec4 | `col.rgb`（线性、**不 clamp**，保 HDR 自发光；fork 的 `rgb.clamp(0,1)` 必须去掉）+ `alp` |
| `extra` vec4 | `pha`, `ao`, `ori`, `matId` |

M2 起另加仅 compute 使用的 `alb` / `wx`（§2.1）。

- **不存协方差，存法线**：`covariance.js` 在 vertex 阶段现算 `Σ = r_eff²·[I − (1−t²)·NNᵀ]`，`t = lerp(1, tMin, ori·orient)`，`tMin` 由 `oriFloor` 决定；`ori=0`（动画 splat）→ 球形。保留 `?orient=0 / ofloor=` 即时生效。
- **`covMode`【新增】**：
  - `areaPreserve`（默认）：在 2D 协方差上把行列式归一化到正对视角时的值（上限 clamp，等价于旧 `ratio`/`major` 的面积恒定行为），保持空洞修复效果；
  - `physical`：不归一化，更接近真实表面，掠射面覆盖下降。
  两者都必须通过 §2 门禁后才允许设为默认；可 `?cov=physical` 切换对比。
- **σ 映射【新增】**：旧核 `exp(−4.35·u²)`（u∈[−1,1]）对应 σ = 1/√8.7 = **0.339 × 半边长**。令 `rad_eff = rad · splatScale · density · (solid ? solidGain : 1)`，则 `σ_world = 0.339 · rad_eff`。这样所有 `mats` 里已调好的 `r` 值无需重调。
- **核函数【修订】**：`k(r) = (exp(−r²/2) − exp(−c²/2)) / (1 − exp(−c²/2))`，`c ∈ [2.4, 3.0]` 可调（默认 2.5），在 `r = c` 处连续归零，替代 fork 的硬截断（边缘 α 13.5% → 0）。quad 半边长 = `c·σ`，较旧 ±2.95σ 面积缩到 (c/2.95)²≈72%，同时保留 overdraw 收益。
- **最小 σ**：`KERNEL_2D_SIZE = 0.3 px²` 使最小 σ≈0.55 px；对雨丝（`RAIN` r=0.025）与远山脊做 A/B，必要时降到 0.1–0.15 并保留 `alphaScale` 能量补偿。
- **材质表**：`uniformArray`（`params` Float32Array(128)、`flagsF`）按 `matId` 索引；`solid` → 半径乘 `uSolidGain` + 背面 `smoothstep(−0.18, 0.08, facing)` 淡出；`doubleSided` → 翻转法线。
- **动画单一真源**：`src/gen/anim.js` 导出 5 个模式的常量表，TSL `animCenterNode()` 与 JS `animCPU()` 读同一张表；`sort.setBinNode()` 与 vertex node 共用同一 `uTime`。CPU 版必须**无分配**。
- **maxPx 钳制**：fork 的 `MAX_SCREEN_SPACE_SPLAT_SIZE = 1024` 无档位上限，必须把 `maxPx` 重新实现进 vertex node 的 σ 钳制 + 面积补偿（现状 `areaK`）。
- **sort 范围【修订】**：`sort.setBinNode` 的深度范围用 `scene.bounds` 球拟合（而非整个 `boundingSphere`）；FAR / FAR_DEEP 类单独绘制（pass 0，低频或固定排序）。
- **MRT 预留【修订】**：beauty 材质单目标；G-buffer 用独立材质变体（共用 `vertexNode`，不同 `fragmentNode` 与 blending）。

---

## 7. 画质档位（集显优先）【修订】

| 档 | 内部分辨率 | splat 上限 | maxPx | 排序 | 烘焙来源 | Bloom | G-buffer / GTAO | 阴影 | 体积雾 | AA / 上采样 |
|---|---|---|---|---|---|---|---|---|---|---|
| 0 Ember（软件/无 WebGPU） | 640×360 | 60k | 20 | CPU 8Hz | CPU | 关 | 关 | 一次性 | 关 | FXAA |
| 1 Kindled（低端核显） | 960×540 | 100k | 26 | CPU 10Hz | CPU | 8-tap | 关 | 一次性 | 关 | FXAA |
| 2 Golden（主流核显） | 1280×720 | 150k | 34 | GPU 15Hz | GPU | 8-tap | **关**（实测余量 ≥ 3 ms 才开，半分辨率 / 8 样本） | 3D 透射率体（体素 0.33） | 关 | TAAU 0.67–1.0 |
| 3 Erdtree（独显 / Apple M） | 1600×900 | 220k | 42 | GPU 20Hz | GPU | mip-chain | 开，半分辨率 / 12 样本 | 3D 透射率体（0.25） | 1/2 分辨率 20 步 | TRAA |
| 4 Ascended（M3+） | 2560×1440 | 300k | 64 | GPU 30Hz | GPU | mip-chain | 开，1.0× / 16 样本 | 3D 透射率体（0.2） | 1/2 分辨率 32 步 | TRAA + SSGI/SSR |

**变更理由**：旧 UHD 在 ~1 MP 上就已 11.6 ms，档 2 的 1280×720 ≈ 0.92 MP，帧预算 16.7 ms 里留给 G-buffer + GTAO + 体积雾 + bloom 的余量不足；因此档 2 默认只做 beauty + 阴影 + bloom，其余在档 3 起开。具体毫秒预算在 M0 / M1b 用 bench 落表。

M1 只落地"分辨率 / maxPx / 排序 / Bloom"几列（沿用 `render.js` 现有数值）；烘焙来源在 M2 落地；G-buffer 及之后在 M3/M4。splat 上限在 M1 仅作建议值，沿用 `R.density = clamp(sqrt(150000/n), 0.6, 1.8)` 尺寸补偿；**各档位覆盖率须单独达标**（§2）。

**自动选档**：① `navigator.gpu` 缺失 / adapter 为 null / `isFallbackAdapter` → `forceWebGL` + 档 0–1；② 适配器信息启发（优先 `adapter.info` 的 vendor/architecture/description；`navigator.deviceMemory` 仅 Chromium 可用，需容错）：Intel UHD/HD/Iris→1，Arc→2，Apple→2（内存信息可用且 ≥8 → 3），AMD APU→2，NVIDIA/RX→3；③ 启动 1.5 s 基准（固定 hero、`animate=0`）：> 22 ms 降一档、< 8 ms 升一档；④ 运行时 `lowFor/highFor`（fps < 34 持续 3 s 降、> 56 持续 6 s 升）+ **动态分辨率**（目标 16.7 ms，档 0/1 目标 33 ms；每 0.5 s 调 `renderScale` ±0.05，范围 [0.5, 1.0]；变化时重置覆盖率累积与 TAAU 历史）；⑤ `?quality=N` 固定档位并关闭自动。

**WebGL2 回退**：无 compute → `updateSort` 自动走 `enableWebGLBuffers()` + `_sortCPU()`（动画感知 bin 函数，150k 约 3–6 ms；档 0/1 用静态位置键），每次上传 ~600 KB order buffer；`Storage3DTexture` 不可用 → 烘焙走 CPU 路径；档位封顶 2；`?backend=webgl|webgpu` 强制切换。WebGL 后端上 `TAAUNode/GTAONode` 等节点是否可用在 M0 一并验证。

---

## 8. 验证策略【修订】

**保留（纯逻辑，直接 import ESM）**：`splatlands` / `geometry` / `materials` / `sampling` / `camera-shots` / `phase1` / `phase2` / `phase4`（`classifyPoint`，M3 接入后有了消费者）/ `ui-layout`（改 import `src/ui/layout.js`）/ `tests/slow/*`。

**替换 / 新增**：
- `phase5`：`sortPosition` 复现 VS → `tests/anim.test.mjs`（断言 `anim.js` 常量表驱动的 JS 镜像）；`R.sort` 单调 → `tests/sort.test.mjs`；**【新增】** `nextFrameDelay` 与 "paused auto-orbit busy-spin" 回归 → `tests/schedule.test.mjs`（对 `src/core/schedule.js`）。
- `phase6`（对 render.js/main.js 做源码正则）→ `tests/tiers.test.mjs`（档位表单调性 + `setQuality` 不覆盖用户开关）。
- 新增 `tests/bake.test.mjs`：CPU 烘焙拆段后 `alb/wx/aoCPU/shCPU/col` 的不变量（长度、有限性、**`col` 与 §2.1 公式一致**、**拆分前后 RNG 序列一致**）；`tests/pack.test.mjs`（`packCloud` 长度/有限性/`rad` 一致性）。
- **【新增】** `tests/kernel.test.mjs` / `tests/covariance.test.mjs`：σ 映射常量（0.339）、核窗口在 `r=c` 处为 0 且单调、`areaPreserve` 在掠射角的面积比 ≥ 阈值、`ori=0` 为球形。
- **【新增】** `tests/worker.test.mjs`：Worker 池结果与单线程 `hash` 一致。
- **GPU 烘焙对比**：`tests/visual/bake-compare.mjs` 跑 `?bake=both`，输出 AO/阴影/合成色的平均绝对差与 95 分位，写入 `baselines/bake-compare.json` 作为门禁。
- **覆盖率回归**：`tests/visual/cover.mjs` 跑三个 realm × {50k,150k,300k}，对照 `baselines/cover-legacy.json` 与 §2 门禁。
- **selftest 重写**：GL 资源计数 → `renderer.backend.isWebGLBackend` + `renderer.info.memory` + pass 目标存在性；排序单调性 → `await renderer.getArrayBufferAsync(orderAttribute)` 读回后断言。
- **bench 重写**：throughput = N 帧 + `device.queue.onSubmittedWorkDone()`；latency = 单帧 + 1 像素异步读回；保留 `window.__bench` 键（`hdr` → `backend`）。
- `baselines/hash.json`：**M1.2、M2.1、M2c 后均不变**；新增 `hash2`（rad/alp/ao/ori/ani/pha）另起键。
- 顺带验证：README 记录 150k 在 Node 约 53 s / 场景，疑似 `vm` 沙箱全局访问开销；改 ESM 直接 import 后复测 `test:slow` 耗时。

**视觉回归**：`tests/visual/capture.mjs`（Playwright + Chromium `--enable-unsafe-webgpu`），固定 `?realm=&seed=aster&count=150000&shot=hero&freeze=1&quality=2&capture=1`，等 `window.__ready` 后截图；比较用**降采样 L1 + SSIM 阈值**，并记录数值指标（ROI 覆盖率、平均亮度、16 色直方图）。基线存 `baselines/visual/`。

**WebGL2 回退验证**：同一套 capture 加 `&backend=webgl` 再跑（阈值放宽，覆盖率仍须满足档位门禁），断言 `backend.isWebGLBackend === true`、排序走 CPU、烘焙走 CPU；另在默认无 WebGPU 的无头 Chromium 里跑一次覆盖自然回退。

---

## 9. 风险 Top 8 与缓解【修订】

1. **覆盖率 / 点状色块回归**（协方差、核、σ 三者联动）→ §2 硬门禁 + M0.7 探针 + `covMode` 可切换 + 档位单独复测。
2. **集显上的 WebGPURenderer**：Dawn/Chrome 在 Intel iGPU 通常可用，Safari/Firefox 覆盖需实测；WebGL 后端有性能坑（vertex 阶段 PBO `texelFetch`、无 compute）。→ M0 在目标机实测两条路；自动回退 + `?backend=`；回退路径档位封顶 2。
3. **集显预算不够**（F6）→ 档 2 默认只开必要项；G-buffer 独立半分辨率加性 pass；TAAU 降分辨率。
4. **GPU 烘焙与 CPU 烘焙观感不一致**（体素分辨率有限，细接触 AO 缺失）→ 双路径并行 + 差异视图 + 数值门禁；过渡期默认 CPU；细接触 AO 交给 M3 GTAO；必要时对 hero 地标补解析场。
5. **`Storage3DTexture` 仅 WebGPU** → WebGL2 回退直接用 CPU 烘焙；三类体素数据都有 CPU 回退。
6. **G-buffer / 加性 pass 假设**（M3）→ M0.5 双附件（含加性）读回实测；GTAO 输入编码（透视深度 + view-space 法线）在 M3 入口先做单元验证。
7. **GPU 计数排序桶内顺序不确定**（atomicAdd 散射）→ 静止画面细微闪烁；`scene.bounds` 拟合范围、binCount 提到 8192/16384、静态累积、freeze/bench 走确定性 CPU 排序。
8. **TSL 调试困难 + 包体积 + API 抖动**（r183 已改过 `PostProcessing`→`RenderPipeline`）→ `renderer.compileAsync` 预编译、`renderer.debug.getShaderAsync()` 导出生成码、`/dev/nodes.html` 单节点试验台、所有 `Fn().setName()`、`?only=sky` 单 pass 开关；`manualChunks` + 重型 addon 按档位动态 import；精确锁版本 + vendor fork + 视觉回归/覆盖率门禁作为升级准入。

---

## 10. 关键文件与待决策

### 关键文件
- 待重写：`js/render.js`
- 需改造：`js/sample.js`（`B.push` 拆烘焙并保持 RNG 序、`sortPosition`、`ER.flags`、`ER.ui.debug`）、`js/main.js`（`ER.flags`、build queue、bench、coverStats、loop、selftest、`frameDelayInputs`）、`js/sdf.js`（三处 `ER.flags.far`）、`tests/_engine.mjs`、`server.js`（删除并改 `start`）
- 参考实现（vendor 后扩展）：three r187 `examples/jsm/objects/GaussianSplat.js`、`examples/jsm/gpgpu/CountingSort.js`
- 参考（不 vendor）：`examples/jsm/lighting/vxgi/VXGIVolume.js`、`examples/jsm/tsl/display/{TAAUNode,TRAANode,GTAONode,BloomNode,DepthOfFieldNode,FSR1Node,OITPassNode}.js`

### 待你拍板的决策
1. **天空解耦**：`sky.sunDir` 与 `light` 解耦（推荐，否则太阳盘在 hero 镜头里落在画面外，见 F8）；是否接受 per-realm 手调。
2. **M2 范围**：接受 M2a/M2b/M2c 拆分，并把"gen 时间"指标交给 Worker 并行（推荐）；还是维持 v2 的"GPU 烘焙降低 gen 时间"口径（F3 说明在 v2 设计下达不到）。
3. **`covMode` 默认**：`areaPreserve`（保空洞修复，推荐）还是 `physical`（更真实、掠射面覆盖下降）。
4. **部署**：`start` 改 `vite preview`（推荐）还是保留一个极简静态服务器；是否需要 https 真机测试。
5. **目标机型与浏览器矩阵**：具体集显型号（M0 的实测对象）、是否把 Safari / Firefox 纳入首版支持。
6. **测试运行器**：保留 `node --test`（推荐）还是引入 Vitest。
7. **M0 no-go 时的备选**：是否同意回到"保持 WebGL2 + 局部升级（世界空间天空、mip bloom、静态累积扩展）"。

### 开放问题（M0/M1 期间确认）
1. GPU 烘焙 AO/阴影差异阈值（探针后定）。
2. 体素分辨率（0.25 vs 0.33 单位）与各 realm bounds 的关系，是否按 realm 分别设置。
3. `TAAUNode` 在 0.67 倍率下对雨丝 / 远山的质量，决定动态分辨率是否默认走 TAAU。
4. `OITPassNode` 对 volume 类的外观是否可接受（决定能否降低排序频率）。
