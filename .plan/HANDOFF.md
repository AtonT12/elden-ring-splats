# SPLATLANDS 迁移交接（three.js WebGPU/TSL）

## 一句话现状
M1 **全部完成并绿灯**（M1.1–M1.9）+ M2 **契约完成并绿灯** + **M3 全部完成并绿灯**（M3.1 G-buffer/GTAO、M3.2 太阳透射率体、M3.3 体积雾、M3.4 mip-chain bloom、M3.5 像素画/调试视图、三类绘制按实测不做）：`npm test` 119/119、`lint` 105/105；`gtao.mjs` 40/40、`fog.mjs` 16/16、`overdraw.mjs` 8/8、`pixelart.mjs` 7/7、`capture.mjs` 9/9 + PIN-OK 9/9 + finalMean 9/9、`npm run build` 绿。**M3 过程中查出并修掉一个 M3.1 的真实缺陷**（depth resolve 读错权重通道，天空被解析成深度 0 —— 见下）。

计划全文：[`.plan/documents/splatlands-three-webgpu-migration-v4.md`](documents/splatlands-three-webgpu-migration-v4.md)（决策完备版）。
M1 收尾实施计划 + 账本：`.superpowers/sdd/plans/2026-12-09-m1-closeout-plan.md`，执行记录在同名 workspace `progress.md`。
设计文档已搬出 repo：`.superpowers/sdd/specs/`（gitignored，不污染仓库；git 历史里还留着）。
实施计划 + 账本：M1.4/M1.5（`2026-12-08-m1-4-m1-5-plan`）、M1.6（`2026-12-09-m1-6-tiers-plan`）、M1 收尾（`2026-12-09-m1-closeout-plan`，workspace 已删、记录进 git）、M2.1（`2026-12-09-m2-1-bake-split-plan`，workspace 已删）、M2 主体（`2026-12-10-m2-gpu-bake-plan`，workspace 已删）、M2 合成补齐（`2026-12-08-m2-gpu-synthesis-completion-plan`，workspace `.superpowers/sdd/2026-12-08-m2-gpu-synthesis-completion-plan/` 保留到终审后删）；执行记录在同名 workspace `progress.md`（已删的以 git log 为准）。
M0 结果：`.plan/m0-report.md`。

## 已完成（已验证）

