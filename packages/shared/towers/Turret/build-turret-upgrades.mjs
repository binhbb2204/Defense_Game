/**
 * Builds all 7 articulated 21st-century land-defense Turret GLB models cleanly
 * from scratch (`Lv0 -> Lv5 Top: Land Tactical Railgun` & `Lv5 Bottom: Twin Vulcan`).
 *
 * Features:
 *   - Gritty matte cast/parkerized PBR metal pipeline: tileable 256x256
 *     Albedo + MetallicRoughness + tangent-space Normal maps with uniform physical-scale UVs
 *   - Authentic M2 Browning (`Lv0`), Modernized M2HB RWS (`Lv1`),
 *     Realistic Two-Tier Twin 20mm (`Lv2`), Twin 30mm AP (`Lv3`), M61 Vulcan (`Lv4`),
 *     Raised Land Railgun (`Lv5 Top`), and Twin Vulcan CIWS (`Lv5 Bottom`)
 *   - Zero mesh overlap between lower-front casing chutes and front glacis (`Lv2`/`Lv3`),
 *     zero floating ammo boxes, zero belt clipping, grounded `minY = 0.0000`
 *   - Full `TurretRigController` compatibility (`Base_Static`, `Turret_Yaw`, `Turret_Pitch`,
 *     `Barrel_Recoil*`, `Barrel_Spin*`, `Radar_Spin`, `Muzzle_Socket*`, `Eject_Socket*`, `AmmoBelt_*`)
 *   - Untouched `Turret_level_0.glb.bak`
 *
 * Usage:
 *   pnpm build:turret-upgrades
 */
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const THREE_ROOT = resolve(__dirname, '../../../../apps/client/node_modules/three');
const DEG = Math.PI / 180;
const UV_SCALE = 1.85;

if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
if (typeof globalThis.createImageBitmap === 'undefined') {
  globalThis.createImageBitmap = async () => ({ width: 256, height: 256, close() {} });
}

const THREE = await import(pathToFileURL(resolve(THREE_ROOT, 'build/three.module.js')).href);
const { GLTFLoader } = await import(pathToFileURL(resolve(THREE_ROOT, 'examples/jsm/loaders/GLTFLoader.js')).href);
const { RoundedBoxGeometry } = await import(
  pathToFileURL(resolve(THREE_ROOT, 'examples/jsm/geometries/RoundedBoxGeometry.js')).href
);

// ---------------------------------------------------------------------------
// 1. Tileable Gritty Military PBR Texture Generators (Albedo + Roughness/Metal + Normal)
// ---------------------------------------------------------------------------
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function encodePngRgba(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const tb = Buffer.from(type);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0);
    return Buffer.concat([len, tb, data, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const hash2 = (x, y, s) => {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
};

const wrapMod = (n, p) => ((n % p) + p) % p;

// Seamlessly periodic value noise (`period` integer tiles per [0..1] repeat)
const tileNoise2 = (u, v, period, s) => {
  const x = u * period;
  const y = v * period;
  const ix0 = Math.floor(x);
  const iy0 = Math.floor(y);
  const fx = x - ix0;
  const fy = y - iy0;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const wx0 = wrapMod(ix0, period);
  const wx1 = wrapMod(ix0 + 1, period);
  const wy0 = wrapMod(iy0, period);
  const wy1 = wrapMod(iy0 + 1, period);
  const a = hash2(wx0, wy0, s);
  const b = hash2(wx1, wy0, s);
  const c = hash2(wx0, wy1, s);
  const d = hash2(wx1, wy1, s);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
};

const tileFbm2 = (u, v, basePeriod, s) =>
  0.48 * tileNoise2(u, v, basePeriod, s) +
  0.30 * tileNoise2(u, v, basePeriod * 2, s + 17) +
  0.15 * tileNoise2(u, v, basePeriod * 4, s + 53) +
  0.07 * tileNoise2(u, v, basePeriod * 8, s + 97);

const clampByte = (v) => Math.max(0, Math.min(255, Math.round(v)));
const clamp01 = (v) => Math.max(0, Math.min(1, v));

function makeTexPng(size, fn) {
  const buf = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    const v = py / size;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const [r, g, b] = fn(u, v);
      const o = (py * size + px) * 4;
      buf[o] = clampByte(r);
      buf[o + 1] = clampByte(g);
      buf[o + 2] = clampByte(b);
      buf[o + 3] = 255;
    }
  }
  return encodePngRgba(size, size, buf);
}

// glTF 2.0 MetallicRoughness map: G = Roughness, B = Metallic
function makeMrPng(size, fn) {
  const buf = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    const v = py / size;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const [rough, metal] = fn(u, v);
      const o = (py * size + px) * 4;
      buf[o] = 0;
      buf[o + 1] = clampByte(clamp01(rough) * 255);
      buf[o + 2] = clampByte(clamp01(metal) * 255);
      buf[o + 3] = 255;
    }
  }
  return encodePngRgba(size, size, buf);
}

function makeHeightGrid(size, fn) {
  const grid = new Float32Array(size * size);
  for (let py = 0; py < size; py++) {
    const v = py / size;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      grid[py * size + px] = fn(u, v);
    }
  }
  return grid;
}

function encodeNormalPng(size, h, strength = 2.0) {
  const buf = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    const ym = (py - 1 + size) % size;
    const yp = (py + 1) % size;
    for (let px = 0; px < size; px++) {
      const xm = (px - 1 + size) % size;
      const xp = (px + 1) % size;
      const dx = (h[py * size + xp] - h[py * size + xm]) * strength;
      const dy = (h[ym * size + px] - h[yp * size + px]) * strength;
      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nx *= inv;
      ny *= inv;
      nz *= inv;
      const o = (py * size + px) * 4;
      buf[o] = clampByte((nx * 0.5 + 0.5) * 255);
      buf[o + 1] = clampByte((ny * 0.5 + 0.5) * 255);
      buf[o + 2] = clampByte((nz * 0.5 + 0.5) * 255);
      buf[o + 3] = 255;
    }
  }
  return encodePngRgba(size, size, buf);
}

// --- Albedo Maps (256x256 clean satin military gunmetal & machined steel matching draft readability) ---
const rustMask = (u, v, seed) => {
  const patch = tileFbm2(u, v, 8, seed);
  const speck = tileNoise2(u, v, 24, seed + 31);
  return Math.max(0, patch * 0.60 + speck * 0.40 - 0.78) * 1.1;
};

const PNG_CHASSIS_IRON = makeTexPng(256, (u, v) => {
  const fine = tileNoise2(u, v, 64, 101) * 0.5 + tileNoise2(u, v, 128, 119) * 0.5;
  const macro = tileFbm2(u, v, 12, 131);
  const mul = 0.90 + macro * 0.12 + fine * 0.06;
  return [56 * mul, 61 * mul, 68 * mul];
});

const PNG_COMPOSITE = makeTexPng(256, (u, v) => {
  const fine = tileNoise2(u, v, 64, 209) * 0.55 + tileNoise2(u, v, 128, 223) * 0.45;
  const streak = tileFbm2(u, v, 10, 241);
  const mul = 0.91 + streak * 0.11 + fine * 0.06;
  return [92 * mul, 100 * mul, 110 * mul];
});

const PNG_ACCENT_PLATE = makeTexPng(256, (u, v) => {
  const fine = tileNoise2(u, v, 64, 317) * 0.55 + tileNoise2(u, v, 128, 353) * 0.45;
  const macro = tileFbm2(u, v, 12, 367);
  const mul = 0.91 + macro * 0.11 + fine * 0.06;
  return [118 * mul, 126 * mul, 136 * mul];
});

// Authentic satin parkerized M2 Browning gunmetal steel (crisp mid-dark charcoal, zero black void)
const PNG_BARREL_STEEL = makeTexPng(256, (u, v) => {
  const lathe = tileNoise2(u * 0.25, v, 64, 409) * 0.45 + tileNoise2(u, v, 96, 419) * 0.55;
  const grain = tileFbm2(u, v, 18, 431);
  const mul = 0.89 + grain * 0.13 + lathe * 0.07;
  return [60 * mul, 66 * mul, 72 * mul];
});

// Satin brushed machined steel collars, bolts, triggers & sights
const PNG_MACHINED_STEEL = makeTexPng(256, (u, v) => {
  const brush = tileFbm2(u, v, 16, 521) * 0.5 + tileNoise2(u, v * 0.4, 64, 541) * 0.5;
  const mul = 0.89 + brush * 0.15;
  return [142 * mul, 150 * mul, 160 * mul];
});

// Clean satin military olive-drab painted steel for M2A1 ammo cans
const PNG_OLIVE_AMMO = makeTexPng(256, (u, v) => {
  const grain = tileFbm2(u, v, 14, 613);
  const speck = tileNoise2(u, v, 80, 631);
  const wear = Math.min(0.20, rustMask(u, v, 653) * 0.35);
  const mul = 0.90 + grain * 0.12 + speck * 0.05;
  return [74 * mul + wear * 18, 86 * mul + wear * 12, 56 * mul + wear * 6];
});

const PNG_BRASS = makeTexPng(256, (u, v) => {
  const rib = 0.92 + 0.08 * Math.sin(u * Math.PI * 16);
  const pat = 0.92 + tileFbm2(u, v, 12, 709) * 0.14;
  return [212 * rib * pat, 166 * rib * pat, 68 * rib * pat];
});

const PNG_COPPER = makeTexPng(256, (u, v) => {
  const pat = 0.92 + tileFbm2(u, v, 12, 823) * 0.14;
  return [204 * pat, 116 * pat, 62 * pat];
});

// --- MetallicRoughness Maps (Satin military steel roughness matching draft PBR) ---
const PNG_MR_CAST_IRON = makeMrPng(256, (u, v) => {
  const pit = tileNoise2(u, v, 64, 167);
  return [0.52 + pit * 0.08, 0.58 - (1 - pit) * 0.05];
});
const PNG_MR_ARMOR_WORN = makeMrPng(256, (u, v) => {
  const pit = tileNoise2(u, v, 64, 293);
  return [0.48 + pit * 0.08, 0.56 - (1 - pit) * 0.05];
});
const PNG_MR_ACCENT_WORN = makeMrPng(256, (u, v) => {
  const pit = tileNoise2(u, v, 64, 397);
  return [0.42 + pit * 0.08, 0.64 - pit * 0.06];
});
const PNG_MR_BARREL_PARKERIZED = makeMrPng(256, (u, v) => {
  const grain = tileFbm2(u, v, 24, 463);
  const grit = tileNoise2(u, v, 96, 479);
  return [0.45 + grain * 0.08 + grit * 0.04, 0.68 - grain * 0.06];
});
const PNG_MR_MACHINED_WORN = makeMrPng(256, (u, v) => {
  const brush = tileNoise2(u, v, 64, 563);
  return [0.34 + brush * 0.08, 0.80 - brush * 0.05];
});
const PNG_MR_OLIVE_MATTE = makeMrPng(256, (u, v) => {
  const grit = tileNoise2(u, v, 64, 673);
  return [0.60 + grit * 0.08, 0.20 + grit * 0.04];
});

// --- Tangent-Space Normal Maps (Subtle machined/parkerized micro-grain) ---
const PNG_NORM_CAST_METAL = encodeNormalPng(
  256,
  makeHeightGrid(256, (u, v) => {
    const subtleWave = tileFbm2(u, v, 10, 901);
    const fineGrain = tileNoise2(u, v, 64, 919);
    const microPit = tileNoise2(u, v, 128, 937);
    return subtleWave * 0.18 + fineGrain * 0.42 + microPit * 0.40;
  }),
  0.58,
);
const PNG_NORM_BARREL_STEEL = encodeNormalPng(
  256,
  makeHeightGrid(256, (u, v) => {
    const lathe = tileNoise2(u * 0.25, v, 80, 947);
    const grain = tileNoise2(u, v, 64, 967);
    const fine = tileNoise2(u, v, 128, 983);
    return lathe * 0.30 + grain * 0.35 + fine * 0.35;
  }),
  0.52,
);
const PNG_NORM_AMMO_PAINT = encodeNormalPng(
  256,
  makeHeightGrid(256, (u, v) => {
    const wave = tileFbm2(u, v, 10, 1009);
    const stipple = tileNoise2(u, v, 96, 1021);
    return wave * 0.25 + stipple * 0.75;
  }),
  0.48,
);

const MAT = {
  CHASSIS_IRON: 0,
  COMPOSITE_ARMOR: 1,
  ACCENT_PLATE: 2,
  BARREL_STEEL: 3,
  MACHINED_STEEL: 4,
  OLIVE_AMMO: 5,
  BRASS: 6,
  COPPER: 7,
  RAIL_NEON: 8, // must stay named 'railgun_discharge_neon' for TurretRigController.hasChargeGlow()
  STENCIL: 9,
  BORE: 10,
  RUBBER: 11,
  OPTIC_BLUE: 12,
  OPTIC_GREEN: 13,
  RADOME: 14,
  CRADLE_OD: 15,
  WOOD_GRIP: 16,
};

// ---------------------------------------------------------------------------
// 2. Hard-Surface Mesh Collector + Physical-Scale UV Normalizer
// ---------------------------------------------------------------------------
function scaleBoxLikeUvs(geo, sx, sy, sz) {
  const uv = geo.getAttribute('uv');
  const norm = geo.getAttribute('normal');
  if (!uv || !norm) return geo;
  for (let i = 0; i < uv.count; i++) {
    const ax = Math.abs(norm.getX(i));
    const ay = Math.abs(norm.getY(i));
    const az = Math.abs(norm.getZ(i));
    let uMul = sx;
    let vMul = sy;
    if (ax >= ay && ax >= az) {
      uMul = sz;
      vMul = sy;
    } else if (ay >= ax && ay >= az) {
      uMul = sx;
      vMul = sz;
    }
    uv.setXY(i, uv.getX(i) * Math.max(0.08, uMul) * UV_SCALE, uv.getY(i) * Math.max(0.08, vMul) * UV_SCALE);
  }
  uv.needsUpdate = true;
  return geo;
}

function scaleCylinderUvs(geo, rTop, rBot, len) {
  const uv = geo.getAttribute('uv');
  const norm = geo.getAttribute('normal');
  if (!uv || !norm) return geo;
  const circ = Math.max(0.24, Math.PI * (rTop + rBot)) * UV_SCALE;
  const lenScale = Math.max(0.10, len) * UV_SCALE;
  const capScale = Math.max(0.14, (rTop + rBot)) * UV_SCALE;
  for (let i = 0; i < uv.count; i++) {
    if (Math.abs(norm.getY(i)) > 0.72) {
      uv.setXY(i, (uv.getX(i) - 0.5) * capScale + 0.5, (uv.getY(i) - 0.5) * capScale + 0.5);
    } else {
      uv.setXY(i, uv.getX(i) * circ, uv.getY(i) * lenScale);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

function scaleExtrudeUvs(geo) {
  const uv = geo.getAttribute('uv');
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * UV_SCALE, uv.getY(i) * UV_SCALE);
  }
  uv.needsUpdate = true;
  return geo;
}

function scaleLatheUvs(geo, pts) {
  const uv = geo.getAttribute('uv');
  if (!uv) return geo;
  let totalL = 0;
  let maxR = 0.05;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].x > maxR) maxR = pts[i].x;
    if (i > 0) totalL += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const uMul = 2 * Math.PI * maxR * UV_SCALE;
  const vMul = Math.max(0.15, totalL) * UV_SCALE;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * uMul, uv.getY(i) * vMul);
  }
  uv.needsUpdate = true;
  return geo;
}

function createPartMeshCollector() {
  const buckets = new Map();
  const getBucket = (matIdx) => {
    let b = buckets.get(matIdx);
    if (!b) {
      b = { mat: matIdx, pos: [], norm: [], uv: [], idx: [] };
      buckets.set(matIdx, b);
    }
    return b;
  };

  const _m4 = new THREE.Matrix4();
  const _n3 = new THREE.Matrix3();
  const _v = new THREE.Vector3();
  const _n = new THREE.Vector3();
  const _q = new THREE.Quaternion();
  const _e = new THREE.Euler();
  const _p = new THREE.Vector3();
  const _s = new THREE.Vector3(1, 1, 1);

  const addThreeGeo = (matIdx, geo, pos = [0, 0, 0], euler = [0, 0, 0], quat = null) => {
    const b = getBucket(matIdx);
    const vBase = b.pos.length / 3;
    const posAttr = geo.getAttribute('position');
    if (!posAttr) return;
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const normAttr = geo.getAttribute('normal');
    const uvAttr = geo.getAttribute('uv');

    _p.set(pos[0], pos[1], pos[2]);
    if (quat) _q.set(quat[0], quat[1], quat[2], quat[3]);
    else _q.setFromEuler(_e.set(euler[0], euler[1], euler[2], 'XYZ'));
    _m4.compose(_p, _q, _s);
    _n3.getNormalMatrix(_m4);

    for (let i = 0; i < posAttr.count; i++) {
      _v.fromBufferAttribute(posAttr, i).applyMatrix4(_m4);
      _n.fromBufferAttribute(normAttr, i).applyMatrix3(_n3).normalize();
      b.pos.push(_v.x, _v.y, _v.z);
      b.norm.push(_n.x, _n.y, _n.z);
      if (uvAttr) b.uv.push(uvAttr.getX(i), uvAttr.getY(i));
      else b.uv.push(_v.x * UV_SCALE, _v.y * UV_SCALE);
    }

    const idxAttr = geo.getIndex();
    if (idxAttr) {
      for (let i = 0; i < idxAttr.count; i++) b.idx.push(vBase + idxAttr.getX(i));
    } else {
      for (let i = 0; i < posAttr.count; i++) b.idx.push(vBase + i);
    }
    geo.dispose();
  };

  const addBox = (mat, cx, cy, cz, sx, sy, sz, rx = 0, ry = 0, rz = 0) => {
    const g = scaleBoxLikeUvs(new THREE.BoxGeometry(sx, sy, sz), sx, sy, sz);
    addThreeGeo(mat, g, [cx, cy, cz], [rx, ry, rz]);
  };

  const addRoundedBox = (mat, cx, cy, cz, sx, sy, sz, radius = 0.012, segs = 2, euler = [0, 0, 0]) => {
    const r = Math.min(radius, sx * 0.34, sy * 0.34, sz * 0.34);
    const g = scaleBoxLikeUvs(new RoundedBoxGeometry(sx, sy, sz, segs, r), sx, sy, sz);
    addThreeGeo(mat, g, [cx, cy, cz], euler);
  };

  const addSculptedExtrudeX = (mat, zyPts, xCenter, width, bevel = 0.012) => {
    const shape = new THREE.Shape();
    shape.moveTo(zyPts[0][0], zyPts[0][1]);
    for (let i = 1; i < zyPts.length; i++) shape.lineTo(zyPts[i][0], zyPts[i][1]);
    shape.closePath();
    const b = Math.min(bevel, width * 0.24);
    const depth = Math.max(0.004, width - b * 2);
    const g = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: b > 0.001,
      bevelThickness: b,
      bevelSize: b,
      bevelSegments: 2,
      curveSegments: 10,
    });
    scaleExtrudeUvs(g);
    g.translate(0, 0, -depth * 0.5);
    g.rotateY(-Math.PI / 2);
    addThreeGeo(mat, g, [xCenter, 0, 0]);
  };

  const addCylinder = (mat, cx, cy, cz, axis, rTop, rBot, len, segs = 16, rot = 0) => {
    const g = scaleCylinderUvs(new THREE.CylinderGeometry(rTop, rBot, len, segs), rTop, rBot, len);
    if (axis === 'z') g.rotateX(Math.PI / 2);
    else if (axis === 'x') g.rotateZ(-Math.PI / 2);
    if (rot) g.rotateY(rot);
    addThreeGeo(mat, g, [cx, cy, cz]);
  };

  const addCylBetween = (mat, p0, p1, rTop, rBot = rTop, segs = 12) => {
    const a = new THREE.Vector3(...p0);
    const b = new THREE.Vector3(...p1);
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    if (len < 1e-4) return;
    const g = scaleCylinderUvs(new THREE.CylinderGeometry(rTop, rBot, len, segs), rTop, rBot, len);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    const mid = a.clone().add(b).multiplyScalar(0.5);
    addThreeGeo(mat, g, [mid.x, mid.y, mid.z], [0, 0, 0], [q.x, q.y, q.z, q.w]);
  };

  const addHoseCurve = (mat, pts, radius = 0.012, tubularSegs = 20) => {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
    addThreeGeo(mat, new THREE.TubeGeometry(curve, tubularSegs, radius, 8, false));
  };

  const buildHollowTubeZGeo = (rOuter, rInner, len, segs = 20) => {
    const shape = new THREE.Shape();
    shape.absarc(0, 0, rOuter, 0, Math.PI * 2, false);
    const hole = new THREE.Path();
    hole.absarc(0, 0, rInner, 0, Math.PI * 2, true);
    shape.holes.push(hole);
    const outerGeo = new THREE.ExtrudeGeometry(shape, {
      depth: len,
      bevelEnabled: true,
      bevelThickness: Math.min(0.004, (rOuter - rInner) * 0.2),
      bevelSize: Math.min(0.003, (rOuter - rInner) * 0.15),
      bevelSegments: 2,
      curveSegments: segs,
    });
    scaleExtrudeUvs(outerGeo);
    outerGeo.translate(0, 0, -len * 0.5);

    const boreLen = len * 0.95;
    const innerShell = new THREE.CylinderGeometry(rInner * 0.99, rInner * 0.99, boreLen, segs, 1, true);
    innerShell.rotateX(Math.PI / 2);
    innerShell.scale(-1, 1, 1);
    const idx = innerShell.getIndex();
    if (idx) {
      for (let i = 0; i < idx.count; i += 3) {
        const tmp = idx.getX(i + 1);
        idx.setX(i + 1, idx.getX(i + 2));
        idx.setX(i + 2, tmp);
      }
      innerShell.computeVertexNormals();
    }
    const backCap = new THREE.CylinderGeometry(rInner * 0.99, rInner * 0.99, 0.012, segs);
    backCap.rotateX(Math.PI / 2);
    backCap.translate(0, 0, -boreLen * 0.48);

    return { outerGeo, innerShell, backCap };
  };

  const addHollowTubeZ = (outerMat, boreMat, cx, cy, cz, rOuter, rInner, len, segs = 20) => {
    const { outerGeo, innerShell, backCap } = buildHollowTubeZGeo(rOuter, rInner, len, segs);
    addThreeGeo(outerMat, outerGeo, [cx, cy, cz]);
    addThreeGeo(boreMat, innerShell, [cx, cy, cz - 0.003]);
    addThreeGeo(boreMat, backCap, [cx, cy, cz]);
  };

  const addHollowTubeDir = (outerMat, boreMat, flangeMat, cx, cy, cz, dir, rOuter, rInner, len, segs = 20) => {
    const d = new THREE.Vector3(...dir).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), d);
    const qArr = [q.x, q.y, q.z, q.w];
    const { outerGeo, innerShell, backCap } = buildHollowTubeZGeo(rOuter, rInner, len, segs);
    addThreeGeo(outerMat, outerGeo, [cx, cy, cz], [0, 0, 0], qArr);
    const shift = d.clone().multiplyScalar(-0.003);
    addThreeGeo(boreMat, innerShell, [cx + shift.x, cy + shift.y, cz + shift.z], [0, 0, 0], qArr);
    addThreeGeo(boreMat, backCap, [cx, cy, cz], [0, 0, 0], qArr);

    // Base mounting flange collar + front lip ring cleanly fitted to cylinder ends
    const collarPos = new THREE.Vector3(cx, cy, cz).addScaledVector(d, -len * 0.40);
    const collarRing = scaleCylinderUvs(new THREE.CylinderGeometry(rOuter * 1.24, rOuter * 1.28, 0.032, segs), rOuter * 1.24, rOuter * 1.28, 0.032);
    collarRing.rotateX(Math.PI / 2);
    addThreeGeo(flangeMat, collarRing, [collarPos.x, collarPos.y, collarPos.z], [0, 0, 0], qArr);

    const lipPos = new THREE.Vector3(cx, cy, cz).addScaledVector(d, len * 0.48);
    const lipGeo = buildHollowTubeZGeo(rOuter * 1.10, rInner * 0.99, 0.020, segs).outerGeo;
    addThreeGeo(flangeMat, lipGeo, [lipPos.x, lipPos.y, lipPos.z], [0, 0, 0], qArr);
  };

  const addHollowRectangularPort = (frameMat, rimMat, boreMat, cx, cy, cz, dir, wInner, hInner, depth, wall = 0.022) => {
    const wt = wall;
    const wOut = wInner + wt * 2;
    const hOut = hInner + wt * 2;
    const pushLocalBox = (mat, lx, ly, lz, sx, sy, sz) => {
      const box = scaleBoxLikeUvs(new THREE.BoxGeometry(sx, sy, sz), sx, sy, sz);
      box.translate(lx, ly, lz);
      return { mat, box };
    };
    const parts = [
      pushLocalBox(frameMat, 0, (hInner + wt) * 0.5, 0, wOut, wt, depth),
      pushLocalBox(frameMat, 0, -(hInner + wt) * 0.5, 0, wOut, wt, depth),
      pushLocalBox(frameMat, (wInner + wt) * 0.5, 0, 0, wt, hInner, depth),
      pushLocalBox(frameMat, -(wInner + wt) * 0.5, 0, 0, wt, hInner, depth),
      pushLocalBox(boreMat, 0, 0, -depth * 0.44, wInner * 0.98, hInner * 0.98, 0.012),
      pushLocalBox(boreMat, 0, hInner * 0.49, 0, wInner * 0.98, 0.004, depth * 0.92),
      pushLocalBox(boreMat, 0, -hInner * 0.49, 0, wInner * 0.98, 0.004, depth * 0.92),
      pushLocalBox(boreMat, wInner * 0.49, 0, 0, 0.004, hInner * 0.98, depth * 0.92),
      pushLocalBox(boreMat, -wInner * 0.49, 0, 0, 0.004, hInner * 0.98, depth * 0.92),
      pushLocalBox(rimMat, 0, (hInner + wt) * 0.5, depth * 0.48, wOut + 0.008, wt * 0.65, 0.012),
      pushLocalBox(rimMat, 0, -(hInner + wt) * 0.5, depth * 0.48, wOut + 0.008, wt * 0.65, 0.012),
    ];

    let rot = [0, 0, 0];
    if (dir === '+x') rot = [0, Math.PI / 2, 0];
    else if (dir === '-x') rot = [0, -Math.PI / 2, 0];
    else if (dir === '+y') rot = [-Math.PI / 2, 0, 0];
    else if (dir === '-y') rot = [Math.PI / 2, 0, 0];
    else if (dir === '-z') rot = [0, Math.PI, 0];

    for (const p of parts) addThreeGeo(p.mat, p.box, [cx, cy, cz], rot);
  };

  const toPrimitiveList = () => {
    const out = [];
    for (const b of buckets.values()) {
      if (b.idx.length === 0) continue;
      out.push({
        mat: b.mat,
        pos: new Float32Array(b.pos),
        norm: new Float32Array(b.norm),
        uv: new Float32Array(b.uv),
        idx: new Uint32Array(b.idx),
      });
    }
    return out;
  };

  return {
    addThreeGeo,
    addBox,
    addRoundedBox,
    addSculptedExtrudeX,
    addCylinder,
    addCylBetween,
    addHoseCurve,
    addHollowTubeZ,
    addHollowTubeDir,
    addHollowRectangularPort,
    addPerforatedJacketZ: (
      outerMat,
      rimMat,
      {
        cx = 0,
        cy = 0,
        zStart = 0.44,
        len = 0.36,
        rOuter = 0.068,
        rInner = 0.050,
        rings = 4,
        holesPerRing = 6,
        holeR = 0.0215,
        zPadRear = 0.032,
        zPadFront = 0.032,
        segsPerSide = 6,
        angleOffset = 0,
      } = {},
    ) => {
      const addCustomIndexed = (matIdx, posArr, normArr, uvArr, idxArr) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(normArr, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2));
        g.setIndex(idxArr);
        addThreeGeo(matIdx, g);
      };

      const dTheta = (Math.PI * 2) / holesPerRing;
      const perfLen = Math.max(0.04, len - zPadRear - zPadFront);
      const dz = perfLen / rings;
      const halfS = rOuter * dTheta * 0.5;
      const halfW = dz * 0.5;
      const maxHoleR = Math.min(halfS, halfW) * 0.78;
      const rH = Math.min(holeR, maxHoleR);
      const nCirc = holesPerRing * segsPerSide;

      // Solid cylindrical bands (rear collar & front collar) + annular end caps
      const addSolidBand = (z0, z1, capRear, capFront) => {
        const pos = [];
        const norm = [];
        const uv = [];
        const idx = [];
        const pushV = (x, y, z, nx, ny, nz, u, v) => {
          const id = pos.length / 3;
          pos.push(x, y, z);
          norm.push(nx, ny, nz);
          uv.push(u, v);
          return id;
        };

        const thetaBase = angleOffset - dTheta * 0.5;
        const outStart = pos.length / 3;
        for (let zRow = 0; zRow < 2; zRow++) {
          const zv = zRow === 0 ? z0 : z1;
          for (let i = 0; i <= nCirc; i++) {
            const th = thetaBase + (i / nCirc) * Math.PI * 2;
            const c = Math.cos(th);
            const s = Math.sin(th);
            pushV(cx + c * rOuter, cy + s * rOuter, zv, c, s, 0, (i / nCirc) * rOuter * Math.PI * 2 * UV_SCALE, zv * UV_SCALE);
          }
        }
        const stride = nCirc + 1;
        for (let i = 0; i < nCirc; i++) {
          const a = outStart + i;
          const b = outStart + i + 1;
          const c = outStart + stride + i + 1;
          const d = outStart + stride + i;
          idx.push(a, b, c, a, c, d);
        }

        const inStart = pos.length / 3;
        for (let zRow = 0; zRow < 2; zRow++) {
          const zv = zRow === 0 ? z0 : z1;
          for (let i = 0; i <= nCirc; i++) {
            const th = thetaBase + (i / nCirc) * Math.PI * 2;
            const c = Math.cos(th);
            const s = Math.sin(th);
            pushV(cx + c * rInner, cy + s * rInner, zv, -c, -s, 0, (i / nCirc) * rInner * Math.PI * 2 * UV_SCALE, zv * UV_SCALE);
          }
        }
        for (let i = 0; i < nCirc; i++) {
          const a = inStart + i;
          const b = inStart + i + 1;
          const c = inStart + stride + i + 1;
          const d = inStart + stride + i;
          idx.push(a, c, b, a, d, c);
        }

        const addCap = (zv, nz) => {
          const cStart = pos.length / 3;
          for (let i = 0; i <= nCirc; i++) {
            const th = thetaBase + (i / nCirc) * Math.PI * 2;
            const c = Math.cos(th);
            const s = Math.sin(th);
            pushV(cx + c * rInner, cy + s * rInner, zv, 0, 0, nz, c * rInner * UV_SCALE, s * rInner * UV_SCALE);
            pushV(cx + c * rOuter, cy + s * rOuter, zv, 0, 0, nz, c * rOuter * UV_SCALE, s * rOuter * UV_SCALE);
          }
          for (let i = 0; i < nCirc; i++) {
            const a = cStart + i * 2;
            const b = a + 1;
            const c = a + 3;
            const d = a + 2;
            if (nz > 0) idx.push(a, b, c, a, c, d);
            else idx.push(a, d, c, a, c, b);
          }
        };
        if (capRear) addCap(z0, -1);
        if (capFront) addCap(z1, 1);

        addCustomIndexed(outerMat, pos, norm, uv, idx);
      };

      addSolidBand(zStart, zStart + zPadRear, true, false);
      addSolidBand(zStart + len - zPadFront, zStart + len, false, true);

      // Perforated middle zone: staggered circular punched cells with real inner barrel visibility
      const posW = [];
      const normW = [];
      const uvW = [];
      const idxW = [];
      const posH = [];
      const normH = [];
      const uvH = [];
      const idxH = [];

      const radialTs = [0.0, 0.34, 0.70, 1.0];
      const mPerim = segsPerSide * 4;
      const edgeSW = [];
      for (let j = 0; j < segsPerSide; j++) edgeSW.push([-halfS + (2 * halfS * j) / segsPerSide, -halfW]);
      for (let j = 0; j < segsPerSide; j++) edgeSW.push([halfS, -halfW + (2 * halfW * j) / segsPerSide]);
      for (let j = 0; j < segsPerSide; j++) edgeSW.push([halfS - (2 * halfS * j) / segsPerSide, halfW]);
      for (let j = 0; j < segsPerSide; j++) edgeSW.push([-halfS, halfW - (2 * halfW * j) / segsPerSide]);

      for (let r = 0; r < rings; r++) {
        const zC = zStart + zPadRear + (r + 0.5) * dz;
        const stagger = r % 2 === 1 ? dTheta * 0.5 : 0;
        for (let k = 0; k < holesPerRing; k++) {
          const thC = angleOffset + stagger + k * dTheta;

          const buildShellWall = (radius, normSign, reverseWinding) => {
            const baseV = posW.length / 3;
            for (let ti = 0; ti < radialTs.length; ti++) {
              const t = radialTs[ti];
              for (let m = 0; m < mPerim; m++) {
                const [se, we] = edgeSW[m];
                const l = Math.hypot(se, we) || 1;
                const si = (se / l) * rH;
                const wi = (we / l) * rH;
                const s = si + (se - si) * t;
                const w = wi + (we - wi) * t;
                const th = thC + s / rOuter;
                const zv = zC + w;
                const c = Math.cos(th);
                const sn = Math.sin(th);
                posW.push(cx + c * radius, cy + sn * radius, zv);
                normW.push(c * normSign, sn * normSign, 0);
                uvW.push(th * radius * UV_SCALE, zv * UV_SCALE);
              }
            }
            for (let ti = 0; ti < radialTs.length - 1; ti++) {
              const r0 = baseV + ti * mPerim;
              const r1 = baseV + (ti + 1) * mPerim;
              for (let m = 0; m < mPerim; m++) {
                const mNext = (m + 1) % mPerim;
                const a = r0 + m;
                const b = r1 + m;
                const c = r1 + mNext;
                const d = r0 + mNext;
                if (!reverseWinding) idxW.push(a, b, c, a, c, d);
                else idxW.push(a, c, b, a, d, c);
              }
            }
          };

          buildShellWall(rOuter, 1, false);
          buildShellWall(rInner, -1, true);

          // Punched circular hole bore wall linking outer rim (rOuter) to inner rim (rInner)
          const hBase = posH.length / 3;
          for (let m = 0; m < mPerim; m++) {
            const [se, we] = edgeSW[m];
            const l = Math.hypot(se, we) || 1;
            const cPhi = se / l;
            const sPhi = we / l;
            const si = cPhi * rH;
            const wi = sPhi * rH;
            const th = thC + si / rOuter;
            const zv = zC + wi;
            const c = Math.cos(th);
            const sn = Math.sin(th);
            // Unit vector pointing radially inward toward the hole center in 3D cylinder space
            const nx = cPhi * sn;
            const ny = -cPhi * c;
            const nz = -sPhi;
            posH.push(cx + c * rOuter, cy + sn * rOuter, zv);
            normH.push(nx, ny, nz);
            uvH.push((m / mPerim) * Math.PI * 2 * rH * UV_SCALE, rOuter * UV_SCALE);

            posH.push(cx + c * rInner, cy + sn * rInner, zv);
            normH.push(nx, ny, nz);
            uvH.push((m / mPerim) * Math.PI * 2 * rH * UV_SCALE, rInner * UV_SCALE);
          }
          for (let m = 0; m < mPerim; m++) {
            const mNext = (m + 1) % mPerim;
            const aOut = hBase + m * 2;
            const bIn = hBase + m * 2 + 1;
            const dOut = hBase + mNext * 2;
            const cIn = hBase + mNext * 2 + 1;
            idxH.push(aOut, dOut, cIn, aOut, cIn, bIn);
          }
        }
      }

      addCustomIndexed(outerMat, posW, normW, uvW, idxW);
      addCustomIndexed(rimMat, posH, normH, uvH, idxH);
    },
    toPrimitiveList,
  };
}

