/* animNode.js — TSL mirror of `anim.js`. Reads the same ANIM table so the
   vertex shader and the CPU sort key stay identical. */
import { Fn, If, floor, sin, cos, float } from 'three/tsl';
import { ANIM } from './anim.js';

/* `pos` vec3 node, `ani`/`pha` float nodes, `time` float uniform node,
   `animate` float node (0/1). Returns a vec3 node. */
export function animCenterNode(pos, ani, pha, time, animate) {
  return Fn(() => {
    var p = pos.toVar('animP');
    var mode = ani.add(0.5).toInt().toVar('animMode');

    If(animate.greaterThan(0.5), () => {
      If(mode.equal(1), () => {
        var m = ANIM.mote;
        var f = time.mul(m.tRate).add(pha.mul(m.phScale));
        p.y.addAssign(f.sub(floor(f)).mul(m.rise).add(m.riseBias));
        p.x.addAssign(sin(time.mul(m.xRate).add(pha)).mul(m.xAmp));
        p.z.addAssign(cos(time.mul(m.zRate).add(pha.mul(m.zPh))).mul(m.zAmp));
      }).ElseIf(mode.equal(2), () => {
        var r = ANIM.rain;
        var v = p.y.sub(time.mul(r.fall)).add(pha.mul(r.phScale));
        p.y.assign(v.sub(floor(v.div(r.wrap)).mul(r.wrap)));
      }).ElseIf(mode.equal(3), () => {
        var e = ANIM.ember;
        var w = time.mul(e.sink).add(pha.mul(e.phScale));
        p.y.subAssign(w.sub(floor(w.div(e.wrap)).mul(e.wrap)));
        p.x.addAssign(sin(time.mul(e.xRate).add(pha)).mul(e.xAmp));
      }).ElseIf(mode.equal(4), () => {
        var fr = ANIM.frond;
        p.x.addAssign(sin(time.mul(fr.xRate).add(p.y.mul(fr.yScale)).add(pha)).mul(fr.xAmp));
      }).ElseIf(mode.equal(5), () => {
        var b = ANIM.bob;
        p.y.addAssign(sin(time.mul(b.yRate).add(pha)).mul(b.yAmp));
      }).ElseIf(mode.equal(6), () => {
        var lf = ANIM.leaf;
        var g6 = sin(p.x.mul(lf.gustFreq).add(p.z.mul(lf.gustFreq * 0.7)).sub(time.mul(lf.gustSpeed))).mul(0.5).add(0.5);
        var s6 = sin(time.mul(lf.rate).add(p.y.mul(lf.yScale)).add(pha.mul(6.2831853))).mul(pha).mul(float(0.35).add(g6.mul(lf.gustAmp)));
        p.x.addAssign(s6.mul(lf.xAmp));
        p.z.addAssign(s6.mul(lf.zAmp));
      }).ElseIf(mode.equal(7), () => {
        var gr = ANIM.grass;
        var g7 = sin(p.x.mul(gr.gustFreq).add(p.z.mul(gr.gustFreq * 0.7)).sub(time.mul(gr.gustSpeed))).mul(0.5).add(0.5);
        var s7 = sin(time.mul(gr.rate).add(pha.mul(6.2831853))).mul(pha).mul(float(0.30).add(g7.mul(gr.gustAmp)));
        p.x.addAssign(s7.mul(gr.xAmp));
        p.z.addAssign(s7.mul(gr.zAmp));
      }).ElseIf(mode.equal(8), () => {
        var cl = ANIM.cloth;
        var w8 = sin(time.mul(cl.rate).add(p.x.mul(cl.kx)).add(p.y.mul(cl.ky))).mul(pha).mul(cl.amp);
        p.x.addAssign(w8);
        p.z.addAssign(w8);
      });
    });

    return p;
  })();
}