| 项 | 验证方式 |
|---|---|
| **M1.1 脚手架**：`three@0.187.0`、vite 7.3.8、playwright 1.65.2、`@vitejs/plugin-basic-ssl`；删 express/`server.js`；`vite.config.js`（`manualChunks` three/three-addons）、`scripts/start.mjs`、`scripts/lint.mjs`；`index.html` 改 module 入口；旧入口保留为 `dev/legacy.html` | `npm run build` 绿（~650ms）；headless 加载 `dev/legacy.html` 出图 |
| **M1.2 纯模块 ESM 化**：`src/core/*`（含 `schedule.js`）、`src/art/*`、`src/gen/sample.js`、`src/camera/camera.js`、`src/ui/layout.js`、`src/index.js` barrel；`tests/_engine.mjs` 改异步；`phase5` 重写；新增 `tests/schedule.test.mjs`；删除 `phase6`（由 M1.6 的 `tiers.test.mjs` 取代） | `npm test` **58/58**；`npm run test:slow` **3/3** → 150k 三 realm `hash`/`radHash` 与 `baselines/hash.json` 完全一致 |
| **M0.1 旧渲染器覆盖率基线**（本机，1600×900 / q3 / ROI） | `baselines/cover-legacy.json`（erdtree hole 3.19%/thin 38.8%、limgrave 4.66%/18.8%、caelid 3.26%/18.2%）；旧渲染器 headless selftest **24/24** |
| **M0.2–0.11 探针** | 见 `.plan/m0-report.md`（含 MRT 失败、Storage3DTexture 可用、资源上限、材质混合属性、排序误差） |
| **M1.3**：`src/gen/{anim.js,animNode.js}`、`src/render/splat/{splatBuffers,covariance,kernel,splatUniforms,splatNodes,splatMaterial,sort}.js`；D1 桶映射修（view 矩阵）；`uMatA` 改 float 数组（SwiftShader 读 vec4 uniformArray 全零） | `npm test` 65/65；5k `binInversions` 2505→0、`missing` 0 |
| **D2 已结案**：不是渲染器 bug，是探针 ROI 的 Y 镜像 + 截断尾巴——`cover.mjs` 读回按 top-first 翻转 ROI 后通过；`CUTOFF_DEFAULT` 2.5→2.95（截断尾部占 hole 的 13%）；legacy-footprint A/B 做成编译期 flag，默认关闭 | `cover.mjs` exit 0；legacy-footprint 5 位小数一致 |
| **M1.4 天空+后期链**：`src/render/sky/{skyParams,skyNode}.js`（世界空间天空）、`post/{composite,final,accum,pipeline}.js`（显式 RT，无 `RenderPipeline` 类） + `dev/pipe.*` + `tests/visual/capture.mjs`（PNG 解码 + thresholds） | 9-shot 矩阵 9/9 PASS + 9/9 PIN-OK（canvas-vs-RT ≤0.0007）；阈值固化到 `baselines/visual/thresholds.json` |
| **M1.5 门面+应用**：`src/render/renderer.js`（legacy `R.*` 面：`compileAsync`+≥2 帧 warmup、`coverRead/benchFrame/orderRead`、`R.gl` 恒 null、`R.pipe` 仅 dev 用）→ `src/ui/ui.js`（`js/ui.js` 机械 ESM）+ `src/ui/styles.css` + `index.html` 抽样式 → `src/main.js`（`js/main.js` 全量移植，全 async 化 bench/cover/selftest 重写）+ `dev/app.html` | `tests/visual/smoke-facade.mjs` + `smoke-app.mjs`（BOOT/COVER/BENCH-OK）；`app-cover.mjs` + `gate.mjs`；`npm run build` 绿 |
| **终审 fix-pass（M1.4/M1.5，reviewer 结论 With fixes）**：C1 composite 13 个采样点统一 ×`uAccumScale`（之前读 16 帧 sum，bloom 16x 热、稠密区饱和）；V-flip（三处 post 采样 V 翻转，bit-exact 0.9965 镜像实锤）；`autoClear=false`（手动清屏，累积不被 wipe）；clear alpha pin 透明 + pipeline 创建即 reset（three 默认 clear alpha=1 会把天空染成不透明黑）；`R.resize` 走 `renderer.setSize`（陈旧 canvas depth 黑屏）；sorter/几何/材质重建时 dispose（vendor `CountingSort.js` 加 dispose）；loop try/catch + apply 报错路由 + bench warmup draw | `composite-scale` RED(0.123)→GREEN(0.0008)；L1 减半（0.128→0.068）；`sorter-leak` RED(2→4)→GREEN(2→2)；`post-regress` 4/4；阈值收紧重录 + 目检 |
| **M1.6 档位系统**：`src/render/tiers.js`（纯表+reducer，零 three 可单测：TIERS q0–q3 + sortHz 8/10/15/20、`clampQuality/sortHzFor/autoStep/benchTier/shouldBenchmark`）；renderer 单源表 + `qualitySpec` 加 `sortHz` + `R.sort(cam,time,hz)`/`R.lastSortHz`；main 启动基准（warmup+12 次 drain 计时，跳过 ?quality/?bench/?cover/软件）+ reducer 版 autoQuality + `?sortHz` 显式优先；`app-cover --quality` 全矩阵（q2+q3 主口径，q0+q1 放宽×2 阻塞）；`window.__app.{syncCam,bus,runStartupBenchmark}` dev handle | `tests/tiers.test.mjs` 7 项 + `gate.test.mjs` 3 项（`npm test` **78/78**）；`tiers-smoke.mjs` 14/14；**终审 reviewer 结论 Yes 可合**（无 Critical/Important，11 Minor 已按建议 fast follow-up 全做：`Number.isFinite`、冻结表、artifact key、CLI 校验、tcam 改名、注释 + 4 补强 pin + gate 10x pin）；reviewer 报告见 2026-12-08 会话 |
| **M1.7 动态分辨率**：`tiers.js` 加 `RENDER_SCALE`（[0.5,1.0]±0.05）+ `scaleTargetMs`（q0/1→33.3ms，其余16.7ms）+ `scaleStep` reducer（±25% 迟滞，0.5s cooldown）；`pipeline.setScaledSize(w,h)` 取代死代码 `setResolutionScale`（修 stale-W/H bug，切换即 reset accum）；renderer `R.baseW/baseH`（档位尺寸）+ `R.w/h`（缩放后内部分辨）+ `R.setRenderScale`；main loop 每 0.5s 调一次（pause/bench/cover 跳过，固定 `?quality` 不禁用——scale 补 tier）；TAAU 明确延期 M3（SwiftShader 量不出，plain scaling 先行） | `tiers.test` scale 4 项；`tiers-smoke` 3 项（halves-rt+accumK=0/survives-resize/clamps-max，tier 保持 3）；scale=1.0 时 cover 与旧值一致 |
| **M1.8 WebGL 回退**：`R.setQuality` 在 WebGL 后端封顶 2 + boot 初始档封顶 + autoQuality 不往 2 以上升；CPU 排序路径（`computeCPU`）本来就按 `isWebGLBackend` 分支，零改动；`?backend=webgl&quality=3` 开机即 q2 | `tests/visual/backend-smoke.mjs`（`npm run backend-check`）：backend=webgl2、tier=2、cover sane、order permutation 全过 |
| **M1.9 UI 重设计**（v4 §8 抄本与余烬）：抽屉替面板（`#drawer`+`#drawer-open`，220ms `cubic-bezier(.16,1,.3,1)`，reduced-motion 全关）；token 化 + per-realm accent（erdtree 金/limgrave 青灰/caelid 猩红）；8 个 latin woff2 自托管（`src/ui/fonts/`，零 CDN 请求）；dock shot 线框图标 + 金线滑动指示（`data-active`）；一级（Seed/Runes/Rune Size/Quality seg）+ 二级（bake seg/sun sliders/debug toggle）；bus 纯 additive（`param{quality,sunAzimuth,sunElevation,bake}`、`toggle{debugView}`）；`q` 循环档位、`b` 循环 bake；`dev/app.html` 与 `index.html` 同体（+`__appBoot`）；selftest DOM 切 drawer | `tests/visual/ui.mjs`（`npm run ui-check`）：3 视口截图 + dock 跟踪 + H 开关 + bus param quality + quality-out + 零外部字体，8/8；`ui-layout` 4/4 不动；`ui-surface` 更新到 drawer 契约 |
| **M3.1 G-buffer + GTAO**（含本轮修掉的真实缺陷）：`src/render/gbuffer/gbuffer.js`（surface-only 加性 MRT 半分辨率：`output=(Σa·n_view,Σa)` / `aux=(Σa·depth_persp,Σa)` → resolve normal/depth（天空 depth=1.0）→ `GTAONode(depth,normal,camera)` `resolutionScale 0.5` → 拷贝到 `aoRT`）；`splatNodes.js` 加 `variant:'gbuffer'`（classifyPoint 镜像）；`splatUniforms` 加 `uMatPass/uMatFar`；`tiers.js` 加 `gbuf/aoSamples/aoRadius/aoScale`（q0/q1 关，q2 4 样本，q3 12 样本）；composite 用 `uAoStrength` 只压 splat 颜色；`?gbuf=0|1` 强制、`?ao=0..1` 强度；WebGL2 后端默认关（`?gbuf=1` 可强开） | `node tests/visual/gtao.mjs` **40/40**（三后端/缩放组合 × 11 项 + 端到端 5 项） |
| **M3.1 缺陷修复**：depth resolve 原来用 `s.a` 当累积权重，而 aux 输出是 `vec4(a·depth, a, 0, 0)` —— 权重在 **`.y`**。`WebGPUBackend` 把 MRT 首个之后的附件清成 `(0,0,0,1)`（`setClearColor` 只到附件 0），于是 `valid` 恒真、天空被解析成 **深度 0**、GTAO 把 ~78% 的画面当成贴在近平面上的几何（实测真实表面只占 21.7%，而旧门禁只查 range 报出 84.8%）。这正是旧 HANDOFF 里"AO 偏弱 + 剪影晕"的根因。修法：resolve 改读 `s.y`，并给 `mrtNode.setClearColor('output'/'aux', 0, 0)` + 解析 quad 改 `transparent+NoBlending`（three 对 opaque 材质强置 alpha=1，会抹掉有效位） | 修复后：depth p05=33.19 / 中位 43.82 / p95=55.71、`nearPlaneFrac=0`、`surfFrac=0.217`；独立方向断言 `ao-row-orientation` pearson **0.988**；新增 `aux-clear-weight` 不变量（resolve 有效位数 = aux 权重位数） |
| **M3.2 太阳透射率体**：`src/gen/volume.js`（纯 JS、node-safe：`volumeBounds`（scene.bounds + 2.0 pad）/ `pointsInVolume`（剔 FAR）/ `volumeDensity` / `sunTransmittance`（与 bakeGPU 同 SUN_MARCH + 同 cell-centered 三线性）/ `buildSunVolume`）+ `src/render/volume/volumeTexture.js`（`Data3DTexture` rgba16float 线性过滤，r=T、g=密度）。**体素范围用 scene.bounds 而非 cloud AABB**：实测 cloud AABB 在 res 0.5 下是 13.3M 格（≈106 MB rgba16float），而 v4 §12.5 本就把透射率体限定在 scene 包络内（FAR 在外 → 雾无阴影） | `tests/volume.test.mjs` **8/8**（均匀场 → `exp(-d·9.8)` 独立 oracle、blob 上下游阴影随太阳方向翻转、T∈(0,1] 有限）；实测 72×63×72=326k 格（erdtree），密度 ~100ms / 透射率 ~120ms（太阳变化只重算后者） |
| **M3.3 体积雾**：`src/render/volume/fog.js`（半分辨率 quad，N 步 raymarch：`L=(scatter−fog)·phase·∫Tview·σ(y)·Tsun(p)dt`，σ 是 splat 着色器同一套解析高度雾的局部密度；IGN 抖动 + 逐累积帧黄金比偏移）；`tiers.js` 加 `fog/fogSteps`（q3 = 20 步，其余关）；`splatUniforms.uFogScatterMix` 在雾开启时置 0（消掉逐 splat 的无阴影太阳色调，避免重复计数）；composite 在 debug 视图捕获之后、exposure 之前叠加 | `node tests/visual/fog.mjs` **16/16**：CPU 镜像 raymarch 与 GPU 缓冲 **pearson 0.998 / 幅度比 1.064**、`fog-strength-zero-is-off`、`cover-ignores-fog`（viewMode 4 逐带 bit-identical，覆盖率门禁不受影响） |
| **M3.4 mip-chain bloom（tier 3）**：`src/render/post/bloom.js`（accum →(naive uv × uAccumScale)→ mirrorRT → BloomNode mip 链 →(翻转 uv 拷贝)→ bloomRT）；`tiers.js` 加 `bloomMip`；`R.opts.bloomThreshold/Radius/Gain` 可覆盖 | `fog.mjs` 里 `bloom-mirror-chain` pearson > 0.8（bloomRT 必须等于翻转后的 mirrorRT）+ `bloom-orientation` |
| **三类绘制：实测后不做**：`tests/visual/overdraw.mjs` + `uDrawClass`（仅在启用时付费的 dev 过滤器）逐类实测 | **8/8**；erdtree/hero/150k：surface cover 0.214、volume meanAlpha 0.0206 → 三类绘制最多只能省 `surfaceCover × volumeMeanAlpha` = **总填充量的 1.79%**。不值得引入排序/深度写入/视觉门禁风险，按 v4"按 overdraw 实测决定"判定**不做**（`three-class-not-worth-it` 断言把它钉成可回归的事实） |
| **M3.5 M1 欠账（像素画 + 调试视图）**：`final.js` 补回 legacy 像素画路径（8×8 Bayer 有序抖动 + 16 色 realm 调色板最近色，viewMode>0 整体直通）；facade `applySky` 从 `scene.palette` 建 `R.palette`；`ui.js` 的 DEBUG VIEW 按钮改为循环（off→normals→ao→depth→cover）+ `UI.setDebugView` 与 `?view=` 同步 | `node tests/visual/pixelart.mjs` **7/7**（`?pa=1`：144 万像素 0 个离调色板、11 种颜色；关闭时 87774 种颜色） |
| **M3 复查 fix-pass**：G-buffer 深度改后端无关的 window depth（`f/(f−n)·(1+n/zv)`，WebGL 强开不再半缩）；`gbuffer.render` 的 `setMRT` 加 try/finally（异常不再把整条后处理链打成永久黑屏）；G-buffer 首次启用时在同一帧内预热（档位切换不再卡在累积中途）；composite 的 AO 改为**逐 tap** 生效（sharpen/bloom 不再绕过 AO 造出边缘光晕）；删掉无发射方的 `toggle debugView` 死分支；`capture.mjs` URL 钉住 `gbuf=1&fog=1&bloomMip=1` + 断言 backend=webgpu + **finalMean 双边钉**（L1 单边，AO/雾/bloom 被静默关掉原本会静默通过） | 见各门禁 |

