# M0 探针与旧渲染器基线 — 结果记录

> 环境：Playwright 1.65.2 + chromium-headless-shell 159（headless）。
> **本机没有真实 GPU**：WebGPU adapter = `google / swiftshader`，WebGL2 = `ANGLE (Vulkan 1.3.0 SwiftShader)`。
> 因此所有性能数字没有绝对意义；**覆盖率门禁必须在目标集显机上复测**。

## 0.0 / 0.1 旧渲染器基线（本机）

覆盖率口径：internal 1600×900、quality 3、maxPx 42、solidGain 1.6、coverBoost 1.5、Rune Size 1.0、
ROI `[0.20, 0.28, 0.80, 0.48]`、`viewMode=4` 同步 `readPixels`（`hole = frac(cover < 13/255)`、`thin = frac(cover < 230/255)`）。
原始数据：`artifacts/m0/cover-legacy.json`；150k 门禁基线：`baselines/cover-legacy.json`。

| realm | 50k hole / thin / mean | 150k hole / thin / mean | 300k hole / thin / mean |
|---|---|---|---|
| erdtree | 1.98% / 37.8% / 0.766 | 3.19% / 38.8% / 0.752 | 3.35% / 39.1% / 0.750 |
| limgrave | 2.58% / 18.9% / 0.879 | 4.66% / 18.8% / 0.871 | 3.81% / 19.7% / 0.868 |
| caelid | 2.92% / 17.9% / 0.872 | 3.26% / 18.2% / 0.872 | 4.41% / 18.5% / 0.865 |

- 旧渲染器 headless selftest：**24/24**（`dev/legacy.html?selftest=1`）。
- **口径更正**：仓库里 `baselines/cover-attribution.json` 的 1.0/1.3/1.6/1.9 行按其自身 note 是 **Rune Size**，不是 solidGain；且与本机实测差距大（erdtree 150k hole 0.181% vs 本机 3.19%）。主门禁改用 `baselines/cover-legacy.json`（同机可比）。
- bench 归因（`node tests/visual/m0-legacy.mjs bench 20`）：见 `artifacts/m0/bench-legacy.json`（若缺失则尚未采集完成）。

## 0.2 – 0.11 探针结论

| # | 项 | 结论 |
|---|---|---|
| 0.2 | WebGPU / forceWebGL 出图 | 两条路都能创建 renderer 并出图 |
| 0.3 | WebGL 后端读缓冲 + order 读回 | `renderer.getArrayBufferAsync(orderAttribute)` 可读回；WebGL 侧 storage 读走 PBO，**需要预热帧**（见 D2） |
| 0.4 | alpha 累积 | HalfFloat RT 的 alpha 可累积；单 splat 两后端一致（alpha 0.4988） |
| 0.5 | MRT + 混合 | **✗ 未通过**：材质级 `mrtNode` / `colorNode = mrt()` 配 `RenderTarget({count:2})` 报 WGSL `structures must have at least one member`（三种写法都失败）。three 自带节点（OIT/SSAO/TAAU/Stereo）统一用 `renderer.setMRT()` / `pass.setMRT()` → **M3 必须走 PassNode 路径并重做探针** |
| 0.6 | `Storage3DTexture` | WebGPU 可用（`maxTextureDimension3D = 2048`）；WebGL 后端跳过（需 2D 图集或 storage buffer 手动三线性） |
| 0.7 | 覆盖率对齐 | **未通过**，见 D1/D2 |
| 0.8 | 排序误差 | CPU 路径（WebGL）**0 逆序**；GPU 路径（WebGPU）**乱序**，见 D1。bin 尺寸 0.0455（范围 0.4–186.9，4096 bin） |
| 0.9 | 资源限制 | `maxStorageBuffersPerShaderStage = 10`（我们用 5 个：center/normal/color/extra/order）；WebGL `MAX_VERTEX_TEXTURE_IMAGE_UNITS = 32` |
| 0.10 | TAAU 成本 | 未测（推迟到 M1.7，届时与真实管线一起测） |
| 0.11 | 材质属性 | `GaussianSplat` 材质：`transparent=true, depthWrite=false, depthTest=true, forceSinglePass=true, fog=false`，blending 走默认 NormalBlending → `SRC_ALPHA, ONE_MINUS_SRC_ALPHA`（与旧渲染器一致）；满足 `OITPassNode` 的资格条件 |

