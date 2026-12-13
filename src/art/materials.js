/* materials.js — stable material identities and render parameters. */

  var MAX_MATERIALS = 32;
  var DEFAULT_ROUGHNESS = 0.82;

  function clamp(v, lo, hi, fallback) {
    v = Number(v);
    if (!isFinite(v)) v = fallback;
    return v < lo ? lo : v > hi ? hi : v;
  }

  function normalize(mats) {
    var keys = Object.keys(mats || {});
    if (keys.length > MAX_MATERIALS) {
      throw new Error('materials exceed ' + MAX_MATERIALS + ' entries: ' + keys.length);
    }
    var byKey = {}, ids = {}, list = [];
    var params = new Float32Array(MAX_MATERIALS * 4);
    var flags = new Uint8Array(MAX_MATERIALS);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i], src = mats[key] || {};
      var emissive = src.emissive !== undefined ? src.emissive : (src.glow || 0);
      var rec = {
        id: i,
        key: key,
        color: src.color || '#808080',
        roughness: clamp(src.roughness, 0.05, 1, DEFAULT_ROUGHNESS),
        metalness: clamp(src.metalness, 0, 1, 0),
        wetness: clamp(src.wetness, 0, 1, 0),
        emissive: clamp(emissive, 0, 4, 0),
        wear: clamp(src.wear, 0, 1, 0),
        moss: clamp(src.moss, 0, 1, 0),
        erosion: clamp(src.erosion, 0, 1, 0),
        solid: !!src.solid,
        doubleSided: !!src.doubleSided,
        fx: clamp(src.fx, 0, 1, 0),
        detail: clamp(src.detail, 0, 1, 0),
        pass: src.pass === undefined ? undefined : src.pass
      };
      params[i * 4] = rec.roughness;
      params[i * 4 + 1] = rec.metalness;
      params[i * 4 + 2] = rec.wetness;
      params[i * 4 + 3] = rec.emissive;
      if (rec.solid) flags[i] |= 1;
      if (rec.doubleSided) flags[i] |= 2;
      byKey[key] = rec;
      ids[key] = i;
      list.push(rec);
    }
    var flagsF = new Float32Array(MAX_MATERIALS);
    for (var f = 0; f < MAX_MATERIALS; f++) flagsF[f] = flags[f];
    return { byKey: byKey, list: list, ids: ids, params: params, flags: flags, flagsF: flagsF };
  }

  function classifyPoint(rec, alpha, ani) {
    if (ani !== 0 && ani !== undefined && ani !== null) return 2;
    if (rec && rec.pass !== undefined && rec.pass !== null) return rec.pass;
    var key = rec && rec.key ? rec.key : '';
    if (key.indexOf('FAR') === 0) return 0;
    if (rec && (rec.solid || rec.doubleSided) && alpha >= 0.7) return 1;
    return 2;
  }

  export var materials = {
    MAX_MATERIALS: MAX_MATERIALS,
    normalize: normalize,
    classifyPoint: classifyPoint
  };

export { MAX_MATERIALS, normalize, classifyPoint };
