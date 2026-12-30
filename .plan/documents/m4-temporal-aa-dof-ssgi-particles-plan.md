# M4 实施计划：时域抗锯齿 + 景深 + SSGI/SSR + GPU 粒子（v4 §M4 全量）

> 计划全文：`.plan/documents/splatlands-three-webgpu-migration-v4.md`（§7 档位表、§9 M4、§12 未决）。
> 交接现状：`.plan/HANDOFF.md`（M1–M3 全绿）。
> 执行开始时删除 plan 模式留下的旧副本 `.trae/documents/m4-temporal-aa-dof-ssgi-particles-plan.md`（本文件是唯一有效版本）。

---

## 0. 决策（已与用户拍板）

| # | 事项 | 决定 |
|---|---|---|
| 1 | M4 范围 | **v4 §M4 全量**：TRAA/TAAU + 自建 velocity、SMAA/FXAA 保底、屏幕空间 DOF、SSGI/SSR、GPU 粒子、OIT 实验 |
| 2 | 时域路线 | **按 v4 原文**：three `TRAANode`（renderScale=1）/ `TAAUNode`（renderScale<1）+ **自建 velocity**（静态 splat 用上一帧 viewProj 重投影；动画 splat 用上一帧时间重算位置，读 `anim.js` 常量表） |
| 3 | TAAU | **纳入**（时域上采样优于 plain scaling；v4 §7 档 2 本就写 "TAAU 0.67–1.0"） |
| 4 | 档位 | **新增档 4 Ascended**（2560×1440 / 300k / maxPx 64 / GPU 排序 30Hz / GTAO 1.0×16 样本 / 雾 32 步 / TRAA + SSGI + SSR）。**自动选档不升到 4**（`autoStep`/`benchTier` 上限保持 3），档 4 只能 `?quality=4` 或 UI 手动选 |
| 5 | SSR 材质 | **G-buffer 加第三个附件**（alpha 加权 roughness + metalness），沿用 M3.1 已验证的命名 / `setBlendMode` / `setClearColor` 纪律 |
| 6 | 静态 vs 运动 | 静态继续 **16 帧 Halton 累积**（cover / capture 口径不变）；时域 AA 只在**运动帧**生效；`viewMode > 0`（含 cover=4）**整条绕过** TAA / DOF / SSGI / SSR / 粒子 |
| 7 | OIT | **先量后定**（同 M3 三类绘制）：探针量收益，结论用门禁钉住 |
| 8 | 探针失败回退 | M4.0 探针证明 `TRAANode`/`TAAUNode` 不可用（深度纹理 / RTT beauty / 手动 jitter / 方向任一硬失败）→ **回退自建 TSL 时域 resolve**（`src/render/post/taa.js` 的自建分支），接口与门禁不变，结论写进 HANDOFF |
| 9 | 计划位置 | 本文件放 `.plan/documents/`（仓库已把 `.trae` 改名 `.plan`） |

---

## 1. 现状（已核对）

### 1.1 渲染链（`src/render/post/pipeline.js`）
- 链：`splatRT →(16× Halton)→ accumRT →(composite)→ compositeRT →(final)→ finalRT →(present)→ canvas`；显式 RT，**无 `RenderPipeline`/`PostProcessing`**（L39-48、L252-264）。
- 运动帧（`animate` 分支，L226-234）：`reset()` → G-buffer → `setJit(0,0)` → **单采样** splat → `uAccumScale=1` → fog → bloom。运动帧目前**没有任何时域/空间 AA**（只有 `final.js` 的 4-tap）。
- 静态帧（L235-246）：`accum.k<16` 逐帧加一个 Halton 样本，`uAccumScale=1/k`，k 到 16 冻结。
- 可选屏幕空间纹理走 `state.setScreenTextures({ao,fog,bloom})`，**纹理对象变化才重建 compMat**（L133-143）。
- `final.js`：`viewMode>0` 整体直通（L65）；4-tap 边缘 AA（L68-79）；像素画 8×8 Bayer + 16 色最近色（L89-105）。
- V 方向铁律：采样 RT 的全屏 quad 必须翻转 V（HANDOFF「注意事项」；`pipeline.js` L58-70）。

### 1.2 G-buffer（`src/render/gbuffer/gbuffer.js`）
- 半分辨率（`scale=0.5`）加性 MRT：`output=(Σa·n_view, Σa)` / `aux=(Σa·depth, a, 0, 0)`（**权重在 `.y`**）；RT 两张 texture 必须 `.name='output'/'aux'`；`mrtNode.setBlendMode('aux',{blending:MaterialBlending})` + `setClearColor('output'/'aux',0,0)`（L90-93）。
- resolve 用翻转 uv（L108-112）；深度无效/天空 → 1.0（L127-138）；GTAO 拷贝用**翻转 uv 几何**（L153）。
- 只画 surface 类（hero 约 22% 画面）；`splatNodes.js` 的 `variant:'gbuffer'`（L16-24、L61-72、L287-296、L330-339），深度是后端无关 window depth `f/(f−n)·(1+n/zv)`（L98-100）。
- `state.size()` 用 `renderer.getDrawingBufferSize()×scale`；`ensureAO(cam)` 只在相机变化时重建 AO 节点（`resolutionScale` 在创建时写死）。

### 1.3 门面 / 档位 / 应用
- `renderer.js`：`R.opts`（L79-95）；`applyScale()` **把 canvas 也设成缩放后尺寸**（`renderer.setSize(dw,dh,false)`，L141-149）——TAAU 必须解耦；`R.draw`（L310-408）按档位推 G-buffer / fog / bloom；`R.upload` 慢路径建/销毁 gbuffer（L254-258）。
- `tiers.js`：`TIERS` 4 行（`gbuf/aoSamples/aoRadius/aoScale/fog/fogSteps/bloomMip`）；`clampQuality` 0..3（L19-21）；`autoStep`/`benchTier` 上限 3；`RENDER_SCALE` [0.5,1.0]±0.05 + `scaleStep`。
- `main.js`：`Q`（L39-90）；帧循环 `loopBody`（L972-1069）、`autoScale`（L1041-1060）。
- `dev/pipe.js`：门禁页（`?gbuf/?ao/?fog/?bloomMip/?pa/?dith/?view/?scale`），`window.__pipe/__R/__cam`。
- `capture.mjs`：URL 钉 `gbuf=1&fog=1&bloomMip=1`、断言 `backend=webgpu`、**canvas-vs-finalRT PIN** + **finalMean 双边钉**（L134、L174-188、L219-224）。

