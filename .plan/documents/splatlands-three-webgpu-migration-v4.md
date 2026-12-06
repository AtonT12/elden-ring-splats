# SPLATLANDS → three.js WebGPU/TSL 迁移与视觉升级计划（v4 · 决策完备版）

> 本版基于 v3（用户审查修订版）+ 我的逐条核对 + 两轮 AskUser 决策，把所有需要执行者临场判断的地方固定下来。
> 标记：**【决策】** 用户已拍板；**【核对】** 我已对仓库/three 源码核实；**【假设】** 未提问、按推荐执行（可随时推翻）。

---

## 0. 决策汇总

| # | 事项 | 决定 |
|---|---|---|
| 1 | 覆盖率主门禁口径 | **【决策】** 锁旧口径：internal 1600×900 + maxPx 42 + solidGain 1.6 + coverBoost 1.5 + count 150000 + seed `aster` + shot `hero` + `freeze=1`，与 `baselines/cover-attribution.json` 直接可比；各档位另测并单独记录 |
| 2 | `covMode` 默认 | **【决策】** `areaPreserve`（2D 协方差行列式归一化到正对视角值，带上限 clamp），`?cov=physical` 可切 |
| 3 | 档 2 的 G-buffer/GTAO | **【决策】** 默认开（半分辨率 G-buffer + 4 样本 GTAO），帧率不够时先降内部分辨率（`renderScale`），再降档 |
| 4 | 天空与太阳 | **【决策】** 天空改世界空间；新增 `sky.sunDir`（缺省 = `light`）与 `moon.dir`，允许 per-realm 手调，保证太阳盘/光柱在 hero 镜头内；光照方向仍用 `light` |
| 5 | M2 范围 | **【决策】** M2a（光照+阴影上 GPU）+ M2b（风化上 GPU，只移植 `noise2`）+ M2c（Worker 池并行生成，承担 gen 时间指标）；CPU 路径全程保留 |
| 6 | UI 外壳 | **【决策】** 大改：重新设计布局与信息架构（见 §8），按 frontend-design 方向执行 |
| 7 | three 版本 | **【核对】** 锁 `three@0.187.0`（npm latest，2026-10-30）；r186→r187 的 `GaussianSplat.js` 仅差 `EPSILON` 导入 |
| 8 | 部署 | **【假设】** 删 `express`/`server.js`；`start` = `vite preview --host 0.0.0.0 --port ${PORT:-3000}`；dev 提供 `--https`（`@vitejs/plugin-basic-ssl`）供局域网真机测 WebGPU |
| 9 | 浏览器矩阵 | **【假设】** 首版 Chromium / Edge 优先（WebGPU），Safari / Firefox 靠 WebGL2 回退，不做专门适配 |
| 10 | 测试运行器 | **【假设】** 保留 `node --test`（零依赖），不引入 Vitest |
| 11 | M0 no-go 备选 | **【假设】** 若 M0 探针不达标，回到"保持 WebGL2 + 局部升级"（世界空间天空、mip bloom、静态累积扩展、UI 重设计） |

---

## 1. 现状分析（已核对，带行号）

