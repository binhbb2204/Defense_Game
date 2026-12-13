/**
 * Builds all 8 articulated Field Artillery GLB models cleanly from scratch
 * (`LV0 -> LV5`, branched at `LV4 -> LV5` into Twin Rapid Top & Super-Heavy Siege Bottom):
 *   - Artillery_level_0.glb         (81mm Field Mortar, kneeling loader, open 5-wall rack)
 *   - Artillery_level_1.glb         (M777 155mm Howitzer + 4 Fixed Stabilizers + 3-Soldier Crew: Gunner, Loader, Lanyard Firer)
 *   - Artillery_level_2.glb         (120mm/155mm Olive Bolted-Shield Breech + Ground Radio Trigger)
 *   - Artillery_level_3.glb         (Gunmetal Truss + Horizontal Clip + Ground MFCS)
 *   - Artillery_level_4_top.glb     (Twin 155mm Stealth Rapid + Twin Breech Autoloader)
 *   - Artillery_level_5_top.glb     (Twin 155mm Conveyor Rapid + 360° AESA Radar + Exo Station)
 *   - Artillery_level_4_bottom.glb  (180mm Stealth Heavy Siege + Conveyor Bunker)
 *   - Artillery_level_5_bottom.glb  (240mm Colossus Siege + Conveyor Deck + 360° AESA + Exo Station)
 *
 * Engineering guarantees enforced & verified at build time:
 *   - Hollow bore on BOTH front muzzle AND rear breech tail (LV1 hinged interrupted-screw breech
 *     and LV2–LV5 vertical sliding-wedge breeches open to reveal a true dark cylindrical chamber bore).
 *   - Zero mesh clipping / zero interpenetration (4 fixed ground outriggers clear 360° inner crew ring).
 *   - LV1–LV5 use spin-stabilized ogive 155mm–240mm artillery shells (no mortar tail fins); LV0 retains 81mm finned mortar bomb.
 *   - Strict grounding (`minY = 0.0000`), 2 GLTF animation clips (`Idle_Scan`, `Fire_Recoil`).
 *
 * Usage:
 *   pnpm build:artillery-upgrades
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import {
  buildSoldierBonesMeta,
  solveKneelReadyPose,
  solveStandConsolePose,
  solveStandLoaderReadyPose,
} from './soldier-pose-math.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = __dirname;
mkdirSync(OUT_DIR, { recursive: true });

const THREE_ROOT = resolve(__dirname, '../../../../apps/client/node_modules/three');
const DEG = Math.PI / 180;
const UV_SCALE = 1.85;

if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
if (typeof globalThis.createImageBitmap === 'undefined') {
  globalThis.createImageBitmap = async () => ({ width: 256, height: 256, close() {} });
}

const THREE = await import(pathToFileURL(resolve(THREE_ROOT, 'build/three.module.js')).href);
const { GLTFLoader } = await import(pathToFileURL(resolve(THREE_ROOT, 'examples/jsm/loaders/GLTFLoader.js')).href);

// Load normalized 34-bone rigged Soldier.glb template (`pnpm rig:mortar-soldier`)
function loadRiggedSoldierAsset() {
  const glbPath = resolve(__dirname, 'Soldier.glb');
  const buf = readFileSync(glbPath);
  const jLen = buf.readUInt32LE(12);
  const g = JSON.parse(buf.subarray(20, 20 + jLen).toString('utf8'));
  if (!g.skins || g.skins.length === 0) {
    throw new Error('Soldier.glb is unrigged! Run `pnpm rig:mortar-soldier` before building Mortar GLBs.');
  }
  const binOff = 20 + jLen;
  const binLen = buf.readUInt32LE(binOff);
  const bin = Buffer.from(buf.subarray(binOff + 8, binOff + 8 + binLen));
  const readAcc = (accIdx) => {
    const acc = g.accessors[accIdx];
    const bv = g.bufferViews[acc.bufferView];
    const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const comps = acc.type === 'VEC3' ? 3 : acc.type === 'VEC2' ? 2 : acc.type === 'VEC4' ? 4 : acc.type === 'MAT4' ? 16 : 1;
    if (acc.componentType === 5126) return new Float32Array(bin.buffer, bin.byteOffset + off, acc.count * comps);
    if (acc.componentType === 5125) return new Uint32Array(bin.buffer, bin.byteOffset + off, acc.count * comps);
    if (acc.componentType === 5123) return new Uint16Array(bin.buffer, bin.byteOffset + off, acc.count * comps);
    if (acc.componentType === 5121) return new Uint8Array(bin.buffer, bin.byteOffset + off, acc.count * comps);
    throw new Error(`Unsupported Soldier.glb accessor componentType ${acc.componentType}`);
  };
  if (g.meshes.length < 2 || g.meshes[0].primitives.length < 2 || g.meshes[1].primitives.length < 2 || g.images.length < 3) {
    throw new Error('Soldier.glb missing separate Soldier_Backpack_Mesh or separated materials/textures! Run `pnpm rig:mortar-soldier` first.');
  }
  const prim = g.meshes[0].primitives[0];
  const bodyCapPrim = g.meshes[0].primitives[1];
  const bpOuterPrim = g.meshes[1].primitives[0];
  const bpCapPrim = g.meshes[1].primitives[1];
  const imgBv = g.bufferViews[g.images[0].bufferView];
  const backVestImgBv = g.bufferViews[g.images[1].bufferView];
  const backpackImgBv = g.bufferViews[g.images[2].bufferView];
  const rawBonesMeta = g.nodes[0].extras.rawBonesMeta;
  const mocapPoses = g.nodes[0].extras.mocapPoses;
  if (!mocapPoses?.standLoad || !mocapPoses?.kneelIdle || !mocapPoses?.kneelAgonyDuck) {
    throw new Error('Soldier.glb missing mocapPoses (standLoad/kneelIdle/kneelAgonyDuck)! Run `pnpm rig:mortar-soldier` first.');
  }
  const bonesMeta = buildSoldierBonesMeta(rawBonesMeta);
  return {
    pos: readAcc(prim.attributes.POSITION),
    norm: readAcc(prim.attributes.NORMAL),
    uv: readAcc(prim.attributes.TEXCOORD_0),
    joints: readAcc(prim.attributes.JOINTS_0),
    weights: readAcc(prim.attributes.WEIGHTS_0),
    indices: readAcc(prim.indices),
    bodyCapIndices: readAcc(bodyCapPrim.indices),
    backpack: {
      pos: readAcc(bpOuterPrim.attributes.POSITION),
      norm: readAcc(bpOuterPrim.attributes.NORMAL),
      uv: readAcc(bpOuterPrim.attributes.TEXCOORD_0),
      outerIndices: readAcc(bpOuterPrim.indices),
      capIndices: readAcc(bpCapPrim.indices),
    },
    ibm: readAcc(g.skins[0].inverseBindMatrices),
    pngBytes: Buffer.from(bin.subarray(imgBv.byteOffset || 0, (imgBv.byteOffset || 0) + imgBv.byteLength)),
    backVestPngBytes: Buffer.from(bin.subarray(backVestImgBv.byteOffset || 0, (backVestImgBv.byteOffset || 0) + backVestImgBv.byteLength)),
    backpackPngBytes: Buffer.from(bin.subarray(backpackImgBv.byteOffset || 0, (backpackImgBv.byteOffset || 0) + backpackImgBv.byteLength)),
    rawBonesMeta,
    bonesMeta,
    mocapPoses,
    poseStand: solveStandConsolePose(bonesMeta),
    poseKneel: solveKneelReadyPose(bonesMeta, mocapPoses),
  };
}
const SOLDIER_ASSET = loadRiggedSoldierAsset();

// Load pre-processed segmented sand-tan M777.glb (`process-m777-mesh.py` from untouched M777_1.glb)
function loadProcessedM777Asset() {
  const glbPath = resolve(__dirname, 'M777.glb');
  const buf = readFileSync(glbPath);
  const jLen = buf.readUInt32LE(12);
  const g = JSON.parse(buf.subarray(20, 20 + jLen).toString('utf8'));
  const binOff = 20 + jLen;
  const binLen = buf.readUInt32LE(binOff);
  const bin = Buffer.from(buf.subarray(binOff + 8, binOff + 8 + binLen));
  const readAcc = (accIdx) => {
    const acc = g.accessors[accIdx];
    const bv = g.bufferViews[acc.bufferView];
    const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const comps = acc.type === 'VEC3' ? 3 : acc.type === 'VEC2' ? 2 : acc.type === 'VEC4' ? 4 : acc.type === 'MAT4' ? 16 : 1;
    if (acc.componentType === 5126) return new Float32Array(bin.buffer, bin.byteOffset + off, acc.count * comps);
    if (acc.componentType === 5125) return new Uint32Array(bin.buffer, bin.byteOffset + off, acc.count * comps);
    if (acc.componentType === 5123) return new Uint16Array(bin.buffer, bin.byteOffset + off, acc.count * comps);
    throw new Error(`Unsupported M777.glb accessor componentType ${acc.componentType}`);
  };
  const parts = {};
  const lod1Parts = {};
  const lod2Parts = {};
  const multiParts = {};
  const readPrim = (meshName) => {
    const mesh = g.meshes.find((m) => m.name === meshName);
    if (!mesh) return null;
    const prim = mesh.primitives[0];
    return {
      pos: readAcc(prim.attributes.POSITION),
      norm: readAcc(prim.attributes.NORMAL),
      uv: readAcc(prim.attributes.TEXCOORD_0),
      idx: readAcc(prim.indices),
    };
  };
  for (const name of [
    'm777_trails',
    'm777_wheels',
    'm777_baseplate',
    'm777_upper_carriage',
    'm777_cradle',
    'm777_barrel_group',
    'm777_breech_cover',
    'm777_traverse_wheel',
    'm777_elev_wheel_r',
  ]) {
    const p0 = readPrim(name);
    if (!p0) throw new Error(`M777.glb missing segmented mesh "${name}". Run process-m777-mesh.py first.`);
    parts[name] = p0;
    const p1 = readPrim(`${name}_lod1`);
    const p2 = readPrim(`${name}_lod2`);
    if (p1) lod1Parts[name] = p1;
    if (p2) lod2Parts[name] = p2;
  }
  for (const mesh of g.meshes) {
    multiParts[mesh.name] = mesh.primitives.map((prim) => ({
      pos: readAcc(prim.attributes.POSITION),
      norm: readAcc(prim.attributes.NORMAL),
      uv: readAcc(prim.attributes.TEXCOORD_0),
      idx: readAcc(prim.indices),
      matIdx: prim.material ?? 0,
    }));
  }
  const texBytes = g.images.map((im) => {
    const bv = g.bufferViews[im.bufferView];
    const off = bv.byteOffset || 0;
    return Buffer.from(bin.subarray(off, off + bv.byteLength));
  });
  const matDefs = g.materials ?? [];
  const meta = g.nodes[0]?.extras?.m777Meta ?? {};
  return { parts, lod1Parts, lod2Parts, multiParts, matDefs, texBytes, meta };
}
const M777_ASSET = loadProcessedM777Asset();

function loadM777SoldierLodAsset() {
  const datPath = resolve(__dirname, 'M777_Soldier_LOD.dat');
  const buf = readFileSync(datPath);
  const jLen = buf.readUInt32LE(12);
  const g = JSON.parse(buf.subarray(20, 20 + jLen).toString('utf8'));
  const binOff = 20 + jLen;
  const binLen = buf.readUInt32LE(binOff);
  const bin = Buffer.from(buf.subarray(binOff + 8, binOff + 8 + binLen));
  const readAcc = (accIdx) => {
    const acc = g.accessors[accIdx];
    const bv = g.bufferViews[acc.bufferView];
    const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const comps = acc.type === 'VEC3' ? 3 : acc.type === 'VEC2' ? 2 : acc.type === 'VEC4' ? 4 : acc.type === 'MAT4' ? 16 : 1;
    if (acc.componentType === 5126) return new Float32Array(bin.buffer, bin.byteOffset + off, acc.count * comps);
    if (acc.componentType === 5125) return new Uint32Array(bin.buffer, bin.byteOffset + off, acc.count * comps);
    if (acc.componentType === 5123) return new Uint16Array(bin.buffer, bin.byteOffset + off, acc.count * comps);
    if (acc.componentType === 5121) return new Uint8Array(bin.buffer, bin.byteOffset + off, acc.count * comps);
    throw new Error(`Unsupported M777_Soldier_LOD.dat accessor componentType ${acc.componentType}`);
  };
  const lods = [0, 1, 2].map((tier) => {
    const bm = g.meshes.find((m) => m.name === `Soldier_Mesh_LOD${tier}`).primitives[0];
    const pm = g.meshes.find((m) => m.name === `Soldier_Backpack_LOD${tier}`).primitives[0];
    return {
      body: {
        pos: readAcc(bm.attributes.POSITION),
        norm: readAcc(bm.attributes.NORMAL),
        uv: readAcc(bm.attributes.TEXCOORD_0),
        joints: readAcc(bm.attributes.JOINTS_0),
        weights: readAcc(bm.attributes.WEIGHTS_0),
        indices: readAcc(bm.indices),
      },
      pack: {
        pos: readAcc(pm.attributes.POSITION),
        norm: readAcc(pm.attributes.NORMAL),
        uv: readAcc(pm.attributes.TEXCOORD_0),
        indices: readAcc(pm.indices),
      },
    };
  });
  const extras = g.nodes[0].extras;
  const imgBv0 = g.bufferViews[g.images[0].bufferView];
  const imgBv1 = g.bufferViews[g.images[1].bufferView];
  return {
    lods,
    ibm: readAcc(extras.ibmAccessor),
    bodyAtlasBytes: Buffer.from(bin.subarray(imgBv0.byteOffset || 0, (imgBv0.byteOffset || 0) + imgBv0.byteLength)),
    packAtlasBytes: Buffer.from(bin.subarray(imgBv1.byteOffset || 0, (imgBv1.byteOffset || 0) + imgBv1.byteLength)),
    rawBonesMeta: extras.rawBonesMeta,
    mocapPoses: extras.mocapPoses,
  };
}
const M777_SOLDIER_LOD_ASSET = loadM777SoldierLodAsset();
const { RoundedBoxGeometry } = await import(
  pathToFileURL(resolve(THREE_ROOT, 'examples/jsm/geometries/RoundedBoxGeometry.js')).href
);

// ---------------------------------------------------------------------------
// 1. Tileable Gritty Military PBR Texture Generators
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
    for (let px = 0; px < size; px++) {
      const [r, g, b] = fn(px / size, py / size);
      const o = (py * size + px) * 4;
      buf[o] = clampByte(r);
      buf[o + 1] = clampByte(g);
      buf[o + 2] = clampByte(b);
      buf[o + 3] = 255;
    }
  }
  return encodePngRgba(size, size, buf);
}
function makeMrPng(size, fn) {
  const buf = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const [rough, metal] = fn(px / size, py / size);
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
    for (let px = 0; px < size; px++) grid[py * size + px] = fn(px / size, py / size);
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
const rustMask = (u, v, seed) =>
  Math.max(0, tileFbm2(u, v, 8, seed) * 0.60 + tileNoise2(u, v, 24, seed + 31) * 0.40 - 0.78) * 1.1;

const PNG_CHASSIS_IRON = makeTexPng(256, (u, v) => {
  const m = 0.90 + tileFbm2(u, v, 12, 131) * 0.12 + tileNoise2(u, v, 64, 101) * 0.06;
  return [56 * m, 62 * m, 70 * m];
});
const PNG_COMPOSITE = makeTexPng(256, (u, v) => {
  const m = 0.91 + tileFbm2(u, v, 10, 241) * 0.11 + tileNoise2(u, v, 64, 209) * 0.06;
  return [92 * m, 100 * m, 110 * m];
});
const PNG_ACCENT_PLATE = makeTexPng(256, (u, v) => {
  const m = 0.91 + tileFbm2(u, v, 12, 367) * 0.11 + tileNoise2(u, v, 64, 317) * 0.06;
  return [118 * m, 126 * m, 136 * m];
});
const PNG_BARREL_STEEL = makeTexPng(256, (u, v) => {
  const m = 0.89 + tileFbm2(u, v, 18, 431) * 0.13 + tileNoise2(u * 0.25, v, 64, 409) * 0.07;
  return [60 * m, 66 * m, 72 * m];
});
const PNG_MACHINED_STEEL = makeTexPng(256, (u, v) => {
  const m = 0.90 + tileFbm2(u, v, 16, 521) * 0.15;
  return [154 * m, 162 * m, 172 * m];
});
const PNG_OLIVE_AMMO = makeTexPng(256, (u, v) => {
  const m = 0.92 + tileFbm2(u, v, 14, 613) * 0.12 + tileNoise2(u, v, 80, 631) * 0.05;
  const w = Math.min(0.20, rustMask(u, v, 653) * 0.35);
  return [76 * m + w * 18, 88 * m + w * 12, 56 * m + w * 6];
});
const PNG_BRASS = makeTexPng(256, (u, v) => {
  const rib = 0.92 + 0.08 * Math.sin(u * Math.PI * 16);
  const pat = 0.92 + tileFbm2(u, v, 12, 709) * 0.14;
  return [214 * rib * pat, 170 * rib * pat, 72 * rib * pat];
});

const PNG_MR_CAST_IRON = makeMrPng(256, (u, v) => [0.52 + tileNoise2(u, v, 64, 167) * 0.08, 0.58]);
const PNG_MR_ARMOR_WORN = makeMrPng(256, (u, v) => [0.46 + tileNoise2(u, v, 64, 293) * 0.08, 0.56]);
const PNG_MR_ACCENT_WORN = makeMrPng(256, (u, v) => [0.42 + tileNoise2(u, v, 64, 397) * 0.08, 0.64]);
const PNG_MR_BARREL_PARKERIZED = makeMrPng(256, (u, v) => [0.44 + tileFbm2(u, v, 24, 463) * 0.08, 0.70]);
const PNG_MR_MACHINED_WORN = makeMrPng(256, (u, v) => [0.30 + tileNoise2(u, v, 64, 563) * 0.08, 0.85]);
const PNG_MR_OLIVE_MATTE = makeMrPng(256, (u, v) => [0.66 + tileNoise2(u, v, 64, 673) * 0.08, 0.16]);

const PNG_NORM_CAST_METAL = encodeNormalPng(
  256,
  makeHeightGrid(256, (u, v) => tileFbm2(u, v, 10, 901) * 0.2 + tileNoise2(u, v, 64, 919) * 0.4 + tileNoise2(u, v, 128, 937) * 0.4),
  0.58,
);
const PNG_NORM_BARREL_STEEL = encodeNormalPng(
  256,
  makeHeightGrid(256, (u, v) => tileNoise2(u * 0.25, v, 80, 947) * 0.3 + tileNoise2(u, v, 64, 967) * 0.35 + tileNoise2(u, v, 128, 983) * 0.35),
  0.52,
);
const PNG_NORM_AMMO_PAINT = encodeNormalPng(
  256,
  makeHeightGrid(256, (u, v) => tileFbm2(u, v, 10, 1009) * 0.25 + tileNoise2(u, v, 96, 1021) * 0.75),
  0.48,
);
const PNG_NORM_FABRIC = encodeNormalPng(
  256,
  makeHeightGrid(256, (u, v) => {
    const warp = Math.sin(u * Math.PI * 2 * 64) * 0.22;
    const weft = Math.sin(v * Math.PI * 2 * 64) * 0.22;
    const ripU = ((u * 64) % 8) < 1.15 ? 0.28 : 0;
    const ripV = ((v * 64) % 8) < 1.15 ? 0.28 : 0;
    const drape = tileFbm2(u, v, 4, 1301) * 0.42 + tileFbm2(u * 1.5, v * 0.5, 6, 1327) * 0.22;
    return warp + weft + ripU + ripV + drape;
  }),
  0.55,
);

const MAT = {
  CHASSIS_IRON: 0,
  COMPOSITE_ARMOR: 1,
  ACCENT_PLATE: 2,
  BARREL_STEEL: 3,
  MACHINED_STEEL: 4,
  OLIVE_AMMO: 5,
  BRASS: 6,
  STENCIL: 7,
  BORE: 8,
  RUBBER: 9,
  RADOME: 10,
  UNIFORM_OLIVE: 11,
  UNIFORM_DARK: 12,
  SKIN: 13,
  CYAN_GLOW: 14,
  AMBER_GLOW: 15,
  HE_YELLOW: 16,
  PROPELLANT_CHARGE: 17,
  TRAVERSE_ORANGE: 18,
  WOOD_PALLET: 19,
  SHELL_SAGE: 20,
  LANYARD_ROPE: 21,
  COPPER_BAND: 22,
  FUZE_TITANIUM: 23,
  YELLOW_BAND: 24,
  ROLE_CHIEF_RED: 25,
  ROLE_GUNNER_YELLOW: 26,
  ROLE_LOADER_BLUE: 27,
  ROLE_CHARGE_TAN: 28,
  ROLE_AMMO_ORANGE: 29,
  TACTICAL_VCOL: 30,
};

// ---------------------------------------------------------------------------
// 2. Mesh Collector & Hard-Surface Geometry Helpers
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
  const capScale = Math.max(0.14, rTop + rBot) * UV_SCALE;
  for (let i = 0; i < uv.count; i++) {
    if (Math.abs(norm.getY(i)) > 0.72) uv.setXY(i, (uv.getX(i) - 0.5) * capScale + 0.5, (uv.getY(i) - 0.5) * capScale + 0.5);
    else uv.setXY(i, uv.getX(i) * circ, uv.getY(i) * lenScale);
  }
  uv.needsUpdate = true;
  return geo;
}
function scaleExtrudeUvs(geo) {
  const uv = geo.getAttribute('uv');
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * UV_SCALE, uv.getY(i) * UV_SCALE);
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
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * uMul, uv.getY(i) * vMul);
  uv.needsUpdate = true;
  return geo;
}

function makeRoundedRectShape(w, h, r) {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const rr = Math.min(r, hw * 0.45, hh * 0.45);
  const shape = new THREE.Shape();
  shape.moveTo(-hw + rr, -hh);
  shape.lineTo(hw - rr, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + rr);
  shape.lineTo(hw, hh - rr);
  shape.quadraticCurveTo(hw, hh, hw - rr, hh);
  shape.lineTo(-hw + rr, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - rr);
  shape.lineTo(-hw, -hh + rr);
  shape.quadraticCurveTo(-hw, -hh, -hw + rr, -hh);
  return shape;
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

  const addBox = (mat, cx, cy, cz, sx, sy, sz, rx = 0, ry = 0, rz = 0, quat = null) =>
    addThreeGeo(mat, scaleBoxLikeUvs(new THREE.BoxGeometry(sx, sy, sz), sx, sy, sz), [cx, cy, cz], [rx, ry, rz], quat);
  const addRoundedBox = (mat, cx, cy, cz, sx, sy, sz, radius = 0.012, segs = 2, euler = [0, 0, 0], quat = null) =>
    addThreeGeo(
      mat,
      scaleBoxLikeUvs(new RoundedBoxGeometry(sx, sy, sz, segs, Math.min(radius, sx * 0.34, sy * 0.34, sz * 0.34)), sx, sy, sz),
      [cx, cy, cz],
      euler,
      quat,
    );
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
  const addSphere = (mat, cx, cy, cz, rx, ry = rx, rz = rx, segs = 14) => {
    const g = new THREE.SphereGeometry(1, segs, Math.max(8, Math.floor(segs * 0.75)));
    g.scale(rx, ry, rz);
    addThreeGeo(mat, g, [cx, cy, cz]);
  };
  const addHoseCurve = (mat, pts, radius = 0.014, tubularSegs = 22, minYClamp = 0.002) => {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
    const geo = new THREE.TubeGeometry(curve, tubularSegs, radius, 8, false);
    const posAttr = geo.getAttribute('position');
    if (posAttr && minYClamp !== null) {
      for (let i = 0; i < posAttr.count; i++) {
        if (posAttr.getY(i) < minYClamp) posAttr.setY(i, minYClamp);
      }
      posAttr.needsUpdate = true;
      geo.computeVertexNormals();
    }
    addThreeGeo(mat, geo);
  };

  /**
   * Extrudes a hollow rectangular/square breech ring along Z with a true circular bore hole.
   */
  const addHollowRectFrameZ = (outerMat, cx, cy, cz, w, h, rHole, len, cornerR = 0.014, segs = 28) => {
    const shape = makeRoundedRectShape(w, h, cornerR);
    const hole = new THREE.Path();
    hole.absarc(0, 0, rHole, 0, Math.PI * 2, true);
    shape.holes.push(hole);
    const bv = Math.min(0.006, (Math.min(w, h) * 0.5 - rHole) * 0.25);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: len,
      bevelEnabled: bv > 0.001,
      bevelThickness: bv,
      bevelSize: bv,
      bevelSegments: 2,
      curveSegments: segs,
    });
    scaleExtrudeUvs(geo);
    geo.translate(0, 0, -len * 0.5);
    addThreeGeo(outerMat, geo, [cx, cy, cz]);
  };

  /**
   * Builds a hollow steel tube along Z.
   * When `openBack` is true (breech-loading mortars LV1–LV5, muzzle collars, cradle rings),
   * omits the solid `backCap` so both muzzle front AND rear breech stay genuinely hollow!
   */
  const addHollowTubeZ = (outerMat, boreMat, cx, cy, cz, rOuter, rInner, len, segs = 24, opts = {}) => {
    const { openBack = false, withInnerBore = true, boreStartZ = null, boreEndZ = null } = opts;
    const shape = new THREE.Shape();
    shape.absarc(0, 0, rOuter, 0, Math.PI * 2, false);
    const hole = new THREE.Path();
    hole.absarc(0, 0, rInner, 0, Math.PI * 2, true);
    shape.holes.push(hole);
    const outerGeo = new THREE.ExtrudeGeometry(shape, {
      depth: len,
      bevelEnabled: true,
      bevelThickness: Math.min(0.005, (rOuter - rInner) * 0.18),
      bevelSize: Math.min(0.004, (rOuter - rInner) * 0.14),
      bevelSegments: 2,
      curveSegments: segs,
    });
    scaleExtrudeUvs(outerGeo);
    outerGeo.translate(0, 0, -len * 0.5);
    addThreeGeo(outerMat, outerGeo, [cx, cy, cz]);

    if (withInnerBore) {
      const z0 = boreStartZ !== null ? boreStartZ : cz - len * (openBack ? 0.495 : 0.475);
      const z1 = boreEndZ !== null ? boreEndZ : cz + len * 0.492;
      const boreLen = Math.max(0.02, z1 - z0);
      const boreMid = (z0 + z1) * 0.5;
      const innerShell = new THREE.CylinderGeometry(rInner * 0.992, rInner * 0.992, boreLen, segs, 1, true);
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
      addThreeGeo(boreMat, innerShell, [cx, cy, boreMid]);
      if (!openBack) {
        const backCap = new THREE.CylinderGeometry(rInner * 0.992, rInner * 0.992, 0.014, segs);
        backCap.rotateX(Math.PI / 2);
        addThreeGeo(boreMat, backCap, [cx, cy, z0 + 0.007]);
      }
    }
  };

  const addPerforatedJacketZ = (outerMat, rimMat, cfg) => {
    const {
      cx = 0,
      cy = 0,
      zStart,
      len,
      rOuter,
      rInner,
      rings = 3,
      holesPerRing = 8,
      holeR = 0.022,
      zPadRear = 0.026,
      zPadFront = 0.026,
      segsPerSide = 6,
    } = cfg;
    const dz = (len - zPadRear - zPadFront) / rings;
    const dTheta = (Math.PI * 2) / holesPerRing;
    const halfW = dz * 0.5;
    const halfS = rOuter * dTheta * 0.5;
    const rH = Math.min(holeR, halfS * 0.80, halfW * 0.80);
    const posW = [], normW = [], uvW = [], idxW = [], posH = [], normH = [], uvH = [], idxH = [];
    const addRingBand = (za, zb) => {
      if (zb - za <= 1e-4) return;
      const gOut = scaleCylinderUvs(new THREE.CylinderGeometry(rOuter, rOuter, zb - za, holesPerRing * 4, 1, true), rOuter, rOuter, zb - za);
      gOut.rotateX(Math.PI / 2);
      gOut.translate(cx, cy, (za + zb) * 0.5);
      addThreeGeo(outerMat, gOut);
      const gIn = new THREE.CylinderGeometry(rInner, rInner, zb - za, holesPerRing * 4, 1, true);
      gIn.rotateX(Math.PI / 2);
      gIn.scale(-1, 1, 1);
      const idx = gIn.getIndex();
      if (idx) {
        for (let i = 0; i < idx.count; i += 3) {
          const tmp = idx.getX(i + 1);
          idx.setX(i + 1, idx.getX(i + 2));
          idx.setX(i + 2, tmp);
        }
        gIn.computeVertexNormals();
      }
      gIn.translate(cx, cy, (za + zb) * 0.5);
      addThreeGeo(outerMat, gIn);
    };
    addRingBand(zStart, zStart + zPadRear);
    addRingBand(zStart + len - zPadFront, zStart + len);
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
        const thC = stagger + k * dTheta;
        const buildShellWall = (radius, normSign, rev) => {
          const baseV = posW.length / 3;
          for (let ti = 0; ti < radialTs.length; ti++) {
            const t = radialTs[ti];
            for (let m = 0; m < mPerim; m++) {
              const [se, we] = edgeSW[m];
              const l = Math.hypot(se, we) || 1;
              const s = (se / l) * rH + (se - (se / l) * rH) * t;
              const w = (we / l) * rH + (we - (we / l) * rH) * t;
              const th = thC + s / rOuter;
              const c = Math.cos(th);
              const sn = Math.sin(th);
              posW.push(cx + c * radius, cy + sn * radius, zC + w);
              normW.push(c * normSign, sn * normSign, 0);
              uvW.push(th * radius * UV_SCALE, (zC + w) * UV_SCALE);
            }
          }
          for (let ti = 0; ti < radialTs.length - 1; ti++) {
            const r0 = baseV + ti * mPerim;
            const r1 = baseV + (ti + 1) * mPerim;
            for (let m = 0; m < mPerim; m++) {
              const mn = (m + 1) % mPerim;
              if (!rev) idxW.push(r0 + m, r1 + m, r1 + mn, r0 + m, r1 + mn, r0 + mn);
              else idxW.push(r0 + m, r1 + mn, r1 + m, r0 + m, r0 + mn, r1 + mn);
            }
          }
        };
        buildShellWall(rOuter, 1, false);
        buildShellWall(rInner, -1, true);
        const hBase = posH.length / 3;
        for (let m = 0; m < mPerim; m++) {
          const [se, we] = edgeSW[m];
          const l = Math.hypot(se, we) || 1;
          const cP = se / l;
          const sP = we / l;
          const th = thC + (cP * rH) / rOuter;
          const zv = zC + sP * rH;
          const c = Math.cos(th);
          const sn = Math.sin(th);
          const nx = cP * sn;
          const ny = -cP * c;
          const nz = -sP;
          posH.push(cx + c * rOuter, cy + sn * rOuter, zv);
          normH.push(nx, ny, nz);
          uvH.push((m / mPerim) * Math.PI * 2 * rH * UV_SCALE, rOuter * UV_SCALE);
          posH.push(cx + c * rInner, cy + sn * rInner, zv);
          normH.push(nx, ny, nz);
          uvH.push((m / mPerim) * Math.PI * 2 * rH * UV_SCALE, rInner * UV_SCALE);
        }
        for (let m = 0; m < mPerim; m++) {
          const mn = (m + 1) % mPerim;
          idxH.push(hBase + m * 2, hBase + mn * 2, hBase + mn * 2 + 1, hBase + m * 2, hBase + mn * 2 + 1, hBase + m * 2 + 1);
        }
      }
    }
    const pushRaw = (matIdx, p, n, u, i) => {
      const b = getBucket(matIdx);
      const vb = b.pos.length / 3;
      for (let k = 0; k < p.length; k++) b.pos.push(p[k]);
      for (let k = 0; k < n.length; k++) b.norm.push(n[k]);
      for (let k = 0; k < u.length; k++) b.uv.push(u[k]);
      for (let k = 0; k < i.length; k++) b.idx.push(vb + i[k]);
    };
    pushRaw(outerMat, posW, normW, uvW, idxW);
    pushRaw(rimMat, posH, normH, uvH, idxH);
  };

  /**
   * Sculpted multi-station anatomical loft using parallel-transport frame propagation
   * and super-ellipse cross-sections (`p`, `flatBack`, `flatFront`, `zShift`, `twist`).
   */
  const addSculptedLoft = (mat, stations, segs = 16, opts = {}) => {
    const n = stations.length;
    if (n < 2) return;
    const pts = stations.map((s) => new THREE.Vector3(...s.pos));
    const tangents = pts.map((p, i) => {
      const t =
        i === 0
          ? pts[1].clone().sub(p)
          : i === n - 1
            ? p.clone().sub(pts[n - 2])
            : pts[i + 1].clone().sub(pts[i - 1]);
      return t.lengthSq() > 1e-10 ? t.normalize() : new THREE.Vector3(0, 1, 0);
    });

    const rights = new Array(n);
    const fwds = new Array(n);
    if (opts.refFwd) {
      const rf = new THREE.Vector3(...opts.refFwd);
      const r0 = new THREE.Vector3().crossVectors(tangents[0], rf);
      rights[0] = (r0.lengthSq() > 1e-8 ? r0 : new THREE.Vector3(1, 0, 0)).normalize();
    } else {
      const fallback = Math.abs(tangents[0].x) < 0.85 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, -1);
      const refR = opts.refRight ? new THREE.Vector3(...opts.refRight) : fallback;
      rights[0] = refR.addScaledVector(tangents[0], -refR.dot(tangents[0]));
      if (rights[0].lengthSq() < 1e-8) rights[0].set(0, 0, 1).addScaledVector(tangents[0], -tangents[0].z);
      rights[0].normalize();
    }
    const qStep = new THREE.Quaternion();
    for (let i = 1; i < n; i++) {
      qStep.setFromUnitVectors(tangents[i - 1], tangents[i]);
      const r = rights[i - 1].clone().applyQuaternion(qStep);
      r.addScaledVector(tangents[i], -r.dot(tangents[i]));
      rights[i] = (r.lengthSq() > 1e-8 ? r : rights[i - 1].clone()).normalize();
    }
    for (let i = 0; i < n; i++) {
      const tw = stations[i].twist || 0;
      if (tw !== 0) {
        rights[i].applyAxisAngle(tangents[i], tw).normalize();
      }
      fwds[i] = new THREE.Vector3().crossVectors(rights[i], tangents[i]).normalize();
    }

    const stride = segs + 1;
    const positions = [];
    const uvs = [];
    const indices = [];
    let arcLen = 0;
    const capCenters = [];
    for (let i = 0; i < n; i++) {
      if (i > 0) arcLen += pts[i].distanceTo(pts[i - 1]);
      const st = stations[i];
      const pExp = 2 / (st.p ?? 2.2);
      const perim = Math.max(0.05, Math.PI * (st.rx + st.rz));
      const cOff = st.zShift || 0;
      capCenters.push(pts[i].clone().addScaledVector(fwds[i], cOff));
      for (let j = 0; j <= segs; j++) {
        const a = (j / segs) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const u0 = Math.sign(ca) * Math.pow(Math.abs(ca), pExp);
        let v0 = Math.sign(sa) * Math.pow(Math.abs(sa), pExp);
        if (v0 < 0 && st.flatBack) v0 *= 1 - st.flatBack;
        if (v0 > 0 && st.flatFront) v0 *= 1 - st.flatFront;
        const vx = pts[i].x + rights[i].x * (u0 * st.rx) + fwds[i].x * (v0 * st.rz + cOff);
        const vy = pts[i].y + rights[i].y * (u0 * st.rx) + fwds[i].y * (v0 * st.rz + cOff);
        const vz = pts[i].z + rights[i].z * (u0 * st.rx) + fwds[i].z * (v0 * st.rz + cOff);
        positions.push(vx, vy, vz);
        uvs.push((j / segs) * perim * UV_SCALE, arcLen * UV_SCALE);
      }
    }

    for (let i = 0; i < n - 1; i++) {
      for (let j = 0; j < segs; j++) {
        const i00 = i * stride + j;
        const i01 = i00 + 1;
        const i10 = (i + 1) * stride + j;
        const i11 = i10 + 1;
        indices.push(i00, i10, i01, i10, i11, i01);
      }
    }

    if (opts.capStart !== false && stations[0].rx > 0.002) {
      const botIdx = positions.length / 3;
      const c0 = capCenters[0];
      positions.push(c0.x, c0.y, c0.z);
      uvs.push(0.5, 0);
      for (let j = 0; j < segs; j++) indices.push(botIdx, j, j + 1);
    }
    if (opts.capEnd !== false && stations[n - 1].rx > 0.002) {
      const topIdx = positions.length / 3;
      const c1 = capCenters[n - 1];
      const base = (n - 1) * stride;
      positions.push(c1.x, c1.y, c1.z);
      uvs.push(0.5, arcLen * UV_SCALE);
      for (let j = 0; j < segs; j++) indices.push(topIdx, base + j + 1, base + j);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    // Average shading normals across j = 0 / j = segs UV seam for seamless organic shading
    const normAttr = geo.getAttribute('normal');
    for (let i = 0; i < n; i++) {
      const iA = i * stride;
      const iB = iA + segs;
      const nx = normAttr.getX(iA) + normAttr.getX(iB);
      const ny = normAttr.getY(iA) + normAttr.getY(iB);
      const nz = normAttr.getZ(iA) + normAttr.getZ(iB);
      const l = Math.hypot(nx, ny, nz) || 1;
      normAttr.setXYZ(iA, nx / l, ny / l, nz / l);
      normAttr.setXYZ(iB, nx / l, ny / l, nz / l);
    }
    addThreeGeo(mat, geo);
  };

  /**
   * Contoured double-walled curved armor shell (wrap-around pauldrons, visors, knee cups, shin greaves).
   */
  const addCurvedShell = (mat, cfg) => {
    const {
      pos = [0, 0, 0],
      euler = [0, 0, 0],
      rOuter = 0.12,
      thickness = 0.014,
      thetaSpan = Math.PI * 0.6,
      height = 0.10,
      dome = 0.0,
      taperTop = 1.0,
      taperBot = 1.0,
      bevel = 0.0025,
      segsU = 12,
      segsV = 6,
      centerTheta = 0,
    } = cfg;
    const positions = [];
    const uvs = [];
    const indices = [];

    const evalPt = (su, sv, isOuter) => {
      const wScale = taperBot * (0.5 - 0.5 * sv) + taperTop * (0.5 + 0.5 * sv);
      const th = su * (thetaSpan * 0.5) * wScale + centerTheta;
      const rBow = rOuter * (1 - dome * sv * sv);
      const isBorder = Math.abs(su) > 0.999 || Math.abs(sv) > 0.999;
      const r = isOuter ? rBow - (isBorder ? bevel : 0) : Math.max(0.004, rBow - thickness + (isBorder ? bevel * 0.45 : 0));
      const yScale = isBorder && !isOuter ? 0.97 : 1.0;
      const y = sv * (height * 0.5) * yScale;
      return [r * Math.sin(th), y, r * Math.cos(th)];
    };

    const addSurfaceGrid = (isOuter) => {
      const base = positions.length / 3;
      const stride = segsU + 1;
      for (let iv = 0; iv <= segsV; iv++) {
        const sv = (iv / segsV) * 2 - 1;
        for (let iu = 0; iu <= segsU; iu++) {
          const su = (iu / segsU) * 2 - 1;
          const p = evalPt(su, sv, isOuter);
          positions.push(p[0], p[1], p[2]);
          uvs.push((iu / segsU) * rOuter * thetaSpan * UV_SCALE, (iv / segsV) * height * UV_SCALE);
        }
      }
      for (let iv = 0; iv < segsV; iv++) {
        for (let iu = 0; iu < segsU; iu++) {
          const i00 = base + iv * stride + iu;
          const i10 = i00 + 1;
          const i01 = i00 + stride;
          const i11 = i01 + 1;
          if (isOuter) indices.push(i00, i10, i01, i10, i11, i01);
          else indices.push(i00, i01, i10, i10, i01, i11);
        }
      }
    };

    const addWallStrip = (steps, sampleEdge, flip) => {
      const base = positions.length / 3;
      for (let k = 0; k <= steps; k++) {
        const [su, sv] = sampleEdge(k / steps);
        const pOut = evalPt(su, sv, true);
        const pIn = evalPt(su, sv, false);
        positions.push(pOut[0], pOut[1], pOut[2], pIn[0], pIn[1], pIn[2]);
        uvs.push((k / steps) * 0.25 * UV_SCALE, 0, (k / steps) * 0.25 * UV_SCALE, thickness * UV_SCALE);
      }
      for (let k = 0; k < steps; k++) {
        const o0 = base + k * 2;
        const i0 = o0 + 1;
        const o1 = o0 + 2;
        const i1 = o0 + 3;
        if (!flip) indices.push(o0, i0, o1, i0, i1, o1);
        else indices.push(o0, o1, i0, i0, o1, i1);
      }
    };

    addSurfaceGrid(true);
    addSurfaceGrid(false);
    addWallStrip(segsU, (t) => [t * 2 - 1, -1], false);
    addWallStrip(segsU, (t) => [t * 2 - 1, 1], true);
    addWallStrip(segsV, (t) => [-1, t * 2 - 1], true);
    addWallStrip(segsV, (t) => [1, t * 2 - 1], false);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    addThreeGeo(mat, geo, pos, euler);
  };

  const toPrimitiveList = () =>
    [...buckets.values()]
      .filter((b) => b.pos.length > 0 && b.idx.length > 0)
      .map((b) => ({
        mat: b.mat,
        pos: new Float32Array(b.pos),
        norm: new Float32Array(b.norm),
        uv: new Float32Array(b.uv),
        idx: new Uint32Array(b.idx),
      }));

  return {
    addThreeGeo,
    addBox,
    addRoundedBox,
    addSculptedExtrudeX,
    addSculptedLoft,
    addCurvedShell,
    addCylinder,
    addCylBetween,
    addSphere,
    addHoseCurve,
    addHollowRectFrameZ,
    addHollowTubeZ,
    addPerforatedJacketZ,
    toPrimitiveList,
  };
}

