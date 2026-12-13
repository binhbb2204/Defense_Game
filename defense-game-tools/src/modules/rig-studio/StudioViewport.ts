import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  evaluateTrack,
  reparentPreservingWorld,
  resolveConstraintAxis,
  shiftPivotPreservingWorld,
  uid,
} from './StudioMath';
import type {
  RigOverlayMode,
  StudioClip,
  StudioConstraint,
  StudioGizmoMode,
  StudioKeyframe,
  StudioNodeInfo,
  Vec3,
} from './StudioTypes';

export interface StudioViewportCallbacks {
  onSelectNode: (nodeId: string | null) => void;
  onHoverNode?: (nodeId: string | null, nodeName: string | null) => void;
  onHierarchyChanged: (nodes: StudioNodeInfo[]) => void;
  onNodeTransformChanged: (nodeId: string, pos: Vec3, rotDeg: Vec3, scale: Vec3) => void;
  onGizmoDragStart?: (nodeId: string) => void;
  onGizmoDragEnd?: (nodeId: string) => void;
  onPivotShifted: (nodeName: string, delta: Vec3) => void;
}

export type CameraPreset = 'persp' | 'front' | 'side' | 'top' | 'reset';

const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function getLocalTransformTuple(obj: THREE.Object3D): { pos: Vec3; rotDeg: Vec3; scale: Vec3 } {
  const e = obj.rotation;
  return {
    pos: [round4(obj.position.x), round4(obj.position.y), round4(obj.position.z)],
    rotDeg: [round4(e.x * RAD2DEG), round4(e.y * RAD2DEG), round4(e.z * RAD2DEG)],
    scale: [round4(obj.scale.x), round4(obj.scale.y), round4(obj.scale.z)],
  };
}

export class StudioViewport {
  private readonly container: HTMLElement;
  private readonly cb: StudioViewportCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly orbit: OrbitControls;
  private readonly transform: TransformControls;
  private readonly pivotHelper = new THREE.Object3D();
  private readonly pivotVisualMesh: THREE.Mesh;
  private readonly overlayGroup = new THREE.Group();
  private readonly hingeGizmoGroup = new THREE.Group();
  private readonly gltfLoader: GLTFLoader;
  private readonly dracoLoader: DRACOLoader;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerDownPos = new THREE.Vector2();

  private modelRoot: THREE.Object3D | null = null;
  private nodeById = new Map<string, THREE.Object3D>();
  private idByNode = new Map<THREE.Object3D, string>();
  private restTransforms = new Map<string, { pos: Vec3; rotDeg: Vec3; scale: Vec3 }>();

  private readonly unitSphereGeo = new THREE.SphereGeometry(1, 10, 8);
  private boneSpheres: THREE.Mesh[] = [];
  private boneSphereById = new Map<string, THREE.Mesh>();
  private bonePairs: Array<{ parentId: string; childId: string; parent: THREE.Object3D; child: THREE.Object3D }> = [];
  private boneLines: THREE.LineSegments | null = null;
  private boneLineBuffer: Float32Array = new Float32Array(0);
  private selectionBox: THREE.Box3Helper | null = null;

  private sphereMatDefault: THREE.MeshBasicMaterial;
  private sphereMatHovered: THREE.MeshBasicMaterial;
  private sphereMatSelected: THREE.MeshBasicMaterial;
  private lineMat: THREE.LineBasicMaterial;

  private selectedId: string | null = null;
  private hoveredId: string | null = null;
  private gizmoMode: StudioGizmoMode = 'rotate';
  private gizmoSpace: 'local' | 'world' = 'local';
  private overlayMode: RigOverlayMode = 'focus';
  private pinScale = 0.75;
  private justFinishedGizmoDrag = false;
  private isOrbitDragging = false;
  private modelSphereRadius = 2.0;
  private modelCenter = new THREE.Vector3();
  private activeConstraint: StudioConstraint | undefined;
  private rafId = 0;
  private disposed = false;

  private camAnim: {
    start: number;
    duration: number;
    fromPos: THREE.Vector3;
    toPos: THREE.Vector3;
    fromTarget: THREE.Vector3;
    toTarget: THREE.Vector3;
  } | null = null;

  constructor(container: HTMLElement, cb: StudioViewportCallbacks) {
    this.container = container;
    this.cb = cb;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0e1015);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(40, w / h, 0.02, 200);
    this.camera.position.set(4.5, 3.2, 5.5);

