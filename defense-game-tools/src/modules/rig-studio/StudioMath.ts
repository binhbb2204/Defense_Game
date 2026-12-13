import * as THREE from 'three';
import type {
  ChannelKey,
  CubicBezierTuple,
  StudioConstraint,
  StudioKeyframe,
  Vec3,
} from './StudioTypes';

export const DEFAULT_CONSTRAINT: StudioConstraint = {
  hingeAxis: 'free',
  customAxis: [1, 0, 0],
  minDeg: -180,
  maxDeg: 180,
};

export const CUBIC_PRESETS: Array<{ label: string; tuple: CubicBezierTuple }> = [
  { label: 'Linear', tuple: [0.33, 0.33, 0.67, 0.67] },
  { label: 'Ease In-Out', tuple: [0.42, 0.0, 0.58, 1.0] },
  { label: 'Ease Out', tuple: [0.0, 0.0, 0.35, 1.0] },
  { label: 'Ease In', tuple: [0.65, 0.0, 1.0, 1.0] },
  { label: 'Sharp', tuple: [0.8, 0.0, 0.2, 1.0] },
  { label: 'Overshoot', tuple: [0.34, 1.38, 0.64, 1.0] },
];

export function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Evaluates a cubic Bezier easing curve y(x) with control points (0,0), (x1,y1), (x2,y2), (1,1).
 * Uses Newton-Raphson refinement over parametric t in [0, 1].
 */
export function solveCubicBezierY(
  x: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const uTarget = THREE.MathUtils.clamp(x, 0, 1);
  if (uTarget <= 0) return 0;
  if (uTarget >= 1) return 1;

  const cx1 = THREE.MathUtils.clamp(x1, 0.001, 0.999);
  const cx2 = THREE.MathUtils.clamp(x2, 0.001, 0.999);

  const sampleX = (t: number): number => {
    const it = 1 - t;
    return 3 * it * it * t * cx1 + 3 * it * t * t * cx2 + t * t * t;
  };
  const sampleDX = (t: number): number => {
    const it = 1 - t;
    return 3 * it * it * cx1 + 6 * it * t * (cx2 - cx1) + 3 * t * t * (1 - cx2);
  };
  const sampleY = (t: number): number => {
    const it = 1 - t;
    return 3 * it * it * t * y1 + 3 * it * t * t * y2 + t * t * t;
  };

  let t = uTarget;
  for (let i = 0; i < 8; i++) {
    const err = sampleX(t) - uTarget;
    if (Math.abs(err) < 1e-5) break;
    const dx = sampleDX(t);
    if (Math.abs(dx) < 1e-6) break;
    t = THREE.MathUtils.clamp(t - err / dx, 0, 1);
  }
  return sampleY(t);
}

export function sortKeyframes(list: StudioKeyframe[]): StudioKeyframe[] {
  return [...list].sort((a, b) => a.frame - b.frame);
}

function shortestDegDelta(fromDeg: number, toDeg: number): number {
  let d = ((toDeg - fromDeg + 180) % 360 + 360) % 360 - 180;
  if (d < -180) d += 360;
  return d;
}

export function evaluateSegmentAlpha(k0: StudioKeyframe, u: number): number {
  if (k0.interp === 'step') return u >= 1 ? 1 : 0;
  if (k0.interp === 'linear') return THREE.MathUtils.clamp(u, 0, 1);
  const [x1, y1, x2, y2] = k0.cubicBezier;
  return solveCubicBezierY(u, x1, y1, x2, y2);
}

export function evaluateTrack(
  keyframes: StudioKeyframe[] | undefined,
  frame: number,
): { pos: Vec3; rotDeg: Vec3; scale: Vec3 } | null {
  if (!keyframes || keyframes.length === 0) return null;
  const sorted = sortKeyframes(keyframes);
  const first = sorted[0]!;
  if (frame <= first.frame || sorted.length === 1) {
    return {
      pos: [...first.pos],
      rotDeg: [...first.rotDeg],
      scale: [...first.scale],
    };
  }
  const last = sorted[sorted.length - 1]!;
  if (frame >= last.frame) {
    return {
      pos: [...last.pos],
      rotDeg: [...last.rotDeg],
      scale: [...last.scale],
    };
  }

  let k0 = first;
  let k1 = last;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (frame >= a.frame && frame <= b.frame) {
      k0 = a;
      k1 = b;
      break;
    }
  }
  const span = Math.max(1e-5, k1.frame - k0.frame);
  const u = (frame - k0.frame) / span;
  const alpha = evaluateSegmentAlpha(k0, u);

  return {
    pos: [
      k0.pos[0] + (k1.pos[0] - k0.pos[0]) * alpha,
      k0.pos[1] + (k1.pos[1] - k0.pos[1]) * alpha,
      k0.pos[2] + (k1.pos[2] - k0.pos[2]) * alpha,
    ],
    rotDeg: [
      k0.rotDeg[0] + shortestDegDelta(k0.rotDeg[0], k1.rotDeg[0]) * alpha,
      k0.rotDeg[1] + shortestDegDelta(k0.rotDeg[1], k1.rotDeg[1]) * alpha,
      k0.rotDeg[2] + shortestDegDelta(k0.rotDeg[2], k1.rotDeg[2]) * alpha,
    ],
    scale: [
      k0.scale[0] + (k1.scale[0] - k0.scale[0]) * alpha,
      k0.scale[1] + (k1.scale[1] - k0.scale[1]) * alpha,
      k0.scale[2] + (k1.scale[2] - k0.scale[2]) * alpha,
    ],
  };
}