// ---------------------------------------------------------------------------
// 3. Shared Modular Land-Artillery Hardware + Gear + Remote Ground Station
// ---------------------------------------------------------------------------
function addSpurGear(b, cx, cy, cz, axis = 'x', rPitch = 0.11, thick = 0.032, teeth = 12, mat = MAT.MACHINED_STEEL) {
  b.addCylinder(mat, cx, cy, cz, axis, rPitch * 0.86, rPitch * 0.86, thick, 18);
  b.addCylinder(MAT.CHASSIS_IRON, cx, cy, cz, axis, rPitch * 0.36, rPitch * 0.36, thick * 1.25, 12);
  const tDepth = rPitch * 0.24;
  const tChord = (Math.PI * 2 * rPitch) / (teeth * 2.1);
  for (let i = 0; i < teeth; i++) {
    const a = (i / teeth) * Math.PI * 2;
    const rr = rPitch * 0.90;
    if (axis === 'x') {
      b.addBox(mat, cx, cy + Math.cos(a) * rr, cz + Math.sin(a) * rr, thick * 0.94, tDepth, tChord, -a, 0, 0);
    } else if (axis === 'z') {
      b.addBox(mat, cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, cz, tDepth, tChord, thick * 0.94, 0, 0, a);
    } else {
      b.addBox(mat, cx + Math.cos(a) * rr, cy, cz + Math.sin(a) * rr, tDepth, thick * 0.94, tChord, 0, -a, 0);
    }
  }
}

function addSpokedHandwheel(
  c,
  cx,
  cy,
  cz,
  radius = 0.13,
  rimMat = MAT.TRAVERSE_ORANGE,
  hubMat = MAT.CHASSIS_IRON,
  crankDir = 1,
  axis = 'x',
  tubularSegs = 24,
  radialSegs = 10,
) {
  if (axis === 'z') {
    const rim = new THREE.TorusGeometry(radius, 0.016, radialSegs, tubularSegs);
    c.addThreeGeo(rimMat, rim, [cx, cy, cz]);
    c.addCylinder(hubMat, cx, cy, cz, 'z', radius * 0.22, radius * 0.22, 0.042, 12);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      c.addCylBetween(rimMat, [cx, cy, cz], [cx - Math.sin(a) * radius, cy + Math.cos(a) * radius, cz], 0.012, 0.010, 6);
    }
    const gripR = radius * 0.92;
    c.addCylinder(MAT.CHASSIS_IRON, cx, cy + gripR, cz + crankDir * 0.036, 'z', 0.014, 0.014, 0.064, 8);
    c.addCylinder(MAT.MACHINED_STEEL, cx, cy + gripR, cz + crankDir * 0.012, 'z', 0.011, 0.011, 0.024, 8);
    return;
  }
  const rim = new THREE.TorusGeometry(radius, 0.016, radialSegs, tubularSegs);
  rim.rotateY(Math.PI / 2);
  c.addThreeGeo(rimMat, rim, [cx, cy, cz]);
  c.addCylinder(hubMat, cx, cy, cz, 'x', radius * 0.22, radius * 0.22, 0.042, 12);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    c.addCylBetween(rimMat, [cx, cy, cz], [cx, cy + Math.cos(a) * radius, cz + Math.sin(a) * radius], 0.012, 0.010, 6);
  }
  const gripR = radius * 0.92;
  c.addCylinder(MAT.CHASSIS_IRON, cx + crankDir * 0.036, cy + gripR, cz, 'x', 0.014, 0.014, 0.064, 8);
  c.addCylinder(MAT.MACHINED_STEEL, cx + crankDir * 0.012, cy + gripR, cz, 'x', 0.011, 0.011, 0.024, 8);
}

function addLandEmplacementBase(b, { plinthR = 0.66, plinthH = 0.24, reach = 1.24, legMat = MAT.CHASSIS_IRON, heavySpades = false, legCount = 4 } = {}) {
  const pts = [
    new THREE.Vector2(0.01, 0),
    new THREE.Vector2(plinthR, 0),
    new THREE.Vector2(plinthR, plinthH * 0.44),
    new THREE.Vector2(plinthR * 0.90, plinthH * 0.82),
    new THREE.Vector2(plinthR * 0.88, plinthH),
    new THREE.Vector2(plinthR * 0.74, plinthH + 0.040),
    new THREE.Vector2(0.01, plinthH + 0.040),
  ];
  b.addThreeGeo(MAT.CHASSIS_IRON, scaleLatheUvs(new THREE.LatheGeometry(pts, 12), pts));
  b.addCylinder(MAT.COMPOSITE_ARMOR, 0, plinthH + 0.058, 0, 'y', plinthR * 0.68, plinthR * 0.72, 0.036, 28);
  b.addCylinder(MAT.MACHINED_STEEL, 0, plinthH + 0.088, 0, 'y', plinthR * 0.62, plinthR * 0.64, 0.024, 28);

  const degs =
    legCount === 6
      ? [30, 90, 150, 210, 270, 330]
      : [45, 135, 225, 315];
  for (const deg of degs) {
    const ang = deg * DEG;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const px = -sa;
    const pz = ca;
    const ptR = (rx, ry, rz) => [ca * rx + px * rz, ry, sa * rx + pz * rz];
    const shX = plinthR * 0.82;
    b.addCylBetween(legMat, ptR(shX, plinthH * 0.65, 0), ptR(reach, 0.082, 0), 0.042, 0.048, 8);
    b.addCylBetween(MAT.ACCENT_PLATE, ptR(shX + 0.04, plinthH * 0.72, 0), ptR(reach - 0.05, 0.125, 0), 0.018, 0.020, 8);
    b.addCylBetween(MAT.BARREL_STEEL, ptR(plinthR * 0.80, 0.095, 0), ptR(reach * 0.66, 0.115, 0), 0.026, 0.026, 10);
    b.addCylBetween(MAT.MACHINED_STEEL, ptR(reach * 0.66, 0.115, 0), ptR(reach * 0.94, 0.084, 0), 0.016, 0.016, 10);
    b.addRoundedBox(legMat, ...ptR(reach, 0.020, 0), 0.27, 0.038, 0.23, 0.008, 2, [0, -ang, 0]);
    b.addRoundedBox(MAT.ACCENT_PLATE, ...ptR(reach, 0.044, 0), 0.16, 0.018, 0.14, 0.006, 2, [0, -ang, 0]);
    if (heavySpades) {
      b.addRoundedBox(MAT.BARREL_STEEL, ...ptR(reach + 0.15, 0.040, 0), 0.12, 0.044, 0.24, 0.008, 2, [0, -ang, -0.16]);
      b.addRoundedBox(MAT.BARREL_STEEL, ...ptR(reach + 0.19, 0.024, 0), 0.11, 0.046, 0.24, 0.006, 2, [0, -ang, 0]);
      for (const sxOff of [-0.04, 0.15]) b.addCylinder(MAT.MACHINED_STEEL, ...ptR(reach + sxOff, 0.048, 0), 'y', 0.018, 0.005, 0.09, 8);
    }
  }
  return plinthH + 0.100;
}

function addYawTurntableDeck(yaw, rDeck, hDeck = 0.052, mat = MAT.CHASSIS_IRON) {
  yaw.addCylinder(mat, 0, hDeck * 0.5, 0, 'y', rDeck * 0.99, rDeck, hDeck, 28);
  // Machined-steel stepped outer lip collar ring inspired by Prototype.glb
  const rimPts = [
    new THREE.Vector2(rDeck * 0.89, hDeck * 0.45),
    new THREE.Vector2(rDeck * 1.02, hDeck * 0.45),
    new THREE.Vector2(rDeck * 1.02, hDeck + 0.016),
    new THREE.Vector2(rDeck * 0.91, hDeck + 0.016),
    new THREE.Vector2(rDeck * 0.89, hDeck),
    new THREE.Vector2(rDeck * 0.89, hDeck * 0.45),
  ];
  yaw.addThreeGeo(MAT.MACHINED_STEEL, scaleLatheUvs(new THREE.LatheGeometry(rimPts, 28), rimPts));
  yaw.addCylinder(MAT.MACHINED_STEEL, 0, hDeck + 0.009, 0, 'y', rDeck * 0.21, rDeck * 0.23, 0.018, 20);
  // 8 radial beveled steel stiffening ribs + perimeter anchor bolts
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const ribMidR = rDeck * 0.53;
    yaw.addRoundedBox(MAT.MACHINED_STEEL, Math.cos(a) * ribMidR, hDeck + 0.010, Math.sin(a) * ribMidR, rDeck * 0.72, 0.020, 0.044, 0.005, 1, [0, -a, 0]);
  }
  for (let i = 0; i < 16; i++) {
    const a = ((i + 0.5) / 16) * Math.PI * 2;
    yaw.addCylinder(MAT.MACHINED_STEEL, Math.cos(a) * rDeck * 0.955, hDeck + 0.018, Math.sin(a) * rDeck * 0.955, 'y', 0.011, 0.011, 0.008, 6);
  }
  return hDeck + 0.020;
}

/**
 * Heavy armored artillery carriage inspired directly by `Prototype2.glb`:
 * trapezoidal trunnion cheek towers + bolted bearing caps + low front glacis bulkhead + twin box-girder
 * rear recoil trails + heavy tilted recoil spade + twin angled hydraulic stabilizers + rear strapped ammo box.
 */
function addPrototype2Carriage(yaw, cfg) {
  const {
    deckY,
    hullMat = MAT.COMPOSITE_ARMOR,
    trimMat = MAT.ACCENT_PLATE,
    cheekX,
    cheekW = 0.15,
    pitchY,
    pitchZ = 0.18,
    trailLen = 1.18,
    trailSpreadX = 0.46,
    hasCrate = true,
    hasHydraulics = true,
  } = cfg;
  const cheekInnerX = cheekX - cheekW * 0.5;
  const cheekOuterX = cheekX + cheekW * 0.5;

  // Low front armored glacis shield spanning squarely between cheek towers (clear of barrel muzzle elevation!)
  yaw.addRoundedBox(hullMat, 0, deckY + 0.17, pitchZ + 0.36, cheekInnerX * 2.02, 0.34, 0.10, 0.014, 2, [-0.26, 0, 0]);
  yaw.addRoundedBox(trimMat, 0, deckY + 0.20, pitchZ + 0.415, cheekInnerX * 1.65, 0.22, 0.024, 0.006, 1, [-0.26, 0, 0]);

  for (const s of [-1, 1]) {
    // Heavy trapezoidal trunnion cheek tower centered squarely on `pitchZ` up to `pitchY`
    yaw.addSculptedExtrudeX(
      hullMat,
      [
        [pitchZ - 0.36, deckY],
        [pitchZ + 0.38, deckY],
        [pitchZ + 0.34, deckY + 0.36],
        [pitchZ + 0.15, pitchY + 0.14],
        [pitchZ - 0.15, pitchY + 0.14],
        [pitchZ - 0.32, deckY + 0.42],
      ],
      s * cheekX,
      cheekW,
      0.016,
    );
    // Bolted outer trunnion bearing cap housing + inner wear flange
    yaw.addCylinder(MAT.MACHINED_STEEL, s * (cheekX + cheekW * 0.28), pitchY, pitchZ, 'x', Math.max(0.085, cheekW * 0.72), Math.max(0.085, cheekW * 0.72), cheekW * 0.68, 18);
    yaw.addCylinder(MAT.CHASSIS_IRON, s * (cheekOuterX + 0.028), pitchY, pitchZ, 'x', 0.045, 0.045, 0.032, 12);
    yaw.addCylinder(MAT.MACHINED_STEEL, s * (cheekInnerX - 0.008), pitchY, pitchZ, 'x', Math.max(0.09, cheekW * 0.75), Math.max(0.09, cheekW * 0.75), 0.022, 18);

    // Side armored hull sponson skirt + coiled hydraulic umbilical hose
    yaw.addRoundedBox(hullMat, s * (cheekOuterX + 0.10), deckY + 0.09, pitchZ - 0.04, 0.18, 0.16, 0.78, 0.012, 2);
    yaw.addRoundedBox(trimMat, s * (cheekOuterX + 0.12), deckY + 0.19, pitchZ - 0.04, 0.08, 0.04, 0.64, 0.008, 1);
    yaw.addHoseCurve(
      MAT.RUBBER,
      [
        [s * (cheekOuterX + 0.12), deckY + 0.22, pitchZ + 0.18],
        [s * (cheekOuterX + 0.19), deckY + 0.26, pitchZ - 0.08],
        [s * (cheekOuterX + 0.14), deckY + 0.14, pitchZ - 0.36],
        [s * trailSpreadX, deckY + 0.10, -trailLen * 0.42],
      ],
      0.018,
      16,
      deckY + 0.04,
    );

    // Heavy box-girder rear recoil trail beam (`z = -0.14 .. -trailLen`) + angled spade strut
    const trailMidZ = (-0.14 - trailLen) * 0.5;
    yaw.addRoundedBox(hullMat, s * trailSpreadX, deckY + 0.085, trailMidZ, 0.115, 0.125, trailLen - 0.14, 0.010, 2);
    yaw.addRoundedBox(trimMat, s * trailSpreadX, deckY + 0.155, trailMidZ, 0.075, 0.020, trailLen - 0.22, 0.004, 1);
    yaw.addCylBetween(MAT.CHASSIS_IRON, [s * cheekX, deckY + 0.34, pitchZ - 0.28], [s * trailSpreadX, deckY + 0.12, -trailLen + 0.08], 0.032, 0.032, 10);
    yaw.addCylBetween(MAT.MACHINED_STEEL, [s * cheekX, deckY + 0.34, pitchZ - 0.28], [s * trailSpreadX, deckY + 0.14, -trailLen * 0.55], 0.019, 0.019, 10);

    // Twin massive angled Prototype2 hydraulic stabilizing cylinders bracing trail deck up to cheek yoke
    if (hasHydraulics) {
      const hydBase = [s * (trailSpreadX * 0.72), deckY + 0.16, -trailLen * 0.64];
      const hydTop = [s * Math.max(0.14, cheekInnerX - 0.06), pitchY - 0.24, pitchZ + 0.02];
      const hydMid = [(hydBase[0] + hydTop[0]) * 0.5, (hydBase[1] + hydTop[1]) * 0.5, (hydBase[2] + hydTop[2]) * 0.5];
      yaw.addCylBetween(MAT.CHASSIS_IRON, hydBase, hydMid, 0.044, 0.044, 12);
      yaw.addCylBetween(MAT.MACHINED_STEEL, hydMid, hydTop, 0.026, 0.026, 12);
      yaw.addRoundedBox(MAT.CHASSIS_IRON, hydBase[0], deckY + 0.11, hydBase[2], 0.11, 0.10, 0.12, 0.010, 1);
    }
  }

  // Rear heavy tilted ground-anchor recoil spade blade + trail crossbar connecting left/right trail girders
  yaw.addRoundedBox(hullMat, 0, deckY + 0.085, -trailLen + 0.06, trailSpreadX * 2.08, 0.11, 0.14, 0.010, 2);
  yaw.addRoundedBox(trimMat, 0, deckY + 0.105, -trailLen - 0.03, trailSpreadX * 2.26, 0.22, 0.065, 0.010, 2, [0.38, 0, 0]);
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, deckY + 0.12, -trailLen - 0.06, trailSpreadX * 2.10, 0.08, 0.032, 0.006, 1, [0.38, 0, 0]);

  // Strapped armored ready supply/fuse crate seated cleanly on rear trail crossbar (clear of elevator corridor)
  if (hasCrate) {
    const crW = Math.min(0.46, trailSpreadX * 1.15);
    const crZ = -trailLen + 0.18;
    yaw.addRoundedBox(MAT.OLIVE_AMMO, 0, deckY + 0.21, crZ, crW, 0.14, 0.24, 0.010, 2);
    yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, deckY + 0.275, crZ, crW * 1.03, 0.025, 0.25, 0.005, 1);
    for (const sx of [-crW * 0.28, crW * 0.28]) {
      yaw.addRoundedBox(MAT.PROPELLANT_CHARGE, sx, deckY + 0.215, crZ, 0.030, 0.165, 0.262, 0.004, 1);
    }
  }
}

/**
 * Authentic self-contained 1:1 mortar shell ("mortar bomb", `rShell = rInner * 0.96`, length `rShell * 5.8`):
 *   - Stepped metallic nose fuze + dark collar + setting ring
 *   - Teardrop HE warhead body w/ machined obturation grooves & yellow NATO HE stripe (no brass bands)
 *   - Tail boom carrying 4 stacked propellant increment rings ("increments") ahead of 6 tail fins
 */
function addMortarShell(b, cx, cy, cz, rShell, axis = 'z', dir = 1, bodyMat = MAT.OLIVE_AMMO) {
  const L = rShell * 5.8;
  // Warhead & slender tail boom with 3 machined obturation seal grooves (smoothbore mortar gas check)
  const pts = [
    new THREE.Vector2(0.001, -L * 0.48),
    new THREE.Vector2(rShell * 0.28, -L * 0.48),
    new THREE.Vector2(rShell * 0.25, -L * 0.16),
    new THREE.Vector2(rShell * 0.62, -L * 0.09),
    new THREE.Vector2(rShell * 0.96, -L * 0.03),
    new THREE.Vector2(rShell * 0.98, L * 0.005),
    new THREE.Vector2(rShell * 0.91, L * 0.015),
    new THREE.Vector2(rShell * 0.98, L * 0.025),
    new THREE.Vector2(rShell * 0.91, L * 0.038),
    new THREE.Vector2(rShell * 0.98, L * 0.050),
    new THREE.Vector2(rShell * 0.91, L * 0.062),
    new THREE.Vector2(rShell * 0.98, L * 0.075),
    new THREE.Vector2(rShell * 0.94, L * 0.16),
    new THREE.Vector2(rShell * 0.78, L * 0.28),
    new THREE.Vector2(rShell * 0.50, L * 0.39),
    new THREE.Vector2(rShell * 0.32, L * 0.43),
    new THREE.Vector2(0.001, L * 0.43),
  ];
  const bodyGeo = scaleLatheUvs(new THREE.LatheGeometry(pts, 20), pts);
  // Stepped point-detonating / proximity nose fuze
  const fuzePts = [
    new THREE.Vector2(rShell * 0.32, L * 0.425),
    new THREE.Vector2(rShell * 0.30, L * 0.465),
    new THREE.Vector2(rShell * 0.22, L * 0.475),
    new THREE.Vector2(rShell * 0.16, L * 0.555),
    new THREE.Vector2(rShell * 0.08, L * 0.580),
    new THREE.Vector2(0.001, L * 0.585),
  ];
  const fuzeGeo = scaleLatheUvs(new THREE.LatheGeometry(fuzePts, 16), fuzePts);
  const orient = (g) => {
    if (axis === 'z') g.rotateX(dir > 0 ? Math.PI / 2 : -Math.PI / 2);
    else if (axis === 'x') g.rotateZ(dir > 0 ? -Math.PI / 2 : Math.PI / 2);
    else if (dir < 0) g.rotateX(Math.PI);
  };
  orient(bodyGeo);
  orient(fuzeGeo);
  b.addThreeGeo(bodyMat, bodyGeo, [cx, cy, cz]);
  b.addThreeGeo(MAT.MACHINED_STEEL, fuzeGeo, [cx, cy, cz]);

  const placeOnAxis = (frac) => {
    const d = dir * L * frac;
    return axis === 'z' ? [cx, cy, cz + d] : axis === 'y' ? [cx, cy + d, cz] : [cx + d, cy, cz];
  };

  // Dark anodized fuze adapter collar + yellow NATO HE warhead identification band + ignition primer base
  b.addCylinder(MAT.CHASSIS_IRON, ...placeOnAxis(0.43), axis, rShell * 0.34, rShell * 0.36, L * 0.025, 16);
  b.addCylinder(MAT.BRASS, ...placeOnAxis(0.472), axis, rShell * 0.25, rShell * 0.25, L * 0.012, 14);
  b.addCylinder(MAT.HE_YELLOW, ...placeOnAxis(0.24), axis, rShell * 0.85, rShell * 0.89, L * 0.036, 18);
  b.addCylinder(MAT.BRASS, ...placeOnAxis(-0.482), axis, rShell * 0.22, rShell * 0.22, L * 0.014, 14);

  // Machined metallic silver tail boom sleeve + 4 bright yellow propellant increment rings ahead of fins
  b.addCylinder(MAT.MACHINED_STEEL, ...placeOnAxis(-0.31), axis, rShell * 0.275, rShell * 0.275, L * 0.34, 16);
  for (const frac of [-0.285, -0.245, -0.205, -0.165]) {
    b.addCylinder(MAT.PROPELLANT_CHARGE, ...placeOnAxis(frac), axis, rShell * 0.56, rShell * 0.56, L * 0.024, 16);
  }

  // 6 aerodynamic tail stabilizer fins (strictly tucked inside bore diameter `2 * rShell`)
  const finLen = L * 0.16;
  const finMid = -dir * L * 0.40;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI;
    const fx = rShell * 1.84;
    const fy = Math.max(0.003, rShell * 0.075);
    if (axis === 'z') b.addBox(MAT.MACHINED_STEEL, cx, cy, cz + finMid, fx, fy, finLen, 0, 0, a);
    else if (axis === 'y') b.addBox(MAT.MACHINED_STEEL, cx, cy + finMid, cz, fx, finLen, fy, 0, a, 0);
    else b.addBox(MAT.MACHINED_STEEL, cx + finMid, cy, cz, finLen, fy, fx, a, 0, 0);
  }
}

/**
 * Authentic 155mm–240mm spin-stabilized ogive artillery projectile (`rShell = rInner * 0.96`, length `rShell * 5.6`):
 *   - Boat-tail / flat base + steel obturator collar + copper/brass rotating driving band (NO mortar tail fins)
 *   - Smooth pale-sage/olive bourrelet body + yellow NATO HE identification stripe + secant-ogive cone
 *   - Stepped brass/metallic nose fuze & lifting lug tip
 */
function addArtilleryShell(b, cx, cy, cz, rShell, axis = 'z', dir = 1, bodyMat = MAT.SHELL_SAGE) {
  const L = rShell * 5.6;
  const pts = [
    new THREE.Vector2(0.001, -L * 0.48),
    new THREE.Vector2(rShell * 0.84, -L * 0.48),
    new THREE.Vector2(rShell * 0.95, -L * 0.41),
    new THREE.Vector2(rShell * 0.98, -L * 0.35),
    new THREE.Vector2(rShell * 0.98, L * 0.08),
    new THREE.Vector2(rShell * 0.84, L * 0.22),
    new THREE.Vector2(rShell * 0.60, L * 0.34),
    new THREE.Vector2(rShell * 0.32, L * 0.44),
    new THREE.Vector2(0.001, L * 0.44),
  ];
  const bodyGeo = scaleLatheUvs(new THREE.LatheGeometry(pts, 20), pts);
  const fuzePts = [
    new THREE.Vector2(rShell * 0.32, L * 0.44),
    new THREE.Vector2(rShell * 0.30, L * 0.49),
    new THREE.Vector2(rShell * 0.18, L * 0.55),
    new THREE.Vector2(0.001, L * 0.57),
  ];
  const fuzeGeo = scaleLatheUvs(new THREE.LatheGeometry(fuzePts, 16), fuzePts);
  const orient = (g) => {
    if (axis === 'z') g.rotateX(dir > 0 ? Math.PI / 2 : -Math.PI / 2);
    else if (axis === 'x') g.rotateZ(dir > 0 ? -Math.PI / 2 : Math.PI / 2);
    else if (dir < 0) g.rotateX(Math.PI);
  };
  orient(bodyGeo);
  orient(fuzeGeo);
  b.addThreeGeo(bodyMat, bodyGeo, [cx, cy, cz]);
  b.addThreeGeo(MAT.FUZE_TITANIUM, fuzeGeo, [cx, cy, cz]);

  const placeOnAxis = (frac) => {
    const d = dir * L * frac;
    return axis === 'z' ? [cx, cy, cz + d] : axis === 'y' ? [cx, cy + d, cz] : [cx + d, cy, cz];
  };

  // Copper-orange rotating driving band near base + steel obturator collar + subtle fuze seam ring (Image 1 M795 style)
  b.addCylinder(MAT.COPPER_BAND, ...placeOnAxis(-0.37), axis, rShell * 1.02, rShell * 1.02, L * 0.048, 20);
  b.addCylinder(MAT.MACHINED_STEEL, ...placeOnAxis(-0.43), axis, rShell * 0.94, rShell * 0.89, L * 0.022, 18);
  b.addCylinder(MAT.BARREL_STEEL, ...placeOnAxis(0.08), axis, rShell * 0.988, rShell * 0.988, L * 0.012, 20);
  b.addCylinder(MAT.FUZE_TITANIUM, ...placeOnAxis(0.445), axis, rShell * 0.33, rShell * 0.33, L * 0.018, 16);
}

