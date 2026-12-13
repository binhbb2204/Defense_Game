export type InterpMode = 'linear' | 'cubic' | 'step';

export type ChannelKey = 'px' | 'py' | 'pz' | 'rx' | 'ry' | 'rz' | 'sx' | 'sy' | 'sz';

export type Vec3 = [number, number, number];

export type CubicBezierTuple = [number, number, number, number];

export interface StudioKeyframe {
  id: string;
  frame: number;
  pos: Vec3;
  rotDeg: Vec3;
  scale: Vec3;
  interp: InterpMode;
  cubicBezier: CubicBezierTuple;
}

export type HingeAxisType = 'free' | 'x' | 'y' | 'z' | 'custom';

export interface StudioConstraint {
  hingeAxis: HingeAxisType;
  customAxis: Vec3;
  minDeg: number;
  maxDeg: number;
}

export type RigOverlayMode = 'focus' | 'rig' | 'all' | 'off';

export interface StudioNodeInfo {
  id: string;
  name: string;
  parentId: string | null;
  childIds: string[];
  kind: 'group' | 'mesh' | 'bone' | 'skinned';
  visible: boolean;
  depth: number;
  pos: Vec3;
  rotDeg: Vec3;
  scale: Vec3;
  restPos: Vec3;
  restRotDeg: Vec3;
  restScale: Vec3;
}

export interface StudioClip {
  id: string;
  name: string;
  fps: number;
  totalFrames: number;
  tracks: Record<string, StudioKeyframe[]>;
}

export interface StudioModelEntry {
  name: string;
  category: string;
  relPath: string;
  url: string;
}

export interface StudioRigFile {
  version: 1;
  modelRelPath: string;
  reparents: Array<{ child: string; parent: string }>;
  pivotShifts: Record<string, Vec3>;
  constraints: Record<string, StudioConstraint>;
  clips: StudioClip[];
}

export type StudioGizmoMode = 'translate' | 'rotate' | 'scale' | 'pivot';
export type StudioTimelineTab = 'dopesheet' | 'graph';
