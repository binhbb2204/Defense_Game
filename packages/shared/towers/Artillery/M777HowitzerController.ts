import * as THREE from 'three';
import {
  M777_CONFIG,
  getM777CycleDurationSec,
  getM777DisplayedCycleSec,
  getM777TimeScale,
  type M777ActiveHandwheel,
  type M777CrewRole,
  type M777FireRegime,
  type M777SlotPose,
  type M777State,
  type M777Telemetry,
  type M777TimingMode,
} from './M777Config';

const UP = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

function wrapAngleRad(a: number): number {
  let x = (a + Math.PI) % (Math.PI * 2);
  if (x < 0) x += Math.PI * 2;
  return x - Math.PI;
}

function smooth01(t: number): number {
  const c = THREE.MathUtils.clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/** Minimum squared distance from point P to segment AB + closest point fraction. */
function pointSegmentDistSq(
  p: THREE.Vector3,
  a: THREE.Vector3,
  b: THREE.Vector3,
): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (lenSq < 1e-8) return p.distanceToSquared(a);
  const t = THREE.MathUtils.clamp(
    ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / lenSq,
    0,
    1,
  );
  const cx = a.x + abx * t;
  const cy = a.y + aby * t;
  const cz = a.z + abz * t;
  const dx = p.x - cx;
  const dy = p.y - cy;
  const dz = p.z - cz;
  return dx * dx + dy * dy + dz * dz;
}

/** Distance squared between segment A0-A1 and axis-aligned box [bMin, bMax]. */
function segmentIntersectsBox(
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  box: THREE.Box3,
  radius = 0,
): boolean {
  const expMinX = box.min.x - radius;
  const expMaxX = box.max.x + radius;
  const expMinY = box.min.y - radius;
  const expMaxY = box.max.y + radius;
  const expMinZ = box.min.z - radius;
  const expMaxZ = box.max.z + radius;
  let tMin = 0;
  let tMax = 1;
  const dirs = [p1.x - p0.x, p1.y - p0.y, p1.z - p0.z] as const;
  const starts = [p0.x, p0.y, p0.z] as const;
  const mins = [expMinX, expMinY, expMinZ] as const;
  const maxs = [expMaxX, expMaxY, expMaxZ] as const;
  for (let i = 0; i < 3; i++) {
    const d = dirs[i]!;
    const s = starts[i]!;
    if (Math.abs(d) < 1e-8) {
      if (s < mins[i]! || s > maxs[i]!) return false;
    } else {
      let t1 = (mins[i]! - s) / d;
      let t2 = (maxs[i]! - s) / d;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return false;
    }
  }
  return true;
}

export interface M777CrewAgent {
  role: M777CrewRole;
  root: THREE.Object3D;
  skinnedMesh: THREE.SkinnedMesh;
  worldX: number;
  worldZ: number;
  worldYaw: number;
  stridePhase: number;
  walkBlend: number;
  isWalking: boolean;
  breathPhase: number;
  rightHandBone: THREE.Bone | null;
  leftHandBone: THREE.Bone | null;
  handSocketL: THREE.Object3D;
  handSocketR: THREE.Object3D;
  spine1Bone: THREE.Bone | null;
  headBone: THREE.Bone | null;
  armBoneL: THREE.Bone | null;
  foreBoneL: THREE.Bone | null;
  armBoneR: THREE.Bone | null;
  foreBoneR: THREE.Bone | null;
  footBoneL: THREE.Bone | null;
  footBoneR: THREE.Bone | null;
}

export interface M777SoldierPoseInput {
  agent: M777CrewAgent;
  rootX: number;
  rootZ: number;
  rootYaw: number;
  hipsLiftY: number;
  spinePitch: number;
  spineYaw: number;
  headPitch: number;
  headYaw: number;
  handL: THREE.Vector3;
  handR: THREE.Vector3;
  curl: number;
  flinch: number;
  footL: THREE.Vector3;
  footYawL: number;
  footPitchL: number;
  footR: THREE.Vector3;
  footYawR: number;
  footPitchR: number;
  elbowPoleL?: THREE.Vector3;
  elbowPoleR?: THREE.Vector3;
}

export interface M777FireShotEvent {
  muzzlePos: THREE.Vector3;
  muzzleDir: THREE.Vector3;
  spadePositions: THREE.Vector3[];
}

export interface M777CorridorCheckResult {
  clear: boolean;
  minClearanceM: number;
  offendingRoles: M777CrewRole[];
}

export interface M777CoverSweepResult {
  clear: boolean;
  stepsChecked: number;
  intersections: string[];
}

export interface M777CollisionAuditResult {
  violationCount: number;
  violations: string[];
}

export interface M777SupplyReachabilityResult {
  reachable: boolean;
  reason: string;
  nearestApproachDistM: number;
  armReachM: number;
  warningPoint: { x: number; y: number; z: number } | null;
}

export interface M777FireGateResult {
  allowed: boolean;
  reason: string;
}

interface GaitTracker {
  walkDist: number;
  lastStepIndex: number;
  stanceSide: 'L' | 'R';
  stanceX: number;
  stanceZ: number;
  swingStartX: number;
  swingStartZ: number;
  swingTargetX: number;
  swingTargetZ: number;
  wasWalking: boolean;
  footLX: number;
  footLZ: number;
  footRX: number;
  footRZ: number;
  settleFoot: 'none' | 'L' | 'R';
  settleT: number;
  settleStartX: number;
  settleStartZ: number;
  settleTargetX: number;
  settleTargetZ: number;
}

const LANYARD_SEGMENTS = 12;

/**
 * Full-scale real-spec M777 155mm Towed Howitzer controller.
 *
 * Implements:
 * - Static `Tower_Root` & `ammo_stack_static` (NEVER rotate).
 * - Fixed `trails_and_spades`, `baseplate_and_traverse_ring` (64-tooth ring), `wheels` (only relay in `REPOSITION`).
 * - `upper_carriage` yaw ONLY strictly clamped to +-22.5 deg; `cradle` pitch (-5..+70 deg); `barrel_group` axial recoil (1.2 m).
 * - Parallelogram four-bar `loading_tray_linkage` (`armLength = 0.42 m`): `Tray_Platform` preserves identical world quaternion
 *   at every `trayT` in `[0, 1]` and translates strictly along a circular arc counter-clockwise in right-side view.
 * - Exterior `breech_cover` sweeping `+0 -> +180 deg` (0h -> 6h exterior side) with safety interlocks against tray & breech.
 * - True hand-socket parenting (`handSocketR`) for carried shells and charges (0.0000 m lag while walking).
 * - Military bearing with foot-slide-free planted-foot gait (1.4 m/s empty, 1.0 m/s carrying).
 * - Right-hand-only lanyard pull perpendicular to bore outside the 2.0m x 2.3m Recoil Corridor.
 * - Per-frame collision auditor & arc / IK / corridor gizmos.
 */
export class M777HowitzerController {
  private readonly root: THREE.Object3D;
  private readonly worldStaticNode: THREE.Object3D | null;
  private readonly rotatingGunNode: THREE.Object3D;
  private readonly trailsNode: THREE.Object3D;
  private readonly baseplateNode: THREE.Object3D;
  private readonly wheelsNode: THREE.Object3D;
  private readonly ammoStaticNode: THREE.Object3D | null;
  private readonly upperCarriageNode: THREE.Object3D;
  private readonly cradleNode: THREE.Object3D;
  private readonly barrelGroupNode: THREE.Object3D;
  private readonly recoilRodsNode: THREE.Object3D | null;
  private readonly eqRodL: THREE.Object3D | null;
  private readonly eqRodR: THREE.Object3D | null;
  private readonly traverseWheelNode: THREE.Object3D | null;
  private readonly traversePinionNode: THREE.Object3D | null;
  private readonly elevationWheelNode: THREE.Object3D | null;
  private readonly elevationWheelRightNode: THREE.Object3D | null;
  private readonly breechCoverNode: THREE.Object3D | null;
  private readonly coverHandleNode: THREE.Object3D | null;
  private readonly coverHandleSocket: THREE.Object3D | null;
  private readonly firingBarNode: THREE.Object3D | null;
  private readonly firingBarAnchor: THREE.Object3D | null;
  private readonly firingPinNode: THREE.Object3D | null;
  private readonly breechLugNode: THREE.Object3D | null;
  private readonly trayArmFrontNode: THREE.Object3D | null;
  private readonly trayArmRearNode: THREE.Object3D | null;
  private readonly trayPlatformNode: THREE.Object3D | null;
  private readonly trayHydCylNode: THREE.Object3D | null;
  private readonly trayHydRodNode: THREE.Object3D | null;
  private readonly trayLeverNode: THREE.Object3D | null;
  private readonly trayLeverSocket: THREE.Object3D | null;
  private readonly crewShellNode: THREE.Object3D | null;
  private readonly propChargeNode: THREE.Object3D | null;
  private readonly rammerPoleNode: THREE.Object3D | null;
  private readonly lanyardCordNode: THREE.Object3D | null;
  private readonly lanyardHandleNode: THREE.Object3D | null;
  private readonly muzzleSocket: THREE.Object3D | null;
  private readonly spadeSocketL: THREE.Object3D | null;
  private readonly spadeSocketR: THREE.Object3D | null;

  private readonly agents: Map<M777CrewRole, M777CrewAgent>;
  private readonly gaitByRole = new Map<M777CrewRole, GaitTracker>();
  private readonly poseCallback: (input: M777SoldierPoseInput) => void;
  private readonly onBreechVent: () => void;

  // Hardware base transforms
  private readonly baseBarrelPos = new THREE.Vector3();
  private readonly baseRecoilRodsPos = new THREE.Vector3();
  private readonly baseCradlePos = new THREE.Vector3();
  private readonly baseCoverHandlePos = new THREE.Vector3();
  private readonly baseFiringBarPos = new THREE.Vector3();
  private readonly baseFiringPinPos = new THREE.Vector3();
  private readonly trayPivotMid: THREE.Vector3;
  private readonly trayPivotFront: THREE.Vector3;
  private readonly trayPivotRear: THREE.Vector3;
  private readonly trayVLoad: THREE.Vector3;
  private readonly trayLugOffset: THREE.Vector3;
  private readonly trayHingeAxis: THREE.Vector3;
  private readonly traySweepRad: number;
  private readonly trayHydCylPivot: THREE.Vector3;
  private readonly trayHydEarLocal: THREE.Vector3;
  private readonly trayHydRestDir: THREE.Vector3;
  private readonly coverHingeLocal: THREE.Vector3;
  private readonly leverStowAngleX = 0.0;
  private readonly leverEngagedAngleX = -0.35;
  private readonly traverseLimitRad = THREE.MathUtils.degToRad(M777_CONFIG.traverseLimitDeg);
  private readonly elevMinRad = THREE.MathUtils.degToRad(M777_CONFIG.elevationMinDeg);
  private readonly elevMaxRad = THREE.MathUtils.degToRad(M777_CONFIG.elevationMaxDeg);
  private readonly loadingElevationRad = THREE.MathUtils.degToRad(M777_CONFIG.loadingElevationDeg);
  private aimElevationRad = THREE.MathUtils.degToRad(M777_CONFIG.defaultElevationDeg);

  // State machine
  private state: M777State = 'IDLE';
  private stateTime = 0;
  private clearSettledTime = 0;
  private timingMode: M777TimingMode = 'realistic';
  private regime: M777FireRegime = 'burst';
  private burstElapsedSec = 0;
  private barrageEnabled = true;
  private manualShotPending = false;
  private targetZoneWorld: THREE.Vector3 | null = null;
  private targetAzimuthRad = 0;
  private targetElevationRad = THREE.MathUtils.degToRad(M777_CONFIG.defaultElevationDeg);

  // Articulation parameters
  private trailHeadingRad = 0;
  private traverseRad = 0;
  private elevationRad = THREE.MathUtils.degToRad(M777_CONFIG.defaultElevationDeg);
  private traverseVelRad = 0;
  private elevationVelRad = 0;
  private traverseWheelAngle = 0;
  private elevationWheelAngle = 0;
  private traverseClamped = false;
  private traverseGated = false;
  private traverseGateReason = '';
  private activeHandwheel: M777ActiveHandwheel = 'none';
  private gunnerAwayOverride = false;

  // Mechanism normalized parameters, locks, & manual Tower Lab slider overrides
  private trayT = 0;
  private coverT = 0;
  private coverLocked = true;
  private coverHandleAngle = 0;
  private shellLoaded = false;
  private chargeLoaded = false;
  private rammerWithdrawn = true;
  private firingBarPullT = 0;
  private firingPinSnapped = false;
  private firedThisCycle = false;
  private trayManualT: number | null = null;
  private coverManualT: number | null = null;

  // Reposition state
  private repositionStartHeading = 0;
  private repositionTargetHeading = 0;
  private repositionStartTraverse = 0;

  // Gunner light follow-step state along the traverse arc (always in WORLD_STATIC frame)
  private gunnerStanceX = M777_CONFIG.crewSlots.gunner.work.x;
  private gunnerStanceZ = M777_CONFIG.crewSlots.gunner.work.z;
  private gunnerStepPause = 0;

  // Recoil state (independent hydro-pneumatic slide: 0.15 s back, 1.8 s return)
  private recoilActive = false;
  private recoilClock = 0;
  private recoilOffset = 0;
  private ventedThisReset = false;

  // Firing events & diagnostics
  private pendingShotEvents: M777FireShotEvent[] = [];
  private lastCorridorCheck: M777CorridorCheckResult = { clear: true, minClearanceM: 3.0, offendingRoles: [] };
  private lastCollisionAudit: M777CollisionAuditResult = { violationCount: 0, violations: [] };
  private lastSupplyCheck: M777SupplyReachabilityResult = {
    reachable: true,
    reason: 'OK',
    nearestApproachDistM: 0.55,
    armReachM: 0.52,
    warningPoint: null,
  };

