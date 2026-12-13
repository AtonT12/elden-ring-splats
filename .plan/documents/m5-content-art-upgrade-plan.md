# M5 实施计划：内容/美术升级（v4 §M5 全量）

> 计划全文：`.plan/documents/splatlands-three-webgpu-migration-v4.md`（§2 门禁、§7 档位、§9 M5、§12 未决）。
> 交接现状：`.plan/HANDOFF.md`（M1–M4 全绿；M4 已 commit `e44f1ca` + `83b8408`；工作树里 `.plan/HANDOFF.md` 有未提交改动，收口时一并提交）。
> 执行开始时删除 plan 模式留下的旧副本 `.trae/documents/m4-temporal-aa-dof-ssgi-particles-plan.md`（M4 计划已在 `.plan/documents/`）。

---

## 0. 决策（已与用户拍板）

| # | 事项 | 决定 |
|---|---|---|
| 1 | M5 范围 | **v4 §M5 全量 6 项**：叶簇树冠（新 emitter + 风动画 mode 6）、风吹草地（mode 7 + gust 噪声）、shader 侧砖缝/风化（world-pos varying + triplanar）、分层视差山脊 + 云海、水面（平面 emitter + 动画法线 + SSR）、动态布料（顶点波） |
| 2 | 预算与基线 | **按 v4 执行**：新 emitter 走正常 `scene.emit` 配额（`weight`/`importance`），**每个新 emitter 必须过 §2 覆盖率门禁**；`baselines/hash.json` 在收口时重录（内容变更是有意的，v4 §2 的「hash 不变」约束只覆盖 M1.2/M2.1/M2c），并按 v4 §2 补 `hash2`（rad/alp/ao/ori/ani/pha）。**门禁阈值不动**；若覆盖率不过，先调 weight 配比（优先从 far / motes / rain / ash 等非 ROI emitter 借预算），不得放宽阈值；**配额硬线：新 emitter 总权重超15%必须先降 count/maxPx，再谈借预算**（`hash2`/`budget`/`emitter-cover` 口径不动） |
| 3 | 水面 SSR | **水面材质给金属度**（`metalness≈0.5` + 极低粗糙度），让它过 `ssr.js` 的金属 early-out；不动 SSR 节点、不重编译，`ssr-metal-only` 门禁语义不变 |
| 4 | 动画 mode 编号 | mode 6 = 叶簇风摆、mode 7 = 草地（+gust）、mode 8 = 布料顶点波（v4 只点名 6/7，布料用 8） |
| 5 | 动画 splat 的 draw class | 保持 `classifyPoint` 语义（`ani≠0 → class 2`）：叶簇/草地/布料动画后**退出 G-buffer**（不进 SSGI/DOF mask）。布料现在是无动画的 class 1，加波后变 class 2 → `gtao.mjs` 的 `surfFrac` / `overdraw.mjs` 的逐类分布 / `ssgi.mjs` 的 surface-only 期望值要同步更新 |
| 6 | 水面必须留在 surface 类 | 水面**不能用 anim mode**（那会让它变 class 2、退出 G-buffer/SSR）；「动画法线」在着色器里只扰动法线、不动中心。新材质需 `solid: true` + `a ≥ 0.7` + `metalness>0` |
| 7 | `pha` 语义扩展 | mode 6/7/8 用 `pha` 作**振幅权重**（0=根部/顶边，1=叶尖/草尖/自由边），不再当随机相位；这些 emitter 必须显式传 `phase`（`B.push` 的第 11 个参数），其它 mode 语义不变 |
| 8 | 云海 / 山脊 | emitter 侧实现：山脊在现有 `far` 之外加 1–2 层 `gen.farRidge`；云海是新 emitter，材质键以 `FAR` 开头（→ `classifyPoint` 判 class 0，不进 G-buffer、不参与 AO/阴影掩码） |
| 9 | shader 细节的档位 | 新增 `tiers.detail`（q0/q1/q2 = 0，q3/q4 = 1；默认 q3+ 开，q2 改关）+ `?detail=0|1` 强开/强关保留；fragment 侧 triplanar 在 SwiftShader 上不便宜，默认只在 q3+ 开 |
| 10 | `sortPosition` 第三镜像 | 重构为委托 `animCPU`（单一真源），`tests/phase5.test.mjs` 保持绿；新增 `tests/anim.test.mjs` 覆盖 mode 6/7/8 |

---

## 1. 现状（已核对）