## 门禁现状（本机 SwiftShader，全部绿）

| 门禁 | 口径 | 当前值 |
|---|---|---|
| `npm test` / `lint` | 零依赖 node --test | 119/119；105/105（含 volume 8、bake 17、field 6、pack 1、worker 2、sky 7、tiers/scale/gate/ui-surface） |
| `gtao.mjs`（M3.1） | dev/pipe `?gbuf=1` 150k→50k 探针 × {webgpu, scale0.6, webgl} + AO on/off 端到端 | **40/40**（含 `aux-clear-weight`、`depth-encoding`、`ao-row-orientation` pearson 0.988） |
| `fog.mjs`（M3.2/3.3/3.4） | 单页多状态：volume 维度/雾 on-off-strength0/cover 不变/mip bloom | **16/16**（CPU 镜像 pearson 0.998、幅度比 1.064、`bloom-mirror-chain`） |
| `overdraw.mjs`（三类绘制决策） | 逐类 cover/meanAlpha（erdtree hero 150k） | **8/8**；三类绘制最多省 1.79% 填充 → **不做** |
| `pixelart.mjs`（M3.5） | `?pa=1` 全帧离调色板像素数 | 7/7（0/1440000 离调色板，11 色） |
| `bake-compare.mjs`（M2.4 both 对比，掩码口径） | `?bake=both` erdtree 150k；阈值 = 实测 + pad；颜色全点、ao 仅非 noAO、sh 仅 shadow 点 | PASS（meanAbs 0.0238≤0.0338、p95 0.1061≤0.1361、ao 0.2767≤0.2967、sh 0.1766≤0.1966、excludedFAR=noAOCount=8172、shadowCount 28814、noAOAoMax=0、nonShadowShMax=0；基线 `baselines/bake-compare.json` 2026-12-08 重录） |
| `cover.mjs`（probe 直渲） | 150k 主口径 vs `cover-legacy.json` | 3/3 PASS（erdtree hole 0.0313/thin 0.390/mean 0.749；limgrave 0.0502/0.192/0.868；caelid 0.0362/0.182/0.869） |
| `capture.mjs`（pipe 新 vs legacy 截图） | L1 ≤ 记录+0.01，finalMean 双边 ≤0.01，PIN-OK ≤0.02，backend=webgpu | 9/9 PASS + 9/9 finalMean + 9/9 PIN-OK（erdtree ~0.068-0.080，limgrave ~0.081-0.102，caelid ~0.037-0.039；canvas-vs-RT ≤0.0007）；M3 收口后已 `--record` 重录并目检 |
| `app-cover`（真 app `?cover=1`） | 3 realm × 150k × q0–q3（q2+q3 主口径，q0+q1 放宽×2）+ webgl smoke；`--bake gpu` 全量 | CPU 12/12 PASS + GPU 路径 12/12 PASS + webgl smoke PASS；gpu 覆盖率与 cpu 小数点后 4 位一致（alpha 不受 col 影响）；与 probe 路径小数点后 4 位一致 |
| `npm run build` | vite，manualChunks | 绿（~650ms） |
| `post-regress` / `composite-scale` / `sorter-leak` / `tiers-smoke` (17) / `backend-smoke` (7) / `ui-check` (10) / `bake-smoke` (8) / `smoke-app` | 定向回归 | 全 PASS |