/**
 * Full-scale 155mm M795 HE projectile (`diameter = 0.155 m`, `length = 0.78 m`, `L/D = 5.03`):
 *   - Straight cylindrical olive body (`~55%`) + smooth ogive nose (`~35%`) + metallic fuze tip (`~10%`)
 *   - NATO yellow HE identification band near nose, copper rotating driving band near base
 */
function addM795Shell155mm(b, cx, cy, cz, axis = 'y', dir = 1, bodyMat = MAT.SHELL_SAGE, segs = 22) {
  const rShell = 0.0775; // exact 155 mm diameter
  const L = 0.78; // L/D = 5.03 (spec: 0.6..0.9 m, 4..5.5 aspect)
  const pts = [
    new THREE.Vector2(0.001, -L * 0.5),
    new THREE.Vector2(rShell * 0.86, -L * 0.5),
    new THREE.Vector2(rShell * 0.97, -L * 0.45),
    new THREE.Vector2(rShell * 0.99, -L * 0.4),
    new THREE.Vector2(rShell, -L * 0.34),
    new THREE.Vector2(rShell, L * 0.05),
    new THREE.Vector2(rShell * 0.92, L * 0.16),
    new THREE.Vector2(rShell * 0.72, L * 0.28),
    new THREE.Vector2(rShell * 0.46, L * 0.37),
    new THREE.Vector2(rShell * 0.29, L * 0.415),
    new THREE.Vector2(0.001, L * 0.415),
  ];
  const bodyGeo = scaleLatheUvs(new THREE.LatheGeometry(pts, segs), pts);
  const fuzePts = [
    new THREE.Vector2(rShell * 0.29, L * 0.415),
    new THREE.Vector2(rShell * 0.27, L * 0.445),
    new THREE.Vector2(rShell * 0.16, L * 0.485),
    new THREE.Vector2(0.001, L * 0.5),
  ];
  const fuzeGeo = scaleLatheUvs(new THREE.LatheGeometry(fuzePts, Math.max(8, Math.round(segs * 0.72))), fuzePts);
  const orient = (g) => {
    if (axis === 'z') g.rotateX(dir > 0 ? Math.PI / 2 : -Math.PI / 2);
    else if (axis === 'x') g.rotateZ(dir > 0 ? -Math.PI / 2 : Math.PI / 2);
    else if (dir < 0) g.rotateX(Math.PI);
  };
  orient(bodyGeo);
  orient(fuzeGeo);
  b.addThreeGeo(bodyMat, bodyGeo, [cx, cy, cz]);
  b.addThreeGeo(MAT.FUZE_TITANIUM, fuzeGeo, [cx, cy, cz]);

  const placeOnAxis = (frac) => {
    const d = dir * L * frac;
    return axis === 'z' ? [cx, cy, cz + d] : axis === 'y' ? [cx, cy + d, cz] : [cx + d, cy, cz];
  };

  // Copper rotating driving band near base + NATO yellow marking band near nose + fuze collar ring
  b.addCylinder(MAT.COPPER_BAND, ...placeOnAxis(-0.4), axis, rShell * 1.02, rShell * 1.02, L * 0.048, segs);
  b.addCylinder(MAT.MACHINED_STEEL, ...placeOnAxis(-0.46), axis, rShell * 0.94, rShell * 0.90, L * 0.022, segs);
  b.addCylinder(MAT.YELLOW_BAND, ...placeOnAxis(0.16), axis, rShell * 0.935, rShell * 0.935, L * 0.042, segs);
  b.addCylinder(MAT.FUZE_TITANIUM, ...placeOnAxis(0.415), axis, rShell * 0.30, rShell * 0.30, L * 0.015, Math.max(8, Math.round(segs * 0.72)));
}

/** Shared sculpted anatomical gear & body helpers reused by static crew and articulated LV0 loader. */
function createHumanSculptor(c, tier = 0) {
  const suitMat = tier >= 2 ? MAT.UNIFORM_DARK : MAT.UNIFORM_OLIVE;
  const armorMat = tier >= 4 ? MAT.COMPOSITE_ARMOR : tier >= 2 ? MAT.CHASSIS_IRON : MAT.UNIFORM_OLIVE;
  const trimMat = tier >= 4 ? MAT.ACCENT_PLATE : MAT.BARREL_STEEL;
  const vestMat = tier === 0 ? MAT.UNIFORM_OLIVE : armorMat;
  const pouchMat = tier >= 2 ? armorMat : MAT.OLIVE_AMMO;

  const rotatePtY = (lx, ly, lz, cx, cz, ry) => {
    const cR = Math.cos(ry);
    const sR = Math.sin(ry);
    return [cx + lx * cR + lz * sR, ly, cz - lx * sR + lz * cR];
  };

  const makeSapiPts = (w, h) => {
    const hw = w * 0.5;
    const hh = h * 0.5;
    return [
      [-hw * 0.56, hh],
      [hw * 0.56, hh],
      [hw, hh * 0.42],
      [hw * 0.96, -hh * 0.82],
      [hw * 0.66, -hh],
      [-hw * 0.66, -hh],
      [-hw * 0.96, -hh * 0.82],
      [-hw, hh * 0.42],
    ];
  };

  const addExtrudedPlate = (mat, pts2d, depth, bevel, pos, euler) => {
    const shp = new THREE.Shape();
    pts2d.forEach(([px, py], idx) => (idx === 0 ? shp.moveTo(px, py) : shp.lineTo(px, py)));
    shp.closePath();
    const g = new THREE.ExtrudeGeometry(shp, {
      depth,
      bevelEnabled: bevel > 0,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: 2,
      curveSegments: 8,
    });
    g.translate(0, 0, -depth * 0.5);
    scaleExtrudeUvs(g);
    c.addThreeGeo(mat, g, pos, euler);
  };

  const addMoldedBoot = (px, pz, footYaw = 0, scaleXZ = 1.0) => {
    const solePts = [
      [-0.044 * scaleXZ, -0.072 * scaleXZ],
      [0.044 * scaleXZ, -0.072 * scaleXZ],
      [0.050 * scaleXZ, -0.020 * scaleXZ],
      [0.042 * scaleXZ, 0.025 * scaleXZ],
      [0.056 * scaleXZ, 0.085 * scaleXZ],
      [0.044 * scaleXZ, 0.145 * scaleXZ],
      [0.016 * scaleXZ, 0.168 * scaleXZ],
      [-0.024 * scaleXZ, 0.166 * scaleXZ],
      [-0.052 * scaleXZ, 0.135 * scaleXZ],
      [-0.055 * scaleXZ, 0.078 * scaleXZ],
      [-0.042 * scaleXZ, 0.018 * scaleXZ],
      [-0.049 * scaleXZ, -0.024 * scaleXZ],
    ];
    const shp = new THREE.Shape();
    solePts.forEach(([sx, sz], i) => (i === 0 ? shp.moveTo(sx, sz) : shp.lineTo(sx, sz)));
    shp.closePath();
    const soleG = new THREE.ExtrudeGeometry(shp, {
      depth: 0.024,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.004,
      bevelSegments: 2,
    });
    soleG.rotateX(-Math.PI / 2);
    soleG.computeBoundingBox();
    soleG.translate(0, -soleG.boundingBox.min.y, 0);
    scaleExtrudeUvs(soleG);
    c.addThreeGeo(MAT.CHASSIS_IRON, soleG, [px, 0, pz], [0, footYaw, 0]);

    c.addSculptedLoft(
      MAT.CHASSIS_IRON,
      [
        { pos: rotatePtY(0, 0.042, 0.148 * scaleXZ, px, pz, footYaw), rx: 0.036 * scaleXZ, rz: 0.022, p: 2.3 },
        { pos: rotatePtY(0, 0.056, 0.085 * scaleXZ, px, pz, footYaw), rx: 0.052 * scaleXZ, rz: 0.036, p: 2.35 },
        { pos: rotatePtY(0, 0.072, 0.018 * scaleXZ, px, pz, footYaw), rx: 0.048 * scaleXZ, rz: 0.048, p: 2.25 },
        { pos: rotatePtY(0, 0.068, -0.042 * scaleXZ, px, pz, footYaw), rx: 0.046 * scaleXZ, rz: 0.042, p: 2.25 },
      ],
      14,
      { refRight: [Math.cos(footYaw), 0, -Math.sin(footYaw)] },
    );
    c.addSculptedLoft(
      MAT.CHASSIS_IRON,
      [
        { pos: rotatePtY(0, 0.032, -0.010, px, pz, footYaw), rx: 0.050 * scaleXZ, rz: 0.058 * scaleXZ, p: 2.2 },
        { pos: rotatePtY(0, 0.115, 0.000, px, pz, footYaw), rx: 0.053 * scaleXZ, rz: 0.060 * scaleXZ, p: 2.15 },
        { pos: rotatePtY(0, 0.195, 0.005, px, pz, footYaw), rx: 0.054 * scaleXZ, rz: 0.058 * scaleXZ, p: 2.1 },
      ],
      14,
      { refFwd: [Math.sin(footYaw), 0, Math.cos(footYaw)] },
    );
  };

  const addGlovedHand = (mat, pWrist, pPalm, pTip, width = 0.044, thumbSign) => {
    const w = new THREE.Vector3(...pWrist);
    const p = new THREE.Vector3(...pPalm);
    const t = new THREE.Vector3(...pTip);
    const fwdDir = t.clone().sub(w).normalize();
    c.addSculptedLoft(
      mat,
      [
        { pos: pWrist, rx: width * 0.72, rz: width * 0.46, p: 2.25 },
        { pos: pPalm, rx: width * 0.96, rz: width * 0.54, p: 2.35, flatFront: 0.15 },
        { pos: p.clone().lerp(t, 0.55).toArray(), rx: width * 0.88, rz: width * 0.50, p: 2.25 },
        { pos: pTip, rx: width * 0.62, rz: width * 0.34, p: 2.15 },
      ],
      12,
      { refFwd: [0, 1, 0] },
    );
    const sSign = thumbSign ?? (pWrist[0] >= 0 ? -1 : 1);
    const thBase = w.clone().lerp(p, 0.7).add(new THREE.Vector3(sSign * width * 0.75, 0.008, 0.005));
    const thTip = thBase.clone().addScaledVector(fwdDir, 0.044).add(new THREE.Vector3(sSign * 0.010, 0.012, 0));
    c.addCylBetween(mat, thBase.toArray(), thTip.toArray(), width * 0.28, width * 0.22, 8);
  };

  const drawSculptedHead = (hy, hz, pitchTilt = 0) => {
    const tiltPt = (lx, ly, lz) => {
      const cP = Math.cos(pitchTilt);
      const sP = Math.sin(pitchTilt);
      return [lx, hy + ly * cP - lz * sP, hz + ly * sP + lz * cP];
    };

    c.addSculptedLoft(
      MAT.SKIN,
      [
        { pos: tiltPt(0, -0.055, -0.006), rx: 0.060, rz: 0.064, p: 2.1 },
        { pos: tiltPt(0, -0.010, -0.002), rx: 0.055, rz: 0.059, p: 2.1 },
        { pos: tiltPt(0, 0.032, 0.004), rx: 0.056, rz: 0.062, p: 2.15 },
      ],
      14,
      { refFwd: [0, Math.sin(-pitchTilt), Math.cos(pitchTilt)] },
    );

    c.addSculptedLoft(
      MAT.SKIN,
      [
        { pos: tiltPt(0, 0.014, 0.004), rx: 0.046, rz: 0.060, p: 2.1, zShift: 0.016 },
        { pos: tiltPt(0, 0.038, 0.004), rx: 0.070, rz: 0.088, p: 2.15, zShift: 0.016 },
        { pos: tiltPt(0, 0.072, 0.002), rx: 0.086, rz: 0.100, p: 2.15, zShift: 0.012 },
        { pos: tiltPt(0, 0.108, 0.000), rx: 0.092, rz: 0.106, p: 2.1, zShift: 0.006 },
        { pos: tiltPt(0, 0.145, -0.004), rx: 0.094, rz: 0.110, p: 2.08, zShift: 0.000 },
        { pos: tiltPt(0, 0.180, -0.008), rx: 0.084, rz: 0.100, p: 2.05 },
        { pos: tiltPt(0, 0.208, -0.010), rx: 0.054, rz: 0.068, p: 2.0 },
        { pos: tiltPt(0, 0.222, -0.010), rx: 0.016, rz: 0.020, p: 2.0 },
      ],
      16,
      { refFwd: [0, 0, 1] },
    );

    if (tier >= 2) {
      c.addCurvedShell(MAT.UNIFORM_DARK, {
        pos: tiltPt(0, 0.052, 0.014),
        euler: [pitchTilt - 0.10, 0, 0],
        rOuter: 0.098,
        thickness: 0.010,
        thetaSpan: Math.PI * 0.92,
        height: 0.078,
        dome: 0.16,
        taperTop: 0.94,
        taperBot: 0.78,
        segsU: 12,
        segsV: 4,
      });
    }

    c.addSculptedLoft(
      vestMat,
      [
        { pos: tiltPt(0, 0.128, -0.010), rx: 0.108, rz: 0.128, p: 2.15, flatBack: 0.08 },
        { pos: tiltPt(0, 0.156, -0.010), rx: 0.114, rz: 0.132, p: 2.15 },
        { pos: tiltPt(0, 0.188, -0.012), rx: 0.105, rz: 0.122, p: 2.1 },
        { pos: tiltPt(0, 0.218, -0.012), rx: 0.080, rz: 0.096, p: 2.05 },
        { pos: tiltPt(0, 0.238, -0.012), rx: 0.036, rz: 0.044, p: 2.0 },
      ],
      18,
      { refFwd: [0, 0, 1] },
    );
    c.addCurvedShell(vestMat, {
      pos: tiltPt(0, 0.106, -0.014),
      euler: [pitchTilt, 0, 0],
      rOuter: 0.114,
      thickness: 0.014,
      thetaSpan: Math.PI * 1.15,
      height: 0.076,
      dome: 0.10,
      taperTop: 1.0,
      taperBot: 0.88,
      centerTheta: Math.PI,
      segsU: 12,
      segsV: 4,
    });
    c.addCurvedShell(vestMat, {
      pos: tiltPt(0, 0.146, 0.008),
      euler: [pitchTilt - 0.18, 0, 0],
      rOuter: 0.122,
      thickness: 0.012,
      thetaSpan: Math.PI * 0.68,
      height: 0.022,
      dome: 0.05,
      segsU: 10,
      segsV: 2,
    });

    if (tier >= 1) {
      c.addRoundedBox(trimMat, ...tiltPt(0, 0.168, 0.118), 0.044, 0.042, 0.018, 0.005, 1, [pitchTilt - 0.16, 0, 0]);
      for (const s of [-1, 1]) {
        c.addCylinder(trimMat, ...tiltPt(s * 0.102, 0.102, -0.006), 'x', 0.036, 0.032, 0.028, 12);
        c.addRoundedBox(MAT.CHASSIS_IRON, ...tiltPt(s * 0.110, 0.140, -0.006), 0.014, 0.022, 0.075, 0.004, 1, [pitchTilt, 0, 0]);
      }
      c.addHoseCurve(MAT.RUBBER, [tiltPt(0.106, 0.088, 0.008), tiltPt(0.095, 0.064, 0.072), tiltPt(0.032, 0.060, 0.106)], 0.005, 8, 6);
    }

    if (tier >= 2) {
      c.addCurvedShell(tier >= 4 ? MAT.CYAN_GLOW : MAT.BARREL_STEEL, {
        pos: tiltPt(0, 0.110, 0.010),
        euler: [pitchTilt, 0, 0],
        rOuter: 0.104,
        thickness: 0.010,
        thetaSpan: Math.PI * 0.72,
        height: tier >= 4 ? 0.048 : 0.040,
        dome: 0.12,
        taperTop: 0.96,
        taperBot: 0.88,
        segsU: 12,
        segsV: 4,
      });
      if (tier >= 4) {
        c.addCurvedShell(trimMat, {
          pos: tiltPt(0, 0.132, 0.011),
          euler: [pitchTilt - 0.08, 0, 0],
          rOuter: 0.108,
          thickness: 0.011,
          thetaSpan: Math.PI * 0.76,
          height: 0.014,
          segsU: 10,
          segsV: 2,
        });
      }
    }
  };

  const appendTransformed = (dst, tx, ty, tz, yawRot = 0) => {
    const cy = Math.cos(yawRot);
    const sy = Math.sin(yawRot);
    for (const pr of c.toPrimitiveList()) {
      const pos = pr.pos;
      const norm = pr.norm;
      for (let i = 0; i < pos.length; i += 3) {
        const lx = pos[i];
        const ly = pos[i + 1];
        const lz = pos[i + 2];
        pos[i] = tx + lx * cy + lz * sy;
        pos[i + 1] = ty + ly;
        pos[i + 2] = tz - lx * sy + lz * cy;
        const nx = norm[i];
        const ny = norm[i + 1];
        const nz = norm[i + 2];
        norm[i] = nx * cy + nz * sy;
        norm[i + 1] = ny;
        norm[i + 2] = -nx * sy + nz * cy;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(pr.uv, 2));
      g.setIndex(new THREE.BufferAttribute(pr.idx, 1));
      dst.addThreeGeo(pr.mat, g);
    }
  };

  return {
    suitMat,
    armorMat,
    trimMat,
    vestMat,
    pouchMat,
    makeSapiPts,
    addExtrudedPlate,
    addMoldedBoot,
    addGlovedHand,
    drawSculptedHead,
    appendTransformed,
  };
}

/**
 * Articulated LV0 combat-kneel muzzle-loader soldier split into low kneeling legs (`yaw`), `Crew_Torso` waist node,
 * 2-bone shoulder/elbow arm joints (`Crew_UpperArm_L/R` -> `Crew_Forearm_L/R`) for overhead lift & ear-covering duck,
 * and `Crew_Shell` 81mm bomb (`https://www.youtube.com/watch?v=8pRgRbc9PH0` firing drill).
 */
function addArticulatedCrewLv0(yawC, torsoC, upArmLC, foreArmLC, upArmRC, foreArmRC, shellC, cfg) {
  const { x, footY, z, yawRot, rShell } = cfg;
  const legC = createPartMeshCollector();
  const legs = createHumanSculptor(legC, 0);

  // Grounded combat-kneeling stance (`minY = 0.000` on deckY): left knee kneeling low, right boot planted forward
  legs.addMoldedBoot(0.135, 0.14, 0.10, 0.98);
  legC.addRoundedBox(MAT.CHASSIS_IRON, -0.125, 0.044, -0.23, 0.098, 0.088, 0.125, 0.020, 2);
  // Left kneeling leg: toe-down behind -> shin along deck -> knee pad -> thigh to pelvis waist (`y = 0.52`)
  legC.addSculptedLoft(
    legs.suitMat,
    [
      { pos: [-0.125, 0.068, -0.21], rx: 0.054, rz: 0.056, p: 2.15 },
      { pos: [-0.125, 0.072, -0.09], rx: 0.068, rz: 0.072, p: 2.2 },
      { pos: [-0.125, 0.080, 0.03], rx: 0.066, rz: 0.066, p: 2.2 },
      { pos: [-0.120, 0.29, -0.01], rx: 0.078, rz: 0.082, p: 2.25 },
      { pos: [-0.108, 0.49, -0.03], rx: 0.082, rz: 0.088, p: 2.2 },
    ],
    14,
    { refRight: [1, 0, 0] },
  );
  legC.addCurvedShell(legs.trimMat, {
    pos: [-0.125, 0.078, 0.052],
    rOuter: 0.070,
    thickness: 0.012,
    thetaSpan: Math.PI * 0.72,
    height: 0.084,
    dome: 0.26,
    taperTop: 0.82,
    taperBot: 0.80,
  });

  // Right forward leg: planted boot -> shin -> raised knee -> thigh to pelvis
  legC.addSculptedLoft(
    legs.suitMat,
    [
      { pos: [0.135, 0.145, 0.12], rx: 0.056, rz: 0.060, p: 2.15 },
      { pos: [0.135, 0.275, 0.15], rx: 0.070, rz: 0.075, p: 2.2 },
      { pos: [0.135, 0.39, 0.16], rx: 0.066, rz: 0.068, p: 2.2 },
      { pos: [0.122, 0.445, 0.05], rx: 0.080, rz: 0.084, p: 2.2 },
      { pos: [0.108, 0.49, -0.03], rx: 0.082, rz: 0.088, p: 2.2 },
    ],
    14,
    { refRight: [1, 0, 0] },
  );
  legC.addCurvedShell(legs.trimMat, {
    pos: [0.135, 0.392, 0.182],
    rOuter: 0.070,
    thickness: 0.012,
    thetaSpan: Math.PI * 0.74,
    height: 0.084,
    dome: 0.28,
    taperTop: 0.84,
    taperBot: 0.78,
  });

  // Kneeling pelvis & utility belt meeting `Crew_Torso` waist pivot (`y = 0.52`)
  legC.addSculptedLoft(
    legs.suitMat,
    [
      { pos: [0, 0.44, -0.02], rx: 0.140, rz: 0.094, p: 2.15 },
      { pos: [0, 0.52, -0.01], rx: 0.166, rz: 0.106, p: 2.2 },
      { pos: [0, 0.56, -0.01], rx: 0.158, rz: 0.100, p: 2.15 },
    ],
    16,
    { refRight: [1, 0, 0] },
  );
  legC.addSculptedLoft(
    MAT.CHASSIS_IRON,
    [
      { pos: [0, 0.51, -0.01], rx: 0.172, rz: 0.112, p: 2.2 },
      { pos: [0, 0.56, -0.01], rx: 0.170, rz: 0.110, p: 2.2 },
    ],
    16,
    { refRight: [1, 0, 0] },
  );
  legs.appendTransformed(yawC, x, footY, z, yawRot);

  // `Crew_Torso` waist-origin (`y = 0` at `footY + 0.52`): sculpted torso + olive chest rig + sculpted head/FAST helmet
  const torso = createHumanSculptor(torsoC, 0);
  torsoC.addSculptedLoft(
    torso.suitMat,
    [
      { pos: [0, -0.02, 0.000], rx: 0.154, rz: 0.098, p: 2.15 },
      { pos: [0, 0.07, 0.004], rx: 0.162, rz: 0.104, p: 2.18 },
      { pos: [0, 0.18, 0.008], rx: 0.188, rz: 0.120, p: 2.2, zShift: 0.008, flatBack: 0.18 },
      { pos: [0, 0.30, 0.010], rx: 0.204, rz: 0.124, p: 2.18, zShift: 0.012, flatBack: 0.20 },
      { pos: [0, 0.39, 0.004], rx: 0.176, rz: 0.104, p: 2.1 },
      { pos: [0, 0.45, 0.000], rx: 0.100, rz: 0.082, p: 2.05 },
      { pos: [0, 0.49, 0.000], rx: 0.066, rz: 0.066, p: 2.0 },
    ],
    16,
    { refRight: [1, 0, 0] },
  );
  torso.addExtrudedPlate(MAT.OLIVE_AMMO, torso.makeSapiPts(0.27, 0.24), 0.018, 0.008, [0, 0.24, 0.126], [-0.05, 0, 0]);
  for (const s of [-1, 1]) {
    torsoC.addRoundedBox(MAT.OLIVE_AMMO, s * 0.105, 0.395, 0.008, 0.056, 0.020, 0.165, 0.006, 1, [0, 0, s * -0.15]);
    torsoC.addRoundedBox(MAT.OLIVE_AMMO, s * 0.092, 0.11, 0.132, 0.082, 0.098, 0.044, 0.012, 2);
    torsoC.addSphere(torso.suitMat, s * 0.185, 0.365, 0.006, 0.056);
  }
  torso.drawSculptedHead(0.50, 0.004, 0.06);

  // 2-bone IK limbs: `Crew_UpperArm_*` (shoulder `0` -> elbow `+Z = 0.28`) + `Crew_Forearm_*` (elbow `0` -> palm `+Z = 0.26`)
  for (const [upC, foreC, s] of [
    [upArmLC, foreArmLC, -1],
    [upArmRC, foreArmRC, 1],
  ]) {
    const hu = createHumanSculptor(upC, 0);
    upC.addSculptedLoft(
      hu.suitMat,
      [
        { pos: [0, 0, 0.00], rx: 0.053, rz: 0.055, p: 2.05 },
        { pos: [0, 0, 0.07], rx: 0.057, rz: 0.059, p: 2.10 },
        { pos: [0, 0, 0.18], rx: 0.051, rz: 0.053, p: 2.12 },
        { pos: [0, 0, 0.28], rx: 0.046, rz: 0.048, p: 2.15 },
      ],
      14,
      { refFwd: [0, 1, 0] },
    );
    upC.addSphere(hu.suitMat, 0, 0, 0.28, 0.046);

    const hf = createHumanSculptor(foreC, 0);
    foreC.addSculptedLoft(
      hf.suitMat,
      [
        { pos: [0, 0, 0.00], rx: 0.045, rz: 0.047, p: 2.12 },
        { pos: [0, 0, 0.09], rx: 0.046, rz: 0.048, p: 2.15 },
        { pos: [0, 0, 0.19], rx: 0.036, rz: 0.040, p: 2.20 },
      ],
      14,
      { refFwd: [0, 1, 0] },
    );
    hf.addGlovedHand(MAT.CHASSIS_IRON, [0, 0, 0.19], [0, 0, 0.232], [0, 0, 0.272], 0.039, -s);
  }

  addMortarShell(shellC, 0, 0, 0, rShell, 'y', 1);
}

/**
 * Semi-realistic organic tactical humanoid crew matched to enemy height (`1.70 m` standing):
 * multi-station anatomical lofting, Ripstop fabric normal weave, FAST tactical helmet, and curved armor.
 */
function addTacticalOperator(b, x, footY, z, yawRot, pose = 'stand_console', tier = 0) {
  const c = createPartMeshCollector();
  const h = createHumanSculptor(c, tier);
  const { suitMat, armorMat, trimMat, vestMat, pouchMat, makeSapiPts, addExtrudedPlate, addMoldedBoot, addGlovedHand, drawSculptedHead } = h;

  if (pose === 'kneel_load') {
    addMoldedBoot(0.132, 0.125, -0.10, 0.98);
    c.addRoundedBox(MAT.CHASSIS_IRON, -0.125, 0.048, -0.24, 0.105, 0.096, 0.135, 0.022, 2);
    c.addSculptedLoft(
      suitMat,
      [
        { pos: [-0.125, 0.068, -0.22], rx: 0.054, rz: 0.056, p: 2.15 },
        { pos: [-0.125, 0.072, -0.10], rx: 0.070, rz: 0.074, p: 2.2 },
        { pos: [-0.125, 0.078, 0.02], rx: 0.066, rz: 0.066, p: 2.2 },
        { pos: [-0.122, 0.25, -0.02], rx: 0.078, rz: 0.082, p: 2.25 },
        { pos: [-0.110, 0.44, -0.06], rx: 0.084, rz: 0.088, p: 2.2 },
      ],
      14,
      { refRight: [1, 0, 0] },
    );
    c.addCurvedShell(trimMat, {
      pos: [-0.125, 0.078, 0.045],
      rOuter: 0.070,
      thickness: 0.012,
      thetaSpan: Math.PI * 0.72,
      height: 0.085,
      dome: 0.26,
      taperTop: 0.82,
      taperBot: 0.80,
    });
    c.addSculptedLoft(
      suitMat,
      [
        { pos: [0.132, 0.145, 0.115], rx: 0.056, rz: 0.060, p: 2.15 },
        { pos: [0.132, 0.27, 0.145], rx: 0.072, rz: 0.076, p: 2.2 },
        { pos: [0.132, 0.375, 0.165], rx: 0.066, rz: 0.068, p: 2.2 },
        { pos: [0.122, 0.415, 0.05], rx: 0.080, rz: 0.084, p: 2.2 },
        { pos: [0.108, 0.445, -0.05], rx: 0.084, rz: 0.088, p: 2.2 },
      ],
      14,
      { refRight: [1, 0, 0] },
    );
    c.addCurvedShell(trimMat, {
      pos: [0.132, 0.378, 0.185],
      rOuter: 0.070,
      thickness: 0.012,
      thetaSpan: Math.PI * 0.74,
      height: 0.084,
      dome: 0.28,
      taperTop: 0.84,
      taperBot: 0.78,
    });
    c.addSculptedLoft(
      suitMat,
      [
        { pos: [0, 0.41, -0.068], rx: 0.138, rz: 0.094, p: 2.15 },
        { pos: [0, 0.50, -0.058], rx: 0.166, rz: 0.106, p: 2.2 },
        { pos: [0, 0.60, -0.042], rx: 0.160, rz: 0.102, p: 2.15 },
        { pos: [0, 0.72, -0.022], rx: 0.188, rz: 0.120, p: 2.2, flatBack: 0.18 },
        { pos: [0, 0.83, -0.002], rx: 0.204, rz: 0.124, p: 2.18, flatBack: 0.20 },
        { pos: [0, 0.90, 0.012], rx: 0.172, rz: 0.102, p: 2.1 },
        { pos: [0, 0.945, 0.022], rx: 0.095, rz: 0.080, p: 2.05 },
        { pos: [0, 0.97, 0.028], rx: 0.064, rz: 0.064, p: 2.0 },
      ],
      16,
      { refRight: [1, 0, 0] },
    );
    c.addSculptedLoft(
      MAT.CHASSIS_IRON,
      [
        { pos: [0, 0.525, -0.054], rx: 0.174, rz: 0.114, p: 2.2 },
        { pos: [0, 0.575, -0.046], rx: 0.172, rz: 0.112, p: 2.2 },
      ],
      16,
      { refRight: [1, 0, 0] },
    );
    addExtrudedPlate(MAT.OLIVE_AMMO, makeSapiPts(0.26, 0.22), 0.016, 0.008, [0, 0.77, 0.102], [0.16, 0, 0]);
    for (const px of [-0.095, 0.095]) {
      c.addRoundedBox(MAT.OLIVE_AMMO, px, 0.615, 0.112, 0.084, 0.102, 0.048, 0.014, 2, [0.16, 0, 0]);
    }
    drawSculptedHead(0.96, 0.036, 0.14);
    for (const s of [-1, 1]) {
      const palmY = s > 0 ? 0.79 : 0.71;
      const elbowY = s > 0 ? 0.74 : 0.69;
      c.addSculptedLoft(
        suitMat,
        [
          { pos: [s * 0.145, 0.865, 0.005], rx: 0.044, rz: 0.048, p: 2.05 },
          { pos: [s * 0.200, 0.852, 0.018], rx: 0.056, rz: 0.060, p: 2.08 },
          { pos: [s * 0.218, 0.822, 0.055], rx: 0.054, rz: 0.058, p: 2.1 },
          { pos: [s * 0.214, 0.775, 0.120], rx: 0.051, rz: 0.054, p: 2.1 },
          { pos: [s * 0.195, elbowY, 0.195], rx: 0.048, rz: 0.050, p: 2.15 },
          { pos: [s * 0.135, (elbowY + palmY) * 0.5, 0.270], rx: 0.046, rz: 0.048, p: 2.15 },
          { pos: [s * 0.082, palmY, 0.330], rx: 0.035, rz: 0.040, p: 2.2 },
        ],
        14,
        { refFwd: [0, 0, 1] },
      );
      addGlovedHand(MAT.CHASSIS_IRON, [s * 0.080, palmY, 0.332], [s * 0.064, palmY, 0.362], [s * 0.048, palmY, 0.392], 0.038);
    }
  } else {
    // 1.70 m Standing Semi-Realistic Tactical Crewman (enemy scale + Ripstop fabric + contoured ballistic gear)
    for (const s of [-1, 1]) {
      addMoldedBoot(s * 0.120, 0.028, s * 0.07, 1.02);
      c.addSculptedLoft(
        suitMat,
        [
          { pos: [s * 0.120, 0.165, 0.024], rx: 0.056, rz: 0.060, p: 2.15 },
          { pos: [s * 0.124, 0.265, 0.008], rx: 0.068, rz: 0.074, p: 2.2, zShift: -0.010 },
          { pos: [s * 0.124, 0.365, 0.008], rx: 0.074, rz: 0.080, p: 2.2, zShift: -0.014 },
          { pos: [s * 0.120, 0.455, 0.024], rx: 0.066, rz: 0.068, p: 2.15, zShift: 0.004 },
          { pos: [s * 0.118, 0.565, 0.016], rx: 0.078, rz: 0.082, p: 2.2, zShift: 0.006 },
          { pos: [s * 0.114, 0.685, 0.008], rx: 0.086, rz: 0.090, p: 2.2, zShift: 0.006 },
          { pos: [s * 0.106, 0.805, 0.000], rx: 0.080, rz: 0.086, p: 2.15 },
        ],
        16,
        { refRight: [1, 0, 0] },
      );

      c.addCurvedShell(trimMat, {
        pos: [s * 0.120, 0.460, 0.030],
        rOuter: 0.074,
        thickness: 0.012,
        thetaSpan: Math.PI * 0.72,
        height: 0.092,
        dome: 0.26,
        taperTop: 0.84,
        taperBot: 0.78,
        segsU: 10,
        segsV: 4,
      });
      if (tier >= 2) {
        c.addCurvedShell(armorMat, {
          pos: [s * 0.124, 0.290, 0.006],
          rOuter: 0.084,
          thickness: 0.015,
          thetaSpan: Math.PI * 0.80,
          height: 0.235,
          dome: 0.08,
          taperTop: 0.96,
          taperBot: 0.74,
          segsU: 10,
          segsV: 5,
        });
        c.addCurvedShell(armorMat, {
          pos: [s * 0.118, 0.690, 0.008],
          euler: [0, 0, s * -0.05],
          rOuter: 0.095,
          thickness: 0.015,
          thetaSpan: Math.PI * 0.56,
          height: 0.165,
          dome: 0.14,
          taperTop: 0.90,
          taperBot: 0.82,
          centerTheta: s * (Math.PI * 0.5),
          segsU: 8,
          segsV: 4,
        });
      }
    }

    c.addSculptedLoft(
      suitMat,
      [
        { pos: [0, 0.765, 0.000], rx: 0.142, rz: 0.092, p: 2.15 },
        { pos: [0, 0.845, 0.002], rx: 0.172, rz: 0.108, p: 2.25 },
        { pos: [0, 0.935, 0.004], rx: 0.162, rz: 0.102, p: 2.15 },
        { pos: [0, 1.030, 0.008], rx: 0.176, rz: 0.112, p: 2.20 },
        { pos: [0, 1.135, 0.012], rx: 0.198, rz: 0.124, p: 2.22, zShift: 0.010, flatBack: 0.18 },
        { pos: [0, 1.240, 0.014], rx: 0.214, rz: 0.130, p: 2.20, zShift: 0.016, flatBack: 0.22 },
        { pos: [0, 1.310, 0.006], rx: 0.188, rz: 0.108, p: 2.10, zShift: 0.008 },
        { pos: [0, 1.360, -0.002], rx: 0.108, rz: 0.086, p: 2.05 },
        { pos: [0, 1.392, -0.004], rx: 0.068, rz: 0.068, p: 2.0 },
      ],
      18,
      { refRight: [1, 0, 0] },
    );

    c.addSculptedLoft(
      MAT.CHASSIS_IRON,
      [
        { pos: [0, 0.885, 0.002], rx: 0.176, rz: 0.112, p: 2.25 },
        { pos: [0, 0.940, 0.004], rx: 0.174, rz: 0.110, p: 2.25 },
      ],
      18,
      { refRight: [1, 0, 0] },
    );
    c.addRoundedBox(MAT.BARREL_STEEL, 0, 0.912, 0.116, 0.065, 0.048, 0.018, 0.006, 1);
    if (tier >= 3) {
      addExtrudedPlate(armorMat, makeSapiPts(0.18, 0.145), 0.022, 0.007, [0, 0.815, 0.112], [0.06, 0, 0]);
    }

    addExtrudedPlate(vestMat, makeSapiPts(0.31, 0.33), 0.024, 0.009, [0, 1.165, 0.132], [-0.07, 0, 0]);
    addExtrudedPlate(vestMat, makeSapiPts(0.29, 0.32), 0.022, 0.009, [0, 1.175, -0.108], [0.05, 0, 0]);
    for (const s of [-1, 1]) {
      c.addRoundedBox(vestMat, s * 0.112, 1.326, 0.008, 0.064, 0.022, 0.195, 0.007, 1, [0, 0, s * -0.16]);
      c.addCurvedShell(vestMat, {
        pos: [s * 0.105, 1.075, 0.006],
        rOuter: 0.132,
        thickness: 0.016,
        thetaSpan: Math.PI * 0.62,
        height: 0.145,
        centerTheta: s * (Math.PI * 0.5),
        segsU: 8,
        segsV: 3,
      });
    }
    if (tier >= 1) {
      for (const py of [1.21, 1.265]) c.addRoundedBox(trimMat, 0, py, 0.148, 0.25, 0.020, 0.016, 0.004, 1);
      for (const px of [-0.095, 0, 0.095]) {
        c.addRoundedBox(pouchMat, px, 1.045, 0.154, 0.076, 0.112, 0.044, 0.010, 2, [-0.04, 0, 0]);
      }
    }
    if (tier >= 2) {
      c.addRoundedBox(trimMat, 0, 1.17, -0.155, 0.24, 0.27, 0.072, 0.018, 2);
      c.addCylinder(MAT.CHASSIS_IRON, 0.095, 1.42, -0.162, 'y', 0.005, 0.003, 0.32, 8);
    }

    drawSculptedHead(1.40, 0.002);

    for (const s of [-1, 1]) {
      c.addSculptedLoft(
        suitMat,
        [
          { pos: [s * 0.148, 1.265, 0.004], rx: 0.045, rz: 0.048, p: 2.05 },
          { pos: [s * 0.206, 1.248, 0.008], rx: 0.058, rz: 0.062, p: 2.08 },
          { pos: [s * 0.234, 1.208, 0.024], rx: 0.058, rz: 0.062, p: 2.1 },
          { pos: [s * 0.240, 1.152, 0.065], rx: 0.053, rz: 0.058, p: 2.1 },
          { pos: [s * 0.228, 1.095, 0.135], rx: 0.049, rz: 0.053, p: 2.15 },
          { pos: [s * 0.192, 1.112, 0.220], rx: 0.048, rz: 0.052, p: 2.15 },
          { pos: [s * 0.148, 1.132, 0.305], rx: 0.036, rz: 0.042, p: 2.2 },
        ],
        14,
        { refFwd: [0, 0, 1] },
      );
      addGlovedHand(MAT.CHASSIS_IRON, [s * 0.146, 1.134, 0.305], [s * 0.135, 1.142, 0.338], [s * 0.122, 1.148, 0.370], 0.040);

      if (tier >= 3) {
        c.addCurvedShell(armorMat, {
          pos: [s * 0.222, 1.245, 0.012],
          euler: [0.05, 0, s * -0.28],
          rOuter: 0.088,
          thickness: 0.016,
          thetaSpan: Math.PI * 0.72,
          height: 0.135,
          dome: 0.22,
          taperTop: 0.78,
          taperBot: 0.96,
          centerTheta: s * (Math.PI * 0.5),
          segsU: 10,
          segsV: 5,
        });
        c.addCurvedShell(trimMat, {
          pos: [s * 0.186, 1.120, 0.215],
          euler: [1.38, 0, s * 0.38],
          rOuter: 0.060,
          thickness: 0.012,
          thetaSpan: Math.PI * 0.78,
          height: 0.155,
          dome: 0.06,
          taperTop: 0.90,
          taperBot: 0.76,
          centerTheta: 0,
          segsU: 8,
          segsV: 4,
        });
      }
      if (tier >= 5) {
        c.addCurvedShell(trimMat, {
          pos: [s * 0.236, 1.280, 0.010],
          euler: [0.05, 0, s * -0.34],
          rOuter: 0.096,
          thickness: 0.014,
          thetaSpan: Math.PI * 0.62,
          height: 0.078,
          dome: 0.24,
          taperTop: 0.74,
          taperBot: 0.96,
          centerTheta: s * (Math.PI * 0.5),
          segsU: 10,
          segsV: 4,
        });
      }
    }
  }

  h.appendTransformed(b, x, footY, z, yawRot);
}