### 1.4 three 0.187.0 节点事实（已读源码）
| 事实 | 出处 |
|---|---|
| `TRAANode(beautyNode, depthNode, velocityNode, camera)`；`updateBeforeType = FRAME`（必须进材质图才跑） | `examples/jsm/tsl/display/TRAANode.js:39,59` |
| beauty 尺寸取自 `beautyNode.isRTTNode ? .renderTarget : .passNode.renderTarget` → **裸 `texture()` 不行** | `TRAANode.js:357` |
| 深度：`copyTextureToTexture(depthNode.value, history.depthTexture)`，history depthTexture 的 `format/type` 取自 `depthNode.value` → **必须真 DepthTexture** | `TRAANode.js:403-404,445-446` |
| velocity：`velocityNode.load(closestPositionTexel).xy.mul(vec2(0.5,-0.5))`，texel 空间 = beauty 尺寸（**所有 buffer 必须同尺寸**） | `TRAANode.js:510-522` |
| 自动 jitter 只在 `builder.renderPipeline` 存在时挂 `OnBefore/AfterRenderPipeline` → **我们必须手动 `setViewOffset`/`clearViewOffset`** | `TRAANode.js:282,321,426-443` |
| `_velocityNode` 在 `setup()` 才赋值 → 手动 `setViewOffset` 前节点必须已 build | `TRAANode.js:448-456` |
| `TAAUNode` 同签名；**输出尺寸 = `renderer.getDrawingBufferSize()`**；`_jitterOffset` 由 `setViewOffset` 写 | `TAAUNode.js:49,320-349,390-392,478-495` |
| `convertToTexture` 对 `isTextureNode` 原样返回（不包 RTT）；`rtt(node,w,h,opts)` 才有 `isRTTNode`+`renderTarget` | `src/nodes/utils/RTTNode.js:44-146,365-371`（`three/tsl` 已导出） |
| `NodeMaterial.depthNode`（`setupDepth` 把 `depthNode` 赋给 `depth`）→ 全屏 quad 可写自定义深度；先例 `VisibilityBufferDrawingPipeline.js:714` | `src/materials/nodes/NodeMaterial.js:279,677-715` |
| `FXAANode(textureNode)`：纯 shader，`updateBefore` 只更新 `_invSize`（读 `textureNode.value.image`）；`setup` 用 `textureNode.uvNode || uv()`；要求 sRGB/LDR 输入 | `FXAANode.js:24,59-65,75-76` |
| `SMAANode(textureNode)`：内部 3 RT + `updateBefore` + `getTextureNode()` → 需拷贝 quad | `SMAANode.js:33,202,238,282` |
| `DepthOfFieldNode(textureNode, viewZNode, focusDistance, focalLength, bokehScale)`：内部 RT + `updateBefore` | `DepthOfFieldNode.js:35,232,277` |
| `SSGINode(beauty, depth, normal, camera)`：`projectionDepth(depthNode.sample(uv).r, near, far)` + `getViewPosition`；含 `depthNode.gather()` | `SSGINode.js:59,446,452,506` |
| `SSRNode(colorNode, depthNode, normalNode, { metalnessNode, roughnessNode, reflectNonMetals, camera, ... })` | `SSRNode.js:54-69` |
| `OITPassNode(scene, camera, options)` 是 `PassNode` 子类 | `OITPassNode.js:39,54,211,243` |
| `perspectiveDepthToViewZ` / `viewZToPerspectiveDepth` / `LessEqualDepth(3)` / `AlwaysDepth(1)` / `DepthTexture(w,h,type=UnsignedIntType,…,format=DepthFormat)` | `ViewportDepthNode.js:209,233`；`constants.js:343,359`；`textures/DepthTexture.js:28` |
| compute 模式：`storage(attr,'vec4',n)` + `Fn(...).compute(n,[1])` + `renderer.compute(kernel)`；**storage buffer ≤ 8** | `src/gen/bakeGPU.js:186-291`；HANDOFF |

---

## 2. M4 之后的目标渲染链

```
运动帧（animate=1，viewMode=0）
  taa.beginJitter()                        // 相机 setViewOffset 抖动；uJit=0
  G-buffer（半分辨，抖动）→ GTAO
  splat → splatRT（抖动，单采样）→ accumRT（uAccumScale=1）
  fog / bloom
  taa.endJitter()                          // 相机恢复未抖动，jitter index++
  velocity pass（未抖动投影）→ velAccRT → resolve → velRT（全内部分辨）
  composite → compositeRT（内部分辨）
  TAA resolve（TRAANode：内部分辨 / TAAUNode：canvas 尺寸）→ taaRT
  [dof2 / ssgi / ssr 按 surface 权重混合]（q4 / opt-in）
  final（AA 模式 tap|fxaa|smaa；TAA 开时跳过空间 AA）→ finalRT（= taaRT 尺寸）
  present → canvas

静态帧（animate=0）：不变（16 帧 Halton → composite → final → present）
viewMode>0：TAA / DOF / SSGI / SSR / 粒子全部绕过（cover 门禁 bit-identical）
```

尺寸约定（**M4.2 起**）：`canvas = 档位尺寸(baseW×baseH)`；`pipeline RT = base×renderScale`；`taaRT/finalRT` 在 TRAANode 下 = 内部分辨，在 TAAUNode 下 = canvas 尺寸。

---

## 3. 风险与既定解法（执行时照做）