### 1.1 渲染器（待重写）
[js/render.js](file:///d:/Codes/elden-ring-splats/js/render.js)（50 KB）
- `VS_SPLAT` [L15-183](file:///d:/Codes/elden-ring-splats/js/render.js#L15-L183)：4 texel/splat（A=pos+rad、B=col+alp、C=nor+animMode、D=pha/ao/ori/matId）；动画 5 模式 [L81-96](file:///d:/Codes/elden-ring-splats/js/render.js#L81-L96)；各向异性近似 [L113-121](file:///d:/Codes/elden-ring-splats/js/render.js#L113-L121)（`ratio=clamp(1−0.52·tl, oriFloor,1)`、`minor=px·ratio`、`major=px/max(ratio,oriFloor+0.04)`，面积近似恒定，oriFloor=0.5 时掠射面积比 ≈0.93）；假 DOF [L123-128](file:///d:/Codes/elden-ring-splats/js/render.js#L123-L128)；高度雾 [L133-143](file:///d:/Codes/elden-ring-splats/js/render.js#L133-L143)；rim + GGX [L147-168](file:///d:/Codes/elden-ring-splats/js/render.js#L147-L168)；`solidGain/backFade/density/comp/areaK` [L104-112](file:///d:/Codes/elden-ring-splats/js/render.js#L104-L112)。
- `FS_SPLAT` [L185-219](file:///d:/Codes/elden-ring-splats/js/render.js#L185-L219)：核 `exp(−4.35·r²)`（r∈[0,1]，边缘 1.3%），`splatView` 硬边核。
- smooth 路径 [L228-312](file:///d:/Codes/elden-ring-splats/js/render.js#L228-L312)（`VS_DEPTH`/`FS_DEPTH`/`FS_ACCUM`/`FS_RESOLVE`）+ [L842-892](file:///d:/Codes/elden-ring-splats/js/render.js#L842-L892) `drawSmooth`：**保留为 M3 G-buffer 基础**。
- `FS_COMPOSITE` [L314-453](file:///d:/Codes/elden-ring-splats/js/render.js#L314-L453)：屏幕空间 `skyAt(uv)`、8-tap 阈值 bloom [L424-432](file:///d:/Codes/elden-ring-splats/js/render.js#L424-L432)、12-tap 天空光柱 [L440-450](file:///d:/Codes/elden-ring-splats/js/render.js#L440-L450)、ACES/gamma/grade。
- `FS_FINAL` [L455-521](file:///d:/Codes/elden-ring-splats/js/render.js#L455-L521)：4-tap 边缘 AA、grain、vignette、16 色 Bayer 量化。
- 资源/接口：`applySky` [L669-704](file:///d:/Codes/elden-ring-splats/js/render.js#L669-L704)、`upload` [L707-749](file:///d:/Codes/elden-ring-splats/js/render.js#L707-L749)、`sort`（4096 桶两段式）[L752-803](file:///d:/Codes/elden-ring-splats/js/render.js#L752-L803)、`draw` [L894-1047](file:///d:/Codes/elden-ring-splats/js/render.js#L894-L1047)（含 16 帧 Halton 累积 [L952-986](file:///d:/Codes/elden-ring-splats/js/render.js#L952-L986)）、`QUALITY` [L1170-1190](file:///d:/Codes/elden-ring-splats/js/render.js#L1170-L1190)（q0 640×360/maxPx20 … q3 1600×900/maxPx42）。

### 1.2 生成与烘焙（需拆分）
[js/sample.js](file:///d:/Codes/elden-ring-splats/js/sample.js)
- `makeCloud` [L12-29](file:///d:/Codes/elden-ring-splats/js/sample.js#L12-L29)：`pos/nor/col`(×3)、`rad/alp/ani/pha/ao/ori`、`mat:Uint16Array`。
- `B.push` [L65-217](file:///d:/Codes/elden-ring-splats/js/sample.js#L65-L217)：AO [L88-109](file:///d:/Codes/elden-ring-splats/js/sample.js#L88-L109)（`HA=[0.02,0.09,0.24,0.55,1.10]`、`AO_W=[1,0.72,0.52,0.37,0.27]`，hero 区 +2 切向抽头）；阴影 [L111-122](file:///d:/Codes/elden-ring-splats/js/sample.js#L111-L122)（`SUN_T=[0.5,1.04,1.80,2.90,4.40,6.60,9.80]`）；光照 [L124-132](file:///d:/Codes/elden-ring-splats/js/sample.js#L124-L132)；glow [L136-142](file:///d:/Codes/elden-ring-splats/js/sample.js#L136-L142)；`jit` 抽 RNG [L144](file:///d:/Codes/elden-ring-splats/js/sample.js#L144)；vary/strata/bark [L146-161](file:///d:/Codes/elden-ring-splats/js/sample.js#L146-L161)；风化 [L163-193](file:///d:/Codes/elden-ring-splats/js/sample.js#L163-L193)（苔/尘依赖 `ao`）；wetness [L194-202](file:///d:/Codes/elden-ring-splats/js/sample.js#L194-L202)；写回 [L204-215](file:///d:/Codes/elden-ring-splats/js/sample.js#L204-L215)（`B.ao[i]=ao*sh`、`B.ori[i]=anim?0:(noAO?0.55:0.92)`；`rJit/aJit/pha` 在 `jit` 之后抽 RNG）。
- `cloneRange` [L222-248](file:///d:/Codes/elden-ring-splats/js/sample.js#L222-L248)、`quotas` [L250-287](file:///d:/Codes/elden-ring-splats/js/sample.js#L250-L287)、`sortPosition` [L292-313](file:///d:/Codes/elden-ring-splats/js/sample.js#L292-L313)（每次返回新数组）、`hashCloud` [L315-335](file:///d:/Codes/elden-ring-splats/js/sample.js#L315-L335)（只覆盖 pos/nor/col/alp/mat）、`digestRad` [L337-344](file:///d:/Codes/elden-ring-splats/js/sample.js#L337-L344)、`build` [L351-458](file:///d:/Codes/elden-ring-splats/js/sample.js#L351-L458)。
- `build` 关键事实：`cap=ceil(target*1.12)`；`scene.prepare(B)` → `{macro, shared}`；每 emitter 重设 `B.rng=fnv1a(scene.id|seed|e.name|target)`、`B.shadow=!!e.shadow`、`B.aoDetail=(e.zone==='hero')` [L393-395](file:///d:/Codes/elden-ring-splats/js/sample.js#L393-L395)；12 ms 时间切片 + `nextFrame()`；refill ≤4 次；trim；`cloneRange` 补齐；末尾安全 pad `cloneRange(B,0,target)`（跨 emitter，仅异常路径）。
- **【核对】** 只有 `ground` emitter 带 `shadow: true`（[sdf.js L709/1186/1739](file:///d:/Codes/elden-ring-splats/js/sdf.js#L709)），Erdtree 权重 22/114≈19.3% → 阴影 ≈20 万次 macro 调用；AO ≈5×142k + hero 2 抽头 ≈83 万次 → **AO 是大头**。

### 1.3 材质
[js/materials.js](file:///d:/Codes/elden-ring-splats/js/materials.js)：`normalize` [L14-53](file:///d:/Codes/elden-ring-splats/js/materials.js#L14-L53)（≤32 材质，`params`=roughness/metalness/wetness/emissive，`flags` bit0=solid、bit1=doubleSided）；`classifyPoint` [L55-62](file:///d:/Codes/elden-ring-splats/js/materials.js#L55-L62)（`ani≠0→2`；`rec.pass` 优先；`FAR*→0`；`solid||doubleSided && alpha≥0.7 → 1`；否则 2）——目前只有 [phase4.test.mjs](file:///d:/Codes/elden-ring-splats/tests/phase4.test.mjs) 引用，M3 接入。

### 1.4 应用外壳
[js/main.js](file:///d:/Codes/elden-ring-splats/js/main.js)（35 KB）
- 查询参数 `Q` [L19-55](file:///d:/Codes/elden-ring-splats/js/main.js#L19-L55)：`realm/seed/count(50k–300k)/px(2–8)/freeze/autostart/quality(0–3)/bench/benchFrames/view/shot/sort/sortHz(4–60)/debug/selftest/orient/fog2/dof/bloom/aa/grain/vignette/grade/far/terrain/yaw/pitch/dist/gain(0.5–2.5)/back/dens/comp/ofloor(0.3–0.7)/cb(1.0–2.5)/surf`，另有 `pa`、`dith`、`fade`、`softshadow` 直接读 `qp`。
- `ER.flags` 在模块顶层写 [L77-83](file:///d:/Codes/elden-ring-splats/js/main.js#L77-L83)（far/terrain/fog2/orient/softshadow）。
- `COVER_ROI` [L59-63](file:///d:/Codes/elden-ring-splats/js/main.js#L59-L63) 与 `baselines/roi.json` 重复。
- boot [L119-295](file:///d:/Codes/elden-ring-splats/js/main.js#L119-L295)：UI init → realm/seed/count/px → `ER.render.init` → 初始档位（`Q.quality` / `isSoftware→0` / `innerWidth>=1100→3` 否则 2）→ viewMode 映射 → 像素/抖动 → 各 opts → camera → 输入 → relayout → applyShot → loading → build queue。
- bus 事件 [L221-294](file:///d:/Codes/elden-ring-splats/js/main.js#L221-L294)：`realm` / `shot` / `seed` / `param{size,px,ditherAmount,count}` / `toggle{pixelArt,splatView,animate,autoOrbit,ditherOn}` / `action{reset,relayout}` / `contextlost` / `contextrestored`。
- 构建：LRU(3) [L298-306](file:///d:/Codes/elden-ring-splats/js/main.js#L298-L306)、`loadCloud` 进度 [L308-324](file:///d:/Codes/elden-ring-splats/js/main.js#L308-L324)、`applyCloud` [L335-384](file:///d:/Codes/elden-ring-splats/js/main.js#L335-L384)、`startBuildQueue` [L386-401](file:///d:/Codes/elden-ring-splats/js/main.js#L386-L401)、`requestBuild` [L403-439](file:///d:/Codes/elden-ring-splats/js/main.js#L403-L439)。
- bench [L441-513](file:///d:/Codes/elden-ring-splats/js/main.js#L441-L513)：`benchBatch`（`EXT_disjoint_timer_query_webgl2` + 1 像素 `readPixels` 同步）、`runBench`（排序循环、逐帧 readPixels 的 latency、`window.__bench`、写 `document.title`）。
- `coverStats` [L517-540](file:///d:/Codes/elden-ring-splats/js/main.js#L517-L540)：`viewMode=4` + `animate=0` + `fade=1` → sort → draw → 同步 `readPixels(ROI)` → 直方图 → `hole=frac(<13/255)`、`thin=frac(<230/255)`、`mean`、`p05`、`p50`。
- 布局 [L543-555](file:///d:/Codes/elden-ring-splats/js/main.js#L543-L555)：`ER.ui.layout({pixelArt,px,res:R.qualitySpec(R.quality)})` → `R.resize(L.iw,L.ih)`。
- 输入 [L567-637](file:///d:/Codes/elden-ring-splats/js/main.js#L567-L637)：pointer drag/pan、wheel、dblclick、键盘 `1/2/3/H/R/V/Space`、resize→applyShot。
- 帧循环 [L682-754](file:///d:/Codes/elden-ring-splats/js/main.js#L682-L754)：`cam.update` → 排序门控（`sortHz`）→ `accumReset` 条件 → `R.draw` → 统计 → `nextFrameDelay(frameDelayInputs)`；`R.accumK<16` 时强制继续画。
- `autoQuality` [L756-782](file:///d:/Codes/elden-ring-splats/js/main.js#L756-L782)：fps<34 持续 3 s 降档、>56 持续 6 s 升档（0–3）。
- selftest [L785-909](file:///d:/Codes/elden-ring-splats/js/main.js#L785-L909)：24 项，含 `progSplat/progComposite/progFinal`、FBO 完整性、`glCounts`（5 textures / 3 framebuffers / 2 buffers）、`orderArr` 单调 + 全排列、`coverStats` sane、`coverBoost` uniform 回读。
- 导出 [L911](file:///d:/Codes/elden-ring-splats/js/main.js#L911)：`ER.app = {boot, app, selftest, coverStats, frameDelayInputs, COVER_ROI}`。

[js/ui.js](file:///d:/Codes/elden-ring-splats/js/ui.js)：`state` [L13-28](file:///d:/Codes/elden-ring-splats/js/ui.js#L13-L28)、`computeLayout` [L33-61](file:///d:/Codes/elden-ring-splats/js/ui.js#L33-L61)、`mergeIntent` [L63-70](file:///d:/Codes/elden-ring-splats/js/ui.js#L63-L70)、`latestQueue` [L75-127](file:///d:/Codes/elden-ring-splats/js/ui.js#L75-L127)、`init`（大量 `getElementById`）[L135-295](file:///d:/Codes/elden-ring-splats/js/ui.js#L135-L295)、`layout` [L308-320](file:///d:/Codes/elden-ring-splats/js/ui.js#L308-L320)、loading [L360-387](file:///d:/Codes/elden-ring-splats/js/ui.js#L360-L387)、`setShot/setRealm` [L390-429](file:///d:/Codes/elden-ring-splats/js/ui.js#L390-L429)、`setCollapsed` [L431-443](file:///d:/Codes/elden-ring-splats/js/ui.js#L431-L443)、`stats` + `drawSpark` [L454-491](file:///d:/Codes/elden-ring-splats/js/ui.js#L454-L491)、导出 [L498-506](file:///d:/Codes/elden-ring-splats/js/ui.js#L498-L506)。

[index.html](file:///d:/Codes/elden-ring-splats/index.html)：Google Fonts CDN [L10-12](file:///d:/Codes/elden-ring-splats/index.html#L10-L12)（Cinzel / IBM Plex Mono / Plus Jakarta Sans）；设计 token [L14-23](file:///d:/Codes/elden-ring-splats/index.html#L14-L23)；per-realm 舞台背景 [L28-32](file:///d:/Codes/elden-ring-splats/index.html#L28-L32)；`#frame`+角标 [L34-43](file:///d:/Codes/elden-ring-splats/index.html#L34-L43)；`#titlebar` [L45-54](file:///d:/Codes/elden-ring-splats/index.html#L45-L54)；`#hint` [L56-61](file:///d:/Codes/elden-ring-splats/index.html#L56-L61)；`#panel`（292px，默认折叠）[L63-107](file:///d:/Codes/elden-ring-splats/index.html#L63-L107)；控件样式 [L82-139](file:///d:/Codes/elden-ring-splats/index.html#L82-L139)；`#loading` [L141-162](file:///d:/Codes/elden-ring-splats/index.html#L141-L162)；`#context-lost` [L164-170](file:///d:/Codes/elden-ring-splats/index.html#L164-L170)；`#panel-reopen` [L172-178](file:///d:/Codes/elden-ring-splats/index.html#L172-L178)；`#dock` [L180-203](file:///d:/Codes/elden-ring-splats/index.html#L180-L203)；focus/debug [L205-209](file:///d:/Codes/elden-ring-splats/index.html#L205-L209)；响应式 [L211-241](file:///d:/Codes/elden-ring-splats/index.html#L211-L241)；DOM [L256-398](file:///d:/Codes/elden-ring-splats/index.html#L256-L398)；9 个 script 标签 [L400-408](file:///d:/Codes/elden-ring-splats/index.html#L400-L408)。

### 1.5 基线与测试
- [bench.json](file:///d:/Codes/elden-ring-splats/baselines/bench.json)：`quality 3`、`internal [1073,900]`（0.966 MP）、Intel UHD / D3D11；erdtree throughput 11.59 ms / latency 13.88 / sort 1.83 / gen 1428；limgrave 8.27 / 2.15 / 931；caelid 9.24 / 1.77 / 1165。
- [cover-attribution.json](file:///d:/Codes/elden-ring-splats/baselines/cover-attribution.json)：solidGain 1.6 → erdtree hole 0.181% / thin 20.91%；limgrave 0% / 1.52%；caelid 0% / 3.22%；50k/300k 为 pre-ROI（`countsNote`）。
- [roi.json](file:///d:/Codes/elden-ring-splats/baselines/roi.json)：三 realm 均为 `[0.20,0.28,0.80,0.48]`。
- 测试：[_engine.mjs](file:///d:/Codes/elden-ring-splats/tests/_engine.mjs) 用 `node:vm` 沙箱加载 7 个源文件；[phase4](file:///d:/Codes/elden-ring-splats/tests/phase4.test.mjs) 测 `classifyPoint`；[phase5](file:///d:/Codes/elden-ring-splats/tests/phase5.test.mjs) 测 `ER.core.nextFrameDelay` / `ER.sample.sortPosition` / `ERapp.app.frameDelayInputs`；[phase6](file:///d:/Codes/elden-ring-splats/tests/phase6.test.mjs) 对 `render.js`/`main.js` 做源码正则断言。

---

## 2. 门禁与口径（固定，不可临场改）

| 项 | 口径 | 门禁 |
|---|---|---|
| **覆盖率（主）** | `?realm=&seed=aster&count=150000&shot=hero&freeze=1&quality=3` 等价参数；internal **1600×900**、`maxPx 42`、`solidGain 1.6`、`coverBoost 1.5`、`density` 默认、`orient=1`、`comp=1`、`back=1`；ROI `[0.20,0.28,0.80,0.48]`；`viewMode=4` 同步 `readPixels`；`hole=frac(cover<13/255)`、`thin=frac(cover<230/255)` | `hole ≤ max(旧×1.5, 0.3%)`；`thin ≤ max(旧×1.15, 旧+1pt)`。旧值：erdtree 0.181%/20.91%、limgrave 0%/1.52%、caelid 0%/3.22% |
| **覆盖率（档位）** | 各档位在其 splat 上限下复测（同 ROI、同 maxPx） | 档 0/1 允许放宽但必须记录，且由 `density` 补偿后仍 ≤ 档 2 的 2× |
| **覆盖率（count）** | 50k / 300k 各测一次（M0 用旧渲染器重采，写 `baselines/cover-legacy.json`） | 仅记录，不设门禁（当前证据是 pre-ROI） |
| **性能** | 同机、同口径 bench（batch throughput + 逐帧 readPixels latency） | WebGPU ≤ 旧 ×1.15；WebGL2 回退 ≤ 旧 ×1.3；以同机 `bench.json` 为 1.0× |
| **确定性** | `baselines/hash.json`（pos/nor/col/alp/mat）+ 新增 `hash2`（rad/alp/ao/ori/ani/pha，复用 `digestRad`） | M1.2、M2.1、M2c 后 `hash.json` **必须不变**；GPU 烘焙产物不入 hash |
| **视觉** | 降采样 L1 + SSIM；ROI 平均亮度、16 色直方图 | 阈值在 M1a 首次通过后固化到 `baselines/visual/thresholds.json` |
| **UI** | 三档视口（1440×900 / 1024×768 / 390×844）截图 + 交互脚本 | 见 §8.6 |

---

## 3. 目标架构（文件级）

```
index.html                 只保留 <canvas id="view">、加载骨架（关键 CSS 内联）、<script type="module" src="/src/main.js">
vite.config.js             build.target es2022；manualChunks(three / three-addons / app)；optimizeDeps 预构建 three/webgpu、three/tsl；--https 开关
package.json                scripts: dev / build / preview / start / test / test:slow / test:all / lint / visual / cover / bake-compare
src/
  main.js                   boot + 帧循环 + bus 装配（薄壳，全部逻辑下沉到模块）
  core/
    math.js                 mat4 / vec / clamp / lerp（现 core.js 数学段）
    rng.js                  mulberry32 / fnv1a / parseIntStrict / parseNumStrict
    noise.js                noise2 / snoise2 / fbm2 / ridged2 / terrace / smooth
    color.js                hexToRgb / hexLin
    bus.js                  事件总线
    flags.js                export const flags = { far, terrain, fog2, orient, softshadow }（可变对象）
    schedule.js             nextFrameDelay + frameDelayInputs（从 core.js/main.js 抽出，供测试）
    index.js                export const C = { ...math, ...rng, ...noise, ...color, nextFrameDelay }（保持 C.xxx 调用点不变）
  art/
    geometry.js             sweep / erodedEllipsoid / ruinedWall / branchTree / spendSegs / scatter / localRng / lds
    materials.js            normalize / classifyPoint / MAX_MATERIALS
    sdf/gen.js              形状生成器（ellipsoid/volume/cylinder/cone/capsule/box/heightfield/skirt/farRidge/disc/arc/cloth）
    sdf/erdtree.js          realm 定义（mats/emit/bounds/anchors/shots/sky/fog/grade/palette/light/sky.sunDir/moon.dir/exposure/aoAmt/weather/wetness/prepare/macro）
    sdf/limgrave.js
    sdf/caelid.js
    sdf/index.js            export const scenes = { erdtree, limgrave, caelid }; export const order = [...]
  gen/
    sample.js               makeCloud / quotas / build（编排）
    bakeCPU.js              B.push 的光照段（AO/阴影/合成），保持 RNG 抽取顺序
    bakeTerms.js            共享常量表（HA/AO_W/SUN_T、kd/ka 系数、glow 目标色、vary/strata/bark 参数）；JS 与 TSL 各一份实现读同一张表
    anim.js                 5 个动画模式常量表 + animCPU()（无分配）+ animCenterNode()（TSL）
    pack.js                 packCloud(cloud) → { center, normal, color, extra }（+ M2 的 alb/wx）
    field.js                M2：体素密度场（compute）+ 3D 太阳透射率体
    bakeGPU.js              M2：compute 烘焙（AO / 阴影 / 合成）
    worker.js               M2c：Worker 入口（createBuilder + 运行指定 emitter 子集）
    pool.js                 M2c：Worker 池调度 + 按 emitter 顺序拼接
  camera/camera.js          原样 ESM 化（FOV 42°、NEAR/FAR、MIN_D/MAX_D、MIN_P/MAX_P、resolveShot/create/snap/reset/drag/pan/wheel/update）
  render/
    renderer.js             门面：init/resize/applySky/upload/sort/draw/accumReset/setQuality/opts/features/qualitySpec/w/h/count/scene/sortMs/isSoftware/renderer/diagnose/contextLost + contextlost/contextrestored
    tiers.js                档位表 + 自动选档 + 动态分辨率控制器
    debug.js                viewMode / splatView / gbuffer 视图 / 覆盖率读回（供 coverStats 用）
    splat/GaussianSplat.js  vendor（three r187 examples/jsm/objects/GaussianSplat.js，删 SH 分支，文件头记录来源版本）
    splat/CountingSort.js   vendor（examples/jsm/gpgpu/CountingSort.js）
    splat/splatBuffers.js   5 个 StorageBufferAttribute 的创建/更新 + WebGL 后端 PBO 开关
    splat/covariance.js     covFromNormalNode + covMode(areaPreserve/physical) + σ 映射
    splat/kernel.js         窗口化高斯核 + quad 半边长 + maxPx 钳制 + areaK 能量补偿
    splat/splatNodes.js     vertexNode（动画/材质/雾/spec/rim/DOF）+ fragmentNode
    splat/splatMaterial.js  beauty 材质 + gbuffer 材质变体（共用 vertexNode）
    splat/sort.js           bin 映射（scene.bounds 拟合）+ 动画感知 + CPU 回退
    sky/skyNode.js          世界空间天空（ray dir）、太阳/月亮投影、云层、星空
    gbuffer/pass.js         M3：surface 类加性累积（半分辨率）
    gbuffer/resolve.js      M3：normal(view-space)/depth(perspective) 解析
    post/composite.js       天空合成 + bloom + exposure/ACES/gamma/grade + shafts
    post/final.js           AA / grain / vignette / 像素画量化
    post/accum.js           静态 16 帧 Halton 累积
    post/pipeline.js        RenderPipeline 组装（pass / mrt / 节点串联 / setResolutionScale）
  ui/
    ui.js                   DOM 绑定 + 组件行为（重设计后）
    layout.js               computeLayout / mergeIntent / latestQueue（纯函数，保持可测）
    theme.js                per-realm 主题 token + 字体加载
    styles.css              全部样式（由 main.js import）
    icons.js                内联 SVG（徽记 / 镜头图标 / 角标）
tests/
  _engine.mjs               改为 `export async function loadEngine(){ return await import('../src/index.js') }`（barrel 只含 core/art/gen/camera/ui.layout，不含 render/ui/main）
  *.test.mjs                见 §9
  visual/{capture,cover,bake-compare,ui}.mjs
```

**ESM 化规则（机械改动，不改逻辑）**：每个旧文件去掉 `(function (ER) { 'use strict'; var C = ER.core; ... })(window.ER = window.ER || {});` 外壳；顶部 `var C = ER.core` → `import { C } from '../core/index.js'`；`var G = ER.geometry` → `import * as G from './geometry.js'`；末尾 `ER.x = {...}` → `export const x = {...}`；`ER.flags` 全部改为 `import { flags } from '../core/flags.js'`；`ER.ui.debug(...)`（[sample.js L46](file:///d:/Codes/elden-ring-splats/js/sample.js#L46)）改为 `build(scene, seed, count, { onProgress, onWarn })` 注入。**保留 `var` 与函数声明，不做现代化重写。**

**必须保持的跨模块单例**：`materials.normalize`（sample 与 render 共用）、`flags`（main 写、sdf/sample/render 读）、`bus`、`sdf.scenes`（main 与 ui 共用）。

---

## 4. M0 · 探针 + 旧渲染器基线（先降风险）

**产出**：`artifacts/m0/{report.md, bench-legacy.json, cover-legacy.json, sort-error.json, probe-*.png}`。

| # | 步骤 | 做法 | 结论用途 |
|---|---|---|---|
| 0.0 | 旧渲染器 pass 归因 | 目标机跑 `?bench=1&benchFrames=120&quality=3&freeze=1`（三 realm），再逐项加 `dof=0` / `bloom=0` / `aa=0` / `grain=0` / `vignette=0` / `gain=1.0` / `cb=1.0` | 得到 splat vs 后期分摊、对 fill 的敏感度；作为所有比较的 1.0× |
| 0.1 | 覆盖率基线 | 旧渲染器跑 `?view=cover`，三 realm × {50k,150k,300k}，主口径（1600×900/maxPx42/gain1.6/cb1.5） | 写 `baselines/cover-legacy.json` |
| 0.2 | 探针页跑通 | 临时页 `dev/probe.html`：真实 150k cloud → 原版 `GaussianSplat`（three 0.187.0）；验证 WebGPU 与 `forceWebGL` 都能画 | go/no-go ① |
| 0.3 | WebGL 后端读缓冲 | 确认 storage buffer 走 PBO 后 vertex 阶段 `texelFetch` 正常；`renderer.getArrayBufferAsync(order)` 可读回 | go/no-go ② |
| 0.4 | alpha 累积 | pass 的 HalfFloat alpha 能累积覆盖率（`viewMode=cover` 等价） | 覆盖率门禁可行性 |
| 0.5 | MRT + 混合 | 双附件 MRT（`SRC_ALPHA, ONE_MINUS_SRC_ALPHA`）与加性（`ONE, ONE`）各做一次读回对比，WebGPU / forceWebGL 各一次 | M3 G-buffer 方案定稿 |
| 0.6 | 3D 纹理 | `Storage3DTexture` 在 WebGPU 可写可采样；记录 WebGL 后端替代方案（2D 图集 / storage buffer 手动三线性） | M2 密度场可行性 |
| 0.7 | **覆盖率对齐探针** | 给原版 `GaussianSplat` 打补丁：σ 映射 0.339 + `areaPreserve` + 窗口核（c=2.5），在 hero 镜头跑 `coverStats`，与 0.1 对比；扫 `covMode` / c / `KERNEL_2D_SIZE`（0.1–0.3） | **F1 最小验证，必须在 M1 前有结论** |
| 0.8 | 排序误差 | 统计相邻 splat 深度逆序率与最大逆序距离，对比 ① fork 默认（boundingSphere 线性）② `scene.bounds` 拟合 ③ 旧两段式 | 决定是否保留两段式（`sort.js`） |
| 0.9 | 资源限制 | 记录 `device.limits.maxStorageBuffersPerShaderStage`、WebGL 后端 vertex texture 单元数；确认 5 个 buffer（center/normal/color/extra/order）可行 | 决定 buffer 拆分 |
| 0.10 | TAAU 成本 | `TAAUNode` @0.67 倍率在 UHD 上的画质/帧时间对比（对比旧 Q2→Q3） | 决定动态分辨率是否走 TAAU |
| 0.11 | 材质属性确认 | 读 `node_modules/three/examples/jsm/objects/GaussianSplat.js` 全文，确认 `blending` / `transparent` / `depthWrite` / `forceSinglePass` | 决定 OIT 实验（M4）与 G-buffer 变体写法 |

**go/no-go（量化）**：① 目标机 WebGPU 在 0.7 同参数下 throughput ≤ 旧 ×1.15 且覆盖率进 §2 门禁；② WebGL 回退可画（0.3/0.5 通过）；③ 0.7 在可接受调参范围内能进 §2 门禁。任一不满足 → 暂停，回到"保持 WebGL2 + 局部升级"评估（**【假设】** 11）。

---

## 5. M1 · 等价移植 + 档位 + 回退

### M1.1 脚手架
- `package.json`：`dependencies: { three: "0.187.0" }`，`devDependencies: { vite, @vitejs/plugin-basic-ssl, playwright }`；删 `express`；scripts：`dev`(vite)、`build`(vite build)、`preview`、`start`(`vite preview --host 0.0.0.0 --port ${PORT:-3000}`)、`test`(`node --test tests/*.test.mjs`)、`test:slow`、`test:all`、`lint`、`visual`、`cover`、`bake-compare`。
- `index.html` 精简为 canvas + 加载骨架 + `<script type="module" src="/src/main.js">`；CSS 全部移到 `src/ui/styles.css`（**加载骨架的关键样式内联保留**，避免 1 MB+ bundle 白屏）。
- `vite.config.js`：`build.target: 'es2022'`；`manualChunks` 拆 `three`、`three-addons`、`app`；`optimizeDeps.include: ['three/webgpu','three/tsl']`；`--https` 时启用 basic-ssl。

### M1.2 纯模块 ESM 化（hash 不变）
- 按 §3 规则转换 `core/*`、`art/*`、`gen/{sample,bakeCPU,bakeTerms,anim,pack}.js`、`camera/camera.js`、`ui/layout.js`。
- `src/core/schedule.js`：`nextFrameDelay`（从 core.js 移出）+ `frameDelayInputs(a,c,r)`（从 [main.js L671-680](file:///d:/Codes/elden-ring-splats/js/main.js#L671-L680) 移出，纯函数）。
- `src/index.js` barrel：只导出 `C`、`flags`、`bus`、`geometry`、`materials`、`scenes`、`sample`、`camera`、`layout`；**不含** render/ui/main。
- `tests/_engine.mjs` 改为 `await import('../src/index.js')`。
- **验收**：全部纯逻辑测试通过；`node scripts/baseline.mjs` 生成的 `hash.json` 与仓库一致（ESM 化无副作用的硬证据）。

### M1.3 fork + 覆盖率对齐（M1 的第一道闸）
- vendor `GaussianSplat.js`（删 SH 分支与 `updateSphericalHarmonics`）、`CountingSort.js` 到 `src/render/splat/`，文件头写来源版本与 commit。
- `splatBuffers.js`：5 个 `StorageBufferAttribute`（`center`=pos+rad、`normal`=nor+ani、`color`=col+alp（**不 clamp**）、`extra`=pha/ao/ori/matId、`order`）；WebGL 后端 `setPBO(true)`。
- `covariance.js`：`Σ = r_eff²·[I − (1−t²)·NNᵀ]`，`t = lerp(1, tMin, ori·orient)`，`tMin` 由 `oriFloor` 决定，`ori=0` → 球形；`covMode`：`areaPreserve`（默认，2D 协方差行列式归一化到正对视角值 + 上限 clamp）/ `physical`；σ 映射 `σ_world = 0.339 · rad_eff`，`rad_eff = rad · splatScale · density · (solid ? solidGain : 1)`。
- `kernel.js`：`k(r) = (exp(−r²/2) − exp(−c²/2)) / (1 − exp(−c²/2))`，`c` 默认 2.5（可调 2.4–3.0）；quad 半边长 = `c·σ`（面积较旧 ±2.95σ 缩到 ≈72%）；`maxPx` 钳制 + `areaK` 能量补偿；最小 σ 的 `KERNEL_2D_SIZE` 按 M0.7 结论取 0.1–0.3。
- **验收**：§2 覆盖率主门禁通过（不过不往下做）。

### M1.4 着色 + 天空 + 最小后期
- `splatNodes.js`：把 [VS_SPLAT](file:///d:/Codes/elden-ring-splats/js/render.js#L15-L183) 逐段搬进 TSL：5 种动画模式（读 `anim.js` 常量表）、材质表 `uniformArray(params, flagsF)`、`solid` 半径增益 + 背面 `smoothstep(−0.18, 0.08, facing)`、`doubleSided` 翻转、解析高度雾、rim + GGX、假焦段 DOF（CoC）、viewMode 0–4、`splatView` 硬边核。
- `sort.js`：`setBinNode` 用 `scene.bounds` 球拟合深度范围（按 M0.8 决定是否保留两段式）；动画感知 bin（`animCPU` 无分配版）；覆盖 `_sortCPU`。
- `sky/skyNode.js`：**世界空间**天空（ray dir → 球面），`sky.sunDir`（缺省 `light`）与 `moon.dir` 投影出太阳盘/月亮/光晕；云层按方向做 fbm；**不再做屏幕空间版本**。
- `post/composite.js`：天空合成 + `coverBoost` + 8-tap bloom + exposure/ACES/gamma/grade + shafts（沿用现状强度，Limgrave 关）。
- `post/final.js`：4-tap 边缘 AA + grain + vignette（像素画量化在 M1c 之后补）。
- `post/accum.js`：静态 16 帧 Halton 累积 + `accumReset`。
- `post/pipeline.js`：`RenderPipeline` + `pass(scene,camera)`；`PassNode.setResolutionScale` 供动态分辨率。
- **验收**：三 realm × hero/wide/detail 与旧渲染器同参数截图 L1+SSIM；覆盖率门禁持续通过。

### M1.5 门面层
`src/render/renderer.js` 暴露 main.js 需要的全部 API（§3 列表），使 `main.js` 只改 import 与少量 async（`coverStats`/`bench`/`selftest` 改 async 读回）。`R.diagnose()` 改为 `renderer.info` + backend 摘要。`contextlost/contextrestored` 由 three 的 `renderer.onDeviceLost` / 后端事件转成 bus 事件。

### M1.6 档位 + 自动选档（M1b）
见 §7。**验收**：目标集显机三档达标；各档覆盖率达标。

### M1.7 动态分辨率
`PassNode.setResolutionScale` + `TAAUNode`（M0.10 通过时）或 `FSR1Node` 上采样；控制器：目标 16.7 ms（档 0/1 目标 33 ms），每 0.5 s 调 `renderScale` ±0.05，范围 [0.5,1.0]，量化步长 0.05；变化时重置覆盖率累积与 TAAU 历史。

### M1.8 WebGL2 回退
`forceWebGL` + CPU 排序（`_sortCPU` + 动画感知 bin，150k 约 3–6 ms；档 0/1 用静态键）+ CPU 烘焙 + 档位封顶 2；`?backend=webgl|webgpu` 强制切换。**验收**：`?backend=webgl` 全功能可用，覆盖率满足档位门禁。

### M1.9 UI 重设计
见 §8（独立里程碑，放在 M1b 之后、M2 之前）。

### M1 欠账（M3 之前补齐）
像素画路径（`pa/px/dith` + 16 色 Bayer）、调试视图 0–3 + `splatView`、静态累积完整语义、selftest 重写、假焦段 DOF 的档位联动。

### M1 删除
SH 全链路、`R.glCounts` 精确资源计数、`hdr=0` 手工 FBO。**不删**：`?surf=smooth`（降级为 M3 G-buffer 基础）、`classifyPoint`（M3 接入）、两段式桶映射（等 M0.8）。

---

## 6. M2 · AO/阴影烘焙上 GPU（CPU/GPU 并行）

**目标**：太阳可动 + 烘焙与运行时共用同一套数据。**不以 CPU 烘焙耗时为指标**（AO 是 CPU 大头，但风化依赖 AO，需 M2b 才真正减负；gen 时间由 M2c 承担）。

### M2.1 拆分烘焙（纯重构，hash 不变）
- `bakeCPU.js` 承接 `B.push` 的光照段；`sample.js` 保留几何/材质/风化量。
- **RNG 顺序**：`jit`（[L144](file:///d:/Codes/elden-ring-splats/js/sample.js#L144)）必须在 `rJit/aJit/pha`（[L207-212](file:///d:/Codes/elden-ring-splats/js/sample.js#L207-L212)）之前抽取 → 拆分段里先抽 `jit` 存入 `mult`。
- cloud 新增：`alb: vec4 (c0.rgb, mult)`、`wx: vec4 (mossAmt, dustAmt, postMul, glowG)`；`bake=both` 时另存 `aoCPU/shCPU`。
- **GPU 合成必须对齐 CPU 运算顺序**：
  ```
  lr = lc·kd + ac·ka
  lr = lerp(lr, c0·(2.45,1.68,1.06)+(0.12,0.08,0.04), g)   # glow 先改光照项
  col = c0 · lr · mult                                      # mult = jit·tv·strata·bark
  col = lerp(col, mossColor, mossAmt)                       # 苔：光照之后
  col = lerp(col, dustColor, dustAmt)                       # 尘：光照之后
  col *= postMul                                            # wear 提亮 · erosion 变暗 · wetness 变暗
  ```
- 公式常量放 `gen/bakeTerms.js`，JS 与 TSL 各一份实现读同一张表。
- **验收**：`tests/bake.test.mjs` 断言拆分前后 `col` 逐点一致、`hash.json` 不变。

### M2.2 GPU 烘焙三块
1. **3D 密度场**（`gen/field.js`）：compute 把 splat（`α·π(σ·cutoff)²` 面积权重）散射进体素网格（Erdtree 0.25 单位 → 128×109×128）；WebGPU 无浮点原子 → `u32` 定点 `atomicAdd` 到 storage buffer，再 compute 转 `Storage3DTexture`（三线性）；全局增益 `g` 用 `?bake=both` 对 CPU 结果拟合。参考（不 vendor）`examples/jsm/lighting/vxgi/VXGIVolume.js`（稠密体素 + mip 链 + `atomicOr`/`countOneBits`）。
2. **AO**：每 splat 沿法线半球 5–8 个锥形抽头，**只用 ≥0.5 单位的距离**（体素 0.25 解析不了 CPU 的 0.02–0.24 抽头）；细接触 AO 交给 M3 GTAO。
3. **3D 太阳透射率体 + 阴影**：沿光方向行进密度场得 `T(p)=exp(−τ_sun(p))` 的 3D 纹理（太阳移动时重算）；烘焙时每 splat 1 tap（或复用 `SUN_T` 7 步）。**M3 运行时阴影与体积雾直接采样这张体**。
4. **compute 合成光照**：按 M2.1 公式写进 `color` buffer。

### M2.3 三个子里程碑
- **M2a**：M2.1 + M2.2(1,3,4)（光照 + 阴影上 GPU，风化量仍 CPU）。验收：`?bake=gpu` 太阳可拖动、阴影随之变化；与 CPU 差异在门禁内；覆盖率门禁继续通过。
- **M2b**：风化上 GPU。只移植 `noise2`（hash + smoothstep 双线性）+ 3 处调用（`lowNoise/highNoise/eroNoise`，种子与坐标原样）；AO 来自 GPU，CPU 不再需要 macro AO。CPU 路径保留为参考与回退。
- **M2c**：Worker 池并行生成（`gen/worker.js` + `gen/pool.js`）。每个 worker `import` 同一批 ESM、自行 `createBuilder(scene,seed,target)`（含 `scene.prepare`）、按 emitter 分配、返回 TypedArray（transfer）、主线程**按 emitter 顺序拼接**；末尾安全 pad 与 `hash/radHash` 在主线程做。验收：`hash.json` 与单线程一致。

### M2.4 双路径与对比
- `?bake=cpu|gpu|both`：默认 `gpu`（WebGPU）/ `cpu`（WebGL2 回退或无 `Storage3DTexture`）。
- `both`：两路都算，输出差异调试视图（AO 差 / 阴影差 / 合成色差）+ 数值面板（平均绝对差、95 分位、直方图），写 `baselines/bake-compare.json`。
- **过渡期默认**：M3 GTAO 就绪前 hero 地标接触 AO 偏弱 → `?bake` 默认 `cpu`，GTAO 落地后切 `gpu`。

### M2.5 不移植 macro SDF 到 TSL
三个 realm 的 `macro` 依赖 `ground(x,z)` → `fbm2/ridged2/snoise2`；移植 = 重写噪声库 + 三套解析场，且与美术漂移。改用 **splat 派生场**（realm 无关）。M2b 只移植 `noise2`，不涉及 SDF。

---

## 7. 画质档位（集显优先）

| 档 | 内部分辨率 | splat 上限 | maxPx | 排序 | 烘焙 | Bloom | G-buffer / GTAO | 阴影 | 体积雾 | AA / 上采样 |
|---|---|---|---|---|---|---|---|---|---|---|
| 0 Ember（软件 / 无 WebGPU） | 640×360 | 60k | 20 | CPU 8 Hz | CPU | 关 | 关 | 一次性 | 关 | FXAA |
| 1 Kindled（低端核显） | 960×540 | 100k | 26 | CPU 10 Hz | CPU | 8-tap | 关 | 一次性 | 关 | FXAA |
| 2 Golden（主流核显）**【决策】** | 1280×720（`renderScale` 0.5–1.0） | 150k | 34 | GPU 15 Hz | GPU | 8-tap | **开**：半分辨率 + 4 样本 | 3D 透射率体（体素 0.33） | 关 | TAAU 0.67–1.0 |
| 3 Erdtree（独显 / Apple M） | 1600×900 | 220k | 42 | GPU 20 Hz | GPU | mip-chain | 开，半分辨率 / 12 样本 | 3D 透射率体（0.25） | 1/2 分辨率 20 步 | TRAA |
| 4 Ascended（M3+） | 2560×1440 | 300k | 64 | GPU 30 Hz | GPU | mip-chain | 开，1.0× / 16 样本 | 3D 透射率体（0.2） | 1/2 分辨率 32 步 | TRAA + SSGI/SSR |

**档 2 降级顺序（【决策】3）**：帧时间超预算 → ① `renderScale` 逐步降到 0.5 → ② GTAO 样本 4→2 → ③ 关闭 G-buffer → ④ 降档。任一步都要复测覆盖率。

**自动选档**：① `navigator.gpu` 缺失 / adapter null / `isFallbackAdapter` → `forceWebGL` + 档 0–1；② `adapter.info` 启发（Intel UHD/HD/Iris→1，Arc→2，Apple→2（内存 ≥8 → 3），AMD APU→2，NVIDIA/RX→3；`navigator.deviceMemory` 仅 Chromium，需容错）；③ 启动 1.5 s 基准（固定 hero、`animate=0`）：>22 ms 降一档、<8 ms 升一档；④ 运行时 `lowFor/highFor`（fps<34 持续 3 s 降、>56 持续 6 s 升，沿用 [main.js L756-782](file:///d:/Codes/elden-ring-splats/js/main.js#L756-L782) 逻辑）+ 动态分辨率；⑤ `?quality=N` 固定档位并关闭自动。

---

## 8. M1.9 · UI 重设计（frontend-design 方向）

### 8.1 设计概念：「抄本与余烬」
把界面当作一本被火光照亮的古抄本：墨黑纸面、金箔细线、羊皮纸色的字。信息层级靠"铭文"与刻度，而不是卡片与阴影。画布是绝对主角，UI 是浮在火光里的薄层。

### 8.2 字体（本地化，去 CDN）
| 角色 | 字体 | 包 | 用途 |
|---|---|---|---|
| Display / 铭文 | **Cormorant Garamond** 600/700 + 斜体 | `@fontsource/cormorant-garamond` | 标题、realm 名、epigraph、dock |
| 读数 / 等宽 | **IBM Plex Mono** 400/500 | `@fontsource/ibm-plex-mono` | 统计、hash、参数值、kbd |
| 正文 / 标签 | **Instrument Sans** 400/500/600 | `@fontsource/instrument-sans` | 面板标签、提示、说明 |

（弃用 Cinzel：过于"游戏化"；弃用 Plus Jakarta Sans：与暗金调不够贴合。全部自托管，`font-display: swap`，预加载 display 字体。）

### 8.3 色彩与主题
- token 化（CSS 变量），`body[data-realm]` 切换主题：Erdtree 金 `#e7c684`、Limgrave 青灰 `#9bc0d1`、Caelid 猩红 `#c2603f`；底色 `#09070d` 起步，per-realm 微调径向渐变。
- 强调色只用于焦点：当前选中、进度条、刻度线、hash。禁用色只用于错误态。
- 文字对比度 ≥4.5:1（`--cream #f7eedc` on `--ink`；`--mute` 提到 `#b9adc6`）。

### 8.4 布局与信息架构（重新设计）
- **取消常驻右侧面板**。默认只留四件：左上标题块（realm 名 + epigraph + 金线）、底部 dock（realm / shot）、左下操作提示（首次交互后淡出）、右上角徽记按钮。
- **铭文抽屉**（点徽记或按 `H`）：一级 = Seed、Runes（splat 数）、Rune Size、画质档位；二级"深入" = 像素画 / 抖动 / Splat View / 调试视图 / 烘焙来源（cpu/gpu/both）/ 太阳角度（M2 后）/ 覆盖率与 bench 读数。
- **镜头预设可视化**：dock 的 shot 按钮带极简线框图标（hero / wide / detail），当前镜头用金线滑动指示。
- **统计**：FPS 火花线保留但重绘为刻度条；`SPLATS/RES/SORT/GEN` 用等宽数字；hash 放标题块右下。
- **响应式**：≥1100 抽屉 320px；760–1100 抽屉 280px；<760 抽屉全宽、dock 压缩为短标签（沿用现有 `.long/.short` 机制）。

### 8.5 动效与氛围
- 加载序列：徽记缓慢旋转 + 进度条（保留 repeating-gradient 金条）+ epigraph 逐字显现；realm 切换时标题块交叉淡入、舞台背景色过渡 600 ms。
- 抽屉缓动 `cubic-bezier(.16,1,.3,1)` 220 ms；dock 选中态金线滑动 180 ms。
- 氛围层：极细颗粒 overlay（CSS noise，opacity 0.035）、四角金线角标（比现有更细更短）、舞台径向渐变 per-realm。
- 全部尊重 `prefers-reduced-motion`（关闭旋转/逐字/滑动）。

### 8.6 实现与验收
- 文件：`index.html`（骨架）+ `src/ui/{ui.js, layout.js, theme.js, styles.css, icons.js}`；`layout.js` 的 `computeLayout/mergeIntent/latestQueue` **保持纯函数与现有签名**（测试不动）。
- **bus 契约不变**：`realm/shot/seed/param/toggle/action/contextlost/contextrestored` 全部保留；`param` 新增 `quality`、`sunAzimuth`、`sunElevation`、`bake`；`toggle` 新增 `debugView`。
- 键盘：`1/2/3` realm、`V` shot、`H` 抽屉、`R` reset、`Space` pause、`Q` 循环档位（新增）、`B` 烘焙来源（新增）。
- 验收：① 三档视口（1440×900 / 1024×768 / 390×844）截图 + 与 M1.4 画布截图不冲突；② 交互脚本（Playwright）覆盖所有 bus 事件；③ `tests/ui-layout.test.mjs` 继续通过；④ 无 CDN 请求（`page.on('request')` 断言无外部字体）；⑤ 对比度与 focus-visible 抽查；⑥ selftest 的 DOM 断言（panel inert、dock 按钮数、title 跟随 realm、canvas 覆盖舞台）按新 DOM 更新。

---

## 9. M3–M6

### M3 · 延迟管线
- **G-buffer（独立 pass）**：只画 surface 类（`classifyPoint===1`）、加性累积（`ONE, ONE`，顺序无关→免排序）、半分辨率；附件 RGBA16F `(Σα·n_view, Σα)` + RG16F `(Σα·depth_persp, Σα)`；resolve 出 `normalNode`(view-space) / `depthNode`(透视深度) → `GTAONode(depthNode, normalNode, camera)`（`resolutionScale 0.5`）。**注意**：`GTAONode` r186+ 已弃用 `distanceExponent`/`distanceFallOff`（改 quadratic ray stepping），改 `samples` 会触发重编译 → 档位切换走 `compileAsync`。beauty 仍单附件。
- **三类绘制（按 overdraw 实测决定）**：far(pass 0) 先画 → surface 写深度 → volume 深度测试并保持自身排序。
- **运行时阴影**：采样 M2 的 3D 太阳透射率体（per-splat）；太阳可动。
- **体积雾**：半分辨率 8–32 步 raymarch（高度雾密度 × 透射率体）+ 双边上采样，天空合成前叠加。three 的 `GodraysNode` 依赖 three 阴影贴图，**不适用**。
- **mip-chain bloom**：`BloomNode` 替换 8-tap。
- **补齐 M1 欠账**：像素画路径、调试视图、静态累积、selftest 重写。

### M4 · 时域抗锯齿 + 景深 + SSGI/SSR + GPU 粒子
- `renderScale<1` 用 `TAAUNode`，`=1` 用 `TRAANode`；MSAA 关、`setViewOffset` 抖动；**velocity 自建**（静态 splat 用上一帧 viewProj 重投影；动画 splat 用上一帧时间重算位置，读 `anim.js` 常量表）。风险：半透明/雨丝鬼影 → 低覆盖率区降历史权重；用 Limgrave 雨景 A/B。
- 保底：保留旧"静态 16 帧 Halton 累积"，运动中用 `SMAANode`/FXAA。
- DOF：保留 per-splat 顶点 DOF（对半透明体积正确）；`DepthOfFieldNode` 只作用于 surface。
- SSGI/SSR：按覆盖率在 splat beauty 与 G-buffer 着色之间混合。
- GPU 粒子：compute 写 storage buffer（雨/余烬/尘），不进 CPU cloud。
- 可选实验：`OITPassNode`（加权混合 OIT）接管 volume 类以降低排序频率——**前提**（M0.11 确认）：只有 `NormalBlending` 且无 transmission 的透明材质才进 OIT，且 OIT 物体不写自定义 MRT 输出。

### M5 · 内容/美术升级（暗调 + 强对比）
叶簇树冠（新 emitter + 风动画 mode 6）、风吹草地（mode 7 + gust 噪声）、shader 侧砖缝/风化（world-pos varying + triplanar 细节，拿到 sub-splat 细节）、分层视差山脊 + 云海、水面（平面 emitter + 动画法线 + SSR）、动态布料（顶点波）。**每个新 emitter 必须过 §2 覆盖率门禁**（叶簇、草地最易产生点状色块）。

### M6 · GPU 生成 / 排序上限（降级）
先看 M2c Worker 并行后 gen 是否达标；达标则 GPU 生成不做。若仍需：compute 化 emitter（先移植 heightfield 单个 emitter 做统计对比，CPU 生成保留为参考）。排序上限：binCount 4096→16384、分块 LOD 排序（依据 M0.8）。

---

## 10. 验证策略

### 10.1 保留（纯逻辑，直接 import ESM）
`splatlands` / `geometry` / `materials` / `sampling` / `camera-shots` / `phase1` / `phase2` / `phase4`（`classifyPoint`，M3 接入后有消费者）/ `ui-layout`（改 import `src/ui/layout.js`）/ `tests/slow/*`。

### 10.2 替换 / 新增
| 文件 | 内容 |
|---|---|
| `tests/anim.test.mjs` | 断言 `anim.js` 常量表驱动的 JS 镜像复现 VS 五模式（替换 phase5 该项） |
| `tests/sort.test.mjs` | `animCPU` + bin 映射的单调性与全排列（替换 phase5 该项） |
| `tests/schedule.test.mjs` | `nextFrameDelay` + "paused auto-orbit busy-spin" 回归（对 `src/core/schedule.js`） |
| `tests/tiers.test.mjs` | 档位表单调性 + `setQuality` 不覆盖用户开关（替换 phase6 源码正则） |
| `tests/bake.test.mjs` | 拆段后 `alb/wx/aoCPU/shCPU/col` 不变量：`col` 与 §6 M2.1 公式一致、拆分前后 RNG 序列一致 |
| `tests/pack.test.mjs` | `packCloud` 长度/有限性/`rad` 一致性 |
| `tests/kernel.test.mjs` | σ 映射常量 0.339、核窗口在 `r=c` 处为 0 且单调、quad 半边长 = `c·σ` |
| `tests/covariance.test.mjs` | `areaPreserve` 掠射角面积比 ≥ 阈值、`ori=0` 为球形、`oriFloor` 生效 |
| `tests/worker.test.mjs` | Worker 池结果与单线程 `hash` 一致 |
| `tests/visual/capture.mjs` | Playwright + Chromium `--enable-unsafe-webgpu`；固定参数截图；L1+SSIM + ROI 亮度 + 16 色直方图 → `baselines/visual/` |
| `tests/visual/cover.mjs` | 三 realm × {50k,150k,300k} × 主口径 + 各档位 → 对照 `cover-legacy.json` 与 §2 |
| `tests/visual/bake-compare.mjs` | `?bake=both` → AO/阴影/合成色平均绝对差与 95 分位 → `baselines/bake-compare.json` |
| `tests/visual/ui.mjs` | 三档视口截图 + bus 交互脚本 + 无外部请求断言 |

### 10.3 selftest / bench 重写
- **selftest**：`progSplat/progComposite/progFinal` → `renderer.backend.isWebGLBackend` + `renderer.info.memory` + pass 目标存在性；`glCounts` 精确计数 → `renderer.info.memory` 快照；排序单调性 → `await renderer.getArrayBufferAsync(orderAttribute)` 读回后断言；`coverBoost` uniform 回读 → 改为覆盖率数值断言；DOM 断言按 §8.6 更新。仍写 `document.title = 'SELFTEST pass/total'`。
- **bench**：throughput = N 帧 + `device.queue.onSubmittedWorkDone()`；latency = 单帧 + 1 像素异步读回；保留 `window.__bench` 键（`hdr` → `backend`）；更新 `baselines/bench.json`。

### 10.4 命令
```
npm run dev            # 本地开发（--https 可选）
npm run build && npm start   # 构建 + 预览（$PORT）
npm test               # 纯逻辑
npm run test:slow      # 150k hash + 75k budget
npm run cover          # 覆盖率门禁
npm run visual         # 视觉回归
npm run bake-compare   # GPU/CPU 烘焙差异
?selftest=1            # 浏览器内一致性检查
?bench=1&benchFrames=240&quality=3&freeze=1
?backend=webgl         # 强制 WebGL2 回退
```

---

## 11. 风险与缓解

1. **覆盖率 / 点状色块回归**（协方差、核、σ 三者联动）→ §2 硬门禁 + M0.7 探针 + `covMode` 可切 + 档位单独复测。
2. **集显上的 WebGPURenderer**（Dawn/Chrome 在 Intel iGPU 通常可用；WebGL 后端 vertex 阶段 PBO `texelFetch`、无 compute）→ M0 实测两条路 + 自动回退 + `?backend=` + 回退档位封顶 2。
3. **档 2 默认开 G-buffer 的预算**（【决策】3）→ 降级顺序：`renderScale` → GTAO 样本 → 关 G-buffer → 降档；每步复测覆盖率。
4. **GPU 烘焙与 CPU 烘焙观感不一致**（体素分辨率有限、细接触 AO 缺失）→ 双路径 + 差异视图 + 数值门禁；过渡期默认 CPU；细接触 AO 交给 M3 GTAO。
5. **`Storage3DTexture` 仅 WebGPU** → WebGL2 回退直接用 CPU 烘焙（三类体素数据都有 CPU 回退）。
6. **G-buffer 加性 pass 假设** → M0.5 双附件（含加性）读回实测；GTAO 输入编码（透视深度 + view-space 法线）在 M3 入口先做单元验证。
7. **GPU 计数排序桶内顺序不确定**（`atomicAdd` 散射）→ 静止画面细微闪烁；`scene.bounds` 拟合范围、binCount 提到 8192/16384、静态累积、freeze/bench 走确定性 CPU 排序。
8. **TSL 调试困难 + 包体积 + API 抖动** → `renderer.compileAsync` 预编译、`renderer.debug.getShaderAsync()` 导出生成码、`dev/nodes.html` 单节点试验台、所有 `Fn().setName()`、`?only=sky` 单 pass 开关；`manualChunks` + 重型 addon 按档位动态 import；锁版本 + vendor fork + 视觉/覆盖率门禁作为升级准入。
9. **UI 大改与渲染迁移并行** → UI 改动只依赖 bus 契约与 `layout.js` 纯函数；M1.9 单独验收，不与 M1.3–M1.8 混在同一 PR。

---

## 12. 假设与未决

**假设（可推翻）**：three 0.187.0；删 express；`vite preview` 作为 `start`；dev 提供 https；首版 Chromium/Edge 优先；`node --test`；M0 no-go 时回到 WebGL2 局部升级。

**未决（M0/M1 期间确认）**：
1. GPU 烘焙 AO/阴影差异阈值（M0/M2a 后定）。
2. 体素分辨率（0.25 vs 0.33）与各 realm bounds 的关系，是否按 realm 分别设置。
3. `TAAUNode` 在 0.67 倍率下对雨丝/远山的质量，决定动态分辨率是否默认走 TAAU。
4. `OITPassNode` 对 volume 类是否可接受（依赖 M0.11 的材质 blending 结论）。
5. 3D 太阳透射率体只覆盖 `scene.bounds`（radius 14.5–16），FAR 山脊（54–110）在范围外 → bounds 外体积雾无阴影；`?bake=both` 差异视图需注明 FAR 类不参与（`noAO`）。
6. M2b 之后 CPU 路径是否仍需保留 macro AO（作为 `?bake=cpu` 参考）——建议保留。