### 1.1 生成层
- `src/gen/sample.js`：`makeCloud`（L11-128，`B.push(x,y,z,nx,ny,nz,matKey,rScale,aScale,anim,phase,mixKey,mixT)`）；`quotas(emitters,total)`（L168-191：`min` 先分配，剩余按 `weight × importance`）；`createBuilder`（L272-381：`B.rng = mulberry32(fnv1a(scene.id|seed|e.name|target))`、`B.shadow = !!e.shadow`、`B.aoDetail = e.zone==='hero'`、`e.fn(B,q,B.rng)`、`refill` ≤4 次、超额 trim、不足 `cloneRange`）；`finish()` 算 `hash`/`radHash`（L364-378）；`sortPosition`（L210-231，**第三份 mode 表**）。
- `src/gen/anim.js`：`ANIM` 表（mote/rain/ember/frond/bob）+ `animCPU(cloud,i,time,out)`（L13-51）；`src/gen/animNode.js`：`animCenterNode(pos,ani,pha,time,animate)` 读同一张表。
- `src/render/splat/sort.js`：GPU bin 节点用 `animCenterNode`（L21-32），CPU 路径用 `animCPU`（L119-131）→ **新 mode 必须同时进 `anim.js` 与 `animNode.js`**。
- `src/gen/pool.js` / `worker.js`：按 `scene.emit.length` 分配 indices、按序 splice（L12-78）→ **新 emitter 只要进 `scene.emit` 就自动被池化路径枚举**，无需注册。
- `tests/slow/budget.test.mjs`：75k × {aster, vesper} × 三 realm，**每个 emitter 产出必须在配额 ±3% 内**（quota=0 必须产出 0）。
- `tests/slow/baseline-hash.test.mjs`：fresh 150k build 的 `hash`/`radHash` 必须等于 `baselines/hash.json`（**M5 收口必须重录**）。
- `src/art/materials.js`：`MAX_MATERIALS = 32`；`normalize`（`params` = roughness/metalness/wetness/emissive，`flags` bit0=solid、bit1=doubleSided、`pass`）；`classifyPoint(rec, alpha, ani)`（L53-60：`ani≠0→2` → `pass` → `FAR*→0` → `solid||doubleSided && alpha≥0.7 → 1` → 否则 2）。
- `src/art/geometry.js`：`alloc / localRng / lds / sweep / erodedEllipsoid / ruinedWall / branchTree / spendSegs / scatter`（L291-301）。
- `src/art/sdf/index.js`（1943 行，三 realm）：`gen` 助手 `ellipsoid / volume / cylinder / cone / capsule / box / heightfield / skirt / farRidge / disc / arc / cloth`（L50-326）；erdtree `mats` 18 个（L687-706）、`emit` 13 个（ground/skirt/roots/trunk/boughs/canopy/grove/city/path/rubble/far/motes/banners，L707-981，权重和 114）；limgrave `mats` 19 个（L1163-1183，含 `WATER { r:0.115, a:0.55, wetness:1.0, roughness:0.16 }` 无 metalness、非 solid → **class 2**）、`emit` 12 个（含 `water`（3 个 `gen.disc` 池，L1384-1388）、`wetland`（含 `WET_GRASS` 胶囊）、`rain`（mode 2））；caelid `mats` 18 个（L1717-1736）、`emit` 11 个。
- `gen.farRidge(rng,n,R0,baseY,height,spread,seed,push,o)`（L267-283）、`gen.disc`（L286-293）、`gen.cloth(rng,n,cx,cy,cz,w,h,yaw,push,o)`（L310-326，`push(...)` 只传 7+2 个参数，**没有 anim/phase 通道**）。
- `src/gen/bakeTerms.js`：`HA/AO_W/SUN_T/GLOW/VARY/STRATA/BARK/WEATHER_NOISE`（shader 侧细节要复用同一套常量口径）。
- `src/gen/bakeGPU.js`：导出 `ihashNode` / `noise2Node`（L24-43，与 `core/noise.js` bit-exact 镜像）→ shader 侧细节**复用它们**，不要再写第三份噪声。

### 1.2 渲染层
- `src/render/splat/splatNodes.js`（M4 版，371 行）：`createSplatNodes({buffers, orderRead, u, legacy, variant})`；vertex 里 `p = animCenterNode(A.xyz, N4.w, Dp.x, u.uTime, u.uAnimate)`（L40）；材质表 `mid = int(clamp(Dp.w,0,31)+0.5)`、`uSolid/uDbl/uMatPass/uMatFar`（L62-64）；`Nf`（L68-74）；beauty 的雾/rim/GGX（L257-307，材质量 `matR/matG/matB` = roughness/metalness/wetness）；gbuffer 变体写 `vNrmView/vDepthP/vRough/vMetal`（L310-325）；velocity 变体（L45-56、L329-334）。
- **当前没有 world-position varying**；fragment 只有核 alpha（`fragmentNode` L344-358）→ 着色器侧细节要新增 varying。
- `src/render/splat/splatUniforms.js`：`uMatA`(4/material) / `uSolid` / `uDbl` / `uMatPass` / `uMatFar` / `uDrawClass` + `uTime/uAnimate/uPrevViewProj/uTimePrev` 等。
- `src/render/post/ssr.js`：`reflectNonMetals:false`（L102）、`metalnessNode = matRT.g`、`roughnessNode = matRT.r`、`maxDistance=30`（L104）、surface mask = G-buffer 法线 resolve 的 alpha（L113）。
- `src/render/tiers.js`：5 行（q0–q4），列含 `gbuf/gbufScale/aoSamples/fog/fogSteps/bloomMip/taa/dof2/ssgi/ssr/particles`。
- 门禁：`cover.mjs`（probe 路径，`dev/probe.html?...&only=coverage,warmup,sort`，150k vs `baselines/cover-legacy.json`，`gate.mjs` 的 `gateCheck`：`hole ≤ max(old×1.5, 0.003)`、`thin ≤ max(old×1.15, old+0.01)`）；`app-cover.mjs`（真 app 全矩阵）；`capture.mjs`（9 shot L1 + finalMean 双边 + PIN）；`gtao.mjs`（`surfFrac` 等）；`ssgi.mjs`（surface-only / `ssr-metal-only`）；`dof.mjs`；`overdraw.mjs`（逐类 cover/meanAlpha）。
- `dev/probe.js`：`cloud = await build(scene,'aster',count,null,{})`（L118）→ **emitter-only 门禁需要给 `build`/`createBuilder` 加一个 `opts.only`**。
- `src/main.js`：`cacheKey(realm,seed,count) = [realm,seed,count,bakePref,sunKey].join('|')`（L435-441）→ 任何影响生成内容的新开关必须进 key（HANDOFF 教训）。

---

## 2. 风险与既定解法