1. **深度必须真 DepthTexture** → 新增「写深度 quad」（§4.1 代码）。**WebGPU 校验规则：`depthWriteEnabled=true` 时 `depthCompare` 不能是 `always`** → 用 `LessEqualDepth` + 渲染前把深度清成 1.0（所有 d∈[0,1] 都通过）。深度纹理必须**全内部分辨**（TRAA 假设所有 buffer 同尺寸），从半分辨 `depthRT` 用 **`.load(ivec2)` 最近邻**上采样（不要双线性，避免剪影处造出中间深度）。
2. **beauty 必须 RTTNode** → 方案 A（默认）：`rtt(texture(compositeRT.texture), W, H)` 镜像拷贝（与 `bloom.js` 同款）。方案 B（fast-follow）：`const b = texture(compositeRT.texture); b.isRTTNode = true; b.renderTarget = compositeRT;` 省一次拷贝，但依赖 TRAANode 只读这两个字段——**探针里 A/B 都验，B 通过才用**。
3. **手动 jitter 顺序**：`beginJitter()` → G-buffer + splat（抖动）→ `endJitter()` → velocity（**必须未抖动投影**）→ resolve。节点必须先 build（预热一帧）才能调 `setViewOffset`（`_velocityNode` 在 `setup()` 才赋值）。TAA 帧把 `uJit` 置 0，避免双重抖动。
4. **velocity 方向不要推导，实测钉死**：TRAA 在 beauty texel 空间 `load` velocity，而我们的 RT 是 top-first、beauty 又经过 rtt 镜像，行映射与 y 符号**必须实测**。实现时给 resolve 留两个调试开关 `uVelFlipY` / `uVelFlipRow`（默认取实测正确值），门禁断言「正确组合通过、另外三种组合必须失败」。
5. **低覆盖率区降历史权重**（v4 风险条款）：resolve 时对低权重像素放大 velocity 幅度（TRAA 的 `motionFactor` 会把 `currentWeight` 推向 1），用 Limgrave 雨景 A/B 定阈值；开关 `R.opts.taaHistoryKill`。
6. **TAAU 需要 canvas / 内部分辨解耦**：`applyScale()` 改为 canvas 保持档位尺寸；`present()` 采样 finalRT 自动双线性上采样（静态帧 scale<1 时就是双线性放大，可接受）。**capture.mjs 的 PIN 在 scale=1 下不变**（canvas 与 finalRT 同尺寸），只在 `?scale<1` 时语义变化 → 在 `taa.mjs` 里补一条 scale<1 的 PIN 断言。
7. **viewMode>0 全绕过**：保证 cover（viewMode 4）逐带 bit-identical（沿用 `fog.mjs` 的 `cover-ignores-fog` 口径）。
8. **MRT 第三附件**：命名 `'mat'` + `setBlendMode` + `setClearColor`；输出 `vec4(a·rough, a·metal, a, 0)`（**权重在 `.z`**）；resolve 有效位必须 == 权重位（新增不变量断言）。
9. **SSGI 的 `depthNode.gather()`**：DepthTexture gather 在本后端可能不支持 → 探针先验；不支持则给 SSGI 喂颜色纹理深度，history depth 仍用真 DepthTexture。
10. **SwiftShader 成本**：每个新增 pass 在门禁里记录耗时；`baselines/bench.json` 收口时重刷。
11. **compute storage buffer ≤ 8**：粒子 kernel 只用 2–3 个 buffer。
12. **动画 wrap 跳变**（rain mode 2 / ember mode 3 在 y 方向 wrap）：prev 位置可能跨 wrap → velocity 极大 → TRAA 判为快运动（`currentWeight→1`），正好避免鬼影；不要"修正"它。

---

## 4. 子里程碑（按序，前一个不绿不进下一个）

### M4.0 探针：TRAANode / TAAUNode 可行性
**新增** `tests/visual/taa-probe.mjs`（必要时扩 `dev/min.js` / `dev/probe.js`），逐项断言：
1. `depth-write-quad`：写深度 quad 的 color 镜像 == G-buffer `depthRT`（证明 `material.depthNode` 生效），RT 的 `depthTexture` 存在且 `depthFunc=LessEqualDepth` 不报 validation error。
2. `traa-minimal`：velocity 全零 + 相机静止 → 输出 vs 输入 L1 < 0.01，无 pageerror / WebGPU validation error。
3. `traa-jitter-manual`：build 后 `setViewOffset`/`clearViewOffset` 可调；`camera.projectionMatrix` 变化、jitter index 递增。
4. `taau-output-size`：`TAAUNode` 输出 RT 尺寸 == `renderer.getDrawingBufferSize()`。
5. `velocity-orientation`：平移相机两帧，四种 `(flipY, flipRow)` 组合里**只有一种**让重投影方向正确（对照组必须失败）。
6. `ssgi-gather`：SSGI 喂真 DepthTexture 不报 validation error。

**回退判据（写死）**：1/2/3/5 任一失败 → 自建 resolve（§0-8）；4 失败 → TAAU 推迟（只做 TRAA + plain scaling）；6 失败 → SSGI 改喂颜色纹理深度。

---

### M4.1 velocity pass + TRAA（运动帧时域抗锯齿）

**改 `src/render/splat/splatUniforms.js`**（`Matrix4` 已在 import 里）：
```js
    /* M4 temporal AA: previous frame's view-projection (unjittered) and the
       previous animation time, so the velocity pass can reproject. */
    uPrevViewProj: uniform(new Matrix4()),
    uTimePrev: uniform(0),
```