/**
 * Ground-mounted safe remote fire-control station (`Base_Static`, outside 360° `Turret_Yaw` swing).
 * Sized to match the 1.70 m enemy-style tactical operator (`console height ~1.12 m`) with `'YXZ'` tilt.
 */
function addRemoteFireStation(base, cx, cz, faceYaw, tier, plinthEdgeX, plinthEdgeZ) {
  const cy = Math.cos(faceYaw);
  const sy = Math.sin(faceYaw);
  const put = (dx, dy, dz) => [cx + dx * cy + dz * sy, dy, cz - dx * sy + dz * cy];
  const yxzQuat = (rx, ry, rz = 0) => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
    return [q.x, q.y, q.z, q.w];
  };

  const padMat = tier >= 4 ? MAT.COMPOSITE_ARMOR : MAT.CHASSIS_IRON;
  base.addRoundedBox(padMat, cx, 0.020, cz, 0.72, 0.040, 0.86, 0.012, 2, [0, 0, 0], yxzQuat(0, faceYaw));

  const consPos = put(0, 0, 0.25);
  const consX = consPos[0];
  const consZ = consPos[2];
  if (tier <= 2) {
    base.addCylinder(MAT.BARREL_STEEL, consX, 0.56, consZ, 'y', 0.038, 0.052, 1.04, 12);
    base.addRoundedBox(
      tier === 1 ? MAT.OLIVE_AMMO : MAT.ACCENT_PLATE,
      consX,
      1.11,
      consZ,
      0.28,
      0.12,
      0.22,
      0.012,
      2,
      [0, 0, 0],
      yxzQuat(-0.42, faceYaw),
    );
    base.addCylinder(MAT.AMBER_GLOW, ...put(0.055, 1.165, 0.26), 'y', 0.028, 0.028, 0.026, 12);
    base.addCylinder(MAT.MACHINED_STEEL, ...put(-0.055, 1.165, 0.26), 'y', 0.024, 0.024, 0.026, 12);
  } else {
    base.addRoundedBox(MAT.CHASSIS_IRON, consX, 0.56, consZ, 0.36, 1.04, 0.25, 0.016, 2, [0, 0, 0], yxzQuat(0, faceYaw));
    base.addRoundedBox(
      tier >= 4 ? MAT.COMPOSITE_ARMOR : MAT.BARREL_STEEL,
      ...put(0, 1.12, 0.25),
      0.46,
      0.26,
      0.28,
      0.016,
      2,
      [0, 0, 0],
      yxzQuat(-0.45, faceYaw),
    );
    base.addRoundedBox(MAT.CYAN_GLOW, ...put(0, 1.16, 0.15), 0.32, 0.15, 0.024, 0.004, 1, [0, 0, 0], yxzQuat(-0.45, faceYaw));
    base.addCylinder(MAT.AMBER_GLOW, ...put(0.12, 1.08, 0.13), 'y', 0.024, 0.024, 0.028, 12);
    base.addCylinder(MAT.BARREL_STEEL, ...put(-0.19, 1.38, 0.29), 'y', 0.010, 0.018, 0.58, 8);
    if (tier >= 4) {
      base.addRoundedBox(MAT.COMPOSITE_ARMOR, ...put(0, 0.74, 0.42), 0.70, 1.34, 0.052, 0.012, 2, [0, 0, 0], yxzQuat(-0.12, faceYaw));
      if (tier >= 5) {
        base.addRoundedBox(MAT.ACCENT_PLATE, ...put(0, 0.74, 0.448), 0.56, 1.06, 0.024, 0.008, 1, [0, 0, 0], yxzQuat(-0.12, faceYaw));
      }
    }
  }

  const cMidX = (consX + plinthEdgeX) * 0.5;
  const cMidZ = (consZ + plinthEdgeZ) * 0.5;
  base.addHoseCurve(
    MAT.RUBBER,
    [
      [consX, 0.10, consZ],
      [consX, 0.036, consZ],
      [cMidX, 0.030, cMidZ - 0.05],
      [plinthEdgeX, 0.046, plinthEdgeZ],
    ],
    tier >= 4 ? 0.022 : 0.016,
    22,
    0.002,
  );

  const opPos = put(0, 0, -0.14);
  return { opX: opPos[0], opY: 0.040, opZ: opPos[2], opYaw: faceYaw };
}

/**
 * Heavy solid breech-loading mortar assembly (`L/14 - L/20`, Prototype2.glb inspired):
 *   - Full-width solid trunnion axle (`z = 0`) + flush coaxial inner-cheek elevation gears (ZERO floating parts!)
 *   - Continuous solid boxed cradle beams spanning uninterrupted from rear elevator frame (`z = trayMidZ`) across trunnion (`z = 0`) up to front cradle collar + arched upper breech bridge
 *   - Monolithic contiguous sliding-wedge `Breech_Block*` + front obturator seal plug (`0.000 m` gap!)
 *   - Heavy boxed vertical `Loading_Elevator*` U-trough inside open inter-cheek corridor + rear rammer housing
 */
function addBreechMortarAssembly(pitch, recoil, breechC, elevatorC, rammerC, pistonC, shellC, cfg) {
  const {
    bx = 0,
    by = 0,
    zStart = 0.28,
    maxRecoil = 0.24,
    rInner,
    rOuter,
    len,
    cradleMat = MAT.COMPOSITE_ARMOR,
    coolingStyle = 'rings',
    cheekInnerX = 0.24,
    cheekOuterX = 0.36,
    isTwin = false,
  } = cfg;

  const zBreechRear = zStart - 0.14;
  const zHousingRear = zBreechRear - 0.088;
  const zBreechMid = (zBreechRear + zStart + 0.04) * 0.5;
  const zMid = zStart + len * 0.5;
  const cradleStartZ = zStart + 0.04;
  const cradleLen = Math.min(len * 0.44, 0.94);
  const cradleEndZ = cradleStartZ + cradleLen;

  const rShell = rInner * 0.96;
  const shellLen = rShell * 5.8;
  const trayStartZ = zHousingRear - maxRecoil - 0.036;
  const trayEndZ = trayStartZ - shellLen - 0.055;
  const trayMidZ = (trayStartZ + trayEndZ) * 0.5;
  const trayLen = trayStartZ - trayEndZ;
  const liftDropY = -(rShell * 2.15);

  const beamX = rOuter * 1.34;
  const beamW = Math.max(0.050, rOuter * 0.38);
  const beamH = Math.max(0.115, rOuter * 1.42);
  const trunnionR = Math.max(0.054, rOuter * 0.44);

  // Full-width solid steel trunnion axle (`z = 0, y = 0`) seated straight into both cheek towers
  if (!isTwin || bx > 0) {
    pitch.addCylinder(MAT.MACHINED_STEEL, 0, by, 0, 'x', trunnionR, trunnionR, cheekOuterX * 2, 20);
  }

  // Continuous solid boxed cradle beams spanning uninterrupted from `trayMidZ - 0.06` across trunnion `z = 0` up to `cradleEndZ`
  const fullBeamStartZ = Math.min(-0.18, trayMidZ - 0.06);
  const fullBeamLen = cradleEndZ - fullBeamStartZ;
  const fullBeamMidZ = (fullBeamStartZ + cradleEndZ) * 0.5;
  for (const s of [-1, 1]) {
    pitch.addRoundedBox(cradleMat, bx + s * beamX, by - rOuter * 0.24, fullBeamMidZ, beamW, beamH, fullBeamLen, 0.010, 2);
    pitch.addRoundedBox(MAT.ACCENT_PLATE, bx + s * (beamX + beamW * 0.48), by - rOuter * 0.22, cradleStartZ + cradleLen * 0.48, beamW * 0.28, beamH * 0.78, cradleLen * 0.92, 0.006, 1);
    // Heavy circular trunnion hub boss at `z = 0` locking cradle beam squarely onto trunnion axle
    pitch.addCylinder(MAT.MACHINED_STEEL, bx + s * beamX, by, 0, 'x', trunnionR * 1.38, trunnionR * 1.38, beamW * 1.36, 18);

    // Flush inner-cheek elevation sector gear mounted coaxially on the trunnion axle (`z = 0`)
    if (!isTwin || s === (bx > 0 ? 1 : -1)) {
      const gx = s * (cheekInnerX - 0.022);
      addSpurGear(pitch, gx, by, 0, 'x', Math.max(0.11, rOuter * 0.95), 0.038, 14, MAT.MACHINED_STEEL);
      pitch.addCylinder(MAT.CHASSIS_IRON, s * ((bx + s * beamX + gx) * 0.5), by, 0, 'x', trunnionR * 1.12, trunnionR * 1.12, Math.abs(gx - (bx + s * beamX)) + 0.02, 16);
    }

    // Twin cradle-mounted hydraulic recoil cylinders + chrome recoil rods bolted directly to breech ring
    const recX = bx + s * (rOuter * 1.48);
    const recY = by - rOuter * 0.50;
    pitch.addCylinder(MAT.CHASSIS_IRON, recX, recY, cradleStartZ + cradleLen * 0.52, 'z', rOuter * 0.28, rOuter * 0.28, cradleLen * 0.76, 14);
    recoil.addCylinder(MAT.MACHINED_STEEL, s * (rOuter * 1.48), -rOuter * 0.50, zStart + cradleLen * 0.26, 'z', rOuter * 0.16, rOuter * 0.16, cradleLen * 0.64, 12);
    recoil.addRoundedBox(MAT.CHASSIS_IRON, s * (rOuter * 1.32), -rOuter * 0.30, zStart - 0.02, rOuter * 0.44, rOuter * 0.48, 0.095, 0.008, 1);
  }

  // Heavy lower cradle belly plate + arched Prototype2 top breech bridge/saddle tying left/right cradle beams solid
  pitch.addRoundedBox(cradleMat, bx, by - rOuter * 1.14, (Math.max(-0.08, zBreechRear) + cradleEndZ) * 0.5, beamX * 2 + beamW, rOuter * 0.46, cradleEndZ - Math.max(-0.08, zBreechRear), 0.012, 2);
  pitch.addHollowTubeZ(cradleMat, MAT.BORE, bx, by, zStart + 0.14, rOuter * 1.54, rOuter * 1.04, 0.22, 22, { openBack: true, withInnerBore: false });
  pitch.addRoundedBox(MAT.ACCENT_PLATE, bx, by + rOuter * 1.38, zStart + 0.14, beamX * 2 + beamW, 0.042, 0.20, 0.008, 2);
  pitch.addHollowTubeZ(MAT.MACHINED_STEEL, MAT.BORE, bx, by, cradleEndZ - 0.04, rOuter * 1.24, rOuter * 1.04, 0.08, 22, { openBack: true, withInnerBore: false });

  // Long hollow barrel + Prototype flared bright-steel hollow blast muzzle collar
  recoil.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0, 0, zMid, rOuter, rInner, len, 28, {
    openBack: true,
    withInnerBore: true,
    boreStartZ: zBreechRear + 0.003,
    boreEndZ: zStart + len - 0.002,
  });
  const collarLen = Math.min(0.19, len * 0.09);
  recoil.addHollowTubeZ(MAT.MACHINED_STEEL, MAT.BORE, 0, 0, zStart + len - collarLen * 0.52, rOuter * 1.26, rInner, collarLen, 24, { openBack: true, withInnerBore: false });
  recoil.addHollowTubeZ(MAT.CHASSIS_IRON, MAT.BORE, 0, 0, zStart + len - collarLen - 0.015, rOuter * 1.21, rOuter * 1.01, 0.030, 24, { openBack: true, withInnerBore: false });

  // Cooling fins / perforated jacket strictly forward of peak recoil travel
  const jacketStartZ = cradleEndZ + maxRecoil + 0.025;
  const jacketAvail = zStart + len - collarLen - 0.06 - jacketStartZ;
  if (jacketAvail > 0.24) {
    if (coolingStyle === 'perforated') {
      recoil.addPerforatedJacketZ(MAT.COMPOSITE_ARMOR, MAT.ACCENT_PLATE, {
        cx: 0,
        cy: 0,
        zStart: jacketStartZ,
        len: Math.min(jacketAvail * 0.85, len * 0.34),
        rOuter: rOuter * 1.24,
        rInner: rOuter * 1.05,
        rings: 4,
        holesPerRing: 8,
        holeR: rOuter * 0.22,
      });
    } else {
      const finSpan = Math.min(jacketAvail * 0.82, len * 0.28);
      const finCount = Math.max(5, Math.round(finSpan * 8));
      for (let i = 0; i < finCount; i++) {
        recoil.addCylinder(MAT.MACHINED_STEEL, 0, 0, jacketStartZ + (i / Math.max(1, finCount - 1)) * finSpan, 'z', rOuter * 1.15, rOuter * 1.15, 0.020, 22);
      }
    }
  }

  // Monolithic contiguous breech ring + rear mortise wedge housing + extended lower guide tracks
  const bw = Math.max(rOuter * 2.48, rInner * 3.18);
  const bh = bw * 0.98;
  recoil.addHollowRectFrameZ(MAT.CHASSIS_IRON, 0, 0, zBreechMid, bw, bh, rInner * 1.005, 0.18, 0.018, 28);
  recoil.addHollowTubeZ(MAT.MACHINED_STEEL, MAT.BORE, 0, 0, zBreechRear + 0.008, rInner * 1.22, rInner * 1.005, 0.024, 24, { openBack: true, withInnerBore: false });

  const blockW = rInner * 2.28;
  const blockH = rInner * 2.24;
  const cheekW = Math.max(0.024, (bw - blockW) * 0.5);
  const mortiseCenterZ = (zHousingRear + zBreechRear) * 0.5 + 0.004;
  const mortiseDepth = zBreechRear + 0.008 - zHousingRear;
  const breechBlockZ = zBreechRear - 0.036;
  const capH = Math.max(0.020, bh * 0.5 - blockH * 0.5);

  for (const s of [-1, 1]) {
    recoil.addRoundedBox(MAT.CHASSIS_IRON, s * (blockW * 0.5 + cheekW * 0.5), 0, mortiseCenterZ, cheekW, bh, mortiseDepth, 0.006, 1);
    recoil.addRoundedBox(MAT.CHASSIS_IRON, s * (blockW * 0.5 + cheekW * 0.46), -bh * 0.5 - rInner * 1.12, breechBlockZ, cheekW * 0.88, rInner * 2.24, 0.080, 0.005, 1);
  }
  recoil.addRoundedBox(MAT.CHASSIS_IRON, 0, blockH * 0.5 + capH * 0.5, mortiseCenterZ, bw, capH, mortiseDepth, 0.006, 1);
  recoil.addRoundedBox(MAT.CHASSIS_IRON, 0, -bh * 0.5 - rInner * 2.26, breechBlockZ, bw * 0.92, 0.022, 0.072, 0.004, 1);
  recoil.addRoundedBox(MAT.ACCENT_PLATE, 0, bh * 0.5 + 0.014, (zHousingRear + zStart + 0.02) * 0.5, bw * 0.86, 0.028, zStart + 0.02 - zHousingRear, 0.006, 1);

  // Flush vertical sliding-wedge Breech_Block (`front face = zBreechRear`, +0.022 m obturator plug, 0.000 m gap!)
  breechC.addRoundedBox(MAT.MACHINED_STEEL, 0, 0, 0, blockW + 0.014, blockH, 0.072, 0.006, 2);
  breechC.addCylinder(MAT.BARREL_STEEL, 0, 0, 0.044, 'z', rInner * 0.985, rInner * 0.96, 0.022, 22);
  breechC.addRoundedBox(MAT.BARREL_STEEL, 0, 0, -0.036, blockW * 0.64, blockH * 0.54, 0.022, 0.005, 1);
  breechC.addCylinder(MAT.CHASSIS_IRON, 0, 0, -0.048, 'z', rInner * 0.24, rInner * 0.24, 0.016, 12);

  // Heavy boxed rear vertical elevator frame & rammer cradle integrated into continuous cradle beams
  const shaftX = Math.max(rOuter * 1.18, rInner * 1.54);
  const shaftBotY = by + liftDropY - rShell * 1.18;
  const shaftTopY = by - rShell * 0.68;

  elevatorC.addRoundedBox(MAT.CHASSIS_IRON, 0, -rShell * 1.08, 0, rOuter * 1.66, 0.032, trayLen, 0.006, 2);
  for (const s of [-1, 1]) {
    elevatorC.addRoundedBox(MAT.ACCENT_PLATE, s * (rShell * 1.08), -rShell * 0.54, 0, 0.024, rShell * 0.78, trayLen * 0.94, 0.005, 1);
    elevatorC.addCylinder(MAT.MACHINED_STEEL, s * shaftX, -rShell * 0.94, 0, 'y', rShell * 0.22, rShell * 0.22, 0.056, 12);
    elevatorC.addRoundedBox(MAT.CHASSIS_IRON, s * (shaftX * 0.85), -rShell * 1.08, 0, shaftX * 0.42, 0.028, 0.060, 0.004, 1);
  }

  const shaftR = Math.max(0.015, rShell * 0.16);
  const ramLen = Math.min(shellLen * 0.30, 0.22);
  for (const s of [-1, 1]) {
    pitch.addCylinder(MAT.MACHINED_STEEL, bx + s * shaftX, (shaftBotY + shaftTopY) * 0.5, trayMidZ, 'y', shaftR, shaftR, shaftTopY - shaftBotY, 12);
    // Rigid boxed side brackets bolting guide shafts upward straight to the continuous cradle cheek beams
    pitch.addRoundedBox(cradleMat, bx + s * ((beamX + shaftX) * 0.5), (shaftTopY + by - rOuter * 0.24) * 0.5, trayMidZ, Math.max(0.036, Math.abs(beamX - shaftX) + 0.045), Math.abs(by - rOuter * 0.24 - shaftTopY) + 0.06, 0.088, 0.006, 1);
    // Solid boxed under-frame side beams connecting lift floor backward to rear rammer mount
    pitch.addRoundedBox(MAT.CHASSIS_IRON, bx + s * shaftX * 0.86, shaftBotY, (trayMidZ + trayEndZ - 0.12) * 0.5, 0.038, 0.042, trayMidZ - (trayEndZ - 0.12) + 0.06, 0.005, 1);
    pitch.addRoundedBox(cradleMat, bx + s * shaftX * 0.74, (shaftBotY + by) * 0.5, trayEndZ - 0.11, 0.040, Math.abs(by - shaftBotY) + 0.04, 0.068, 0.005, 1);
  }
  pitch.addRoundedBox(MAT.CHASSIS_IRON, bx, shaftBotY - 0.015, trayMidZ, shaftX * 2.24, 0.036, 0.095, 0.006, 1);
  pitch.addCylinder(MAT.CHASSIS_IRON, bx, shaftBotY + 0.04, trayMidZ, 'y', rShell * 0.34, rShell * 0.38, Math.abs(liftDropY) * 0.52, 12);

  pitch.addCylinder(MAT.CHASSIS_IRON, bx, by, trayEndZ - ramLen * 0.55 - 0.035, 'z', rShell * 0.50, rShell * 0.50, ramLen, 14);
  pitch.addRoundedBox(MAT.ACCENT_PLATE, bx, by - rShell * 0.78, trayEndZ - ramLen * 0.48 - 0.035, shaftX * 1.62, 0.046, ramLen * 0.90, 0.008, 1);

  addArtilleryShell(shellC, 0, 0, 0, rShell, 'z', 1);

  const pGeo = new THREE.CylinderGeometry(rShell * 0.24, rShell * 0.24, 1.0, 12);
  pGeo.rotateX(Math.PI / 2);
  pGeo.translate(0, 0, 0.5);
  pistonC.addThreeGeo(MAT.MACHINED_STEEL, pGeo);

  rammerC.addCylinder(MAT.BARREL_STEEL, 0, 0, 0.015, 'z', rShell * 0.50, rShell * 0.50, 0.032, 14);
  rammerC.addCylinder(MAT.MACHINED_STEEL, 0, 0, 0.036, 'z', rShell * 0.36, rShell * 0.42, 0.016, 14);

  const loadStroke = zBreechRear + 0.12 - trayMidZ;
  const ramStroke = Math.max(0.28, loadStroke - shellLen * 0.36);
  const openDropY = -(rInner * 2.26);

  return {
    rShell,
    shellLen,
    trayMidZ,
    trayEndZ: trayEndZ - 0.025,
    zBreechRear,
    breechBlockZ,
    ejectSocketZ: zHousingRear - 0.010,
    zStart,
    openDropY,
    liftDropY,
    loadStroke,
    ramStroke,
  };
}

function addAesaCounterBatteryRadar(radar) {
  radar.addCylinder(MAT.CHASSIS_IRON, 0, 0.06, 0, 'y', 0.085, 0.11, 0.12, 16);
  radar.addRoundedBox(MAT.ACCENT_PLATE, 0, 0.13, 0, 0.20, 0.04, 0.14, 0.008, 2);
  radar.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, 0.34, 0, 0.58, 0.34, 0.075, 0.014, 2, [-0.18, 0, 0]);
  radar.addRoundedBox(MAT.RADOME, 0, 0.345, 0.040, 0.50, 0.28, 0.018, 0.004, 1, [-0.18, 0, 0]);
  radar.addRoundedBox(MAT.CHASSIS_IRON, 0, 0.335, -0.040, 0.42, 0.20, 0.024, 0.004, 1, [-0.18, 0, 0]);
  radar.addCylinder(MAT.BARREL_STEEL, -0.24, 0.66, -0.02, 'y', 0.006, 0.010, 0.42, 8);
  radar.addCylinder(MAT.BARREL_STEEL, 0.24, 0.60, -0.02, 'y', 0.006, 0.010, 0.30, 8);
}

// ---------------------------------------------------------------------------
// 4. All 8 Level Specs
// ---------------------------------------------------------------------------
const MORTAR_PITCH_REST_Q = [Math.sin(-25 * DEG), 0, 0, Math.cos(-25 * DEG)];