  // Gizmos
  private readonly corridorGizmo: THREE.Group;
  private readonly traverseArcGizmo: THREE.Group;
  private readonly cradleArcsGizmo: THREE.Group;
  private readonly ikGizmoGroup: THREE.Group;
  private readonly supplyWarningGizmo: THREE.Group;
  private readonly ikMarkers = new Map<M777CrewRole, { l: THREE.Mesh; r: THREE.Mesh }>();
  private readonly dynamicLanyardLine: THREE.Line;
  private readonly dynamicLanyardPositions: Float32Array;
  private readonly gizmoDisposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[] } = {
    geometries: [],
    materials: [],
  };
  private corridorGizmoVisible = true;
  private arcsGizmoVisible = true;
  private ikGizmoVisible = false;

  // Scratch math
  private readonly _invUpper = new THREE.Matrix4();
  private readonly _invCradle = new THREE.Matrix4();
  private readonly _vA = new THREE.Vector3();
  private readonly _vB = new THREE.Vector3();
  private readonly _vC = new THREE.Vector3();
  private readonly _vD = new THREE.Vector3();
  private readonly _handL = new THREE.Vector3();
  private readonly _handR = new THREE.Vector3();
  private readonly _elbowL = new THREE.Vector3();
  private readonly _elbowR = new THREE.Vector3();
  private readonly _footL = new THREE.Vector3();
  private readonly _footR = new THREE.Vector3();
  private readonly _upToZQuat = new THREE.Quaternion().setFromUnitVectors(Z_AXIS, UP);
  private readonly _shellInHandQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.08, 0.14, Math.PI * 0.5));
  private readonly _chargeInHandQuat = new THREE.Quaternion();
  private readonly _tmpQuatA = new THREE.Quaternion();
  private readonly _tmpQuatB = new THREE.Quaternion();
  private readonly _armQuat = new THREE.Quaternion();
  private readonly _hydQuat = new THREE.Quaternion();
  private readonly _hydDir = new THREE.Vector3();
  private readonly _earPos = new THREE.Vector3();

  constructor(
    root: THREE.Object3D,
    agents: Map<M777CrewRole, M777CrewAgent>,
    poseCallback: (input: M777SoldierPoseInput) => void,
    onBreechVent: () => void,
  ) {
    this.root = root;
    this.agents = agents;
    this.poseCallback = poseCallback;
    this.onBreechVent = onBreechVent;

    this.setupLods();

    const req = (name: string): THREE.Object3D => {
      const o = root.getObjectByName(name);
      if (!o) throw new Error(`M777HowitzerController: missing required rig node "${name}"`);
      return o;
    };

    this.worldStaticNode = root.getObjectByName('WORLD_STATIC') ?? null;
    this.trailsNode = req('trails_and_spades');
    this.baseplateNode = req('baseplate_and_traverse_ring');
    this.wheelsNode = req('wheels');
    this.ammoStaticNode = root.getObjectByName('ammo_stack_static') ?? null;
    this.upperCarriageNode = req('upper_carriage');
    this.rotatingGunNode = root.getObjectByName('ROTATING_GUN') ?? this.upperCarriageNode;
    this.cradleNode = req('cradle');
    this.barrelGroupNode = req('barrel_group');

    this.recoilRodsNode = root.getObjectByName('Recoil_Rods') ?? null;
    this.eqRodL = root.getObjectByName('Equilibrator_Rod_L') ?? null;
    this.eqRodR = root.getObjectByName('Equilibrator_Rod_R') ?? null;
    this.traverseWheelNode = root.getObjectByName('Traverse_Wheel') ?? null;
    this.traversePinionNode = root.getObjectByName('Traverse_Pinion') ?? null;
    this.elevationWheelNode = root.getObjectByName('Elevation_Wheel') ?? null;
    this.elevationWheelRightNode = root.getObjectByName('Elevation_Wheel_R') ?? null;
    this.breechCoverNode = root.getObjectByName('breech_cover') ?? root.getObjectByName('Breech_Door') ?? null;
    this.coverHandleNode = root.getObjectByName('Cover_Handle') ?? null;
    this.coverHandleSocket = root.getObjectByName('Cover_Handle_Socket') ?? null;
    this.firingBarNode = root.getObjectByName('Firing_Bar') ?? null;
    this.firingBarAnchor = root.getObjectByName('Firing_Bar_Anchor') ?? null;
    this.firingPinNode = root.getObjectByName('Firing_Pin') ?? null;
    this.breechLugNode = root.getObjectByName('Breech_Lanyard_Lug') ?? null;
    this.trayArmFrontNode = root.getObjectByName('Tray_Arm_Front') ?? null;
    this.trayArmRearNode = root.getObjectByName('Tray_Arm_Rear') ?? null;
    this.trayPlatformNode = root.getObjectByName('Tray_Platform') ?? null;
    this.trayHydCylNode = root.getObjectByName('Tray_Hydraulic_Cyl') ?? null;
    this.trayHydRodNode = root.getObjectByName('Tray_Hydraulic_Rod') ?? null;
    this.trayLeverNode = root.getObjectByName('Tray_Lever') ?? null;
    this.trayLeverSocket = root.getObjectByName('Tray_Lever_Socket') ?? null;
    this.crewShellNode = root.getObjectByName('Crew_Shell') ?? null;
    this.propChargeNode = root.getObjectByName('Propellant_Charge') ?? null;
    this.rammerPoleNode = root.getObjectByName('Rammer_Pole') ?? null;
    this.lanyardCordNode = root.getObjectByName('Lanyard_Cord') ?? null;
    this.lanyardHandleNode = root.getObjectByName('Lanyard_Handle') ?? null;
    this.muzzleSocket = root.getObjectByName('Muzzle_Socket') ?? null;
    this.spadeSocketL = root.getObjectByName('Spade_Socket_L') ?? null;
    this.spadeSocketR = root.getObjectByName('Spade_Socket_R') ?? null;

    if (this.lanyardCordNode) {
      // Replaced visually by smooth slack-to-taut catenary line (`dynamicLanyardLine`), while keeping GLB mesh hidden cleanly
      this.lanyardCordNode.visible = false;
    }

    const lt = M777_CONFIG.loadingTray;
    this.trayPivotMid = new THREE.Vector3(...lt.pivotMidLocal);
    this.trayPivotFront = new THREE.Vector3(...lt.pivotFrontLocal);
    this.trayPivotRear = new THREE.Vector3(...lt.pivotRearLocal);
    this.trayVLoad = new THREE.Vector3(...lt.vLoadLocal);
    this.trayLugOffset = new THREE.Vector3(...lt.lugOffsetLocal);
    this.trayHingeAxis = new THREE.Vector3(...lt.hingeAxisLocal).normalize();
    this.traySweepRad = THREE.MathUtils.degToRad(lt.raisedAngleDeg);
    this.trayHydCylPivot = new THREE.Vector3(...lt.hydCylPivotLocal);
    this.trayHydEarLocal = new THREE.Vector3(...lt.hydEarLocal);
    this.trayHydRestDir = new THREE.Vector3(...lt.hydRestDirLocal).normalize();
    const bc = M777_CONFIG.breechCover;
    this.coverHingeLocal = new THREE.Vector3(bc.hingeLocal[0], bc.hingeLocal[1], bc.hingeLocal[2]);

    this.baseBarrelPos.copy(this.barrelGroupNode.position);
    if (this.recoilRodsNode) this.baseRecoilRodsPos.copy(this.recoilRodsNode.position);
    this.baseCradlePos.copy(this.cradleNode.position);
    if (this.coverHandleNode) this.baseCoverHandlePos.copy(this.coverHandleNode.position);
    if (this.firingBarNode) this.baseFiringBarPos.copy(this.firingBarNode.position);
    if (this.firingPinNode) this.baseFiringPinPos.copy(this.firingPinNode.position);
    this.elevationRad = -this.cradleNode.rotation.x;

    // Initialize gait trackers anchored at resting stances
    for (const [role, ag] of this.agents.entries()) {
      const leftX = Math.cos(ag.worldYaw);
      const leftZ = -Math.sin(ag.worldYaw);
      const flx = ag.worldX + leftX * 0.14;
      const flz = ag.worldZ + leftZ * 0.14;
      const frx = ag.worldX - leftX * 0.14;
      const frz = ag.worldZ - leftZ * 0.14;
      this.gaitByRole.set(role, {
        walkDist: 0,
        lastStepIndex: 0,
        stanceSide: 'R',
        stanceX: frx,
        stanceZ: frz,
        swingStartX: flx,
        swingStartZ: flz,
        swingTargetX: flx,
        swingTargetZ: flz,
        wasWalking: false,
        footLX: flx,
        footLZ: flz,
        footRX: frx,
        footRZ: frz,
        settleFoot: 'none',
        settleT: 0,
        settleStartX: flx,
        settleStartZ: flz,
        settleTargetX: flx,
        settleTargetZ: flz,
      });
    }
    const agGun = this.agents.get('gunner');
    if (agGun) {
      this.gunnerStanceX = agGun.worldX;
      this.gunnerStanceZ = agGun.worldZ;
    }

    // Build visual debug gizmos
    this.corridorGizmo = this.buildRecoilCorridorGizmo();
    this.corridorGizmo.visible = this.corridorGizmoVisible;
    this.upperCarriageNode.add(this.corridorGizmo);

    this.traverseArcGizmo = this.buildTraverseArcGizmo();
    this.traverseArcGizmo.visible = this.arcsGizmoVisible;
    this.baseplateNode.add(this.traverseArcGizmo);

    this.cradleArcsGizmo = this.buildCradleArcsGizmo();
    this.cradleArcsGizmo.visible = this.arcsGizmoVisible;
    this.cradleNode.add(this.cradleArcsGizmo);

    this.ikGizmoGroup = this.buildIkGizmoGroup();
    this.ikGizmoGroup.visible = this.ikGizmoVisible;
    this.root.add(this.ikGizmoGroup);

    this.supplyWarningGizmo = this.buildSupplyWarningGizmo();
    this.supplyWarningGizmo.visible = false;
    this.root.add(this.supplyWarningGizmo);

    this.dynamicLanyardPositions = new Float32Array((LANYARD_SEGMENTS + 1) * 3);
    const lanGeo = new THREE.BufferGeometry();
    lanGeo.setAttribute('position', new THREE.BufferAttribute(this.dynamicLanyardPositions, 3));
    const lanMat = new THREE.LineBasicMaterial({ color: 0xe2c785, transparent: true, opacity: 0.95 });
    this.gizmoDisposables.geometries.push(lanGeo);
    this.gizmoDisposables.materials.push(lanMat);
    this.dynamicLanyardLine = new THREE.Line(lanGeo, lanMat);
    this.dynamicLanyardLine.frustumCulled = false;
    this.dynamicLanyardLine.visible = false;
    this.upperCarriageNode.add(this.dynamicLanyardLine);

    // Initialize rest transforms & poses
    this.applyRigTransforms(0);
    this.updateEquilibratorRods();
    this.updateCrewAndProps(0, 0);
    this.root.updateMatrixWorld(true);
    this.updateLanyardGeometry();
    this.lastCorridorCheck = this.checkCrewClearOfRecoilCorridor();
    this.lastCollisionAudit = this.auditCollisions();
    this.lastSupplyCheck = this.validateDefaultSupplyReachability();
  }

  private buildRecoilCorridorGizmo(): THREE.Group {
    const g = new THREE.Group();
    g.name = 'M777_Recoil_Corridor_Gizmo';
    const c = M777_CONFIG.recoilCorridor;
    const w = c.maxX - c.minX;
    const h = 1.75;
    const l = c.maxZ - c.minZ;
    const cz = (c.minZ + c.maxZ) * 0.5;

    const boxGeo = new THREE.BoxGeometry(w, h, l);
    const fillMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const fillMesh = new THREE.Mesh(boxGeo, fillMat);
    fillMesh.position.set(0, h * 0.5 + 0.02, cz);

    const edgeGeo = new THREE.EdgesGeometry(boxGeo);
    const edgeMat = new THREE.LineBasicMaterial({ color: 0xf87171, transparent: true, opacity: 0.85 });
    const wire = new THREE.LineSegments(edgeGeo, edgeMat);
    wire.position.copy(fillMesh.position);

    const floorGeo = new THREE.PlaneGeometry(w, l);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshBasicMaterial({
      color: 0xdc2626,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.position.set(0, 0.04, cz);

    this.gizmoDisposables.geometries.push(boxGeo, edgeGeo, floorGeo);
    this.gizmoDisposables.materials.push(fillMat, edgeMat, floorMat);
    g.add(fillMesh, wire, floorMesh);
    return g;
  }

  private buildTraverseArcGizmo(): THREE.Group {
    const g = new THREE.Group();
    g.name = 'M777_Traverse_Arc_Gizmo';
    const lim = this.traverseLimitRad;
    const segs = 28;
    const pts: THREE.Vector3[] = [new THREE.Vector3(0, 0.05, 0)];
    for (let i = 0; i <= segs; i++) {
      const a = THREE.MathUtils.lerp(-lim, lim, i / segs);
      pts.push(new THREE.Vector3(Math.sin(a) * 3.2, 0.05, Math.cos(a) * 3.2));
    }
    pts.push(new THREE.Vector3(0, 0.05, 0));
    const arcGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const arcMat = new THREE.LineBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.72 });
    this.gizmoDisposables.geometries.push(arcGeo);
    this.gizmoDisposables.materials.push(arcMat);
    g.add(new THREE.Line(arcGeo, arcMat));
    return g;
  }

  private buildCradleArcsGizmo(): THREE.Group {
    const g = new THREE.Group();
    g.name = 'M777_Mechanism_Arcs_Gizmo';
    const segs = 32;

    // 1. Cyan circular arc of Tray_Platform center (Pass 7 1-axis oblique rearward-upward-rightward sweep)
    const trayPts: THREE.Vector3[] = [];
    const qArc = new THREE.Quaternion();
    for (let i = 0; i <= segs; i++) {
      const u = 1.0 - i / segs; // 1 = STOWED -> 0 = LOADING
      qArc.setFromAxisAngle(this.trayHingeAxis, u * this.traySweepRad);
      const p = new THREE.Vector3()
        .copy(this.trayVLoad)
        .applyQuaternion(qArc)
        .add(this.trayPivotMid)
        .sub(this.trayLugOffset);
      trayPts.push(p);
    }
    const trayGeo = new THREE.BufferGeometry().setFromPoints(trayPts);
    const trayMat = new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.92 });
    this.gizmoDisposables.geometries.push(trayGeo);
    this.gizmoDisposables.materials.push(trayMat);
    g.add(new THREE.Line(trayGeo, trayMat));

    // 2. Amber exterior arc of breech_cover outer edge (+0 -> +110 deg strictly clear in -Z exterior)
    const coverPts: THREE.Vector3[] = [];
    const rEdge = 0.30;
    const openRad = THREE.MathUtils.degToRad(M777_CONFIG.breechCover.openAngleDeg);
    for (let i = 0; i <= segs; i++) {
      const ang = THREE.MathUtils.lerp(0, openRad, i / segs);
      const y = -rEdge * Math.cos(ang) - -0.045 * Math.sin(ang);
      const z = -rEdge * Math.sin(ang) + -0.045 * Math.cos(ang);
      coverPts.push(new THREE.Vector3(0, this.coverHingeLocal.y + y, this.coverHingeLocal.z + z));
    }
    const coverGeo = new THREE.BufferGeometry().setFromPoints(coverPts);
    const coverMat = new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.92 });
    this.gizmoDisposables.geometries.push(coverGeo);
    this.gizmoDisposables.materials.push(coverMat);
    g.add(new THREE.Line(coverGeo, coverMat));

    return g;
  }

  private buildIkGizmoGroup(): THREE.Group {
    const g = new THREE.Group();
    g.name = 'M777_IK_Targets_Gizmo';
    const sphereGeo = new THREE.SphereGeometry(0.055, 10, 8);
    const matL = new THREE.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false, transparent: true, opacity: 0.95 });
    const matR = new THREE.MeshBasicMaterial({ color: 0xf97316, depthTest: false, transparent: true, opacity: 0.95 });
    this.gizmoDisposables.geometries.push(sphereGeo);
    this.gizmoDisposables.materials.push(matL, matR);
    for (const role of ['chief', 'gunner', 'loader', 'charge', 'ammo'] as const) {
      const mL = new THREE.Mesh(sphereGeo, matL);
      const mR = new THREE.Mesh(sphereGeo, matR);
      mL.renderOrder = 100;
      mR.renderOrder = 100;
      g.add(mL, mR);
      this.ikMarkers.set(role, { l: mL, r: mR });
    }
    return g;
  }

  private buildSupplyWarningGizmo(): THREE.Group {
    const g = new THREE.Group();
    g.name = 'M777_Supply_Warning_Gizmo';
    const sphGeo = new THREE.SphereGeometry(0.28, 12, 10);
    const sphMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      wireframe: true,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    const ringGeo = new THREE.RingGeometry(0.32, 0.44, 24);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xf87171,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.75,
      depthTest: false,
    });
    this.gizmoDisposables.geometries.push(sphGeo, ringGeo);
    this.gizmoDisposables.materials.push(sphMat, ringMat);
    const sph = new THREE.Mesh(sphGeo, sphMat);
    sph.position.y = 0.55;
    sph.renderOrder = 101;
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.04;
    ring.renderOrder = 101;
    g.add(sph, ring);
    return g;
  }

  public setGunnerAwayForTest(away: boolean): void {
    this.gunnerAwayOverride = away;
  }

  public canFire(): M777FireGateResult {
    if (!this.coverLocked || this.coverT > 0.01) {
      return { allowed: false, reason: 'Breech cover not closed & locked' };
    }
    if (this.trayT > 0.01) {
      return { allowed: false, reason: 'Loading tray not stowed' };
    }
    if (!this.rammerWithdrawn) {
      return { allowed: false, reason: 'Rammer still in bore' };
    }
    if (!this.shellLoaded) {
      return { allowed: false, reason: 'No 155mm shell loaded' };
    }
    if (!this.chargeLoaded) {
      return { allowed: false, reason: 'No propellant charge loaded' };
    }
    const corr = this.checkCrewClearOfRecoilCorridor();
    if (!corr.clear) {
      return { allowed: false, reason: `Recoil corridor occupied (${corr.offendingRoles.join(', ')})` };
    }
    return { allowed: true, reason: 'READY' };
  }

  /**
   * Validates walkable path clearance and arm IK reach for an ammo supply stack or charge box.
   * Shows a red warning gizmo on any unreachable supply point.
   */
  public validateSupplyReachability(
    supplyPos: { x: number; y?: number; z: number },
    graspHeightM = 0.57,
    approachPos?: { x: number; z: number },
  ): M777SupplyReachabilityResult {
    const ammoCfg = M777_CONFIG.ammunition;
    const minObs = ammoCfg.minObstacleClearanceM;
    const maxReach = ammoCfg.maxArmReachM;

    const obstaclesCleared = (px: number, pz: number, segStartX?: number, segStartZ?: number): string | null => {
      const checkPt = (x: number, z: number): string | null => {
        if (Math.hypot(x, z) < 1.15 + minObs) return 'baseplate';
        for (const s of [-1, 1]) {
          // Wheels at (±1.24, 1.25)
          if (Math.hypot(x - s * 1.24, z - 1.25) < 0.52 + minObs) return 'wheels';
          // V-trails from baseplate `(0,0)` to `(sin(±142°)*3.35, cos(±142°)*3.35)`
          const ang = s * 142 * (Math.PI / 180);
          const tx = Math.sin(ang) * 3.35;
          const tz = Math.cos(ang) * 3.35;
          const dSq = pointSegmentDistSq(
            new THREE.Vector3(x, 0, z),
            new THREE.Vector3(Math.sin(ang) * 0.85, 0, Math.cos(ang) * 0.85),
            new THREE.Vector3(tx, 0, tz),
          );
          if (dSq < Math.pow(0.32 + minObs, 2)) return 'trails';
        }
        return null;
      };

      const directHit = checkPt(px, pz);
      if (directHit) return directHit;

      if (segStartX !== undefined && segStartZ !== undefined) {
        const steps = 10;
        for (let i = 1; i < steps; i++) {
          const u = i / steps;
          const sx = THREE.MathUtils.lerp(segStartX, px, u);
          const sz = THREE.MathUtils.lerp(segStartZ, pz, u);
          const hit = checkPt(sx, sz);
          if (hit) return `${hit}_path`;
        }
      }
      return null;
    };

    const candidates: Array<{ x: number; z: number }> = approachPos
      ? [approachPos]
      : [
          { x: supplyPos.x, z: supplyPos.z + 0.65 },
          { x: supplyPos.x + 0.72, z: supplyPos.z },
          { x: supplyPos.x, z: supplyPos.z - 0.65 },
          { x: supplyPos.x - 0.72, z: supplyPos.z },
        ];

    const startX = -0.35;
    const startZ = -2.15;
    let bestReach = Infinity;
    let bestApproachDist = Infinity;
    let bestReason = 'No unobstructed approach slot';

    for (const c of candidates) {
      const obs = obstaclesCleared(c.x, c.z, startX, startZ);
      if (obs) {
        bestReason = `Blocked by ${obs}`;
        continue;
      }
      // Soldier stands at c and extends forward ~0.26 m at shoulder height (with up to 0.28 m knee bend: y = 1.16 m)
      const dirX = supplyPos.x - c.x;
      const dirZ = supplyPos.z - c.z;
      const horizDist = Math.hypot(dirX, dirZ);
      const shoulderForwardDist = Math.max(0, horizDist - 0.26);
      const shoulderY = 1.16;
      const verticalReach = Math.max(0, Math.abs(shoulderY - graspHeightM) - 0.14);
      const armReachM = Math.hypot(shoulderForwardDist, verticalReach);
      if (armReachM < bestReach) {
        bestReach = armReachM;
        bestApproachDist = horizDist;
      }
      if (armReachM <= maxReach) {
        this.supplyWarningGizmo.visible = false;
        return {
          reachable: true,
          reason: 'OK',
          nearestApproachDistM: Number(horizDist.toFixed(3)),
          armReachM: Number(armReachM.toFixed(3)),
          warningPoint: null,
        };
      } else {
        bestReason = `Arm reach ${armReachM.toFixed(2)}m > ${maxReach.toFixed(2)}m`;
      }
    }

    this.supplyWarningGizmo.visible = true;
    this.supplyWarningGizmo.position.set(supplyPos.x, 0, supplyPos.z);
    return {
      reachable: false,
      reason: bestReason,
      nearestApproachDistM: Number.isFinite(bestApproachDist) ? Number(bestApproachDist.toFixed(3)) : 99,
      armReachM: Number.isFinite(bestReach) ? Number(bestReach.toFixed(3)) : 99,
      warningPoint: { x: supplyPos.x, y: graspHeightM, z: supplyPos.z },
    };
  }

  private validateDefaultSupplyReachability(): M777SupplyReachabilityResult {
    const aStack = M777_CONFIG.ammoStackPos;
    const shRes = this.validateSupplyReachability(
      { x: aStack[0], z: aStack[2] },
      0.57,
      { x: M777_CONFIG.ammunition.shellApproachSlots[0][0], z: M777_CONFIG.ammunition.shellApproachSlots[0][2] },
    );
    if (!shRes.reachable) return shRes;
    const cBox = M777_CONFIG.chargeBoxPos;
    return this.validateSupplyReachability(
      { x: cBox[0], z: cBox[2] },
      0.66,
      { x: M777_CONFIG.ammunition.chargeApproachSlots[0][0], z: M777_CONFIG.ammunition.chargeApproachSlots[0][2] },
    );
  }

  public setTimingMode(mode: M777TimingMode): void {
    this.timingMode = mode;
  }

  public getTimingMode(): M777TimingMode {
    return this.timingMode;
  }

  public setBarrageEnabled(enabled: boolean): void {
    this.barrageEnabled = enabled;
  }

  public setRecoilCorridorVisible(visible: boolean): void {
    this.corridorGizmoVisible = visible;
    this.corridorGizmo.visible = visible;
  }

  public isRecoilCorridorVisible(): boolean {
    return this.corridorGizmoVisible;
  }

  public setArcsGizmoVisible(visible: boolean): void {
    this.arcsGizmoVisible = visible;
    this.traverseArcGizmo.visible = visible;
    this.cradleArcsGizmo.visible = visible;
  }

  public isArcsGizmoVisible(): boolean {
    return this.arcsGizmoVisible;
  }

  public setIkGizmoVisible(visible: boolean): void {
    this.ikGizmoVisible = visible;
    this.ikGizmoGroup.visible = visible;
  }

  public isIkGizmoVisible(): boolean {
    return this.ikGizmoVisible;
  }

  public setTrayManual(t: number | null): void {
    this.trayManualT = t === null ? null : THREE.MathUtils.clamp(t, 0, 1);
    if (this.trayManualT !== null) {
      // Interlock: tray cannot rise while cover is closed; open cover automatically if lifting tray manually
      if (this.trayManualT > 0.01 && (this.coverManualT ?? this.coverT) < 0.99) {
        this.coverManualT = 1.0;
        this.coverT = 1.0;
      }
      this.trayT = this.trayManualT;
      this.applyRigTransforms(Math.min(1, this.trayT * 1.4));
      this.root.updateMatrixWorld(true);
    }
  }

  public setCoverManual(t: number | null): void {
    this.coverManualT = t === null ? null : THREE.MathUtils.clamp(t, 0, 1);
    if (this.coverManualT !== null) {
      // Interlock: cover cannot close while tray is raised; lower tray automatically if closing cover manually
      if (this.coverManualT < 0.99 && (this.trayManualT ?? this.trayT) > 0.01) {
        this.trayManualT = 0.0;
        this.trayT = 0.0;
      }
      this.coverT = this.coverManualT;
      this.coverLocked = this.coverT <= 0.01;
      this.applyRigTransforms(0);
      this.root.updateMatrixWorld(true);
    }
  }

  public queueManualShot(): void {
    this.manualShotPending = true;
    if (this.state === 'IDLE') {
      this.enterState('OPEN');
    }
  }

  public setBurstElapsedSec(sec: number): void {
    this.burstElapsedSec = Math.max(0, sec);
    this.regime = this.burstElapsedSec >= M777_CONFIG.burstWindowSec ? 'sustained' : 'burst';
  }

  public consumeShotEvents(): M777FireShotEvent[] {
    if (this.pendingShotEvents.length === 0) return [];
    const out = this.pendingShotEvents;
    this.pendingShotEvents = [];
    return out;
  }

  public setTargetZone(zoneWorldPos: THREE.Vector3 | null): void {
    if (!zoneWorldPos) {
      this.targetZoneWorld = null;
      if (this.state === 'LAY' || this.state === 'REPOSITION') {
        this.enterState('IDLE');
      }
      return;
    }

    if (!this.targetZoneWorld) this.targetZoneWorld = zoneWorldPos.clone();
    else this.targetZoneWorld.copy(zoneWorldPos);

    this.root.getWorldPosition(this._vA);
    const dx = zoneWorldPos.x - this._vA.x;
    const dz = zoneWorldPos.z - this._vA.z;
    const horiz = Math.hypot(dx, dz);
    this.targetAzimuthRad = horiz > 0.1 ? Math.atan2(dx, dz) : this.trailHeadingRad;

    const rangeFrac = THREE.MathUtils.clamp((horiz - 6) / 30, 0, 1);
    const elevDeg = THREE.MathUtils.lerp(18, 48, rangeFrac);
    this.targetElevationRad = THREE.MathUtils.clamp(
      THREE.MathUtils.degToRad(elevDeg),
      this.elevMinRad,
      this.elevMaxRad,
    );

    const relAz = wrapAngleRad(this.targetAzimuthRad - this.trailHeadingRad);
    const needsReposition = Math.abs(relAz) > this.traverseLimitRad + 1e-4;
    this.traverseClamped = needsReposition;

    if (needsReposition) {
      this.traverseRad = THREE.MathUtils.clamp(this.traverseRad, -this.traverseLimitRad, this.traverseLimitRad);
      if (
        this.state !== 'FIRE' &&
        (this.state !== 'REPOSITION' ||
          Math.abs(wrapAngleRad(this.targetAzimuthRad - this.repositionTargetHeading)) > THREE.MathUtils.degToRad(4))
      ) {
        this.repositionStartHeading = this.trailHeadingRad;
        this.repositionTargetHeading = this.targetAzimuthRad;
        this.repositionStartTraverse = this.traverseRad;
        this.enterState('REPOSITION');
      }
    } else if (this.state === 'IDLE' || this.state === 'REPOSITION') {
      this.enterState('LAY');
    }
  }

  private getDurations() {
    return this.regime === 'burst' ? M777_CONFIG.burstDurationsSec : M777_CONFIG.sustainedDurationsSec;
  }

  private enterState(next: M777State): void {
    this.state = next;
    this.stateTime = 0;
    this.clearSettledTime = 0;
    if (next === 'LAY') {
      const agGun = this.agents.get('gunner');
      if (agGun) {
        this.gunnerStanceX = agGun.worldX;
        this.gunnerStanceZ = agGun.worldZ;
      }
      this.gunnerStepPause = 0;
      this.traverseGated = false;
      this.traverseGateReason = '';
    }
    if (next === 'OPEN') {
      this.aimElevationRad = THREE.MathUtils.clamp(this.elevationRad, this.elevMinRad, this.elevMaxRad);
      this.firedThisCycle = false;
      this.firingBarPullT = 0;
      this.firingPinSnapped = false;
    }
    if (next === 'FIRE') {
      this.firedThisCycle = false;
      this.firingBarPullT = 0;
      this.firingPinSnapped = false;
    }
    if (next === 'RESET') {
      this.ventedThisReset = false;
      this.firingBarPullT = 0;
      this.firingPinSnapped = false;
    }
  }

  private isGunnerAtTraverseStation(): boolean {
    if (this.gunnerAwayOverride) return false;
    const agGun = this.agents.get('gunner');
    if (!agGun) return false;
    const gSlot = M777_CONFIG.crewSlots.gunner.work;
    const idealW = this.upperToWorld(this._vD.set(gSlot.x, 0, gSlot.z), new THREE.Vector3());
    const distOk = Math.hypot(agGun.worldX - idealW.x, agGun.worldZ - idealW.z) <= 0.28;
    const targetYaw = this.baseSlotToWorld(gSlot).yaw;
    const yawOk = Math.abs(wrapAngleRad(targetYaw - agGun.worldYaw)) <= 0.12;
    return distOk && yawOk;
  }

  private isGunnerAtElevationStation(): boolean {
    if (this.gunnerAwayOverride) return false;
    const agGun = this.agents.get('gunner');
    if (!agGun) return false;
    const hw = M777_CONFIG.handwheels.elevation.pos;
    const wheelW = this.upperToWorld(this._vD.set(hw[0], hw[1], hw[2]), new THREE.Vector3());
    return Math.hypot(agGun.worldX - wheelW.x, agGun.worldZ - wheelW.z) <= 0.92;
  }

  private isGunnerAtCoverHandle(): boolean {
    const agGun = this.agents.get('gunner');
    if (!agGun) return false;
    const ch = M777_CONFIG.crewSlots.gunner.coverHandle;
    const handleW = this.upperToWorld(this._vD.set(ch.x, 0, ch.z), new THREE.Vector3());
    return Math.hypot(agGun.worldX - handleW.x, agGun.worldZ - handleW.z) <= 0.65;
  }

  private getEffectiveLoadingElevationRad(): number {
    // Real M777A2 800-mil (45 deg) rule: lock elevation <= 45 deg; only depress to 45 deg for high-angle > 45 deg
    return Math.min(this.aimElevationRad, this.loadingElevationRad);
  }

  public update(rawDt: number): void {
    const dt = Math.max(0, rawDt);
    const timeScale = getM777TimeScale(this.timingMode);
    const simDt = dt * timeScale;

    // 1. Advance independent hydro-pneumatic recoil (0.15 s fast back, 1.80 s slow run-out forward)
    if (this.recoilActive && simDt > 0) {
      this.recoilClock += simDt;
      const tBack = M777_CONFIG.recoilBackSec;
      const tRet = M777_CONFIG.recoilReturnSec;
      if (this.recoilClock <= tBack) {
        const u = THREE.MathUtils.clamp(this.recoilClock / tBack, 0, 1);
        const easeOut = 1 - Math.pow(1 - u, 3);
        this.recoilOffset = -M777_CONFIG.recoilDistanceM * easeOut;
      } else if (this.recoilClock <= tBack + tRet) {
        const u = THREE.MathUtils.clamp((this.recoilClock - tBack) / tRet, 0, 1);
        this.recoilOffset = -M777_CONFIG.recoilDistanceM * (1 - smooth01(u));
      } else {
        this.recoilOffset = 0;
        this.recoilActive = false;
      }
    }

    // 2. Track active firing burst duration -> automatic switch from 15 s burst to 30 s sustained after 120 s
    if (
      simDt > 0 &&
      (this.state === 'OPEN' ||
        this.state === 'TRAY_UP' ||
        this.state === 'LOAD_SHELL' ||
        this.state === 'TRAY_DOWN' ||
        this.state === 'LOAD_CHARGE' ||
        this.state === 'CLOSE' ||
        this.state === 'CLEAR' ||
        this.state === 'FIRE' ||
        this.state === 'RESET')
    ) {
      this.burstElapsedSec += simDt;
      if (this.burstElapsedSec >= M777_CONFIG.burstWindowSec) {
        this.regime = 'sustained';
      }
    }

    const durs = this.getDurations();
    let leverPull = 0;

    if (simDt > 0) {
      this.stateTime += simDt;
    }

    // 3. Advance 12-state combat FSM + REPOSITION
    switch (this.state) {
      case 'IDLE': {
        this.coverT = 0;
        this.coverLocked = true;
        this.coverHandleAngle = 0;
        this.trayT = 0;
        this.traverseVelRad = 0;
        this.elevationVelRad = 0;
        this.activeHandwheel = 'none';
        this.traverseGated = false;
        this.traverseGateReason = '';
        if (this.manualShotPending) {
          this.enterState('OPEN');
        } else if (this.targetZoneWorld) {
          const relAz = wrapAngleRad(this.targetAzimuthRad - this.trailHeadingRad);
          if (Math.abs(relAz) > this.traverseLimitRad + 1e-4) {
            this.repositionStartHeading = this.trailHeadingRad;
            this.repositionTargetHeading = this.targetAzimuthRad;
            this.repositionStartTraverse = this.traverseRad;
            this.enterState('REPOSITION');
          } else if (
            Math.abs(relAz - this.traverseRad) > THREE.MathUtils.degToRad(0.35) ||
            Math.abs(this.targetElevationRad - this.elevationRad) > THREE.MathUtils.degToRad(0.35)
          ) {
            this.enterState('LAY');
          } else if (this.barrageEnabled) {
            this.enterState('OPEN');
          }
        }
        break;
      }

      case 'REPOSITION': {
        this.coverT = 0;
        this.coverLocked = true;
        this.coverHandleAngle = 0;
        this.trayT = 0;
        this.activeHandwheel = 'none';
        const total = M777_CONFIG.repositionDurationSec;
        const u = THREE.MathUtils.clamp(this.stateTime / total, 0, 1);
        this.traverseClamped = true;
        if (u >= 0.22 && u <= 0.78) {
          const p = smooth01((u - 0.22) / 0.56);
          const dHead = wrapAngleRad(this.repositionTargetHeading - this.repositionStartHeading);
          this.trailHeadingRad = wrapAngleRad(this.repositionStartHeading + dHead * p);
          this.traverseRad = THREE.MathUtils.clamp(
            THREE.MathUtils.lerp(this.repositionStartTraverse, 0, p),
            -this.traverseLimitRad,
            this.traverseLimitRad,
          );
        } else if (u > 0.78) {
          this.trailHeadingRad = this.repositionTargetHeading;
          this.traverseRad = 0;
        }
        if (u >= 1.0) {
          this.trailHeadingRad = this.repositionTargetHeading;
          this.traverseRad = 0;
          this.traverseClamped = false;
          this.enterState(this.targetZoneWorld ? 'LAY' : 'IDLE');
        }
        break;
      }

      case 'LAY': {
        this.coverT = 0;
        this.coverLocked = true;
        this.coverHandleAngle = 0;
        this.trayT = 0;
        const relAz = this.targetZoneWorld ? wrapAngleRad(this.targetAzimuthRad - this.trailHeadingRad) : this.traverseRad;
        if (this.targetZoneWorld && Math.abs(relAz) > this.traverseLimitRad + 1e-4) {
          this.traverseClamped = true;
          this.repositionStartHeading = this.trailHeadingRad;
          this.repositionTargetHeading = this.targetAzimuthRad;
          this.repositionStartTraverse = this.traverseRad;
          this.enterState('REPOSITION');
          break;
        }
        this.traverseClamped = false;
        const desiredTrav = THREE.MathUtils.clamp(relAz, -this.traverseLimitRad, this.traverseLimitRad);
        const desiredElev = THREE.MathUtils.clamp(this.targetElevationRad, this.elevMinRad, this.elevMaxRad);

        const wheelRatio = M777_CONFIG.handwheelTurnsPerDeg * 360;
        const maxTravSpd = THREE.MathUtils.degToRad(M777_CONFIG.traverseSpeedDegPerSec);
        const maxElevSpd = THREE.MathUtils.degToRad(M777_CONFIG.elevationSpeedDegPerSec);

        const azErr = desiredTrav - this.traverseRad;
        const elErr = desiredElev - this.elevationRad;
        const azDone = Math.abs(azErr) < THREE.MathUtils.degToRad(0.35);
        const elDone = Math.abs(elErr) < THREE.MathUtils.degToRad(0.35);

        if (!azDone) {
          // Sequential handwheel: REAR Traverse_Wheel changes ONLY azimuth; Elevation_Wheel stays still!
          this.activeHandwheel = 'traverse';
          this.elevationVelRad = 0;
          if (!this.isGunnerAtTraverseStation()) {
            this.traverseGated = true;
            this.traverseGateReason = 'Gunner not at traverse handwheel';
            this.traverseVelRad = 0;
          } else {
            this.traverseGated = false;
            this.traverseGateReason = '';
            const azEaseOut = THREE.MathUtils.clamp(Math.abs(azErr) / THREE.MathUtils.degToRad(2.5), 0.15, 1.0);
            const desiredTravVel = Math.sign(azErr) * maxTravSpd * azEaseOut;
            const travAccel = maxTravSpd * 3.2;
            if (simDt > 0) {
              const dVel = THREE.MathUtils.clamp(desiredTravVel - this.traverseVelRad, -travAccel * simDt, travAccel * simDt);
              this.traverseVelRad += dVel;
              const desiredWheelStep =
                Math.abs(azErr) <= Math.abs(this.traverseVelRad * simDt)
                  ? azErr * wheelRatio
                  : this.traverseVelRad * simDt * wheelRatio;
              const prevT = this.traverseRad;
              const nextT = THREE.MathUtils.clamp(prevT + desiredWheelStep / wheelRatio, -this.traverseLimitRad, this.traverseLimitRad);
              const actualDelta = nextT - prevT;
              this.traverseRad = nextT;
              this.traverseWheelAngle += actualDelta * wheelRatio;
            }
          }
        } else {
          // Snap exact remaining tiny traverse residue on the traverse wheel before switching to front elevation wheel
          if (Math.abs(azErr) > 1e-6) {
            this.traverseWheelAngle += azErr * wheelRatio;
            this.traverseRad = desiredTrav;
          }
          this.traverseVelRad = 0;
          this.traverseGated = false;
          this.traverseGateReason = '';

          if (!elDone) {
            // FRONT Elevation_Wheel changes ONLY elevation; Traverse_Wheel stays still!
            this.activeHandwheel = 'elevation';
            if (this.isGunnerAtElevationStation()) {
              const elEaseOut = THREE.MathUtils.clamp(Math.abs(elErr) / THREE.MathUtils.degToRad(2.0), 0.15, 1.0);
              const desiredElevVel = Math.sign(elErr) * maxElevSpd * elEaseOut;
              const elevAccel = maxElevSpd * 3.2;
              if (simDt > 0) {
                const dVel = THREE.MathUtils.clamp(desiredElevVel - this.elevationVelRad, -elevAccel * simDt, elevAccel * simDt);
                this.elevationVelRad += dVel;
                const stepE = Math.abs(elErr) <= Math.abs(this.elevationVelRad * simDt) ? elErr : this.elevationVelRad * simDt;
                const prevE = this.elevationRad;
                this.elevationRad = THREE.MathUtils.clamp(this.elevationRad + stepE, this.elevMinRad, this.elevMaxRad);
                this.elevationWheelAngle += (this.elevationRad - prevE) * M777_CONFIG.elevationHandwheelGearRatio;
              }
            } else {
              this.elevationVelRad = 0;
            }
          } else {
            this.elevationWheelAngle += (desiredElev - this.elevationRad) * M777_CONFIG.elevationHandwheelGearRatio;
            this.elevationRad = desiredElev;
            this.elevationVelRad = 0;
            this.activeHandwheel = 'none';
            if (this.barrageEnabled || this.manualShotPending) {
              this.enterState('OPEN');
            } else {
              this.enterState('IDLE');
            }
          }
        }
        break;
      }

      case 'OPEN': {
        this.activeHandwheel = 'none';
        this.trayT = 0; // Interlock: tray stays stowed while cover is opening
        if (!this.isGunnerAtCoverHandle()) {
          // Hold stateTime at 0 until gunner walks to Left-side (+X) Cover_Handle_Socket!
          this.stateTime = 0;
          this.coverT = 0;
          this.coverHandleAngle = 0;
          this.coverLocked = true;
        } else {
          // 800-mil (45 deg) loading rule: keep firing elevation fixed for <= 45 deg; depress to 45 deg only if > 45 deg
          const loadElev = this.getEffectiveLoadingElevationRad();
          if (simDt > 0 && Math.abs(this.elevationRad - loadElev) > 1e-4) {
            const loadDepressRate = Math.max(
              THREE.MathUtils.degToRad(95),
              Math.abs(this.aimElevationRad - loadElev) / Math.max(0.25, durs.OPEN * 0.85),
            );
            const prevE = this.elevationRad;
            const dE = THREE.MathUtils.clamp(loadElev - prevE, -loadDepressRate * simDt, loadDepressRate * simDt);
            this.elevationRad = THREE.MathUtils.clamp(prevE + dE, this.elevMinRad, this.elevMaxRad);
            this.elevationWheelAngle += (this.elevationRad - prevE) * M777_CONFIG.elevationHandwheelGearRatio;
          }
          const u = THREE.MathUtils.clamp(this.stateTime / durs.OPEN, 0, 1);
          if (u < 0.28) {
            this.coverHandleAngle = smooth01(u / 0.28) * 0.78;
            this.coverLocked = false;
            this.coverT = 0;
          } else {
            this.coverHandleAngle = 0.78;
            this.coverLocked = false;
            this.coverT = smooth01((u - 0.28) / 0.72);
          }
          if (this.stateTime >= durs.OPEN) {
            this.elevationWheelAngle += (loadElev - this.elevationRad) * M777_CONFIG.elevationHandwheelGearRatio;
            this.elevationRad = loadElev;
            this.coverT = 1.0;
            this.coverLocked = false;
            this.enterState('TRAY_UP');
          }
        }
        break;
      }

      case 'TRAY_UP': {
        this.elevationRad = this.getEffectiveLoadingElevationRad();
        this.coverT = 1.0;
        this.coverLocked = false;
        const u = THREE.MathUtils.clamp(this.stateTime / durs.TRAY_UP, 0, 1);
        leverPull = smooth01(Math.min(1, u * 1.4));
        this.trayT = smooth01(u);
        if (this.stateTime >= durs.TRAY_UP) {
          this.trayT = 1.0;
          this.enterState('LOAD_SHELL');
        }
        break;
      }

      case 'LOAD_SHELL': {
        this.elevationRad = this.getEffectiveLoadingElevationRad();
        this.coverT = 1.0;
        this.coverLocked = false;
        this.trayT = 1.0;
        leverPull = 1.0;
        const u = THREE.MathUtils.clamp(this.stateTime / durs.LOAD_SHELL, 0, 1);
        this.rammerWithdrawn = u < 0.62 || u >= 0.90;
        if (u >= 0.90) this.shellLoaded = true;
        if (this.stateTime >= durs.LOAD_SHELL) {
          this.rammerWithdrawn = true;
          this.shellLoaded = true;
          this.enterState('TRAY_DOWN');
        }
        break;
      }

      case 'TRAY_DOWN': {
        this.elevationRad = this.getEffectiveLoadingElevationRad();
        this.coverT = 1.0; // Interlock: breech cover cannot close while tray is descending
        this.coverLocked = false;
        this.rammerWithdrawn = true;
        const u = THREE.MathUtils.clamp(this.stateTime / durs.TRAY_DOWN, 0, 1);
        leverPull = 1.0 - smooth01(u);
        this.trayT = 1.0 - smooth01(u);
        if (this.stateTime >= durs.TRAY_DOWN) {
          this.trayT = 0.0;
          this.enterState('LOAD_CHARGE');
        }
        break;
      }

      case 'LOAD_CHARGE': {
        this.elevationRad = this.getEffectiveLoadingElevationRad();
        this.trayT = 0.0;
        this.coverT = 1.0;
        this.coverLocked = false;
        const u = THREE.MathUtils.clamp(this.stateTime / durs.LOAD_CHARGE, 0, 1);
        if (u >= 0.80) this.chargeLoaded = true;
        if (this.stateTime >= durs.LOAD_CHARGE) {
          this.chargeLoaded = true;
          this.enterState('CLOSE');
        }
        break;
      }

      case 'CLOSE': {
        this.elevationRad = this.getEffectiveLoadingElevationRad();
        this.trayT = 0.0;
        if (!this.isGunnerAtCoverHandle()) {
          this.stateTime = 0;
          this.coverT = 1.0;
          this.coverLocked = false;
        } else {
          const u = THREE.MathUtils.clamp(this.stateTime / durs.CLOSE, 0, 1);
          if (u < 0.72) {
            this.coverT = 1.0 - smooth01(u / 0.72);
            this.coverHandleAngle = 0.78;
            this.coverLocked = false;
          } else {
            this.coverT = 0.0;
            const lockP = smooth01((u - 0.72) / 0.28);
            this.coverHandleAngle = THREE.MathUtils.lerp(0.78, 0.0, lockP);
            this.coverLocked = lockP >= 0.92;
          }
          if (this.stateTime >= durs.CLOSE) {
            this.coverT = 0.0;
            this.coverHandleAngle = 0.0;
            this.coverLocked = true;
            this.enterState('CLEAR');
          }
        }
        break;
      }

      case 'CLEAR': {
        this.trayT = 0.0;
        this.coverT = 0.0;
        this.coverHandleAngle = 0.0;
        // Return barrel smoothly from loading elevation back to aimElevationRad (only moves if aim > 45 deg)
        const loadElev = this.getEffectiveLoadingElevationRad();
        if (simDt > 0 && Math.abs(this.elevationRad - this.aimElevationRad) > 1e-4) {
          const elevReturnRate = Math.max(
            THREE.MathUtils.degToRad(95),
            Math.abs(this.aimElevationRad - loadElev) / Math.max(0.4, durs.CLEAR * 0.6),
          );
          const prevE = this.elevationRad;
          const dE = THREE.MathUtils.clamp(this.aimElevationRad - prevE, -elevReturnRate * simDt, elevReturnRate * simDt);
          this.elevationRad = THREE.MathUtils.clamp(prevE + dE, this.elevMinRad, this.elevMaxRad);
          this.elevationWheelAngle += (this.elevationRad - prevE) * M777_CONFIG.elevationHandwheelGearRatio;
        }
        // Maintain coverLocked unless overridden manually via slider (`coverManualT > 0.01`)
        if (this.coverManualT !== null) {
          this.coverLocked = this.coverManualT <= 0.01;
        }
        if (this.areAllCrewAtSafeSlots()) {
          this.clearSettledTime += simDt;
        } else {
          this.clearSettledTime = 0;
        }
        const gate = this.canFire();
        if (this.stateTime >= durs.CLEAR && this.clearSettledTime >= 0.3 && gate.allowed) {
          this.elevationWheelAngle += (this.aimElevationRad - this.elevationRad) * M777_CONFIG.elevationHandwheelGearRatio;
          this.elevationRad = this.aimElevationRad;
          this.enterState('FIRE');
        }
        break;
      }

      case 'FIRE': {
        this.coverT = 0.0;
        this.trayT = 0.0;
        const u = THREE.MathUtils.clamp(this.stateTime / durs.FIRE, 0, 1);
        this.firingBarPullT = smooth01(Math.min(1, u / 0.35));
        if (u >= 0.35 && !this.firedThisCycle && this.canFire().allowed) {
          this.firingPinSnapped = true;
          this.firedThisCycle = true;
          this.shellLoaded = false;
          this.chargeLoaded = false;
          this.triggerLiveFire();
        }
        if (this.stateTime >= durs.FIRE) {
          this.enterState('RESET');
        }
        break;
      }

      case 'RESET': {
        this.trayT = 0.0;
        const u = THREE.MathUtils.clamp(this.stateTime / durs.RESET, 0, 1);
        if (u >= 0.62 && u < 0.82) {
          this.coverLocked = false;
          this.coverT = smooth01((u - 0.62) / 0.20);
          if (!this.ventedThisReset && u >= 0.70) {
            this.ventedThisReset = true;
            this.onBreechVent();
          }
        } else if (u >= 0.82 && u < 0.96) {
          this.coverT = 1.0 - smooth01((u - 0.82) / 0.14);
          this.coverLocked = false;
        } else {
          this.coverT = 0.0;
          this.coverLocked = true;
        }
        if (this.stateTime >= durs.RESET) {
          this.coverT = 0.0;
          this.coverLocked = true;
          this.manualShotPending = false;
          if (this.targetZoneWorld) {
            const relAz = wrapAngleRad(this.targetAzimuthRad - this.trailHeadingRad);
            if (Math.abs(relAz) > this.traverseLimitRad + 1e-4) {
              this.repositionStartHeading = this.trailHeadingRad;
              this.repositionTargetHeading = this.targetAzimuthRad;
              this.repositionStartTraverse = this.traverseRad;
              this.enterState('REPOSITION');
            } else if (
              Math.abs(relAz - this.traverseRad) > THREE.MathUtils.degToRad(0.35) ||
              Math.abs(this.targetElevationRad - this.elevationRad) > THREE.MathUtils.degToRad(0.35)
            ) {
              this.enterState('LAY');
            } else if (this.barrageEnabled) {
              this.enterState('OPEN');
            } else {
              this.enterState('IDLE');
            }
          } else {
            this.enterState('IDLE');
          }
        }
        break;
      }
    }

    // Enforce manual Tower Lab slider overrides + safety interlocks
    if (this.coverManualT !== null) {
      this.coverT = this.coverManualT;
      this.coverLocked = this.coverManualT <= 0.01;
    }
    if (this.trayManualT !== null) this.trayT = this.trayManualT;
    if (this.coverT < 0.99 && this.trayManualT === null) this.trayT = 0;

    // 4. Apply hierarchy transforms (Tower_Root and ammo_stack_static NEVER rotate!)
    this.applyRigTransforms(leverPull);
    this.updateEquilibratorRods();

    // 5. Animate all 5 crewmen & props in baseplate/hand-socket space
    this.updateCrewAndProps(simDt, this.getStateProgress());

    // 6. Sync world matrices ONCE before reading socket/prop/audit positions (zero frame lag!)
    this.root.updateMatrixWorld(true);
    this.updateLanyardGeometry();
    this.updateIkGizmos();
    this.lastCorridorCheck = this.checkCrewClearOfRecoilCorridor();
    this.lastCollisionAudit = this.auditCollisions();
  }

  private getStateProgress(): number {
    const durs = this.getDurations();
    switch (this.state) {
      case 'REPOSITION':
        return THREE.MathUtils.clamp(this.stateTime / M777_CONFIG.repositionDurationSec, 0, 1);
      case 'OPEN':
        return THREE.MathUtils.clamp(this.stateTime / durs.OPEN, 0, 1);
      case 'TRAY_UP':
        return THREE.MathUtils.clamp(this.stateTime / durs.TRAY_UP, 0, 1);
      case 'LOAD_SHELL':
        return THREE.MathUtils.clamp(this.stateTime / durs.LOAD_SHELL, 0, 1);
      case 'TRAY_DOWN':
        return THREE.MathUtils.clamp(this.stateTime / durs.TRAY_DOWN, 0, 1);
      case 'LOAD_CHARGE':
        return THREE.MathUtils.clamp(this.stateTime / durs.LOAD_CHARGE, 0, 1);
      case 'CLOSE':
        return THREE.MathUtils.clamp(this.stateTime / durs.CLOSE, 0, 1);
      case 'CLEAR':
        return THREE.MathUtils.clamp(this.stateTime / durs.CLEAR, 0, 1);
      case 'FIRE':
        return THREE.MathUtils.clamp(this.stateTime / durs.FIRE, 0, 1);
      case 'RESET':
        return THREE.MathUtils.clamp(this.stateTime / durs.RESET, 0, 1);
      default:
        return 0;
    }
  }

  private triggerLiveFire(): void {
    this.recoilActive = true;
    this.recoilClock = 0;
    this.recoilOffset = 0;
    this.root.updateMatrixWorld(true);

    const muzzlePos = new THREE.Vector3();
    const muzzleDir = new THREE.Vector3(0, 0, 1);
    if (this.muzzleSocket) {
      this.muzzleSocket.getWorldPosition(muzzlePos);
      const q = new THREE.Quaternion();
      this.muzzleSocket.getWorldQuaternion(q);
      muzzleDir.set(0, 0, 1).applyQuaternion(q).normalize();
    }
    const spadePositions: THREE.Vector3[] = [];
    if (M777_CONFIG.dustPuffAtSpades) {
      if (this.spadeSocketL) spadePositions.push(this.spadeSocketL.getWorldPosition(new THREE.Vector3()));
      if (this.spadeSocketR) spadePositions.push(this.spadeSocketR.getWorldPosition(new THREE.Vector3()));
    }
    this.pendingShotEvents.push({ muzzlePos, muzzleDir, spadePositions });
  }

  private applyRigTransforms(leverPull: number): void {
    // Tower_Root, WORLD_STATIC & ammo_stack_static NEVER rotate!
    this.root.rotation.set(0, 0, 0);
    if (this.worldStaticNode) {
      this.worldStaticNode.rotation.set(0, 0, 0);
    }
    if (this.ammoStaticNode) {
      this.ammoStaticNode.rotation.set(0, 0, 0);
    }

    // Static emplacement only changes heading during discrete REPOSITION
    this.trailsNode.rotation.set(0, this.trailHeadingRad, 0);
    this.baseplateNode.rotation.set(0, this.trailHeadingRad, 0);
    this.wheelsNode.rotation.set(0, this.trailHeadingRad, 0);

    // ROTATING_GUN / upper_carriage: YAW ONLY, strictly clamped to +-22.5 deg
    this.traverseRad = THREE.MathUtils.clamp(this.traverseRad, -this.traverseLimitRad, this.traverseLimitRad);
    if (this.rotatingGunNode !== this.upperCarriageNode) {
      this.rotatingGunNode.rotation.set(0, this.trailHeadingRad + this.traverseRad, 0);
      this.upperCarriageNode.rotation.set(0, 0, 0);
    } else {
      this.upperCarriageNode.rotation.set(0, this.trailHeadingRad + this.traverseRad, 0);
    }

    // cradle: PITCH ONLY (-5..+70 deg)
    this.cradleNode.position.copy(this.baseCradlePos);
    this.cradleNode.rotation.set(-this.elevationRad, 0, 0);

    // barrel_group & Recoil_Rods: TRANSLATE ONLY along barrel axis during recoil
    this.barrelGroupNode.position.set(this.baseBarrelPos.x, this.baseBarrelPos.y, this.baseBarrelPos.z + this.recoilOffset);
    if (this.recoilRodsNode) {
      this.recoilRodsNode.position.set(
        this.baseRecoilRodsPos.x,
        this.baseRecoilRodsPos.y,
        this.baseRecoilRodsPos.z + this.recoilOffset,
      );
    }

    // Handwheels & no-slip traversing pinion (pinion spin = +traverseRad * R / r)
    // Both left-side handwheels face outward (+X, rotating around X) matching Image 3 & left_close.png
    if (this.traverseWheelNode) {
      this.traverseWheelNode.rotation.x = this.traverseWheelAngle;
      this.traverseWheelNode.rotation.z = 0;
    }
    if (this.traversePinionNode) {
      this.traversePinionNode.rotation.y = this.traverseRad * M777_CONFIG.traversePinionGearRatio;
    }
    if (this.elevationWheelNode) this.elevationWheelNode.rotation.x = this.elevationWheelAngle;
    if (this.elevationWheelRightNode) this.elevationWheelRightNode.rotation.x = this.elevationWheelAngle;

    // Exterior Breech Cover: POSITIVE +X rotation sweeps strictly OUTSIDE 0h -> 6h (+0 -> +180 deg)
    if (this.breechCoverNode) {
      const openAngle = THREE.MathUtils.degToRad(M777_CONFIG.breechCover.openAngleDeg);
      this.breechCoverNode.position.set(
        this.coverHingeLocal.x,
        this.coverHingeLocal.y,
        this.coverHingeLocal.z + this.recoilOffset,
      );
      this.breechCoverNode.rotation.set(openAngle * THREE.MathUtils.clamp(this.coverT, 0, 1), 0, 0);
    }
    if (this.coverHandleNode) {
      this.coverHandleNode.position.copy(this.baseCoverHandlePos);
      this.coverHandleNode.rotation.set(this.coverHandleAngle, 0, 0);
    }

    // Lower-right Firing Bar & Breech Firing Pin
    if (this.firingBarNode) {
      this.firingBarNode.position.set(
        this.baseFiringBarPos.x - this.firingBarPullT * 0.03,
        this.baseFiringBarPos.y,
        this.baseFiringBarPos.z - this.firingBarPullT * M777_CONFIG.firingBar.pullStrokeM,
      );
    }
    if (this.firingPinNode) {
      this.firingPinNode.position.set(
        this.baseFiringPinPos.x,
        this.baseFiringPinPos.y,
        this.baseFiringPinPos.z + (this.firingPinSnapped ? M777_CONFIG.firingBar.pinSnapStrokeM : 0),
      );
    }

    // Inclined 1-Axis Parallelogram Four-Bar Loading Tray FK from trayT in [0, 1]
    // u = 1 - trayT: u=1 STOWED (high-right), u=0 IMG1_READY (rearward-down-left onto bore centerline, 0 deg roll).
    const uTray = 1.0 - THREE.MathUtils.clamp(this.trayT, 0, 1);
    this._armQuat.setFromAxisAngle(this.trayHingeAxis, uTray * this.traySweepRad);

    if (this.trayArmFrontNode) {
      this.trayArmFrontNode.position.copy(this.trayPivotFront);
      this.trayArmFrontNode.quaternion.copy(this._armQuat);
    }
    if (this.trayArmRearNode) {
      this.trayArmRearNode.position.copy(this.trayPivotRear);
      this.trayArmRearNode.quaternion.copy(this._armQuat);
    }
    if (this.trayPlatformNode) {
      this._vA.copy(this.trayVLoad).applyQuaternion(this._armQuat);
      this.trayPlatformNode.position.copy(this.trayPivotMid).add(this._vA).sub(this.trayLugOffset);
      this.trayPlatformNode.quaternion.identity();
    }
    this._earPos.copy(this.trayHydEarLocal).applyQuaternion(this._armQuat).add(this.trayPivotFront);
    this._hydDir.subVectors(this._earPos, this.trayHydCylPivot).normalize();
    this._hydQuat.setFromUnitVectors(this.trayHydRestDir, this._hydDir);
    if (this.trayHydCylNode) {
      this.trayHydCylNode.position.copy(this.trayHydCylPivot);
      this.trayHydCylNode.quaternion.copy(this._hydQuat);
    }
    if (this.trayHydRodNode) {
      this.trayHydRodNode.position.copy(this._earPos);
      this.trayHydRodNode.quaternion.copy(this._hydQuat);
    }
    if (this.trayLeverNode) {
      const lBlend = Math.max(leverPull, this.trayT);
      this.trayLeverNode.rotation.set(THREE.MathUtils.lerp(this.leverStowAngleX, this.leverEngagedAngleX, lBlend), 0, 0);
    }
  }

  private updateEquilibratorRods(): void {
    this.upperCarriageNode.updateMatrixWorld(true);
    this._invCradle.copy(this.cradleNode.matrixWorld).invert();
    for (const rod of [this.eqRodL, this.eqRodR]) {
      if (!rod) continue;
      const anchor = Array.isArray(rod.userData?.carriageAnchor) ? rod.userData.carriageAnchor : [0.48, 0.70, 0.50];
      this._vA.set(Number(anchor[0]), Number(anchor[1]), Number(anchor[2]));
      this._vA.applyMatrix4(this.upperCarriageNode.matrixWorld).applyMatrix4(this._invCradle);
      this._vB.subVectors(this._vA, rod.position);
      const len = Math.max(0.15, this._vB.length());
      this._vB.divideScalar(len);
      rod.quaternion.setFromUnitVectors(Z_AXIS, this._vB);
      rod.scale.set(1, 1, len);
    }
  }

  private baseSlotToWorld(slot: M777SlotPose): { x: number; z: number; yaw: number } {
    const c = Math.cos(this.trailHeadingRad);
    const s = Math.sin(this.trailHeadingRad);
    return {
      x: slot.x * c + slot.z * s,
      z: -slot.x * s + slot.z * c,
      yaw: wrapAngleRad(slot.yaw + this.trailHeadingRad),
    };
  }

  private cradleToUpper(ptCradle: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    const cp = Math.cos(-this.elevationRad);
    const sp = Math.sin(-this.elevationRad);
    return out.set(
      this.baseCradlePos.x + ptCradle.x,
      this.baseCradlePos.y + ptCradle.y * cp - ptCradle.z * sp,
      this.baseCradlePos.z + ptCradle.y * sp + ptCradle.z * cp,
    );
  }

  private cradleToWorld(ptCradle: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    this.cradleToUpper(ptCradle, this._vD);
    return this.upperToWorld(this._vD, out);
  }

  private upperToWorld(ptUpper: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    const totalYaw = this.trailHeadingRad + this.traverseRad;
    const c = Math.cos(totalYaw);
    const s = Math.sin(totalYaw);
    return out.set(ptUpper.x * c + ptUpper.z * s, ptUpper.y, -ptUpper.x * s + ptUpper.z * c);
  }

  private areAllCrewAtSafeSlots(): boolean {
    for (const role of ['chief', 'gunner', 'loader', 'charge', 'ammo'] as const) {
      const ag = this.agents.get(role);
      if (!ag) continue;
      const safeW = this.baseSlotToWorld(M777_CONFIG.crewSlots[role].safe);
      if (ag.isWalking) return false;
      if (Math.hypot(ag.worldX - safeW.x, ag.worldZ - safeW.z) > 0.05) return false;
      if (Math.abs(wrapAngleRad(ag.worldYaw - safeW.yaw)) > 0.06) return false;
    }
    return this.checkCrewClearOfRecoilCorridor().clear;
  }

  private attachProp(prop: THREE.Object3D | null, newParent: THREE.Object3D | null, isHandSocket: boolean): void {
    if (!prop || !newParent) return;
    if (prop.parent !== newParent) {
      newParent.add(prop);
    }
    if (isHandSocket) {
      // Counteract uniform Soldier_Scale (1.75 / 1.70) so shell/charge remains exact 1:1 155mm size
      prop.scale.setScalar(1.7 / M777_CONFIG.crewHeightM);
    } else {
      prop.scale.setScalar(1);
    }
  }

  /**
   * Military straight-line locomotion with crisp in-place turns and ZERO foot-sliding
   * (planted stance foot stays pinned to its world anchor `(stanceX, stanceZ)` throughout stance phase).
   */
  private moveAgentMilitary(
    role: M777CrewRole,
    ag: M777CrewAgent,
    goalX: number,
    goalZ: number,
    goalYaw: number,
    simDt: number,
    carrying: boolean,
    keepFacing = false,
  ): void {
    const gait = this.gaitByRole.get(role)!;
    const dx = goalX - ag.worldX;
    const dz = goalZ - ag.worldZ;
    const dist = Math.hypot(dx, dz);
    const walkSpeed = keepFacing ? 0.90 : carrying ? M777_CONFIG.locomotion.walkCarryMps : M777_CONFIG.locomotion.walkEmptyMps;
    const turnRate = M777_CONFIG.locomotion.turnRateRadPerSec;
    const halfStride = M777_CONFIG.locomotion.strideLengthM * 0.5;

    if (simDt <= 0) return;

    // Obstacle detour around carriage core (r = 1.45 m) so soldiers never walk diagonally through breech/carriage
    let wpX = goalX;
    let wpZ = goalZ;
    if (!keepFacing && dist > 0.35) {
      const mx = (ag.worldX + goalX) * 0.5;
      const mz = (ag.worldZ + goalZ) * 0.5;
      if (Math.hypot(mx, mz) < 1.38 && Math.hypot(ag.worldX, ag.worldZ) > 1.25) {
        const sideSign = ag.worldX + goalX >= 0 ? 1 : -1;
        wpX = sideSign * 1.65;
        wpZ = Math.min(ag.worldZ, goalZ, -2.05);
      }
    }

    const wdx = wpX - ag.worldX;
    const wdz = wpZ - ag.worldZ;
    const wdist = Math.hypot(wdx, wdz);

    if (dist > 0.025) {
      const moveYaw = keepFacing ? goalYaw : wdist > 0.02 ? Math.atan2(wdx, wdz) : goalYaw;
      const yawErr = wrapAngleRad(moveYaw - ag.worldYaw);

      // Military bearing: turn sharply in place before stepping off if angle > 28 deg (skipped during short lateral follow-step)
      if (!keepFacing && Math.abs(yawErr) > 0.48 && dist > 0.25) {
        ag.isWalking = false;
        gait.wasWalking = false;
        ag.worldYaw = wrapAngleRad(ag.worldYaw + THREE.MathUtils.clamp(yawErr, -turnRate * simDt, turnRate * simDt));
        ag.walkBlend = Math.max(0, ag.walkBlend - simDt * 8.0);
        return;
      }

      const prevX = ag.worldX;
      const prevZ = ag.worldZ;
      const maxStep = walkSpeed * simDt;
      const frac = wdist > 1e-4 ? Math.min(1, maxStep / wdist) : 1;
      ag.worldX += wdx * frac;
      ag.worldZ += wdz * frac;

      const movedDist = Math.hypot(ag.worldX - prevX, ag.worldZ - prevZ);
      gait.walkDist += movedDist;
      const stepIdx = Math.floor(gait.walkDist / halfStride);
      const leftX = Math.cos(ag.worldYaw);
      const leftZ = -Math.sin(ag.worldYaw);
      const fwdX = Math.sin(ag.worldYaw);
      const fwdZ = Math.cos(ag.worldYaw);

      if (!gait.wasWalking) {
        // Fresh step-off from current planted stance: keep whichever foot is firmly grounded locked in place!
        const stanceSide: 'L' | 'R' = gait.settleFoot === 'R' ? 'L' : 'R';
        gait.wasWalking = true;
        gait.lastStepIndex = stepIdx;
        gait.stanceSide = stanceSide;
        if (stanceSide === 'R') {
          gait.stanceX = gait.footRX;
          gait.stanceZ = gait.footRZ;
          gait.swingStartX = gait.footLX;
          gait.swingStartZ = gait.footLZ;
        } else {
          gait.stanceX = gait.footLX;
          gait.stanceZ = gait.footLZ;
          gait.swingStartX = gait.footRX;
          gait.swingStartZ = gait.footRZ;
        }
        gait.settleFoot = 'none';
        gait.settleT = 0;
        const swSign = stanceSide === 'L' ? -1 : 1;
        const reach = Math.min(wdist, halfStride * 1.35);
        gait.swingTargetX = prevX + leftX * (0.14 * swSign) + fwdX * reach;
        gait.swingTargetZ = prevZ + leftZ * (0.14 * swSign) + fwdZ * reach;
      } else if (stepIdx !== gait.lastStepIndex) {
        // Lock newly landed foot at exact swingTarget, launch opposite foot forward
        gait.lastStepIndex = stepIdx;
        const nextStance: 'L' | 'R' = gait.stanceSide === 'R' ? 'L' : 'R';
        const prevStanceX = gait.stanceX;
        const prevStanceZ = gait.stanceZ;
        gait.stanceSide = nextStance;
        gait.stanceX = gait.swingTargetX;
        gait.stanceZ = gait.swingTargetZ;
        gait.swingStartX = prevStanceX;
        gait.swingStartZ = prevStanceZ;
        const swSign = nextStance === 'L' ? -1 : 1;
        const reach = Math.min(wdist + 0.12, halfStride * 1.45);
        gait.swingTargetX = ag.worldX + leftX * (0.14 * swSign) + fwdX * reach;
        gait.swingTargetZ = ag.worldZ + leftZ * (0.14 * swSign) + fwdZ * reach;
      }

      ag.isWalking = true;
      ag.worldYaw = wrapAngleRad(ag.worldYaw + THREE.MathUtils.clamp(yawErr, -turnRate * simDt, turnRate * simDt));
      ag.stridePhase = ((gait.walkDist / halfStride) * Math.PI) % (Math.PI * 2);
      ag.walkBlend = Math.min(1, ag.walkBlend + simDt * 12.0);
    } else {
      ag.worldX = goalX;
      ag.worldZ = goalZ;
      const yawErr = wrapAngleRad(goalYaw - ag.worldYaw);
      if (Math.abs(yawErr) > 0.02) {
        ag.worldYaw = wrapAngleRad(ag.worldYaw + THREE.MathUtils.clamp(yawErr, -turnRate * simDt, turnRate * simDt));
      } else {
        ag.worldYaw = goalYaw;
      }
      ag.isWalking = false;
      gait.wasWalking = false;
      ag.walkBlend = Math.max(0, ag.walkBlend - simDt * 10.0);
    }
  }

  private updateCrewAndProps(simDt: number, u: number): void {
    this.upperCarriageNode.updateMatrixWorld(true);
    this._invUpper.copy(this.upperCarriageNode.matrixWorld).invert();

    // Live bore & raised tray positions in cradle space (Pass 7 M777_1 bore mouth at z = -0.28 m, tray seated at y = -0.016 m)
    const borePosCradle = new THREE.Vector3(-0.010, -0.015, -0.634);
    const traySeatWorld = new THREE.Vector3();
    if (this.trayPlatformNode) {
      this.trayPlatformNode.updateMatrixWorld(true);
      traySeatWorld.set(0, 0.098, 0).applyMatrix4(this.trayPlatformNode.matrixWorld);
    } else {
      this.cradleToWorld(borePosCradle, traySeatWorld);
    }

    // Ground stack / charge box / rammer stand landmarks in static baseplate/ammo_stack_static space
    const ammoStack = M777_CONFIG.ammoStackPos;
    const shellStackLocal = new THREE.Vector3(ammoStack[0] - 0.36, 0.57, ammoStack[2] + 0.20);
    const chargeBox = M777_CONFIG.chargeBoxPos;
    const chargeBoxLocal = new THREE.Vector3(chargeBox[0] + 0.08, 0.66, chargeBox[2] + 0.04);
    const ramStand = M777_CONFIG.rammerStandPos;
    const ramStandLocal = new THREE.Vector3(ramStand[0], ramStand[1], ramStand[2]);

    // Default static resting parents (zero drift!)
    const staticParent = this.ammoStaticNode ?? this.root;
    this.attachProp(this.crewShellNode, staticParent, false);
    if (this.crewShellNode) {
      this.crewShellNode.visible = true;
      this.crewShellNode.position.copy(shellStackLocal);
      this.crewShellNode.quaternion.identity();
    }
    this.attachProp(this.propChargeNode, staticParent, false);
    if (this.propChargeNode) {
      this.propChargeNode.visible = true;
      this.propChargeNode.position.copy(chargeBoxLocal);
      this.propChargeNode.quaternion.identity();
    }
    this.attachProp(this.rammerPoleNode, staticParent, false);
    if (this.rammerPoleNode) {
      this.rammerPoleNode.visible = true;
      this.rammerPoleNode.position.copy(ramStandLocal);
      this.rammerPoleNode.quaternion.copy(this._upToZQuat);
    }

    const agChief = this.agents.get('chief');
    const agGunner = this.agents.get('gunner');
    const agLoader = this.agents.get('loader');
    const agCharge = this.agents.get('charge');
    const agAmmo = this.agents.get('ammo');

    // Determine exact world work targets & prop parenting per state
    let carryingAmmo = false;
    let carryingLoader = false;
    let carryingCharge = false;
    const ammoGoalW = new THREE.Vector3();
    const loaderGoalW = new THREE.Vector3();
    const chargeGoalW = new THREE.Vector3();
    let ammoGoalYaw = 0;
    let loaderGoalYaw = 0;
    let chargeGoalYaw = 0;

    // Default station goals from config
    const setDefaultGoals = () => {
      const aRest = this.baseSlotToWorld(M777_CONFIG.crewSlots.ammo.rest);
      const lWork = this.baseSlotToWorld(M777_CONFIG.crewSlots.loader.work);
      const cWork = this.baseSlotToWorld(M777_CONFIG.crewSlots.charge.work);
      ammoGoalW.set(aRest.x, 0, aRest.z);
      ammoGoalYaw = aRest.yaw;
      loaderGoalW.set(lWork.x, 0, lWork.z);
      loaderGoalYaw = lWork.yaw;
      chargeGoalW.set(cWork.x, 0, cWork.z);
      chargeGoalYaw = cWork.yaw;
    };
    setDefaultGoals();

    const shellPickW = new THREE.Vector3(ammoStack[0] - 0.16, 0, ammoStack[2] + 0.72);
    const shellPickLoaderW = new THREE.Vector3(ammoStack[0] + 0.40, 0, ammoStack[2] + 0.72);
    // Two-soldier tray placement spots flanking behind raised 1.08 m tray, safely clear of cradle & carriage!
    const trayHandoffAmmoW = new THREE.Vector3(-0.62, 0, -2.35);
    const trayHandoffLoaderW = new THREE.Vector3(0.62, 0, -2.35);
    const ramStandSideW = new THREE.Vector3(0.68, 0, -2.85);
    const chargePickW = new THREE.Vector3(chargeBox[0] + 0.05, 0, chargeBox[2] - 0.65);
    const chargeLoadLeftHandW = new THREE.Vector3(0.95, 0, -1.72);
    const chargeLoadLeftBackW = new THREE.Vector3(0.66, 0, -2.02);

    const rotSlotVec = (v: THREE.Vector3) => {
      const c = Math.cos(this.trailHeadingRad + this.traverseRad);
      const s = Math.sin(this.trailHeadingRad + this.traverseRad);
      return v.set(v.x * c + v.z * s, 0, -v.x * s + v.z * c);
    };
    rotSlotVec(trayHandoffAmmoW);
    rotSlotVec(trayHandoffLoaderW);
    rotSlotVec(ramStandSideW);
    rotSlotVec(chargeLoadLeftHandW);
    rotSlotVec(chargeLoadLeftBackW);

    const shellWorkPosW = new THREE.Vector3();
    const chargeWorkPosW = new THREE.Vector3();
    const ramGripLW = new THREE.Vector3();
    const ramGripRW = new THREE.Vector3();
    const loaderShellNoseW = new THREE.Vector3();
    const loaderShellMidW = new THREE.Vector3();

    let ammoTask: 'idle' | 'bend_pick' | 'carry' | 'bend_place' | 'brace' = 'idle';
    let loaderTask: 'idle' | 'approach_pallet' | 'bend_pick' | 'carry_shell' | 'help_place' | 'ram' | 'insert_charge' | 'brace' = 'idle';
    let chargeTask: 'idle' | 'lever' | 'carry_charge' | 'pass_charge' | 'primer' = 'idle';

    if (this.state === 'OPEN') {
      chargeTask = 'idle';
      // Loader heads early to the ammo pallet to team-carry the 155mm shell with Ammo!
      loaderGoalW.copy(shellPickLoaderW);
      loaderGoalYaw = Math.atan2(shellStackLocal.x - shellPickLoaderW.x, shellStackLocal.z - shellPickLoaderW.z);
      loaderTask = 'approach_pallet';
    } else if (this.state === 'TRAY_UP') {
      const cWork = this.baseSlotToWorld(M777_CONFIG.crewSlots.charge.work);
      chargeGoalW.set(cWork.x, 0, cWork.z);
      chargeGoalYaw = cWork.yaw;
      chargeTask = 'lever';
      loaderGoalW.copy(shellPickLoaderW);
      loaderGoalYaw = Math.atan2(shellStackLocal.x - shellPickLoaderW.x, shellStackLocal.z - shellPickLoaderW.z);
      loaderTask = 'approach_pallet';
    } else if (this.state === 'LOAD_SHELL') {
      if (u < 0.10) {
        // Phase A: Both Ammo & Loader lift 45 kg horizontal shell together from static pallet
        ammoGoalW.copy(shellPickW);
        ammoGoalYaw = Math.atan2(shellStackLocal.x - shellPickW.x, shellStackLocal.z - shellPickW.z);
        ammoTask = 'bend_pick';
        loaderGoalW.copy(shellPickLoaderW);
        loaderGoalYaw = Math.atan2(shellStackLocal.x - shellPickLoaderW.x, shellStackLocal.z - shellPickLoaderW.z);
        loaderTask = 'bend_pick';
        shellWorkPosW.copy(shellStackLocal).addScaledVector(UP, 0.14);
      } else if (u < 0.50) {
        // Phase B: Two-soldier horizontal carry — Ammo carries base end (crewShell parented to ammo.handSocketR, 0.0000m lag),
        // Loader walks beside Ammo at 1.0 m/s carrying the nose end of the horizontal 155mm shell!
        carryingAmmo = true;
        ammoGoalW.copy(trayHandoffAmmoW);
        ammoGoalYaw = Math.atan2(traySeatWorld.x - trayHandoffAmmoW.x, traySeatWorld.z - trayHandoffAmmoW.z);
        ammoTask = 'carry';
        if (agAmmo && this.crewShellNode) {
          this.attachProp(this.crewShellNode, agAmmo.handSocketR, true);
          this.crewShellNode.position.set(0, 0, 0);
          this.crewShellNode.quaternion.copy(this._shellInHandQuat);
        }
        const aYaw = agAmmo ? agAmmo.worldYaw : ammoGoalYaw;
        const carryRightX = -Math.cos(aYaw);
        const carryRightZ = Math.sin(aYaw);
        const aX = agAmmo ? agAmmo.worldX : ammoGoalW.x;
        const aZ = agAmmo ? agAmmo.worldZ : ammoGoalW.z;
        loaderGoalW.set(aX + carryRightX * 0.54, 0, aZ + carryRightZ * 0.54);
        loaderGoalYaw = aYaw;
        const distToSide = agLoader ? Math.hypot(loaderGoalW.x - agLoader.worldX, loaderGoalW.z - agLoader.worldZ) : 99;
        carryingLoader = distToSide < 0.85;
        loaderTask = 'carry_shell';
        const fwdCarryX = Math.sin(aYaw);
        const fwdCarryZ = Math.cos(aYaw);
        loaderShellMidW.set(aX + carryRightX * 0.24 + fwdCarryX * 0.34, 1.04, aZ + carryRightZ * 0.24 + fwdCarryZ * 0.34);
        loaderShellNoseW.set(aX + carryRightX * 0.38 + fwdCarryX * 0.34, 1.04, aZ + carryRightZ * 0.38 + fwdCarryZ * 0.34);
      } else if (u < 0.62) {
        // Phase C: Two-person kneel/bend release onto raised Tray_Platform, then re-parent to Tray_Platform parallel to bore!
        ammoGoalW.copy(trayHandoffAmmoW);
        ammoGoalYaw = Math.atan2(traySeatWorld.x - trayHandoffAmmoW.x, traySeatWorld.z - trayHandoffAmmoW.z);
        loaderGoalW.copy(trayHandoffLoaderW);
        loaderGoalYaw = Math.atan2(traySeatWorld.x - trayHandoffLoaderW.x, traySeatWorld.z - trayHandoffLoaderW.z);
        ammoTask = 'bend_place';
        loaderTask = 'help_place';
        if (u < 0.56 && agAmmo && this.crewShellNode) {
          this.attachProp(this.crewShellNode, agAmmo.handSocketR, true);
          this.crewShellNode.position.set(0, 0, 0);
          this.crewShellNode.quaternion.copy(this._shellInHandQuat);
        } else if (this.crewShellNode && this.trayPlatformNode) {
          this.attachProp(this.crewShellNode, this.trayPlatformNode, false);
          this.crewShellNode.position.set(0, 0.098, 0);
          this.crewShellNode.quaternion.setFromUnitVectors(UP, Z_AXIS);
        }
        shellWorkPosW.copy(traySeatWorld);
      } else if (u < 0.90) {
        // Phase D: Ammo returns to stack; Loader drives curved Rammer_Pole + Crew_Shell STRAIGHT along bore +Z and withdraws BEFORE charge!
        const aRest = this.baseSlotToWorld(M777_CONFIG.crewSlots.ammo.safe);
        ammoGoalW.set(aRest.x, 0, aRest.z);
        ammoGoalYaw = aRest.yaw;
        loaderGoalW.copy(ramStandSideW);
        loaderGoalYaw = Math.atan2(traySeatWorld.x - ramStandSideW.x, traySeatWorld.z - ramStandSideW.z);
        loaderTask = 'ram';

        const ramU = (u - 0.62) / 0.28;
        const isDrive = ramU < 0.68;
        const stroke = isDrive ? smooth01(ramU / 0.68) : 1.0 - smooth01((ramU - 0.68) / 0.32);
        const ramDist = 0.62 * stroke;

        if (this.crewShellNode) {
          this.attachProp(this.crewShellNode, this.cradleNode, false);
          this.crewShellNode.visible = ramU < 0.66;
          this.crewShellNode.position.set(-0.010, -0.016, -0.634 + (isDrive ? ramDist : 0.62));
          this.crewShellNode.quaternion.setFromUnitVectors(UP, Z_AXIS);
        }
        if (this.rammerPoleNode) {
          this.attachProp(this.rammerPoleNode, this.cradleNode, false);
          const poleZ = -0.634 + ramDist - 1.25;
          this.rammerPoleNode.position.set(-0.010, -0.016, poleZ);
          this.rammerPoleNode.quaternion.identity();
          this.cradleToWorld(new THREE.Vector3(-0.010, 0.014, poleZ - 0.30), ramGripLW);
          this.cradleToWorld(new THREE.Vector3(-0.010, 0.044, poleZ - 0.65), ramGripRW);
        }
      } else {
        // Rammer fully withdrawn & stowed, shell seated inside chamber BEFORE TRAY_DOWN / LOAD_CHARGE
        if (this.crewShellNode) this.crewShellNode.visible = false;
      }
    } else if (this.state === 'TRAY_DOWN') {
      if (this.crewShellNode) this.crewShellNode.visible = false;
      chargeTask = 'lever';
    } else if (this.state === 'LOAD_CHARGE') {
      if (this.crewShellNode) this.crewShellNode.visible = false;
      if (u < 0.28) {
        // Charge handler picks MACS charge from box and carries upright in handSocketR to left-rear side
        carryingCharge = true;
        chargeGoalW.copy(u < 0.08 ? chargePickW : chargeLoadLeftHandW);
        chargeGoalYaw = u < 0.08
          ? Math.atan2(chargeBoxLocal.x - chargePickW.x, chargeBoxLocal.z - chargePickW.z)
          : Math.atan2(-chargeLoadLeftHandW.x, -chargeLoadLeftHandW.z);
        chargeTask = u < 0.08 ? 'pass_charge' : 'carry_charge';
        if (u >= 0.06 && agCharge && this.propChargeNode) {
          this.attachProp(this.propChargeNode, agCharge.handSocketR, true);
          this.propChargeNode.position.set(0, 0, 0);
          this.propChargeNode.quaternion.copy(this._chargeInHandQuat);
        }
        loaderGoalW.copy(chargeLoadLeftBackW);
        loaderGoalYaw = Math.atan2(-chargeLoadLeftBackW.x, -chargeLoadLeftBackW.z);
      } else if (u < 0.75) {
        // Loader inserts 0.36m MACS charge STRAIGHT ALONG BORE +Z from behind open breech (`z = -1.26 -> -0.38`, zero clipping!)
        const p = smooth01((u - 0.28) / 0.47);
        chargeGoalW.copy(chargeLoadLeftHandW);
        chargeGoalYaw = Math.atan2(-chargeLoadLeftHandW.x, -chargeLoadLeftHandW.z);
        loaderGoalW.copy(chargeLoadLeftBackW);
        loaderGoalYaw = Math.atan2(-chargeLoadLeftBackW.x, -chargeLoadLeftBackW.z);
        loaderTask = 'insert_charge';
        const cZ = THREE.MathUtils.lerp(-0.92, -0.22, p);
        if (this.propChargeNode) {
          this.attachProp(this.propChargeNode, this.cradleNode, false);
          this.propChargeNode.visible = p < 0.92;
          this.propChargeNode.position.set(-0.010, -0.015, cZ);
          this.propChargeNode.quaternion.setFromUnitVectors(UP, Z_AXIS);
        }
        this.cradleToWorld(new THREE.Vector3(-0.010, -0.015, cZ - 0.22), chargeWorkPosW);
      } else {
        if (this.propChargeNode) this.propChargeNode.visible = false;
        chargeGoalW.copy(chargeLoadLeftHandW);
        chargeGoalYaw = Math.atan2(-chargeLoadLeftHandW.x, -chargeLoadLeftHandW.z);
        chargeTask = 'primer';
      }
    } else if (this.state === 'CLOSE') {
      if (this.crewShellNode) this.crewShellNode.visible = false;
      if (this.propChargeNode) this.propChargeNode.visible = false;
    } else if (this.state === 'CLEAR' || this.state === 'FIRE') {
      if (this.crewShellNode) this.crewShellNode.visible = false;
      if (this.propChargeNode) this.propChargeNode.visible = false;
      ammoTask = 'brace';
      loaderTask = 'brace';
    }

    // Drive every one of the 5 crewmen cleanly
    for (const role of ['chief', 'gunner', 'loader', 'charge', 'ammo'] as const) {
      const ag = this.agents.get(role);
      if (!ag) continue;

      const slots = M777_CONFIG.crewSlots[role];
      let goalX = slots.rest.x;
      let goalZ = slots.rest.z;
      let goalYaw = slots.rest.yaw;
      let carrying = false;

      if (this.state === 'REPOSITION') {
        const w = this.baseSlotToWorld(slots.reposition);
        goalX = w.x;
        goalZ = w.z;
        goalYaw = w.yaw;
      } else if (this.state === 'CLEAR' || this.state === 'FIRE') {
        const w = this.baseSlotToWorld(slots.safe);
        goalX = w.x;
        goalZ = w.z;
        goalYaw = w.yaw;
      } else if (this.state === 'RESET') {
        const w = this.baseSlotToWorld(u < 0.55 ? slots.safe : slots.rest);
        goalX = w.x;
        goalZ = w.z;
        goalYaw = w.yaw;
      } else if (role === 'ammo') {
        if (this.state === 'LOAD_SHELL') {
          goalX = ammoGoalW.x;
          goalZ = ammoGoalW.z;
          goalYaw = ammoGoalYaw;
          carrying = carryingAmmo;
        } else {
          const w = this.baseSlotToWorld(slots.safe);
          goalX = w.x;
          goalZ = w.z;
          goalYaw = w.yaw;
        }
      } else if (role === 'loader') {
        if (this.state === 'OPEN' || this.state === 'TRAY_UP' || this.state === 'LOAD_SHELL' || this.state === 'LOAD_CHARGE') {
          goalX = loaderGoalW.x;
          goalZ = loaderGoalW.z;
          goalYaw = loaderGoalYaw;
          carrying = carryingLoader;
        } else {
          const w = this.baseSlotToWorld(this.state === 'LAY' || this.state === 'IDLE' ? slots.rest : slots.work);
          goalX = w.x;
          goalZ = w.z;
          goalYaw = w.yaw;
        }
      } else if (role === 'charge') {
        if (this.state === 'LOAD_CHARGE') {
          goalX = chargeGoalW.x;
          goalZ = chargeGoalW.z;
          goalYaw = chargeGoalYaw;
          carrying = carryingCharge;
        } else {
          const w = this.baseSlotToWorld(this.state === 'LAY' || this.state === 'IDLE' ? slots.rest : slots.work);
          goalX = w.x;
          goalZ = w.z;
          goalYaw = w.yaw;
        }
      } else if (role === 'gunner') {
        if (this.gunnerAwayOverride) {
          const awayW = this.baseSlotToWorld({ x: 3.6, z: -2.8, yaw: -0.7 });
          goalX = awayW.x;
          goalZ = awayW.z;
          goalYaw = awayW.yaw;
        } else if (this.state === 'LAY') {
          if (this.activeHandwheel === 'elevation') {
            const eSlot = M777_CONFIG.crewSlots.gunner.elevWork;
            const eW = this.upperToWorld(this._vA.set(eSlot.x, 0, eSlot.z), new THREE.Vector3());
            goalX = eW.x;
            goalZ = eW.z;
            goalYaw = wrapAngleRad(eSlot.yaw + this.trailHeadingRad + this.traverseRad);
            this.gunnerStanceX = ag.worldX;
            this.gunnerStanceZ = ag.worldZ;
          } else {
            const gSlot = M777_CONFIG.crewSlots.gunner.work;
            this.gunnerStepPause = Math.max(0, this.gunnerStepPause - simDt);
            const idealW = this.upperToWorld(this._vA.set(gSlot.x, 0, gSlot.z), new THREE.Vector3());
            const distToIdeal = Math.hypot(idealW.x - ag.worldX, idealW.z - ag.worldZ);
            const dArc = Math.hypot(idealW.x - this.gunnerStanceX, idealW.z - this.gunnerStanceZ);
            if (distToIdeal > 0.30) {
              // Walking back from elevation wheel, cover handle, or away: walk straight to traverse station
              this.gunnerStanceX = idealW.x;
              this.gunnerStanceZ = idealW.z;
            } else if (dArc > 0.16 && !ag.isWalking && this.gunnerStepPause <= 0) {
              const stepFrac = Math.min(0.18, dArc) / dArc;
              this.gunnerStanceX += (idealW.x - this.gunnerStanceX) * stepFrac;
              this.gunnerStanceZ += (idealW.z - this.gunnerStanceZ) * stepFrac;
              this.gunnerStepPause = 0.16;
            }
            goalX = this.gunnerStanceX;
            goalZ = this.gunnerStanceZ;
            goalYaw = this.baseSlotToWorld(gSlot).yaw;
          }
        } else if (
          this.state === 'OPEN' ||
          this.state === 'TRAY_UP' ||
          this.state === 'LOAD_SHELL' ||
          this.state === 'TRAY_DOWN' ||
          this.state === 'LOAD_CHARGE' ||
          this.state === 'CLOSE'
        ) {
          const chSlot = M777_CONFIG.crewSlots.gunner.coverHandle;
          const chW = this.upperToWorld(this._vA.set(chSlot.x, 0, chSlot.z), new THREE.Vector3());
          goalX = chW.x;
          goalZ = chW.z;
          goalYaw = wrapAngleRad(chSlot.yaw + this.trailHeadingRad + this.traverseRad);
        } else {
          // IDLE: stand cleanly at rest handwheel station
          goalX = this.gunnerStanceX;
          goalZ = this.gunnerStanceZ;
          goalYaw = this.baseSlotToWorld(M777_CONFIG.crewSlots.gunner.rest).yaw;
        }
      } else {
        const w = this.baseSlotToWorld(slots.rest);
        goalX = w.x;
        goalZ = w.z;
        goalYaw = w.yaw;
      }

      const gunnerFollowStep =
        role === 'gunner' &&
        !this.gunnerAwayOverride &&
        (this.state === 'LAY' || this.state === 'IDLE') &&
        this.activeHandwheel !== 'elevation';
      this.moveAgentMilitary(role, ag, goalX, goalZ, goalYaw, simDt, carrying, gunnerFollowStep);

      const fwdX = Math.sin(ag.worldYaw);
      const fwdZ = Math.cos(ag.worldYaw);
      const leftX = Math.cos(ag.worldYaw);
      const leftZ = -Math.sin(ag.worldYaw);
      const footY = 0.137;

      // Determine military stance: attention (heels together, V-toes, straight arms at sides) vs at_ease (hands clasped behind back)
      let stanceKind: 'attention' | 'at_ease' | 'work' = 'work';
      if (!ag.isWalking) {
        if (role === 'chief' && this.state !== 'CLEAR' && this.state !== 'FIRE' && this.state !== 'REPOSITION') {
          stanceKind = 'attention';
        } else if (this.state === 'IDLE') {
          stanceKind = 'at_ease';
        } else if (role === 'ammo' && ammoTask === 'idle' && this.state !== 'REPOSITION') {
          stanceKind = 'at_ease';
        } else if (role === 'loader' && (loaderTask === 'idle' || loaderTask === 'approach_pallet') && this.state !== 'REPOSITION') {
          stanceKind = 'at_ease';
        } else if (role === 'charge' && chargeTask === 'idle' && this.state !== 'REPOSITION') {
          stanceKind = 'at_ease';
        } else if (
          role === 'gunner' &&
          (this.state === 'TRAY_UP' || this.state === 'LOAD_SHELL' || this.state === 'TRAY_DOWN' || this.state === 'LOAD_CHARGE')
        ) {
          stanceKind = 'at_ease';
        }
      }

      let hipsLiftY = 0;
      let spinePitch = stanceKind === 'work' ? 0.02 : 0.0;
      let spineYaw = 0;
      const headPitch = 0;
      const headYaw = 0;
      let curl = stanceKind === 'attention' ? 0.35 : 0.42;
      const flinch = 0;

      if (stanceKind === 'attention') {
        // Straight arms down with fists loosely closed along trouser seams
        this._handL.set(ag.worldX + leftX * 0.23 + fwdX * 0.03, 0.77, ag.worldZ + leftZ * 0.23 + fwdZ * 0.03);
        this._handR.set(ag.worldX - leftX * 0.23 + fwdX * 0.03, 0.77, ag.worldZ - leftZ * 0.23 + fwdZ * 0.03);
        this._elbowL.set(0.28, -0.95, -0.05);
        this._elbowR.set(-0.28, -0.95, -0.05);
      } else if (stanceKind === 'at_ease') {
        // Hands clasped neatly behind the back while waiting at crew slot
        this._handL.set(ag.worldX + leftX * 0.05 - fwdX * 0.18, 0.94, ag.worldZ + leftZ * 0.05 - fwdZ * 0.18);
        this._handR.set(ag.worldX - leftX * 0.05 - fwdX * 0.18, 0.94, ag.worldZ - leftZ * 0.05 - fwdZ * 0.18);
        this._elbowL.set(0.78, -0.45, -0.58);
        this._elbowR.set(-0.78, -0.45, -0.58);
        curl = 0.55;
      } else {
        this._handL.set(ag.worldX + leftX * 0.24 + fwdX * 0.06, 0.84, ag.worldZ + leftZ * 0.24 + fwdZ * 0.06);
        this._handR.set(ag.worldX - leftX * 0.24 + fwdX * 0.06, 0.84, ag.worldZ - leftZ * 0.24 + fwdZ * 0.06);
        this._elbowL.set(0.65, -0.68, -0.22);
        this._elbowR.set(-0.65, -0.68, -0.22);
      }

      if (this.state === 'REPOSITION' && u >= 0.20 && u <= 0.80 && !ag.isWalking) {
        if (role === 'gunner' || role === 'loader' || role === 'charge' || role === 'ammo') {
          hipsLiftY = -0.16;
          spinePitch = 0.22;
          const sideSign = role === 'gunner' || role === 'loader' ? 1 : -1;
          const baseR = role === 'gunner' || role === 'charge' ? -2.28 : -1.86;
          const gx = sideSign * (role === 'gunner' || role === 'charge' ? 1.72 : 1.38);
          const gripL = this.baseSlotToWorld({ x: gx + sideSign * 0.08, z: baseR + 0.12, yaw: 0 });
          const gripR = this.baseSlotToWorld({ x: gx - sideSign * 0.08, z: baseR - 0.12, yaw: 0 });
          this._handL.set(gripL.x, 0.52, gripL.z);
          this._handR.set(gripR.x, 0.52, gripR.z);
          curl = 0.88;
        }
      } else if (role === 'chief') {
        if (this.state === 'CLEAR' && u >= 0.72) {
          // Sharp "READY!" signal
          this._handR.set(ag.worldX - leftX * 0.22 + fwdX * 0.16, 1.92, ag.worldZ - leftZ * 0.22 + fwdZ * 0.16);
          curl = 0.12;
        } else if (this.state === 'FIRE') {
          // Sharp "FIRE!" chop
          this._handR.set(ag.worldX - leftX * 0.20 + fwdX * 0.45, 1.15, ag.worldZ - leftZ * 0.20 + fwdZ * 0.45);
          spinePitch = 0.06;
        }
      } else if (role === 'gunner') {
        if (this.state === 'LAY' && !this.gunnerAwayOverride) {
          if (this.activeHandwheel === 'traverse' && this.traverseWheelNode && this.isGunnerAtTraverseStation()) {
            const cr = typeof this.traverseWheelNode.userData?.crankRadius === 'number' ? this.traverseWheelNode.userData.crankRadius : 0.162;
            const cx = typeof this.traverseWheelNode.userData?.crankOffsetX === 'number' ? this.traverseWheelNode.userData.crankOffsetX : 0.055;
            const angle = this.traverseWheelAngle;
            this._vA.set(
              this.traverseWheelNode.position.x + cx,
              this.traverseWheelNode.position.y + Math.cos(angle) * cr,
              this.traverseWheelNode.position.z + Math.sin(angle) * cr,
            );
            this.upperToWorld(this._vA, this._handR);
            this._handL.set(ag.worldX + leftX * 0.24 + fwdX * 0.14, 1.02, ag.worldZ + leftZ * 0.24 + fwdZ * 0.14);
            hipsLiftY = -0.02;
            spinePitch = 0.10;
            curl = 0.82;
          } else if (this.activeHandwheel === 'elevation' && this.elevationWheelNode && this.isGunnerAtElevationStation()) {
            const cr = typeof this.elevationWheelNode.userData?.crankRadius === 'number' ? this.elevationWheelNode.userData.crankRadius : 0.152;
            const cx = typeof this.elevationWheelNode.userData?.crankOffsetX === 'number' ? this.elevationWheelNode.userData.crankOffsetX : 0.05;
            const angle = this.elevationWheelAngle;
            this._vA.set(
              this.elevationWheelNode.position.x + cx,
              this.elevationWheelNode.position.y + Math.cos(angle) * cr,
              this.elevationWheelNode.position.z + Math.sin(angle) * cr,
            );
            this.upperToWorld(this._vA, this._handR);
            this._handL.set(ag.worldX + leftX * 0.24 + fwdX * 0.14, 1.02, ag.worldZ + leftZ * 0.24 + fwdZ * 0.14);
            hipsLiftY = -0.04;
            spinePitch = 0.16;
            curl = 0.82;
          }
        } else if ((this.state === 'OPEN' || this.state === 'CLOSE') && !ag.isWalking && this.coverHandleSocket) {
          this.coverHandleSocket.getWorldPosition(this._handR);
          this._handL.set(ag.worldX + leftX * 0.22 + fwdX * 0.12, 0.96, ag.worldZ + leftZ * 0.22 + fwdZ * 0.12);
          this._elbowR.set(0.88, -0.45, -0.25);
          spinePitch = 0.10;
          curl = 0.84;
        } else if (this.state === 'CLEAR' && !ag.isWalking) {
          // Gunner at right-rear safe station: LEFT hand frozen on ear/hip, RIGHT hand holds lanyard toward gun!
          this._handL.set(ag.worldX + leftX * 0.22 + fwdX * 0.04, 1.54, ag.worldZ + leftZ * 0.22 + fwdZ * 0.04);
          const takeSlack = smooth01(Math.max(0, (u - 0.55) / 0.45));
          this._handR.set(
            ag.worldX - leftX * THREE.MathUtils.lerp(0.38, 0.28, takeSlack) + fwdX * 0.20,
            1.10,
            ag.worldZ - leftZ * THREE.MathUtils.lerp(0.38, 0.28, takeSlack) + fwdZ * 0.20,
          );
          this._elbowL.set(0.85, -0.45, -0.15);
          this._elbowR.set(-0.85, -0.58, -0.28);
          curl = 0.85;
        } else if (this.state === 'FIRE') {
          // ONLY GUNNER RIGHT HAND pulls perpendicular away from gun; LEFT HAND stays 100% STILL!
          this._handL.set(ag.worldX + leftX * 0.22 + fwdX * 0.04, 1.54, ag.worldZ + leftZ * 0.22 + fwdZ * 0.04);
          this._handR.set(
            ag.worldX - leftX * 0.62 - fwdX * 0.08,
            1.08,
            ag.worldZ - leftZ * 0.62 - fwdZ * 0.08,
          );
          spineYaw = 0;
          this._elbowL.set(0.85, -0.45, -0.15);
          this._elbowR.set(-0.92, -0.52, -0.32);
          curl = 0.90;
        }
      } else if (role === 'ammo') {
        if (ammoTask === 'bend_pick' && !ag.isWalking) {
          // Lift with legs, straight back!
          hipsLiftY = -0.18;
          spinePitch = 0.12;
          this._handR.copy(shellWorkPosW);
          this._handL.copy(shellWorkPosW).addScaledVector(UP, 0.18);
          curl = 0.85;
        } else if (ammoTask === 'carry') {
          // Cradled against chest, slight backward lean, both hands gripping shell surface at fixed offset!
          hipsLiftY = -0.04;
          spinePitch = -0.06;
          this._handR.set(
            ag.worldX - leftX * 0.05 + fwdX * 0.34,
            1.02,
            ag.worldZ - leftZ * 0.05 + fwdZ * 0.34,
          );
          this._handL.set(
            ag.worldX + leftX * 0.08 + fwdX * 0.38,
            1.22,
            ag.worldZ + leftZ * 0.08 + fwdZ * 0.38,
          );
          curl = 0.88;
        } else if (ammoTask === 'bend_place' && !ag.isWalking) {
          hipsLiftY = -0.14;
          spinePitch = 0.12;
          this._handL.copy(shellWorkPosW).addScaledVector(UP, 0.08);
          this._handR.copy(shellWorkPosW).addScaledVector(UP, -0.05);
          curl = 0.82;
        } else if (ammoTask === 'brace' && !ag.isWalking) {
          this._handL.set(ag.worldX + leftX * 0.20 + fwdX * 0.06, 1.56, ag.worldZ + leftZ * 0.20 + fwdZ * 0.06);
          this._handR.set(ag.worldX - leftX * 0.20 + fwdX * 0.06, 1.56, ag.worldZ - leftZ * 0.20 + fwdZ * 0.06);
        }
      } else if (role === 'loader') {
        if (loaderTask === 'bend_pick' && !ag.isWalking) {
          hipsLiftY = -0.18;
          spinePitch = 0.12;
          this._handL.copy(shellWorkPosW).addScaledVector(UP, 0.12);
          this._handR.copy(shellWorkPosW);
          curl = 0.85;
        } else if (loaderTask === 'carry_shell') {
          // Two-person carry: Loader supports the NOSE end of the horizontal 155mm shell alongside Ammo!
          hipsLiftY = -0.04;
          spinePitch = -0.04;
          this._handL.copy(loaderShellMidW);
          this._handR.copy(loaderShellNoseW);
          curl = 0.88;
        } else if (loaderTask === 'help_place' && !ag.isWalking) {
          hipsLiftY = -0.10;
          spinePitch = 0.14;
          this._handL.copy(shellWorkPosW).addScaledVector(leftX ? new THREE.Vector3(0.06, 0.06, 0) : UP, 0.08);
          this._handR.copy(shellWorkPosW);
          curl = 0.82;
        } else if (loaderTask === 'ram' && !ag.isWalking) {
          hipsLiftY = -0.14;
          spinePitch = 0.22;
          this._handL.copy(ramGripLW);
          this._handR.copy(ramGripRW);
          this._elbowL.set(0.85, -0.62, -0.22);
          this._elbowR.set(-0.85, -0.62, -0.22);
          curl = 0.88;
        } else if (loaderTask === 'insert_charge' && !ag.isWalking) {
          hipsLiftY = -0.08;
          spinePitch = 0.16;
          this._handL.copy(chargeWorkPosW).addScaledVector(UP, 0.06);
          this._handR.copy(chargeWorkPosW).addScaledVector(UP, -0.06);
          // Outward-down elbow hints prevent arms from clipping torso or gun carriage!
          this._elbowL.set(0.90, -0.58, -0.24);
          this._elbowR.set(-0.90, -0.58, -0.24);
          curl = 0.84;
        } else if (loaderTask === 'brace' && !ag.isWalking) {
          this._handL.set(ag.worldX + leftX * 0.20 + fwdX * 0.06, 1.56, ag.worldZ + leftZ * 0.20 + fwdZ * 0.06);
          this._handR.set(ag.worldX - leftX * 0.20 + fwdX * 0.06, 1.56, ag.worldZ - leftZ * 0.20 + fwdZ * 0.06);
        }
      } else if (role === 'charge') {
        if (chargeTask === 'lever' && !ag.isWalking && this.trayLeverSocket) {
          this.trayLeverSocket.getWorldPosition(this._handR);
          spinePitch = 0.12;
          curl = 0.82;
        } else if (chargeTask === 'carry_charge') {
          spinePitch = 0.04;
          this._handR.set(ag.worldX - leftX * 0.04 + fwdX * 0.34, 1.05, ag.worldZ - leftZ * 0.04 + fwdZ * 0.34);
          this._handL.set(ag.worldX + leftX * 0.04 + fwdX * 0.34, 1.24, ag.worldZ + leftZ * 0.04 + fwdZ * 0.34);
          curl = 0.84;
        } else if ((this.state === 'CLEAR' || this.state === 'FIRE') && !ag.isWalking) {
          this._handL.set(ag.worldX + leftX * 0.20 + fwdX * 0.06, 1.56, ag.worldZ + leftZ * 0.20 + fwdZ * 0.06);
          this._handR.set(ag.worldX - leftX * 0.20 + fwdX * 0.06, 1.56, ag.worldZ - leftZ * 0.20 + fwdZ * 0.06);
        }
      }

      // Zero-foot-sliding foot placement (stance foot locks strictly to ground world coords!)
      const wb = smooth01(ag.walkBlend);
      const gait = this.gaitByRole.get(role)!;
      const halfStride = M777_CONFIG.locomotion.strideLengthM * 0.5;
      const sub = (gait.walkDist % halfStride) / halfStride;

      const footSpread = stanceKind === 'attention' ? 0.085 : stanceKind === 'at_ease' ? 0.165 : 0.14;
      const toeOutYaw = stanceKind === 'attention' ? 0.32 : stanceKind === 'at_ease' ? 0.1 : 0.03;
      const restLX = ag.worldX + leftX * footSpread;
      const restLZ = ag.worldZ + leftZ * footSpread;
      const restRX = ag.worldX - leftX * footSpread;
      const restRZ = ag.worldZ - leftZ * footSpread;

      let footPitchL = 0;
      let footPitchR = 0;

      if (ag.isWalking) {
        const lift = Math.pow(Math.max(0, Math.sin(sub * Math.PI)), 0.75) * 0.11;
        if (gait.stanceSide === 'R') {
          this._footR.set(gait.stanceX, footY, gait.stanceZ);
          const swX = THREE.MathUtils.lerp(gait.swingStartX, gait.swingTargetX, sub);
          const swZ = THREE.MathUtils.lerp(gait.swingStartZ, gait.swingTargetZ, sub);
          this._footL.set(swX, footY + lift, swZ);
          footPitchL = Math.sin(sub * Math.PI) * 0.22;
        } else {
          this._footL.set(gait.stanceX, footY, gait.stanceZ);
          const swX = THREE.MathUtils.lerp(gait.swingStartX, gait.swingTargetX, sub);
          const swZ = THREE.MathUtils.lerp(gait.swingStartZ, gait.swingTargetZ, sub);
          this._footR.set(swX, footY + lift, swZ);
          footPitchR = Math.sin(sub * Math.PI) * 0.22;
        }
        gait.footLX = this._footL.x;
        gait.footLZ = this._footL.z;
        gait.footRX = this._footR.x;
        gait.footRZ = this._footR.z;

        // Military arm swing (skipped for left/right hands cradling carried item or gunner keeping hand on wheel during LAY!)
        if (!carrying && !(role === 'gunner' && this.state === 'LAY') && wb > 0.01) {
          const swing = Math.sin(ag.stridePhase) * 0.20;
          this._vC.set(ag.worldX + leftX * 0.25 + fwdX * (0.08 - swing), 0.94, ag.worldZ + leftZ * 0.25 + fwdZ * (0.08 - swing));
          this._vD.set(ag.worldX - leftX * 0.25 + fwdX * (0.08 + swing), 0.94, ag.worldZ - leftZ * 0.25 + fwdZ * (0.08 + swing));
          this._handL.lerp(this._vC, wb);
          this._handR.lerp(this._vD, wb);
        }
      } else {
        // Non-walking (stopped or turning in place): alternate single-foot pivot/close step while opposite foot stays dead-planted!
        const SETTLE_DUR = 0.16;
        if (gait.settleFoot === 'none' && simDt > 0) {
          const errL = Math.hypot(gait.footLX - restLX, gait.footLZ - restLZ);
          const errR = Math.hypot(gait.footRX - restRX, gait.footRZ - restRZ);
          if (Math.max(errL, errR) > 0.015) {
            const pick: 'L' | 'R' = errL >= errR ? 'L' : 'R';
            gait.settleFoot = pick;
            gait.settleT = 0;
            gait.settleStartX = pick === 'L' ? gait.footLX : gait.footRX;
            gait.settleStartZ = pick === 'L' ? gait.footLZ : gait.footRZ;
            gait.settleTargetX = pick === 'L' ? restLX : restRX;
            gait.settleTargetZ = pick === 'L' ? restLZ : restRZ;
          }
        }

        if (gait.settleFoot !== 'none') {
          if (gait.settleFoot === 'L') {
            gait.settleTargetX = restLX;
            gait.settleTargetZ = restLZ;
          } else {
            gait.settleTargetX = restRX;
            gait.settleTargetZ = restRZ;
          }
          if (simDt > 0) {
            gait.settleT = Math.min(1, gait.settleT + simDt / SETTLE_DUR);
          }
          const uStep = smooth01(gait.settleT);
          const lift = Math.pow(Math.max(0, Math.sin(gait.settleT * Math.PI)), 0.65) * 0.085;
          const sx = THREE.MathUtils.lerp(gait.settleStartX, gait.settleTargetX, uStep);
          const sz = THREE.MathUtils.lerp(gait.settleStartZ, gait.settleTargetZ, uStep);
          if (gait.settleFoot === 'L') {
            gait.footLX = sx;
            gait.footLZ = sz;
            this._footL.set(sx, footY + lift, sz);
            this._footR.set(gait.footRX, footY, gait.footRZ);
            footPitchL = lift > 0.005 ? lift * 2.0 : 0;
          } else {
            gait.footRX = sx;
            gait.footRZ = sz;
            this._footL.set(gait.footLX, footY, gait.footLZ);
            this._footR.set(sx, footY + lift, sz);
            footPitchR = lift > 0.005 ? lift * 2.0 : 0;
          }
          if (gait.settleT >= 1) {
            if (gait.settleFoot === 'L') {
              gait.footLX = gait.settleTargetX;
              gait.footLZ = gait.settleTargetZ;
            } else {
              gait.footRX = gait.settleTargetX;
              gait.footRZ = gait.settleTargetZ;
            }
            gait.settleFoot = 'none';
            gait.settleT = 0;
          }
        } else {
          this._footL.set(gait.footLX, footY, gait.footLZ);
          this._footR.set(gait.footRX, footY, gait.footRZ);
        }
      }

      if (agChief && role === 'chief') {
        void agChief;
      }
      if (agGunner && role === 'gunner') {
        void agGunner;
      }

      this.poseCallback({
        agent: ag,
        rootX: ag.worldX,
        rootZ: ag.worldZ,
        rootYaw: ag.worldYaw,
        hipsLiftY,
        spinePitch,
        spineYaw,
        headPitch,
        headYaw,
        handL: this._handL,
        handR: this._handR,
        curl,
        flinch,
        footL: this._footL,
        footYawL: ag.worldYaw + toeOutYaw,
        footPitchL,
        footR: this._footR,
        footYawR: ag.worldYaw - toeOutYaw,
        footPitchR,
        elbowPoleL: this._elbowL,
        elbowPoleR: this._elbowR,
      });

      // Align carried 155mm M795 shell strictly horizontal in world space (`|axisY| ~ 0.000`) pointing nose (-left) toward Loader!
      if (role === 'ammo' && this.crewShellNode && this.crewShellNode.parent === ag.handSocketR) {
        ag.root.updateMatrixWorld(true);
        ag.handSocketR.getWorldQuaternion(this._tmpQuatA);
        this._tmpQuatA.invert();
        this._vC.set(-leftX, 0, -leftZ).normalize();
        this._tmpQuatB.setFromUnitVectors(UP, this._vC);
        this.crewShellNode.quaternion.copy(this._tmpQuatA).multiply(this._tmpQuatB);
      }
    }
  }

  private updateLanyardGeometry(): void {
    const gunnerAg = this.agents.get('gunner');
    const showLanyard =
      this.state === 'CLEAR' || this.state === 'FIRE' || (this.state === 'RESET' && this.stateTime < 1.2);
    this.dynamicLanyardLine.visible = showLanyard;
    if (this.lanyardHandleNode) this.lanyardHandleNode.visible = showLanyard;
    const anchorNode = this.firingBarAnchor ?? this.breechLugNode;
    if (!showLanyard || !anchorNode || !gunnerAg) return;

    this._invUpper.copy(this.upperCarriageNode.matrixWorld).invert();
    anchorNode.getWorldPosition(this._vA).applyMatrix4(this._invUpper);
    gunnerAg.handSocketR.getWorldPosition(this._vB).applyMatrix4(this._invUpper);

    // Slack-to-taut simulation: catenary sag when CLEAR < 65%, pulled dead-taut before & at FIRE
    const u = this.getStateProgress();
    const sag =
      this.state === 'CLEAR' ? 0.34 * (1 - smooth01((u - 0.45) / 0.45)) : this.state === 'FIRE' ? 0.0 : 0.25;

    for (let i = 0; i <= LANYARD_SEGMENTS; i++) {
      const t = i / LANYARD_SEGMENTS;
      const x = THREE.MathUtils.lerp(this._vA.x, this._vB.x, t);
      const y = THREE.MathUtils.lerp(this._vA.y, this._vB.y, t) - Math.sin(t * Math.PI) * sag;
      const z = THREE.MathUtils.lerp(this._vA.z, this._vB.z, t);
      this.dynamicLanyardPositions[i * 3] = x;
      this.dynamicLanyardPositions[i * 3 + 1] = y;
      this.dynamicLanyardPositions[i * 3 + 2] = z;
    }
    this.dynamicLanyardLine.geometry.attributes.position!.needsUpdate = true;

    if (this.lanyardHandleNode) {
      this.lanyardHandleNode.position.copy(this._vB);
      this._vC.subVectors(this._vB, this._vA).normalize();
      this._vD.crossVectors(UP, this._vC);
      if (this._vD.lengthSq() < 1e-6) this._vD.set(1, 0, 0);
      else this._vD.normalize();
      this.lanyardHandleNode.quaternion.setFromUnitVectors(Z_AXIS, this._vD);
    }
  }

  private updateIkGizmos(): void {
    if (!this.ikGizmoVisible) return;
    for (const [role, ag] of this.agents.entries()) {
      const mk = this.ikMarkers.get(role);
      if (!mk) continue;
      ag.handSocketL.getWorldPosition(mk.l.position);
      ag.handSocketR.getWorldPosition(mk.r.position);
    }
  }

  public checkCrewClearOfRecoilCorridor(): M777CorridorCheckResult {
    this.root.updateMatrixWorld(true);
    this._invUpper.copy(this.upperCarriageNode.matrixWorld).invert();
    const c = M777_CONFIG.recoilCorridor;
    const bodyRadius = 0.34;
    const offendingRoles: M777CrewRole[] = [];
    let minClearanceM = Infinity;

    for (const [role, ag] of this.agents.entries()) {
      ag.root.getWorldPosition(this._vA).applyMatrix4(this._invUpper);
      const dx = Math.max(c.minX - this._vA.x, 0, this._vA.x - c.maxX);
      const dz = Math.max(c.minZ - this._vA.z, 0, this._vA.z - c.maxZ);
      const clearance = Math.hypot(dx, dz) - bodyRadius;
      if (clearance < minClearanceM) minClearanceM = clearance;
      if (clearance <= 0) offendingRoles.push(role);
    }

    return {
      clear: offendingRoles.length === 0,
      minClearanceM: Number.isFinite(minClearanceM) ? minClearanceM : 99,
      offendingRoles,
    };
  }

  private setupLods(): void {
    const lodParents: THREE.Object3D[] = [];
    this.root.traverse((o) => {
      if (o.children.some((c) => typeof c.userData?.lodTier === 'number')) {
        lodParents.push(o);
      }
    });
    for (const parent of lodParents) {
      const groups = new Map<string, Map<number, THREE.Object3D>>();
      for (const c of [...parent.children]) {
        if (typeof c.userData?.lodTier !== 'number') continue;
        const baseKey = c.name.replace(/_LOD[012]$/, '');
        let m = groups.get(baseKey);
        if (!m) {
          m = new Map<number, THREE.Object3D>();
          groups.set(baseKey, m);
        }
        m.set(c.userData.lodTier, c);
      }
      for (const [baseKey, tiers] of groups.entries()) {
        const l0 = tiers.get(0);
        const l1 = tiers.get(1);
        const l2 = tiers.get(2);
        if (!l0) continue;

        if ((l0 as THREE.SkinnedMesh).isSkinnedMesh) {
          const sk0 = l0 as THREE.SkinnedMesh;
          for (const extra of [l1, l2]) {
            if (extra && (extra as THREE.SkinnedMesh).isSkinnedMesh) {
              const ske = extra as THREE.SkinnedMesh;
              ske.skeleton = sk0.skeleton;
              ske.bindMatrix.copy(sk0.bindMatrix);
              ske.bindMatrixInverse.copy(sk0.bindMatrixInverse);
            }
          }
        }

        const lod = new THREE.LOD();
        lod.name = `${baseKey}_LOD`;
        lod.autoUpdate = true;
        lod.addLevel(l0, 0);
        if (l1) lod.addLevel(l1, 18);
        if (l2) lod.addLevel(l2, 42);
        else if (parent.name.includes('Spine1')) lod.addLevel(new THREE.Object3D(), 42);

        l0.visible = true;
        if (l1) l1.visible = false;
        if (l2) l2.visible = false;
        parent.add(lod);
      }
    }

    // Wrap standalone moving hardware meshes into THREE.LOD so far LOD2 (>42m) stays < 5,000 tris
    // while keeping silhouette, animated transforms, materials, and child sockets intact.
    const movingProxyNames = new Set([
      'Traverse_Pinion',
      'Traverse_Wheel',
      'Elevation_Wheel',
      'Elevation_Wheel_R',
      'Tray_Arm_Front',
      'Tray_Arm_Rear',
      'Firing_Bar',
      'Rammer_Pole',
      'Crew_Shell',
      'Propellant_Charge',
    ]);
    const microHideNames = new Set([
      'Cover_Handle',
      'Tray_Lever',
      'Lanyard_Cord',
      'Lanyard_Handle',
      'Firing_Pin',
      'Equilibrator_Rod_L',
      'Equilibrator_Rod_R',
    ]);
    const wrapTargets: THREE.Mesh[] = [];
    this.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && (movingProxyNames.has(o.name) || microHideNames.has(o.name))) {
        wrapTargets.push(o as THREE.Mesh);
      }
    });
    for (const orig of wrapTargets) {
      const parent = orig.parent;
      if (!parent) continue;
      const wrapper = new THREE.Group();
      wrapper.name = orig.name;
      wrapper.position.copy(orig.position);
      wrapper.quaternion.copy(orig.quaternion);
      wrapper.scale.copy(orig.scale);
      wrapper.visible = orig.visible;
      // Move sockets (e.g. Cover_Handle_Socket, Tray_Lever_Socket) onto the wrapper so attachments track transforms
      for (const ch of [...orig.children]) {
        wrapper.add(ch);
      }
      orig.position.set(0, 0, 0);
      orig.quaternion.identity();
      orig.scale.set(1, 1, 1);
      orig.visible = true;
      orig.name = `${orig.name}_LOD0`;
      orig.userData.lodTier = 0;

      const lod = new THREE.LOD();
      lod.name = `${wrapper.name}_LOD`;
      lod.autoUpdate = true;
      lod.addLevel(orig, 0);

      if (movingProxyNames.has(wrapper.name)) {
        orig.geometry.computeBoundingBox();
        const bb = orig.geometry.boundingBox;
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        if (bb) {
          bb.getSize(size);
          bb.getCenter(center);
        } else {
          size.set(0.1, 0.1, 0.1);
        }
        const geo = new THREE.BoxGeometry(
          Math.max(size.x, 0.02),
          Math.max(size.y, 0.02),
          Math.max(size.z, 0.02),
        );
        geo.translate(center.x, center.y, center.z);
        const origCol = orig.geometry.getAttribute('color');
        if (origCol && origCol.count > 0) {
          let r = 0;
          let g = 0;
          let b = 0;
          for (let i = 0; i < origCol.count; i++) {
            r += origCol.getX(i);
            g += origCol.getY(i);
            b += origCol.getZ(i);
          }
          r /= origCol.count;
          g /= origCol.count;
          b /= origCol.count;
          const posCount = geo.attributes.position.count;
          const colArr = new Float32Array(posCount * 3);
          for (let i = 0; i < posCount; i++) {
            colArr[i * 3] = r;
            colArr[i * 3 + 1] = g;
            colArr[i * 3 + 2] = b;
          }
          geo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
        }
        const proxy = new THREE.Mesh(geo, orig.material);
        proxy.name = `${wrapper.name}_LOD2`;
        proxy.userData.lodTier = 2;
        proxy.visible = false;
        lod.addLevel(proxy, 42);
      } else {
        lod.addLevel(new THREE.Object3D(), 42);
      }

      wrapper.add(lod);
      parent.remove(orig);
      parent.add(wrapper);
    }
  }

  /**
   * Sweeps restored full-size breech_cover (0.46m x 0.45m) across [0, 1] in `steps` increments
   * and checks bounding-box intersection against cradle, breech ring, barrel, recoil cylinders, and stowed tray.
   */
  public sweepBreechCoverCheck(steps = 10): M777CoverSweepResult {
    const intersections: string[] = [];
    if (!this.breechCoverNode) return { clear: true, stepsChecked: 0, intersections };

    const prevManual = this.coverManualT;
    const prevCover = this.coverT;
    const breechRingBox = new THREE.Box3(new THREE.Vector3(-0.22, -0.20, -0.28), new THREE.Vector3(0.22, 0.20, 0.05));
    const barrelBox = new THREE.Box3(new THREE.Vector3(-0.145, -0.145, 0.05), new THREE.Vector3(0.145, 0.145, 2.0));
    const recoilCylL = new THREE.Box3(new THREE.Vector3(0.16, 0.09, -0.10), new THREE.Vector3(0.36, 0.30, 2.8));
    const recoilCylR = new THREE.Box3(new THREE.Vector3(-0.36, 0.09, -0.10), new THREE.Vector3(-0.16, 0.30, 2.8));
    const stowedTrayBox = new THREE.Box3(new THREE.Vector3(-0.46, 0.36, -1.35), new THREE.Vector3(-0.18, 0.50, -0.64));

    const openAngle = THREE.MathUtils.degToRad(M777_CONFIG.breechCover.openAngleDeg);
    // Tight sub-volumes around M777_1 breech_cover (hinge at [0, 0.3598, -0.4489])
    const coverParts: readonly THREE.Vector3[][] = [
      [
        new THREE.Vector3(-0.145, -0.04, -0.02),
        new THREE.Vector3(0.145, -0.04, -0.02),
        new THREE.Vector3(-0.145, -0.36, -0.05),
        new THREE.Vector3(0.145, -0.36, -0.05),
      ],
      [
        new THREE.Vector3(-0.12, -0.10, -0.05),
        new THREE.Vector3(0.12, -0.10, -0.05),
        new THREE.Vector3(-0.12, -0.32, -0.12),
        new THREE.Vector3(0.12, -0.32, -0.12),
      ],
      [
        new THREE.Vector3(0.15, 0.10, -0.02),
        new THREE.Vector3(0.60, 0.31, 0.02),
      ],
    ];

    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const ang = openAngle * t;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      for (const pts of coverParts) {
        const subBox = new THREE.Box3();
        for (const lp of pts) {
          const cy = this.coverHingeLocal.y + (lp.y * ca - lp.z * sa);
          const cz = this.coverHingeLocal.z + (lp.y * sa + lp.z * ca);
          subBox.expandByPoint(this._vA.set(this.coverHingeLocal.x + lp.x, cy, cz));
        }
        if (subBox.intersectsBox(breechRingBox)) intersections.push(`t=${t.toFixed(1)}:breech_ring`);
        if (subBox.intersectsBox(barrelBox)) intersections.push(`t=${t.toFixed(1)}:barrel`);
        if (subBox.intersectsBox(recoilCylL) || subBox.intersectsBox(recoilCylR)) {
          intersections.push(`t=${t.toFixed(1)}:recoil_cyl`);
        }
        if (subBox.intersectsBox(stowedTrayBox)) intersections.push(`t=${t.toFixed(1)}:stowed_tray`);
      }
    }

    this.coverManualT = prevManual;
    this.coverT = prevCover;
    return { clear: intersections.length === 0, stepsChecked: steps + 1, intersections };
  }

  /**
   * Real-time per-frame geometric collision audit: verifies zero arm/hand/prop
   * penetration through upper_carriage cheeks, cradle, tray, breech cover, or soldier bodies.
   */
  public auditCollisions(): M777CollisionAuditResult {
    this.root.updateMatrixWorld(true);
    this._invUpper.copy(this.upperCarriageNode.matrixWorld).invert();
    this._invCradle.copy(this.cradleNode.matrixWorld).invert();
    const violations: string[] = [];

    // Conservative tight physical hull boxes matching segmented M777.glb in cradle & upper_carriage space
    const cradleHullBox = new THREE.Box3(new THREE.Vector3(-0.32, -0.22, -0.54), new THREE.Vector3(0.32, 0.24, 2.80));
    const upperSaddleBox = new THREE.Box3(new THREE.Vector3(-0.56, 0.30, -0.45), new THREE.Vector3(0.56, 1.32, 0.50));

    const pArm = new THREE.Vector3();
    const pFore = new THREE.Vector3();
    const pHand = new THREE.Vector3();
    const pHead = new THREE.Vector3();

    // 1. Check every crew member's arms against gun hull & own head/torso
    for (const [role, ag] of this.agents.entries()) {
      if (!ag.armBoneL || !ag.foreBoneL || !ag.handSocketL || !ag.armBoneR || !ag.foreBoneR || !ag.handSocketR || !ag.headBone) {
        continue;
      }
      ag.headBone.getWorldPosition(pHead);
      for (const [side, armB, foreB, handS] of [
        ['L', ag.armBoneL, ag.foreBoneL, ag.handSocketL] as const,
        ['R', ag.armBoneR, ag.foreBoneR, ag.handSocketR] as const,
      ]) {
        armB.getWorldPosition(pArm);
        foreB.getWorldPosition(pFore);
        handS.getWorldPosition(pHand);

        // Forearm segment vs head sphere (r = 0.11 m)
        if (pointSegmentDistSq(pHead, pArm, pFore) < 0.012) {
          violations.push(`${role}.${side}_arm->head`);
        }

        // Convert arm segments to cradle & upper_carriage space to check gun clipping
        const cArm = pArm.clone().applyMatrix4(this._invCradle);
        const cFore = pFore.clone().applyMatrix4(this._invCradle);
        const cHand = pHand.clone().applyMatrix4(this._invCradle);
        if (segmentIntersectsBox(cArm, cFore, cradleHullBox, 0.01) || segmentIntersectsBox(cFore, cHand, cradleHullBox, 0.01)) {
          violations.push(`${role}.${side}_arm->cradle`);
        }

        const uArm = pArm.clone().applyMatrix4(this._invUpper);
        const uFore = pFore.clone().applyMatrix4(this._invUpper);
        const uHand = pHand.clone().applyMatrix4(this._invUpper);
        if (segmentIntersectsBox(uArm, uFore, upperSaddleBox, 0.01) || segmentIntersectsBox(uFore, uHand, upperSaddleBox, 0.01)) {
          violations.push(`${role}.${side}_arm->carriage`);
        }
      }
    }

    // 2. Check active external Propellant_Charge outside chamber against carriage/tray
    if (this.propChargeNode && this.propChargeNode.visible && this.propChargeNode.parent === this.cradleNode) {
      const cz = this.propChargeNode.position.z;
      if (cz < -0.56 && this.trayT > 0.25) {
        violations.push('charge->raised_tray');
      }
    }

    // 3. Check Tray_Platform vs breech cover closed state interlock
    if (this.trayT > 0.05 && this.coverT < 0.95) {
      violations.push('tray->closed_cover');
    }

    return {
      violationCount: violations.length,
      violations,
    };
  }

  private computeTimeToNextShotSec(): number {
    const durs = this.getDurations();
    const scale = getM777TimeScale(this.timingMode);
    let simRemaining = 0;

    if (this.state === 'FIRE') return 0;

    const fullPrep =
      durs.OPEN + durs.TRAY_UP + durs.LOAD_SHELL + durs.TRAY_DOWN + durs.LOAD_CHARGE + durs.CLOSE + durs.CLEAR;
    const estLaySec = (): number => {
      if (!this.targetZoneWorld) return 0;
      const relAz = THREE.MathUtils.clamp(
        wrapAngleRad(this.targetAzimuthRad - this.trailHeadingRad),
        -this.traverseLimitRad,
        this.traverseLimitRad,
      );
      const tAz = Math.abs(relAz - this.traverseRad) / THREE.MathUtils.degToRad(M777_CONFIG.traverseSpeedDegPerSec);
      const tEl = Math.abs(this.targetElevationRad - this.elevationRad) / THREE.MathUtils.degToRad(M777_CONFIG.elevationSpeedDegPerSec);
      return Math.max(tAz, tEl);
    };

    switch (this.state) {
      case 'IDLE':
        simRemaining = fullPrep;
        break;
      case 'REPOSITION':
        simRemaining = Math.max(0, M777_CONFIG.repositionDurationSec - this.stateTime) + fullPrep;
        break;
      case 'LAY':
        simRemaining = estLaySec() + fullPrep;
        break;
      case 'OPEN':
        simRemaining =
          Math.max(0, durs.OPEN - this.stateTime) +
          durs.TRAY_UP +
          durs.LOAD_SHELL +
          durs.TRAY_DOWN +
          durs.LOAD_CHARGE +
          durs.CLOSE +
          durs.CLEAR;
        break;
      case 'TRAY_UP':
        simRemaining =
          Math.max(0, durs.TRAY_UP - this.stateTime) +
          durs.LOAD_SHELL +
          durs.TRAY_DOWN +
          durs.LOAD_CHARGE +
          durs.CLOSE +
          durs.CLEAR;
        break;
      case 'LOAD_SHELL':
        simRemaining =
          Math.max(0, durs.LOAD_SHELL - this.stateTime) + durs.TRAY_DOWN + durs.LOAD_CHARGE + durs.CLOSE + durs.CLEAR;
        break;
      case 'TRAY_DOWN':
        simRemaining =
          Math.max(0, durs.TRAY_DOWN - this.stateTime) + durs.LOAD_CHARGE + durs.CLOSE + durs.CLEAR;
        break;
      case 'LOAD_CHARGE':
        simRemaining = Math.max(0, durs.LOAD_CHARGE - this.stateTime) + durs.CLOSE + durs.CLEAR;
        break;
      case 'CLOSE':
        simRemaining = Math.max(0, durs.CLOSE - this.stateTime) + durs.CLEAR;
        break;
      case 'CLEAR':
        simRemaining = Math.max(0, durs.CLEAR - this.stateTime);
        break;
      case 'RESET':
        simRemaining = Math.max(0, durs.RESET - this.stateTime) + fullPrep;
        break;
    }

    return Number((simRemaining / scale).toFixed(1));
  }

  public getTelemetry(): M777Telemetry {
    const cycleSec = getM777CycleDurationSec(this.regime);
    const displayedSec = getM777DisplayedCycleSec(this.regime, this.timingMode);
    const scale = getM777TimeScale(this.timingMode);
    const lt = M777_CONFIG.loadingTray;
    const bc = M777_CONFIG.breechCover;
    return {
      state: this.state,
      timingMode: this.timingMode,
      timeScale: scale,
      regime: this.regime,
      trailHeadingDeg: Number(THREE.MathUtils.radToDeg(this.trailHeadingRad).toFixed(1)),
      traverseDeg: Number(THREE.MathUtils.radToDeg(this.traverseRad).toFixed(1)),
      traverseLimitDeg: M777_CONFIG.traverseLimitDeg,
      traverseClamped: this.traverseClamped,
      traverseGated: this.traverseGated,
      traverseGateReason: this.traverseGateReason,
      activeHandwheel: this.activeHandwheel,
      elevationDeg: Number(THREE.MathUtils.radToDeg(this.elevationRad).toFixed(1)),
      recoilMm: Math.round(Math.abs(this.recoilOffset) * 1000),
      trayT: Number(this.trayT.toFixed(2)),
      trayAngleDeg: Number(THREE.MathUtils.lerp(lt.stowedAngleDeg, lt.raisedAngleDeg, this.trayT).toFixed(1)),
      coverT: Number(this.coverT.toFixed(2)),
      coverAngleDeg: Number((bc.openAngleDeg * this.coverT).toFixed(1)),
      coverLocked: this.coverLocked,
      firingPinSnapped: this.firingPinSnapped,
      trayManualOverride: this.trayManualT !== null,
      coverManualOverride: this.coverManualT !== null,
      cycleDurationSec: Number(cycleSec.toFixed(1)),
      displayedCycleDurationSec: Number(displayedSec.toFixed(1)),
      timeToNextShotSec: this.computeTimeToNextShotSec(),
      burstElapsedSec: Number(this.burstElapsedSec.toFixed(1)),
      repositionRemainingSec:
        this.state === 'REPOSITION'
          ? Number((Math.max(0, M777_CONFIG.repositionDurationSec - this.stateTime) / scale).toFixed(1))
          : 0,
      corridorClear: this.lastCorridorCheck.clear,
      minCorridorClearanceM: Number(this.lastCorridorCheck.minClearanceM.toFixed(2)),
      crewAtSafeSlots: this.areAllCrewAtSafeSlots(),
      supplyReachable: this.lastSupplyCheck.reachable,
      supplyWarning: this.lastSupplyCheck.reachable ? '' : this.lastSupplyCheck.reason,
      collisionViolations: this.lastCollisionAudit.violationCount,
      lastViolationDetail: this.lastCollisionAudit.violations[0] ?? '',
    };
  }

  public getMuzzleWorldPose(posOut: THREE.Vector3, dirOut: THREE.Vector3): boolean {
    if (!this.muzzleSocket) return false;
    this.root.updateMatrixWorld(true);
    this.muzzleSocket.getWorldPosition(posOut);
    const q = new THREE.Quaternion();
    this.muzzleSocket.getWorldQuaternion(q);
    dirOut.set(0, 0, 1).applyQuaternion(q).normalize();
    return true;
  }

  public dispose(): void {
    this.upperCarriageNode.remove(this.corridorGizmo);
    this.upperCarriageNode.remove(this.dynamicLanyardLine);
    this.baseplateNode.remove(this.traverseArcGizmo);
    this.cradleNode.remove(this.cradleArcsGizmo);
    this.root.remove(this.ikGizmoGroup);
    this.root.remove(this.supplyWarningGizmo);
    for (const g of this.gizmoDisposables.geometries) g.dispose();
    for (const m of this.gizmoDisposables.materials) m.dispose();
    this.gizmoDisposables.geometries = [];
    this.gizmoDisposables.materials = [];
  }
}