**改 `src/render/splat/splatNodes.js`**（新增 `variant:'velocity'`）：
```js
  const isVelocity = variant === 'velocity';
  const vVel = varyingProperty('vec2', 'vSplatVel');
  // ... vertexNode 内，centerClip / clip 之后：
  let velNdc = null;
  if (isVelocity) {
    /* Previous centre: same anim table, previous time. Static splats keep
       their position, so this reduces to a pure camera reprojection. */
    const pPrev = animCenterNode(A.xyz, N4.w, Dp.x, u.uTimePrev, u.uAnimate).toVar('pPrev');
    const clipPrev = u.uPrevViewProj.mul(vec4(pPrev, 1)).toVar('clipPrev');
    /* centerClip is unjittered (uJit is added later), which is what the
       velocity pass wants. */
    velNdc = centerClip.xy.div(max(centerClip.w, 1e-4))
      .sub(clipPrev.xy.div(max(clipPrev.w, 1e-4))).toVar('velNdc');
  }
  // ... 末尾（isGBuffer 分支之后）：
  if (isVelocity) {
    vCol.assign(vec3(0));
    vVel.assign(velNdc);
    /* no class filter: every splat contributes velocity */
  }
  // ... 返回对象里追加：
  const velocity = {
    vel: Fn(() => {
      const a = gbufferAlpha();               // 复用 kernelAlphaNode(r2, cutoff) * vAlpha
      return vec4(vVel.mul(a), a, float(0));  // 权重在 .z
    })()
  };
  return { vertexNode, fragmentNode, gbuffer, velocity, varyings: { ... } };
```
> 注意：`velocity` 分支**不要**加 `uJit`（TAA 帧 jitter 由相机 view offset 提供；velocity 必须在未抖动相机下渲染），也**不要**做 `isSurface` 过滤。

**新增 `src/render/post/velocity.js`**（仿 `gbuffer.js`）：
```js
import { Fn, vec2, vec3, vec4, float, texture, varyingProperty, positionGeometry, select, max, uniform } from 'three/tsl';
import { RenderTarget, NodeMaterial, Scene, Mesh, BufferGeometry, BufferAttribute,
  OrthographicCamera, HalfFloatType, CustomBlending, OneFactor, NoBlending, Matrix4 } from 'three/webgpu';

const WEIGHT_MIN = 0.02;

export function createVelocity(renderer, { geometry, nodes }) {
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array([-1,-1,0, 3,-1,0, -1,3,0]), 3));

  const material = new NodeMaterial();
  material.vertexNode = nodes.vertexNode;
  material.colorNode = nodes.velocity.vel;
  material.transparent = true;
  material.blending = CustomBlending;
  material.blendSrc = OneFactor; material.blendDst = OneFactor;
  material.blendSrcAlpha = OneFactor; material.blendDstAlpha = OneFactor;
  material.depthTest = false; material.depthWrite = false;
  material.forceSinglePass = true; material.fog = false;

  const accRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  const velRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });

  const uProjInv = uniform(new Matrix4());      // 未抖动 projectionMatrixInverse
  const uCamWorld = uniform(new Matrix4());     // camera.matrixWorld
  const uPrevViewProj = uniform(new Matrix4());
  const uFlipY = uniform(0);                    // 探针用：方向组合
  const uFlipRow = uniform(0);
  const uHistoryKill = uniform(0);              // 低覆盖率放大 velocity

  const vFlip = varyingProperty('vec2', 'vVelUv');
  const resolveVert = Fn(() => {
    vFlip.assign(vec2(positionGeometry.x.mul(0.5).add(0.5), float(0.5).sub(positionGeometry.y.mul(0.5))));
    return vec4(positionGeometry, 1);
  })();
  const resolveMat = new NodeMaterial();
  resolveMat.vertexNode = resolveVert;
  resolveMat.depthTest = false; resolveMat.depthWrite = false;
  resolveMat.transparent = true; resolveMat.blending = NoBlending;   // 有效位写 alpha
  resolveMat.colorNode = Fn(() => {
    const s = texture(accRT.texture, vFlip).toVar('velAcc');
    const w = s.z;                                  // 权重在 .z（不是 .a）
    const valid = w.greaterThan(WEIGHT_MIN).toVar('velValid');
    const v = s.xy.div(max(w, 1e-4)).toVar('velRaw');
    /* 天空 / 无效像素：把 depth=1.0 的远点重投影到上一帧，得到纯相机 velocity，
       否则相机旋转时天空会被历史拖影。 */
    const ndc = vec2(positionGeometry.x, positionGeometry.y).toVar('velNdc');
    const vp = uProjInv.mul(vec4(ndc, 1.0, 1.0)).toVar('velView');
    const world = uCamWorld.mul(vec4(vp.xyz.div(vp.w), 1.0)).xyz.toVar('velWorld');
    const pc = uPrevViewProj.mul(vec4(world, 1.0)).toVar('velPrevClip');
    const sky = ndc.sub(pc.xy.div(max(pc.w, 1e-4))).toVar('velSky');
    const out = select(valid, v, sky).toVar('velOut');
    out.assign(select(uFlipY.greaterThan(0.5), vec2(out.x, out.y.negate()), out));
    /* 低覆盖率 → 放大 velocity，让 TRAA 的 motionFactor 把历史权重压到 0 */
    out.mulAssign(float(1).add(uHistoryKill.mul(float(1).sub(clamp(w, 0, 1)))));
    return vec4(out, select(valid, float(1), float(0)), float(0), float(1));
  })();
  ...
  return {
    targets: { acc: accRT, vel: velRT }, material, u: { uProjInv, uCamWorld, uPrevViewProj, uFlipY, uFlipRow, uHistoryKill },
    setSize(w, h) { for (const t of [accRT, velRT]) if (t.width !== w || t.height !== h) t.setSize(w, h); },
    render(cam, { prevViewProj, inW, inH }) {
      uProjInv.value.copy(cam.projectionMatrixInverse);
      uCamWorld.value.copy(cam.matrixWorld);
      uPrevViewProj.value.copy(prevViewProj);
      renderer.setRenderTarget(accRT); renderer.setClearColor(0x000000, 0); renderer.clear();
      renderer.render(scene, cam);
      renderer.setRenderTarget(velRT); renderer.clear();
      renderer.render(resolveScene, ortho);
    },
    dispose() { /* materials + RTs + geo */ }
  };
}
```
> `uFlipRow` 的实现：把 `vFlip.y` 换成 `1 - vFlip.y` 采样 `accRT`（仅探针期打开，定值后删掉开关或保留为 dev 开关）。

