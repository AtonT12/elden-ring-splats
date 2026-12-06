# SPLATLANDS 迁移交接（three.js WebGPU/TSL）

## 一句话现状
脚手架与纯模块 ESM 化已完成并**验证通过**（58 个测试 + 150k hash 基线不变）；M0 探针与旧渲染器基线已跑完并记录；M1.3（新 splat 材质/缓冲/排序）代码已写完但**覆盖率门禁未通过**，卡在两个 WebGPU 缺陷上。

计划全文：[`.plan/documents/splatlands-three-webgpu-migration-v4.md`](documents/splatlands-three-webgpu-migration-v4.md)（决策完备版，v3 是用户审查版）。
M0 结果：`.plan/m0-report.md`。

## 已完成（已验证）

| 项 | 验证方式 |
|---|---|
| **M1.1 脚手架**：`three@0.187.0`、vite 7.3.8、playwright 1.65.2、`@vitejs/plugin-basic-ssl`；删 express/`server.js`；`vite.config.js`、`scripts/start.mjs`（`vite preview` + `$PORT`）、`scripts/lint.mjs`；`index.html` 改 module 入口；旧入口保留为 `dev/legacy.html`；CSS 抽到 `src/ui/styles.css` | `npx vite --version`、headless 加载 `dev/legacy.html` 出图 |
| **M1.2 纯模块 ESM 化**：`src/core/*`、`src/art/{geometry,materials,sdf/index}.js`、`src/gen/sample.js`、`src/camera/camera.js`、`src/ui/layout.js`、`src/index.js` barrel；`tests/_engine.mjs` 改异步；`phase5` 重写；新增 `tests/schedule.test.mjs`；删除 `phase6`（由 M1.6 的 `tiers.test.mjs` 取代） | `npm test` **58/58**；`npm run test:slow` **3/3** → 150k 三 realm 的 `hash` / `radHash` 与 `baselines/hash.json` 完全一致 |
| **M0.1 旧渲染器覆盖率基线**（本机，1600×900 / q3 / ROI） | `artifacts/m0/cover-legacy.json` + `baselines/cover-legacy.json`；旧渲染器 headless selftest **24/24** |
| **M0.2–0.11 探针** | 见 `.plan/m0-report.md`（含 MRT 失败、Storage3DTexture 可用、资源上限、材质混合属性、排序误差） |
| **M1.3 代码**：`src/gen/{anim.js,animNode.js}`、`src/render/splat/{splatBuffers,covariance,kernel,splatUniforms,splatNodes,splatMaterial,sort}.js` | WebGL2 后端（预热后）可正确出图；CPU 排序 0 逆序；单 splat 两后端一致 |

## 未完成 / 阻塞

### D1 · WebGPU 计数排序输出乱序（阻塞 GPU 排序）
50k 点 25039 次相邻逆序、`maxInv` 133（bin 尺寸 0.0455），`identityMatches ≈ 0`（compute 确实写了）。已排除预热、`compileAsync`、RT 格式/深度/MSAA、`nosort`。
复现：`node tests/visual/probe.mjs "count=50000"` → 看 `sortError`。

### D2 · WebGPU 覆盖率显著低于 WebGL（阻塞 M1.3 验收）
50k：WebGPU `hole 47.1% / mean 0.292`；WebGL（预热后）`2.9% / 0.735`；旧渲染器 `1.98% / 0.766`。
- 5 万个**相同** splat 的合成云两后端**完全一致** → 材质/混合/实例数/读回没问题；
- 5 万个**不同** splat 的合成网格云 WebGPU 正常出图 → 不是"没画"；
- WebGL 侧：只跑 `warmup+sort+coverage` 时几乎不出图，跑完整步骤序列正常 → **PBO storage 读需要预热帧**，门面层必须 `await renderer.compileAsync(scene, camera)` + ≥2 帧预热。
复现：`node tests/visual/probe.mjs "only=coverage,warmup,sort&count=50000"`（加 `&backend=webgl` 对比）。

### 其他未做
- **M0.0 bench 归因**：`node tests/visual/m0-legacy.mjs bench 20`（结果写 `artifacts/m0/bench-legacy.json`）。
- **M0.10 TAAU 成本**：推迟到 M1.7。
- M1.4（世界空间天空 + 后期）、M1.5（门面层 + `main.js` 适配）、M1.6–M1.8（档位/动态分辨率/WebGL2 回退）、M1.9（UI 重设计）、M2、M3–M6 全部未开始。

## 建议的下一步（按优先级）
1. **在真实集显机上跑一次探针**（本机是 SwiftShader，结论不可靠）：`node tests/visual/probe.mjs "count=150000"`，确认 D1/D2 是否仍然存在。
2. **修 D2**：重点查 WebGPU 顶点阶段 storage 读（order/center/normal/color/extra）是否与 compute 写入同一 GPU buffer，以及 `instanceIndex` 实际范围；对照 `dev/min.js` 的最小用例扩一个"多实例不同数据"的用例。
3. **修 D1**：查 4 个 compute pass 的顺序/屏障与 bin node 的 uniform；必要时先在 WebGPU 上也走 CPU 排序（`sort.computeCPU` + `orderAttribute.needsUpdate`）作为临时方案。
4. **M1.3 收尾**：WebGL 路径扫 `cutoff`（2.5↔2.95）与 `kernel2d`（0.3↔0），把 50k 的 hole/thin 压到门禁内并留余量；然后把覆盖率门禁脚本 `tests/visual/cover.mjs` 写出来（对照 `baselines/cover-legacy.json`）。
5. **M1.4/M1.5**：世界空间天空（`sky.sunDir` 解耦）、`RenderPipeline` 组装、门面层 API（`src/render/renderer.js`），让 `src/main.js` 跑起来。
6. **M3 的 MRT**：不要用材质级 `mrtNode`，改走 `pass.setMRT(mrt({...}))`，并先做一个最小探针验证（当前材质级写法在本后端报 WGSL 空 struct）。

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
- **不要**在没有预热帧的情况下测覆盖率（WebGL PBO 路径会静默不出图）。
- `readRenderTargetPixelsAsync(rt, x, y, w, h, textureIndex, faceIndex)` **返回**缓冲，不要传缓冲进去（旧签名会报 "Invalid value used as weak map key"）。
- `artifacts/` 与 `node_modules/` 已被 gitignore；`baselines/` 会进提交。
- 计划里"主门禁参考 `cover-attribution.json`（solidGain 1.6）"的说法已更正：那几行其实是 **Rune Size**，且与本机实测不符；改用 `baselines/cover-legacy.json`。
