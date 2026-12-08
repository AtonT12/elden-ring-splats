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

## 留给 builder

- 启动基准的具体帧数/取均值方式；档位表数值照抄 v4 §7 q0–q3；q0–q2 的 2× 规则比较基准取 q2 同 count。
- `setResolutionScale` 死代码不动（M1.7 再 spec，reviewer M1 已记账）。