## 已知问题 / Deferred（非阻塞，注明归属）

- ~~**M1 欠账**~~（M3.5 已补齐）。
- ~~**M3.1 AO 效果偏弱且带剪影晕**~~（**已解决**：根因是 depth resolve 读错权重通道把天空解析成深度 0；修完后 AO 作用在真实表面上，surface mean 0.967 / min 0.16。G-buffer 仍只含 surface 类（hero 镜头约 22% 画面），所以 AO 的可见范围依旧受限于地面/岩石 —— 这是设计而非缺陷）。
- ~~**GTAO 天空晕**~~（同因；修完后天空 `aoSkyClear` 99.6%）。
- **WebGL2 后端默认关 G-buffer**（无 compute + CPU 排序的保守策略，`?gbuf=1` 可强开）；tier-2 cap 政策不变。WebGL 强开时 AO 偏弱是**档位**差异（tier 2 = 4 样本 vs q3 = 12），门禁对该轮单独放宽并注明。
- **天空/曝光（M3 抛光）**：limgrave 月亮不在 hero 框内（v4 只保太阳盘）；新图比 legacy 暗（G 通道残差 ~-12%）；legacy mean 仍高一截。
- **体积雾只在 tier 3 开**（v4 §7 如此）；q0–q2 仍是逐 splat 解析雾 + 无阴影太阳色调。雾的消光**故意留在逐 splat 着色器**：G-buffer 只有 surface 类（hero 约 22%），屏幕空间消光会把 volume 类树冠按它背后的表面来算雾。
- **雾的相位带 0.15 各向同性底项**：纯前向瓣 `pow(dot,4)` 在太阳位于相机背后时（erdtree hero 就是）恒为 0，整个 pass 会变成 no-op。
- **mip bloom 默认阈值 0.12**：legacy 8-tap 的 0.5 阈值在这个暗场景（splat 均值 ~0.04）下**从来没生效过**；0.12 是让 M3.4 真正有可见效果的取值，`?bloomThreshold` 可覆盖。
- **`sunAzimuth/sunElevation` 已解析暂无效果**（M2a 已接通：抽屉滑杆/`?sunAzimuth|sunElevation` 驱动 bake+sky+透射率体，debounced 重建；透射率体只重算 tau，密度场按 realm/seed/count 缓存）。
- **`window.__app.{syncCam,bus,runStartupBenchmark}` + `R.pipe`**：dev/testing handle，应用代码走 `R.*` 面（facade 注释已标）。
- **`uSkyTime` 写不用**（留给 M4 粒子/TAAU，不在本轮加行为）。
- **`setResolutionScale` 死代码**（M1.7 已由 `pipe.setScaledSize` 取代；历史 reviewer 记账，已关闭）。
- **`sorter.update` 的 `now:0` 硬编码**：内部 `due` 门基本只触发一次，tier 频率实际由主循环节流执行（已在 `R.sort` 注释说明；M1.7/M2 保留现状，不动 `now` 语义）。
- **`capture` L1 对翻转不敏感**：阈值是自洽门禁不是 legacy 绝对值；每次重录必须目检（thresholds.json 注释已写）。
- **SwiftShader 偶发浏览器崩溃 flake**（`Execution context was destroyed` / 240s 超时，重跑即过；CI 化要加重试）。
- **WebGL PBO 首帧读黑**（pre-existing；`?backend=webgl` 只断言 boot 不断言像素）。
- **离线 dev（fonts CDN 不可达）boot 会挂**（M1.9 自托管解决）。
- **`bench.json` 已过期**（2026-12-09 SwiftShader 实测：q3/1600×900/latency ~429–443ms/throughput ~147–155ms/sort ~0.05ms；M3.1 起 q2/q3 每帧多一次 G-buffer + GTAO，需要重刷）。
- ~~q/b 快捷键、`dev/app.html` 与 `index.html` 同壳~~（M1.9 已做：`q` 循环档位、`b` 循环 bake、`dev/app.html` 与 `index.html` 同体）。
- ~~TAAU @0.67 结论（M0.10）~~（M1.7 决策：SwiftShader 上量不出，plain scaling 先行，TAAU 延期 M3/M4 时域工作）。