1. **配额挤占**：新 emitter 的 weight 会稀释 legacy emitter（erdtree 权重和 114 → 加 ~20 即 legacy 少 ~15%）。解法：新 emitter 预算优先从 **far / motes / rain / ash / rubble** 等非 ROI emitter 借；`cover.mjs` + `app-cover.mjs` 是仲裁者；**不许放宽阈值**。必要时用 `importance` 微调。**配额硬线：新 emitter 总权重超15%必须先降 count/maxPx，再借预算/调配比；`hash2`/`budget`/`emitter-cover` 口径不动。**
2. **点状色块**（v4 点名叶簇/草地）：新门禁 `tests/visual/emitter-cover.mjs` 用 `opts.only` 单独构建每个新 emitter，量 ROI `hole/thin/mean` + **speckle 指标**（低覆盖 + 高局部对比的像素占比）。
3. **hash / budget 门禁**：内容变更必然改 hash → 收口重录 `baselines/hash.json` 并新增 `hash2`；`budget.test` 的 ±3% 要求新 emitter **精确产出配额**（循环按 `alloc` 分配、不足用 `refill`、不靠 `cloneRange` 兜底）。
4. **draw class 迁移**：布料加动画 → class 1→2；水面升 class 2→1。`gtao.mjs`（`surfFrac`）、`overdraw.mjs`（逐类分布）、`ssgi.mjs`/`dof.mjs`（surface-only 期望）要按新分布更新期望值——**先量再改期望**，不要改 mask 逻辑。
5. **水面不能用 anim mode**（会变 class 2、退出 SSR/G-buffer）：动画法线走 `uMatFx`（材质表新列）在 vertex 里只扰动 `Nf`。
6. **三份 mode 表漂移**：`anim.js`（CPU）、`animNode.js`（TSL）、`sample.js` 的 `sortPosition`（legacy）——`sortPosition` 改为委托 `animCPU`；TSL 与 CPU 的边界语义逐字一致（HANDOFF 教训：`Math.round` vs `int(floor())`、clamp vs skip）。
7. **`pha` 语义变化**：mode 6/7/8 的 emitter 必须显式传 `phase ∈ [0,1]`；其它 mode 继续用 `[0,TAU)`。`B.push` 默认 `phase = B.rng()*TAU`——**不传就会拿到随机权重**（新 emitter 必须传）。
8. **shader 细节成本**：fragment triplanar = 3 次噪声；默认只在 q3+ 开（`tiers.detail`，q2 改关），`?detail=0|1` 保留强开/强关；`viewMode>0`（含 cover=4）**必须绕过**（cover 只读 alpha，但 capture/finalMean 会变 → 收口重录）。
9. **缓存键**：若加任何 M5 开关（`?detail`/`?m5` 之类），必须进 `cacheKey`；本次默认**不加内容开关**（v4 无此要求），只加渲染期开关（不进 key）。
10. **帧率成本**：叶簇/草地/云海会加排序与填充开销；以 §4 的 q3 真机帧率门禁 + SwiftShader 相对 thr 对比为准（见 §4/§5），`bench.json` 收口重刷。

---

## 3. 子里程碑（按序，前一个不绿不进下一个）

> 执行顺序（保帧率优先）：M5.0 基础设施 → M5.3 山脊云海 → M5.4 布料 → M5.1 叶簇 → M5.2 草地 → M5.5 水面 → M5.6 细节 → M5.7 收口（先低成本项，后高成本草地/水面/细节）。

### M5.0 基础设施（一次性，全部是低风险机械改动）
> **帧率预算**：低成本（基础设施：仅参数/镜像与门禁，不新增 emitter 与 fragment 工作量）。
**改 `src/gen/anim.js`**（表 + CPU 镜像）：
```js
export var ANIM = {
  mote: { /* 不变 */ }, rain: { /* 不变 */ }, ember: { /* 不变 */ },
  frond: { /* 不变 */ }, bob: { /* 不变 */ },
  /* mode 6 叶簇：风摆。pha = 振幅权重 (0=枝梗, 1=叶尖)。gust 用世界 xz 的行波，
     与 mode 7 共用同一套 gust 参数形状，保证整场景同呼吸。 */
  leaf:  { xAmp: 0.10, zAmp: 0.07, rate: 1.25, yScale: 0.60, gustFreq: 0.21, gustSpeed: 0.35, gustAmp: 0.85 },
  /* mode 7 草地：顺风倒伏。pha = 振幅权重 (0=根, 1=草尖)。 */
  grass: { xAmp: 0.16, zAmp: 0.11, rate: 2.10, gustFreq: 0.17, gustSpeed: 0.42, gustAmp: 1.00 },
  /* mode 8 布料：沿法线的行波。pha = 振幅权重 (0=顶边, 1=自由边)。 */
  cloth: { amp: 0.085, rate: 2.60, kx: 3.10, ky: 2.20 }
};
```
```js
  } else if (mode === 6) {
    var lf = ANIM.leaf;
    var g6 = 0.5 + 0.5 * Math.sin(x * lf.gustFreq + z * lf.gustFreq * 0.7 - time * lf.gustSpeed);
    var s6 = Math.sin(time * lf.rate + y * lf.yScale + ph * 6.2831853) * ph * (0.35 + g6 * lf.gustAmp);
    x += s6 * lf.xAmp; z += s6 * lf.zAmp;
  } else if (mode === 7) {
    var gr = ANIM.grass;
    var g7 = 0.5 + 0.5 * Math.sin(x * gr.gustFreq + z * gr.gustFreq * 0.7 - time * gr.gustSpeed);
    var s7 = Math.sin(time * gr.rate + ph * 6.2831853) * ph * (0.30 + g7 * gr.gustAmp);
    x += s7 * gr.xAmp; z += s7 * gr.zAmp;
  } else if (mode === 8) {
    var cl = ANIM.cloth;
    var w8 = Math.sin(time * cl.rate + x * cl.kx + y * cl.ky) * ph * cl.amp;
    /* 沿布面法线（世界 xz 近似，banner 朝向由 emitter 决定）位移 */
    x += w8; z += w8;
  }
```
> 布料的法线方向：`gen.cloth` 的法线是 `(sa - slope*ca, -dsy, ca + slope*sa)`；mode 8 只用 x/z 分量近似（`(sa, ca)` 方向），**emitter 侧把 banner 的 yaw 通过 `pha` 之外的方式传不进来** → 简化：mode 8 用世界 xz 的 `(sin, cos)` 固定方向（v1），M5.4 门禁只断言「有行波、振幅随 pha 线性、顶边不动」。

**改 `src/gen/animNode.js`**（TSL 镜像，逐字对齐）：
```js
      }).ElseIf(mode.equal(6), () => {
        var lf = ANIM.leaf;
        var g6 = sin(p.x.mul(lf.gustFreq).add(p.z.mul(lf.gustFreq * 0.7)).sub(time.mul(lf.gustSpeed))).mul(0.5).add(0.5);
        var s6 = sin(time.mul(lf.rate).add(p.y.mul(lf.yScale)).add(pha.mul(6.2831853))).mul(pha).mul(float(0.35).add(g6.mul(lf.gustAmp)));
        p.x.addAssign(s6.mul(lf.xAmp));
        p.z.addAssign(s6.mul(lf.zAmp));
      }).ElseIf(mode.equal(7), () => { /* 同构，读 ANIM.grass */ })
        .ElseIf(mode.equal(8), () => { /* 同构，读 ANIM.cloth */ });
```