    this.scene.add(new THREE.HemisphereLight(0xeef2ff, 0x334155, 0.85));
    const key = new THREE.DirectionalLight(0xfffcf5, 1.35);
    key.position.set(6, 10, 7);
    key.castShadow = true;
    key.shadow.bias = -0.0004;
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x93c5fd, 0.65);
    rim.position.set(-6, 5, -6);
    this.scene.add(rim);

    const grid = new THREE.GridHelper(16, 32, 0x2a3140, 0x191e29);
    this.scene.add(grid);

    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.addEventListener('start', () => {
      this.camAnim = null;
      this.isOrbitDragging = true;
    });
    this.orbit.addEventListener('end', () => {
      this.isOrbitDragging = false;
    });

    this.transform = new TransformControls(this.camera, this.renderer.domElement);
    this.transform.setSpace('local');
    this.transform.setMode('rotate');
    this.transform.setSize(1.0);
    this.scene.add(this.transform.getHelper());

    this.pivotHelper.name = '__StudioPivotHelper';
    this.pivotVisualMesh = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.05, 0),
      new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false, wireframe: true }),
    );
    this.pivotVisualMesh.renderOrder = 60;
    this.pivotHelper.add(this.pivotVisualMesh);
    this.pivotHelper.visible = false;
    this.scene.add(this.pivotHelper);

    this.overlayGroup.name = '__StudioRigOverlay';
    this.scene.add(this.overlayGroup);

    this.hingeGizmoGroup.name = '__StudioHingeGizmo';
    this.hingeGizmoGroup.visible = false;
    this.scene.add(this.hingeGizmoGroup);

    this.selectionBox = new THREE.Box3Helper(new THREE.Box3(), 0x38bdf8);
    const boxMat = this.selectionBox.material as THREE.LineBasicMaterial;
    boxMat.transparent = true;
    boxMat.opacity = 0.45;
    boxMat.depthTest = false;
    this.selectionBox.visible = false;
    this.selectionBox.renderOrder = 48;
    this.scene.add(this.selectionBox);

    this.sphereMatDefault = new THREE.MeshBasicMaterial({
      color: 0x60a5fa,
      transparent: true,
      opacity: 0.65,
      depthTest: false,
    });
    this.sphereMatHovered = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    this.sphereMatSelected = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 1.0,
      depthTest: false,
    });
    this.lineMat = new THREE.LineBasicMaterial({
      color: 0x60a5fa,
      transparent: true,
      opacity: 0.35,
      depthTest: false,
    });

    this.dracoLoader = new DRACOLoader();
    this.dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
    this.gltfLoader = new GLTFLoader();
    this.gltfLoader.setDRACOLoader(this.dracoLoader);

    this.transform.addEventListener('dragging-changed', (ev) => {
      const isDragging = Boolean(ev.value);
      this.orbit.enabled = !isDragging;
      if (isDragging) {
        this.camAnim = null;
        if (this.selectedId && this.gizmoMode !== 'pivot') {
          this.cb.onGizmoDragStart?.(this.selectedId);
        }
      } else {
        this.justFinishedGizmoDrag = true;
        requestAnimationFrame(() => {
          this.justFinishedGizmoDrag = false;
        });
        if (this.gizmoMode === 'pivot' && this.selectedId) {
          this.commitPivotDrag();
        } else if (this.selectedId) {
          this.cb.onGizmoDragEnd?.(this.selectedId);
        }
      }
    });

    this.transform.addEventListener('objectChange', () => {
      if (this.gizmoMode === 'pivot' || !this.selectedId) return;
      const obj = this.nodeById.get(this.selectedId);
      if (!obj) return;
      const t = getLocalTransformTuple(obj);
      this.cb.onNodeTransformChanged(this.selectedId, t.pos, t.rotDeg, t.scale);
    });

    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.addEventListener('pointerup', this.onPointerUp);
    this.renderer.domElement.addEventListener('dblclick', this.onDoubleClick);
    window.addEventListener('resize', this.onResize);

    const loop = (now: number) => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(loop);
      if (this.camAnim) {
        const rawT = (now - this.camAnim.start) / this.camAnim.duration;
        const clampedT = Math.max(0, Math.min(1, rawT));
        const ease = 1 - Math.pow(1 - clampedT, 3);
        this.camera.position.lerpVectors(this.camAnim.fromPos, this.camAnim.toPos, ease);
        this.orbit.target.lerpVectors(this.camAnim.fromTarget, this.camAnim.toTarget, ease);
        if (clampedT >= 1) this.camAnim = null;
      }
      this.orbit.update();
      this.syncOverlayTransforms();
      this.renderer.render(this.scene, this.camera);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  private readonly onResize = (): void => {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.pointerDownPos.set(e.clientX, e.clientY);
  };

  private pickNodeAtPointer(e: PointerEvent): { id: string; name: string } | null {
    if (!this.modelRoot) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);

    if (this.overlayMode !== 'off' && this.boneSpheres.length > 0) {
      const visibleSpheres = this.boneSpheres.filter((s) => s.visible);
      if (visibleSpheres.length > 0) {
        const jointHits = this.raycaster.intersectObjects(visibleSpheres, false);
        if (jointHits.length > 0) {
          const nid = jointHits[0]!.object.userData?.studioTargetId as string | undefined;
          const obj = nid ? this.nodeById.get(nid) : undefined;
          if (nid && obj) return { id: nid, name: obj.name || nid };
        }
      }
    }

    const meshHits = this.raycaster.intersectObject(this.modelRoot, true);
    for (const hit of meshHits) {
      if (!hit.object.visible) continue;
      let cur: THREE.Object3D | null = hit.object;
      while (cur && cur !== this.modelRoot && !this.idByNode.has(cur)) {
        cur = cur.parent;
      }
      if (cur && this.idByNode.has(cur)) {
        const nid = this.idByNode.get(cur)!;
        return { id: nid, name: cur.name || nid };
      }
    }
    return null;
  }

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.transform.dragging || this.isOrbitDragging || !this.modelRoot) return;
    if (this.transform.axis !== null) {
      this.renderer.domElement.style.cursor = 'grab';
      if (this.hoveredId !== null) {
        this.hoveredId = null;
        this.cb.onHoverNode?.(null, null);
      }
      return;
    }
    const picked = this.pickNodeAtPointer(e);
    const nextHoverId = picked?.id ?? null;
    this.renderer.domElement.style.cursor = nextHoverId ? 'pointer' : '';
    if (nextHoverId !== this.hoveredId) {
      this.hoveredId = nextHoverId;
      this.cb.onHoverNode?.(nextHoverId, picked?.name ?? null);
    }
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (
      e.button !== 0 ||
      this.transform.dragging ||
      this.justFinishedGizmoDrag ||
      this.transform.axis !== null
    ) {
      return;
    }
    const moveDist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
    if (moveDist > 5 || !this.modelRoot) return;

    const picked = this.pickNodeAtPointer(e);
    if (picked) {
      this.selectNode(picked.id, this.activeConstraint);
      this.cb.onSelectNode(picked.id);
    }
  };

  private readonly onDoubleClick = (e: MouseEvent): void => {
    if (this.transform.dragging || this.transform.axis !== null || !this.modelRoot) return;
    const picked = this.pickNodeAtPointer(e as unknown as PointerEvent);
    if (picked) {
      this.selectNode(picked.id, this.activeConstraint);
      this.cb.onSelectNode(picked.id);
      this.focusNode(picked.id);
    }
  };

  public async loadModel(url: string): Promise<{ nodes: StudioNodeInfo[]; clips: StudioClip[] }> {
    if (this.modelRoot) {
      this.transform.detach();
      this.scene.remove(this.modelRoot);
      this.modelRoot = null;
    }
    this.selectedId = null;
    this.hoveredId = null;
    this.restTransforms.clear();

    const gltf = await this.gltfLoader.loadAsync(url);
    const root = gltf.scene;
    root.name = root.name || 'Model_Root';

    root.traverse((o) => {
      if (typeof o.userData?.lodTier === 'number') {
        o.visible = o.userData.lodTier === 0;
      } else if (/_LOD[12](?:$|_)/i.test(o.name)) {
        o.visible = false;
      }
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.receiveShadow = true;
      }
    });

    this.modelRoot = root;
    this.scene.add(root);
    root.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    this.modelCenter.copy(center);
    this.modelSphereRadius = Math.max(0.35, size.length() * 0.5);

    this.camAnim = null;
    this.orbit.target.copy(center);
    this.camera.position.set(
      center.x - this.modelSphereRadius * 1.15,
      center.y + this.modelSphereRadius * 0.72,
      center.z - this.modelSphereRadius * 1.35,
    );
    this.camera.near = Math.max(0.005, this.modelSphereRadius * 0.004);
    this.camera.far = Math.max(80, this.modelSphereRadius * 28);
    this.camera.updateProjectionMatrix();
    this.orbit.update();

    const nodes = this.rebuildHierarchy(true);
    const clips = this.extractEmbeddedClips(gltf.animations ?? []);
    return { nodes, clips };
  }

  private rebuildHierarchy(captureRest = false): StudioNodeInfo[] {
    this.nodeById.clear();
    this.idByNode.clear();
    const out: StudioNodeInfo[] = [];
    if (!this.modelRoot) return out;

    const usedNames = new Map<string, number>();
    const visit = (obj: THREE.Object3D, parentId: string | null, depth: number): string => {
      const baseName = obj.name || `Node_${out.length}`;
      const count = usedNames.get(baseName) ?? 0;
      usedNames.set(baseName, count + 1);
      const id = count === 0 ? baseName : `${baseName}#${count}`;
      this.nodeById.set(id, obj);
      this.idByNode.set(obj, id);

      const kind: StudioNodeInfo['kind'] = (obj as THREE.SkinnedMesh).isSkinnedMesh
        ? 'skinned'
        : (obj as THREE.Bone).isBone
          ? 'bone'
          : (obj as THREE.Mesh).isMesh
            ? 'mesh'
            : 'group';

      const t = getLocalTransformTuple(obj);
      if (captureRest || !this.restTransforms.has(id)) {
        this.restTransforms.set(id, {
          pos: [...t.pos],
          rotDeg: [...t.rotDeg],
          scale: [...t.scale],
        });
      }
      const rest = this.restTransforms.get(id)!;

      const info: StudioNodeInfo = {
        id,
        name: baseName,
        parentId,
        childIds: [],
        kind,
        visible: obj.visible,
        depth,
        pos: t.pos,
        rotDeg: t.rotDeg,
        scale: t.scale,
        restPos: [...rest.pos],
        restRotDeg: [...rest.rotDeg],
        restScale: [...rest.scale],
      };
      out.push(info);
      for (const ch of obj.children) {
        if (ch.name.startsWith('__Studio')) continue;
        if (typeof ch.userData?.lodTier === 'number' && ch.userData.lodTier > 0) continue;
        const cid = visit(ch, id, depth + 1);
        info.childIds.push(cid);
      }
      return id;
    };

    visit(this.modelRoot, null, 0);
    this.rebuildBoneOverlay();
    this.cb.onHierarchyChanged(out);
    return out;
  }

  private extractEmbeddedClips(clips: THREE.AnimationClip[]): StudioClip[] {
    const fps = 30;
    const out: StudioClip[] = [];

    for (const clip of clips) {
      const byNode = new Map<
        string,
        {
          times: Set<number>;
          pos?: THREE.VectorKeyframeTrack;
          quat?: THREE.QuaternionKeyframeTrack;
          scl?: THREE.VectorKeyframeTrack;
        }
      >();

      for (const track of clip.tracks) {
        const dotIdx = track.name.lastIndexOf('.');
        if (dotIdx <= 0) continue;
        const nodeName = track.name.slice(0, dotIdx);
        const prop = track.name.slice(dotIdx + 1);
        let entry = byNode.get(nodeName);
        if (!entry) {
          entry = { times: new Set<number>() };
          byNode.set(nodeName, entry);
        }
        for (let i = 0; i < track.times.length; i++) {
          entry.times.add(Math.round(track.times[i]! * fps));
        }
        if (prop === 'position') entry.pos = track as THREE.VectorKeyframeTrack;
        else if (prop === 'quaternion') entry.quat = track as THREE.QuaternionKeyframeTrack;
        else if (prop === 'scale') entry.scl = track as THREE.VectorKeyframeTrack;
      }

      const tracksRecord: Record<string, StudioKeyframe[]> = {};
      let maxFrame = Math.max(60, Math.round(clip.duration * fps));
      const tmpQ = new THREE.Quaternion();
      const tmpE = new THREE.Euler();

      for (const [nodeName, entry] of byNode.entries()) {
        const obj = this.modelRoot?.getObjectByName(nodeName);
        const basePos: Vec3 = obj ? [obj.position.x, obj.position.y, obj.position.z] : [0, 0, 0];
        const baseRotDeg: Vec3 = obj
          ? [obj.rotation.x * RAD2DEG, obj.rotation.y * RAD2DEG, obj.rotation.z * RAD2DEG]
          : [0, 0, 0];
        const baseScale: Vec3 = obj ? [obj.scale.x, obj.scale.y, obj.scale.z] : [1, 1, 1];

        let frames = [...entry.times].sort((a, b) => a - b);
        if (frames.length > 24) {
          const step = Math.ceil(frames.length / 18);
          frames = frames.filter((_, idx) => idx === 0 || idx === frames.length - 1 || idx % step === 0);
        }

        const posInt = entry.pos?.createInterpolant();
        const quatInt = entry.quat?.createInterpolant();
        const sclInt = entry.scl?.createInterpolant();

        tracksRecord[nodeName] = frames.map((fr) => {
          maxFrame = Math.max(maxFrame, fr);
          const tSec = fr / fps;
          let pos = basePos;
          let rotDeg = baseRotDeg;
          let scale = baseScale;

          if (posInt) {
            const v = posInt.evaluate(tSec);
            pos = [round4(v[0]!), round4(v[1]!), round4(v[2]!)];
          }
          if (quatInt) {
            const qv = quatInt.evaluate(tSec);
            tmpQ.set(qv[0]!, qv[1]!, qv[2]!, qv[3]!).normalize();
            tmpE.setFromQuaternion(tmpQ, 'XYZ');
            rotDeg = [round4(tmpE.x * RAD2DEG), round4(tmpE.y * RAD2DEG), round4(tmpE.z * RAD2DEG)];
          }
          if (sclInt) {
            const sv = sclInt.evaluate(tSec);
            scale = [round4(sv[0]!), round4(sv[1]!), round4(sv[2]!)];
          }
          return {
            id: uid('kf'),
            frame: fr,
            pos,
            rotDeg,
            scale,
            interp: 'linear',
            cubicBezier: [0.42, 0.0, 0.58, 1.0],
          };
        });
      }

      out.push({
        id: uid('clip'),
        name: clip.name || `Clip_${out.length + 1}`,
        fps,
        totalFrames: Math.max(120, Math.ceil(maxFrame / 30) * 30),
        tracks: tracksRecord,
      });
    }

    if (out.length === 0) {
      out.push({
        id: uid('clip'),
        name: 'Custom_Rig_Anim',
        fps: 30,
        totalFrames: 180,
        tracks: {},
      });
    }
    return out;
  }

  private clearOverlay(): void {
    this.boneSpheres = [];
    this.boneSphereById.clear();
    this.bonePairs = [];
    if (this.boneLines) {
      this.boneLines.geometry.dispose();
      this.boneLines = null;
    }
    this.boneLineBuffer = new Float32Array(0);
    this.overlayGroup.clear();
  }

  private rebuildBoneOverlay(): void {
    this.clearOverlay();
    if (!this.modelRoot) return;

    this.nodeById.forEach((obj, id) => {
      if (!obj.visible && obj !== this.modelRoot) return;
      const sph = new THREE.Mesh(
        this.unitSphereGeo,
        id === this.selectedId ? this.sphereMatSelected : this.sphereMatDefault,
      );
      sph.renderOrder = 52;
      sph.userData.studioTargetId = id;
      this.overlayGroup.add(sph);
      this.boneSpheres.push(sph);
      this.boneSphereById.set(id, sph);

      if (obj.parent && this.idByNode.has(obj.parent)) {
        const parentId = this.idByNode.get(obj.parent)!;
        this.bonePairs.push({ parentId, childId: id, parent: obj.parent, child: obj });
      }
    });

    this.boneLineBuffer = new Float32Array(Math.max(1, this.bonePairs.length) * 6);
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(this.boneLineBuffer, 3));
    lineGeo.setDrawRange(0, 0);
    this.boneLines = new THREE.LineSegments(lineGeo, this.lineMat);
    this.boneLines.frustumCulled = false;
    this.boneLines.renderOrder = 50;
    this.overlayGroup.add(this.boneLines);

    this.syncOverlayTransforms();
  }

  private computeVisibleOverlayIds(): Set<string> | null {
    if (this.overlayMode === 'all') return null; // null = allow all spheres
    const visibleIds = new Set<string>();
    const selObj = this.selectedId ? this.nodeById.get(this.selectedId) : null;

    if (this.overlayMode === 'focus') {
      if (this.selectedId && selObj) {
        visibleIds.add(this.selectedId);
        if (selObj.parent && this.idByNode.has(selObj.parent)) {
          visibleIds.add(this.idByNode.get(selObj.parent)!);
        }
        for (const ch of selObj.children) {
          if (ch.name.startsWith('__Studio')) continue;
          const cid = this.idByNode.get(ch);
          if (cid) visibleIds.add(cid);
        }
        // If focused inside a soldier skeleton, reveal chain up to Soldier_Rig root
        if (/mixamorig|Soldier_Rig/i.test(selObj.name)) {
          let cur: THREE.Object3D | null = selObj.parent;
          while (cur && this.idByNode.has(cur)) {
            const pid = this.idByNode.get(cur)!;
            visibleIds.add(pid);
            if (/^Soldier_Rig/i.test(cur.name)) break;
            cur = cur.parent;
          }
        }
      } else {
        this.nodeById.forEach((obj, id) => {
          if (obj === this.modelRoot || obj.parent === this.modelRoot) visibleIds.add(id);
        });
      }
      return visibleIds;
    }

    // 'rig' mode: mechanical nodes + focus neighborhood if user selected inside Mixamo rig
    this.nodeById.forEach((obj, id) => {
      if (!/mixamorig/i.test(obj.name)) visibleIds.add(id);
    });
    if (this.selectedId && selObj) {
      visibleIds.add(this.selectedId);
      if (selObj.parent && this.idByNode.has(selObj.parent)) {
        visibleIds.add(this.idByNode.get(selObj.parent)!);
      }
      for (const ch of selObj.children) {
        const cid = this.idByNode.get(ch);
        if (cid) visibleIds.add(cid);
      }
    }
    return visibleIds;
  }

  private syncOverlayTransforms(): void {
    const pA = new THREE.Vector3();
    const pB = new THREE.Vector3();
    const sel = this.selectedId ? this.nodeById.get(this.selectedId) : null;

    // Selection bounding box highlight
    if (this.selectionBox) {
      if (sel && sel !== this.modelRoot) {
        const box = new THREE.Box3().setFromObject(sel);
        if (!box.isEmpty()) {
          this.selectionBox.box.copy(box);
          this.selectionBox.visible = true;
        } else {
          this.selectionBox.visible = false;
        }
      } else {
        this.selectionBox.visible = false;
      }
    }

    if (this.overlayMode === 'off' || !this.modelRoot) {
      this.overlayGroup.visible = false;
    } else {
      this.overlayGroup.visible = true;
      const allowSet = this.computeVisibleOverlayIds();

      for (const sph of this.boneSpheres) {
        const nid = sph.userData.studioTargetId as string;
        const target = this.nodeById.get(nid);
        if (!target) {
          sph.visible = false;
          continue;
        }
        const shouldShow = allowSet === null || allowSet.has(nid);
        sph.visible = shouldShow;
        if (!shouldShow) continue;

        target.getWorldPosition(pA);
        sph.position.copy(pA);

        const dist = this.camera.position.distanceTo(pA);
        let radius = Math.min(0.032, Math.max(0.006, dist * 0.0042 * this.pinScale));
        if (nid === this.selectedId) {
          radius *= 1.35;
          sph.material = this.sphereMatSelected;
        } else if (nid === this.hoveredId) {
          radius *= 1.25;
          sph.material = this.sphereMatHovered;
        } else {
          sph.material = this.sphereMatDefault;
        }
        sph.scale.setScalar(radius);
      }

      if (this.boneLines) {
        let vertIdx = 0;
        for (const pair of this.bonePairs) {
          const sParent = this.boneSphereById.get(pair.parentId);
          const sChild = this.boneSphereById.get(pair.childId);
          if (!sParent?.visible || !sChild?.visible) continue;
          pair.parent.getWorldPosition(pA);
          pair.child.getWorldPosition(pB);
          if (pA.distanceToSquared(pB) < 0.0002) continue;

          const base = vertIdx * 3;
          this.boneLineBuffer[base] = pA.x;
          this.boneLineBuffer[base + 1] = pA.y;
          this.boneLineBuffer[base + 2] = pA.z;
          this.boneLineBuffer[base + 3] = pB.x;
          this.boneLineBuffer[base + 4] = pB.y;
          this.boneLineBuffer[base + 5] = pB.z;
          vertIdx += 2;
        }
        const posAttr = this.boneLines.geometry.getAttribute('position') as THREE.BufferAttribute;
        posAttr.needsUpdate = true;
        this.boneLines.geometry.setDrawRange(0, vertIdx);
      }
    }

    // Hinge axis indicator on selected node
    const axisLocal = resolveConstraintAxis(this.activeConstraint);
    if (sel && axisLocal) {
      this.hingeGizmoGroup.visible = true;
      sel.getWorldPosition(pA);
      sel.getWorldQuaternion(this.hingeGizmoGroup.quaternion);
      this.hingeGizmoGroup.position.copy(pA);
      this.hingeGizmoGroup.userData.lastAxis ??= '';
      const key = `${axisLocal.x.toFixed(3)},${axisLocal.y.toFixed(3)},${axisLocal.z.toFixed(3)}`;
      if (this.hingeGizmoGroup.userData.lastAxis !== key) {
        this.hingeGizmoGroup.userData.lastAxis = key;
        this.hingeGizmoGroup.clear();
        const arrowLen = Math.max(0.25, this.modelSphereRadius * 0.22);
        const arrow = new THREE.ArrowHelper(axisLocal, new THREE.Vector3(0, 0, 0), arrowLen, 0xfbbf24, arrowLen * 0.22, arrowLen * 0.1);
        const ringGeo = new THREE.TorusGeometry(arrowLen * 0.45, arrowLen * 0.018, 8, 32);
        const ringMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.75, depthTest: false });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), axisLocal);
        this.hingeGizmoGroup.add(arrow, ring);
      }
    } else {
      this.hingeGizmoGroup.visible = false;
    }
  }

  public selectNode(id: string | null, constraint?: StudioConstraint): void {
    this.selectedId = id;
    if (constraint !== undefined) this.activeConstraint = constraint;
    if (!id) {
      this.transform.detach();
      this.pivotHelper.visible = false;
      this.syncOverlayTransforms();
      return;
    }
    const obj = this.nodeById.get(id);
    if (!obj) return;

    if (this.gizmoMode === 'pivot') {
      obj.updateMatrixWorld(true);
      obj.getWorldPosition(this.pivotHelper.position);
      obj.getWorldQuaternion(this.pivotHelper.quaternion);
      this.pivotHelper.visible = true;
      this.transform.setMode('translate');
      this.transform.setSpace('local');
      this.transform.attach(this.pivotHelper);
    } else {
      this.pivotHelper.visible = false;
      this.transform.setMode(this.gizmoMode);
      this.transform.setSpace(this.gizmoSpace);
      this.transform.attach(obj);
    }
    this.syncOverlayTransforms();
  }

  public focusNode(id: string): void {
    const obj = this.nodeById.get(id);
    if (!obj) return;
    obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj);
    const target = new THREE.Vector3();
    let radius = 0.35;
    if (!box.isEmpty()) {
      box.getCenter(target);
      const sz = box.getSize(new THREE.Vector3());
      radius = Math.max(0.22, sz.length() * 0.5);
    } else {
      obj.getWorldPosition(target);
    }

    const viewDir = this.camera.position.clone().sub(this.orbit.target);
    if (viewDir.lengthSq() < 1e-6) viewDir.set(-1.15, 0.72, -1.35);
    viewDir.normalize();
    const dist = THREE.MathUtils.clamp(radius * 2.6, 0.7, 12);
    const toPos = target.clone().addScaledVector(viewDir, dist);

    this.camAnim = {
      start: performance.now(),
      duration: 240,
      fromPos: this.camera.position.clone(),
      toPos,
      fromTarget: this.orbit.target.clone(),
      toTarget: target,
    };
  }

  public setCameraPreset(preset: CameraPreset): void {
    if (!this.modelRoot) return;
    const targetObj = preset !== 'reset' && this.selectedId ? this.nodeById.get(this.selectedId) : null;
    const focusObj = targetObj ?? this.modelRoot;
    focusObj.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(focusObj);
    const target = new THREE.Vector3();
    let radius = this.modelSphereRadius;
    if (!box.isEmpty()) {
      box.getCenter(target);
      radius = Math.max(0.28, box.getSize(new THREE.Vector3()).length() * 0.5);
    } else {
      focusObj.getWorldPosition(target);
      radius = 0.45;
    }

    let dir: THREE.Vector3;
    switch (preset) {
      case 'front':
        dir = new THREE.Vector3(0, 0.15, 1).normalize();
        break;
      case 'side':
        dir = new THREE.Vector3(1, 0.15, 0).normalize();
        break;
      case 'top':
        dir = new THREE.Vector3(0, 1, 0.06).normalize();
        break;
      case 'persp':
      case 'reset':
      default:
        dir = new THREE.Vector3(-1.15, 0.72, -1.35).normalize();
        if (preset === 'reset') {
          target.copy(this.modelCenter);
          radius = this.modelSphereRadius;
        }
        break;
    }

    const dist = Math.max(0.85, radius * 2.15);
    this.camAnim = {
      start: performance.now(),
      duration: 260,
      fromPos: this.camera.position.clone(),
      toPos: target.clone().addScaledVector(dir, dist),
      fromTarget: this.orbit.target.clone(),
      toTarget: target,
    };
  }

  public setConstraintPreview(constraint: StudioConstraint | undefined): void {
    this.activeConstraint = constraint;
    this.syncOverlayTransforms();
  }

  public setGizmoMode(mode: StudioGizmoMode): void {
    this.gizmoMode = mode;
    if (this.selectedId) {
      this.selectNode(this.selectedId, this.activeConstraint);
    }
  }

  public setGizmoSpace(space: 'local' | 'world'): void {
    this.gizmoSpace = space;
    if (this.gizmoMode !== 'pivot') {
      this.transform.setSpace(space);
    }
  }

  public setSnapEnabled(enabled: boolean): void {
    this.transform.setTranslationSnap(enabled ? 0.05 : null);
    this.transform.setRotationSnap(enabled ? 15 * DEG2RAD : null);
    this.transform.setScaleSnap(enabled ? 0.1 : null);
  }

  public setOverlayMode(mode: RigOverlayMode): void {
    this.overlayMode = mode;
    this.syncOverlayTransforms();
  }

  public setPinScale(scale: number): void {
    this.pinScale = THREE.MathUtils.clamp(scale, 0.35, 1.8);
    this.syncOverlayTransforms();
  }

  private commitPivotDrag(): void {
    if (!this.selectedId) return;
    const obj = this.nodeById.get(this.selectedId);
    if (!obj) return;
    obj.updateMatrixWorld(true);
    const localDelta = this.pivotHelper.position.clone();
    obj.worldToLocal(localDelta);
    if (localDelta.lengthSq() < 1e-8) return;

    shiftPivotPreservingWorld(obj, localDelta);
    obj.getWorldPosition(this.pivotHelper.position);
    obj.getWorldQuaternion(this.pivotHelper.quaternion);
    this.rebuildHierarchy(false);
    this.cb.onPivotShifted(obj.name, [round4(localDelta.x), round4(localDelta.y), round4(localDelta.z)]);
    const t = getLocalTransformTuple(obj);
    this.cb.onNodeTransformChanged(this.selectedId, t.pos, t.rotDeg, t.scale);
  }

  public shiftSelectedPivotToMeshBounds(mode: 'center' | 'bottom'): void {
    if (!this.selectedId) return;
    const obj = this.nodeById.get(this.selectedId);
    if (!obj) return;
    obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return;
    const targetWorld = box.getCenter(new THREE.Vector3());
    if (mode === 'bottom') targetWorld.y = box.min.y;
    const localDelta = obj.worldToLocal(targetWorld.clone());
    shiftPivotPreservingWorld(obj, localDelta);
    if (this.gizmoMode === 'pivot') {
      obj.getWorldPosition(this.pivotHelper.position);
    }
    this.rebuildHierarchy(false);
    this.cb.onPivotShifted(obj.name, [round4(localDelta.x), round4(localDelta.y), round4(localDelta.z)]);
    const t = getLocalTransformTuple(obj);
    this.cb.onNodeTransformChanged(this.selectedId, t.pos, t.rotDeg, t.scale);
  }

  public reparentNode(childId: string, newParentId: string): boolean {
    const child = this.nodeById.get(childId);
    const newParent = this.nodeById.get(newParentId);
    if (!child || !newParent) return false;
    const ok = reparentPreservingWorld(child, newParent);
    if (!ok) return false;
    this.rebuildHierarchy(false);
    const mappedId = this.idByNode.get(child) ?? childId;
    this.selectNode(mappedId, this.activeConstraint);
    this.cb.onSelectNode(mappedId);
    const t = getLocalTransformTuple(child);
    this.cb.onNodeTransformChanged(mappedId, t.pos, t.rotDeg, t.scale);
    return true;
  }

  public setNodeTransform(id: string, pos: Vec3, rotDeg: Vec3, scale: Vec3): void {
    const obj = this.nodeById.get(id);
    if (!obj) return;
    obj.position.set(pos[0], pos[1], pos[2]);
    obj.rotation.set(rotDeg[0] * DEG2RAD, rotDeg[1] * DEG2RAD, rotDeg[2] * DEG2RAD, 'XYZ');
    obj.scale.set(
      Math.max(0.001, scale[0]),
      Math.max(0.001, scale[1]),
      Math.max(0.001, scale[2]),
    );
    obj.updateMatrixWorld(true);
    if (this.gizmoMode === 'pivot' && id === this.selectedId) {
      obj.getWorldPosition(this.pivotHelper.position);
      obj.getWorldQuaternion(this.pivotHelper.quaternion);
    }
    this.syncOverlayTransforms();
  }

  public resetNodeTransform(id: string): { pos: Vec3; rotDeg: Vec3; scale: Vec3 } | null {
    const rest = this.restTransforms.get(id);
    if (!rest) return null;
    this.setNodeTransform(id, rest.pos, rest.rotDeg, rest.scale);
    this.cb.onNodeTransformChanged(id, [...rest.pos], [...rest.rotDeg], [...rest.scale]);
    return { pos: [...rest.pos], rotDeg: [...rest.rotDeg], scale: [...rest.scale] };
  }

  public resetAllTransforms(): void {
    this.restTransforms.forEach((rest, id) => {
      this.setNodeTransform(id, rest.pos, rest.rotDeg, rest.scale);
    });
    this.rebuildHierarchy(false);
    if (this.selectedId) {
      const t = this.getNodeCurrentTransform(this.selectedId);
      if (t) this.cb.onNodeTransformChanged(this.selectedId, t.pos, t.rotDeg, t.scale);
    }
  }

  public rotateNodeAlongHinge(id: string, angleDeg: number, constraint: StudioConstraint): Vec3 | null {
    const obj = this.nodeById.get(id);
    const axis = resolveConstraintAxis(constraint);
    if (!obj || !axis) return null;
    const clamped = THREE.MathUtils.clamp(angleDeg, constraint.minDeg, constraint.maxDeg);
    const q = new THREE.Quaternion().setFromAxisAngle(axis, clamped * DEG2RAD);
    obj.quaternion.copy(q);
    obj.rotation.setFromQuaternion(q, 'XYZ');
    obj.updateMatrixWorld(true);
    this.syncOverlayTransforms();
    const t = getLocalTransformTuple(obj);
    this.cb.onNodeTransformChanged(id, t.pos, t.rotDeg, t.scale);
    return t.rotDeg;
  }

  public setNodeVisibility(id: string, visible: boolean): void {
    const obj = this.nodeById.get(id);
    if (!obj) return;
    obj.visible = visible;
    this.rebuildHierarchy(false);
  }

  public getNodeCurrentTransform(id: string): { pos: Vec3; rotDeg: Vec3; scale: Vec3 } | null {
    const obj = this.nodeById.get(id);
    return obj ? getLocalTransformTuple(obj) : null;
  }

  public applyPoseAtFrame(clip: StudioClip, frame: number): void {
    if (!this.modelRoot) return;
    for (const [trackName, kfs] of Object.entries(clip.tracks)) {
      const target = this.nodeById.get(trackName) ?? this.modelRoot.getObjectByName(trackName);
      if (!target) continue;
      const pose = evaluateTrack(kfs, frame);
      if (!pose) continue;
      target.position.set(pose.pos[0], pose.pos[1], pose.pos[2]);
      target.rotation.set(pose.rotDeg[0] * DEG2RAD, pose.rotDeg[1] * DEG2RAD, pose.rotDeg[2] * DEG2RAD, 'XYZ');
      target.scale.set(pose.scale[0], pose.scale[1], pose.scale[2]);
    }
    this.modelRoot.updateMatrixWorld(true);
    if (this.selectedId) {
      const t = this.getNodeCurrentTransform(this.selectedId);
      if (t) this.cb.onNodeTransformChanged(this.selectedId, t.pos, t.rotDeg, t.scale);
    }
    this.syncOverlayTransforms();
  }

  public async exportGlbBuffer(clips: StudioClip[]): Promise<ArrayBuffer> {
    if (!this.modelRoot) throw new Error('No model loaded');
    const animations: THREE.AnimationClip[] = [];
    const eul = new THREE.Euler();
    const q = new THREE.Quaternion();

    for (const clip of clips) {
      const tracks: THREE.KeyframeTrack[] = [];
      const fps = Math.max(1, clip.fps);

      for (const [nodeName, rawKfs] of Object.entries(clip.tracks)) {
        if (!rawKfs || rawKfs.length === 0) continue;
        const sorted = [...rawKfs].sort((a, b) => a.frame - b.frame);
        const startFrame = sorted[0]!.frame;
        const endFrame = Math.max(startFrame + 1, sorted[sorted.length - 1]!.frame);
        const hasCubic = sorted.some((k) => k.interp === 'cubic');

        const sampleFrames: number[] = [];
        if (hasCubic) {
          for (let f = startFrame; f <= endFrame; f += 2) sampleFrames.push(f);
          if (sampleFrames[sampleFrames.length - 1] !== endFrame) sampleFrames.push(endFrame);
        } else {
          for (const k of sorted) sampleFrames.push(k.frame);
        }

        const times: number[] = [];
        const pVals: number[] = [];
        const qVals: number[] = [];
        const sVals: number[] = [];

        for (const f of sampleFrames) {
          const ev = evaluateTrack(sorted, f);
          if (!ev) continue;
          times.push(f / fps);
          pVals.push(ev.pos[0], ev.pos[1], ev.pos[2]);
          eul.set(ev.rotDeg[0] * DEG2RAD, ev.rotDeg[1] * DEG2RAD, ev.rotDeg[2] * DEG2RAD, 'XYZ');
          q.setFromEuler(eul);
          qVals.push(q.x, q.y, q.z, q.w);
          sVals.push(ev.scale[0], ev.scale[1], ev.scale[2]);
        }

        const interpMode = !hasCubic && sorted.every((k) => k.interp === 'step')
          ? THREE.InterpolateDiscrete
          : THREE.InterpolateLinear;

        tracks.push(new THREE.VectorKeyframeTrack(`${nodeName}.position`, times, pVals, interpMode));
        tracks.push(new THREE.QuaternionKeyframeTrack(`${nodeName}.quaternion`, times, qVals, interpMode));
        tracks.push(new THREE.VectorKeyframeTrack(`${nodeName}.scale`, times, sVals, interpMode));
      }
      animations.push(new THREE.AnimationClip(clip.name, clip.totalFrames / fps, tracks));
    }

    const exporter = new GLTFExporter();
    const res = await exporter.parseAsync(this.modelRoot, {
      binary: true,
      onlyVisible: false,
      animations,
    });
    if (!(res instanceof ArrayBuffer)) {
      throw new Error('GLTFExporter did not return binary ArrayBuffer');
    }
    return res;
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.removeEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.removeEventListener('pointerup', this.onPointerUp);
    this.renderer.domElement.removeEventListener('dblclick', this.onDoubleClick);
    this.transform.dispose();
    this.orbit.dispose();
    this.unitSphereGeo.dispose();
    this.clearOverlay();
    this.dracoLoader.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