## 未完成（按 v4 顺序）

- **运行时 per-splat 阴影**：需要把光照从烘焙搬到着色器（架构级改动，会动所有视觉门禁），按 v4 保留为待决策项。透射率体现在已经在运行时可用（`R._volume`），真要做只剩把采样搬进 splat 着色器。
- **M4**：TAAU/`=1` 用 TRAA + 自建 velocity；SMAA 保底；DOF（surface 用 DepthOfFieldNode）；SSGI/SSR；GPU 粒子；OIT 可选实验。
- **M5 内容/美术**：叶簇/草地/mode 6-7/水面/布料——每个新 emitter 过 §2 覆盖率门禁。
- **M6**：先看 M2c gen 是否达标；不达标才 compute 化 emitter；排序 4096→16384/分块 LOD（依据 M0.8）。

## 建议的下一步（按优先级，均为单机）
1. **把 `?bake` 默认从 `cpu` 切到 `gpu`**（v4 M2.4 过渡条款：GTAO 已落地；翻转前提"hash 跨模式相等"已由 M2 保证，翻转时再加一条 bake-smoke 默认值断言）。在此之前默认保持 `cpu`。
2. **运行时 per-splat 阴影**（若要做）：透射率体已在运行时可用，只需把采样搬进 splat 着色器；会动所有视觉门禁，需要重新评估 capture 阈值。
3. **M4**：TAAU/TRAA + 自建 velocity、SMAA 保底、DOF、SSGI/SSR、GPU 粒子。