## 未解决缺陷

### D1 · WebGPU 计数排序输出乱序
- 现象：50k 点 25039 次相邻逆序、`maxInv` 133（bin 尺寸仅 0.0455）；`identityMatches ≈ 0`（说明 compute 确实写了，不是没跑）。
- 已排除：渲染预热、`compileAsync`、RT 格式（HalfFloat/RGBA8）、depthBuffer、MSAA、`nosort`（identity 顺序）。
- 覆盖率与排序无关（alpha 累积顺序无关），所以 D1 不是 D2 的原因。
- 待查方向：4 个 compute pass 的执行顺序/屏障；bin node 在 compute 上下文里的 uniform（`sortMatrix` / `depthRange` / `time` / `animate`）；prefix-sum 单线程 `Loop`；`atomicAdd` 在该后端的行为。

### D2 · WebGPU 覆盖率显著低于 WebGL
- 50k 实测：WebGPU `hole 47.1% / thin 84.0% / mean 0.292`；WebGL（预热后）`hole 2.9% / thin 42.3% / mean 0.735`；旧渲染器 `1.98% / 37.8% / 0.766`。
- 5 万个**相同** splat 的合成云：两后端覆盖率**完全一致**（hole 0.99675 / mean 0.003226）→ 材质、混合、实例数、读回都没问题。
- 5 万个**不同** splat 的合成网格云：WebGPU 正常出图（mean 0.518）→ 不是"什么都没画"。
- WebGL 侧另一个现象：只跑 `warmup + sort + coverage` 时几乎不出图（hole 99%），跑完整步骤序列时正常 → **PBO storage 读需要若干帧预热**（headless/ANGLE 环境）。门面层必须 `await renderer.compileAsync(scene, camera)` + 至少 2 帧预热后再测量。
- 待查方向：WebGPU 顶点阶段的 storage 读（order/center/normal/color/extra）是否与 compute 写入的是同一 GPU buffer；`instanceIndex` 的实际范围；顶点阶段 storage 绑定在 SwiftShader 上的行为。

## M1.3 现状（代码完成，门禁未验证）

已写完：`src/gen/{anim.js,animNode.js}`、`src/render/splat/{splatBuffers,covariance,kernel,splatUniforms,splatNodes,splatMaterial,sort}.js`。
- 协方差：`Σ = s²·[I − k·N Nᵀ]`，`t = mix(1, oriFloor, ori·orient)`，`ori = 0` → 球形；`covMode`：`areaPreserve`（默认，行列式归一化到正对视角值，clamp 1–8）/ `physical`。
- 核：窗口化 `k(r) = (exp(−r²/2) − exp(−c²/2)) / (1 − exp(−c²/2))`，`c` 默认 2.5；σ 映射 `σ = 0.339 · rad_eff`（与旧 `exp(−4.35u²)` 等价）；`maxPx` 钳制 + `areaK` 能量补偿 + `KERNEL_2D` 低通与 `alphaScale`。
- 着色：5 种动画、材质表 `uniformArray`、`solid` 增益与背面淡出、`doubleSided` 翻转、解析高度雾、rim + GGX、假焦段 DOF、viewMode 1–3、`splatView` 硬边核。
- 排序：GPU `CountingSort`（动画感知 bin）+ CPU 回退（`animCPU` 无分配版，已验证 0 逆序）。

**验收状态：覆盖率主门禁未通过 / 未验证**（本机为软件渲染，且存在 D1/D2）。WebGL 路径（预热后）50k 为 hole 2.95% / thin 42.3%，对照旧渲染器 1.98% / 37.8%，在门禁内但贴边（门禁：hole ≤ 2.97%、thin ≤ 43.5%），仍需扫 `cutoff`（2.5↔2.95）与 `kernel2d`（0.3↔0）。