export function getKeyframeChannelValue(kf: StudioKeyframe, ch: ChannelKey): number {
  switch (ch) {
    case 'px': return kf.pos[0];
    case 'py': return kf.pos[1];
    case 'pz': return kf.pos[2];
    case 'rx': return kf.rotDeg[0];
    case 'ry': return kf.rotDeg[1];
    case 'rz': return kf.rotDeg[2];
    case 'sx': return kf.scale[0];
    case 'sy': return kf.scale[1];
    case 'sz': return kf.scale[2];
  }
}

export function setKeyframeChannelValue(kf: StudioKeyframe, ch: ChannelKey, val: number): StudioKeyframe {
  const next: StudioKeyframe = {
    ...kf,
    pos: [...kf.pos],
    rotDeg: [...kf.rotDeg],
    scale: [...kf.scale],
    cubicBezier: [...kf.cubicBezier],
  };
  switch (ch) {
    case 'px': next.pos[0] = val; break;
    case 'py': next.pos[1] = val; break;
    case 'pz': next.pos[2] = val; break;
    case 'rx': next.rotDeg[0] = val; break;
    case 'ry': next.rotDeg[1] = val; break;
    case 'rz': next.rotDeg[2] = val; break;
    case 'sx': next.scale[0] = val; break;
    case 'sy': next.scale[1] = val; break;
    case 'sz': next.scale[2] = val; break;
  }
  return next;
}

/** True if `candidate` is `node` itself or inside `node`'s subtree (guards reparent cycles). */
export function isDescendantOrSelf(node: THREE.Object3D, candidate: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = candidate;
  while (cur) {
    if (cur === node) return true;
    cur = cur.parent;
  }
  return false;
}

/** Reparent `child` under `newParent` while keeping `child` stationary in world space. */
export function reparentPreservingWorld(child: THREE.Object3D, newParent: THREE.Object3D): boolean {
  if (child === newParent || isDescendantOrSelf(child, newParent)) return false;
  child.updateMatrixWorld(true);
  newParent.updateMatrixWorld(true);
  newParent.attach(child);
  child.updateMatrixWorld(true);
  return true;
}

/**
 * Shifts a node's local pivot by `localDelta` (expressed in `node`'s local axes) without
 * moving its own mesh vertices or any of its children in world space.
 */
export function shiftPivotPreservingWorld(node: THREE.Object3D, localDelta: THREE.Vector3): void {
  if (localDelta.lengthSq() < 1e-10) return;
  node.updateMatrix();
  const deltaInParent = localDelta.clone().multiply(node.scale).applyQuaternion(node.quaternion);
  node.position.add(deltaInParent);

  const mesh = node as THREE.Mesh;
  if (mesh.isMesh && mesh.geometry && !(mesh as THREE.SkinnedMesh).isSkinnedMesh) {
    if (!mesh.userData.__studioGeoCloned) {
      mesh.geometry = mesh.geometry.clone();
      mesh.userData.__studioGeoCloned = true;
    }
    mesh.geometry.translate(-localDelta.x, -localDelta.y, -localDelta.z);
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
  }

  for (const child of node.children) {
    child.position.sub(localDelta);
  }
  node.updateMatrixWorld(true);
}

export function resolveConstraintAxis(c: StudioConstraint | undefined): THREE.Vector3 | null {
  if (!c || c.hingeAxis === 'free') return null;
  if (c.hingeAxis === 'x') return new THREE.Vector3(1, 0, 0);
  if (c.hingeAxis === 'y') return new THREE.Vector3(0, 1, 0);
  if (c.hingeAxis === 'z') return new THREE.Vector3(0, 0, 1);
  const v = new THREE.Vector3(...c.customAxis);
  if (v.lengthSq() < 1e-6) return new THREE.Vector3(0, 1, 0);
  return v.normalize();
}
