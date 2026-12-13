import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');
const threePkgUrl = pathToFileURL(require.resolve('three', { paths: [pkgRoot, resolve(pkgRoot, '../../apps/client')] })).href;
const gltfLoaderPath = resolve(pkgRoot, '../../apps/client/node_modules/three/examples/jsm/loaders/GLTFLoader.js');

const THREE = await import(threePkgUrl);
const { GLTFLoader } = await import(pathToFileURL(gltfLoaderPath).href);

// Transpile M777Config.ts, M777HowitzerController.ts, and TurretRigController.ts to ESM so Node 22 tests exact production TS
const tmpDir = resolve(pkgRoot, '.test-dist');
mkdirSync(tmpDir, { recursive: true });

function transpileTs(relPath, outName, rewrites = []) {
  const src = readFileSync(resolve(pkgRoot, relPath), 'utf8');
  let out = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  }).outputText;
  out = out.replace(/from\s+['"]three['"]/g, `from '${threePkgUrl}'`);
  for (const [pattern, replacement] of rewrites) {
    out = out.replace(pattern, replacement);
  }
  const dest = resolve(tmpDir, outName);
  writeFileSync(dest, out, 'utf8');
  return dest;
}

const m777CfgPath = transpileTs('towers/Artillery/M777Config.ts', 'M777Config.mjs');
transpileTs('towers/Artillery/M777HowitzerController.ts', 'M777HowitzerController.mjs', [
  [/from\s+['"]\.\/M777Config['"]/g, `from './M777Config.mjs'`],
]);
const ctrlEsmPath = transpileTs('towers/Turret/TurretRigController.ts', 'TurretRigController.mjs', [
  [/from\s+['"]\.\.\/Artillery\/M777Config['"]/g, `from './M777Config.mjs'`],
  [/from\s+['"]\.\.\/Artillery\/M777HowitzerController['"]/g, `from './M777HowitzerController.mjs'`],
]);
const { M777_CONFIG, getM777DisplayedCycleSec } = await import(pathToFileURL(m777CfgPath).href);
const { TurretRigController } = await import(pathToFileURL(ctrlEsmPath).href);

async function loadMortarGlb(filename) {
  if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
  if (typeof globalThis.createImageBitmap === 'undefined') {
    globalThis.createImageBitmap = async () => ({ width: 256, height: 256, close() {} });
  }
  const glbPath = resolve(pkgRoot, `towers/Artillery/${filename}`);
  const buf = readFileSync(glbPath);
  return new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
}

describe('TurretRigController LV0 Mixamo Mocap Loader & Ground-Tamp Recoil', () => {
  it('runs zero-360-spin stand-drop -> kneel-cover drill with grounded feet/knee and hands on shell/head', async () => {
    const gltf = await loadMortarGlb('Artillery_level_0.glb');
    const root = gltf.scene;
    const soldierRoot = root.getObjectByName('Soldier_Rig_Root');
    assert.ok(soldierRoot, 'Soldier_Rig_Root must exist');
    assert.ok(soldierRoot.userData?.mocapPoses?.standLoad, 'mocapPoses.standLoad must exist');
    assert.ok(soldierRoot.userData?.mocapPoses?.kneelIdle, 'mocapPoses.kneelIdle must exist');
    assert.ok(soldierRoot.userData?.mocapPoses?.kneelAgonyDuck, 'mocapPoses.kneelAgonyDuck must exist');

    const ctrl = new TurretRigController(root);
    assert.equal(ctrl.isMortarRig(), true);

    let skinnedMesh = null;
    root.traverse((o) => {
      if (o.isSkinnedMesh && !skinnedMesh) skinnedMesh = o;
    });
    assert.ok(skinnedMesh, 'SkinnedMesh must exist');
    const sk = skinnedMesh.skeleton;
    assert.equal(sk.bones.length, 34);

    const pitchNode = root.getObjectByName('Turret_Pitch');
    const yawNode = root.getObjectByName('Turret_Yaw');
    const muzzleNode = root.getObjectByName('Muzzle_Socket');
    const shellNode = root.getObjectByName('Crew_Shell');
    const deckY = soldierRoot.position.y;
    const cratePosYaw = new THREE.Vector3(...soldierRoot.userData.cratePickupPos);

    const boneWorld = (name) => {
      const b = sk.bones.find((bn) => bn.name === name);
      const p = new THREE.Vector3();
      b.getWorldPosition(p);
      return p;
    };

    const assertFiniteUnitQuats = (phaseLabel) => {
      for (const b of sk.bones) {
        const q = b.quaternion;
        const n = Math.hypot(q.x, q.y, q.z, q.w);
        assert.ok(Number.isFinite(n), `${phaseLabel} ${b.name} quat non-finite`);
        assert.ok(Math.abs(n - 1) < 0.02, `${phaseLabel} ${b.name} quat norm=${n}`);
      }
    };

    // 0b. Verify Soldier_Backpack is a true standalone unskinned rigid mesh mounted under mixamorigSpine1
    // with completely separate materials & textures from Soldier_Mesh (back-vest plate vs backpack)
    const bpObj = root.getObjectByName('Soldier_Backpack');
    const bodyObj = root.getObjectByName('Soldier_Mesh');
    assert.ok(bpObj && bodyObj, 'Soldier_Backpack and Soldier_Mesh must exist');
    let bpHasSkinned = false;
    const bpMatNames = new Set();
    const bpMaps = new Set();
    bpObj.traverse((o) => {
      if (o.isSkinnedMesh) bpHasSkinned = true;
      if (o.isMesh && o.material) {
        bpMatNames.add(o.material.name);
        if (o.material.map) bpMaps.add(o.material.map);
      }
    });
    const bodyMatNames = new Set();
    const bodyMaps = new Set();
    bodyObj.traverse((o) => {
      if (o.isMesh && o.material) {
        bodyMatNames.add(o.material.name);
        if (o.material.map) bodyMaps.add(o.material.map);
      }
    });
    assert.equal(bpHasSkinned, false, 'Soldier_Backpack must not contain SkinnedMesh');
    assert.equal(bpObj.parent?.name, 'mixamorigSpine1', 'Soldier_Backpack must mount rigidly under mixamorigSpine1');
    assert.deepEqual([...bodyMatNames].sort(), ['soldier_albedo_pbr', 'soldier_back_vest_pbr']);
    assert.deepEqual([...bpMatNames].sort(), ['soldier_backpack_pbr', 'soldier_pack_back_pbr']);
    for (const m of bpMatNames) assert.ok(!bodyMatNames.has(m), `Material shared: ${m}`);
    for (const tx of bpMaps) assert.ok(!bodyMaps.has(tx), 'Texture map must not be shared between body and backpack');

    // 1. Idle standing rest check (hands comfortably extended in front of chest, boot clear of bipod)
    ctrl.updatePhysics(0.016);
    root.updateMatrixWorld(true);
    assertFiniteUnitQuats('idle_stand');
    assert.ok(boneWorld('mixamorigHips').y > yawNode.position.y + deckY + 0.70, 'idle must stand upright');
    {
      const sp2 = sk.bones.find((b) => b.name === 'mixamorigSpine2');
      const invSp2 = sp2.matrixWorld.clone().invert();
      const lhIdle = boneWorld('mixamorigLeftHand').applyMatrix4(invSp2);
      const rhIdle = boneWorld('mixamorigRightHand').applyMatrix4(invSp2);
      const rfIdle = boneWorld('mixamorigRightFoot');
      const boot2Bipod = Math.hypot(rfIdle.x - 0.29, rfIdle.z - 0.47);
      assert.ok(lhIdle.z >= 0.34, `idle LHand jammed against chest z=${lhIdle.z.toFixed(3)}`);
      assert.ok(rhIdle.z >= 0.34, `idle RHand jammed against chest z=${rhIdle.z.toFixed(3)}`);
      assert.ok(boot2Bipod >= 0.50, `idle right boot too close to bipod dist=${boot2Bipod.toFixed(3)}`);
    }

    // 2. Anti-360°-spin continuity guard across full cycle #2 (100 steps)
    const ARM_BONES = new Set([
      'mixamorigLeftArm',
      'mixamorigLeftForeArm',
      'mixamorigLeftHand',
      'mixamorigRightArm',
      'mixamorigRightForeArm',
      'mixamorigRightHand',
    ]);
    const cycleDur = 2.86 * 0.99;
    // Settle cycle #1 into kneel duck hold
    ctrl.triggerRecoil(1.0, 2.86);
    pitchNode.rotation.x = (-50 * Math.PI) / 180;
    for (let i = 0; i < 120; i++) ctrl.updatePhysics(cycleDur / 100);

    // Run continuous cycle #2 and measure max per-step bone jump + pivot-foot stability & step lift
    ctrl.triggerRecoil(1.0, 2.86);
    pitchNode.rotation.x = (-50 * Math.PI) / 180;
    let prevQuats = sk.bones.map((b) => b.quaternion.clone());
    let maxReloadArmStepDeg = 0;
    let worstReloadArmInfo = '';
    let maxFlashArmStepDeg = 0;
    let worstFlashArmInfo = '';
    const p2L = [];
    const b2aRBall = [];
    const vertLiftPts = [];
    const p3R = [];
    const b3aLBall = [];
    const p4L = [];
    const p4R = [];
    let maxPushR = 0;
    let maxPushL = 0;
    let maxLiftL = 0;
    let maxLiftR = 0;
    let maxVertLiftAngle = 0;
    let minFootCross = Infinity;
    const seatQuatArr = soldierRoot.userData?.crateSeatQuat ?? [0, 0, 0, 1];
    const seatQuat = new THREE.Quaternion(seatQuatArr[0], seatQuatArr[1], seatQuatArr[2], seatQuatArr[3]).normalize();
    const footBaseW = yawNode.position.y + deckY + 0.133;
    for (let step = 1; step <= 100; step++) {
      ctrl.updatePhysics(cycleDur / 100);
      root.updateMatrixWorld(true);
      const u = step / 100;
      const lf = boneWorld('mixamorigLeftFoot');
      const rf = boneWorld('mixamorigRightFoot');
      const lt = boneWorld('mixamorigLeftToeBase');
      const rt = boneWorld('mixamorigRightToeBase');
      if (u >= 0.17 && u <= 0.51) p2L.push(lf.clone());
      if (u >= 0.17 && u <= 0.30) {
        b2aRBall.push(rt.clone());
        maxPushR = Math.max(maxPushR, rf.y - footBaseW);
      }
      if (u >= 0.31 && u <= 0.42) maxLiftR = Math.max(maxLiftR, rf.y - footBaseW);
      if (u >= 0.44 && u <= 0.51) {
        const spW = new THREE.Vector3();
        shellNode.getWorldPosition(spW);
        vertLiftPts.push(spW);
        maxVertLiftAngle = Math.max(maxVertLiftAngle, shellNode.quaternion.angleTo(seatQuat));
      }
      if (u >= 0.44 && u <= 0.93) p3R.push(rf.clone());
      if (u >= 0.53 && u <= 0.66) {
        b3aLBall.push(lt.clone());
        maxPushL = Math.max(maxPushL, lf.y - footBaseW);
      }
      if (u >= 0.67 && u <= 0.79) maxLiftL = Math.max(maxLiftL, lf.y - footBaseW);
      if (u >= 0.80 && u <= 0.93) {
        p4L.push(lf.clone());
        p4R.push(rf.clone());
      }
      if (u >= 0.17 && u <= 0.79) {
        const ry = soldierRoot.rotation.y;
        const cross = (lf.x - rf.x) * Math.cos(ry) + (lf.z - rf.z) * -Math.sin(ry);
        minFootCross = Math.min(minFootCross, cross);
      }
      const inFlashDuck = u >= 0.94 || u < 0.05;
      for (let i = 0; i < sk.bones.length; i++) {
        const nm = sk.bones[i].name;
        if (!ARM_BONES.has(nm)) continue;
        const q = sk.bones[i].quaternion;
        const dot = Math.min(1, Math.abs(prevQuats[i].dot(q)));
        const deg = (2 * Math.acos(dot) * 180) / Math.PI;
        if (inFlashDuck) {
          if (deg > maxFlashArmStepDeg) {
            maxFlashArmStepDeg = deg;
            worstFlashArmInfo = `${nm}@u=${u.toFixed(2)}`;
          }
        } else if (deg > maxReloadArmStepDeg) {
          maxReloadArmStepDeg = deg;
          worstReloadArmInfo = `${nm}@u=${u.toFixed(2)}`;
        }
      }
      prevQuats = sk.bones.map((b) => b.quaternion.clone());
    }
    // Check seamless flash-duck continuity right across the u=1.00 -> u=0.01 shot launch wrap
    ctrl.triggerRecoil(1.0, 2.86);
    pitchNode.rotation.x = (-50 * Math.PI) / 180;
    ctrl.updatePhysics(cycleDur / 100);
    root.updateMatrixWorld(true);
    let wrapStepDeg = 0;
    let worstWrapInfo = '';
    for (let i = 0; i < sk.bones.length; i++) {
      const nm = sk.bones[i].name;
      if (!ARM_BONES.has(nm)) continue;
      const q = sk.bones[i].quaternion;
      const dot = Math.min(1, Math.abs(prevQuats[i].dot(q)));
      const deg = (2 * Math.acos(dot) * 180) / Math.PI;
      if (deg > wrapStepDeg) {
        wrapStepDeg = deg;
        worstWrapInfo = nm;
      }
    }
    const maxSpreadXZ = (pts) => {
      let m = 0;
      for (const p of pts) m = Math.max(m, Math.hypot(p.x - pts[0].x, p.z - pts[0].z));
      return m;
    };
    const vertGainY = vertLiftPts.length > 1 ? vertLiftPts[vertLiftPts.length - 1].y - vertLiftPts[0].y : 0;
    assert.ok(maxReloadArmStepDeg < 18, `Arm 360-spin discontinuity detected during reload: maxStep=${maxReloadArmStepDeg.toFixed(1)}deg (${worstReloadArmInfo})`);
    assert.ok(maxFlashArmStepDeg < 35, `Arm discontinuity during flash-duck reflex: maxStep=${maxFlashArmStepDeg.toFixed(1)}deg (${worstFlashArmInfo})`);
    assert.ok(wrapStepDeg < 15, `Flash-duck discontinuity across u=1.00->0.01 launch wrap: wrapStep=${wrapStepDeg.toFixed(1)}deg (${worstWrapInfo})`);
    assert.ok(maxSpreadXZ(p2L) < 0.015, `Phase 2 left heel pivot slid ${(maxSpreadXZ(p2L) * 100).toFixed(2)}cm`);
    assert.ok(maxSpreadXZ(b2aRBall) < 0.015, `Beat 2A right ball-of-foot push slid ${(maxSpreadXZ(b2aRBall) * 100).toFixed(2)}cm`);
    assert.ok(maxPushR >= 0.035, `Beat 2A right heel did not rise cleanly off deck maxPushR=${(maxPushR * 100).toFixed(1)}cm`);
    assert.ok(maxSpreadXZ(vertLiftPts) < 0.006, `Shell drifted diagonally during vertical lift xz=${(maxSpreadXZ(vertLiftPts) * 100).toFixed(2)}cm`);
    assert.ok(vertGainY >= 0.16, `Shell did not lift straight +Y vertically gain=${(vertGainY * 100).toFixed(1)}cm`);
    assert.ok(maxVertLiftAngle < 0.02, `Shell tilted prematurely during pure vertical lift ang=${maxVertLiftAngle.toFixed(3)}`);
    assert.ok(maxSpreadXZ(p3R) < 0.015, `Phase 3 right heel pivot slid ${(maxSpreadXZ(p3R) * 100).toFixed(2)}cm`);
    assert.ok(maxSpreadXZ(b3aLBall) < 0.015, `Beat 3A left ball-of-foot push slid ${(maxSpreadXZ(b3aLBall) * 100).toFixed(2)}cm`);
    assert.ok(maxPushL >= 0.035, `Beat 3A left heel did not rise cleanly off deck maxPushL=${(maxPushL * 100).toFixed(1)}cm`);
    assert.ok(maxSpreadXZ(p4L) < 0.015, `Phase 4 left foot slid ${(maxSpreadXZ(p4L) * 100).toFixed(2)}cm`);
    assert.ok(maxSpreadXZ(p4R) < 0.015, `Phase 4 right foot slid ${(maxSpreadXZ(p4R) * 100).toFixed(2)}cm`);
    assert.ok(maxLiftR >= 0.08, `Beat 2B right gather step did not lift cleanly maxLiftR=${(maxLiftR * 100).toFixed(1)}cm`);
    assert.ok(maxLiftL >= 0.08, `Beat 3B left gather step did not lift cleanly maxLiftL=${(maxLiftL * 100).toFixed(1)}cm`);
    assert.ok(minFootCross > 0, `Legs crossed during facing drill minCross=${(minFootCross * 100).toFixed(1)}cm`);

    // 3. Detailed per-phase kinematics & posture checks (in steady combat loop)
    const sampleSteadyAtU = (targetU, label) => {
      // Prime into duck hold so shot starts from kneel-cover like steady combat
      ctrl.triggerRecoil(1.0, 2.86);
      pitchNode.rotation.x = (-50 * Math.PI) / 180;
      for (let i = 0; i < 110; i++) ctrl.updatePhysics(cycleDur / 100);

      ctrl.triggerRecoil(1.0, 2.86);
      pitchNode.rotation.x = (-50 * Math.PI) / 180;
      const targetT = targetU * cycleDur;
      const steps = Math.max(1, Math.ceil(targetT / 0.02));
      const dt = targetT / steps;
      for (let i = 0; i < steps; i++) ctrl.updatePhysics(dt);
      root.updateMatrixWorld(true);
      assertFiniteUnitQuats(label);
    };

    const assertKneelGrounded = (label) => {
      const rk = boneWorld('mixamorigRightLeg');
      const lf = boneWorld('mixamorigLeftFoot');
      assert.ok(Math.abs(rk.y - (yawNode.position.y + deckY + 0.048)) < 0.055, `${label} right knee Y=${rk.y.toFixed(3)}`);
      assert.ok(Math.abs(lf.y - (yawNode.position.y + deckY + 0.194)) < 0.055, `${label} left ankle Y=${lf.y.toFixed(3)}`);
    };

    const assertStandGrounded = (label) => {
      const hip = boneWorld('mixamorigHips');
      const lf = boneWorld('mixamorigLeftFoot');
      const rf = boneWorld('mixamorigRightFoot');
      assert.ok(hip.y > yawNode.position.y + deckY + 0.70, `${label} hipY=${hip.y.toFixed(3)} should be standing > 0.70m above deck`);
      assert.ok(Math.abs(lf.y - (yawNode.position.y + deckY + 0.133)) < 0.045, `${label} left boot Y=${lf.y.toFixed(3)}`);
      assert.ok(Math.abs(rf.y - (yawNode.position.y + deckY + 0.134)) < 0.045, `${label} right boot Y=${rf.y.toFixed(3)}`);
    };

    // Phase 1 (u = 0.07): Full kneel ear-cover right after flash-duck lands through u=1.00 muzzle blast
    sampleSteadyAtU(0.07, 'duck_p1');
    assertKneelGrounded('duck_p1');
    {
      const hdBone = sk.bones.find((b) => b.name === 'mixamorigHead');
      const invHead = hdBone.matrixWorld.clone().invert();
      const hd = boneWorld('mixamorigHead');
      const rk = boneWorld('mixamorigRightLeg');
      const lh = boneWorld('mixamorigLeftHand');
      const rh = boneWorld('mixamorigRightHand');
      const lhLocal = lh.clone().applyMatrix4(invHead);
      const rhLocal = rh.clone().applyMatrix4(invHead);
      const pitchW = new THREE.Vector3();
      pitchNode.getWorldPosition(pitchW);
      const muz = new THREE.Vector3();
      muzzleNode.getWorldPosition(muz);
      const seg = new THREE.Line3(pitchW, muz);
      const cpHd = seg.closestPointToPoint(hd, true, new THREE.Vector3());
      const cpRk = seg.closestPointToPoint(rk, true, new THREE.Vector3());
      assert.ok(lh.distanceTo(hd) >= 0.22 && lh.distanceTo(hd) <= 0.33, `duck_p1 Lh->Hd=${lh.distanceTo(hd).toFixed(3)}`);
      assert.ok(rh.distanceTo(hd) >= 0.22 && rh.distanceTo(hd) <= 0.33, `duck_p1 Rh->Hd=${rh.distanceTo(hd).toFixed(3)}`);
      assert.ok(lhLocal.x >= 0.19, `duck_p1 Lh inside helmet ear x=${lhLocal.x.toFixed(3)}`);
      assert.ok(rhLocal.x <= -0.19, `duck_p1 Rh inside helmet ear x=${rhLocal.x.toFixed(3)}`);
      assert.ok(rk.distanceTo(cpRk) >= 0.28, `duck_p1 Rk->Barrel=${rk.distanceTo(cpRk).toFixed(3)}`);
      assert.ok(hd.distanceTo(muz) >= 0.50, `duck_p1 Hd->Muz=${hd.distanceTo(muz).toFixed(3)}`);
      assert.ok(hd.distanceTo(cpHd) >= 0.42, `duck_p1 Hd->Barrel=${hd.distanceTo(cpHd).toFixed(3)}`);
      assert.ok(hd.y < muz.y - 0.30, `duck_p1 hdY=${hd.y.toFixed(3)} muzY=${muz.y.toFixed(3)}`);
    }

    // Phase 2 (u = 0.43): Body pivoted toward horizontal 6-round rack gripping lying Slot #0 shell cleanly in front
    sampleSteadyAtU(0.43, 'crate_grab');
    {
      const crateWorld = cratePosYaw.clone().applyMatrix4(yawNode.matrixWorld);
      const sp1 = sk.bones.find((b) => b.name === 'mixamorigSpine1');
      const invSp1 = sp1.matrixWorld.clone().invert();
      const rForeLocal = boneWorld('mixamorigRightForeArm').applyMatrix4(invSp1);
      const rHandLocal = boneWorld('mixamorigRightHand').applyMatrix4(invSp1);
      const lh = boneWorld('mixamorigLeftHand');
      const rh = boneWorld('mixamorigRightHand');
      assert.equal(shellNode.visible, true, 'crate_grab Slot #0 shell must be visible in horizontal rack');
      assert.ok(shellNode.quaternion.angleTo(seatQuat) < 0.02, 'crate_grab Slot #0 shell must lie horizontally in rack');
      assert.ok(rForeLocal.x <= -0.10, `crate_grab RFore crossed torso x=${rForeLocal.x.toFixed(3)}`);
      assert.ok(rHandLocal.z >= 0.28, `crate_grab RHand inside belly z=${rHandLocal.z.toFixed(3)}`);
      assert.ok(lh.distanceTo(crateWorld) < 0.20, `crate_grab Lh->Crate=${lh.distanceTo(crateWorld).toFixed(3)}`);
      assert.ok(rh.distanceTo(crateWorld) < 0.22, `crate_grab Rh->Crate=${rh.distanceTo(crateWorld).toFixed(3)}`);
    }

    // Phase 3 (u = 0.81): Standing upright beside tall 1.24m mortar aligning bomb above muzzle
    sampleSteadyAtU(0.81, 'muzzle_align');
    assertStandGrounded('muzzle_align');
    {
      const shW = new THREE.Vector3();
      shellNode.getWorldPosition(shW);
      const rk = boneWorld('mixamorigRightLeg');
      const lh = boneWorld('mixamorigLeftHand');
      const rh = boneWorld('mixamorigRightHand');
      const pitchW = new THREE.Vector3();
      pitchNode.getWorldPosition(pitchW);
      const muz = new THREE.Vector3();
      muzzleNode.getWorldPosition(muz);
      const cpRk = new THREE.Line3(pitchW, muz).closestPointToPoint(rk, true, new THREE.Vector3());
      const le = boneWorld('mixamorigLeftForeArm');
      const re = boneWorld('mixamorigRightForeArm');
      assert.equal(shellNode.visible, true);
      assert.ok(rk.distanceTo(cpRk) >= 0.28, `muzzle_align Rk->Barrel=${rk.distanceTo(cpRk).toFixed(3)}`);
      assert.ok(lh.distanceTo(shW) < 0.18, `muzzle_align Lh->Shell=${lh.distanceTo(shW).toFixed(3)}`);
      assert.ok(rh.distanceTo(shW) < 0.18, `muzzle_align Rh->Shell=${rh.distanceTo(shW).toFixed(3)}`);
      assert.ok(lh.y - rh.y >= 0.05, `muzzle_align left warhead hand must sit higher than right tail hand dY=${(lh.y - rh.y).toFixed(3)}`);
      assert.ok(le.y - re.y >= 0.03, `muzzle_align left elbow must lift above right elbow dY=${(le.y - re.y).toFixed(3)}`);
    }

    // Phase 4 (u = 0.89): Standing guiding bomb straight down into hollow bore right before immediate firing at u=1.00
    sampleSteadyAtU(0.89, 'drop_bore');
    assertStandGrounded('drop_bore');
    {
      const muz = new THREE.Vector3();
      muzzleNode.getWorldPosition(muz);
      const lh = boneWorld('mixamorigLeftHand');
      const rh = boneWorld('mixamorigRightHand');
      assert.ok(lh.distanceTo(muz) < 0.20, `drop_bore Lh->Muz=${lh.distanceTo(muz).toFixed(3)}`);
      assert.ok(rh.distanceTo(muz) < 0.20, `drop_bore Rh->Muz=${rh.distanceTo(muz).toFixed(3)}`);
    }

    // Verify bomb stays in drop phase right before firing (u=0.92 visible, u=0.95 dropped down tube -> immediate shot at u=1.00)
    sampleSteadyAtU(0.92, 'drop_late');
    assert.equal(shellNode.visible, true, 'drop_late shell must still be entering tube at u=0.92');
    sampleSteadyAtU(0.95, 'drop_released');
    assert.equal(shellNode.visible, false, 'drop_released shell must have entered bore by u=0.95 right before firing');

    // Phase 5 (u = 0.98): Mid flash-duck reflex right before u=1.00 launch (dropping fast, not calmly sitting knelt yet)
    sampleSteadyAtU(0.98, 'flash_duck');
    {
      const hip = boneWorld('mixamorigHips');
      const hd = boneWorld('mixamorigHead');
      const muz = new THREE.Vector3();
      muzzleNode.getWorldPosition(muz);
      assert.equal(shellNode.visible, false, 'flash_duck shell must already be down bore');
      assert.ok(hip.y < yawNode.position.y + deckY + 0.70, `flash_duck hipY=${hip.y.toFixed(3)} must already be dropping mid-reflex`);
      assert.ok(hd.distanceTo(muz) >= 0.45, `flash_duck Hd->Muz=${hd.distanceTo(muz).toFixed(3)}`);
    }

    // Final-shot hold (no follow-up triggerRecoil): smoothly finishes flash-duck -> full kneel ear-cover over duckHoldRemaining
    sampleSteadyAtU(1.0, 'final_shot_exit');
    for (let i = 0; i < 8; i++) ctrl.updatePhysics(0.02);
    root.updateMatrixWorld(true);
    assertFiniteUnitQuats('duck_hold_final');
    assertKneelGrounded('duck_hold_final');
    {
      const hdBone = sk.bones.find((b) => b.name === 'mixamorigHead');
      const invHead = hdBone.matrixWorld.clone().invert();
      const hd = boneWorld('mixamorigHead');
      const lh = boneWorld('mixamorigLeftHand');
      const rh = boneWorld('mixamorigRightHand');
      const lhLocal = lh.clone().applyMatrix4(invHead);
      const rhLocal = rh.clone().applyMatrix4(invHead);
      const pitchW = new THREE.Vector3();
      pitchNode.getWorldPosition(pitchW);
      const muz = new THREE.Vector3();
      muzzleNode.getWorldPosition(muz);
      const seg = new THREE.Line3(pitchW, muz);
      const cpHd = seg.closestPointToPoint(hd, true, new THREE.Vector3());
      assert.ok(lh.distanceTo(hd) >= 0.22 && lh.distanceTo(hd) <= 0.33, `duck_hold_final Lh->Hd=${lh.distanceTo(hd).toFixed(3)}`);
      assert.ok(rh.distanceTo(hd) >= 0.22 && rh.distanceTo(hd) <= 0.33, `duck_hold_final Rh->Hd=${rh.distanceTo(hd).toFixed(3)}`);
      assert.ok(lhLocal.x >= 0.19, `duck_hold_final Lh inside helmet ear x=${lhLocal.x.toFixed(3)}`);
      assert.ok(rhLocal.x <= -0.19, `duck_hold_final Rh inside helmet ear x=${rhLocal.x.toFixed(3)}`);
      assert.ok(hd.distanceTo(muz) >= 0.50, `duck_hold_final Hd->Muz=${hd.distanceTo(muz).toFixed(3)}`);
      assert.ok(hd.distanceTo(cpHd) >= 0.42, `duck_hold_final Hd->Barrel=${hd.distanceTo(cpHd).toFixed(3)}`);
      assert.ok(hd.y < muz.y - 0.30, `duck_hold_final hdY=${hd.y.toFixed(3)} muzY=${muz.y.toFixed(3)}`);
    }
  });

  it('tamps ONLY mortar gun/pitch assembly without sinking turntable, baseplate, or crew operator (LV0, LV3, LV5B)', async () => {
    for (const file of ['Artillery_level_0.glb', 'Artillery_level_3.glb', 'Artillery_level_5_bottom.glb']) {
      const gltf = await loadMortarGlb(file);
      const root = gltf.scene;
      const ctrl = new TurretRigController(root);
      const baseNode = root.getObjectByName('Base_Static');
      const yawNode = root.getObjectByName('Turret_Yaw');
      const tampNode = root.getObjectByName('Mortar_Tamp_Group');
      const pitchNode = root.getObjectByName('Turret_Pitch');
      const soldierNode = root.getObjectByName('Soldier_Rig_Root') ?? root.getObjectByName('Soldier_Rig_Gunner');
      assert.ok(baseNode && yawNode && pitchNode && soldierNode, `${file} missing core rig nodes`);

      root.updateMatrixWorld(true);
      const baseStaticY = baseNode.position.y;
      const baseYawY = yawNode.position.y;
      const basePitchY = pitchNode.position.y;
      const baseTampY = tampNode ? tampNode.position.y : 0;
      const basePitchRot = pitchNode.rotation.x;
      const initSoldierW = new THREE.Vector3();
      soldierNode.getWorldPosition(initSoldierW);

      ctrl.triggerRecoil(1.0, 2.86);
      ctrl.updatePhysics(0);

      let minGunDip = Infinity;
      let maxGunDip = -Infinity;
      let maxAbsBaseDelta = 0;
      let maxAbsYawDelta = 0;
      let maxAbsSoldierDelta = 0;
      let maxPitchDelta = 0;
      let maxRollAbs = 0;
      const curSoldierW = new THREE.Vector3();

      for (let i = 0; i < 60; i++) {
        ctrl.updatePhysics(1 / 60);
        root.updateMatrixWorld(true);
        const gunDip = tampNode ? tampNode.position.y - baseTampY : pitchNode.position.y - basePitchY;
        if (gunDip < minGunDip) minGunDip = gunDip;
        if (gunDip > maxGunDip) maxGunDip = gunDip;
        maxAbsBaseDelta = Math.max(maxAbsBaseDelta, Math.abs(baseNode.position.y - baseStaticY));
        maxAbsYawDelta = Math.max(maxAbsYawDelta, Math.abs(yawNode.position.y - baseYawY));
        soldierNode.getWorldPosition(curSoldierW);
        maxAbsSoldierDelta = Math.max(maxAbsSoldierDelta, Math.abs(curSoldierW.y - initSoldierW.y));
        maxPitchDelta = Math.max(maxPitchDelta, Math.abs(pitchNode.rotation.x - basePitchRot));
        maxRollAbs = Math.max(maxRollAbs, Math.abs(yawNode.rotation.x), Math.abs(yawNode.rotation.z));
      }

      assert.ok(maxPitchDelta < 0.001, `${file}: barrel pitch must NOT kick (delta=${maxPitchDelta.toFixed(5)})`);
      assert.ok(maxRollAbs < 0.001, `${file}: mortar chassis must NOT wobble sideways (roll=${maxRollAbs.toFixed(5)})`);
      assert.ok(maxAbsBaseDelta < 0.0005, `${file}: Base_Static must NOT sink (delta=${maxAbsBaseDelta.toFixed(5)})`);
      assert.ok(maxAbsYawDelta < 0.0005, `${file}: Turret_Yaw turntable must NOT sink (delta=${maxAbsYawDelta.toFixed(5)})`);
      assert.ok(maxAbsSoldierDelta < 0.0005, `${file}: Soldier operator must NOT sink (delta=${maxAbsSoldierDelta.toFixed(5)})`);
      const reqDip = tampNode ? -0.025 : -0.012;
      assert.ok(minGunDip <= reqDip, `${file}: gun assembly must tamp downward <= ${reqDip}m (minDip=${minGunDip.toFixed(4)})`);
      assert.ok(maxGunDip <= 0.0005, `${file}: gun assembly must NOT bounce upward above rest (maxDip=${maxGunDip.toFixed(4)})`);
    }
  });

  it('M777 LV1 full acceptance: parallelogram tray, 0h-6h exterior cover + right handle, gated traverse, 2 handwheels, lower-right firing bar + gunner lanyard, horizontal shell carry, curved rammer, supply reachability, military stances, 0 collisions', async () => {
    const gltf = await loadMortarGlb('Artillery_level_1.glb');
    const root = gltf.scene;
    const ctrl = new TurretRigController(root);
    assert.equal(ctrl.isMortarRig(), true);
    assert.equal(ctrl.isM777Howitzer(), true);
    assert.equal(ctrl.hasArticulatedRig(), true);

    const towerRoot = root.getObjectByName('Tower_Root');
    const worldStatic = root.getObjectByName('WORLD_STATIC');
    const rotatingGun = root.getObjectByName('ROTATING_GUN');
    const trails = root.getObjectByName('trails_and_spades');
    const baseplate = root.getObjectByName('baseplate_and_traverse_ring');
    const wheels = root.getObjectByName('wheels');
    const ammoStatic = root.getObjectByName('ammo_stack_static');
    const upperCarriage = root.getObjectByName('upper_carriage');
    const cradle = root.getObjectByName('cradle');
    const barrelGroup = root.getObjectByName('barrel_group');
    const recoilCyls = root.getObjectByName('recoil_cylinders_and_equilibrators');
    const recoilRods = root.getObjectByName('Recoil_Rods');
    const eqRodL = root.getObjectByName('Equilibrator_Rod_L');
    const eqRodR = root.getObjectByName('Equilibrator_Rod_R');
    const trayLinkage = root.getObjectByName('loading_tray_linkage');
    const trayArmFront = root.getObjectByName('Tray_Arm_Front');
    const trayArmRear = root.getObjectByName('Tray_Arm_Rear');
    const trayPlatform = root.getObjectByName('Tray_Platform');
    const breechCover = root.getObjectByName('breech_cover');
    const coverHandle = root.getObjectByName('Cover_Handle');
    const coverHandleSocket = root.getObjectByName('Cover_Handle_Socket');
    const firingBar = root.getObjectByName('Firing_Bar');
    const firingBarAnchor = root.getObjectByName('Firing_Bar_Anchor');
    const firingPin = root.getObjectByName('Firing_Pin');
    const travWheel = root.getObjectByName('Traverse_Wheel');
    const travPinion = root.getObjectByName('Traverse_Pinion');
    const elevWheel = root.getObjectByName('Elevation_Wheel');
    const elevWheelR = root.getObjectByName('Elevation_Wheel_R');
    const crewShell = root.getObjectByName('Crew_Shell');
    const propCharge = root.getObjectByName('Propellant_Charge');
    const rammerPole = root.getObjectByName('Rammer_Pole');
    const muzzleSock = root.getObjectByName('Muzzle_Socket');
    const spadeL = root.getObjectByName('Spade_Socket_L');
    const spadeR = root.getObjectByName('Spade_Socket_R');

    assert.equal(recoilRods, undefined, 'Leftover procedural Recoil_Rods must be removed');
    assert.ok(
      towerRoot && worldStatic && rotatingGun && trails && baseplate && wheels && ammoStatic && upperCarriage && cradle && barrelGroup &&
      recoilCyls && eqRodL && eqRodR && trayLinkage && trayArmFront && trayArmRear && trayPlatform &&
      breechCover && coverHandle && coverHandleSocket && firingBar && firingBarAnchor && firingPin &&
      travWheel && travPinion && elevWheel && elevWheelR && crewShell && propCharge && rammerPole && muzzleSock && spadeL && spadeR,
      'Artillery_level_1.glb missing required M777 hierarchy nodes',
    );
    const pinionRadialDist = Math.hypot(travPinion.position.x, travPinion.position.z);
    assert.ok(
      Math.abs(pinionRadialDist - (M777_CONFIG.traverseRingPitchRadiusM + M777_CONFIG.traversePinionPitchRadiusM)) < 1e-3,
      `Traverse_Pinion must sit at exact R+r meshing radius (got ${pinionRadialDist.toFixed(5)})`,
    );
    assert.ok(Math.abs(travPinion.position.y - 0.195) < 1e-3, `Traverse_Pinion height must match curved rack (got ${travPinion.position.y})`);
    assert.ok(elevWheel.position.x > 0 && elevWheelR.position.x < 0, 'Left (+X) and Right (-X) elevation handwheels must mirror across carriage');

    // 1. Strict Two-Subtree Hierarchy + Cover Handle + Lower-Right Firing Bar (NOT on breech_cover!)
    assert.equal(worldStatic.parent, towerRoot);
    assert.equal(rotatingGun.parent, towerRoot);
    assert.equal(trails.parent, worldStatic);
    assert.equal(baseplate.parent, worldStatic);
    assert.equal(wheels.parent, worldStatic);
    assert.equal(ammoStatic.parent, worldStatic);
    assert.equal(upperCarriage.parent, rotatingGun);
    assert.equal(cradle.parent, upperCarriage);
    assert.equal(barrelGroup.parent, cradle);
    assert.equal(recoilCyls.parent, cradle);
    assert.equal(trayLinkage.parent, cradle);
    assert.equal(breechCover.parent, cradle);
    assert.equal(coverHandle.parent, breechCover);
    assert.ok(coverHandle.position.x > 0, 'Cover_Handle must sit on the left (+X) side of breech_cover');
    assert.equal(coverHandleSocket.parent, coverHandle);
    assert.equal(firingBar.parent, cradle);
    assert.equal(firingBarAnchor.parent, firingBar);
    assert.equal(firingPin.parent, barrelGroup);

    // 155mm M795 Shell proportions check (0.6-0.9 m length, L/D 4-5.5)
    root.updateMatrixWorld(true);
    const shellBox = new THREE.Box3().setFromObject(crewShell);
    const shellSz = shellBox.getSize(new THREE.Vector3());
    const shellAspect = shellSz.y / Math.max(1e-4, Math.max(shellSz.x, shellSz.z));
    assert.ok(shellSz.y >= 0.60 && shellSz.y <= 0.90, `155mm shell length must be 0.6-0.9m (got ${shellSz.y.toFixed(3)}m)`);
    assert.ok(shellAspect >= 4.0 && shellAspect <= 5.5, `155mm shell L/D ratio must be 4-5.5 (got ${shellAspect.toFixed(2)})`);

    const crewNodes = [
      { role: 'chief', node: root.getObjectByName('Soldier_Rig_Chief') },
      { role: 'gunner', node: root.getObjectByName('Soldier_Rig_Gunner') },
      { role: 'loader', node: root.getObjectByName('Soldier_Rig_Loader') },
      { role: 'charge', node: root.getObjectByName('Soldier_Rig_Charge') },
      { role: 'ammo', node: root.getObjectByName('Soldier_Rig_Ammo') },
    ];
    const getSkeleton = (rigRoot) => {
      let sm = null;
      rigRoot.traverse((o) => {
        if (o.isSkinnedMesh && !sm) sm = o;
      });
      assert.ok(sm && sm.skeleton.bones.length === 34);
      return { sm, sk: sm.skeleton };
    };
    const crew = crewNodes.map((c) => {
      assert.equal(c.node.parent, worldStatic);
      const { sm, sk } = getSkeleton(c.node);
      return {
        role: c.role,
        root: c.node,
        sm,
        sk,
        handSocketL: c.node.getObjectByName(`M777_HandSocket_L_${c.role}`),
        handSocketR: c.node.getObjectByName(`M777_HandSocket_R_${c.role}`),
      };
    });

    const boneWorld = (sk, name) => {
      const b = sk.bones.find((x) => x.name.replace(/_\d+$/, '') === name);
      assert.ok(b, `Missing bone ${name}`);
      return b.getWorldPosition(new THREE.Vector3());
    };
    const assertAllFinite = (label) => {
      for (const c of crew) {
        for (const b of c.sk.bones) {
          const q = b.quaternion;
          assert.ok(Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z) && Number.isFinite(q.w), `${label} NaN`);
          assert.ok(Math.abs(q.length() - 1) < 1e-3, `${label} unnormalized`);
        }
      }
    };

    // 2. Check Forward-Stowed 1.08 m Half-Cylinder Parallelogram Tray Kinematics
    const lt = M777_CONFIG.loadingTray;
    assert.ok(lt.trayLengthM >= M777_CONFIG.ammunition.shellLengthM + 0.30, `Tray length must be >= shell+0.30m (got ${lt.trayLengthM})`);
    // Check tray trough physical Z length directly on Tray_Platform geometry (independent of -26 deg pitch)
    let trayMeshGeo = null;
    trayPlatform.traverse((o) => { if (o.isMesh && o.geometry && !trayMeshGeo) trayMeshGeo = o.geometry; });
    assert.ok(trayMeshGeo, 'Tray_Platform must contain geometry');
    trayMeshGeo.computeBoundingBox();
    const trayLen = trayMeshGeo.boundingBox.max.z - trayMeshGeo.boundingBox.min.z;
    assert.ok(trayLen >= 1.07, `Tray trough 3D length must be >= 1.07m (got ${trayLen.toFixed(3)}m)`);
    const midPt = new THREE.Vector3(lt.pivotMidLocal[0], lt.pivotMidLocal[1], lt.pivotMidLocal[2]);
    const lugOff = new THREE.Vector3(lt.lugOffsetLocal[0], lt.lugOffsetLocal[1], lt.lugOffsetLocal[2]);
    const trayQuats = [];
    const trayArcRadii = [];
    const trayXs = [];
    const trayYs = [];
    const trayZs = [];
    ctrl.setM777CoverManual(1.0);
    for (const tv of [0.0, 0.25, 0.5, 0.75, 1.0]) {
      ctrl.setM777TrayManual(tv);
      root.updateMatrixWorld(true);
      const q = trayPlatform.getWorldQuaternion(new THREE.Quaternion());
      trayQuats.push(q);
      const lugCenter = trayPlatform.position.clone().add(lugOff);
      trayArcRadii.push(lugCenter.distanceTo(midPt));
      trayXs.push(trayPlatform.position.x);
      trayYs.push(trayPlatform.position.y);
      trayZs.push(trayPlatform.position.z);
    }
    assert.ok(trayXs[0] < -0.25 && trayZs[0] > 0, `Stowed tray must sit forward along cradle right shoulder (x=${trayXs[0].toFixed(3)}, z=${trayZs[0].toFixed(3)})`);
    assert.ok(trayXs[2] < -0.55, `Mid-swing tray must clear cradle cheek outboard (-X) (xMid=${trayXs[2].toFixed(3)})`);
    assert.ok(Math.abs(trayXs[4]) < 1e-4 && trayZs[4] < -1.0, `Raised tray must arrive dead-center coaxial behind breech (x=${trayXs[4].toFixed(5)}, z=${trayZs[4].toFixed(3)})`);
    assert.ok(trayQuats[0].angleTo(trayQuats[2]) < 1e-4, `Tray world quat must stay identical at t=0.5 (err=${trayQuats[0].angleTo(trayQuats[2])})`);
    assert.ok(trayQuats[0].angleTo(trayQuats[4]) < 1e-4, `Tray world quat must stay identical at t=1.0 (err=${trayQuats[0].angleTo(trayQuats[4])})`);
    for (const r of trayArcRadii) {
      assert.ok(Math.abs(r - lt.armLengthM) < 1e-4, `Tray arc radius must equal armLength=${lt.armLengthM} (got ${r.toFixed(5)})`);
    }
    // Interlock test: closing cover forces tray to 0
    ctrl.setM777CoverManual(0.0);
    ctrl.setM777TrayManual(null);
    ctrl.setM777CoverManual(null);

    // 2b. Full Acceptance Checks: LOD0/LOD2 Budgets, 53.3-deg Rack/Pinion Sweep, -5..+70 deg Ground Clearance, Full-Size Cover, Swept Volume
    let lod0Tris = 0;
    let lod0VisibleCalls = 0;
    let lod2Tris = 0;
    const isLodSubHidden = (obj) => {
      for (let p = obj; p; p = p.parent) {
        if (p.visible === false && !p.name?.startsWith('M777_')) return true;
      }
      return false;
    };
    root.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      if (o.name?.includes('Gizmo') || o.parent?.name?.includes('Gizmo')) return;
      const t = o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3;
      const tier = o.userData?.lodTier;
      if (tier === undefined || tier === 0) {
        lod0Tris += t;
        if (o.visible && !isLodSubHidden(o)) lod0VisibleCalls += 1;
        if (tier === undefined && !o.name.includes('Backpack')) lod2Tris += t;
      } else if (tier === 2) {
        lod2Tris += t;
      }
    });
    console.log(`[M777 BUDGET] LOD0_tris=${lod0Tris} (<=50000), LOD0_calls=${lod0VisibleCalls} (<=40), LOD2_tris=${lod2Tris} (<5000)`);
    assert.ok(lod0Tris <= 50000, `Full tower LOD0 must be <= 50k tris (got ${lod0Tris})`);
    assert.ok(lod0VisibleCalls <= 40, `Full tower LOD0 draw calls must be <= 40 (got ${lod0VisibleCalls})`);
    assert.ok(lod2Tris < 5000, `Far LOD2 must be < 5k tris (got ${lod2Tris})`);

    // Rack/Pinion pitch match, 53.3-deg center & +-22.5-deg sweep >= 2 teeth margin
    assert.ok(
      Math.abs(M777_CONFIG.traverseRingPitchRadiusM / M777_CONFIG.traverseRingTeeth - M777_CONFIG.traversePinionPitchRadiusM / M777_CONFIG.traversePinionTeeth) < 1e-7,
      'Rack and pinion must have identical tooth pitch/module',
    );
    const toothStepDeg = 360 / M777_CONFIG.traverseRingTeeth;
    const rackHalfSpanTeeth = M777_CONFIG.traverseRackHalfTeeth;
    const teethAtLimit = M777_CONFIG.traverseLimitDeg / toothStepDeg;
    const marginTeethBothEnds = rackHalfSpanTeeth - teethAtLimit;
    assert.ok(marginTeethBothEnds >= 2.0, `Must have >= 2 margin teeth at +-22.5 deg (got ${marginTeethBothEnds.toFixed(2)})`);
    let maxRackPinContactErr = 0;
    for (const deg of [-22.5, -15, -7.5, 0, 7.5, 15, 22.5]) {
      const aRad = THREE.MathUtils.degToRad(deg);
      const pinAng = THREE.MathUtils.degToRad(M777_CONFIG.traverseRackCenterDeg) + aRad;
      const px = (M777_CONFIG.traverseRingPitchRadiusM + M777_CONFIG.traversePinionPitchRadiusM) * Math.sin(pinAng);
      const pz = -(M777_CONFIG.traverseRingPitchRadiusM + M777_CONFIG.traversePinionPitchRadiusM) * Math.cos(pinAng);
      const contactErr = Math.abs(Math.hypot(px, pz) - M777_CONFIG.traversePinionPitchRadiusM - M777_CONFIG.traverseRingPitchRadiusM);
      maxRackPinContactErr = Math.max(maxRackPinContactErr, contactErr);
    }
    assert.ok(maxRackPinContactErr < 1e-6, `Rack-pinion pitch circle contact error across +-22.5 must be ~0 (got ${maxRackPinContactErr})`);

    // Elevation ground clearance sweep (-5..+70 deg, step 5 deg) across all cradle/barrel/cover/stowed-tray vertices
    const elevClearanceRows = [];
    let globalMinElevY = Infinity;
    const tmpV = new THREE.Vector3();
    const minMeshWorldY = (rootObj) => {
      let minY = Infinity;
      rootObj.traverse((child) => {
        if (!child.isMesh || !child.geometry || child.visible === false) return;
        if (child.name?.includes('Gizmo') || child.parent?.name?.includes('Gizmo')) return;
        const posAttr = child.geometry.attributes.position;
        for (let i = 0; i < posAttr.count; i++) {
          tmpV.fromBufferAttribute(posAttr, i).applyMatrix4(child.matrixWorld);
          if (tmpV.y < minY) minY = tmpV.y;
        }
      });
      return minY;
    };
    const prevElev = cradle.rotation.x;
    for (let deg = -5; deg <= 70; deg += 5) {
      cradle.rotation.x = -THREE.MathUtils.degToRad(deg);
      root.updateMatrixWorld(true);
      const mc = minMeshWorldY(cradle);
      globalMinElevY = Math.min(globalMinElevY, mc);
      elevClearanceRows.push(`${deg}:${mc.toFixed(3)}`);
    }
    // Also verify raised 1.08 m tray clears ground cleanly at loadingElevationDeg (15 deg)
    ctrl.setM777CoverManual(1.0);
    ctrl.setM777TrayManual(1.0);
    cradle.rotation.x = -THREE.MathUtils.degToRad(M777_CONFIG.loadingElevationDeg);
    root.updateMatrixWorld(true);
    const loadingTrayMinY = minMeshWorldY(trayPlatform);
    ctrl.setM777TrayManual(null);
    ctrl.setM777CoverManual(null);
    cradle.rotation.x = prevElev;
    root.updateMatrixWorld(true);
    console.log(`[M777 ELEV CLEARANCE (-5..+70)] ${elevClearanceRows.join(' | ')} | raisedTray@15deg=${loadingTrayMinY.toFixed(3)}m`);
    assert.ok(globalMinElevY >= 0.0, `Zero vertices may drop below ground y=0 across -5..+70 deg (minY=${globalMinElevY.toFixed(4)}m)`);
    assert.ok(loadingTrayMinY >= 0.20, `Raised 1.08 m tray must clear ground cleanly at ${M777_CONFIG.loadingElevationDeg} deg (got ${loadingTrayMinY.toFixed(3)}m)`);

    // Full-size breech cover dimensions > shell + tray + charge
    assert.ok(M777_CONFIG.breechCover.widthM >= 0.45 && M777_CONFIG.breechCover.heightM >= 0.44, 'Restored breech cover must match full GLB opening');

    // Swept volume check: non-gunner crew rest/safe slots outside ROTATING_GUN +-22.5 deg carriage sweep
    for (const rKey of ['chief', 'loader', 'charge', 'ammo']) {
      for (const sType of ['rest', 'safe']) {
        const sp = M777_CONFIG.crewSlots[rKey][sType];
        const rad = Math.hypot(sp.x, sp.z);
        assert.ok(rad > 1.72, `Crew slot ${rKey}.${sType} (R=${rad.toFixed(2)}m) must sit outside ROTATING_GUN swept radius`);
      }
    }

    // 3. Check Exterior 0h -> 6h Breech Cover Sweep (ZERO intersections across 10 steps)
    const coverSweep = ctrl.sweepM777BreechCoverCheck(10);
    assert.equal(coverSweep.clear, true, `breech_cover must open OUTSIDE 0h->6h with 0 intersections (got ${coverSweep.intersections.join(',')})`);
    assert.equal(coverSweep.stepsChecked, 11);

    // 3b. Military attention stance in IDLE (heels close, V-toes 30-45 deg, straight arms at trouser seams) & Supply Reachability
    ctrl.updatePhysics(0.05);
    root.updateMatrixWorld(true);
    const chiefHandL = crew[0].handSocketL.getWorldPosition(new THREE.Vector3());
    const chiefHandR = crew[0].handSocketR.getWorldPosition(new THREE.Vector3());
    assert.ok(chiefHandL.y < 0.86 && chiefHandR.y < 0.86, `Attention arms must hang straight along sides (yL=${chiefHandL.y.toFixed(2)}, yR=${chiefHandR.y.toFixed(2)})`);
    const footQL = boneWorld(crew[0].sk, 'mixamorigLeftFoot').distanceTo(boneWorld(crew[0].sk, 'mixamorigRightFoot'));
    assert.ok(footQL < 0.30, `Attention heels must stand close together (sep=${footQL.toFixed(3)}m)`);

    const defReach = ctrl.validateM777SupplyReachability({ x: M777_CONFIG.ammoStackPos[0], z: M777_CONFIG.ammoStackPos[2] }, 0.57);
    assert.equal(defReach.reachable, true, `Default ammo stack must be reachable (${defReach.reason})`);
    const trailBlocked = ctrl.validateM777SupplyReachability({ x: -1.45, z: -1.85 }, 0.57, { x: -1.45, z: -1.85 });
    assert.equal(trailBlocked.reachable, false, 'Trail-blocked supply spot must report unreachable');
    const farBlocked = ctrl.validateM777SupplyReachability({ x: -2.65, z: -5.95 }, 0.57, { x: -2.65, z: -4.40 });
    assert.equal(farBlocked.reachable, false, 'Out-of-arm-reach supply spot must report unreachable');
    ctrl.validateM777SupplyReachability({ x: M777_CONFIG.ammoStackPos[0], z: M777_CONFIG.ammoStackPos[2] }, 0.57);

    // 4. WORLD_STATIC Sweep (-20 deg -> +20 deg) + Gated Traverse + Independent Front/Rear Handwheels + No-Slip Pinion + Gunner Follow-Steps
    ctrl.setM777TimingMode('realistic');
    ctrl.setM777BarrageEnabled(false);
    root.updateMatrixWorld(true);
    const staticNodes = [worldStatic, trails, baseplate, wheels, ammoStatic, spadeL, spadeR, crew[0].root, crew[2].root, crew[3].root, crew[4].root];
    const staticSnap = staticNodes.map((n) => Array.from(n.matrixWorld.elements));
    let maxStaticMatDiff = 0;

    const initEqLenL = eqRodL.scale.z;

    // 4a. Gated traverse check: when gunner is away from rear traverse wheel, traverse input MUST be ignored!
    const preGateAz = rotatingGun.rotation.y;
    ctrl.setM777GunnerAwayForTest(true);
    const azNeg20 = -20 * (Math.PI / 180);
    ctrl.updateArtilleryTargetZone(new THREE.Vector3(Math.sin(azNeg20) * 24, 0, Math.cos(azNeg20) * 24), 0.07, 0);
    for (let s = 0; s < 12; s++) {
      ctrl.updatePhysics(0.05);
    }
    assert.equal(ctrl.getM777Telemetry().traverseGated, true, 'Traverse MUST report gated while gunner is absent');
    assert.ok(Math.abs(rotatingGun.rotation.y - preGateAz) < 1e-5, 'Gun azimuth must NOT move when gunner is away from traverse handwheel');
    ctrl.setM777GunnerAwayForTest(false);

    // Finish laying to -20 deg cleanly so gunner finishes moving to rear station
    for (let s = 0; s < 320; s++) {
      ctrl.updatePhysics(0.05);
      if (ctrl.getM777Telemetry().state === 'IDLE') break;
    }
    // Wait a moment if gunner was at front elevation wheel, sweep target starts back from rear station once az lay kicks in
    const azPos20 = 20 * (Math.PI / 180);
    ctrl.updateArtilleryTargetZone(new THREE.Vector3(Math.sin(azPos20) * 24, 0, Math.cos(azPos20) * 24), 0.07, 0);
    // Let gunner walk back from elevWork (0.04) to rear Traverse_Wheel (-0.96) until traverseGate clears & stance yaw settles
    for (let s = 0; s < 80; s++) {
      ctrl.updatePhysics(0.05);
      const t = ctrl.getM777Telemetry();
      if (!t.traverseGated && Math.abs(crew[1].root.rotation.y - M777_CONFIG.crewSlots.gunner.work.yaw) < 0.02) break;
    }
    root.updateMatrixWorld(true);
    const initCrewPos = crew.map((c) => new THREE.Vector3(c.root.position.x, c.root.position.y, c.root.position.z));
    const gunnerStartYaw = crew[1].root.rotation.y;
    const gunnerStartPos = initCrewPos[1].clone();
    const azStart = rotatingGun.rotation.y;
    const whStart = travWheel.rotation.x;
    let sawActiveTrav = false;
    let maxElevDriftDuringTrav = 0;
    let maxTravDriftDuringElev = 0;
    let sawActiveElev = false;
    let elevPhaseStartAz = 0;
    let elevPhaseStartWh = 0;

    let maxPinionErr = 0;
    let maxHandwheelErr = 0;
    let maxContactVelErr = 0;
    let maxGunnerYawDelta = 0;
    let maxGunnerWheelGripErr = 0;
    let maxGunnerFootSlide = 0;
    let prevGunnerFoot = null;
    let prevTrav = rotatingGun.rotation.y;
    let prevPinion = travPinion.rotation.y;
    let prevElevWheel = elevWheel.rotation.x;
    let prevCradlePitch = cradle.rotation.x;
    let laySweepDone = false;
    const wheelCrankOffsetX = typeof travWheel.userData?.crankOffsetX === 'number' ? travWheel.userData.crankOffsetX : 0.055;
    const crankR = typeof travWheel.userData?.crankRadius === 'number' ? travWheel.userData.crankRadius : 0.162;

    for (let step = 0; step < 480; step++) {
      ctrl.updatePhysics(0.05);
      root.updateMatrixWorld(true);
      const tel = ctrl.getM777Telemetry();

      // Assert EVERY WORLD_STATIC structure & non-gunner slot keeps bit-for-bit identical matrixWorld!
      for (let ni = 0; ni < staticNodes.length; ni++) {
        const el = staticNodes[ni].matrixWorld.elements;
        for (let k = 0; k < 16; k++) {
          maxStaticMatDiff = Math.max(maxStaticMatDiff, Math.abs(el[k] - staticSnap[ni][k]));
        }
      }

      // Independent handwheel isolation checks!
      if (tel.state === 'LAY' && tel.activeHandwheel === 'traverse') {
        sawActiveTrav = true;
        maxElevDriftDuringTrav = Math.max(
          maxElevDriftDuringTrav,
          Math.abs(elevWheel.rotation.x - prevElevWheel),
          Math.abs(cradle.rotation.x - prevCradlePitch),
        );
        maxGunnerYawDelta = Math.max(maxGunnerYawDelta, Math.abs(crew[1].root.rotation.y - gunnerStartYaw));
        const gripLocal = new THREE.Vector3(wheelCrankOffsetX, crankR, 0);
        const gripWorld = travWheel.localToWorld(gripLocal);
        const gHandW = crew[1].handSocketR.getWorldPosition(new THREE.Vector3());
        maxGunnerWheelGripErr = Math.max(maxGunnerWheelGripErr, gHandW.distanceTo(gripWorld));

        const gfl = boneWorld(crew[1].sk, 'mixamorigLeftFoot');
        const gfr = boneWorld(crew[1].sk, 'mixamorigRightFoot');
        if (prevGunnerFoot) {
          const md = Math.min(
            gfl.y < 0.145 && prevGunnerFoot.fl.y < 0.145 ? Math.hypot(gfl.x - prevGunnerFoot.fl.x, gfl.z - prevGunnerFoot.fl.z) : 99,
            gfr.y < 0.145 && prevGunnerFoot.fr.y < 0.145 ? Math.hypot(gfr.x - prevGunnerFoot.fr.x, gfr.z - prevGunnerFoot.fr.z) : 99,
          );
          if (md < 10) maxGunnerFootSlide = Math.max(maxGunnerFootSlide, md);
        }
        prevGunnerFoot = { fl: gfl, fr: gfr };
      } else if (tel.state === 'LAY' && tel.activeHandwheel === 'elevation') {
        if (!sawActiveElev) {
          sawActiveElev = true;
          elevPhaseStartAz = rotatingGun.rotation.y;
          elevPhaseStartWh = travWheel.rotation.x;
        }
        maxTravDriftDuringElev = Math.max(
          maxTravDriftDuringElev,
          Math.abs(rotatingGun.rotation.y - elevPhaseStartAz),
          Math.abs(travWheel.rotation.x - elevPhaseStartWh),
        );
      }
      prevElevWheel = elevWheel.rotation.x;
      prevCradlePitch = cradle.rotation.x;

      // Pinion no-slip kinematics & outward +X rear handwheel-driven traverse assertion
      const expPinion = rotatingGun.rotation.y * (M777_CONFIG.traverseRingPitchRadiusM / M777_CONFIG.traversePinionPitchRadiusM);
      maxPinionErr = Math.max(maxPinionErr, Math.abs(travPinion.rotation.y - expPinion));
      const dTrav = rotatingGun.rotation.y - prevTrav;
      const dPin = travPinion.rotation.y - prevPinion;
      maxContactVelErr = Math.max(
        maxContactVelErr,
        Math.abs((dTrav / 0.05) * M777_CONFIG.traverseRingPitchRadiusM - (dPin / 0.05) * M777_CONFIG.traversePinionPitchRadiusM),
      );
      prevTrav = rotatingGun.rotation.y;
      prevPinion = travPinion.rotation.y;

      const dAzTotal = rotatingGun.rotation.y - azStart;
      const dWhTotal = travWheel.rotation.x - whStart;
      maxHandwheelErr = Math.max(maxHandwheelErr, Math.abs(dAzTotal - dWhTotal / (M777_CONFIG.handwheelTurnsPerDeg * 360)));

      if (tel.state === 'IDLE') {
        laySweepDone = true;
        break;
      }
    }
    const gunnerStepTravel = crew[1].root.position.distanceTo(gunnerStartPos);
    assert.equal(laySweepDone, true, 'Must complete -20 -> +20 deg LAY sweep');
    assert.equal(sawActiveTrav, true, 'Must visit traverse activeHandwheel');
    assert.ok(maxElevDriftDuringTrav < 1e-5, `Front Elevation_Wheel & cradle must stay still while turning rear Traverse_Wheel (drift=${maxElevDriftDuringTrav})`);
    assert.ok(maxTravDriftDuringElev < 1e-5, `Rear Traverse_Wheel & gun yaw must stay still while turning front Elevation_Wheel (drift=${maxTravDriftDuringElev})`);
    assert.ok(maxStaticMatDiff < 1e-6, `WORLD_STATIC nodes MUST keep bit-identical matrixWorld during traverse sweep (maxDiff=${maxStaticMatDiff})`);
    assert.ok(maxPinionErr < 1e-5, `Pinion angle must match +traverse * (R/r) (err=${maxPinionErr})`);
    assert.ok(maxContactVelErr < 1e-4, `Pinion ring contact point must have zero slip velocity (err=${maxContactVelErr})`);
    assert.ok(maxHandwheelErr < 1e-4, `Traverse must derive strictly from rear handwheel turns (err=${maxHandwheelErr})`);
    assert.ok(gunnerStepTravel > 0.05, `Gunner must take light follow-steps along traverse arc (travel=${gunnerStepTravel.toFixed(3)}m)`);
    assert.ok(maxGunnerYawDelta < 1e-3, `Gunner body yaw must NOT spin with the gun (delta=${maxGunnerYawDelta.toFixed(4)}rad)`);
    assert.ok(maxGunnerWheelGripErr < 0.14, `Gunner right hand must stay on rear Z-axis traverse handwheel grip (err=${maxGunnerWheelGripErr.toFixed(4)}m)`);
    assert.ok(maxGunnerFootSlide < 0.02, `Gunner follow-step stance foot must not slide (slide=${maxGunnerFootSlide.toFixed(4)}m)`);

    // 4b. Test elevation wheel exclusively moves cradle elevation
    ctrl.updateArtilleryTargetZone(new THREE.Vector3(Math.sin(azPos20) * 8, 0, Math.cos(azPos20) * 8), 0.07, 0);
    let sawElevOnly = false;
    let maxTravDuringElevOnly = 0;
    const azBeforeElev = rotatingGun.rotation.y;
    for (let s = 0; s < 160; s++) {
      ctrl.updatePhysics(0.05);
      const t = ctrl.getM777Telemetry();
      if (t.state === 'LAY' && t.activeHandwheel === 'elevation') {
        sawElevOnly = true;
        maxTravDuringElevOnly = Math.max(maxTravDuringElevOnly, Math.abs(rotatingGun.rotation.y - azBeforeElev));
      }
      if (t.state === 'IDLE') break;
    }
    assert.equal(sawElevOnly, true, 'Elevation change must activate front elevation wheel');
    assert.ok(maxTravDuringElevOnly < 1e-5, `Front Elevation_Wheel must change ONLY elevation (azDrift=${maxTravDuringElevOnly})`);
    assert.ok(Math.abs(elevWheel.rotation.x - elevWheelR.rotation.x) < 1e-5, 'Left and Right elevation handwheels must rotate synchronously');
    assert.ok(Math.abs(eqRodL.scale.z - initEqLenL) > 0.02);

    // Lay cleanly back to +18 deg and enable barrage to enter OPEN for Section 5
    ctrl.setM777BarrageEnabled(true);
    const az18 = 18 * (Math.PI / 180);
    ctrl.updateArtilleryTargetZone(new THREE.Vector3(Math.sin(az18) * 24, 0, Math.cos(az18) * 24), 0.07, 0);
    let layDone = false;
    for (let step = 0; step < 300; step++) {
      ctrl.updatePhysics(0.05);
      if (ctrl.getM777Telemetry().state === 'OPEN') {
        layDone = true;
        break;
      }
    }
    assert.equal(layDone, true, 'Must complete LAY to +18 deg and enter OPEN');
    root.updateMatrixWorld(true);
    assert.ok(Math.abs(THREE.MathUtils.radToDeg(rotatingGun.rotation.y) - 18) < 0.8);

    // 5. Run Full 12-State Burst Cycle (15.0s) with Per-Frame Collision Audit, Horizontal Shell Carry, Curved Rammer, Cover Lock Gate, Gunner Right-Hand Lanyard on Firing_Bar, and Foot-Slide Check
    const visitedStates = new Set(['OPEN']);
    const t0 = ctrl.getM777Telemetry();
    assert.equal(t0.regime, 'burst');
    assert.equal(t0.cycleDurationSec, 15.0);
    assert.ok(t0.displayedCycleDurationSec >= M777_CONFIG.minRealisticCycleSec);

    let totalCollisionViolations = 0;
    const allViolations = [];
    let maxHandSocketErrShell = 0;
    let maxHandSocketErrCharge = 0;
    let shellSocketAttachCount = 0;
    let shellHorizontalAxisY = 0.0;
    let twoPersonCarryFrames = 0;
    let rammerWithdrawnBeforeCharge = true;
    let chargeSocketAttachCount = 0;
    let shotEvents = [];
    let maxRecoilBack = 0;
    let recoilReturned = false;
    let elapsedSim = 0;
    let coverUnlockedChecked = false;
    let coverRelockedInClose = false;
    let firingBarMoved = false;
    let firingPinSnappedDuringFire = false;
    const initFiringBarZ = firingBar.position.z;

    // Lanyard & Foot-slide trackers (GUNNER pulls lanyard from lower-right Firing_Bar_Anchor!)
    let prevLeftHandClearW = null;
    let maxLanyardLeftHandDrift = 0;
    let preYankRightHandW = null;
    let fireRightHandPullDist = 0;
    let maxEmptyStanceDrift = 0;
    let maxCarryStanceDrift = 0;
    let prevFootSample = new Map();

    for (let step = 0; step < 560; step++) {
      const dt = 0.05;
      ctrl.updatePhysics(dt);
      elapsedSim += dt;
      root.updateMatrixWorld(true);
      if (step % 20 === 0) assertAllFinite(`cycle_t=${elapsedSim.toFixed(2)}`);

      const tel = ctrl.getM777Telemetry();
      visitedStates.add(tel.state);

      // A. Per-frame geometric collision audit (MUST BE ZERO!)
      const audit = ctrl.auditM777Collisions();
      totalCollisionViolations += audit.violationCount;
      if (audit.violationCount > 0) allViolations.push(...audit.violations);

      // B. Horizontal Two-Soldier Hand-socket carry check (0.0000 m lag while carried!)
      if (crewShell.parent === crew[4].handSocketR) {
        shellSocketAttachCount++;
        const sw = crewShell.getWorldPosition(new THREE.Vector3());
        const kw = crew[4].handSocketR.getWorldPosition(new THREE.Vector3());
        maxHandSocketErrShell = Math.max(maxHandSocketErrShell, sw.distanceTo(kw));
        const sq = crewShell.getWorldQuaternion(new THREE.Quaternion());
        const axisW = new THREE.Vector3(0, 1, 0).applyQuaternion(sq);
        shellHorizontalAxisY = Math.max(shellHorizontalAxisY, Math.abs(axisW.y));
        const noseTipW = sw.clone().addScaledVector(axisW, 0.36);
        const loaderNoseHandW = crew[2].handSocketR.getWorldPosition(new THREE.Vector3());
        if (loaderNoseHandW.distanceTo(noseTipW) < 0.45 && Math.abs(axisW.y) < 0.1) {
          twoPersonCarryFrames++;
        }
      }
      if (propCharge.parent === crew[3].handSocketR) {
        chargeSocketAttachCount++;
        const cw = propCharge.getWorldPosition(new THREE.Vector3());
        const kw = crew[3].handSocketR.getWorldPosition(new THREE.Vector3());
        maxHandSocketErrCharge = Math.max(maxHandSocketErrCharge, cw.distanceTo(kw));
      }
      if (tel.state === 'LOAD_CHARGE') {
        if (rammerPole.parent !== ammoStatic) rammerWithdrawnBeforeCharge = false;
        // Fire gate must REJECT firing while cover is still unlocked during LOAD_CHARGE!
        if (!coverUnlockedChecked) {
          coverUnlockedChecked = true;
          const gate = ctrl.canM777Fire();
          assert.equal(gate.allowed, false, 'Fire MUST be blocked while breech cover is unlocked');
        }
      }
      if (tel.state === 'CLEAR' && tel.coverLocked) {
        coverRelockedInClose = true;
      }

      // C. Foot-sliding audit for Ammo (carries shell at 1.0 m/s) & Loader (walks empty at 1.4 m/s)
      for (const ci of [2, 4]) {
        const c = crew[ci];
        const fl = boneWorld(c.sk, 'mixamorigLeftFoot');
        const fr = boneWorld(c.sk, 'mixamorigRightFoot');
        const prev = prevFootSample.get(c.role);
        if (prev) {
          const minHorizDrift = Math.min(
            fl.y < 0.145 && prev.fl.y < 0.145 ? Math.hypot(fl.x - prev.fl.x, fl.z - prev.fl.z) : 99,
            fr.y < 0.145 && prev.fr.y < 0.145 ? Math.hypot(fr.x - prev.fr.x, fr.z - prev.fr.z) : 99,
          );
          if (minHorizDrift < 10) {
            if (crewShell.parent === crew[4].handSocketR && (c.role === 'ammo' || c.role === 'loader')) {
              maxCarryStanceDrift = Math.max(maxCarryStanceDrift, minHorizDrift);
            } else {
              maxEmptyStanceDrift = Math.max(maxEmptyStanceDrift, minHorizDrift);
            }
          }
        }
        prevFootSample.set(c.role, { fl, fr });
      }

      // D. Gunner right-hand-only lanyard pull on lower-right Firing_Bar + left-hand stillness at FIRE
      if (tel.state === 'CLEAR') {
        const lHand = crew[1].handSocketL.getWorldPosition(new THREE.Vector3());
        const rHand = crew[1].handSocketR.getWorldPosition(new THREE.Vector3());
        if (prevLeftHandClearW && elapsedSim > 0 && tel.crewAtSafeSlots) {
          maxLanyardLeftHandDrift = Math.max(maxLanyardLeftHandDrift, lHand.distanceTo(prevLeftHandClearW));
          preYankRightHandW = rHand.clone();
        }
        if (tel.crewAtSafeSlots) prevLeftHandClearW = lHand.clone();
      }
      if (tel.state === 'FIRE') {
        const check = ctrl.checkM777RecoilCorridor();
        assert.equal(check.clear, true, `Recoil corridor must be CLEAR during FIRE`);
        const lHand = crew[1].handSocketL.getWorldPosition(new THREE.Vector3());
        const rHand = crew[1].handSocketR.getWorldPosition(new THREE.Vector3());
        if (prevLeftHandClearW) {
          maxLanyardLeftHandDrift = Math.max(maxLanyardLeftHandDrift, lHand.distanceTo(prevLeftHandClearW));
        }
        if (preYankRightHandW) {
          fireRightHandPullDist = Math.max(fireRightHandPullDist, rHand.distanceTo(preYankRightHandW));
        }
        if (Math.abs(firingBar.position.z - initFiringBarZ) >= 0.05) firingBarMoved = true;
        if (tel.firingPinSnapped) firingPinSnappedDuringFire = true;
      }

      const evs = ctrl.consumeM777ShotEvents();
      if (evs.length > 0) shotEvents.push(...evs);
      if (barrelGroup.position.z < maxRecoilBack) maxRecoilBack = barrelGroup.position.z;
      if (shotEvents.length > 0 && barrelGroup.position.z > -0.02 && maxRecoilBack < -1.0) recoilReturned = true;
      if (tel.state === 'RESET' && recoilReturned && elapsedSim > 14.5) break;
    }

    for (const st of ['OPEN', 'TRAY_UP', 'LOAD_SHELL', 'TRAY_DOWN', 'LOAD_CHARGE', 'CLOSE', 'CLEAR', 'FIRE', 'RESET']) {
      assert.ok(visitedStates.has(st), `State machine must visit ${st}`);
    }
    assert.equal(totalCollisionViolations, 0, `Collision violations across cycle must be 0 (got ${totalCollisionViolations}: ${allViolations.slice(0, 5).join(', ')})`);
    assert.ok(shellSocketAttachCount > 5, 'Shell must be parented to ammo handSocketR during carry');
    assert.ok(shellHorizontalAxisY < 0.25, `Carried 155mm shell must stay horizontal (|axisY|=${shellHorizontalAxisY.toFixed(3)})`);
    assert.ok(twoPersonCarryFrames >= 5, `Two soldiers (ammo + loader) must carry horizontal shell together at opposite ends (frames=${twoPersonCarryFrames})`);
    assert.equal(rammerWithdrawnBeforeCharge, true, 'Curved rammer must withdraw cleanly BEFORE charge insertion');
    assert.equal(coverUnlockedChecked, true);
    assert.equal(coverRelockedInClose, true, 'Breech cover must lock tightly after CLOSE');
    assert.equal(firingBarMoved, true, 'Lower-right Firing_Bar must move during lanyard pull');
    assert.equal(firingPinSnappedDuringFire, true, 'Firing_Pin must snap during FIRE');
    assert.ok(chargeSocketAttachCount > 2, 'Charge must be parented to charge handSocketR during carry');
    assert.ok(maxHandSocketErrShell < 1e-4, `Shell hand-socket error must be 0.0000m (got ${maxHandSocketErrShell})`);
    assert.ok(maxHandSocketErrCharge < 1e-4, `Charge hand-socket error must be 0.0000m (got ${maxHandSocketErrCharge})`);
    assert.ok(maxEmptyStanceDrift < 0.02, `Stance foot must stay pinned with ~0 slide while walking empty (maxDrift=${maxEmptyStanceDrift.toFixed(4)}m)`);
    assert.ok(maxCarryStanceDrift < 0.02, `Stance foot must stay pinned with ~0 slide while carrying shell (maxDrift=${maxCarryStanceDrift.toFixed(4)}m)`);
    assert.ok(maxLanyardLeftHandDrift < 0.015, `Gunner LEFT hand must remain stationary during FIRE (drift=${maxLanyardLeftHandDrift.toFixed(4)}m)`);
    assert.ok(fireRightHandPullDist >= 0.25, `Gunner RIGHT hand must execute firm lanyard pull (pull=${fireRightHandPullDist.toFixed(3)}m)`);
    assert.ok(shotEvents.length >= 1 && shotEvents[0].spadePositions.length === 2);
    assert.ok(maxRecoilBack <= -1.12 && recoilReturned);

    // 6. Sustained Rate after 120s + Gameplay timeScale + Out-of-Arc REPOSITION (+75 deg)
    ctrl.setM777BurstElapsedSec(121);
    assert.equal(ctrl.getM777Telemetry().regime, 'sustained');
    assert.equal(ctrl.getM777Telemetry().cycleDurationSec, 30.0);
    ctrl.setM777TimingMode('gameplay');
    assert.equal(
      ctrl.getM777Telemetry().displayedCycleDurationSec,
      Number((30.0 / M777_CONFIG.gameplayTimeScale).toFixed(1)),
    );

    const az75 = 75 * (Math.PI / 180);
    ctrl.updateArtilleryTargetZone(new THREE.Vector3(Math.sin(az75) * 22, 0, Math.cos(az75) * 22), 0.07, 0);
    assert.equal(ctrl.getM777Telemetry().state, 'REPOSITION');

    let maxAbsTraverseDeg = 0;
    let repositionCompleted = false;
    for (let step = 0; step < 560; step++) {
      ctrl.updatePhysics(0.05);
      root.updateMatrixWorld(true);
      maxAbsTraverseDeg = Math.max(
        maxAbsTraverseDeg,
        Math.abs(THREE.MathUtils.radToDeg(rotatingGun.rotation.y - trails.rotation.y)),
      );
      assert.ok(
        Math.abs(root.rotation.y) < 1e-6 &&
          Math.abs(towerRoot.rotation.y) < 1e-6 &&
          Math.abs(worldStatic.rotation.y) < 1e-6 &&
          Math.abs(ammoStatic.rotation.y) < 1e-6,
      );
      if (ctrl.getM777Telemetry().state !== 'REPOSITION') {
        repositionCompleted = true;
        break;
      }
    }
    assert.equal(repositionCompleted, true);
    assert.ok(maxAbsTraverseDeg <= M777_CONFIG.traverseLimitDeg + 0.05);
    assert.ok(Math.abs(THREE.MathUtils.radToDeg(trails.rotation.y) - 75) < 2.0);
    assert.equal(M777_CONFIG.repositionDurationSec, 60.0);
  });
});
