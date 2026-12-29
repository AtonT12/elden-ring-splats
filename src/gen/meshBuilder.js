/* meshBuilder.js — independent indexed-mesh path for the hybrid renderer.
   Never touches the cloud RNG or src/gen/sample.js: its RNG stream is keyed
   under 'mesh|…' and every buffer lives here. */
import { C } from '../core/index.js';

export const MESH_SCHEMA = 1;

/* Independent deterministic RNG stream. key = fnv1a('mesh|' + sceneId + '|' + seed + '|' + path). */
export function meshRng(sceneId, seed, path) {
  return C.mulberry32(C.fnv1a('mesh|' + sceneId + '|' + seed + '|' + path));
}

/* Integer FNV-1a mix (C.fnv1a only hashes strings). */
function mixInt(h, v) {
  return Math.imul(h ^ (v | 0), 0x01000193);
}

function hashContent(position, normal, color, vertexCount, index, indexCount) {
  var h = 0x811c9dc5, i, k;
  for (i = 0; i < vertexCount; i++) {
    var i3 = i * 3;
    for (k = 0; k < 3; k++) {
      h = mixInt(h, Math.round(position[i3 + k] * 1024));
      h = mixInt(h, Math.round(normal[i3 + k] * 1024));
      h = mixInt(h, Math.round(color[i3 + k] * 1024));
    }
  }
  for (i = 0; i < indexCount; i++) h = mixInt(h, index[i]);
  return (h >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

export function meshHash(meshData) {
  return hashContent(meshData.position, meshData.normal, meshData.color,
    meshData.vertexCount, meshData.index, meshData.indexCount);
}

export function createMeshBuilder(maxVerts, maxIndices) {
  var position = new Float32Array(maxVerts * 3);
  var normal = new Float32Array(maxVerts * 3);
  var color = new Float32Array(maxVerts * 3);
  var index = new Uint32Array(maxIndices);
  var vertexCount = 0, indexCount = 0, finished = null;

  var B = {
    vert: function (x, y, z, nx, ny, nz, r, g, b) {
      if (vertexCount >= maxVerts) throw new Error('mesh vertex capacity exceeded');
      var i = vertexCount++, i3 = i * 3;
      position[i3] = x; position[i3 + 1] = y; position[i3 + 2] = z;
      normal[i3] = nx; normal[i3 + 1] = ny; normal[i3 + 2] = nz;
      color[i3] = r; color[i3 + 1] = g; color[i3 + 2] = b;
      return i;
    },
    tri: function (a, b, c) {
      if (indexCount + 3 > maxIndices) throw new Error('mesh index capacity exceeded');
      index[indexCount++] = a;
      index[indexCount++] = b;
      index[indexCount++] = c;
    },
    quad: function (a, b, c, d) {
      B.tri(a, b, c);
      B.tri(a, c, d);
    },
    finish: function () {
      if (finished) return finished;
      var md = {
        position: position.slice(0, vertexCount * 3),
        normal: normal.slice(0, vertexCount * 3),
        color: color.slice(0, vertexCount * 3),
        index: index.slice(0, indexCount),
        vertexCount: vertexCount,
        indexCount: indexCount,
        bounds: { min: [0, 0, 0], max: [0, 0, 0] },
        hash: ''
      };
      if (vertexCount > 0) {
        var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
        for (var i = 0; i < vertexCount; i++) {
          var i3 = i * 3;
          for (var k = 0; k < 3; k++) {
            var v = md.position[i3 + k];
            if (v < mn[k]) mn[k] = v;
            if (v > mx[k]) mx[k] = v;
          }
        }
        md.bounds = { min: mn, max: mx };
      }
      md.hash = hashContent(md.position, md.normal, md.color, vertexCount, md.index, indexCount);
      finished = md;
      return finished;
    }
  };
  return B;
}

export function gridMesh(B, opts) {
  var nx = opts.nx, nz = opts.nz, x0 = opts.x0, z0 = opts.z0, dx = opts.dx, dz = opts.dz;
  var height = opts.height, color = opts.color;
  var w = nx + 1, h = nz + 1;
  var x1 = x0 + nx * dx, z1 = z0 + nz * dz;
  var e = Math.max(1e-4, Math.min(dx, dz) * 0.01);
  var grid = new Array(w * h);
  var i, j;
  for (j = 0; j < h; j++) {
    for (i = 0; i < w; i++) {
      var x = x0 + i * dx, z = z0 + j * dz;
      var y = height(x, z);
      var xa = x - e < x0 ? x0 : x - e, xb = x + e > x1 ? x1 : x + e;
      var za = z - e < z0 ? z0 : z - e, zb = z + e > z1 ? z1 : z + e;
      var hx = (height(xb, z) - height(xa, z)) / (xb - xa);
      var hz = (height(x, zb) - height(x, za)) / (zb - za);
      var nxv = -hx, nyv = 1, nzv = -hz;
      var l = Math.hypot(nxv, nyv, nzv) || 1;
      nxv /= l; nyv /= l; nzv /= l;
      var col = color(x, y, z, nxv, nyv, nzv);
      grid[j * w + i] = B.vert(x, y, z, nxv, nyv, nzv, col[0], col[1], col[2]);
    }
  }
  for (j = 0; j < nz; j++) {
    for (i = 0; i < nx; i++) {
      var a = grid[j * w + i];
      var b = grid[(j + 1) * w + i];
      var c = grid[(j + 1) * w + i + 1];
      var d = grid[j * w + i + 1];
      B.quad(a, b, c, d);
    }
  }
}

export function boxMesh(B, opts) {
  var cx = opts.cx, cy = opts.cy, cz = opts.cz;
  var hx = opts.sx / 2, hy = opts.sy / 2, hz = opts.sz / 2;
  var yaw = opts.yaw || 0;
  var ca = Math.cos(yaw), sa = Math.sin(yaw);
  var col = opts.color;
  /* Each face: [nx, ny, nz, 4 corners as x,y,z] wound CCW (outward normal). */
  var faces = [
    [1, 0, 0,  hx, hy, hz,  hx, -hy, hz,  hx, -hy, -hz,  hx, hy, -hz],
    [-1, 0, 0, -hx, hy, -hz, -hx, -hy, -hz, -hx, -hy, hz, -hx, hy, hz],
    [0, 1, 0,  hx, hy, -hz, -hx, hy, -hz, -hx, hy, hz,  hx, hy, hz],
    [0, -1, 0, hx, -hy, hz, -hx, -hy, hz, -hx, -hy, -hz, hx, -hy, -hz],
    [0, 0, 1, -hx, hy, hz, -hx, -hy, hz, hx, -hy, hz,  hx, hy, hz],
    [0, 0, -1, hx, hy, -hz, hx, -hy, -hz, -hx, -hy, -hz, -hx, hy, -hz]
  ];
  for (var f = 0; f < 6; f++) {
    var d = faces[f];
    var nx = d[0], ny = d[1], nz = d[2];
    var rnx = nx * ca + nz * sa, rnz = -nx * sa + nz * ca;
    var idx = [];
    for (var k = 0; k < 4; k++) {
      var lx = d[3 + k * 3], ly = d[4 + k * 3], lz = d[5 + k * 3];
      var rx = lx * ca + lz * sa, rz = -lx * sa + lz * ca;
      idx.push(B.vert(cx + rx, cy + ly, cz + rz, rnx, ny, rnz, col[0], col[1], col[2]));
    }
    B.quad(idx[0], idx[1], idx[2], idx[3]);
  }
}