// ---------------------------------------------------------------------------
// 3. Shared Modular Land-RWS Hardware Assemblies
// ---------------------------------------------------------------------------
function addLandGroundBase(b, { plinthR = 0.60, plinthH = 0.22, reach = 1.06, heavySpades = false } = {}) {
  const pts = [
    new THREE.Vector2(0.01, 0),
    new THREE.Vector2(plinthR, 0),
    new THREE.Vector2(plinthR, plinthH * 0.44),
    new THREE.Vector2(plinthR * 0.88, plinthH * 0.80),
    new THREE.Vector2(plinthR * 0.86, plinthH),
    new THREE.Vector2(plinthR * 0.70, plinthH + 0.042),
    new THREE.Vector2(plinthR * 0.68, plinthH + 0.058),
    new THREE.Vector2(0.01, plinthH + 0.058),
  ];
  const lathe = scaleLatheUvs(new THREE.LatheGeometry(pts, 8), pts);
  lathe.rotateY(Math.PI / 8);
  b.addThreeGeo(MAT.CHASSIS_IRON, lathe);

  b.addCylinder(MAT.COMPOSITE_ARMOR, 0, plinthH + 0.074, 0, 'y', plinthR * 0.62, plinthR * 0.67, 0.036, 28);
  b.addCylinder(MAT.MACHINED_STEEL, 0, plinthH + 0.104, 0, 'y', plinthR * 0.56, plinthR * 0.58, 0.024, 28);
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    const gr = plinthR * 0.615;
    b.addRoundedBox(MAT.MACHINED_STEEL, Math.cos(a) * gr, plinthH + 0.076, Math.sin(a) * gr, 0.022, 0.024, 0.022, 0.004, 1);
  }
  for (let i = 0; i < 8; i++) {
    const a = Math.PI / 8 + (i * Math.PI) / 4;
    const br = plinthR * 0.76;
    b.addCylinder(MAT.MACHINED_STEEL, Math.cos(a) * br, plinthH + 0.046, Math.sin(a) * br, 'y', 0.014, 0.014, 0.014, 6);
  }

  b.addHoseCurve(
    MAT.RUBBER,
    [
      [plinthR * 0.80, 0.022, -plinthR * 0.66],
      [plinthR * 0.70, 0.088, -plinthR * 0.42],
      [plinthR * 0.58, plinthH * 0.66, -plinthR * 0.28],
    ],
    0.015,
  );

  for (const deg of [45, 135, 225, 315]) {
    const ang = (deg * Math.PI) / 180;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const px = -sa;
    const pz = ca;
    const ptR = (rx, ry, rz) => [ca * rx + px * rz, ry, sa * rx + pz * rz];

    const shX = plinthR * 0.82;
    for (const o of [-0.046, 0.046]) {
      b.addCylBetween(MAT.COMPOSITE_ARMOR, ptR(shX - 0.04, plinthH * 0.66, o), ptR(shX + 0.08, plinthH * 0.66, o), 0.028, 0.028, 8);
    }
    b.addCylBetween(MAT.MACHINED_STEEL, ptR(shX + 0.05, plinthH * 0.68, -0.07), ptR(shX + 0.05, plinthH * 0.68, 0.07), 0.018, 0.018, 8);

    b.addCylBetween(MAT.COMPOSITE_ARMOR, ptR(shX + 0.04, plinthH * 0.68, 0), ptR(reach, 0.085, 0), 0.036, 0.044, 8);
    b.addCylBetween(MAT.ACCENT_PLATE, ptR(shX + 0.06, plinthH * 0.74, 0), ptR(reach - 0.04, 0.122, 0), 0.016, 0.018, 8);

    b.addCylBetween(MAT.BARREL_STEEL, ptR(plinthR * 0.80, 0.095, 0), ptR(reach * 0.65, 0.118, 0), 0.026, 0.026, 10);
    b.addCylBetween(MAT.MACHINED_STEEL, ptR(reach * 0.65, 0.118, 0), ptR(reach * 0.94, 0.085, 0), 0.016, 0.016, 10);
    b.addCylBetween(MAT.MACHINED_STEEL, ptR(reach, 0.075, -0.05), ptR(reach, 0.075, 0.05), 0.028, 0.028, 10);

    b.addRoundedBox(MAT.CHASSIS_IRON, ...ptR(reach, 0.017, 0), 0.25, 0.034, 0.21, 0.008, 2, [0, -ang, 0]);
    b.addRoundedBox(MAT.ACCENT_PLATE, ...ptR(reach, 0.040, 0), 0.15, 0.018, 0.13, 0.006, 2, [0, -ang, 0]);
    for (const bx of [-0.085, 0.085]) {
      for (const bz of [-0.070, 0.070]) {
        b.addCylinder(MAT.MACHINED_STEEL, ...ptR(reach + bx, 0.036, bz), 'y', 0.012, 0.012, 0.014, 6);
      }
    }

    if (heavySpades) {
      b.addRoundedBox(MAT.BARREL_STEEL, ...ptR(reach + 0.140, 0.036, 0), 0.11, 0.040, 0.22, 0.008, 2, [0, -ang, -0.15]);
      b.addRoundedBox(MAT.BARREL_STEEL, ...ptR(reach + 0.175, 0.021, 0), 0.10, 0.042, 0.22, 0.006, 2, [0, -ang, 0]);
      b.addRoundedBox(MAT.MACHINED_STEEL, ...ptR(reach + 0.100, 0.058, 0), 0.11, 0.026, 0.026, 0.005, 2, [0, -ang, 0]);
    }
  }
  return plinthH + 0.116;
}

function addTurntableFlange(b, rFlange, h = 0.068, boltCount = 12) {
  b.addCylinder(MAT.COMPOSITE_ARMOR, 0, h * 0.45, 0, 'y', rFlange * 0.96, rFlange, h * 0.90, 28);
  b.addCylinder(MAT.ACCENT_PLATE, 0, h * 0.92, 0, 'y', rFlange * 0.84, rFlange * 0.90, h * 0.26, 28);
  for (let i = 0; i < boltCount; i++) {
    const a = (i / boltCount) * Math.PI * 2;
    const br = rFlange * 0.89;
    b.addCylinder(MAT.MACHINED_STEEL, Math.cos(a) * br, h * 0.96, Math.sin(a) * br, 'y', 0.012, 0.012, 0.014, 6);
  }
}

function addRivetRow(b, p0, p1, count, radius = 0.008, height = 0.010, axis = 'y') {
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0.5 : i / (count - 1);
    const x = p0[0] + (p1[0] - p0[0]) * t;
    const y = p0[1] + (p1[1] - p0[1]) * t;
    const z = p0[2] + (p1[2] - p0[2]) * t;
    b.addCylinder(MAT.MACHINED_STEEL, x, y, z, axis, radius, radius, height, 6);
  }
}

function addCantileverAmmoTray(b, boxCx, boxBottomY, boxCz, boxW, boxD, anchorX, anchorBotY) {
  const sgn = boxCx >= 0 ? 1 : -1;
  const trayY = boxBottomY - 0.014;
  b.addRoundedBox(MAT.CHASSIS_IRON, boxCx, trayY, boxCz, boxW + 0.036, 0.028, boxD + 0.036, 0.006, 2);
  b.addRoundedBox(MAT.ACCENT_PLATE, boxCx + sgn * (boxW * 0.5 + 0.014), trayY + 0.024, boxCz, 0.016, 0.044, boxD + 0.036, 0.004, 1);
  for (const sz of [-1, 1]) {
    b.addRoundedBox(MAT.ACCENT_PLATE, boxCx, trayY + 0.022, boxCz + sz * (boxD * 0.5 + 0.014), boxW + 0.028, 0.040, 0.016, 0.004, 1);
    const zOff = boxCz + sz * (boxD * 0.34);
    b.addCylBetween(MAT.BARREL_STEEL, [anchorX, trayY - 0.004, zOff], [boxCx + sgn * (boxW * 0.42), trayY - 0.004, zOff], 0.018, 0.018, 8);
    b.addCylBetween(MAT.CHASSIS_IRON, [anchorX, anchorBotY, zOff], [boxCx + sgn * (boxW * 0.36), trayY - 0.010, zOff], 0.019, 0.019, 8);
  }
}

function addAmmoBoxExitChute(b, cx, cy, cz, wInner = 0.11, dInner = 0.22, hChute = 0.056) {
  const wt = 0.018;
  b.addBox(MAT.BARREL_STEEL, cx, cy, cz + (dInner + wt) * 0.5, wInner + wt * 2, hChute, wt);
  b.addBox(MAT.BARREL_STEEL, cx, cy, cz - (dInner + wt) * 0.5, wInner + wt * 2, hChute, wt);
  b.addBox(MAT.BARREL_STEEL, cx + (wInner + wt) * 0.5, cy, cz, wt, hChute, dInner);
  b.addBox(MAT.BARREL_STEEL, cx - (wInner + wt) * 0.5, cy, cz, wt, hChute, dInner);
  b.addBox(MAT.BORE, cx, cy - hChute * 0.42, cz, wInner * 0.96, 0.012, dInner * 0.96);
  b.addBox(MAT.BORE, cx, cy, cz + dInner * 0.48, wInner * 0.96, hChute * 0.90, 0.004);
  b.addBox(MAT.BORE, cx, cy, cz - dInner * 0.48, wInner * 0.96, hChute * 0.90, 0.004);
  for (const s of [-1, 1]) {
    b.addCylinder(MAT.MACHINED_STEEL, cx + s * (wInner * 0.48), cy + hChute * 0.46, cz, 'z', 0.013, 0.013, dInner * 0.92, 10);
  }
}

function addAmmoBoxWithHollowChute(b, cx, cy, cz, w, h, d, boxMat, chuteX, chuteZ, anchorX, anchorBotY, ribStyle = 'X') {
  b.addRoundedBox(boxMat, cx, cy, cz, w, h, d, 0.016, 2);
  b.addRoundedBox(MAT.CHASSIS_IRON, cx, cy + h * 0.5 + 0.011, cz - d * 0.24, w + 0.012, 0.022, d * 0.48, 0.006, 2);
  const sgn = cx >= 0 ? 1 : -1;
  const fx = cx + sgn * (w * 0.5 + 0.002);
  if (ribStyle === 'diag') {
    // Classic M2A1 single diagonal embossed rib matching `media_1795624648912_1f9f7711.jpg`
    b.addCylBetween(MAT.OLIVE_AMMO, [fx, cy + h * 0.28, cz + d * 0.34], [fx, cy - h * 0.28, cz - d * 0.34], 0.008, 0.008, 6);
    b.addRoundedBox(MAT.CHASSIS_IRON, fx + sgn * 0.004, cy + h * 0.36, cz - d * 0.36, 0.012, 0.068, 0.044, 0.004, 1);
  } else {
    b.addCylBetween(MAT.ACCENT_PLATE, [fx, cy - h * 0.24, cz - d * 0.30], [fx, cy + h * 0.22, cz + d * 0.30], 0.007, 0.007, 6);
    b.addCylBetween(MAT.ACCENT_PLATE, [fx, cy + h * 0.22, cz - d * 0.30], [fx, cy - h * 0.24, cz + d * 0.30], 0.007, 0.007, 6);
    for (const lz of [-d * 0.26, d * 0.26]) {
      b.addRoundedBox(MAT.MACHINED_STEEL, fx + sgn * 0.006, cy + h * 0.40, cz + lz, 0.012, 0.044, 0.024, 0.003, 1);
    }
    b.addRoundedBox(MAT.STENCIL, fx + sgn * 0.002, cy + h * 0.30, cz, 0.005, 0.012, d * 0.38, 0.001, 1);
  }

  addCantileverAmmoTray(b, cx, cy - h * 0.5, cz, w, d, anchorX, anchorBotY);
  addAmmoBoxExitChute(b, chuteX, cy + h * 0.5 + 0.028, chuteZ, 0.11, 0.215, 0.056);
}

function addOrdnanceBarrelParts(pitchC, recoilC, {
  x = 0,
  y = 0,
  zPitchShroudStart = 0.40,
  jacketLen = 0.44,
  recoilZOrigin = 0.48,
  totalLenFromShroud = 1.66,
  rJacket = 0.062,
  rBase = 0.035,
  rMid = 0.027,
  rTip = 0.022,
  fluted = true,
  fins = true,
  recoilTube = true,
  brakeType = 'cnc',
}) {
  pitchC.addCylinder(MAT.BORE, x, y, zPitchShroudStart + jacketLen * 0.5, 'z', rJacket * 0.78, rJacket * 0.78, jacketLen * 0.96, 16);
  pitchC.addCylinder(MAT.COMPOSITE_ARMOR, x, y, zPitchShroudStart + 0.03, 'z', rJacket * 1.04, rJacket * 1.06, 0.056, 20);
  const ringCount = fins ? 9 : 7;
  for (let i = 0; i < ringCount; i++) {
    const rz = zPitchShroudStart + 0.072 + (i / ringCount) * (jacketLen - 0.10);
    pitchC.addCylinder(MAT.BARREL_STEEL, x, y, rz, 'z', rJacket, rJacket, fins ? 0.018 : 0.026, 20);
  }
  const collarZ = zPitchShroudStart + jacketLen + 0.018;
  pitchC.addCylinder(MAT.MACHINED_STEEL, x, y, collarZ, 'z', rJacket * 0.86, rJacket * 0.92, 0.050, 18);

  if (recoilTube) {
    const rY = y - rJacket * 0.88;
    pitchC.addCylinder(MAT.CHASSIS_IRON, x, rY, zPitchShroudStart + jacketLen * 0.58, 'z', rBase * 0.52, rBase * 0.52, jacketLen * 0.94, 12);
  }

  const rStartLocal = collarZ - 0.06 - recoilZOrigin;
  const barrelTipPitchZ = zPitchShroudStart + totalLenFromShroud;
  const tipLocal = barrelTipPitchZ - recoilZOrigin;
  const bLen = tipLocal - rStartLocal;

  const lathePts = [
    new THREE.Vector2(rBase, 0),
    new THREE.Vector2(rBase, bLen * 0.44),
    new THREE.Vector2(rMid, bLen * 0.50),
    new THREE.Vector2(rMid, bLen * 0.88),
    new THREE.Vector2(rTip, bLen * 0.92),
    new THREE.Vector2(rTip, bLen),
  ];
  const bLathe = scaleLatheUvs(new THREE.LatheGeometry(lathePts, 20), lathePts);
  bLathe.rotateX(Math.PI / 2);
  recoilC.addThreeGeo(MAT.BARREL_STEEL, bLathe, [0, 0, rStartLocal]);

  if (fluted) {
    const fLen = bLen * 0.72;
    const fZ = rStartLocal + bLen * 0.46;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const fr = rMid * 0.92;
      recoilC.addCylinder(MAT.BORE, Math.cos(a) * fr, Math.sin(a) * fr, fZ, 'z', rMid * 0.17, rMid * 0.17, fLen, 6);
    }
  }

  recoilC.addCylinder(MAT.ACCENT_PLATE, 0, 0, rStartLocal + bLen * 0.46, 'z', rBase * 1.18, rBase * 1.18, 0.050, 16);
  if (recoilTube) {
    const rY = -rJacket * 0.88;
    recoilC.addCylinder(MAT.MACHINED_STEEL, 0, rY, rStartLocal + bLen * 0.26, 'z', rBase * 0.34, rBase * 0.34, bLen * 0.48, 10);
    recoilC.addRoundedBox(MAT.ACCENT_PLATE, 0, -rJacket * 0.44, rStartLocal + bLen * 0.46, rBase * 1.32, rJacket * 0.90, 0.042, 0.008, 2);
  }

  const bw = brakeType === 'ap_twin' ? rBase * 2.75 : rBase * 2.35;
  const bh = brakeType === 'ap_twin' ? rBase * 2.15 : rBase * 1.95;
  const bLenBrake = brakeType === 'ap_twin' ? 0.23 : 0.15;
  const bz = tipLocal + bLenBrake * 0.42;
  recoilC.addRoundedBox(MAT.BARREL_STEEL, 0, 0, bz - bLenBrake * 0.36, bw, bh, bLenBrake * 0.24, 0.008, 2);
  recoilC.addRoundedBox(MAT.BARREL_STEEL, 0, 0, bz, bw, bh, bLenBrake * 0.16, 0.006, 2);
  recoilC.addRoundedBox(MAT.BARREL_STEEL, 0, 0, bz + bLenBrake * 0.36, bw, bh, bLenBrake * 0.24, 0.008, 2);
  recoilC.addRoundedBox(MAT.BARREL_STEEL, 0, bh * 0.36, bz, bw * 0.80, bh * 0.24, bLenBrake * 0.96, 0.006, 2);
  recoilC.addRoundedBox(MAT.BARREL_STEEL, 0, -bh * 0.36, bz, bw * 0.80, bh * 0.24, bLenBrake * 0.96, 0.006, 2);
  recoilC.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0, 0, bz + bLenBrake * 0.42, rTip * 1.36, rTip * 0.72, 0.062, 16);
  return bz + bLenBrake * 0.42 + 0.031;
}

function addPerforatedClampDisc(b, mat, cz, rDisc, ringR, rHole, thick = 0.034) {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, rDisc, 0, Math.PI * 2, false);
  const centerHole = new THREE.Path();
  centerHole.absarc(0, 0, rHole * 0.65, 0, Math.PI * 2, true);
  shape.holes.push(centerHole);
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3 + Math.PI / 6;
    const hole = new THREE.Path();
    hole.absarc(Math.cos(a) * ringR, Math.sin(a) * ringR, rHole, 0, Math.PI * 2, true);
    shape.holes.push(hole);
  }
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: thick,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.003,
    bevelSegments: 2,
    curveSegments: 16,
  });
  scaleExtrudeUvs(g);
  g.translate(0, 0, -thick * 0.5);
  b.addThreeGeo(mat, g, [0, 0, cz]);
}

function addSlimM61Rotary(spinC, { len = 1.90, ringR = 0.088, barrelR = 0.022 }) {
  spinC.addCylinder(MAT.CHASSIS_IRON, 0, 0, 0.04, 'z', ringR * 1.24, ringR * 1.24, 0.075, 20);
  spinC.addCylinder(MAT.MACHINED_STEEL, 0, 0, len * 0.5, 'z', barrelR * 0.72, barrelR * 0.72, len, 12);
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3 + Math.PI / 6;
    const bx = Math.cos(a) * ringR;
    const by = Math.sin(a) * ringR;
    spinC.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, bx, by, len * 0.5, barrelR, barrelR * 0.50, len, 12);
    spinC.addCylinder(MAT.MACHINED_STEEL, bx, by, len - 0.035, 'z', barrelR * 1.12, barrelR * 1.12, 0.028, 12);
  }
  for (const frac of [0.22, 0.48, 0.74, 0.96]) {
    addPerforatedClampDisc(spinC, MAT.ACCENT_PLATE, len * frac, ringR + barrelR * 1.55, ringR, barrelR * 1.04, 0.034);
  }
}

function addGimbalEoIrPod(b, x, y, z, scale = 1.0) {
  b.addRoundedBox(MAT.COMPOSITE_ARMOR, x, y, z, 0.17 * scale, 0.19 * scale, 0.20 * scale, 0.024 * scale, 2);
  b.addRoundedBox(MAT.CHASSIS_IRON, x, y + 0.088 * scale, z + 0.072 * scale, 0.175 * scale, 0.016 * scale, 0.125 * scale, 0.004 * scale, 1);
  for (const s of [-1, 1]) {
    b.addRoundedBox(MAT.ACCENT_PLATE, x + s * 0.095 * scale, y - 0.018 * scale, z, 0.018 * scale, 0.12 * scale, 0.105 * scale, 0.005 * scale, 1);
    b.addCylinder(MAT.MACHINED_STEEL, x + s * 0.106 * scale, y - 0.01 * scale, z, 'x', 0.016 * scale, 0.016 * scale, 0.014 * scale, 10);
  }
  b.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, x, y + 0.040 * scale, z + 0.100 * scale, 0.048 * scale, 0.034 * scale, 0.038 * scale, 16);
  b.addCylinder(MAT.OPTIC_BLUE, x, y + 0.040 * scale, z + 0.094 * scale, 'z', 0.032 * scale, 0.032 * scale, 0.012 * scale, 16);
  b.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, x, y - 0.040 * scale, z + 0.100 * scale, 0.038 * scale, 0.026 * scale, 0.038 * scale, 16);
  b.addCylinder(MAT.OPTIC_GREEN, x, y - 0.040 * scale, z + 0.094 * scale, 'z', 0.024 * scale, 0.024 * scale, 0.012 * scale, 16);
}