// LV0: 81mm Field Mortar (Grounded M2 Bipod + Slotted Elevation Screw + Circular Dish Baseplate + Open Horizontal 6-Round Rack)
function buildLv0Spec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const tamp = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const recoil = createPartMeshCollector();
  const crewShell = createPartMeshCollector();

  const YAW_Y = 0.048;
  const rInner = 0.056;
  const rOuter = 0.080;
  const len = 1.24;
  const rShell = rInner * 0.96;

  // Heavy circular steel foundation baseplate + 4 ground anchor spades (`minY = 0`) — never sinks into earth
  base.addCylinder(MAT.CHASSIS_IRON, 0, 0.024, 0, 'y', 1.26, 1.30, 0.048, 32);
  base.addCylinder(MAT.MACHINED_STEEL, 0, 0.042, 0, 'y', 1.22, 1.25, 0.014, 32);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    base.addRoundedBox(MAT.CHASSIS_IRON, Math.cos(a) * 1.32, 0.024, Math.sin(a) * 1.32, 0.22, 0.048, 0.16, 0.008, 1, [0, -a, 0]);
  }

  // Prototype.glb 8-radial-ribbed turntable deck (`rDeck = 1.22`) — stays flush & stationary!
  const deckY = addYawTurntableDeck(yaw, 1.22, 0.042, MAT.CHASSIS_IRON);
  const PITCH_Y = deckY + 0.105;
  const PITCH_Z = -0.26;

  // A. Wide circular forged mortar dish baseplate (in `Mortar_Tamp_Group`, flush at y = deckY)
  tamp.addCylinder(MAT.OLIVE_AMMO, 0, deckY + 0.015, PITCH_Z, 'y', 0.235, 0.245, 0.030, 28);
  const dishPts = [
    new THREE.Vector2(0.205, deckY + 0.022),
    new THREE.Vector2(0.245, deckY + 0.022),
    new THREE.Vector2(0.245, deckY + 0.058),
    new THREE.Vector2(0.215, deckY + 0.064),
    new THREE.Vector2(0.195, deckY + 0.036),
  ];
  const dishRim = scaleLatheUvs(new THREE.LatheGeometry(dishPts, 28), dishPts);
  tamp.addThreeGeo(MAT.OLIVE_AMMO, dishRim, [0, 0, PITCH_Z]);
  for (let i = 0; i < 4; i++) {
    tamp.addRoundedBox(MAT.CHASSIS_IRON, 0, deckY + 0.036, PITCH_Z, 0.34, 0.018, 0.024, 0.004, 1, [0, (i * Math.PI) / 4, 0]);
  }
  tamp.addCylinder(MAT.MACHINED_STEEL, 0, deckY + 0.056, PITCH_Z, 'y', 0.092, 0.112, 0.072, 22);
  tamp.addCylinder(MAT.CHASSIS_IRON, 0, deckY + 0.092, PITCH_Z, 'y', 0.076, 0.088, 0.020, 20);

  // B. Authentic grounded M2 field mortar bipod (in `Mortar_Tamp_Group`, 100% connected from deckY to barrel yoke)
  const clampDist = 0.72;
  const clampY = PITCH_Y + clampDist * Math.sin(50 * DEG);
  const clampZ = PITCH_Z + clampDist * Math.cos(50 * DEG);
  const yokeY = clampY - 0.115 * Math.cos(50 * DEG);
  const yokeZ = clampZ + 0.115 * Math.sin(50 * DEG);
  const hubY = deckY + 0.38;

  // Central vertical elevation guide tube grounded onto deckY
  tamp.addCylinder(MAT.CHASSIS_IRON, 0, deckY + 0.012, yokeZ, 'y', 0.034, 0.038, 0.024, 14);
  tamp.addCylBetween(MAT.OLIVE_AMMO, [0, deckY + 0.020, yokeZ], [0, hubY + 0.034, yokeZ], 0.021, 0.021, 14);
  tamp.addCylinder(MAT.CHASSIS_IRON, 0, deckY + 0.19, yokeZ, 'y', 0.032, 0.032, 0.036, 14);

  // Central hollow clevis hub sleeve where the 2 angled legs join with an open bore for the central vertical screw tube
  const hubShape = new THREE.Shape();
  hubShape.absarc(0, 0, 0.042, 0, Math.PI * 2, false);
  const hubHole = new THREE.Path();
  hubHole.absarc(0, 0, 0.024, 0, Math.PI * 2, true);
  hubShape.holes.push(hubHole);
  const hubGeo = new THREE.ExtrudeGeometry(hubShape, {
    depth: 0.074,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.003,
    bevelSegments: 2,
    curveSegments: 20,
  });
  scaleExtrudeUvs(hubGeo);
  hubGeo.translate(0, 0, -0.037);
  hubGeo.rotateX(Math.PI / 2);
  tamp.addThreeGeo(MAT.CHASSIS_IRON, hubGeo, [0, hubY, yokeZ]);

  for (const s of [-1, 1]) {
    tamp.addRoundedBox(MAT.OLIVE_AMMO, s * 0.046, hubY, yokeZ, 0.034, 0.052, 0.044, 0.005, 1);
    tamp.addCylinder(MAT.MACHINED_STEEL, s * 0.046, hubY, yokeZ, 'z', 0.011, 0.011, 0.054, 10);
  }
  // Elevation gear boss + folding hand crank on top of clevis hub
  tamp.addRoundedBox(MAT.CHASSIS_IRON, 0, hubY + 0.046, yokeZ, 0.056, 0.034, 0.056, 0.005, 1);
  tamp.addCylinder(MAT.MACHINED_STEEL, -0.055, hubY + 0.046, yokeZ, 'x', 0.009, 0.009, 0.065, 10);
  tamp.addCylBetween(MAT.MACHINED_STEEL, [-0.085, hubY + 0.046, yokeZ], [-0.085, hubY + 0.105, yokeZ + 0.025], 0.008, 0.008, 8);
  tamp.addCylinder(MAT.CHASSIS_IRON, -0.105, hubY + 0.105, yokeZ + 0.025, 'x', 0.011, 0.011, 0.038, 10);

  // Upper exposed threaded elevation leadscrew with machined thread grooves up to traversing yoke
  tamp.addCylBetween(MAT.MACHINED_STEEL, [0, hubY + 0.036, yokeZ], [0, yokeY, yokeZ], 0.015, 0.015, 14);
  for (let i = 0; i < 11; i++) {
    const ty = THREE.MathUtils.lerp(hubY + 0.062, yokeY - 0.038, i / 10);
    tamp.addCylinder(MAT.BARREL_STEEL, 0, ty, yokeZ, 'y', 0.021, 0.021, 0.008, 12);
  }
  tamp.addCylinder(MAT.CHASSIS_IRON, 0, yokeY - 0.018, yokeZ, 'y', 0.028, 0.028, 0.036, 14);

  // Horizontal traversing screw + bearing sleeve + twin handwheels + mechanical sight mount
  tamp.addCylinder(MAT.MACHINED_STEEL, 0, yokeY, yokeZ, 'x', 0.020, 0.020, 0.28, 14);
  tamp.addCylinder(MAT.OLIVE_AMMO, 0, yokeY, yokeZ, 'x', 0.028, 0.028, 0.16, 14);
  tamp.addRoundedBox(MAT.CHASSIS_IRON, 0, yokeY, yokeZ, 0.075, 0.054, 0.064, 0.006, 1);
  for (const s of [-1, 1]) {
    tamp.addCylinder(MAT.MACHINED_STEEL, s * 0.155, yokeY, yokeZ, 'x', 0.046, 0.046, 0.016, 14);
    tamp.addCylinder(MAT.CHASSIS_IRON, s * 0.165, yokeY, yokeZ, 'x', 0.018, 0.018, 0.014, 10);
  }
  tamp.addRoundedBox(MAT.OLIVE_AMMO, -0.095, yokeY + 0.058, yokeZ - 0.015, 0.052, 0.050, 0.068, 0.007, 1);

  // Two angled tubular bipod legs with grounded steel footpads, mid folding V-stays, and bottom limiter chain
  for (const s of [-1, 1]) {
    tamp.addCylBetween(MAT.OLIVE_AMMO, [s * 0.046, hubY, yokeZ], [s * 0.29, deckY + 0.016, 0.47], 0.0185, 0.0185, 12);
    tamp.addCylinder(MAT.MACHINED_STEEL, s * 0.29, deckY + 0.012, 0.47, 'y', 0.046, 0.052, 0.024, 14);
    const midX = (s * 0.046 + s * 0.29) * 0.5;
    const midY = (hubY + deckY + 0.016) * 0.5;
    const midZ = (yokeZ + 0.47) * 0.5;
    tamp.addCylBetween(MAT.CHASSIS_IRON, [0, deckY + 0.19, yokeZ], [midX, midY, midZ], 0.011, 0.011, 8);
    tamp.addCylinder(MAT.BARREL_STEEL, midX, midY, midZ, 'y', 0.024, 0.024, 0.032, 10);
    tamp.addCylBetween(MAT.BARREL_STEEL, [0, deckY + 0.024, yokeZ], [s * 0.29, deckY + 0.024, 0.47], 0.007, 0.007, 8);
  }
  tamp.addCylBetween(MAT.BARREL_STEEL, [-0.29, deckY + 0.024, 0.47], [0.29, deckY + 0.024, 0.47], 0.007, 0.007, 8);

  // D. Open horizontal 2-tier 6-round ready-rack (`crate = [0.96, -0.06]`): 5 static + Slot #0 (`Crew_Shell`) all lying flat
  const crateX = 0.96;
  const crateZ = -0.06;
  const crateYaw = 0;
  const crateSeatQuat = [Math.sin(-Math.PI / 4), 0, 0, Math.cos(-Math.PI / 4)];
  const topRowY = 0.482;
  const crateC = createPartMeshCollector();
  // 4 steel frame posts flush on deckY
  for (const sx of [-0.175, 0.175]) {
    for (const sz of [-0.115, 0.115]) {
      crateC.addRoundedBox(MAT.CHASSIS_IRON, sx, 0.155, sz, 0.026, 0.31, 0.026, 0.004, 1);
    }
  }
  // Bottom & top perimeter rails + notched horizontal shell cradle beams + low open end retaining rails
  for (const sy of [0.020, 0.300]) {
    for (const sz of [-0.115, 0.115]) crateC.addRoundedBox(MAT.CHASSIS_IRON, 0, sy, sz, 0.376, 0.022, 0.024, 0.004, 1);
    for (const sx of [-0.175, 0.175]) crateC.addRoundedBox(MAT.CHASSIS_IRON, sx, sy, 0, 0.024, 0.022, 0.256, 0.004, 1);
  }
  for (const sz of [-0.075, 0.075]) {
    crateC.addRoundedBox(MAT.OLIVE_AMMO, 0, 0.316, sz, 0.37, 0.024, 0.026, 0.004, 1);
    crateC.addRoundedBox(MAT.OLIVE_AMMO, 0, 0.422, sz, 0.36, 0.014, 0.020, 0.003, 1);
  }
  for (const sx of [-0.180, 0.180]) {
    for (const sz of [-0.075, 0.075]) {
      crateC.addRoundedBox(MAT.CHASSIS_IRON, sx, 0.39, sz, 0.016, 0.15, 0.018, 0.003, 1);
    }
  }
  // Bottom row: 3 horizontal mortar rounds; Top row: 2 static horizontal mortar rounds (Slot #0 at x = -0.112 holds Crew_Shell)
  for (const sx of [-0.112, 0.0, 0.112]) {
    addMortarShell(crateC, sx, 0.365, 0, rShell, 'z', -1);
  }
  for (const sx of [0.0, 0.112]) {
    addMortarShell(crateC, sx, topRowY, 0, rShell, 'z', -1);
  }
  createHumanSculptor(crateC, 0).appendTransformed(yaw, crateX, deckY, crateZ, crateYaw);

  const crateSeatPos = [crateX - 0.112, deckY + topRowY, crateZ];
  const cratePickupPos = [crateX - 0.112, deckY + topRowY + 0.015, crateZ];

  // Live 81mm round (`Crew_Shell`) resting horizontally in Slot #0, lifted straight +Y out before right-face to bore
  addMortarShell(crewShell, 0, 0, 0, rShell, 'y', 1);

  const crewX = 0.54;
  const crewZ = 0.06;
  const crewYaw = -0.66;
  const restPos = [
    Math.round((crewX + Math.sin(crewYaw) * 0.42) * 1e4) / 1e4,
    deckY + 0.96,
    Math.round((crewZ + Math.cos(crewYaw) * 0.42) * 1e4) / 1e4,
  ];

  // C. Olive barrel clamp collar + twin parallel shock-absorber recoil cylinders connecting flush into yoke
  pitch.addHollowTubeZ(MAT.OLIVE_AMMO, MAT.BORE, 0, 0, clampDist, rOuter * 1.40, rOuter * 1.03, 0.15, 22, { openBack: true, withInnerBore: false });
  pitch.addRoundedBox(MAT.CHASSIS_IRON, 0, -0.095, clampDist, 0.13, 0.058, 0.085, 0.008, 1);
  for (const s of [-1, 1]) {
    pitch.addCylinder(MAT.OLIVE_AMMO, s * 0.046, -0.095, clampDist - 0.11, 'z', 0.022, 0.022, 0.34, 12);
    pitch.addCylinder(MAT.MACHINED_STEEL, s * 0.046, -0.095, clampDist - 0.285, 'z', 0.024, 0.024, 0.018, 12);
  }

  // Gunmetal hollow barrel + spherical/stepped sealed breech cup + cooling fins + Prototype flared hollow blast muzzle collar
  recoil.addHollowTubeZ(MAT.BARREL_STEEL, MAT.BORE, 0, 0, len * 0.5 + 0.02, rOuter, rInner, len, 26, {
    openBack: false,
    withInnerBore: true,
    boreStartZ: 0.04,
    boreEndZ: len + 0.018,
  });
  recoil.addCylinder(MAT.MACHINED_STEEL, 0, 0, 0.01, 'z', rOuter * 1.24, rOuter * 0.85, 0.11, 20);
  recoil.addSphere(MAT.MACHINED_STEEL, 0, 0, -0.04, rOuter * 0.82);
  for (let i = 0; i < 7; i++) recoil.addCylinder(MAT.BARREL_STEEL, 0, 0, 0.14 + i * 0.050, 'z', rOuter * 1.15, rOuter * 1.15, 0.018, 18);
  recoil.addCylinder(MAT.MACHINED_STEEL, 0, 0, 0.80, 'z', rOuter * 1.12, rOuter * 1.12, 0.045, 20);
  recoil.addHollowTubeZ(MAT.MACHINED_STEEL, MAT.BORE, 0, 0, len - 0.055, rOuter * 1.32, rInner, 0.15, 24, { openBack: true, withInnerBore: false });
  recoil.addHollowTubeZ(MAT.CHASSIS_IRON, MAT.BORE, 0, 0, len - 0.135, rOuter * 1.24, rOuter * 1.02, 0.026, 22, { openBack: true, withInnerBore: false });

  return {
    filename: 'Artillery_level_0.glb',
    yawPosY: YAW_Y,
    recoilStroke: 0.028,
    tampNodeIdx: 3,
    tampDip: -0.042,
    barrelRecoilNodeIdxs: [5],
    skinnedSoldiers: [
      {
        parentNodeIdx: 2,
        x: crewX,
        y: deckY,
        z: crewZ,
        yaw: crewYaw,
        pose: 'stand_load_ready',
        extras: {
          role: 'mortar_loader',
          baseYaw: crewYaw,
          crateSeatPos,
          cratePickupPos,
          crateSeatQuat,
          restPos,
          barrelDropDepth: 0.32,
          mocapPoses: SOLDIER_ASSET.mocapPoses,
        },
      },
    ],
    nodesSpec: [
      { name: 'Tower_Root', children: [1, 2] },
      { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
      { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3, 7] },
      { name: 'Mortar_Tamp_Group', collector: tamp, translation: [0, 0, 0], children: [4] },
      { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: MORTAR_PITCH_REST_Q, children: [5] },
      { name: 'Barrel_Recoil', collector: recoil, translation: [0, 0, 0], children: [6], extras: { mortarRecoilStroke: 0.028 } },
      { name: 'Muzzle_Socket', translation: [0, 0, len + 0.02] },
      {
        name: 'Crew_Shell',
        collector: crewShell,
        translation: crateSeatPos,
        rotation: crateSeatQuat,
        extras: {
          crateSeatPos,
          cratePickupPos,
          crateSeatQuat,
          restPos,
          barrelDropDepth: 0.32,
        },
      },
    ],
  };
}

// LV1: Full-Scale (1:1, ~10.2m) Sand-Tan M777_1 155mm Towed Howitzer (Pass 7 CAD Tray + 5-Soldier Crew):
//   Tower_Root (static)
//     ├── WORLD_STATIC (static: trails_and_spades, baseplate_and_traverse_ring + 53.3-deg rack, wheels, ammo_stack_static, 5 rigged crew)
//     └── ROTATING_GUN (yaw ONLY, ±22.5 deg)
//           └── upper_carriage (m777_upper_carriage, Traverse_Wheel, Traverse_Pinion, Elevation_Wheel, Elevation_Wheel_R, Lanyard)
//                 └── cradle (pitch ONLY, -5..+70 deg: m777_cradle, Chamber_Liner, Cradle_Bottom_Seal)
//                       ├── barrel_group (recoil translate ONLY, 1.2m: sand-tan 39-cal barrel + double-baffle muzzle brake)
//                       ├── recoil_cylinders_and_equilibrators (Equilibrator_Rod_L/R)
//                       ├── breech_cover (m777_breech_cover + Plug + left Cover_Handle, +110 deg open)
//                       └── loading_tray_linkage (Tray_Bracket_Static, Tray_Arm_Front/Rear, Tray_Platform, Tray_Hydraulic_Cyl/Rod, Tray_Lever)
function buildLv1Spec() {
  const M = M777_ASSET.meta;
  const baseplate = createPartMeshCollector();
  const ammoStackStatic = createPartMeshCollector();
  const eqRodL = createPartMeshCollector();
  const eqRodR = createPartMeshCollector();
  const firingBarCol = createPartMeshCollector();
  const firingPinCol = createPartMeshCollector();
  const crewShell = createPartMeshCollector();
  const propCharge = createPartMeshCollector();
  const rammerPole = createPartMeshCollector();
  const lanyardCord = createPartMeshCollector();
  const lanyardHandle = createPartMeshCollector();

  const PITCH_POS = M.trunnionPos ?? [0, 0.86915, 0.1748];
  const M777_PITCH = -26 * DEG;
  const M777_PITCH_REST_Q = [Math.sin(M777_PITCH * 0.5), 0, 0, Math.cos(M777_PITCH * 0.5)];
  const MAX_FINE_YAW = 22.5 * DEG;
  const SOLDIER_SCALE = 1.75 / 1.7;
  const zBreechRear = M.breechMouthCradleZ ?? -0.28;
  const maxRecoil = 0.90;
  const rShell = 0.0775;

  // -------------------------------------------------------------------------
  // A. baseplate_and_traverse_ring (STATIC — scanned sand-tan m777_baseplate + ground pad + 53.3° continuous steel rack)
  // -------------------------------------------------------------------------
  baseplate.addCylinder(MAT.CHASSIS_IRON, 0, 0.030, 0, 'y', 0.890, 0.890, 0.060, 20);
  baseplate.addCylinder(MAT.CHASSIS_IRON, 0, 0.145, 0, 'y', 0.890, 0.890, 0.210, 20);
  const RING_PITCH_R = M.ringPitchRadiusM ?? 0.990;
  const PINION_PITCH_R = M.pinionPitchRadiusM ?? 0.990 * (32 / 216);

  // -------------------------------------------------------------------------
  // B2. ammo_stack_static (STATIC under WORLD_STATIC — NEVER moves even during REPOSITION!)
  // -------------------------------------------------------------------------
  const ammoStackX = -2.65;
  const ammoStackZ = -5.95;
  ammoStackStatic.addBox(MAT.WOOD_PALLET, ammoStackX, 0.09, ammoStackZ, 1.12, 0.18, 0.84);
  for (const sx of [-0.42, 0, 0.42]) {
    ammoStackStatic.addBox(MAT.CHASSIS_IRON, ammoStackX + sx, 0.018, ammoStackZ, 0.09, 0.036, 0.80);
  }
  const stackShellY = 0.18 + 0.39;
  const stackOffsets = [
    [-0.36, 0.20],
    [-0.12, 0.20],
    [0.12, 0.20],
    [0.36, 0.20],
    [-0.36, -0.18],
    [-0.12, -0.18],
    [0.12, -0.18],
    [0.36, -0.18],
  ];
  for (let i = 1; i < stackOffsets.length; i++) {
    const [dx, dz] = stackOffsets[i];
    addM795Shell155mm(ammoStackStatic, ammoStackX + dx, stackShellY, ammoStackZ + dz, 'y', 1, MAT.SHELL_SAGE, 10);
  }
  ammoStackStatic.addBox(MAT.WOOD_PALLET, ammoStackX - 0.88, 0.24, ammoStackZ - 0.12, 0.56, 0.48, 0.72);
  ammoStackStatic.addBox(MAT.OLIVE_AMMO, ammoStackX - 0.88, 0.50, ammoStackZ - 0.12, 0.52, 0.04, 0.68);

  const crateSeatPos = [ammoStackX + stackOffsets[0][0], stackShellY, ammoStackZ + stackOffsets[0][1]];
  const cratePickupPos = [crateSeatPos[0], crateSeatPos[1] + 0.04, crateSeatPos[2]];
  const crateSeatQuat = [0, 0, 0, 1];

  const addMacsCharge = (col, cx, cy, cz, rC = 0.074, lenC = 0.36) => {
    col.addCylinder(MAT.PROPELLANT_CHARGE, cx, cy, cz, 'y', rC, rC, lenC, 12);
    for (const fy of [-0.34, 0.0, 0.34]) {
      col.addCylinder(MAT.OLIVE_AMMO, cx, cy + lenC * fy, cz, 'y', rC * 1.03, rC * 1.03, 0.016, 12);
    }
    col.addCylinder(MAT.CHASSIS_IRON, cx, cy + lenC * 0.49, cz, 'y', rC * 0.86, rC * 0.86, 0.018, 10);
  };
  const chargeBoxX = -0.78;
  const chargeBoxZ = -3.10;
  ammoStackStatic.addBox(MAT.ROLE_CHARGE_TAN, chargeBoxX, 0.24, chargeBoxZ, 0.42, 0.48, 0.36);
  ammoStackStatic.addBox(MAT.CHASSIS_IRON, chargeBoxX, 0.02, chargeBoxZ, 0.44, 0.04, 0.38);
  addMacsCharge(ammoStackStatic, chargeBoxX - 0.10, 0.48 + 0.18, chargeBoxZ - 0.06, 0.068, 0.36);
  const chargeSeatPos = [chargeBoxX + 0.08, 0.48 + 0.18, chargeBoxZ + 0.04];

  const rammerStandPos = [1.05, 1.15, -2.95];
  ammoStackStatic.addCylinder(MAT.CHASSIS_IRON, rammerStandPos[0], 0.025, rammerStandPos[2], 'y', 0.11, 0.13, 0.050, 10);
  ammoStackStatic.addCylinder(MAT.MACHINED_STEEL, rammerStandPos[0], 0.42, rammerStandPos[2], 'y', 0.042, 0.048, 0.76, 10);
  ammoStackStatic.addCylinder(MAT.ROLE_CHARGE_TAN, rammerStandPos[0], 0.78, rammerStandPos[2], 'y', 0.064, 0.054, 0.08, 10);

  const ammoStaticLod2 = createPartMeshCollector();
  ammoStaticLod2.addBox(MAT.WOOD_PALLET, ammoStackX, 0.28, ammoStackZ, 1.12, 0.56, 0.84);
  ammoStaticLod2.addBox(MAT.WOOD_PALLET, ammoStackX - 0.88, 0.24, ammoStackZ - 0.12, 0.56, 0.48, 0.72);
  ammoStaticLod2.addBox(MAT.ROLE_CHARGE_TAN, chargeBoxX, 0.28, chargeBoxZ, 0.42, 0.56, 0.36);

  // True 155mm M795 Shell (0.78m x 0.155m), 0.36m MACS Charge, Curved Black Rammer & Lanyard Handle
  addM795Shell155mm(crewShell, 0, 0, 0, 'y', 1, MAT.SHELL_SAGE, 12);
  addMacsCharge(propCharge, 0, 0, 0, 0.074, 0.36);

  rammerPole.addHoseCurve(
    MAT.RUBBER,
    [
      [0, 0.085, -1.10],
      [0, 0.034, -0.50],
      [0, 0.0, 0.15],
      [0, 0.0, 1.00],
    ],
    0.020,
    12,
    null,
    8,
  );
  rammerPole.addCylinder(MAT.YELLOW_BAND, 0, 0.068, -0.92, 'z', 0.024, 0.024, 0.095, 8);
  rammerPole.addCylinder(MAT.CHASSIS_IRON, 0, 0.085, -1.10, 'z', 0.026, 0.022, 0.04, 8);
  rammerPole.addCylinder(MAT.MACHINED_STEEL, 0, 0.0, 0.99, 'z', 0.054, 0.028, 0.09, 10);
  rammerPole.addSphere(MAT.RADOME, 0, 0.0, 1.055, 0.068, 0.068, 0.055, 8);

  const cordGeo = scaleCylinderUvs(new THREE.CylinderGeometry(0.009, 0.009, 1.0, 8), 0.009, 0.009, 1.0);
  cordGeo.rotateX(Math.PI / 2);
  cordGeo.translate(0, 0, 0.5);
  lanyardCord.addThreeGeo(MAT.LANYARD_ROPE, cordGeo);
  lanyardHandle.addCylinder(MAT.WOOD_PALLET, 0, 0, 0, 'z', 0.018, 0.018, 0.15, 10);
  lanyardHandle.addCylinder(MAT.CHASSIS_IRON, 0, 0, 0, 'y', 0.022, 0.022, 0.034, 10);

  // Dynamic equilibrator nodes kept as transforms without placeholder steel rods slicing across slotted cradle bed
  eqRodL.addBox(MAT.CHASSIS_IRON, 0, 0, 0, 0.001, 0.001, 0.001);
  eqRodR.addBox(MAT.CHASSIS_IRON, 0, 0, 0, 0.001, 0.001, 0.001);

  const baseplateLod2 = createPartMeshCollector();
  baseplateLod2.addCylinder(MAT.CHASSIS_IRON, 0, 0.140, 0, 'y', 0.89, 0.89, 0.220, 12);
  const emptyLod2 = createPartMeshCollector();
  emptyLod2.addBox(MAT.CHASSIS_IRON, 0, 0.25, 0, 0.002, 0.002, 0.002);

  // Lower-Right Firing Bar under cradle + Pin on barrel_group
  firingBarCol.addRoundedBox(MAT.ROLE_CHARGE_TAN, 0.02, 0.0, 0.0, 0.038, 0.042, 0.24, 0.006, 1);
  firingBarCol.addCylinder(MAT.MACHINED_STEEL, -0.01, 0.0, -0.12, 'x', 0.018, 0.018, 0.036, 10);
  const eyeletGeo = new THREE.TorusGeometry(0.020, 0.005, 8, 14);
  eyeletGeo.rotateY(Math.PI / 2);
  firingBarCol.addThreeGeo(MAT.MACHINED_STEEL, eyeletGeo, [-0.04, 0, -0.15]);
  firingPinCol.addCylinder(MAT.MACHINED_STEEL, 0, 0, 0, 'z', 0.014, 0.014, 0.055, 12);

  const LEVER_STOW_X = 0.0;
  const LEVER_STOW_Q = [0, 0, 0, 1];
  const trayRear = M.trayPivotRear ?? [-0.59902, 0.35354, -0.56159];
  const trayLeverTip = M.trayLeverTipCradle ?? [-0.79685, 0.55591, -0.55087];
  const trayLeverSockRel = [
    trayLeverTip[0] - trayRear[0],
    trayLeverTip[1] - trayRear[1],
    trayLeverTip[2] - trayRear[2],
  ];

  return {
    filename: 'Artillery_level_1.glb',
    m777Asset: M777_ASSET,
    soldierLodAsset: M777_SOLDIER_LOD_ASSET,
    useTacticalVCol: true,
    yawPosY: 0,
    yawAnimNodeIdx: 2,
    idleYawAmpRad: 18 * DEG,
    recoilStroke: maxRecoil,
    tampNodeIdx: 8,
    tampDip: 0,
    barrelRecoilNodeIdxs: [9],
    skinnedSoldiers: [
      {
        name: 'Soldier_Rig_Chief',
        parentNodeIdx: 1,
        x: -2.95,
        y: 0.0145,
        z: -3.95,
        yaw: 0.55,
        scale: SOLDIER_SCALE,
        pose: 'stand_console',
        extras: { role: 'm777_chief', baseYaw: 0.55, mocapPoses: SOLDIER_ASSET.mocapPoses },
      },
      {
        name: 'Soldier_Rig_Gunner',
        parentNodeIdx: 1,
        x: 0.96,
        y: 0.0145,
        z: -1.26,
        yaw: -0.55,
        scale: SOLDIER_SCALE,
        pose: 'stand_console',
        extras: { role: 'm777_gunner', baseYaw: -0.55, sightGripPos: [0.76, 1.22, 0.04] },
      },
      {
        name: 'Soldier_Rig_Loader',
        parentNodeIdx: 1,
        x: 0.86,
        y: 0.0145,
        z: -2.92,
        yaw: -0.24,
        scale: SOLDIER_SCALE,
        pose: 'stand_console',
        extras: { role: 'm777_loader', baseYaw: -0.24, crateSeatPos, cratePickupPos, crateSeatQuat, chargeSeatPos, rammerStandPos },
      },
      {
        name: 'Soldier_Rig_Charge',
        parentNodeIdx: 1,
        x: -0.92,
        y: 0.0145,
        z: -2.92,
        yaw: 0.35,
        scale: SOLDIER_SCALE,
        pose: 'stand_console',
        extras: { role: 'm777_charge', baseYaw: 0.35, chargeSeatPos },
      },
      {
        name: 'Soldier_Rig_Ammo',
        parentNodeIdx: 1,
        x: -2.65,
        y: 0.0145,
        z: -5.35,
        yaw: 0.35,
        scale: SOLDIER_SCALE,
        pose: 'stand_console',
        extras: { role: 'm777_ammo', baseYaw: 0.35, crateSeatPos },
      },
    ],
    nodesSpec: [
      /* 0  */ { name: 'Tower_Root', children: [1, 2], extras: { m777FullScale: true } },
      /* 1  */ { name: 'WORLD_STATIC', translation: [0, 0, 0], children: [3, 4, 5, 6] },
      /* 2  */ { name: 'ROTATING_GUN', translation: [0, 0, 0], rotation: [0, 0, 0, 1], children: [7], extras: { maxFineYawRad: MAX_FINE_YAW } },
      /* 3  */ { name: 'trails_and_spades', m777Parts: ['m777_trails'], translation: [0, 0, 0], children: [31, 32] },
      /* 4  */ { name: 'baseplate_and_traverse_ring', m777Parts: ['m777_baseplate'], m777MultiParts: ['Fix_Curved_Rack'], hideMultiAtLod2: true, collector: baseplate, lod2Collector: baseplateLod2, translation: [0, 0, 0] },
      /* 5  */ { name: 'wheels', m777Parts: ['m777_wheels'], translation: [0, 0, 0] },
      /* 6  */ { name: 'ammo_stack_static', collector: ammoStackStatic, lod2Collector: ammoStaticLod2, translation: [0, 0, 0], children: [17, 18, 19] },
      /* 7  */ {
        name: 'upper_carriage',
        m777Parts: ['m777_upper_carriage'],
        translation: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        children: [8, 14, 15, 16, 20, 21, 33],
        extras: { maxFineYawRad: MAX_FINE_YAW },
      },
      /* 8  */ {
        name: 'cradle',
        m777Parts: ['m777_cradle'],
        m777MultiParts: ['Fix_Slotted_Cradle_Bed', 'Fix_Cradle_Bottom_Seal', 'Fix_Right_Tube_Sleeve'],
        hideMultiAtLod2: true,
        translation: PITCH_POS,
        rotation: M777_PITCH_REST_Q,
        children: [9, 10, 12, 22, 38],
        extras: { defaultPitchRad: M777_PITCH },
      },
      /* 9  */ {
        name: 'barrel_group',
        m777Parts: ['m777_barrel_group'],
        m777MultiParts: ['Fix_Breech_Block', 'Fix_Chamber_Liner'],
        translation: [0, 0, 0],
        children: [11, 13, 30],
        extras: { mortarRecoilStroke: maxRecoil },
      },
      /* 10 */ {
        name: 'recoil_cylinders_and_equilibrators',
        translation: [0, 0, 0],
        children: [34, 35],
      },
      /* 11 */ { name: 'Muzzle_Socket', translation: [0, 0, 7.28] },
      /* 12 */ {
        name: 'breech_cover',
        m777MultiParts: ['Fix_Breech_Screw_Block'],
        translation: M.coverPivot,
        rotation: [0, 0, 0, 1],
        children: [36, 40],
        extras: { isBreechCover: true, openAngleX: (M.coverOpenDeg ?? 128) * DEG },
      },
      /* 13 */ { name: 'Breech_Lanyard_Lug', translation: [-0.24, -0.02, zBreechRear + 0.03] },
      /* 14 */ {
        name: 'Traverse_Wheel',
        m777Parts: ['m777_traverse_wheel'],
        translation: M.travWheelPos,
        extras: { axis: 'x', gearRatio: 72.0, handwheelTurnsPerDeg: 0.2, crankRadius: 0.180, crankOffsetX: 0.055 },
      },
      /* 15 */ {
        name: 'Traverse_Pinion',
        m777MultiParts: ['Fix_Traverse_Pinion'],
        hideMultiAtLod2: true,
        translation: M.pinionPos,
        extras: { gearRatio: 6.75, pitchRadiusM: PINION_PITCH_R, ringPitchRadiusM: RING_PITCH_R },
      },
      /* 16 */ {
        name: 'Elevation_Wheel',
        m777MultiParts: ['Fix_Left_Elevation_Handwheel'],
        hideMultiAtLod2: true,
        translation: M.elevWheelPosL,
        extras: { axis: 'x', gearRatio: 18.0, crankRadius: 0.175, crankOffsetX: 0.050 },
      },
      /* 17 */ {
        name: 'Crew_Shell',
        collector: crewShell,
        translation: crateSeatPos,
        rotation: crateSeatQuat,
        extras: { crateSeatPos, cratePickupPos, crateSeatQuat },
      },
      /* 18 */ {
        name: 'Propellant_Charge',
        collector: propCharge,
        translation: chargeSeatPos,
        rotation: [0, 0, 0, 1],
        extras: { chargeSeatPos },
      },
      /* 19 */ {
        name: 'Rammer_Pole',
        collector: rammerPole,
        translation: rammerStandPos,
        rotation: [-Math.sin(Math.PI * 0.25), 0, 0, Math.cos(Math.PI * 0.25)],
      },
      /* 20 */ { name: 'Lanyard_Cord', collector: lanyardCord, translation: [-0.24, 0.85, -0.68] },
      /* 21 */ { name: 'Lanyard_Handle', collector: lanyardHandle, translation: [-3.95, 1.08, -1.25] },
      /* 22 */ {
        name: 'loading_tray_linkage',
        translation: [0, 0, 0],
        children: [23, 24, 25, 26, 28, 41, 42],
        extras: {
          armLengthM: Math.round(Math.hypot(...M.trayVLoad) * 1e5) / 1e5,
          stowedAngleDeg: 0,
          raisedAngleDeg: Math.round((M.traySweepRad / DEG) * 1e4) / 1e4,
        },
      },
      /* 23 */ { name: 'Tray_Bracket_Static', m777MultiParts: ['Fix_Tray_Upper_Mount'], hideMultiAtLod2: true, translation: [0, 0, 0] },
      /* 24 */ { name: 'Tray_Arm_Front', m777MultiParts: ['Fix_Tray_Arm_Front'], hideMultiAtLod2: true, translation: M.trayPivotFront, rotation: M.trayArmStowQuat },
      /* 25 */ { name: 'Tray_Arm_Rear', m777MultiParts: ['Fix_Tray_Arm_Rear'], hideMultiAtLod2: true, translation: M.trayPivotRear, rotation: M.trayArmStowQuat },
      /* 26 */ {
        name: 'Tray_Platform',
        m777MultiParts: ['Fix_Loading_Tray'],
        translation: M.trayStowPos,
        rotation: [0, 0, 0, 1],
        children: [27],
      },
      /* 27 */ { name: 'Tray_Shell_Socket', translation: [0, 0.09, 0] },
      /* 28 */ {
        name: 'Tray_Lever',
        translation: trayRear,
        rotation: LEVER_STOW_Q,
        children: [29],
        extras: { stowedAngleX: LEVER_STOW_X, engagedAngleX: -0.35 },
      },
      /* 29 */ { name: 'Tray_Lever_Socket', translation: trayLeverSockRel },
      /* 30 */ {
        name: 'Eject_Socket',
        translation: [0, 0, zBreechRear - 0.02],
        extras: { ejectRight: [0, -0.26, -0.965], ejectUp: [0, 0.965, -0.26], ejectBack: [0, 0, -1], casingStyle: 'breech_vent', casingRadius: rShell, delayedEject: true },
      },
      /* 31 */ { name: 'Spade_Socket_L', translation: [2.05, 0.08, -2.65] },
      /* 32 */ { name: 'Spade_Socket_R', translation: [-2.05, 0.08, -2.65] },
      /* 33 */ {
        name: 'Elevation_Wheel_R',
        m777Parts: ['m777_elev_wheel_r'],
        translation: M.elevWheelPosR,
        extras: { axis: 'x', gearRatio: 18.0, crankRadius: 0.175, crankOffsetX: -0.050 },
      },
      /* 34 */ { name: 'Equilibrator_Rod_L', translation: [0.36, -0.10, 0.72], extras: { carriageAnchor: [0.48, 0.56, 0.65] } },
      /* 35 */ { name: 'Equilibrator_Rod_R', translation: [-0.36, -0.10, 0.72], extras: { carriageAnchor: [-0.48, 0.56, 0.65] } },
      /* 36 */ { name: 'Cover_Handle', m777MultiParts: ['Fix_Breech_Cover_Handle'], translation: M.coverHandlePivotLocal ?? [0.22264, -0.10726, -0.04421], children: [37] },
      /* 37 */ { name: 'Cover_Handle_Socket', translation: M.coverHandleTipLocal },
      /* 38 */ { name: 'Firing_Bar', collector: firingBarCol, translation: [-0.30, -0.14, zBreechRear - 0.17], children: [39] },
      /* 39 */ { name: 'Firing_Bar_Anchor', translation: [-0.04, 0, -0.15] },
      /* 40 */ { name: 'Firing_Pin', collector: firingPinCol, translation: [0, -0.2558, -0.145] },
      /* 41 */ { name: 'Tray_Hydraulic_Cyl', m777MultiParts: ['Fix_Tray_Hydraulic_Cyl'], hideMultiAtLod2: true, translation: M.trayHydCylPivot, rotation: [0, 0, 0, 1] },
      /* 42 */ { name: 'Tray_Hydraulic_Rod', m777MultiParts: ['Fix_Tray_Hydraulic_Rod'], hideMultiAtLod2: true, translation: M.trayHydEarStow, rotation: [0, 0, 0, 1] },
    ],
  };
}

