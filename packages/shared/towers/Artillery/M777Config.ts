export type M777TimingMode = 'realistic' | 'gameplay';

export type M777FireRegime = 'burst' | 'sustained';

export type M777State =
  | 'IDLE'
  | 'REPOSITION'
  | 'LAY'
  | 'OPEN'
  | 'TRAY_UP'
  | 'LOAD_SHELL'
  | 'TRAY_DOWN'
  | 'LOAD_CHARGE'
  | 'CLOSE'
  | 'CLEAR'
  | 'FIRE'
  | 'RESET';

export type M777CrewRole = 'chief' | 'gunner' | 'loader' | 'charge' | 'ammo';

export type M777ActiveHandwheel = 'none' | 'traverse' | 'elevation';

export interface M777SlotPose {
  x: number;
  z: number;
  yaw: number;
}

export interface M777Telemetry {
  state: M777State;
  timingMode: M777TimingMode;
  timeScale: number;
  regime: M777FireRegime;
  trailHeadingDeg: number;
  traverseDeg: number;
  traverseLimitDeg: number;
  traverseClamped: boolean;
  traverseGated: boolean;
  traverseGateReason: string;
  activeHandwheel: M777ActiveHandwheel;
  elevationDeg: number;
  recoilMm: number;
  trayT: number;
  trayAngleDeg: number;
  coverT: number;
  coverAngleDeg: number;
  coverLocked: boolean;
  firingPinSnapped: boolean;
  trayManualOverride: boolean;
  coverManualOverride: boolean;
  cycleDurationSec: number;
  displayedCycleDurationSec: number;
  timeToNextShotSec: number;
  burstElapsedSec: number;
  repositionRemainingSec: number;
  corridorClear: boolean;
  minCorridorClearanceM: number;
  crewAtSafeSlots: boolean;
  supplyReachable: boolean;
  supplyWarning: string;
  collisionViolations: number;
  lastViolationDetail: string;
}

/**
 * Single source of truth for the real-scale M777 155mm towed howitzer rig,
 * parallelogram loading tray kinematics, exterior breech cover sweep,
 * timing, crew slots, and recoil corridor.
 *
 * All durations are real-world seconds in `realistic` mode (`timeScale = 1.0`).
 * In `gameplay` mode, ONLY `gameplayTimeScale` changes; every displayed cycle
 * duration derives directly from this config object.
 */