function addWhipAntenna(b, x, y, z, h = 0.45) {
  b.addCylinder(MAT.BARREL_STEEL, x, y + 0.024, z, 'y', 0.016, 0.022, 0.048, 8);
  b.addCylinder(MAT.BORE, x, y + 0.048 + h * 0.5, z, 'y', 0.004, 0.007, h, 6);
}

// ---------------------------------------------------------------------------
// 4. Belt Cartridge Collector + Animated Spline Builder (.50 BMG Lathe Profile)
// ---------------------------------------------------------------------------
function buildAmmoBeltLinkCollector(linkPitch = 0.052) {
  const c = createPartMeshCollector();

  // Local +X points toward muzzle (+Z world). LatheGeometry revolves around +Y;
  // rotateZ(-Math.PI / 2) maps +Y -> +X (bullet tip forward) and -Y -> -X (rim aft).
  const casePts = [
    new THREE.Vector2(0.001, -0.090),
    new THREE.Vector2(0.0155, -0.090),
    new THREE.Vector2(0.0155, -0.084),
    new THREE.Vector2(0.0122, -0.0825),
    new THREE.Vector2(0.0122, -0.078),
    new THREE.Vector2(0.0152, -0.076),
    new THREE.Vector2(0.0138, 0.008),
    new THREE.Vector2(0.0102, 0.022),
    new THREE.Vector2(0.0100, 0.036),
    new THREE.Vector2(0.0085, 0.036),
  ];
  const caseGeo = scaleLatheUvs(new THREE.LatheGeometry(casePts, 16), casePts);
  caseGeo.rotateZ(-Math.PI / 2);
  c.addThreeGeo(MAT.BRASS, caseGeo);

  // Subtle extractor groove ring & primer disc on case head
  c.addCylinder(MAT.BARREL_STEEL, -0.0802, 0, 0, 'x', 0.0123, 0.0123, 0.004, 12);
  c.addCylinder(MAT.MACHINED_STEEL, -0.0902, 0, 0, 'x', 0.0055, 0.0055, 0.0015, 10);

  // Curved tangent-ogive .50 BMG copper FMJ spire-point bullet pointing +X (muzzle forward)
  const bulletPts = [
    new THREE.Vector2(0.0097, 0.034),
    new THREE.Vector2(0.0097, 0.046),
    new THREE.Vector2(0.0090, 0.056),
    new THREE.Vector2(0.0077, 0.066),
    new THREE.Vector2(0.0058, 0.076),
    new THREE.Vector2(0.0033, 0.085),
    new THREE.Vector2(0.0006, 0.094),
    new THREE.Vector2(0.0001, 0.0945),
  ];
  const bulletGeo = scaleLatheUvs(new THREE.LatheGeometry(bulletPts, 16), bulletPts);
  bulletGeo.rotateZ(-Math.PI / 2);
  c.addThreeGeo(MAT.COPPER, bulletGeo);

  // Slim M9 disintegrating parkerized steel link collars & bridge strap (leaves brass clearly visible)
  c.addCylinder(MAT.BARREL_STEEL, -0.046, 0, 0, 'x', 0.0168, 0.0168, 0.020, 14);
  c.addCylinder(MAT.BARREL_STEEL, -0.002, 0, 0, 'x', 0.0162, 0.0162, 0.022, 14);
  c.addBox(MAT.CHASSIS_IRON, -0.024, -0.0145, 0, 0.064, 0.006, linkPitch * 1.18);
  c.addBox(MAT.BARREL_STEEL, -0.046, 0.002, 0, 0.018, 0.012, linkPitch * 1.16);
  c.addBox(MAT.BARREL_STEEL, -0.002, 0.002, 0, 0.020, 0.012, linkPitch * 1.16);
  c.addBox(MAT.BARREL_STEEL, -0.024, 0.0135, 0, 0.046, 0.006, linkPitch * 1.14);
  c.addBox(MAT.MACHINED_STEEL, -0.024, 0.0172, 0, 0.054, 0.004, 0.009);
  return c;
}

function appendAnimatedBeltNodes(nodesSpec, parentNodeIdx, cfg) {
  const { name, points, up, linkPitch = 0.052, barrelIndex, pitchFollowEnd, flipX = 1, sharedMeshKey = 'ammo_belt_link' } = cfg;
  const curve = new THREE.CatmullRomCurve3(
    points.map((p) => new THREE.Vector3(p[0], p[1], p[2])),
    false,
    'centripetal',
    0.5,
  );
  curve.arcLengthDivisions = 64;
  const linkCount = cfg.linkCount ?? Math.max(8, Math.round(curve.getLength() / linkPitch));
  const upHint = new THREE.Vector3(up[0], up[1], up[2]).normalize();
  const linkNodeIdxs = [];
  const beltNodeIdx = nodesSpec.length;
  nodesSpec.push({
    name,
    children: linkNodeIdxs,
    extras: { ammoBelt: { points, up, barrelIndex, pitchFollowEnd, flipX } },
  });
  nodesSpec[parentNodeIdx].children = [...(nodesSpec[parentNodeIdx].children || []), beltNodeIdx];

  const basis = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const side = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const tanAxis = new THREE.Vector3();

  for (let i = 0; i < linkCount; i++) {
    const u = (i + 0.5) / linkCount;
    const pos = curve.getPointAt(u);
    const tan = curve.getTangentAt(u).normalize();
    side.crossVectors(upHint, tan);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    else side.normalize();
    normal.crossVectors(tan, side).normalize();
    if (flipX < 0) {
      side.negate();
      tanAxis.copy(tan).negate();
    } else {
      tanAxis.copy(tan);
    }
    basis.makeBasis(side, normal, tanAxis);
    quat.setFromRotationMatrix(basis);

    const nodeIdx = nodesSpec.length;
    nodesSpec.push({
      name: `${name}_Link_${i}`,
      sharedMeshKey,
      translation: [pos.x, pos.y, pos.z],
      rotation: [quat.x, quat.y, quat.z, quat.w],
    });
    linkNodeIdxs.push(nodeIdx);
  }
}

// ---------------------------------------------------------------------------
// 5. Consolidated glTF 2.0 GLB Serializer (Albedo + MetallicRoughness + Normal)
// ---------------------------------------------------------------------------
function buildAndWriteUpgradeGlb(spec) {
  const {
    filename,
    yawPosY,
    nodesSpec,
    sharedCollectors = {},
    spinNodes = [],
    radarNodeIdx = null,
    barrelRecoilNodeIdxs,
    recoilStroke = 0.16,
  } = spec;
  const outPath = resolve(__dirname, filename);

  // Image index table:
  // 0..7   Albedo maps
  // 8..13  MetallicRoughness maps
  // 14..16 Tangent-space Normal maps
  const imageList = [
    { name: 'chassis_iron.png', mimeType: 'image/png', bytes: PNG_CHASSIS_IRON },          // 0
    { name: 'composite_armor.png', mimeType: 'image/png', bytes: PNG_COMPOSITE },          // 1
    { name: 'accent_plate.png', mimeType: 'image/png', bytes: PNG_ACCENT_PLATE },          // 2
    { name: 'barrel_steel.png', mimeType: 'image/png', bytes: PNG_BARREL_STEEL },          // 3
    { name: 'machined_steel.png', mimeType: 'image/png', bytes: PNG_MACHINED_STEEL },      // 4
    { name: 'olive_ammo.png', mimeType: 'image/png', bytes: PNG_OLIVE_AMMO },              // 5
    { name: 'brass_ammo.png', mimeType: 'image/png', bytes: PNG_BRASS },                   // 6
    { name: 'rail_copper.png', mimeType: 'image/png', bytes: PNG_COPPER },                 // 7
    { name: 'mr_cast_iron.png', mimeType: 'image/png', bytes: PNG_MR_CAST_IRON },          // 8
    { name: 'mr_armor_worn.png', mimeType: 'image/png', bytes: PNG_MR_ARMOR_WORN },        // 9
    { name: 'mr_accent_worn.png', mimeType: 'image/png', bytes: PNG_MR_ACCENT_WORN },      // 10
    { name: 'mr_barrel_park.png', mimeType: 'image/png', bytes: PNG_MR_BARREL_PARKERIZED },// 11
    { name: 'mr_machined_worn.png', mimeType: 'image/png', bytes: PNG_MR_MACHINED_WORN },  // 12
    { name: 'mr_olive_matte.png', mimeType: 'image/png', bytes: PNG_MR_OLIVE_MATTE },      // 13
    { name: 'norm_cast_metal.png', mimeType: 'image/png', bytes: PNG_NORM_CAST_METAL },    // 14
    { name: 'norm_barrel_steel.png', mimeType: 'image/png', bytes: PNG_NORM_BARREL_STEEL },// 15
    { name: 'norm_ammo_paint.png', mimeType: 'image/png', bytes: PNG_NORM_AMMO_PAINT },    // 16
  ];

  const chunks = [];
  let curLen = 0;
  const bufferViews = [];
  const accessors = [];

  const align4 = () => {
    const pad = (4 - (curLen % 4)) % 4;
    if (pad > 0) {
      chunks.push(Buffer.alloc(pad, 0));
      curLen += pad;
    }
  };
  const appendBV = (buf, target) => {
    align4();
    const off = curLen;
    chunks.push(buf);
    curLen += buf.length;
    const bv = { buffer: 0, byteOffset: off, byteLength: buf.length };
    if (target !== undefined) bv.target = target;
    bufferViews.push(bv);
    return bufferViews.length - 1;
  };
  const appendFloatAcc = (arr, type, comps, computeMinMax = false, target) => {
    const f32 = arr instanceof Float32Array ? arr : new Float32Array(arr);
    const bvIdx = appendBV(Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength), target);
    const acc = { bufferView: bvIdx, componentType: 5126, count: f32.length / comps, type };
    if (computeMinMax && f32.length >= comps) {
      const mn = new Array(comps).fill(Infinity);
      const mx = new Array(comps).fill(-Infinity);
      for (let i = 0; i < f32.length; i += comps) {
        for (let k = 0; k < comps; k++) {
          const val = f32[i + k];
          if (val < mn[k]) mn[k] = val;
          if (val > mx[k]) mx[k] = val;
        }
      }
      acc.min = mn;
      acc.max = mx;
    }
    accessors.push(acc);
    return accessors.length - 1;
  };
  const appendIndexAcc = (arr) => {
    const u32 = arr instanceof Uint32Array ? arr : new Uint32Array(arr);
    const bvIdx = appendBV(Buffer.from(u32.buffer, u32.byteOffset, u32.byteLength), 34963);
    accessors.push({ bufferView: bvIdx, componentType: 5125, count: u32.length, type: 'SCALAR' });
    return accessors.length - 1;
  };

  const gltfImages = imageList.map((img) => ({ mimeType: img.mimeType, name: img.name, bufferView: appendBV(img.bytes) }));
  const gltfTextures = gltfImages.map((_, i) => ({ sampler: 0, source: i }));

  const meshes = [];
  const sharedMeshMap = new Map();
  for (const [key, collector] of Object.entries(sharedCollectors)) {
    const prims = collector.toPrimitiveList().map((pr) => ({
      attributes: {
        POSITION: appendFloatAcc(pr.pos, 'VEC3', 3, true, 34962),
        NORMAL: appendFloatAcc(pr.norm, 'VEC3', 3, false, 34962),
        TEXCOORD_0: appendFloatAcc(pr.uv, 'VEC2', 2, false, 34962),
      },
      indices: appendIndexAcc(pr.idx),
      material: pr.mat,
      mode: 4,
    }));
    meshes.push({ name: `${key}_Mesh`, primitives: prims });
    sharedMeshMap.set(key, meshes.length - 1);
  }

  const gltfNodes = nodesSpec.map((ns) => {
    const out = { name: ns.name };
    if (ns.translation) out.translation = ns.translation;
    if (ns.rotation) out.rotation = ns.rotation;
    if (ns.scale) out.scale = ns.scale;
    if (ns.children) out.children = ns.children;
    if (ns.extras) out.extras = ns.extras;
    if (ns.collector) {
      const prims = ns.collector.toPrimitiveList().map((pr) => ({
        attributes: {
          POSITION: appendFloatAcc(pr.pos, 'VEC3', 3, true, 34962),
          NORMAL: appendFloatAcc(pr.norm, 'VEC3', 3, false, 34962),
          TEXCOORD_0: appendFloatAcc(pr.uv, 'VEC2', 2, false, 34962),
        },
        indices: appendIndexAcc(pr.idx),
        material: pr.mat,
        mode: 4,
      }));
      meshes.push({ name: `${ns.name}_Mesh`, primitives: prims });
      out.mesh = meshes.length - 1;
    } else if (ns.sharedMeshKey) {
      out.mesh = sharedMeshMap.get(ns.sharedMeshKey);
    }
    return out;
  });

  gltfNodes[2].translation = [0, yawPosY, 0];

  const IDLE_DUR = 6.0;
  const IDLE_KEYS = 60;
  const idleTimes = new Float32Array(IDLE_KEYS + 1);
  const idleYawQ = new Float32Array((IDLE_KEYS + 1) * 4);
  const idlePitchQ = new Float32Array((IDLE_KEYS + 1) * 4);
  const idleRadarQ = new Float32Array((IDLE_KEYS + 1) * 4);
  for (let k = 0; k <= IDLE_KEYS; k++) {
    const u = k / IDLE_KEYS;
    idleTimes[k] = u * IDLE_DUR;
    const s = Math.sin(u * Math.PI * 2);
    const ya = (Math.tanh(1.4 * s) / Math.tanh(1.4)) * (38 * DEG);
    const pa = -(1.5 + 2.5 * Math.sin(u * Math.PI * 4)) * DEG;
    const ra = u * Math.PI * 2;
    idleYawQ[k * 4 + 1] = Math.sin(ya * 0.5);
    idleYawQ[k * 4 + 3] = Math.cos(ya * 0.5);
    idlePitchQ[k * 4] = Math.sin(pa * 0.5);
    idlePitchQ[k * 4 + 3] = Math.cos(pa * 0.5);
    idleRadarQ[k * 4 + 1] = Math.sin(ra * 0.5);
    idleRadarQ[k * 4 + 3] = Math.cos(ra * 0.5);
  }
  const idleTAcc = appendFloatAcc(idleTimes, 'SCALAR', 1, true);
  const idleYAcc = appendFloatAcc(idleYawQ, 'VEC4', 4, false);
  const idlePAcc = appendFloatAcc(idlePitchQ, 'VEC4', 4, false);
  const idleSamplers = [
    { input: idleTAcc, interpolation: 'LINEAR', output: idleYAcc },
    { input: idleTAcc, interpolation: 'LINEAR', output: idlePAcc },
  ];
  const idleChannels = [
    { sampler: 0, target: { node: 2, path: 'rotation' } },
    { sampler: 1, target: { node: 3, path: 'rotation' } },
  ];
  if (radarNodeIdx !== null) {
    const idleRAcc = appendFloatAcc(idleRadarQ, 'VEC4', 4, false);
    idleSamplers.push({ input: idleTAcc, interpolation: 'LINEAR', output: idleRAcc });
    idleChannels.push({ sampler: idleSamplers.length - 1, target: { node: radarNodeIdx, path: 'rotation' } });
  }

  const FIRE_DUR = 0.22;
  const FIRE_KEYS = 22;
  const fireTimes = new Float32Array(FIRE_KEYS + 1);
  const firePitchQ = new Float32Array((FIRE_KEYS + 1) * 4);
  const recoilEnv = (u) =>
    u <= 0 || u >= 1
      ? 0
      : u <= 0.11
        ? Math.sin((u / 0.11) * Math.PI * 0.5)
        : Math.exp(-5.5 * ((u - 0.11) / 0.89)) * (1 - Math.pow((u - 0.11) / 0.89, 4));
  for (let k = 0; k <= FIRE_KEYS; k++) {
    const u = k / FIRE_KEYS;
    fireTimes[k] = u * FIRE_DUR;
    const kick = -2.6 * DEG * recoilEnv(u);
    firePitchQ[k * 4] = Math.sin(kick * 0.5);
    firePitchQ[k * 4 + 3] = Math.cos(kick * 0.5);
  }
  const fireTAcc = appendFloatAcc(fireTimes, 'SCALAR', 1, true);
  const firePAcc = appendFloatAcc(firePitchQ, 'VEC4', 4, false);
  const fireSamplers = [{ input: fireTAcc, interpolation: 'LINEAR', output: firePAcc }];
  const fireChannels = [{ sampler: 0, target: { node: 3, path: 'rotation' } }];

  for (const bIdx of barrelRecoilNodeIdxs) {
    const baseT = gltfNodes[bIdx].translation;
    const trans = new Float32Array((FIRE_KEYS + 1) * 3);
    for (let k = 0; k <= FIRE_KEYS; k++) {
      const env = recoilEnv(k / FIRE_KEYS);
      trans[k * 3] = baseT[0];
      trans[k * 3 + 1] = baseT[1];
      trans[k * 3 + 2] = baseT[2] - recoilStroke * env;
    }
    const bAcc = appendFloatAcc(trans, 'VEC3', 3, false);
    fireSamplers.push({ input: fireTAcc, interpolation: 'LINEAR', output: bAcc });
    fireChannels.push({ sampler: fireSamplers.length - 1, target: { node: bIdx, path: 'translation' } });
  }
  for (const { nodeIdx, dir } of spinNodes) {
    const spinQ = new Float32Array((FIRE_KEYS + 1) * 4);
    for (let k = 0; k <= FIRE_KEYS; k++) {
      const ang = (k / FIRE_KEYS) * (Math.PI / 3) * dir;
      spinQ[k * 4 + 2] = Math.sin(ang * 0.5);
      spinQ[k * 4 + 3] = Math.cos(ang * 0.5);
    }
    const sAcc = appendFloatAcc(spinQ, 'VEC4', 4, false);
    fireSamplers.push({ input: fireTAcc, interpolation: 'LINEAR', output: sAcc });
    fireChannels.push({ sampler: fireSamplers.length - 1, target: { node: nodeIdx, path: 'rotation' } });
  }

  align4();
  const finalBin = Buffer.concat(chunks);

  const outGltf = {
    asset: { version: '2.0', generator: 'DefenseKit TurretUpgradeBuilder v4 PBR' },
    scene: 0,
    scenes: [{ name: 'Scene', nodes: [0] }],
    nodes: gltfNodes,
    meshes,
    materials: [
      {
        name: 'chassis_iron',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0 },
          metallicRoughnessTexture: { index: 8 },
          metallicFactor: 1.0,
          roughnessFactor: 1.0,
        },
        normalTexture: { index: 14, scale: 0.26 },
      },
      {
        name: 'composite_armor',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 1 },
          metallicRoughnessTexture: { index: 9 },
          metallicFactor: 1.0,
          roughnessFactor: 1.0,
        },
        normalTexture: { index: 14, scale: 0.22 },
      },
      {
        name: 'accent_plate',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 2 },
          metallicRoughnessTexture: { index: 10 },
          metallicFactor: 1.0,
          roughnessFactor: 1.0,
        },
        normalTexture: { index: 14, scale: 0.20 },
      },
      {
        name: 'barrel_steel',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 3 },
          metallicRoughnessTexture: { index: 11 },
          metallicFactor: 1.0,
          roughnessFactor: 1.0,
        },
        normalTexture: { index: 15, scale: 0.24 },
      },
      {
        name: 'machined_steel',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 4 },
          metallicRoughnessTexture: { index: 12 },
          metallicFactor: 1.0,
          roughnessFactor: 1.0,
        },
        normalTexture: { index: 15, scale: 0.18 },
      },
      {
        name: 'olive_ammo',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 5 },
          metallicRoughnessTexture: { index: 13 },
          metallicFactor: 1.0,
          roughnessFactor: 1.0,
        },
        normalTexture: { index: 16, scale: 0.22 },
      },
      {
        name: 'brass_ammo',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 6 },
          metallicFactor: 0.88,
          roughnessFactor: 0.28,
        },
        normalTexture: { index: 15, scale: 0.14 },
      },
      {
        name: 'rail_copper',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 7 },
          metallicFactor: 0.86,
          roughnessFactor: 0.30,
        },
        normalTexture: { index: 15, scale: 0.14 },
      },
      {
        name: 'railgun_discharge_neon',
        pbrMetallicRoughness: { baseColorFactor: [0.40, 0.21, 0.11, 1], metallicFactor: 0.76, roughnessFactor: 0.58 },
      },
      { name: 'stencil_amber', pbrMetallicRoughness: { baseColorFactor: [0.64, 0.46, 0.18, 1], metallicFactor: 0.12, roughnessFactor: 0.78 } },
      { name: 'matte_bore_cavity', pbrMetallicRoughness: { baseColorFactor: [0.022, 0.026, 0.032, 1], metallicFactor: 0.04, roughnessFactor: 0.96 } },
      { name: 'rubber_hose', pbrMetallicRoughness: { baseColorFactor: [0.07, 0.08, 0.10, 1], metallicFactor: 0.06, roughnessFactor: 0.88 } },
      { name: 'dark_optics_sapphire', pbrMetallicRoughness: { baseColorFactor: [0.06, 0.24, 0.31, 1], metallicFactor: 0.35, roughnessFactor: 0.10 } },
      { name: 'dark_optics_emerald', pbrMetallicRoughness: { baseColorFactor: [0.07, 0.29, 0.21, 1], metallicFactor: 0.35, roughnessFactor: 0.10 } },
      { name: 'radar_composite_radome', pbrMetallicRoughness: { baseColorFactor: [0.34, 0.38, 0.43, 1], metallicFactor: 0.10, roughnessFactor: 0.74 } },
      {
        name: 'cradle_field_drab',
        pbrMetallicRoughness: { baseColorFactor: [0.15, 0.175, 0.14, 1], metallicFactor: 0.56, roughnessFactor: 0.48 },
        normalTexture: { index: 14, scale: 0.22 },
      },
      {
        name: 'phenolic_wood_grip',
        pbrMetallicRoughness: { baseColorFactor: [0.38, 0.22, 0.12, 1], metallicFactor: 0.08, roughnessFactor: 0.58 },
      },
    ],
    textures: gltfTextures,
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
    images: gltfImages,
    buffers: [{ byteLength: finalBin.length }],
    bufferViews,
    accessors,
    animations: [
      { name: 'Idle_Scan', samplers: idleSamplers, channels: idleChannels },
      { name: 'Fire_Recoil', samplers: fireSamplers, channels: fireChannels },
    ],
  };

  const jsonRaw = Buffer.from(JSON.stringify(outGltf), 'utf8');
  const jsonPad = Buffer.concat([jsonRaw, Buffer.alloc((4 - (jsonRaw.length % 4)) % 4, 0x20)]);
  const binPad = Buffer.concat([finalBin, Buffer.alloc((4 - (finalBin.length % 4)) % 4, 0x00)]);
  const totalBytes = 12 + 8 + jsonPad.length + 8 + binPad.length;
  const outGlb = Buffer.allocUnsafe(totalBytes);
  outGlb.writeUInt32LE(0x46546c67, 0);
  outGlb.writeUInt32LE(2, 4);
  outGlb.writeUInt32LE(totalBytes, 8);
  outGlb.writeUInt32LE(jsonPad.length, 12);
  outGlb.writeUInt32LE(0x4e4f534a, 16);
  jsonPad.copy(outGlb, 20);
  const binHdr = 20 + jsonPad.length;
  outGlb.writeUInt32LE(binPad.length, binHdr);
  outGlb.writeUInt32LE(0x004e4942, binHdr + 4);
  binPad.copy(outGlb, binHdr + 8);
  writeFileSync(outPath, outGlb);
  return { outPath, outGlb };
}

// ---------------------------------------------------------------------------
// 6. All 7 Authentic & Prototype-Faithful Turret Level Specs
// ---------------------------------------------------------------------------