// LV2: Olive Bolted-Shield 120mm + Solid Trunnion Cradle + Rear Vertical Elevator Autoloader + Ground Radio Trigger
function buildLv2Spec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const recoil = createPartMeshCollector();
  const breech = createPartMeshCollector();
  const elevator = createPartMeshCollector();
  const rammer = createPartMeshCollector();
  const piston = createPartMeshCollector();
  const shell = createPartMeshCollector();
  const YAW_Y = addLandEmplacementBase(base, { plinthR: 0.70, plinthH: 0.23, reach: 1.26, legMat: MAT.OLIVE_AMMO, legCount: 4 });
  const PITCH_Y = 1.16;
  const PITCH_Z = 0.14;
  const rInner = 0.076;
  const rOuter = 0.108;
  const len = 2.18;
  const maxRecoil = 0.22;
  const rShell = rInner * 0.96;

  const op = addRemoteFireStation(base, -1.42, 0, Math.PI / 2, 2, -0.64, 0);

  const deckY = addYawTurntableDeck(yaw, 0.62, 0.05, MAT.CHASSIS_IRON);
  for (const s of [-1, 1]) {
    yaw.addSculptedExtrudeX(
      MAT.CHASSIS_IRON,
      [
        [PITCH_Z - 0.30, deckY],
        [PITCH_Z + 0.30, deckY],
        [PITCH_Z + 0.18, PITCH_Y + 0.12],
        [PITCH_Z - 0.16, PITCH_Y + 0.12],
      ],
      s * 0.28,
      0.085,
      0.012,
    );
    yaw.addCylinder(MAT.MACHINED_STEEL, s * 0.33, PITCH_Y, PITCH_Z, 'x', 0.072, 0.072, 0.044, 16);
    yaw.addRoundedBox(MAT.OLIVE_AMMO, s * 0.46, deckY + 0.36, 0.14, 0.048, 0.66, 0.56, 0.008, 1);
    for (const ry of [0.18, 0.58]) yaw.addCylinder(MAT.MACHINED_STEEL, s * 0.49, deckY + ry, 0.36, 'x', 0.012, 0.012, 0.016, 6);
  }
  yaw.addRoundedBox(MAT.OLIVE_AMMO, 0, deckY + 0.32, 0.42, 0.92, 0.60, 0.048, 0.008, 1);

  yaw.addBox(MAT.OLIVE_AMMO, 0.60, deckY + 0.018, -0.06, 0.24, 0.036, 0.48);
  for (const zS of [-0.28, 0.16]) yaw.addBox(MAT.OLIVE_AMMO, 0.60, deckY + 0.30, zS, 0.22, 0.56, 0.03);
  for (let i = 0; i < 3; i++) {
    const sy = deckY + 0.13 + i * (rShell * 2.28);
    yaw.addBox(MAT.CHASSIS_IRON, 0.60, sy - rShell * 0.96, -0.06, 0.18, 0.016, 0.40);
    addArtilleryShell(yaw, 0.60, sy, -0.06, rShell, 'z', 1);
  }

  const info = addBreechMortarAssembly(pitch, recoil, breech, elevator, rammer, piston, shell, {
    bx: 0,
    by: 0,
    zStart: 0.26,
    maxRecoil,
    rInner,
    rOuter,
    len,
    cradleMat: MAT.CHASSIS_IRON,
    cheekInnerX: 0.238,
    cheekOuterX: 0.323,
    isTwin: false,
  });

  return {
    filename: 'Artillery_level_2.glb',
    yawPosY: YAW_Y,
    recoilStroke: maxRecoil,
    barrelRecoilNodeIdxs: [4],
    skinnedSoldiers: [
      {
        parentNodeIdx: 1,
        x: op.opX,
        y: op.opY,
        z: op.opZ,
        yaw: op.opYaw,
        pose: 'stand_console',
        extras: { role: 'remote_operator', baseYaw: op.opYaw },
      },
    ],
    nodesSpec: [
      { name: 'Tower_Root', children: [1, 2] },
      { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
      { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3] },
      { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: MORTAR_PITCH_REST_Q, children: [4, 7, 8, 9, 10] },
      { name: 'Barrel_Recoil', collector: recoil, translation: [0, 0, 0], children: [5, 6, 11], extras: { mortarRecoilStroke: maxRecoil } },
      { name: 'Muzzle_Socket', translation: [0, 0, info.zStart + len] },
      { name: 'Breech_Block', collector: breech, translation: [0, 0, info.breechBlockZ], extras: { openDropY: info.openDropY } },
      { name: 'Rammer_Rod', collector: rammer, translation: [0, 0, info.trayEndZ], extras: { ramStroke: info.ramStroke } },
      { name: 'Rammer_Piston', collector: piston, translation: [0, 0, info.trayEndZ], scale: [1, 1, 0.04] },
      { name: 'Loading_Shell', collector: shell, translation: [0, 0, info.trayMidZ], extras: { loadStroke: info.loadStroke, liftDropY: info.liftDropY } },
      { name: 'Loading_Elevator', collector: elevator, translation: [0, 0, info.trayMidZ], extras: { liftDropY: info.liftDropY } },
      {
        name: 'Eject_Socket',
        translation: [0, 0, info.ejectSocketZ],
        extras: { ejectRight: [0, -0.26, -0.965], ejectUp: [0, 0.965, -0.26], ejectBack: [0, 0, -1], casingStyle: 'breech_vent', casingRadius: rShell, delayedEject: true },
      },
    ],
  };
}

// LV3: Prototype2 Steel Artillery Carriage + Vasilek Horizontal Clip Tray + Vertical Elevator + Ground MFCS (`detectHidden`)
function buildLv3Spec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const gear = createPartMeshCollector();
  const recoil = createPartMeshCollector();
  const breech = createPartMeshCollector();
  const elevator = createPartMeshCollector();
  const rammer = createPartMeshCollector();
  const piston = createPartMeshCollector();
  const shell = createPartMeshCollector();
  const YAW_Y = addLandEmplacementBase(base, { plinthR: 0.72, plinthH: 0.24, reach: 1.28, legMat: MAT.CHASSIS_IRON, legCount: 4 });
  const PITCH_Y = 1.18;
  const PITCH_Z = 0.16;
  const rInner = 0.080;
  const rOuter = 0.114;
  const len = 2.34;
  const maxRecoil = 0.24;
  const rShell = rInner * 0.96;

  const op = addRemoteFireStation(base, -1.72, 0, Math.PI / 2, 3, -0.66, 0);

  const deckY = addYawTurntableDeck(yaw, 0.68, 0.052, MAT.CHASSIS_IRON);
  addPrototype2Carriage(yaw, {
    deckY,
    hullMat: MAT.CHASSIS_IRON,
    trimMat: MAT.BARREL_STEEL,
    cheekX: 0.31,
    cheekW: 0.11,
    pitchY: PITCH_Y,
    pitchZ: PITCH_Z,
    trailLen: 0.96,
    trailSpreadX: 0.34,
    hasCrate: true,
    hasHydraulics: true,
  });

  const trayTopY = deckY + 0.42;
  const shellY = trayTopY + rShell * 1.02;
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0.69, deckY + 0.20, -0.06, 0.42, 0.38, 0.48, 0.010, 2);
  yaw.addRoundedBox(MAT.BARREL_STEEL, 0.69, trayTopY - 0.025, -0.06, 0.50, 0.05, 0.56, 0.008, 1);
  for (const zS of [-0.32, 0.20]) yaw.addRoundedBox(MAT.ACCENT_PLATE, 0.69, trayTopY + 0.045, zS, 0.48, 0.10, 0.025, 0.004, 1);
  for (let i = 0; i < 3; i++) addArtilleryShell(yaw, 0.515 + i * 0.175, shellY, -0.06, rShell, 'z', 1);

  addSpurGear(gear, 0, 0, 0, 'x', 0.09, 0.036, 10, MAT.MACHINED_STEEL);

  const info = addBreechMortarAssembly(pitch, recoil, breech, elevator, rammer, piston, shell, {
    bx: 0,
    by: 0,
    zStart: 0.26,
    maxRecoil,
    rInner,
    rOuter,
    len,
    cradleMat: MAT.CHASSIS_IRON,
    cheekInnerX: 0.255,
    cheekOuterX: 0.365,
    isTwin: false,
  });

  return {
    filename: 'Artillery_level_3.glb',
    yawPosY: YAW_Y,
    recoilStroke: maxRecoil,
    barrelRecoilNodeIdxs: [4],
    skinnedSoldiers: [
      {
        parentNodeIdx: 1,
        x: op.opX,
        y: op.opY,
        z: op.opZ,
        yaw: op.opYaw,
        pose: 'stand_console',
        extras: { role: 'remote_operator', baseYaw: op.opYaw },
      },
    ],
    nodesSpec: [
      { name: 'Tower_Root', children: [1, 2] },
      { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
      { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3, 12] },
      { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: MORTAR_PITCH_REST_Q, children: [4, 7, 8, 9, 10] },
      { name: 'Barrel_Recoil', collector: recoil, translation: [0, 0, 0], children: [5, 6, 11], extras: { mortarRecoilStroke: maxRecoil } },
      { name: 'Muzzle_Socket', translation: [0, 0, info.zStart + len] },
      { name: 'Breech_Block', collector: breech, translation: [0, 0, info.breechBlockZ], extras: { openDropY: info.openDropY } },
      { name: 'Rammer_Rod', collector: rammer, translation: [0, 0, info.trayEndZ], extras: { ramStroke: info.ramStroke } },
      { name: 'Rammer_Piston', collector: piston, translation: [0, 0, info.trayEndZ], scale: [1, 1, 0.04] },
      { name: 'Loading_Shell', collector: shell, translation: [0, 0, info.trayMidZ], extras: { loadStroke: info.loadStroke, liftDropY: info.liftDropY } },
      { name: 'Loading_Elevator', collector: elevator, translation: [0, 0, info.trayMidZ], extras: { liftDropY: info.liftDropY } },
      {
        name: 'Eject_Socket',
        translation: [0, 0, info.ejectSocketZ],
        extras: { ejectRight: [0, -0.26, -0.965], ejectUp: [0, 0.965, -0.26], ejectBack: [0, 0, -1], casingStyle: 'breech_vent', casingRadius: rShell, delayedEject: true },
      },
      { name: 'Feed_Gear', collector: gear, translation: [0.46, deckY + 0.34, -0.32], extras: { spinAxis: 'x' } },
    ],
  };
}

// LV4 TOP: Twin 120mm Prototype2 Composite Rapid Battery (6-Leg Emplacement + Solid Trunnion Bridge + Dual Elevators)
function buildLv4TopSpec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const gearL = createPartMeshCollector();
  const gearR = createPartMeshCollector();
  const recoilL = createPartMeshCollector();
  const recoilR = createPartMeshCollector();
  const breechL = createPartMeshCollector();
  const breechR = createPartMeshCollector();
  const elevatorL = createPartMeshCollector();
  const elevatorR = createPartMeshCollector();
  const rammerL = createPartMeshCollector();
  const rammerR = createPartMeshCollector();
  const pistonL = createPartMeshCollector();
  const pistonR = createPartMeshCollector();
  const shellL = createPartMeshCollector();
  const shellR = createPartMeshCollector();
  const YAW_Y = addLandEmplacementBase(base, { plinthR: 0.78, plinthH: 0.25, reach: 1.38, legMat: MAT.COMPOSITE_ARMOR, legCount: 6 });
  const PITCH_Y = 1.18;
  const PITCH_Z = 0.18;
  const rInner = 0.078;
  const rOuter = 0.112;
  const len = 2.40;
  const maxRecoil = 0.22;
  const rShell = rInner * 0.96;

  const op = addRemoteFireStation(base, -1.94, 0, Math.PI / 2, 4, -0.70, 0);

  const deckY = addYawTurntableDeck(yaw, 0.74, 0.056, MAT.COMPOSITE_ARMOR);
  addPrototype2Carriage(yaw, {
    deckY,
    hullMat: MAT.COMPOSITE_ARMOR,
    trimMat: MAT.ACCENT_PLATE,
    cheekX: 0.59,
    cheekW: 0.13,
    pitchY: PITCH_Y,
    pitchZ: PITCH_Z,
    trailLen: 1.10,
    trailSpreadX: 0.54,
    hasCrate: false,
    hasHydraulics: true,
  });

  for (const s of [-1, 1]) {
    yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.66, 0.46, 0.14, 0.036, 0.44, 0.56, 0.008, 2);
    yaw.addRoundedBox(MAT.CHASSIS_IRON, s * 0.88, 0.44, -0.04, 0.34, 0.38, 0.54, 0.012, 2);
    yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, s * 0.88, 0.645, -0.04, 0.38, 0.04, 0.58, 0.008, 1);
    for (let i = 0; i < 2; i++) addArtilleryShell(yaw, s * (0.795 + i * 0.17), 0.742, -0.04, rShell, 'z', 1);
  }
  // Center armored drive transfer housing on turntable deck between rear trails
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, deckY + 0.16, -0.26, 0.26, 0.28, 0.48, 0.012, 2);
  addSpurGear(yaw, 0, deckY + 0.26, -0.52, 'z', 0.11, 0.04, 12, MAT.MACHINED_STEEL);

  addSpurGear(gearL, 0, 0, 0, 'x', 0.095, 0.036, 12, MAT.MACHINED_STEEL);
  addSpurGear(gearR, 0, 0, 0, 'x', 0.095, 0.036, 12, MAT.MACHINED_STEEL);

  const infoL = addBreechMortarAssembly(pitch, recoilL, breechL, elevatorL, rammerL, pistonL, shellL, {
    bx: 0.27,
    by: 0,
    zStart: 0.26,
    maxRecoil,
    rInner,
    rOuter,
    len,
    cradleMat: MAT.COMPOSITE_ARMOR,
    cheekInnerX: 0.525,
    cheekOuterX: 0.655,
    isTwin: true,
  });
  const infoR = addBreechMortarAssembly(pitch, recoilR, breechR, elevatorR, rammerR, pistonR, shellR, {
    bx: -0.27,
    by: 0,
    zStart: 0.26,
    maxRecoil,
    rInner,
    rOuter,
    len,
    cradleMat: MAT.COMPOSITE_ARMOR,
    cheekInnerX: 0.525,
    cheekOuterX: 0.655,
    isTwin: true,
  });
  // Central trunnion stiffening collar coupling left & right cradles onto main trunnion axle (`z = 0`)
  pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, -rOuter * 0.18, 0.04, 0.24, rOuter * 1.35, 0.24, 0.010, 2);

  return {
    filename: 'Artillery_level_4_top.glb',
    yawPosY: YAW_Y,
    recoilStroke: maxRecoil,
    barrelRecoilNodeIdxs: [4, 7],
    skinnedSoldiers: [
      {
        parentNodeIdx: 1,
        x: op.opX,
        y: op.opY,
        z: op.opZ,
        yaw: op.opYaw,
        pose: 'stand_console',
        extras: { role: 'remote_operator', baseYaw: op.opYaw },
      },
    ],
    nodesSpec: [
      { name: 'Tower_Root', children: [1, 2] },
      { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
      { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3, 20, 21] },
      { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: MORTAR_PITCH_REST_Q, children: [4, 7, 10, 11, 12, 13, 14, 15, 16, 17] },
      { name: 'Barrel_Recoil_L', collector: recoilL, translation: [0.27, 0, 0], children: [5, 6, 18], extras: { mortarRecoilStroke: maxRecoil } },
      { name: 'Muzzle_Socket_L', translation: [0, 0, infoL.zStart + len] },
      { name: 'Breech_Block_L', collector: breechL, translation: [0, 0, infoL.breechBlockZ], extras: { openDropY: infoL.openDropY } },
      { name: 'Barrel_Recoil_R', collector: recoilR, translation: [-0.27, 0, 0], children: [8, 9, 19], extras: { mortarRecoilStroke: maxRecoil } },
      { name: 'Muzzle_Socket_R', translation: [0, 0, infoR.zStart + len] },
      { name: 'Breech_Block_R', collector: breechR, translation: [0, 0, infoR.breechBlockZ], extras: { openDropY: infoR.openDropY } },
      { name: 'Rammer_Rod_L', collector: rammerL, translation: [0.27, 0, infoL.trayEndZ], extras: { ramStroke: infoL.ramStroke } },
      { name: 'Rammer_Rod_R', collector: rammerR, translation: [-0.27, 0, infoR.trayEndZ], extras: { ramStroke: infoR.ramStroke } },
      { name: 'Rammer_Piston_L', collector: pistonL, translation: [0.27, 0, infoL.trayEndZ], scale: [1, 1, 0.04] },
      { name: 'Rammer_Piston_R', collector: pistonR, translation: [-0.27, 0, infoR.trayEndZ], scale: [1, 1, 0.04] },
      { name: 'Loading_Shell_L', collector: shellL, translation: [0.27, 0, infoL.trayMidZ], extras: { loadStroke: infoL.loadStroke, liftDropY: infoL.liftDropY } },
      { name: 'Loading_Shell_R', collector: shellR, translation: [-0.27, 0, infoR.trayMidZ], extras: { loadStroke: infoR.loadStroke, liftDropY: infoR.liftDropY } },
      { name: 'Loading_Elevator_L', collector: elevatorL, translation: [0.27, 0, infoL.trayMidZ], extras: { liftDropY: infoL.liftDropY } },
      { name: 'Loading_Elevator_R', collector: elevatorR, translation: [-0.27, 0, infoR.trayMidZ], extras: { liftDropY: infoR.liftDropY } },
      {
        name: 'Eject_Socket_L',
        translation: [0, 0, infoL.ejectSocketZ],
        extras: { ejectRight: [0, -0.26, -0.965], ejectUp: [0, 0.965, -0.26], ejectBack: [0, 0, -1], casingStyle: 'breech_vent', casingRadius: rShell, delayedEject: true },
      },
      {
        name: 'Eject_Socket_R',
        translation: [0, 0, infoR.ejectSocketZ],
        extras: { ejectRight: [0, -0.26, -0.965], ejectUp: [0, 0.965, -0.26], ejectBack: [0, 0, -1], casingStyle: 'breech_vent', casingRadius: rShell, delayedEject: true },
      },
      { name: 'Feed_Gear_L', collector: gearL, translation: [0.70, 0.46, -0.34], extras: { spinAxis: 'x' } },
      { name: 'Feed_Gear_R', collector: gearR, translation: [-0.70, 0.46, -0.34], extras: { spinAxis: 'x' } },
    ],
  };
}

// LV5 TOP: Twin 155mm Prototype2 Heavy Battery + Perforated Jackets + 360° AESA Radar + Dual Elevators
function buildLv5TopSpec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const radar = createPartMeshCollector();
  const gearL = createPartMeshCollector();
  const gearR = createPartMeshCollector();
  const recoilL = createPartMeshCollector();
  const recoilR = createPartMeshCollector();
  const breechL = createPartMeshCollector();
  const breechR = createPartMeshCollector();
  const elevatorL = createPartMeshCollector();
  const elevatorR = createPartMeshCollector();
  const rammerL = createPartMeshCollector();
  const rammerR = createPartMeshCollector();
  const pistonL = createPartMeshCollector();
  const pistonR = createPartMeshCollector();
  const shellL = createPartMeshCollector();
  const shellR = createPartMeshCollector();
  const YAW_Y = addLandEmplacementBase(base, { plinthR: 0.84, plinthH: 0.28, reach: 1.48, legMat: MAT.COMPOSITE_ARMOR, legCount: 6, heavySpades: true });
  const PITCH_Y = 1.24;
  const PITCH_Z = 0.18;
  const rInner = 0.094;
  const rOuter = 0.134;
  const len = 2.60;
  const maxRecoil = 0.24;
  const rShell = rInner * 0.96;

  const op = addRemoteFireStation(base, -2.14, 0, Math.PI / 2, 5, -0.74, 0);

  const deckY = addYawTurntableDeck(yaw, 0.80, 0.06, MAT.COMPOSITE_ARMOR);
  addPrototype2Carriage(yaw, {
    deckY,
    hullMat: MAT.COMPOSITE_ARMOR,
    trimMat: MAT.ACCENT_PLATE,
    cheekX: 0.71,
    cheekW: 0.14,
    pitchY: PITCH_Y,
    pitchZ: PITCH_Z,
    trailLen: 1.22,
    trailSpreadX: 0.64,
    hasCrate: false,
    hasHydraulics: true,
  });

  for (const s of [-1, 1]) {
    yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.80, 0.48, 0.14, 0.036, 0.48, 0.60, 0.008, 2);
    yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, s * 1.045, 0.44, -0.04, 0.42, 0.42, 0.74, 0.016, 2);
    yaw.addRoundedBox(MAT.CHASSIS_IRON, s * 1.045, 0.67, -0.04, 0.46, 0.05, 0.70, 0.008, 1);
    for (let i = 0; i < 2; i++) addArtilleryShell(yaw, s * (0.94 + i * 0.21), 0.785, -0.04, rShell, 'z', 1);
  }
  // Rear pedestal behind spade bridge (`z = -1.16`, well aft of rammer stroke!) + structural bridge to trail girders
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0, deckY + 0.42, -1.16, 0.28, 0.84, 0.26, 0.014, 2);
  yaw.addRoundedBox(MAT.ACCENT_PLATE, 0, deckY + 0.10, -1.14, 1.18, 0.12, 0.14, 0.008, 1);
  addSpurGear(yaw, 0, deckY + 0.30, -0.58, 'z', 0.12, 0.045, 14, MAT.MACHINED_STEEL);
  addSpurGear(gearL, 0, 0, 0, 'z', 0.10, 0.04, 12, MAT.MACHINED_STEEL);
  addSpurGear(gearR, 0, 0, 0, 'z', 0.10, 0.04, 12, MAT.MACHINED_STEEL);
  addAesaCounterBatteryRadar(radar);

  const infoL = addBreechMortarAssembly(pitch, recoilL, breechL, elevatorL, rammerL, pistonL, shellL, {
    bx: 0.33,
    by: 0,
    zStart: 0.28,
    maxRecoil,
    rInner,
    rOuter,
    len,
    cradleMat: MAT.COMPOSITE_ARMOR,
    coolingStyle: 'perforated',
    cheekInnerX: 0.64,
    cheekOuterX: 0.78,
    isTwin: true,
  });
  const infoR = addBreechMortarAssembly(pitch, recoilR, breechR, elevatorR, rammerR, pistonR, shellR, {
    bx: -0.33,
    by: 0,
    zStart: 0.28,
    maxRecoil,
    rInner,
    rOuter,
    len,
    cradleMat: MAT.COMPOSITE_ARMOR,
    coolingStyle: 'perforated',
    cheekInnerX: 0.64,
    cheekOuterX: 0.78,
    isTwin: true,
  });
  pitch.addRoundedBox(MAT.COMPOSITE_ARMOR, 0, -rOuter * 0.18, 0.04, 0.28, rOuter * 1.38, 0.26, 0.012, 2);

  return {
    filename: 'Artillery_level_5_top.glb',
    yawPosY: YAW_Y,
    recoilStroke: maxRecoil,
    barrelRecoilNodeIdxs: [4, 7],
    radarNodeIdx: 20,
    skinnedSoldiers: [
      {
        parentNodeIdx: 1,
        x: op.opX,
        y: op.opY,
        z: op.opZ,
        yaw: op.opYaw,
        pose: 'stand_console',
        extras: { role: 'remote_operator', baseYaw: op.opYaw },
      },
    ],
    nodesSpec: [
      { name: 'Tower_Root', children: [1, 2] },
      { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
      { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3, 20, 21, 22] },
      { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: MORTAR_PITCH_REST_Q, children: [4, 7, 10, 11, 12, 13, 14, 15, 16, 17] },
      { name: 'Barrel_Recoil_L', collector: recoilL, translation: [0.33, 0, 0], children: [5, 6, 18], extras: { mortarRecoilStroke: maxRecoil } },
      { name: 'Muzzle_Socket_L', translation: [0, 0, infoL.zStart + len] },
      { name: 'Breech_Block_L', collector: breechL, translation: [0, 0, infoL.breechBlockZ], extras: { openDropY: infoL.openDropY } },
      { name: 'Barrel_Recoil_R', collector: recoilR, translation: [-0.33, 0, 0], children: [8, 9, 19], extras: { mortarRecoilStroke: maxRecoil } },
      { name: 'Muzzle_Socket_R', translation: [0, 0, infoR.zStart + len] },
      { name: 'Breech_Block_R', collector: breechR, translation: [0, 0, infoR.breechBlockZ], extras: { openDropY: infoR.openDropY } },
      { name: 'Rammer_Rod_L', collector: rammerL, translation: [0.33, 0, infoL.trayEndZ], extras: { ramStroke: infoL.ramStroke } },
      { name: 'Rammer_Rod_R', collector: rammerR, translation: [-0.33, 0, infoR.trayEndZ], extras: { ramStroke: infoR.ramStroke } },
      { name: 'Rammer_Piston_L', collector: pistonL, translation: [0.33, 0, infoL.trayEndZ], scale: [1, 1, 0.04] },
      { name: 'Rammer_Piston_R', collector: pistonR, translation: [-0.33, 0, infoR.trayEndZ], scale: [1, 1, 0.04] },
      { name: 'Loading_Shell_L', collector: shellL, translation: [0.33, 0, infoL.trayMidZ], extras: { loadStroke: infoL.loadStroke, liftDropY: infoL.liftDropY } },
      { name: 'Loading_Shell_R', collector: shellR, translation: [-0.33, 0, infoR.trayMidZ], extras: { loadStroke: infoR.loadStroke, liftDropY: infoR.liftDropY } },
      { name: 'Loading_Elevator_L', collector: elevatorL, translation: [0.33, 0, infoL.trayMidZ], extras: { liftDropY: infoL.liftDropY } },
      { name: 'Loading_Elevator_R', collector: elevatorR, translation: [-0.33, 0, infoR.trayMidZ], extras: { liftDropY: infoR.liftDropY } },
      {
        name: 'Eject_Socket_L',
        translation: [0, 0, infoL.ejectSocketZ],
        extras: { ejectRight: [0, -0.26, -0.965], ejectUp: [0, 0.965, -0.26], ejectBack: [0, 0, -1], casingStyle: 'breech_vent', casingRadius: rShell, delayedEject: true },
      },
      {
        name: 'Eject_Socket_R',
        translation: [0, 0, infoR.ejectSocketZ],
        extras: { ejectRight: [0, -0.26, -0.965], ejectUp: [0, 0.965, -0.26], ejectBack: [0, 0, -1], casingStyle: 'breech_vent', casingRadius: rShell, delayedEject: true },
      },
      { name: 'Radar_Spin', collector: radar, translation: [0, deckY + 0.84, -1.16], rotation: [0, 0, 0, 1] },
      { name: 'Feed_Gear_L', collector: gearL, translation: [0.85, 0.52, -0.42], extras: { spinAxis: 'z' } },
      { name: 'Feed_Gear_R', collector: gearR, translation: [-0.85, 0.52, -0.42], extras: { spinAxis: 'z' } },
    ],
  };
}

// LV4 BOTTOM: 180mm Prototype2 Composite Heavy Siege + Right Conveyor Bunker + Vertical Elevator + Ground Blast Station
function buildLv4BottomSpec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const gear = createPartMeshCollector();
  const recoil = createPartMeshCollector();
  const breech = createPartMeshCollector();
  const elevator = createPartMeshCollector();
  const rammer = createPartMeshCollector();
  const piston = createPartMeshCollector();
  const shell = createPartMeshCollector();
  const YAW_Y = addLandEmplacementBase(base, { plinthR: 0.78, plinthH: 0.25, reach: 1.40, legMat: MAT.COMPOSITE_ARMOR, legCount: 6 });
  const PITCH_Y = 1.38;
  const PITCH_Z = 0.20;
  const rInner = 0.118;
  const rOuter = 0.168;
  const len = 2.62;
  const maxRecoil = 0.28;
  const rShell = rInner * 0.96;

  const op = addRemoteFireStation(base, -1.96, 0, Math.PI / 2, 4, -0.70, 0);

  const deckY = addYawTurntableDeck(yaw, 0.76, 0.056, MAT.COMPOSITE_ARMOR);
  addPrototype2Carriage(yaw, {
    deckY,
    hullMat: MAT.COMPOSITE_ARMOR,
    trimMat: MAT.ACCENT_PLATE,
    cheekX: 0.46,
    cheekW: 0.14,
    pitchY: PITCH_Y,
    pitchZ: PITCH_Z,
    trailLen: 1.14,
    trailSpreadX: 0.44,
    hasCrate: true,
    hasHydraulics: true,
  });

  for (const s of [-1, 1]) yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.545, 0.50, 0.14, 0.036, 0.46, 0.58, 0.008, 2);
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, 0.85, 0.44, -0.04, 0.50, 0.54, 0.84, 0.016, 2);
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 0.85, 0.725, -0.04, 0.52, 0.05, 0.80, 0.008, 1);
  for (let i = 0; i < 2; i++) addArtilleryShell(yaw, 0.72 + i * 0.26, 0.865, -0.04, rShell, 'z', 1);

  addSpurGear(gear, 0, 0, 0, 'x', 0.11, 0.04, 12, MAT.MACHINED_STEEL);

  const info = addBreechMortarAssembly(pitch, recoil, breech, elevator, rammer, piston, shell, {
    bx: 0,
    by: 0,
    zStart: 0.28,
    maxRecoil,
    rInner,
    rOuter,
    len,
    cradleMat: MAT.COMPOSITE_ARMOR,
    cheekInnerX: 0.39,
    cheekOuterX: 0.53,
    isTwin: false,
  });

  return {
    filename: 'Artillery_level_4_bottom.glb',
    yawPosY: YAW_Y,
    recoilStroke: maxRecoil,
    barrelRecoilNodeIdxs: [4],
    skinnedSoldiers: [
      {
        parentNodeIdx: 1,
        x: op.opX,
        y: op.opY,
        z: op.opZ,
        yaw: op.opYaw,
        pose: 'stand_console',
        extras: { role: 'remote_operator', baseYaw: op.opYaw },
      },
    ],
    nodesSpec: [
      { name: 'Tower_Root', children: [1, 2] },
      { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
      { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3, 12] },
      { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: MORTAR_PITCH_REST_Q, children: [4, 7, 8, 9, 10] },
      { name: 'Barrel_Recoil', collector: recoil, translation: [0, 0, 0], children: [5, 6, 11], extras: { mortarRecoilStroke: maxRecoil } },
      { name: 'Muzzle_Socket', translation: [0, 0, info.zStart + len] },
      { name: 'Breech_Block', collector: breech, translation: [0, 0, info.breechBlockZ], extras: { openDropY: info.openDropY } },
      { name: 'Rammer_Rod', collector: rammer, translation: [0, 0, info.trayEndZ], extras: { ramStroke: info.ramStroke } },
      { name: 'Rammer_Piston', collector: piston, translation: [0, 0, info.trayEndZ], scale: [1, 1, 0.04] },
      { name: 'Loading_Shell', collector: shell, translation: [0, 0, info.trayMidZ], extras: { loadStroke: info.loadStroke, liftDropY: info.liftDropY } },
      { name: 'Loading_Elevator', collector: elevator, translation: [0, 0, info.trayMidZ], extras: { liftDropY: info.liftDropY } },
      {
        name: 'Eject_Socket',
        translation: [0, 0, info.ejectSocketZ],
        extras: { ejectRight: [0, -0.26, -0.965], ejectUp: [0, 0.965, -0.26], ejectBack: [0, 0, -1], casingStyle: 'breech_vent', casingRadius: rShell, delayedEject: true },
      },
      { name: 'Feed_Gear', collector: gear, translation: [0.58, 0.56, -0.44], extras: { spinAxis: 'x' } },
    ],
  };
}

