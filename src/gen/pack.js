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

/* Drop every zero-alpha point in place (hybrid mesh marks replaced splats
   alp=0): shift survivors down in each per-point array and shrink count.
   Arrays keep their (longer) capacity; consumers index with count only. */
export function compactCloud(cloud) {
  const n = cloud.count;
  const { pos, nor, col, rad, alp, ani, pha, ao, ori, alb, wx, wpar, bakeAux, mat, aoCPU, shCPU } = cloud;
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (alp[i] === 0) continue;
    if (j !== i) {
      const i3 = i * 3, j3 = j * 3, i4 = i * 4, j4 = j * 4;
      pos[j3] = pos[i3]; pos[j3 + 1] = pos[i3 + 1]; pos[j3 + 2] = pos[i3 + 2];
      nor[j3] = nor[i3]; nor[j3 + 1] = nor[i3 + 1]; nor[j3 + 2] = nor[i3 + 2];
      col[j3] = col[i3]; col[j3 + 1] = col[i3 + 1]; col[j3 + 2] = col[i3 + 2];
      rad[j] = rad[i]; alp[j] = alp[i]; ani[j] = ani[i]; pha[j] = pha[i];
      ao[j] = ao[i]; ori[j] = ori[i]; mat[j] = mat[i];
      alb[j4] = alb[i4]; alb[j4 + 1] = alb[i4 + 1]; alb[j4 + 2] = alb[i4 + 2]; alb[j4 + 3] = alb[i4 + 3];
      wx[j4] = wx[i4]; wx[j4 + 1] = wx[i4 + 1]; wx[j4 + 2] = wx[i4 + 2]; wx[j4 + 3] = wx[i4 + 3];
      wpar[j4] = wpar[i4]; wpar[j4 + 1] = wpar[i4 + 1]; wpar[j4 + 2] = wpar[i4 + 2]; wpar[j4 + 3] = wpar[i4 + 3];
      bakeAux[j4] = bakeAux[i4]; bakeAux[j4 + 1] = bakeAux[i4 + 1]; bakeAux[j4 + 2] = bakeAux[i4 + 2]; bakeAux[j4 + 3] = bakeAux[i4 + 3];
      if (aoCPU) aoCPU[j] = aoCPU[i];
      if (shCPU) shCPU[j] = shCPU[i];
    }
    j++;
  }
  cloud.count = j;
  return cloud;
}