## 常用命令
```
npm run dev                     # 开发（--https 可选）
npm run build && npm start      # 构建 + 预览（$PORT）
npm test                        # 纯逻辑（119：volume 8 / tiers / scale / gate / bake / field / pack / worker / sky / ui-* 等）
npm run test:slow               # 150k hash + 75k budget
npm run lint                    # 语法检查（105/105）
node tests/visual/gtao.mjs [--realm R] [--count N]      # M3.1 G-buffer/GTAO 门禁（40 项：webgpu/scale/webgl + 端到端）
node tests/visual/fog.mjs [--realm R] [--count N]       # M3.2/3.3/3.4 门禁（16 项：volume + 雾 CPU 镜像 + cover 不变 + mip bloom）
node tests/visual/overdraw.mjs [--realm R] [--count N]  # 三类绘制决策证据（8 项）
node tests/visual/pixelart.mjs [--realm R] [--count N]  # M3.5 像素画量化门禁（7 项）
node tests/visual/smoke-app.mjs  # 真 app boot/cover/bench 冒烟（BOOT/COVER/BENCH-OK）
node tests/visual/tiers-smoke.mjs # 档位+动态分辨率（17 项：setQuality 契约/固定档/基准开关/sortHz/尺寸端点/renderScale 3 项）
npm run backend-check           # WebGL2 回退（backend/tier-cap/cover/CPU-sort/q-cap 7 项）
npm run ui-check                # 抽屉 UI（3 视口+交互+bake seg/b键+零外部字体 10 项）
node tests/visual/bake-smoke.mjs # M2a gpu 烘焙 + M2 契约（cpu/gpu hash 相等 + noAO/shadow 掩码 + sun-latest + rebake/webgl-fallback 8 项）
node tests/visual/post-regress.mjs # Review-Focus 回归（resize 均匀/accum 清零/boost 旁路/无 pageerror）
node tests/visual/composite-scale.mjs # composite 均值缩放（k1 vs k16 tree-crop <6%）
node tests/visual/sorter-leak.mjs # 重建不泄漏（geometries 回 baseline）
node tests/visual/capture.mjs [--realm R] [--shot S] [--record]  # 9 shot L1+PIN 门禁
node tests/visual/cover.mjs [--realm R] [--counts ..]            # probe 直渲覆盖率门禁
npm run app-cover [--realm R] [--counts ..] [--quality 0,1,2,3] [--bake cpu|gpu|both]  # 真 app 全矩阵（~40min；日常用子集；--bake gpu 跑 gpu 烘焙覆盖）
node tests/visual/bake-compare.mjs [--record]  # M2.4 both 对比门禁（读 __bakediff；--record 重录基线）
node tests/visual/probe.mjs "realm=..&chain=sky|full[&backend=webgl]"  # 单节点试验（+ atomicSum/field3D/fieldMatch/bakeMatch compute 探针）
node tests/visual/min.mjs       # TSL 特性二分试验台
```

## 关键文件
- 计划：`.plan/documents/splatlands-three-webgpu-migration-v4.md`（+ v3、v2）
- 设计（已搬出 repo）：`.superpowers/sdd/specs/`（gitignored）
- 实施计划 + 账本：`.superpowers/sdd/plans/2026-12-08-m1-4-m1-5-plan.md`、`.superpowers/sdd/plans/2026-12-09-m1-6-tiers-plan.md`；执行记录在同名 workspace `progress.md`
- M0 报告：`.plan/m0-report.md`；原始数据：`artifacts/m0/*.json`（`artifacts/` 被 gitignore）
- 新渲染层：`src/render/{renderer,tiers}.js`（+`R.renderScale/baseW/baseH/setRenderScale`、`R.setSunVolume`、`R.opts.{fog,fogStrength,bloomMip,bloomThreshold,bloomRadius,bloomGain,drawClass}`，`pipe.setScaledSize`）、`src/render/splat/{splatBuffers,splatUniforms,splatNodes,splatMaterial（内含 createSplatGeometry）,sort,CountingSort（vendor+dispose）,covariance,kernel}.js`、`src/render/gbuffer/gbuffer.js`（M3.1 MRT + resolve + GTAO + AO 拷贝）、`src/render/volume/{fog,volumeTexture}.js`（M3.3/M3.2）、`src/render/post/{bloom,composite,final,accum,pipeline}.js`、`src/render/{sky}/*`（skyParams 含 `sunDirFromAzEl/resolveSunDir` + `over.sunDir`；`final.js` 含像素画量化）
- 新生成层：`src/gen/{sample（+createBuilder）,anim,animNode}.js` + M2：`{bakeTerms,bakeCPU,field,fieldNode,pack,worker,pool}.js` + M3.2：`src/gen/volume.js`（`volumeBounds/pointsInVolume/volumeDensity/sunTransmittance/buildSunVolume/sampleVolume`）
- 应用壳：`src/main.js`（+autoScale/`param{quality,bake,sun*}`/`q`/`b` 键 + worker 池 + `?workers=off` + sun-aware 缓存键 + `__bakediff`） + `src/ui/{ui,layout,styles,theme,icons}.js/css` + `src/ui/fonts/*.woff2` + `index.html` + `dev/app.html`（dev 镜像，同体）
- 门面 dev handle：`R.pipe`、`window.__app.{syncCam,bus,runStartupBenchmark,camera,renderer,queue?}`
- 测试：`tests/*.test.mjs`（纯逻辑：tiers/scale/gate/bake 17/field 6/pack 1/worker 2/sky/ui-* 等）+ `tests/visual/{lib,capture,cover,app-cover,gate,smoke-app,smoke-facade,tiers-smoke,backend-smoke,bake-smoke,bake-compare,ui,post-regress,composite-scale,sorter-leak,probe,min}.mjs`
- 门禁基线：`baselines/cover-legacy.json`（本机）、`baselines/hash.json`（M2 全程未变，合成补齐后仍 3/3）、`baselines/visual/thresholds.json`（C1 后收紧重录，M1.9 后复测仍过无需重录）、`baselines/bench.json`（2026-12-09 SwiftShader 刷新）、`baselines/bake-compare.json`（2026-12-08 掩码口径重录：meanAbs 0.0238/p95 0.1061/ao 0.2767/sh 0.1766/excludedFAR=noAOCount=8172/shadowCount 28814/maxes 0）
- 旧渲染器：`js/*` + `dev/legacy.html`（对照用；M1.5 后可删——尚未删）