// LV0: Authentic M2 Browning .50 cal HMG (YouTube Af33mwLTBt0 / Image 2)
function buildLevel0Spec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const recoil = createPartMeshCollector();

  const YAW_Y = addLandGroundBase(base, { plinthR: 0.60, plinthH: 0.22, reach: 1.04 });
  const PITCH_Y = 0.64;
  const PITCH_Z = 0.06;

  // Circular bolted turntable flange + under-offset MK93/M23 pintle pedestal (keeps bottom brass chute 100% clear)
  addTurntableFlange(yaw, 0.35, 0.064, 12);
  yaw.addCylinder(MAT.CHASSIS_IRON, 0, 0.092, 0.02, 'y', 0.125, 0.145, 0.064, 16);
  yaw.addCylinder(MAT.CRADLE_OD, 0, 0.195, 0.02, 'y', 0.062, 0.076, 0.19, 16);
  yaw.addCylinder(MAT.BARREL_STEEL, 0, 0.275, 0.02, 'y', 0.078, 0.078, 0.044, 16);
  yaw.addCylinder(MAT.MACHINED_STEEL, 0, 0.275, 0.02, 'x', 0.015, 0.015, 0.185, 10);

  // Wide swept U-yoke cradling OUTSIDE the receiver (`x = +-0.148`, zero bar under ejection port!)
  yaw.addRoundedBox(MAT.CRADLE_OD, 0, 0.285, 0.02, 0.31, 0.056, 0.095, 0.012, 2);
  for (const s of [-1, 1]) {
    yaw.addCylBetween(MAT.CRADLE_OD, [s * 0.128, 0.295, 0.02], [s * 0.148, 0.455, 0.035], 0.030, 0.036, 10);
    yaw.addCylBetween(MAT.CRADLE_OD, [s * 0.148, 0.455, 0.035], [s * 0.148, PITCH_Y, PITCH_Z], 0.028, 0.030, 10);
    yaw.addRoundedBox(MAT.CRADLE_OD, s * 0.148, PITCH_Y, PITCH_Z, 0.034, 0.078, 0.088, 0.012, 2);
    yaw.addCylinder(MAT.MACHINED_STEEL, s * 0.164, PITCH_Y, PITCH_Z, 'x', 0.026, 0.026, 0.018, 12);
    yaw.addCylinder(MAT.BARREL_STEEL, s * 0.172, PITCH_Y, PITCH_Z, 'x', 0.014, 0.014, 0.010, 8);
  }

  // Rear T&E (Traversing & Elevating) bracket & screw actuator behind the ejection corridor
  yaw.addCylBetween(MAT.CRADLE_OD, [0, 0.145, -0.02], [0, 0.235, -0.26], 0.028, 0.034, 10);
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.240, -0.26, 0.145, 0.038, 0.052, 0.008, 2);
  yaw.addCylinder(MAT.BARREL_STEEL, 0, 0.325, -0.26, 'y', 0.024, 0.026, 0.16, 12);
  yaw.addCylinder(MAT.MACHINED_STEEL, 0, 0.385, -0.26, 'y', 0.036, 0.036, 0.018, 14);
  yaw.addCylBetween(MAT.MACHINED_STEEL, [0, 0.39, -0.26], [0, PITCH_Y - 0.145, PITCH_Z - 0.32], 0.014, 0.014, 10);

  // Authentic M2A1 olive-drab ammo box (`0.22w x 0.29h x 0.40d`) aligned cleanly to receiver feedway (`z = 0.24`)
  addAmmoBoxWithHollowChute(yaw, 0.34, 0.30, 0.24, 0.22, 0.29, 0.40, MAT.OLIVE_AMMO, 0.31, 0.24, 0.12, 0.10, 'diag');

  // `Turret_Pitch`: MK93 Twin Side-Cheek Cradle (flanks lower receiver, clears belt bullets & bottom brass port!)
  for (const s of [-1, 1]) {
    pitch.addSculptedExtrudeX(
      MAT.CRADLE_OD,
      [
        [-0.34, -0.155],
        [-0.20, -0.155],
        [-0.10, -0.095],
        [0.20, -0.095],
        [0.34, -0.130],
        [0.36, -0.055],
        [0.31, -0.045],
        [0.12, -0.048],
        [0.04, 0.042],
        [-0.06, 0.042],
        [-0.14, -0.032],
        [-0.34, -0.045],
      ],
      s * 0.098,
      0.022,
      0.006,
    );
    pitch.addCylinder(MAT.ACCENT_PLATE, s * 0.118, 0, 0, 'x', 0.040, 0.040, 0.032, 14);
    pitch.addCylinder(MAT.MACHINED_STEEL, s * 0.132, 0, 0, 'x', 0.020, 0.020, 0.020, 12);
    pitch.addCylinder(MAT.MACHINED_STEEL, s * 0.112, -0.072, 0.315, 'x', 0.015, 0.015, 0.024, 10);
    pitch.addCylinder(MAT.MACHINED_STEEL, s * 0.112, -0.105, -0.29, 'x', 0.014, 0.014, 0.020, 10);
  }
  // Front cross-brace (ahead of ejection chute) & rear twin-ear T&E clevis (behind ejection chute)
  pitch.addRoundedBox(MAT.CRADLE_OD, 0, -0.100, 0.315, 0.215, 0.046, 0.064, 0.008, 2);
  pitch.addCylinder(MAT.MACHINED_STEEL, 0, -0.100, 0.315, 'x', 0.015, 0.015, 0.236, 10);
  for (const s of [-1, 1]) {
    pitch.addRoundedBox(MAT.CRADLE_OD, s * 0.034, -0.145, -0.32, 0.020, 0.058, 0.064, 0.006, 1);
  }
  pitch.addCylinder(MAT.MACHINED_STEEL, 0, -0.148, -0.32, 'x', 0.014, 0.014, 0.104, 10);

  // Authentic Tall Slab-Sided M2 Browning Receiver (`0.156w x 0.196h x 0.94l`) + Hinged Top Feed Cover + Rivets
  pitch.addRoundedBox(MAT.BARREL_STEEL, 0, 0, -0.05, 0.156, 0.196, 0.94, 0.008, 2);
  pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.106, -0.05, 0.144, 0.024, 0.78, 0.005, 2);
  pitch.addRoundedBox(MAT.BARREL_STEEL, 0, 0.122, 0.12, 0.092, 0.016, 0.24, 0.004, 1);
  pitch.addRoundedBox(MAT.MACHINED_STEEL, 0, 0.120, -0.415, 0.052, 0.014, 0.044, 0.003, 1);
  for (const s of [-1, 1]) {
    pitch.addBox(MAT.CHASSIS_IRON, s * 0.079, -0.078, -0.05, 0.006, 0.024, 0.90);
    addRivetRow(pitch, [s * 0.080, -0.076, -0.46], [s * 0.080, -0.076, 0.38], 9, 0.0055, 0.008, 'x');
    addRivetRow(pitch, [s * 0.080, 0.074, -0.46], [s * 0.080, 0.074, 0.38], 8, 0.0055, 0.008, 'x');
  }

  // Right-side (`-X`) retracting slide track groove + iconic brown wooden charging handle knob
  pitch.addBox(MAT.BORE, -0.079, -0.012, -0.18, 0.007, 0.022, 0.50);
  pitch.addBox(MAT.ACCENT_PLATE, -0.081, 0.012, -0.18, 0.005, 0.010, 0.48);
  pitch.addCylBetween(MAT.BARREL_STEEL, [-0.078, 0.016, -0.04], [-0.112, 0.016, -0.04], 0.010, 0.010, 10);
  pitch.addCylinder(MAT.WOOD_GRIP, -0.138, 0.016, -0.04, 'x', 0.019, 0.016, 0.056, 12);
  pitch.addCylinder(MAT.MACHINED_STEEL, -0.168, 0.016, -0.04, 'x', 0.013, 0.013, 0.010, 10);

  // Authentic Mechanical M2 Iron Sights (Rear folding leaf + Front hooded U-ear blade)
  pitch.addRoundedBox(MAT.BARREL_STEEL, 0, 0.126, -0.35, 0.056, 0.024, 0.064, 0.004, 1);
  for (const s of [-1, 1]) pitch.addBox(MAT.BARREL_STEEL, s * 0.024, 0.148, -0.35, 0.008, 0.036, 0.054);
  pitch.addRoundedBox(MAT.BARREL_STEEL, 0, 0.162, -0.365, 0.032, 0.048, 0.010, 0.002, 1);
  pitch.addCylinder(MAT.MACHINED_STEEL, 0.034, 0.132, -0.35, 'x', 0.010, 0.010, 0.016, 8);
  pitch.addRoundedBox(MAT.BARREL_STEEL, 0, 0.126, 0.36, 0.044, 0.024, 0.040, 0.004, 1);
  for (const s of [-1, 1]) pitch.addBox(MAT.BARREL_STEEL, s * 0.017, 0.154, 0.36, 0.007, 0.038, 0.028);
  pitch.addBox(MAT.BARREL_STEEL, 0, 0.172, 0.36, 0.036, 0.007, 0.024);
  pitch.addBox(MAT.MACHINED_STEEL, 0, 0.148, 0.36, 0.004, 0.028, 0.008);

  // Prominent Rear Backplate + Hydraulic Buffer Tube + Twin Spade Grips + Butterfly Thumb Trigger
  pitch.addRoundedBox(MAT.BARREL_STEEL, 0, 0, -0.538, 0.150, 0.190, 0.036, 0.008, 2);
  pitch.addRoundedBox(MAT.MACHINED_STEEL, 0, 0.102, -0.536, 0.046, 0.018, 0.032, 0.003, 1);
  for (const sx of [-0.054, 0.054]) {
    for (const sy of [-0.072, 0.072]) {
      pitch.addCylinder(MAT.MACHINED_STEEL, sx, sy, -0.556, 'z', 0.010, 0.010, 0.012, 8);
    }
  }
  // Hydraulic buffer tube sleeve & knurled end cap
  pitch.addCylinder(MAT.CHASSIS_IRON, 0, -0.036, -0.595, 'z', 0.026, 0.026, 0.11, 14);
  pitch.addCylinder(MAT.MACHINED_STEEL, 0, -0.036, -0.652, 'z', 0.030, 0.030, 0.016, 14);

  // Contoured twin vertical spade grips (`MAT.WOOD_GRIP`) + forged steel top/bottom brackets
  const spadePts = [
    new THREE.Vector2(0.015, -0.066),
    new THREE.Vector2(0.018, -0.042),
    new THREE.Vector2(0.021, 0.0),
    new THREE.Vector2(0.018, 0.042),
    new THREE.Vector2(0.015, 0.066),
  ];
  for (const s of [-1, 1]) {
    const gx = s * 0.088;
    const gz = -0.642;
    const gGeo = scaleLatheUvs(new THREE.LatheGeometry(spadePts, 14), spadePts);
    pitch.addThreeGeo(MAT.WOOD_GRIP, gGeo, [gx, 0, gz]);
    pitch.addCylBetween(MAT.BARREL_STEEL, [s * 0.050, 0.074, -0.545], [gx, 0.074, gz], 0.011, 0.011, 8);
    pitch.addCylBetween(MAT.BARREL_STEEL, [s * 0.050, -0.074, -0.545], [gx, -0.074, gz], 0.011, 0.011, 8);
    pitch.addCylinder(MAT.MACHINED_STEEL, gx, 0.074, gz, 'y', 0.017, 0.017, 0.020, 10);
    pitch.addCylinder(MAT.MACHINED_STEEL, gx, -0.074, gz, 'y', 0.017, 0.017, 0.020, 10);
  }
  // Twin-wing butterfly thumb trigger & bolt latch release
  pitch.addRoundedBox(MAT.BARREL_STEEL, 0, 0.056, -0.576, 0.038, 0.026, 0.048, 0.004, 1);
  pitch.addRoundedBox(MAT.MACHINED_STEEL, 0, 0.068, -0.608, 0.112, 0.020, 0.024, 0.004, 1);
  pitch.addRoundedBox(MAT.MACHINED_STEEL, 0, 0.022, -0.576, 0.034, 0.016, 0.038, 0.003, 1);

  // Hollow `+X` feedway port (`z = 0.18`) & `-X` side brass ejection port (`z = 0.18`, unobstructed above cradle)
  pitch.addHollowRectangularPort(MAT.BARREL_STEEL, MAT.ACCENT_PLATE, MAT.BORE, 0.080, 0.012, 0.18, '+x', 0.208, 0.046, 0.036, 0.014);
  pitch.addHollowRectangularPort(MAT.BARREL_STEEL, MAT.ACCENT_PLATE, MAT.BORE, -0.080, 0.012, 0.18, '-x', 0.145, 0.044, 0.032, 0.012);

  // True 3D Perforated M2 Barrel Support Jacket (`z = 0.43..0.82`) with staggered punched circular cooling holes
  pitch.addCylinder(MAT.ACCENT_PLATE, 0, 0, 0.425, 'z', 0.075, 0.075, 0.030, 20);
  pitch.addPerforatedJacketZ(MAT.BARREL_STEEL, MAT.ACCENT_PLATE, {
    cx: 0,
    cy: 0,
    zStart: 0.43,
    len: 0.39,
    rOuter: 0.068,
    rInner: 0.050,
    rings: 4,
    holesPerRing: 6,
    holeR: 0.0225,
    zPadRear: 0.034,
    zPadFront: 0.034,
    segsPerSide: 6,
    angleOffset: 0,
  });
  pitch.addCylinder(MAT.BARREL_STEEL, 0, 0, 0.822, 'z', 0.048, 0.068, 0.026, 20);
  pitch.addCylinder(MAT.MACHINED_STEEL, 0, 0, 0.838, 'z', 0.043, 0.046, 0.024, 18);

  // Heavy parkerized M2HB .50 cal barrel (continuous from inside perforated jacket to stepped muzzle crown)
  const RECOIL_Z = 0.44;
  const barrelLen = 1.46;
  const barrelPts = [
    new THREE.Vector2(0.036, -0.02),
    new THREE.Vector2(0.036, 0.38),
    new THREE.Vector2(0.033, 0.41),
    new THREE.Vector2(0.031, 0.94),
    new THREE.Vector2(0.0275, barrelLen),
  ];
  const bGeo = scaleLatheUvs(new THREE.LatheGeometry(barrelPts, 20), barrelPts);
  bGeo.rotateX(Math.PI / 2);
  recoil.addThreeGeo(MAT.BARREL_STEEL, bGeo, [0, 0, 0]);
  recoil.addCylinder(MAT.ACCENT_PLATE, 0, 0, barrelLen - 0.06, 'z', 0.029, 0.028, 0.026, 16);
  recoil.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0, 0, barrelLen + 0.02, 0.030, 0.016, 0.09, 16);

  const nodesSpec = [
    { name: 'Tower_Root', children: [1, 2] },
    { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
    { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3] },
    { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: [0, 0, 0, 1], children: [4, 6] },
    { name: 'Barrel_Recoil', collector: recoil, translation: [0, 0, RECOIL_Z], children: [5] },
    { name: 'Muzzle_Socket', translation: [0, 0, barrelLen + 0.065] },
    {
      name: 'Eject_Socket',
      translation: [-0.105, 0.012, 0.18],
      extras: { ejectRight: [-0.94, 0.22, -0.22], ejectUp: [0.22, 0.96, -0.10], ejectBack: [-0.22, 0.05, -0.97] },
    },
  ];

  appendAnimatedBeltNodes(nodesSpec, 2, {
    name: 'AmmoBelt_0',
    points: [
      [0.31, 0.482, 0.24],
      [0.29, 0.630, 0.24],
      [0.17, 0.672, 0.24],
      [0.092, PITCH_Y + 0.012, 0.24],
    ],
    up: [0.38, 0.92, 0],
    linkPitch: 0.042,
    barrelIndex: 0,
    pitchFollowEnd: true,
    flipX: 1,
  });

  return {
    filename: 'Turret_level_0.glb',
    yawPosY: YAW_Y,
    barrelRecoilNodeIdxs: [4],
    recoilStroke: 0.09,
    sharedCollectors: { ammo_belt_link: buildAmmoBeltLinkCollector(0.042) },
    nodesSpec,
  };
}

// LV1: High-Detail 21st-Century 12.7mm Modernized M2HB RWS (CROWS II / Protector M151 style)
function buildLevel1Spec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const recoil = createPartMeshCollector();

  const YAW_Y = addLandGroundBase(base, { plinthR: 0.65, plinthH: 0.24, reach: 1.12 });
  const PITCH_Y = 0.64;
  const PITCH_Z = -0.04;

  // 1. Bolted Azimuth Deck + Chamfered Sub-Deck Collar (carriage strictly inside r = 0.355 => ZERO base overhang/holes!)
  addTurntableFlange(yaw, 0.40, 0.076, 16);
  yaw.addCylinder(MAT.CHASSIS_IRON, 0, 0.088, 0, 'y', 0.355, 0.368, 0.040, 28);
  yaw.addCylinder(MAT.ACCENT_PLATE, 0, 0.110, 0, 'y', 0.335, 0.348, 0.012, 28);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    yaw.addCylinder(MAT.MACHINED_STEEL, Math.cos(a) * 0.336, 0.116, Math.sin(a) * 0.336, 'y', 0.010, 0.010, 0.010, 6);
  }

  // 2. Armored Carriage Core & Proud 5-Rib Sloped Front Glacis (`x in [-0.19, 0.19], z in [-0.25, 0.27]`)
  yaw.addSculptedExtrudeX(
    MAT.CHASSIS_IRON,
    [
      [-0.25, 0.08],
      [0.27, 0.08],
      [0.27, 0.145],
      [0.155, 0.34],
      [-0.20, 0.34],
      [-0.26, 0.22],
    ],
    0,
    0.38,
    0.014,
  );
  // Sloped front armor plate + 5 proud machined glacis ribs + bolted trim bars
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.242, 0.214, 0.31, 0.022, 0.215, 0.006, 2, [1.03, 0, 0]);
  for (const rx of [-0.12, -0.06, 0, 0.06, 0.12]) {
    yaw.addCylBetween(MAT.ACCENT_PLATE, [rx, 0.155, 0.282], [rx, 0.335, 0.174], 0.011, 0.013, 8);
  }
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.338, 0.165, 0.33, 0.022, 0.038, 0.006, 1);
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.142, 0.278, 0.34, 0.022, 0.032, 0.006, 1);
  addRivetRow(yaw, [-0.135, 0.351, 0.165], [0.135, 0.351, 0.165], 5, 0.007, 0.008, 'y');
  addRivetRow(yaw, [-0.140, 0.155, 0.278], [0.140, 0.155, 0.278], 5, 0.007, 0.008, 'y');

  // Front vertical inspection hatch + twin tie-down shackles
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.114, 0.276, 0.22, 0.044, 0.014, 0.004, 1);
  for (const sx of [-0.09, 0.09]) {
    yaw.addCylinder(MAT.MACHINED_STEEL, sx, 0.114, 0.284, 'z', 0.008, 0.008, 0.008, 6);
    yaw.addRoundedBox(MAT.BARREL_STEEL, sx * 1.48, 0.116, 0.284, 0.028, 0.024, 0.024, 0.004, 1);
  }

  // Rear electronics drive bay + cooling louvers + dual power/sensor conduits
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.225, -0.254, 0.29, 0.20, 0.030, 0.008, 2);
  for (let i = 0; i < 4; i++) {
    yaw.addRoundedBox(MAT.BORE, 0, 0.155 + i * 0.040, -0.268, 0.20, 0.012, 0.012, 0.002, 1);
  }
  for (const s of [-1, 1]) {
    yaw.addHoseCurve(
      MAT.RUBBER,
      [
        [s * 0.11, 0.28, -0.255],
        [s * 0.195, 0.36, -0.22],
        [s * 0.212, 0.50, -0.14],
        [s * 0.195, PITCH_Y - 0.02, PITCH_Z - 0.04],
      ],
      0.011,
      18,
    );
  }

  // 3. Sculpted Twin Elevation Yoke Towers & Harmonic Drive Servo Drums (strictly behind z_yaw = +0.06)
  for (const s of [-1, 1]) {
    yaw.addSculptedExtrudeX(
      MAT.COMPOSITE_ARMOR,
      [
        [-0.24, 0.09],
        [0.06, 0.09],
        [0.05, 0.36],
        [0.02, PITCH_Y + 0.068],
        [-0.10, PITCH_Y + 0.068],
        [-0.24, 0.34],
      ],
      s * 0.160,
      0.062,
      0.012,
    );
    yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.188, PITCH_Y - 0.20, -0.08, 0.018, 0.34, 0.14, 0.006, 1);
    addRivetRow(yaw, [s * 0.198, PITCH_Y - 0.34, -0.12], [s * 0.198, PITCH_Y - 0.08, -0.12], 4, 0.007, 0.008, 'x');

    // Harmonic elevation servo drum & radial bolt ring
    yaw.addCylinder(MAT.CHASSIS_IRON, s * 0.198, PITCH_Y, PITCH_Z, 'x', 0.070, 0.070, 0.044, 18);
    yaw.addCylinder(MAT.ACCENT_PLATE, s * 0.218, PITCH_Y, PITCH_Z, 'x', 0.062, 0.064, 0.018, 18);
    yaw.addCylinder(MAT.BARREL_STEEL, s * 0.228, PITCH_Y, PITCH_Z, 'x', 0.028, 0.030, 0.016, 12);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      yaw.addCylinder(
        MAT.MACHINED_STEEL,
        s * 0.226,
        PITCH_Y + Math.cos(a) * 0.046,
        PITCH_Z + Math.sin(a) * 0.046,
        'x',
        0.007,
        0.007,
        0.010,
        6,
      );
    }

    // Twin rear hydraulic elevation actuators
    yaw.addCylBetween(MAT.BARREL_STEEL, [s * 0.065, 0.18, -0.22], [s * 0.065, 0.36, -0.25], 0.025, 0.028, 10);
    yaw.addCylBetween(MAT.MACHINED_STEEL, [s * 0.065, 0.35, -0.25], [s * 0.065, PITCH_Y - 0.125, PITCH_Z - 0.24], 0.015, 0.015, 10);
  }

  // 4. Tubular Steel Protective Brush-Guard / Roll-Cage Frame (`MAT.BARREL_STEEL`)
  yaw.addHoseCurve(
    MAT.BARREL_STEEL,
    [
      [-0.185, 0.132, 0.25],
      [-0.195, 0.145, 0.335],
      [0.0, 0.152, 0.352],
      [0.195, 0.145, 0.335],
      [0.185, 0.132, 0.25],
    ],
    0.013,
    20,
  );
  for (const s of [-1, 1]) {
    yaw.addCylBetween(MAT.BARREL_STEEL, [s * 0.190, 0.145, 0.330], [s * 0.165, 0.25, 0.225], 0.012, 0.012, 8);
    yaw.addRoundedBox(MAT.MACHINED_STEEL, s * 0.172, 0.24, 0.23, 0.028, 0.028, 0.028, 0.004, 1);
  }

  // 5. Left-Side (`+X`) Armored 400-Rd .50 Cal Ammo Hopper, Guard Cage & Contoured Belt Throat (`z = 0.12`)
  const hx = 0.37;
  const hy = 0.295;
  const hz = 0.08;
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, hx, hy, hz, 0.22, 0.30, 0.42, 0.016, 2);
  yaw.addRoundedBox(MAT.CHASSIS_IRON, hx, hy + 0.158, hz - 0.10, 0.234, 0.024, 0.21, 0.006, 2);
  yaw.addRoundedBox(MAT.ACCENT_PLATE, hx + 0.112, hy - 0.015, hz, 0.016, 0.19, 0.30, 0.005, 1);
  addRivetRow(yaw, [hx + 0.121, hy + 0.06, hz - 0.12], [hx + 0.121, hy + 0.06, hz + 0.12], 4, 0.006, 0.008, 'x');
  addRivetRow(yaw, [hx + 0.121, hy - 0.09, hz - 0.12], [hx + 0.121, hy - 0.09, hz + 0.12], 4, 0.006, 0.008, 'x');
  yaw.addRoundedBox(MAT.STENCIL, hx + 0.114, hy + 0.102, hz, 0.006, 0.014, 0.18, 0.001, 1);
  for (const lz of [hz - 0.11, hz + 0.11]) {
    yaw.addRoundedBox(MAT.MACHINED_STEEL, hx + 0.114, hy + 0.130, lz, 0.014, 0.044, 0.026, 0.003, 1);
  }
  // Gusseted steel hopper shelf + twin structural L-brackets anchored flush into carriage wall
  yaw.addRoundedBox(MAT.CHASSIS_IRON, hx, 0.132, hz, 0.255, 0.028, 0.455, 0.006, 2);
  for (const sz of [-0.14, 0.14]) {
    yaw.addRoundedBox(MAT.BARREL_STEEL, 0.275, 0.118, hz + sz, 0.19, 0.032, 0.044, 0.005, 1);
    yaw.addCylBetween(MAT.CHASSIS_IRON, [0.185, 0.095, hz + sz], [0.39, 0.130, hz + sz], 0.018, 0.018, 8);
  }
  // Protective tubular steel guard cage around ammo hopper
  yaw.addHoseCurve(
    MAT.BARREL_STEEL,
    [
      [0.20, 0.135, hz + 0.23],
      [0.505, 0.135, hz + 0.23],
      [0.505, 0.37, hz + 0.21],
      [0.505, 0.37, hz - 0.21],
      [0.505, 0.135, hz - 0.23],
      [0.20, 0.135, hz - 0.23],
    ],
    0.012,
    24,
  );
  // Contoured steel belt exit throat & curved underside feed guide rails aligned to z = 0.12 (clear of .50 BMG bullet tips & rims)
  addAmmoBoxExitChute(yaw, 0.33, 0.468, 0.12, 0.105, 0.215, 0.052);
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0.33, 0.445, 0.12, 0.155, 0.018, 0.265, 0.004, 1);
  yaw.addHoseCurve(
    MAT.MACHINED_STEEL,
    [
      [0.275, 0.485, 0.015],
      [0.265, 0.565, 0.015],
      [0.175, 0.605, 0.015],
    ],
    0.0085,
    12,
  );
  yaw.addHoseCurve(
    MAT.MACHINED_STEEL,
    [
      [0.275, 0.485, 0.228],
      [0.265, 0.565, 0.228],
      [0.175, 0.605, 0.228],
    ],
    0.0085,
    12,
  );

  // 6. Right-Side (`-X`) Compact Armored EO/IR + Laser Rangefinder Optical Pod (clears -X brass chute by ~20cm!)
  const ox = -0.335;
  const oy = 0.280;
  const oz = 0.060;
  yaw.addRoundedBox(MAT.CHASSIS_IRON, -0.255, 0.228, oz, 0.17, 0.034, 0.18, 0.006, 2);
  yaw.addCylBetween(MAT.BARREL_STEEL, [-0.185, 0.13, oz], [-0.33, 0.22, oz], 0.020, 0.020, 8);
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, ox, oy, oz, 0.155, 0.185, 0.265, 0.018, 2);
  yaw.addRoundedBox(MAT.CHASSIS_IRON, ox, oy + 0.088, oz + 0.068, 0.165, 0.020, 0.16, 0.005, 1);
  yaw.addRoundedBox(MAT.ACCENT_PLATE, ox - 0.080, oy, oz, 0.016, 0.125, 0.17, 0.005, 1);
  addRivetRow(yaw, [ox - 0.089, oy + 0.048, oz - 0.065], [ox - 0.089, oy + 0.048, oz + 0.065], 3, 0.006, 0.007, 'x');
  for (let i = 0; i < 4; i++) {
    yaw.addRoundedBox(MAT.BARREL_STEEL, ox, oy - 0.045 + i * 0.032, oz - 0.135, 0.12, 0.014, 0.016, 0.002, 1);
  }
  yaw.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, ox, oy + 0.040, oz + 0.132, 0.044, 0.031, 0.034, 16);
  yaw.addCylinder(MAT.OPTIC_BLUE, ox, oy + 0.040, oz + 0.126, 'z', 0.029, 0.029, 0.012, 16);
  yaw.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, ox, oy - 0.038, oz + 0.132, 0.034, 0.023, 0.034, 16);
  yaw.addCylinder(MAT.OPTIC_GREEN, ox, oy - 0.038, oz + 0.126, 'z', 0.021, 0.021, 0.012, 16);
  yaw.addHoseCurve(
    MAT.RUBBER,
    [
      [ox + 0.04, oy - 0.03, oz - 0.12],
      [-0.24, 0.21, -0.14],
      [-0.17, 0.20, -0.22],
    ],
    0.011,
    14,
  );

  // 7. `Turret_Pitch`: Soft-Mount Cradle + Twin Front Hydraulic Recoil Dampers
  for (const s of [-1, 1]) {
    pitch.addSculptedExtrudeX(
      MAT.CHASSIS_IRON,
      [
        [-0.30, -0.145],
        [-0.18, -0.145],
        [-0.08, -0.095],
        [0.39, -0.095],
        [0.41, -0.032],
        [0.32, -0.032],
        [0.25, -0.058],
        [0.07, -0.058],
        [0.04, 0.036],
        [-0.05, 0.036],
        [-0.08, -0.042],
        [-0.30, -0.045],
      ],
      s * 0.112,
      0.022,
      0.006,
    );
    pitch.addCylinder(MAT.ACCENT_PLATE, s * 0.126, 0, 0, 'x', 0.038, 0.038, 0.028, 14);
    pitch.addCylinder(MAT.MACHINED_STEEL, s * 0.138, 0, 0, 'x', 0.018, 0.018, 0.016, 10);
    // Twin front hydraulic recoil dampener cylinders
    pitch.addCylinder(MAT.BARREL_STEEL, s * 0.088, -0.068, 0.24, 'z', 0.021, 0.021, 0.22, 12);
    pitch.addCylinder(MAT.MACHINED_STEEL, s * 0.088, -0.068, 0.37, 'z', 0.013, 0.013, 0.12, 10);
    // Twin rear clevis ears
    pitch.addRoundedBox(MAT.CRADLE_OD, s * 0.065, -0.125, -0.24, 0.022, 0.052, 0.056, 0.005, 1);
  }
  pitch.addRoundedBox(MAT.ACCENT_PLATE, 0, -0.074, 0.39, 0.23, 0.044, 0.056, 0.008, 2);
  pitch.addCylinder(MAT.MACHINED_STEEL, 0, -0.125, -0.24, 'x', 0.013, 0.013, 0.165, 10);

  // 8. Faceted Multi-Layered Armored M2HB Receiver Module (`z = -0.44..0.40`)
  pitch.addRoundedBox(MAT.BARREL_STEEL, 0, 0.005, -0.02, 0.158, 0.182, 0.84, 0.010, 2);
  pitch.addSculptedExtrudeX(
    MAT.COMPOSITE_ARMOR,
    [
      [-0.44, -0.072],
      [0.40, -0.072],
      [0.40, 0.072],
      [0.34, 0.112],
      [-0.38, 0.112],
      [-0.45, 0.052],
    ],
    0,
    0.188,
    0.014,
  );
  for (const s of [-1, 1]) {
    pitch.addRoundedBox(MAT.ACCENT_PLATE, s * 0.096, 0.015, -0.18, 0.014, 0.115, 0.36, 0.005, 1);
    addRivetRow(pitch, [s * 0.104, 0.058, -0.32], [s * 0.104, 0.058, -0.04], 5, 0.0055, 0.007, 'x');
    addRivetRow(pitch, [s * 0.104, -0.032, -0.32], [s * 0.104, -0.032, -0.04], 5, 0.0055, 0.007, 'x');
  }
  // Hinged top feed cover + full-length Picatinny rail + forward aiming laser
  pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.114, -0.02, 0.146, 0.020, 0.70, 0.005, 2);
  pitch.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.128, -0.02, 0.044, 0.014, 0.62, 0.003, 1);
  for (let i = 0; i < 10; i++) {
    pitch.addBox(MAT.BARREL_STEEL, 0, 0.137, -0.28 + i * 0.056, 0.048, 0.007, 0.024);
  }
  pitch.addRoundedBox(MAT.BARREL_STEEL, 0, 0.150, 0.31, 0.068, 0.028, 0.068, 0.006, 1);
  pitch.addHollowTubeZ(MAT.CHASSIS_IRON, MAT.BORE, 0.016, 0.150, 0.344, 0.013, 0.009, 0.016, 12);
  pitch.addCylinder(MAT.OPTIC_GREEN, 0.016, 0.150, 0.342, 'z', 0.009, 0.009, 0.008, 12);
  pitch.addRoundedBox(MAT.MACHINED_STEEL, 0, 0.124, -0.39, 0.054, 0.016, 0.042, 0.003, 1);

  // Rear unmanned electric firing solenoid + twin hydraulic buffer tubes + control cable
  pitch.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.008, -0.455, 0.164, 0.168, 0.036, 0.008, 2);
  pitch.addRoundedBox(MAT.BARREL_STEEL, 0, 0.015, -0.505, 0.068, 0.095, 0.078, 0.008, 2);
  pitch.addCylinder(MAT.BRASS, 0, 0.042, -0.548, 'z', 0.012, 0.012, 0.018, 10);
  for (const s of [-1, 1]) {
    pitch.addCylinder(MAT.BARREL_STEEL, s * 0.054, -0.020, -0.502, 'z', 0.021, 0.021, 0.088, 12);
    pitch.addCylinder(MAT.MACHINED_STEEL, s * 0.054, -0.020, -0.548, 'z', 0.024, 0.024, 0.014, 12);
  }
  pitch.addHoseCurve(
    MAT.RUBBER,
    [
      [0.0, 0.042, -0.556],
      [-0.04, -0.04, -0.57],
      [-0.06, -0.09, -0.44],
      [-0.04, -0.09, -0.26],
    ],
    0.009,
    14,
  );

  // Right-side (`-X`) motorized linear cocking actuator
  pitch.addCylinder(MAT.BARREL_STEEL, -0.106, 0.048, -0.20, 'z', 0.018, 0.018, 0.28, 12);
  pitch.addCylinder(MAT.MACHINED_STEEL, -0.106, 0.048, -0.01, 'z', 0.010, 0.010, 0.14, 10);
  pitch.addRoundedBox(MAT.ACCENT_PLATE, -0.096, 0.036, 0.03, 0.032, 0.034, 0.044, 0.005, 1);

  // 9. Engineered `+X` Input Feedway Throat & `-X` Downward-Angled Armored Brass Ejection Hood (`z_pitch = 0.16`)
  // `+X` Input Feedway
  pitch.addRoundedBox(MAT.CHASSIS_IRON, 0.098, 0.015, 0.16, 0.022, 0.086, 0.240, 0.004, 1);
  for (const bz of [0.058, 0.16, 0.262]) {
    pitch.addCylinder(MAT.MACHINED_STEEL, 0.110, 0.050, bz, 'x', 0.006, 0.006, 0.008, 6);
    pitch.addCylinder(MAT.MACHINED_STEEL, 0.110, -0.020, bz, 'x', 0.006, 0.006, 0.008, 6);
  }
  pitch.addBox(MAT.BORE, 0.104, 0.015, 0.16, 0.016, 0.048, 0.206);
  pitch.addRoundedBox(MAT.MACHINED_STEEL, 0.118, 0.045, 0.16, 0.036, 0.011, 0.214, 0.003, 1, [0, 0, 0.34]);
  pitch.addRoundedBox(MAT.MACHINED_STEEL, 0.118, -0.015, 0.16, 0.036, 0.011, 0.214, 0.003, 1, [0, 0, -0.34]);
  pitch.addRoundedBox(MAT.ACCENT_PLATE, 0.112, 0.058, 0.16, 0.034, 0.016, 0.232, 0.004, 1, [0, 0, -0.18]);

  // `-X` Flush Rectangular Firearm Ejection Port (matching `+X` input style, hinged dust cover + brass deflector)
  pitch.addRoundedBox(MAT.CHASSIS_IRON, -0.098, 0.008, 0.16, 0.020, 0.084, 0.168, 0.004, 1);
  for (const bz of [0.090, 0.16, 0.230]) {
    pitch.addCylinder(MAT.MACHINED_STEEL, -0.109, 0.042, bz, 'x', 0.0055, 0.0055, 0.008, 6);
    pitch.addCylinder(MAT.MACHINED_STEEL, -0.109, -0.026, bz, 'x', 0.0055, 0.0055, 0.008, 6);
  }
  pitch.addBox(MAT.BORE, -0.104, 0.008, 0.16, 0.016, 0.044, 0.132);
  pitch.addBox(MAT.BARREL_STEEL, -0.106, 0.032, 0.16, 0.012, 0.007, 0.138);
  pitch.addBox(MAT.BARREL_STEEL, -0.106, -0.016, 0.16, 0.012, 0.007, 0.138);
  pitch.addBox(MAT.BARREL_STEEL, -0.106, 0.008, 0.228, 0.012, 0.055, 0.008);
  pitch.addBox(MAT.BARREL_STEEL, -0.106, 0.008, 0.092, 0.012, 0.055, 0.008);
  // Hinged open dust-cover flap + rear brass deflector bumper
  pitch.addCylinder(MAT.MACHINED_STEEL, -0.111, 0.038, 0.16, 'z', 0.0045, 0.0045, 0.138, 8);
  pitch.addRoundedBox(MAT.ACCENT_PLATE, -0.118, 0.052, 0.16, 0.026, 0.008, 0.136, 0.002, 1, [0, 0, -0.45]);
  pitch.addRoundedBox(MAT.BARREL_STEEL, -0.114, 0.008, 0.086, 0.020, 0.048, 0.016, 0.004, 1, [0, 0.35, 0]);

  // 10. Custom Heavy Modernized M2HB QCB Barrel (3D Perforated Shroud + Rail Clamps + 8-Flute Barrel + 3-Baffle Brake)
  pitch.addCylinder(MAT.ACCENT_PLATE, 0, 0, 0.415, 'z', 0.074, 0.076, 0.036, 20);
  pitch.addRoundedBox(MAT.MACHINED_STEEL, 0.072, 0.022, 0.415, 0.032, 0.018, 0.042, 0.004, 1);
  pitch.addPerforatedJacketZ(MAT.BARREL_STEEL, MAT.ACCENT_PLATE, {
    cx: 0,
    cy: 0,
    zStart: 0.43,
    len: 0.36,
    rOuter: 0.066,
    rInner: 0.048,
    rings: 3,
    holesPerRing: 6,
    holeR: 0.0215,
    zPadRear: 0.032,
    zPadFront: 0.032,
    segsPerSide: 6,
    angleOffset: 0,
  });
  for (const cz of [0.46, 0.76]) {
    pitch.addCylinder(MAT.ACCENT_PLATE, 0, 0, cz, 'z', 0.071, 0.071, 0.018, 20);
  }
  pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.070, 0.61, 0.046, 0.014, 0.32, 0.003, 1);
  pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, -0.070, 0.61, 0.046, 0.014, 0.32, 0.003, 1);
  pitch.addCylinder(MAT.MACHINED_STEEL, 0, 0, 0.805, 'z', 0.046, 0.064, 0.030, 18);

  const RECOIL_Z = 0.42;
  const barrelPts = [
    new THREE.Vector2(0.037, -0.02),
    new THREE.Vector2(0.037, 0.38),
    new THREE.Vector2(0.034, 0.42),
    new THREE.Vector2(0.030, 0.92),
    new THREE.Vector2(0.026, 1.44),
  ];
  const bGeo = scaleLatheUvs(new THREE.LatheGeometry(barrelPts, 20), barrelPts);
  bGeo.rotateX(Math.PI / 2);
  recoil.addThreeGeo(MAT.BARREL_STEEL, bGeo, [0, 0, 0]);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    recoil.addCylinder(MAT.BORE, Math.cos(a) * 0.027, Math.sin(a) * 0.027, 0.88, 'z', 0.0048, 0.0048, 0.84, 6);
  }
  recoil.addCylinder(MAT.ACCENT_PLATE, 0, 0, 0.88, 'z', 0.035, 0.035, 0.042, 16);
  recoil.addCylinder(MAT.MACHINED_STEEL, 0, 0, 1.41, 'z', 0.031, 0.029, 0.032, 16);

  // Sculpted 3-baffle heavy .50 cal tank-style muzzle brake (`z_local = 1.44..1.66`)
  for (const bz of [1.45, 1.515, 1.58, 1.64]) {
    recoil.addRoundedBox(MAT.BARREL_STEEL, 0, 0, bz, 0.088, 0.064, 0.028, 0.006, 2);
  }
  for (const sy of [-1, 1]) {
    recoil.addRoundedBox(MAT.ACCENT_PLATE, 0, sy * 0.026, 1.545, 0.070, 0.016, 0.195, 0.004, 1);
  }
  recoil.addBox(MAT.BORE, 0, 0, 1.545, 0.054, 0.034, 0.175);
  recoil.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0, 0, 1.655, 0.030, 0.017, 0.045, 16);

  const nodesSpec = [
    { name: 'Tower_Root', children: [1, 2] },
    { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
    { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3] },
    { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: [0, 0, 0, 1], children: [4, 6] },
    { name: 'Barrel_Recoil', collector: recoil, translation: [0, 0, RECOIL_Z], children: [5] },
    { name: 'Muzzle_Socket', translation: [0, 0, 1.68] },
    {
      name: 'Eject_Socket',
      translation: [-0.125, 0.006, 0.16],
      extras: { ejectRight: [-0.94, -0.25, 0.0], ejectUp: [-0.24, 0.96, 0.0], ejectBack: [0.0, 0.0, -1.0] },
    },
  ];

  appendAnimatedBeltNodes(nodesSpec, 2, {
    name: 'AmmoBelt_0',
    points: [
      [0.33, 0.478, 0.12],
      [0.315, 0.638, 0.12],
      [0.215, 0.688, 0.12],
      [0.108, PITCH_Y + 0.015, 0.12],
    ],
    up: [0.38, 0.92, 0],
    linkPitch: 0.044,
    barrelIndex: 0,
    pitchFollowEnd: true,
    flipX: 1,
  });

  return {
    filename: 'Turret_level_1.glb',
    yawPosY: YAW_Y,
    barrelRecoilNodeIdxs: [4],
    recoilStroke: 0.13,
    sharedCollectors: { ammo_belt_link: buildAmmoBeltLinkCollector(0.044) },
    nodesSpec,
  };
}

