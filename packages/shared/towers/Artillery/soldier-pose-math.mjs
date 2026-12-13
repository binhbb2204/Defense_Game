/**
 * Shared 34-Bone Mixamo Skeleton World-Delta + 2-Bone Analytic IK Solver
 * used by `rig-soldier.mjs` (to bake initial rest/posed frames & animations into GLBs)
 * and `build-mortar-upgrades.mjs` (to embed pre-posed `Soldier.glb` rigs into LV0-LV5B).
 *
 * Coordinate convention of normalized `Soldier.glb` (`1.70 m` tall, feet at `y = 0`):
 *   +Z = facing forward, +Y = up, +X = soldier's LEFT, -X = soldier's RIGHT.
 */
import * as THREE from '../../../../apps/client/node_modules/three/build/three.module.js';

const DEG = Math.PI / 180;
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _u0 = new THREE.Vector3();
const _r0 = new THREE.Vector3();
const _f0 = new THREE.Vector3();
const _u1 = new THREE.Vector3();
const _r1 = new THREE.Vector3();
const _f1 = new THREE.Vector3();
const _m0 = new THREE.Matrix4();
const _m1 = new THREE.Matrix4();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const smooth01 = (x) => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};

export const LOWER_BODY_BONE_NAMES = new Set([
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

/** Computes precomputed bind metadata from parsed bone specs (`name, parentIdx, bindPos, bindQuat, restTrans`). */
export function buildSoldierBonesMeta(rawBones) {
  const byName = new Map();
  const bones = rawBones.map((b, idx) => {
    const bindPos = new THREE.Vector3(...b.bindPos);
    const bindQuat = new THREE.Quaternion(...b.bindQuat).normalize();
    const restTrans = new THREE.Vector3(...b.restTrans);
    const restQuat = new THREE.Quaternion(...b.restQuat).normalize();
    const entry = { idx, name: b.name, parentIdx: b.parentIdx, bindPos, bindQuat, restTrans, restQuat };
    byName.set(b.name, entry);
    return entry;
  });

  // Order indices topologically from Hips downward
  const topo = [];
  const depthOf = (idx) => {
    let d = 0;
    let cur = bones[idx].parentIdx;
    while (cur >= 0) {
      d++;
      cur = bones[cur].parentIdx;
    }
    return d;
  };
  for (let i = 0; i < bones.length; i++) topo.push(i);
  topo.sort((a, b) => depthOf(a) - depthOf(b));

  const dist = (a, b) => byName.get(a).bindPos.distanceTo(byName.get(b).bindPos);
  const dir = (a, b) => byName.get(b).bindPos.clone().sub(byName.get(a).bindPos).normalize();

  return {
    bones,
    byName,
    topo,
    lengths: {
      thigh: dist('mixamorigLeftUpLeg', 'mixamorigLeftLeg'),
      shin: dist('mixamorigLeftLeg', 'mixamorigLeftFoot'),
      upperArm: dist('mixamorigLeftArm', 'mixamorigLeftForeArm'),
      foreArm: dist('mixamorigLeftForeArm', 'mixamorigLeftHand'),
      handPalm: 0.045,
    },
    bindDirs: {
      armL: dir('mixamorigLeftArm', 'mixamorigLeftForeArm'),
      foreL: dir('mixamorigLeftForeArm', 'mixamorigLeftHand'),
      armR: dir('mixamorigRightArm', 'mixamorigRightForeArm'),
      foreR: dir('mixamorigRightForeArm', 'mixamorigRightHand'),
      upLegL: dir('mixamorigLeftUpLeg', 'mixamorigLeftLeg'),
      legL: dir('mixamorigLeftLeg', 'mixamorigLeftFoot'),
      footL: dir('mixamorigLeftFoot', 'mixamorigLeftToeBase'),
      upLegR: dir('mixamorigRightUpLeg', 'mixamorigRightLeg'),
      legR: dir('mixamorigRightLeg', 'mixamorigRightFoot'),
      footR: dir('mixamorigRightFoot', 'mixamorigRightToeBase'),
    },
  };
}

/** Creates an orthonormal delta rotation mapping `[u0, hint0]` to `[u1, hint1]`. */
function quatAlignBasis(u0, hint0, u1, hint1, outQ) {
  _u0.copy(u0).normalize();
  _r0.copy(hint0).addScaledVector(_u0, -_u0.dot(hint0));
  if (_r0.lengthSq() < 1e-6) _r0.set(0, 0, 1).addScaledVector(_u0, -_u0.z);
  _r0.normalize();
  _f0.crossVectors(_u0, _r0).normalize();

  _u1.copy(u1).normalize();
  _r1.copy(hint1).addScaledVector(_u1, -_u1.dot(hint1));
  if (_r1.lengthSq() < 1e-6) _r1.set(0, 0, 1).addScaledVector(_u1, -_u1.z);
  _r1.normalize();
  _f1.crossVectors(_u1, _r1).normalize();

  _m0.makeBasis(_u0, _r0, _f0);
  _m1.makeBasis(_u1, _r1, _f1);
  _m1.multiply(_m0.transpose());
  outQ.setFromRotationMatrix(_m1).normalize();
  return outQ;
}

/** Law-of-cosines 2-bone IK solver in `Soldier_Rig_Root` space, returning elbow joint & orthonormal pole plane. */
export function solveTwoBoneIK(rootPos, targetPos, L1, L2, poleDir, outMid, outPoleOrtho = null) {
  _vA.subVectors(targetPos, rootPos);
  const rawD = Math.max(1e-4, _vA.length());
  _vA.divideScalar(rawD);
  const minD = Math.abs(L1 - L2) + 0.012;
  const hardMax = L1 + L2 - 0.014;
  const softZone = 0.085;
  const softStart = hardMax - softZone;
  const dClamped = Math.max(rawD, minD);
  const d = dClamped > softStart ? softStart + softZone * Math.tanh((dClamped - softStart) / softZone) : dClamped;
  const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  _vB.copy(poleDir).addScaledVector(_vA, -poleDir.dot(_vA));
  if (_vB.lengthSq() < 1e-6) _vB.set(0, 0, 1).addScaledVector(_vA, -_vA.z);
  _vB.normalize();
  if (outPoleOrtho) outPoleOrtho.copy(_vB);

  outMid.copy(rootPos).addScaledVector(_vA, cosA * L1).addScaledVector(_vB, sinA * L1);
}

/**
 * Evaluates a complete 34-bone pose in `Soldier_Rig_Root` space using world-delta rotations + 2-bone IK.
 * Returns `{ translations: number[][], rotations: number[][] }` indexed `0..33`.
 */
export function evaluateSoldierPose(meta, cfg) {
  const {
    hipsPos = [0, 0.835, 0.03],
    hipsRot = [0, 0, 0],
    spineRot = [0.06, 0, 0],
    spine1Rot = [0.05, 0, 0],
    spine2Rot = [0.04, 0, 0],
    neckRot = [-0.04, 0, 0],
    headRot = [-0.08, 0, 0],
    shoulderLRot = [0, 0, -0.08],
    shoulderRRot = [0, 0, 0.08],
    footL = [0.145, 0.132, 0.01],
    footR = [-0.145, 0.132, 0.04],
    toeLDelta = [0, 0, 0],
    toeRDelta = [0, 0, 0],
    kneePoleL = [0.14, 0.20, 1.0],
    kneePoleR = [-0.14, 0.20, 1.0],
    handL = [0.16, 1.08, 0.34],
    handR = [-0.16, 1.08, 0.34],
    elbowPoleL = [0.65, -0.58, -0.45],
    elbowPoleR = [-0.65, -0.58, -0.45],
    palmHintL = [-1, 0, 0],
    palmHintR = [1, 0, 0],
    fingerCurl = 0.55,
  } = cfg;

  const N = meta.bones.length;
  const worldPos = Array.from({ length: N }, () => new THREE.Vector3());
  const worldQuat = Array.from({ length: N }, () => new THREE.Quaternion());
  const localTrans = Array.from({ length: N }, (_, i) => meta.bones[i].restTrans.clone());
  const localQuat = Array.from({ length: N }, (_, i) => meta.bones[i].restQuat.clone());

  const eulerDelta = (rx, ry, rz) => _qA.setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')).clone();
  const applyDelta = (name, rx, ry, rz) => {
    const b = meta.byName.get(name);
    if (!b) return;
    const dQ = eulerDelta(rx, ry, rz);
    worldQuat[b.idx].multiplyQuaternions(dQ, b.bindQuat).normalize();
    if (b.parentIdx >= 0) {
      localQuat[b.idx].copy(worldQuat[b.parentIdx]).invert().multiply(worldQuat[b.idx]).normalize();
      worldPos[b.idx].copy(b.restTrans).applyQuaternion(worldQuat[b.parentIdx]).add(worldPos[b.parentIdx]);
    } else {
      localQuat[b.idx].copy(worldQuat[b.idx]);
    }
  };
  const propagateChild = (name) => {
    const b = meta.byName.get(name);
    if (!b || b.parentIdx < 0) return;
    worldPos[b.idx].copy(b.restTrans).applyQuaternion(worldQuat[b.parentIdx]).add(worldPos[b.parentIdx]);
    worldQuat[b.idx].multiplyQuaternions(worldQuat[b.parentIdx], localQuat[b.idx]).normalize();
  };
  const aimBone = (name, bindDir, targetDir, bindHint, targetHint) => {
    const b = meta.byName.get(name);
    if (!b) return;
    if (b.parentIdx >= 0) {
      worldPos[b.idx].copy(b.restTrans).applyQuaternion(worldQuat[b.parentIdx]).add(worldPos[b.parentIdx]);
    }
    const dQ = quatAlignBasis(bindDir, bindHint, targetDir, targetHint, _qB);
    worldQuat[b.idx].multiplyQuaternions(dQ, b.bindQuat).normalize();
    if (b.parentIdx >= 0) {
      localQuat[b.idx].copy(worldQuat[b.parentIdx]).invert().multiply(worldQuat[b.idx]).normalize();
    } else {
      localQuat[b.idx].copy(worldQuat[b.idx]);
    }
  };

  // 1. Hips + Spine + Neck + Head + Clavicles
  const hipsB = meta.byName.get('mixamorigHips');
  localTrans[hipsB.idx].set(...hipsPos);
  worldPos[hipsB.idx].set(...hipsPos);
  applyDelta('mixamorigHips', ...hipsRot);
  applyDelta('mixamorigSpine', ...spineRot);
  applyDelta('mixamorigSpine1', ...spine1Rot);
  applyDelta('mixamorigSpine2', ...spine2Rot);
  applyDelta('mixamorigNeck', ...neckRot);
  applyDelta('mixamorigHead', ...headRot);
  applyDelta('mixamorigLeftShoulder', ...shoulderLRot);
  applyDelta('mixamorigRightShoulder', ...shoulderRRot);

  // 2. Solve Legs (2-bone IK from UpLeg -> Leg -> Foot)
  const kneeMid = new THREE.Vector3();
  const ankleTgt = new THREE.Vector3();
  for (const [upName, shinName, footName, toeName, upBind, legBind, footBind, ftArr, poleArr, toeD, sSign] of [
    ['mixamorigLeftUpLeg', 'mixamorigLeftLeg', 'mixamorigLeftFoot', 'mixamorigLeftToeBase', meta.bindDirs.upLegL, meta.bindDirs.legL, meta.bindDirs.footL, footL, kneePoleL, toeLDelta, 1],
    ['mixamorigRightUpLeg', 'mixamorigRightLeg', 'mixamorigRightFoot', 'mixamorigRightToeBase', meta.bindDirs.upLegR, meta.bindDirs.legR, meta.bindDirs.footR, footR, kneePoleR, toeRDelta, -1],
  ]) {
    propagateChild(upName);
    const upIdx = meta.byName.get(upName).idx;
    ankleTgt.set(...ftArr);
    const poleV = _vC.set(...poleArr).normalize();
    solveTwoBoneIK(worldPos[upIdx], ankleTgt, meta.lengths.thigh, meta.lengths.shin, poleV, kneeMid);
    const thighDir = kneeMid.clone().sub(worldPos[upIdx]).normalize();
    const shinDir = ankleTgt.clone().sub(kneeMid).normalize();
    const fwdHint = new THREE.Vector3(sSign * 0.10, 0, 1);
    aimBone(upName, upBind, thighDir, new THREE.Vector3(0, 0, 1), fwdHint);
    aimBone(shinName, legBind, shinDir, new THREE.Vector3(0, 0, 1), poleV);
    // Keep foot flat relative to root + optional toe/ankle tilt
    const footFwd = new THREE.Vector3(0, -0.78, 0.62).applyEuler(new THREE.Euler(...toeD, 'YXZ')).normalize();
    aimBone(footName, footBind, footFwd, new THREE.Vector3(sSign * -1, 0, 0), new THREE.Vector3(sSign * -1, 0, 0));
    propagateChild(toeName);
    const toeB = meta.byName.get(toeName);
    if (toeB) {
      applyDelta(toeName, toeD[0] * 0.4, toeD[1], toeD[2]);
    }
  }

  // 3. Solve Arms (2-bone IK from Arm -> ForeArm -> Hand)
  const elbowMid = new THREE.Vector3();
  const wristTgt = new THREE.Vector3();
  for (const [armName, foreName, handName, armBind, foreBind, handArr, poleArr, pHint, sSign] of [
    ['mixamorigLeftArm', 'mixamorigLeftForeArm', 'mixamorigLeftHand', meta.bindDirs.armL, meta.bindDirs.foreL, handL, elbowPoleL, palmHintL, 1],
    ['mixamorigRightArm', 'mixamorigRightForeArm', 'mixamorigRightHand', meta.bindDirs.armR, meta.bindDirs.foreR, handR, elbowPoleR, palmHintR, -1],
  ]) {
    propagateChild(armName);
    const armIdx = meta.byName.get(armName).idx;
    const poleV = _vC.set(...poleArr).normalize();
    wristTgt.set(...handArr);
    solveTwoBoneIK(worldPos[armIdx], wristTgt, meta.lengths.upperArm, meta.lengths.foreArm + meta.lengths.handPalm, poleV, elbowMid);
    const upperDir = elbowMid.clone().sub(worldPos[armIdx]).normalize();
    const foreDir = wristTgt.clone().sub(elbowMid).normalize();
    aimBone(armName, armBind, upperDir, new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0.25, 1));
    aimBone(foreName, foreBind, foreDir, new THREE.Vector3(0, -1, 0), new THREE.Vector3(...pHint));
    // Orient Hand aligned smoothly along forearm toward target + subtle finger curl
    aimBone(handName, foreBind, foreDir, new THREE.Vector3(0, -1, 0), new THREE.Vector3(...pHint));

    const sideTag = sSign > 0 ? 'Left' : 'Right';
    for (const fB of ['Index1', 'Index2', 'Index3', 'Thumb1', 'Thumb2', 'Thumb3']) {
      const fb = meta.byName.get(`mixamorig${sideTag}Hand${fB}`);
      if (!fb) continue;
      const isThumb = fB.startsWith('Thumb');
      const curl = fingerCurl * (isThumb ? 0.35 : 0.65);
      const qCurl = _qA.setFromEuler(new THREE.Euler(0, 0, sSign * curl, 'XYZ'));
      localQuat[fb.idx].copy(fb.restQuat).multiply(qCurl).normalize();
      propagateChild(fb.name);
    }
  }

  return {
    translations: localTrans.map((v) => [v.x, v.y, v.z]),
    rotations: localQuat.map((q) => [q.x, q.y, q.z, q.w]),
  };
}

/** Athletic standing remote-console pose (`y = 0` feet planted cleanly, hands on console controls). */
export function solveStandConsolePose(meta) {
  return evaluateSoldierPose(meta, {
    hipsPos: [0.0, 0.835, 0.015],
    hipsRot: [0.02, 0.0, 0.0],
    spineRot: [0.07, 0.0, 0.0],
    spine1Rot: [0.06, 0.0, 0.0],
    spine2Rot: [0.05, 0.0, 0.0],
    neckRot: [-0.02, 0.0, 0.0],
    headRot: [0.16, 0.0, 0.0],
    shoulderLRot: [0.04, 0.06, -0.05],
    shoulderRRot: [0.04, -0.06, 0.05],
    footL: [0.145, 0.132, 0.01],
    footR: [-0.145, 0.132, 0.03],
    handL: [0.125, 1.07, 0.32],
    handR: [-0.125, 1.07, 0.32],
    elbowPoleL: [0.55, -0.65, -0.50],
    elbowPoleR: [-0.55, -0.65, -0.50],
    palmHintL: [-0.25, -0.95, 0.10],
    palmHintR: [0.25, -0.95, 0.10],
    fingerCurl: 0.42,
  });
}

/** Resolves bone index map from mocap `boneNames` into `meta.bones` order. */
function mapMocapIndices(meta, mocapPoses) {
  const byMocapName = new Map(mocapPoses.boneNames.map((n, i) => [n, i]));
  return meta.bones.map((b) => byMocapName.get(b.name) ?? b.idx);
}

/**
 * Evaluates a 34-bone loader pose directly from Mixamo mocap (`standLoad` <-> `kneelIdle` lower body +
 * `kneelAgonyDuck` ear-cover blend + singularity-free elbow-plane 2-bone arm IK).
 */
export function solveMocapKneelPose(meta, mocapPoses, opts = {}) {
  const {
    standToKneel = 1.0,
    hipsLiftY = 0,
    spinePitch = 0,
    spineYaw = 0,
    headPitch = 0,
    headYaw = 0,
    agonyWeight = 0,
    handL = [0.20, 0.96, 0.34],
    handR = [-0.04, 0.96, 0.34],
    fingerCurl = 0.58,
  } = opts;

  const N = meta.bones.length;
  const idxMap = mapMocapIndices(meta, mocapPoses);
  const standSrc = mocapPoses.standLoad ?? mocapPoses.kneelIdle;
  const kneelSrc = mocapPoses.kneelIdle;
  const agonySrc = mocapPoses.kneelAgonyDuck;
  const tk = clamp(standToKneel, 0, 1);

  const localTrans = Array.from({ length: N }, (_, i) => meta.bones[i].restTrans.clone());
  const standQuats = Array.from({ length: N }, (_, i) => {
    const q = standSrc.quats[idxMap[i]];
    return new THREE.Quaternion(q[0], q[1], q[2], q[3]).normalize();
  });
  const kneelQuats = Array.from({ length: N }, (_, i) => {
    const q = kneelSrc.quats[idxMap[i]];
    return new THREE.Quaternion(q[0], q[1], q[2], q[3]).normalize();
  });
  const agonyQuats = Array.from({ length: N }, (_, i) => {
    const q = agonySrc.quats[idxMap[i]];
    return new THREE.Quaternion(q[0], q[1], q[2], q[3]).normalize();
  });
  const localQuat = Array.from({ length: N }, (_, i) => standQuats[i].clone().slerp(kneelQuats[i], tk).normalize());

  const hipsB = meta.byName.get('mixamorigHips');
  const hS = standSrc.hipsPos;
  const hK = kneelSrc.hipsPos;
  localTrans[hipsB.idx].set(
    THREE.MathUtils.lerp(hS[0], hK[0], tk),
    THREE.MathUtils.lerp(hS[1], hK[1], tk) + hipsLiftY,
    THREE.MathUtils.lerp(hS[2], hK[2], tk),
  );

  if (agonyWeight >= 0.999 && tk >= 0.999) {
    for (let i = 0; i < N; i++) {
      if (!LOWER_BODY_BONE_NAMES.has(meta.bones[i].name)) {
        localQuat[i].copy(agonyQuats[i]);
      }
    }
    return {
      translations: localTrans.map((v) => [v.x, v.y, v.z]),
      rotations: localQuat.map((q) => [q.x, q.y, q.z, q.w]),
    };
  }

  const worldPos = Array.from({ length: N }, () => new THREE.Vector3());
  const worldQuat = Array.from({ length: N }, () => new THREE.Quaternion());
  const propagateFK = () => {
    for (const idx of meta.topo) {
      const b = meta.bones[idx];
      if (b.parentIdx >= 0) {
        worldPos[idx].copy(localTrans[idx]).applyQuaternion(worldQuat[b.parentIdx]).add(worldPos[b.parentIdx]);
        worldQuat[idx].multiplyQuaternions(worldQuat[b.parentIdx], localQuat[idx]).normalize();
      } else {
        worldPos[idx].copy(localTrans[idx]);
        worldQuat[idx].copy(localQuat[idx]).normalize();
      }
    }
  };
  propagateFK();

  // Apply additive world-space torso & head lean/twist around upright root Y & local pitch axes
  const twistWeights = [
    ['mixamorigSpine', 0.38, 0.38],
    ['mixamorigSpine1', 0.34, 0.34],
    ['mixamorigSpine2', 0.28, 0.28],
    ['mixamorigNeck', 0.0, 0.0, 0.40, 0.40],
    ['mixamorigHead', 0.0, 0.0, 0.60, 0.60],
  ];
  for (const row of twistWeights) {
    const b = meta.byName.get(row[0]);
    if (!b || b.parentIdx < 0) continue;
    const rx = (row[1] ? spinePitch * row[1] : 0) + (row[3] ? headPitch * row[3] : 0);
    const ry = (row[2] ? spineYaw * row[2] : 0) + (row[4] ? headYaw * row[4] : 0);
    if (Math.abs(rx) > 1e-5 || Math.abs(ry) > 1e-5) {
      _qA.setFromEuler(new THREE.Euler(rx, ry, 0, 'YXZ'));
      const desiredW = _qB.multiplyQuaternions(_qA, worldQuat[b.idx]).normalize();
      localQuat[b.idx].copy(worldQuat[b.parentIdx]).invert().multiply(desiredW).normalize();
      propagateFK();
    }
  }

  // Solve 2-bone arm IK ONLY on Arm -> ForeArm -> Hand with singularity-free elbow-plane alignment
  const aimWorldBone = (name, u0, h0, u1, h1) => {
    const b = meta.byName.get(name);
    if (!b || b.parentIdx < 0) return;
    worldPos[b.idx].copy(localTrans[b.idx]).applyQuaternion(worldQuat[b.parentIdx]).add(worldPos[b.parentIdx]);
    const dQ = quatAlignBasis(u0, h0, u1, h1, _qB);
    worldQuat[b.idx].multiplyQuaternions(dQ, b.bindQuat).normalize();
    localQuat[b.idx].copy(worldQuat[b.parentIdx]).invert().multiply(worldQuat[b.idx]).normalize();
  };

  const elbowMid = new THREE.Vector3();
  const poleOrtho = new THREE.Vector3();
  const bendAxis = new THREE.Vector3();
  const armHint = new THREE.Vector3();
  const foreHint = new THREE.Vector3();
  const wristTgt = new THREE.Vector3();
  const upAxis = new THREE.Vector3(0, 1, 0);
  const bindElbowOut = new THREE.Vector3(0, 0, -1);
  const aimYaw = spineYaw * 0.70;
  for (const [armN, foreN, handN, armBind, foreBind, handArr, sSign] of [
    ['mixamorigLeftArm', 'mixamorigLeftForeArm', 'mixamorigLeftHand', meta.bindDirs.armL, meta.bindDirs.foreL, handL, 1],
    ['mixamorigRightArm', 'mixamorigRightForeArm', 'mixamorigRightHand', meta.bindDirs.armR, meta.bindDirs.foreR, handR, -1],
  ]) {
    const armB = meta.byName.get(armN);
    const armIdx = armB.idx;
    worldPos[armIdx].copy(localTrans[armIdx]).applyQuaternion(worldQuat[armB.parentIdx]).add(worldPos[armB.parentIdx]);
    wristTgt.set(...handArr);
    const poleV = _vC.set(sSign * 0.72, -0.58, -0.36).applyAxisAngle(upAxis, aimYaw).normalize();
    solveTwoBoneIK(worldPos[armIdx], wristTgt, meta.lengths.upperArm, meta.lengths.foreArm + meta.lengths.handPalm, poleV, elbowMid, poleOrtho);
    const upperDir = elbowMid.clone().sub(worldPos[armIdx]).normalize();
    const foreDir = wristTgt.clone().sub(elbowMid).normalize();
    bendAxis.crossVectors(_vA, poleOrtho).normalize();
    armHint.crossVectors(bendAxis, upperDir).normalize();
    foreHint.crossVectors(bendAxis, foreDir).normalize();
    aimWorldBone(armN, armBind, bindElbowOut, upperDir, armHint);
    aimWorldBone(foreN, foreBind, bindElbowOut, foreDir, foreHint);
    aimWorldBone(handN, foreBind, bindElbowOut, foreDir, foreHint);

    const sideTag = sSign > 0 ? 'Left' : 'Right';
    for (const fB of ['Index1', 'Index2', 'Index3', 'Thumb1', 'Thumb2', 'Thumb3']) {
      const fb = meta.byName.get(`mixamorig${sideTag}Hand${fB}`);
      if (!fb) continue;
      const isThumb = fB.startsWith('Thumb');
      const curl = fingerCurl * (isThumb ? 0.35 : 0.65);
      const qCurl = _qA.setFromEuler(new THREE.Euler(0, 0, sSign * curl, 'XYZ'));
      localQuat[fb.idx].copy(fb.restQuat).multiply(qCurl).normalize();
    }
  }

  if (agonyWeight > 1e-4) {
    const tAg = smooth01(agonyWeight);
    for (let i = 0; i < N; i++) {
      if (!LOWER_BODY_BONE_NAMES.has(meta.bones[i].name)) {
        localQuat[i].slerp(agonyQuats[i], tAg).normalize();
      }
    }
  }

  return {
    translations: localTrans.map((v) => [v.x, v.y, v.z]),
    rotations: localQuat.map((q) => [q.x, q.y, q.z, q.w]),
  };
}

/** Upright athletic standing loader pose for tall 1:1 81mm mortar (holding ready 81mm bomb at chest height). */
export function solveStandLoaderReadyPose(meta, mocapPoses = null, handOverride = null) {
  if (mocapPoses?.standLoad && mocapPoses?.kneelIdle && mocapPoses?.kneelAgonyDuck) {
    return solveMocapKneelPose(meta, mocapPoses, {
      standToKneel: 0.0,
      hipsLiftY: 0,
      spinePitch: 0.10,
      spineYaw: 0.06,
      headPitch: -0.04,
      headYaw: 0.04,
      agonyWeight: 0,
      handL: handOverride?.handL ?? [0.06, 0.96, 0.34],
      handR: handOverride?.handR ?? [-0.06, 0.96, 0.34],
      fingerCurl: 0.58,
    });
  }
  return solveStandConsolePose(meta);
}

/** Combat-kneeling ready pose for LV0 mortar loader (grounded `Rifle Kneel Idle.fbx` stance holding 81mm bomb). */
export function solveKneelReadyPose(meta, mocapPoses = null, handOverride = null) {
  if (mocapPoses?.kneelIdle && mocapPoses?.kneelAgonyDuck) {
    return solveMocapKneelPose(meta, mocapPoses, {
      standToKneel: 1.0,
      hipsLiftY: 0,
      spinePitch: 0.04,
      spineYaw: 0.12,
      headPitch: -0.04,
      headYaw: 0.08,
      agonyWeight: 0,
      handL: handOverride?.handL ?? [0.10, 0.72, 0.34],
      handR: handOverride?.handR ?? [-0.04, 0.72, 0.34],
      fingerCurl: 0.58,
    });
  }
  return evaluateSoldierPose(meta, {
    hipsPos: [0.0, 0.56, -0.04],
    hipsRot: [0.08, 0.08, 0.0],
    spineRot: [0.12, 0.06, 0.0],
    spine1Rot: [0.08, 0.05, 0.0],
    spine2Rot: [0.06, 0.05, 0.0],
    neckRot: [-0.06, 0.0, 0.0],
    headRot: [-0.08, 0.0, 0.0],
    shoulderLRot: [0.08, 0.10, -0.05],
    shoulderRRot: [0.08, -0.10, 0.05],
    footL: [0.14, 0.125, -0.32],
    footR: [-0.15, 0.132, 0.24],
    toeLDelta: [-0.65, 0, 0],
    toeRDelta: [0, 0, 0],
    kneePoleL: [0.15, -0.25, 0.92],
    kneePoleR: [-0.16, 0.35, 0.92],
    handL: [0.11, 0.86, 0.32],
    handR: [-0.11, 0.86, 0.32],
    elbowPoleL: [0.60, -0.60, -0.45],
    elbowPoleR: [-0.60, -0.60, -0.45],
    palmHintL: [-1, 0, 0],
    palmHintR: [1, 0, 0],
    fingerCurl: 0.60,
  });
}

/** Standalone preview clip keyframe `u in [0, 1]` for `Soldier.glb` IRL stand-drop -> kneel-cover mortar drill. */
export function solveMortarReloadKeyframe(meta, u, mocapPoses = null) {
  const ease = (a, b, val) => smooth01((val - a) / (b - a));
  if (mocapPoses?.standLoad && mocapPoses?.kneelIdle && mocapPoses?.kneelAgonyDuck) {
    let standToKneel = 1.0;
    let spinePitch = 0.04;
    let spineYaw = 0.95;
    let headPitch = 0;
    let headYaw = 0;
    let agonyWeight = 1.0;
    let handL = [0.14, 0.78, 0.24];
    let handR = [-0.08, 0.78, 0.24];
    let fingerCurl = 0.55;

    if (u < 0.15) {
      standToKneel = 1.0;
      agonyWeight = 1.0;
    } else if (u < 0.38) {
      const t = ease(0.15, 0.38, u);
      standToKneel = THREE.MathUtils.lerp(1.0, 0.35, t);
      agonyWeight = Math.max(0, 1 - (u - 0.15) / 0.19);
      spinePitch = THREE.MathUtils.lerp(0.12, 0.42, t);
      spineYaw = THREE.MathUtils.lerp(0.95, 1.35, t);
      headPitch = 0.24 * t;
      handL = [0.42, 0.50, -0.02];
      handR = [0.30, 0.50, 0.04];
      fingerCurl = 0.72 * t;
    } else if (u < 0.58) {
      const t = ease(0.38, 0.58, u);
      standToKneel = THREE.MathUtils.lerp(0.35, 0.0, t);
      agonyWeight = 0;
      spinePitch = THREE.MathUtils.lerp(0.42, 0.22, t);
      spineYaw = THREE.MathUtils.lerp(1.35, -0.22, t);
      headPitch = THREE.MathUtils.lerp(0.24, -0.08, t);
      handL = [THREE.MathUtils.lerp(0.42, 0.06, t), THREE.MathUtils.lerp(0.50, 1.24, t), THREE.MathUtils.lerp(-0.02, 0.42, t)];
      handR = [THREE.MathUtils.lerp(0.30, -0.06, t), THREE.MathUtils.lerp(0.50, 1.22, t), THREE.MathUtils.lerp(0.04, 0.42, t)];
      fingerCurl = 0.75;
    } else if (u < 0.72) {
      const t = ease(0.58, 0.72, u);
      standToKneel = 0.0;
      agonyWeight = 0;
      spinePitch = THREE.MathUtils.lerp(0.22, 0.28, t);
      spineYaw = -0.22;
      headPitch = THREE.MathUtils.lerp(-0.08, 0.04, t);
      handL = [0.06, THREE.MathUtils.lerp(1.24, 1.12, t), 0.38];
      handR = [-0.06, THREE.MathUtils.lerp(1.22, 1.10, t), 0.38];
      fingerCurl = 0.45 * (1 - t * 0.4);
    } else {
      const t = u < 0.88 ? ease(0.72, 0.88, u) : 1.0;
      standToKneel = t;
      agonyWeight = t;
      spinePitch = 0.14;
      spineYaw = THREE.MathUtils.lerp(-0.22, 0.95, t);
      handL = [0.06, THREE.MathUtils.lerp(1.12, 0.78, t), THREE.MathUtils.lerp(0.38, 0.24, t)];
      handR = [-0.06, THREE.MathUtils.lerp(1.10, 0.78, t), THREE.MathUtils.lerp(0.38, 0.24, t)];
      fingerCurl = 0.20;
    }

    return solveMocapKneelPose(meta, mocapPoses, {
      standToKneel,
      hipsLiftY: 0,
      spinePitch,
      spineYaw,
      headPitch,
      headYaw,
      agonyWeight,
      handL,
      handR,
      fingerCurl,
    });
  }

  let hipsY = 0.45;
  let torsoPitch = 0.62;
  let torsoYaw = -0.88;
  let headPitch = 0.28;
  let headYaw = -0.48;
  let kneel = 1.0;
  let handL = [0.145, 0.86, 0.14];
  let handR = [-0.145, 0.86, 0.14];
  let curl = 0.15;

  if (u < 0.16) {
    // Hold blast crouch covering ears
    kneel = 1.0;
  } else if (u < 0.36) {
    // Turn back toward rear basket/crate & grab 81mm bomb
    const t = ease(0.16, 0.36, u);
    kneel = 1 - t * 0.22;
    hipsY = THREE.MathUtils.lerp(0.45, 0.56, t);
    torsoPitch = THREE.MathUtils.lerp(0.62, 0.48, t);
    torsoYaw = THREE.MathUtils.lerp(-0.88, -1.75, t);
    headYaw = THREE.MathUtils.lerp(-0.48, -0.25, t);
    handL = [THREE.MathUtils.lerp(0.14, -0.24, t), THREE.MathUtils.lerp(0.86, 0.58, t), THREE.MathUtils.lerp(0.14, -0.22, t)];
    handR = [THREE.MathUtils.lerp(-0.14, -0.38, t), THREE.MathUtils.lerp(0.86, 0.58, t), THREE.MathUtils.lerp(0.14, -0.14, t)];
    curl = 0.72 * t;
  } else if (u < 0.56) {
    // Rise & lift bomb overhead above muzzle (+Z)
    const t = ease(0.36, 0.56, u);
    kneel = THREE.MathUtils.lerp(0.78, 0.0, t);
    hipsY = THREE.MathUtils.lerp(0.56, 0.78, t);
    torsoPitch = THREE.MathUtils.lerp(0.48, 0.04, t);
    torsoYaw = THREE.MathUtils.lerp(-1.75, 0.08, t);
    headPitch = THREE.MathUtils.lerp(0.28, -0.14, t);
    headYaw = THREE.MathUtils.lerp(-0.25, 0.0, t);
    handL = [THREE.MathUtils.lerp(-0.24, 0.08, t), THREE.MathUtils.lerp(0.58, 1.38, t), THREE.MathUtils.lerp(-0.22, 0.44, t)];
    handR = [THREE.MathUtils.lerp(-0.38, -0.06, t), THREE.MathUtils.lerp(0.58, 1.36, t), THREE.MathUtils.lerp(-0.14, 0.44, t)];
    curl = 0.78;
  } else if (u < 0.74) {
    // Drop bomb smoothly into tube mouth
    const t = ease(0.56, 0.74, u);
    kneel = 0.0;
    hipsY = THREE.MathUtils.lerp(0.78, 0.74, t);
    torsoPitch = THREE.MathUtils.lerp(0.04, 0.18, t);
    torsoYaw = 0.08;
    headPitch = THREE.MathUtils.lerp(-0.14, 0.04, t);
    headYaw = 0;
    handL = [0.08, THREE.MathUtils.lerp(1.38, 1.18, t), THREE.MathUtils.lerp(0.44, 0.42, t)];
    handR = [-0.06, THREE.MathUtils.lerp(1.36, 1.16, t), THREE.MathUtils.lerp(0.44, 0.42, t)];
    curl = 0.65 * (1 - t * 0.5);
  } else {
    // Drop fast kneeling low & clamp both hands over ears
    const t = u < 0.90 ? ease(0.74, 0.90, u) : 1.0;
    kneel = t;
    hipsY = THREE.MathUtils.lerp(0.74, 0.45, t);
    torsoPitch = THREE.MathUtils.lerp(0.18, 0.62, t);
    torsoYaw = THREE.MathUtils.lerp(0.08, -0.88, t);
    headPitch = THREE.MathUtils.lerp(0.04, 0.28, t);
    headYaw = THREE.MathUtils.lerp(0, -0.48, t);
    // Estimate ear position around ducked head center (~[0.0, 0.85, 0.22])
    handL = [THREE.MathUtils.lerp(0.08, 0.145, t), THREE.MathUtils.lerp(1.18, 0.86, t), THREE.MathUtils.lerp(0.42, 0.14, t)];
    handR = [THREE.MathUtils.lerp(-0.06, -0.145, t), THREE.MathUtils.lerp(1.16, 0.86, t), THREE.MathUtils.lerp(0.42, 0.14, t)];
    curl = 0.15;
  }

  const sp = torsoPitch * 0.34;
  const sy = torsoYaw * 0.28;
  const earCover = u < 0.16 ? 1.0 : u < 0.36 ? Math.max(0, 1 - ease(0.16, 0.36, u) * 2.2) : u >= 0.74 ? ease(0.74, 0.90, u) : 0;
  const pose = evaluateSoldierPose(meta, {
    hipsPos: [0, hipsY, -0.04 * kneel],
    hipsRot: [sp * 0.6, torsoYaw * 0.40, 0],
    spineRot: [sp, sy, 0],
    spine1Rot: [sp, sy * 0.8, 0],
    spine2Rot: [sp, sy * 0.6, 0],
    neckRot: [headPitch * 0.35, headYaw * 0.4, 0],
    headRot: [headPitch * 0.65, headYaw * 0.6, 0],
    shoulderLRot: [0.16 * kneel, 0.15 * kneel, -0.06],
    shoulderRRot: [0.16 * kneel, -0.15 * kneel, 0.06],
    footL: [0.145, THREE.MathUtils.lerp(0.132, 0.115, kneel), THREE.MathUtils.lerp(0.02, -0.36, kneel)],
    footR: [-0.145, 0.132, THREE.MathUtils.lerp(0.04, 0.24, kneel)],
    toeLDelta: [-0.75 * kneel, 0, 0],
    kneePoleL: [0.14, THREE.MathUtils.lerp(0.25, -0.35, kneel), 0.92],
    kneePoleR: [-0.15, 0.32, 0.94],
    handL,
    handR,
    elbowPoleL: [0.72, -0.45, -0.30],
    elbowPoleR: [-0.72, -0.45, -0.30],
    palmHintL: kneel > 0.5 ? [-1, 0, 0] : [-0.85, -0.3, 0.2],
    palmHintR: kneel > 0.5 ? [1, 0, 0] : [0.85, -0.3, 0.2],
    fingerCurl: curl,
  });
  if (earCover > 0) {
    // Re-evaluate with exact live Head earcup centers computed in root space
    const headQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(headPitch, torsoYaw * 0.72 + headYaw, 0, 'YXZ'));
    const headApprox = new THREE.Vector3(0, hipsY + 0.52 * Math.cos(torsoPitch * 0.55), 0.45 * Math.sin(torsoPitch * 0.55));
    const eL = new THREE.Vector3(0.148, 0.070, 0.032).applyQuaternion(headQ).add(headApprox);
    const eR = new THREE.Vector3(-0.148, 0.070, 0.032).applyQuaternion(headQ).add(headApprox);
    const hLArr = [THREE.MathUtils.lerp(handL[0], eL.x, earCover), THREE.MathUtils.lerp(handL[1], eL.y, earCover), THREE.MathUtils.lerp(handL[2], eL.z, earCover)];
    const hRArr = [THREE.MathUtils.lerp(handR[0], eR.x, earCover), THREE.MathUtils.lerp(handR[1], eR.y, earCover), THREE.MathUtils.lerp(handR[2], eR.z, earCover)];
    return evaluateSoldierPose(meta, {
      hipsPos: [0, hipsY, -0.04 * kneel],
      hipsRot: [sp * 0.6, torsoYaw * 0.40, 0],
      spineRot: [sp, sy, 0],
      spine1Rot: [sp, sy * 0.8, 0],
      spine2Rot: [sp, sy * 0.6, 0],
      neckRot: [headPitch * 0.35, headYaw * 0.4, 0],
      headRot: [headPitch * 0.65, headYaw * 0.6, 0],
      shoulderLRot: [0.16 * kneel, 0.15 * kneel, -0.06],
      shoulderRRot: [0.16 * kneel, -0.15 * kneel, 0.06],
      footL: [0.145, THREE.MathUtils.lerp(0.132, 0.115, kneel), THREE.MathUtils.lerp(0.02, -0.36, kneel)],
      footR: [-0.145, 0.132, THREE.MathUtils.lerp(0.04, 0.24, kneel)],
      toeLDelta: [-0.75 * kneel, 0, 0],
      kneePoleL: [0.14, THREE.MathUtils.lerp(0.25, -0.35, kneel), 0.92],
      kneePoleR: [-0.15, 0.32, 0.94],
      handL: hLArr,
      handR: hRArr,
      elbowPoleL: [0.72, -0.45, -0.30],
      elbowPoleR: [-0.72, -0.45, -0.30],
      palmHintL: [-1, 0, 0],
      palmHintR: [1, 0, 0],
      fingerCurl: curl,
    });
  }
  return pose;
}