**新增 `src/render/post/taa.js`**：
```js
import { Fn, vec2, vec4, float, texture, varyingProperty, positionGeometry, rtt } from 'three/tsl';
import { RenderTarget, NodeMaterial, Scene, Mesh, BufferGeometry, BufferAttribute, OrthographicCamera,
  HalfFloatType, NoBlending, DepthTexture, LessEqualDepth } from 'three/webgpu';
import { TRAANode } from 'three/addons/tsl/display/TRAANode.js';
import { TAAUNode } from 'three/addons/tsl/display/TAAUNode.js';

export function createTAA(renderer, { camera, compositeRT, gbDepthRT, velRT, W, H }) {
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array([-1,-1,0, 3,-1,0, -1,3,0]), 3));

  /* 1) 真 DepthTexture：把 G-buffer 的 window depth 写进深度附件（全内部分辨，
        最近邻上采样）。colorNode 同时输出同一深度，门禁用它验证 depthNode 生效。 */
  const depthRT = new RenderTarget(W, H, { depthBuffer: true, depthTexture: new DepthTexture(W, H) });
  const vFlip = varyingProperty('vec2', 'vTaaUv');
  const vert = Fn(() => {
    vFlip.assign(vec2(positionGeometry.x.mul(0.5).add(0.5), float(0.5).sub(positionGeometry.y.mul(0.5))));
    return vec4(positionGeometry, 1);
  })();
  const depthMat = new NodeMaterial();
  depthMat.vertexNode = vert;
  depthMat.depthTest = true;
  depthMat.depthWrite = true;
  depthMat.depthFunc = LessEqualDepth;        // WebGPU: depthWrite 时不能 always
  depthMat.transparent = true; depthMat.blending = NoBlending;
  depthMat.colorNode = Fn(() => vec4(texture(gbDepthRT.texture, vFlip).r, 0, 0, 1))();
  depthMat.depthNode = Fn(() => {
    const hw = gbDepthRT.width, hh = gbDepthRT.height;
    const t = vFlip.mul(vec2(hw, hh));
    return texture(gbDepthRT.texture).load(vec2(t.x, t.y).toIvec2()).r;   // 最近邻
  })();

  /* 2) beauty 必须是 RTTNode（TRAANode.updateBefore 读 .renderTarget） */
  const beauty = rtt(texture(compositeRT.texture), W, H, { type: HalfFloatType });
  const depthNode = texture(depthRT.depthTexture);
  const velocityNode = texture(velRT.texture);
  let node = null;      // new TRAANode(beauty, depthNode, velocityNode, camera) | TAAUNode
  /* 3) 拷贝 quad：节点只有进了材质图才会跑 updateBefore（与 GTAO/Bloom 同坑） */
  const outRT = new RenderTarget(W, H, { type: HalfFloatType, depthBuffer: false });
  let copyMat = null;
  ...
  return {
    targets: { depth: depthRT, out: outRT },
    get node() { return node; },
    ensure(mode) { /* 'traa' | 'taau'；mode 变化才重建 node + copyMat */ },
    beginJitter(inW, inH) { node.setViewOffset(inW, inH); },
    endJitter() { node.clearViewOffset(); },
    render() {
      /* 写深度（先清成 1.0） */
      renderer.setRenderTarget(depthRT); renderer.clear();
      renderer.render(depthScene, ortho);
      /* resolve：引用 node 触发 updateBefore，输出到 outRT */
      renderer.setRenderTarget(outRT); renderer.clear();
      renderer.render(copyScene, ortho);
    },
    reset() { /* 历史失效：重建 node（尺寸变化时 TRAANode 自己会 copyTextureToTexture 播种） */ },
    dispose() { /* node.dispose() + RTs + materials */ }
  };
}
```
> `copyMat.colorNode = node`（直接引用节点）或 `vec4(node, 1)`；输出 RT 用**翻转 uv** 采样（与 bloom/GTAO 同款，方向由 M4.0 探针钉死）。

**改 `src/render/post/pipeline.js`**（`render(args)` 增 `taa` / `velocity`）：
```js
      if (animate) {
        state.reset();
        if (taa) taa.beginJitter(tw, th); else setJit(0, 0);
        drawGBuffer();
        drawSplat();
        addIntoAccum();
        compU.uAccumScale.value = 1;
        if (taa) taa.endJitter();
        if (velocity) velocity.render(cam, { prevViewProj: taa.prevViewProj, inW: tw, inH: th });
        drawFog(1);
        drawBloom(1);
      }
      /* composite 之后：TAA / dof2 / ssgi / ssr 串在 composite → final 之间；
         viewMode>0 时全部跳过（compU.uViewModeC > 0）。 */
```

**改 `src/render/renderer.js`**：
```js
    opts: { /* ... */ taa: undefined, taaMode: null, taaHistoryKill: 0,
            aaMode: 'tap', dof2: undefined, ssgi: undefined, ssr: undefined,
            ssgiStrength: 1, ssrStrength: 1, particles: undefined },
```
- `R.draw`：`useTaa = (R.opts.taa === 1) || (R.opts.taa === undefined && spec.taa)`；`mode = R.opts.taaMode || (R.renderScale < 1 ? 'taau' : 'traa')`（档位 `spec.taa` 为 `'traa'|'taau'|0` 时以档位为准，`renderScale` 决定实际模式）；
- prev 记账：每帧 `taa.prevViewProj = proj(未抖动) × view`；`u.uTimePrev.value = 上一次 draw 的 time`；`moved / reset / resize / setQuality / upload` 时把 prev 置为当前（避免伪造 velocity）；
- `R._taa` / `R._velocity` dev handle；
- TAA 帧 `u.uJit.value.set(0, 0)`。

**改 `src/render/tiers.js`**：每行加 `taa`（q0/q1 `0`；q2 `'taau'`；q3 `'traa'`）。
**改 `dev/pipe.js`**：`?taa=0|1`、`?taaMode=traa|taau`、`?vel=1`（导出 velocity PNG 供目检）。