// LV2: Modernized Duo M2HB .50 cal RWS with Split Ballistic Shield (`lv2_duo_m2_concept_v3`)
function buildLevel2Spec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const recoilL = createPartMeshCollector();
  const recoilR = createPartMeshCollector();

  const YAW_Y = addLandGroundBase(base, { plinthR: 0.72, plinthH: 0.24, reach: 1.20 });
  const PITCH_Y = 0.68;
  const PITCH_Z = -0.06;

  // 1. Bolted Azimuth Deck & Sub-Deck Collar (all lower corners strictly inside r = 0.425 => ZERO base overhang)
  addTurntableFlange(yaw, 0.46, 0.080, 16);
  yaw.addCylinder(MAT.CHASSIS_IRON, 0, 0.092, 0, 'y', 0.425, 0.438, 0.042, 32);
  yaw.addCylinder(MAT.ACCENT_PLATE, 0, 0.114, 0, 'y', 0.404, 0.416, 0.012, 32);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    yaw.addCylinder(MAT.MACHINED_STEEL, Math.cos(a) * 0.406, 0.120, Math.sin(a) * 0.406, 'y', 0.010, 0.010, 0.010, 6);
  }

  // 2. Wide Armored Carriage Core & 7-Rib Sloped Front Glacis (`x in [-0.28, 0.28], z in [-0.26, 0.26]`)
  yaw.addSculptedExtrudeX(
    MAT.CHASSIS_IRON,
    [
      [-0.26, 0.08],
      [0.26, 0.08],
      [0.26, 0.145],
      [0.15, 0.33],
      [-0.22, 0.33],
      [-0.27, 0.21],
    ],
    0,
    0.56,
    0.016,
  );
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.236, 0.205, 0.46, 0.022, 0.205, 0.006, 2, [1.02, 0, 0]);
  for (const rx of [-0.18, -0.12, -0.06, 0, 0.06, 0.12, 0.18]) {
    yaw.addCylBetween(MAT.ACCENT_PLATE, [rx, 0.155, 0.274], [rx, 0.326, 0.168], 0.011, 0.013, 8);
  }
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.332, 0.160, 0.48, 0.022, 0.036, 0.006, 1);
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.142, 0.270, 0.49, 0.022, 0.032, 0.006, 1);
  addRivetRow(yaw, [-0.20, 0.345, 0.160], [0.20, 0.345, 0.160], 7, 0.007, 0.008, 'y');
  addRivetRow(yaw, [-0.21, 0.155, 0.270], [0.21, 0.155, 0.270], 7, 0.007, 0.008, 'y');

  // Front inspection hatch + tie-down shackles + tubular brush-guard bumper hoop
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.114, 0.268, 0.34, 0.044, 0.014, 0.004, 1);
  for (const sx of [-0.15, 0.15]) {
    yaw.addCylinder(MAT.MACHINED_STEEL, sx, 0.114, 0.276, 'z', 0.008, 0.008, 0.008, 6);
    yaw.addRoundedBox(MAT.BARREL_STEEL, sx * 1.48, 0.116, 0.276, 0.028, 0.024, 0.024, 0.004, 1);
  }
  yaw.addHoseCurve(
    MAT.BARREL_STEEL,
    [
      [-0.27, 0.132, 0.24],
      [-0.28, 0.146, 0.325],
      [0.0, 0.154, 0.348],
      [0.28, 0.146, 0.325],
      [0.27, 0.132, 0.24],
    ],
    0.013,
    22,
  );
  for (const s of [-1, 1]) {
    yaw.addCylBetween(MAT.BARREL_STEEL, [s * 0.275, 0.146, 0.322], [s * 0.245, 0.245, 0.218], 0.012, 0.012, 8);
    yaw.addRoundedBox(MAT.MACHINED_STEEL, s * 0.250, 0.238, 0.222, 0.028, 0.028, 0.028, 0.004, 1);
  }

  // Rear electronics bay + cooling louvers + dual umbilical conduits to outer yoke drums
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.222, -0.264, 0.44, 0.195, 0.032, 0.008, 2);
  for (let i = 0; i < 4; i++) {
    yaw.addRoundedBox(MAT.BORE, 0, 0.154 + i * 0.040, -0.278, 0.32, 0.012, 0.012, 0.002, 1);
  }

  // 3. Wide Outer Elevation Yoke Towers & Harmonic Drive Servo Drums (`x = +-0.352`, strictly behind `z_yaw = +0.04`)
  for (const s of [-1, 1]) {
    // Lower pedestal seated strictly inside sub-deck collar (`x = +-0.305`, corner `r = 0.408 <= 0.425`)
    yaw.addSculptedExtrudeX(
      MAT.CHASSIS_IRON,
      [
        [-0.23, 0.088],
        [0.04, 0.088],
        [0.02, 0.34],
        [-0.23, 0.34],
      ],
      s * 0.305,
      0.064,
      0.012,
    );
    // Flared upper yoke arm sweeping outward to `x = +-0.352` at `PITCH_Y`
    yaw.addCylBetween(MAT.COMPOSITE_ARMOR, [s * 0.310, 0.29, -0.09], [s * 0.352, PITCH_Y - 0.03, PITCH_Z], 0.042, 0.048, 10);
    yaw.addSculptedExtrudeX(
      MAT.COMPOSITE_ARMOR,
      [
        [-0.20, 0.32],
        [0.02, 0.32],
        [0.01, PITCH_Y + 0.068],
        [-0.12, PITCH_Y + 0.068],
        [-0.22, 0.42],
      ],
      s * 0.352,
      0.058,
      0.012,
    );
    yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.380, PITCH_Y - 0.17, -0.09, 0.018, 0.28, 0.13, 0.006, 1);
    addRivetRow(yaw, [s * 0.390, PITCH_Y - 0.29, -0.12], [s * 0.390, PITCH_Y - 0.06, -0.12], 4, 0.007, 0.008, 'x');

    // Harmonic elevation servo drum & radial bolt ring
    yaw.addCylinder(MAT.CHASSIS_IRON, s * 0.388, PITCH_Y, PITCH_Z, 'x', 0.072, 0.072, 0.044, 18);
    yaw.addCylinder(MAT.ACCENT_PLATE, s * 0.408, PITCH_Y, PITCH_Z, 'x', 0.064, 0.066, 0.018, 18);
    yaw.addCylinder(MAT.BARREL_STEEL, s * 0.418, PITCH_Y, PITCH_Z, 'x', 0.028, 0.030, 0.016, 12);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      yaw.addCylinder(
        MAT.MACHINED_STEEL,
        s * 0.416,
        PITCH_Y + Math.cos(a) * 0.047,
        PITCH_Z + Math.sin(a) * 0.047,
        'x',
        0.007,
        0.007,
        0.010,
        6,
      );
    }
    yaw.addHoseCurve(
      MAT.RUBBER,
      [
        [s * 0.18, 0.27, -0.265],
        [s * 0.32, 0.36, -0.23],
        [s * 0.38, 0.52, -0.16],
        [s * 0.385, PITCH_Y - 0.03, PITCH_Z - 0.05],
      ],
      0.011,
      18,
    );

    // Twin rear hydraulic elevation actuators
    yaw.addCylBetween(MAT.BARREL_STEEL, [s * 0.165, 0.18, -0.22], [s * 0.165, 0.37, -0.25], 0.025, 0.028, 10);
    yaw.addCylBetween(MAT.MACHINED_STEEL, [s * 0.165, 0.36, -0.25], [s * 0.165, PITCH_Y - 0.125, PITCH_Z - 0.24], 0.015, 0.015, 10);

    // 4. Symmetrical Left (`+X`) & Right (`-X`) Caged 400-Rd Armored Ammo Hoppers (aligned to `z = 0.12`)
    const hx = s * 0.545;
    const hy = 0.305;
    const hz = 0.08;
    yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, hx, hy, hz, 0.21, 0.30, 0.40, 0.016, 2);
    yaw.addRoundedBox(MAT.CHASSIS_IRON, hx, hy + 0.158, hz - 0.095, 0.224, 0.024, 0.20, 0.006, 2);
    yaw.addRoundedBox(MAT.ACCENT_PLATE, hx + s * 0.107, hy - 0.015, hz, 0.016, 0.19, 0.28, 0.005, 1);
    addRivetRow(yaw, [hx + s * 0.116, hy + 0.06, hz - 0.11], [hx + s * 0.116, hy + 0.06, hz + 0.11], 4, 0.006, 0.008, 'x');
    addRivetRow(yaw, [hx + s * 0.116, hy - 0.09, hz - 0.11], [hx + s * 0.116, hy - 0.09, hz + 0.11], 4, 0.006, 0.008, 'x');
    yaw.addRoundedBox(MAT.STENCIL, hx + s * 0.109, hy + 0.102, hz, 0.006, 0.014, 0.17, 0.001, 1);
    for (const lz of [hz - 0.10, hz + 0.10]) {
      yaw.addRoundedBox(MAT.MACHINED_STEEL, hx + s * 0.109, hy + 0.130, lz, 0.014, 0.044, 0.026, 0.003, 1);
    }
    // Gusseted hopper shelf + L-brackets + protective outer tubular steel cage
    yaw.addRoundedBox(MAT.CHASSIS_IRON, hx, 0.142, hz, 0.245, 0.028, 0.435, 0.006, 2);
    for (const sz of [-0.13, 0.13]) {
      yaw.addRoundedBox(MAT.BARREL_STEEL, s * 0.435, 0.128, hz + sz, 0.22, 0.032, 0.044, 0.005, 1);
      yaw.addCylBetween(MAT.CHASSIS_IRON, [s * 0.335, 0.095, hz + sz], [s * 0.56, 0.140, hz + sz], 0.018, 0.018, 8);
    }
    yaw.addHoseCurve(
      MAT.BARREL_STEEL,
      [
        [s * 0.36, 0.145, hz + 0.22],
        [s * 0.675, 0.145, hz + 0.22],
        [s * 0.675, 0.38, hz + 0.20],
        [s * 0.675, 0.38, hz - 0.20],
        [s * 0.675, 0.145, hz - 0.22],
        [s * 0.36, 0.145, hz - 0.22],
      ],
      0.012,
      24,
    );
    // Contoured belt exit throat + twin curved guide rails clear of .50 BMG bullet tips & rims (`z = 0.015, 0.228`)
    addAmmoBoxExitChute(yaw, s * 0.505, 0.478, 0.12, 0.105, 0.215, 0.052);
    yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.505, 0.455, 0.12, 0.155, 0.018, 0.265, 0.004, 1);
    for (const gz of [0.015, 0.228]) {
      yaw.addHoseCurve(
        MAT.MACHINED_STEEL,
        [
          [s * 0.455, 0.495, gz],
          [s * 0.440, 0.585, gz],
          [s * 0.355, 0.635, gz],
        ],
        0.0085,
        12,
      );
    }
  }

  // 5. `Turret_Pitch`: Twin Soft-Mount Cradle & Central Forged Bridge (bottom directly under guns stays 100% OPEN)
  pitch.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.062, -0.02, 0.25, 0.072, 0.66, 0.012, 2);
  pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.102, -0.02, 0.21, 0.020, 0.58, 0.006, 1);
  pitch.addRoundedBox(MAT.ACCENT_PLATE, 0, -0.074, 0.39, 0.58, 0.044, 0.056, 0.008, 2);
  for (const s of [-1, 1]) {
    pitch.addSculptedExtrudeX(
      MAT.CHASSIS_IRON,
      [
        [-0.30, -0.145],
        [-0.18, -0.145],
        [-0.08, -0.095],
        [0.39, -0.095],
        [0.41, -0.032],
        [0.32, -0.032],
        [0.27, -0.058],
        [0.07, -0.058],
        [0.04, 0.036],
        [-0.05, 0.036],
        [-0.08, -0.042],
        [-0.30, -0.045],
      ],
      s * 0.306,
      0.022,
      0.006,
    );
    pitch.addCylinder(MAT.ACCENT_PLATE, s * 0.320, 0, 0, 'x', 0.038, 0.038, 0.028, 14);
    pitch.addCylinder(MAT.MACHINED_STEEL, s * 0.332, 0, 0, 'x', 0.018, 0.018, 0.016, 10);
    pitch.addRoundedBox(MAT.CRADLE_OD, s * 0.165, -0.125, -0.24, 0.024, 0.054, 0.058, 0.005, 1);
    pitch.addCylinder(MAT.MACHINED_STEEL, s * 0.165, -0.125, -0.24, 'x', 0.013, 0.013, 0.048, 8);
  }

  // Rear synchronization cross-bar between twin receivers
  pitch.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.008, -0.44, 0.42, 0.095, 0.040, 0.008, 2);

  // 6. Center-Mounted Twin-Lens EO/IR + Thermal Gimbal Pod (`detectHidden: true`) & Whip Antenna
  pitch.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.132, 0.04, 0.105, 0.052, 0.13, 0.008, 2);
  pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.188, 0.04, 0.138, 0.096, 0.23, 0.016, 2);
  pitch.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.232, 0.095, 0.144, 0.018, 0.13, 0.004, 1);
  for (let i = 0; i < 4; i++) {
    pitch.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.238, -0.05 + i * 0.026, 0.10, 0.010, 0.012, 0.002, 1);
  }
  pitch.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0.033, 0.188, 0.155, 0.032, 0.022, 0.028, 16);
  pitch.addCylinder(MAT.OPTIC_BLUE, 0.033, 0.188, 0.150, 'z', 0.021, 0.021, 0.010, 16);
  pitch.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, -0.033, 0.188, 0.155, 0.032, 0.022, 0.028, 16);
  pitch.addCylinder(MAT.OPTIC_GREEN, -0.033, 0.188, 0.150, 'z', 0.021, 0.021, 0.010, 16);
  addWhipAntenna(pitch, -0.08, 0.112, -0.34, 0.44);

  // Single Continuous Wide Ballistic Gun Shield with Deep Lower Apron & Shared Central U-Cutout (`1.14m x 0.67m`)
  {
    const shShape = new THREE.Shape();
    shShape.moveTo(-0.525, -0.340);
    shShape.lineTo(0.525, -0.340);
    shShape.lineTo(0.570, -0.295);
    shShape.lineTo(0.570, 0.285);
    shShape.lineTo(0.525, 0.330);
    shShape.lineTo(0.330, 0.330);
    shShape.lineTo(0.295, 0.300);
    shShape.lineTo(0.295, -0.063);
    shShape.lineTo(0.283, -0.085);
    shShape.lineTo(0.263, -0.095);
    shShape.lineTo(-0.263, -0.095);
    shShape.lineTo(-0.283, -0.085);
    shShape.lineTo(-0.295, -0.063);
    shShape.lineTo(-0.295, 0.300);
    shShape.lineTo(-0.330, 0.330);
    shShape.lineTo(-0.525, 0.330);
    shShape.lineTo(-0.570, 0.285);
    shShape.lineTo(-0.570, -0.295);
    shShape.closePath();

    const shGeo = new THREE.ExtrudeGeometry(shShape, {
      depth: 0.024,
      bevelEnabled: true,
      bevelThickness: 0.006,
      bevelSize: 0.006,
      bevelSegments: 2,
      curveSegments: 8,
    });
    scaleExtrudeUvs(shGeo);
    shGeo.translate(0, 0, -0.012);
    const shRx = -0.18;
    const shZ = 0.49;
    pitch.addThreeGeo(MAT.COMPOSITE_ARMOR, shGeo, [0, 0, shZ], [shRx, 0, 0]);

    const placeOnShield = (lx, ly, lz) => [
      lx,
      ly * Math.cos(-shRx) + lz * Math.sin(-shRx),
      shZ - ly * Math.sin(-shRx) + lz * Math.cos(-shRx),
    ];

    // Deep lower reinforcement apron strip + extended outer wing stiffener bevels
    pitch.addRoundedBox(MAT.ACCENT_PLATE, ...placeOnShield(0, -0.275, 0.016), 0.98, 0.054, 0.012, 0.004, 1, [shRx, 0, 0]);
    for (const s of [-1, 1]) {
      pitch.addRoundedBox(MAT.ACCENT_PLATE, ...placeOnShield(s * 0.43, 0.00, 0.016), 0.046, 0.45, 0.012, 0.004, 1, [shRx, 0, 0]);
      for (const by of [-0.275, -0.195, -0.115, -0.035, 0.045, 0.125]) {
        const [bx, byW, bzW] = placeOnShield(s * 0.325, by, 0.020);
        pitch.addCylinder(MAT.MACHINED_STEEL, bx, byW, bzW, 'z', 0.0075, 0.0075, 0.012, 6);
      }
      for (const bxOut of [0.47, 0.52]) {
        const [bx, byW, bzW] = placeOnShield(s * bxOut, -0.275, 0.022);
        pitch.addCylinder(MAT.MACHINED_STEEL, bx, byW, bzW, 'z', 0.0075, 0.0075, 0.012, 6);
      }
      // Stout rear gussets anchoring deep shield apron to front cradle bridge & outer cradle cheeks
      pitch.addCylBetween(MAT.BARREL_STEEL, [s * 0.18, -0.075, 0.39], placeOnShield(s * 0.18, -0.220, -0.014), 0.015, 0.015, 8);
      pitch.addCylBetween(MAT.BARREL_STEEL, [s * 0.306, -0.075, 0.38], placeOnShield(s * 0.38, -0.220, -0.014), 0.015, 0.015, 8);
    }
  }

  // 7. Twin Modernized M2HB Guns + Twin 3D Perforated QCB Barrels
  const RECOIL_Z = 0.42;
  for (const [s, rec] of [
    [1, recoilL],
    [-1, recoilR],
  ]) {
    const bx = s * 0.205;

    // Twin front hydraulic recoil dampers flanking each gun (`x = bx +- 0.070`)
    for (const dx of [-0.070, 0.070]) {
      pitch.addCylinder(MAT.BARREL_STEEL, bx + dx, -0.068, 0.24, 'z', 0.019, 0.019, 0.22, 10);
      pitch.addCylinder(MAT.MACHINED_STEEL, bx + dx, -0.068, 0.37, 'z', 0.012, 0.012, 0.12, 8);
    }

    // Faceted armored M2HB receiver module (`width = 0.172`, `z = -0.44..0.40`)
    pitch.addRoundedBox(MAT.BARREL_STEEL, bx, 0.005, -0.02, 0.148, 0.175, 0.84, 0.010, 2);
    pitch.addSculptedExtrudeX(
      MAT.COMPOSITE_ARMOR,
      [
        [-0.44, -0.070],
        [0.40, -0.070],
        [0.40, 0.070],
        [0.34, 0.108],
        [-0.38, 0.108],
        [-0.45, 0.050],
      ],
      bx,
      0.172,
      0.012,
    );
    // Outer side armor applique + rivets
    pitch.addRoundedBox(MAT.ACCENT_PLATE, bx + s * 0.088, 0.015, -0.18, 0.014, 0.110, 0.36, 0.005, 1);
    addRivetRow(pitch, [bx + s * 0.096, 0.056, -0.32], [bx + s * 0.096, 0.056, -0.04], 5, 0.0055, 0.007, 'x');
    addRivetRow(pitch, [bx + s * 0.096, -0.030, -0.32], [bx + s * 0.096, -0.030, -0.04], 5, 0.0055, 0.007, 'x');

    // Hinged top feed cover + 10-slot Picatinny rail + rear cover latch
    pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, bx, 0.110, -0.02, 0.134, 0.018, 0.68, 0.005, 2);
    pitch.addRoundedBox(MAT.ACCENT_PLATE, bx, 0.123, -0.02, 0.042, 0.012, 0.60, 0.003, 1);
    for (let i = 0; i < 10; i++) {
      pitch.addBox(MAT.BARREL_STEEL, bx, 0.131, -0.27 + i * 0.054, 0.046, 0.006, 0.022);
    }
    pitch.addRoundedBox(MAT.MACHINED_STEEL, bx, 0.120, -0.385, 0.048, 0.014, 0.038, 0.003, 1);

    // Rear unmanned firing solenoid + twin hydraulic buffers + control cable
    pitch.addRoundedBox(MAT.CHASSIS_IRON, bx, 0.008, -0.455, 0.152, 0.160, 0.034, 0.008, 2);
    pitch.addRoundedBox(MAT.BARREL_STEEL, bx, 0.015, -0.502, 0.064, 0.088, 0.074, 0.008, 2);
    pitch.addCylinder(MAT.BRASS, bx, 0.040, -0.543, 'z', 0.011, 0.011, 0.016, 10);
    for (const dx of [-0.048, 0.048]) {
      pitch.addCylinder(MAT.BARREL_STEEL, bx + dx, -0.020, -0.500, 'z', 0.019, 0.019, 0.082, 12);
      pitch.addCylinder(MAT.MACHINED_STEEL, bx + dx, -0.020, -0.543, 'z', 0.022, 0.022, 0.014, 12);
    }
    pitch.addHoseCurve(
      MAT.RUBBER,
      [
        [bx, 0.040, -0.551],
        [bx - s * 0.03, -0.04, -0.56],
        [bx - s * 0.05, -0.085, -0.44],
        [bx - s * 0.04, -0.085, -0.26],
      ],
      0.0085,
      12,
    );

    // Outer bolted rectangular input feed throat (`x = bx + s * 0.090, z_pitch = +0.18` => `z_yaw = +0.12`, clear of yoke drum!)
    const fx = bx + s * 0.090;
    pitch.addRoundedBox(MAT.CHASSIS_IRON, fx, 0.015, 0.18, 0.020, 0.084, 0.240, 0.004, 1);
    for (const bz of [0.078, 0.18, 0.282]) {
      pitch.addCylinder(MAT.MACHINED_STEEL, fx + s * 0.011, 0.048, bz, 'x', 0.0055, 0.0055, 0.008, 6);
      pitch.addCylinder(MAT.MACHINED_STEEL, fx + s * 0.011, -0.018, bz, 'x', 0.0055, 0.0055, 0.008, 6);
    }
    pitch.addBox(MAT.BORE, fx + s * 0.006, 0.015, 0.18, 0.016, 0.046, 0.206);
    pitch.addRoundedBox(MAT.MACHINED_STEEL, fx + s * 0.018, 0.044, 0.18, 0.034, 0.010, 0.214, 0.003, 1, [0, 0, s * 0.34]);
    pitch.addRoundedBox(MAT.MACHINED_STEEL, fx + s * 0.018, -0.014, 0.18, 0.034, 0.010, 0.214, 0.003, 1, [0, 0, -s * 0.34]);
    pitch.addRoundedBox(MAT.ACCENT_PLATE, fx + s * 0.013, 0.056, 0.18, 0.032, 0.015, 0.232, 0.004, 1, [0, 0, -s * 0.18]);

    // Flush rectangular bottom brass ejection port (`-Y`) directly under each receiver (`z_pitch = +0.16`)
    pitch.addRoundedBox(MAT.CHASSIS_IRON, bx, -0.074, 0.16, 0.118, 0.018, 0.172, 0.004, 1);
    pitch.addBox(MAT.BORE, bx, -0.079, 0.16, 0.074, 0.014, 0.136);
    pitch.addBox(MAT.BARREL_STEEL, bx + 0.041, -0.082, 0.16, 0.008, 0.010, 0.144);
    pitch.addBox(MAT.BARREL_STEEL, bx - 0.041, -0.082, 0.16, 0.008, 0.010, 0.144);
    pitch.addBox(MAT.BARREL_STEEL, bx, -0.082, 0.230, 0.090, 0.010, 0.008);
    pitch.addBox(MAT.BARREL_STEEL, bx, -0.082, 0.090, 0.090, 0.010, 0.008);

    // Inner-side small link ejection slot (`x = bx - s * 0.086`)
    pitch.addBox(MAT.BORE, bx - s * 0.084, 0.012, 0.18, 0.010, 0.026, 0.088);

    // Heavy Modernized M2HB QCB Barrel (3D perforated cooling jacket + rail strips + 8-flute barrel + 3-baffle brake)
    pitch.addCylinder(MAT.ACCENT_PLATE, bx, 0, 0.415, 'z', 0.072, 0.074, 0.036, 20);
    pitch.addPerforatedJacketZ(MAT.BARREL_STEEL, MAT.ACCENT_PLATE, {
      cx: bx,
      cy: 0,
      zStart: 0.43,
      len: 0.36,
      rOuter: 0.064,
      rInner: 0.046,
      rings: 3,
      holesPerRing: 6,
      holeR: 0.0205,
      zPadRear: 0.032,
      zPadFront: 0.032,
      segsPerSide: 6,
      angleOffset: 0,
    });
    for (const cz of [0.46, 0.76]) {
      pitch.addCylinder(MAT.ACCENT_PLATE, bx, 0, cz, 'z', 0.069, 0.069, 0.018, 20);
    }
    pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, bx, 0.068, 0.61, 0.044, 0.013, 0.32, 0.003, 1);
    pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, bx, -0.068, 0.61, 0.044, 0.013, 0.32, 0.003, 1);
    pitch.addCylinder(MAT.MACHINED_STEEL, bx, 0, 0.805, 'z', 0.044, 0.062, 0.030, 18);

    const barrelPts = [
      new THREE.Vector2(0.036, -0.02),
      new THREE.Vector2(0.036, 0.38),
      new THREE.Vector2(0.033, 0.42),
      new THREE.Vector2(0.029, 0.92),
      new THREE.Vector2(0.025, 1.44),
    ];
    const bGeo = scaleLatheUvs(new THREE.LatheGeometry(barrelPts, 20), barrelPts);
    bGeo.rotateX(Math.PI / 2);
    rec.addThreeGeo(MAT.BARREL_STEEL, bGeo, [0, 0, 0]);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      rec.addCylinder(MAT.BORE, Math.cos(a) * 0.026, Math.sin(a) * 0.026, 0.88, 'z', 0.0046, 0.0046, 0.84, 6);
    }
    rec.addCylinder(MAT.ACCENT_PLATE, 0, 0, 0.88, 'z', 0.034, 0.034, 0.040, 16);
    rec.addCylinder(MAT.MACHINED_STEEL, 0, 0, 1.41, 'z', 0.030, 0.028, 0.030, 16);

    for (const bz of [1.45, 1.515, 1.58, 1.64]) {
      rec.addRoundedBox(MAT.BARREL_STEEL, 0, 0, bz, 0.084, 0.062, 0.028, 0.006, 2);
    }
    for (const sy of [-1, 1]) {
      rec.addRoundedBox(MAT.ACCENT_PLATE, 0, sy * 0.025, 1.545, 0.066, 0.015, 0.195, 0.004, 1);
    }
    rec.addBox(MAT.BORE, 0, 0, 1.545, 0.052, 0.032, 0.175);
    rec.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0, 0, 1.655, 0.029, 0.016, 0.045, 16);
  }

  const nodesSpec = [
    { name: 'Tower_Root', children: [1, 2] },
    { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
    { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3] },
    { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: [0, 0, 0, 1], children: [4, 6, 8, 9] },
    { name: 'Barrel_Recoil_L', collector: recoilL, translation: [0.205, 0, RECOIL_Z], children: [5] },
    { name: 'Muzzle_Socket_L', translation: [0, 0, 1.68] },
    { name: 'Barrel_Recoil_R', collector: recoilR, translation: [-0.205, 0, RECOIL_Z], children: [7] },
    { name: 'Muzzle_Socket_R', translation: [0, 0, 1.68] },
    {
      name: 'Eject_Socket_L',
      translation: [0.205, -0.095, 0.16],
      extras: { ejectRight: [0.20, -0.96, -0.08], ejectUp: [0.14, -0.98, -0.06], ejectBack: [0.10, -0.95, -0.22] },
    },
    {
      name: 'Eject_Socket_R',
      translation: [-0.205, -0.095, 0.16],
      extras: { ejectRight: [-0.20, -0.96, -0.08], ejectUp: [-0.14, -0.98, -0.06], ejectBack: [-0.10, -0.95, -0.22] },
    },
  ];

  for (const [s, name, barrelIndex, flipX] of [[1, 'AmmoBelt_L', 0, 1], [-1, 'AmmoBelt_R', 1, -1]]) {
    appendAnimatedBeltNodes(nodesSpec, 2, {
      name,
      points: [
        [s * 0.505, 0.488, 0.12],
        [s * 0.495, 0.665, 0.12],
        [s * 0.405, 0.722, 0.12],
        [s * 0.305, PITCH_Y + 0.015, 0.12],
      ],
      up: [s * 0.38, 0.92, 0],
      linkPitch: 0.044,
      barrelIndex,
      pitchFollowEnd: true,
      flipX,
    });
  }

  return {
    filename: 'Turret_level_2.glb',
    yawPosY: YAW_Y,
    barrelRecoilNodeIdxs: [4, 6],
    recoilStroke: 0.13,
    sharedCollectors: { ammo_belt_link: buildAmmoBeltLinkCollector(0.044) },
    nodesSpec,
  };
}

