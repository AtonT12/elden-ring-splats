/* meshBuilder.js — independent indexed-mesh path for the hybrid renderer.
   Never touches the cloud RNG or src/gen/sample.js: its RNG stream is keyed
   under 'mesh|…' and every buffer lives here. */
import { C } from '../core/index.js';

export const MESH_SCHEMA = 2;

export const LAYER = { ROCK: 0, SOIL: 1, GRASS: 2, MASONRY: 3, BARK: 4 };

/* Independent deterministic RNG stream. key = fnv1a('mesh|' + sceneId + '|' + seed + '|' + path). */
export function meshRng(sceneId, seed, path) {
  return C.mulberry32(C.fnv1a('mesh|' + sceneId + '|' + seed + '|' + path));
}

/* Integer FNV-1a mix (C.fnv1a only hashes strings). */
function mixInt(h, v) {
  return Math.imul(h ^ (v | 0), 0x01000193);
}

/* Content hash over quantised vertices plus every index, so two builds of the
   same input agree and any moved vertex changes it. */
function hashContent(position, normal, color, layer, vertexCount, index, indexCount) {
  var h = 0x811c9dc5, i, k;
  for (i = 0; i < vertexCount; i++) {
    var i3 = i * 3;
    for (k = 0; k < 3; k++) {
      h = mixInt(h, Math.round(position[i3 + k] * 1024));
      h = mixInt(h, Math.round(normal[i3 + k] * 1024));
      h = mixInt(h, Math.round(color[i3 + k] * 1024));
    }
    h = mixInt(h, Math.round(layer[i]));
  }
  for (i = 0; i < indexCount; i++) h = mixInt(h, index[i]);
  return (h >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

export function createMeshBuilder(maxVerts, maxIndices) {
  var position = new Float32Array(maxVerts * 3);
  var normal = new Float32Array(maxVerts * 3);
  var color = new Float32Array(maxVerts * 3);
  var layerArr = new Float32Array(maxVerts);
  var index = new Uint32Array(maxIndices);
  var vertexCount = 0, indexCount = 0, finished = null;

  var B = {
    vert: function (x, y, z, nx, ny, nz, r, g, b, layer) {
      if (finished) throw new Error('mesh builder already finished');
      if (vertexCount >= maxVerts) throw new Error('mesh vertex capacity exceeded');
      var i = vertexCount++, i3 = i * 3;
      position[i3] = x; position[i3 + 1] = y; position[i3 + 2] = z;
      normal[i3] = nx; normal[i3 + 1] = ny; normal[i3 + 2] = nz;
      color[i3] = r; color[i3 + 1] = g; color[i3 + 2] = b;
      layerArr[i] = layer === undefined ? 0 : Math.round(layer);
      return i;
    },
    tri: function (a, b, c) {
      if (finished) throw new Error('mesh builder already finished');
      if (indexCount + 3 > maxIndices) throw new Error('mesh index capacity exceeded');
      index[indexCount++] = a;
      index[indexCount++] = b;
      index[indexCount++] = c;
    },
    quad: function (a, b, c, d) {
      B.tri(a, b, c);
      B.tri(a, c, d);
    },
    /* -> { position, normal, color, layer, index, vertexCount, indexCount, hash } */
    finish: function () {
      if (finished) return finished;
      finished = {
        position: position.slice(0, vertexCount * 3),
        normal: normal.slice(0, vertexCount * 3),
        color: color.slice(0, vertexCount * 3),
        layer: layerArr.slice(0, vertexCount),
        index: index.slice(0, indexCount),
        vertexCount: vertexCount,
        indexCount: indexCount,
        hash: hashContent(position, normal, color, layerArr, vertexCount, index, indexCount)
      };
      return finished;
    }
  };
  return B;
}
