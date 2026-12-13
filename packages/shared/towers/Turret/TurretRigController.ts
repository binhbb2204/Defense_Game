import * as THREE from 'three';
import type { TowerCategory } from '../../types/protocol';
import type { M777CrewRole, M777Telemetry, M777TimingMode } from '../Artillery/M777Config';
import {
  M777HowitzerController,
  type M777CollisionAuditResult,
  type M777CorridorCheckResult,
  type M777CoverSweepResult,
  type M777CrewAgent,
  type M777FireGateResult,
  type M777FireShotEvent,
  type M777SoldierPoseInput,
  type M777SupplyReachabilityResult,
} from '../Artillery/M777HowitzerController';

const UP = new THREE.Vector3(0, 1, 0);
const RIGHT_AXIS = new THREE.Vector3(1, 0, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const IDENTITY_QUAT = new THREE.Quaternion();
const FWD_HINT_BIND = new THREE.Vector3(0, 0, 1);
const LAT_HINT_BIND = new THREE.Vector3(1, 0, 0);
const LEG_IK_BONE_NAMES = [
  'mixamorigLeftUpLeg',
  'mixamorigLeftLeg',
  'mixamorigLeftFoot',
  'mixamorigLeftToeBase',
  'mixamorigRightUpLeg',
  'mixamorigRightLeg',
  'mixamorigRightFoot',
  'mixamorigRightToeBase',
] as const;
const LOWER_BODY_BONE_NAMES = new Set([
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

function wrapAngleRad(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function smooth01(t: number): number {
  const x = THREE.MathUtils.clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

function stepDampedSpring(
  val: number,
  vel: number,
  omega: number,
  zeta: number,
  dt: number,
): [number, number] {
  const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
  const h = dt / steps;
  let x = val;
  let v = vel;
  for (let i = 0; i < steps; i++) {
    const accel = -omega * omega * x - 2 * zeta * omega * v;
    v += accel * h;
    x += v * h;
  }
  return [x, v];
}

export interface TurretTelemetry {
  yawDeg: number;
  pitchDeg: number;
  recoilMm: number;
  aligned: boolean;
  spinRpm?: number;
  crewReady?: boolean;
  m777?: M777Telemetry;
}

interface AutoloaderSpec {
  breechBlock: THREE.Object3D;
  breechBasePos: THREE.Vector3;
  openDropY: number;
  rammerRod: THREE.Object3D;
  rammerBasePos: THREE.Vector3;
  rammerPiston: THREE.Object3D | null;
  ramStroke: number;
  loadingShell: THREE.Object3D;
  shellBasePos: THREE.Vector3;
  loadingElevator: THREE.Object3D | null;
  elevatorBasePos: THREE.Vector3;
  liftDropY: number;
  loadStroke: number;
  feedFromX: number;
  cycleTime: number;
  cycleDuration: number;
  ejectedThisCycle: boolean;
}

interface CrewLoaderSpec {
  torso: THREE.Object3D;
  torsoBasePos: THREE.Vector3;
  baseYaw: number;
  upperArmL: THREE.Object3D;
  foreArmL: THREE.Object3D | null;
  upperArmR: THREE.Object3D;
  foreArmR: THREE.Object3D | null;
  upperLen: number;
  foreLen: number;
  earL: THREE.Vector3;
  earR: THREE.Vector3;
  shell: THREE.Object3D;
  cratePickupPos: THREE.Vector3;
  restPos: THREE.Vector3;
  barrelDropDepth: number;
  cycleTime: number;
  cycleDuration: number;
}

interface SkinnedBoneMeta {
  bone: THREE.Bone;
  parentName: string | null;
  bindPos: THREE.Vector3;
  bindQuat: THREE.Quaternion;
  restTrans: THREE.Vector3;
  restQuat: THREE.Quaternion;
}

interface SkinnedSoldierRig {
  root: THREE.Object3D;
  skinnedMesh: THREE.SkinnedMesh;
  role:
    | 'mortar_loader'
    | 'remote_operator'
    | 'artillery_gunner'
    | 'artillery_tray_op'
    | 'artillery_loader'
    | 'artillery_lanyard'
    | 'm777_chief'
    | 'm777_gunner'
    | 'm777_loader'
    | 'm777_charge'
    | 'm777_ammo';
  baseYaw: number;
  basePosX: number;
  basePosZ: number;
  bones: Map<string, SkinnedBoneMeta>;
  orderedNames: string[];
  worldPos: Map<string, THREE.Vector3>;
  worldQuat: Map<string, THREE.Quaternion>;
  bindDirs: {
    armL: THREE.Vector3;
    foreL: THREE.Vector3;
    armR: THREE.Vector3;
    foreR: THREE.Vector3;
    upLegL: THREE.Vector3;
    legL: THREE.Vector3;
    footL: THREE.Vector3;
    upLegR: THREE.Vector3;
    legR: THREE.Vector3;
    footR: THREE.Vector3;
  };
  lengths: {
    thigh: number;
    shin: number;
    upperArm: number;
    foreArm: number;
    handPalm: number;
  };
  invRootMat: THREE.Matrix4;
  shell: THREE.Object3D | null;
  crateSeatPos: THREE.Vector3;
  cratePickupPos: THREE.Vector3;
  crateSeatQuat: THREE.Quaternion;
  restPos: THREE.Vector3;
  barrelDropDepth: number;
  footPegL: THREE.Vector3;
  footPegR: THREE.Vector3;
  sightGripPos: THREE.Vector3;
  chargeSeatPos: THREE.Vector3;
  rammerStandPos: THREE.Vector3;
  seatHeight: number;
  cycleTime: number;
  cycleDuration: number;
  duckHoldRemaining: number;
  idleBlend: number;
  breathPhase: number;
  buttonPressTimer: number;
  baseStandHipsPos: THREE.Vector3;
  baseStandQuats: THREE.Quaternion[];
  standIdxSpine: number;
  standIdxHead: number;
  standIdxArmR: number;
  standIdxForeR: number;
  standIdxShoulderL: number;
  standIdxShoulderR: number;
  mocapStandLoad: { hipsPos: THREE.Vector3; quats: THREE.Quaternion[] } | null;
  mocapKneelIdle: { hipsPos: THREE.Vector3; quats: THREE.Quaternion[] } | null;
  mocapAgonyDuck: { hipsPos: THREE.Vector3; quats: THREE.Quaternion[] } | null;
  upperBodyFlags: boolean[];
  shotStartBlend: number;
  isWorldDecoupled: boolean;
  worldX: number;
  worldZ: number;
  worldYaw: number;
  stridePhase: number;
  walkBlend: number;
  isWalking: boolean;
}

interface FeedGearSpec {
  node: THREE.Object3D;
  axis: 'x' | 'z';
  angle: number;
  spinVel: number;
}

export interface EjectPoseResult {
  ok: boolean;
  casingStyle?: 'bullet' | 'mortar_stub' | 'breech_vent';
  casingRadius?: number;
}

interface BarrelSlot {
  recoilNode: THREE.Object3D;
  basePos: THREE.Vector3;
  muzzleSocket: THREE.Object3D;
  baseMuzzleLocal: THREE.Vector3;
  ejectSocket: THREE.Object3D | null;
  ejectOutSign: 1 | -1;
  recoilOffset: number;
  recoilVel: number;
  maxRecoilStroke: number;
  autoloader: AutoloaderSpec | null;
}

interface SpinNodeSpec {
  node: THREE.Object3D;
  sign: 1 | -1;
}

interface AmmoBeltMeta {
  points: [number, number, number][];
  up: [number, number, number];
  barrelIndex?: number;
  pitchFollowEnd?: boolean;
  flipX?: number;
}

interface AmmoBeltTrack {
  links: THREE.Object3D[];
  basePoints: THREE.Vector3[];
  workPoints: THREE.Vector3[];
  curve: THREE.CatmullRomCurve3;
  upHint: THREE.Vector3;
  barrelIndex: number;
  pitchFollowEnd: boolean;
  flipX: number;
  phase: number;
  targetPhase: number;
  phaseVel: number;
  lastPitchAngle: number;
}

/**
 * Drives articulated turret rigs (`Base_Static`, `Turret_Yaw`, `Turret_Pitch`,
 * single `Barrel_Recoil` or twin `Barrel_Recoil_L/R`, rotary minigun `Barrel_Spin*`,
 * continuous `Radar_Spin`, `Muzzle_Socket*`, `Eject_Socket`) with rate-limited target
 * tracking, autonomous sentry scan, and 2nd-order spring-damper recoil kinematics.
 */
export class TurretRigController {
  private readonly root: THREE.Object3D;
  private readonly baseNode: THREE.Object3D | null;
  private readonly yawNode: THREE.Object3D | null;
  private readonly mortarTampNode: THREE.Object3D | null;
  private readonly pitchNode: THREE.Object3D | null;
  private readonly radarNode: THREE.Object3D | null;
  private readonly ejectSocket: THREE.Object3D | null;

  private readonly barrelSlots: BarrelSlot[] = [];
  private readonly spinNodes: SpinNodeSpec[] = [];
  private readonly feedGears: FeedGearSpec[] = [];
  private readonly pendingEjectSlots: number[] = [];
  private readonly ammoBelts: AmmoBeltTrack[] = [];
  private readonly dischargeMats: THREE.MeshStandardMaterial[] = [];
  private readonly m777: M777HowitzerController | null = null;
  private readonly crewLoader: CrewLoaderSpec | null = null;
  private skinnedSoldier: SkinnedSoldierRig | null = null;
  private readonly skinnedSoldiers: SkinnedSoldierRig[] = [];
  private readonly traverseWheelNode: THREE.Object3D | null = null;
  private readonly traversePinionNode: THREE.Object3D | null = null;
  private readonly elevationWheelNode: THREE.Object3D | null = null;
  private readonly breechDoorNode: THREE.Object3D | null = null;
  private readonly breechHandleSocket: THREE.Object3D | null = null;
  private readonly breechLanyardLug: THREE.Object3D | null = null;
  private readonly trayArmNode: THREE.Object3D | null = null;
  private readonly trayShellSocket: THREE.Object3D | null = null;
  private readonly trayLeverNode: THREE.Object3D | null = null;
  private readonly trayLeverSocket: THREE.Object3D | null = null;
  private readonly rammerPoleNode: THREE.Object3D | null = null;
  private readonly propChargeNode: THREE.Object3D | null = null;
  private readonly lanyardCordNode: THREE.Object3D | null = null;
  private readonly lanyardHandleNode: THREE.Object3D | null = null;
  private readonly defaultPitchRad: number = -Math.PI * 0.28;
  private readonly traverseWheelGearRatio: number = 8.0;
  private readonly traversePinionRatio: number = -5.0;
  private readonly elevationWheelGearRatio: number = 10.0;
  private readonly crankRadius: number = 0.115;
  private readonly crankOffsetX: number = 0.044;
  private readonly breechOpenAngleY: number = -1.75;
  private readonly breechOpenAngleX: number = -1.78;
  private readonly trayStowAngleZ: number = 1.55;
  private readonly trayOpenAngleZ: number = 0.0;
  private readonly leverStowAngleX: number = 0.25;
  private readonly leverEngagedAngleX: number = -0.55;
  private readonly isMortar: boolean;
  private readonly isSplitTraverse: boolean = false;
  private readonly maxFineYawRad: number = THREE.MathUtils.degToRad(22.5);
  private readonly trayStowQuat = new THREE.Quaternion();
  private readonly trayOpenQuat = new THREE.Quaternion();

  private traverseWheelAngle = 0;
  private elevationWheelAngle = 0;
  private baseCarriageYaw = 0;
  private fineYaw = 0;
  private artilleryCycleTime = -1;
  private artilleryCycleDuration = 2.60;
  private artilleryHoldRemaining = 0;
  private artilleryVentedThisCycle = false;
  private artilleryShotStartBlend = 1;
  private readonly _m777LugYaw = new THREE.Vector3();
  private readonly _m777HandleYaw = new THREE.Vector3();
  private readonly _m777BreechYaw = new THREE.Vector3();
  private readonly _m777TrayYaw = new THREE.Vector3();
  private readonly _m777ChamberYaw = new THREE.Vector3();
  private readonly _m777HandleSockYaw = new THREE.Vector3();
  private readonly _m777TraySockYaw = new THREE.Vector3();
  private readonly _m777LeverSockYaw = new THREE.Vector3();
  private readonly _m777TrayQuatYaw = new THREE.Quaternion();
  private readonly _m777CordDir = new THREE.Vector3();
  private readonly _m777InvYaw = new THREE.Matrix4();
  private readonly _m777YawWorldInvQ = new THREE.Quaternion();
  private readonly _m777RotX90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  private readonly _gunRotHandL = new THREE.Vector3();
  private readonly _gunRotHandR = new THREE.Vector3();
  private readonly _gunRotFootL = new THREE.Vector3();
  private readonly _gunRotFootR = new THREE.Vector3();
  private readonly _walkHandL = new THREE.Vector3();
  private readonly _walkHandR = new THREE.Vector3();
  private readonly _walkFootL = new THREE.Vector3();
  private readonly _walkFootR = new THREE.Vector3();
  private readonly _baseLocalSeat = new THREE.Vector3();
  private readonly _baseLocalCharge = new THREE.Vector3();
  private readonly _baseLocalStand = new THREE.Vector3();

  private readonly baseStaticPos = new THREE.Vector3();
  private readonly baseYawPos = new THREE.Vector3();
  private readonly baseMortarTampPos = new THREE.Vector3();
  private readonly basePitchPos = new THREE.Vector3();

  private currentYaw = 0;
  private currentPitch = 0;
  private scanTime = 0;
  private activeShotIdx = 0;
  private lastFiredIdx = 0;

  // Rotary minigun angular kinematics & electromagnetic railgun thermal discharge flash
  private barrelSpinAngle = 0;
  private barrelSpinVel = 0;
  private dischargeFlash = 0;

  // 2nd-order pitch & chassis spring states
  private pitchShock = 0;
  private pitchShockVel = 0;
  private chassisRoll = 0;
  private chassisRollVel = 0;
  private chassisDip = 0;
  private chassisDipVel = 0;
  private rollSign = 1;

  // Rig visualization gizmos
  private rigMarkers: THREE.Object3D[] = [];
  private readonly overlayDisposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[] } = {
    geometries: [],
    materials: [],
  };
  private rigVisible = false;

  private readonly _tmpQuat = new THREE.Quaternion();
  private readonly _pitchWorld = new THREE.Vector3();
  private readonly _crewRight = new THREE.Vector3();
  private readonly _crewFwd = new THREE.Vector3();
  private readonly _crewUp = new THREE.Vector3();
  private readonly _crewMuzzle = new THREE.Vector3();
  private readonly _crewBore = new THREE.Vector3();
  private readonly _crewAlign = new THREE.Vector3();
  private readonly _crewSeated = new THREE.Vector3();
  private readonly _crewShellPos = new THREE.Vector3();
  private readonly _crewTarget = new THREE.Vector3();
  private readonly _crewElbow = new THREE.Vector3();
  private readonly _crewPole = new THREE.Vector3();
  private readonly _crewHandLocal = new THREE.Vector3();
  private readonly _crewQuatA = new THREE.Quaternion();
  private readonly _crewQuatB = new THREE.Quaternion();
  private readonly _crewTorsoQuat = new THREE.Quaternion();
  private readonly _skU0 = new THREE.Vector3();
  private readonly _skR0 = new THREE.Vector3();
  private readonly _skF0 = new THREE.Vector3();
  private readonly _skU1 = new THREE.Vector3();
  private readonly _skR1 = new THREE.Vector3();
  private readonly _skF1 = new THREE.Vector3();
  private readonly _skMat0 = new THREE.Matrix4();
  private readonly _skMat1 = new THREE.Matrix4();
  private readonly _skQuatA = new THREE.Quaternion();
  private readonly _skQuatB = new THREE.Quaternion();
  private readonly _skEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly _skVecA = new THREE.Vector3();
  private readonly _skVecB = new THREE.Vector3();
  private readonly _skVecC = new THREE.Vector3();
  private readonly _skVecD = new THREE.Vector3();
  private readonly _skHandL = new THREE.Vector3();
  private readonly _skHandR = new THREE.Vector3();
  private readonly _skTargetHandL = new THREE.Vector3();
  private readonly _skTargetHandR = new THREE.Vector3();
  private readonly _skScratchQuat = new THREE.Quaternion();
  private readonly _skScratchQuat2 = new THREE.Quaternion();
  private readonly _skFootL = new THREE.Vector3();
  private readonly _skFootR = new THREE.Vector3();
  private readonly _skMid = new THREE.Vector3();
  private readonly _skPole = new THREE.Vector3();
  private readonly _skPoleOrtho = new THREE.Vector3();
  private readonly _skBendAxis = new THREE.Vector3();
  private readonly _skHintArm = new THREE.Vector3();
  private readonly _skLegFootL = new THREE.Vector3();
  private readonly _skLegFootR = new THREE.Vector3();
  private readonly _skLegFootTgt = new THREE.Vector3();
  private readonly _skLegKnee = new THREE.Vector3();
  private readonly _skLegPole = new THREE.Vector3();
  private readonly _skLegPoleOrtho = new THREE.Vector3();
  private readonly _skLegBendAxis = new THREE.Vector3();
  private readonly _skLegHintThigh = new THREE.Vector3();
  private readonly _skLegHintShin = new THREE.Vector3();
  private readonly _skLegFootDir = new THREE.Vector3();
  private readonly _skLegFootLat = new THREE.Vector3();
  private readonly _skLegPrevQuats = Array.from({ length: LEG_IK_BONE_NAMES.length }, () => new THREE.Quaternion());
  private readonly _skHintFore = new THREE.Vector3();
  private readonly _skHint = new THREE.Vector3();
  private readonly _skShellAxis = new THREE.Vector3();
  private readonly _skSidePerp = new THREE.Vector3();
  private readonly _skHandHint = new THREE.Vector3();
  private readonly _skSpineTwistQuat = new THREE.Quaternion();
  private readonly _beltPos = new THREE.Vector3();
  private readonly _beltTan = new THREE.Vector3();
  private readonly _beltTanAxis = new THREE.Vector3();
  private readonly _beltSide = new THREE.Vector3();
  private readonly _beltNorm = new THREE.Vector3();
  private readonly _beltMat = new THREE.Matrix4();

  constructor(root: THREE.Object3D) {
    this.root = root;
    this.baseNode = root.getObjectByName('Base_Static') ?? null;
    this.yawNode = root.getObjectByName('Turret_Yaw') ?? null;
    this.mortarTampNode = root.getObjectByName('Mortar_Tamp_Group') ?? null;
    this.pitchNode = root.getObjectByName('Turret_Pitch') ?? null;
    this.radarNode = root.getObjectByName('Radar_Spin') ?? null;
    this.ejectSocket = root.getObjectByName('Eject_Socket') ?? null;

    if (this.baseNode) {
      this.baseStaticPos.copy(this.baseNode.position);
    }
    if (this.yawNode) {
      this.yawNode.rotation.order = 'YXZ';
      this.baseYawPos.copy(this.yawNode.position);
    }
    if (this.mortarTampNode) {
      this.baseMortarTampPos.copy(this.mortarTampNode.position);
    }
    if (this.pitchNode) {
      this.pitchNode.rotation.order = 'XYZ';
      this.basePitchPos.copy(this.pitchNode.position);
      this.currentPitch = this.pitchNode.rotation.x;
      if (typeof this.pitchNode.userData?.defaultPitchRad === 'number') {
        this.defaultPitchRad = this.pitchNode.userData.defaultPitchRad;
      }
    }

    this.traverseWheelNode = root.getObjectByName('Traverse_Wheel') ?? null;
    this.traversePinionNode = root.getObjectByName('Traverse_Pinion') ?? null;
    this.elevationWheelNode = root.getObjectByName('Elevation_Wheel') ?? null;
    this.breechDoorNode = root.getObjectByName('Breech_Door') ?? null;
    this.breechHandleSocket = root.getObjectByName('Breech_Handle_Socket') ?? null;
    this.breechLanyardLug = root.getObjectByName('Breech_Lanyard_Lug') ?? null;
    this.trayArmNode = root.getObjectByName('Tray_Arm') ?? null;
    this.trayShellSocket = root.getObjectByName('Tray_Shell_Socket') ?? null;
    this.trayLeverNode = root.getObjectByName('Tray_Lever') ?? null;
    this.trayLeverSocket = root.getObjectByName('Tray_Lever_Socket') ?? null;
    this.rammerPoleNode = root.getObjectByName('Rammer_Pole') ?? null;
    this.propChargeNode = root.getObjectByName('Propellant_Charge') ?? null;
    this.lanyardCordNode = root.getObjectByName('Lanyard_Cord') ?? null;
    this.lanyardHandleNode = root.getObjectByName('Lanyard_Handle') ?? null;
    if (typeof this.traverseWheelNode?.userData?.gearRatio === 'number') {
      this.traverseWheelGearRatio = this.traverseWheelNode.userData.gearRatio;
    }
    if (typeof this.traverseWheelNode?.userData?.crankRadius === 'number') {
      this.crankRadius = this.traverseWheelNode.userData.crankRadius;
    }
    if (typeof this.traverseWheelNode?.userData?.crankOffsetX === 'number') {
      this.crankOffsetX = this.traverseWheelNode.userData.crankOffsetX;
    }
    if (typeof this.traversePinionNode?.userData?.gearRatio === 'number') {
      this.traversePinionRatio = this.traversePinionNode.userData.gearRatio;
    }
    if (typeof this.elevationWheelNode?.userData?.gearRatio === 'number') {
      this.elevationWheelGearRatio = this.elevationWheelNode.userData.gearRatio;
    }
    if (typeof this.breechDoorNode?.userData?.openAngleY === 'number') {
      this.breechOpenAngleY = this.breechDoorNode.userData.openAngleY;
    }
    if (typeof this.breechDoorNode?.userData?.openAngleX === 'number') {
      this.breechOpenAngleX = this.breechDoorNode.userData.openAngleX;
    }
    if (typeof this.trayArmNode?.userData?.stowedAngleZ === 'number') {
      this.trayStowAngleZ = this.trayArmNode.userData.stowedAngleZ;
    }
    if (typeof this.trayArmNode?.userData?.openAngleZ === 'number') {
      this.trayOpenAngleZ = this.trayArmNode.userData.openAngleZ;
    }
    if (typeof this.trayLeverNode?.userData?.stowedAngleX === 'number') {
      this.leverStowAngleX = this.trayLeverNode.userData.stowedAngleX;
    }
    if (typeof this.trayLeverNode?.userData?.engagedAngleX === 'number') {
      this.leverEngagedAngleX = this.trayLeverNode.userData.engagedAngleX;
    }
    const sq = this.trayArmNode?.userData?.stowedQuat;
    if (Array.isArray(sq) && sq.length >= 4) {
      this.trayStowQuat.set(Number(sq[0]), Number(sq[1]), Number(sq[2]), Number(sq[3])).normalize();
    } else {
      this.trayStowQuat.setFromAxisAngle(Z_AXIS, this.trayStowAngleZ);
    }
    const oq = this.trayArmNode?.userData?.openQuat;
    if (Array.isArray(oq) && oq.length >= 4) {
      this.trayOpenQuat.set(Number(oq[0]), Number(oq[1]), Number(oq[2]), Number(oq[3])).normalize();
    } else {
      this.trayOpenQuat.setFromAxisAngle(Z_AXIS, this.trayOpenAngleZ);
    }
    if (typeof this.yawNode?.userData?.maxFineYawRad === 'number') {
      this.maxFineYawRad = this.yawNode.userData.maxFineYawRad;
    }
    this.isSplitTraverse = Boolean(
      this.trayArmNode && this.baseNode && this.yawNode && this.yawNode.parent === this.baseNode,
    );

    const buildAutoloader = (suffix: '' | '_L' | '_R'): AutoloaderSpec | null => {
      const breechBlock = root.getObjectByName(`Breech_Block${suffix}`);
      const rammerRod = root.getObjectByName(`Rammer_Rod${suffix}`);
      const loadingShell = root.getObjectByName(`Loading_Shell${suffix}`);
      if (!breechBlock || !rammerRod || !loadingShell) return null;
      const rammerPiston = root.getObjectByName(`Rammer_Piston${suffix}`) ?? null;
      const loadingElevator = root.getObjectByName(`Loading_Elevator${suffix}`) ?? null;
      const elevatorBasePos = loadingElevator ? loadingElevator.position.clone() : loadingShell.position.clone();
      const shellBasePos = loadingShell.position.clone();
      const liftDropY =
        typeof loadingElevator?.userData?.liftDropY === 'number'
          ? loadingElevator.userData.liftDropY
          : typeof loadingShell.userData?.liftDropY === 'number'
            ? loadingShell.userData.liftDropY
            : 0;
      if (loadingElevator && liftDropY !== 0) {
        loadingElevator.position.y = elevatorBasePos.y + liftDropY;
        loadingShell.position.y = shellBasePos.y + liftDropY;
        loadingShell.visible = true;
      }
      return {
        breechBlock,
        breechBasePos: breechBlock.position.clone(),
        openDropY: typeof breechBlock.userData?.openDropY === 'number' ? breechBlock.userData.openDropY : -0.18,
        rammerRod,
        rammerBasePos: rammerRod.position.clone(),
        rammerPiston,
        ramStroke: typeof rammerRod.userData?.ramStroke === 'number' ? rammerRod.userData.ramStroke : 0.48,
        loadingShell,
        shellBasePos,
        loadingElevator,
        elevatorBasePos,
        liftDropY,
        loadStroke: typeof loadingShell.userData?.loadStroke === 'number' ? loadingShell.userData.loadStroke : 0.48,
        feedFromX: typeof loadingShell.userData?.feedFromX === 'number' ? loadingShell.userData.feedFromX : 0.45,
        cycleTime: -1,
        cycleDuration: 2.0,
        ejectedThisCycle: false,
      };
    };

    const readMaxRecoil = (recoilNode: THREE.Object3D): number =>
      typeof recoilNode.userData?.mortarRecoilStroke === 'number' ? recoilNode.userData.mortarRecoilStroke : 0.22;

    // Collect either twin alternating barrels (`_L`/`_R`) or single barrel (`Barrel_Recoil`)
    const recoilL = root.getObjectByName('Barrel_Recoil_L');
    const recoilR = root.getObjectByName('Barrel_Recoil_R');
    const muzzleL = root.getObjectByName('Muzzle_Socket_L');
    const muzzleR = root.getObjectByName('Muzzle_Socket_R');
    const ejectL = root.getObjectByName('Eject_Socket_L');
    const ejectR = root.getObjectByName('Eject_Socket_R');

    if (recoilL && muzzleL && recoilR && muzzleR) {
      this.barrelSlots.push(
        {
          recoilNode: recoilL,
          basePos: recoilL.position.clone(),
          muzzleSocket: muzzleL,
          baseMuzzleLocal: muzzleL.position.clone(),
          ejectSocket: ejectL ?? this.ejectSocket,
          ejectOutSign: ejectL ? 1 : -1,
          recoilOffset: 0,
          recoilVel: 0,
          maxRecoilStroke: readMaxRecoil(recoilL),
          autoloader: buildAutoloader('_L'),
        },
        {
          recoilNode: recoilR,
          basePos: recoilR.position.clone(),
          muzzleSocket: muzzleR,
          baseMuzzleLocal: muzzleR.position.clone(),
          ejectSocket: ejectR ?? this.ejectSocket,
          ejectOutSign: -1,
          recoilOffset: 0,
          recoilVel: 0,
          maxRecoilStroke: readMaxRecoil(recoilR),
          autoloader: buildAutoloader('_R'),
        },
      );
    } else {
      const barrel = root.getObjectByName('Barrel_Recoil');
      const muzzle = root.getObjectByName('Muzzle_Socket');
      if (barrel && muzzle) {
        const singleEject = this.ejectSocket ?? ejectR ?? ejectL ?? null;
        this.barrelSlots.push({
          recoilNode: barrel,
          basePos: barrel.position.clone(),
          muzzleSocket: muzzle,
          baseMuzzleLocal: muzzle.position.clone(),
          ejectSocket: singleEject,
          ejectOutSign: !this.ejectSocket && !ejectR && ejectL ? 1 : -1,
          recoilOffset: 0,
          recoilVel: 0,
          maxRecoilStroke: readMaxRecoil(barrel),
          autoloader: buildAutoloader(''),
        });
      }
    }

    // Collect optional ammo conveyor feed sprockets (`Feed_Gear*`)
    for (const gearName of ['Feed_Gear', 'Feed_Gear_L', 'Feed_Gear_R']) {
      const gearNode = root.getObjectByName(gearName);
      if (gearNode) {
        this.feedGears.push({
          node: gearNode,
          axis: gearNode.userData?.spinAxis === 'z' ? 'z' : 'x',
          angle: 0,
          spinVel: 0,
        });
      }
    }

    const soldierRoots: THREE.Object3D[] = [];
    root.traverse((o) => {
      if (o.name.startsWith('Soldier_Rig') && !o.name.endsWith('_Mesh')) {
        soldierRoots.push(o);
      }
    });

    interface RawMocapPoseJson {
      hipsPos?: number[];
      quats?: number[][];
    }
    interface ParsedMocapSet {
      stand: { hipsPos: THREE.Vector3; quats: THREE.Quaternion[] } | null;
      kneel: { hipsPos: THREE.Vector3; quats: THREE.Quaternion[] } | null;
      agony: { hipsPos: THREE.Vector3; quats: THREE.Quaternion[] } | null;
    }
    let sharedMocap: ParsedMocapSet | null = null;
    const crewShellNode = root.getObjectByName('Crew_Shell') ?? null;

    for (const soldierRoot of soldierRoots) {
      let skMesh: THREE.SkinnedMesh | null = null;
      soldierRoot.traverse((o) => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh) {
          (o as THREE.SkinnedMesh).frustumCulled = false;
          if (!skMesh) skMesh = o as THREE.SkinnedMesh;
        }
      });
      if (!skMesh || !(skMesh as THREE.SkinnedMesh).skeleton) continue;
      const skinnedMesh = skMesh as THREE.SkinnedMesh;
      const sk = skinnedMesh.skeleton;
      const boneSet = new Set(sk.bones);
      const bonesMap = new Map<string, SkinnedBoneMeta>();
      const worldPos = new Map<string, THREE.Vector3>();
      const worldQuat = new Map<string, THREE.Quaternion>();
      const bindMats = new Map<string, THREE.Matrix4>();

      const normBoneName = (raw: string): string => raw.replace(/_\d+$/, '');
      for (let i = 0; i < sk.bones.length; i++) {
        const bone = sk.bones[i]!;
        const mBind = sk.boneInverses[i]!.clone().invert();
        bindMats.set(normBoneName(bone.name), mBind);
      }

      const orderedNames: string[] = [];
      for (let i = 0; i < sk.bones.length; i++) {
        const bone = sk.bones[i]!;
        const bName = normBoneName(bone.name);
        const pName = bone.parent && boneSet.has(bone.parent as THREE.Bone) ? normBoneName(bone.parent.name) : null;
        const mBind = bindMats.get(bName)!;
        const bp = new THREE.Vector3();
        const bq = new THREE.Quaternion();
        const bs = new THREE.Vector3();
        mBind.decompose(bp, bq, bs);

        const mLocal = pName ? bindMats.get(pName)!.clone().invert().multiply(mBind) : mBind.clone();
        const rp = new THREE.Vector3();
        const rq = new THREE.Quaternion();
        const rs = new THREE.Vector3();
        mLocal.decompose(rp, rq, rs);

        bonesMap.set(bName, {
          bone,
          parentName: pName,
          bindPos: bp,
          bindQuat: bq.normalize(),
          restTrans: rp,
          restQuat: rq.normalize(),
        });
        worldPos.set(bName, bp.clone());
        worldQuat.set(bName, bq.clone());
        orderedNames.push(bName);
      }

      const depthOf = (name: string): number => {
        let d = 0;
        let cur = bonesMap.get(name)?.parentName ?? null;
        while (cur) {
          d++;
          cur = bonesMap.get(cur)?.parentName ?? null;
        }
        return d;
      };
      orderedNames.sort((a, b) => depthOf(a) - depthOf(b));

      const getBind = (n: string) => bonesMap.get(n)?.bindPos ?? new THREE.Vector3();
      const dirBetween = (a: string, b: string) => getBind(b).clone().sub(getBind(a)).normalize();
      const rawRole = soldierRoot.userData?.role;
      const role: SkinnedSoldierRig['role'] =
        rawRole === 'mortar_loader' ||
        rawRole === 'artillery_gunner' ||
        rawRole === 'artillery_tray_op' ||
        rawRole === 'artillery_loader' ||
        rawRole === 'artillery_lanyard' ||
        rawRole === 'm777_chief' ||
        rawRole === 'm777_gunner' ||
        rawRole === 'm777_loader' ||
        rawRole === 'm777_charge' ||
        rawRole === 'm777_ammo'
          ? rawRole
          : 'remote_operator';
      const cp = Array.isArray(soldierRoot.userData?.cratePickupPos)
        ? soldierRoot.userData.cratePickupPos
        : [0.36, 0.43, -0.44];
      const cs = Array.isArray(soldierRoot.userData?.crateSeatPos)
        ? soldierRoot.userData.crateSeatPos
        : [Number(cp[0]), Number(cp[1]) - 0.10, Number(cp[2])];
      const cq = Array.isArray(soldierRoot.userData?.crateSeatQuat) && soldierRoot.userData.crateSeatQuat.length >= 4
        ? soldierRoot.userData.crateSeatQuat
        : [0, 0, 0, 1];
      const rp = Array.isArray(soldierRoot.userData?.restPos)
        ? soldierRoot.userData.restPos
        : [0.22, 0.70, 0.24];
      const fpl = Array.isArray(soldierRoot.userData?.footPegL) ? soldierRoot.userData.footPegL : [0.68, 0.18, 0.18];
      const fpr = Array.isArray(soldierRoot.userData?.footPegR) ? soldierRoot.userData.footPegR : [0.68, 0.18, -0.08];
      const sgp = Array.isArray(soldierRoot.userData?.sightGripPos) ? soldierRoot.userData.sightGripPos : [0.46, 0.98, 0.18];
      const csp = Array.isArray(soldierRoot.userData?.chargeSeatPos) ? soldierRoot.userData.chargeSeatPos : [0.44, 0.56, -0.68];
      const rsp = Array.isArray(soldierRoot.userData?.rammerStandPos) ? soldierRoot.userData.rammerStandPos : [0.36, 0.48, -0.80];
      const hipsBone = bonesMap.get('mixamorigHips')?.bone;

      const rawMocap = soldierRoot.userData?.mocapPoses as
        | {
            boneNames?: string[];
            standLoad?: RawMocapPoseJson;
            kneelIdle?: RawMocapPoseJson;
            kneelAgonyDuck?: RawMocapPoseJson;
          }
        | undefined;
      const parseMocapPose = (
        spec: RawMocapPoseJson | undefined,
        boneNames: string[] | undefined,
      ): { hipsPos: THREE.Vector3; quats: THREE.Quaternion[] } | null => {
        if (!spec || !Array.isArray(spec.hipsPos) || !Array.isArray(spec.quats) || !Array.isArray(boneNames)) {
          return null;
        }
        const idxByName = new Map<string, number>();
        for (let i = 0; i < boneNames.length; i++) idxByName.set(normBoneName(boneNames[i]!), i);
        const quats = sk.bones.map((b, i) => {
          const mi = idxByName.get(normBoneName(b.name)) ?? i;
          const q = spec.quats![mi] ?? [0, 0, 0, 1];
          return new THREE.Quaternion(Number(q[0]), Number(q[1]), Number(q[2]), Number(q[3])).normalize();
        });
        return {
          hipsPos: new THREE.Vector3(Number(spec.hipsPos[0]), Number(spec.hipsPos[1]), Number(spec.hipsPos[2])),
          quats,
        };
      };
      if (!sharedMocap && rawMocap) {
        sharedMocap = {
          stand: parseMocapPose(rawMocap.standLoad, rawMocap.boneNames),
          kneel: parseMocapPose(rawMocap.kneelIdle, rawMocap.boneNames),
          agony: parseMocapPose(rawMocap.kneelAgonyDuck, rawMocap.boneNames),
        };
      }
      const mocapStandLoad = rawMocap ? parseMocapPose(rawMocap.standLoad, rawMocap.boneNames) : sharedMocap?.stand ?? null;
      const mocapKneelIdle = rawMocap ? parseMocapPose(rawMocap.kneelIdle, rawMocap.boneNames) : sharedMocap?.kneel ?? null;
      const mocapAgonyDuck = rawMocap ? parseMocapPose(rawMocap.kneelAgonyDuck, rawMocap.boneNames) : sharedMocap?.agony ?? null;
      const upperBodyFlags = sk.bones.map((b) => !LOWER_BODY_BONE_NAMES.has(normBoneName(b.name)));

      const rigObj: SkinnedSoldierRig = {
        root: soldierRoot,
        skinnedMesh,
        role,
        baseYaw: typeof soldierRoot.userData?.baseYaw === 'number' ? soldierRoot.userData.baseYaw : soldierRoot.rotation.y,
        basePosX: soldierRoot.position.x,
        basePosZ: soldierRoot.position.z,
        bones: bonesMap,
        orderedNames,
        worldPos,
        worldQuat,
        bindDirs: {
          armL: dirBetween('mixamorigLeftArm', 'mixamorigLeftForeArm'),
          foreL: dirBetween('mixamorigLeftForeArm', 'mixamorigLeftHand'),
          armR: dirBetween('mixamorigRightArm', 'mixamorigRightForeArm'),
          foreR: dirBetween('mixamorigRightForeArm', 'mixamorigRightHand'),
          upLegL: dirBetween('mixamorigLeftUpLeg', 'mixamorigLeftLeg'),
          legL: dirBetween('mixamorigLeftLeg', 'mixamorigLeftFoot'),
          footL: dirBetween('mixamorigLeftFoot', 'mixamorigLeftToeBase'),
          upLegR: dirBetween('mixamorigRightUpLeg', 'mixamorigRightLeg'),
          legR: dirBetween('mixamorigRightLeg', 'mixamorigRightFoot'),
          footR: dirBetween('mixamorigRightFoot', 'mixamorigRightToeBase'),
        },
        lengths: {
          thigh: getBind('mixamorigLeftUpLeg').distanceTo(getBind('mixamorigLeftLeg')),
          shin: getBind('mixamorigLeftLeg').distanceTo(getBind('mixamorigLeftFoot')),
          upperArm: getBind('mixamorigLeftArm').distanceTo(getBind('mixamorigLeftForeArm')),
          foreArm: getBind('mixamorigLeftForeArm').distanceTo(getBind('mixamorigLeftHand')),
          handPalm: 0.045,
        },
        invRootMat: new THREE.Matrix4()
          .compose(soldierRoot.position, soldierRoot.quaternion, new THREE.Vector3(1, 1, 1))
          .invert(),
        shell: crewShellNode,
        crateSeatPos: new THREE.Vector3(Number(cs[0]), Number(cs[1]), Number(cs[2])),
        cratePickupPos: new THREE.Vector3(Number(cp[0]), Number(cp[1]), Number(cp[2])),
        crateSeatQuat: new THREE.Quaternion(Number(cq[0]), Number(cq[1]), Number(cq[2]), Number(cq[3])).normalize(),
        restPos: new THREE.Vector3(Number(rp[0]), Number(rp[1]), Number(rp[2])),
        barrelDropDepth: typeof soldierRoot.userData?.barrelDropDepth === 'number' ? soldierRoot.userData.barrelDropDepth : 0.32,
        footPegL: new THREE.Vector3(Number(fpl[0]), Number(fpl[1]), Number(fpl[2])),
        footPegR: new THREE.Vector3(Number(fpr[0]), Number(fpr[1]), Number(fpr[2])),
        sightGripPos: new THREE.Vector3(Number(sgp[0]), Number(sgp[1]), Number(sgp[2])),
        chargeSeatPos: new THREE.Vector3(Number(csp[0]), Number(csp[1]), Number(csp[2])),
        rammerStandPos: new THREE.Vector3(Number(rsp[0]), Number(rsp[1]), Number(rsp[2])),
        seatHeight: typeof soldierRoot.userData?.seatHeight === 'number' ? soldierRoot.userData.seatHeight : 0.44,
        cycleTime: -1,
        cycleDuration: 2.75,
        duckHoldRemaining: 0,
        idleBlend: 1,
        breathPhase: 0,
        buttonPressTimer: 0,
        baseStandHipsPos: hipsBone ? hipsBone.position.clone() : new THREE.Vector3(0, 0.835, 0.015),
        baseStandQuats: sk.bones.map((b) => b.quaternion.clone()),
        standIdxSpine: sk.bones.findIndex((b) => normBoneName(b.name) === 'mixamorigSpine1'),
        standIdxHead: sk.bones.findIndex((b) => normBoneName(b.name) === 'mixamorigHead'),
        standIdxArmR: sk.bones.findIndex((b) => normBoneName(b.name) === 'mixamorigRightArm'),
        standIdxForeR: sk.bones.findIndex((b) => normBoneName(b.name) === 'mixamorigRightForeArm'),
        standIdxShoulderL: sk.bones.findIndex((b) => normBoneName(b.name) === 'mixamorigLeftShoulder'),
        standIdxShoulderR: sk.bones.findIndex((b) => normBoneName(b.name) === 'mixamorigRightShoulder'),
        mocapStandLoad,
        mocapKneelIdle,
        mocapAgonyDuck,
        upperBodyFlags,
        shotStartBlend: 1,
        isWorldDecoupled:
          (soldierRoot.parent === (root.getObjectByName('Tower_Root') ?? root) || soldierRoot.parent === root) &&
          soldierRoot.parent !== this.yawNode &&
          soldierRoot.parent !== this.baseNode &&
          role.startsWith('artillery_'),
        worldX: soldierRoot.position.x,
        worldZ: soldierRoot.position.z,
        worldYaw: typeof soldierRoot.userData?.baseYaw === 'number' ? soldierRoot.userData.baseYaw : soldierRoot.rotation.y,
        stridePhase: 0,
        walkBlend: 0,
        isWalking: false,
      };
      this.skinnedSoldiers.push(rigObj);
    }
    this.skinnedSoldier = this.skinnedSoldiers[0] ?? null;

    // Detect full-scale real-spec M777 155mm Howitzer hierarchy (`upper_carriage` -> `cradle` -> `barrel_group`)
    const hasM777Hierarchy = Boolean(
      root.getObjectByName('upper_carriage') &&
        root.getObjectByName('cradle') &&
        root.getObjectByName('barrel_group') &&
        root.getObjectByName('baseplate_and_traverse_ring') &&
        root.getObjectByName('trails_and_spades'),
    );
    if (hasM777Hierarchy) {
      const m777Agents = new Map<M777CrewRole, M777CrewAgent>();
      const rigByRole = new Map<M777CrewRole, SkinnedSoldierRig>();
      const roleMap: Record<string, M777CrewRole> = {
        m777_chief: 'chief',
        m777_gunner: 'gunner',
        m777_loader: 'loader',
        m777_charge: 'charge',
        m777_ammo: 'ammo',
      };
      for (const rig of this.skinnedSoldiers) {
        const mapped = roleMap[rig.role];
        if (!mapped) continue;
        rigByRole.set(mapped, rig);
        const leftHandBone = rig.bones.get('mixamorigLeftHand')?.bone ?? null;
        const rightHandBone = rig.bones.get('mixamorigRightHand')?.bone ?? null;
        const createSocket = (bone: THREE.Bone | null, name: string): THREE.Object3D => {
          const sock = new THREE.Object3D();
          sock.name = name;
          if (bone) {
            sock.position.set(0, 0.04, 0.02);
            bone.add(sock);
          } else {
            rig.root.add(sock);
          }
          return sock;
        };
        m777Agents.set(mapped, {
          role: mapped,
          root: rig.root,
          skinnedMesh: rig.skinnedMesh,
          worldX: rig.worldX,
          worldZ: rig.worldZ,
          worldYaw: rig.worldYaw,
          stridePhase: 0,
          walkBlend: 0,
          isWalking: false,
          breathPhase: m777Agents.size * 1.15,
          rightHandBone,
          leftHandBone,
          handSocketL: createSocket(leftHandBone, `M777_HandSocket_L_${mapped}`),
          handSocketR: createSocket(rightHandBone, `M777_HandSocket_R_${mapped}`),
          spine1Bone: rig.bones.get('mixamorigSpine1')?.bone ?? null,
          headBone: rig.bones.get('mixamorigHead')?.bone ?? null,
          armBoneL: rig.bones.get('mixamorigLeftArm')?.bone ?? null,
          foreBoneL: rig.bones.get('mixamorigLeftForeArm')?.bone ?? null,
          armBoneR: rig.bones.get('mixamorigRightArm')?.bone ?? null,
          foreBoneR: rig.bones.get('mixamorigRightForeArm')?.bone ?? null,
          footBoneL: rig.bones.get('mixamorigLeftFoot')?.bone ?? null,
          footBoneR: rig.bones.get('mixamorigRightFoot')?.bone ?? null,
        });
      }
      const poseCb = (input: M777SoldierPoseInput): void => {
        const sk = rigByRole.get(input.agent.role);
        if (!sk) return;
        sk.root.position.set(input.rootX, sk.root.position.y, input.rootZ);
        const prev = this.skinnedSoldier;
        this.skinnedSoldier = sk;
        this.setSkinnedRootYaw(input.rootYaw);
        this.applySkinnedLoaderMocapPose(
          0,
          input.hipsLiftY,
          input.spinePitch,
          input.spineYaw,
          input.headPitch,
          input.headYaw,
          0,
          input.handL,
          input.handR,
          input.curl,
          input.flinch,
          {
            footL: input.footL,
            yawL: input.footYawL,
            pitchL: input.footPitchL,
            footR: input.footR,
            yawR: input.footYawR,
            pitchR: input.footPitchR,
            rootYaw: input.rootYaw,
            weight: 1.0,
          },
          0,
          input.elbowPoleL ?? null,
          input.elbowPoleR ?? null,
        );
        this.skinnedSoldier = prev;
      };
      this.m777 = new M777HowitzerController(root, m777Agents, poseCb, () => {
        this.pendingEjectSlots.push(0);
      });
    } else if (this.skinnedSoldier?.role === 'mortar_loader') {
      this.applySkinnedLoaderRestPose();
    } else if (this.breechDoorNode) {
      this.updateArtilleryCrewAndHardware(0);
      this.updateM777LanyardGeometry();
    }

    const crewTorso = root.getObjectByName('Crew_Torso');
    const crewUpL = root.getObjectByName('Crew_UpperArm_L') ?? root.getObjectByName('Crew_Arm_L');
    const crewForeL = root.getObjectByName('Crew_Forearm_L') ?? null;
    const crewUpR = root.getObjectByName('Crew_UpperArm_R') ?? root.getObjectByName('Crew_Arm_R');
    const crewForeR = root.getObjectByName('Crew_Forearm_R') ?? null;
    const crewShell = root.getObjectByName('Crew_Shell');
    if (!this.skinnedSoldier && crewTorso && crewUpL && crewUpR && crewShell) {
      crewTorso.rotation.order = 'YXZ';
      const cp = Array.isArray(crewShell.userData?.cratePickupPos) ? crewShell.userData.cratePickupPos : [-0.44, 0.42, -0.28];
      const rp = Array.isArray(crewShell.userData?.restPos) ? crewShell.userData.restPos : [-0.14, 0.92, 0.42];
      const earLArr = Array.isArray(crewTorso.userData?.earL) ? crewTorso.userData.earL : [-0.125, 0.585, 0.012];
      const earRArr = Array.isArray(crewTorso.userData?.earR) ? crewTorso.userData.earR : [0.125, 0.585, 0.012];
      const upperLen = typeof crewUpL.userData?.upperLen === 'number' ? crewUpL.userData.upperLen : typeof crewUpL.userData?.armReach === 'number' ? crewUpL.userData.armReach : 0.28;
      const foreLen = typeof crewForeL?.userData?.foreLen === 'number' ? crewForeL.userData.foreLen : 0.26;
      this.crewLoader = {
        torso: crewTorso,
        torsoBasePos: crewTorso.position.clone(),
        baseYaw: typeof crewTorso.userData?.baseYaw === 'number' ? crewTorso.userData.baseYaw : crewTorso.rotation.y,
        upperArmL: crewUpL,
        foreArmL: crewForeL,
        upperArmR: crewUpR,
        foreArmR: crewForeR,
        upperLen,
        foreLen,
        earL: new THREE.Vector3(Number(earLArr[0]), Number(earLArr[1]), Number(earLArr[2])),
        earR: new THREE.Vector3(Number(earRArr[0]), Number(earRArr[1]), Number(earRArr[2])),
        shell: crewShell,
        cratePickupPos: new THREE.Vector3(Number(cp[0]), Number(cp[1]), Number(cp[2])),
        restPos: new THREE.Vector3(Number(rp[0]), Number(rp[1]), Number(rp[2])),
        barrelDropDepth: typeof crewShell.userData?.barrelDropDepth === 'number' ? crewShell.userData.barrelDropDepth : 0.32,
        cycleTime: -1,
        cycleDuration: 2.35,
      };
      this.applyCrewRestPose();
    }

    this.isMortar =
      Boolean(this.m777) ||
      Boolean(this.skinnedSoldier) ||
      Boolean(this.crewLoader) ||
      this.barrelSlots.some(
        (s) =>
          Boolean(s.autoloader) ||
          typeof s.recoilNode.userData?.mortarRecoilStroke === 'number' ||
          Boolean(s.ejectSocket?.userData?.delayedEject),
      );

    // Collect single or counter-rotating twin rotary minigun barrel clusters
    const spinSingle = root.getObjectByName('Barrel_Spin');
    const spinL = root.getObjectByName('Barrel_Spin_L');
    const spinR = root.getObjectByName('Barrel_Spin_R');
    if (spinL && spinR) {
      this.spinNodes.push({ node: spinL, sign: 1 }, { node: spinR, sign: -1 });
    } else if (spinSingle) {
      this.spinNodes.push({ node: spinSingle, sign: 1 });
    }

    // Collect spline-animated linked metallic ammo belts (`AmmoBelt_*` with `userData.ammoBelt`)
    root.traverse((obj) => {
      const meta = obj.userData?.ammoBelt as AmmoBeltMeta | undefined;
      if (!meta || !Array.isArray(meta.points) || meta.points.length < 2) return;
      const links = obj.children
        .filter((c) => c.name.includes('_Link_'))
        .sort((a, b) => {
          const ia = Number(a.name.split('_Link_').pop() ?? 0);
          const ib = Number(b.name.split('_Link_').pop() ?? 0);
          return ia - ib;
        });
      if (links.length === 0) return;

      const basePoints = meta.points.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
      const workPoints = basePoints.map((p) => p.clone());
      const curve = new THREE.CatmullRomCurve3(workPoints, false, 'centripetal', 0.5);
      curve.arcLengthDivisions = 48;
      this.ammoBelts.push({
        links,
        basePoints,
        workPoints,
        curve,
        upHint: new THREE.Vector3(meta.up[0], meta.up[1], meta.up[2]).normalize(),
        barrelIndex: meta.barrelIndex ?? -1,
        pitchFollowEnd: Boolean(meta.pitchFollowEnd),
        flipX: meta.flipX ?? 1,
        phase: 0,
        targetPhase: 0,
        phaseVel: 0,
        lastPitchAngle: Number.NaN,
      });
    });

    // Clone railgun discharge neon material per instance so cached template is never mutated
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || !mesh.material) return;
      if (Array.isArray(mesh.material)) {
        mesh.material = mesh.material.map((m) => {
          if (m instanceof THREE.MeshStandardMaterial && m.name === 'railgun_discharge_neon') {
            const cloned = m.clone();
            this.dischargeMats.push(cloned);
            return cloned;
          }
          return m;
        });
      } else if (
        mesh.material instanceof THREE.MeshStandardMaterial &&
        mesh.material.name === 'railgun_discharge_neon'
      ) {
        const cloned = mesh.material.clone();
        this.dischargeMats.push(cloned);
        mesh.material = cloned;
      }
    });
  }

  public hasArticulatedRig(): boolean {
    return Boolean(this.m777) || Boolean(this.yawNode && this.pitchNode && this.barrelSlots.length > 0);
  }

  public isM777Howitzer(): boolean {
    return this.m777 !== null;
  }

  public setM777TimingMode(mode: M777TimingMode): void {
    this.m777?.setTimingMode(mode);
  }

  public getM777TimingMode(): M777TimingMode {
    return this.m777?.getTimingMode() ?? 'realistic';
  }

  public setM777BarrageEnabled(enabled: boolean): void {
    this.m777?.setBarrageEnabled(enabled);
  }

  public setM777RecoilCorridorVisible(visible: boolean): void {
    this.m777?.setRecoilCorridorVisible(visible);
  }

  public isM777RecoilCorridorVisible(): boolean {
    return this.m777?.isRecoilCorridorVisible() ?? false;
  }

  public getM777Telemetry(): M777Telemetry | null {
    return this.m777?.getTelemetry() ?? null;
  }

  public consumeM777ShotEvents(): M777FireShotEvent[] {
    return this.m777?.consumeShotEvents() ?? [];
  }

  public checkM777RecoilCorridor(): M777CorridorCheckResult | null {
    return this.m777?.checkCrewClearOfRecoilCorridor() ?? null;
  }

  public setM777BurstElapsedSec(sec: number): void {
    this.m777?.setBurstElapsedSec(sec);
  }

  public setM777TrayManual(t: number | null): void {
    this.m777?.setTrayManual(t);
  }

  public setM777CoverManual(t: number | null): void {
    this.m777?.setCoverManual(t);
  }

  public setM777ArcsGizmoVisible(visible: boolean): void {
    this.m777?.setArcsGizmoVisible(visible);
  }

  public isM777ArcsGizmoVisible(): boolean {
    return this.m777?.isArcsGizmoVisible() ?? false;
  }

  public setM777IkGizmoVisible(visible: boolean): void {
    this.m777?.setIkGizmoVisible(visible);
  }

  public isM777IkGizmoVisible(): boolean {
    return this.m777?.isIkGizmoVisible() ?? false;
  }

  public auditM777Collisions(): M777CollisionAuditResult | null {
    return this.m777?.auditCollisions() ?? null;
  }

  public sweepM777BreechCoverCheck(steps = 10): M777CoverSweepResult | null {
    return this.m777?.sweepBreechCoverCheck(steps) ?? null;
  }

  public setM777GunnerAwayForTest(away: boolean): void {
    this.m777?.setGunnerAwayForTest(away);
  }

  public canM777Fire(): M777FireGateResult | null {
    return this.m777?.canFire() ?? null;
  }

  public validateM777SupplyReachability(
    supplyPos: { x: number; y?: number; z: number },
    graspHeightM = 0.57,
    approachPos?: { x: number; z: number },
  ): M777SupplyReachabilityResult | null {
    return this.m777?.validateSupplyReachability(supplyPos, graspHeightM, approachPos) ?? null;
  }

  public hasRotaryBarrels(): boolean {
    return this.spinNodes.length > 0;
  }

  public hasChargeGlow(): boolean {
    return this.dischargeMats.length > 0;
  }

  public isMortarRig(): boolean {
    return this.isMortar;
  }

  public hasDelayedBreechEject(): boolean {
    if (this.m777) return true;
    return this.barrelSlots.some((s) => Boolean(s.ejectSocket?.userData?.delayedEject));
  }

  public consumePendingEjects(): number[] {
    if (this.pendingEjectSlots.length === 0) return [];
    const out = this.pendingEjectSlots.slice();
    this.pendingEjectSlots.length = 0;
    return out;
  }

  public setChargeLevel(_level: number): void {
    // Compatibility hook; physical APFSDS railguns flash warm copper-amber only on discharge.
  }

  /** Applies user fine-trim offset (`Muzzle Offset (m)`) cleanly over calibrated socket positions. */
  public applyMuzzleTrim(offset: { x: number; y: number; z: number }): void {
    for (const slot of this.barrelSlots) {
      slot.muzzleSocket.position.set(
        slot.baseMuzzleLocal.x + offset.x,
        slot.baseMuzzleLocal.y + offset.y,
        slot.baseMuzzleLocal.z + offset.z,
      );
    }
  }

  /** Triggers barrel hydraulic kickback (round-robin across twin barrels), spin-up, muzzle climb & chassis shock. */
  public triggerRecoil(intensity = 1.0, fireRateSec?: number): void {
    if (this.m777) {
      this.m777.queueManualShot();
      return;
    }
    const isRailgun = this.dischargeMats.length > 0;
    if (this.barrelSlots.length > 0) {
      const idx = this.activeShotIdx % this.barrelSlots.length;
      const slot = this.barrelSlots[idx]!;
      if (isRailgun) {
        slot.recoilOffset = THREE.MathUtils.clamp(slot.recoilOffset - 0.14 * intensity, -0.46, 0.015);
        slot.recoilVel -= 8.4 * intensity;
      } else if (this.isMortar) {
        if (slot.autoloader) {
          const maxR = slot.maxRecoilStroke;
          slot.recoilOffset = THREE.MathUtils.clamp(slot.recoilOffset - Math.min(maxR, 0.14 * intensity), -maxR, 0.0);
          slot.recoilVel -= (3.6 + maxR * 9.0) * intensity;
          slot.autoloader.cycleTime = 0;
          slot.autoloader.ejectedThisCycle = false;
          slot.autoloader.cycleDuration =
            this.barrelSlots.length > 1
              ? Math.max(1.15, (fireRateSec ?? 0.95) * 1.85)
              : Math.max(1.35, (fireRateSec ?? 2.2) * 0.96);
          if (!slot.autoloader.loadingElevator) {
            slot.autoloader.loadingShell.visible = false;
          }
        } else if (this.breechDoorNode) {
          // Crewed M777 Howitzer (LV1): full hydraulic barrel recoil along cradle recuperator rails
          const maxR = slot.maxRecoilStroke;
          slot.recoilOffset = THREE.MathUtils.clamp(slot.recoilOffset - Math.min(maxR, 0.22 * intensity), -maxR, 0.0);
          slot.recoilVel -= (4.4 + maxR * 9.5) * intensity;
          this.pitchShockVel -= 1.05 * intensity;
          const holdFrac = this.artilleryHoldRemaining > 0 ? Math.min(1, (0.65 - this.artilleryHoldRemaining) / 0.22) : 1;
          this.artilleryShotStartBlend = this.artilleryCycleTime >= 0 ? 1 : 1 - holdFrac;
          this.artilleryCycleTime = 0;
          this.artilleryHoldRemaining = 0;
          this.artilleryVentedThisCycle = false;
          this.artilleryCycleDuration = Math.max(1.80, (fireRateSec ?? 2.5) * 0.99);
        } else {
          // Field mortar (LV0): tube is anchored rigidly in base-cup; short axial seat compression only
          const maxR = Math.min(slot.maxRecoilStroke, 0.030);
          slot.recoilOffset = THREE.MathUtils.clamp(slot.recoilOffset - 0.018 * intensity, -maxR, 0.0);
          slot.recoilVel -= 0.75 * intensity;
        }
        if (this.crewLoader) {
          this.crewLoader.cycleTime = 0;
          this.crewLoader.cycleDuration = THREE.MathUtils.clamp((fireRateSec ?? 2.86) * 0.88, 1.55, 2.55);
        }
        if (this.skinnedSoldier && !this.breechDoorNode) {
          if (this.skinnedSoldier.role === 'mortar_loader') {
            const wasIdle = this.skinnedSoldier.cycleTime < 0 && this.skinnedSoldier.duckHoldRemaining <= 0;
            this.skinnedSoldier.shotStartBlend = wasIdle ? 0 : 1;
            this.skinnedSoldier.cycleTime = 0;
            this.skinnedSoldier.duckHoldRemaining = 0;
            this.skinnedSoldier.idleBlend = 0;
            this.skinnedSoldier.cycleDuration = Math.max(1.60, (fireRateSec ?? 2.86) * 0.99);
          } else {
            this.skinnedSoldier.buttonPressTimer = 0.28;
          }
        }
      } else {
        slot.recoilOffset = THREE.MathUtils.clamp(slot.recoilOffset - 0.035 * intensity, -0.22, 0.015);
        slot.recoilVel -= 3.8 * intensity;
      }
      this.lastFiredIdx = idx;
      this.activeShotIdx = (idx + 1) % this.barrelSlots.length;
    }

    if (this.spinNodes.length > 0) {
      this.barrelSpinVel = Math.min(28, Math.max(this.barrelSpinVel + 9.5 * intensity, 16 * intensity));
    }

    for (const belt of this.ammoBelts) {
      if (belt.barrelIndex === -1 || belt.barrelIndex === this.lastFiredIdx) {
        belt.targetPhase += 1.0;
        belt.phaseVel += 12.0 * Math.max(0.7, intensity);
      }
    }

    if (isRailgun) {
      this.dischargeFlash = Math.min(1.2, Math.max(this.dischargeFlash, intensity));
    }

    if (isRailgun) {
      this.rollSign = -this.rollSign;
      this.pitchShockVel -= 3.6 * intensity;
      this.chassisRollVel += this.rollSign * 0.55 * intensity;
      this.chassisDip = THREE.MathUtils.clamp(this.chassisDip - 0.022 * intensity, -0.058, 0.008);
      this.chassisDipVel -= 1.25 * intensity;
    } else if (this.isMortar) {
      // Mortars channel firing force straight down the bore into the baseplate (tamping earth downward — NO upward barrel pitch kick!)
      this.pitchShockVel = 0;
      this.chassisRollVel = 0;
      this.chassisDip = THREE.MathUtils.clamp(this.chassisDip - 0.026 * intensity, -0.068, 0.0);
      this.chassisDipVel -= 1.55 * intensity;
    } else {
      this.rollSign = -this.rollSign;
      this.pitchShockVel -= 1.65 * intensity;
      this.chassisRollVel += this.rollSign * 0.35 * intensity;
      this.chassisDip = THREE.MathUtils.clamp(this.chassisDip - 0.007 * intensity, -0.024, 0.006);
      this.chassisDipVel -= 0.42 * intensity;
    }
  }

  /** Updates damped recoil/shock springs, mortar breech autoloaders, rotary spin, and radar sweep without drift. */
  public updatePhysics(dt: number): void {
    if (this.m777) {
      this.m777.update(dt);
      return;
    }
    const isRailgun = this.dischargeMats.length > 0;
    if (dt > 0) {
      const recoilOmega = isRailgun ? 12.5 : this.isMortar ? 9.5 : 26;
      const recoilZeta = isRailgun ? 0.84 : this.isMortar ? 0.96 : 0.72;
      for (let slotIdx = 0; slotIdx < this.barrelSlots.length; slotIdx++) {
        const slot = this.barrelSlots[slotIdx]!;
        const recoilMin = isRailgun ? -0.46 : this.isMortar ? -slot.maxRecoilStroke : -0.22;
        [slot.recoilOffset, slot.recoilVel] = stepDampedSpring(slot.recoilOffset, slot.recoilVel, recoilOmega, recoilZeta, dt);
        slot.recoilOffset = THREE.MathUtils.clamp(slot.recoilOffset, recoilMin, this.isMortar ? 0.0 : 0.015);

        const al = slot.autoloader;
        if (al && al.cycleTime >= 0) {
          al.cycleTime += dt;
          const u = al.cycleTime / al.cycleDuration;
          if (al.loadingElevator && al.liftDropY !== 0) {
            // Contiguous 5-phase vertical elevator reload (zero side clipping through trunnion cheeks!)
            if (u >= 0.24 && !al.ejectedThisCycle) {
              al.ejectedThisCycle = true;
              this.pendingEjectSlots.push(slotIdx);
            }

            let breechDrop = 0;
            if (u >= 0.16 && u < 0.30) {
              breechDrop = al.openDropY * smooth01((u - 0.16) / 0.14);
            } else if (u >= 0.30 && u < 0.84) {
              breechDrop = al.openDropY;
            } else if (u >= 0.84 && u < 0.98) {
              breechDrop = al.openDropY * (1 - smooth01((u - 0.84) / 0.14));
            }
            al.breechBlock.position.set(al.breechBasePos.x, al.breechBasePos.y + breechDrop, al.breechBasePos.z);

            let elevOffset = al.liftDropY;
            if (u >= 0.30 && u < 0.54) {
              elevOffset = THREE.MathUtils.lerp(al.liftDropY, 0, smooth01((u - 0.30) / 0.24));
              for (const fg of this.feedGears) fg.spinVel = 8.5;
            } else if (u >= 0.54 && u < 0.78) {
              elevOffset = 0;
            } else if (u >= 0.78 && u < 0.92) {
              elevOffset = THREE.MathUtils.lerp(0, al.liftDropY, smooth01((u - 0.78) / 0.14));
              for (const fg of this.feedGears) fg.spinVel = -6.0;
            }
            al.loadingElevator.position.set(al.elevatorBasePos.x, al.elevatorBasePos.y + elevOffset, al.elevatorBasePos.z);

            let ramOffset = 0;
            if (u >= 0.54 && u < 0.74) {
              ramOffset = al.ramStroke * smooth01((u - 0.54) / 0.20);
            } else if (u >= 0.74 && u < 0.86) {
              ramOffset = al.ramStroke * (1 - smooth01((u - 0.74) / 0.12));
            }
            al.rammerRod.position.set(al.rammerBasePos.x, al.rammerBasePos.y, al.rammerBasePos.z + ramOffset);
            if (al.rammerPiston) {
              al.rammerPiston.scale.z = Math.max(0.04, ramOffset + 0.04);
            }

            if (u < 0.30) {
              al.loadingShell.visible = true;
              al.loadingShell.position.set(al.shellBasePos.x, al.shellBasePos.y + al.liftDropY, al.shellBasePos.z);
            } else if (u < 0.54) {
              al.loadingShell.visible = true;
              al.loadingShell.position.set(al.shellBasePos.x, al.shellBasePos.y + elevOffset, al.shellBasePos.z);
            } else if (u < 0.73) {
              const ramT = smooth01((u - 0.54) / 0.20);
              al.loadingShell.visible = true;
              al.loadingShell.position.set(al.shellBasePos.x, al.shellBasePos.y, al.shellBasePos.z + al.loadStroke * ramT);
            } else if (u < 0.96) {
              al.loadingShell.visible = false;
            } else {
              al.loadingShell.visible = true;
              al.loadingShell.position.set(al.shellBasePos.x, al.shellBasePos.y + al.liftDropY, al.shellBasePos.z);
            }

            if (u >= 1.0) {
              al.cycleTime = -1;
              al.breechBlock.position.copy(al.breechBasePos);
              al.rammerRod.position.copy(al.rammerBasePos);
              if (al.rammerPiston) al.rammerPiston.scale.z = 0.04;
              al.loadingElevator.position.set(al.elevatorBasePos.x, al.elevatorBasePos.y + al.liftDropY, al.elevatorBasePos.z);
              al.loadingShell.position.set(al.shellBasePos.x, al.shellBasePos.y + al.liftDropY, al.shellBasePos.z);
              al.loadingShell.visible = true;
            }
          } else {
            if (u >= 0.36 && !al.ejectedThisCycle) {
              al.ejectedThisCycle = true;
              this.pendingEjectSlots.push(slotIdx);
            }

            let breechDrop = 0;
            if (u >= 0.25 && u < 0.85) {
              const openT = u < 0.40 ? smooth01((u - 0.25) / 0.14) : 1;
              const closeT = u >= 0.85 ? 0 : 1;
              breechDrop = al.openDropY * openT * closeT;
            } else if (u >= 0.85 && u < 1.0) {
              breechDrop = al.openDropY * (1 - smooth01((u - 0.85) / 0.13));
            }
            al.breechBlock.position.set(al.breechBasePos.x, al.breechBasePos.y + breechDrop, al.breechBasePos.z);

            let ramOffset = 0;
            if (u >= 0.52 && u < 0.72) {
              ramOffset = al.ramStroke * smooth01((u - 0.52) / 0.19);
            } else if (u >= 0.72 && u < 0.85) {
              ramOffset = al.ramStroke * (1 - smooth01((u - 0.72) / 0.13));
            }
            al.rammerRod.position.set(al.rammerBasePos.x, al.rammerBasePos.y, al.rammerBasePos.z + ramOffset);
            if (al.rammerPiston) {
              al.rammerPiston.scale.z = Math.max(0.04, ramOffset + 0.04);
            }

            if (u >= 0.42 && u < 0.52) {
              const feedT = smooth01((u - 0.42) / 0.10);
              al.loadingShell.visible = true;
              al.loadingShell.position.set(
                THREE.MathUtils.lerp(al.feedFromX, al.shellBasePos.x, feedT),
                al.shellBasePos.y,
                al.shellBasePos.z,
              );
              for (const fg of this.feedGears) fg.spinVel = 14.0;
            } else if (u >= 0.52 && u < 0.69) {
              const ramT = smooth01((u - 0.52) / 0.19);
              al.loadingShell.visible = true;
              al.loadingShell.position.set(al.shellBasePos.x, al.shellBasePos.y, al.shellBasePos.z + al.loadStroke * ramT);
            } else {
              al.loadingShell.visible = u >= 1.0;
              if (u >= 1.0) al.loadingShell.position.copy(al.shellBasePos);
            }

            if (u >= 1.0) {
              al.cycleTime = -1;
              al.breechBlock.position.copy(al.breechBasePos);
              al.rammerRod.position.copy(al.rammerBasePos);
              if (al.rammerPiston) al.rammerPiston.scale.z = 0.04;
              al.loadingShell.position.copy(al.shellBasePos);
              al.loadingShell.visible = true;
            }
          }
        }
      }

      if (this.spinNodes.length > 0) {
        this.barrelSpinAngle = (this.barrelSpinAngle + this.barrelSpinVel * dt) % (Math.PI * 200);
        this.barrelSpinVel *= Math.exp(-2.1 * dt);
      }

      for (const fg of this.feedGears) {
        fg.angle = (fg.angle + fg.spinVel * dt) % (Math.PI * 2);
        fg.spinVel *= Math.exp(-5.0 * dt);
        if (fg.axis === 'z') fg.node.rotation.z = fg.angle;
        else fg.node.rotation.x = fg.angle;
      }

      if (this.radarNode) {
        this.radarNode.rotation.y = (this.radarNode.rotation.y + 1.65 * dt) % (Math.PI * 2);
      }

      if (this.crewLoader && this.crewLoader.cycleTime >= 0) {
        this.crewLoader.cycleTime += dt;
        const u = this.crewLoader.cycleTime / this.crewLoader.cycleDuration;
        if (u >= 1.0) {
          this.crewLoader.cycleTime = -1;
          this.applyCrewRestPose();
        } else {
          this.applyCrewCyclePose(u);
        }
      }

      if (this.breechDoorNode) {
        // Advance artillery cycle timer when dt > 0 (actual bone/wheel update runs right after dt check so dt=0 syncs handwheels too)
        if (this.artilleryCycleTime >= 0) {
          this.artilleryCycleTime += dt;
          if (this.artilleryShotStartBlend < 1.0) {
            this.artilleryShotStartBlend = Math.min(1.0, this.artilleryShotStartBlend + dt / 0.12);
          }
          if (this.artilleryCycleTime / this.artilleryCycleDuration >= 1.0) {
            this.artilleryCycleTime = -1;
            this.artilleryShotStartBlend = 1.0;
            this.artilleryHoldRemaining = 0.65;
          }
        } else if (this.artilleryHoldRemaining > 0) {
          this.artilleryHoldRemaining = Math.max(0, this.artilleryHoldRemaining - dt);
        }
      } else if (this.skinnedSoldier) {
        this.updateSkinnedSoldier(dt);
      }

      if (isRailgun) {
        this.dischargeFlash *= Math.exp(-11.0 * dt);
        if (this.dischargeFlash < 0.002) this.dischargeFlash = 0;
      }

      if (this.isMortar) {
        if (this.breechDoorNode) {
          // Real M777 fires heavy 155mm recoil into hydropneumatic recuperators & kicks spades firmly into earth
          [this.pitchShock, this.pitchShockVel] = stepDampedSpring(this.pitchShock, this.pitchShockVel, 32, 0.62, dt);
        } else {
          this.pitchShock = 0;
          this.pitchShockVel = 0;
        }
        this.chassisRoll = 0;
        this.chassisRollVel = 0;
        [this.chassisDip, this.chassisDipVel] = stepDampedSpring(this.chassisDip, this.chassisDipVel, 12.5, 0.98, dt);
        this.chassisDip = THREE.MathUtils.clamp(this.chassisDip, -0.048, 0.0);
      } else {
        [this.pitchShock, this.pitchShockVel] = stepDampedSpring(
          this.pitchShock,
          this.pitchShockVel,
          isRailgun ? 16 : 27,
          isRailgun ? 0.52 : 0.46,
          dt,
        );
        [this.chassisRoll, this.chassisRollVel] = stepDampedSpring(this.chassisRoll, this.chassisRollVel, 36, 0.38, dt);
        [this.chassisDip, this.chassisDipVel] = stepDampedSpring(this.chassisDip, this.chassisDipVel, 34, 0.55, dt);
        this.chassisDip = THREE.MathUtils.clamp(
          this.chassisDip,
          isRailgun ? -0.058 : -0.024,
          isRailgun ? 0.008 : 0.006,
        );
      }
    }

    if (this.dischargeMats.length > 0) {
      const flashGlow = Math.min(1, this.dischargeFlash);
      for (const m of this.dischargeMats) {
        if (flashGlow > 0.005) {
          m.emissive.setRGB(1.0, 0.48, 0.14);
          m.emissiveIntensity = 1.65 * flashGlow;
        } else {
          m.emissive.setRGB(0, 0, 0);
          m.emissiveIntensity = 0;
        }
      }
    }

    if (this.isSplitTraverse && this.baseNode && this.yawNode) {
      this.baseNode.position.copy(this.baseStaticPos);
      this.baseNode.rotation.set(0, this.baseCarriageYaw, 0);
      this.yawNode.position.set(this.baseYawPos.x, this.baseYawPos.y, this.baseYawPos.z);
      this.yawNode.rotation.set(0, this.fineYaw, 0);
    } else {
      if (this.baseNode && this.isMortar) {
        this.baseNode.position.copy(this.baseStaticPos);
      }
      if (this.yawNode) {
        this.yawNode.position.set(
          this.baseYawPos.x,
          this.baseYawPos.y + (this.isMortar ? 0 : this.chassisDip),
          this.baseYawPos.z,
        );
        this.yawNode.rotation.set(Math.abs(this.chassisRoll) * 0.25, this.currentYaw, this.chassisRoll);
      }
    }
    if (this.mortarTampNode && this.isMortar) {
      this.mortarTampNode.position.set(
        this.baseMortarTampPos.x,
        this.baseMortarTampPos.y + this.chassisDip,
        this.baseMortarTampPos.z,
      );
    }
    if (this.pitchNode) {
      const pitchDip = this.isMortar && !this.mortarTampNode ? this.chassisDip * 0.50 : 0;
      this.pitchNode.position.set(this.basePitchPos.x, this.basePitchPos.y + pitchDip, this.basePitchPos.z);
      this.pitchNode.rotation.set(this.currentPitch + this.pitchShock, 0, 0);
    }
    for (const slot of this.barrelSlots) {
      slot.recoilNode.position.set(slot.basePos.x, slot.basePos.y, slot.basePos.z + slot.recoilOffset);
    }
    for (const spin of this.spinNodes) {
      spin.node.rotation.z = this.barrelSpinAngle * spin.sign;
    }
    if (this.traverseWheelNode) {
      this.traverseWheelNode.rotation.x = this.traverseWheelAngle;
    }
    if (this.traversePinionNode) {
      const pinionAngle = this.isSplitTraverse ? this.fineYaw : this.currentYaw;
      this.traversePinionNode.rotation.y = pinionAngle * this.traversePinionRatio;
    }
    if (this.elevationWheelNode) {
      this.elevationWheelNode.rotation.x = this.elevationWheelAngle;
    }
    if (this.breechDoorNode) {
      this.updateArtilleryCrewAndHardware(dt);
      this.root.updateMatrixWorld(true);
      this.updateM777LanyardGeometry();
    }

    if (this.ammoBelts.length > 0) {
      const pitchAngle = this.currentPitch + this.pitchShock;
      for (const belt of this.ammoBelts) {
        if (dt > 0) {
          const [err, vel] = stepDampedSpring(belt.phase - belt.targetPhase, belt.phaseVel, 32, 0.78, dt);
          belt.phase = belt.targetPhase + err;
          belt.phaseVel = vel;
          const n = belt.links.length;
          if (n > 0 && Math.abs(belt.targetPhase) >= n) {
            // Shift both phase and targetPhase by the exact same integer multiple of `n`
            // so their spring error (`phase - targetPhase`) never wraps asymmetrically.
            const shift = Math.trunc(belt.targetPhase / n) * n;
            belt.phase -= shift;
            belt.targetPhase -= shift;
          }
        }

        if (belt.pitchFollowEnd && this.pitchNode && Math.abs(pitchAngle - belt.lastPitchAngle) > 0.002) {
          const nPts = belt.basePoints.length;
          const cp = Math.cos(pitchAngle);
          const sp = Math.sin(pitchAngle);
          const applyFlex = (idx: number, weight: number) => {
            const src = belt.basePoints[idx]!;
            const dst = belt.workPoints[idx]!;
            const dy = src.y - this.basePitchPos.y;
            const dz = src.z - this.basePitchPos.z;
            const rotY = this.basePitchPos.y + dy * cp - dz * sp;
            const rotZ = this.basePitchPos.z + dy * sp + dz * cp;
            dst.set(src.x, THREE.MathUtils.lerp(src.y, rotY, weight), THREE.MathUtils.lerp(src.z, rotZ, weight));
          };
          applyFlex(nPts - 1, 1.0);
          if (nPts > 2) applyFlex(nPts - 2, 0.45);
          belt.curve.updateArcLengths();
          belt.lastPitchAngle = pitchAngle;
        }

        const n = belt.links.length;
        for (let i = 0; i < n; i++) {
          const u = ((((i + 0.5 + belt.phase) % n) + n) % n) / n;
          belt.curve.getPointAt(u, this._beltPos);
          belt.curve.getTangentAt(u, this._beltTan).normalize();

          this._beltSide.crossVectors(belt.upHint, this._beltTan);
          if (this._beltSide.lengthSq() < 1e-6) this._beltSide.set(1, 0, 0);
          else this._beltSide.normalize();
          this._beltNorm.crossVectors(this._beltTan, this._beltSide).normalize();

          if (belt.flipX < 0) {
            this._beltSide.negate();
            this._beltTanAxis.copy(this._beltTan).negate();
          } else {
            this._beltTanAxis.copy(this._beltTan);
          }

          this._beltMat.makeBasis(this._beltSide, this._beltNorm, this._beltTanAxis);
          const link = belt.links[i]!;
          link.position.copy(this._beltPos);
          link.quaternion.setFromRotationMatrix(this._beltMat);
          const edgeScale = u < 0.025 ? Math.max(0.25, u / 0.025) : u > 0.975 ? Math.max(0.25, (1 - u) / 0.025) : 1.0;
          link.scale.setScalar(edgeScale);
        }
      }
    }
  }

  private slewGunAzimuth(desiredYaw: number, turnSpeedRad: number, dt: number): number {
    const err = wrapAngleRad(desiredYaw - this.currentYaw);
    if (dt <= 0) return err;
    if (this.isSplitTraverse) {
      const prevBase = this.baseCarriageYaw;
      const prevFine = this.fineYaw;
      const relToBase = wrapAngleRad(desiredYaw - this.baseCarriageYaw);
      if (Math.abs(relToBase) <= this.maxFineYawRad + 1e-4) {
        // Fine traverse on the 56-tooth gear hub — Base_Static trails & earth spades stay locked!
        const fineStep = Math.max(0.25, turnSpeedRad * 0.70) * dt;
        const df = wrapAngleRad(relToBase - this.fineYaw);
        this.fineYaw = THREE.MathUtils.clamp(
          this.fineYaw + THREE.MathUtils.clamp(df, -fineStep, fineStep),
          -this.maxFineYawRad,
          this.maxFineYawRad,
        );
      } else {
        // Wide sector shift (> 22.5°): rotate carriage smoothly while crew walks to new stations
        const baseStep = Math.min(Math.max(0.45, turnSpeedRad * 0.50), 1.15) * dt;
        this.baseCarriageYaw = wrapAngleRad(this.baseCarriageYaw + THREE.MathUtils.clamp(relToBase, -baseStep, baseStep));
        const nextRel = THREE.MathUtils.clamp(
          wrapAngleRad(desiredYaw - this.baseCarriageYaw),
          -this.maxFineYawRad,
          this.maxFineYawRad,
        );
        const fineStep = Math.max(0.35, turnSpeedRad * 0.70) * dt;
        this.fineYaw = THREE.MathUtils.clamp(
          this.fineYaw + THREE.MathUtils.clamp(nextRel - this.fineYaw, -fineStep, fineStep),
          -this.maxFineYawRad,
          this.maxFineYawRad,
        );
      }
      this.currentYaw = wrapAngleRad(this.baseCarriageYaw + this.fineYaw);
      const dFine = wrapAngleRad(this.fineYaw - prevFine);
      const dBase = wrapAngleRad(this.baseCarriageYaw - prevBase);
      this.traverseWheelAngle += (dFine + dBase * 0.25) * this.traverseWheelGearRatio;
      return err;
    }
    const prevYaw = this.currentYaw;
    const maxStep = Math.max(0.1, turnSpeedRad) * dt;
    this.currentYaw = wrapAngleRad(this.currentYaw + THREE.MathUtils.clamp(err, -maxStep, maxStep));
    this.traverseWheelAngle += wrapAngleRad(this.currentYaw - prevYaw) * this.traverseWheelGearRatio;
    return err;
  }

  public isCrewReady(): boolean {
    for (const sk of this.skinnedSoldiers) {
      if (sk.isWorldDecoupled && (sk.isWalking || sk.walkBlend > 0.08)) return false;
    }
    return true;
  }

  /** Turns artillery ONLY toward a manually locked Target Zone (never auto-chases moving enemies). */
  public updateArtilleryTargetZone(
    zoneWorldPos: THREE.Vector3 | null,
    turnSpeedRad: number,
    dt: number,
  ): TurretTelemetry {
    if (this.m777) {
      this.m777.setTargetZone(zoneWorldPos);
      return this.getTelemetry();
    }
    this.root.updateMatrixWorld(true);
    let err = 0;
    const prevPitch = this.currentPitch;
    if (zoneWorldPos) {
      const dx = zoneWorldPos.x - this.root.position.x;
      const dz = zoneWorldPos.z - this.root.position.z;
      const horiz = Math.hypot(dx, dz);
      const desiredYaw = horiz > 0.05 ? Math.atan2(dx, dz) : this.currentYaw;
      err = this.slewGunAzimuth(desiredYaw, turnSpeedRad, dt);
    }
    if (dt > 0) {
      const alpha = 1 - Math.exp(-12 * dt);
      this.currentPitch = THREE.MathUtils.lerp(this.currentPitch, this.defaultPitchRad, alpha);
      this.elevationWheelAngle += (this.currentPitch - prevPitch) * this.elevationWheelGearRatio;
    }
    const crewReady = this.isCrewReady();
    const aligned = Boolean(zoneWorldPos) && Math.abs(err) < THREE.MathUtils.degToRad(4.5) && crewReady;
    return this.getTelemetry(aligned, crewReady);
  }

  /** Slew-limited yaw tracking + realistic elevation tilt toward a world target. */
  public updateTrackTarget(
    targetWorldPos: THREE.Vector3,
    turnSpeedRad: number,
    category: TowerCategory,
    dt: number,
  ): TurretTelemetry {
    if (this.m777) {
      this.m777.setTargetZone(targetWorldPos);
      return this.getTelemetry();
    }
    this.root.updateMatrixWorld(true);
    const dx = targetWorldPos.x - this.root.position.x;
    const dz = targetWorldPos.z - this.root.position.z;
    const desiredYaw = Math.atan2(dx, dz);
    const prevPitch = this.currentPitch;
    const err = this.slewGunAzimuth(desiredYaw, turnSpeedRad, dt);

    let targetPitch = -0.04;
    if (category === 'explosive') {
      targetPitch = this.defaultPitchRad;
    } else if (this.pitchNode) {
      this.pitchNode.getWorldPosition(this._pitchWorld);
      const dy = targetWorldPos.y - this._pitchWorld.y;
      const horiz = Math.max(0.35, Math.hypot(targetWorldPos.x - this._pitchWorld.x, targetWorldPos.z - this._pitchWorld.z));
      targetPitch = THREE.MathUtils.clamp(-Math.atan2(dy, horiz), -0.38, 0.24);
    }

    if (dt > 0) {
      const alpha = 1 - Math.exp(-12 * dt);
      this.currentPitch = THREE.MathUtils.lerp(this.currentPitch, targetPitch, alpha);
      this.elevationWheelAngle += (this.currentPitch - prevPitch) * this.elevationWheelGearRatio;
    }

    const crewReady = this.isCrewReady();
    return this.getTelemetry(Math.abs(err) < THREE.MathUtils.degToRad(8.5) && crewReady, crewReady);
  }

  /** Autonomous sentry sweep across +-45 deg with gentle elevation breathing. */
  public updateIdleScan(dt: number, turnSpeedRad = 3.5, category?: TowerCategory): TurretTelemetry {
    if (this.m777) {
      return this.getTelemetry(false, true);
    }
    if (dt > 0) {
      if (this.isSplitTraverse) {
        const prevPitch = this.currentPitch;
        const alpha = 1 - Math.exp(-5 * dt);
        this.currentPitch = THREE.MathUtils.lerp(this.currentPitch, this.defaultPitchRad, alpha);
        this.elevationWheelAngle += (this.currentPitch - prevPitch) * this.elevationWheelGearRatio;
        return this.getTelemetry(false, this.isCrewReady());
      }
      const prevYaw = this.currentYaw;
      const prevPitch = this.currentPitch;
      this.scanTime += dt;
      const rawSin = Math.sin(this.scanTime * 1.05);
      const desiredYaw = (Math.tanh(1.5 * rawSin) / Math.tanh(1.5)) * THREE.MathUtils.degToRad(45);
      const err = wrapAngleRad(desiredYaw - this.currentYaw);
      const maxStep = Math.max(1.2, turnSpeedRad * 0.45) * dt;
      this.currentYaw = wrapAngleRad(this.currentYaw + THREE.MathUtils.clamp(err, -maxStep, maxStep));

      const isHighAngle = category === 'explosive' || this.isMortar;
      const desiredPitch = isHighAngle
        ? this.defaultPitchRad + Math.sin(this.scanTime * 1.4) * 0.035
        : -0.035 + Math.sin(this.scanTime * 2.1) * 0.04;
      const alpha = 1 - Math.exp(-5 * dt);
      this.currentPitch = THREE.MathUtils.lerp(this.currentPitch, desiredPitch, alpha);
      this.traverseWheelAngle += wrapAngleRad(this.currentYaw - prevYaw) * this.traverseWheelGearRatio;
      this.elevationWheelAngle += (this.currentPitch - prevPitch) * this.elevationWheelGearRatio;
    }
    return this.getTelemetry(false, this.isCrewReady());
  }

  public getTelemetry(aligned = false, crewReady = this.isCrewReady()): TurretTelemetry {
    if (this.m777) {
      const mt = this.m777.getTelemetry();
      return {
        yawDeg: Math.round(mt.trailHeadingDeg + mt.traverseDeg),
        pitchDeg: mt.elevationDeg,
        recoilMm: mt.recoilMm,
        aligned: mt.state !== 'IDLE' && mt.state !== 'REPOSITION' && mt.state !== 'LAY',
        crewReady: mt.crewAtSafeSlots || mt.state !== 'REPOSITION',
        m777: mt,
      };
    }
    let maxRecoilMm = 0;
    for (const slot of this.barrelSlots) {
      const mm = Math.round(Math.abs(slot.recoilOffset) * 1000);
      if (mm > maxRecoilMm) maxRecoilMm = mm;
    }
    return {
      yawDeg: Math.round(THREE.MathUtils.radToDeg(this.currentYaw)),
      pitchDeg: Number((-THREE.MathUtils.radToDeg(this.currentPitch + this.pitchShock)).toFixed(1)),
      recoilMm: maxRecoilMm,
      aligned,
      spinRpm: this.spinNodes.length > 0 ? Math.round((this.barrelSpinVel * 60) / (Math.PI * 2)) : undefined,
      crewReady,
    };
  }

  public getMuzzleWorldPose(posOut: THREE.Vector3, dirOut: THREE.Vector3): boolean {
    if (this.m777) {
      return this.m777.getMuzzleWorldPose(posOut, dirOut);
    }
    const slot = this.barrelSlots[this.lastFiredIdx] ?? this.barrelSlots[0];
    if (!slot) return false;
    this.root.updateMatrixWorld(true);
    slot.muzzleSocket.getWorldPosition(posOut);
    slot.muzzleSocket.getWorldQuaternion(this._tmpQuat);
    dirOut.set(0, 0, 1).applyQuaternion(this._tmpQuat).normalize();
    return true;
  }

  public getEjectWorldPose(
    posOut: THREE.Vector3,
    rightOut: THREE.Vector3,
    upOut: THREE.Vector3,
    backOut: THREE.Vector3,
  ): boolean {
    const idx = this.barrelSlots[this.lastFiredIdx] ? this.lastFiredIdx : 0;
    return this.getEjectWorldPoseForSlot(idx, posOut, rightOut, upOut, backOut).ok;
  }

  public getEjectWorldPoseForSlot(
    slotIdx: number,
    posOut: THREE.Vector3,
    rightOut: THREE.Vector3,
    upOut: THREE.Vector3,
    backOut: THREE.Vector3,
  ): EjectPoseResult {
    const slot = this.barrelSlots[slotIdx] ?? this.barrelSlots[0];
    const sock = slot?.ejectSocket ?? this.ejectSocket;
    if (!sock) return { ok: false };
    const outSign = slot?.ejectSocket ? slot.ejectOutSign : -1;
    this.root.updateMatrixWorld(true);
    sock.getWorldPosition(posOut);
    sock.getWorldQuaternion(this._tmpQuat);
    const customRight = sock.userData?.ejectRight as [number, number, number] | undefined;
    const customUp = sock.userData?.ejectUp as [number, number, number] | undefined;
    const customBack = sock.userData?.ejectBack as [number, number, number] | undefined;
    rightOut
      .set(customRight?.[0] ?? outSign, customRight?.[1] ?? 0, customRight?.[2] ?? 0)
      .applyQuaternion(this._tmpQuat)
      .normalize();
    upOut
      .set(customUp?.[0] ?? 0, customUp?.[1] ?? 1, customUp?.[2] ?? 0)
      .applyQuaternion(this._tmpQuat)
      .normalize();
    backOut
      .set(customBack?.[0] ?? 0, customBack?.[1] ?? 0, customBack?.[2] ?? -1)
      .applyQuaternion(this._tmpQuat)
      .normalize();
    return {
      ok: true,
      casingStyle:
        sock.userData?.casingStyle === 'breech_vent'
          ? 'breech_vent'
          : sock.userData?.casingStyle === 'mortar_stub'
            ? 'mortar_stub'
            : 'bullet',
      casingRadius: typeof sock.userData?.casingRadius === 'number' ? sock.userData.casingRadius : undefined,
    };
  }

  private aimAxisZ(node: THREE.Object3D, fwd: THREE.Vector3): void {
    this._crewRight.crossVectors(UP, fwd);
    if (this._crewRight.lengthSq() < 1e-6) this._crewRight.set(1, 0, 0);
    else this._crewRight.normalize();
    this._crewUp.crossVectors(fwd, this._crewRight).normalize();
    this._beltMat.makeBasis(this._crewRight, this._crewUp, fwd);
    node.quaternion.setFromRotationMatrix(this._beltMat);
    node.scale.set(1, 1, 1);
  }

  private solveTwoBoneArmTorsoSpace(
    upperArm: THREE.Object3D,
    foreArm: THREE.Object3D | null,
    side: -1 | 1,
    targetInTorso: THREE.Vector3,
  ): void {
    const cl = this.crewLoader;
    if (!cl) return;
    if (!foreArm) {
      this._crewFwd.subVectors(targetInTorso, upperArm.position);
      const dist = Math.max(0.20, this._crewFwd.length());
      this._crewFwd.divideScalar(dist);
      this.aimAxisZ(upperArm, this._crewFwd);
      upperArm.scale.set(1, 1, THREE.MathUtils.clamp(dist / Math.max(0.2, cl.upperLen), 0.72, 1.06));
      return;
    }

    const L1 = cl.upperLen;
    const L2 = cl.foreLen;
    const shoulder = upperArm.position;
    this._crewFwd.subVectors(targetInTorso, shoulder);
    const rawDist = Math.max(1e-4, this._crewFwd.length());
    this._crewFwd.divideScalar(rawDist);
    const minD = Math.abs(L1 - L2) + 0.015;
    const maxD = L1 + L2 - 0.008;
    const d = THREE.MathUtils.clamp(rawDist, minD, maxD);

    const cosA = THREE.MathUtils.clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

    // Natural outward + downward elbow pole hint so arms clear chest rig and cover ears convincingly
    this._crewPole.set(side * 0.58, -0.76, -0.24);
    this._crewPole.addScaledVector(this._crewFwd, -this._crewPole.dot(this._crewFwd));
    if (this._crewPole.lengthSq() < 1e-6) this._crewPole.set(side, -0.5, 0);
    else this._crewPole.normalize();

    this._crewElbow
      .copy(shoulder)
      .addScaledVector(this._crewFwd, cosA * L1)
      .addScaledVector(this._crewPole, sinA * L1);

    this._crewUp.subVectors(this._crewElbow, shoulder).normalize();
    this.aimAxisZ(upperArm, this._crewUp);

    // Transform target into upperArm local space to orient forearm from `[0, 0, L1]` straight to palm
    this._crewQuatB.copy(upperArm.quaternion).invert();
    this._crewHandLocal.subVectors(targetInTorso, shoulder).applyQuaternion(this._crewQuatB);
    this._crewUp.subVectors(this._crewHandLocal, foreArm.position).normalize();
    this.aimAxisZ(foreArm, this._crewUp);
  }

  private solveTwoBoneArmYawSpace(
    upperArm: THREE.Object3D,
    foreArm: THREE.Object3D | null,
    side: -1 | 1,
    targetInYaw: THREE.Vector3,
    lateralHalf = 0.052,
  ): void {
    const cl = this.crewLoader;
    if (!cl) return;
    this._crewQuatA.setFromEuler(cl.torso.rotation).invert();
    this._crewTarget.copy(targetInYaw).sub(cl.torso.position).applyQuaternion(this._crewQuatA);
    this._crewTarget.x += side * lateralHalf;
    this._crewTarget.y += side * 0.022;
    this.solveTwoBoneArmTorsoSpace(upperArm, foreArm, side, this._crewTarget);
  }

  private computeLiveMuzzleYaw(): void {
    const slot = this.barrelSlots[0];
    const pAngle = this.currentPitch + this.pitchShock;
    if (slot) {
      this._crewMuzzle
        .set(slot.basePos.x + slot.baseMuzzleLocal.x, slot.basePos.y + slot.baseMuzzleLocal.y, slot.basePos.z + slot.baseMuzzleLocal.z + slot.recoilOffset)
        .applyAxisAngle(RIGHT_AXIS, pAngle)
        .add(this.basePitchPos);
      this._crewBore.set(0, 0, 1).applyAxisAngle(RIGHT_AXIS, pAngle).normalize();
    } else {
      this._crewMuzzle.set(0, 1.12, 0.52);
      this._crewBore.set(0, 0.766, 0.643);
    }
  }

  private applyCrewRestPose(): void {
    const cl = this.crewLoader;
    if (!cl) return;
    cl.torso.position.copy(cl.torsoBasePos);
    cl.torso.rotation.set(0.08, cl.baseYaw, 0);
    cl.shell.position.copy(cl.restPos);
    cl.shell.quaternion.identity();
    cl.shell.visible = true;
    this.solveTwoBoneArmYawSpace(cl.upperArmL, cl.foreArmL, -1, cl.restPos);
    this.solveTwoBoneArmYawSpace(cl.upperArmR, cl.foreArmR, 1, cl.restPos);
  }

  private applyCrewCyclePose(u: number): void {
    const cl = this.crewLoader;
    if (!cl) return;
    this.computeLiveMuzzleYaw();
    this._crewAlign.copy(this._crewMuzzle).addScaledVector(this._crewBore, 0.24);
    this._crewSeated.copy(this._crewMuzzle).addScaledVector(this._crewBore, -cl.barrelDropDepth);

    const yawToMuzzle = Math.atan2(this._crewMuzzle.x - cl.torsoBasePos.x, this._crewMuzzle.z - cl.torsoBasePos.z);
    const yawToCrate = cl.baseYaw - 2.15;
    const duckYaw = cl.baseYaw - 0.45;
    this._crewQuatB.setFromUnitVectors(UP, this._crewBore);

    let torsoYaw = cl.baseYaw;
    let torsoPitch = 0.14;
    let torsoDropY = 0;
    let earBlend = 0;

    if (u < 0.16) {
      // Phase 1 (YouTube 8pRgRbc9PH0 blast hold): stay ducked deep low w/ head turned away & hands covering ears
      torsoYaw = duckYaw;
      torsoPitch = 0.68;
      torsoDropY = -0.10;
      earBlend = 1.0;
      cl.shell.visible = false;
      this._crewShellPos.copy(cl.restPos);
    } else if (u < 0.34) {
      // Phase 2: turn & lean forward to grab fresh 81mm bomb from rear stacked crate
      const t = smooth01((u - 0.16) / 0.18);
      torsoYaw = THREE.MathUtils.lerp(duckYaw, yawToCrate, t);
      torsoPitch = THREE.MathUtils.lerp(0.68, 0.58, t);
      torsoDropY = THREE.MathUtils.lerp(-0.10, -0.04, t);
      earBlend = Math.max(0, 1 - t * 2.2);
      cl.shell.visible = u >= 0.25;
      cl.shell.position.copy(cl.cratePickupPos);
      cl.shell.quaternion.identity();
      this._crewShellPos.copy(cl.cratePickupPos);
    } else if (u < 0.54) {
      // Phase 3 (yt_1.jpg): rise up cleanly and lift 81mm bomb HIGH overhead aligned coaxially with hollow muzzle
      const t = smooth01((u - 0.34) / 0.20);
      const omt = 1 - t;
      const ctrlY = Math.max(cl.cratePickupPos.y, this._crewAlign.y) + 0.12;
      this._crewShellPos.set(
        omt * omt * cl.cratePickupPos.x + 2 * omt * t * -0.26 + t * t * this._crewAlign.x,
        omt * omt * cl.cratePickupPos.y + 2 * omt * t * ctrlY + t * t * this._crewAlign.y,
        omt * omt * cl.cratePickupPos.z + 2 * omt * t * 0.28 + t * t * this._crewAlign.z,
      );
      torsoYaw = THREE.MathUtils.lerp(yawToCrate, yawToMuzzle, t);
      torsoPitch = THREE.MathUtils.lerp(0.58, -0.04, t);
      torsoDropY = THREE.MathUtils.lerp(-0.04, 0.14, t);
      cl.shell.visible = true;
      cl.shell.position.copy(this._crewShellPos);
      cl.shell.quaternion.slerpQuaternions(IDENTITY_QUAT, this._crewQuatB, t);
    } else if (u < 0.72) {
      // Phase 4 (yt_2.jpg): guide bomb straight DOWN into hollow muzzle bore; hands track collar lip
      const t = smooth01((u - 0.54) / 0.18);
      this._crewShellPos.lerpVectors(this._crewAlign, this._crewSeated, t);
      cl.shell.visible = u < 0.69;
      cl.shell.position.copy(this._crewShellPos);
      cl.shell.quaternion.copy(this._crewQuatB);
      torsoYaw = yawToMuzzle;
      torsoPitch = THREE.MathUtils.lerp(-0.04, 0.18, t);
      torsoDropY = THREE.MathUtils.lerp(0.14, 0.10, t);
      const rimDist = Math.max(0.05, 0.22 - t * 0.17);
      this._crewShellPos.copy(this._crewMuzzle).addScaledVector(this._crewBore, rimDist);
    } else {
      // Phase 5 (yt_3.jpg & yt_hqdefault.jpg): fast duck deep below muzzle plane turning head away & clamping hands tight over ears
      const t = u < 0.86 ? smooth01((u - 0.72) / 0.14) : 1.0;
      cl.shell.visible = false;
      torsoYaw = THREE.MathUtils.lerp(yawToMuzzle, duckYaw, t);
      torsoPitch = THREE.MathUtils.lerp(0.18, 0.68, t);
      torsoDropY = THREE.MathUtils.lerp(0.10, -0.10, t);
      earBlend = t;
      this._crewShellPos.copy(this._crewMuzzle).addScaledVector(this._crewBore, 0.05);
    }

    cl.torso.position.set(cl.torsoBasePos.x, cl.torsoBasePos.y + torsoDropY, cl.torsoBasePos.z);
    cl.torso.rotation.set(torsoPitch, torsoYaw, 0);

    // Solve both 2-bone arms cleanly in Crew_Torso space (blending between shell grip and exact helmet earcup centers)
    this._crewTorsoQuat.setFromEuler(cl.torso.rotation).invert();
    for (const [up, fore, side, earPt] of [
      [cl.upperArmL, cl.foreArmL, -1 as const, cl.earL],
      [cl.upperArmR, cl.foreArmR, 1 as const, cl.earR],
    ] as const) {
      this._crewTarget.copy(this._crewShellPos).sub(cl.torso.position).applyQuaternion(this._crewTorsoQuat);
      this._crewTarget.x += side * 0.050;
      this._crewTarget.y += side * 0.018;
      if (earBlend > 0) this._crewTarget.lerp(earPt, earBlend);
      this.solveTwoBoneArmTorsoSpace(up, fore, side, this._crewTarget);
    }
  }

  private updateArtilleryCrewAndHardware(dt: number): void {
    const pitchAngle = this.currentPitch;

    const isM777 = Boolean(this.trayArmNode);
    const cosG = Math.cos(this.currentYaw);
    const sinG = Math.sin(this.currentYaw);

    // Update decoupled Tower_Root locomotion first: boots stay planted during minor fine traverse,
    // and soldiers walk around the cannon hub on curved polar arcs on wider sector shifts.
    let anyCrewWalking = false;
    for (const sk of this.skinnedSoldiers) {
      if (!sk.isWorldDecoupled) continue;
      const goalX = sk.basePosX * cosG + sk.basePosZ * sinG;
      const goalZ = -sk.basePosX * sinG + sk.basePosZ * cosG;
      const goalYaw = wrapAngleRad(sk.baseYaw + this.currentYaw);
      const dist = Math.hypot(goalX - sk.worldX, goalZ - sk.worldZ);
      const dAng = Math.abs(wrapAngleRad(goalYaw - sk.worldYaw));

      const enterDist = 0.22;
      const enterAng = 0.30;
      const exitDist = 0.025;
      const exitAng = 0.045;

      if (!sk.isWalking && (dist > enterDist || dAng > enterAng)) {
        sk.isWalking = true;
      }

      if (sk.isWalking) {
        if (dt > 0) {
          const prevX = sk.worldX;
          const prevZ = sk.worldZ;
          const curR = Math.hypot(sk.worldX, sk.worldZ);
          const curTheta = Math.atan2(sk.worldX, sk.worldZ);
          const goalR = Math.hypot(goalX, goalZ);
          const goalTheta = Math.atan2(goalX, goalZ);
          const dTheta = wrapAngleRad(goalTheta - curTheta);
          const arcDist = Math.abs(dTheta) * Math.max(0.55, (curR + goalR) * 0.5);
          const totalDist = Math.hypot(arcDist, Math.abs(goalR - curR));
          const step = Math.min(totalDist, 1.65 * dt);
          const frac = totalDist > 1e-4 ? step / totalDist : 1;
          const nextR = Math.max(0.62, THREE.MathUtils.lerp(curR, goalR, frac));
          const nextTheta = wrapAngleRad(curTheta + dTheta * frac);
          sk.worldX = Math.sin(nextTheta) * nextR;
          sk.worldZ = Math.cos(nextTheta) * nextR;

          const moveYaw = Math.atan2(sk.worldX - prevX, sk.worldZ - prevZ);
          const targetHeading = totalDist > 0.16 && step > 0.002 ? moveYaw : goalYaw;
          const turnLimit = (totalDist > 0.16 && step > 0.002 ? 7.5 : 6.0) * dt;
          const yawErr = wrapAngleRad(targetHeading - sk.worldYaw);
          sk.worldYaw = wrapAngleRad(sk.worldYaw + THREE.MathUtils.clamp(yawErr, -turnLimit, turnLimit));

          sk.stridePhase = (sk.stridePhase + step * 5.2 + dt * 1.4) % (Math.PI * 2);
          sk.walkBlend = Math.min(1, sk.walkBlend + dt * 8.0);

          const remDist = Math.hypot(goalX - sk.worldX, goalZ - sk.worldZ);
          const remAng = Math.abs(wrapAngleRad(goalYaw - sk.worldYaw));
          if (remDist < exitDist && remAng < exitAng) {
            sk.worldX = goalX;
            sk.worldZ = goalZ;
            sk.worldYaw = goalYaw;
            sk.isWalking = false;
          }
        }
        if (sk.isWalking) anyCrewWalking = true;
      } else if (dt > 0) {
        sk.walkBlend = Math.max(0, sk.walkBlend - dt * 7.0);
        if (dist < 0.04 && dAng < 0.06) {
          sk.worldX = goalX;
          sk.worldZ = goalZ;
          sk.worldYaw = goalYaw;
        }
      }
    }

    if (anyCrewWalking) {
      this.artilleryCycleTime = -1;
      this.artilleryHoldRemaining = 0;
    }

    const isCombat = !anyCrewWalking && this.artilleryCycleTime >= 0;
    const isHold = !anyCrewWalking && !isCombat && this.artilleryHoldRemaining > 0;
    let u = 0;
    if (isCombat) {
      u = THREE.MathUtils.clamp(this.artilleryCycleTime / Math.max(0.5, this.artilleryCycleDuration), 0, 1);
    } else if (isHold) {
      const holdElapsed = 0.65 - this.artilleryHoldRemaining;
      u = Math.min(0.14, (holdElapsed / 0.22) * 0.14);
    }

    const active = isCombat || isHold;
    let trayOpen = 0;
    let leverPull = 0;
    let doorOpen = 0;

    if (isCombat) {
      if (isM777) {
        // Right Operator pulls lever -> Robotic Tray_Arm lowers + Top-hinged Breech_Door swings UP open automatically
        if (u >= 0.06 && u < 0.15) leverPull = smooth01((u - 0.06) / 0.09);
        else if (u >= 0.15 && u < 0.75) leverPull = 1.0;
        else if (u >= 0.75 && u < 0.85) leverPull = 1.0 - smooth01((u - 0.75) / 0.10);

        if (u >= 0.08 && u < 0.18) trayOpen = smooth01((u - 0.08) / 0.10);
        else if (u >= 0.18 && u < 0.76) trayOpen = 1.0;
        else if (u >= 0.76 && u < 0.86) trayOpen = 1.0 - smooth01((u - 0.76) / 0.10);

        if (u >= 0.10 && u < 0.18) {
          doorOpen = smooth01((u - 0.10) / 0.08);
          if (u >= 0.175 && !this.artilleryVentedThisCycle) {
            this.artilleryVentedThisCycle = true;
            this.pendingEjectSlots.push(0);
          }
        } else if (u >= 0.18 && u < 0.77) {
          doorOpen = 1.0;
          if (!this.artilleryVentedThisCycle) {
            this.artilleryVentedThisCycle = true;
            this.pendingEjectSlots.push(0);
          }
        } else if (u >= 0.77 && u < 0.86) {
          doorOpen = 1.0 - smooth01((u - 0.77) / 0.09);
        }
      } else {
        if (u >= 0.14 && u < 0.24) {
          doorOpen = smooth01((u - 0.14) / 0.10);
          if (u >= 0.22 && !this.artilleryVentedThisCycle) {
            this.artilleryVentedThisCycle = true;
            this.pendingEjectSlots.push(0);
          }
        } else if (u >= 0.24 && u < 0.74) {
          doorOpen = 1.0;
          if (!this.artilleryVentedThisCycle) {
            this.artilleryVentedThisCycle = true;
            this.pendingEjectSlots.push(0);
          }
        } else if (u >= 0.74 && u < 0.85) {
          doorOpen = 1.0 - smooth01((u - 0.74) / 0.11);
        }
      }
    }

    if (this.breechDoorNode) {
      if (typeof this.breechDoorNode.userData?.openAngleX === 'number') {
        this.breechDoorNode.rotation.set(this.breechOpenAngleX * doorOpen, 0, 0);
      } else {
        this.breechDoorNode.rotation.set(0, this.breechOpenAngleY * doorOpen, 0);
      }
    }
    if (this.trayArmNode) {
      this.trayArmNode.quaternion.slerpQuaternions(this.trayStowQuat, this.trayOpenQuat, trayOpen);
    }
    if (this.trayLeverNode) {
      this.trayLeverNode.rotation.set(THREE.MathUtils.lerp(this.leverStowAngleX, this.leverEngagedAngleX, leverPull), 0, 0);
    }

    // Transform live articulated Tray_Shell_Socket & Tray_Lever_Socket into Turret_Yaw coordinates
    if (this.yawNode) {
      this.yawNode.updateMatrixWorld(true);
      this._m777InvYaw.copy(this.yawNode.matrixWorld).invert();
      this.yawNode.getWorldQuaternion(this._m777YawWorldInvQ).invert();
      if (this.breechHandleSocket) {
        this.breechHandleSocket.getWorldPosition(this._m777HandleSockYaw).applyMatrix4(this._m777InvYaw);
      }
      if (this.trayShellSocket && this.trayArmNode) {
        this.trayShellSocket.getWorldPosition(this._m777TraySockYaw).applyMatrix4(this._m777InvYaw);
        this.trayArmNode.getWorldQuaternion(this._m777TrayQuatYaw).premultiply(this._m777YawWorldInvQ).multiply(this._m777RotX90);
      }
      if (this.trayLeverSocket) {
        this.trayLeverSocket.getWorldPosition(this._m777LeverSockYaw).applyMatrix4(this._m777InvYaw);
      }
    }

    // Compute live M777 breech mouth, loading trough & chamber center in Turret_Yaw coordinates
    this._crewBore.set(0, -Math.sin(pitchAngle), Math.cos(pitchAngle)).normalize();
    this._m777BreechYaw.copy(this.basePitchPos).addScaledVector(this._crewBore, -0.34);
    this._m777TrayYaw.copy(this._m777BreechYaw).addScaledVector(this._crewBore, -0.20);
    this._m777ChamberYaw.copy(this._m777TrayYaw).addScaledVector(this._crewBore, 0.44);
    this._crewQuatB.setFromUnitVectors(UP, this._crewBore);

    const sEnv = smooth01(this.artilleryShotStartBlend);
    const prevSk = this.skinnedSoldier;
    try {
      for (const sk of this.skinnedSoldiers) {
        this.skinnedSoldier = sk;
        if (dt > 0) sk.breathPhase = (sk.breathPhase + dt * 2.1) % (Math.PI * 2);
        const breath = Math.sin(sk.breathPhase) * 0.006;
        if (sk.role === 'artillery_gunner') {
          this.applyArtilleryGunnerPose(sk, u, active, isCombat, sEnv, breath);
        } else if (sk.role === 'artillery_tray_op') {
          this.applyArtilleryTrayOpPose(sk, u, active, isCombat, sEnv, breath);
        } else if (sk.role === 'artillery_loader') {
          this.applyArtilleryLoaderPose(sk, u, active, sEnv, breath);
        } else if (sk.role === 'artillery_lanyard') {
          this.applyArtilleryLanyardPose(sk, u, active, sEnv, breath);
        }
      }
    } finally {
      this.skinnedSoldier = prevSk;
    }
  }

  private finishArtillerySoldierPose(
    sk: SkinnedSoldierRig,
    rootX: number,
    rootZ: number,
    rootYaw: number,
    hipsLiftY: number,
    spinePitch: number,
    spineYaw: number,
    headPitch: number,
    headYaw: number,
    handLYaw: THREE.Vector3,
    handRYaw: THREE.Vector3,
    curl: number,
    flinch: number,
    footLYaw: THREE.Vector3,
    footYawL: number,
    footPitchL: number,
    footRYaw: THREE.Vector3,
    footYawR: number,
    footPitchR: number,
    keepPlantedOnMinorOffset = false,
    keepHandROnShortStep = false,
  ): void {
    if (!sk.isWorldDecoupled) {
      sk.root.position.x = rootX;
      sk.root.position.z = rootZ;
      this.setSkinnedRootYaw(rootYaw);
      this.applySkinnedLoaderMocapPose(
        0.0,
        hipsLiftY,
        spinePitch,
        spineYaw,
        headPitch,
        headYaw,
        0,
        handLYaw,
        handRYaw,
        curl,
        flinch,
        {
          footL: footLYaw,
          yawL: footYawL,
          pitchL: footPitchL,
          footR: footRYaw,
          yawR: footYawR,
          pitchR: footPitchR,
          rootYaw,
          weight: 1.0,
        },
        0,
      );
      return;
    }

    const cosG = Math.cos(this.currentYaw);
    const sinG = Math.sin(this.currentYaw);
    const goalRootX = rootX * cosG + rootZ * sinG;
    const goalRootZ = -rootX * sinG + rootZ * cosG;
    const goalRootYaw = wrapAngleRad(rootYaw + this.currentYaw);

    this._gunRotHandL.set(handLYaw.x * cosG + handLYaw.z * sinG, handLYaw.y, -handLYaw.x * sinG + handLYaw.z * cosG);
    this._gunRotHandR.set(handRYaw.x * cosG + handRYaw.z * sinG, handRYaw.y, -handRYaw.x * sinG + handRYaw.z * cosG);
    this._gunRotFootL.set(footLYaw.x * cosG + footLYaw.z * sinG, footLYaw.y, -footLYaw.x * sinG + footLYaw.z * cosG);
    this._gunRotFootR.set(footRYaw.x * cosG + footRYaw.z * sinG, footRYaw.y, -footRYaw.x * sinG + footRYaw.z * cosG);
    let outFootYawL = wrapAngleRad(footYawL + this.currentYaw);
    let outFootYawR = wrapAngleRad(footYawR + this.currentYaw);
    let outFootPitchL = footPitchL;
    let outFootPitchR = footPitchR;

    const deltaDist = Math.hypot(goalRootX - sk.worldX, goalRootZ - sk.worldZ);
    let finalX = goalRootX;
    let finalZ = goalRootZ;
    let finalYaw = goalRootYaw;
    let outHipsY = hipsLiftY;
    let outSpinePitch = spinePitch;
    let outSpineYaw = spineYaw;
    let outHeadPitch = headPitch;
    let outHeadYaw = headYaw;
    let outCurl = curl;

    if (sk.walkBlend <= 0.001) {
      if (keepPlantedOnMinorOffset && deltaDist >= 0.04) {
        finalX = sk.worldX;
        finalZ = sk.worldZ;
        finalYaw = sk.worldYaw;
        const pCos = Math.cos(finalYaw);
        const pSin = Math.sin(finalYaw);
        this._gunRotFootL.set(finalX + pCos * 0.14, 0.133, finalZ - pSin * 0.14);
        this._gunRotFootR.set(finalX - pCos * 0.14, 0.133, finalZ + pSin * 0.14);
        outFootYawL = wrapAngleRad(finalYaw + 0.05);
        outFootYawR = wrapAngleRad(finalYaw - 0.05);
      }
    } else {
      const wb = smooth01(sk.walkBlend);
      finalX = THREE.MathUtils.lerp(goalRootX, sk.worldX, wb);
      finalZ = THREE.MathUtils.lerp(goalRootZ, sk.worldZ, wb);
      finalYaw = wrapAngleRad(goalRootYaw + wrapAngleRad(sk.worldYaw - goalRootYaw) * wb);

      const p = sk.stridePhase;
      const sL = Math.sin(p);
      const sR = -sL;
      const fwdX = Math.sin(finalYaw);
      const fwdZ = Math.cos(finalYaw);
      const leftX = Math.cos(finalYaw);
      const leftZ = -Math.sin(finalYaw);
      const liftL = Math.max(0, Math.cos(p)) * 0.11;
      const liftR = Math.max(0, -Math.cos(p)) * 0.11;

      this._walkFootL.set(
        finalX + leftX * 0.13 + fwdX * (sL * 0.22),
        0.133 + liftL,
        finalZ + leftZ * 0.13 + fwdZ * (sL * 0.22),
      );
      this._walkFootR.set(
        finalX - leftX * 0.13 + fwdX * (sR * 0.22),
        0.133 + liftR,
        finalZ - leftZ * 0.13 + fwdZ * (sR * 0.22),
      );
      this._walkHandL.set(
        finalX + leftX * 0.24 + fwdX * (0.14 - sL * 0.20),
        0.96 + Math.abs(sL) * 0.05,
        finalZ + leftZ * 0.24 + fwdZ * (0.14 - sL * 0.20),
      );
      this._walkHandR.set(
        finalX - leftX * 0.24 + fwdX * (0.14 - sR * 0.20),
        0.96 + Math.abs(sR) * 0.05,
        finalZ - leftZ * 0.24 + fwdZ * (0.14 - sR * 0.20),
      );

      this._gunRotFootL.lerp(this._walkFootL, wb);
      this._gunRotFootR.lerp(this._walkFootR, wb);
      this._gunRotHandL.lerp(this._walkHandL, wb);
      if (!(keepHandROnShortStep && deltaDist < 0.45)) {
        this._gunRotHandR.lerp(this._walkHandR, wb);
      }

      outHipsY = THREE.MathUtils.lerp(hipsLiftY, -0.02 + Math.abs(sL) * 0.035, wb);
      outSpinePitch = THREE.MathUtils.lerp(spinePitch, 0.08, wb);
      outSpineYaw = THREE.MathUtils.lerp(spineYaw, -sL * 0.10, wb);
      outHeadPitch = THREE.MathUtils.lerp(headPitch, 0, wb);
      outHeadYaw = THREE.MathUtils.lerp(headYaw, 0, wb);
      outCurl = THREE.MathUtils.lerp(curl, 0.35, wb);
      outFootYawL = wrapAngleRad(outFootYawL + wrapAngleRad(finalYaw - outFootYawL) * wb);
      outFootYawR = wrapAngleRad(outFootYawR + wrapAngleRad(finalYaw - outFootYawR) * wb);
      outFootPitchL = THREE.MathUtils.lerp(footPitchL, Math.max(0, -sL) * 0.28, wb);
      outFootPitchR = THREE.MathUtils.lerp(footPitchR, Math.max(0, -sR) * 0.28, wb);
    }

    sk.root.position.x = finalX;
    sk.root.position.z = finalZ;
    this.setSkinnedRootYaw(finalYaw);
    this.applySkinnedLoaderMocapPose(
      0.0,
      outHipsY,
      outSpinePitch,
      outSpineYaw,
      outHeadPitch,
      outHeadYaw,
      0,
      this._gunRotHandL,
      this._gunRotHandR,
      outCurl,
      flinch,
      {
        footL: this._gunRotFootL,
        yawL: outFootYawL,
        pitchL: outFootPitchL,
        footR: this._gunRotFootR,
        yawR: outFootYawR,
        pitchR: outFootPitchR,
        rootYaw: finalYaw,
        weight: 1.0,
      },
      0,
    );
  }

  private applyArtilleryGunnerPose(
    sk: SkinnedSoldierRig,
    u: number,
    active: boolean,
    _isCombat: boolean,
    sEnv: number,
    breath: number,
  ): void {
    const flinch = active && u < 0.08 ? Math.sin((u / 0.08) * Math.PI) * 0.05 * sEnv : 0;
    const isGroundStance = Boolean(this.trayArmNode);
    const brace = isGroundStance && active
      ? (u >= 0.90 ? smooth01((u - 0.90) / 0.10) : u < 0.10 ? (1.0 - smooth01(u / 0.10)) * sEnv : 0)
      : 0;

    let hipsLiftY = 0;
    let spinePitch = 0.24 + flinch;
    let spineYaw = 0.05;
    let headPitch = -0.04 + flinch * 0.5;
    let headYaw = 0.08;
    let footBaseY = sk.root.position.y + 0.14 + 0.133;
    let footL = this._skLegFootL;
    let footR = this._skLegFootR;

    if (isGroundStance) {
      // Real M777 Gunner stands on ground beside Left Traverse_Wheel & M137 Panoramic Sight (NO saddle seat!)
      const rootX = sk.basePosX + 0.06 * brace;
      const rootZ = sk.basePosZ - 0.04 * brace;
      hipsLiftY = -0.16 - 0.04 * brace + breath * 0.4;
      footBaseY = 0.133;
      const latCos = Math.cos(sk.baseYaw);
      const latSin = Math.sin(sk.baseYaw);
      footL.set(sk.basePosX + latCos * 0.16, footBaseY, sk.basePosZ - latSin * 0.16);
      footR.set(sk.basePosX - latCos * 0.16, footBaseY, sk.basePosZ + latSin * 0.16);
      spinePitch = 0.28 - 0.08 * brace + flinch;
      spineYaw = 0.05 + 0.22 * brace;
      headYaw = 0.08 + 0.28 * brace;

      this._skTargetHandL.copy(sk.sightGripPos);
      if (brace > 0.001) {
        this._skTargetHandL.set(
          THREE.MathUtils.lerp(sk.sightGripPos.x, rootX - 0.18, brace),
          THREE.MathUtils.lerp(sk.sightGripPos.y, 1.32, brace),
          THREE.MathUtils.lerp(sk.sightGripPos.z, rootZ + 0.14, brace),
        );
      }
      if (this.traverseWheelNode) {
        this._skTargetHandR.set(
          this.traverseWheelNode.position.x + this.crankOffsetX,
          this.traverseWheelNode.position.y + Math.cos(this.traverseWheelAngle) * this.crankRadius,
          this.traverseWheelNode.position.z + Math.sin(this.traverseWheelAngle) * this.crankRadius,
        );
      } else {
        this._skTargetHandR.set(0.664, 0.88, -0.08);
      }

      this.finishArtillerySoldierPose(
        sk,
        rootX,
        rootZ,
        sk.baseYaw,
        hipsLiftY,
        spinePitch,
        spineYaw,
        headPitch,
        headYaw,
        this._skTargetHandL,
        this._skTargetHandR,
        0.74,
        flinch,
        footL,
        sk.baseYaw + 0.04,
        0,
        footR,
        sk.baseYaw - 0.04,
        0,
        !active,
        true,
      );
      return;
    } else {
      const stand = sk.mocapStandLoad ?? sk.mocapKneelIdle;
      const baseHipsY = stand ? stand.hipsPos.y : 0.94;
      const seatHipsY = sk.seatHeight + 0.095;
      hipsLiftY = seatHipsY - baseHipsY + breath * 0.4;
      sk.root.position.x = sk.basePosX;
      sk.root.position.z = sk.basePosZ;
      this.setSkinnedRootYaw(sk.baseYaw);
      footL.set(sk.footPegL.x, footBaseY, sk.footPegL.z);
      footR.set(sk.footPegR.x, footBaseY, sk.footPegR.z);
      spinePitch = 0.16 + flinch;
    }

    // Left palm steadies M137 sight bracket (shields slightly on blast); Right palm tracks orbiting Traverse_Wheel crank!
    this._skTargetHandL.copy(sk.sightGripPos);
    if (brace > 0.001) {
      this._skTargetHandL.set(
        THREE.MathUtils.lerp(sk.sightGripPos.x, sk.root.position.x - 0.18, brace),
        THREE.MathUtils.lerp(sk.sightGripPos.y, 1.34, brace),
        THREE.MathUtils.lerp(sk.sightGripPos.z, sk.root.position.z + 0.14, brace),
      );
    }
    if (this.traverseWheelNode) {
      this._skTargetHandR.set(
        this.traverseWheelNode.position.x + this.crankOffsetX,
        this.traverseWheelNode.position.y + Math.cos(this.traverseWheelAngle) * this.crankRadius,
        this.traverseWheelNode.position.z + Math.sin(this.traverseWheelAngle) * this.crankRadius,
      );
    } else {
      this._skTargetHandR.set(0.649, 0.98, -0.06);
    }

    this.applySkinnedLoaderMocapPose(
      0.0,
      hipsLiftY,
      spinePitch,
      spineYaw,
      headPitch,
      headYaw,
      0,
      this._skTargetHandL,
      this._skTargetHandR,
      0.74,
      flinch,
      {
        footL,
        yawL: sk.baseYaw + 0.04,
        pitchL: 0,
        footR,
        yawR: sk.baseYaw - 0.04,
        pitchR: 0,
        rootYaw: sk.baseYaw,
        weight: 1.0,
      },
      0,
    );
  }

  private applyArtilleryTrayOpPose(
    sk: SkinnedSoldierRig,
    u: number,
    active: boolean,
    _isCombat: boolean,
    sEnv: number,
    breath: number,
  ): void {
    const brace = active
      ? (u >= 0.86 ? smooth01((u - 0.86) / 0.14) : u < 0.14 ? (1.0 - smooth01(u / 0.14)) * sEnv : 0)
      : 0;
    const flinch = active && u < 0.08 ? Math.sin((u / 0.08) * Math.PI) * 0.06 * sEnv : 0;

    const rootX = sk.basePosX - 0.10 * brace;
    const rootZ = sk.basePosZ - 0.08 * brace;
    const rootYaw = sk.baseYaw + 0.30 * brace;

    const latCos = Math.cos(rootYaw);
    const latSin = Math.sin(rootYaw);
    const fwdX = latSin;
    const fwdZ = latCos;
    const leftX = latCos;
    const leftZ = -latSin;
    const footBaseY = 0.133;
    const footL = this._skLegFootL.set(rootX + latCos * 0.14, footBaseY, rootZ - latSin * 0.14);
    const footR = this._skLegFootR.set(rootX - latCos * 0.14, footBaseY, rootZ + latSin * 0.14);

    // Right hand grips live Tray_Lever_Socket on the robotic loading-tray arm (`brace -> shields head/ears in front of shoulders`)
    const holdLeverX = this._m777LeverSockYaw.x;
    const holdLeverY = this._m777LeverSockYaw.y;
    const holdLeverZ = this._m777LeverSockYaw.z;
    const earLX = rootX + leftX * 0.16 + fwdX * 0.24;
    const earLY = 1.28;
    const earLZ = rootZ + leftZ * 0.16 + fwdZ * 0.24;
    const earRX = rootX - leftX * 0.16 + fwdX * 0.24;
    const earRY = 1.28;
    const earRZ = rootZ - leftZ * 0.16 + fwdZ * 0.24;

    this._skTargetHandR.set(
      THREE.MathUtils.lerp(holdLeverX, earRX, brace),
      THREE.MathUtils.lerp(holdLeverY, earRY, brace),
      THREE.MathUtils.lerp(holdLeverZ, earRZ, brace),
    );
    this._skTargetHandL.set(
      THREE.MathUtils.lerp(-0.44, earLX, brace),
      THREE.MathUtils.lerp(0.96 + breath, earLY, brace),
      THREE.MathUtils.lerp(-0.44, earLZ, brace),
    );

    const hipsLiftY = -0.10 - 0.06 * brace + breath * 0.4;
    const spinePitch = 0.20 + 0.16 * brace + flinch;
    const spineYaw = 0.04 - 0.28 * brace;
    const headYaw = -0.06 - 0.24 * brace;

    this.finishArtillerySoldierPose(
      sk,
      rootX,
      rootZ,
      rootYaw,
      hipsLiftY,
      spinePitch,
      spineYaw,
      0.04 + 0.10 * brace,
      headYaw,
      this._skTargetHandL,
      this._skTargetHandR,
      THREE.MathUtils.lerp(0.80, 0.55, brace),
      flinch,
      footL,
      rootYaw + 0.06,
      0,
      footR,
      rootYaw - 0.06,
      0,
      !active,
      false,
    );
  }

  private applyArtilleryLoaderPose(
    sk: SkinnedSoldierRig,
    u: number,
    active: boolean,
    sEnv: number,
    breath: number,
  ): void {
    const footBaseY = 0.133;
    const readyX = sk.basePosX;
    const readyZ = sk.basePosZ;
    const readyYaw = sk.baseYaw;

    // Convert Base_Static pallet / stand stations into Turret_Yaw local coordinates during fine traverse
    const cosNF = this.isSplitTraverse ? Math.cos(-this.fineYaw) : 1;
    const sinNF = this.isSplitTraverse ? Math.sin(-this.fineYaw) : 0;
    const toYawX = (bx: number, bz: number) => bx * cosNF + bz * sinNF;
    const toYawZ = (bx: number, bz: number) => -bx * sinNF + bz * cosNF;
    const fineDelta = this.isSplitTraverse ? -this.fineYaw : 0;

    this._baseLocalSeat.set(toYawX(sk.crateSeatPos.x, sk.crateSeatPos.z), sk.crateSeatPos.y, toYawZ(sk.crateSeatPos.x, sk.crateSeatPos.z));
    this._baseLocalCharge.set(toYawX(sk.chargeSeatPos.x, sk.chargeSeatPos.z), sk.chargeSeatPos.y, toYawZ(sk.chargeSeatPos.x, sk.chargeSeatPos.z));
    this._baseLocalStand.set(toYawX(sk.rammerStandPos.x, sk.rammerStandPos.z), sk.rammerStandPos.y, toYawZ(sk.rammerStandPos.x, sk.rammerStandPos.z));

    const palletX = toYawX(0.26, -0.92);
    const palletZ = toYawZ(0.26, -0.92);
    const palletYaw = 0.72 + fineDelta;
    const trayX = 0.16;
    const trayZ = -0.62;
    const standX = toYawX(0.24, -0.88);
    const standZ = toYawZ(0.24, -0.88);
    const standYaw = 0.38 + fineDelta;
    const ramYaw = -0.38;
    const chargeX = toYawX(0.30, -0.76);
    const chargeZ = toYawZ(0.30, -0.76);
    const chargeYaw = 0.50 + fineDelta;
    const pushStartX = 0.16;
    const pushStartZ = -0.68;
    const pushEndZ = -0.52;

    let rootX = readyX;
    let rootZ = readyZ;
    let rootYaw = readyYaw;
    let hipsLiftY = -0.06 + breath * 0.4;
    let spinePitch = 0.12 + breath * 1.2;
    let spineYaw = 0.04;
    let headPitch = 0.02;
    let headYaw = 0;
    let curl = 0.65;
    const flinch = active && u < 0.08 ? Math.sin((u / 0.08) * Math.PI) * 0.06 * sEnv : 0;

    const poleNode = this.rammerPoleNode;
    const chargeNode = this.propChargeNode;

    // Physical upright docked pose for Rammer_Pole inside Rammer_Stand socket (ZERO floating!)
    const standPos = this._baseLocalStand;
    this._skQuatA.setFromUnitVectors(Z_AXIS, UP);

    // Ready guard & Blast brace hand landmarks
    const guardLX = readyX + 0.14;
    const guardLY = 0.96 + breath;
    const guardLZ = readyZ + 0.34;
    const guardRX = readyX - 0.10;
    const guardRY = 0.94 + breath;
    const guardRZ = readyZ + 0.26;
    const braceLX = readyX + 0.14;
    const braceLY = 1.16;
    const braceLZ = readyZ + 0.32;
    const braceRX = readyX - 0.12;
    const braceRY = 1.14;
    const braceRZ = readyZ + 0.22;

    // Planted split-stance foot coordinates for Ramming Lunge & Propellant Palm Push (zero foot slide during push!)
    const ramFootLX = 0.30;
    const ramFootLZ = -0.66;
    const ramFootRX = 0.16;
    const ramFootRZ = -1.16;
    const pushFootLX = 0.28;
    const pushFootLZ = -0.50;
    const pushFootRX = 0.16;
    const pushFootRZ = -0.92;

    let useCustomFeet = false;
    let customFootLX = 0;
    let customFootLZ = 0;
    let customYawL = readyYaw + 0.06;
    let customPitchL = 0;
    let customFootRX = 0;
    let customFootRZ = 0;
    let customYawR = readyYaw - 0.06;
    let customPitchR = 0;

    // Precompute key prop & hand anchor landmarks to guarantee exact 0.000m endpoint continuity
    const crateTopY = this._baseLocalSeat.y + 0.32;
    const standGripLX = standPos.x;
    const standGripLY = standPos.y + 0.28;
    const standGripLZ = standPos.z;
    const standGripRX = standPos.x;
    const standGripRY = standPos.y + 0.14;
    const standGripRZ = standPos.z;

    // Shell base rests at _m777TrayYaw - 0.175*_crewBore -> Rammer_Pole bell face (+0.44) aligns at poleOffset = -0.615
    const ramStartPoleX = this._m777TrayYaw.x - this._crewBore.x * 0.615;
    const ramStartPoleY = this._m777TrayYaw.y - this._crewBore.y * 0.615;
    const ramStartPoleZ = this._m777TrayYaw.z - this._crewBore.z * 0.615;

    if (poleNode) {
      poleNode.visible = true;
      poleNode.position.copy(standPos);
      poleNode.quaternion.copy(this._skQuatA);
    }
    if (chargeNode) {
      chargeNode.visible = !active || u < 0.60 || u >= 0.86;
      chargeNode.position.copy(this._baseLocalCharge);
      chargeNode.quaternion.copy(sk.crateSeatQuat);
    }

    const setStdFootPair = (rx: number, rz: number, ryaw: number) => {
      const c = Math.cos(ryaw);
      const s = Math.sin(ryaw);
      this._skLegFootL.set(rx + c * 0.14, footBaseY, rz - s * 0.14);
      this._skLegFootR.set(rx - c * 0.14, footBaseY, rz + s * 0.14);
    };

    const setShellOrChargeHands = (pos: THREE.Vector3, axis: THREE.Vector3, sideYaw: number, gUp = 0.06, gDown = -0.02, wrap = 0.055) => {
      this._skVecC.set(Math.cos(sideYaw), 0, -Math.sin(sideYaw));
      this._skSidePerp.copy(this._skVecC).addScaledVector(axis, -this._skVecC.dot(axis));
      if (this._skSidePerp.lengthSq() > 1e-6) this._skSidePerp.normalize();
      this._skTargetHandL.copy(pos).addScaledVector(axis, gUp).addScaledVector(this._skSidePerp, wrap);
      this._skTargetHandR.copy(pos).addScaledVector(axis, gDown).addScaledVector(this._skSidePerp, -wrap);
    };

    if (!active) {
      if (sk.shell) {
        sk.shell.visible = true;
        sk.shell.position.copy(this._baseLocalSeat);
        sk.shell.quaternion.copy(sk.crateSeatQuat);
      }
      this._skTargetHandL.set(guardLX, guardLY, guardLZ);
      this._skTargetHandR.set(guardRX, guardRY, guardRZ);
    } else if (u < 0.06) {
      // Blast recovery (`0.00..0.06`): Rammer_Pole docked in Rammer_Stand; step into ready guard
      const rec = smooth01(u / 0.06);
      if (sk.shell) sk.shell.visible = false;
      rootX = THREE.MathUtils.lerp(readyX + 0.06 * sEnv, readyX, rec);
      rootZ = THREE.MathUtils.lerp(readyZ - 0.10 * sEnv, readyZ, rec);
      spinePitch = THREE.MathUtils.lerp(0.30 * sEnv, 0.12, rec) + flinch;
      spineYaw = THREE.MathUtils.lerp(-0.22 * sEnv, 0.04, rec);
      hipsLiftY = THREE.MathUtils.lerp(-0.14 * sEnv, -0.06, rec);
      const b = sEnv * (1 - rec);
      this._skTargetHandL.set(THREE.MathUtils.lerp(guardLX, braceLX, b), THREE.MathUtils.lerp(guardLY, braceLY, b), THREE.MathUtils.lerp(guardLZ, braceLZ, b));
      this._skTargetHandR.set(THREE.MathUtils.lerp(guardRX, braceRX, b), THREE.MathUtils.lerp(guardRY, braceRY, b), THREE.MathUtils.lerp(guardRZ, braceRZ, b));
    } else if (u < 0.14) {
      // Turn left, step closer & crouch to grip upright 155mm Crew_Shell on pallet Slot #0
      const t = smooth01((u - 0.06) / 0.08);
      if (sk.shell) {
        sk.shell.visible = true;
        sk.shell.position.copy(this._baseLocalSeat);
        sk.shell.quaternion.copy(sk.crateSeatQuat);
      }
      rootX = THREE.MathUtils.lerp(readyX, palletX, t);
      rootZ = THREE.MathUtils.lerp(readyZ, palletZ, t);
      rootYaw = THREE.MathUtils.lerp(readyYaw, palletYaw, t);
      hipsLiftY = THREE.MathUtils.lerp(-0.06, -0.32, t);
      spinePitch = THREE.MathUtils.lerp(0.12, 0.52, t);
      spineYaw = THREE.MathUtils.lerp(0.04, 0.10, t);
      curl = THREE.MathUtils.lerp(0.65, 0.84, t);
      setShellOrChargeHands(this._baseLocalSeat, UP, palletYaw + 0.10, 0.025, -0.02, 0.040);
      this._skTargetHandL.set(
        THREE.MathUtils.lerp(guardLX, this._skTargetHandL.x, t),
        THREE.MathUtils.lerp(guardLY, this._skTargetHandL.y, t),
        THREE.MathUtils.lerp(guardLZ, this._skTargetHandL.z, t),
      );
      this._skTargetHandR.set(
        THREE.MathUtils.lerp(guardRX, this._skTargetHandR.x, t),
        THREE.MathUtils.lerp(guardRY, this._skTargetHandR.y, t),
        THREE.MathUtils.lerp(guardRZ, this._skTargetHandR.z, t),
      );
    } else if (u < 0.18) {
      // Pure vertical +Y lift of 155mm shell out of ready pallet
      const t = smooth01((u - 0.14) / 0.04);
      rootX = palletX;
      rootZ = palletZ;
      rootYaw = palletYaw;
      hipsLiftY = THREE.MathUtils.lerp(-0.32, -0.16, t);
      spinePitch = THREE.MathUtils.lerp(0.52, 0.32, t);
      spineYaw = 0.10;
      curl = 0.84;
      this._crewShellPos.set(this._baseLocalSeat.x, THREE.MathUtils.lerp(this._baseLocalSeat.y, crateTopY, t), this._baseLocalSeat.z);
      if (sk.shell) {
        sk.shell.visible = true;
        sk.shell.position.copy(this._crewShellPos);
        sk.shell.quaternion.copy(sk.crateSeatQuat);
      }
      setShellOrChargeHands(this._crewShellPos, UP, palletYaw + 0.10, 0.025, -0.02, 0.040);
    } else if (u < 0.25) {
      // Step forward toward tray & physically seat 155mm shell onto lowered Tray_Arm U-trough!
      const t = smooth01((u - 0.18) / 0.07);
      rootX = THREE.MathUtils.lerp(palletX, trayX, t);
      rootZ = THREE.MathUtils.lerp(palletZ, trayZ, t);
      rootYaw = THREE.MathUtils.lerp(palletYaw, ramYaw, t);
      hipsLiftY = THREE.MathUtils.lerp(-0.16, -0.18, t);
      spinePitch = THREE.MathUtils.lerp(0.32, 0.34, t);
      spineYaw = THREE.MathUtils.lerp(0.10, -0.04, t);
      curl = 0.82;
      const arcY = Math.sin(t * Math.PI) * 0.08;
      this._crewShellPos.set(
        THREE.MathUtils.lerp(this._baseLocalSeat.x, this._m777TrayYaw.x, t),
        THREE.MathUtils.lerp(crateTopY, this._m777TrayYaw.y, t) + arcY,
        THREE.MathUtils.lerp(this._baseLocalSeat.z, this._m777TrayYaw.z, t),
      );
      if (sk.shell) {
        sk.shell.visible = true;
        sk.shell.position.copy(this._crewShellPos);
        sk.shell.quaternion.slerpQuaternions(sk.crateSeatQuat, this._crewQuatB, t);
      }
      this._skShellAxis.copy(UP).applyQuaternion(sk.shell ? sk.shell.quaternion : this._crewQuatB).normalize();
      setShellOrChargeHands(this._crewShellPos, this._skShellAxis, rootYaw + spineYaw, 0.025, -0.02, 0.040);
    } else if (u < 0.305) {
      // Hands release shell seated on Tray_Arm & grip upright Rammer_Pole docked in Rammer_Stand
      const raw = (u - 0.25) / 0.055;
      const t = 0.35 * raw + 0.65 * smooth01(raw);
      if (sk.shell) {
        sk.shell.visible = true;
        sk.shell.position.copy(this._m777TrayYaw);
        sk.shell.quaternion.copy(this._crewQuatB);
      }
      rootX = THREE.MathUtils.lerp(trayX, standX, t);
      rootZ = THREE.MathUtils.lerp(trayZ, standZ, t);
      rootYaw = THREE.MathUtils.lerp(ramYaw, standYaw, t);
      hipsLiftY = THREE.MathUtils.lerp(-0.18, -0.24, t);
      spinePitch = THREE.MathUtils.lerp(0.34, 0.38, t);
      spineYaw = THREE.MathUtils.lerp(-0.04, 0.04, t);
      setShellOrChargeHands(this._m777TrayYaw, this._crewBore, ramYaw - 0.04, 0.025, -0.02, 0.040);
      this._skTargetHandL.set(
        THREE.MathUtils.lerp(this._skTargetHandL.x, standGripLX, t),
        THREE.MathUtils.lerp(this._skTargetHandL.y, standGripLY, t),
        THREE.MathUtils.lerp(this._skTargetHandL.z, standGripLZ, t),
      );
      this._skTargetHandR.set(
        THREE.MathUtils.lerp(this._skTargetHandR.x, standGripRX, t),
        THREE.MathUtils.lerp(this._skTargetHandR.y, standGripRY, t),
        THREE.MathUtils.lerp(this._skTargetHandR.z, standGripRZ, t),
      );
    } else if (u < 0.36) {
      // Lift Rammer_Pole out of Rammer_Stand, step into planted split-stance & press bell cap flush against shell base!
      const raw = (u - 0.305) / 0.055;
      const t = 0.35 * raw + 0.65 * smooth01(raw);
      if (sk.shell) {
        sk.shell.visible = true;
        sk.shell.position.copy(this._m777TrayYaw);
        sk.shell.quaternion.copy(this._crewQuatB);
      }
      rootX = THREE.MathUtils.lerp(standX, readyX, t);
      rootZ = THREE.MathUtils.lerp(standZ, readyZ, t);
      rootYaw = THREE.MathUtils.lerp(standYaw, ramYaw, t);
      hipsLiftY = THREE.MathUtils.lerp(-0.24, -0.26, t);
      spinePitch = THREE.MathUtils.lerp(0.38, 0.44, t);
      spineYaw = THREE.MathUtils.lerp(0.04, -0.06, t);
      curl = 0.86;

      useCustomFeet = true;
      setStdFootPair(standX, standZ, standYaw);
      customFootLX = THREE.MathUtils.lerp(this._skLegFootL.x, ramFootLX, t);
      customFootLZ = THREE.MathUtils.lerp(this._skLegFootL.z, ramFootLZ, t);
      customYawL = THREE.MathUtils.lerp(standYaw + 0.06, ramYaw + 0.06, t);
      customFootRX = THREE.MathUtils.lerp(this._skLegFootR.x, ramFootRX, t);
      customFootRZ = THREE.MathUtils.lerp(this._skLegFootR.z, ramFootRZ, t);
      customYawR = THREE.MathUtils.lerp(standYaw - 0.06, ramYaw - 0.06, t);

      const pX = THREE.MathUtils.lerp(standPos.x, ramStartPoleX, t);
      const pY = THREE.MathUtils.lerp(standPos.y, ramStartPoleY, t);
      const pZ = THREE.MathUtils.lerp(standPos.z, ramStartPoleZ, t);
      this._skQuatB.setFromUnitVectors(Z_AXIS, this._crewBore);
      this._skQuatA.slerp(this._skQuatB, t);
      this._skVecB.copy(Z_AXIS).applyQuaternion(this._skQuatA).normalize();
      if (poleNode) {
        poleNode.position.set(pX, pY, pZ);
        poleNode.quaternion.copy(this._skQuatA);
      }
      const tL = THREE.MathUtils.lerp(0.28, 0.24, t);
      const tR = THREE.MathUtils.lerp(0.14, 0.06, t);
      this._skTargetHandL.set(pX + this._skVecB.x * tL, pY + this._skVecB.y * tL, pZ + this._skVecB.z * tL);
      this._skTargetHandR.set(pX + this._skVecB.x * tR, pY + this._skVecB.y * tR, pZ + this._skVecB.z * tR);
    } else if (u < 0.51) {
      // FULL-BODY POWERFUL RAMMING LUNGE (`0.36..0.46` forward drive, `0.46..0.51` pull-back) — BOTH FEET PLANTED!
      const isPush = u < 0.46;
      const stroke = isPush ? smooth01((u - 0.36) / 0.10) : 1.0 - smooth01((u - 0.46) / 0.05);
      const ramDist = 0.44 * stroke;
      if (sk.shell) {
        const shellT = isPush ? stroke : 1.0;
        sk.shell.visible = u < 0.45;
        this._crewShellPos.copy(this._m777TrayYaw).addScaledVector(this._crewBore, 0.44 * shellT);
        sk.shell.position.copy(this._crewShellPos);
        sk.shell.quaternion.copy(this._crewQuatB);
      }

      rootX = readyX - 0.02 * stroke;
      rootZ = readyZ + 0.26 * stroke;
      rootYaw = ramYaw;
      hipsLiftY = -0.26 - 0.04 * stroke;
      spinePitch = 0.44 + 0.10 * stroke;
      spineYaw = -0.06;
      curl = 0.88;

      useCustomFeet = true;
      customFootLX = ramFootLX;
      customFootLZ = ramFootLZ;
      customYawL = ramYaw + 0.06;
      customFootRX = ramFootRX;
      customFootRZ = ramFootRZ;
      customYawR = ramYaw - 0.06;
      customPitchR = 0.26 * stroke;

      const poleDist = ramDist - 0.615;
      const pX = this._m777TrayYaw.x + this._crewBore.x * poleDist;
      const pY = this._m777TrayYaw.y + this._crewBore.y * poleDist;
      const pZ = this._m777TrayYaw.z + this._crewBore.z * poleDist;
      this._skQuatB.setFromUnitVectors(Z_AXIS, this._crewBore);
      if (poleNode) {
        poleNode.position.set(pX, pY, pZ);
        poleNode.quaternion.copy(this._skQuatB);
      }
      this._skTargetHandL.set(pX + this._crewBore.x * 0.24, pY + this._crewBore.y * 0.24, pZ + this._crewBore.z * 0.24);
      this._skTargetHandR.set(pX + this._crewBore.x * 0.06, pY + this._crewBore.y * 0.06, pZ + this._crewBore.z * 0.06);
    } else if (u < 0.57) {
      // Smoothly dock Rammer_Pole back into Rammer_Stand & retract split-stance (`0.06u` mirror of pickup)
      const t = smooth01((u - 0.51) / 0.06);
      if (sk.shell) sk.shell.visible = false;
      rootX = THREE.MathUtils.lerp(readyX, standX, t);
      rootZ = THREE.MathUtils.lerp(readyZ, standZ, t);
      rootYaw = THREE.MathUtils.lerp(ramYaw, standYaw, t);
      hipsLiftY = THREE.MathUtils.lerp(-0.26, -0.24, t);
      spinePitch = THREE.MathUtils.lerp(0.44, 0.38, t);
      spineYaw = THREE.MathUtils.lerp(-0.06, 0.04, t);

      useCustomFeet = true;
      setStdFootPair(standX, standZ, standYaw);
      customFootLX = THREE.MathUtils.lerp(ramFootLX, this._skLegFootL.x, t);
      customFootLZ = THREE.MathUtils.lerp(ramFootLZ, this._skLegFootL.z, t);
      customYawL = THREE.MathUtils.lerp(ramYaw + 0.06, standYaw + 0.06, t);
      customFootRX = THREE.MathUtils.lerp(ramFootRX, this._skLegFootR.x, t);
      customFootRZ = THREE.MathUtils.lerp(ramFootRZ, this._skLegFootR.z, t);
      customYawR = THREE.MathUtils.lerp(ramYaw - 0.06, standYaw - 0.06, t);

      const pX = THREE.MathUtils.lerp(ramStartPoleX, standPos.x, t);
      const pY = THREE.MathUtils.lerp(ramStartPoleY, standPos.y, t);
      const pZ = THREE.MathUtils.lerp(ramStartPoleZ, standPos.z, t);
      this._skQuatB.setFromUnitVectors(Z_AXIS, this._crewBore);
      this._skQuatB.slerp(this._skQuatA, t);
      this._skVecB.copy(Z_AXIS).applyQuaternion(this._skQuatB).normalize();
      if (poleNode) {
        poleNode.position.set(pX, pY, pZ);
        poleNode.quaternion.copy(this._skQuatB);
      }
      const tL = THREE.MathUtils.lerp(0.24, 0.28, t);
      const tR = THREE.MathUtils.lerp(0.06, 0.14, t);
      this._skTargetHandL.set(pX + this._skVecB.x * tL, pY + this._skVecB.y * tL, pZ + this._skVecB.z * tL);
      this._skTargetHandR.set(pX + this._skVecB.x * tR, pY + this._skVecB.y * tR, pZ + this._skVecB.z * tR);
    } else if (u < 0.60) {
      // Reach right-forward (~0.15m) toward olive-yellow MACS Propellant_Charge & grip it cleanly with both hands
      const t = smooth01((u - 0.57) / 0.03);
      if (sk.shell) sk.shell.visible = false;
      rootX = THREE.MathUtils.lerp(standX, chargeX, t);
      rootZ = THREE.MathUtils.lerp(standZ, chargeZ, t);
      rootYaw = THREE.MathUtils.lerp(standYaw, chargeYaw, t);
      hipsLiftY = THREE.MathUtils.lerp(-0.24, -0.26, t);
      spinePitch = THREE.MathUtils.lerp(0.38, 0.42, t);
      spineYaw = THREE.MathUtils.lerp(0.04, 0.06, t);
      setShellOrChargeHands(this._baseLocalCharge, UP, chargeYaw + 0.06, 0.06, -0.02, 0.055);
      this._skTargetHandL.set(
        THREE.MathUtils.lerp(standGripLX, this._skTargetHandL.x, t),
        THREE.MathUtils.lerp(standGripLY, this._skTargetHandL.y, t),
        THREE.MathUtils.lerp(standGripLZ, this._skTargetHandL.z, t),
      );
      this._skTargetHandR.set(
        THREE.MathUtils.lerp(standGripRX, this._skTargetHandR.x, t),
        THREE.MathUtils.lerp(standGripRY, this._skTargetHandR.y, t),
        THREE.MathUtils.lerp(standGripRZ, this._skTargetHandR.z, t),
      );
    } else if (u < 0.67) {
      // Lift Propellant_Charge onto lowered Tray_Arm coaxially & step into charge-push split-stance (`0.07u`)
      const t = smooth01((u - 0.60) / 0.07);
      if (sk.shell) sk.shell.visible = false;
      rootX = THREE.MathUtils.lerp(chargeX, pushStartX, t);
      rootZ = THREE.MathUtils.lerp(chargeZ, pushStartZ, t);
      rootYaw = THREE.MathUtils.lerp(chargeYaw, ramYaw, t);
      hipsLiftY = THREE.MathUtils.lerp(-0.26, -0.22, t);
      spinePitch = THREE.MathUtils.lerp(0.42, 0.36, t);
      spineYaw = THREE.MathUtils.lerp(0.06, -0.04, t);

      useCustomFeet = true;
      setStdFootPair(chargeX, chargeZ, chargeYaw);
      customFootLX = THREE.MathUtils.lerp(this._skLegFootL.x, pushFootLX, t);
      customFootLZ = THREE.MathUtils.lerp(this._skLegFootL.z, pushFootLZ, t);
      customYawL = THREE.MathUtils.lerp(chargeYaw + 0.06, ramYaw + 0.06, t);
      customFootRX = THREE.MathUtils.lerp(this._skLegFootR.x, pushFootRX, t);
      customFootRZ = THREE.MathUtils.lerp(this._skLegFootR.z, pushFootRZ, t);
      customYawR = THREE.MathUtils.lerp(chargeYaw - 0.06, ramYaw - 0.06, t);

      const arcY = Math.sin(t * Math.PI) * 0.09;
      this._crewShellPos.set(
        THREE.MathUtils.lerp(this._baseLocalCharge.x, this._m777TrayYaw.x, t),
        THREE.MathUtils.lerp(this._baseLocalCharge.y, this._m777TrayYaw.y, t) + arcY,
        THREE.MathUtils.lerp(this._baseLocalCharge.z, this._m777TrayYaw.z, t),
      );
      if (chargeNode) {
        chargeNode.visible = true;
        chargeNode.position.copy(this._crewShellPos);
        chargeNode.quaternion.slerpQuaternions(sk.crateSeatQuat, this._crewQuatB, t);
      }
      // Left hand holds side (+0.055); Right hand slides smoothly across full t=0..1 behind live rear face (-0.12 along axis)
      this._skShellAxis.copy(UP).applyQuaternion(chargeNode ? chargeNode.quaternion : this._crewQuatB).normalize();
      setShellOrChargeHands(this._crewShellPos, this._skShellAxis, rootYaw + spineYaw, 0.06, -0.02, 0.055);
      this._skVecD.copy(this._crewShellPos).addScaledVector(this._skShellAxis, -0.12);
      this._skTargetHandR.lerp(this._skVecD, t);
    } else if (u < 0.74) {
      // FULL-BODY PALM PUSH OF PROPELLANT_CHARGE ALL THE WAY INTO BREECH (Right palm glued to rear face!)
      const s = smooth01((u - 0.67) / 0.07);
      if (sk.shell) sk.shell.visible = false;
      rootX = pushStartX;
      rootZ = pushStartZ + (pushEndZ - pushStartZ) * s;
      rootYaw = ramYaw;
      hipsLiftY = -0.22 - 0.06 * s;
      spinePitch = 0.36 + 0.14 * s;
      spineYaw = -0.04;
      curl = 0.42;

      useCustomFeet = true;
      customFootLX = pushFootLX;
      customFootLZ = pushFootLZ;
      customYawL = ramYaw + 0.06;
      customFootRX = pushFootRX;
      customFootRZ = pushFootRZ;
      customYawR = ramYaw - 0.06;
      customPitchR = 0.22 * s;

      const pushDist = 0.28 * s;
      this._crewShellPos.copy(this._m777TrayYaw).addScaledVector(this._crewBore, pushDist);
      if (chargeNode) {
        chargeNode.visible = u < 0.73;
        chargeNode.position.copy(this._crewShellPos);
        chargeNode.quaternion.copy(this._crewQuatB);
      }
      // Right palm stays physically flush on rear base of Propellant_Charge (-0.12 along bore); Left guides beside breech mouth
      this._skTargetHandR.copy(this._crewShellPos).addScaledVector(this._crewBore, -0.12);
      const guideDist = Math.min(0.14, pushDist);
      this._skVecC.copy(this._m777TrayYaw).addScaledVector(this._crewBore, guideDist);
      this._skVecD.set(Math.cos(ramYaw - 0.04), 0, -Math.sin(ramYaw - 0.04)).addScaledVector(this._crewBore, -0.0);
      this._skSidePerp.copy(this._skVecD).addScaledVector(this._crewBore, -this._skVecD.dot(this._crewBore)).normalize();
      this._skTargetHandL.copy(this._skVecC).addScaledVector(this._crewBore, 0.06 * (1 - s)).addScaledVector(this._skSidePerp, 0.055 + 0.03 * s);
    } else if (u < 0.82) {
      // Smoothly withdraw hands clear of tray before Tray_Arm lifts & step cleanly back to ready stance (`0.08u`)
      const t = smooth01((u - 0.74) / 0.08);
      if (sk.shell) sk.shell.visible = false;
      rootX = THREE.MathUtils.lerp(pushStartX, readyX, t);
      rootZ = THREE.MathUtils.lerp(pushEndZ, readyZ, t);
      rootYaw = THREE.MathUtils.lerp(ramYaw, readyYaw, t);
      hipsLiftY = THREE.MathUtils.lerp(-0.28, -0.06, t);
      spinePitch = THREE.MathUtils.lerp(0.50, 0.12, t);
      spineYaw = THREE.MathUtils.lerp(-0.04, 0.04, t);

      useCustomFeet = true;
      setStdFootPair(readyX, readyZ, readyYaw);
      customFootLX = THREE.MathUtils.lerp(pushFootLX, this._skLegFootL.x, t);
      customFootLZ = THREE.MathUtils.lerp(pushFootLZ, this._skLegFootL.z, t);
      customYawL = THREE.MathUtils.lerp(ramYaw + 0.06, readyYaw + 0.06, t);
      customFootRX = THREE.MathUtils.lerp(pushFootRX, this._skLegFootR.x, t);
      customFootRZ = THREE.MathUtils.lerp(pushFootRZ, this._skLegFootR.z, t);
      customYawR = THREE.MathUtils.lerp(ramYaw - 0.06, readyYaw - 0.06, t);

      this._skVecC.copy(this._m777TrayYaw).addScaledVector(this._crewBore, 0.14);
      this._skVecD.set(Math.cos(ramYaw - 0.04), 0, -Math.sin(ramYaw - 0.04));
      this._skSidePerp.copy(this._skVecD).addScaledVector(this._crewBore, -this._skVecD.dot(this._crewBore)).normalize();
      const endLX = this._skVecC.x + this._skSidePerp.x * 0.085;
      const endLY = this._skVecC.y + this._skSidePerp.y * 0.085;
      const endLZ = this._skVecC.z + this._skSidePerp.z * 0.085;
      const endRX = this._m777TrayYaw.x + this._crewBore.x * (0.28 - 0.12);
      const endRY = this._m777TrayYaw.y + this._crewBore.y * (0.28 - 0.12);
      const endRZ = this._m777TrayYaw.z + this._crewBore.z * (0.28 - 0.12);
      this._skTargetHandL.set(THREE.MathUtils.lerp(endLX, guardLX, t), THREE.MathUtils.lerp(endLY, guardLY, t), THREE.MathUtils.lerp(endLZ, guardLZ, t));
      this._skTargetHandR.set(THREE.MathUtils.lerp(endRX, guardRX, t), THREE.MathUtils.lerp(endRY, guardRY, t), THREE.MathUtils.lerp(endRZ, guardRZ, t));
    } else if (u < 0.86) {
      // Hold clear ready stance while TrayOp raises Tray_Arm & Breech_Door auto-closes
      if (sk.shell) sk.shell.visible = false;
      this._skTargetHandL.set(guardLX, guardLY, guardLZ);
      this._skTargetHandR.set(guardRX, guardRY, guardRZ);
    } else {
      // Clear firing brace (`Image 6`): step back & raise guard hands, ending seamlessly at u=0.00!
      const bt = smooth01((u - 0.86) / 0.14);
      if (sk.shell) sk.shell.visible = false;
      rootX = readyX + 0.06 * bt;
      rootZ = readyZ - 0.10 * bt;
      hipsLiftY = -0.06 - 0.08 * bt;
      spinePitch = 0.12 + 0.18 * bt;
      spineYaw = 0.04 - 0.26 * bt;
      this._skTargetHandL.set(THREE.MathUtils.lerp(guardLX, braceLX, bt), THREE.MathUtils.lerp(guardLY, braceLY, bt), THREE.MathUtils.lerp(guardLZ, braceLZ, bt));
      this._skTargetHandR.set(THREE.MathUtils.lerp(guardRX, braceRX, bt), THREE.MathUtils.lerp(guardRY, braceRY, bt), THREE.MathUtils.lerp(guardRZ, braceRZ, bt));
    }

    if (useCustomFeet) {
      this._skLegFootL.set(customFootLX, footBaseY, customFootLZ);
      this._skLegFootR.set(customFootRX, footBaseY, customFootRZ);
    } else {
      setStdFootPair(rootX, rootZ, rootYaw);
      customYawL = rootYaw + 0.06;
      customYawR = rootYaw - 0.06;
    }

    this.finishArtillerySoldierPose(
      sk,
      rootX,
      rootZ,
      rootYaw,
      hipsLiftY,
      spinePitch,
      spineYaw,
      headPitch,
      headYaw,
      this._skTargetHandL,
      this._skTargetHandR,
      curl,
      flinch,
      this._skLegFootL,
      customYawL,
      customPitchL,
      this._skLegFootR,
      customYawR,
      customPitchR,
      !active,
      false,
    );
  }

  private applyArtilleryLanyardPose(
    sk: SkinnedSoldierRig,
    u: number,
    active: boolean,
    sEnv: number,
    breath: number,
  ): void {
    const deckY = 0;
    const footBaseY = deckY + 0.133;
    const readyX = sk.basePosX;
    const readyZ = sk.basePosZ;
    const readyYaw = sk.baseYaw;

    // Ready slack handle pt vs peak yank pullback pt (~0.55m crisp pull stroke on Character Right into u=1.00 launch!)
    const hReadyX = -0.52;
    const hReadyY = deckY + 0.92;
    const hReadyZ = -0.72;
    const hYankX = -0.94;
    const hYankY = deckY + 0.90;
    const hYankZ = -0.90;
    const lReadyX = -0.42;
    const lReadyY = deckY + 0.96;
    const lReadyZ = -0.76;
    const lEarX = -0.46;
    const lEarY = deckY + 1.34;
    const lEarZ = -0.82;

    let rootX = readyX;
    let rootZ = readyZ;
    let rootYaw = readyYaw;
    let spinePitch = 0.12 + breath;
    let spineYaw = 0.05;
    let headPitch = 0.02;
    let headYaw = -0.05;
    let curl = 0.72;
    const flinch = active && u < 0.08 ? Math.sin((u / 0.08) * Math.PI) * 0.06 * sEnv : 0;

    if (!active) {
      this._skTargetHandL.set(lReadyX, lReadyY + breath, lReadyZ);
      this._skTargetHandR.set(hReadyX, hReadyY + breath, hReadyZ);
    } else if (u < 0.14) {
      // Seamless continuation from peak yank at u=1.00 back into attentive ready grip
      const rec = smooth01(u / 0.14);
      const blendL = rec * sEnv + (1 - sEnv);
      rootX = THREE.MathUtils.lerp(readyX - 0.07 * sEnv, readyX, rec);
      rootZ = THREE.MathUtils.lerp(readyZ - 0.07 * sEnv, readyZ, rec);
      rootYaw = THREE.MathUtils.lerp(readyYaw - 0.18 * sEnv, readyYaw, rec);
      spinePitch = THREE.MathUtils.lerp(-0.10 * sEnv, 0.12, rec) + flinch;
      spineYaw = THREE.MathUtils.lerp(-0.46 * sEnv, 0.05, rec);
      this._skTargetHandL.set(
        THREE.MathUtils.lerp(lEarX, lReadyX, blendL),
        THREE.MathUtils.lerp(lEarY, lReadyY, blendL),
        THREE.MathUtils.lerp(lEarZ, lReadyZ, blendL),
      );
      this._skTargetHandR.set(
        THREE.MathUtils.lerp(hYankX, hReadyX, blendL),
        THREE.MathUtils.lerp(hYankY, hReadyY, blendL),
        THREE.MathUtils.lerp(hYankZ, hReadyZ, blendL),
      );
    } else if (u < 0.86) {
      this._skTargetHandL.set(lReadyX, lReadyY + breath, lReadyZ);
      this._skTargetHandR.set(hReadyX, hReadyY + breath, hReadyZ);
    } else if (u < 0.92) {
      // Take slack tight right as Breech_Door locks shut
      const t = smooth01((u - 0.86) / 0.06);
      spinePitch = THREE.MathUtils.lerp(0.12, 0.16, t);
      spineYaw = THREE.MathUtils.lerp(0.05, 0.10, t);
      this._skTargetHandL.set(
        THREE.MathUtils.lerp(lReadyX, lReadyX - 0.02, t),
        THREE.MathUtils.lerp(lReadyY, deckY + 1.08, t),
        THREE.MathUtils.lerp(lReadyZ, lReadyZ - 0.03, t),
      );
      this._skTargetHandR.set(
        THREE.MathUtils.lerp(hReadyX, hReadyX - 0.02, t),
        THREE.MathUtils.lerp(hReadyY, hReadyY - 0.02, t),
        THREE.MathUtils.lerp(hReadyZ, hReadyZ - 0.02, t),
      );
    } else {
      // Explosive lanyard yank peaking at u=1.00 = immediate shot launch!
      const yt = smooth01((u - 0.92) / 0.08);
      rootX = THREE.MathUtils.lerp(readyX, readyX - 0.07, yt);
      rootZ = THREE.MathUtils.lerp(readyZ, readyZ - 0.07, yt);
      rootYaw = THREE.MathUtils.lerp(readyYaw, readyYaw - 0.18, yt);
      spinePitch = THREE.MathUtils.lerp(0.16, -0.10, yt);
      spineYaw = THREE.MathUtils.lerp(0.10, -0.46, yt);
      headYaw = THREE.MathUtils.lerp(-0.05, 0.14, yt);
      curl = 0.85;
      this._skTargetHandL.set(
        THREE.MathUtils.lerp(lReadyX - 0.02, lEarX, yt),
        THREE.MathUtils.lerp(deckY + 1.08, lEarY, yt),
        THREE.MathUtils.lerp(lReadyZ - 0.03, lEarZ, yt),
      );
      this._skTargetHandR.set(
        THREE.MathUtils.lerp(hReadyX - 0.02, hYankX, yt),
        THREE.MathUtils.lerp(hReadyY - 0.02, hYankY, yt),
        THREE.MathUtils.lerp(hReadyZ - 0.02, hYankZ, yt),
      );
    }

    const latCos = Math.cos(rootYaw);
    const latSin = Math.sin(rootYaw);
    const footL = this._skLegFootL.set(rootX + latCos * 0.14, footBaseY, rootZ - latSin * 0.14);
    const footR = this._skLegFootR.set(rootX - latCos * 0.15, footBaseY, rootZ + latSin * 0.15);
    this.finishArtillerySoldierPose(
      sk,
      rootX,
      rootZ,
      rootYaw,
      -0.04 + breath * 0.5,
      spinePitch,
      spineYaw,
      headPitch,
      headYaw,
      this._skTargetHandL,
      this._skTargetHandR,
      curl,
      flinch,
      footL,
      rootYaw + 0.05,
      0,
      footR,
      rootYaw - 0.12,
      0,
      !active,
      false,
    );
  }

  private updateM777LanyardGeometry(): void {
    if (!this.yawNode || !this.lanyardCordNode || !this.breechLanyardLug) return;
    const lanyardSk = this.skinnedSoldiers.find((s) => s.role === 'artillery_lanyard');
    const handBone = lanyardSk?.bones.get('mixamorigRightHand')?.bone;
    if (!handBone) return;

    this.root.updateMatrixWorld(true);
    this._m777InvYaw.copy(this.yawNode.matrixWorld).invert();
    this.breechLanyardLug.getWorldPosition(this._m777LugYaw).applyMatrix4(this._m777InvYaw);
    handBone.getWorldPosition(this._m777HandleYaw).applyMatrix4(this._m777InvYaw);

    this._m777CordDir.subVectors(this._m777HandleYaw, this._m777LugYaw);
    const dist = Math.max(0.05, this._m777CordDir.length());
    this._m777CordDir.divideScalar(dist);

    this.lanyardCordNode.position.copy(this._m777LugYaw);
    this.lanyardCordNode.quaternion.setFromUnitVectors(Z_AXIS, this._m777CordDir);
    this.lanyardCordNode.scale.set(1, 1, dist);

    if (this.lanyardHandleNode) {
      this.lanyardHandleNode.position.copy(this._m777HandleYaw);
      this._skVecB.crossVectors(UP, this._m777CordDir);
      if (this._skVecB.lengthSq() < 1e-6) this._skVecB.set(1, 0, 0);
      else this._skVecB.normalize();
      this.lanyardHandleNode.quaternion.setFromUnitVectors(Z_AXIS, this._skVecB);
    }
  }

  private updateSkinnedSoldier(dt: number): void {
    const sk = this.skinnedSoldier;
    if (!sk) return;

    if (sk.role === 'remote_operator') {
      sk.breathPhase = (sk.breathPhase + dt * 2.2) % (Math.PI * 2);
      if (sk.buttonPressTimer > 0) sk.buttonPressTimer = Math.max(0, sk.buttonPressTimer - dt);
      const breath = Math.sin(sk.breathPhase);
      const pressEnv = sk.buttonPressTimer > 0 ? Math.sin((sk.buttonPressTimer / 0.28) * Math.PI) : 0;
      const bones = sk.skinnedMesh.skeleton.bones;
      for (let i = 0; i < bones.length; i++) {
        bones[i]!.quaternion.copy(sk.baseStandQuats[i]!);
      }
      const hips = sk.bones.get('mixamorigHips')?.bone;
      if (hips) hips.position.set(sk.baseStandHipsPos.x, sk.baseStandHipsPos.y + breath * 0.006, sk.baseStandHipsPos.z);

      if (sk.standIdxSpine >= 0) {
        this._skQuatA.setFromAxisAngle(RIGHT_AXIS, breath * 0.018 + pressEnv * 0.05);
        bones[sk.standIdxSpine]!.quaternion.multiply(this._skQuatA);
      }
      if (sk.standIdxHead >= 0) {
        this._skQuatA.setFromAxisAngle(RIGHT_AXIS, breath * -0.015 + pressEnv * 0.06);
        bones[sk.standIdxHead]!.quaternion.multiply(this._skQuatA);
      }
      if (sk.standIdxArmR >= 0) {
        this._skQuatA.setFromAxisAngle(RIGHT_AXIS, pressEnv * 0.14);
        bones[sk.standIdxArmR]!.quaternion.multiply(this._skQuatA);
      }
      if (sk.standIdxForeR >= 0) {
        this._skQuatA.setFromAxisAngle(RIGHT_AXIS, -pressEnv * 0.12);
        bones[sk.standIdxForeR]!.quaternion.multiply(this._skQuatA);
      }
      return;
    }

    if (sk.cycleTime >= 0) {
      sk.cycleTime += dt;
      if (sk.shotStartBlend < 1.0) {
        sk.shotStartBlend = Math.min(1.0, sk.shotStartBlend + dt / 0.12);
      }
      const u = sk.cycleTime / sk.cycleDuration;
      if (u >= 1.0) {
        sk.cycleTime = -1;
        sk.shotStartBlend = 1.0;
        sk.duckHoldRemaining = 0.75;
        sk.idleBlend = 0;
        this.applySkinnedLoaderCyclePose(1.0);
      } else {
        this.applySkinnedLoaderCyclePose(u);
      }
    } else if (sk.duckHoldRemaining > 0) {
      sk.duckHoldRemaining = Math.max(0, sk.duckHoldRemaining - dt);
      const holdElapsed = 0.75 - sk.duckHoldRemaining;
      const holdU = Math.min(0.06, (holdElapsed / 0.12) * 0.06);
      this.applySkinnedLoaderCyclePose(holdU);
    } else if (sk.idleBlend < 1.0) {
      sk.idleBlend = Math.min(1.0, sk.idleBlend + dt / 0.45);
      this.applySkinnedLoaderIdleBlend(smooth01(sk.idleBlend));
    } else {
      sk.breathPhase = (sk.breathPhase + dt * 2.1) % (Math.PI * 2);
      this.applySkinnedLoaderRestPose(Math.sin(sk.breathPhase) * 0.006);
    }
  }

  private skSetBoneWorldDelta(name: string, rx: number, ry: number, rz: number): void {
    const sk = this.skinnedSoldier;
    if (!sk) return;
    const m = sk.bones.get(name);
    if (!m) return;
    this._skEuler.set(rx, ry, rz, 'YXZ');
    this._skQuatA.setFromEuler(this._skEuler);
    const wq = sk.worldQuat.get(name)!.multiplyQuaternions(this._skQuatA, m.bindQuat).normalize();
    if (m.parentName) {
      const pq = sk.worldQuat.get(m.parentName)!;
      const pp = sk.worldPos.get(m.parentName)!;
      m.bone.quaternion.copy(pq).invert().multiply(wq).normalize();
      sk.worldPos.get(name)!.copy(m.restTrans).applyQuaternion(pq).add(pp);
    } else {
      m.bone.quaternion.copy(wq);
    }
  }

  private skPropagateChild(name: string): void {
    const sk = this.skinnedSoldier;
    if (!sk) return;
    const m = sk.bones.get(name);
    if (!m || !m.parentName) return;
    const pq = sk.worldQuat.get(m.parentName)!;
    const pp = sk.worldPos.get(m.parentName)!;
    sk.worldPos.get(name)!.copy(m.restTrans).applyQuaternion(pq).add(pp);
    sk.worldQuat.get(name)!.multiplyQuaternions(pq, m.restQuat).normalize();
    m.bone.quaternion.copy(m.restQuat);
  }

  private skSolveTwoBoneIK(
    rootPos: THREE.Vector3,
    targetPos: THREE.Vector3,
    L1: number,
    L2: number,
    poleDir: THREE.Vector3,
    outMid: THREE.Vector3,
    outPoleOrtho?: THREE.Vector3,
  ): void {
    this._skVecA.subVectors(targetPos, rootPos);
    const rawD = Math.max(1e-4, this._skVecA.length());
    this._skVecA.divideScalar(rawD);
    const minD = Math.abs(L1 - L2) + 0.012;
    const hardMax = L1 + L2 - 0.014;
    const softZone = 0.085;
    const softStart = hardMax - softZone;
    const dClamped = Math.max(rawD, minD);
    const d = dClamped > softStart ? softStart + softZone * Math.tanh((dClamped - softStart) / softZone) : dClamped;
    const cosA = THREE.MathUtils.clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

    this._skVecB.copy(poleDir).addScaledVector(this._skVecA, -poleDir.dot(this._skVecA));
    if (this._skVecB.lengthSq() < 1e-6) this._skVecB.set(0, 0, 1).addScaledVector(this._skVecA, -this._skVecA.z);
    this._skVecB.normalize();
    if (outPoleOrtho) outPoleOrtho.copy(this._skVecB);

    outMid.copy(rootPos).addScaledVector(this._skVecA, cosA * L1).addScaledVector(this._skVecB, sinA * L1);
  }

  private skAimBoneBasis(name: string, u0: THREE.Vector3, hint0: THREE.Vector3, u1: THREE.Vector3, hint1: THREE.Vector3): void {
    const sk = this.skinnedSoldier;
    if (!sk) return;
    const m = sk.bones.get(name);
    if (!m) return;
    if (m.parentName) {
      const pq = sk.worldQuat.get(m.parentName)!;
      const pp = sk.worldPos.get(m.parentName)!;
      sk.worldPos.get(name)!.copy(m.restTrans).applyQuaternion(pq).add(pp);
    }

    this._skU0.copy(u0).normalize();
    this._skR0.copy(hint0).addScaledVector(this._skU0, -this._skU0.dot(hint0));
    if (this._skR0.lengthSq() < 1e-6) this._skR0.set(0, 0, 1).addScaledVector(this._skU0, -this._skU0.z);
    this._skR0.normalize();
    this._skF0.crossVectors(this._skU0, this._skR0).normalize();

    this._skU1.copy(u1).normalize();
    this._skR1.copy(hint1).addScaledVector(this._skU1, -this._skU1.dot(hint1));
    if (this._skR1.lengthSq() < 1e-6) this._skR1.set(0, 0, 1).addScaledVector(this._skU1, -this._skU1.z);
    this._skR1.normalize();
    this._skF1.crossVectors(this._skU1, this._skR1).normalize();

    this._skMat0.makeBasis(this._skU0, this._skR0, this._skF0);
    this._skMat1.makeBasis(this._skU1, this._skR1, this._skF1);
    this._skMat1.multiply(this._skMat0.transpose());
    this._skQuatB.setFromRotationMatrix(this._skMat1).normalize();

    const wq = sk.worldQuat.get(name)!.multiplyQuaternions(this._skQuatB, m.bindQuat).normalize();
    if (m.parentName) {
      m.bone.quaternion.copy(sk.worldQuat.get(m.parentName)!).invert().multiply(wq).normalize();
    } else {
      m.bone.quaternion.copy(wq);
    }
  }

  private applySkinnedLoaderPose(
    hipsY: number,
    hipsYaw: number,
    torsoPitch: number,
    torsoYaw: number,
    headPitch: number,
    headYaw: number,
    kneelFactor: number,
    handLYawPt: THREE.Vector3 | null,
    handRYawPt: THREE.Vector3 | null,
    earCoverBlend: number,
    fingerCurl: number,
    shrug: number,
  ): void {
    const sk = this.skinnedSoldier;
    if (!sk) return;

    const hipsM = sk.bones.get('mixamorigHips')!;
    hipsM.bone.position.set(0, hipsY, -0.04 * kneelFactor);
    sk.worldPos.get('mixamorigHips')!.set(0, hipsY, -0.04 * kneelFactor);

    const sp = torsoPitch * 0.34;
    const sy = torsoYaw * 0.28;
    this.skSetBoneWorldDelta('mixamorigHips', sp * 0.55, hipsYaw, 0);
    this.skSetBoneWorldDelta('mixamorigSpine', sp, hipsYaw + sy, 0);
    this.skSetBoneWorldDelta('mixamorigSpine1', sp, hipsYaw + sy * 1.4, 0);
    this.skSetBoneWorldDelta('mixamorigSpine2', sp * 0.9, hipsYaw + sy * 1.7, 0);
    this.skSetBoneWorldDelta('mixamorigNeck', headPitch * 0.35, hipsYaw + torsoYaw * 0.65 + headYaw * 0.35, 0);
    this.skSetBoneWorldDelta('mixamorigHead', headPitch * 0.65, hipsYaw + torsoYaw * 0.70 + headYaw * 0.65, 0);
    this.skSetBoneWorldDelta('mixamorigLeftShoulder', 0.14 * shrug, 0.14 * shrug, -0.06 - 0.10 * shrug);
    this.skSetBoneWorldDelta('mixamorigRightShoulder', 0.14 * shrug, -0.14 * shrug, 0.06 + 0.10 * shrug);

    // Solve both legs cleanly grounded on deck (`footPivot = hipsYaw * 0.85` keeps feet aligned under rotated pelvis)
    const stanceYaw = hipsYaw * 0.85;
    for (const [upN, legN, footN, toeN, uDir, lDir, fDir, baseFx, baseFy, baseFz, poleY, toePitch, sSign] of [
      [
        'mixamorigLeftUpLeg',
        'mixamorigLeftLeg',
        'mixamorigLeftFoot',
        'mixamorigLeftToeBase',
        sk.bindDirs.upLegL,
        sk.bindDirs.legL,
        sk.bindDirs.footL,
        0.145,
        THREE.MathUtils.lerp(0.132, 0.115, kneelFactor),
        THREE.MathUtils.lerp(0.02, -0.36, kneelFactor),
        THREE.MathUtils.lerp(0.25, -0.35, kneelFactor),
        -0.72 * kneelFactor,
        1,
      ],
      [
        'mixamorigRightUpLeg',
        'mixamorigRightLeg',
        'mixamorigRightFoot',
        'mixamorigRightToeBase',
        sk.bindDirs.upLegR,
        sk.bindDirs.legR,
        sk.bindDirs.footR,
        -0.145,
        0.132,
        THREE.MathUtils.lerp(0.04, 0.24, kneelFactor),
        0.32,
        0,
        -1,
      ],
    ] as const) {
      this.skPropagateChild(upN);
      const upPos = sk.worldPos.get(upN)!;
      const footTgt = (sSign > 0 ? this._skFootL : this._skFootR).set(baseFx, baseFy, baseFz);
      footTgt.applyAxisAngle(UP, stanceYaw);
      this._skPole.set(sSign * 0.15, poleY, 0.94).applyAxisAngle(UP, stanceYaw).normalize();
      this.skSolveTwoBoneIK(upPos, footTgt, sk.lengths.thigh, sk.lengths.shin, this._skPole, this._skMid);

      this._skVecC.subVectors(this._skMid, upPos).normalize();
      this._skVecD.subVectors(footTgt, this._skMid).normalize();
      this._skHint.set(sSign * 0.12, 0, 1).applyAxisAngle(UP, stanceYaw).normalize();
      this.skAimBoneBasis(upN, uDir, this._skVecB.set(0, 0, 1), this._skVecC, this._skHint);
      this.skAimBoneBasis(legN, lDir, this._skVecB.set(0, 0, 1), this._skVecD, this._skPole);

      this._skVecC.set(0, -0.78, 0.62).applyAxisAngle(RIGHT_AXIS, toePitch).applyAxisAngle(UP, stanceYaw).normalize();
      this._skHint.set(-sSign, 0, 0).applyAxisAngle(UP, stanceYaw).normalize();
      this.skAimBoneBasis(footN, fDir, this._skVecB.set(-sSign, 0, 0), this._skVecC, this._skHint);
      const toeB = sk.bones.get(toeN);
      if (toeB) {
        this.skPropagateChild(toeN);
        this.skSetBoneWorldDelta(toeN, toePitch * 0.4, stanceYaw, 0);
      }
    }

    // Solve both arms: blend between Turret_Yaw-converted shell/crate grip and live Head bone earcup positions
    const headPos = sk.worldPos.get('mixamorigHead')!;
    const headQuat = sk.worldQuat.get('mixamorigHead')!;

    for (const [armN, foreN, handN, aDir, fDir, yawPt, earOffsetX, sSign] of [
      ['mixamorigLeftArm', 'mixamorigLeftForeArm', 'mixamorigLeftHand', sk.bindDirs.armL, sk.bindDirs.foreL, handLYawPt, 0.148, 1],
      ['mixamorigRightArm', 'mixamorigRightForeArm', 'mixamorigRightHand', sk.bindDirs.armR, sk.bindDirs.foreR, handRYawPt, -0.148, -1],
    ] as const) {
      this.skPropagateChild(armN);
      const armPos = sk.worldPos.get(armN)!;
      const handTgt = sSign > 0 ? this._skHandL : this._skHandR;
      if (yawPt) {
        handTgt.copy(yawPt).applyMatrix4(sk.invRootMat);
      } else {
        handTgt.set(sSign * 0.14, 0.86, 0.30);
      }
      if (earCoverBlend > 0) {
        this._skVecA.set(earOffsetX, 0.070, 0.032).applyQuaternion(headQuat).add(headPos);
        handTgt.lerp(this._skVecA, earCoverBlend);
      }

      this._skPole.set(sSign * 0.72, -0.48, -0.30).applyAxisAngle(UP, hipsYaw + torsoYaw * 0.5).normalize();
      this.skSolveTwoBoneIK(armPos, handTgt, sk.lengths.upperArm, sk.lengths.foreArm + sk.lengths.handPalm, this._skPole, this._skMid);

      this._skVecC.subVectors(this._skMid, armPos).normalize();
      this._skVecD.subVectors(handTgt, this._skMid).normalize();
      this._skHint.set(0, 0.25, 1).applyAxisAngle(UP, hipsYaw + torsoYaw * 0.5).normalize();
      this.skAimBoneBasis(armN, aDir, this._skVecB.set(0, 0, 1), this._skVecC, this._skHint);

      if (earCoverBlend > 0.5) {
        this._skHint.set(-sSign, 0, 0).applyQuaternion(headQuat).normalize();
      } else {
        this._skHint.set(-sSign * 0.85, -0.30, 0.20).applyAxisAngle(UP, hipsYaw + torsoYaw * 0.6).normalize();
      }
      this.skAimBoneBasis(foreN, fDir, this._skVecB.set(0, -1, 0), this._skVecD, this._skHint);
      this.skAimBoneBasis(handN, fDir, this._skVecB.set(0, -1, 0), this._skVecD, this._skHint);

      const sideTag = sSign > 0 ? 'Left' : 'Right';
      for (const fSub of ['Index1', 'Index2', 'Index3', 'Thumb1', 'Thumb2', 'Thumb3']) {
        const fb = sk.bones.get(`mixamorig${sideTag}Hand${fSub}`);
        if (!fb) continue;
        const cAngle = fingerCurl * (fSub.startsWith('Thumb') ? 0.35 : 0.68);
        this._skEuler.set(0, 0, sSign * cAngle, 'XYZ');
        this._skSpineTwistQuat.setFromEuler(this._skEuler);
        fb.bone.quaternion.copy(fb.restQuat).multiply(this._skSpineTwistQuat).normalize();
      }
    }
  }

  private updateSkinnedWorldFK(): void {
    const sk = this.skinnedSoldier;
    if (!sk) return;
    for (const name of sk.orderedNames) {
      const m = sk.bones.get(name)!;
      const wp = sk.worldPos.get(name)!;
      const wq = sk.worldQuat.get(name)!;
      if (m.parentName) {
        const pp = sk.worldPos.get(m.parentName)!;
        const pq = sk.worldQuat.get(m.parentName)!;
        wp.copy(m.bone.position).applyQuaternion(pq).add(pp);
        wq.multiplyQuaternions(pq, m.bone.quaternion).normalize();
      } else {
        wp.copy(m.bone.position);
        wq.copy(m.bone.quaternion).normalize();
      }
    }
  }

  private setSkinnedRootYaw(yaw: number): void {
    const sk = this.skinnedSoldier;
    if (!sk) return;
    sk.root.rotation.set(0, yaw, 0);
    sk.root.updateMatrix();
    sk.invRootMat.copy(sk.root.matrix).invert();
  }

  /** Solves world-space 2-bone leg IK + flat-deck ankle alignment so a planted pivot foot locks while the stepping foot arcs cleanly. */
  private applySkinnedWorldLegIK(
    footLYaw: THREE.Vector3,
    footLYawAngle: number,
    footLPitch: number,
    footRYaw: THREE.Vector3,
    footRYawAngle: number,
    footRPitch: number,
    rootYaw: number,
    blendWeight: number,
  ): void {
    const sk = this.skinnedSoldier;
    if (!sk || blendWeight <= 1e-4) return;
    const bw = smooth01(blendWeight);
    for (let i = 0; i < LEG_IK_BONE_NAMES.length; i++) {
      const m = sk.bones.get(LEG_IK_BONE_NAMES[i]!);
      if (m) this._skLegPrevQuats[i]!.copy(m.bone.quaternion);
    }

    for (const [upN, legN, footN, toeN, uDir, lDir, fDir, tgtYawPt, fYawWorld, fPitch, sSign] of [
      ['mixamorigLeftUpLeg', 'mixamorigLeftLeg', 'mixamorigLeftFoot', 'mixamorigLeftToeBase', sk.bindDirs.upLegL, sk.bindDirs.legL, sk.bindDirs.footL, footLYaw, footLYawAngle, footLPitch, 1],
      ['mixamorigRightUpLeg', 'mixamorigRightLeg', 'mixamorigRightFoot', 'mixamorigRightToeBase', sk.bindDirs.upLegR, sk.bindDirs.legR, sk.bindDirs.footR, footRYaw, footRYawAngle, footRPitch, -1],
    ] as const) {
      this.updateSkinnedWorldFK();
      const hipPos = sk.worldPos.get(upN);
      if (!hipPos) continue;
      this._skLegFootTgt.copy(tgtYawPt).applyMatrix4(sk.invRootMat);
      const relFootYaw = wrapAngleRad(fYawWorld - rootYaw);
      const kneeYaw = THREE.MathUtils.clamp(relFootYaw * 0.45, -0.50, 0.50);
      this._skLegPole.set(Math.sin(kneeYaw) + sSign * 0.16, 0.10, Math.cos(kneeYaw)).normalize();
      this.skSolveTwoBoneIK(hipPos, this._skLegFootTgt, sk.lengths.thigh, sk.lengths.shin, this._skLegPole, this._skLegKnee, this._skLegPoleOrtho);
      this._skVecC.subVectors(this._skLegKnee, hipPos).normalize();
      this._skVecD.subVectors(this._skLegFootTgt, this._skLegKnee).normalize();
      this._skLegBendAxis.crossVectors(this._skVecA, this._skLegPoleOrtho).normalize();
      this._skLegHintThigh.crossVectors(this._skLegBendAxis, this._skVecC).normalize();
      this._skLegHintShin.crossVectors(this._skLegBendAxis, this._skVecD).normalize();
      this.skAimBoneBasis(upN, uDir, FWD_HINT_BIND, this._skVecC, this._skLegHintThigh);
      this.skAimBoneBasis(legN, lDir, FWD_HINT_BIND, this._skVecD, this._skLegHintShin);

      const clampedFootYaw = THREE.MathUtils.clamp(relFootYaw, -0.75, 0.75);
      this._skLegFootDir.set(0, -0.652, 0.758).applyAxisAngle(RIGHT_AXIS, fPitch).applyAxisAngle(UP, clampedFootYaw).normalize();
      this._skLegFootLat.set(1, 0, 0).applyAxisAngle(UP, clampedFootYaw).normalize();
      this.skAimBoneBasis(footN, fDir, LAT_HINT_BIND, this._skLegFootDir, this._skLegFootLat);
      const toeM = sk.bones.get(toeN);
      if (toeM) {
        toeM.bone.quaternion.copy(toeM.restQuat);
        if (fPitch > 0.01) {
          this._skScratchQuat.setFromAxisAngle(RIGHT_AXIS, Math.min(0.45, fPitch * 0.85));
          toeM.bone.quaternion.multiply(this._skScratchQuat).normalize();
        }
      }
    }

    if (bw < 0.999) {
      for (let i = 0; i < LEG_IK_BONE_NAMES.length; i++) {
        const m = sk.bones.get(LEG_IK_BONE_NAMES[i]!);
        if (m) m.bone.quaternion.copy(this._skLegPrevQuats[i]!).slerp(m.bone.quaternion, bw).normalize();
      }
    }
    this.updateSkinnedWorldFK();
  }

  private applySkinnedLoaderMocapPose(
    standToKneel: number,
    hipsLiftY: number,
    spinePitch: number,
    spineYaw: number,
    headPitch: number,
    headYaw: number,
    agonyWeight: number,
    handLYawPt: THREE.Vector3 | null,
    handRYawPt: THREE.Vector3 | null,
    fingerCurl: number,
    flinchPitch = 0,
    legIK?: { footL: THREE.Vector3; yawL: number; pitchL: number; footR: THREE.Vector3; yawR: number; pitchR: number; rootYaw: number; weight: number },
    armArticulation = 0,
    elbowPoleL: THREE.Vector3 | null = null,
    elbowPoleR: THREE.Vector3 | null = null,
  ): void {
    const sk = this.skinnedSoldier;
    if (!sk || !sk.mocapKneelIdle || !sk.mocapAgonyDuck) return;
    const bones = sk.skinnedMesh.skeleton.bones;
    const stand = sk.mocapStandLoad ?? sk.mocapKneelIdle;
    const kneel = sk.mocapKneelIdle;
    const agony = sk.mocapAgonyDuck;
    const tk = THREE.MathUtils.clamp(standToKneel, 0, 1);
    const hipsBone = sk.bones.get('mixamorigHips')?.bone;
    if (hipsBone) {
      hipsBone.position.set(
        THREE.MathUtils.lerp(stand.hipsPos.x, kneel.hipsPos.x, tk),
        THREE.MathUtils.lerp(stand.hipsPos.y, kneel.hipsPos.y, tk) + hipsLiftY,
        THREE.MathUtils.lerp(stand.hipsPos.z, kneel.hipsPos.z, tk),
      );
    }

    // 1. Interpolate genuine Mixamo standing <-> Rifle Kneel Idle base
    for (let i = 0; i < bones.length; i++) {
      bones[i]!.quaternion.copy(stand.quats[i]!).slerp(kneel.quats[i]!, tk).normalize();
    }

    if (agonyWeight >= 0.999 && tk >= 0.999) {
      for (let i = 0; i < bones.length; i++) {
        if (sk.upperBodyFlags[i]) bones[i]!.quaternion.copy(agony.quats[i]!);
      }
      if (Math.abs(flinchPitch) > 1e-4) {
        const sp1 = sk.bones.get('mixamorigSpine1');
        if (sp1) {
          this._skScratchQuat.setFromAxisAngle(RIGHT_AXIS, flinchPitch);
          sp1.bone.quaternion.multiply(this._skScratchQuat).normalize();
        }
      }
      return;
    }

    this.updateSkinnedWorldFK();
    if (legIK && legIK.weight > 1e-4) {
      this.applySkinnedWorldLegIK(legIK.footL, legIK.yawL, legIK.pitchL, legIK.footR, legIK.yawR, legIK.pitchR, legIK.rootYaw, legIK.weight);
    }

    // 2. Apply smooth world-space torso & head lean/twist over upright/kneel upper body
    const spineChain: ReadonlyArray<readonly [string, number, number, number, number]> = [
      ['mixamorigSpine', 0.38, 0.38, 0, 0],
      ['mixamorigSpine1', 0.34, 0.34, 0, 0],
      ['mixamorigSpine2', 0.28, 0.28, 0, 0],
      ['mixamorigNeck', 0, 0, 0.40, 0.40],
      ['mixamorigHead', 0, 0, 0.60, 0.60],
    ];
    for (const [bName, swP, swY, hwP, hwY] of spineChain) {
      const m = sk.bones.get(bName);
      if (!m || !m.parentName) continue;
      const rx = spinePitch * swP + headPitch * hwP;
      const ry = spineYaw * swY + headYaw * hwY;
      if (Math.abs(rx) > 1e-5 || Math.abs(ry) > 1e-5) {
        this._skEuler.set(rx, ry, 0, 'YXZ');
        this._skScratchQuat.setFromEuler(this._skEuler);
        const wq = sk.worldQuat.get(bName)!;
        this._skScratchQuat2.multiplyQuaternions(this._skScratchQuat, wq).normalize();
        m.bone.quaternion.copy(sk.worldQuat.get(m.parentName)!).invert().multiply(this._skScratchQuat2).normalize();
        this.updateSkinnedWorldFK();
      }
    }

    // 3. Solve 2-bone arm IK ONLY on Arm -> ForeArm -> Hand with singularity-free elbow-plane basis
    const aimYaw = spineYaw * 0.70;
    for (const [armN, foreN, handN, aDir, fDir, yawPt, sSign] of [
      ['mixamorigLeftArm', 'mixamorigLeftForeArm', 'mixamorigLeftHand', sk.bindDirs.armL, sk.bindDirs.foreL, handLYawPt, 1],
      ['mixamorigRightArm', 'mixamorigRightForeArm', 'mixamorigRightHand', sk.bindDirs.armR, sk.bindDirs.foreR, handRYawPt, -1],
    ] as const) {
      this.updateSkinnedWorldFK();
      const armPos = sk.worldPos.get(armN)!;
      const handTgt = sSign > 0 ? this._skHandL : this._skHandR;
      if (yawPt) {
        handTgt.copy(yawPt).applyMatrix4(sk.invRootMat);
      } else {
        handTgt.set(sSign * 0.14, 0.96, 0.34);
      }

      // Custom outward-and-down elbow hint keeps arms clear of torso, head, backpack, and gun carriage
      const customPole = sSign > 0 ? elbowPoleL : elbowPoleR;
      if (customPole) {
        this._skPole.copy(customPole).applyAxisAngle(UP, aimYaw).normalize();
      } else {
        const poleY = sSign > 0
          ? THREE.MathUtils.lerp(-0.58, -0.05, armArticulation)
          : THREE.MathUtils.lerp(-0.58, -0.74, armArticulation);
        const poleZ = sSign > 0
          ? THREE.MathUtils.lerp(-0.36, -0.20, armArticulation)
          : THREE.MathUtils.lerp(-0.36, -0.44, armArticulation);
        this._skPole.set(sSign * 0.72, poleY, poleZ).applyAxisAngle(UP, aimYaw).normalize();
      }
      this.skSolveTwoBoneIK(
        armPos,
        handTgt,
        sk.lengths.upperArm,
        sk.lengths.foreArm + sk.lengths.handPalm,
        this._skPole,
        this._skMid,
        this._skPoleOrtho,
      );

      this._skVecC.subVectors(this._skMid, armPos).normalize();
      this._skVecD.subVectors(handTgt, this._skMid).normalize();
      // Compute singularity-free posterior hints via the IK plane normal so neither Arm nor ForeArm flips 180 deg at cosA = 0
      this._skBendAxis.crossVectors(this._skVecA, this._skPoleOrtho).normalize();
      this._skHintArm.crossVectors(this._skBendAxis, this._skVecC).normalize();
      this._skHintFore.crossVectors(this._skBendAxis, this._skVecD).normalize();
      this._skHint.set(0, 0, -1); // posterior triceps/elbow direction in T-pose bind (orthogonal to armDir!)
      this.skAimBoneBasis(armN, aDir, this._skHint, this._skVecC, this._skHintArm);
      this.skAimBoneBasis(foreN, fDir, this._skHint, this._skVecD, this._skHintFore);
      this._skHandHint.copy(this._skHintFore).applyAxisAngle(this._skVecD, sSign * 0.52 * armArticulation).normalize();
      this.skAimBoneBasis(handN, fDir, this._skHint, this._skVecD, this._skHandHint);

      const sideTag = sSign > 0 ? 'Left' : 'Right';
      for (const fSub of ['Index1', 'Index2', 'Index3', 'Thumb1', 'Thumb2', 'Thumb3']) {
        const fb = sk.bones.get(`mixamorig${sideTag}Hand${fSub}`);
        if (!fb) continue;
        const cAngle = fingerCurl * (fSub.startsWith('Thumb') ? 0.35 : 0.65);
        this._skEuler.set(0, 0, sSign * cAngle, 'XYZ');
        this._skSpineTwistQuat.setFromEuler(this._skEuler);
        fb.bone.quaternion.copy(fb.restQuat).multiply(this._skSpineTwistQuat).normalize();
      }
    }

    // 4. Smoothly blend upper-body into exact Mixamo Agony head-clutch pose when ducking/rising
    if (agonyWeight > 1e-4) {
      const tAg = smooth01(agonyWeight);
      for (let i = 0; i < bones.length; i++) {
        if (sk.upperBodyFlags[i]) {
          bones[i]!.quaternion.slerp(agony.quats[i]!, tAg).normalize();
        }
      }
    }
  }

  private applySkinnedLoaderRestPose(breathOffset = 0): void {
    const sk = this.skinnedSoldier;
    if (!sk) return;
    if (sk.shell) {
      sk.shell.visible = true;
      sk.shell.position.copy(sk.restPos);
      sk.shell.quaternion.identity();
    }
    this._skVecC.set(Math.cos(sk.baseYaw), 0, -Math.sin(sk.baseYaw));
    this._skTargetHandL.set(sk.restPos.x + this._skVecC.x * 0.048, sk.restPos.y + breathOffset, sk.restPos.z + this._skVecC.z * 0.048);
    this._skTargetHandR.set(sk.restPos.x - this._skVecC.x * 0.048, sk.restPos.y + breathOffset, sk.restPos.z - this._skVecC.z * 0.048);
    sk.root.position.x = sk.basePosX;
    sk.root.position.z = sk.basePosZ;
    if (sk.mocapKneelIdle && sk.mocapAgonyDuck) {
      this.setSkinnedRootYaw(sk.baseYaw);
      this.applySkinnedLoaderMocapPose(
        0.0,
        breathOffset * 0.5,
        0.10,
        0.06,
        -0.04,
        0.04,
        0,
        this._skTargetHandL,
        this._skTargetHandR,
        0.58,
      );
      return;
    }
    this.applySkinnedLoaderPose(0.56 + breathOffset * 0.5, 0.08, 0.14, 0.12, -0.06, 0, 1.0, this._skTargetHandL, this._skTargetHandR, 0, 0.60, 0.10);
  }

  private applySkinnedLoaderIdleBlend(t: number): void {
    const sk = this.skinnedSoldier;
    if (!sk) return;
    if (sk.shell) {
      sk.shell.visible = t > 0.5;
      sk.shell.position.copy(sk.restPos);
      sk.shell.quaternion.identity();
    }
    this._skVecC.set(Math.cos(sk.baseYaw), 0, -Math.sin(sk.baseYaw));
    this._skTargetHandL.set(sk.restPos.x + this._skVecC.x * 0.048, sk.restPos.y, sk.restPos.z + this._skVecC.z * 0.048);
    this._skTargetHandR.set(sk.restPos.x - this._skVecC.x * 0.048, sk.restPos.y, sk.restPos.z - this._skVecC.z * 0.048);
    sk.root.position.x = sk.basePosX;
    sk.root.position.z = sk.basePosZ;
    if (sk.mocapKneelIdle && sk.mocapAgonyDuck) {
      this.setSkinnedRootYaw(sk.baseYaw);
      this.applySkinnedLoaderMocapPose(
        1 - t,
        0,
        0.10,
        THREE.MathUtils.lerp(0.95, 0.06, t),
        THREE.MathUtils.lerp(0.10, -0.04, t),
        THREE.MathUtils.lerp(-0.10, 0.04, t),
        1 - t,
        this._skTargetHandL,
        this._skTargetHandR,
        0.20 + 0.38 * t,
      );
      return;
    }
    const hipsY = THREE.MathUtils.lerp(0.45, 0.56, t);
    const hipsYaw = THREE.MathUtils.lerp(-0.46, 0.08, t);
    const torsoPitch = THREE.MathUtils.lerp(0.62, 0.14, t);
    const torsoYaw = THREE.MathUtils.lerp(-0.49, 0.12, t);
    const headPitch = THREE.MathUtils.lerp(0.28, -0.06, t);
    const headYaw = THREE.MathUtils.lerp(-0.50, 0.0, t);
    this.applySkinnedLoaderPose(hipsY, hipsYaw, torsoPitch, torsoYaw, headPitch, headYaw, 1.0, this._skTargetHandL, this._skTargetHandR, 1 - t, 0.15 + 0.45 * t, 1 - t * 0.9);
  }

  private applySkinnedLoaderCyclePose(u: number): void {
    const sk = this.skinnedSoldier;
    if (!sk) return;
    this.computeLiveMuzzleYaw();
    this._crewAlign.copy(this._crewMuzzle).addScaledVector(this._crewBore, 0.14);
    this._crewSeated.copy(this._crewMuzzle).addScaledVector(this._crewBore, -sk.barrelDropDepth);

    const wrapAngle = (a: number): number => {
      let r = a;
      while (r > Math.PI) r -= Math.PI * 2;
      while (r < -Math.PI) r += Math.PI * 2;
      return r;
    };
    const muzzleYawAbs = Math.atan2(this._crewMuzzle.x - sk.basePosX, this._crewMuzzle.z - sk.basePosZ);
    const crateYawAbs = Math.atan2(sk.cratePickupPos.x - sk.basePosX, sk.cratePickupPos.z - sk.basePosZ);
    const relMuzzle = wrapAngle(muzzleYawAbs - sk.baseYaw);
    let relCrate = wrapAngle(crateYawAbs - sk.baseYaw);
    if (relCrate < -0.5) relCrate += Math.PI * 2; // Turn counter-clockwise (+yaw) toward outer-left olive crate
    const relDuck = 0.95;

    this._crewQuatB.setFromUnitVectors(UP, this._crewBore);

    if (sk.mocapKneelIdle && sk.mocapAgonyDuck) {
      let standToKneel = 1.0;
      let spinePitch = 0.04;
      let spineYaw = relDuck;
      let headPitch = 0;
      let headYaw = 0;
      let agonyWeight = 1.0;
      let curl = 0.55;
      let flinch = 0;
      let yawForSide = sk.baseYaw;
      let hipsLiftY = 0;
      const deckY = sk.root.position.y;
      const footBaseY = deckY + 0.133;

      const FOOT_LEN = 0.1890;
      const L_PIVOT_X = sk.basePosX + 0.025; // 0.565 (left heel pivot for "Bên trái quay" + crate stance)
      const L_PIVOT_Z = sk.basePosZ - 0.17;  // -0.11
      const L_START_YAW = 0.15;
      const L_CRATE_YAW = 1.62;
      const R_START_X = sk.basePosX - 0.255; // 0.285 (right foot at start of Left Face)
      const R_START_Z = sk.basePosZ - 0.13;  // -0.07
      const R_START_YAW = 0.15;
      const R_PIVOT_X = sk.basePosX - 0.10;  // 0.44 (right heel pivot for "Bên phải quay" + drop stance)
      const R_PIVOT_Z = sk.basePosZ + 0.05;  // +0.11
      const R_CRATE_YAW = 1.62;
      const R_DROP_YAW = sk.baseYaw - 0.02;  // -0.68
      const L_DROP_X = sk.basePosX + 0.05;   // 0.59
      const L_DROP_Z = sk.basePosZ + 0.24;   // +0.30
      const L_DROP_YAW = sk.baseYaw + 0.04;  // -0.62
      const CRATE_BODY_YAW = 1.60;
      const DROP_BODY_YAW = sk.baseYaw - 0.04;

      const L_KNEEL_X = sk.basePosX - 0.063;
      const L_KNEEL_Z = sk.basePosZ + 0.328;
      const L_KNEEL_YAW = sk.baseYaw + 0.31;
      const R_MID_X = sk.basePosX - 0.185;
      const R_MID_Z = sk.basePosZ + 0.010;
      const R_MID_YAW = sk.baseYaw + 0.16;

      // Keep ball-of-foot (ToeBase) pinned on deck while heel rises + orbits
      const flatDf = 0.758 * FOOT_LEN;
      const R_BALL_X = R_START_X + Math.sin(R_START_YAW) * flatDf;
      const R_BALL_Z = R_START_Z + Math.cos(R_START_YAW) * flatDf;
      const L_BALL_X = L_PIVOT_X + Math.sin(L_CRATE_YAW) * flatDf;
      const L_BALL_Z = L_PIVOT_Z + Math.cos(L_CRATE_YAW) * flatDf;

      const setBallPushFoot = (
        outPos: THREE.Vector3,
        ballX: number,
        ballZ: number,
        fYaw: number,
        fPitch: number,
      ): void => {
        const dy = (-0.652 * Math.cos(fPitch) - 0.758 * Math.sin(fPitch)) * FOOT_LEN;
        const df = (-0.652 * Math.sin(fPitch) + 0.758 * Math.cos(fPitch)) * FOOT_LEN;
        outPos.set(ballX - Math.sin(fYaw) * df, deckY + 0.0098 - dy, ballZ - Math.cos(fYaw) * df);
      };

      const setStepFoot = (
        outPos: THREE.Vector3,
        ax: number,
        ay: number,
        az: number,
        ayaw: number,
        apitch: number,
        bx: number,
        bz: number,
        byaw: number,
        t: number,
        lift: number,
        bulgeX: number,
        bulgeZ: number,
      ): { yaw: number; pitch: number; arch: number } => {
        const s = smooth01(t);
        const arch = Math.sin(s * Math.PI);
        outPos.set(
          ax + (bx - ax) * s + bulgeX * arch,
          THREE.MathUtils.lerp(ay, footBaseY, s) + lift * arch,
          az + (bz - az) * s + bulgeZ * arch,
        );
        return {
          yaw: ayaw + wrapAngle(byaw - ayaw) * s,
          pitch: apitch * (1 - s) + Math.sin(s * Math.PI * 2) * 0.12,
          arch,
        };
      };

      const PUSH_PITCH_MAX = 0.40;
      const PIVOT_TOE_PITCH = -0.18;
      const rEnd2AYaw = 1.48;
      const pushEndDy = (-0.652 * Math.cos(PUSH_PITCH_MAX) - 0.758 * Math.sin(PUSH_PITCH_MAX)) * FOOT_LEN;
      const pushEndDf = (-0.652 * Math.sin(PUSH_PITCH_MAX) + 0.758 * Math.cos(PUSH_PITCH_MAX)) * FOOT_LEN;
      const R_END2A_X = R_BALL_X - Math.sin(rEnd2AYaw) * pushEndDf;
      const R_END2A_Y = deckY + 0.0098 - pushEndDy;
      const R_END2A_Z = R_BALL_Z - Math.cos(rEnd2AYaw) * pushEndDf;

      const lEnd3AYaw = -0.45;
      const L_END3A_X = L_BALL_X - Math.sin(lEnd3AYaw) * pushEndDf;
      const L_END3A_Y = deckY + 0.0098 - pushEndDy;
      const L_END3A_Z = L_BALL_Z - Math.cos(lEnd3AYaw) * pushEndDf;

      const footL = this._skLegFootL.set(L_PIVOT_X, footBaseY, L_PIVOT_Z);
      const footR = this._skLegFootR.set(R_START_X, footBaseY, R_START_Z);
      let yawL = L_START_YAW;
      let yawR = R_START_YAW;
      let pitchL = 0;
      let pitchR = 0;
      let legIKWeight = 0;
      let rootX = sk.basePosX;
      let rootZ = sk.basePosZ;
      let rootYaw = sk.baseYaw;
      let boreGripBlend = 0;

      const applyDrillPelvis = (weightL: number, targetYaw: number, liftBump: number, blendFromBase = 1.0) => {
        const fx = footL.x * weightL + footR.x * (1 - weightL);
        const fz = footL.z * weightL + footR.z * (1 - weightL);
        const b = smooth01(blendFromBase);
        rootX = THREE.MathUtils.lerp(sk.basePosX, fx, b);
        rootZ = THREE.MathUtils.lerp(sk.basePosZ, fz, b);
        rootYaw = sk.baseYaw + wrapAngle(targetYaw - sk.baseYaw) * b;
        hipsLiftY = liftBump * b;
      };

      if (u < 0.10) {
        // Phase 1: Continuation of ultra-fast flash-duck right through the u=1.00 muzzle blast into full kneel ear-cover
        const sEnv = smooth01(sk.shotStartBlend);
        const landT = smooth01(THREE.MathUtils.clamp(u / 0.045, 0, 1));
        const flashK = THREE.MathUtils.lerp(0.55, 1.0, landT);
        standToKneel = flashK * sEnv;
        agonyWeight = THREE.MathUtils.lerp(0.62, 1.0, landT) * sEnv;
        spineYaw = THREE.MathUtils.lerp(THREE.MathUtils.clamp(relMuzzle * 0.55, -0.40, 0.15), relDuck, flashK);
        spinePitch = THREE.MathUtils.lerp(0.14, 0.04, landT);
        curl = THREE.MathUtils.lerp(0.22, 0.18, landT);
        flinch = u < 0.055 ? Math.sin((u / 0.055) * Math.PI) * 0.045 * sEnv : 0;
        yawForSide = rootYaw + spineYaw * 0.65;
        boreGripBlend = 1.0;
        if (sk.shell) {
          sk.shell.visible = true;
          sk.shell.position.copy(sk.crateSeatPos);
          sk.shell.quaternion.copy(sk.crateSeatQuat);
        }
        this._crewShellPos.copy(this._crewMuzzle).addScaledVector(this._crewBore, 0.04);
      } else if (u < 0.44) {
        // Phase 2: Deliberate reload — rise + "Bên trái quay" (Beat 2A L-heel pivot + R-ball push, Beat 2B gather R foot) & grip horizontal shell
        const t = smooth01((u - 0.10) / 0.34);
        const tRise = smooth01((u - 0.10) / 0.11);
        const tReach = smooth01((u - 0.18) / 0.24);
        standToKneel = THREE.MathUtils.lerp(1.0, 0.18, tRise);
        agonyWeight = Math.max(0, 1 - (u - 0.10) / 0.26);
        spinePitch = THREE.MathUtils.lerp(0.12, 0.44, t);
        spineYaw = THREE.MathUtils.lerp(relDuck, 0.08, t);
        headPitch = 0.24 * t;
        curl = 0.72 * t;
        if (u < 0.17) {
          const tr = (u - 0.10) / 0.07;
          legIKWeight = THREE.MathUtils.clamp(tr, 0, 1);
          const sr = smooth01(tr);
          footL.set(THREE.MathUtils.lerp(L_KNEEL_X, L_PIVOT_X, sr), footBaseY, THREE.MathUtils.lerp(L_KNEEL_Z, L_PIVOT_Z, sr));
          yawL = THREE.MathUtils.lerp(L_KNEEL_YAW, L_START_YAW, sr);
          pitchL = 0;
          footR.set(THREE.MathUtils.lerp(R_MID_X, R_START_X, sr), footBaseY, THREE.MathUtils.lerp(R_MID_Z, R_START_Z, sr));
          yawR = THREE.MathUtils.lerp(R_MID_YAW, R_START_YAW, sr);
          pitchR = 0;
          applyDrillPelvis(0.54, L_START_YAW, 0, legIKWeight);
        } else if (u < 0.30) {
          // Beat 2A (Cử động 1): Left heel locked pivot + Right ball-of-foot push turning LEFT
          const tb = (u - 0.17) / 0.13;
          const s = smooth01(tb);
          legIKWeight = 1.0;
          footL.set(L_PIVOT_X, footBaseY, L_PIVOT_Z);
          yawL = THREE.MathUtils.lerp(L_START_YAW, L_CRATE_YAW, s);
          pitchL = PIVOT_TOE_PITCH * Math.sin(s * Math.PI * 0.85);
          yawR = THREE.MathUtils.lerp(R_START_YAW, rEnd2AYaw, s);
          pitchR = PUSH_PITCH_MAX * s;
          setBallPushFoot(footR, R_BALL_X, R_BALL_Z, yawR, pitchR);
          const bodyYaw = THREE.MathUtils.lerp(L_START_YAW, CRATE_BODY_YAW - 0.06, s);
          applyDrillPelvis(THREE.MathUtils.lerp(0.54, 0.68, s), bodyYaw, 0.012 * Math.sin(s * Math.PI), 1.0);
        } else if (u < 0.42) {
          // Beat 2B (Cử động 2 — Thu chân phải về): Left foot locked flat, Right foot lifts & closes in beside Left
          const tb = (u - 0.30) / 0.12;
          const s = smooth01(tb);
          legIKWeight = 1.0;
          footL.set(L_PIVOT_X, footBaseY, L_PIVOT_Z);
          yawL = L_CRATE_YAW;
          pitchL = PIVOT_TOE_PITCH * Math.sin(0.85 * Math.PI) * (1 - s);
          const stR = setStepFoot(footR, R_END2A_X, R_END2A_Y, R_END2A_Z, rEnd2AYaw, PUSH_PITCH_MAX, R_PIVOT_X, R_PIVOT_Z, R_CRATE_YAW, tb, 0.095, 0.02, 0.08);
          yawR = stR.yaw;
          pitchR = stR.pitch;
          const bodyYaw = THREE.MathUtils.lerp(CRATE_BODY_YAW - 0.06, CRATE_BODY_YAW, s);
          applyDrillPelvis(THREE.MathUtils.lerp(0.68, 0.50, s), bodyYaw, 0.014 * stR.arch, 1.0);
        } else {
          legIKWeight = 1.0;
          footL.set(L_PIVOT_X, footBaseY, L_PIVOT_Z);
          yawL = L_CRATE_YAW;
          pitchL = 0;
          footR.set(R_PIVOT_X, footBaseY, R_PIVOT_Z);
          yawR = R_CRATE_YAW;
          pitchR = 0;
          applyDrillPelvis(0.50, CRATE_BODY_YAW, 0, 1.0);
        }
        yawForSide = rootYaw + spineYaw * 0.65;
        if (sk.shell) {
          sk.shell.visible = true;
          sk.shell.position.copy(sk.crateSeatPos);
          sk.shell.quaternion.copy(sk.crateSeatQuat);
        }
        this._crewShellPos.set(
          THREE.MathUtils.lerp(rootX + Math.sin(rootYaw) * 0.40, sk.crateSeatPos.x, tReach),
          THREE.MathUtils.lerp(sk.cratePickupPos.y + 0.30, sk.cratePickupPos.y, tReach),
          THREE.MathUtils.lerp(rootZ + Math.cos(rootYaw) * 0.40, sk.crateSeatPos.z, tReach),
        );
      } else if (u < 0.85) {
        // Phase 3: Pure straight +Y lift out of horizontal open rack (0.44..0.52), then "Bên phải quay" + rotate bomb to muzzle (0.52..0.85)
        legIKWeight = 1.0;
        const vertClearY = sk.crateSeatPos.y + 0.24;
        if (u < 0.52) {
          // Pure straight-vertical +Y lift while both feet stay 100% locked facing rack (zero horizontal diagonal pull)
          const tVert = smooth01((u - 0.44) / 0.08);
          footL.set(L_PIVOT_X, footBaseY, L_PIVOT_Z);
          yawL = L_CRATE_YAW;
          pitchL = 0;
          footR.set(R_PIVOT_X, footBaseY, R_PIVOT_Z);
          yawR = R_CRATE_YAW;
          pitchR = 0;
          applyDrillPelvis(0.50, CRATE_BODY_YAW, 0, 1.0);
          standToKneel = THREE.MathUtils.lerp(0.18, 0.06, tVert);
          agonyWeight = 0;
          spineYaw = 0.08;
          spinePitch = THREE.MathUtils.lerp(0.44, 0.34, tVert);
          headPitch = THREE.MathUtils.lerp(0.24, 0.14, tVert);
          curl = 0.75;
          yawForSide = rootYaw + spineYaw * 0.65;
          boreGripBlend = 0;
          this._crewShellPos.set(sk.crateSeatPos.x, THREE.MathUtils.lerp(sk.crateSeatPos.y, vertClearY, tVert), sk.crateSeatPos.z);
          if (sk.shell) {
            sk.shell.visible = true;
            sk.shell.position.copy(this._crewShellPos);
            sk.shell.quaternion.copy(sk.crateSeatQuat);
          }
        } else {
          if (u < 0.66) {
            // Beat 3A (Cử động 1): Right heel locked pivot + Left ball-of-foot push turning RIGHT
            const tb = (u - 0.52) / 0.14;
            const s = smooth01(tb);
            footR.set(R_PIVOT_X, footBaseY, R_PIVOT_Z);
            yawR = THREE.MathUtils.lerp(R_CRATE_YAW, R_DROP_YAW, s);
            pitchR = PIVOT_TOE_PITCH * Math.sin(s * Math.PI * 0.85);
            yawL = THREE.MathUtils.lerp(L_CRATE_YAW, lEnd3AYaw, s);
            pitchL = PUSH_PITCH_MAX * s;
            setBallPushFoot(footL, L_BALL_X, L_BALL_Z, yawL, pitchL);
            const bodyYaw = THREE.MathUtils.lerp(CRATE_BODY_YAW, DROP_BODY_YAW + 0.06, s);
            applyDrillPelvis(THREE.MathUtils.lerp(0.50, 0.32, s), bodyYaw, 0.012 * Math.sin(s * Math.PI), 1.0);
          } else if (u < 0.79) {
            // Beat 3B (Cử động 2 — Thu chân trái về): Right foot locked flat, Left foot lifts & closes in beside Right
            const tb = (u - 0.66) / 0.13;
            const s = smooth01(tb);
            footR.set(R_PIVOT_X, footBaseY, R_PIVOT_Z);
            yawR = R_DROP_YAW;
            pitchR = PIVOT_TOE_PITCH * Math.sin(0.85 * Math.PI) * (1 - s);
            const stL = setStepFoot(footL, L_END3A_X, L_END3A_Y, L_END3A_Z, lEnd3AYaw, PUSH_PITCH_MAX, L_DROP_X, L_DROP_Z, L_DROP_YAW, tb, 0.095, 0.06, 0.02);
            yawL = stL.yaw;
            pitchL = stL.pitch;
            const bodyYaw = THREE.MathUtils.lerp(DROP_BODY_YAW + 0.06, DROP_BODY_YAW, s);
            applyDrillPelvis(THREE.MathUtils.lerp(0.32, 0.50, s), bodyYaw, 0.014 * stL.arch, 1.0);
          } else {
            footL.set(L_DROP_X, footBaseY, L_DROP_Z);
            yawL = L_DROP_YAW;
            pitchL = 0;
            footR.set(R_PIVOT_X, footBaseY, R_PIVOT_Z);
            yawR = R_DROP_YAW;
            pitchR = 0;
            applyDrillPelvis(0.50, DROP_BODY_YAW, 0, 1.0);
          }
          const linTurn = THREE.MathUtils.clamp((u - 0.52) / 0.33, 0, 1);
          const tTurn = smooth01(linTurn);
          const carryX = rootX + Math.sin(rootYaw) * 0.44;
          const carryZ = rootZ + Math.cos(rootYaw) * 0.44;
          const wAlign = smooth01(THREE.MathUtils.clamp((linTurn - 0.38) / 0.62, 0, 1));
          const wStart = 1 - smooth01(THREE.MathUtils.clamp(linTurn / 0.26, 0, 1));
          const midX = THREE.MathUtils.lerp(carryX, this._crewAlign.x, wAlign);
          const midZ = THREE.MathUtils.lerp(carryZ, this._crewAlign.z, wAlign);
          this._crewShellPos.set(
            THREE.MathUtils.lerp(midX, sk.crateSeatPos.x, wStart),
            THREE.MathUtils.lerp(vertClearY, this._crewAlign.y, tTurn),
            THREE.MathUtils.lerp(midZ, sk.crateSeatPos.z, wStart),
          );
          standToKneel = THREE.MathUtils.lerp(0.06, 0.0, tTurn);
          agonyWeight = 0;
          const endYaw = THREE.MathUtils.clamp(relMuzzle * 0.55, -0.40, 0.15);
          spineYaw = THREE.MathUtils.lerp(0.08, endYaw, tTurn);
          spinePitch = THREE.MathUtils.lerp(0.34, 0.35, tTurn);
          headPitch = THREE.MathUtils.lerp(0.14, -0.08, tTurn);
          curl = 0.75;
          yawForSide = rootYaw + spineYaw * 0.65;
          const qTilt = smooth01(THREE.MathUtils.clamp((u - 0.52) / 0.24, 0, 1));
          boreGripBlend = qTilt;
          if (sk.shell) {
            sk.shell.visible = true;
            sk.shell.position.copy(this._crewShellPos);
            sk.shell.quaternion.slerpQuaternions(sk.crateSeatQuat, this._crewQuatB, qTilt);
          }
        }
      } else if (u < 0.94) {
        // Phase 4: Standing drop bomb straight down inside hollow bore right before immediate firing at u=1.00
        const t = smooth01((u - 0.85) / 0.09);
        legIKWeight = 1.0;
        footL.set(L_DROP_X, footBaseY, L_DROP_Z);
        yawL = L_DROP_YAW;
        pitchL = 0;
        footR.set(R_PIVOT_X, footBaseY, R_PIVOT_Z);
        yawR = R_DROP_YAW;
        pitchR = 0;
        applyDrillPelvis(0.50, DROP_BODY_YAW, 0, 1.0);
        this._crewShellPos.lerpVectors(this._crewAlign, this._crewSeated, t);
        if (sk.shell) {
          sk.shell.visible = u < 0.935;
          sk.shell.position.copy(this._crewShellPos);
          sk.shell.quaternion.copy(this._crewQuatB);
        }
        standToKneel = 0.0;
        agonyWeight = 0;
        spineYaw = THREE.MathUtils.clamp(relMuzzle * 0.55, -0.40, 0.15);
        spinePitch = THREE.MathUtils.lerp(0.35, 0.39, t);
        headPitch = THREE.MathUtils.lerp(-0.08, 0.04, t);
        curl = THREE.MathUtils.lerp(0.65, 0.30, t);
        yawForSide = rootYaw + spineYaw * 0.65;
        boreGripBlend = 1.0;
        const rimDist = Math.max(0.04, 0.14 - t * 0.10);
        this._crewShellPos.copy(this._crewMuzzle).addScaledVector(this._crewBore, rimDist);
      } else {
        // Phase 5 (0.94..1.00): Ultra-fast flash-duck reflex (~0.16s tube free-fall) — shot launches at u=1.00 mid-duck!
        const tf = smooth01((u - 0.94) / 0.06);
        const flashK = 0.55 * tf;
        if (sk.shell) sk.shell.visible = false;
        standToKneel = flashK;
        agonyWeight = 0.62 * tf;
        spineYaw = THREE.MathUtils.lerp(THREE.MathUtils.clamp(relMuzzle * 0.55, -0.40, 0.15), relDuck, flashK);
        spinePitch = 0.14;
        curl = THREE.MathUtils.lerp(0.30, 0.22, tf);
        legIKWeight = 1 - tf;
        const stL = setStepFoot(footL, L_DROP_X, footBaseY, L_DROP_Z, L_DROP_YAW, 0, L_KNEEL_X, L_KNEEL_Z, L_KNEEL_YAW, tf, 0.05, 0, 0.02);
        const stR = setStepFoot(footR, R_PIVOT_X, footBaseY, R_PIVOT_Z, R_DROP_YAW, 0, R_MID_X, R_MID_Z, R_MID_YAW, tf, 0.05, 0, -0.02);
        yawL = stL.yaw;
        pitchL = stL.pitch;
        yawR = stR.yaw;
        pitchR = stR.pitch;
        applyDrillPelvis(0.50, DROP_BODY_YAW, 0, legIKWeight);
        yawForSide = rootYaw + spineYaw * 0.65;
        boreGripBlend = 1.0;
        this._crewShellPos.copy(this._crewMuzzle).addScaledVector(this._crewBore, 0.04);
      }

      // Anchor Left hand on warhead (+shellAxis) and Right hand on waist/tail (-shellAxis) so arms/elbows/wrists physically turn the bomb
      const liveShellQuat = sk.shell ? sk.shell.quaternion : this._crewQuatB;
      this._skShellAxis.set(0, 1, 0).applyQuaternion(liveShellQuat).normalize();
      this._skVecC.set(Math.cos(yawForSide), 0, -Math.sin(yawForSide));
      const axisDotLat = this._skVecC.dot(this._skShellAxis);
      this._skSidePerp.copy(this._skVecC).addScaledVector(this._skShellAxis, -axisDotLat);
      const isPostDrop = u >= 0.85 || u < 0.10;
      const dropT = u >= 0.94 || u < 0.10 ? 1 : isPostDrop ? smooth01((u - 0.85) / 0.09) : 0;
      const gripAlongL = isPostDrop
        ? THREE.MathUtils.lerp(0.056, -0.050, Math.min(1, dropT * 2.0))
        : THREE.MathUtils.lerp(0.046, 0.056, boreGripBlend);
      const gripAlongR = isPostDrop
        ? THREE.MathUtils.lerp(-0.056, -0.022, Math.min(1, dropT * 1.4))
        : THREE.MathUtils.lerp(-0.044, -0.056, boreGripBlend);
      const sideWrap = isPostDrop ? THREE.MathUtils.lerp(0.044, 0.030, dropT) : 0.044;
      this._skTargetHandL
        .copy(this._crewShellPos)
        .addScaledVector(this._skShellAxis, gripAlongL)
        .addScaledVector(this._skSidePerp, sideWrap);
      this._skTargetHandR
        .copy(this._crewShellPos)
        .addScaledVector(this._skShellAxis, gripAlongR)
        .addScaledVector(this._skSidePerp, -sideWrap);

      sk.root.position.x = rootX;
      sk.root.position.z = rootZ;
      this.setSkinnedRootYaw(rootYaw);
      const baseArtic = THREE.MathUtils.clamp(Math.max(0, this._skShellAxis.y) * boreGripBlend, 0, 1);
      const armArtic = isPostDrop ? baseArtic * THREE.MathUtils.lerp(1.0, 0.35, dropT) : baseArtic;
      this.applySkinnedLoaderMocapPose(
        standToKneel,
        hipsLiftY,
        spinePitch,
        spineYaw,
        headPitch,
        headYaw,
        agonyWeight,
        this._skTargetHandL,
        this._skTargetHandR,
        curl,
        flinch,
        legIKWeight > 1e-4 ? { footL, yawL, pitchL, footR, yawR, pitchR, rootYaw, weight: legIKWeight } : undefined,
        armArtic,
      );
      return;
    }

    // Legacy procedural fallback when GLB lacks embedded mocapPoses (uses dedicated non-aliased _skTargetHandL/R)
    const relDuckOld = -0.95;
    let hipsY = 0.45;
    let hipsYaw = relDuckOld * 0.48;
    let torsoPitch = 0.62;
    let torsoYaw = relDuckOld * 0.52;
    let headPitch = 0.28;
    let headYaw = -0.50;
    let kneel = 1.0;
    let earBlend = 1.0;
    let curl = 0.15;
    let shrug = 1.0;

    if (u < 0.16) {
      const flinch = u < 0.06 ? Math.sin((u / 0.06) * Math.PI) * 0.05 : 0;
      torsoPitch += flinch;
      if (sk.shell) sk.shell.visible = false;
      this._crewShellPos.copy(sk.restPos);
    } else if (u < 0.36) {
      const t = smooth01((u - 0.16) / 0.20);
      const yTurn = THREE.MathUtils.lerp(relDuckOld, relCrate, t);
      kneel = THREE.MathUtils.lerp(1.0, 0.72, t);
      hipsY = THREE.MathUtils.lerp(0.45, 0.56, t);
      hipsYaw = yTurn * 0.54;
      torsoYaw = yTurn * 0.46;
      torsoPitch = THREE.MathUtils.lerp(0.62, 0.50, t);
      headPitch = THREE.MathUtils.lerp(0.28, 0.18, t);
      headYaw = THREE.MathUtils.lerp(-0.50, 0.05, t);
      earBlend = Math.max(0, 1 - t * 2.2);
      shrug = 1 - t * 0.85;
      curl = t * 0.75;
      if (sk.shell) {
        sk.shell.visible = u >= 0.27;
        sk.shell.position.copy(sk.cratePickupPos);
        sk.shell.quaternion.identity();
      }
      this._crewShellPos.copy(sk.cratePickupPos);
    } else if (u < 0.56) {
      const t = smooth01((u - 0.36) / 0.20);
      const omt = 1 - t;
      const ctrlY = Math.max(sk.cratePickupPos.y, this._crewAlign.y) + 0.12;
      this._crewShellPos.set(
        omt * omt * sk.cratePickupPos.x + 2 * omt * t * -0.30 + t * t * this._crewAlign.x,
        omt * omt * sk.cratePickupPos.y + 2 * omt * t * ctrlY + t * t * this._crewAlign.y,
        omt * omt * sk.cratePickupPos.z + 2 * omt * t * 0.24 + t * t * this._crewAlign.z,
      );
      const yTurn = THREE.MathUtils.lerp(relCrate, relMuzzle, t);
      kneel = THREE.MathUtils.lerp(0.72, 0.0, t);
      hipsY = THREE.MathUtils.lerp(0.56, 0.79, t);
      hipsYaw = yTurn * 0.52;
      torsoYaw = yTurn * 0.48;
      torsoPitch = THREE.MathUtils.lerp(0.50, 0.02, t);
      headPitch = THREE.MathUtils.lerp(0.18, -0.14, t);
      headYaw = 0.0;
      earBlend = 0;
      shrug = 0.15;
      curl = 0.78;
      if (sk.shell) {
        sk.shell.visible = true;
        sk.shell.position.copy(this._crewShellPos);
        sk.shell.quaternion.slerpQuaternions(IDENTITY_QUAT, this._crewQuatB, t);
      }
    } else if (u < 0.74) {
      const t = smooth01((u - 0.56) / 0.18);
      this._crewShellPos.lerpVectors(this._crewAlign, this._crewSeated, t);
      if (sk.shell) {
        sk.shell.visible = u < 0.71;
        sk.shell.position.copy(this._crewShellPos);
        sk.shell.quaternion.copy(this._crewQuatB);
      }
      kneel = 0.0;
      hipsY = THREE.MathUtils.lerp(0.79, 0.75, t);
      hipsYaw = relMuzzle * 0.52;
      torsoYaw = relMuzzle * 0.48;
      torsoPitch = THREE.MathUtils.lerp(0.02, 0.16, t);
      headPitch = THREE.MathUtils.lerp(-0.14, 0.02, t);
      headYaw = 0.0;
      earBlend = 0;
      shrug = 0.15;
      curl = THREE.MathUtils.lerp(0.75, 0.35, t);
      const rimDist = Math.max(0.055, 0.22 - t * 0.165);
      this._crewShellPos.copy(this._crewMuzzle).addScaledVector(this._crewBore, rimDist);
    } else {
      const t = u < 0.90 ? smooth01((u - 0.74) / 0.16) : 1.0;
      if (sk.shell) sk.shell.visible = false;
      const yTurn = THREE.MathUtils.lerp(relMuzzle, relDuckOld, t);
      kneel = t;
      hipsY = THREE.MathUtils.lerp(0.75, 0.45, t);
      hipsYaw = yTurn * 0.48;
      torsoYaw = yTurn * 0.52;
      torsoPitch = THREE.MathUtils.lerp(0.16, 0.62, t);
      headPitch = THREE.MathUtils.lerp(0.02, 0.28, t);
      headYaw = THREE.MathUtils.lerp(0.0, -0.50, t);
      earBlend = t;
      shrug = 0.15 + 0.85 * t;
      curl = THREE.MathUtils.lerp(0.35, 0.15, t);
      this._crewShellPos.copy(this._crewMuzzle).addScaledVector(this._crewBore, 0.055);
    }

    this._skVecC.set(Math.cos(sk.baseYaw + hipsYaw), 0, -Math.sin(sk.baseYaw + hipsYaw));
    this._skTargetHandL.copy(this._crewShellPos).addScaledVector(this._skVecC, 0.048).addScaledVector(this._crewBore, -0.02);
    this._skTargetHandR.copy(this._crewShellPos).addScaledVector(this._skVecC, -0.048).addScaledVector(this._crewBore, 0.02);

    this.applySkinnedLoaderPose(
      hipsY,
      hipsYaw,
      torsoPitch,
      torsoYaw,
      headPitch,
      headYaw,
      kneel,
      this._skTargetHandL,
      this._skTargetHandR,
      earBlend,
      curl,
      shrug,
    );
  }

  /** Shows or hides color-coded 3D bone pivots & coordinate axes directly attached to each rig node. */
  public setRigOverlayVisible(visible: boolean): void {
    this.rigVisible = visible;
    if (visible && this.rigMarkers.length === 0) {
      this.buildRigOverlay();
    }
    for (const m of this.rigMarkers) {
      m.visible = this.rigVisible;
    }
  }

  private buildRigOverlay(): void {
    const specs: Array<{ node: THREE.Object3D | null; color: number; radius: number; axes: number }> = [
      { node: this.baseNode ?? this.root.getObjectByName('baseplate_and_traverse_ring') ?? null, color: 0xf87171, radius: 0.09, axes: 0.42 },
      { node: this.yawNode ?? this.root.getObjectByName('upper_carriage') ?? null, color: 0x60a5fa, radius: 0.10, axes: 0.55 },
      { node: this.pitchNode ?? this.root.getObjectByName('cradle') ?? null, color: 0x4ade80, radius: 0.09, axes: 0.48 },
      { node: this.m777 ? this.root.getObjectByName('barrel_group') ?? null : null, color: 0xfbbf24, radius: 0.075, axes: 0.40 },
      { node: this.m777 ? this.root.getObjectByName('Muzzle_Socket') ?? null : null, color: 0x22d3ee, radius: 0.065, axes: 0.35 },
      { node: this.radarNode, color: 0x38bdf8, radius: 0.065, axes: 0.34 },
      { node: this.ejectSocket, color: 0xc084fc, radius: 0.06, axes: 0.28 },
    ];
    const seenEject = new Set<THREE.Object3D>();
    for (const slot of this.barrelSlots) {
      specs.push({ node: slot.recoilNode, color: 0xfbbf24, radius: 0.075, axes: 0.40 });
      specs.push({ node: slot.muzzleSocket, color: 0x22d3ee, radius: 0.065, axes: 0.35 });
      if (slot.ejectSocket && slot.ejectSocket !== this.ejectSocket && !seenEject.has(slot.ejectSocket)) {
        seenEject.add(slot.ejectSocket);
        specs.push({ node: slot.ejectSocket, color: 0xc084fc, radius: 0.06, axes: 0.28 });
      }
      if (slot.autoloader) {
        specs.push({ node: slot.autoloader.breechBlock, color: 0xf472b6, radius: 0.055, axes: 0.25 });
        if (slot.autoloader.loadingElevator) {
          specs.push({ node: slot.autoloader.loadingElevator, color: 0x38bdf8, radius: 0.055, axes: 0.25 });
        }
        specs.push({ node: slot.autoloader.rammerRod, color: 0xa3e635, radius: 0.055, axes: 0.25 });
      }
    }
    if (this.skinnedSoldiers.length > 0) {
      for (const s of this.skinnedSoldiers) {
        specs.push({ node: s.root, color: 0x38bdf8, radius: 0.055, axes: 0.25 });
      }
      if (this.skinnedSoldiers[0]?.shell) {
        specs.push({ node: this.skinnedSoldiers[0].shell, color: 0xfacc15, radius: 0.045, axes: 0.22 });
      }
      if (this.traverseWheelNode) specs.push({ node: this.traverseWheelNode, color: 0xf97316, radius: 0.05, axes: 0.22 });
      if (this.breechDoorNode) specs.push({ node: this.breechDoorNode, color: 0xf472b6, radius: 0.05, axes: 0.22 });
    } else if (this.crewLoader) {
      specs.push({ node: this.crewLoader.torso, color: 0x38bdf8, radius: 0.055, axes: 0.25 });
      specs.push({ node: this.crewLoader.shell, color: 0xfacc15, radius: 0.045, axes: 0.22 });
    }
    for (const spin of this.spinNodes) {
      specs.push({ node: spin.node, color: 0xfb923c, radius: 0.08, axes: 0.36 });
    }

    for (const s of specs) {
      if (!s.node) continue;
      const g = new THREE.Group();
      g.renderOrder = 99;

      const geo = new THREE.SphereGeometry(s.radius, 12, 10);
      const mat = new THREE.MeshBasicMaterial({
        color: s.color,
        depthTest: false,
        transparent: true,
        opacity: 0.92,
      });
      this.overlayDisposables.geometries.push(geo);
      this.overlayDisposables.materials.push(mat);

      const orb = new THREE.Mesh(geo, mat);
      orb.renderOrder = 99;
      g.add(orb);

      const axes = new THREE.AxesHelper(s.axes);
      axes.renderOrder = 99;
      const axesMat = axes.material as THREE.Material;
      axesMat.depthTest = false;
      axesMat.transparent = true;
      axesMat.opacity = 0.85;
      this.overlayDisposables.geometries.push(axes.geometry);
      this.overlayDisposables.materials.push(axesMat);
      g.add(axes);

      if (s.node === this.yawNode || s.node === this.pitchNode) {
        const ringGeo = new THREE.TorusGeometry(s.radius * 3.1, 0.014, 8, 32);
        if (s.node === this.yawNode) ringGeo.rotateX(Math.PI / 2);
        else ringGeo.rotateY(Math.PI / 2);
        const ringMat = new THREE.MeshBasicMaterial({
          color: s.color,
          depthTest: false,
          transparent: true,
          opacity: 0.65,
        });
        this.overlayDisposables.geometries.push(ringGeo);
        this.overlayDisposables.materials.push(ringMat);
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.renderOrder = 99;
        g.add(ring);
      }

      s.node.add(g);
      this.rigMarkers.push(g);
    }

    void UP;
  }

  public dispose(): void {
    this.m777?.dispose();
    for (const m of this.rigMarkers) {
      m.parent?.remove(m);
    }
    this.rigMarkers = [];
    for (const g of this.overlayDisposables.geometries) g.dispose();
    for (const m of this.overlayDisposables.materials) m.dispose();
    this.overlayDisposables.geometries = [];
    this.overlayDisposables.materials = [];
    for (const m of this.dischargeMats) m.dispose();
    this.dischargeMats.length = 0;
  }
}