// LV3: Armored Wide-Mantlet Twin M2-Lineage 30mm AP Autocannon RWS
function buildLevel3Spec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const recoilL = createPartMeshCollector();
  const recoilR = createPartMeshCollector();

  const YAW_Y = addLandGroundBase(base, { plinthR: 0.72, plinthH: 0.25, reach: 1.24 });
  const PITCH_Y = 0.60;
  const PITCH_Z = 0.00;

  addTurntableFlange(yaw, 0.48, 0.074, 16);

  // 1. Stealth-Faceted Low-Profile Armored Hull Core + Sub-Belly (`Turret_Yaw`)
  yaw.addCylinder(MAT.CHASSIS_IRON, 0, 0.068, 0, 'y', 0.44, 0.46, 0.056, 24);
  yaw.addSculptedExtrudeX(
    MAT.COMPOSITE_ARMOR,
    [
      [-0.52, 0.06],
      [0.40, 0.06],
      [0.58, 0.20],
      [0.54, 0.38],
      [0.34, 0.45],
      [-0.52, 0.45],
      [-0.60, 0.26],
    ],
    0,
    0.92,
    0.022,
  );
  // Dark under-hull chassis chin & lower flank trim plates (tucked cleanly inside lower hull edge)
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.10, 0.12, 0.78, 0.07, 0.44, 0.012, 2);

  // Recessed Front Nose Thermal Radiator Grille proud of sloped front nose (`z_face ≈ 0.588, y ≈ 0.265, rx = 0.22`)
  {
    const grRx = 0.22;
    const grCx = 0;
    const grCy = 0.275;
    const grCz = 0.584;
    const placeGrille = (lx, ly, lz) => [
      grCx + lx,
      grCy + ly * Math.cos(grRx) - lz * Math.sin(grRx),
      grCz + ly * Math.sin(grRx) + lz * Math.cos(grRx),
    ];
    yaw.addRoundedBox(MAT.CHASSIS_IRON, ...placeGrille(0, 0, 0.002), 0.52, 0.155, 0.052, 0.008, 2, [grRx, 0, 0]);
    yaw.addBox(MAT.BORE, ...placeGrille(0, 0, 0.022), 0.46, 0.115, 0.018, grRx, 0, 0);
    for (let i = 0; i < 5; i++) {
      const ly = -0.044 + i * 0.022;
      yaw.addRoundedBox(MAT.BARREL_STEEL, ...placeGrille(0, ly, 0.029), 0.465, 0.011, 0.020, 0.002, 1, [grRx + 0.16, 0, 0]);
    }
    for (const mx of [-0.14, 0.14]) {
      yaw.addBox(MAT.CHASSIS_IRON, ...placeGrille(mx, 0, 0.030), 0.018, 0.122, 0.022, grRx, 0, 0);
    }
  }

  // 2. Central Sloped Armored Spine / Bridge (`|x| <= 0.16`, 32mm inner clearance per cannon)
  yaw.addSculptedExtrudeX(
    MAT.COMPOSITE_ARMOR,
    [
      [0.46, 0.38],
      [0.16, 0.72],
      [-0.52, 0.72],
      [-0.58, 0.44],
    ],
    0,
    0.32,
    0.018,
  );
  // Sloped front glacis applique plate + roof deck plate + rivets (proud of y=0.738 spine roof)
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.569, 0.331, 0.22, 0.014, 0.28, 0.004, 2, [0.848, 0, 0]);
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.745, -0.18, 0.28, 0.016, 0.60, 0.005, 2);
  addRivetRow(yaw, [-0.11, 0.755, -0.44], [0.11, 0.755, -0.44], 4, 0.0065, 0.008, 'y');
  addRivetRow(yaw, [-0.11, 0.755, 0.08], [0.11, 0.755, 0.08], 4, 0.0065, 0.008, 'y');

  // 3. Rear Faceted Outer Armored Cheek Walls (`s = ±1`), Cheek Aprons & Brass-Rimmed Ejection Ports
  for (const s of [-1, 1]) {
    // Upper rear cheek armor flanking rear of guns (`z = -0.58..+0.02`, 2.8cm clear behind belt!)
    yaw.addSculptedExtrudeX(
      MAT.COMPOSITE_ARMOR,
      [
        [-0.58, 0.36],
        [0.02, 0.36],
        [0.02, 0.61],
        [-0.10, 0.69],
        [-0.48, 0.69],
        [-0.59, 0.54],
      ],
      s * 0.445,
      0.11,
      0.016,
    );
    // Bolted outer cheek applique plate + rivets
    yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.505, 0.50, -0.26, 0.014, 0.14, 0.34, 0.005, 1);
    addRivetRow(yaw, [s * 0.514, 0.55, -0.40], [s * 0.514, 0.55, -0.12], 4, 0.006, 0.008, 'x');
    addRivetRow(yaw, [s * 0.514, 0.45, -0.40], [s * 0.514, 0.45, -0.12], 4, 0.006, 0.008, 'x');

    // Forward lower cheek apron skirt beneath weapon trough (`z = 0.04..0.50`, well below belt)
    yaw.addSculptedExtrudeX(
      MAT.COMPOSITE_ARMOR,
      [
        [0.02, 0.14],
        [0.48, 0.14],
        [0.52, 0.32],
        [0.36, 0.42],
        [0.02, 0.42],
      ],
      s * 0.435,
      0.09,
      0.014,
    );

    // Integrated Faceted Armored Side Ammo Hopper (`x = s * 0.55, y = 0.24, z = -0.02`)
    yaw.addSculptedExtrudeX(
      MAT.COMPOSITE_ARMOR,
      [
        [-0.29, 0.11],
        [0.24, 0.11],
        [0.27, 0.25],
        [0.20, 0.37],
        [-0.25, 0.37],
        [-0.31, 0.23],
      ],
      s * 0.55,
      0.20,
      0.018,
    );
    yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.655, 0.24, -0.02, 0.016, 0.16, 0.40, 0.006, 1);
    yaw.addRoundedBox(MAT.CHASSIS_IRON, s * 0.52, 0.095, -0.02, 0.22, 0.034, 0.50, 0.006, 2);
    addRivetRow(yaw, [s * 0.665, 0.30, -0.18], [s * 0.665, 0.30, 0.14], 4, 0.006, 0.008, 'x');
    addRivetRow(yaw, [s * 0.665, 0.18, -0.18], [s * 0.665, 0.18, 0.14], 4, 0.006, 0.008, 'x');

    // Hollow hopper exit chute & machined guide rollers right below belt start
    addAmmoBoxExitChute(yaw, s * 0.54, 0.375, 0.14, 0.10, 0.212, 0.044);
  }

  // Rear Armored Electronics Bustle & Cooling Louvers (`z = -0.56`, tucked cleanly between inner cheek walls)
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.54, -0.56, 0.78, 0.24, 0.11, 0.014, 2);
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.54, -0.615, 0.60, 0.18, 0.036, 0.008, 2);
  for (let i = 0; i < 5; i++) {
    yaw.addBox(MAT.BORE, 0, 0.48 + i * 0.030, -0.630, 0.52, 0.012, 0.014);
  }

  // 4. Well-Separated Top Sensor Suite (`y = 0.753` roof deck)
  // Front-Center Dual-Optic EO/IR Pod (horizontal side-by-side cyan thermal + emerald laser + visor)
  yaw.addCylinder(MAT.CHASSIS_IRON, 0, 0.770, 0.04, 'y', 0.068, 0.078, 0.046, 18);
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.805, 0.04, 0.14, 0.036, 0.12, 0.006, 2);
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.870, 0.04, 0.195, 0.118, 0.165, 0.018, 2);
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.923, 0.062, 0.198, 0.016, 0.135, 0.004, 1);
  // Large sapphire-cyan thermal optic (`+X`) + emerald laser optic (`-X`) + micro lower aperture
  yaw.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0.042, 0.873, 0.124, 0.040, 0.030, 0.026, 16);
  yaw.addCylinder(MAT.OPTIC_BLUE, 0.042, 0.873, 0.120, 'z', 0.028, 0.028, 0.010, 16);
  yaw.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, -0.044, 0.877, 0.124, 0.031, 0.022, 0.026, 16);
  yaw.addCylinder(MAT.OPTIC_GREEN, -0.044, 0.877, 0.120, 'z', 0.020, 0.020, 0.010, 16);
  yaw.addCylinder(MAT.OPTIC_GREEN, -0.044, 0.837, 0.122, 'z', 0.011, 0.011, 0.008, 12);

  // Rear Tilted Flat-Panel AESA Tactical Radar (`z = -0.365`, tilted backward `rx = -0.24`)
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.770, -0.34, 0.16, 0.052, 0.10, 0.008, 2);
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.900, -0.365, 0.32, 0.22, 0.042, 0.014, 2, [-0.24, 0, 0]);
  yaw.addRoundedBox(MAT.RADOME, 0, 0.906, -0.340, 0.27, 0.18, 0.014, 0.005, 1, [-0.24, 0, 0]);
  addWhipAntenna(yaw, 0.445, 0.706, -0.42, 0.50);
  addWhipAntenna(yaw, -0.445, 0.706, -0.42, 0.50);

  // 5. Twin M2-Lineage Heavy 30mm AP Autocannons (`Turret_Pitch`, origin `[0, 0.60, 0]`)
  pitch.addCylinder(MAT.BARREL_STEEL, 0, -0.025, -0.06, 'x', 0.024, 0.024, 0.82, 14);
  const RECOIL_Z = 0.44;
  let muz = 1.93;
  for (const [s, rec] of [
    [1, recoilL],
    [-1, recoilR],
  ]) {
    const bx = s * 0.270;

    // Elongated Dark Parkerized M2-Lineage Receiver (`z = -0.44..+0.40`, NO overlap, NO manual grips)
    pitch.addSculptedExtrudeX(
      MAT.BARREL_STEEL,
      [
        [-0.44, -0.068],
        [0.40, -0.068],
        [0.40, 0.068],
        [0.34, 0.094],
        [-0.38, 0.094],
        [-0.45, 0.045],
      ],
      bx,
      0.156,
      0.010,
    );
    // Top 12-slot Picatinny rail cleanly proud of receiver top `y = 0.104`
    pitch.addRoundedBox(MAT.ACCENT_PLATE, bx, 0.109, -0.02, 0.044, 0.010, 0.72, 0.002, 1);
    for (let i = 0; i < 12; i++) {
      pitch.addBox(MAT.BARREL_STEEL, bx, 0.117, -0.36 + i * 0.062, 0.048, 0.007, 0.024);
    }
    // Under-receiver compact twin hydraulic recoil dampers
    for (const dx of [-0.046, 0.046]) {
      pitch.addCylinder(MAT.BARREL_STEEL, bx + dx, -0.068, 0.24, 'z', 0.017, 0.017, 0.22, 10);
      pitch.addCylinder(MAT.MACHINED_STEEL, bx + dx, -0.068, 0.36, 'z', 0.011, 0.011, 0.10, 8);
    }
    // Unmanned rear electric firing solenoid & hydraulic buffers (`z = -0.45..-0.51`, NO spade handles)
    pitch.addRoundedBox(MAT.CHASSIS_IRON, bx, 0.006, -0.452, 0.142, 0.146, 0.032, 0.006, 2);
    pitch.addRoundedBox(MAT.BARREL_STEEL, bx, 0.014, -0.495, 0.062, 0.082, 0.068, 0.006, 2);
    for (const dx of [-0.046, 0.046]) {
      pitch.addCylinder(MAT.MACHINED_STEEL, bx + dx, -0.020, -0.495, 'z', 0.016, 0.016, 0.072, 10);
    }

    // Bolted Outer Rectangular Input Feed Throat (`x = bx + s * 0.080, z = +0.14`)
    const fx = bx + s * 0.080;
    pitch.addRoundedBox(MAT.CHASSIS_IRON, fx, 0.005, 0.14, 0.020, 0.082, 0.236, 0.004, 1);
    for (const bz of [0.042, 0.14, 0.238]) {
      pitch.addCylinder(MAT.MACHINED_STEEL, fx + s * 0.011, 0.038, bz, 'x', 0.0055, 0.0055, 0.008, 6);
      pitch.addCylinder(MAT.MACHINED_STEEL, fx + s * 0.011, -0.028, bz, 'x', 0.0055, 0.0055, 0.008, 6);
    }
    pitch.addBox(MAT.BORE, fx + s * 0.006, 0.005, 0.14, 0.016, 0.046, 0.204);
    pitch.addRoundedBox(MAT.MACHINED_STEEL, fx + s * 0.016, 0.035, 0.14, 0.032, 0.010, 0.212, 0.003, 1, [0, 0, s * 0.34]);
    pitch.addRoundedBox(MAT.MACHINED_STEEL, fx + s * 0.016, -0.025, 0.14, 0.032, 0.010, 0.212, 0.003, 1, [0, 0, -s * 0.34]);

    // Flush Forward-Side Rectangular Brass Ejection Port directly on receiver (`ez = +0.332`, clear of belt)
    {
      const ex = bx + s * 0.080;
      const ey = -0.004;
      const ez = 0.332;
      pitch.addRoundedBox(MAT.CHASSIS_IRON, ex, ey, ez, 0.018, 0.074, 0.112, 0.004, 1);
      for (const bz of [ez - 0.042, ez + 0.042]) {
        pitch.addCylinder(MAT.MACHINED_STEEL, ex + s * 0.010, ey + 0.029, bz, 'x', 0.005, 0.005, 0.007, 6);
        pitch.addCylinder(MAT.MACHINED_STEEL, ex + s * 0.010, ey - 0.029, bz, 'x', 0.005, 0.005, 0.007, 6);
      }
      pitch.addBox(MAT.BORE, ex + s * 0.006, ey, ez, 0.014, 0.040, 0.084);
      pitch.addRoundedBox(MAT.BRASS, ex + s * 0.010, ey - 0.024, ez, 0.016, 0.011, 0.094, 0.002, 1, [0, 0, s * 0.25]);
      pitch.addRoundedBox(MAT.ACCENT_PLATE, ex + s * 0.018, ey + 0.040, ez, 0.024, 0.008, 0.092, 0.002, 1, [0, 0, -s * 0.45]);
    }

    // True 3D M2-Lineage Perforated Cylindrical Cooling Jacket (`z = 0.42..0.82`)
    pitch.addCylinder(MAT.MACHINED_STEEL, bx, 0, 0.405, 'z', 0.074, 0.076, 0.036, 20);
    pitch.addPerforatedJacketZ(MAT.BARREL_STEEL, MAT.ACCENT_PLATE, {
      cx: bx,
      cy: 0,
      zStart: 0.42,
      len: 0.40,
      rOuter: 0.068,
      rInner: 0.048,
      rings: 4,
      holesPerRing: 6,
      holeR: 0.0205,
      zPadRear: 0.032,
      zPadFront: 0.032,
      segsPerSide: 6,
      angleOffset: 0,
    });
    // End clamp collars ONLY (never slicing middle cooling holes!) + tapered front collar
    for (const cz of [0.438, 0.802]) {
      pitch.addCylinder(MAT.ACCENT_PLATE, bx, 0, cz, 'z', 0.072, 0.072, 0.018, 20);
    }
    pitch.addCylinder(MAT.MACHINED_STEEL, bx, 0, 0.838, 'z', 0.048, 0.066, 0.032, 18);

    // Recoiling Heavy Fluted 30mm Barrel + Symmetrical 3-Baffle Rectangular AP Muzzle Brake
    const barrelPts = [
      new THREE.Vector2(0.040, -0.02),
      new THREE.Vector2(0.040, 0.40),
      new THREE.Vector2(0.036, 0.46),
      new THREE.Vector2(0.032, 0.96),
      new THREE.Vector2(0.030, 1.66),
    ];
    const bGeo = scaleLatheUvs(new THREE.LatheGeometry(barrelPts, 20), barrelPts);
    bGeo.rotateX(Math.PI / 2);
    rec.addThreeGeo(MAT.BARREL_STEEL, bGeo, [0, 0, 0]);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      rec.addCylinder(MAT.BORE, Math.cos(a) * 0.031, Math.sin(a) * 0.031, 1.04, 'z', 0.0052, 0.0052, 1.08, 6);
    }
    rec.addCylinder(MAT.ACCENT_PLATE, 0, 0, 0.96, 'z', 0.039, 0.039, 0.046, 16);
    rec.addCylinder(MAT.MACHINED_STEEL, 0, 0, 1.63, 'z', 0.035, 0.033, 0.034, 16);

    // Symmetrical 3-Baffle Rectangular AP Muzzle Brake (`z_local = 1.67..1.90`)
    for (const bz of [1.68, 1.75, 1.82, 1.89]) {
      rec.addRoundedBox(MAT.BARREL_STEEL, 0, 0, bz, 0.092, 0.068, 0.028, 0.006, 2);
    }
    rec.addRoundedBox(MAT.BARREL_STEEL, 0, 0.027, 1.785, 0.072, 0.016, 0.22, 0.004, 1);
    rec.addRoundedBox(MAT.BARREL_STEEL, 0, -0.027, 1.785, 0.072, 0.016, 0.22, 0.004, 1);
    rec.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0, 0, 1.895, 0.034, 0.018, 0.056, 16);
  }

  const nodesSpec = [
    { name: 'Tower_Root', children: [1, 2] },
    { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
    { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3] },
    { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: [0, 0, 0, 1], children: [4, 6, 8, 9] },
    { name: 'Barrel_Recoil_L', collector: recoilL, translation: [0.270, 0, RECOIL_Z], children: [5] },
    { name: 'Muzzle_Socket_L', translation: [0, 0, muz] },
    { name: 'Barrel_Recoil_R', collector: recoilR, translation: [-0.270, 0, RECOIL_Z], children: [7] },
    { name: 'Muzzle_Socket_R', translation: [0, 0, muz] },
    {
      name: 'Eject_Socket_L',
      translation: [0.375, -0.004, 0.332],
      extras: { ejectRight: [0.94, 0.24, 0.20], ejectUp: [-0.24, 0.96, 0.05], ejectBack: [-0.20, 0.04, -0.98] },
    },
    {
      name: 'Eject_Socket_R',
      translation: [-0.375, -0.004, 0.332],
      extras: { ejectRight: [-0.94, 0.24, 0.20], ejectUp: [0.24, 0.96, 0.05], ejectBack: [0.20, 0.04, -0.98] },
    },
  ];

  for (const [s, name, barrelIndex, flipX] of [[1, 'AmmoBelt_L', 0, 1], [-1, 'AmmoBelt_R', 1, -1]]) {
    appendAnimatedBeltNodes(nodesSpec, 2, {
      name,
      points: [
        [s * 0.54, 0.375, 0.14],
        [s * 0.525, 0.525, 0.14],
        [s * 0.455, 0.612, 0.14],
        [s * 0.355, PITCH_Y + 0.005, 0.14],
      ],
      up: [s * 0.35, 0.94, 0],
      linkPitch: 0.048,
      barrelIndex,
      pitchFollowEnd: true,
      flipX,
    });
  }

  return {
    filename: 'Turret_level_3.glb',
    yawPosY: YAW_Y,
    barrelRecoilNodeIdxs: [4, 6],
    recoilStroke: 0.18,
    sharedCollectors: { ammo_belt_link: buildAmmoBeltLinkCollector(0.048) },
    nodesSpec,
  };
}