**门禁 `tests/visual/taa.mjs`（新建）**
| 断言 | 口径 |
|---|---|
| `static-path-unchanged` | 静态 16 帧 `finalMean` 与 M3 记录一致（±0.0005） |
| `taa-off-identical` | `?taa=0` 运动帧 == 现状单采样（L1 < 0.001） |
| `traa-static-converges` | 相机静止 + `animate=1`，连续 8 帧后相邻帧 L1 < 0.002 |
| `camera-motion-no-ghost` | 平移相机 2 帧：输出与「当前帧单采样」的 L1 < 与「上一帧」的 L1 |
| `velocity-orientation` | 四种 `(flipY, flipRow)` 组合只有一种通过（对照组必须失败） |
| `velocity-weight-channel` | resolve 有效位数 == accRT 权重（`.z`）位数 |
| `depth-texture-valid` | 写深度 quad 的 color 镜像 == G-buffer depthRT；无 validation error |
| `cover-ignores-taa` | viewMode 4 逐带 bit-identical |
| `taau-output-size` | `?scale=0.6&taaMode=taau` 输出 RT == drawing buffer 尺寸 |
| `taau-differs-from-bilinear` | TAAU 输出 ≠ 简单双线性上采样（证明时域重建生效） |
| `scale-pin` | `?scale=0.6` canvas vs finalRT 均值差 ≤0.02 |
| `webgl-taa-off` | `?backend=webgl` 默认关 TAA，boot 不挂 |
| `no-pageerrors` | 无 pageerror / validation error |

---

### M4.2 TAAU + canvas / 内部分辨解耦
**改 `src/render/renderer.js`**：
```js
  const applyScale = () => {
    const dw = Math.max(1, Math.round(R.baseW * R.renderScale));
    const dh = Math.max(1, Math.round(R.baseH * R.renderScale));
    ensurePipe();
    pipe.setScaledSize(dw, dh);
    /* M4.2: canvas 保持档位尺寸（TAUU 需要 drawing buffer > 内部 RT），
       内部分辨只缩 pipeline RT；present() 采样 finalRT 自动双线性上采样。 */
    renderer.setSize(R.baseW, R.baseH, false);
    R.w = dw; R.h = dh; R.outW = R.baseW; R.outH = R.baseH;
  };
```
- `final` 的 `uRes` 改用输出尺寸（grain / 像素画的纹素尺度不变）。
- `R.coverRead` 仍读 accumRT（内部分辨，口径不变）。
- `tests/visual/capture.mjs`：scale=1 下 PIN 逻辑不变；补一条 note 说明 scale<1 的语义。
- `tests/visual/tiers-smoke.mjs`：renderScale 三项（halves-rt / survives-resize / clamps-max）复核 + 新增 `canvas-keeps-tier-size`。

---

### M4.3 SMAA / FXAA 保底（运动帧、TAA 关时）
**改 `src/render/post/final.js`**：
```js
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
// finalColorNode(u, ldrTex, uv, aaNode = null)：
//   aaNode 存在时用它替换 4-tap（aaNode 已经是 vec4 颜色）；viewMode>0 仍直通。
```
- FXAA：`fxaa(texture(ldrTex, uv))`——`textureNode.uvNode` 就是我们的翻转 uv，方向天然一致；要求 LDR/sRGB 输入（composite 输出已 gamma）。
- SMAA：内部 RT + `updateBefore` → 走独立拷贝 quad（`smaaNode` 引用进 `colorNode`），输出 `getTextureNode()` 再喂 final。
- `R.opts.aaMode`：`'tap' | 'fxaa' | 'smaa'`；`?aa=0/1` 保持旧语义（0 = 关 AA）。
- 像素画（`?pa=1`）与 `viewMode>0` 继续绕过。

**门禁**：`aa-mode-nonempty`（三模式都出图）、`fxaa-reduces-aliasing`（边缘梯度指标优于 tap）、`pixelart-bypasses-aa`、`viewmode-bypasses-aa`、`smaa-copy-orientation`（拷贝方向与 tap 一致）。

---

### M4.4 档 4 Ascended
**改 `src/render/tiers.js`**：
```js
export var TIERS = [
  { w: 640,  h: 360,  maxPx: 20, dof: 0.00, bloom: 0.00, sortHz: 8,  gbuf: 0, gbufScale: 0.5, aoSamples: 0,  aoRadius: 1.2, aoScale: 1.25, fog: 0, fogSteps: 0,  bloomMip: 0, taa: 0,      dof2: 0, ssgi: 0, ssr: 0, particles: 0 },
  { w: 960,  h: 540,  maxPx: 26, dof: 0.70, bloom: 0.05, sortHz: 10, gbuf: 0, gbufScale: 0.5, aoSamples: 0,  aoRadius: 1.2, aoScale: 1.25, fog: 0, fogSteps: 0,  bloomMip: 0, taa: 0,      dof2: 0, ssgi: 0, ssr: 0, particles: 2000 },
  { w: 1280, h: 720,  maxPx: 34, dof: 1.15, bloom: 0.10, sortHz: 15, gbuf: 1, gbufScale: 0.5, aoSamples: 4,  aoRadius: 1.2, aoScale: 1.25, fog: 0, fogSteps: 0,  bloomMip: 0, taa: 'taau', dof2: 0, ssgi: 0, ssr: 0, particles: 6000 },
  { w: 1600, h: 900,  maxPx: 42, dof: 1.50, bloom: 0.14, sortHz: 20, gbuf: 1, gbufScale: 0.5, aoSamples: 12, aoRadius: 1.2, aoScale: 1.25, fog: 1, fogSteps: 20, bloomMip: 1, taa: 'traa', dof2: 0, ssgi: 0, ssr: 0, particles: 12000 },
  { w: 2560, h: 1440, maxPx: 64, dof: 1.50, bloom: 0.14, sortHz: 30, gbuf: 1, gbufScale: 1.0, aoSamples: 16, aoRadius: 1.2, aoScale: 1.25, fog: 1, fogSteps: 32, bloomMip: 1, taa: 'traa', dof2: 1, ssgi: 1, ssr: 1, particles: 20000 }
];
export function clampQuality(q) { return Math.max(0, Math.min(4, q | 0)); }
/* autoStep / benchTier 的上限保持 3（自动不升档 4）；scaleTargetMs(4) = 16.7 */
```
- `gbuffer.js`：`state.scale` 可改（`setScale(s)`），改后 `ensureAO` 必须重建 AO 节点（`resolutionScale` 创建时写死）。
- `main.js`：`qInt('quality', null, 0, 4)`；`ui.js`：档位 seg 4→5 档。
- `tests/tiers.test.mjs`：单调性断言扩到 5 行 + `autoStep` 不升 4 + `benchTier` 不升 4。
- **档 4 不进 9-shot capture**（SwiftShader 2560×1440 极慢）：只跑 `tiers-smoke` q4 boot + `app-cover --quality 4` 少量帧。

