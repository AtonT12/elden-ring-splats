# M1.6 档位系统设计（Tiers, render-knobs-only）

- 日期：2026-12-08；对应 v4 §7 + M1.6；前置：M1.4/M1.5 全绿。

## Intent / why

v4 M1.6 让画质档位真实可用：手动 `?quality=N` 瞬间切换渲染旋钮（不 rebuild），自动模式用启动基准选档 + 沿用 fps 升降；各档在本机过覆盖率门禁。这是第一个面向用户的性能杠杆，也是 M1.7（renderScale 控制器）/M1.8（回退封顶）的地基。

## Goals

1. `src/render/tiers.js`：档位表 0–3（取 v4 §7 q0–q3 行，去掉数量/烘焙/G-buffer 列，那些归 M2/M3）+ `setQuality` 接线（res/maxPx/dof/bloom/sortHz）+ 用户开关不被覆盖（关掉的 dof/bloom 切档后保持关闭）。
2. 启动基准：固定 hero、`animate=0` 跑 1.5s，>22ms 降一档、<8ms 升一档；`?quality=N` 固定档位并关闭自动。
3. 运行时 autoQuality：沿用现有 fps 逻辑（<34 持续 3s 降、>56 持续 6s 升），逻辑下沉到 tiers.js 保持可测。
4. 档位覆盖率：app-cover 加 `--quality` 维度；q3 走主门禁，q0–q2 记录并执行 v4 §2 档位规则（density 补偿后仍 ≤ 档 2 的 2×）。
5. `tests/tiers.test.mjs`：档位表单调性 + `setQuality` 不覆盖用户开关（v4 §10.2 点名要的）。

## Non-goals / anti-goals

- 档位数量上限（60k/100k/…）：**已决定不做**（见 Approaches），留待 M2。
- 动态分辨率/renderScale（M1.7）、WebGL 档位封顶（M1.8）、档 4 Ascended（M3+）、G-buffer/烘焙列（M2/M3）、Q/B 快捷键（M1.9）、像素画（M1 欠账）。
- Anti-goal：切档触发 rebuild/重生成；跨机型达标；同档位下切档改变画面（旋钮本身效果除外）。

## Constraints

- 单机门禁（SwiftShader）；`node --test` 零依赖，不加新包；three 锁 0.187.0。
- 切档瞬时完成（无 rebuild）——自动 fps 环的前提。
- `qualitySpec` 签名保持稳定（main.js/UI 在用）。

## Approaches

- **A（已选）档位只调渲染旋钮**：res/maxPx/dof/bloom/sortHz；count 保持用户控制，切档零等待；数量上限等 M2 build 够快再说。
- **B（已否决）档位带数量上限**：切档 rebuild 几秒，自动档 fps 环断流，LRU key 和门禁全部按档重做；M2 回头看。

## 已定事项（用户拍板）

- 采用 A；count 上限 deferred 到 M2。

## 留给 builder（已决，2026-12-08 builder-check 后；均为我的调用）

- 模块边界：`tiers.js` 纯数据+纯函数（档位表、`clampQuality`、`sortHzFor`、`autoStep` reducer），零依赖可 `node --test` import；副作用留在 `renderer.js`（`setQuality` 只做查表+写 uniform，保持 `R.*` 面不变）和 `main.js`（状态+relayout）。
- sortHz：档位 Hz 取 v4 §7 数字（8/10/15/20），后端跟 `?backend` 走（M1.8 事）；生效链：主循环节流用“显式 `?sortHz` 优先否则档位值”，`R.sort(cam,time,hz=档位值)` 透传给 `sorter.update`；pipeline 内部 update 保持默认。
- 启动基准：首次 cloud 落地 + hero 固定后、wakeLoop 前，仅首启跑；1 次 warmup draw + 12 次计时 draw（不 readback，相对吞吐，SwiftShader 上 readback 主导耗时故只做相对比较）；均值 >22ms 从 initialQuality 降一档、<8ms 升一档；`?quality/?bench/?cover` 各有流程时跳过（`?quality` 固定档并关闭自动，v4 原文）。
- autoQuality：`tiers.js` 导出无状态 `autoStep({fps,elapsed,quality,lowFor,highFor,paused})`；`lowFor/highFor/lastAutoAt` 状态、`relayout/setScaleLabel` 副作用、`wakeLoop` 清零与 paused/hidden 短帧忽略全部保留在 main.js 现有代码路径。
- 用户开关：不新增 toggle；`features.dof/bloom`（`?dof=0/?bloom=0`）赢档位值（现状已成立，测试只 pin 住）；反向冲突不存在（没有显式 ON 开关）。
- `setQuality` 契约：只改数值+uniform，不 resize 不 reset；resize+reset 统一走现有 `relayout()` 路径（boot/autoQuality/手动一致）；测试断言单调 `setQuality` 不动 canvas/RT 尺寸。
- `setResolutionScale` 死代码不动（M1.7 再 spec）。
- 档位覆盖率矩阵与阻塞策略：**已定（用户 2026-12-08）：全矩阵阻塞**。
  `app-cover --quality` 跑 3 realm × q0–q3 @150k 全阻塞；q3 按 §2 主口径，
  q0–q2 按放宽口径（hole/thin 限取主口径 2× 与 §2 档位规则的较宽者）；
  density 取 shipped 默认（150k 下各 realm 固定，无需 pin）；mean 不 gate。
  全矩阵约 40 分钟，只在门禁时跑，日常用 `--realm/--quality` 抽测。