**改 `src/gen/sample.js`**：`sortPosition` 改为委托（消除第三份表）：
```js
  function sortPosition(cloud, i, time, animate) {
    var out = [cloud.pos[i * 3], cloud.pos[i * 3 + 1], cloud.pos[i * 3 + 2]];
    if (!animate) return out;
    return animCPU(cloud, i, time, out);   // 单一真源；phase5 的 mode 1-5 断言继续成立
  }
```
（`sample.js` 需 `import { animCPU } from './anim.js'`。）

**改 `src/gen/sample.js` `createBuilder`**：加 `opts.only`（emitter-only 门禁用）：
```js
    var qs = quotas(scene.emit, target);
    if (opts && Array.isArray(opts.only) && opts.only.length) {
      /* 门禁用：只给指定 emitter 配额，其余强制 0（不改变 emitter 顺序与 RNG 流） */
      for (var qi = 0; qi < qs.length; qi++) {
        if (opts.only.indexOf(scene.emit[qi].name) < 0) qs[qi] = 0;
      }
    }
```
**改 `src/gen/sample.js` `finish()`**：加 `hash2`（v4 §2）：
```js
      B.hash2 = digestExtra(B);   // rad/alp/ao/ori/ani/pha（复用 digestRad 的 FNV 写法）
```

**改 `src/render/splat/splatUniforms.js`**：
```js
    /* M5 per-material effect id (0 none, 1 water ripple) + shader detail amount */
    uMatFx: uniformArray(new Float32Array(MAX_MATERIALS), 'float'),
    uMatDetail: uniformArray(new Float32Array(MAX_MATERIALS), 'float'),
    uDetail: uniform(0)
```
`setMaterialUniforms(u, table)` 同步填 `uMatFx`（`rec.fx || 0`）与 `uMatDetail`（`rec.detail || 0`）；`src/art/materials.js` 的 `normalize` 增 `fx` / `detail` 两个字段（`clamp(…,0,1,0)`）。

**改 `src/render/tiers.js`**：每行加 `detail`（q0/q1/q2 = 0，q3/q4 = 1；默认 q3+ 开，q2 改关，`?detail=0|1` 保留）；`src/render/renderer.js` 加 `R.opts.detail`（undefined=跟档，0/1 强制）+ `u.uDetail`；`dev/pipe.js` 加 `?detail=0|1`。

**门禁**：`tests/anim.test.mjs`（新，纯逻辑）：mode 6/7/8 的 CPU 语义（`pha=0` → 位移 0；位移随 `pha` 线性；gust 行波方向；mode 8 顶边不动）、`sortPosition` 与 `animCPU` 逐点相等、`ANIM` 表被 `animNode.js` import（源码断言）；`npm test` + `lint` + `build` 绿；**legacy 三 realm 的 `hash`/`radHash` 在 M5.0 后必须不变**（此阶段还没动 emitter）。

---

### M5.3 分层视差山脊 + 云海
> **帧率预算**：低成本（class 0 远景：以填充为主，不进 G-buffer，排序压力低）。
**改 `src/art/sdf/index.js`**：
- 现有 `far` emitter 扩层（保持 `flags.far === false` 早退）：
```js
        { name: 'far', weight: 6, fn: function (b, n, rng) {
            if (flags.far === false) return;
            var q = alloc([0.34, 0.26, 0.22, 0.18], n);
            gen.farRidge(rng, q[0], 44, -12, 20, 12, 219, b.push, { mat: 'FAR' });
            gen.farRidge(rng, q[1], 56, -13, 25, 16, 331, b.push, { mat: 'FAR' });
            gen.farRidge(rng, q[2], 74, -16, 32, 20, 409, b.push, { mat: 'FAR_DEEP' });
            gen.farRidge(rng, q[3], 96, -19, 42, 26, 517, b.push, { mat: 'FAR_DEEP' });
          } },
```
- 新 emitter `cloudsea`（材质键以 `FAR` 开头 → class 0）：
```js
        { name: 'cloudsea', weight: 3, fn: function (b, n, rng) {
            if (flags.far === false) return;
            for (var i = 0; i < n; i++) {
              var a = rng() * TAU, r = 26 + Math.pow(rng(), 0.7) * 70;
              var y = -7.5 + (rng() - 0.5) * 2.6 + 1.8 * C.noise2(Math.cos(a) * 2.1, Math.sin(a) * 2.1, 613);
              b.push(Math.cos(a) * r, y, Math.sin(a) * r, 0, 1, 0, 'FAR_CLOUD', 1, 1);
            }
          } },
```
材质：`FAR_CLOUD: { color: <per-realm 云海色>, r: 3.4, a: 0.05, noAO: true }`。

**门禁**：`emitter-cover.mjs --only far,cloudsea`；`overdraw.mjs`（class 0 占比上升）；`gtao.mjs`（FAR 不进 G-buffer，`surfFrac` 不变）；整云 `cover.mjs`；`capture.mjs --record` + 目检（山脊分层与云海朝向）。

---

### M5.4 动态布料（mode 8）
> **帧率预算**：低成本（现有布料 emitter 加顶点波，不新增 splat 数）。
**改 `src/art/sdf/index.js`**：`gen.cloth` / `gen.capsule` 的 `push(...)` 追加**可选** `o.anim` / `o.phase`（缺省不传 → 现有行为与 RNG 顺序不变）：
```js
    cloth: function (rng, n, cx, cy, cz, w, h, yaw, push, o) {
      o = o || {};
      ...
      for (var i = 0; i < n; i++) {
        ...
        if (o.anim === undefined) push(px, py, pz, nx * nl, ny * nl, nz * nl, mat);
        else push(px, py, pz, nx * nl, ny * nl, nz * nl, mat, 1, 1, o.anim, o.phase === 'v' ? v : o.phase);
      }
    }
```
erdtree `banners` emitter 改用 `{ mat: 'CLOTH', anim: 8, phase: 'v' }`（`v=0` 顶边 → `1` 自由边）；limgrave 的 `CLOTH`（城堡旗）同样接。