---

### M4.5 屏幕空间 DOF（只作用于 surface）
**新增 `src/render/post/dof.js`**：
```js
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { perspectiveDepthToViewZ } from 'three/tsl';
// viewZ 由 G-buffer depth（window depth）反推：
const viewZ = perspectiveDepthToViewZ(texture(gbDepthRT.texture, uv).r, uNear, uFar);
const node = dof(texture(compositeRT.texture), viewZ, uFocus, uFocalLength, uBokehScale);
// 拷贝 quad：colorNode = mix(原图, node, surfaceMask * uStrength)
//   surfaceMask = G-buffer normalRT 的 alpha（有效位），volume 类不被带糊
```
- 保留现有 per-splat 顶点 DOF（`uDof`），两者叠加；`tiers.js` 的 `dof2` 仅 q4=1；`?dof2=1` 可强开。
- **门禁 `tests/visual/dof.mjs`**：`dof-off-identical`、`dof-surface-only`（volume 区域不变）、`dof-focus-band`（焦平面 CoC≈0）、`cover-ignores-dof2`、`no-pageerrors`。

---

### M4.6 SSGI + SSR（G-buffer 第三附件）
**改 `src/render/gbuffer/gbuffer.js`**：
```js
  const mrtNode = mrt({ output: output, aux: nodes.gbuffer.depth, mat: nodes.gbuffer.material });
  mrtNode.setBlendMode('aux', { blending: MaterialBlending });
  mrtNode.setBlendMode('mat', { blending: MaterialBlending });
  mrtNode.setClearColor('output', 0x000000, 0);
  mrtNode.setClearColor('aux', 0x000000, 0);
  mrtNode.setClearColor('mat', 0x000000, 0);

  const gRT = new RenderTarget(1, 1, { count: 3, type: HalfFloatType, depthBuffer: false });
  gRT.textures[0].name = 'output';
  gRT.textures[1].name = 'aux';
  gRT.textures[2].name = 'mat';
  const matRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  // resolve：s = texture(gRT.textures[2], vFlip)；权重在 .z
  //   valid = s.z > WEIGHT_MIN；rough = clamp(s.x / s.z, 0, 1)；metal = clamp(s.y / s.z, 0, 1)
  //   返回 vec4(rough, metal, select(valid,1,0), 1)
```
**改 `src/render/splat/splatNodes.js`**（gbuffer variant 内新增 varying 与输出）：
```js
  const vRough = varyingProperty('float', 'vSplatRough');
  const vMetal = varyingProperty('float', 'vSplatMetal');
  // vertex（isGBuffer 分支）：与 beauty 的 GGX 同源
  const matBase = mid.mul(4);
  const rough0 = clamp(u.uMatA.element(matBase), 0.08, 1.0);
  const wet = u.uMatA.element(matBase.add(2));
  vRough.assign(mix(rough0, rough0.mul(0.34), wet));
  vMetal.assign(clamp(u.uMatA.element(matBase.add(1)), 0, 1));
  // 导出：
  material: Fn(() => {
    const a = gbufferAlpha();
    return vec4(vRough.mul(a), vMetal.mul(a), a, float(0));   // 权重在 .z
  })()
```
**新增 `src/render/post/ssgi.js` / `ssr.js`**：
```js
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { ssr }  from 'three/addons/tsl/display/SSRNode.js';
// ssgi：ssgi(texture(compositeRT.texture), texture(gbDepthRT.texture), texture(normalRT.texture), cam)
// ssr ：ssr(texture(compositeRT.texture), texture(gbDepthRT.texture), texture(normalRT.texture),
//            { camera: cam, metalnessNode: texture(matRT.texture).g, roughnessNode: texture(matRT.texture).r,
//              reflectNonMetals: false })
// 各自拷贝 quad（内部 RT + updateBefore），输出按 surface 权重 / 覆盖率与 beauty 混合：
//   c = mix(c, c + gi.rgb * uGain, surfaceMask * uStrength)
```
- `R.opts.ssgi / ssr / ssgiStrength / ssrStrength`；`?ssgi=1 / ?ssr=1`；默认仅 q4。
- **门禁 `tests/visual/ssgi.mjs`**：`mat-attachment-weight`（resolve 有效位 == `.z` 权重位）、`mat-values-sane`（rough/metal ∈ [0,1]、有限）、`ssgi-off-identical`、`ssgi-surface-only`、`ssgi-not-overdark`（全帧均值下降 < 15%）、`ssr-metal-only`（非金属早退，金属像素才有反射增量）、`cover-ignores-ssgi`、`no-pageerrors`。

---

