import * as THREE from 'three';
import { GUN_VFX_PRESETS, type GunVfxPreset, type GunVfxPresetId } from './presets';
import {
  FIREBALL_FRAG,
  FIREBALL_VERT,
  MUZZLE_JET_FRAG,
  MUZZLE_JET_VERT,
  SPARK_FRAG,
  SPARK_VERT,
} from './shaders';
import { createGunsmokeBurstAtlasPixels, GunsmokeBurstSystem } from './gunsmokeBurst';
import { createTileableSmokeFlowPixels } from './smokeFlowTexture';
import {
  createFireballAtlasPixels,
  createOpticalHaloPixels,
  createSparkStreakPixels,
  type RgbaImageData,
} from './textures';

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

interface SharedGunTextures {
  fireballAtlas: THREE.DataTexture;
  smokeAtlas: THREE.DataTexture;
  smokeFlow: THREE.DataTexture;
  opticalHalo: THREE.DataTexture;
  sparkStreak: THREE.DataTexture;
}

let cachedTextures: SharedGunTextures | null = null;

function makeRgbaTexture(img: RgbaImageData, wrap: THREE.Wrapping = THREE.ClampToEdgeWrapping): THREE.DataTexture {
  const tex = new THREE.DataTexture(img.data, img.width, img.height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = wrap;
  tex.wrapT = wrap;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function getSharedGunTextures(): SharedGunTextures {
  if (!cachedTextures) {
    cachedTextures = {
      fireballAtlas: makeRgbaTexture(createFireballAtlasPixels(256)),
      smokeAtlas: makeRgbaTexture(createGunsmokeBurstAtlasPixels(256)),
      smokeFlow: makeRgbaTexture(createTileableSmokeFlowPixels(256), THREE.RepeatWrapping),
      opticalHalo: makeRgbaTexture(createOpticalHaloPixels(128)),
      sparkStreak: makeRgbaTexture(createSparkStreakPixels(64, 128)),
    };
  }
  return cachedTextures;
}

export interface GunShotParams {
  muzzlePos: THREE.Vector3;
  muzzleDir: THREE.Vector3;
  targetPos: THREE.Vector3 | null;
  projectileSpeed: number;
  pierceCount?: number;
  ejectPos?: THREE.Vector3;
  ejectRight?: THREE.Vector3;
  ejectUp?: THREE.Vector3;
  ejectBack?: THREE.Vector3;
  deferCasingEject?: boolean;
  scaleMul?: number;
}

export interface EjectCasingParams {
  ejectPos: THREE.Vector3;
  ejectRight: THREE.Vector3;
  ejectUp: THREE.Vector3;
  ejectBack: THREE.Vector3;
  casingStyle?: 'bullet' | 'mortar_stub' | 'breech_vent';
  casingRadius?: number;
  scaleMul?: number;
}

interface ActiveFireballLobe {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  localOffset: THREE.Vector3;
  roll: number;
  rollVel: number;
  startScale: number;
  endScale: number;
  age: number;
  maxLife: number;
}

interface ActiveJet {
  group: THREE.Group;
  mat: THREE.ShaderMaterial;
  localOffset: THREE.Vector3;
  localDir: THREE.Vector3;
  age: number;
  maxLife: number;
}

interface ActiveSpark {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  vel: THREE.Vector3;
  drag: number;
  gravity: number;
  width: number;
  baseLength: number;
  age: number;
  maxLife: number;
  baseOpacity: number;
}

interface ActiveTracer {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  dir: THREE.Vector3;
  life: number;
  targetDist: number;
  traveled: number;
  impactPos: THREE.Vector3 | null;
  piercing: boolean;
  piercedTarget: boolean;
  gravity?: number;
}

interface ActiveCasing {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
  life: number;
  bounceY: number;
  mat: THREE.MeshStandardMaterial;
}

/**
 * Reusable volumetric gunshot & continuous fluid gunsmoke VFX controller shared across gun towers.
 * Combines turbulent HDR blackbody fireball clouds, barrel & baffle exhaust jets, optical bloom halo,
 * high-velocity burning gunpowder spark streaks, viscous multi-layer volumetric fluid smoke ribbons
 * advected through coherent 3D curl wind, tracer bolts, and brass shell ejection.
 */
export class GunshotVfxSystem {
  private readonly scene: THREE.Scene;
  private readonly textures: SharedGunTextures;
  private preset: GunVfxPreset;

  private readonly billboardGeo: THREE.PlaneGeometry;
  private readonly jetPlaneGeo: THREE.PlaneGeometry;
  private readonly tracerGeo: THREE.CylinderGeometry;
  private readonly casingGeo: THREE.CylinderGeometry;
  private readonly mortarShellGeo: THREE.BufferGeometry;
  private readonly artilleryShellGeo: THREE.BufferGeometry;

  private readonly haloMesh: THREE.Mesh;
  private readonly haloMat: THREE.MeshBasicMaterial;
  private readonly flashLight: THREE.PointLight;
  private readonly tracerMat: THREE.MeshBasicMaterial;
  private readonly mortarShellMat: THREE.MeshStandardMaterial;

  private readonly gunsmoke: GunsmokeBurstSystem;

  private readonly fireballs: ActiveFireballLobe[] = [];
  private readonly jets: ActiveJet[] = [];
  private readonly sparks: ActiveSpark[] = [];
  private readonly tracers: ActiveTracer[] = [];
  private readonly casings: ActiveCasing[] = [];

  private elapsedTime = 0;
  private haloAge = 1;
  private haloMaxLife = 0.09;
  private haloStartScale = 0.7;
  private haloEndScale = 1.8;

  private lightTimer = 0;
  private lightDuration = 0.1;
  private lightPeakIntensity = 10;

  private readonly _lastMuzzlePos = new THREE.Vector3();
  private readonly _lastMuzzleDir = new THREE.Vector3(0, 0, 1);
  private readonly _shotQuat = new THREE.Quaternion();
  private readonly _tmpDir = new THREE.Vector3();
  private readonly _tmpRight = new THREE.Vector3();
  private readonly _tmpUp = new THREE.Vector3();
  private readonly _tmpToCam = new THREE.Vector3();
  private readonly _tmpBasis = new THREE.Matrix4();
  private readonly _tmpVec = new THREE.Vector3();
  private readonly _jetQuat = new THREE.Quaternion();
  private readonly _sampleFlowBound: (pos: THREE.Vector3, time: number, out: THREE.Vector3) => void;

  constructor(scene: THREE.Scene, presetId: GunVfxPresetId = 'autocannon') {
    this.scene = scene;
    this.textures = getSharedGunTextures();
    this.preset = GUN_VFX_PRESETS[presetId];
    this._sampleFlowBound = this.sampleCoherentSmokeFlow.bind(this);

    this.billboardGeo = new THREE.PlaneGeometry(1, 1);
    this.jetPlaneGeo = new THREE.PlaneGeometry(1, 1);
    this.jetPlaneGeo.translate(0.5, 0, 0);

    this.tracerGeo = new THREE.CylinderGeometry(1, 0.45, 1, 8);
    this.tracerGeo.rotateX(Math.PI / 2);

    this.casingGeo = new THREE.CylinderGeometry(0.022, 0.022, 0.095, 8);
    this.casingGeo.rotateZ(Math.PI / 2);

    this.mortarShellGeo = buildMortarShellProjectileGeo();
    this.artilleryShellGeo = buildArtilleryShellProjectileGeo();
    this.mortarShellMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.48,
      metalness: 0.35,
    });

    this.haloMat = new THREE.MeshBasicMaterial({
      map: this.textures.opticalHalo,
      color: this.preset.flashTint ?? 0xffa642,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.haloMesh = new THREE.Mesh(this.billboardGeo, this.haloMat);
    this.haloMesh.renderOrder = 11;
    this.haloMesh.visible = false;
    this.scene.add(this.haloMesh);

    this.flashLight = new THREE.PointLight(this.preset.flashTint ?? 0xffa43c, 0, this.preset.lightDistance, 2);
    this.scene.add(this.flashLight);

    this.tracerMat = new THREE.MeshBasicMaterial({
      color: this.preset.tracerColor,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    // Per-shot explosive cauliflower gunsmoke burst renderer
    this.gunsmoke = new GunsmokeBurstSystem(
      this.scene,
      this.textures.smokeAtlas,
      this.textures.smokeFlow,
      0xedf1f6,
      0x5c6674,
    );
    this.gunsmoke.setFlashColor(this.preset.flashTint ?? 0xff8426);
  }

  public setPreset(presetId: GunVfxPresetId): void {
    this.preset = GUN_VFX_PRESETS[presetId];
    const tint = this.preset.flashTint ?? 0xff8426;
    this.flashLight.color.setHex(tint);
    this.flashLight.distance = this.preset.lightDistance;
    this.haloMat.color.setHex(this.preset.flashTint ?? 0xffa642);
    this.tracerMat.color.setHex(this.preset.tracerColor);
    this.gunsmoke.setFlashColor(tint);
  }

  public setChargeGlow(_level: number): void {
    // Kept as a no-op compatibility hook; physical APFSDS railguns use thermal rail heat on fire instead of sci-fi charge glow.
  }

  public triggerShot(params: GunShotParams): void {
    const p = this.preset;
    const s = params.scaleMul ?? 1;

    this._lastMuzzlePos.copy(params.muzzlePos);
    this._lastMuzzleDir.copy(params.muzzleDir).normalize();
    this._shotQuat.setFromUnitVectors(Z_AXIS, this._lastMuzzleDir);

    // Build orthonormal basis around barrel axis
    const upRef = Math.abs(this._lastMuzzleDir.y) > 0.92 ? X_AXIS : Y_AXIS;
    this._tmpRight.crossVectors(this._lastMuzzleDir, upRef).normalize();
    this._tmpUp.crossVectors(this._tmpRight, this._lastMuzzleDir).normalize();

    // Per-shot explosive/ablation smoke burst + baseplate ground-shock dust ring for mortars
    if (p.blastSmokeCount > 0 || p.baffleSmokeCount > 0) {
      this.gunsmoke.spawnShotBurst({
        muzzlePos: this._lastMuzzlePos,
        muzzleDir: this._lastMuzzleDir,
        right: this._tmpRight,
        up: this._tmpUp,
        preset: p,
        scaleMul: s,
        ejectPos: p.casingScale > 0 && !params.deferCasingEject ? params.ejectPos : undefined,
        ejectRight: params.ejectRight,
        ejectUp: params.ejectUp,
        flashGlow: p.electromagnetic ? 0.85 : 0.92,
      });
    }
    if (p.ballistic) {
      const baseCenter = this._tmpVec
        .copy(this._lastMuzzlePos)
        .addScaledVector(this._lastMuzzleDir, -1.1);
      baseCenter.y = this._lastMuzzlePos.y < 2.2 ? 0.06 : Math.max(0.04, this._lastMuzzlePos.y - 1.15);
      this.gunsmoke.spawnGroundShockRing(baseCenter, s * (p.id === 'mortar_heavy' || p.id === 'artillery_heavy' ? 1.35 : 1.0));
    }

    // 1. Dynamic muzzle PointLight + soft atmospheric optical bloom halo
    this.lightDuration = p.lightDuration;
    this.lightTimer = p.lightDuration;
    this.lightPeakIntensity = p.lightIntensity * s;
    this.flashLight.position.copy(this._lastMuzzlePos).addScaledVector(this._lastMuzzleDir, 0.25 * s);
    this.flashLight.distance = p.lightDistance * s;
    this.flashLight.intensity = this.lightPeakIntensity;

    this.haloAge = 0;
    this.haloMaxLife = p.fireballDuration * 1.15;
    this.haloStartScale = p.haloScale * 0.48 * s;
    this.haloEndScale = p.haloScale * 1.18 * s;
    this.haloMesh.position.copy(this._lastMuzzlePos).addScaledVector(this._lastMuzzleDir, 0.24 * s);
    this.haloMesh.scale.setScalar(this.haloStartScale);
    this.haloMat.opacity = 0.85;
    this.haloMesh.visible = true;

    // 2. Barrel-mouth exhaust/armature jet + optional lateral baffle exhaust plumes
    if (p.jetLength > 0.01) {
      this.spawnJet(
        new THREE.Vector3(0, 0, -0.02 * s),
        new THREE.Vector3(0, 0, 1),
        p.jetLength * s,
        p.fireballScale * 0.44 * s,
        p.fireballDuration * 0.78,
      );

      if (p.baffleStrength > 0.05) {
        const bLen = p.jetLength * 0.56 * p.baffleStrength * s;
        const bWid = p.fireballScale * 0.34 * p.baffleStrength * s;
        const bLife = p.fireballDuration * 0.72;
        this.spawnJet(
          new THREE.Vector3(-0.08 * s, 0, -0.09 * s),
          new THREE.Vector3(-0.96, (Math.random() - 0.5) * 0.14, -0.22).normalize(),
          bLen,
          bWid,
          bLife,
        );
        this.spawnJet(
          new THREE.Vector3(0.08 * s, 0, -0.09 * s),
          new THREE.Vector3(0.96, (Math.random() - 0.5) * 0.14, -0.22).normalize(),
          bLen,
          bWid,
          bLife,
        );
      }
    }

    // 3. Asymmetric volumetric turbulent fireball cluster (HDR blackbody white->gold->orange)
    for (let i = 0; i < p.fireballLobes; i++) {
      const isHero = i === 0;
      const localOffset = isHero
        ? new THREE.Vector3(
            (Math.random() - 0.5) * 0.08 * s,
            (Math.random() - 0.5) * 0.08 * s,
            0.26 * p.fireballScale * s,
          )
        : new THREE.Vector3(
            (Math.random() - 0.5) * 0.3 * p.fireballScale * s,
            (Math.random() - 0.42) * 0.3 * p.fireballScale * s,
            (0.14 + Math.random() * 0.28) * p.fireballScale * s,
          );
      const maxScale = (isHero ? 1.0 : 0.58 + Math.random() * 0.42) * p.fireballScale * s;
      this.spawnFireballLobe(
        localOffset,
        maxScale * 0.35,
        maxScale,
        p.fireballDuration * (isHero ? 1.0 : 0.78 + Math.random() * 0.35),
        isHero ? 1.0 : 0.85,
      );
    }

    // 4. Radial burst of razor-thin white-hot gunpowder spark streaks
    for (let i = 0; i < p.sparkCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const spread = Math.pow(Math.random(), 0.72) * p.sparkSpreadRad;
      const sinS = Math.sin(spread);
      const dir = new THREE.Vector3()
        .addScaledVector(this._lastMuzzleDir, Math.cos(spread))
        .addScaledVector(this._tmpRight, Math.cos(theta) * sinS)
        .addScaledVector(this._tmpUp, Math.sin(theta) * sinS)
        .normalize();

      const speed = p.sparkSpeedMin + Math.random() * (p.sparkSpeedMax - p.sparkSpeedMin);
      const startPos = this._lastMuzzlePos
        .clone()
        .addScaledVector(this._lastMuzzleDir, (0.14 + Math.random() * 0.22) * p.fireballScale * s);

      this.spawnSparkStreak(
        startPos,
        dir.multiplyScalar(speed * s),
        p.sparkWidth * (0.7 + Math.random() * 0.65) * s,
        p.sparkLength * (0.65 + Math.random() * 0.85) * s,
        p.sparkLifeMin + Math.random() * (p.sparkLifeMax - p.sparkLifeMin),
        8.5,
        6.0,
        0.98,
      );
    }

    // 5. Elongated physical tracer / Mach-7 APFSDS tungsten dart / high-angle ballistic mortar shell
    const isBallistic = Boolean(p.ballistic);
    const shotDir =
      isBallistic
        ? this._lastMuzzleDir.clone()
        : params.targetPos
          ? new THREE.Vector3().subVectors(params.targetPos, params.muzzlePos).normalize()
          : this._lastMuzzleDir.clone();

    const maxSpd = p.electromagnetic ? 200 : 75;
    const piercing = Boolean(p.piercing || (params.pierceCount !== undefined && params.pierceCount > 1));
    const targetDist = params.targetPos ? params.muzzlePos.distanceTo(params.targetPos) : 0;
    let launchVel = shotDir.clone().multiplyScalar(Math.min(Math.max(12, params.projectileSpeed), maxSpd));
    const gravity = isBallistic ? 24.0 : 0;

    if (isBallistic && params.targetPos) {
      const dx = params.targetPos.x - params.muzzlePos.x;
      const dz = params.targetPos.z - params.muzzlePos.z;
      const dy = params.targetPos.y - params.muzzlePos.y;
      const horiz = Math.hypot(dx, dz);
      const horizDirLen = Math.max(0.05, Math.hypot(shotDir.x, shotDir.z));
      const sinTheta = shotDir.y;
      const cosTheta = horizDirLen;
      const denom = 2 * cosTheta * (horiz * sinTheta - dy * cosTheta);
      if (horiz > 0.5 && denom > 0.1) {
        const solvedSpeed = THREE.MathUtils.clamp(Math.sqrt((gravity * horiz * horiz) / denom), 13, 34);
        launchVel
          .set((dx / horiz) * cosTheta, sinTheta, (dz / horiz) * cosTheta)
          .normalize()
          .multiplyScalar(solvedSpeed);
      }
    }

    const ballisticGeo = p.shellStyle === 'artillery' ? this.artilleryShellGeo : this.mortarShellGeo;
    const tracer = new THREE.Mesh(
      isBallistic ? ballisticGeo : this.tracerGeo,
      isBallistic ? this.mortarShellMat : this.tracerMat,
    );
    tracer.position.copy(params.muzzlePos);
    tracer.quaternion.setFromUnitVectors(Z_AXIS, launchVel.clone().normalize());
    if (isBallistic) {
      const shellRadius = p.id === 'mortar_heavy' || p.id === 'artillery_heavy' ? 0.125 : 0.082;
      tracer.scale.setScalar(shellRadius);
    } else {
      tracer.scale.set(p.tracerWidth * s, p.tracerWidth * s, p.tracerLength * s);
    }
    this.scene.add(tracer);
    this.tracers.push({
      mesh: tracer,
      dir: launchVel.clone().normalize(),
      vel: launchVel,
      life: isBallistic ? 2.4 : 0.65,
      targetDist,
      traveled: 0,
      impactPos: params.targetPos ? params.targetPos.clone() : null,
      piercing,
      piercedTarget: false,
      gravity,
    });

    // 6. Shell casing ejection (mortars are caseless self-contained shells -> no brass casing)
    if (
      p.casingScale > 0 &&
      !params.deferCasingEject &&
      params.ejectPos &&
      params.ejectRight &&
      params.ejectUp &&
      params.ejectBack
    ) {
      this.spawnEjectedCasing({
        ejectPos: params.ejectPos,
        ejectRight: params.ejectRight,
        ejectUp: params.ejectUp,
        ejectBack: params.ejectBack,
        casingStyle: 'bullet',
        scaleMul: s,
      });
    }
  }

  /** Spawns a dusty ground shockwave puff at planted artillery spades on firing. */
  public spawnSpadeDustPuff(worldPos: THREE.Vector3, scale = 1.65): void {
    const up = new THREE.Vector3(0, 1, 0);
    const out1 = new THREE.Vector3(0.55, 0.75, -0.35).normalize();
    const out2 = new THREE.Vector3(-0.55, 0.75, -0.35).normalize();
    this.gunsmoke.spawnBreechWisp(worldPos, out1, up, scale, 0.36);
    this.gunsmoke.spawnBreechWisp(worldPos, out2, up, scale * 0.85, 0.32);
  }

  /**
   * Vents residual propellant smoke & embers on caseless breech-loading mortars (`breech_vent`),
   * or ejects spent brass casings on autocannon/rifle turrets.
   */
  public spawnEjectedCasing(params: EjectCasingParams): void {
    const p = this.preset;
    const s = params.scaleMul ?? 1.25;
    if (params.casingStyle === 'breech_vent') {
      this.gunsmoke.spawnBreechWisp(params.ejectPos, params.ejectRight, params.ejectUp, s, 0.28);
      for (let i = 0; i < 4; i++) {
        const sparkVel = new THREE.Vector3()
          .addScaledVector(params.ejectRight, 3.2 + Math.random() * 2.2)
          .addScaledVector(params.ejectUp, (Math.random() - 0.35) * 1.4)
          .addScaledVector(params.ejectBack, (Math.random() - 0.5) * 1.2);
        this.spawnSparkStreak(
          params.ejectPos.clone(),
          sparkVel,
          0.018 * s,
          0.18 * s,
          0.14 + Math.random() * 0.12,
          5.8,
          6.0,
          0.85,
        );
      }
      return;
    }

    const cMat = new THREE.MeshStandardMaterial({
      color: 0xf4c44e,
      roughness: 0.26,
      metalness: 0.88,
      transparent: true,
      opacity: 1,
    });
    const shell = new THREE.Mesh(this.casingGeo, cMat);
    shell.position.copy(params.ejectPos);
    shell.scale.setScalar(p.casingScale);
    shell.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
    const vel = new THREE.Vector3()
      .addScaledVector(params.ejectRight, 2.2 + Math.random() * 0.9)
      .addScaledVector(params.ejectUp, 1.5 + Math.random() * 0.7)
      .addScaledVector(params.ejectBack, 0.4 + Math.random() * 0.5);
    this.casings.push({
      mesh: shell,
      vel,
      angVel: new THREE.Vector3(14 + Math.random() * 10, 9 + Math.random() * 10, 18 + Math.random() * 12),
      life: 1.25,
      bounceY: 0.022,
      mat: cMat,
    });

    this.scene.add(shell);
  }

  private sampleCoherentSmokeFlow(pos: THREE.Vector3, time: number, out: THREE.Vector3): void {
    const px = pos.x * 0.85 + time * 0.65;
    const py = pos.y * 0.85 - time * 0.35;
    const pz = pos.z * 0.85 + time * 0.5;
    const vx = 0.28 + 0.36 * Math.sin(py * 1.9 + pz * 1.4) + 0.16 * Math.cos(pz * 3.1 - px * 1.7);
    const vy = 0.18 * Math.cos(px * 1.8 - pz * 1.5) + 0.09 * Math.sin(px * 3.2 + py * 2.1);
    const vz = 0.16 + 0.34 * Math.cos(px * 1.7 - py * 2.1) + 0.15 * Math.sin(py * 2.9 + px * 1.4);
    out.set(vx, vy, vz);
  }

  private spawnJet(
    localOffset: THREE.Vector3,
    localDir: THREE.Vector3,
    length: number,
    width: number,
    maxLife: number,
  ): void {
    const mat = new THREE.ShaderMaterial({
      vertexShader: MUZZLE_JET_VERT,
      fragmentShader: MUZZLE_JET_FRAG,
      uniforms: {
        uAtlas: { value: this.textures.fireballAtlas },
        uSeed: { value: Math.random() * 10 },
        uAge: { value: 0 },
        uOpacity: { value: 1 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const group = new THREE.Group();
    const p1 = new THREE.Mesh(this.jetPlaneGeo, mat);
    const p2 = new THREE.Mesh(this.jetPlaneGeo, mat);
    p2.rotation.x = Math.PI / 2;
    p1.renderOrder = 12;
    p2.renderOrder = 12;
    group.add(p1, p2);
    group.scale.set(length, width, width);

    this.applyJetPose(group, localOffset, localDir);
    this.scene.add(group);
    this.jets.push({ group, mat, localOffset, localDir, age: 0, maxLife });
  }

  private applyJetPose(group: THREE.Group, localOffset: THREE.Vector3, localDir: THREE.Vector3): void {
    this._tmpVec.copy(localOffset).applyQuaternion(this._shotQuat).add(this._lastMuzzlePos);
    group.position.copy(this._tmpVec);
    this._tmpDir.copy(localDir).applyQuaternion(this._shotQuat).normalize();
    this._jetQuat.setFromUnitVectors(X_AXIS, this._tmpDir);
    group.quaternion.copy(this._jetQuat);
  }

  private spawnFireballLobe(
    localOffset: THREE.Vector3,
    startScale: number,
    endScale: number,
    maxLife: number,
    opacity: number,
  ): void {
    const tileIdx = Math.floor(Math.random() * 4);
    const tx = (tileIdx % 2) * 0.5;
    const ty = Math.floor(tileIdx / 2) * 0.5;
    const mat = new THREE.ShaderMaterial({
      vertexShader: FIREBALL_VERT,
      fragmentShader: FIREBALL_FRAG,
      uniforms: {
        uAtlas: { value: this.textures.fireballAtlas },
        uTileOffset: { value: new THREE.Vector2(tx, ty) },
        uFlipX: { value: Math.random() < 0.5 ? -1 : 1 },
        uAge: { value: 0 },
        uOpacity: { value: opacity },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(this.billboardGeo, mat);
    mesh.renderOrder = 12;
    mesh.scale.setScalar(startScale);
    this._tmpVec.copy(localOffset).applyQuaternion(this._shotQuat).add(this._lastMuzzlePos);
    mesh.position.copy(this._tmpVec);
    this.scene.add(mesh);

    this.fireballs.push({
      mesh,
      mat,
      localOffset,
      roll: Math.random() * Math.PI * 2,
      rollVel: (Math.random() - 0.5) * 4.5,
      startScale,
      endScale,
      age: 0,
      maxLife,
    });
  }

  private spawnSparkStreak(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    width: number,
    baseLength: number,
    maxLife: number,
    drag: number,
    gravity: number,
    baseOpacity: number,
  ): void {
    const mat = new THREE.ShaderMaterial({
      vertexShader: SPARK_VERT,
      fragmentShader: SPARK_FRAG,
      uniforms: {
        uTex: { value: this.textures.sparkStreak },
        uHeat: { value: 1 },
        uOpacity: { value: baseOpacity },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(this.billboardGeo, mat);
    mesh.renderOrder = 12;
    mesh.position.copy(pos);
    mesh.scale.set(width, baseLength, 1);
    this.scene.add(mesh);

    this.sparks.push({
      mesh,
      mat,
      vel,
      drag,
      gravity,
      width,
      baseLength,
      age: 0,
      maxLife,
      baseOpacity,
    });
  }

  private spawnImpactSparks(hitPos: THREE.Vector3): void {
    for (let k = 0; k < 12; k++) {
      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * 11,
        1.8 + Math.random() * 5.2,
        (Math.random() - 0.5) * 11,
      );
      this.spawnSparkStreak(hitPos.clone(), vel, 0.018, 0.34, 0.14 + Math.random() * 0.14, 4.5, 11.0, 0.95);
    }
  }

  /**
   * Spawns directional kinetic armor-piercing exit-spall sparks blasting out the back of a pierced
   * target along `bulletDir`, plus minor entry ricochet sparks (zero neon/sci-fi blast bubbles).
   */
  private spawnPierceSpallSparks(hitPos: THREE.Vector3, bulletDir: THREE.Vector3): void {
    const fwd = this._tmpDir.copy(bulletDir).normalize();
    const upRef = Math.abs(fwd.y) > 0.92 ? X_AXIS : Y_AXIS;
    const right = this._tmpRight.crossVectors(fwd, upRef).normalize();
    const up = this._tmpUp.crossVectors(right, fwd).normalize();

    for (let k = 0; k < 18; k++) {
      const theta = Math.random() * Math.PI * 2;
      const spread = Math.pow(Math.random(), 0.72) * 0.38;
      const sinS = Math.sin(spread);
      const dir = new THREE.Vector3()
        .addScaledVector(fwd, Math.cos(spread))
        .addScaledVector(right, Math.cos(theta) * sinS)
        .addScaledVector(up, Math.sin(theta) * sinS)
        .normalize();
      const spd = 14 + Math.random() * 16;
      this.spawnSparkStreak(
        hitPos.clone(),
        dir.multiplyScalar(spd),
        0.018 + Math.random() * 0.008,
        0.42 + Math.random() * 0.24,
        0.14 + Math.random() * 0.18,
        4.2,
        12.0,
        0.96,
      );
    }

    for (let k = 0; k < 6; k++) {
      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * 10 - fwd.x * (3 + Math.random() * 4),
        1.5 + Math.random() * 4.5,
        (Math.random() - 0.5) * 10 - fwd.z * (3 + Math.random() * 4),
      );
      this.spawnSparkStreak(hitPos.clone(), vel, 0.015, 0.28, 0.10 + Math.random() * 0.12, 4.8, 12.0, 0.9);
    }
  }

  public update(
    dt: number,
    camera: THREE.Camera,
    muzzlePos: THREE.Vector3 | null,
    muzzleDir: THREE.Vector3 | null,
    targetWorldPos: THREE.Vector3 | null,
  ): void {
    if (muzzlePos && muzzleDir) {
      this._lastMuzzlePos.copy(muzzlePos);
      this._lastMuzzleDir.copy(muzzleDir).normalize();
      this._shotQuat.setFromUnitVectors(Z_AXIS, this._lastMuzzleDir);
    }

    // Orient optical halo & billboards even while paused so camera orbit remains seamless
    if (this.haloMesh.visible) {
      this.haloMesh.position.copy(this._lastMuzzlePos).addScaledVector(this._lastMuzzleDir, 0.24);
      this.haloMesh.quaternion.copy(camera.quaternion);
    }
    for (const fb of this.fireballs) {
      fb.mesh.quaternion.copy(camera.quaternion);
      fb.mesh.rotateZ(fb.roll);
    }
    for (const sp of this.sparks) {
      this.orientSparkToCamera(sp, camera);
    }

    if (dt <= 0) {
      this.gunsmoke.update(0, camera, this.elapsedTime, this._lastMuzzlePos, 0, this._sampleFlowBound);
      return;
    }

    this.elapsedTime += dt;

    // Advance optical bloom halo
    if (this.haloAge < 1) {
      this.haloAge = Math.min(1, this.haloAge + dt / Math.max(0.01, this.haloMaxLife));
      const grow = 1 - Math.pow(1 - this.haloAge, 3);
      this.haloMesh.scale.setScalar(THREE.MathUtils.lerp(this.haloStartScale, this.haloEndScale, grow));
      this.haloMat.opacity = 0.85 * Math.pow(1 - this.haloAge, 1.8);
      if (this.haloAge >= 1) this.haloMesh.visible = false;
    } else {
      this.haloMesh.visible = false;
    }

    // Advance muzzle PointLight
    let activeLightNorm = 0;
    if (this.lightTimer > 0) {
      this.lightTimer = Math.max(0, this.lightTimer - dt);
      activeLightNorm = this.lightTimer / Math.max(0.01, this.lightDuration);
      this.flashLight.intensity = this.lightPeakIntensity * activeLightNorm * activeLightNorm;
    } else {
      this.flashLight.intensity = 0;
    }

    // Advance jets attached to active barrel mouth
    for (let i = this.jets.length - 1; i >= 0; i--) {
      const jet = this.jets[i]!;
      jet.age += dt;
      const u = jet.age / jet.maxLife;
      if (u >= 1) {
        this.scene.remove(jet.group);
        jet.mat.dispose();
        this.jets.splice(i, 1);
        continue;
      }
      this.applyJetPose(jet.group, jet.localOffset, jet.localDir);
      jet.mat.uniforms.uAge!.value = u;
      jet.mat.uniforms.uOpacity!.value = Math.max(0, 1 - u * 0.7);
    }

    // Advance fireball cauliflower clouds
    for (let i = this.fireballs.length - 1; i >= 0; i--) {
      const fb = this.fireballs[i]!;
      fb.age += dt;
      const u = fb.age / fb.maxLife;
      if (u >= 1) {
        this.scene.remove(fb.mesh);
        fb.mat.dispose();
        this.fireballs.splice(i, 1);
        continue;
      }
      fb.roll += fb.rollVel * dt;
      const expand = 1 - Math.pow(1 - Math.min(1, u * 1.4), 2.6);
      fb.mesh.scale.setScalar(THREE.MathUtils.lerp(fb.startScale, fb.endScale, expand));
      this._tmpVec.copy(fb.localOffset).applyQuaternion(this._shotQuat).add(this._lastMuzzlePos);
      fb.mesh.position.copy(this._tmpVec);
      fb.mesh.quaternion.copy(camera.quaternion);
      fb.mesh.rotateZ(fb.roll);
      fb.mat.uniforms.uAge!.value = u;
    }

    // Advance active explosive gunsmoke burst puffs (zero continuous hose)
    this.gunsmoke.update(dt, camera, this.elapsedTime, this._lastMuzzlePos, activeLightNorm, this._sampleFlowBound);

    // Advance velocity-stretched gunpowder spark streaks
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const sp = this.sparks[i]!;
      sp.age += dt;
      const u = sp.age / sp.maxLife;
      if (u >= 1) {
        this.scene.remove(sp.mesh);
        sp.mat.dispose();
        this.sparks.splice(i, 1);
        continue;
      }
      const damp = Math.exp(-sp.drag * dt);
      sp.vel.multiplyScalar(damp);
      sp.vel.y -= sp.gravity * dt;
      sp.mesh.position.addScaledVector(sp.vel, dt);

      const spd = sp.vel.length();
      const lenFactor = THREE.MathUtils.clamp(spd / 22, 0.28, 1.35);
      sp.mesh.scale.set(sp.width, sp.baseLength * lenFactor, 1);
      sp.mat.uniforms.uHeat!.value = Math.max(0.15, 1 - u * 0.85);
      sp.mat.uniforms.uOpacity!.value = sp.baseOpacity * (1 - u * u);
      this.orientSparkToCamera(sp, camera);
    }

    // Advance tracers: APFSDS penetrators pierce through targets, ballistic mortar rounds arc under gravity
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i]!;
      if (tr.gravity && tr.gravity > 0) {
        tr.vel.y -= tr.gravity * dt;
        const spdSq = tr.vel.lengthSq();
        if (spdSq > 1e-4) {
          tr.dir.copy(tr.vel).normalize();
          tr.mesh.quaternion.setFromUnitVectors(Z_AXIS, tr.dir);
        }
      }
      const stepLen = tr.vel.length() * dt;
      tr.mesh.position.addScaledVector(tr.vel, dt);
      tr.traveled += stepLen;
      tr.life -= dt;
      const reachedGround = Boolean(tr.gravity && tr.vel.y < 0 && tr.mesh.position.y <= 0.15);
      const reachedDist = !tr.gravity && tr.targetDist > 0 && tr.traveled >= tr.targetDist;
      const nearTarget =
        (!tr.gravity || tr.vel.y < 0) &&
        targetWorldPos !== null &&
        tr.mesh.position.distanceToSquared(targetWorldPos) < 0.95 * 0.95;
      const hitTarget = reachedDist || nearTarget || reachedGround;

      if (tr.piercing) {
        if (!tr.piercedTarget && hitTarget) {
          tr.piercedTarget = true;
          const hitPoint = targetWorldPos ?? tr.impactPos ?? tr.mesh.position;
          this.spawnPierceSpallSparks(hitPoint, tr.dir);
        }
        if (tr.life <= 0) {
          this.scene.remove(tr.mesh);
          this.tracers.splice(i, 1);
        }
      } else if (hitTarget || tr.life <= 0) {
        if (hitTarget) {
          this.spawnImpactSparks(targetWorldPos ?? tr.mesh.position);
        }
        this.scene.remove(tr.mesh);
        this.tracers.splice(i, 1);
      }
    }

    // Advance spinning shell casings
    for (let i = this.casings.length - 1; i >= 0; i--) {
      const c = this.casings[i]!;
      c.vel.y -= 14 * dt;
      c.mesh.position.addScaledVector(c.vel, dt);
      if (c.mesh.position.y < c.bounceY) {
        c.mesh.position.y = c.bounceY;
        c.vel.y = -c.vel.y * 0.36;
        c.vel.x *= 0.68;
        c.vel.z *= 0.68;
        c.angVel.multiplyScalar(0.55);
      }
      c.mesh.rotation.x += c.angVel.x * dt;
      c.mesh.rotation.y += c.angVel.y * dt;
      c.mesh.rotation.z += c.angVel.z * dt;
      c.life -= dt;
      if (c.life < 0.3) {
        c.mat.opacity = Math.max(0, c.life / 0.3);
      }
      if (c.life <= 0) {
        this.scene.remove(c.mesh);
        c.mat.dispose();
        this.casings.splice(i, 1);
      }
    }
  }

  private orientSparkToCamera(sp: ActiveSpark, camera: THREE.Camera): void {
    const up = this._tmpUp.copy(sp.vel);
    if (up.lengthSq() < 1e-6) up.copy(Z_AXIS);
    else up.normalize();

    this._tmpToCam.subVectors(camera.position, sp.mesh.position);
    if (this._tmpToCam.lengthSq() < 1e-6) this._tmpToCam.copy(Y_AXIS);
    else this._tmpToCam.normalize();

    const side = this._tmpRight.crossVectors(up, this._tmpToCam);
    if (side.lengthSq() < 1e-6) side.copy(X_AXIS);
    else side.normalize();

    const fwd = this._tmpDir.crossVectors(side, up).normalize();
    this._tmpBasis.makeBasis(side, up, fwd);
    sp.mesh.quaternion.setFromRotationMatrix(this._tmpBasis);
  }

  public dispose(): void {
    this.scene.remove(this.haloMesh, this.flashLight);

    this.gunsmoke.dispose();

    for (const fb of this.fireballs) {
      this.scene.remove(fb.mesh);
      fb.mat.dispose();
    }
    this.fireballs.length = 0;

    for (const jet of this.jets) {
      this.scene.remove(jet.group);
      jet.mat.dispose();
    }
    this.jets.length = 0;

    for (const sp of this.sparks) {
      this.scene.remove(sp.mesh);
      sp.mat.dispose();
    }
    this.sparks.length = 0;

    for (const tr of this.tracers) {
      this.scene.remove(tr.mesh);
    }
    this.tracers.length = 0;

    for (const c of this.casings) {
      this.scene.remove(c.mesh);
      c.mat.dispose();
    }
    this.casings.length = 0;

    this.billboardGeo.dispose();
    this.jetPlaneGeo.dispose();
    this.tracerGeo.dispose();
    this.casingGeo.dispose();
    this.mortarShellGeo.dispose();
    this.artilleryShellGeo.dispose();
    this.haloMat.dispose();
    this.tracerMat.dispose();
    this.mortarShellMat.dispose();
  }
}

function mergeColoredParts(parts: Array<{ geo: THREE.BufferGeometry; rgb: [number, number, number] }>): THREE.BufferGeometry {
  let totalVerts = 0;
  for (const p of parts) totalVerts += p.geo.getAttribute('position').count;
  const posOut = new Float32Array(totalVerts * 3);
  const normOut = new Float32Array(totalVerts * 3);
  const colOut = new Float32Array(totalVerts * 3);
  let cursor = 0;
  for (const { geo, rgb } of parts) {
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const pos = geo.getAttribute('position');
    const norm = geo.getAttribute('normal');
    for (let i = 0; i < pos.count; i++) {
      const o = (cursor + i) * 3;
      posOut[o] = pos.getX(i);
      posOut[o + 1] = pos.getY(i);
      posOut[o + 2] = pos.getZ(i);
      normOut[o] = norm.getX(i);
      normOut[o + 1] = norm.getY(i);
      normOut[o + 2] = norm.getZ(i);
      colOut[o] = rgb[0];
      colOut[o + 1] = rgb[1];
      colOut[o + 2] = rgb[2];
    }
    cursor += pos.count;
    geo.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posOut, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normOut, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colOut, 3));
  return merged;
}

/** Builds a merged vertex-colored 3D self-contained mortar shell (`radius = 1.0`, nose along `+Z`). */
function buildMortarShellProjectileGeo(): THREE.BufferGeometry {
  const L = 5.8;
  const parts: Array<{ geo: THREE.BufferGeometry; rgb: [number, number, number] }> = [];
  const addPart = (geo: THREE.BufferGeometry, rgb: [number, number, number], orientZ = true) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (orientZ) g.rotateX(Math.PI / 2);
    parts.push({ geo: g, rgb });
  };

  // Olive teardrop warhead + slender tail boom
  const bodyPts = [
    new THREE.Vector2(0.001, -L * 0.48),
    new THREE.Vector2(0.28, -L * 0.48),
    new THREE.Vector2(0.25, -L * 0.16),
    new THREE.Vector2(0.62, -L * 0.09),
    new THREE.Vector2(0.98, 0.0),
    new THREE.Vector2(0.94, L * 0.16),
    new THREE.Vector2(0.78, L * 0.28),
    new THREE.Vector2(0.32, L * 0.43),
    new THREE.Vector2(0.001, L * 0.43),
  ];
  addPart(new THREE.LatheGeometry(bodyPts, 14), [0.30, 0.36, 0.22]);

  // Stepped silver nose fuze
  const fuzePts = [
    new THREE.Vector2(0.32, L * 0.425),
    new THREE.Vector2(0.26, L * 0.475),
    new THREE.Vector2(0.14, L * 0.56),
    new THREE.Vector2(0.001, L * 0.585),
  ];
  addPart(new THREE.LatheGeometry(fuzePts, 12), [0.70, 0.74, 0.78]);

  // NATO yellow HE band
  const bandGeo = new THREE.CylinderGeometry(0.86, 0.90, L * 0.04, 14);
  bandGeo.translate(0, L * 0.24, 0);
  addPart(bandGeo, [0.84, 0.62, 0.06]);

  // Propellant increment rings on tail boom
  for (const frac of [-0.285, -0.245, -0.205, -0.165]) {
    const incGeo = new THREE.CylinderGeometry(0.56, 0.56, L * 0.024, 12);
    incGeo.translate(0, L * frac, 0);
    addPart(incGeo, [0.76, 0.70, 0.52]);
  }

  // 6 silver tail fins
  for (let i = 0; i < 6; i++) {
    const finGeo = new THREE.BoxGeometry(1.84, 0.08, L * 0.16);
    finGeo.rotateZ((i / 6) * Math.PI);
    finGeo.translate(0, 0, -L * 0.40);
    addPart(finGeo, [0.68, 0.72, 0.76], false);
  }

  return mergeColoredParts(parts);
}

/** Builds a merged vertex-colored 155mm spin-stabilized ogive artillery projectile (`radius = 1.0`, nose along `+Z`, no tail fins). */
function buildArtilleryShellProjectileGeo(): THREE.BufferGeometry {
  const L = 5.6;
  const parts: Array<{ geo: THREE.BufferGeometry; rgb: [number, number, number] }> = [];
  const addPart = (geo: THREE.BufferGeometry, rgb: [number, number, number]) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.rotateX(Math.PI / 2);
    parts.push({ geo: g, rgb });
  };

  // Boat-tail base + cylindrical bourrelet + long secant ogive nose
  const bodyPts = [
    new THREE.Vector2(0.001, -L * 0.48),
    new THREE.Vector2(0.84, -L * 0.48),
    new THREE.Vector2(0.95, -L * 0.41),
    new THREE.Vector2(0.98, -L * 0.35),
    new THREE.Vector2(0.98, L * 0.08),
    new THREE.Vector2(0.84, L * 0.22),
    new THREE.Vector2(0.60, L * 0.34),
    new THREE.Vector2(0.32, L * 0.44),
    new THREE.Vector2(0.001, L * 0.44),
  ];
  addPart(new THREE.LatheGeometry(bodyPts, 16), [0.22, 0.30, 0.12]);

  // Bright copper-orange rotating driving band + dark steel obturator collar near base (Image 1 M795 style)
  const drivingBand = new THREE.CylinderGeometry(1.02, 1.02, L * 0.048, 16);
  drivingBand.translate(0, -L * 0.37, 0);
  addPart(drivingBand, [0.68, 0.22, 0.04]);

  const obturatorRing = new THREE.CylinderGeometry(0.94, 0.90, L * 0.022, 14);
  obturatorRing.translate(0, -L * 0.43, 0);
  addPart(obturatorRing, [0.28, 0.30, 0.32]);

  // Subtle dark ogive machining seam
  const seamBand = new THREE.CylinderGeometry(0.988, 0.988, L * 0.012, 16);
  seamBand.translate(0, L * 0.08, 0);
  addPart(seamBand, [0.09, 0.10, 0.11]);

  // Metallic titanium/gunmetal-grey stepped nose fuze cone (Image 1)
  const fuzePts = [
    new THREE.Vector2(0.32, L * 0.44),
    new THREE.Vector2(0.30, L * 0.49),
    new THREE.Vector2(0.18, L * 0.55),
    new THREE.Vector2(0.001, L * 0.57),
  ];
  addPart(new THREE.LatheGeometry(fuzePts, 14), [0.24, 0.26, 0.28]);

  return mergeColoredParts(parts);
}
