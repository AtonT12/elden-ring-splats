# SPLATLANDS 迁移交接（three.js WebGPU/TSL）

## 一句话现状
脚手架与纯模块 ESM 化已完成并**验证通过**（58 个测试 + 150k hash 基线不变）；M0 探针与旧渲染器基线已跑完并记录；M1.3（新 splat 材质/缓冲/排序）代码已写完，**D1 的桶级乱序与 `uMatA` 材质表问题已修**，覆盖率门禁仍未通过，只剩 D2（WebGPU 覆盖率低）。**已决定：只做单机门禁，不做跨机型适配与真机复测。**

计划全文：[`.plan/documents/splatlands-three-webgpu-migration-v4.md`](documents/splatlands-three-webgpu-migration-v4.md)（决策完备版，v3 是用户审查版）。
M0 结果：`.plan/m0-report.md`。

## 已完成（已验证）

| 项 | 验证方式 |
|---|---|
| **M1.1 脚手架**：`three@0.187.0`、vite 7.3.8、playwright 1.65.2、`@vitejs/plugin-basic-ssl`；删 express/`server.js`；`vite.config.js`、`scripts/start.mjs`（`vite preview` + `$PORT`）、`scripts/lint.mjs`；`index.html` 改 module 入口；旧入口保留为 `dev/legacy.html`；CSS 抽到 `src/ui/styles.css` | `npx vite --version`、headless 加载 `dev/legacy.html` 出图 |
| **M1.2 纯模块 ESM 化**：`src/core/*`、`src/art/{geometry,materials,sdf/index}.js`、`src/gen/sample.js`、`src/camera/camera.js`、`src/ui/layout.js`、`src/index.js` barrel；`tests/_engine.mjs` 改异步；`phase5` 重写；新增 `tests/schedule.test.mjs`；删除 `phase6`（由 M1.6 的 `tiers.test.mjs` 取代） | `npm test` **58/58**；`npm run test:slow` **3/3** → 150k 三 realm 的 `hash` / `radHash` 与 `baselines/hash.json` 完全一致 |
| **M0.1 旧渲染器覆盖率基线**（本机，1600×900 / q3 / ROI） | `artifacts/m0/cover-legacy.json` + `baselines/cover-legacy.json`；旧渲染器 headless selftest **24/24** |
| **M0.2–0.11 探针** | 见 `.plan/m0-report.md`（含 MRT 失败、Storage3DTexture 可用、资源上限、材质混合属性、排序误差） |
| **M1.3 代码**：`src/gen/{anim.js,animNode.js}`、`src/render/splat/{splatBuffers,covariance,kernel,splatUniforms,splatNodes,splatMaterial,sort}.js` | WebGL2/WebGPU 双后端均可出图；单 splat 两后端一致 |
| **本次修复（已验证）**：`sort.js` 排序矩阵恒为单位矩阵 → 改为 `camera.matrixWorldInverse * modelMatrix`（+ `setModelMatrix`）；`uMatA` 从 `vec4 uniformArray`（SwiftShader WebGPU 读回全零）改为 float 数组 + `mid*4` 索引；`dev/probe.js` 加 `comp/back/splatView/viewMode/scale/density` 查询参数（默认值不变） | `npm test` **58/58**；`npm run lint` 50/50；5k `binInversions` 2505→0、`missing` 0；50k `binInversions` 4/50000 |

## 未完成 / 阻塞

### D1 · 计数排序桶级乱序（已修桶级；残差为 counting sort 固有近似，不阻塞）
根因是 `sorter.update` 里 `sortMatrix = camera.matrixWorldInverse * camera.matrixWorld`（恒为单位矩阵），GPU/CPU 两条路径共用同一错误矩阵。已改为 `camera.matrixWorldInverse * modelMatrix`（mesh 在原点时即 view 矩阵）。
- 修前（50k）：25039 次相邻逆序、`maxInv` 133（bin 0.0455），`identityMatches ≈ 0`。
- 修后：5k `binInversions` 0、`exactMatches` ~770；50k `binInversions` 4/50000、`missing` 0；GPU 与 CPU 路径结果一致。
- 残留的 exact 深度逆序（50k ~24000、`maxInv` ~45）是 4096 桶量化的桶内无序，vendor 同款 `CountingSort` 一样存在；freeze/bench 走确定性 CPU 排序即可（计划 §11.7 已有说明）。
复现：`node tests/visual/probe.mjs "count=50000"` → 看 `sortError`（关注 `binInversions`/`missing`，不再看 exact 逆序数）。