**门禁**：`anim.test`（mode 8 顶边不动、振幅 ∝ `pha`）；`emitter-cover.mjs --only banners`；**`gtao.mjs` 的 `surfFrac` 期望更新**（布料 class 1→2）、`ssgi.mjs`/`dof.mjs` 的 surface-only 仍成立（volume 像素 bit-identical）；整云 `cover.mjs`。

---

### M5.1 叶簇树冠（emitter + mode 6）
> **帧率预算**：低成本（新增 emitter 但权重受配额硬线约束，class 2）。
**改 `src/art/sdf/index.js`**（erdtree）：`mats` 加
```js
        LEAF_CLUSTER: { color: '#ffe08a', r: 0.062, a: 0.52, glow: 1.10, roughness: 0.55 },
```
`emit` 加（放在 `canopy` 之后）：
```js
        { name: 'leafClusters', weight: 5, fn: function (b, n, rng) {
            var groups = b.shared.tree.canopyGroups, sizes = [], i;
            for (i = 0; i < groups.length; i++) sizes.push(groups[i].rx * groups[i].rz);
            var cq = alloc(sizes, n);
            for (i = 0; i < groups.length; i++) {
              var g = groups[i], q = cq[i];
              for (var j = 0; j < q; j++) {
                var d = dir3(rng), k = 0.70 + rng() * 0.36;
                var cx = g.x + d[0] * g.rx * k, cy = g.y + d[1] * g.ry * k, cz = g.z + d[2] * g.rz * k;
                /* 一簇 5 片叶：每片一个 splat，phase = 振幅权重 (0=枝梗 → 1=叶尖) */
                for (var lf = 0; lf < 5; lf++) {
                  var w = lf / 4;
                  var ox = (rng() - 0.5) * 0.42, oy = (rng() - 0.5) * 0.30, oz = (rng() - 0.5) * 0.42;
                  b.push(cx + ox * (0.3 + w), cy + oy * (0.3 + w), cz + oz * (0.3 + w),
                    d[0], d[1] * 0.6 + 0.4, d[2], 'LEAF_CLUSTER', 0.85 + w * 0.3, 0.75 + w * 0.25, 6, w);
                }
              }
            }
          } },
```
> **预算精确性**：`alloc(sizes, n)` 的和必须等于 `n`（`alloc` 已保证），内层固定 5 片 → 产出 = `5 × Σcq[i]` ≠ `n`。**改为**：`var per = 5, cq = alloc(sizes, Math.floor(n / per)), extra = n - per * Σcq`（余数补到第一个 group），保证 `produced === n`（budget ±3%）。
> `dir3(rng, o)` 已存在于 `sdf/index.js`（L36）。

**门禁（方案B·每轮版，按影响裁剪）**：每轮必跑 `npm test`（含 `anim.test` mode 6）+ `lint` + `build` + `budget` + `emitter-cover.mjs --only leafClusters`（ROI hole/thin/mean + speckle）；按影响跑：mode 6 动画类加跑 `taa.mjs` 的 `camera-motion-no-ghost` 一项、`cover.mjs` 单 realm 50k 子集（erdtree）、`capture.mjs` 单 shot 抽查（erdtree-hero，不 `--record`）；叶簇保持 class 2、预期不动 G-buffer mask，`gtao/ssgi/dof` 按 mask 实测影响决定（surfFrac 意外变化才补跑，飘红记已知预期红、收口重标定，不打回当站）；**本轮不跑**整云 `cover.mjs` 3/3、`app-cover` 全矩阵、`capture --record` 9 shot 与 `overdraw` 全链——统一留 M5.7 收口版（§5）。

---

### M5.2 风吹草地（emitter + mode 7 + gust）
> **帧率预算**：高成本（大量小 splat：排序、overdraw 与填充压力最高，须先过 thr 相对对比）。
**改 `src/art/sdf/index.js`**：三 realm 各加材质（limgrave 复用现有 `WET_GRASS`）+ emitter：
```js
        { name: 'grass', weight: 6, fn: function (b, n, rng) {
            var tufts = [], i;
            G.scatter(rng, Math.max(8, Math.round(n / 14)), { cx: 0, cz: 0, radius: 13.0 }, {
              hfn: ground, slopeMin: 0.0, slopeMax: 0.42, density: 0.85
            }, function (x, z, y) { tufts.push([x, z, y]); return true; });
            var tq = alloc(new Array(tufts.length).fill(1), n);
            for (i = 0; i < tufts.length; i++) {
              var q = tq[i];
              for (var j = 0; j < q; j++) {
                var a = rng() * TAU, lean = 0.05 + rng() * 0.16, hgt = 0.20 + rng() * 0.34;
                var bx = tufts[i][0] + Math.cos(a) * 0.10 * rng(), bz = tufts[i][1] + Math.sin(a) * 0.10 * rng();
                var by = tufts[i][2];
                /* 一根草 = 3 个 splat（根/中/尖），phase = 振幅权重 */
                for (var s = 0; s < 3; s++) {
                  var w = s / 2;
                  b.push(bx + Math.cos(a) * lean * w, by + hgt * w, bz + Math.sin(a) * lean * w,
                    Math.cos(a) * 0.3, 0.95, Math.sin(a) * 0.3, 'GRASS', 1.0 - w * 0.35, 0.95 - w * 0.25, 7, w);
                }
              }
            }
          } },
```
> 同样要**精确产出 `n`**：`alloc(…, Math.floor(n/3))` + 余数补齐；`G.scatter` 的 `maxTries` 兜底保证 tufts 非空（`scatter` L255-289）。
> 材质：`GRASS`（erdtree `#6f7a45`、limgrave 复用 `WET_GRASS`、caelid `#5b4a36` 枯草），`r: 0.055, a: 0.90, roughness: 0.80`，**不加 solid/doubleSided**（保持 class 2）。