export const M777_CONFIG = {
  // Timing modes (only global timeScale changes between realistic and gameplay)
  realisticTimeScale: 1.0,
  gameplayTimeScale: 2.0,
  minRealisticCycleSec: 10.0,

  // Real-world dimensions (meters, 1:1 with 1.75 m human crew, matched to segmented M777.glb S=9.20)
  crewHeightM: 1.75,
  barrelLengthM: 6.05,
  totalLengthM: 10.2,
  carriageWidthM: 3.7,
  wheelDiameterM: 0.97,
  traverseRingRadiusM: 0.99,
  trunnionPos: [0, 0.86915, 0.1748] as const,

  // On-carriage traverse (ROTATING_GUN / upper_carriage ONLY) & cradle elevation limits
  traverseLimitDeg: 22.5,
  traverseSpeedDegPerSec: 4.0,
  elevationMinDeg: -5.0,
  elevationMaxDeg: 70.0,
  defaultElevationDeg: 26.0,
  loadingElevationDeg: 45.0,
  elevationSpeedDegPerSec: 3.0,
  traverseRingPitchRadiusM: 0.99,
  traverseRingTeeth: 216,
  traverseRackArcDeg: 53.333,
  traverseRackCenterDeg: 30.0,
  traverseRackHalfTeeth: 16,
  traverseRackToothCount: 32,
  traversePinionPitchRadiusM: 0.99 * (32 / 216), // exact module match: 0.1466667 m
  traversePinionTeeth: 32,
  traversePinionGearRatio: 216 / 32, // 6.75 (+R / r) for zero-slip external meshing
  handwheelTurnsPerDeg: 0.2, // 0.20 rev/deg (4.5 turns across 22.5 deg; 0.8 rev/s at 4 deg/s)
  traverseHandwheelGearRatio: 0.2 * 360, // 72.0 rad handwheel / rad carriage yaw
  elevationHandwheelGearRatio: 18.0,

  // Inclined 1-axis four-bar parallelogram loading tray linkage (CAD Pass 7 — zero-roll rearward-upward-rightward circular arc)
  loadingTray: {
    trayLengthM: 0.6808,
    trayInnerRadiusM: 0.116,
    trayOuterRadiusM: 0.129,
    armCount: 2,
    armLengthM: 0.53717,
    pivotSpacingZM: 0.4048,
    pivotMidLocal: [-0.59736, 0.21731, 0.38064] as const,
    pivotFrontLocal: [-0.59702, 0.21769, 0.58304] as const,
    pivotRearLocal: [-0.59771, 0.21693, 0.17824] as const,
    vLoadLocal: [0.44923, -0.27014, 0.11732] as const,
    lugOffsetLocal: [-0.13989, 0.05881, -0.01827] as const,
    hingeAxisLocal: [0.342981, 0.790631, 0.507215] as const,
    hydCylPivotLocal: [-0.57868, 0.4477, 0.58258] as const,
    hydEarLocal: [0.49483, -0.06392, -0.0587] as const,
    hydRestDirLocal: [-0.55021, 0.382496, -0.742271] as const,
    stowedAngleDeg: 0.0,
    raisedAngleDeg: 116.3503,
    liftDurationSec: 1.4,
  },

  // Top-hinged M777A2 interrupted-thread screw breech with left (+X) carrier-bolted lever (+128 deg swing)
  breechCover: {
    hingeLocal: [-0.00781, 0.24406, 0.82376] as const,
    widthM: 0.46,
    heightM: 0.45,
    depthM: 0.29,
    boreOpeningDiameterM: 0.24,
    coverOperator: 'gunner' as const,
    closedAngleDeg: 0.0,
    openAngleDeg: 128.0,
    openDurationSec: 1.25,
  },

  // Hydro-pneumatic recoil (barrel_group translates along barrel axis ONLY)
  recoilDistanceM: 0.9,
  recoilBackSec: 0.15,
  recoilReturnSec: 1.8,

  // Muzzle & spade effects
  muzzleFlashSec: 0.1,
  muzzleSmokeMinSec: 3.0,
  muzzleSmokeMaxSec: 4.8,
  dustPuffAtSpades: true,

  // Handwheels matched to M777_1 hubs (left/right elevation handwheels + rear-left traverse wheel)
  handwheels: {
    elevation: {
      pos: [0.943, 0.8096, 0.0092] as const,
      rightPos: [-0.96581, 0.93791, -0.23399] as const,
      axis: 'x' as const,
      radiusM: 0.204,
      crankRadiusM: 0.185,
      crankOffsetM: 0.05,
    },
    traverse: {
      pos: [0.74346, 0.90865, -0.92521] as const,
      axis: 'x' as const,
      radiusM: 0.195,
      crankRadiusM: 0.18,
      crankOffsetM: 0.055,
      pinionPos: [0.568333, 0.235, -0.984382] as const,
    },
  },

  // Lower-right firing bar & striker pin mounted under cradle (-X, low)
  firingBar: {
    mountCradleLocal: [-0.30, -0.14, 0.68644] as const,
    anchorOffsetLocal: [-0.04, 0, -0.15] as const,
    pullStrokeM: 0.1,
    pinSnapStrokeM: 0.04,
  },

  // 155mm M795 projectile (L/D = 5.03), modular MACS charge, curved black rammer & supply reachability bounds
  ammunition: {
    shellDiameterM: 0.155,
    shellLengthM: 0.78,
    palletCount: 8,
    chargeDiameterM: 0.148,
    chargeLengthM: 0.36,
    rammerLengthM: 2.2,
    maxArmReachM: 0.65,
    minObstacleClearanceM: 0.35,
    shellApproachSlots: [
      [-2.65, 0, -5.28] as const,
      [-1.85, 0, -5.95] as const,
    ],
    chargeApproachSlots: [
      [-0.78, 0, -2.62] as const,
      [-1.25, 0, -3.10] as const,
    ],
  },

  // Realistic burst rate (first 2 minutes = 15.00 s / 4 rounds per min)
  burstWindowSec: 120.0,
  burstDurationsSec: {
    OPEN: 1.25,
    TRAY_UP: 1.4,
    LOAD_SHELL: 4.0,
    TRAY_DOWN: 1.2,
    LOAD_CHARGE: 1.9,
    CLOSE: 1.3,
    CLEAR: 1.9,
    FIRE: 0.25,
    RESET: 1.8,
  },

  // Realistic sustained rate (after 2 min burst = 30.00 s / 2 rounds per min)
  sustainedDurationsSec: {
    OPEN: 1.4,
    TRAY_UP: 1.5,
    LOAD_SHELL: 9.2,
    TRAY_DOWN: 1.3,
    LOAD_CHARGE: 5.0,
    CLOSE: 1.45,
    CLEAR: 3.9,
    FIRE: 0.25,
    RESET: 6.0,
  },

  // Full trail displacement & spade re-emplacement when target is outside +-22.5 deg
  repositionDurationSec: 60.0,

  // Military locomotion parameters (foot-slide-free stride length synchronized to actual root speed)
  locomotion: {
    walkEmptyMps: 1.4,
    walkCarryMps: 1.0,
    turnRateRadPerSec: 6.5,
    strideLengthM: 0.72,
  },

  // Recoil corridor in upper_carriage local space behind breech (2.0 m wide x 2.3 m long)
  recoilCorridor: {
    widthM: 2.0,
    lengthM: 2.3,
    minX: -1.0,
    maxX: 1.0,
    minY: 0.0,
    maxY: 2.1,
    minZ: -2.65,
    maxZ: -0.35,
  },

  // Fixed crew slots in static baseplate frame (+Z muzzle forward, +X left side, -X right side)
  // NEVER parented to upper_carriage. Safe slots keep every soldier >= 4.1 m clear of gun center
  // and well outside the recoil corridor across the entire +-22.5 deg traverse arc.
  // Work slots sit cleanly behind the saddle cheeks and outside the carriage/tray footprint.
  crewSlots: {
    chief: {
      rest: { x: -2.95, z: -3.95, yaw: 0.55 } as M777SlotPose,
      work: { x: -2.95, z: -3.95, yaw: 0.55 } as M777SlotPose,
      safe: { x: -2.95, z: -3.95, yaw: 0.55 } as M777SlotPose,
      reposition: { x: -2.55, z: -3.45, yaw: 0.52 } as M777SlotPose,
    },
    gunner: {
      rest: { x: 0.96, z: -1.26, yaw: -0.55 } as M777SlotPose,
      work: { x: 1.18, z: -0.72, yaw: -1.48 } as M777SlotPose,
      elevWork: { x: 1.34, z: 0.24, yaw: -1.48 } as M777SlotPose,
      coverHandle: { x: 0.96, z: -1.24, yaw: -0.82 } as M777SlotPose,
      safe: { x: -3.95, z: -1.25, yaw: Math.PI - 0.18 } as M777SlotPose,
      reposition: { x: 2.05, z: -2.45, yaw: -0.78 } as M777SlotPose,
    },
    loader: {
      rest: { x: 0.86, z: -2.92, yaw: -0.24 } as M777SlotPose,
      work: { x: 0.72, z: -2.18, yaw: -0.18 } as M777SlotPose,
      safe: { x: 3.45, z: -3.35, yaw: -0.75 } as M777SlotPose,
      reposition: { x: 1.55, z: -1.92, yaw: -0.78 } as M777SlotPose,
    },
    charge: {
      rest: { x: -0.92, z: -2.92, yaw: 0.35 } as M777SlotPose,
      work: { x: -0.82, z: -1.78, yaw: 0.95 } as M777SlotPose,
      safe: { x: 4.15, z: -1.05, yaw: -Math.PI * 0.5 } as M777SlotPose,
      reposition: { x: -2.05, z: -2.45, yaw: 0.78 } as M777SlotPose,
    },
    ammo: {
      rest: { x: -2.65, z: -5.35, yaw: 0.35 } as M777SlotPose,
      work: { x: -0.68, z: -2.18, yaw: 0.22 } as M777SlotPose,
      safe: { x: -2.65, z: -5.35, yaw: 0.35 } as M777SlotPose,
      reposition: { x: -1.55, z: -1.92, yaw: 0.78 } as M777SlotPose,
    },
  },

  // Ground station landmarks in static baseplate frame
  ammoStackPos: [-2.65, 0, -5.95] as const,
  chargeBoxPos: [-0.78, 0, -3.10] as const,
  rammerStandPos: [1.05, 1.15, -2.95] as const,
} as const;

export function getM777CycleDurationSec(regime: M777FireRegime): number {
  const d = regime === 'burst' ? M777_CONFIG.burstDurationsSec : M777_CONFIG.sustainedDurationsSec;
  return d.OPEN + d.TRAY_UP + d.LOAD_SHELL + d.TRAY_DOWN + d.LOAD_CHARGE + d.CLOSE + d.CLEAR + d.FIRE + d.RESET;
}

export function getM777TimeScale(mode: M777TimingMode): number {
  return mode === 'realistic' ? M777_CONFIG.realisticTimeScale : M777_CONFIG.gameplayTimeScale;
}

export function getM777DisplayedCycleSec(regime: M777FireRegime, mode: M777TimingMode): number {
  return getM777CycleDurationSec(regime) / getM777TimeScale(mode);
}
