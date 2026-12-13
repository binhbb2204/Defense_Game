/**
 * 34-Bone Mixamo SkinnedMesh Transfer & Normalizer for `Soldier.glb`
 *
 * Preserves original `Soldier.glb` as `Soldier.glb.bak`, transfers the exact 34-bone
 * Mixamo skeleton (`mixamorig*`) and vertex weights (`JOINTS_0`, `WEIGHTS_0`) 1-to-1 from
 * `Jumping Down.fbx`, normalizes height to 1.700 m (feet at y = 0.0000), bakes clean
 * "Idle" and "Mortar_Reload" clips, writes `Soldier.glb`, and validates with GLTFLoader.
 *
 * Usage:
 *   pnpm rig:mortar-soldier
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';
import {
  buildSoldierBonesMeta,
  solveKneelReadyPose,
  solveMortarReloadKeyframe,
  solveStandConsolePose,
} from './soldier-pose-math.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BAK_GLB = resolve(__dirname, 'Soldier.glb.bak');
const OUTPUT_GLB = resolve(__dirname, 'Soldier.glb');
const FBX_PATH = resolve(__dirname, 'Jumping Down.fbx');
const KNEEL_FBX_PATH = resolve(__dirname, 'Rifle Kneel Idle.fbx');
const AGONY_FBX_PATH = resolve(__dirname, 'Agony.fbx');
const THREE_ROOT = resolve(__dirname, '../../../../apps/client/node_modules/three');

function isGlbRigged(path) {
  if (!existsSync(path)) return false;
  const buf = readFileSync(path);
  if (buf.length < 20 || buf.readUInt32LE(0) !== 0x46546c67) return false;
  const jLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jLen).toString('utf8'));
  return Array.isArray(gltf.skins) && gltf.skins.length > 0;
}

if (!existsSync(BAK_GLB)) {
  copyFileSync(OUTPUT_GLB, BAK_GLB);
  console.log('Backed up untouched source Soldier.glb -> Soldier.glb.bak');
} else if (existsSync(OUTPUT_GLB) && !isGlbRigged(OUTPUT_GLB)) {
  const prevBak = resolve(__dirname, 'Soldier.glb.prev.bak');
  copyFileSync(BAK_GLB, prevBak);
  copyFileSync(OUTPUT_GLB, BAK_GLB);
  console.log('Detected new unrigged Soldier.glb -> archived old backup to Soldier.glb.prev.bak and refreshed Soldier.glb.bak');
}

const THREE = await import(pathToFileURL(resolve(THREE_ROOT, 'build/three.module.js')).href);
const { FBXLoader } = await import(pathToFileURL(resolve(THREE_ROOT, 'examples/jsm/loaders/FBXLoader.js')).href);
const { GLTFLoader } = await import(pathToFileURL(resolve(THREE_ROOT, 'examples/jsm/loaders/GLTFLoader.js')).href);

// ---------------------------------------------------------------------------
// 1. Parse Untouched Soldier.glb.bak & Jumping Down.fbx
// ---------------------------------------------------------------------------
const srcBuf = readFileSync(BAK_GLB);
if (srcBuf.readUInt32LE(0) !== 0x46546c67) {
  throw new Error('Soldier.glb.bak is not a valid glTF 2.0 binary file');
}
const jsonLen = srcBuf.readUInt32LE(12);
const srcGltf = JSON.parse(srcBuf.subarray(20, 20 + jsonLen).toString('utf8'));
const binOff = 20 + jsonLen;
const binLen = srcBuf.readUInt32LE(binOff);
const srcBin = Buffer.from(srcBuf.subarray(binOff + 8, binOff + 8 + binLen));

const srcPrim = srcGltf.meshes[0].primitives[0];
const readAcc = (accIdx) => {
  const acc = srcGltf.accessors[accIdx];
  const bv = srcGltf.bufferViews[acc.bufferView];
  const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const comps = acc.type === 'VEC3' ? 3 : acc.type === 'VEC2' ? 2 : acc.type === 'VEC4' ? 4 : 1;
  if (acc.componentType === 5126) return new Float32Array(srcBin.buffer, srcBin.byteOffset + off, acc.count * comps);
  if (acc.componentType === 5125) return new Uint32Array(srcBin.buffer, srcBin.byteOffset + off, acc.count * comps);
  if (acc.componentType === 5123) return new Uint16Array(srcBin.buffer, srcBin.byteOffset + off, acc.count * comps);
  throw new Error(`Unsupported componentType ${acc.componentType}`);
};

const rawPos = readAcc(srcPrim.attributes.POSITION);
const rawNorm = readAcc(srcPrim.attributes.NORMAL);
const rawUv = readAcc(srcPrim.attributes.TEXCOORD_0);
const rawIdx = readAcc(srcPrim.indices);
const vertCount = srcGltf.accessors[srcPrim.attributes.POSITION].count;

const imgBv = srcGltf.bufferViews[srcGltf.images[0].bufferView];
const pngBytes = Buffer.from(srcBin.subarray(imgBv.byteOffset || 0, (imgBv.byteOffset || 0) + imgBv.byteLength));

const fbxBuf = readFileSync(FBX_PATH);
const fbx = new FBXLoader().parse(fbxBuf.buffer.slice(fbxBuf.byteOffset, fbxBuf.byteOffset + fbxBuf.byteLength), '');
fbx.updateMatrixWorld(true);
let fbxMesh = null;
fbx.traverse((o) => {
  if (o.isSkinnedMesh && !fbxMesh) fbxMesh = o;
});
if (!fbxMesh || !fbxMesh.skeleton) {
  throw new Error('Could not find SkinnedMesh + Skeleton in Jumping Down.fbx');
}

const fbxPos = fbxMesh.geometry.attributes.position.array;
const fbxSI = fbxMesh.geometry.attributes.skinIndex.array;
const fbxSW = fbxMesh.geometry.attributes.skinWeight.array;
// ---------------------------------------------------------------------------
// 2. Transfer JOINTS_0 / WEIGHTS_0 (1-to-1 Exact OR Region-Aware k-NN) & Normalize to 1.70 m
// ---------------------------------------------------------------------------
const posMin = srcGltf.accessors[srcPrim.attributes.POSITION].min;
const posMax = srcGltf.accessors[srcPrim.attributes.POSITION].max;
const MESH_SCALE = 1.70 / (posMax[1] - posMin[1]);
const MESH_Y_SHIFT = -posMin[1];
const MESH_CX = (posMin[0] + posMax[0]) * 0.5;
const MESH_CZ = (posMin[2] + posMax[2]) * 0.5;

const normPos = new Float32Array(vertCount * 3);
for (let i = 0; i < vertCount; i++) {
  normPos[i * 3] = (rawPos[i * 3] - MESH_CX) * MESH_SCALE;
  normPos[i * 3 + 1] = (rawPos[i * 3 + 1] + MESH_Y_SHIFT) * MESH_SCALE;
  normPos[i * 3 + 2] = (rawPos[i * 3 + 2] - MESH_CZ) * MESH_SCALE;
}

let fbxMinX = Infinity, fbxMaxX = -Infinity;
let fbxMinY = Infinity, fbxMaxY = -Infinity;
let fbxMinZ = Infinity, fbxMaxZ = -Infinity;
const fbxVertCount = fbxPos.length / 3;
for (let k = 0; k < fbxVertCount; k++) {
  const fx = fbxPos[k * 3];
  const fy = fbxPos[k * 3 + 1];
  const fz = fbxPos[k * 3 + 2];
  if (fx < fbxMinX) fbxMinX = fx;
  if (fx > fbxMaxX) fbxMaxX = fx;
  if (fy < fbxMinY) fbxMinY = fy;
  if (fy > fbxMaxY) fbxMaxY = fy;
  if (fz < fbxMinZ) fbxMinZ = fz;
  if (fz > fbxMaxZ) fbxMaxZ = fz;
}
const FBX_SCALE = 1.70 / (fbxMaxY - fbxMinY);
const FBX_Y_SHIFT = -fbxMinY;
const FBX_CX = (fbxMinX + fbxMaxX) * 0.5;
const FBX_CZ = (fbxMinZ + fbxMaxZ) * 0.5;
const SCALE = FBX_SCALE;
const Y_SHIFT = FBX_Y_SHIFT;

const fbxHalfW = Math.max(Math.abs(fbxMinX - FBX_CX), Math.abs(fbxMaxX - FBX_CX)) * FBX_SCALE;
const meshHalfW = Math.max(Math.abs(posMin[0] - MESH_CX), Math.abs(posMax[0] - MESH_CX)) * MESH_SCALE;
const armSpanScaleX = fbxHalfW / Math.max(0.1, meshHalfW);

const sk = fbxMesh.skeleton;
const isExactFbxTopo = rawIdx.length === fbxVertCount;
let maxPosDiff = 0;
let meanNnDist = 0;
let maxNnDist = 0;
const joints0 = new Uint8Array(vertCount * 4);
const weights0 = new Float32Array(vertCount * 4);

if (isExactFbxTopo) {
  const assigned = new Uint8Array(vertCount);
  for (let k = 0; k < rawIdx.length; k++) {
    const vi = rawIdx[k];
    const d = Math.max(
      Math.abs(rawPos[vi * 3] - fbxPos[k * 3]),
      Math.abs(rawPos[vi * 3 + 1] - fbxPos[k * 3 + 1]),
      Math.abs(rawPos[vi * 3 + 2] - fbxPos[k * 3 + 2]),
    );
    if (d > maxPosDiff) maxPosDiff = d;
    if (assigned[vi]) continue;
    assigned[vi] = 1;

    const base = vi * 4;
    const kBase = k * 4;
    let wSum = 0;
    for (let j = 0; j < 4; j++) {
      const ji = Math.round(fbxSI[kBase + j]);
      const w = Math.max(0, fbxSW[kBase + j]);
      joints0[base + j] = ji;
      weights0[base + j] = w;
      wSum += w;
    }
    if (wSum > 1e-6) {
      for (let j = 0; j < 4; j++) weights0[base + j] /= wSum;
    } else {
      joints0[base] = 0;
      weights0[base] = 1;
    }
  }
  if (maxPosDiff > 1e-4) {
    throw new Error(`Mesh geometry mismatch maxPosDiff=${maxPosDiff}`);
  }
} else {
  const boneRegion = sk.bones.map((b) => {
    const n = b.name;
    if (/Head|Neck/.test(n)) return 'head';
    if (/Left(Shoulder|Arm|ForeArm|Hand)/.test(n)) return 'armL';
    if (/Right(Shoulder|Arm|ForeArm|Hand)/.test(n)) return 'armR';
    if (/Left(UpLeg|Leg|Foot|Toe)/.test(n)) return 'legL';
    if (/Right(UpLeg|Leg|Foot|Toe)/.test(n)) return 'legR';
    return 'torso';
  });

  // Deduplicate normalized FBX vertices & index in a 3D spatial hash grid
  const fbxMap = new Map();
  const fbxVerts = [];
  const CELL = 0.05;
  const grid = new Map();
  for (let k = 0; k < fbxVertCount; k++) {
    const x = (fbxPos[k * 3] - FBX_CX) * FBX_SCALE;
    const y = (fbxPos[k * 3 + 1] + FBX_Y_SHIFT) * FBX_SCALE;
    const z = (fbxPos[k * 3 + 2] - FBX_CZ) * FBX_SCALE;
    const uKey = `${Math.round(x * 2000)},${Math.round(y * 2000)},${Math.round(z * 2000)}`;
    if (fbxMap.has(uKey)) continue;
    const kBase = k * 4;
    const j0 = Math.round(fbxSI[kBase]), j1 = Math.round(fbxSI[kBase + 1]), j2 = Math.round(fbxSI[kBase + 2]), j3 = Math.round(fbxSI[kBase + 3]);
    const w0 = Math.max(0, fbxSW[kBase]), w1 = Math.max(0, fbxSW[kBase + 1]), w2 = Math.max(0, fbxSW[kBase + 2]), w3 = Math.max(0, fbxSW[kBase + 3]);
    let domJ = j0, domW = w0;
    if (w1 > domW) { domW = w1; domJ = j1; }
    if (w2 > domW) { domW = w2; domJ = j2; }
    if (w3 > domW) { domW = w3; domJ = j3; }
    const vObj = { x, y, z, j: [j0, j1, j2, j3], w: [w0, w1, w2, w3], region: boneRegion[domJ] || 'torso' };
    const idx = fbxVerts.length;
    fbxVerts.push(vObj);
    fbxMap.set(uKey, idx);

    const gKey = `${Math.floor(x / CELL)},${Math.floor(y / CELL)},${Math.floor(z / CELL)}`;
    let bucket = grid.get(gKey);
    if (!bucket) {
      bucket = [];
      grid.set(gKey, bucket);
    }
    bucket.push(vObj);
  }

  const K_NN = 6;
  const best = new Array(K_NN);
  const wAcc = new Map();
  let sumNnDist = 0;

  for (let i = 0; i < vertCount; i++) {
    const x = normPos[i * 3];
    const y = normPos[i * 3 + 1];
    const z = normPos[i * 3 + 2];
    const qx = Math.abs(x) > 0.22 && y > 1.05 ? x * armSpanScaleX : x;
    const qy = y;
    const qz = z;

    let allowedArr;
    if (y < 0.70) {
      if (x > 0.015) allowedArr = ['legL'];
      else if (x < -0.015) allowedArr = ['legR'];
      else allowedArr = ['legL', 'legR', 'torso'];
    } else if (y < 1.05) {
      allowedArr = ['torso'];
      if (x >= -0.04) allowedArr.push('legL');
      if (x <= 0.04) allowedArr.push('legR');
    } else if (y >= 1.42) {
      allowedArr = ['head', 'torso'];
    } else if (x > 0.26) {
      allowedArr = x < 0.32 ? ['armL', 'torso'] : ['armL'];
    } else if (x < -0.26) {
      allowedArr = x > -0.32 ? ['armR', 'torso'] : ['armR'];
    } else {
      allowedArr = ['torso', 'head'];
      if (x >= -0.05) allowedArr.push('armL');
      if (x <= 0.05) allowedArr.push('armR');
    }
    const allowed = new Set(allowedArr);

    const gcx = Math.floor(qx / CELL);
    const gcy = Math.floor(qy / CELL);
    const gcz = Math.floor(qz / CELL);

    let count = 0;
    const consider = (cand) => {
      const dx = cand.x - qx;
      const dy = cand.y - qy;
      const dz = cand.z - qz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (count < K_NN) {
        best[count++] = { d2, cand };
        if (count === K_NN) best.sort((a, b) => a.d2 - b.d2);
      } else if (d2 < best[K_NN - 1].d2) {
        best[K_NN - 1] = { d2, cand };
        best.sort((a, b) => a.d2 - b.d2);
      }
    };

    for (const r of [1, 2, 4, 8]) {
      count = 0;
      for (let ox = -r; ox <= r; ox++) {
        for (let oy = -r; oy <= r; oy++) {
          for (let oz = -r; oz <= r; oz++) {
            const bucket = grid.get(`${gcx + ox},${gcy + oy},${gcz + oz}`);
            if (!bucket) continue;
            for (let b = 0; b < bucket.length; b++) {
              const cand = bucket[b];
              if (allowed.has(cand.region)) consider(cand);
            }
          }
        }
      }
      if (count >= K_NN) break;
    }
    if (count < K_NN) {
      for (let b = 0; b < fbxVerts.length; b++) {
        const cand = fbxVerts[b];
        if (allowed.has(cand.region)) consider(cand);
      }
    }

    const nearestD = Math.sqrt(best[0].d2);
    sumNnDist += nearestD;
    if (nearestD > maxNnDist) maxNnDist = nearestD;

    wAcc.clear();
    for (let k = 0; k < count; k++) {
      const { d2, cand } = best[k];
      const idw = 1 / (d2 + 1e-6);
      for (let b = 0; b < 4; b++) {
        const bw = cand.w[b] * idw;
        if (bw > 1e-8) {
          const bj = cand.j[b];
          wAcc.set(bj, (wAcc.get(bj) || 0) + bw);
        }
      }
    }
    const top = [...wAcc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
    while (top.length < 4) top.push([0, 0]);
    let wSum = top[0][1] + top[1][1] + top[2][1] + top[3][1];
    if (wSum < 1e-6) {
      top[0] = [0, 1];
      wSum = 1;
    }
    const base = i * 4;
    for (let b = 0; b < 4; b++) {
      joints0[base + b] = top[b][0];
      weights0[base + b] = top[b][1] / wSum;
    }
  }
  meanNnDist = sumNnDist / Math.max(1, vertCount);
  console.log(`Transferred 34-bone weights via region-aware k-NN (${fbxVerts.length} unique FBX verts -> ${vertCount} Soldier verts): meanNN=${meanNnDist.toFixed(4)}m maxNN=${maxNnDist.toFixed(4)}m armSpanScaleX=${armSpanScaleX.toFixed(3)}`);
}

// ---------------------------------------------------------------------------
// 3. Extract 34 Skinned Bones & Split Standalone Rigid Soldier_Backpack Mesh
// ---------------------------------------------------------------------------
const spineBoneIdx = sk.bones.findIndex((b) => b.name === 'mixamorigSpine');
const spine1BoneIdx = sk.bones.findIndex((b) => b.name === 'mixamorigSpine1');
const spine2BoneIdx = sk.bones.findIndex((b) => b.name === 'mixamorigSpine2');
if (spineBoneIdx < 0 || spine1BoneIdx < 0 || spine2BoneIdx < 0) {
  throw new Error('Could not find mixamorigSpine/Spine1/Spine2 bones for rigid backpack split');
}
const boneIdxByObj = new Map(sk.bones.map((b, i) => [b, i]));
const skinChildren = sk.bones.map(() => []);
const parentIdxArr = sk.bones.map((b) => {
  const pIdx = boneIdxByObj.get(b.parent);
  return pIdx !== undefined ? pIdx : -1;
});
parentIdxArr.forEach((p, idx) => {
  if (p >= 0) skinChildren[p].push(idx);
});

const ibmData = new Float32Array(sk.bones.length * 16);
const bindMats = [];
for (let i = 0; i < sk.bones.length; i++) {
  const mBindOrig = sk.boneInverses[i].clone().invert();
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  mBindOrig.decompose(p, q, s);
  p.set(p.x * SCALE, (p.y + Y_SHIFT) * SCALE, p.z * SCALE);
  const mBindNorm = new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1));
  bindMats.push(mBindNorm);
  const mInv = mBindNorm.clone().invert();
  ibmData.set(mInv.elements, i * 16);
}

const rawBonesMeta = sk.bones.map((b, i) => {
  const pIdx = parentIdxArr[i];
  const mLocal = pIdx >= 0 ? bindMats[pIdx].clone().invert().multiply(bindMats[i]) : bindMats[i].clone();
  const lp = new THREE.Vector3();
  const lq = new THREE.Quaternion();
  const ls = new THREE.Vector3();
  mLocal.decompose(lp, lq, ls);

  const wp = new THREE.Vector3();
  const wq = new THREE.Quaternion();
  const ws = new THREE.Vector3();
  bindMats[i].decompose(wp, wq, ws);

  return {
    name: b.name,
    parentIdx: pIdx,
    children: skinChildren[i],
    bindPos: [wp.x, wp.y, wp.z],
    bindQuat: [wq.x, wq.y, wq.z, wq.w],
    restTrans: [lp.x, lp.y, lp.z],
    restQuat: [lq.x, lq.y, lq.z, lq.w],
  };
});

// ---------------------------------------------------------------------------
// 4. Build Normalized Rigged Soldier.glb + Idle & Mortar_Reload Clips
// ---------------------------------------------------------------------------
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
const appendMat4Acc = (arr) => {
  const f32 = arr instanceof Float32Array ? arr : new Float32Array(arr);
  const bvIdx = appendBV(Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength));
  accessors.push({ bufferView: bvIdx, componentType: 5126, count: f32.length / 16, type: 'MAT4' });
  return accessors.length - 1;
};
const appendUByte4Acc = (u8) => {
  const bvIdx = appendBV(Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength), 34962);
  accessors.push({ bufferView: bvIdx, componentType: 5121, count: u8.length / 4, type: 'VEC4' });
  return accessors.length - 1;
};
const appendIndexAcc = (arr) => {
  const u32 = arr instanceof Uint32Array ? arr : new Uint32Array(arr);
  const bvIdx = appendBV(Buffer.from(u32.buffer, u32.byteOffset, u32.byteLength), 34963);
  accessors.push({ bufferView: bvIdx, componentType: 5125, count: u32.length, type: 'SCALAR' });
  return accessors.length - 1;
};

// Physically separate the tactical backpack by exact Z-plane clipping so there are zero jagged perimeter teeth
const nRawTris = rawIdx.length / 3;
const Z_CUT = isExactFbxTopo ? -0.108 : -0.155;
const PACK_REVEAL_Z = -0.003;
const inPackBox = (vi) =>
  isExactFbxTopo
    ? normPos[vi * 3 + 1] >= 0.935 && normPos[vi * 3 + 1] <= 1.365 && Math.abs(normPos[vi * 3]) <= 0.265
    : normPos[vi * 3 + 1] >= 0.855 && normPos[vi * 3 + 1] <= 1.385 && Math.abs(normPos[vi * 3]) <= 0.24;
const sd = (vi) => {
  const d = normPos[vi * 3 + 2] - Z_CUT;
  return Math.abs(d) < 1e-6 ? 1e-6 : d;
};
const weldKeyOf = (vi) =>
  `${Math.round(normPos[vi * 3] * 2000)},${Math.round(normPos[vi * 3 + 1] * 2000)},${Math.round(normPos[vi * 3 + 2] * 2000)}`;
const packPosMap = new Map();
const vertWeldId = new Int32Array(vertCount);
let weldCount = 0;
for (let i = 0; i < vertCount; i++) {
  const k = weldKeyOf(i);
  let id = packPosMap.get(k);
  if (id === undefined) {
    id = weldCount++;
    packPosMap.set(k, id);
  }
  vertWeldId[i] = id;
}

// Flood-fill connected pack region from deepest central pack vertex crossing ONLY pack-side interior vertices
let seedV = -1;
let bestZ = 99;
for (let i = 0; i < vertCount; i++) {
  if (inPackBox(i) && Math.abs(normPos[i * 3]) < 0.08 && normPos[i * 3 + 1] > 1.05 && normPos[i * 3 + 1] < 1.25 && normPos[i * 3 + 2] < bestZ) {
    bestZ = normPos[i * 3 + 2];
    seedV = i;
  }
}
if (seedV < 0) throw new Error('Could not locate seed vertex inside tactical backpack');

const weldToCandTris = new Map();
for (let t = 0; t < nRawTris; t++) {
  const a = rawIdx[t * 3];
  const b = rawIdx[t * 3 + 1];
  const c = rawIdx[t * 3 + 2];
  const hasIn = (sd(a) < 0 && inPackBox(a)) || (sd(b) < 0 && inPackBox(b)) || (sd(c) < 0 && inPackBox(c));
  if (!hasIn) continue;
  for (const v of [a, b, c]) {
    const wid = vertWeldId[v];
    let list = weldToCandTris.get(wid);
    if (!list) {
      list = [];
      weldToCandTris.set(wid, list);
    }
    list.push(t);
  }
}
const isCompTri = new Uint8Array(nRawTris);
const compQueue = [...(weldToCandTris.get(vertWeldId[seedV]) || [])];
for (const t of compQueue) isCompTri[t] = 1;
while (compQueue.length > 0) {
  const cur = compQueue.pop();
  for (let k = 0; k < 3; k++) {
    const v = rawIdx[cur * 3 + k];
    if (!(sd(v) < 0 && inPackBox(v))) continue;
    for (const nb of weldToCandTris.get(vertWeldId[v]) || []) {
      if (!isCompTri[nb]) {
        isCompTri[nb] = 1;
        compQueue.push(nb);
      }
    }
  }
}

// Verified solid dark-charcoal undersuit texel (~RGB 44,46,45)
let darkU = 0.9174;
let darkV = 0.4787;
for (let i = 0; i < vertCount; i++) {
  const vx = normPos[i * 3];
  const vy = normPos[i * 3 + 1];
  const vz = normPos[i * 3 + 2];
  if (Math.abs(vx) < 0.04 && vy >= 0.89 && vy <= 0.92 && vz < -0.10) {
    darkU = rawUv[i * 2];
    darkV = rawUv[i * 2 + 1];
    break;
  }
}

const bodyPosArr = Array.from(normPos);
const bodyNormArr = Array.from(rawNorm);
const bodyUvArr = Array.from(rawUv);
const bodyJointsArr = Array.from(joints0);
const bodyWeightsArr = Array.from(weights0);
const bodyOuterIdxArr = [];
const bodyCapIdxArr = [];

// Rigid Backpack mounted under mixamorigSpine1 (center spine pivot: zero back penetration & minimal extreme-lean gap)
const invBindSpine1 = bindMats[spine1BoneIdx].clone().invert();
const normMatSpine1 = new THREE.Matrix3().getNormalMatrix(invBindSpine1);
const bpRemap = new Map();
const bpPosArr = [];
const bpNormArr = [];
const bpUvArr = [];
const bpRestPosArr = [];
const bpOuterIdxArr = [];
const bpCapIdxArr = [];
const _bpP = new THREE.Vector3();
const _bpN = new THREE.Vector3();

const addBpVertexRaw = (rx, ry, rz, nx, ny, nz, uCoord, vCoord) => {
  const ni = bpPosArr.length / 3;
  _bpP.set(rx, ry, rz + PACK_REVEAL_Z).applyMatrix4(invBindSpine1);
  _bpN.set(nx, ny, nz).applyMatrix3(normMatSpine1).normalize();
  bpPosArr.push(_bpP.x, _bpP.y, _bpP.z);
  bpNormArr.push(_bpN.x, _bpN.y, _bpN.z);
  bpUvArr.push(uCoord, vCoord);
  bpRestPosArr.push(rx, ry, rz);
  return ni;
};
const addBpVert = (origVi) => {
  let ni = bpRemap.get(origVi);
  if (ni !== undefined) return ni;
  ni = addBpVertexRaw(
    normPos[origVi * 3],
    normPos[origVi * 3 + 1],
    normPos[origVi * 3 + 2],
    rawNorm[origVi * 3],
    rawNorm[origVi * 3 + 1],
    rawNorm[origVi * 3 + 2],
    rawUv[origVi * 2],
    rawUv[origVi * 2 + 1],
  );
  bpRemap.set(origVi, ni);
  return ni;
};

const blendSkinWeights = (u, v, alpha) => {
  const wMap = new Map();
  for (const [vi, f] of [[u, 1 - alpha], [v, alpha]]) {
    for (let j = 0; j < 4; j++) {
      const ji = joints0[vi * 4 + j];
      const w = weights0[vi * 4 + j] * f;
      if (w > 1e-7) wMap.set(ji, (wMap.get(ji) || 0) + w);
    }
  }
  const top = [...wMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  while (top.length < 4) top.push([0, 0]);
  let sum = top[0][1] + top[1][1] + top[2][1] + top[3][1];
  if (sum < 1e-6) {
    top[0] = [spine1BoneIdx, 1];
    sum = 1;
  }
  return {
    joints: top.map((p) => p[0]),
    weights: top.map((p) => p[1] / sum),
  };
};

const canonCutData = (i0, i1) => {
  const w0 = vertWeldId[i0];
  const w1 = vertWeldId[i1];
  const swap = w0 > w1;
  const u = swap ? i1 : i0;
  const v = swap ? i0 : i1;
  const du = sd(u);
  const dv = sd(v);
  const al = du / (du - dv);
  const px = normPos[u * 3] + (normPos[v * 3] - normPos[u * 3]) * al;
  const py = normPos[u * 3 + 1] + (normPos[v * 3 + 1] - normPos[u * 3 + 1]) * al;
  const pz = Z_CUT;
  let nx = rawNorm[u * 3] + (rawNorm[v * 3] - rawNorm[u * 3]) * al;
  let ny = rawNorm[u * 3 + 1] + (rawNorm[v * 3 + 1] - rawNorm[u * 3 + 1]) * al;
  let nz = rawNorm[u * 3 + 2] + (rawNorm[v * 3 + 2] - rawNorm[u * 3 + 2]) * al;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;
  const uu = rawUv[u * 2] + (rawUv[v * 2] - rawUv[u * 2]) * al;
  const uv = rawUv[u * 2 + 1] + (rawUv[v * 2 + 1] - rawUv[u * 2 + 1]) * al;
  const skin = blendSkinWeights(u, v, al);
  const ek = w0 < w1 ? `${w0}_${w1}` : `${w1}_${w0}`;
  const pk = i0 < i1 ? `${i0}_${i1}` : `${i1}_${i0}`;
  return { ek, pk, px, py, pz, nx, ny, nz, uu, uv, skin };
};

const bodyCutCache = new Map();
const bpCutCache = new Map();
const cutEdgeInfo = new Map();
const nextCutEdge = new Map();

const getBodyCutVert = (i0, i1) => {
  const c = canonCutData(i0, i1);
  if (!cutEdgeInfo.has(c.ek)) {
    cutEdgeInfo.set(c.ek, { x: c.px, y: c.py, joints: c.skin.joints, weights: c.skin.weights });
  }
  let vi = bodyCutCache.get(c.pk);
  if (vi !== undefined) return { ek: c.ek, vi };
  vi = bodyPosArr.length / 3;
  bodyPosArr.push(c.px, c.py, c.pz);
  bodyNormArr.push(c.nx, c.ny, c.nz);
  bodyUvArr.push(c.uu, c.uv);
  bodyJointsArr.push(...c.skin.joints);
  bodyWeightsArr.push(...c.skin.weights);
  bodyCutCache.set(c.pk, vi);
  return { ek: c.ek, vi };
};

const getBpCutVert = (i0, i1) => {
  const c = canonCutData(i0, i1);
  let vi = bpCutCache.get(c.pk);
  if (vi !== undefined) return { ek: c.ek, vi };
  vi = addBpVertexRaw(c.px, c.py, c.pz, c.nx, c.ny, c.nz, c.uu, c.uv);
  bpCutCache.set(c.pk, vi);
  return { ek: c.ek, vi };
};

for (let t = 0; t < nRawTris; t++) {
  const a = rawIdx[t * 3];
  const b = rawIdx[t * 3 + 1];
  const c = rawIdx[t * 3 + 2];
  if (!isCompTri[t]) {
    bodyOuterIdxArr.push(a, b, c);
    continue;
  }
  const vs = [a, b, c];
  const ds = [sd(a), sd(b), sd(c)];
  const negCount = (ds[0] < 0 ? 1 : 0) + (ds[1] < 0 ? 1 : 0) + (ds[2] < 0 ? 1 : 0);
  if (negCount === 3) {
    bpOuterIdxArr.push(addBpVert(a), addBpVert(b), addBpVert(c));
    continue;
  }
  if (negCount === 0) {
    bodyOuterIdxArr.push(a, b, c);
    continue;
  }
  const wantLoneNeg = negCount === 1;
  const loneK = ds.findIndex((d) => (d < 0) === wantLoneNeg);
  const v0 = vs[loneK];
  const v1 = vs[(loneK + 1) % 3];
  const v2 = vs[(loneK + 2) % 3];
  const bd01 = getBodyCutVert(v0, v1);
  const bd02 = getBodyCutVert(v0, v2);
  const bp01 = getBpCutVert(v0, v1);
  const bp02 = getBpCutVert(v0, v2);
  if (wantLoneNeg) {
    // 1 pack vert (v0), 2 body verts (v1, v2)
    bpOuterIdxArr.push(addBpVert(v0), bp01.vi, bp02.vi);
    bodyOuterIdxArr.push(bd01.vi, v1, v2, bd01.vi, v2, bd02.vi);
    nextCutEdge.set(bd01.ek, bd02.ek);
  } else {
    // 1 body vert (v0), 2 pack verts (v1, v2)
    bodyOuterIdxArr.push(v0, bd01.vi, bd02.vi);
    bpOuterIdxArr.push(bp01.vi, addBpVert(v1), addBpVert(v2), bp01.vi, addBpVert(v2), bp02.vi);
    nextCutEdge.set(bd02.ek, bd01.ek);
  }
}

const seenEdges = new Set();
const cutLoops = [];
for (const ek of nextCutEdge.keys()) {
  if (seenEdges.has(ek)) continue;
  const loop = [];
  let cur = ek;
  while (cur && !seenEdges.has(cur) && nextCutEdge.has(cur)) {
    seenEdges.add(cur);
    loop.push(cutEdgeInfo.get(cur));
    cur = nextCutEdge.get(cur);
  }
  cutLoops.push({ closed: cur === ek, pts: loop });
}
cutLoops.sort((x, y) => y.pts.length - x.pts.length);
if (cutLoops.length !== 1 || !cutLoops[0].closed) {
  throw new Error(`Expected 1 closed backpack cut loop at Z_CUT=${Z_CUT}, got ${cutLoops.length}`);
}
const cutLoop = cutLoops[0].pts;
const M = cutLoop.length;
let cxL = 0;
let cyL = 0;
let minCapX = Infinity;
let maxCapX = -Infinity;
let minCapY = Infinity;
let maxCapY = -Infinity;
for (const p of cutLoop) {
  cxL += p.x;
  cyL += p.y;
  if (p.x < minCapX) minCapX = p.x;
  if (p.x > maxCapX) maxCapX = p.x;
  if (p.y < minCapY) minCapY = p.y;
  if (p.y > maxCapY) maxCapY = p.y;
}
cxL /= M;
cyL /= M;
const spanCapX = Math.max(1e-4, maxCapX - minCapX);
const spanCapY = Math.max(1e-4, maxCapY - minCapY);

const pushTriFacingZ = (idxArr, pts3, i0, i1, i2, wantPosZ) => {
  const e1x = pts3[i1 * 3] - pts3[i0 * 3];
  const e1y = pts3[i1 * 3 + 1] - pts3[i0 * 3 + 1];
  const e2x = pts3[i2 * 3] - pts3[i0 * 3];
  const e2y = pts3[i2 * 3 + 1] - pts3[i0 * 3 + 1];
  const nz = e1x * e2y - e1y * e2x;
  if (Math.abs(nz) < 1e-10) return;
  if ((nz > 0) === wantPosZ) idxArr.push(i0, i1, i2);
  else idxArr.push(i0, i2, i1);
};

// Armored back-vest 3-ring watertight cap closing Soldier_Mesh's back (-Z facing, own planar UV + material)
const spineY = rawBonesMeta[spineBoneIdx].bindPos[1];
const spine1Y = rawBonesMeta[spine1BoneIdx].bindPos[1];
const spine2Y = rawBonesMeta[spine2BoneIdx].bindPos[1];
const spineSkinForY = (vy) => {
  if (vy <= spine1Y) {
    const f = THREE.MathUtils.clamp((vy - spineY) / Math.max(1e-4, spine1Y - spineY), 0, 1);
    return { joints: [spineBoneIdx, spine1BoneIdx, 0, 0], weights: [1 - f, f, 0, 0] };
  }
  const f = THREE.MathUtils.clamp((vy - spine1Y) / Math.max(1e-4, spine2Y - spine1Y), 0, 1);
  return { joints: [spine1BoneIdx, spine2BoneIdx, 0, 0], weights: [1 - f, f, 0, 0] };
};
const addBodyCapVert = (x, y, z, skin) => {
  const vi = bodyPosArr.length / 3;
  const uCap = THREE.MathUtils.clamp((x - minCapX) / spanCapX, 0.02, 0.98);
  const vCap = THREE.MathUtils.clamp(1 - (y - minCapY) / spanCapY, 0.02, 0.98);
  bodyPosArr.push(x, y, z);
  bodyNormArr.push(0, 0, -1);
  bodyUvArr.push(uCap, vCap);
  bodyJointsArr.push(...skin.joints);
  bodyWeightsArr.push(...skin.weights);
  return vi;
};
const bodyRing0 = cutLoop.map((p) => addBodyCapVert(p.x, p.y, Z_CUT, { joints: p.joints, weights: p.weights }));
const bodyRing1 = cutLoop.map((p) => {
  const px = THREE.MathUtils.lerp(cxL, p.x, 0.68);
  const py = THREE.MathUtils.lerp(cyL, p.y, 0.68);
  return addBodyCapVert(px, py, Z_CUT + 0.004, spineSkinForY(py));
});
const bodyRing2 = cutLoop.map((p) => {
  const px = THREE.MathUtils.lerp(cxL, p.x, 0.34);
  const py = THREE.MathUtils.lerp(cyL, p.y, 0.34);
  return addBodyCapVert(px, py, Z_CUT + 0.007, spineSkinForY(py));
});
const bodyCapCenter = addBodyCapVert(cxL, cyL, Z_CUT + 0.008, spineSkinForY(cyL));
for (let i = 0; i < M; i++) {
  const n = (i + 1) % M;
  pushTriFacingZ(bodyCapIdxArr, bodyPosArr, bodyRing0[i], bodyRing0[n], bodyRing1[n], false);
  pushTriFacingZ(bodyCapIdxArr, bodyPosArr, bodyRing0[i], bodyRing1[n], bodyRing1[i], false);
  pushTriFacingZ(bodyCapIdxArr, bodyPosArr, bodyRing1[i], bodyRing1[n], bodyRing2[n], false);
  pushTriFacingZ(bodyCapIdxArr, bodyPosArr, bodyRing1[i], bodyRing2[n], bodyRing2[i], false);
  pushTriFacingZ(bodyCapIdxArr, bodyPosArr, bodyRing2[i], bodyRing2[n], bodyCapCenter, false);
}

// Solid beveled inner backplate cap closing Soldier_Backpack's back (+Z facing, own material)
const bpRing0 = cutLoop.map((p) => addBpVertexRaw(p.x, p.y, Z_CUT, 0, 0, 1, 0.5, 0.5));
const bpRing1 = cutLoop.map((p) =>
  addBpVertexRaw(THREE.MathUtils.lerp(cxL, p.x, 0.92), THREE.MathUtils.lerp(cyL, p.y, 0.92), Z_CUT + 0.004, 0, 0, 1, 0.5, 0.5),
);
const bpCapCenter = addBpVertexRaw(cxL, cyL, Z_CUT + 0.004, 0, 0, 1, 0.5, 0.5);
for (let i = 0; i < M; i++) {
  const n = (i + 1) % M;
  pushTriFacingZ(bpCapIdxArr, bpRestPosArr, bpRing0[i], bpRing0[n], bpRing1[n], true);
  pushTriFacingZ(bpCapIdxArr, bpRestPosArr, bpRing0[i], bpRing1[n], bpRing1[i], true);
  pushTriFacingZ(bpCapIdxArr, bpRestPosArr, bpRing1[i], bpRing1[n], bpCapCenter, true);
}

// Pure-Node PNG codec + dedicated textures: armored back-vest plate & isolated backpack albedo
const PNG_CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  PNG_CRC_TABLE[i] = c >>> 0;
}
const crc32Buf = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = PNG_CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const encodePngRgba = (w, h, rgba) => {
  const raw = Buffer.allocUnsafe(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (1 + w * 4) + 1);
  }
  const mkChunk = (type, data) => {
    const out = Buffer.allocUnsafe(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32Buf(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    mkChunk('IHDR', ihdr),
    mkChunk('IDAT', deflateSync(raw, { level: 6 })),
    mkChunk('IEND', Buffer.alloc(0)),
  ]);
};
const decodePngRgba = (png) => {
  let off = 8;
  let w = 0;
  let h = 0;
  let ctype = 6;
  const idats = [];
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('ascii', off + 4, off + 8);
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      ctype = data[9];
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  const bpp = ctype === 6 ? 4 : ctype === 2 ? 3 : 0;
  if (!w || !h || !bpp) throw new Error(`Unsupported Soldier.glb PNG colorType=${ctype}`);
  const raw = inflateSync(Buffer.concat(idats));
  const stride = w * bpp;
  const px = new Uint8Array(h * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const s = y * (stride + 1) + 1;
    const d = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[d + x - bpp] : 0;
      const b = y > 0 ? px[d - stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[d - stride + x - bpp] : 0;
      const v = raw[s + x];
      px[d + x] =
        f === 0 ? v : f === 1 ? (v + a) & 255 : f === 2 ? (v + b) & 255 : f === 3 ? (v + ((a + b) >> 1)) & 255 : (v + paeth(a, b, c)) & 255;
    }
  }
  if (bpp === 4) return { width: w, height: h, rgba: px };
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = px[i * 3];
    rgba[i * 4 + 1] = px[i * 3 + 1];
    rgba[i * 4 + 2] = px[i * 3 + 2];
    rgba[i * 4 + 3] = 255;
  }
  return { width: w, height: h, rgba };
};

// Dedicated 256x256 armored back-vest plate texture (`soldier_back_vest_albedo.png`)
const backVestRgba = new Uint8Array(256 * 256 * 4);
for (let py = 0; py < 256; py++) {
  const v = py / 255;
  for (let px = 0; px < 256; px++) {
    const u = px / 255;
    const weave = (((px * 3 + py * 5) & 3) - 1.5) * 1.6;
    let r = (isExactFbxTopo ? 44 : 74) + weave;
    let g = (isExactFbxTopo ? 47 : 72) + weave;
    let b = (isExactFbxTopo ? 51 : 54) + weave;
    const inStrapL = v <= 0.22 && u >= 0.22 && u <= 0.35;
    const inStrapR = v <= 0.22 && u >= 0.65 && u <= 0.78;
    const edgeStrapL = inStrapL && (u < 0.24 || u > 0.33);
    const edgeStrapR = inStrapR && (u < 0.67 || u > 0.76);
    if (inStrapL || inStrapR) {
      if (isExactFbxTopo) {
        r = edgeStrapL || edgeStrapR ? 60 : 98 + (0.22 - v) * 28;
        g = edgeStrapL || edgeStrapR ? 65 : 105 + (0.22 - v) * 28;
        b = edgeStrapL || edgeStrapR ? 71 : 113 + (0.22 - v) * 28;
      } else {
        r = edgeStrapL || edgeStrapR ? 62 : 102 + (0.22 - v) * 24;
        g = edgeStrapL || edgeStrapR ? 60 : 96 + (0.22 - v) * 22;
        b = edgeStrapL || edgeStrapR ? 44 : 72 + (0.22 - v) * 18;
      }
    }
    const dx = Math.abs(u - 0.5);
    const chamTop = Math.max(0, 0.26 - v) * 0.7;
    const chamBot = Math.max(0, v - 0.72) * 0.7;
    const inPlate = v >= 0.14 && v <= 0.82 && dx + chamTop <= 0.34 && dx + chamBot <= 0.34;
    if (inPlate) {
      const border = v < 0.165 || v > 0.795 || dx + chamTop > 0.315 || dx + chamBot > 0.315;
      if (border) {
        r = isExactFbxTopo ? 62 : 62;
        g = isExactFbxTopo ? 68 : 60;
        b = isExactFbxTopo ? 75 : 44;
      } else {
        const shade = (0.48 - v) * 20;
        r = (isExactFbxTopo ? 116 : 118) + shade + weave * 0.6;
        g = (isExactFbxTopo ? 124 : 112) + shade + weave * 0.6;
        b = (isExactFbxTopo ? 132 : 84) + shade + weave * 0.6;
        const inMolle =
          u >= 0.23 &&
          u <= 0.77 &&
          ((v >= 0.34 && v <= 0.39) || (v >= 0.49 && v <= 0.54) || (v >= 0.64 && v <= 0.69));
        if (inMolle) {
          const tick = Math.abs(((u - 0.23) / 0.11) - Math.round((u - 0.23) / 0.11)) < 0.08;
          if (isExactFbxTopo) {
            r = tick ? 56 : 74;
            g = tick ? 62 : 81;
            b = tick ? 69 : 89;
          } else {
            r = tick ? 60 : 82;
            g = tick ? 58 : 78;
            b = tick ? 42 : 58;
          }
        }
      }
    }
    const o = (py * 256 + px) * 4;
    backVestRgba[o] = THREE.MathUtils.clamp(Math.round(r), 0, 255);
    backVestRgba[o + 1] = THREE.MathUtils.clamp(Math.round(g), 0, 255);
    backVestRgba[o + 2] = THREE.MathUtils.clamp(Math.round(b), 0, 255);
    backVestRgba[o + 3] = 255;
  }
}
const backVestPngBytes = encodePngRgba(256, 256, backVestRgba);

// Isolated 1024x1024 backpack-only albedo texture (`soldier_backpack_albedo.png`) from bpOuterIdxArr UVs
const srcDecoded = decodePngRgba(pngBytes);
const BP_TEX = 1024;
const bpMask = new Uint8Array(BP_TEX * BP_TEX);
const distSegSq = (px, py, ax, ay, bx, by) => {
  const vx = bx - ax;
  const vy = by - ay;
  const l2 = vx * vx + vy * vy;
  const t = l2 > 1e-8 ? THREE.MathUtils.clamp(((px - ax) * vx + (py - ay) * vy) / l2, 0, 1) : 0;
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return dx * dx + dy * dy;
};
for (let t = 0; t < bpOuterIdxArr.length; t += 3) {
  const i0 = bpOuterIdxArr[t];
  const i1 = bpOuterIdxArr[t + 1];
  const i2 = bpOuterIdxArr[t + 2];
  const u0 = bpUvArr[i0 * 2] * (BP_TEX - 1);
  const v0 = bpUvArr[i0 * 2 + 1] * (BP_TEX - 1);
  const u1 = bpUvArr[i1 * 2] * (BP_TEX - 1);
  const v1 = bpUvArr[i1 * 2 + 1] * (BP_TEX - 1);
  const u2 = bpUvArr[i2 * 2] * (BP_TEX - 1);
  const v2 = bpUvArr[i2 * 2 + 1] * (BP_TEX - 1);
  const xMin = Math.max(0, Math.floor(Math.min(u0, u1, u2)) - 2);
  const xMax = Math.min(BP_TEX - 1, Math.ceil(Math.max(u0, u1, u2)) + 2);
  const yMin = Math.max(0, Math.floor(Math.min(v0, v1, v2)) - 2);
  const yMax = Math.min(BP_TEX - 1, Math.ceil(Math.max(v0, v1, v2)) + 2);
  const area = (u1 - u0) * (v2 - v0) - (v1 - v0) * (u2 - u0);
  const sgn = area >= 0 ? 1 : -1;
  const tol = Math.abs(area) * 0.02 + 1e-4;
  for (let py = yMin; py <= yMax; py++) {
    const cy = py + 0.5;
    for (let px = xMin; px <= xMax; px++) {
      if (bpMask[py * BP_TEX + px]) continue;
      const cx = px + 0.5;
      const e0 = sgn * ((u1 - u0) * (cy - v0) - (v1 - v0) * (cx - u0));
      const e1 = sgn * ((u2 - u1) * (cy - v1) - (v2 - v1) * (cx - u1));
      const e2 = sgn * ((u0 - u2) * (cy - v2) - (v0 - v2) * (cx - u2));
      if ((e0 >= -tol && e1 >= -tol && e2 >= -tol) ||
          Math.min(distSegSq(cx, cy, u0, v0, u1, v1), distSegSq(cx, cy, u1, v1, u2, v2), distSegSq(cx, cy, u2, v2, u0, v0)) <= 3.24) {
        bpMask[py * BP_TEX + px] = 1;
      }
    }
  }
}
const bpRgba = new Uint8Array(BP_TEX * BP_TEX * 4);
const srcW = srcDecoded.width;
const srcH = srcDecoded.height;
for (let py = 0; py < BP_TEX; py++) {
  const sy0 = Math.min(srcH - 1, Math.floor((py * srcH) / BP_TEX));
  const sy1 = Math.min(srcH - 1, sy0 + 1);
  for (let px = 0; px < BP_TEX; px++) {
    if (!bpMask[py * BP_TEX + px]) continue;
    const sx0 = Math.min(srcW - 1, Math.floor((px * srcW) / BP_TEX));
    const sx1 = Math.min(srcW - 1, sx0 + 1);
    const i00 = (sy0 * srcW + sx0) * 4;
    const i10 = (sy0 * srcW + sx1) * 4;
    const i01 = (sy1 * srcW + sx0) * 4;
    const i11 = (sy1 * srcW + sx1) * 4;
    const o = (py * BP_TEX + px) * 4;
    bpRgba[o] = (srcDecoded.rgba[i00] + srcDecoded.rgba[i10] + srcDecoded.rgba[i01] + srcDecoded.rgba[i11]) >> 2;
    bpRgba[o + 1] = (srcDecoded.rgba[i00 + 1] + srcDecoded.rgba[i10 + 1] + srcDecoded.rgba[i01 + 1] + srcDecoded.rgba[i11 + 1]) >> 2;
    bpRgba[o + 2] = (srcDecoded.rgba[i00 + 2] + srcDecoded.rgba[i10 + 2] + srcDecoded.rgba[i01 + 2] + srcDecoded.rgba[i11 + 2]) >> 2;
    bpRgba[o + 3] = 255;
  }
}
let curMask = bpMask;
for (let pass = 0; pass < 6; pass++) {
  const nextMask = curMask.slice();
  for (let py = 0; py < BP_TEX; py++) {
    for (let px = 0; px < BP_TEX; px++) {
      if (curMask[py * BP_TEX + px]) continue;
      let rs = 0;
      let gs = 0;
      let bs = 0;
      let cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= BP_TEX) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx;
          if (nx < 0 || nx >= BP_TEX || !curMask[ny * BP_TEX + nx]) continue;
          const no = (ny * BP_TEX + nx) * 4;
          rs += bpRgba[no];
          gs += bpRgba[no + 1];
          bs += bpRgba[no + 2];
          cnt++;
        }
      }
      if (cnt > 0) {
        const o = (py * BP_TEX + px) * 4;
        bpRgba[o] = Math.round(rs / cnt);
        bpRgba[o + 1] = Math.round(gs / cnt);
        bpRgba[o + 2] = Math.round(bs / cnt);
        bpRgba[o + 3] = 255;
        nextMask[py * BP_TEX + px] = 1;
      }
    }
  }
  curMask = nextMask;
}
for (let i = 0; i < BP_TEX * BP_TEX; i++) {
  if (!curMask[i]) {
    bpRgba[i * 4] = isExactFbxTopo ? 108 : 104;
    bpRgba[i * 4 + 1] = isExactFbxTopo ? 115 : 98;
    bpRgba[i * 4 + 2] = isExactFbxTopo ? 122 : 76;
    bpRgba[i * 4 + 3] = 255;
  }
}
const backpackPngBytes = encodePngRgba(BP_TEX, BP_TEX, bpRgba);

const bodyPos = new Float32Array(bodyPosArr);
const bodyNorm = new Float32Array(bodyNormArr);
const bodyUv = new Float32Array(bodyUvArr);
const bodyJoints = new Uint8Array(bodyJointsArr);
const bodyWeights = new Float32Array(bodyWeightsArr);

const pngBv = appendBV(pngBytes);
const backVestPngBv = appendBV(backVestPngBytes);
const backpackPngBv = appendBV(backpackPngBytes);
const posAcc = appendFloatAcc(bodyPos, 'VEC3', 3, true, 34962);
const normAcc = appendFloatAcc(bodyNorm, 'VEC3', 3, false, 34962);
const uvAcc = appendFloatAcc(bodyUv, 'VEC2', 2, false, 34962);
const jAcc = appendUByte4Acc(bodyJoints);
const wAcc = appendFloatAcc(bodyWeights, 'VEC4', 4, false, 34962);
const bodyOuterIdxAcc = appendIndexAcc(new Uint32Array(bodyOuterIdxArr));
const bodyCapIdxAcc = appendIndexAcc(new Uint32Array(bodyCapIdxArr));
const bpPosAcc = appendFloatAcc(new Float32Array(bpPosArr), 'VEC3', 3, true, 34962);
const bpNormAcc = appendFloatAcc(new Float32Array(bpNormArr), 'VEC3', 3, false, 34962);
const bpUvAcc = appendFloatAcc(new Float32Array(bpUvArr), 'VEC2', 2, false, 34962);
const bpOuterIdxAcc = appendIndexAcc(new Uint32Array(bpOuterIdxArr));
const bpCapIdxAcc = appendIndexAcc(new Uint32Array(bpCapIdxArr));
const ibmAcc = appendMat4Acc(ibmData);

const FIRST_BONE_NODE = 2;
const HIPS_IDX = rawBonesMeta.findIndex((b) => b.parentIdx === -1);
const boneNodes = rawBonesMeta.map((b) => {
  const node = {
    name: b.name,
    translation: b.restTrans,
    rotation: b.restQuat,
  };
  if (b.children.length > 0) {
    node.children = b.children.map((c) => FIRST_BONE_NODE + c);
  }
  return node;
});
const backpackNodeIdx = FIRST_BONE_NODE + boneNodes.length;
if (!boneNodes[spine1BoneIdx].children) boneNodes[spine1BoneIdx].children = [];
boneNodes[spine1BoneIdx].children.push(backpackNodeIdx);
const gltfNodes = [
  { name: 'Soldier_Rig_Root', children: [1, FIRST_BONE_NODE + HIPS_IDX], extras: { rawBonesMeta } },
  { name: 'Soldier_Mesh', mesh: 0, skin: 0 },
  ...boneNodes,
  { name: 'Soldier_Backpack', mesh: 1 },
];

// Bake Animation Clips + Extract Authentic Mixamo Mocap Poses (`Rifle Kneel Idle.fbx` + `Agony.fbx`)
const bonesMeta = buildSoldierBonesMeta(rawBonesMeta);
const round5 = (n) => Math.round(n * 1e5) / 1e5;
const roundVec3 = (v) => [round5(v[0]), round5(v[1]), round5(v[2])];
const roundQuat = (q) => [round5(q.x), round5(q.y), round5(q.z), round5(q.w)];
const LOWER_BODY_SET = new Set([
  'mixamorigHips',
  'mixamorigLeftUpLeg',
  'mixamorigLeftLeg',
  'mixamorigLeftFoot',
  'mixamorigLeftToeBase',
  'mixamorigRightUpLeg',
  'mixamorigRightLeg',
  'mixamorigRightFoot',
  'mixamorigRightToeBase',
]);

function sampleFbxPose(fbxPath, tSec) {
  const buf = readFileSync(fbxPath);
  const fScene = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
  let mesh = null;
  fScene.traverse((o) => {
    if (o.isSkinnedMesh && !mesh) mesh = o;
  });
  if (!mesh || !mesh.skeleton || fScene.animations.length === 0) {
    throw new Error(`Could not sample mocap clip from ${fbxPath}`);
  }
  const mixer = new THREE.AnimationMixer(fScene);
  mixer.clipAction(fScene.animations[0]).play();
  mixer.setTime(tSec);
  fScene.updateMatrixWorld(true);
  const byName = new Map(mesh.skeleton.bones.map((bn) => [bn.name, bn]));
  const localQuats = rawBonesMeta.map((mb) => byName.get(mb.name).quaternion.clone().normalize());
  const worldQuats = rawBonesMeta.map((mb) => {
    const q = new THREE.Quaternion();
    byName.get(mb.name).getWorldQuaternion(q);
    return q.normalize();
  });
  const hipsPos = byName.get('mixamorigHips').position.clone().multiplyScalar(SCALE);
  return { hipsPos: [hipsPos.x, hipsPos.y, hipsPos.z], localQuats, worldQuats };
}

function measurePoseVertMetrics(poseHipsPos, poseLocalQuats) {
  const N = rawBonesMeta.length;
  const localT = bonesMeta.bones.map((b) => b.restTrans.clone());
  localT[HIPS_IDX].set(poseHipsPos[0], poseHipsPos[1], poseHipsPos[2]);
  const wPos = Array.from({ length: N }, () => new THREE.Vector3());
  const wQuat = Array.from({ length: N }, () => new THREE.Quaternion());
  for (const idx of bonesMeta.topo) {
    const b = bonesMeta.bones[idx];
    const lq = poseLocalQuats[idx];
    if (b.parentIdx >= 0) {
      wQuat[idx].multiplyQuaternions(wQuat[b.parentIdx], lq).normalize();
      wPos[idx].copy(localT[idx]).applyQuaternion(wQuat[b.parentIdx]).add(wPos[b.parentIdx]);
    } else {
      wQuat[idx].copy(lq).normalize();
      wPos[idx].copy(localT[idx]);
    }
  }
  const skinMats = bonesMeta.bones.map((_, i) => {
    const mW = new THREE.Matrix4().compose(wPos[i], wQuat[i], new THREE.Vector3(1, 1, 1));
    return mW.multiply(bindMats[i].clone().invert());
  });
  const tmp = new THREE.Vector3();
  const acc = new THREE.Vector3();
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < vertCount; i += 2) {
    const vx = normPos[i * 3];
    const vy = normPos[i * 3 + 1];
    const vz = normPos[i * 3 + 2];
    acc.set(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const w = weights0[i * 4 + k];
      if (w <= 0) continue;
      const ji = joints0[i * 4 + k];
      tmp.set(vx, vy, vz).applyMatrix4(skinMats[ji]).multiplyScalar(w);
      acc.add(tmp);
    }
    if (acc.y < minY) minY = acc.y;
    if (acc.y > maxY) maxY = acc.y;
  }
  const idxOf = (n) => bonesMeta.byName.get(n).idx;
  const hIdx = idxOf('mixamorigHead');
  const bindHPos = bonesMeta.byName.get('mixamorigHead').bindPos;
  const headVerts = [];
  for (let i = 0; i < vertCount; i++) {
    let hW = 0;
    for (let k = 0; k < 4; k++) if (joints0[i * 4 + k] === hIdx) hW += weights0[i * 4 + k];
    if (hW < 0.5) continue;
    headVerts.push([
      normPos[i * 3] - bindHPos.x,
      normPos[i * 3 + 1] - bindHPos.y,
      normPos[i * 3 + 2] - bindHPos.z,
    ]);
  }
  const sliceR = (y, z) => {
    let mx = 0;
    for (let j = 0; j < headVerts.length; j++) {
      const hv = headVerts[j];
      if (Math.abs(hv[1] - y) < 0.025 && Math.abs(hv[2] - z) < 0.030) {
        const ax = Math.abs(hv[0]);
        if (ax > mx) mx = ax;
      }
    }
    return mx;
  };
  const hMatInv = new THREE.Matrix4().compose(wPos[hIdx], wQuat[hIdx], new THREE.Vector3(1, 1, 1)).invert();
  const handBoneSet = new Set(bonesMeta.bones.filter((b) => /Hand/.test(b.name)).map((b) => b.idx));
  let handInsideHelmet = 0;
  for (let i = 0; i < vertCount; i++) {
    let hw = 0;
    for (let k = 0; k < 4; k++) if (handBoneSet.has(joints0[i * 4 + k])) hw += weights0[i * 4 + k];
    if (hw < 0.5) continue;
    acc.set(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const w = weights0[i * 4 + k];
      if (w <= 0) continue;
      tmp.set(normPos[i * 3], normPos[i * 3 + 1], normPos[i * 3 + 2]).applyMatrix4(skinMats[joints0[i * 4 + k]]).multiplyScalar(w);
      acc.add(tmp);
    }
    acc.applyMatrix4(hMatInv);
    const surfX = sliceR(acc.y, acc.z);
    if (surfX > 0 && Math.abs(acc.x) - surfX < 0.001) {
      handInsideHelmet++;
    }
  }
  return {
    minY,
    maxY,
    lh2Hd: wPos[idxOf('mixamorigLeftHand')].distanceTo(wPos[hIdx]),
    rh2Hd: wPos[idxOf('mixamorigRightHand')].distanceTo(wPos[hIdx]),
    handInsideHelmet,
  };
}

const rawKneelSample = sampleFbxPose(KNEEL_FBX_PATH, 0.25);
const ungroundedMetrics = measurePoseVertMetrics(rawKneelSample.hipsPos, rawKneelSample.localQuats);
const groundYOff = -ungroundedMetrics.minY;
const groundedHipsPos = roundVec3([
  rawKneelSample.hipsPos[0],
  rawKneelSample.hipsPos[1] + groundYOff,
  rawKneelSample.hipsPos[2],
]);
const kneelIdle = {
  hipsPos: groundedHipsPos,
  quats: rawKneelSample.localQuats.map(roundQuat),
};

const rawKneelIdleB = sampleFbxPose(KNEEL_FBX_PATH, 0.95);
const kneelIdleB = {
  hipsPos: roundVec3([
    rawKneelIdleB.hipsPos[0],
    rawKneelIdleB.hipsPos[1] + groundYOff,
    rawKneelIdleB.hipsPos[2],
  ]),
  quats: rawKneelIdleB.localQuats.map(roundQuat),
};

const rawAgonySample = sampleFbxPose(AGONY_FBX_PATH, 3.30);
const spineIdx = bonesMeta.byName.get('mixamorigSpine').idx;
const kneelHipsFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(rawKneelSample.worldQuats[HIPS_IDX]);
const agonyHipsFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(rawAgonySample.worldQuats[HIPS_IDX]);
const kneelYaw = Math.atan2(kneelHipsFwd.x, kneelHipsFwd.z);
const agonyYaw = Math.atan2(agonyHipsFwd.x, agonyHipsFwd.z);
const duckTurnYaw = 0.95; // Turn hunched Agony upper body & tucked head ~54° outward (+X) away from tall mortar barrel
const qYawFix = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), kneelYaw + duckTurnYaw - agonyYaw);
const agonyCompQuats = rawBonesMeta.map((mb, i) =>
  LOWER_BODY_SET.has(mb.name) ? rawKneelSample.localQuats[i].clone() : rawAgonySample.localQuats[i].clone(),
);
const desiredSpineW = qYawFix.clone().multiply(rawAgonySample.worldQuats[spineIdx]).normalize();
agonyCompQuats[spineIdx] = rawKneelSample.worldQuats[HIPS_IDX].clone().invert().multiply(desiredSpineW).normalize();

// Widen Agony arm/forearm angles outward around live mixamorigHead axes so palms cup outside the 0.175m helmet ear-guards
const fkAgPos = Array.from({ length: rawBonesMeta.length }, () => new THREE.Vector3());
const fkAgQuat = Array.from({ length: rawBonesMeta.length }, () => new THREE.Quaternion());
const runAgonyFK = () => {
  for (const idx of bonesMeta.topo) {
    const b = bonesMeta.bones[idx];
    const lt = b.parentIdx >= 0 ? b.restTrans : new THREE.Vector3(...groundedHipsPos);
    if (b.parentIdx >= 0) {
      fkAgPos[idx].copy(lt).applyQuaternion(fkAgQuat[b.parentIdx]).add(fkAgPos[b.parentIdx]);
      fkAgQuat[idx].multiplyQuaternions(fkAgQuat[b.parentIdx], agonyCompQuats[idx]).normalize();
    } else {
      fkAgPos[idx].copy(lt);
      fkAgQuat[idx].copy(agonyCompQuats[idx]).normalize();
    }
  }
};
runAgonyFK();
const agHeadQuat = fkAgQuat[bonesMeta.byName.get('mixamorigHead').idx].clone();
const agHeadFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(agHeadQuat).normalize();
const agHeadUp = new THREE.Vector3(0, 1, 0).applyQuaternion(agHeadQuat).normalize();
const agHeadRight = new THREE.Vector3(1, 0, 0).applyQuaternion(agHeadQuat).normalize();
const rotAgonyWorld = (name, axis, rad) => {
  const b = bonesMeta.byName.get(name);
  const dq = new THREE.Quaternion().setFromAxisAngle(axis, rad);
  const desW = dq.multiply(fkAgQuat[b.idx]).normalize();
  agonyCompQuats[b.idx].copy(fkAgQuat[b.parentIdx]).invert().multiply(desW).normalize();
  runAgonyFK();
};
rotAgonyWorld('mixamorigLeftArm', agHeadUp, -0.04);
rotAgonyWorld('mixamorigLeftArm', agHeadRight, 0.25);
rotAgonyWorld('mixamorigLeftForeArm', agHeadUp, -0.50);
rotAgonyWorld('mixamorigLeftForeArm', agHeadFwd, 0.16);
rotAgonyWorld('mixamorigLeftForeArm', agHeadRight, 0.32);
rotAgonyWorld('mixamorigLeftHand', agHeadUp, 0.44);
rotAgonyWorld('mixamorigLeftHand', agHeadFwd, 0.01);
rotAgonyWorld('mixamorigLeftHand', agHeadRight, 0.20);
rotAgonyWorld('mixamorigRightArm', agHeadUp, 0.04);
rotAgonyWorld('mixamorigRightArm', agHeadRight, 0.37);
rotAgonyWorld('mixamorigRightForeArm', agHeadUp, 0.59);
rotAgonyWorld('mixamorigRightForeArm', agHeadFwd, -0.16);
rotAgonyWorld('mixamorigRightForeArm', agHeadRight, 0.32);
rotAgonyWorld('mixamorigRightHand', agHeadUp, -0.44);
rotAgonyWorld('mixamorigRightHand', agHeadFwd, -0.02);
rotAgonyWorld('mixamorigRightHand', agHeadRight, 0.20);
for (const side of ['Left', 'Right']) {
  for (const sub of ['Index1', 'Index2', 'Index3', 'Thumb1', 'Thumb2', 'Thumb3']) {
    const fb = bonesMeta.byName.get(`mixamorig${side}Hand${sub}`);
    if (fb) agonyCompQuats[fb.idx].slerp(fb.restQuat, 0.88).normalize();
  }
}

let agonyMetrics = measurePoseVertMetrics(groundedHipsPos, agonyCompQuats);
for (let clearStep = 0; clearStep < 8 && agonyMetrics.handInsideHelmet > 0; clearStep++) {
  rotAgonyWorld('mixamorigLeftForeArm', agHeadUp, -0.025);
  rotAgonyWorld('mixamorigRightForeArm', agHeadUp, 0.025);
  agonyMetrics = measurePoseVertMetrics(groundedHipsPos, agonyCompQuats);
}
if (
  agonyMetrics.minY < -0.005 ||
  agonyMetrics.minY > 0.005 ||
  agonyMetrics.maxY >= 1.00 ||
  agonyMetrics.lh2Hd < 0.22 ||
  agonyMetrics.lh2Hd > 0.33 ||
  agonyMetrics.rh2Hd < 0.22 ||
  agonyMetrics.rh2Hd > 0.33 ||
  agonyMetrics.handInsideHelmet > 0
) {
  throw new Error(
    `kneelAgonyDuck validation failed: minY=${agonyMetrics.minY.toFixed(4)} maxY=${agonyMetrics.maxY.toFixed(3)} Lh2Hd=${agonyMetrics.lh2Hd.toFixed(3)} Rh2Hd=${agonyMetrics.rh2Hd.toFixed(3)} handInHelmet=${agonyMetrics.handInsideHelmet}`,
  );
}
const kneelAgonyDuck = {
  hipsPos: groundedHipsPos,
  quats: agonyCompQuats.map(roundQuat),
};

// Extract authentic upright standing wide-stance loading base (`standLoad`) from Agony t=0.50s lower body + leveled bind spine
const rawStandSample = sampleFbxPose(AGONY_FBX_PATH, 0.50);
const standQuats = rawBonesMeta.map((mb, i) => {
  if (LOWER_BODY_SET.has(mb.name)) return rawStandSample.localQuats[i].clone();
  if (mb.name === 'mixamorigSpine') {
    const slightForward = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.10, 0, 0, 'YXZ'));
    const spineBindW = new THREE.Quaternion(...mb.bindQuat);
    return rawStandSample.worldQuats[HIPS_IDX].clone().invert().multiply(slightForward.multiply(spineBindW)).normalize();
  }
  return new THREE.Quaternion(...mb.restQuat);
});
const ungroundedStandMetrics = measurePoseVertMetrics(rawStandSample.hipsPos, standQuats);
const standGroundYOff = -ungroundedStandMetrics.minY;
const standLoad = {
  hipsPos: roundVec3([
    rawStandSample.hipsPos[0],
    rawStandSample.hipsPos[1] + standGroundYOff,
    rawStandSample.hipsPos[2],
  ]),
  quats: standQuats.map(roundQuat),
};

const mocapPoses = {
  boneNames: rawBonesMeta.map((b) => b.name),
  standLoad,
  kneelIdle,
  kneelIdleB,
  kneelAgonyDuck,
};
gltfNodes[0].extras.mocapPoses = mocapPoses;
console.log(
  `Mocap extracted: kneelYOff=+${groundYOff.toFixed(4)} standYOff=+${standGroundYOff.toFixed(4)} | standH=${(ungroundedStandMetrics.maxY - ungroundedStandMetrics.minY).toFixed(3)}m | kneelH=${(ungroundedMetrics.maxY - ungroundedMetrics.minY).toFixed(3)}m | agonyMaxY=${agonyMetrics.maxY.toFixed(3)} Lh2Hd=${agonyMetrics.lh2Hd.toFixed(3)} Rh2Hd=${agonyMetrics.rh2Hd.toFixed(3)}`,
);

function bakeClipFromPoses(name, dur, keys, evalFn) {
  const times = new Float32Array(keys + 1);
  const hipsT = new Float32Array((keys + 1) * 3);
  const rots = rawBonesMeta.map(() => new Float32Array((keys + 1) * 4));
  for (let k = 0; k <= keys; k++) {
    const u = k / keys;
    times[k] = u * dur;
    const pose = evalFn(u);
    hipsT.set(pose.translations[HIPS_IDX], k * 3);
    for (let j = 0; j < rawBonesMeta.length; j++) {
      rots[j].set(pose.rotations[j], k * 4);
    }
  }
  const tAcc = appendFloatAcc(times, 'SCALAR', 1, true);
  const samplers = [{ input: tAcc, interpolation: 'LINEAR', output: appendFloatAcc(hipsT, 'VEC3', 3, false) }];
  const channels = [{ sampler: 0, target: { node: FIRST_BONE_NODE + HIPS_IDX, path: 'translation' } }];
  for (let j = 0; j < rawBonesMeta.length; j++) {
    samplers.push({ input: tAcc, interpolation: 'LINEAR', output: appendFloatAcc(rots[j], 'VEC4', 4, false) });
    channels.push({ sampler: samplers.length - 1, target: { node: FIRST_BONE_NODE + j, path: 'rotation' } });
  }
  return { name, samplers, channels };
}

const idlePoseA = solveStandConsolePose(bonesMeta);
const idleClip = bakeClipFromPoses('Idle', 3.0, 24, (u) => {
  const b = Math.sin(u * Math.PI * 2) * 0.012;
  const pose = solveStandConsolePose(bonesMeta);
  pose.translations[HIPS_IDX][1] = idlePoseA.translations[HIPS_IDX][1] + b;
  return pose;
});
const reloadClip = bakeClipFromPoses('Mortar_Reload', 2.75, 44, (u) => solveMortarReloadKeyframe(bonesMeta, u, mocapPoses));

align4();
const finalBin = Buffer.concat(chunks);
const outGltf = {
  asset: { version: '2.0', generator: 'DefenseKit SoldierRigger v1 (Mixamo 34-Bone Transfer)' },
  scene: 0,
  scenes: [{ name: 'Scene', nodes: [0] }],
  nodes: gltfNodes,
  meshes: [
    {
      name: 'Soldier_Mesh',
      primitives: [
        {
          attributes: {
            POSITION: posAcc,
            NORMAL: normAcc,
            TEXCOORD_0: uvAcc,
            JOINTS_0: jAcc,
            WEIGHTS_0: wAcc,
          },
          indices: bodyOuterIdxAcc,
          material: 0,
          mode: 4,
        },
        {
          attributes: {
            POSITION: posAcc,
            NORMAL: normAcc,
            TEXCOORD_0: uvAcc,
            JOINTS_0: jAcc,
            WEIGHTS_0: wAcc,
          },
          indices: bodyCapIdxAcc,
          material: 1,
          mode: 4,
        },
      ],
    },
    {
      name: 'Soldier_Backpack_Mesh',
      primitives: [
        {
          attributes: {
            POSITION: bpPosAcc,
            NORMAL: bpNormAcc,
            TEXCOORD_0: bpUvAcc,
          },
          indices: bpOuterIdxAcc,
          material: 2,
          mode: 4,
        },
        {
          attributes: {
            POSITION: bpPosAcc,
            NORMAL: bpNormAcc,
            TEXCOORD_0: bpUvAcc,
          },
          indices: bpCapIdxAcc,
          material: 3,
          mode: 4,
        },
      ],
    },
  ],
  skins: [
    {
      name: 'Soldier_Skin',
      inverseBindMatrices: ibmAcc,
      skeleton: FIRST_BONE_NODE + HIPS_IDX,
      joints: rawBonesMeta.map((_, i) => FIRST_BONE_NODE + i),
    },
  ],
  materials: [
    {
      name: 'soldier_pbr_mat',
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: 0 },
        metallicFactor: 0.08,
        roughnessFactor: 0.84,
      },
    },
    {
      name: 'soldier_back_vest_mat',
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: 1 },
        metallicFactor: 0.08,
        roughnessFactor: 0.84,
      },
    },
    {
      name: 'soldier_backpack_mat',
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: 2 },
        metallicFactor: 0.06,
        roughnessFactor: 0.78,
      },
    },
    {
      name: 'soldier_pack_back_mat',
      pbrMetallicRoughness: {
        baseColorFactor: isExactFbxTopo ? [0.15, 0.17, 0.19, 1] : [0.24, 0.23, 0.17, 1],
        metallicFactor: 0.03,
        roughnessFactor: 0.92,
      },
    },
  ],
  textures: [
    { sampler: 0, source: 0 },
    { sampler: 0, source: 1 },
    { sampler: 0, source: 2 },
  ],
  samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
  images: [
    { name: 'soldier_albedo.png', mimeType: 'image/png', bufferView: pngBv },
    { name: 'soldier_back_vest_albedo.png', mimeType: 'image/png', bufferView: backVestPngBv },
    { name: 'soldier_backpack_albedo.png', mimeType: 'image/png', bufferView: backpackPngBv },
  ],
  buffers: [{ byteLength: finalBin.length }],
  bufferViews,
  accessors,
  animations: [idleClip, reloadClip],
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
writeFileSync(OUTPUT_GLB, outGlb);

// ---------------------------------------------------------------------------
// 5. Self-Validate Rigged Soldier.glb with Three.js GLTFLoader
// ---------------------------------------------------------------------------
if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
if (typeof globalThis.createImageBitmap === 'undefined') {
  globalThis.createImageBitmap = async () => ({ width: 2048, height: 2048, close() {} });
}
const parsed = await new GLTFLoader().parseAsync(outGlb.buffer.slice(outGlb.byteOffset, outGlb.byteOffset + outGlb.byteLength), '');
parsed.scene.updateMatrixWorld(true);
let skinnedMesh = null;
parsed.scene.traverse((o) => {
  if (o.isSkinnedMesh) skinnedMesh = o;
});
if (!skinnedMesh || skinnedMesh.skeleton.bones.length !== 34) {
  throw new Error('Validation failed: expected 1 SkinnedMesh with 34 bones');
}
const bpObj = parsed.scene.getObjectByName('Soldier_Backpack');
let bpTrisTotal = 0;
let bpHasSkinned = false;
const bodyMats = new Set();
const bodyMaps = new Set();
const bpMats = new Set();
const bpMaps = new Set();
parsed.scene.getObjectByName('Soldier_Mesh')?.traverse((o) => {
  if (o.isMesh && o.material) {
    bodyMats.add(o.material.name);
    if (o.material.map) bodyMaps.add(o.material.map);
  }
});
if (bpObj) {
  bpObj.traverse((o) => {
    if (o.isSkinnedMesh) bpHasSkinned = true;
    if (o.isMesh) {
      bpTrisTotal += (o.geometry?.index?.count ?? 0) / 3;
      if (o.material) {
        bpMats.add(o.material.name);
        if (o.material.map) bpMaps.add(o.material.map);
      }
    }
  });
}
if (!bpObj || bpHasSkinned || bpObj.parent?.name !== 'mixamorigSpine1' || bpTrisTotal < 1200) {
  throw new Error('Validation failed: expected separate rigid Soldier_Backpack under mixamorigSpine1');
}
for (const m of bpMats) {
  if (bodyMats.has(m)) throw new Error(`Validation failed: shared material ${m}`);
}
for (const tx of bpMaps) {
  if (bodyMaps.has(tx)) throw new Error('Validation failed: shared texture map between body and backpack');
}
const box = new THREE.Box3().setFromObject(parsed.scene);
const sz = box.getSize(new THREE.Vector3());
if (box.min.y < -0.001 || box.min.y > 0.002 || sz.y < 1.68 || sz.y > 1.72) {
  throw new Error(`Validation failed: bounds minY=${box.min.y.toFixed(4)} height=${sz.y.toFixed(4)}`);
}
if (parsed.animations.length !== 2) {
  throw new Error(`Validation failed: expected 2 clips, got ${parsed.animations.length}`);
}

console.log(`Rigged Soldier.glb cleanly: ${(outGlb.length / 1048576).toFixed(2)} MB | verts=${bodyPosArr.length / 3} | bodyTris=${(bodyOuterIdxArr.length + bodyCapIdxArr.length) / 3} | packTris=${bpTrisTotal} | loopPts=${M} | mats=${parsed.materials?.length ?? 4} | bones=${skinnedMesh.skeleton.bones.length} | minY=${box.min.y.toFixed(4)} height=${sz.y.toFixed(3)}m | maxPosDiff=${maxPosDiff.toFixed(6)} | clips=${parsed.animations.map((c) => c.name).join(',')}`);