**门禁（方案B·每轮版，按影响裁剪）**：每轮必跑 `npm test`（含 `anim.test` mode 7）+ `lint` + `build` + `budget` + `emitter-cover.mjs --only grass`（**重点看 speckle**：草最易出点状色块）；按影响跑：mode 7 动画类加跑 `taa.mjs` 的 `camera-motion-no-ghost`（草地动画产生 velocity，验证无鬼影）、`cover.mjs` 单 realm 50k 子集（按本轮改动 realm 取一，erdtree/limgrave 均可）、`capture.mjs` 单 shot 抽查（不 `--record`）；草保持 class 2、预期不动 G-buffer mask，`gtao/ssgi/dof` 按 mask 实测影响决定（意外变化才补跑，飘红记已知预期红、收口重标定）；**本轮不跑**整云 `cover.mjs` 3/3、`app-cover` 全矩阵、`capture --record` 9 shot——统一留 M5.7 收口版（§5）。

---

### M5.5 水面（平面 emitter + 动画法线 + 金属度 → SSR）
> **帧率预算**：高成本（升 surface 进 G-buffer/SSR + fragment 法线扰动，须先过 thr 相对对比）。
**改 `src/art/sdf/index.js`（limgrave）**：
```js
        /* 升为 surface 类：solid + a ≥ 0.7 才进 G-buffer/SSR；metalness 让它过
           ssr.js 的 reflectNonMetals:false early-out；fx=1 开着色器侧涟漪法线。 */
        WATER: { color: '#6b8c91', r: 0.115, a: 0.74, wetness: 1.0, roughness: 0.12,
                 metalness: 0.5, solid: true, fx: 1 },
```
`water` emitter 升为平面（权重 3 → 5，保持三个池位，`gen.disc` 已是均匀面积分布）。

**改 `src/render/splat/splatNodes.js`**（vertex，`Nf` 之后、协方差之前）：
```js
    /* ---- M5 water ripple: perturb the shading normal only. Centres never
       move, so the splat keeps its draw class (surface) and its G-buffer /
       SSR / DOF mask. fx comes from the material table (uMatFx). ---- */
    const fx = u.uMatFx.element(mid).toVar('matFx');
    If(fx.greaterThan(0.5), () => {
      const wx = p.x.mul(1.7).add(u.uTime.mul(0.9)).toVar('waterWx');
      const wz = p.z.mul(1.9).sub(u.uTime.mul(0.7)).toVar('waterWz');
      const dx = sin(wx).mul(cos(wz.mul(0.8))).mul(0.10).toVar('waterDx');
      const dz = cos(wz).mul(sin(wx.mul(0.9))).mul(0.10).toVar('waterDz');
      Nf.assign(normalize(Nf.add(vec3(dx, float(0), dz))));
    });
```
> 只在 beauty 与 gbuffer 变体里需要（velocity 变体不关心法线）；`uMatFx` 为 0 的材质整段不执行（`If` 分支）。

**门禁（方案B·每轮版，按影响裁剪）`tests/visual/water.mjs`（新）**：`water-is-surface`（G-buffer valid 像素里水面区域出现）、`water-metal-enters-ssr`（SSR 信号只落在金属像素，`ssr-metal-only` 语义不变）、`water-ripple-animates`（`animate=1` 两帧着色不同但 `viewMode=3` 深度图不变 → 中心没动）、`water-static-identical`（`animate=0` 与 M4 记录一致）、`cover-ignores-water`（viewMode 4 bit-identical）；每轮必跑 `npm test` + `lint` + `build` + `budget` + `emitter-cover.mjs --only water`；**按影响跑（本里程碑动 mask 分布：水面升 class 1 进 G-buffer）**：`gtao.mjs`（`surfFrac` 上升）、`ssgi.mjs`（surface-only 仍成立）、`dof.mjs` 必跑，期望值变化若飘红先记已知预期红、不当站打回，M5.7 收口按最终 class 分布一次重标定；辅以 `cover.mjs` 单 realm 50k 子集与 `capture.mjs` 单 shot 抽查（均 limgrave，不 `--record`）；水面只扰动法线、中心不动，无 velocity 变化，故不加跑 `taa` ghost 一项；**本轮不跑**整云 `cover.mjs` 3/3、`app-cover` 全矩阵、`capture --record` 9 shot——统一留 M5.7 收口版（§5）。

---