// LV4: Unified Stealth-Armored M134/M61 Rotary Vulcan RWS (Unified Lv3 Armor DNA + Compact M134 Flash Suppressor)
function buildLevel4Spec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const recoil = createPartMeshCollector();
  const spin = createPartMeshCollector();

  const YAW_Y = addLandGroundBase(base, { plinthR: 0.74, plinthH: 0.25, reach: 1.26 });
  const PITCH_Y = 0.62;
  const PITCH_Z = 0.00;

  addTurntableFlange(yaw, 0.49, 0.074, 16);

  // 1. Stealth-Faceted Low-Profile Armored Lower Hull Core (`Turret_Yaw` — unified Lv3 DNA)
  yaw.addCylinder(MAT.CHASSIS_IRON, 0, 0.068, 0, 'y', 0.45, 0.47, 0.056, 24);
  yaw.addSculptedExtrudeX(
    MAT.COMPOSITE_ARMOR,
    [
      [-0.52, 0.06],
      [0.40, 0.06],
      [0.58, 0.20],
      [0.54, 0.38],
      [0.34, 0.45],
      [-0.52, 0.45],
      [-0.60, 0.26],
    ],
    0,
    0.94,
    0.022,
  );
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.10, 0.12, 0.80, 0.07, 0.44, 0.012, 2);

  // Front Nose Thermal Radiator Grille proud of sloped nose (`grRx = 0.22`)
  {
    const grRx = 0.22;
    const grCx = 0;
    const grCy = 0.275;
    const grCz = 0.584;
    const placeGrille = (lx, ly, lz) => [
      grCx + lx,
      grCy + ly * Math.cos(grRx) - lz * Math.sin(grRx),
      grCz + ly * Math.sin(grRx) + lz * Math.cos(grRx),
    ];
    yaw.addRoundedBox(MAT.CHASSIS_IRON, ...placeGrille(0, 0, 0.002), 0.54, 0.155, 0.052, 0.008, 2, [grRx, 0, 0]);
    yaw.addBox(MAT.BORE, ...placeGrille(0, 0, 0.022), 0.48, 0.115, 0.018, grRx, 0, 0);
    for (let i = 0; i < 5; i++) {
      const ly = -0.044 + i * 0.022;
      yaw.addRoundedBox(MAT.BARREL_STEEL, ...placeGrille(0, ly, 0.029), 0.485, 0.011, 0.020, 0.002, 1, [grRx + 0.16, 0, 0]);
    }
    for (const mx of [-0.15, 0.15]) {
      yaw.addBox(MAT.CHASSIS_IRON, ...placeGrille(mx, 0, 0.030), 0.018, 0.122, 0.022, grRx, 0, 0);
    }
  }

  // 2. Symmetrical Stealth-Faceted Flanking Armored Cheek Walls & Integrated Side Pods
  for (const s of [-1, 1]) {
    // Upper rear cheek armor flanking center Gatling trough (`|x| = 0.26..0.48`, 4cm clear of pitch pod)
    yaw.addSculptedExtrudeX(
      MAT.COMPOSITE_ARMOR,
      [
        [-0.56, 0.36],
        [0.02, 0.36],
        [0.02, 0.61],
        [-0.10, 0.70],
        [-0.46, 0.70],
        [-0.57, 0.54],
      ],
      s * 0.37,
      0.22,
      0.016,
    );
    yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.484, 0.51, -0.26, 0.014, 0.14, 0.34, 0.005, 1);
    addRivetRow(yaw, [s * 0.493, 0.56, -0.40], [s * 0.493, 0.56, -0.12], 4, 0.006, 0.008, 'x');
    addRivetRow(yaw, [s * 0.493, 0.46, -0.40], [s * 0.493, 0.46, -0.12], 4, 0.006, 0.008, 'x');

    // Forward lower cheek apron skirt (`z = 0.02..0.48, y = 0.14..0.42`, below belt)
    yaw.addSculptedExtrudeX(
      MAT.COMPOSITE_ARMOR,
      [
        [0.02, 0.14],
        [0.48, 0.14],
        [0.52, 0.32],
        [0.36, 0.42],
        [0.02, 0.42],
      ],
      s * 0.425,
      0.11,
      0.014,
    );

    // Rear cheek whip antennas
    addWhipAntenna(yaw, s * 0.37, 0.716, -0.42, 0.50);
  }

  // Lower-rear hull heat-sink louvers cleanly below pitching drive motor (`y <= 0.38`)
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.25, -0.565, 0.56, 0.19, 0.044, 0.008, 2);
  for (let i = 0; i < 4; i++) {
    yaw.addBox(MAT.BORE, 0, 0.195 + i * 0.036, -0.584, 0.48, 0.012, 0.014);
  }

  // Right (`+X`) Integrated Armored Rotary-Drum Ammo Pod (U-cradle & end bulkheads clamping ribbed drum cleanly)
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0.545, 0.095, -0.02, 0.25, 0.036, 0.56, 0.006, 2);
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, 0.455, 0.24, -0.02, 0.055, 0.25, 0.52, 0.008, 2);
  for (const ez of [-0.268, 0.228]) {
    yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, 0.565, 0.255, ez, 0.22, 0.25, 0.052, 0.010, 2);
    yaw.addCylinder(MAT.MACHINED_STEEL, 0.565, 0.255, ez + (ez > 0 ? 0.028 : -0.028), 'z', 0.044, 0.044, 0.014, 16);
  }
  yaw.addCylinder(MAT.OLIVE_AMMO, 0.565, 0.255, -0.02, 'z', 0.128, 0.128, 0.44, 24);
  for (const dz of [-0.15, -0.05, 0.05, 0.15]) {
    yaw.addCylinder(MAT.ACCENT_PLATE, 0.565, 0.255, -0.02 + dz, 'z', 0.135, 0.135, 0.020, 24);
  }
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0.695, 0.21, -0.02, 0.018, 0.042, 0.44, 0.004, 1);
  addAmmoBoxExitChute(yaw, 0.54, 0.405, 0.14, 0.105, 0.212, 0.048);

  // Left (`-X`) Balancing Stealth-Faceted Electric Drive & Capacitor Pod
  yaw.addRoundedBox(MAT.CHASSIS_IRON, -0.53, 0.095, -0.02, 0.24, 0.034, 0.54, 0.006, 2);
  yaw.addSculptedExtrudeX(
    MAT.COMPOSITE_ARMOR,
    [
      [-0.31, 0.11],
      [0.25, 0.11],
      [0.28, 0.25],
      [0.21, 0.38],
      [-0.27, 0.38],
      [-0.32, 0.24],
    ],
    -0.555,
    0.20,
    0.018,
  );
  yaw.addRoundedBox(MAT.ACCENT_PLATE, -0.660, 0.25, -0.02, 0.016, 0.16, 0.42, 0.006, 1);
  addRivetRow(yaw, [-0.670, 0.31, -0.18], [-0.670, 0.31, 0.14], 4, 0.006, 0.008, 'x');
  addRivetRow(yaw, [-0.670, 0.19, -0.18], [-0.670, 0.19, 0.14], 4, 0.006, 0.008, 'x');
  for (let i = 0; i < 4; i++) {
    yaw.addBox(MAT.BORE, -0.555, 0.21 + i * 0.032, 0.275, 0.12, 0.012, 0.014);
  }

  // 3. Heavy Shrouded 6-Barrel M134/M61 Rotary Vulcan (`Turret_Pitch`, origin `[0, 0.62, 0]`)
  pitch.addSculptedExtrudeX(
    MAT.BARREL_STEEL,
    [
      [-0.48, -0.145],
      [0.42, -0.145],
      [0.42, 0.115],
      [0.34, 0.150],
      [-0.42, 0.150],
      [-0.50, 0.065],
    ],
    0,
    0.44,
    0.016,
  );
  for (const s of [-1, 1]) {
    pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, s * 0.226, 0.00, -0.20, 0.020, 0.21, 0.40, 0.006, 2);
  }
  pitch.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.175, -0.06, 0.36, 0.018, 0.72, 0.006, 2);
  addRivetRow(pitch, [-0.15, 0.186, -0.38], [0.15, 0.186, -0.38], 4, 0.0065, 0.008, 'y');
  addRivetRow(pitch, [-0.15, 0.186, 0.26], [0.15, 0.186, 0.26], 4, 0.0065, 0.008, 'y');

  // Rear exposed finned electric rotary drive motor (`z = -0.58`)
  pitch.addCylinder(MAT.CHASSIS_IRON, 0, 0, -0.56, 'z', 0.120, 0.112, 0.18, 20);
  for (let i = 0; i < 5; i++) {
    pitch.addCylinder(MAT.ACCENT_PLATE, 0, 0, -0.63 + i * 0.032, 'z', 0.132, 0.132, 0.014, 20);
  }
  pitch.addCylinder(MAT.MACHINED_STEEL, 0, 0, -0.66, 'z', 0.064, 0.088, 0.024, 16);

  // `+X` Bolted Rectangular Input Feed Throat (`x = +0.238, y = 0.01, z = +0.14`)
  {
    const fx = 0.238;
    pitch.addRoundedBox(MAT.CHASSIS_IRON, fx, 0.01, 0.14, 0.024, 0.092, 0.242, 0.004, 1);
    for (const bz of [0.038, 0.14, 0.242]) {
      pitch.addCylinder(MAT.MACHINED_STEEL, fx + 0.013, 0.048, bz, 'x', 0.006, 0.006, 0.008, 6);
      pitch.addCylinder(MAT.MACHINED_STEEL, fx + 0.013, -0.028, bz, 'x', 0.006, 0.006, 0.008, 6);
    }
    pitch.addBox(MAT.BORE, fx + 0.007, 0.01, 0.14, 0.016, 0.054, 0.208);
    pitch.addRoundedBox(MAT.MACHINED_STEEL, fx + 0.018, 0.044, 0.14, 0.034, 0.011, 0.216, 0.003, 1, [0, 0, 0.34]);
    pitch.addRoundedBox(MAT.MACHINED_STEEL, fx + 0.018, -0.024, 0.14, 0.034, 0.011, 0.216, 0.003, 1, [0, 0, -0.34]);
  }

  // `-X` Flush Rectangular Firearm Ejection Port directly on black rotary gun receiver (`ex = -0.224, z = +0.14`)
  {
    const ex = -0.224;
    const ey = 0.005;
    const ez = 0.14;
    pitch.addRoundedBox(MAT.CHASSIS_IRON, ex, ey, ez, 0.022, 0.088, 0.168, 0.004, 1);
    for (const bz of [0.07, 0.14, 0.21]) {
      pitch.addCylinder(MAT.MACHINED_STEEL, ex - 0.012, ey + 0.036, bz, 'x', 0.0055, 0.0055, 0.008, 6);
      pitch.addCylinder(MAT.MACHINED_STEEL, ex - 0.012, ey - 0.036, bz, 'x', 0.0055, 0.0055, 0.008, 6);
    }
    pitch.addBox(MAT.BORE, ex - 0.007, ey, ez, 0.016, 0.048, 0.132);
    pitch.addRoundedBox(MAT.BRASS, ex - 0.012, ey - 0.030, ez, 0.018, 0.013, 0.142, 0.002, 1, [0, 0, -0.25]);
    pitch.addRoundedBox(MAT.ACCENT_PLATE, ex - 0.020, ey + 0.050, ez, 0.026, 0.009, 0.138, 0.002, 1, [0, 0, -0.45]);
    pitch.addRoundedBox(MAT.BARREL_STEEL, ex - 0.016, ey, ez - 0.076, 0.022, 0.052, 0.018, 0.004, 1, [0, -0.35, 0]);
  }

  // Top Sensor Suite atop Pitch Roof (`y_local = 0.184`)
  pitch.addCylinder(MAT.CHASSIS_IRON, 0, 0.202, 0.12, 'y', 0.068, 0.078, 0.044, 18);
  pitch.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.236, 0.12, 0.14, 0.036, 0.12, 0.006, 2);
  pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.300, 0.12, 0.20, 0.118, 0.165, 0.018, 2);
  pitch.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.353, 0.142, 0.202, 0.016, 0.135, 0.004, 1);
  pitch.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0.044, 0.303, 0.204, 0.040, 0.030, 0.026, 16);
  pitch.addCylinder(MAT.OPTIC_BLUE, 0.044, 0.303, 0.200, 'z', 0.028, 0.028, 0.010, 16);
  pitch.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, -0.046, 0.307, 0.204, 0.031, 0.022, 0.026, 16);
  pitch.addCylinder(MAT.OPTIC_GREEN, -0.046, 0.307, 0.200, 'z', 0.020, 0.020, 0.010, 16);
  pitch.addCylinder(MAT.OPTIC_GREEN, -0.046, 0.267, 0.202, 'z', 0.011, 0.011, 0.008, 12);

  // Rear Wide Tilted Flat-Panel AESA Tracking Radar (`z = -0.26, rx = -0.22`)
  pitch.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.205, -0.24, 0.18, 0.056, 0.10, 0.008, 2);
  pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.335, -0.265, 0.38, 0.22, 0.044, 0.014, 2, [-0.22, 0, 0]);
  pitch.addRoundedBox(MAT.RADOME, 0, 0.340, -0.239, 0.33, 0.18, 0.014, 0.005, 1, [-0.22, 0, 0]);

  // Short Perforated Base Heat-Shroud Collar (`z = 0.43..0.67` on `Turret_Pitch`, echoing M2 hole lineage)
  pitch.addCylinder(MAT.MACHINED_STEEL, 0, 0, 0.415, 'z', 0.154, 0.158, 0.042, 24);
  pitch.addPerforatedJacketZ(MAT.BARREL_STEEL, MAT.ACCENT_PLATE, {
    cx: 0,
    cy: 0,
    zStart: 0.43,
    len: 0.24,
    rOuter: 0.146,
    rInner: 0.126,
    rings: 2,
    holesPerRing: 8,
    holeR: 0.024,
    zPadRear: 0.030,
    zPadFront: 0.030,
    segsPerSide: 6,
    angleOffset: 0,
  });
  for (const cz of [0.446, 0.654]) {
    pitch.addCylinder(MAT.ACCENT_PLATE, 0, 0, cz, 'z', 0.151, 0.151, 0.018, 24);
  }
  pitch.addCylinder(MAT.MACHINED_STEEL, 0, 0, 0.684, 'z', 0.124, 0.142, 0.030, 22);

  // Recoiling + Spinning 6-Barrel M134/M61 Realistic Proportions (`RECOIL_Z = 0.44, len = 1.34`)
  recoil.addCylinder(MAT.BARREL_STEEL, 0, 0, 0.02, 'z', 0.122, 0.122, 0.08, 20);
  {
    const gLen = 1.34;
    const gRingR = 0.088;
    const gBarrelR = 0.022;
    spin.addCylinder(MAT.CHASSIS_IRON, 0, 0, 0.04, 'z', gRingR * 1.24, gRingR * 1.24, 0.075, 20);
    spin.addCylinder(MAT.MACHINED_STEEL, 0, 0, 0.65, 'z', gBarrelR * 0.72, gBarrelR * 0.72, 1.30, 12);
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3 + Math.PI / 6;
      const bx = Math.cos(a) * gRingR;
      const by = Math.sin(a) * gRingR;
      spin.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, bx, by, gLen * 0.5, gBarrelR, gBarrelR * 0.50, gLen, 12);
      spin.addCylinder(MAT.MACHINED_STEEL, bx, by, gLen - 0.035, 'z', gBarrelR * 1.12, gBarrelR * 1.12, 0.026, 12);
    }
    for (const clampZ of [0.80, 1.24]) {
      addPerforatedClampDisc(spin, MAT.ACCENT_PLATE, clampZ, gRingR + gBarrelR * 1.55, gRingR, gBarrelR * 1.04, 0.034);
    }
    spin.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0, 0, 1.315, 0.126, 0.112, 0.13, 24);
    spin.addCylinder(MAT.MACHINED_STEEL, 0, 0, 1.255, 'z', 0.122, 0.126, 0.022, 24);
  }

  const nodesSpec = [
    { name: 'Tower_Root', children: [1, 2] },
    { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
    { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3] },
    { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: [0, 0, 0, 1], children: [4, 7] },
    { name: 'Barrel_Recoil', collector: recoil, translation: [0, 0, 0.44], children: [5, 6] },
    { name: 'Barrel_Spin', collector: spin, translation: [0, 0, 0], rotation: [0, 0, 0, 1] },
    { name: 'Muzzle_Socket', translation: [0, 0.088, 1.38] },
    {
      name: 'Eject_Socket',
      translation: [-0.255, 0.005, 0.14],
      extras: { ejectRight: [-0.94, 0.24, -0.22], ejectUp: [0.22, 0.96, -0.10], ejectBack: [-0.22, 0.05, -0.97] },
    },
  ];

  appendAnimatedBeltNodes(nodesSpec, 2, {
    name: 'AmmoBelt_0',
    points: [
      [0.535, 0.405, 0.14],
      [0.515, 0.565, 0.14],
      [0.405, 0.652, 0.14],
      [0.245, PITCH_Y + 0.01, 0.14],
    ],
    up: [0.35, 0.94, 0],
    linkPitch: 0.050,
    barrelIndex: 0,
    pitchFollowEnd: true,
    flipX: 1,
  });

  return {
    filename: 'Turret_level_4.glb',
    yawPosY: YAW_Y,
    barrelRecoilNodeIdxs: [4],
    spinNodes: [{ nodeIdx: 5, dir: 1 }],
    recoilStroke: 0.14,
    sharedCollectors: { ammo_belt_link: buildAmmoBeltLinkCollector(0.050) },
    nodesSpec,
  };
}

// LV5 TOP: Unified Stealth-Armored Split-Rail Heavy Railgun (Lv3-Lv5 Armor DNA + Open EM Accelerator Channel)
function buildLevel5TopSpec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const recoil = createPartMeshCollector();
  const radar = createPartMeshCollector();

  const YAW_Y = addLandGroundBase(base, { plinthR: 0.88, plinthH: 0.30, reach: 1.44, heavySpades: true });
  const PITCH_Y = 0.68;
  const PITCH_Z = -0.02;

  addTurntableFlange(yaw, 0.56, 0.084, 16);

  // 1. Stealth-Faceted Armored Central Lower Hull + Sub-Belly (`Turret_Yaw`)
  yaw.addCylinder(MAT.CHASSIS_IRON, 0, 0.074, 0, 'y', 0.51, 0.53, 0.062, 24);
  yaw.addSculptedExtrudeX(
    MAT.COMPOSITE_ARMOR,
    [
      [-0.56, 0.06],
      [0.44, 0.06],
      [0.62, 0.20],
      [0.58, 0.38],
      [0.38, 0.46],
      [-0.56, 0.46],
      [-0.64, 0.26],
    ],
    0,
    1.04,
    0.022,
  );
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.10, 0.12, 0.88, 0.07, 0.46, 0.012, 2);

  // Front Nose Thermal Radiator Grille proud of sloped nose (`grRx = 0.22`)
  {
    const grRx = 0.22;
    const grCx = 0;
    const grCy = 0.275;
    const grCz = 0.624;
    const placeGrille = (lx, ly, lz) => [
      grCx + lx,
      grCy + ly * Math.cos(grRx) - lz * Math.sin(grRx),
      grCz + ly * Math.sin(grRx) + lz * Math.cos(grRx),
    ];
    yaw.addRoundedBox(MAT.CHASSIS_IRON, ...placeGrille(0, 0, 0.002), 0.62, 0.160, 0.052, 0.008, 2, [grRx, 0, 0]);
    yaw.addBox(MAT.BORE, ...placeGrille(0, 0, 0.022), 0.56, 0.120, 0.018, grRx, 0, 0);
    for (let i = 0; i < 5; i++) {
      const ly = -0.044 + i * 0.022;
      yaw.addRoundedBox(MAT.BARREL_STEEL, ...placeGrille(0, ly, 0.029), 0.565, 0.011, 0.020, 0.002, 1, [grRx + 0.16, 0, 0]);
    }
    for (const mx of [-0.17, 0.17]) {
      yaw.addBox(MAT.CHASSIS_IRON, ...placeGrille(mx, 0, 0.030), 0.018, 0.126, 0.022, grRx, 0, 0);
    }
  }

  // Lower-rear hull heat-sink exhaust louvers proud of rear hull bevel (`z_max = -0.662`)
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.26, -0.636, 0.66, 0.18, 0.058, 0.008, 2);
  for (let i = 0; i < 4; i++) {
    yaw.addBox(MAT.BORE, 0, 0.205 + i * 0.036, -0.662, 0.58, 0.012, 0.016);
  }

  // 2. Symmetrical Stealth-Faceted Flanking Cheeks & Integrated Pulsed-Power Capacitor Bank Pods (`s = ±1`)
  for (const s of [-1, 1]) {
    // Wide flanking armored cheek walls (`|x| = 0.30..0.52`, 4cm clear of railgun breech)
    yaw.addSculptedExtrudeX(
      MAT.COMPOSITE_ARMOR,
      [
        [-0.60, 0.34],
        [0.34, 0.34],
        [0.34, 0.60],
        [0.14, 0.72],
        [-0.50, 0.72],
        [-0.62, 0.54],
      ],
      s * 0.41,
      0.22,
      0.016,
    );
    yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.524, 0.52, -0.14, 0.014, 0.17, 0.52, 0.005, 1);
    addRivetRow(yaw, [s * 0.533, 0.59, -0.36], [s * 0.533, 0.59, 0.08], 5, 0.006, 0.008, 'x');
    addRivetRow(yaw, [s * 0.533, 0.45, -0.36], [s * 0.533, 0.45, 0.08], 5, 0.006, 0.008, 'x');

    // Machined side trunnion bearing drums tucked flush within cheek armor (`y <= 0.72`) & whip antennas
    yaw.addCylinder(MAT.MACHINED_STEEL, s * 0.526, 0.645, PITCH_Z, 'x', 0.072, 0.072, 0.040, 20);
    yaw.addCylinder(MAT.BARREL_STEEL, s * 0.546, 0.645, PITCH_Z, 'x', 0.036, 0.036, 0.020, 14);
    addWhipAntenna(yaw, s * 0.41, 0.736, -0.50, 0.54);

    // Integrated Armored Pulsed-Power Capacitor Bank Pod (`x = s * 0.64, y = 0.25, z = -0.04`)
    yaw.addRoundedBox(MAT.CHASSIS_IRON, s * 0.60, 0.10, -0.04, 0.30, 0.038, 0.58, 0.006, 2);
    yaw.addSculptedExtrudeX(
      MAT.COMPOSITE_ARMOR,
      [
        [-0.34, 0.11],
        [0.28, 0.11],
        [0.31, 0.25],
        [0.24, 0.39],
        [-0.30, 0.39],
        [-0.35, 0.24],
      ],
      s * 0.64,
      0.24,
      0.018,
    );
    yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.764, 0.25, -0.04, 0.016, 0.16, 0.44, 0.006, 1);
    addRivetRow(yaw, [s * 0.774, 0.31, -0.22], [s * 0.774, 0.31, 0.14], 4, 0.006, 0.008, 'x');
    addRivetRow(yaw, [s * 0.774, 0.19, -0.22], [s * 0.774, 0.19, 0.14], 4, 0.006, 0.008, 'x');
    for (let i = 0; i < 4; i++) {
      yaw.addBox(MAT.BORE, s * 0.64, 0.20 + i * 0.032, 0.296, 0.14, 0.012, 0.014);
    }
    // Top recessed capacitor busbar bay with 3 exposed vertical copper fins (`MAT.COPPER`)
    yaw.addRoundedBox(MAT.CHASSIS_IRON, s * 0.64, 0.402, -0.04, 0.17, 0.022, 0.42, 0.004, 1);
    yaw.addBox(MAT.BORE, s * 0.64, 0.410, -0.04, 0.13, 0.012, 0.38);
    for (const fx of [-0.038, 0, 0.038]) {
      yaw.addRoundedBox(MAT.COPPER, s * 0.64 + fx, 0.420, -0.04, 0.016, 0.020, 0.36, 0.003, 1);
    }
  }

  // 3. Heavy Railgun Breech, Rear Pulsed-Power Bustle & Fire-Control Sensors (`Turret_Pitch`, origin `[0, 0.68, -0.02]`)
  pitch.addCylinder(MAT.MACHINED_STEEL, 0, 0, 0, 'x', 0.056, 0.056, 1.04, 18);
  pitch.addSculptedExtrudeX(
    MAT.BARREL_STEEL,
    [
      [-0.56, -0.16],
      [0.41, -0.16],
      [0.41, 0.14],
      [0.33, 0.17],
      [-0.50, 0.17],
      [-0.58, 0.08],
    ],
    0,
    0.52,
    0.018,
  );
  // Proud composite side cheek trims + proud top roof armor deck (`y = 0.196`) + rivets
  for (const s of [-1, 1]) {
    pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, s * 0.266, 0.00, -0.07, 0.020, 0.23, 0.72, 0.006, 2);
  }
  pitch.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.196, -0.06, 0.42, 0.016, 0.84, 0.005, 2);
  addRivetRow(pitch, [-0.17, 0.206, -0.42], [0.17, 0.206, -0.42], 5, 0.007, 0.008, 'y');
  addRivetRow(pitch, [-0.17, 0.206, 0.30], [0.17, 0.206, 0.30], 5, 0.007, 0.008, 'y');

  // Rear Armored Pulsed-Power Induction Bustle (`z = -0.96..-0.54`) + 3 containment ribs + 5 exhaust louvers
  pitch.addSculptedExtrudeX(
    MAT.CHASSIS_IRON,
    [
      [-0.96, -0.14],
      [-0.52, -0.16],
      [-0.50, 0.18],
      [-0.88, 0.18],
      [-0.98, 0.04],
    ],
    0,
    0.48,
    0.022,
  );
  for (const rz of [-0.62, -0.76, -0.90]) {
    pitch.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.02, rz, 0.51, 0.34, 0.030, 0.008, 2);
  }
  pitch.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.02, -0.975, 0.38, 0.22, 0.028, 0.006, 1);
  for (let i = 0; i < 5; i++) {
    pitch.addBox(MAT.BORE, 0, -0.06 + i * 0.040, -0.988, 0.32, 0.014, 0.016);
  }

  // Twin thick curved copper high-voltage power conduits terminating cleanly into bolted breech sockets (`MAT.COPPER`)
  for (const s of [-1, 1]) {
    pitch.addHoseCurve(
      MAT.COPPER,
      [
        [s * 0.255, 0.145, -0.84],
        [s * 0.288, 0.165, -0.54],
        [s * 0.288, 0.155, -0.20],
        [s * 0.250, 0.125, 0.34],
      ],
      0.017,
      20,
    );
    for (const cz of [-0.52, -0.18, 0.16]) {
      pitch.addRoundedBox(MAT.CHASSIS_IRON, s * 0.278, 0.148, cz, 0.044, 0.046, 0.036, 0.005, 1);
    }
    pitch.addRoundedBox(MAT.CHASSIS_IRON, s * 0.268, 0.125, 0.33, 0.046, 0.056, 0.052, 0.006, 1);
    pitch.addCylinder(MAT.MACHINED_STEEL, s * 0.292, 0.125, 0.33, 'x', 0.006, 0.006, 0.008, 6);
    // Under-breech heavy hydraulic recoil dampers (`x = ±0.215, y = -0.14`, clear of hollow frame `0.191`)
    pitch.addRoundedBox(MAT.CHASSIS_IRON, s * 0.215, -0.12, -0.12, 0.090, 0.11, 0.08, 0.008, 2);
    pitch.addCylinder(MAT.BARREL_STEEL, s * 0.215, -0.145, 0.20, 'z', 0.040, 0.040, 0.62, 16);
    pitch.addCylinder(MAT.ACCENT_PLATE, s * 0.215, -0.145, 0.49, 'z', 0.046, 0.046, 0.055, 16);
  }

  // True Hollow Rectangular Recoil Guide Tunnel (`z = 0.43..0.56`) so split-rail barrel visibly slides inside!
  pitch.addHollowRectangularPort(MAT.MACHINED_STEEL, MAT.ACCENT_PLATE, MAT.BORE, 0, 0, 0.495, '+z', 0.306, 0.340, 0.130, 0.038);
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      pitch.addCylinder(MAT.BARREL_STEEL, sx * 0.172, sy * 0.189, 0.562, 'z', 0.011, 0.011, 0.014, 6);
    }
  }

  // Unified Top Fire-Control Sensor Suite atop Pitch Roof (`y_local = 0.204`)
  // Horizontal Dual-Optic EO/IR + Laser Designator Pod (`z = +0.14`)
  pitch.addCylinder(MAT.CHASSIS_IRON, 0, 0.222, 0.14, 'y', 0.072, 0.082, 0.046, 18);
  pitch.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.256, 0.14, 0.15, 0.036, 0.12, 0.006, 2);
  pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.320, 0.14, 0.21, 0.120, 0.170, 0.018, 2);
  pitch.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.373, 0.162, 0.212, 0.016, 0.138, 0.004, 1);
  pitch.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0.045, 0.323, 0.226, 0.041, 0.031, 0.026, 16);
  pitch.addCylinder(MAT.OPTIC_BLUE, 0.045, 0.323, 0.222, 'z', 0.029, 0.029, 0.010, 16);
  pitch.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, -0.047, 0.327, 0.226, 0.032, 0.023, 0.026, 16);
  pitch.addCylinder(MAT.OPTIC_GREEN, -0.047, 0.327, 0.222, 'z', 0.021, 0.021, 0.010, 16);
  pitch.addCylinder(MAT.OPTIC_GREEN, -0.047, 0.287, 0.224, 'z', 0.011, 0.011, 0.008, 12);

  // Rear 360-Degree Spinning Long-Range AESA Tracking Radar (`Radar_Spin` at `[0, 0.204, -0.34]`)
  radar.addCylinder(MAT.CHASSIS_IRON, 0, 0.040, 0, 'y', 0.088, 0.105, 0.080, 18);
  radar.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.086, 0, 0.20, 0.032, 0.12, 0.006, 2);
  radar.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.175, 0, 0.42, 0.20, 0.085, 0.015, 2, [-0.18, 0, 0]);
  radar.addRoundedBox(MAT.RADOME, 0, 0.183, 0.044, 0.36, 0.155, 0.015, 0.005, 1, [-0.18, 0, 0]);
  radar.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.168, -0.046, 0.32, 0.12, 0.016, 0.004, 1, [-0.18, 0, 0]);
  radar.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.282, -0.016, 0.28, 0.016, 0.032, 0.004, 1);

  // 4. Open-Channel Split-Rail Electromagnetic Accelerator Barrel (`RECOIL_Z = 0.48`, `recoilStroke = 0.34`)
  const RECOIL_Z = 0.48;
  for (const s of [-1, 1]) {
    recoil.addCylinder(MAT.MACHINED_STEEL, s * 0.215, -0.145, 0.04, 'z', 0.025, 0.025, 0.56, 14);
    recoil.addRoundedBox(MAT.ACCENT_PLATE, s * 0.215, -0.095, 0.26, 0.058, 0.14, 0.072, 0.010, 2);
  }
  recoil.addRoundedBox(MAT.ACCENT_PLATE, 0, -0.07, 0.26, 0.48, 0.068, 0.072, 0.010, 2);

  // Narrow central dark acceleration bore backing (`|x| <= 0.028`, leaves sides wide open!)
  recoil.addBox(MAT.BORE, 0, 0, 1.05, 0.056, 0.088, 2.02);

  // Full-length exposed Copper Induction Busbars (`MAT.COPPER`) + glowing EM Discharge Rails (`MAT.RAIL_NEON`)
  for (const sy of [-1, 1]) {
    for (const sx of [-1, 1]) {
      recoil.addBox(MAT.COPPER, sx * 0.066, sy * 0.056, 1.06, 0.026, 0.018, 2.04);
      recoil.addBox(MAT.RAIL_NEON, sx * 0.048, sy * 0.032, 1.12, 0.032, 0.018, 2.12);
    }
  }

  // Stepped Open-Channel Upper & Lower Split Armored Rail Beams (`y = ±0.095` cores + `±0.132` cowls)
  const railSegs = [
    { z: 0.36, l: 0.72, wCore: 0.21, wCowl: 0.23 },
    { z: 1.07, l: 0.70, wCore: 0.185, wCowl: 0.20 },
    { z: 1.75, l: 0.66, wCore: 0.165, wCowl: 0.175 },
  ];
  for (const sg of railSegs) {
    for (const sy of [-1, 1]) {
      recoil.addRoundedBox(MAT.BARREL_STEEL, 0, sy * 0.095, sg.z, sg.wCore, 0.062, sg.l, 0.010, 2);
      recoil.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, sy * 0.132, sg.z, sg.wCowl, 0.032, sg.l * 0.96, 0.008, 2);
      recoil.addRoundedBox(MAT.ACCENT_PLATE, 0, sy * 0.150, sg.z, sg.wCowl * 0.42, 0.014, sg.l * 0.92, 0.003, 1);
    }
  }

  // Upper & lower corner tension tie-rods linking containment clamps (`x = ±0.118, y = ±0.128`)
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      recoil.addCylinder(MAT.BARREL_STEEL, sx * 0.118, sy * 0.128, 1.04, 'z', 0.010, 0.010, 1.98, 10);
    }
  }

  // 6 Hollow CNC Machined-Steel Electromagnetic Containment Coil Clamps (`rz = 0.14..1.94`)
  for (const rz of [0.14, 0.50, 0.86, 1.22, 1.58, 1.94]) {
    const rw = rz < 0.75 ? 0.275 : rz < 1.45 ? 0.250 : 0.228;
    // Top & bottom clamp saddles (`y = ±0.142`)
    for (const sy of [-1, 1]) {
      recoil.addRoundedBox(MAT.MACHINED_STEEL, 0, sy * 0.142, rz, rw, 0.044, 0.068, 0.010, 2);
    }
    // Narrow left & right vertical side tie-bars (leave center channel visibly open between coils!)
    for (const sx of [-1, 1]) {
      recoil.addRoundedBox(MAT.MACHINED_STEEL, sx * (rw * 0.44), 0, rz, 0.034, 0.29, 0.066, 0.008, 2);
      recoil.addRoundedBox(MAT.COPPER, sx * (rw * 0.505), 0, rz, 0.016, 0.064, 0.044, 0.003, 1);
      for (const sy of [-1, 1]) {
        recoil.addCylinder(MAT.BARREL_STEEL, sx * (rw * 0.44), sy * 0.132, rz, 'z', 0.013, 0.013, 0.084, 8);
      }
    }
  }

  // Heavy Split-Jaw Muzzle Accelerator Crown (`z = 2.04..2.22`)
  for (const sy of [-1, 1]) {
    recoil.addRoundedBox(MAT.BARREL_STEEL, 0, sy * 0.095, 2.13, 0.172, 0.066, 0.18, 0.010, 2);
    recoil.addRoundedBox(MAT.ACCENT_PLATE, 0, sy * 0.128, 2.13, 0.186, 0.032, 0.17, 0.008, 2);
    recoil.addBox(MAT.COPPER, 0, sy * 0.056, 2.15, 0.120, 0.014, 0.12);
    recoil.addBox(MAT.RAIL_NEON, 0, sy * 0.042, 2.16, 0.068, 0.018, 0.12);
  }
  for (const sx of [-1, 1]) {
    recoil.addRoundedBox(MAT.MACHINED_STEEL, sx * 0.094, 0, 2.11, 0.030, 0.25, 0.095, 0.006, 2);
    for (const sy of [-1, 1]) {
      recoil.addCylinder(MAT.MACHINED_STEEL, sx * 0.112, sy * 0.085, 2.11, 'x', 0.008, 0.008, 0.012, 6);
    }
  }

  return {
    filename: 'Turret_level_5_top.glb',
    yawPosY: YAW_Y,
    radarNodeIdx: 6,
    barrelRecoilNodeIdxs: [4],
    recoilStroke: 0.34,
    nodesSpec: [
      { name: 'Tower_Root', children: [1, 2] },
      { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
      { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3] },
      { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: [0, 0, 0, 1], children: [4, 6] },
      { name: 'Barrel_Recoil', collector: recoil, translation: [0, 0, RECOIL_Z], children: [5] },
      { name: 'Muzzle_Socket', translation: [0, 0, 2.24] },
      { name: 'Radar_Spin', collector: radar, translation: [0, 0.204, -0.34], rotation: [0, 0, 0, 1] },
    ],
  };
}