// LV5 BOTTOM: 240mm Tyulpan-Class Prototype2 Colossus + Giant 240mm Conveyor + Vertical Elevator + 360° AESA Radar
function buildLv5BottomSpec() {
  const base = createPartMeshCollector();
  const yaw = createPartMeshCollector();
  const pitch = createPartMeshCollector();
  const radar = createPartMeshCollector();
  const gear = createPartMeshCollector();
  const recoil = createPartMeshCollector();
  const breech = createPartMeshCollector();
  const elevator = createPartMeshCollector();
  const rammer = createPartMeshCollector();
  const piston = createPartMeshCollector();
  const shell = createPartMeshCollector();
  const YAW_Y = addLandEmplacementBase(base, { plinthR: 0.88, plinthH: 0.30, reach: 1.54, legMat: MAT.COMPOSITE_ARMOR, legCount: 6, heavySpades: true });
  const PITCH_Y = 1.54;
  const PITCH_Z = 0.20;
  const rInner = 0.150;
  const rOuter = 0.212;
  const len = 2.98;
  const maxRecoil = 0.34;
  const rShell = rInner * 0.96;

  const op = addRemoteFireStation(base, -2.26, 0, Math.PI / 2, 5, -0.78, 0);

  const deckY = addYawTurntableDeck(yaw, 0.86, 0.064, MAT.COMPOSITE_ARMOR);
  addPrototype2Carriage(yaw, {
    deckY,
    hullMat: MAT.COMPOSITE_ARMOR,
    trimMat: MAT.ACCENT_PLATE,
    cheekX: 0.56,
    cheekW: 0.16,
    pitchY: PITCH_Y,
    pitchZ: PITCH_Z,
    trailLen: 1.26,
    trailSpreadX: 0.52,
    hasCrate: true,
    hasHydraulics: true,
  });

  for (const s of [-1, 1]) {
    yaw.addRoundedBox(MAT.ACCENT_PLATE, s * 0.655, 0.56, 0.16, 0.036, 0.52, 0.72, 0.008, 2);
    yaw.addRoundedBox(MAT.AMBER_GLOW, s * 0.678, 0.56, 0.26, 0.014, 0.04, 0.24, 0.003, 1);
  }

  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, 1.00, 0.46, -0.04, 0.60, 0.58, 1.00, 0.018, 2);
  yaw.addRoundedBox(MAT.CHASSIS_IRON, 1.00, 0.77, -0.04, 0.62, 0.05, 0.96, 0.010, 1);
  for (let i = 0; i < 2; i++) addArtilleryShell(yaw, 0.84 + i * 0.32, 0.942, -0.04, rShell, 'z', 1);

  addSpurGear(gear, 0, 0, 0, 'x', 0.135, 0.048, 12, MAT.MACHINED_STEEL);

  // AESA radar pedestal mounted outboard of left trail girder (`x = -0.82, z = -0.76`) w/ bolted steel bracket to trail
  yaw.addRoundedBox(MAT.COMPOSITE_ARMOR, -0.82, deckY + 0.48, -0.76, 0.24, 0.96, 0.24, 0.014, 2);
  yaw.addRoundedBox(MAT.CHASSIS_IRON, -0.66, deckY + 0.14, -0.76, 0.26, 0.16, 0.18, 0.008, 1);
  addAesaCounterBatteryRadar(radar);

  const info = addBreechMortarAssembly(pitch, recoil, breech, elevator, rammer, piston, shell, {
    bx: 0,
    by: 0,
    zStart: 0.32,
    maxRecoil,
    rInner,
    rOuter,
    len,
    cradleMat: MAT.COMPOSITE_ARMOR,
    cheekInnerX: 0.48,
    cheekOuterX: 0.64,
    isTwin: false,
  });

  return {
    filename: 'Artillery_level_5_bottom.glb',
    yawPosY: YAW_Y,
    recoilStroke: maxRecoil,
    barrelRecoilNodeIdxs: [4],
    radarNodeIdx: 12,
    skinnedSoldiers: [
      {
        parentNodeIdx: 1,
        x: op.opX,
        y: op.opY,
        z: op.opZ,
        yaw: op.opYaw,
        pose: 'stand_console',
        extras: { role: 'remote_operator', baseYaw: op.opYaw },
      },
    ],
    nodesSpec: [
      { name: 'Tower_Root', children: [1, 2] },
      { name: 'Base_Static', collector: base, translation: [0, 0, 0] },
      { name: 'Turret_Yaw', collector: yaw, translation: [0, YAW_Y, 0], rotation: [0, 0, 0, 1], children: [3, 12, 13] },
      { name: 'Turret_Pitch', collector: pitch, translation: [0, PITCH_Y, PITCH_Z], rotation: MORTAR_PITCH_REST_Q, children: [4, 7, 8, 9, 10] },
      { name: 'Barrel_Recoil', collector: recoil, translation: [0, 0, 0], children: [5, 6, 11], extras: { mortarRecoilStroke: maxRecoil } },
      { name: 'Muzzle_Socket', translation: [0, 0, info.zStart + len] },
      { name: 'Breech_Block', collector: breech, translation: [0, 0, info.breechBlockZ], extras: { openDropY: info.openDropY } },
      { name: 'Rammer_Rod', collector: rammer, translation: [0, 0, info.trayEndZ], extras: { ramStroke: info.ramStroke } },
      { name: 'Rammer_Piston', collector: piston, translation: [0, 0, info.trayEndZ], scale: [1, 1, 0.04] },
      { name: 'Loading_Shell', collector: shell, translation: [0, 0, info.trayMidZ], extras: { loadStroke: info.loadStroke, liftDropY: info.liftDropY } },
      { name: 'Loading_Elevator', collector: elevator, translation: [0, 0, info.trayMidZ], extras: { liftDropY: info.liftDropY } },
      {
        name: 'Eject_Socket',
        translation: [0, 0, info.ejectSocketZ],
        extras: { ejectRight: [0, -0.26, -0.965], ejectUp: [0, 0.965, -0.26], ejectBack: [0, 0, -1], casingStyle: 'breech_vent', casingRadius: rShell, delayedEject: true },
      },
      { name: 'Radar_Spin', collector: radar, translation: [-0.82, deckY + 0.96, -0.76], rotation: [0, 0, 0, 1] },
      { name: 'Feed_Gear', collector: gear, translation: [0.68, 0.64, -0.50], extras: { spinAxis: 'x' } },
    ],
  };
}