### M5.6 shader 侧砖缝 / 风化（world-pos varying + triplanar）
> **帧率预算**：高成本（fragment triplanar 3 次噪声；默认 q3+ 开，探针先行，须先过 thr 相对对比）。
**改 `src/render/splat/splatNodes.js`**：
```js
  /* M5 shader detail (beauty only): per-vertex world position + per-material
     detail amount. The quad offset is converted back from pixel space so the
     fragment sees sub-splat world coordinates. */
  const vWorld = varyingProperty('vec3', 'vSplatWorld');
  const vDetail = varyingProperty('float', 'vSplatDetail');
  const vNrmW = varyingProperty('vec3', 'vSplatNrmW');
  // vertex（clip 之前）：
  const dView = vec3(offsetPx.x.div(focal.x).mul(depth), offsetPx.y.div(focal.y).mul(depth), float(0)).toVar('detailView');
  vWorld.assign(p.add(r0.mul(dView.x).add(r1.mul(dView.y)).add(r2.mul(dView.z))));
  /* M5.7 订正（M5.6 探针结论）：逐分量形式 vec3(dot(r0,d),dot(r1,d),dot(r2,d)) 是 R·d
     而非 Rᵀ·d（右采样误差 ~0.9、z 翻号），只有上面的矢量和形式正确——代码已按此修正。 */
  vDetail.assign(u.uMatDetail.element(mid).mul(u.uDetail));
  vNrmW.assign(Nf);
```
```js
  // fragment（beauty 变体，viewMode==0 且 vDetail>0）：
  If(u.uViewMode.equal(0).and(vDetail.greaterThan(0.001)), () => {
    const w = vWorld;
    const tri = abs(vNrmW);                       // triplanar weights
    const tw = tri.div(max(tri.x.add(tri.y).add(tri.z), 1e-4)).toVar('detTw');
    /* 复用 bakeGPU 的 bit-exact value noise（不要再写第三份） */
    const nXY = noise2Node(w.x.mul(3.1), w.y.mul(3.1), 911);
    const nYZ = noise2Node(w.y.mul(3.1), w.z.mul(3.1), 912);
    const nZX = noise2Node(w.z.mul(3.1), w.x.mul(3.1), 913);
    const n = nXY.mul(tw.z).add(nYZ.mul(tw.x)).add(nZX.mul(tw.y)).toVar('detNoise');
    /* 砖缝：世界 y 方向的周期性暗带 + 错缝 */
    const row = floor(w.y.mul(2.4));
    const seam = smoothstep(0.42, 0.5, abs(fract(w.y.mul(2.4)).sub(0.5))).toVar('detSeam');
    const brick = smoothstep(0.44, 0.5, abs(fract(w.x.add(w.z).mul(1.3).add(row.mul(0.5))).sub(0.5))).toVar('detBrick');
    const k = float(1).sub(seam.max(brick).mul(0.42)).mul(float(0.86).add(n.mul(0.28)));
    vCol.assign(vCol.mul(mix(float(1), k, vDetail)));
  });
```
> `vCol` 在 fragment 里是 varying（`fragmentNode` 目前只算 alpha）→ 细节要放在 `fragmentNode` 里改 `vCol`（`vec4(vCol, a)`）。`noise2Node` 从 `../../gen/bakeGPU.js` import（已导出）。**M5.6 triplanar 探针先行**（`dev/min.js`）：先只验 `vWorld` 方向（门禁 `detail-world-pos`：把 `vWorld` 直接当颜色输出，与 CPU 侧 splat 中心对照）；**vWorld方向不对就不进M5.6正式**（不落 triplanar/砖缝正式实现，先修 varying 方向或停在探针结论）。探针过后才进下方正式实现。
> 材质侧：`detail` 字段给 `STONE/STONE_DK/CLIFF/GROUND/CRUST/RUST` 等（`detail: 0.6~1.0`），其余 0。

**门禁（方案B·每轮版，按影响裁剪）`tests/visual/detail.mjs`（新）**：`detail-off-identical`（`?detail=0` 与 M4 记录 L1=0）、`detail-changes-frame`（开时 finalMean 变化 > 0）、`detail-seams-present`（边缘能量上升）、`detail-world-pos`（探针先行：vWorld方向不对就不进M5.6正式）、`cover-ignores-detail`（viewMode 4 bit-identical）、`detail-tier-gating`（q0/q1/q2 默认关，q3/q4 默认开；`?detail=1` 可强开低档、`?detail=0` 可强关保留）、`no-pageerrors` + 记录开/关帧时间（仍受 §4/§5 的 thr 相对对比与涨幅<10% 约束）；每轮必跑 `npm test` + `lint` + `build` + `budget`（本里程碑无新 emitter，`emitter-cover --only` 不适用）；按影响跑：`capture.mjs` 单 shot 抽查（开 detail 一 shot 目检砖缝，不 `--record`）、`cover.mjs` 单 realm 50k 子集仅作 `cover-ignores-detail` 的辅证（预期不变）；detail 只动 beauty、不动 mask/velocity，故 `gtao/ssgi/dof` 与 `taa` ghost 不跑；**本轮不跑** `capture --record` 9 shot、`app-cover` 全矩阵与收口全链——统一留 M5.7 收口版（§5）。

---

### M5.7 收口
> **帧率预算**：收口门禁（见 §4/§5：q3 真机 <33ms 目标 + SwiftShader thr 相对对比，涨幅<10%）。
> **门禁（方案B·收口版）**：慢门禁在此一次跑齐（§5 收口版全链：`cover` 3/3、`app-cover` 全矩阵、`capture --record` 9 shot、`bench` 重刷、`taa/aa/dof/ssgi/particles/oit/gtao/fog/overdraw/pixelart` 全链、`backend/ui/bake/smoke`）；中间站记下的已知预期红在此一次重标定（`hash`/`hash2`、`capture` 阈值、`gtao/ssgi/dof/overdraw` 期望按最终 class 分布更新），重标定后全链必须全绿才算收口。
- `node tests/visual/capture.mjs --record` + **目检三主图**；`baselines/visual/thresholds.json` note 更新。
- 重录 `baselines/hash.json`（含新 `hash2` 字段）+ `tests/slow/baseline-hash.test.mjs` 扩展断言 `hash2`；`tests/slow/budget.test.mjs` 全绿。
- `cover.mjs` 3/3、`app-cover`（q2+q3 主口径）、`gtao/fog/overdraw/pixelart/taa/aa/dof/ssgi/particles/oit` 全绿（`gtao`/`ssgi`/`dof`/`overdraw` 的期望值按新 class 分布更新）。
- `baselines/bench.json` 重刷。
- `.plan/HANDOFF.md` 更新：M5 完成表、门禁表、新增坑（`pha` 语义、动画→class 2、水面必须非 anim、`sortPosition` 委托、emitter-only 门禁、hash2）、未完成改 M6。
- commit（建议 `feat(M5): leaf clusters, grass, ridges/cloud sea, cloth wave, water SSR, shader detail`），并把工作树里已有的 `.plan/HANDOFF.md` 改动一并提交。

---

## 4. 假设与决策（补充）

