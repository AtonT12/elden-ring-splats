/* pack.js — P1: pack a CPU cloud into the strided GPU-upload layout.
   Mirrors fillSplatBuffers (src/render/splat/splatBuffers.js): center/normal/
   color/extra(pha, ao, ori, matId) plus M2.1 alb (c0.rgb + mult) and wx
   (mossAmt, dustAmt, postMul, glowG), plus wpar (moss, wear, erosion, wetness)
   and bakeAux (localWet, noAO, shadow, dbl). No RNG, no three import. */
export function packCloud(cloud) {
  const n = cloud.count;
  const center = new Float32Array(n * 3);
  const normal = new Float32Array(n * 3);
  const color = new Float32Array(n * 3);
  const extra = new Float32Array(n * 4);
  const alb = new Float32Array(n * 4);
  const wx = new Float32Array(n * 4);
  const wpar = new Float32Array(n * 4);
  const bakeAux = new Float32Array(n * 4);
  center.set(cloud.pos.subarray(0, n * 3));
  normal.set(cloud.nor.subarray(0, n * 3));
  color.set(cloud.col.subarray(0, n * 3));
  alb.set(cloud.alb.subarray(0, n * 4));
  wx.set(cloud.wx.subarray(0, n * 4));
  wpar.set(cloud.wpar.subarray(0, n * 4));
  bakeAux.set(cloud.bakeAux.subarray(0, n * 4));
  for (let i = 0; i < n; i++) {
    extra[i * 4] = cloud.pha[i];
    extra[i * 4 + 1] = cloud.ao[i];
    extra[i * 4 + 2] = cloud.ori[i];
    extra[i * 4 + 3] = cloud.mat[i];
  }
  return { center, normal, color, extra, alb, wx, wpar, bakeAux, count: n };
}