### D2 · WebGPU 覆盖率显著低于 legacy（阻塞 M1.3 验收，单机继续查，不去真机）
50k：WebGPU `hole 47.1% / mean 0.292`；旧渲染器 `1.98% / 0.766`（本机，同口径）。
- 5 万个**相同** splat 的合成云两后端**完全一致** → 材质/混合/实例数/读回没问题；
- 5 万个**不同** splat 的合成网格云 WebGPU 正常出图 → 不是"没画"；
- `srad=0.18` 的网格云 hole 46% 与真实云一致，说明与 splat 尺寸分布有关，但 legacy 同尺寸 hole 只有 2%，差距真实存在；
- 已排除：预热、`compileAsync`、RT 类型（HalfFloat/byte）、depth、`nosort`、cutoff（2.5↔2.95）、kernel2d（0.3↔0）、covMode、orient、gain、maxPx、comp、back、scale、density、splatView、dof。`scale=2` 仅 hole 47%→39%，不是尺寸口径问题；
- 另发现并已修：`vec4 uniformArray` 在 SwiftShader WebGPU 读回全零（`uMatA` 改 float 数组；只影响 GGX 颜色，不影响 alpha/覆盖率，已验证覆盖率不变）。
复现：`node tests/visual/probe.mjs "count=50000[&backend=webgl][&only=coverage,warmup,sort]"`。
- 注：WebGL PBO 路径在本机不稳（有序排全黑、`nosort` 正常），门面层仍要保留 `compileAsync` + ≥2 帧预热（M1.5 做）。

### 其他未做
- **M0.0 bench 归因**：`node tests/visual/m0-legacy.mjs bench 20`（结果写 `artifacts/m0/bench-legacy.json`）。
- **M0.10 TAAU 成本**：推迟到 M1.7。
- M1.4（世界空间天空 + 后期）、M1.5（门面层 + `main.js` 适配）、M1.6–M1.8（档位/动态分辨率/WebGL2 回退）、M1.9（UI 重设计）、M2、M3–M6 全部未开始。

## 建议的下一步（按优先级，均为单机，不做跨机型适配与真机复测）
1. **修 D2（本机继续二分）**：覆盖率与排序无关（`nosort` 同为 47%）；已排除尺寸/核/混合/读回，剩下重点查 footprint 与 alpha 链（`halfPx`/`areaK`/`alphaScale`/背面剔除）逐项开关对比 legacy 同参数；对照 `dev/min.js` 扩"多实例不同数据"最小用例。
2. **M1.3 收尾**：扫 `cutoff`（2.5↔2.95）与 `kernel2d`（0.3↔0），把 50k 的 hole/thin 压到门禁内并留余量；然后把覆盖率门禁脚本 `tests/visual/cover.mjs` 写出来（对照 `baselines/cover-legacy.json`，只对本机）。
3. **M1.4/M1.5**：世界空间天空（`sky.sunDir` 解耦）、`RenderPipeline` 组装、门面层 API（`src/render/renderer.js`，含 `compileAsync` + ≥2 帧预热），让 `src/main.js` 跑起来。
4. **M3 的 MRT**：不要用材质级 `mrtNode`，改走 `pass.setMRT(mrt({...}))`，并先做一个最小探针验证（当前材质级写法在本后端报 WGSL 空 struct）。

## 常用命令
```
npm run dev                     # 开发（--https 可选）
npm run build && npm start      # 构建 + 预览（$PORT）
npm test                        # 纯逻辑（58）
npm run test:slow               # 150k hash + 75k budget
npm run lint                    # 语法检查
node tests/visual/smoke.mjs     # 旧入口 headless 冒烟 + GPU 栈信息
node tests/visual/probe.mjs "count=50000[&backend=webgl][&only=coverage,warmup,sort]"
node tests/visual/min.mjs       # TSL 特性二分页
node tests/visual/m0-legacy.mjs cover|bench [frames]
```

## 关键文件
- 计划：`.plan/documents/splatlands-three-webgpu-migration-v4.md`（+ v3、v2）
- M0 报告：`.plan/m0-report.md`；原始数据：`artifacts/m0/*.json`（`artifacts/` 被 gitignore）
- 新渲染层：`src/render/splat/*`、`src/gen/anim*.js`（**尚未被 `src/main.js` 使用**）
- 旧渲染器：`js/*` + `dev/legacy.html`（M0 基线与对照用，M1.5 之后可删）
- 门禁基线：`baselines/cover-legacy.json`（本机）、`baselines/hash.json`（未变）

## 注意事项
- **不要**用材质级 `mrtNode` 做 G-buffer（已验证在本后端失败）。
- **不要**在没有预热帧的情况下测覆盖率（WebGL PBO 路径会静默不出图；门面层保留 `compileAsync` + ≥2 帧预热）。
- `sortMatrix` 必须是 `camera.matrixWorldInverse * mesh.matrixWorld`（mesh 在原点时即 view 矩阵）；之前写成乘 `camera.matrixWorld` 会得到单位矩阵，两后端一起错。
- `uniformArray(..., 'vec4')` 在 SwiftShader WebGPU 读回全零（已实测），材质表改用 float 数组 + `mid*4` 索引；float 数组索引正常。
- `readRenderTargetPixelsAsync(rt, x, y, w, h, textureIndex, faceIndex)` **返回**缓冲，不要传缓冲进去（旧签名会报 "Invalid value used as weak map key"）。
- `artifacts/` 与 `node_modules/` 已被 gitignore；`baselines/` 会进提交。
- 计划里"主门禁参考 `cover-attribution.json`（solidGain 1.6）"的说法已更正：那几行其实是 **Rune Size**，且与本机实测不符；改用 `baselines/cover-legacy.json`。
- **单机决策**：覆盖率/性能门禁只对本机（`baselines/*.json`），不再要求目标集显机复测与跨机型适配（见 v4 §2/§7）。