### M4.7 GPU 粒子（雨 / 余烬 / 尘）
**新增 `src/render/particles/particles.js`**：
```js
import { Fn, instanceIndex, storage, float, vec3, vec4, positionGeometry, uniform, sin, cos, fract, floor } from 'three/tsl';
import { StorageBufferAttribute, InstancedBufferGeometry, BufferAttribute, NodeMaterial, Mesh, Scene,
  CustomBlending, OneFactor } from 'three/webgpu';

export function createParticles(renderer, { count, kind }) {
  const posAttr = new StorageBufferAttribute(new Float32Array(count * 4), 4);   // xyz + seed
  const velAttr = new StorageBufferAttribute(new Float32Array(count * 4), 4);   // xyz + life
  const posRW = storage(posAttr, 'vec4', count);
  const velRW = storage(velAttr, 'vec4', count);
  const posRead = storage(posAttr, 'vec4', count).toReadOnly();
  const velRead = storage(velAttr, 'vec4', count).toReadOnly();
  const uDt = uniform(0), uTime = uniform(0), uBoxMin = uniform(new Vector3()), uBoxSize = uniform(new Vector3());

  const kernel = Fn(() => {
    const i = instanceIndex;
    const p = posRW.element(i).toVar('pP');
    const v = velRW.element(i).toVar('pV');
    p.xyz.addAssign(v.xyz.mul(uDt));
    /* 盒内 wrap（雨/余烬循环），保持粒子密度恒定 */
    const rel = p.xyz.sub(uBoxMin).div(uBoxSize);
    p.xyz.assign(uBoxMin.add(fract(rel).mul(uBoxSize)));
    posRW.element(i).assign(p);
    velRW.element(i).assign(v);
  })().compute(count, [1]);

  /* 渲染：instanced quad，vertex 读只读 storage，additive，depthTest=false */
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1,-1,0, 1,-1,0, 1,1,0, -1,1,0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.instanceCount = count;
  const material = new NodeMaterial();
  material.vertexNode = /* 读 posRead/velRead，屏幕空间展开固定像素尺寸 + 距离衰减 */;
  material.colorNode = /* 颜色 * alpha（uniform 调色） */;
  material.transparent = true; material.blending = CustomBlending;
  material.blendSrc = OneFactor; material.blendDst = OneFactor;
  material.depthTest = false; material.depthWrite = false; material.forceSinglePass = true; material.fog = false;
  return { update(dt, time, cam) { renderer.compute(kernel); }, mesh, dispose() { /* attrs + geometry + material */ } };
}
```
- **WebGPU-only**：`isGL` 时不创建（WebGL 无 compute）。
- `tiers.js` 的 `particles` 数量；`R.setParticles({kind, count})`；`main.js` 的 `?particles=0|1|rain|ember|dust` + bus `param{particles}`；**cover / bench / selftest 路径强制关**。
- **门禁 `tests/visual/particles.mjs`**：`particles-count`、`particles-move`（两帧位置变化）、`particles-off-identical`（关闭时 finalMean bit-identical）、`cover-ignores-particles`、`webgl-skips-particles`、`storage-buffer-count ≤ 8`、`no-pageerrors`。

---

### M4.8 OIT 实验（量后定）
**新增 `tests/visual/oit.mjs`**：`OITPassNode(scene, camera)` 探针接管 volume 类，量「降低排序频率后的视觉差 + 帧时间」。结论用断言钉住（`oit-not-worth-it` / `oit-adopted`），同 `overdraw.mjs` 的钉法。**默认预期**：与三类绘制同样不划算 → 记录不做。

---

### M4.9 收口
- `node tests/visual/capture.mjs --record`（TAA/DOF/SSGI/粒子都会改画面）+ **目检 PNG**；`baselines/bench.json` 重刷；`baselines/visual/thresholds.json` note 更新。
- 全门禁复跑（§6）。
- `.plan/HANDOFF.md` 更新：M4 完成表、门禁表、新增坑（写深度 quad + `LessEqualDepth` / RTT beauty / 手动 jitter 顺序 / velocity 权重在 `.z` + 方向实测 / canvas-内部解耦 / 第三附件 / SSGI gather / 粒子不进 cover）、未完成项改为 M5/M6。
- commit（建议 `feat(M4): temporal AA + velocity, TAAU, DOF, SSGI/SSR, GPU particles, tier 4`）。

---

## 5. 假设与决策（补充）

- **假设**：three 0.187.0 不升级；`three/addons/tsl/display/*.js`、`three/tsl` 的 `rtt`/`convertToTexture` 均由 package exports 支持（已核对）。
- **假设**：SwiftShader 上新增 pass 的耗时只记录、不设硬门禁（单机决策，v4 §2/§7）。
- **决策**：自动选档不升档 4；档 4 不进 9-shot capture（只 boot + 少量帧）。
- **决策**：粒子不进 `hash`、不进覆盖率口径、不进 cover / bench / selftest。
- **决策**：TAA / DOF / SSGI / SSR / 粒子在 `viewMode>0` 全部绕过。
- **决策**：M4 不动运行时 per-splat 阴影与 `?bake` 默认值切换。

---

## 6. 验证命令

```
npm test && npm run lint && npm run build
node tests/visual/taa-probe.mjs          # M4.0 探针（决定是否回退自建 resolve）
node tests/visual/taa.mjs                # M4.1 / M4.2 / M4.3
node tests/visual/tiers-smoke.mjs        # renderScale 复核 + q4 smoke
node tests/visual/capture.mjs            # 收口时 --record
node tests/visual/cover.mjs              # 覆盖率主门禁（口径不变）
node tests/visual/dof.mjs                # M4.5
node tests/visual/ssgi.mjs               # M4.6（含第三附件不变量）
node tests/visual/particles.mjs          # M4.7
node tests/visual/oit.mjs                # M4.8 决策证据
node tests/visual/gtao.mjs && node tests/visual/fog.mjs && node tests/visual/overdraw.mjs && node tests/visual/pixelart.mjs
npm run backend-check && npm run ui-check && node tests/visual/bake-smoke.mjs && node tests/visual/bake-compare.mjs && node tests/visual/smoke-app.mjs
```

---

## 7. 不在本轮范围

- 运行时 per-splat 阴影（需把光照从烘焙搬到着色器，会动所有视觉门禁）。
- `?bake` 默认从 `cpu` 切 `gpu`（HANDOFF 建议的下一步，独立小改动）。
- M5 内容/美术（叶簇、草地、水面、布料）与 M6（GPU 生成 / 排序上限）。