// LV5 BOTTOM: Unified Stealth-Armored Twin M134/Vulcan CIWS (Lv3/Lv4 Stealth Armor DNA + Dual Rotary Drums + Level 360 Radar)
function buildLevel5BottomSpec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const recoilL = createPartMeshCollector();
  const spinL = createPartMeshCollector();
  const recoilR = createPartMeshCollector();
  const spinR = createPartMeshCollector();
  const radar = createPartMeshCollector();

  const YAW_Y = addLandGroundBase(base, { plinthR: 0.82, plinthH: 0.27, reach: 1.36, heavySpades: true });
  const PITCH_Y = 0.62;

  addTurntableFlange(yaw, 0.54, 0.080, 16);

  // 1. Stealth-Faceted Armored Central Lower Hull + Sub-Belly (`Turret_Yaw` — unified Lv3/Lv4 DNA)
  yaw.addCylinder(MAT.CHASSIS_IRON, 0, 0.072, 0, 'y', 0.49, 0.51, 0.060, 24);
  yaw.addSculptedExtrudeX(
    MAT.COMPOSITE_ARMOR,
    [
      [-0.54, 0.06],
      [0.42, 0.06],
      [0.60, 0.20],
      [0.56, 0.38],
      [0.36, 0.46],
      [-0.54, 0.46],
      [-0.62, 0.26],
    ],
    0,
    0.98,
    0.022,
  );
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.10, 0.12, 0.84, 0.07, 0.44, 0.012, 2);

  // Front Nose Thermal Radiator Grille proud of sloped nose (`grRx = 0.22`)
  {
    const grRx = 0.22;
    const grCx = 0;
    const grCy = 0.275;
    const grCz = 0.604;
    const placeGrille = (lx, ly, lz) => [
      grCx + lx,
      grCy + ly * Math.cos(grRx) - lz * Math.sin(grRx),
      grCz + ly * Math.sin(grRx) + lz * Math.cos(grRx),
    ];
    yaw.addRoundedBox(MAT.CHASSIS_IRON, ...placeGrille(0, 0, 0.002), 0.58, 0.160, 0.052, 0.008, 2, [grRx, 0, 0]);
    yaw.addBox(MAT.BORE, ...placeGrille(0, 0, 0.022), 0.52, 0.120, 0.018, grRx, 0, 0);
    for (let i = 0; i < 5; i++) {
      const ly = -0.044 + i * 0.022;
      yaw.addRoundedBox(MAT.BARREL_STEEL, ...placeGrille(0, ly, 0.029), 0.525, 0.011, 0.020, 0.002, 1, [grRx + 0.16, 0, 0]);
    }
    for (const mx of [-0.16, 0.16]) {
      yaw.addBox(MAT.CHASSIS_IRON, ...placeGrille(mx, 0, 0.030), 0.018, 0.126, 0.022, grRx, 0, 0);
    }
  }

  // Lower-rear hull heat-sink exhaust louvers proud of rear hull bevel (`z_max = -0.642`)
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.26, -0.616, 0.62, 0.18, 0.056, 0.008, 2);
  for (let i = 0; i < 4; i++) {
    yaw.addBox(MAT.BORE, 0, 0.205 + i * 0.036, -0.642, 0.54, 0.012, 0.016);
  }

  // 2. Central Stealth-Faceted Armored Spine & Level Sensor Core (`|x| <= 0.24`, roof actual `y = 0.800`)
  yaw.addSculptedExtrudeX(
    MAT.COMPOSITE_ARMOR,
    [
      [0.48, 0.42],
      [0.16, 0.78],
      [-0.56, 0.78],
      [-0.60, 0.46],
    ],
    0,
    0.48,
    0.020,
  );
  // Proud front glacis plate (along exact normal) + proud top armor deck (`y = 0.808`)
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.620, 0.342, 0.36, 0.016, 0.32, 0.005, 2, [0.844, 0, 0]);
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.808, -0.22, 0.42, 0.016, 0.64, 0.005, 2);
  addRivetRow(yaw, [-0.17, 0.818, -0.50], [0.17, 0.818, -0.50], 5, 0.007, 0.008, 'y');
  addRivetRow(yaw, [-0.17, 0.818, 0.06], [0.17, 0.818, 0.06], 5, 0.007, 0.008, 'y');

  // Front-Center Horizontal Dual-Optic EO/IR Pod (`z = +0.14`, identical Lv3/Lv4 family)
  yaw.addCylinder(MAT.CHASSIS_IRON, 0, 0.834, 0.14, 'y', 0.072, 0.082, 0.046, 18);
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.868, 0.14, 0.15, 0.036, 0.12, 0.006, 2);
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.932, 0.14, 0.21, 0.120, 0.170, 0.018, 2);
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.985, 0.162, 0.212, 0.016, 0.138, 0.004, 1);
  yaw.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0.045, 0.935, 0.226, 0.041, 0.031, 0.026, 16);
  yaw.addCylinder(MAT.OPTIC_BLUE, 0.045, 0.935, 0.222, 'z', 0.029, 0.029, 0.010, 16);
  yaw.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, -0.047, 0.939, 0.226, 0.032, 0.023, 0.026, 16);
  yaw.addCylinder(MAT.OPTIC_GREEN, -0.047, 0.939, 0.222, 'z', 0.021, 0.021, 0.010, 16);
  yaw.addCylinder(MAT.OPTIC_GREEN, -0.047, 0.899, 0.224, 'z', 0.011, 0.011, 0.008, 12);

  // Dual Rear Whip Antennas strictly clear of spinning radar (`radius 0.304m > 0.24m`) + Side Trunnion Drums
  for (const s of [-1, 1]) {
    addWhipAntenna(yaw, s * 0.21, 0.814, -0.54, 0.52);
    yaw.addCylinder(MAT.ACCENT_PLATE, s * 0.255, PITCH_Y, 0, 'x', 0.115, 0.115, 0.060, 20);
    yaw.addCylinder(MAT.MACHINED_STEEL, s * 0.285, PITCH_Y, 0, 'x', 0.072, 0.072, 0.028, 16);

    // 3. Twin Integrated Armored Rotary-Drum Ammo Cradles (`x = s * 0.78, y = 0.255, z = -0.02`)
    yaw.addRoundedBox(MAT.CHASSIS_IRON, s * 0.64, 0.095, -0.02, 0.42, 0.038, 0.56, 0.006, 2);
    yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, s * 0.655, 0.24, -0.02, 0.055, 0.25, 0.52, 0.008, 2);
    for (const ez of [-0.278, 0.238]) {
      yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, s * 0.78, 0.255, ez, 0.24, 0.26, 0.052, 0.010, 2);
      yaw.addCylinder(MAT.MACHINED_STEEL, s * 0.78, 0.255, ez + (ez > 0 ? 0.028 : -0.028), 'z', 0.046, 0.046, 0.014, 16);
    }
    yaw.addCylinder(MAT.OLIVE_AMMO, s * 0.78, 0.255, -0.02, 'z', 0.142, 0.142, 0.46, 24);
    for (const dz of [-0.15, -0.05, 0.05, 0.15]) {
      yaw.addCylinder(MAT.ACCENT_PLATE, s * 0.78, 0.255, -0.02 + dz, 'z', 0.149, 0.149, 0.020, 24);
    }
    yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.925, 0.21, -0.02, 0.018, 0.044, 0.46, 0.004, 1);
    addAmmoBoxExitChute(yaw, s * 0.76, 0.415, 0.14, 0.105, 0.212, 0.048);
  }

  // 4. Level 360-Degree Spinning CIWS AESA Tracking Radar (`Radar_Spin` at `[0, 0.816, -0.32]`)
  radar.addCylinder(MAT.CHASSIS_IRON, 0, 0.045, 0, 'y', 0.105, 0.125, 0.09, 18);
  radar.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.095, 0, 0.22, 0.036, 0.14, 0.006, 2);
  radar.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.185, 0, 0.48, 0.20, 0.10, 0.016, 2, [-0.18, 0, 0]);
  radar.addRoundedBox(MAT.RADOME, 0, 0.194, 0.052, 0.42, 0.155, 0.016, 0.005, 1, [-0.18, 0, 0]);
  radar.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.178, -0.054, 0.36, 0.12, 0.018, 0.004, 1, [-0.18, 0, 0]);
  radar.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.295, -0.018, 0.32, 0.018, 0.036, 0.004, 1);

  // 5. Twin Counter-Rotating Compact M134/Vulcan Flank Gun Pods (`Turret_Pitch`, origin `[0, 0.62, 0]`)
  pitch.addCylinder(MAT.BARREL_STEEL, 0, 0, 0, 'x', 0.052, 0.052, 0.96, 16);
  const RECOIL_Z = 0.42;
  for (const [s, rec, spn] of [
    [1, recoilL, spinL],
    [-1, recoilR, spinR],
  ]) {
    const px = s * 0.485;

    // Sculpted dark parkerized rotary breech pod (`width = 0.32`, top `y = 0.149`)
    pitch.addSculptedExtrudeX(
      MAT.BARREL_STEEL,
      [
        [-0.46, -0.135],
        [0.40, -0.135],
        [0.40, 0.105],
        [0.32, 0.135],
        [-0.40, 0.135],
        [-0.48, 0.060],
      ],
      px,
      0.32,
      0.014,
    );
    // Proud top deck + 10-slot Picatinny rail (`y = 0.163..0.175`, zero Z-fighting!)
    pitch.addRoundedBox(MAT.ACCENT_PLATE, px, 0.156, -0.04, 0.22, 0.014, 0.68, 0.004, 2);
    pitch.addRoundedBox(MAT.BARREL_STEEL, px, 0.165, -0.04, 0.044, 0.008, 0.62, 0.002, 1);
    for (let i = 0; i < 10; i++) {
      pitch.addBox(MAT.ACCENT_PLATE, px, 0.172, -0.32 + i * 0.062, 0.048, 0.006, 0.024);
    }

    // Rear 5-fin electric rotary drive motor (`z = -0.54`)
    pitch.addCylinder(MAT.CHASSIS_IRON, px, 0, -0.53, 'z', 0.108, 0.100, 0.16, 20);
    for (let i = 0; i < 5; i++) {
      pitch.addCylinder(MAT.ACCENT_PLATE, px, 0, -0.60 + i * 0.030, 'z', 0.118, 0.118, 0.013, 20);
    }
    pitch.addCylinder(MAT.MACHINED_STEEL, px, 0, -0.625, 'z', 0.058, 0.078, 0.022, 16);

    // Outer Bolted Rectangular Input Feed Throat (`fx = px + s * 0.164, z = +0.14`)
    const fx = px + s * 0.164;
    pitch.addRoundedBox(MAT.CHASSIS_IRON, fx, 0.01, 0.14, 0.022, 0.088, 0.236, 0.004, 1);
    for (const bz of [0.042, 0.14, 0.238]) {
      pitch.addCylinder(MAT.MACHINED_STEEL, fx + s * 0.012, 0.046, bz, 'x', 0.0055, 0.0055, 0.008, 6);
      pitch.addCylinder(MAT.MACHINED_STEEL, fx + s * 0.012, -0.026, bz, 'x', 0.0055, 0.0055, 0.008, 6);
    }
    pitch.addBox(MAT.BORE, fx + s * 0.007, 0.01, 0.14, 0.015, 0.050, 0.204);
    pitch.addRoundedBox(MAT.MACHINED_STEEL, fx + s * 0.017, 0.042, 0.14, 0.032, 0.010, 0.212, 0.003, 1, [0, 0, s * 0.34]);
    pitch.addRoundedBox(MAT.MACHINED_STEEL, fx + s * 0.017, -0.022, 0.14, 0.032, 0.010, 0.212, 0.003, 1, [0, 0, -s * 0.34]);

    // Flush Forward-Side Rectangular Ejection Port directly on black gun receiver (`ez = +0.332`, NO round pipe!)
    {
      const ex = px + s * 0.164;
      const ey = -0.008;
      const ez = 0.332;
      pitch.addRoundedBox(MAT.CHASSIS_IRON, ex, ey, ez, 0.020, 0.076, 0.112, 0.004, 1);
      for (const bz of [ez - 0.042, ez + 0.042]) {
        pitch.addCylinder(MAT.MACHINED_STEEL, ex + s * 0.011, ey + 0.030, bz, 'x', 0.005, 0.005, 0.007, 6);
        pitch.addCylinder(MAT.MACHINED_STEEL, ex + s * 0.011, ey - 0.030, bz, 'x', 0.005, 0.005, 0.007, 6);
      }
      pitch.addBox(MAT.BORE, ex + s * 0.006, ey, ez, 0.014, 0.042, 0.084);
      pitch.addRoundedBox(MAT.BRASS, ex + s * 0.011, ey - 0.025, ez, 0.016, 0.011, 0.094, 0.002, 1, [0, 0, s * 0.25]);
      pitch.addRoundedBox(MAT.ACCENT_PLATE, ex + s * 0.018, ey + 0.042, ez, 0.024, 0.008, 0.092, 0.002, 1, [0, 0, -s * 0.45]);
    }

    // Short Perforated Base Heat-Shroud Collar (`z = 0.41..0.65`, 2 rows of circular cooling holes)
    pitch.addCylinder(MAT.MACHINED_STEEL, px, 0, 0.398, 'z', 0.140, 0.144, 0.040, 24);
    pitch.addPerforatedJacketZ(MAT.BARREL_STEEL, MAT.ACCENT_PLATE, {
      cx: px,
      cy: 0,
      zStart: 0.41,
      len: 0.24,
      rOuter: 0.132,
      rInner: 0.114,
      rings: 2,
      holesPerRing: 8,
      holeR: 0.022,
      zPadRear: 0.030,
      zPadFront: 0.030,
      segsPerSide: 6,
      angleOffset: 0,
    });
    for (const cz of [0.426, 0.634]) {
      pitch.addCylinder(MAT.ACCENT_PLATE, px, 0, cz, 'z', 0.137, 0.137, 0.018, 24);
    }
    pitch.addCylinder(MAT.MACHINED_STEEL, px, 0, 0.664, 'z', 0.112, 0.128, 0.030, 22);

    // Compact Counter-Rotating 6-Barrel M134/Vulcan Cluster (`gLen = 1.36`, 2 CNC clamps + flash suppressor)
    rec.addCylinder(MAT.BARREL_STEEL, 0, 0, 0.02, 'z', 0.110, 0.110, 0.08, 20);
    {
      const gLen = 1.36;
      const gRingR = 0.080;
      const gBarrelR = 0.020;
      spn.addCylinder(MAT.CHASSIS_IRON, 0, 0, 0.04, 'z', gRingR * 1.24, gRingR * 1.24, 0.075, 20);
      spn.addCylinder(MAT.MACHINED_STEEL, 0, 0, 0.66, 'z', gBarrelR * 0.72, gBarrelR * 0.72, 1.32, 12);
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3 + Math.PI / 6;
        const bx = Math.cos(a) * gRingR;
        const by = Math.sin(a) * gRingR;
        spn.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, bx, by, gLen * 0.5, gBarrelR, gBarrelR * 0.50, gLen, 12);
        spn.addCylinder(MAT.MACHINED_STEEL, bx, by, gLen - 0.035, 'z', gBarrelR * 1.12, gBarrelR * 1.12, 0.026, 12);
      }
      for (const clampZ of [0.80, 1.25]) {
        addPerforatedClampDisc(spn, MAT.ACCENT_PLATE, clampZ, gRingR + gBarrelR * 1.55, gRingR, gBarrelR * 1.04, 0.034);
      }
      spn.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0, 0, 1.325, 0.116, 0.102, 0.13, 24);
      spn.addCylinder(MAT.MACHINED_STEEL, 0, 0, 1.265, 'z', 0.112, 0.116, 0.022, 24);
    }
  }

  const nodesSpec = [
    { name: 'Tower_Root', children: [1, 2] },
    { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
    { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3, 11] },
    { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, 0], rotation: [0, 0, 0, 1], children: [4, 7, 10, 12] },
    { name: 'Barrel_Recoil_L', collector: recoilL, translation: [0.485, 0, RECOIL_Z], children: [5, 6] },
    { name: 'Barrel_Spin_L', collector: spinL, translation: [0, 0, 0], rotation: [0, 0, 0, 1] },
    { name: 'Muzzle_Socket_L', translation: [0, 0.080, 1.40] },
    { name: 'Barrel_Recoil_R', collector: recoilR, translation: [-0.485, 0, RECOIL_Z], children: [8, 9] },
    { name: 'Barrel_Spin_R', collector: spinR, translation: [0, 0, 0], rotation: [0, 0, 0, 1] },
    { name: 'Muzzle_Socket_R', translation: [0, 0.080, 1.40] },
    {
      name: 'Eject_Socket_L',
      translation: [0.675, -0.008, 0.332],
      extras: { ejectRight: [0.94, 0.20, 0.24], ejectUp: [-0.20, 0.96, 0.06], ejectBack: [-0.24, 0.04, -0.97] },
    },
    { name: 'Radar_Spin', collector: radar, translation: [0, 0.816, -0.32], rotation: [0, 0, 0, 1] },
    {
      name: 'Eject_Socket_R',
      translation: [-0.675, -0.008, 0.332],
      extras: { ejectRight: [-0.94, 0.20, 0.24], ejectUp: [0.20, 0.96, 0.06], ejectBack: [0.24, 0.04, -0.97] },
    },
  ];

  for (const [s, name, barrelIndex, flipX] of [[1, 'AmmoBelt_L', 0, 1], [-1, 'AmmoBelt_R', 1, -1]]) {
    appendAnimatedBeltNodes(nodesSpec, 2, {
      name,
      points: [
        [s * 0.76, 0.415, 0.14],
        [s * 0.745, 0.565, 0.14],
        [s * 0.705, 0.648, 0.14],
        [s * 0.652, PITCH_Y + 0.01, 0.14],
      ],
      up: [s * 0.35, 0.94, 0],
      linkPitch: 0.050,
      barrelIndex,
      pitchFollowEnd: true,
      flipX,
    });
  }

  return {
    filename: 'Turret_level_5_bottom.glb',
    yawPosY: YAW_Y,
    radarNodeIdx: 11,
    barrelRecoilNodeIdxs: [4, 7],
    spinNodes: [
      { nodeIdx: 5, dir: 1 },
      { nodeIdx: 8, dir: -1 },
    ],
    sharedCollectors: { ammo_belt_link: buildAmmoBeltLinkCollector(0.050) },
    nodesSpec,
  };
}

// ---------------------------------------------------------------------------
// 7. Generate & Verify All 7 Turret GLB Models
// ---------------------------------------------------------------------------
const specs = [
  buildLevel0Spec(),
  buildLevel1Spec(),
  buildLevel2Spec(),
  buildLevel3Spec(),
  buildLevel4Spec(),
  buildLevel5TopSpec(),
  buildLevel5BottomSpec(),
];

for (const spec of specs) {
  const { outGlb } = buildAndWriteUpgradeGlb(spec);
  const parsed = await new Promise((res, rej) => {
    const loader = new GLTFLoader();
    const ab = outGlb.buffer.slice(outGlb.byteOffset, outGlb.byteOffset + outGlb.byteLength);
    loader.parse(ab, '', res, rej);
  });
  parsed.scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(parsed.scene);
  const sz = new THREE.Vector3();
  box.getSize(sz);
  let tris = 0;
  parsed.scene.traverse((o) => {
    if (o.isMesh && o.geometry.index) tris += o.geometry.index.count / 3;
  });
  if (!Number.isFinite(sz.x) || Math.abs(box.min.y) > 0.025) {
    throw new Error(`Bounds check failed for ${spec.filename}: minY=${box.min.y}`);
  }
  console.log(
    `Built ${spec.filename.padEnd(25)} ${(outGlb.length / 1024 / 1024).toFixed(2)} MB | ${String(tris).padStart(6)} tris | bbox [${sz.x.toFixed(2)}w x ${sz.y.toFixed(2)}h x ${sz.z.toFixed(2)}l] minY=${box.min.y.toFixed(4)} | clips=${parsed.animations.length}`,
  );
}