// ---------------------------------------------------------------------------
// 5. Consolidated GLB Serializer
// ---------------------------------------------------------------------------
function buildAndWriteMortarGlb(spec) {
  const {
    filename,
    yawPosY,
    nodesSpec,
    radarNodeIdx = null,
    barrelRecoilNodeIdxs,
    recoilStroke = 0.24,
    tampNodeIdx = 3,
    tampDip = -0.024,
    skinnedSoldiers = [],
  } = spec;
  const outPath = resolve(OUT_DIR, filename);
  const imageList = [
    { name: 'chassis_iron.png', mimeType: 'image/png', bytes: PNG_CHASSIS_IRON },
    { name: 'composite_armor.png', mimeType: 'image/png', bytes: PNG_COMPOSITE },
    { name: 'accent_plate.png', mimeType: 'image/png', bytes: PNG_ACCENT_PLATE },
    { name: 'barrel_steel.png', mimeType: 'image/png', bytes: PNG_BARREL_STEEL },
    { name: 'machined_steel.png', mimeType: 'image/png', bytes: PNG_MACHINED_STEEL },
    { name: 'olive_ammo.png', mimeType: 'image/png', bytes: PNG_OLIVE_AMMO },
    { name: 'brass_ammo.png', mimeType: 'image/png', bytes: PNG_BRASS },
    { name: 'mr_cast_iron.png', mimeType: 'image/png', bytes: PNG_MR_CAST_IRON },
    { name: 'mr_armor_worn.png', mimeType: 'image/png', bytes: PNG_MR_ARMOR_WORN },
    { name: 'mr_accent_worn.png', mimeType: 'image/png', bytes: PNG_MR_ACCENT_WORN },
    { name: 'mr_barrel_park.png', mimeType: 'image/png', bytes: PNG_MR_BARREL_PARKERIZED },
    { name: 'mr_machined_worn.png', mimeType: 'image/png', bytes: PNG_MR_MACHINED_WORN },
    { name: 'mr_olive_matte.png', mimeType: 'image/png', bytes: PNG_MR_OLIVE_MATTE },
    { name: 'norm_cast_metal.png', mimeType: 'image/png', bytes: PNG_NORM_CAST_METAL },
    { name: 'norm_barrel_steel.png', mimeType: 'image/png', bytes: PNG_NORM_BARREL_STEEL },
    { name: 'norm_ammo_paint.png', mimeType: 'image/png', bytes: PNG_NORM_AMMO_PAINT },
    { name: 'norm_fabric.png', mimeType: 'image/png', bytes: PNG_NORM_FABRIC },
  ];
  let soldierTexIdx = -1;
  let soldierBackVestTexIdx = -1;
  let soldierBackpackTexIdx = -1;
  let m777SoldierBodyTexIdx = -1;
  let m777SoldierPackTexIdx = -1;
  if (skinnedSoldiers.length > 0 && spec.soldierLodAsset) {
    m777SoldierBodyTexIdx = imageList.length;
    imageList.push({ name: 'soldier_body_atlas.jpg', mimeType: 'image/jpeg', bytes: spec.soldierLodAsset.bodyAtlasBytes });
    m777SoldierPackTexIdx = imageList.length;
    imageList.push({ name: 'soldier_pack_atlas.jpg', mimeType: 'image/jpeg', bytes: spec.soldierLodAsset.packAtlasBytes });
  } else if (skinnedSoldiers.length > 0) {
    soldierTexIdx = imageList.length;
    imageList.push({ name: 'soldier_albedo.png', mimeType: 'image/png', bytes: SOLDIER_ASSET.pngBytes });
    soldierBackVestTexIdx = imageList.length;
    imageList.push({ name: 'soldier_back_vest_albedo.png', mimeType: 'image/png', bytes: SOLDIER_ASSET.backVestPngBytes });
    soldierBackpackTexIdx = imageList.length;
    imageList.push({ name: 'soldier_backpack_albedo.png', mimeType: 'image/png', bytes: SOLDIER_ASSET.backpackPngBytes });
  }
  let m777TexIdx = -1;
  if (spec.m777Asset) {
    m777TexIdx = imageList.length;
    imageList.push({ name: 'm777_albedo.jpg', mimeType: 'image/jpeg', bytes: spec.m777Asset.texBytes[0] });
    imageList.push({ name: 'm777_mr.jpg', mimeType: 'image/jpeg', bytes: spec.m777Asset.texBytes[1] });
    imageList.push({ name: 'm777_norm.jpg', mimeType: 'image/jpeg', bytes: spec.m777Asset.texBytes[2] });
  }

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
          mn[k] = Math.min(mn[k], f32[i + k]);
          mx[k] = Math.max(mx[k], f32[i + k]);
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
  const appendUByte4Acc = (u8) => {
    const bvIdx = appendBV(Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength), 34962);
    accessors.push({ bufferView: bvIdx, componentType: 5121, count: u8.length / 4, type: 'VEC4' });
    return accessors.length - 1;
  };
  const appendMat4Acc = (arr) => {
    const f32 = arr instanceof Float32Array ? arr : new Float32Array(arr);
    const bvIdx = appendBV(Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength));
    accessors.push({ bufferView: bvIdx, componentType: 5126, count: f32.length / 16, type: 'MAT4' });
    return accessors.length - 1;
  };

  const VCOL_RGB = {
    [MAT.CHASSIS_IRON]: [0.028, 0.032, 0.036],
    [MAT.COMPOSITE_ARMOR]: [0.16, 0.18, 0.14],
    [MAT.ACCENT_PLATE]: [0.14, 0.17, 0.10],
    [MAT.BARREL_STEEL]: [0.075, 0.080, 0.088],
    [MAT.MACHINED_STEEL]: [0.22, 0.24, 0.26],
    [MAT.OLIVE_AMMO]: [0.068, 0.102, 0.032],
    [MAT.BRASS]: [0.62, 0.44, 0.14],
    [MAT.BORE]: [0.005, 0.006, 0.008],
    [MAT.RUBBER]: [0.022, 0.024, 0.027],
    [MAT.RADOME]: [0.10, 0.12, 0.15],
    [MAT.PROPELLANT_CHARGE]: [0.82, 0.70, 0.24],
    [MAT.WOOD_PALLET]: [0.44, 0.31, 0.17],
    [MAT.SHELL_SAGE]: [0.22, 0.30, 0.12],
    [MAT.LANYARD_ROPE]: [0.58, 0.50, 0.34],
    [MAT.COPPER_BAND]: [0.68, 0.22, 0.04],
    [MAT.FUZE_TITANIUM]: [0.22, 0.24, 0.26],
    [MAT.YELLOW_BAND]: [0.89, 0.72, 0.08],
    [MAT.ROLE_CHIEF_RED]: [0.72, 0.16, 0.16],
    [MAT.ROLE_GUNNER_YELLOW]: [0.85, 0.68, 0.12],
    [MAT.ROLE_LOADER_BLUE]: [0.18, 0.42, 0.74],
    [MAT.ROLE_CHARGE_TAN]: [0.72, 0.60, 0.34],
    [MAT.ROLE_AMMO_ORANGE]: [0.82, 0.38, 0.10],
  };

  const bakeCollectorToSingleVColPrim = (collector) => {
    const rawPrims = collector.toPrimitiveList();
    if (rawPrims.length === 0) return [];
    let totalVerts = 0;
    let totalIdx = 0;
    for (const pr of rawPrims) {
      totalVerts += pr.pos.length / 3;
      totalIdx += pr.idx.length;
    }
    const pos = new Float32Array(totalVerts * 3);
    const norm = new Float32Array(totalVerts * 3);
    const uv = new Float32Array(totalVerts * 2);
    const col = new Float32Array(totalVerts * 3);
    const idx = new Uint32Array(totalIdx);
    let vOff = 0;
    let iOff = 0;
    for (const pr of rawPrims) {
      const vc = pr.pos.length / 3;
      pos.set(pr.pos, vOff * 3);
      norm.set(pr.norm, vOff * 3);
      uv.set(pr.uv, vOff * 2);
      const rgb = VCOL_RGB[pr.mat] ?? [0.18, 0.20, 0.18];
      for (let v = 0; v < vc; v++) {
        col[(vOff + v) * 3] = rgb[0];
        col[(vOff + v) * 3 + 1] = rgb[1];
        col[(vOff + v) * 3 + 2] = rgb[2];
      }
      for (let k = 0; k < pr.idx.length; k++) {
        idx[iOff + k] = pr.idx[k] + vOff;
      }
      vOff += vc;
      iOff += pr.idx.length;
    }
    return [{
      attributes: {
        POSITION: appendFloatAcc(pos, 'VEC3', 3, true, 34962),
        NORMAL: appendFloatAcc(norm, 'VEC3', 3, false, 34962),
        TEXCOORD_0: appendFloatAcc(uv, 'VEC2', 2, false, 34962),
        COLOR_0: appendFloatAcc(col, 'VEC3', 3, false, 34962),
      },
      indices: appendIndexAcc(idx),
      material: MAT.TACTICAL_VCOL,
      mode: 4,
    }];
  };

  const gltfImages = imageList.map((img) => ({ mimeType: img.mimeType, name: img.name, bufferView: appendBV(img.bytes) }));
  const gltfTextures = gltfImages.map((_, i) => ({ sampler: 0, source: i }));
  const meshes = [];
  const m777NodePendingPrims = [];
  const m777MultiPendingPrims = [];
  const pendingLodChildren = [];
  const gltfNodes = nodesSpec.map((ns, nsIdx) => {
    const out = { name: ns.name };
    if (ns.translation) out.translation = ns.translation;
    if (ns.rotation) out.rotation = ns.rotation;
    if (ns.scale) out.scale = ns.scale;
    if (ns.children) out.children = [...ns.children];
    if (ns.extras) out.extras = ns.extras;
    const prims = [];
    if (ns.m777Parts && spec.m777Asset) {
      for (const pk of ns.m777Parts) {
        for (const [tier, map] of [[0, spec.m777Asset.parts], [1, spec.m777Asset.lod1Parts], [2, spec.m777Asset.lod2Parts]]) {
          const lp = map?.[pk];
          if (!lp) {
            if (tier === 0) throw new Error(`Missing M777 part "${pk}"`);
            continue;
          }
          const lPr = {
            attributes: {
              POSITION: appendFloatAcc(lp.pos, 'VEC3', 3, true, 34962),
              NORMAL: appendFloatAcc(lp.norm, 'VEC3', 3, false, 34962),
              TEXCOORD_0: appendFloatAcc(lp.uv, 'VEC2', 2, false, 34962),
            },
            indices: appendIndexAcc(lp.idx),
            material: -1,
            mode: 4,
          };
          meshes.push({ name: `${ns.name}_LOD${tier}_Mesh`, primitives: [lPr] });
          m777NodePendingPrims.push(lPr);
          pendingLodChildren.push({ parentIdx: nsIdx, name: `${ns.name}_LOD${tier}`, mesh: meshes.length - 1, extras: { lodTier: tier } });
        }
      }
    }
    if (ns.m777MultiParts && spec.m777Asset) {
      const multiPrims = [];
      for (const mk of ns.m777MultiParts) {
        const list = spec.m777Asset.multiParts?.[mk];
        if (!list) throw new Error(`Missing M777 multi-part "${mk}"`);
        for (const mp of list) {
          const mPr = {
            attributes: {
              POSITION: appendFloatAcc(mp.pos, 'VEC3', 3, true, 34962),
              NORMAL: appendFloatAcc(mp.norm, 'VEC3', 3, false, 34962),
              TEXCOORD_0: appendFloatAcc(mp.uv, 'VEC2', 2, false, 34962),
            },
            indices: appendIndexAcc(mp.idx),
            material: mp.matIdx,
            mode: 4,
          };
          multiPrims.push(mPr);
          m777MultiPendingPrims.push(mPr);
        }
      }
      if (ns.hideMultiAtLod2) {
        meshes.push({ name: `${ns.name}_Detail_LOD0_Mesh`, primitives: multiPrims });
        pendingLodChildren.push({ parentIdx: nsIdx, name: `${ns.name}_Detail_LOD0`, mesh: meshes.length - 1, extras: { lodTier: 0 } });
        pendingLodChildren.push({ parentIdx: nsIdx, name: `${ns.name}_Detail_LOD2`, extras: { lodTier: 2 } });
      } else {
        prims.push(...multiPrims);
      }
    }
    if (ns.collector) {
      if (spec.useTacticalVCol && ns.lod2Collector) {
        const l0Prims = bakeCollectorToSingleVColPrim(ns.collector);
        meshes.push({ name: `${ns.name}_Proc_LOD0_Mesh`, primitives: l0Prims });
        pendingLodChildren.push({ parentIdx: nsIdx, name: `${ns.name}_Proc_LOD0`, mesh: meshes.length - 1, extras: { lodTier: 0 } });
        const l2Prims = bakeCollectorToSingleVColPrim(ns.lod2Collector);
        meshes.push({ name: `${ns.name}_Proc_LOD2_Mesh`, primitives: l2Prims });
        pendingLodChildren.push({ parentIdx: nsIdx, name: `${ns.name}_Proc_LOD2`, mesh: meshes.length - 1, extras: { lodTier: 2 } });
      } else if (spec.useTacticalVCol) {
        prims.push(...bakeCollectorToSingleVColPrim(ns.collector));
      } else {
        for (const pr of ns.collector.toPrimitiveList()) {
          prims.push({
            attributes: {
              POSITION: appendFloatAcc(pr.pos, 'VEC3', 3, true, 34962),
              NORMAL: appendFloatAcc(pr.norm, 'VEC3', 3, false, 34962),
              TEXCOORD_0: appendFloatAcc(pr.uv, 'VEC2', 2, false, 34962),
            },
            indices: appendIndexAcc(pr.idx),
            material: pr.mat,
            mode: 4,
          });
        }
      }
    }
    if (prims.length > 0) {
      meshes.push({ name: `${ns.name}_Mesh`, primitives: prims });
      out.mesh = meshes.length - 1;
    }
    return out;
  });
  for (const lc of pendingLodChildren) {
    const lNodeIdx = gltfNodes.length;
    gltfNodes.push({ name: lc.name, ...(lc.mesh !== undefined ? { mesh: lc.mesh } : {}), extras: lc.extras });
    if (!gltfNodes[lc.parentIdx].children) gltfNodes[lc.parentIdx].children = [];
    gltfNodes[lc.parentIdx].children.push(lNodeIdx);
  }
  gltfNodes[2].translation = [0, yawPosY, 0];

  const materials = [
    { name: 'chassis_iron', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 7 }, metallicFactor: 1.0, roughnessFactor: 1.0 }, normalTexture: { index: 13, scale: 0.25 } },
    { name: 'composite_armor', pbrMetallicRoughness: { baseColorTexture: { index: 1 }, metallicRoughnessTexture: { index: 8 }, metallicFactor: 1.0, roughnessFactor: 1.0 }, normalTexture: { index: 13, scale: 0.22 } },
    { name: 'accent_plate', pbrMetallicRoughness: { baseColorTexture: { index: 2 }, metallicRoughnessTexture: { index: 9 }, metallicFactor: 1.0, roughnessFactor: 1.0 }, normalTexture: { index: 13, scale: 0.20 } },
    { name: 'barrel_steel', pbrMetallicRoughness: { baseColorTexture: { index: 3 }, metallicRoughnessTexture: { index: 10 }, metallicFactor: 1.0, roughnessFactor: 1.0 }, normalTexture: { index: 14, scale: 0.24 } },
    { name: 'machined_steel', pbrMetallicRoughness: { baseColorTexture: { index: 4 }, metallicRoughnessTexture: { index: 11 }, metallicFactor: 1.0, roughnessFactor: 1.0 }, normalTexture: { index: 14, scale: 0.18 } },
    { name: 'olive_ammo', pbrMetallicRoughness: { baseColorTexture: { index: 5 }, metallicRoughnessTexture: { index: 12 }, metallicFactor: 1.0, roughnessFactor: 1.0 }, normalTexture: { index: 15, scale: 0.22 } },
    { name: 'brass_ammo', pbrMetallicRoughness: { baseColorTexture: { index: 6 }, metallicFactor: 0.88, roughnessFactor: 0.28 }, normalTexture: { index: 14, scale: 0.14 } },
    { name: 'stencil_amber', pbrMetallicRoughness: { baseColorFactor: [0.36, 0.18, 0.03, 1], metallicFactor: 0.12, roughnessFactor: 0.78 } },
    { name: 'matte_bore_cavity', pbrMetallicRoughness: { baseColorFactor: [0.004, 0.005, 0.007, 1], metallicFactor: 0.04, roughnessFactor: 0.96 } },
    { name: 'rubber_hose', pbrMetallicRoughness: { baseColorFactor: [0.012, 0.014, 0.018, 1], metallicFactor: 0.06, roughnessFactor: 0.88 } },
    { name: 'radar_composite_radome', pbrMetallicRoughness: { baseColorFactor: [0.10, 0.12, 0.15, 1], metallicFactor: 0.10, roughnessFactor: 0.74 } },
    { name: 'uniform_olive', pbrMetallicRoughness: { baseColorFactor: [0.045, 0.056, 0.028, 1], metallicFactor: 0.04, roughnessFactor: 0.92 }, normalTexture: { index: 16, scale: 0.22 } },
    { name: 'uniform_dark', pbrMetallicRoughness: { baseColorFactor: [0.028, 0.032, 0.038, 1], metallicFactor: 0.06, roughnessFactor: 0.86 }, normalTexture: { index: 16, scale: 0.22 } },
    { name: 'operator_skin', pbrMetallicRoughness: { baseColorFactor: [0.52, 0.28, 0.17, 1], metallicFactor: 0.02, roughnessFactor: 0.78 } },
    { name: 'cyan_glow', pbrMetallicRoughness: { baseColorFactor: [0.04, 0.45, 0.72, 1], metallicFactor: 0.20, roughnessFactor: 0.18 }, emissiveFactor: [0.06, 0.52, 0.78] },
    { name: 'amber_glow', pbrMetallicRoughness: { baseColorFactor: [0.85, 0.34, 0.03, 1], metallicFactor: 0.20, roughnessFactor: 0.25 }, emissiveFactor: [0.75, 0.36, 0.04] },
    { name: 'he_yellow_band', pbrMetallicRoughness: { baseColorFactor: [0.76, 0.56, 0.04, 1], metallicFactor: 0.08, roughnessFactor: 0.66 } },
    { name: 'propellant_charge_ring', pbrMetallicRoughness: { baseColorFactor: [0.82, 0.70, 0.24, 1], metallicFactor: 0.02, roughnessFactor: 0.84 } },
    { name: 'traverse_orange', pbrMetallicRoughness: { baseColorFactor: [0.86, 0.24, 0.08, 1], metallicFactor: 0.15, roughnessFactor: 0.58 } },
    { name: 'wood_pallet', pbrMetallicRoughness: { baseColorFactor: [0.44, 0.31, 0.17, 1], metallicFactor: 0.02, roughnessFactor: 0.90 } },
    { name: 'shell_sage', pbrMetallicRoughness: { baseColorFactor: [0.22, 0.30, 0.12, 1], metallicFactor: 0.06, roughnessFactor: 0.64 } },
    { name: 'lanyard_rope', pbrMetallicRoughness: { baseColorFactor: [0.58, 0.50, 0.34, 1], metallicFactor: 0.02, roughnessFactor: 0.94 } },
    { name: 'copper_driving_band', pbrMetallicRoughness: { baseColorFactor: [0.68, 0.22, 0.04, 1], metallicFactor: 0.78, roughnessFactor: 0.32 } },
    { name: 'fuze_titanium', pbrMetallicRoughness: { baseColorFactor: [0.22, 0.24, 0.26, 1], metallicFactor: 0.56, roughnessFactor: 0.40 } },
    { name: 'yellow_nato_band', pbrMetallicRoughness: { baseColorFactor: [0.89, 0.72, 0.08, 1], metallicFactor: 0.05, roughnessFactor: 0.48 } },
    { name: 'role_chief_red', pbrMetallicRoughness: { baseColorFactor: [0.72, 0.16, 0.16, 1], metallicFactor: 0.06, roughnessFactor: 0.65 } },
    { name: 'role_gunner_yellow', pbrMetallicRoughness: { baseColorFactor: [0.85, 0.68, 0.12, 1], metallicFactor: 0.06, roughnessFactor: 0.60 } },
    { name: 'role_loader_blue', pbrMetallicRoughness: { baseColorFactor: [0.18, 0.42, 0.74, 1], metallicFactor: 0.06, roughnessFactor: 0.65 } },
    { name: 'role_charge_tan', pbrMetallicRoughness: { baseColorFactor: [0.72, 0.60, 0.34, 1], metallicFactor: 0.05, roughnessFactor: 0.72 } },
    { name: 'role_ammo_orange', pbrMetallicRoughness: { baseColorFactor: [0.82, 0.38, 0.10, 1], metallicFactor: 0.06, roughnessFactor: 0.62 } },
    { name: 'tactical_vcol', pbrMetallicRoughness: { baseColorFactor: [1.0, 1.0, 1.0, 1], metallicFactor: 0.26, roughnessFactor: 0.60 } },
  ];
  if (spec.m777Asset && m777TexIdx >= 0) {
    const m777BaseMatIdx = materials.length;
    const srcMats = spec.m777Asset.matDefs ?? [];
    for (const sm of srcMats) {
      const copyMat = JSON.parse(JSON.stringify(sm));
      if (copyMat.pbrMetallicRoughness?.baseColorTexture) {
        copyMat.pbrMetallicRoughness.baseColorTexture.index = m777TexIdx;
      }
      if (copyMat.pbrMetallicRoughness?.metallicRoughnessTexture) {
        copyMat.pbrMetallicRoughness.metallicRoughnessTexture.index = m777TexIdx + 1;
      }
      if (copyMat.normalTexture) {
        copyMat.normalTexture.index = m777TexIdx + 2;
      }
      materials.push(copyMat);
    }
    for (const pr of m777NodePendingPrims) pr.material = m777BaseMatIdx;
    for (const pr of m777MultiPendingPrims) pr.material = m777BaseMatIdx + (pr.material >= 0 ? pr.material : 0);
  }

  const skins = [];
  if (skinnedSoldiers.length > 0 && spec.soldierLodAsset) {
    // Optimized 3-LOD 34-bone M777 crew soldiers (1 draw call body + 1 draw call backpack per soldier!)
    const sAsset = spec.soldierLodAsset;
    const bodyAtlasMatIdx = materials.length;
    materials.push({
      name: 'm777_soldier_body_atlas',
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: m777SoldierBodyTexIdx },
        metallicFactor: 0.08,
        roughnessFactor: 0.84,
      },
    });
    const packAtlasMatIdx = materials.length;
    materials.push({
      name: 'm777_soldier_pack_atlas',
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: m777SoldierPackTexIdx },
        metallicFactor: 0.06,
        roughnessFactor: 0.78,
      },
    });
    const sIbmAcc = appendMat4Acc(sAsset.ibm);
    const bodyMeshIdxs = sAsset.lods.map((lod, tier) => {
      const b = lod.body;
      meshes.push({
        name: `Soldier_Skinned_Mesh_LOD${tier}`,
        primitives: [{
          attributes: {
            POSITION: appendFloatAcc(b.pos, 'VEC3', 3, true, 34962),
            NORMAL: appendFloatAcc(b.norm, 'VEC3', 3, false, 34962),
            TEXCOORD_0: appendFloatAcc(b.uv, 'VEC2', 2, false, 34962),
            JOINTS_0: appendUByte4Acc(b.joints),
            WEIGHTS_0: appendFloatAcc(b.weights, 'VEC4', 4, false, 34962),
          },
          indices: appendIndexAcc(b.indices),
          material: bodyAtlasMatIdx,
          mode: 4,
        }],
      });
      return meshes.length - 1;
    });

    // Build per-role single-primitive backpack (+ role strap + Chief radio whip) at LOD0 and LOD1
    const roleAtlasU = {
      m777_chief: 0.54,
      m777_gunner: 0.625,
      m777_loader: 0.708,
      m777_charge: 0.79,
      m777_ammo: 0.875,
    };
    const packMeshByRole = new Map();
    const buildPackWithRole = (roleKey, packData, tier) => {
      const col = createPartMeshCollector();
      col.addRoundedBox(MAT.OLIVE_AMMO, 0.0, 0.18, -0.292, 0.17, 0.036, 0.016, 0.005, 1);
      if (roleKey === 'm777_chief') {
        col.addCylinder(MAT.CHASSIS_IRON, -0.14, 0.30, -0.22, 'y', 0.016, 0.020, 0.10, 8);
        col.addCylinder(MAT.CHASSIS_IRON, -0.14, 0.48, -0.22, 'y', 0.005, 0.009, 0.34, 6);
      }
      const badgePrims = col.toPrimitiveList();
      const swatchU = roleAtlasU[roleKey] ?? 0.54;
      let extraV = 0, extraI = 0;
      for (const bp of badgePrims) { extraV += bp.pos.length / 3; extraI += bp.idx.length; }
      const baseV = packData.pos.length / 3;
      const totV = baseV + extraV;
      const mPos = new Float32Array(totV * 3);
      const mNorm = new Float32Array(totV * 3);
      const mUv = new Float32Array(totV * 2);
      const mIdx = new Uint32Array(packData.indices.length + extraI);
      mPos.set(packData.pos, 0);
      mNorm.set(packData.norm, 0);
      mUv.set(packData.uv, 0);
      mIdx.set(packData.indices, 0);
      let vo = baseV, io = packData.indices.length;
      for (const bp of badgePrims) {
        const vc = bp.pos.length / 3;
        mPos.set(bp.pos, vo * 3);
        mNorm.set(bp.norm, vo * 3);
        const uSw = bp.mat === MAT.CHASSIS_IRON ? 0.96 : swatchU;
        for (let v = 0; v < vc; v++) {
          mUv[(vo + v) * 2] = uSw;
          mUv[(vo + v) * 2 + 1] = 0.78;
        }
        for (let k = 0; k < bp.idx.length; k++) mIdx[io + k] = bp.idx[k] + vo;
        vo += vc; io += bp.idx.length;
      }
      meshes.push({
        name: `Soldier_Backpack_${roleKey}_LOD${tier}`,
        primitives: [{
          attributes: {
            POSITION: appendFloatAcc(mPos, 'VEC3', 3, true, 34962),
            NORMAL: appendFloatAcc(mNorm, 'VEC3', 3, false, 34962),
            TEXCOORD_0: appendFloatAcc(mUv, 'VEC2', 2, false, 34962),
          },
          indices: appendIndexAcc(mIdx),
          material: packAtlasMatIdx,
          mode: 4,
        }],
      });
      return meshes.length - 1;
    };
    for (const roleKey of Object.keys(roleAtlasU)) {
      packMeshByRole.set(roleKey, [
        buildPackWithRole(roleKey, sAsset.lods[0].pack, 0),
        buildPackWithRole(roleKey, sAsset.lods[1].pack, 1),
      ]);
    }

    const hipsRawIdx = sAsset.rawBonesMeta.findIndex((b) => b.parentIdx === -1);
    const spine1RawIdx = sAsset.rawBonesMeta.findIndex((b) => b.name === 'mixamorigSpine1');
    for (const ss of skinnedSoldiers) {
      const rootNodeIdx = gltfNodes.length;
      const meshNodeIdx = rootNodeIdx + 1;
      const lod1BodyNodeIdx = rootNodeIdx + 2;
      const lod2BodyNodeIdx = rootNodeIdx + 3;
      const firstBoneIdx = rootNodeIdx + 4;
      const poseData = SOLDIER_ASSET.poseStand;
      const skinIdx = skins.length;

      gltfNodes.push({
        name: ss.name ?? 'Soldier_Rig_Root',
        translation: [ss.x, ss.y, ss.z],
        rotation: [0, Math.sin(ss.yaw * 0.5), 0, Math.cos(ss.yaw * 0.5)],
        ...(typeof ss.scale === 'number' && ss.scale !== 1 ? { scale: [ss.scale, ss.scale, ss.scale] } : {}),
        children: [meshNodeIdx, lod1BodyNodeIdx, lod2BodyNodeIdx, firstBoneIdx + hipsRawIdx],
        extras: ss.extras || {},
      });
      gltfNodes.push({ name: `${ss.name}_Mesh`, mesh: bodyMeshIdxs[0], skin: skinIdx, extras: { lodTier: 0 } });
      gltfNodes.push({ name: `${ss.name}_Mesh_LOD1`, mesh: bodyMeshIdxs[1], skin: skinIdx, extras: { lodTier: 1 } });
      gltfNodes.push({ name: `${ss.name}_Mesh_LOD2`, mesh: bodyMeshIdxs[2], skin: skinIdx, extras: { lodTier: 2 } });

      const jointIndices = [];
      for (let bi = 0; bi < sAsset.rawBonesMeta.length; bi++) {
        const metaB = sAsset.rawBonesMeta[bi];
        const bNode = { name: metaB.name, translation: poseData.translations[bi], rotation: poseData.rotations[bi] };
        if (metaB.children.length > 0) bNode.children = metaB.children.map((c) => firstBoneIdx + c);
        jointIndices.push(gltfNodes.length);
        gltfNodes.push(bNode);
      }
      const rk = ss.extras?.role ?? 'm777_chief';
      const [bpM0, bpM1] = packMeshByRole.get(rk);
      const bp0Idx = gltfNodes.length;
      gltfNodes.push({ name: 'Soldier_Backpack', mesh: bpM0, extras: { lodTier: 0 } });
      const bp1Idx = gltfNodes.length;
      gltfNodes.push({ name: 'Soldier_Backpack_LOD1', mesh: bpM1, extras: { lodTier: 1 } });
      const spine1Node = gltfNodes[firstBoneIdx + spine1RawIdx];
      if (!spine1Node.children) spine1Node.children = [];
      spine1Node.children.push(bp0Idx, bp1Idx);

      if (!gltfNodes[ss.parentNodeIdx].children) gltfNodes[ss.parentNodeIdx].children = [];
      gltfNodes[ss.parentNodeIdx].children.push(rootNodeIdx);
      skins.push({ name: `${ss.name}_Skin`, inverseBindMatrices: sIbmAcc, skeleton: firstBoneIdx + hipsRawIdx, joints: jointIndices });
    }
  } else if (skinnedSoldiers.length > 0) {
    const soldierMatIdx = materials.length;
    materials.push({
      name: 'soldier_albedo_pbr',
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: soldierTexIdx },
        metallicFactor: 0.08,
        roughnessFactor: 0.84,
      },
    });
    const soldierBackVestMatIdx = materials.length;
    materials.push({
      name: 'soldier_back_vest_pbr',
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: soldierBackVestTexIdx },
        metallicFactor: 0.08,
        roughnessFactor: 0.84,
      },
    });
    const soldierBackpackMatIdx = materials.length;
    materials.push({
      name: 'soldier_backpack_pbr',
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: soldierBackpackTexIdx },
        metallicFactor: 0.06,
        roughnessFactor: 0.78,
      },
    });
    const soldierPackBackMatIdx = materials.length;
    materials.push({
      name: 'soldier_pack_back_pbr',
      pbrMetallicRoughness: {
        baseColorFactor: [0.15, 0.17, 0.19, 1],
        metallicFactor: 0.03,
        roughnessFactor: 0.92,
      },
    });
    const sPosAcc = appendFloatAcc(SOLDIER_ASSET.pos, 'VEC3', 3, true, 34962);
    const sNormAcc = appendFloatAcc(SOLDIER_ASSET.norm, 'VEC3', 3, false, 34962);
    const sUvAcc = appendFloatAcc(SOLDIER_ASSET.uv, 'VEC2', 2, false, 34962);
    const sJoinAcc = appendUByte4Acc(SOLDIER_ASSET.joints);
    const sWAcc = appendFloatAcc(SOLDIER_ASSET.weights, 'VEC4', 4, false, 34962);
    const sIdxAcc = appendIndexAcc(SOLDIER_ASSET.indices);
    const sCapIdxAcc = appendIndexAcc(SOLDIER_ASSET.bodyCapIndices);
    const sIbmAcc = appendMat4Acc(SOLDIER_ASSET.ibm);
    meshes.push({
      name: 'Soldier_Skinned_Mesh',
      primitives: [
        {
          attributes: {
            POSITION: sPosAcc,
            NORMAL: sNormAcc,
            TEXCOORD_0: sUvAcc,
            JOINTS_0: sJoinAcc,
            WEIGHTS_0: sWAcc,
          },
          indices: sIdxAcc,
          material: soldierMatIdx,
          mode: 4,
        },
        {
          attributes: {
            POSITION: sPosAcc,
            NORMAL: sNormAcc,
            TEXCOORD_0: sUvAcc,
            JOINTS_0: sJoinAcc,
            WEIGHTS_0: sWAcc,
          },
          indices: sCapIdxAcc,
          material: soldierBackVestMatIdx,
          mode: 4,
        },
      ],
    });
    const soldierMeshIdx = meshes.length - 1;
    const bpPosAcc = appendFloatAcc(SOLDIER_ASSET.backpack.pos, 'VEC3', 3, true, 34962);
    const bpNormAcc = appendFloatAcc(SOLDIER_ASSET.backpack.norm, 'VEC3', 3, false, 34962);
    const bpUvAcc = appendFloatAcc(SOLDIER_ASSET.backpack.uv, 'VEC2', 2, false, 34962);
    const bpOuterIdxAcc = appendIndexAcc(SOLDIER_ASSET.backpack.outerIndices);
    const bpCapIdxAcc = appendIndexAcc(SOLDIER_ASSET.backpack.capIndices);
    meshes.push({
      name: 'Soldier_Backpack_Mesh',
      primitives: [
        {
          attributes: {
            POSITION: bpPosAcc,
            NORMAL: bpNormAcc,
            TEXCOORD_0: bpUvAcc,
          },
          indices: bpOuterIdxAcc,
          material: soldierBackpackMatIdx,
          mode: 4,
        },
        {
          attributes: {
            POSITION: bpPosAcc,
            NORMAL: bpNormAcc,
            TEXCOORD_0: bpUvAcc,
          },
          indices: bpCapIdxAcc,
          material: soldierPackBackMatIdx,
          mode: 4,
        },
      ],
    });
    const backpackMeshIdx = meshes.length - 1;
    const hipsRawIdx = SOLDIER_ASSET.rawBonesMeta.findIndex((b) => b.parentIdx === -1);
    const spine1RawIdx = SOLDIER_ASSET.rawBonesMeta.findIndex((b) => b.name === 'mixamorigSpine1');
    const headRawIdx = SOLDIER_ASSET.rawBonesMeta.findIndex((b) => b.name === 'mixamorigHead');

    // Role-specific identification badge meshes (front plate patch, rear backpack strip, helmet tabs, Chief radio whip)
    const roleMeshMap = new Map();
    const roleColors = [
      ['m777_chief', MAT.ROLE_CHIEF_RED, true],
      ['m777_gunner', MAT.ROLE_GUNNER_YELLOW, false],
      ['m777_loader', MAT.ROLE_LOADER_BLUE, false],
      ['m777_charge', MAT.ROLE_CHARGE_TAN, false],
      ['m777_ammo', MAT.ROLE_AMMO_ORANGE, false],
    ];
    for (const [roleKey, roleMat, hasRadio] of roleColors) {
      const spCol = createPartMeshCollector();
      spCol.addRoundedBox(roleMat, 0.0, 0.21, 0.225, 0.11, 0.044, 0.018, 0.005, 1);
      spCol.addRoundedBox(roleMat, 0.0, 0.18, -0.292, 0.17, 0.036, 0.016, 0.005, 1);
      if (hasRadio) {
        spCol.addCylinder(MAT.CHASSIS_IRON, -0.14, 0.30, -0.22, 'y', 0.016, 0.020, 0.10, 10);
        spCol.addCylinder(MAT.RUBBER, -0.14, 0.48, -0.22, 'y', 0.005, 0.009, 0.34, 8);
      }
      const spPrims = spCol.toPrimitiveList().map((pr) => ({
        attributes: {
          POSITION: appendFloatAcc(pr.pos, 'VEC3', 3, true, 34962),
          NORMAL: appendFloatAcc(pr.norm, 'VEC3', 3, false, 34962),
          TEXCOORD_0: appendFloatAcc(pr.uv, 'VEC2', 2, false, 34962),
        },
        indices: appendIndexAcc(pr.idx),
        material: pr.mat,
        mode: 4,
      }));
      meshes.push({ name: `Role_Spine_${roleKey}_Mesh`, primitives: spPrims });
      const spineMeshIdx = meshes.length - 1;

      const hdCol = createPartMeshCollector();
      for (const sx of [-1, 1]) {
        hdCol.addRoundedBox(roleMat, sx * 0.162, 0.165, -0.015, 0.022, 0.042, 0.088, 0.005, 1);
      }
      const hdPrims = hdCol.toPrimitiveList().map((pr) => ({
        attributes: {
          POSITION: appendFloatAcc(pr.pos, 'VEC3', 3, true, 34962),
          NORMAL: appendFloatAcc(pr.norm, 'VEC3', 3, false, 34962),
          TEXCOORD_0: appendFloatAcc(pr.uv, 'VEC2', 2, false, 34962),
        },
        indices: appendIndexAcc(pr.idx),
        material: pr.mat,
        mode: 4,
      }));
      meshes.push({ name: `Role_Head_${roleKey}_Mesh`, primitives: hdPrims });
      roleMeshMap.set(roleKey, { spineMeshIdx, headMeshIdx: meshes.length - 1 });
    }

    for (const ss of skinnedSoldiers) {
      const rootNodeIdx = gltfNodes.length;
      const meshNodeIdx = rootNodeIdx + 1;
      const firstBoneIdx = rootNodeIdx + 2;
      const restPoseData =
        ss.pose === 'kneel_ready' || ss.pose === 'stand_load_ready'
          ? (() => {
              // Compute ready pose directly at LV0 crew transform with hands on restPos
              const r = ss.extras?.restPos ?? [0.18, deckY + 0.96, 0.34];
              const mRoot = new THREE.Matrix4()
                .compose(
                  new THREE.Vector3(ss.x, ss.y, ss.z),
                  new THREE.Quaternion(0, Math.sin(ss.yaw * 0.5), 0, Math.cos(ss.yaw * 0.5)),
                  new THREE.Vector3(1, 1, 1),
                )
                .invert();
              const latX = Math.cos(ss.yaw) * 0.048;
              const latZ = -Math.sin(ss.yaw) * 0.048;
              const hL = new THREE.Vector3(r[0] + latX, r[1], r[2] + latZ).applyMatrix4(mRoot);
              const hR = new THREE.Vector3(r[0] - latX, r[1], r[2] - latZ).applyMatrix4(mRoot);
              return ss.pose === 'stand_load_ready'
                ? solveStandLoaderReadyPose(SOLDIER_ASSET.bonesMeta, SOLDIER_ASSET.mocapPoses, {
                    handL: [hL.x, hL.y, hL.z],
                    handR: [hR.x, hR.y, hR.z],
                  })
                : solveKneelReadyPose(SOLDIER_ASSET.bonesMeta, SOLDIER_ASSET.mocapPoses, {
                    handL: [hL.x, hL.y, hL.z],
                    handR: [hR.x, hR.y, hR.z],
                  });
            })()
          : SOLDIER_ASSET.poseStand;
      const poseData = restPoseData;

      gltfNodes.push({
        name: ss.name ?? 'Soldier_Rig_Root',
        translation: [ss.x, ss.y, ss.z],
        rotation: [0, Math.sin(ss.yaw * 0.5), 0, Math.cos(ss.yaw * 0.5)],
        ...(typeof ss.scale === 'number' && ss.scale !== 1 ? { scale: [ss.scale, ss.scale, ss.scale] } : {}),
        children: [meshNodeIdx, firstBoneIdx + hipsRawIdx],
        extras: ss.extras || {},
      });
      gltfNodes.push({
        name: ss.name ? `${ss.name}_Mesh` : 'Soldier_Mesh',
        mesh: soldierMeshIdx,
        skin: skins.length,
      });

      const jointIndices = [];
      for (let bi = 0; bi < SOLDIER_ASSET.rawBonesMeta.length; bi++) {
        const metaB = SOLDIER_ASSET.rawBonesMeta[bi];
        const bNode = {
          name: metaB.name,
          translation: poseData.translations[bi],
          rotation: poseData.rotations[bi],
        };
        if (metaB.children.length > 0) {
          bNode.children = metaB.children.map((c) => firstBoneIdx + c);
        }
        jointIndices.push(gltfNodes.length);
        gltfNodes.push(bNode);
      }
      const bpNodeIdx = gltfNodes.length;
      gltfNodes.push({
        name: 'Soldier_Backpack',
        mesh: backpackMeshIdx,
      });
      const spine1Node = gltfNodes[firstBoneIdx + spine1RawIdx];
      if (!spine1Node.children) spine1Node.children = [];
      spine1Node.children.push(bpNodeIdx);

      const roleTag = ss.extras?.role && roleMeshMap.get(ss.extras.role);
      if (roleTag) {
        const spBadgeIdx = gltfNodes.length;
        gltfNodes.push({ name: `${ss.extras.role}_ChestPackBadge`, mesh: roleTag.spineMeshIdx });
        spine1Node.children.push(spBadgeIdx);
        if (headRawIdx >= 0) {
          const hdBadgeIdx = gltfNodes.length;
          gltfNodes.push({ name: `${ss.extras.role}_HelmetBadge`, mesh: roleTag.headMeshIdx });
          const headNode = gltfNodes[firstBoneIdx + headRawIdx];
          if (!headNode.children) headNode.children = [];
          headNode.children.push(hdBadgeIdx);
        }
      }

      if (!gltfNodes[ss.parentNodeIdx].children) gltfNodes[ss.parentNodeIdx].children = [];
      gltfNodes[ss.parentNodeIdx].children.push(rootNodeIdx);

      skins.push({
        name: ss.name ? `${ss.name}_Skin` : 'Soldier_Skin',
        inverseBindMatrices: sIbmAcc,
        skeleton: firstBoneIdx + hipsRawIdx,
        joints: jointIndices,
      });
    }
  }

  const yawAnimNodeIdx = spec.yawAnimNodeIdx ?? 2;
  const idleYawAmpRad = spec.idleYawAmpRad ?? 32 * DEG;
  const IDLE_DUR = 6.0;
  const IDLE_KEYS = 40;
  const idleTimes = new Float32Array(IDLE_KEYS + 1);
  const idleYawQ = new Float32Array((IDLE_KEYS + 1) * 4);
  const idleRadarQ = new Float32Array((IDLE_KEYS + 1) * 4);
  for (let k = 0; k <= IDLE_KEYS; k++) {
    const u = k / IDLE_KEYS;
    idleTimes[k] = u * IDLE_DUR;
    const ya = Math.sin(u * Math.PI * 2) * idleYawAmpRad;
    const ra = u * Math.PI * 2;
    idleYawQ[k * 4 + 1] = Math.sin(ya * 0.5);
    idleYawQ[k * 4 + 3] = Math.cos(ya * 0.5);
    idleRadarQ[k * 4 + 1] = Math.sin(ra * 0.5);
    idleRadarQ[k * 4 + 3] = Math.cos(ra * 0.5);
  }
  const idleTAcc = appendFloatAcc(idleTimes, 'SCALAR', 1, true);
  const idleSamplers = [{ input: idleTAcc, interpolation: 'LINEAR', output: appendFloatAcc(idleYawQ, 'VEC4', 4, false) }];
  const idleChannels = [{ sampler: 0, target: { node: yawAnimNodeIdx, path: 'rotation' } }];
  if (radarNodeIdx !== null) {
    idleSamplers.push({ input: idleTAcc, interpolation: 'LINEAR', output: appendFloatAcc(idleRadarQ, 'VEC4', 4, false) });
    idleChannels.push({ sampler: 1, target: { node: radarNodeIdx, path: 'rotation' } });
  }

  const FIRE_DUR = 0.35;
  const FIRE_KEYS = 16;
  const fireTimes = new Float32Array(FIRE_KEYS + 1);
  const fireTampT = new Float32Array((FIRE_KEYS + 1) * 3);
  const tampBase = gltfNodes[tampNodeIdx]?.translation ?? [0, 0, 0];
  for (let k = 0; k <= FIRE_KEYS; k++) {
    const u = k / FIRE_KEYS;
    fireTimes[k] = u * FIRE_DUR;
    const env = u <= 0 || u >= 1 ? 0 : Math.pow(Math.sin(u * Math.PI), 0.7);
    fireTampT[k * 3] = tampBase[0];
    fireTampT[k * 3 + 1] = tampBase[1] + tampDip * env; // Only mortar assembly tamps downward — baseplate & turntable stay fixed!
    fireTampT[k * 3 + 2] = tampBase[2];
  }
  const fireTAcc = appendFloatAcc(fireTimes, 'SCALAR', 1, true);
  const fireSamplers = [{ input: fireTAcc, interpolation: 'LINEAR', output: appendFloatAcc(fireTampT, 'VEC3', 3, false) }];
  const fireChannels = [{ sampler: 0, target: { node: tampNodeIdx, path: 'translation' } }];
  for (const bIdx of barrelRecoilNodeIdxs) {
    const baseT = gltfNodes[bIdx].translation;
    const trans = new Float32Array((FIRE_KEYS + 1) * 3);
    for (let k = 0; k <= FIRE_KEYS; k++) {
      const env = Math.sin((k / FIRE_KEYS) * Math.PI);
      trans[k * 3] = baseT[0];
      trans[k * 3 + 1] = baseT[1];
      trans[k * 3 + 2] = baseT[2] - recoilStroke * env;
    }
    fireSamplers.push({ input: fireTAcc, interpolation: 'LINEAR', output: appendFloatAcc(trans, 'VEC3', 3, false) });
    fireChannels.push({ sampler: fireSamplers.length - 1, target: { node: bIdx, path: 'translation' } });
  }

  align4();
  const finalBin = Buffer.concat(chunks);
  const outGltf = {
    asset: { version: '2.0', generator: 'DefenseKit MortarBuilder v4 PBR' },
    scene: 0,
    scenes: [{ name: 'Scene', nodes: [0] }],
    nodes: gltfNodes,
    meshes,
    materials,
    ...(skins.length > 0 ? { skins } : {}),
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
// 6. Build & Self-Validate All 8 Production Mortar GLBs
// ---------------------------------------------------------------------------
const specs = [
  buildLv0Spec(),
  buildLv1Spec(),
  buildLv2Spec(),
  buildLv3Spec(),
  buildLv4TopSpec(),
  buildLv5TopSpec(),
  buildLv4BottomSpec(),
  buildLv5BottomSpec(),
];

const loader = new GLTFLoader();
let validationFailed = false;

for (const sp of specs) {
  const { outGlb } = buildAndWriteMortarGlb(sp);
  const gltf = await loader.parseAsync(outGlb.buffer.slice(outGlb.byteOffset, outGlb.byteOffset + outGlb.byteLength), '');
  gltf.scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(gltf.scene);
  const sz = box.getSize(new THREE.Vector3());
  let tris = 0;
  let lod2Tris = 0;
  let lod0Prims = 0;
  gltf.scene.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const t = o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3;
    const tier = o.userData?.lodTier ?? 0;
    if (tier === 0) {
      tris += t;
      lod0Prims += 1;
      if (!o.name.includes('_LOD1') && !o.name.includes('_LOD2') && !o.name.includes('Backpack')) lod2Tris += o.name.startsWith('Soldier') ? 0 : t;
    } else if (tier === 2) {
      lod2Tris += t;
    }
  });
  // Subtract raw LOD0 M777 gun base parts from lod2Tris estimate for clean console summary
  if (sp.filename === 'Artillery_level_1.glb') {
    let realLod2 = 0;
    gltf.scene.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      const t = o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3;
      const tier = o.userData?.lodTier ?? 0;
      const hasSiblingLod2 = Boolean(o.parent?.children?.some((c) => c.userData?.lodTier === 2));
      if (tier === 2 || (tier === 0 && !hasSiblingLod2 && !o.name.includes('Backpack'))) realLod2 += t;
    });
    lod2Tris = realLod2;
  }

  // Check grounding (`minY`) and animation clips (`2`)
  if (box.min.y < -0.0005 || box.min.y > 0.002) {
    console.error(`ERROR ${sp.filename}: minY=${box.min.y.toFixed(4)} out of [0, 0.002]`);
    validationFailed = true;
  }
  if (gltf.animations.length !== 2) {
    console.error(`ERROR ${sp.filename}: expected 2 clips, got ${gltf.animations.length}`);
    validationFailed = true;
  }

  // Check 360-degree Turret_Yaw sweep clearance (rigid gun hardware vs ground base; crewmen stand at ground level)
  const yawObj = gltf.scene.getObjectByName('Turret_Yaw');
  let maxSwingR = 0;
  let maxLowSwingR = 0;
  let maxHardwareLowSwingR = 0;
  if (yawObj) {
    const v = new THREE.Vector3();
    yawObj.traverse((child) => {
      if (!child.isMesh || !child.geometry) return;
      const pos = child.geometry.attributes.position;
      child.updateMatrixWorld(true);
      if (child.isSkinnedMesh && child.skeleton) child.skeleton.update();
      for (let i = 0; i < pos.count; i++) {
        if (child.isSkinnedMesh) child.getVertexPosition(i, v).applyMatrix4(child.matrixWorld);
        else v.fromBufferAttribute(pos, i).applyMatrix4(child.matrixWorld);
        const r = Math.hypot(v.x, v.z);
        if (v.y < 1.78 && r > maxSwingR) maxSwingR = r;
        if (v.y < 0.78 && r > maxLowSwingR) maxLowSwingR = r;
        if (!child.isSkinnedMesh && v.y >= 0.105 && v.y < 0.78 && r > maxHardwareLowSwingR) maxHardwareLowSwingR = r;
      }
    });
  }

  // Validate rigged 34-bone SkinnedMesh Soldier(s) across ALL 8 GLBs + LV0/LV1 manual crewed rigs / LV2-LV5 autoloaders
  const soldierSkins = [];
  const rigRoots = [];
  gltf.scene.traverse((o) => {
    if (o.isSkinnedMesh && (o.userData?.lodTier ?? 0) === 0) soldierSkins.push(o);
    if (o.name?.startsWith('Soldier_Rig') && !o.name.includes('_Mesh')) rigRoots.push(o);
  });
  const expectedSoldiers = sp.filename === 'Artillery_level_1.glb' ? 5 : 1;
  if (rigRoots.length !== expectedSoldiers || soldierSkins.length < expectedSoldiers || soldierSkins.some((sm) => sm.skeleton?.bones?.length !== 34)) {
    console.error(`ERROR ${sp.filename}: expected ${expectedSoldiers} rigged 34-bone Soldier(s), got roots=${rigRoots.length}, meshes=${soldierSkins.length}`);
    validationFailed = true;
  }

  if (sp.filename === 'Artillery_level_0.glb') {
    if (!gltf.scene.getObjectByName('Crew_Shell')) {
      console.error(`ERROR ${sp.filename}: missing Crew_Shell node`);
      validationFailed = true;
    }
  } else if (sp.filename === 'Artillery_level_1.glb') {
    for (const reqName of [
      'WORLD_STATIC',
      'ROTATING_GUN',
      'trails_and_spades',
      'baseplate_and_traverse_ring',
      'wheels',
      'ammo_stack_static',
      'upper_carriage',
      'cradle',
      'barrel_group',
      'recoil_cylinders_and_equilibrators',
      'loading_tray_linkage',
      'Tray_Bracket_Static',
      'Tray_Arm_Front',
      'Tray_Arm_Rear',
      'Tray_Platform',
      'Tray_Shell_Socket',
      'Tray_Hydraulic_Cyl',
      'Tray_Hydraulic_Rod',
      'Tray_Lever',
      'Tray_Lever_Socket',
      'breech_cover',
      'Cover_Handle',
      'Cover_Handle_Socket',
      'Firing_Bar',
      'Firing_Bar_Anchor',
      'Firing_Pin',
      'Equilibrator_Rod_L',
      'Equilibrator_Rod_R',
      'Spade_Socket_L',
      'Spade_Socket_R',
      'Traverse_Wheel',
      'Traverse_Pinion',
      'Elevation_Wheel',
      'Elevation_Wheel_R',
      'Breech_Lanyard_Lug',
      'Lanyard_Cord',
      'Lanyard_Handle',
      'Crew_Shell',
      'Propellant_Charge',
      'Rammer_Pole',
      'Soldier_Rig_Chief',
      'Soldier_Rig_Gunner',
      'Soldier_Rig_Loader',
      'Soldier_Rig_Charge',
      'Soldier_Rig_Ammo',
    ]) {
      if (!gltf.scene.getObjectByName(reqName)) {
        console.error(`ERROR ${sp.filename}: missing M777 node ${reqName}`);
        validationFailed = true;
      }
    }
    const towerObj = gltf.scene.getObjectByName('Tower_Root') ?? gltf.scene;
    const worldStaticObj = gltf.scene.getObjectByName('WORLD_STATIC');
    const rotatingGunObj = gltf.scene.getObjectByName('ROTATING_GUN');
    const trailsObj = gltf.scene.getObjectByName('trails_and_spades');
    const baseRingObj = gltf.scene.getObjectByName('baseplate_and_traverse_ring');
    const wheelsObj = gltf.scene.getObjectByName('wheels');
    const ammoStaticObj = gltf.scene.getObjectByName('ammo_stack_static');
    const upperObj = gltf.scene.getObjectByName('upper_carriage');
    const cradleObj = gltf.scene.getObjectByName('cradle');
    const barrelObj = gltf.scene.getObjectByName('barrel_group');
    const cylsObj = gltf.scene.getObjectByName('recoil_cylinders_and_equilibrators');
    const trayLinkObj = gltf.scene.getObjectByName('loading_tray_linkage');
    const coverObj = gltf.scene.getObjectByName('breech_cover');
    if (worldStaticObj?.parent !== towerObj || rotatingGunObj?.parent !== towerObj) {
      console.error(`ERROR ${sp.filename}: WORLD_STATIC and ROTATING_GUN must be direct children of Tower_Root`);
      validationFailed = true;
    }
    if (
      trailsObj?.parent !== worldStaticObj ||
      baseRingObj?.parent !== worldStaticObj ||
      wheelsObj?.parent !== worldStaticObj ||
      ammoStaticObj?.parent !== worldStaticObj
    ) {
      console.error(`ERROR ${sp.filename}: trails_and_spades, baseplate_and_traverse_ring, wheels, and ammo_stack_static must be direct children of WORLD_STATIC`);
      validationFailed = true;
    }
    if (
      upperObj?.parent !== rotatingGunObj ||
      cradleObj?.parent !== upperObj ||
      barrelObj?.parent !== cradleObj ||
      cylsObj?.parent !== cradleObj ||
      trayLinkObj?.parent !== cradleObj ||
      coverObj?.parent !== cradleObj
    ) {
      console.error(`ERROR ${sp.filename}: invalid ROTATING_GUN -> upper_carriage -> cradle -> barrel_group/recoil_cylinders/loading_tray_linkage/breech_cover hierarchy`);
      validationFailed = true;
    }
    for (const rRoot of rigRoots) {
      if (rRoot.parent !== worldStaticObj) {
        console.error(`ERROR ${sp.filename}: ${rRoot.name} must be direct child of WORLD_STATIC (never parented to ROTATING_GUN/upper_carriage)`);
        validationFailed = true;
      }
    }
    if (sz.z < 9.0) {
      console.error(`ERROR ${sp.filename}: M777 length too small (${sz.z.toFixed(2)}m < 9.0m real 1:1 scale)`);
      validationFailed = true;
    }
  } else {
    const pitchObj = gltf.scene.getObjectByName('Turret_Pitch');
    if (pitchObj) {
      const pitchLocalBox = new THREE.Box3();
      for (const ch of pitchObj.children) {
        if (!ch.isMesh || !ch.geometry) continue;
        ch.geometry.computeBoundingBox();
        if (ch.geometry.boundingBox) pitchLocalBox.union(ch.geometry.boundingBox);
      }
      if (pitchLocalBox.isEmpty() || pitchLocalBox.min.z > -0.10 || pitchLocalBox.max.z < 0.45 || pitchLocalBox.max.x - pitchLocalBox.min.x < 0.40) {
        console.error(
          `ERROR ${sp.filename}: Turret_Pitch cradle/trunnion does not span solidly across z=0 (${pitchLocalBox.min.z.toFixed(2)}..${pitchLocalBox.max.z.toFixed(2)}, w=${(pitchLocalBox.max.x - pitchLocalBox.min.x).toFixed(2)})`,
        );
        validationFailed = true;
      }
    }
    const yawTopY = (sp.nodesSpec[2]?.translation?.[1] ?? 0.3) + 0.07;
    const suffixes = gltf.scene.getObjectByName('Breech_Block_L') ? ['_L', '_R'] : [''];
    for (const sfx of suffixes) {
      const br = gltf.scene.getObjectByName(`Breech_Block${sfx}`);
      const el = gltf.scene.getObjectByName(`Loading_Elevator${sfx}`);
      const sh = gltf.scene.getObjectByName(`Loading_Shell${sfx}`);
      if (!br || !el || !sh) {
        console.error(`ERROR ${sp.filename}: missing breech/elevator/shell for suffix "${sfx}"`);
        validationFailed = true;
        continue;
      }
      if (typeof el.userData?.liftDropY !== 'number' || el.userData.liftDropY >= 0) {
        console.error(`ERROR ${sp.filename}: Loading_Elevator${sfx} invalid liftDropY=${el.userData?.liftDropY}`);
        validationFailed = true;
      }
      const elBaseY = el.position.y;
      for (const poseY of [elBaseY, elBaseY + (el.userData?.liftDropY ?? -0.2)]) {
        el.position.y = poseY;
        gltf.scene.updateMatrixWorld(true);
        const eb = new THREE.Box3().setFromObject(el);
        if (eb.min.y < yawTopY + 0.06) {
          console.error(`ERROR ${sp.filename}: Loading_Elevator${sfx} minY=${eb.min.y.toFixed(3)} too close to turntable y=${yawTopY.toFixed(3)}`);
          validationFailed = true;
        }
      }
      el.position.y = elBaseY;
      gltf.scene.updateMatrixWorld(true);
    }
  }

  // Find remote station above-cable inner X edge (`y >= 0.10`, `|z| < 0.52`, skinned-aware)
  const baseObj = gltf.scene.getObjectByName('Base_Static');
  let stationInnerX = -Infinity;
  if (baseObj && sp.filename !== 'Artillery_level_0.glb' && sp.filename !== 'Artillery_level_1.glb') {
    const v = new THREE.Vector3();
    baseObj.traverse((child) => {
      if (!child.isMesh || !child.geometry) return;
      const pos = child.geometry.attributes.position;
      child.updateMatrixWorld(true);
      if (child.isSkinnedMesh && child.skeleton) child.skeleton.update();
      for (let i = 0; i < pos.count; i++) {
        if (child.isSkinnedMesh) child.getVertexPosition(i, v).applyMatrix4(child.matrixWorld);
        else v.fromBufferAttribute(pos, i).applyMatrix4(child.matrixWorld);
        // Check console / blast shield / operator above floor-cable level (`v.y >= 0.10`)
        if (v.y >= 0.10 && Math.abs(v.z) < 0.52 && v.x < -0.90 && v.x > stationInnerX) {
          stationInnerX = v.x;
        }
      }
    });
    const clearance = Math.abs(stationInnerX) - maxSwingR;
    if (stationInnerX > -Infinity && clearance < 0.08) {
      console.error(`ERROR ${sp.filename}: 360° yaw swing r=${maxSwingR.toFixed(3)} clips station edge x=${stationInnerX.toFixed(3)} (gap=${clearance.toFixed(3)})`);
      validationFailed = true;
    }
  }

  const gapStr = stationInnerX > -Infinity ? ` | yawGap=${(Math.abs(stationInnerX) - maxSwingR).toFixed(3)}m` : '';
  const lodInfo = sp.filename === 'Artillery_level_1.glb' ? ` (LOD2=${lod2Tris}, prims=${lod0Prims})` : '';
  console.log(
    `Built ${sp.filename.padEnd(23)} ${(outGlb.length / 1048576).toFixed(2)} MB | ${String(tris).padStart(6)} tris${lodInfo} | clips=${gltf.animations.length} | bbox [${sz.x.toFixed(2)}w x ${sz.y.toFixed(2)}h x ${sz.z.toFixed(2)}l] minY=${box.min.y.toFixed(4)}${gapStr}`,
  );
}

if (validationFailed) {
  process.exit(1);
}
