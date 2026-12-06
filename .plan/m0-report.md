# M0 探针与旧渲染器基线 — 结果记录

> 环境：Playwright 1.65.2 + chromium-headless-shell 159（headless）。
> **本机没有真实 GPU**：WebGPU adapter = `google / swiftshader`，WebGL2 = `ANGLE (Vulkan 1.3.0 SwiftShader)`。
> 所有门禁只对本机（`baselines/*.json`），不做跨机型适配与真机复测。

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
| 0.8 | 排序误差 | GPU/CPU 双路径桶级一致（`binInversions` 50k 仅 4/50000，`missing` 0）；残留 exact 逆序为 4096 桶量化的桶内无序，属 counting sort 固有近似 |
| 0.9 | 资源限制 | `maxStorageBuffersPerShaderStage = 10`（我们用 5 个：center/normal/color/extra/order）；WebGL `MAX_VERTEX_TEXTURE_IMAGE_UNITS = 32` |
| 0.10 | TAAU 成本 | 未测（推迟到 M1.7，届时与真实管线一起测） |
| 0.11 | 材质属性 | `GaussianSplat` 材质：`transparent=true, depthWrite=false, depthTest=true, forceSinglePass=true, fog=false`，blending 走默认 NormalBlending → `SRC_ALPHA, ONE_MINUS_SRC_ALPHA`（与旧渲染器一致）；满足 `OITPassNode` 的资格条件 |

## 未解决缺陷

### D1 · 计数排序桶级乱序（已修桶级；残差为固有近似）
- 根因：`sorter.update` 里 `sortMatrix = camera.matrixWorldInverse * camera.matrixWorld`（恒为单位矩阵），GPU/CPU 共用同一错误矩阵。
- 修前：50k 点 25039 次相邻逆序、`maxInv` 133（bin 尺寸 0.0455）；`identityMatches ≈ 0`。
- 修后：5k `binInversions` 0；50k `binInversions` 4/50000、`missing` 0，GPU 与 CPU 路径一致。残留 exact 逆序为桶内无序，freeze/bench 走 CPU 排序即可。
- 覆盖率与排序无关（`nosort` 同为 47% hole），所以 D1 不是 D2 的原因。

### D2 · WebGPU 覆盖率低于 legacy（单机继续查）
- 50k 实测：WebGPU `hole 47.1% / thin 84.0% / mean 0.292`；旧渲染器 `1.98% / 37.8% / 0.766`（本机，同口径）。
- 5 万个**相同** splat 的合成云：两后端覆盖率**完全一致**（hole 0.99675 / mean 0.003226）→ 材质、混合、实例数、读回都没问题。
- 5 万个**不同** splat 的合成网格云：WebGPU 正常出图（`srad=2.0` 时 mean 0.57；`srad=0.18` 时 hole 46% 与真实云一致）→ 不是"什么都没画"。
- 已排除：预热、`compileAsync`、RT 类型、depth、`nosort`、cutoff、kernel2d、covMode、orient、gain、maxPx、comp、back、scale、density、splatView、dof。另发现 `vec4 uniformArray` 在 SwiftShader WebGPU 读回全零，已将 `uMatA` 改为 float 数组（只影响颜色，不影响覆盖率）。
- WebGL PBO 路径在本机不稳（有序排全黑、`nosort` 正常），门面层保留 `compileAsync` + ≥2 帧预热。

## M1.3 现状（代码完成，门禁未验证）

已写完：`src/gen/{anim.js,animNode.js}`、`src/render/splat/{splatBuffers,covariance,kernel,splatUniforms,splatNodes,splatMaterial,sort}.js`。
- 协方差：`Σ = s²·[I − k·N Nᵀ]`，`t = mix(1, oriFloor, ori·orient)`，`ori = 0` → 球形；`covMode`：`areaPreserve`（默认，行列式归一化到正对视角值，clamp 1–8）/ `physical`。
- 核：窗口化 `k(r) = (exp(−r²/2) − exp(−c²/2)) / (1 − exp(−c²/2))`，`c` 默认 2.5；σ 映射 `σ = 0.339 · rad_eff`（与旧 `exp(−4.35u²)` 等价）；`maxPx` 钳制 + `areaK` 能量补偿 + `KERNEL_2D` 低通与 `alphaScale`。
- 着色：5 种动画、材质表 `uniformArray`、`solid` 增益与背面淡出、`doubleSided` 翻转、解析高度雾、rim + GGX、假焦段 DOF、viewMode 1–3、`splatView` 硬边核。
- 排序：GPU `CountingSort`（动画感知 bin）+ CPU 回退（`animCPU` 无分配版，已验证 0 逆序）。

**验收状态：覆盖率主门禁未通过**（只剩 D2，单机继续查）。`uMatA` 已从 `vec4 uniformArray` 改为 float 数组（SwiftShader WebGPU 下 vec4 读回全零）。`dev/probe.js` 已加 `comp/back/splatView/viewMode/scale/density` 查询参数（默认值不变）用于二分。