## 注意事项（踩过的坑，别再踩）
- **任何采样 RT 的全屏 quad 必须翻转 V 再采样**：three 双后端写 RT 都是 top-first（row 0 = NDC top），`texture()` 按 v=1 取最后一行； naive `uv=NDC*0.5+0.5` 会得到 bit-exact 垂直镜像（add pass 实测 flipFrac 0.9965）。修法见 `pipeline.js` 三处注释。
- **不要开 `autoClear`**：管线自己管 clear；`autoClear=true` 会在每次 add 前 wipe accumRT（thin=100% 的假阴性）。`renderer.autoClear=false` + 各 pass 显式 clear。
- **clear color 必须 pin 透明黑**：three 给 `alpha:false` 上下文默认 clear alpha=1；splat pass 清成不透明黑会让天空 accum alpha=16 → composite 判全覆盖出黑天。facade init + pipeline 创建时 `setClearColor(0,0,0,0)`。
- **resize 必须走 `renderer.setSize(w,h,false)`**：直接改 canvas.width 留下陈旧 depth attachment（黑 canvas + 瞬态 validation error）。
- **accum 是 sum-then-divide**：`uAccumScale=1/k`；composite 所有 13 个采样点必须经过缩放（C1），新采样点同理。
- **重建 cloud 必须 dispose 旧 sorter + geometry + material**（GPU 缓冲泄漏；`CountingSort` 已 vendor 加 `dispose()`）。
- **`coverRead`/probe ROI 映射按 top-first**：`y = H - y0 - h`（bottom-origin ROI → top-first 行），已与 probe 路径 4 位小数对上，不要"优化"它。
- **`R.draw` 每调用只加一个 Halton 样本**（running average，k→16 冻结）；静止 idle 必须循环画到 k>=16（main loop 有这逻辑，bench/cover/selftest 有自己的）。
- **`sorter.update` 的 `now:0` 是硬编码**：内部 `due` 门基本只触发一次，tier sortHz 实际由主循环节流执行；M1.7/M2 保留现状（M2c worker 路径同样走主循环节流）。
- **`setQuality` 只改数值+uniform 不 resize**：调用方走 `relayout()`；`R.qualitySpec` 加字段可以，改签名不行。
- **`?quality` 固定档位并关闭自动**；benchmark 在 `?bench/?cover`/软件/固定档下跳过；`?sortHz` 显式值赢档位。
- **`uniformArray(..., 'vec4')` 在 SwiftShader WebGPU 读回全零**，材质表用 float 数组 + `mid*4` 索引；float 数组索引正常。
- **`readRenderTargetPixelsAsync(rt, x, y, w, h, ...)` 返回缓冲不要传缓冲进去**（旧签名报 "Invalid value used as weak map key"）。
- `sortMatrix` 必须是 `camera.matrixWorldInverse * mesh.matrixWorld`（恒等矩阵 bug 别重犯）。
- `artifacts/`、`node_modules/`、`.superpowers/` 已被 gitignore；`baselines/` 会进提交；`dist/` 已忽略（build 产物不进仓）。
- **单机决策**：覆盖率/性能/视觉门禁只对本机，不做跨机型适配与真机复测（见 v4 §2/§7）。
- 计划里"主门禁参考 `cover-attribution.json`"的说法已更正：用 `baselines/cover-legacy.json`。
- **worker pool 的 gpu 注入路径已随两遍 rebuild 删除**（C1 的"按 emitter 预切片"纪律完成历史使命：当时是主线程按 quota 前缀算全局偏移预切片 gpu 数组；现在 pool 只传 `realm/seed/target/bake/sunDir/indices`，produced 数组按 emitter 顺序 splice；pool 测试保留位置相关值断言传统）。
- **compute kernel 的 storage buffer 上限是 8（默认 device）**：bakeCloudGPU 输入 vec4 以 (alb,wx)+(wpar,aux) 交错进 2 个 buffer，总共 7 个（pos/nrm/inA/inB/grid/col/dbg）；9 buffer 在 SwiftShader 报 `Binding size ... is zero`（Ruling 7 实锤）。M3 及以后所有 compute kernel 必须按 ≤8 设计。
- **体素场用 `boundsFromCloud(cloud, 2.0) + res 0.5`，不是 v4 原文的 `scene.bounds + 0.25`**：cloud  bounds 是实际 splat 范围 + 2.0 margin（FAR 也在场内，不用 scene 级大包络换精度）；noAO/shadow 点不靠场外剔除，靠掩码处理（Task 4 口径）。M3 运行时采样同一张透射率体时沿用此约定。
- **缓存键必须包含一切影响 baked 内容的输入**（realm/seed/count+bake 模式+有效 sun；太阳动了但键不变会命中旧 cloud，出现"太阳盘动了阴影不动"——C2 实锤；断言必须检查 baked 产物变化，不只检查 uniform）。
- **TSL mirror 与 JS 参考的边界语义必须逐字一致**：`Math.round` half-up 与 `int(floor())` 在负数/`.5` 处不同；clamp（把越界质量堆到边 cell）vs skip（丢弃）会差出 27x——fieldMatch 抓到过；probe 断言要覆盖 border splat。
- 不要用材质级 `mrtNode` 做 G-buffer（已验证在本后端失败）；M3 走 `renderer.setMRT(mrt({output: output, aux: node}))`，**RT 的两张 texture 必须 `.name = 'output' / 'aux'`**（MRTNode 用 `getTextureIndex(textures, name)` 路由，名字对不上就整条输出被忽略）；非 `output` 附件默认 `NoBlending`，要加性就 `mrt.setBlendMode('aux', { blending: MaterialBlending })`（`BlendMode` 类没导出，鸭子类型只读 `.blending`，两个后端都吃）。
- **GTAO/后处理节点的 `updateBefore` 只有在节点本身进了某个材质图才会跑**：只引用 `getTextureNode()` 不会触发 pass。做法是单独一个拷贝 quad，`colorNode = vec4(aoNode,…)`，渲染进自己的 RT（顺带让门禁能读回）。
- **GTAO 的 uv 方向**：`GTAONode` 用 `uv()`（naive）读输入、用 `getViewPosition` 做 v 翻转重建，内部自洽，但内部分辨率 RT 是**上下镜像**的；拷贝进 `aoRT` 要用**翻转 uv 的几何**（实测 naive 拷贝得到倒置 AO，depth/法线 resolve 用翻转 uv 才是正的）。再加新后处理节点时先导出 PNG 目检方向，别照抄推导。
- G-buffer resolve：权重过小（`<0.02`）或法线互相抵消（长度 `<1e-3`）时**不要**归一化放大，直接判无效（否则归一化把 float 噪声放大成随机方向，门禁会抓到非单位法线）。
- AO 参数改动会触发 GTAO 重编译（samples 烤进 shader），只在值真的变化时才 push；档位切换走 `compileAsync`。
- 任何采样 RT 的全屏 quad 必须翻转 V 再采样：three 双后端写 RT 都是 top-first（row 0 = NDC top），`texture()` 按 v=1 取最后一行； naive `uv=NDC*0.5+0.5` 会得到 bit-exact 垂直镜像（add pass 实测 flipFrac 0.9965）。修法见 `pipeline.js` 三处注释。
- 不要在没有预热帧的情况下测覆盖率（WebGL PBO 路径会静默不出图；门面 warmup 有 `compileAsync` + ≥2 帧）。
- **MRT 的非首个附件默认清成 `(0,0,0,1)`**：`WebGPUBackend` 只把渲染器 `setClearColor` 应用到附件 0，其余附件走 `_clearValue = {r:0,g:0,b:0,a:1}`，除非 `mrtNode.setClearColor(name, color, alpha)` 显式钉住。任何把附件 alpha 当权重/有效位的 resolve 都会被它静默毁掉（**M3.1 的真实缺陷就是这么来的**）。另外 aux 输出是 `vec4(a·depth, a, 0, 0)` —— 权重在 `.y`，不要想当然读 `.a`。
- **three 对 opaque 材质强置输出 alpha=1**（`NodeBuilder.isOpaque` = `!transparent && blending===NormalBlending`）。要把有效位写进 alpha 的全屏 quad 必须 `transparent = true` + `blending = NoBlending`，否则写进去也被抹掉。
- **只断言"值域 [0,1] / 天空=1.0"会漏掉通道读错**：M3.1 的 depth resolve 读错通道后值域仍然合法、门禁全绿，但 78% 的画面深度塌到近平面。断言要查**分布**（`nearPlaneFrac`、由 window depth 反推的线性距离分位数）与**不变量**（resolve 有效位数 = 附件权重位数）。
- **G-buffer 深度用后端无关的 window depth**：`f/(f−n)·(1+n/zv)`（view z），在 WebGPU（clip z∈[0,w]）与 WebGL（clip z∈[−w,w]）下都是同一个值；直接写 `clip.z/clip.w` 在 WebGL 回退里会半缩，GTAO 的 `getViewPosition` 再 `2x−1` 展开就把场景压向相机。
- **`GTAONode`/`BloomNode` 只有被真正渲染的材质引用时才会跑 `updateBefore`**：只引用 `getTextureNode()` 不触发。做独立拷贝 quad（`colorNode` 引用节点）渲染进自己的 RT，顺带让门禁能读回。
- **镜像/翻转方向先实测再定**：给 BloomNode 喂一张 **naive uv 拷贝（垂直镜像）** 的输入，它的 `uv()` 采样就会把输出翻回屏幕正确，于是 composite 可以统一用翻转 uv 采样 `bloomRT`。别照抄推导，用门禁钉住（`bloom-mirror-chain`：bloomRT 必须等于翻转后的 mirrorRT）。
- **运行时透射率体的体素范围用 `scene.bounds`，不是 cloud AABB**：cloud AABB 含 FAR 山脊（±99），res 0.5 下 13.3M 格 ≈ 106 MB rgba16float；scene 包络只有 24–33 万格。v4 §12.5 本来就把透射率体限定在 scene 包络内（包络外雾无阴影）。
- **体积雾的相位必须有各向同性底项**：纯 `pow(max(dot(view,sun),0),4)` 在太阳位于相机背后时恒为 0，整个 pass 变成 no-op（erdtree hero 就是）。
- **雾的消光留在逐 splat 着色器**：G-buffer 只含 surface 类（hero 约 22%），屏幕空间消光会把 volume 类树冠按它背后的表面来算雾。只做加性 in-scatter（顺序无关），并把逐 splat 的无阴影太阳色调（`uFogScatterMix`）置 0 避免重复计数。