- **假设**：three 0.187.0 不升级；`noise2Node`/`ihashNode` 可从 `src/gen/bakeGPU.js` 导入到 `splatNodes.js`（已导出，import 链只多 `bakeTerms`/`flags`）。
- **假设（已修订，保帧率优先）**：帧率门禁以 q3 真机为准——`animate=1` hero 镜头 <33ms 为目标；SwiftShader 不设绝对值门禁、只用相对值：改档前后 thr 对比，新增 emitter 后 thr 涨幅<10%（超线先降 count/maxPx 或关高成本项，不放宽门禁）。
- **决策**：配额硬线——新 emitter 总权重超15%必须先降 count/maxPx，再借预算/调配比；`hash2`/`budget`/`emitter-cover` 口径不动。
- **决策（方案B·分层门禁，用户已确认）**：M5 推进按两层跑门禁，不再每站跑慢门禁全链——①**每轮版**（§5）：每轮必跑 `npm test`/`lint`/`build` + `budget` + `emitter-cover --only 本轮emitter`；按影响跑：动 mask 分布（surface/volume class 迁移、`surfFrac` 变化）才跑 `gtao/ssgi/dof`，动画类（mode 6/7/8 等产生 velocity 的改动）加跑 `taa` ghost 一项（`camera-motion-no-ghost`），`cover` 只跑单 realm 50k 子集，`capture` 只跑单 shot 抽查（不 `--record`）。②**收口版**（§5）：慢门禁统一留 M5.7 收口一次跑齐——`cover` 3/3、`app-cover` 全矩阵、`capture --record` 9 shot、`bench` 重刷、`taa/aa/dof/ssgi/particles/oit/gtao/fog/overdraw/pixelart` 全链、`backend/ui/bake/smoke`。各里程碑门禁行已按此裁剪（M5.1/M5.2/M5.5/M5.6 见 §3 对应「门禁（方案B·每轮版…）」行）。
- **决策（方案B·预期红标记法）**：中间站阈值飘红若由本里程碑有意内容变更引起（新 emitter 稀释配额、class 分布迁移、`hash`/`hash2` 变化等），记为**已知预期红**（在 HANDOFF「已知问题」与门禁现状记：门禁名、期望 vs 实测、归属里程碑、收口重标定动作），**中间站不打回、不当站改阈值或重录基线**，M5.7 收口一次重标定；非预期红（页面错误/崩溃、与本里程碑改动无关的回归、`bit-identical` 类断言被意外打破）仍当站修，不得借方案B豁免。门禁阈值本身仍不动（收口重标定除外）。
- **决策**：不加 `?m5` 内容开关（v4 无此要求）；只加渲染期开关 `?detail=0|1`（不进 `cacheKey`）。
- **决策**：水面只做 limgrave（其它 realm 无水）；草地/叶簇按 realm 分别给材质。
- **决策**：云海/山脊走 emitter（class 0），不动 `skyNode.js`。
- **决策**：M5 不动运行时 per-splat 阴影、`?bake` 默认值、M6（GPU 生成 / 排序上限）。

---

## 5. 验证命令（方案B：每轮版 + 收口版）

### 5.1 每轮版（每个里程碑站必跑）

```
npm test && npm run lint && npm run build
node --test tests/slow/budget.test.mjs # 每轮必跑：75k budget（±3%）
node tests/visual/emitter-cover.mjs --only <本轮emitter>  # 如 leafClusters / grass / far,cloudsea / banners / water
node tests/visual/water.mjs            # M5.5 本轮专属（仅本里程碑）
node tests/visual/detail.mjs           # M5.6 本轮专属（仅本里程碑）
```

按影响跑（命中才跑，不命中不跑全链）：

```
# 动 mask 分布（surface/volume class 迁移、surfFrac 变化，如 M5.5 水面升 surface）才跑：
node tests/visual/gtao.mjs && node tests/visual/ssgi.mjs && node tests/visual/dof.mjs
# 动画类（mode 6/7/8 等产生 velocity 的改动）加跑 taa ghost 一项：
node tests/visual/taa.mjs              # camera-motion-no-ghost
# cover 只跑单 realm 50k 子集：
node tests/visual/cover.mjs --realm <R> --counts 50000
# capture 只跑单 shot 抽查（不 --record、不重录阈值）：
node tests/visual/capture.mjs --shot <S>
```

**已知预期红标记法（每轮版）**：中间站某门禁阈值飘红，若由本里程碑有意内容变更引起，记为已知预期红——在 `.plan/HANDOFF.md` 记门禁名、期望 vs 实测、归属里程碑、收口重标定动作；不打回当站、不当站改阈值/重录基线，收口一次重标定。`hash`/`hash2` 变化同法处理：中间站不重录 `baselines/hash.json`（`test:slow` 的 baseline-hash 断言因此飘红属预期红），M5.7 收口重录后恢复。非预期红（崩溃、页面错误、无关回归、`bit-identical` 意外被破）仍当站修。

### 5.2 收口版（M5.7 一次跑齐，慢门禁全链）

```
npm test && npm run lint && npm run build
npm run test:slow                      # 重录后 150k hash（含 hash2）+ 75k budget（±3%）
node tests/visual/emitter-cover.mjs --only leafClusters,grass,far,cloudsea,banners,water
node tests/visual/water.mjs            # M5.5 专属复跑
node tests/visual/detail.mjs           # M5.6 专属复跑
node tests/visual/cover.mjs            # §2 主门禁 3/3（阈值不动，收口重标定以最终分布为准）
npm run app-cover [--realm R] [--counts ..] [--quality 0,1,2,3]  # 全矩阵
node tests/visual/gtao.mjs && node tests/visual/fog.mjs && node tests/visual/overdraw.mjs && node tests/visual/pixelart.mjs
node tests/visual/taa.mjs && node tests/visual/aa.mjs && node tests/visual/dof.mjs && node tests/visual/ssgi.mjs && node tests/visual/particles.mjs && node tests/visual/oit.mjs
node tests/visual/capture.mjs --record # 9 shot 收口重录 + 目检三主图
# bench 重刷 + 改档前后thr对比 + q3帧率门禁：q3 animate=1 hero镜头<33ms（真机目标）；SwiftShader用相对值（改档前后thr对比，新增emitter后thr涨幅<10%）
npm run backend-check && npm run ui-check && node tests/visual/bake-smoke.mjs && node tests/visual/bake-compare.mjs && node tests/visual/smoke-app.mjs
```

收口完成后更新基线（`baselines/hash.json` 含 `hash2`、`baselines/visual/thresholds.json`、`baselines/bench.json`）并把中间站全部已知预期红一次重标定销账；收口版全链全绿才算 M5.7 完成。

---

## 6. 不在本轮范围

- 运行时 per-splat 阴影（架构级）。
- `?bake` 默认从 `cpu` 切 `gpu`。
- M6：GPU 生成 / 排序上限（4096→16384、分块 LOD）；OIT 已被 M4.8 实测否决，不重提。
- `present()` 改拷贝（见 HANDOFF「present 条」）。
