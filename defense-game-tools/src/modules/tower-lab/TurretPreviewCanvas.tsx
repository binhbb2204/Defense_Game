import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinnedObject } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  M777_CONFIG,
  getM777DisplayedCycleSec,
  type M777Telemetry,
  type M777TimingMode,
  type TowerCategory,
  type TowerLevelConfig,
} from '@tactical-td/shared';
import { TurretRigController } from '@tactical-td/shared/towers/Turret';
import { GunshotVfxSystem, resolveGunPresetForCategory } from '@tactical-td/vfx';

interface TurretPreviewCanvasProps {
  towerId: string;
  towerName: string;
  towerModelPath?: string;
  category: TowerCategory;
  totalInvestedCost: number;
  levelCfg: TowerLevelConfig;
  targetOrbitSpeed: number;
  muzzleOffset: { x: number; y: number; z: number };
  onChangeOrbitSpeed: (speed: number) => void;
}

const DEFAULT_CAM = { yaw: 0.78, pitch: 0.42, dist: 12.5 };
const M777_DEFAULT_CAM = { yaw: 0.72, pitch: 0.44, dist: 16.5 };

const TOWER_GLB_LOADERS = import.meta.glob(
  ['../../../../packages/shared/towers/**/*.glb', '!**/draft*/**'],
  {
    query: '?url',
    import: 'default',
  },
) as Record<string, () => Promise<string>>;

function findTowerGlbLoader(modelPath?: string): (() => Promise<string>) | null {
  if (!modelPath) return null;
  const normalized = modelPath
    .replace(/\\/g, '/')
    .replace(/^\/?models\/towers\//, '')
    .replace(/^\/+/, '');
  if (!normalized) return null;

  const entries = Object.entries(TOWER_GLB_LOADERS);
  const bySuffix = entries.find(([key]) => key.replace(/\\/g, '/').endsWith(`/${normalized}`));
  if (bySuffix) return bySuffix[1];

  const baseName = normalized.split('/').pop();
  if (!baseName) return null;
  const byBase = entries.find(([key]) => key.replace(/\\/g, '/').endsWith(`/${baseName}`));
  return byBase ? byBase[1] : null;
}

const turretTemplateCache = new Map<string, Promise<THREE.Group>>();
function loadTowerTemplate(cacheKey: string, urlLoader: () => Promise<string>): Promise<THREE.Group> {
  let cached = turretTemplateCache.get(cacheKey);
  if (!cached) {
    const loader = new GLTFLoader();
    cached = urlLoader()
      .then((url) => loader.loadAsync(url))
      .then((gltf) => {
        gltf.scene.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) {
            o.castShadow = true;
            o.receiveShadow = true;
            if ((o as THREE.SkinnedMesh).isSkinnedMesh) {
              o.frustumCulled = false;
            }
          }
        });
        return gltf.scene;
      });
    turretTemplateCache.set(cacheKey, cached);
  }
  return cached;
}

function buildProceduralTurretRig(category: TowerCategory): {
  root: THREE.Group;
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
} {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const root = new THREE.Group();
  root.name = 'Tower_Root';

  const baseGeo = new THREE.CylinderGeometry(0.95, 1.18, 0.56, 18);
  const baseMat = new THREE.MeshStandardMaterial({ color: 0x333c4d, roughness: 0.65, metalness: 0.25 });
  const baseMesh = new THREE.Mesh(baseGeo, baseMat);
  baseMesh.name = 'Base_Static';
  baseMesh.position.y = 0.28;
  baseMesh.castShadow = true;
  baseMesh.receiveShadow = true;

  const yawGroup = new THREE.Group();
  yawGroup.name = 'Turret_Yaw';
  yawGroup.position.y = 0.58;

  const carriageGeo = new THREE.BoxGeometry(1.1, 0.5, 1.25);
  const carriageMat = new THREE.MeshStandardMaterial({ color: 0x293242, roughness: 0.5, metalness: 0.35 });
  const carriage = new THREE.Mesh(carriageGeo, carriageMat);
  carriage.position.y = 0.25;
  carriage.castShadow = true;
  carriage.receiveShadow = true;
  yawGroup.add(carriage);

  const pitchGroup = new THREE.Group();
  pitchGroup.name = 'Turret_Pitch';
  pitchGroup.position.set(0, 0.56, -0.04);

  const headGeo = new THREE.BoxGeometry(0.92, 0.58, 1.28);
  const headMat = new THREE.MeshStandardMaterial({
    color: category === 'explosive' ? 0xd97706 : 0x3b82f6,
    roughness: 0.42,
    metalness: 0.35,
  });
  const head = new THREE.Mesh(headGeo, headMat);
  head.castShadow = true;
  head.receiveShadow = true;
  pitchGroup.add(head);

  const ejectSocket = new THREE.Object3D();
  ejectSocket.name = 'Eject_Socket';
  ejectSocket.position.set(-0.48, 0.08, -0.05);
  pitchGroup.add(ejectSocket);

  const barrelGroup = new THREE.Group();
  barrelGroup.name = 'Barrel_Recoil';
  barrelGroup.position.set(0, 0.06, 0.52);

  const radius = category === 'explosive' ? 0.24 : 0.11;
  const len = category === 'sniper' ? 1.95 : 1.45;
  const tubeGeo = new THREE.CylinderGeometry(radius * 0.85, radius, len, 14);
  const tubeMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.32, metalness: 0.7 });
  const tube = new THREE.Mesh(tubeGeo, tubeMat);
  tube.rotation.x = Math.PI / 2;
  tube.position.z = len * 0.5;
  tube.castShadow = true;
  barrelGroup.add(tube);

  const muzzleSocket = new THREE.Object3D();
  muzzleSocket.name = 'Muzzle_Socket';
  muzzleSocket.position.set(0, 0, len - 1.55);
  barrelGroup.add(muzzleSocket);

  pitchGroup.add(barrelGroup);
  yawGroup.add(pitchGroup);
  root.add(baseMesh, yawGroup);

  geometries.push(baseGeo, carriageGeo, headGeo, tubeGeo);
  materials.push(baseMat, carriageMat, headMat, tubeMat);
  return { root, geometries, materials };
}

/**
 * Interactive 3D Three.js turret studio stage with real rigged GLB showcase,
 * 2nd-order recoil/shock spring kinematics, autonomous scan/track modes,
 * visible 3D bone gizmos, and autocannon firing VFX.
 */
export function TurretPreviewCanvas({
  towerId,
  towerName,
  towerModelPath,
  category,
  totalInvestedCost,
  levelCfg,
  targetOrbitSpeed,
  muzzleOffset,
  onChangeOrbitSpeed,
}: TurretPreviewCanvasProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const telemetryRef = useRef<HTMLSpanElement | null>(null);
  const [paused, setPaused] = useState(false);
  const [motionMode, setMotionMode] = useState<'track' | 'scan'>('track');
  const [showRig, setShowRig] = useState(false);
  const [selectingZone, setSelectingZone] = useState(false);
  const [hasTargetZone, setHasTargetZone] = useState(false);
  const [zoneCoordsLabel, setZoneCoordsLabel] = useState('');
  const [barrageEnabled, setBarrageEnabled] = useState(true);
  const [isM777Rig, setIsM777Rig] = useState(false);
  const [m777TimingMode, setM777TimingMode] = useState<M777TimingMode>('realistic');
  const [showCorridor, setShowCorridor] = useState(true);
  const [showArcs, setShowArcs] = useState(true);
  const [showIk, setShowIk] = useState(false);
  const [traySlider, setTraySlider] = useState<number | null>(null);
  const [coverSlider, setCoverSlider] = useState<number | null>(null);
  const [m777Hud, setM777Hud] = useState<M777Telemetry | null>(null);
  const [loadingModel, setLoadingModel] = useState(() =>
    Boolean(findTowerGlbLoader(levelCfg.modelPath ?? towerModelPath)),
  );

  const camRef = useRef({ ...DEFAULT_CAM });
  const manualShotQueueRef = useRef(0);
  const rigCtrlRef = useRef<TurretRigController | null>(null);
  const committedZoneRef = useRef<THREE.Vector3 | null>(null);
  const previewZonePosRef = useRef<THREE.Vector3 | null>(null);
  const selectingZoneRef = useRef(false);
  selectingZoneRef.current = selectingZone;
  const barrageEnabledRef = useRef(true);
  barrageEnabledRef.current = barrageEnabled;
  const m777TimingModeRef = useRef<M777TimingMode>('realistic');
  m777TimingModeRef.current = m777TimingMode;
  const showCorridorRef = useRef(true);
  showCorridorRef.current = showCorridor;
  const showArcsRef = useRef(true);
  showArcsRef.current = showArcs;
  const showIkRef = useRef(false);
  showIkRef.current = showIk;
  const traySliderRef = useRef<number | null>(null);
  traySliderRef.current = traySlider;
  const coverSliderRef = useRef<number | null>(null);
  coverSliderRef.current = coverSlider;
  const paramsRef = useRef({
    towerId,
    towerModelPath,
    levelCfg,
    category,
    targetOrbitSpeed,
    muzzleOffset,
    paused,
    motionMode,
    showRig,
  });
  paramsRef.current = {
    towerId,
    towerModelPath,
    levelCfg,
    category,
    targetOrbitSpeed,
    muzzleOffset,
    paused,
    motionMode,
    showRig,
  };

  useEffect(() => {
    rigCtrlRef.current?.setRigOverlayVisible(showRig);
  }, [showRig]);

  useEffect(() => {
    rigCtrlRef.current?.setM777TimingMode(m777TimingMode);
  }, [m777TimingMode]);

  useEffect(() => {
    rigCtrlRef.current?.setM777RecoilCorridorVisible(showCorridor);
  }, [showCorridor]);

  useEffect(() => {
    rigCtrlRef.current?.setM777ArcsGizmoVisible(showArcs);
  }, [showArcs]);

  useEffect(() => {
    rigCtrlRef.current?.setM777IkGizmoVisible(showIk);
  }, [showIk]);

  useEffect(() => {
    rigCtrlRef.current?.setM777TrayManual(traySlider);
  }, [traySlider]);

  useEffect(() => {
    rigCtrlRef.current?.setM777CoverManual(coverSlider);
  }, [coverSlider]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;
    let disposed = false;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0d1016);

    const w = Math.max(container.clientWidth, 1);
    const h = Math.max(container.clientHeight, 1);
    const camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 200);

    const applyCamera = () => {
      const { yaw, pitch, dist } = camRef.current;
      const cp = Math.cos(pitch);
      camera.position.set(
        Math.sin(yaw) * cp * dist,
        1.05 + Math.sin(pitch) * dist,
        Math.cos(yaw) * cp * dist,
      );
      camera.lookAt(0, 1.05, 0);
    };
    applyCamera();

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new RoomEnvironment();
    const envRT = pmrem.fromScene(envScene, 0.04);
    envScene.dispose();
    pmrem.dispose();
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.52;

    // 3-point armory lighting + soft shadow-receiving floor disc
    scene.add(new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.95));
    const keyLight = new THREE.DirectionalLight(0xfff3e0, 2.2);
    keyLight.position.set(8, 16, 10);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 2;
    keyLight.shadow.camera.far = 56;
    keyLight.shadow.camera.left = -16;
    keyLight.shadow.camera.right = 16;
    keyLight.shadow.camera.top = 16;
    keyLight.shadow.camera.bottom = -16;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.025;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.75);
    rimLight.position.set(-10, 8, -9);
    scene.add(rimLight);

    const floorGeo = new THREE.CircleGeometry(24, 64);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x10131a, roughness: 0.9, metalness: 0.1 });
    const floorDisc = new THREE.Mesh(floorGeo, floorMat);
    floorDisc.position.y = -0.005;
    floorDisc.receiveShadow = true;
    scene.add(floorDisc);

    const grid = new THREE.GridHelper(60, 30, 0x2a3242, 0x1a1f29);
    scene.add(grid);

    // Soft translucent range disc + perimeter ring + explosive ring
    const ringGeo = new THREE.RingGeometry(0.985, 1.0, 72);
    ringGeo.rotateX(-Math.PI / 2);
    const discGeo = new THREE.CircleGeometry(1.0, 72);
    discGeo.rotateX(-Math.PI / 2);

    const rangeMat = new THREE.MeshBasicMaterial({ color: 0x3b82f6, side: THREE.DoubleSide });
    const rangeDiscMat = new THREE.MeshBasicMaterial({
      color: 0x3b82f6,
      transparent: true,
      opacity: 0.08,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const rangeRing = new THREE.Mesh(ringGeo, rangeMat);
    rangeRing.position.y = 0.03;
    const rangeDisc = new THREE.Mesh(discGeo, rangeDiscMat);
    rangeDisc.position.y = 0.02;
    scene.add(rangeDisc, rangeRing);

    const stunMat = new THREE.MeshBasicMaterial({ color: 0xf97316, side: THREE.DoubleSide });
    const stunRing = new THREE.Mesh(ringGeo, stunMat);
    stunRing.position.y = 0.04;
    scene.add(stunRing);

    // Artillery F-Key Target Zone Markers (amber hover/drag preview + red-orange locked barrage zone)
    const zoneRingGeo = new THREE.RingGeometry(0.86, 1.0, 48);
    zoneRingGeo.rotateX(-Math.PI / 2);
    const zoneBullseyeGeo = new THREE.RingGeometry(0.22, 0.28, 32);
    zoneBullseyeGeo.rotateX(-Math.PI / 2);
    const zoneDiscGeo = new THREE.CircleGeometry(1.0, 48);
    zoneDiscGeo.rotateX(-Math.PI / 2);
    const crossHGeo = new THREE.PlaneGeometry(0.55, 0.06);
    crossHGeo.rotateX(-Math.PI / 2);
    const crossVGeo = new THREE.PlaneGeometry(0.06, 0.55);
    crossVGeo.rotateX(-Math.PI / 2);

    const previewRingMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.92, side: THREE.DoubleSide });
    const previewDiscMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.14, depthWrite: false, side: THREE.DoubleSide });
    const previewZoneGroup = new THREE.Group();
    previewZoneGroup.position.y = 0.045;
    previewZoneGroup.visible = false;
    previewZoneGroup.add(
      new THREE.Mesh(zoneRingGeo, previewRingMat),
      new THREE.Mesh(zoneDiscGeo, previewDiscMat),
      new THREE.Mesh(crossHGeo, previewRingMat),
      new THREE.Mesh(crossVGeo, previewRingMat),
    );
    scene.add(previewZoneGroup);

    const committedRingMat = new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.95, side: THREE.DoubleSide });
    const committedDiscMat = new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide });
    const committedZoneGroup = new THREE.Group();
    committedZoneGroup.position.y = 0.04;
    committedZoneGroup.visible = false;
    committedZoneGroup.add(
      new THREE.Mesh(zoneRingGeo, committedRingMat),
      new THREE.Mesh(zoneBullseyeGeo, committedRingMat),
      new THREE.Mesh(zoneDiscGeo, committedDiscMat),
    );
    scene.add(committedZoneGroup);

    const dummyGeo = new THREE.BoxGeometry(0.85, 1.75, 0.65);
    const dummyMat = new THREE.MeshStandardMaterial({ color: 0x4ade80, roughness: 0.55 });
    const dummy = new THREE.Mesh(dummyGeo, dummyMat);
    dummy.position.set(10, 0.9, 0);
    dummy.castShadow = true;
    dummy.receiveShadow = true;
    scene.add(dummy);

    const vfx = new GunshotVfxSystem(
      scene,
      resolveGunPresetForCategory(
        paramsRef.current.towerId,
        paramsRef.current.category,
        paramsRef.current.levelCfg.vfxPreset,
      ),
    );

    // Mount active tower rig (cached level-specific rigged GLB for 'turret', articulated procedural fallback otherwise)
    const towerHolder = new THREE.Group();
    scene.add(towerHolder);

    const localDisposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[] } = {
      geometries: [],
      materials: [],
    };
    let activeRig: TurretRigController | null = null;
    const activeModelKeyRef = { current: '' };
    const activePresetRef = {
      current: resolveGunPresetForCategory(
        paramsRef.current.towerId,
        paramsRef.current.category,
        paramsRef.current.levelCfg.vfxPreset,
      ),
    };

    const getModelKey = (tid: string, fallbackPath: string | undefined, lv: TowerLevelConfig) =>
      `${tid}:${lv.modelPath ?? fallbackPath ?? lv.level}`;

    const mountArchetype = (
      tid: string,
      fallbackPath: string | undefined,
      cat: TowerCategory,
      lv: TowerLevelConfig,
    ) => {
      const modelKey = getModelKey(tid, fallbackPath, lv);
      activeModelKeyRef.current = modelKey;
      while (towerHolder.children.length > 0) {
        towerHolder.remove(towerHolder.children[0]!);
      }
      activeRig?.dispose();
      activeRig = null;
      rigCtrlRef.current = null;
      for (const g of localDisposables.geometries) g.dispose();
      for (const m of localDisposables.materials) m.dispose();
      localDisposables.geometries = [];
      localDisposables.materials = [];

      const effectivePath = lv.modelPath ?? fallbackPath;
      const glbLoader = findTowerGlbLoader(effectivePath);
      if (glbLoader) {
        setLoadingModel(true);
        void loadTowerTemplate(effectivePath ?? modelKey, glbLoader)
          .then((tpl) => {
            if (disposed || activeModelKeyRef.current !== modelKey) return;
            const instance = cloneSkinnedObject(tpl) as THREE.Group;
            towerHolder.add(instance);
            const ctrl = new TurretRigController(instance);
            ctrl.setRigOverlayVisible(paramsRef.current.showRig);
            ctrl.applyMuzzleTrim(paramsRef.current.muzzleOffset);
            const m777Active = ctrl.isM777Howitzer();
            setIsM777Rig(m777Active);
            if (m777Active) {
              ctrl.setM777TimingMode(m777TimingModeRef.current);
              ctrl.setM777BarrageEnabled(barrageEnabledRef.current);
              ctrl.setM777RecoilCorridorVisible(showCorridorRef.current);
              ctrl.setM777ArcsGizmoVisible(showArcsRef.current);
              ctrl.setM777IkGizmoVisible(showIkRef.current);
              ctrl.setM777TrayManual(traySliderRef.current);
              ctrl.setM777CoverManual(coverSliderRef.current);
              camRef.current = { ...M777_DEFAULT_CAM };
              applyCamera();
              setM777Hud(ctrl.getM777Telemetry());
            } else {
              setM777Hud(null);
            }
            activeRig = ctrl;
            rigCtrlRef.current = ctrl;
            setLoadingModel(false);
          })
          .catch(() => {
            if (disposed || activeModelKeyRef.current !== modelKey) return;
            const proc = buildProceduralTurretRig(cat);
            localDisposables.geometries.push(...proc.geometries);
            localDisposables.materials.push(...proc.materials);
            towerHolder.add(proc.root);
            const ctrl = new TurretRigController(proc.root);
            ctrl.setRigOverlayVisible(paramsRef.current.showRig);
            ctrl.applyMuzzleTrim(paramsRef.current.muzzleOffset);
            setIsM777Rig(false);
            setM777Hud(null);
            activeRig = ctrl;
            rigCtrlRef.current = ctrl;
            setLoadingModel(false);
          });
        return;
      }

      setLoadingModel(false);
      setIsM777Rig(false);
      setM777Hud(null);
      const proc = buildProceduralTurretRig(cat);
      localDisposables.geometries.push(...proc.geometries);
      localDisposables.materials.push(...proc.materials);
      towerHolder.add(proc.root);
      const ctrl = new TurretRigController(proc.root);
      ctrl.setRigOverlayVisible(paramsRef.current.showRig);
      ctrl.applyMuzzleTrim(paramsRef.current.muzzleOffset);
      activeRig = ctrl;
      rigCtrlRef.current = ctrl;
    };

    mountArchetype(
      paramsRef.current.towerId,
      paramsRef.current.towerModelPath,
      paramsRef.current.category,
      paramsRef.current.levelCfg,
    );

    // Interactive orbit camera + F-Key Artillery Target Zone cursor controls
    let dragging = false;
    let zoneDragging = false;
    let lastX = 0;
    let lastY = 0;
    const raycaster = new THREE.Raycaster();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const ndc = new THREE.Vector2();
    const hitPt = new THREE.Vector3();

    const raycastGround = (clientX: number, clientY: number, out: THREE.Vector3): boolean => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      if (!raycaster.ray.intersectPlane(groundPlane, out)) return false;
      out.y = 0;
      const dist = Math.hypot(out.x, out.z);
      const maxRange = Math.max(4, paramsRef.current.levelCfg.range);
      if (dist > 1e-4) {
        const clamped = THREE.MathUtils.clamp(dist, 2.8, maxRange);
        out.x = (out.x / dist) * clamped;
        out.z = (out.z / dist) * clamped;
      } else {
        out.set(0, 0, 2.8);
      }
      return true;
    };

    const commitZoneAt = (pt: THREE.Vector3) => {
      committedZoneRef.current = pt.clone();
      previewZonePosRef.current = null;
      selectingZoneRef.current = false;
      setSelectingZone(false);
      setHasTargetZone(true);
      setZoneCoordsLabel(`${pt.x.toFixed(1)}, ${pt.z.toFixed(1)}`);
    };

    const onPointerDown = (e: MouseEvent) => {
      if (selectingZoneRef.current) {
        if (e.button === 2) {
          e.preventDefault();
          zoneDragging = false;
          selectingZoneRef.current = false;
          setSelectingZone(false);
          return;
        }
        if (e.button === 0) {
          zoneDragging = true;
          if (raycastGround(e.clientX, e.clientY, hitPt)) {
            previewZonePosRef.current = hitPt.clone();
          }
          return;
        }
      }
      if (e.button !== 0 && e.button !== 2) return;
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const onPointerMove = (e: MouseEvent) => {
      if (selectingZoneRef.current && raycastGround(e.clientX, e.clientY, hitPt)) {
        previewZonePosRef.current = hitPt.clone();
      }
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      camRef.current.yaw -= dx * 0.008;
      camRef.current.pitch = THREE.MathUtils.clamp(camRef.current.pitch + dy * 0.007, 0.14, 1.38);
      applyCamera();
    };
    const onPointerUp = (e: MouseEvent) => {
      dragging = false;
      if (zoneDragging && e.button === 0) {
        zoneDragging = false;
        if (raycastGround(e.clientX, e.clientY, hitPt)) {
          commitZoneAt(hitPt);
        }
      }
    };
    const onContextMenu = (e: MouseEvent) => {
      if (selectingZoneRef.current) e.preventDefault();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const isArt = paramsRef.current.towerId === 'artillery' || paramsRef.current.category === 'explosive';
      if (e.code === 'KeyF' && isArt) {
        e.preventDefault();
        const next = !selectingZoneRef.current;
        selectingZoneRef.current = next;
        setSelectingZone(next);
      } else if (e.code === 'Escape' && selectingZoneRef.current) {
        e.preventDefault();
        selectingZoneRef.current = false;
        setSelectingZone(false);
        zoneDragging = false;
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      camRef.current.dist = THREE.MathUtils.clamp(camRef.current.dist + e.deltaY * 0.012, 4.5, 56);
      applyCamera();
    };

    const dom = renderer.domElement;
    dom.addEventListener('mousedown', onPointerDown);
    dom.addEventListener('contextmenu', onContextMenu);
    dom.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('mousemove', onPointerMove);
    window.addEventListener('mouseup', onPointerUp);
    window.addEventListener('keydown', onKeyDown);

    let orbitAngle = 0;
    let fireCooldown = 0;
    let lastTime = performance.now();
    let lastM777HudSync = 0;
    const muzzleWorldPos = new THREE.Vector3();
    const muzzleWorldDir = new THREE.Vector3();
    const ejectPos = new THREE.Vector3();
    const ejectRight = new THREE.Vector3();
    const ejectUp = new THREE.Vector3();
    const ejectBack = new THREE.Vector3();
    const targetWorldPos = new THREE.Vector3();

    let rafId = 0;
    const animate = (now: number) => {
      const rawDt = Math.min((now - lastTime) * 0.001, 0.05);
      lastTime = now;
      const {
        towerId: curTowerId,
        towerModelPath: curTowerModelPath,
        levelCfg: lv,
        category: cat,
        targetOrbitSpeed: spd,
        muzzleOffset: mo,
        paused: isPaused,
        motionMode: mode,
      } = paramsRef.current;

      const nextPreset = resolveGunPresetForCategory(curTowerId, cat, lv.vfxPreset);
      if (nextPreset !== activePresetRef.current) {
        activePresetRef.current = nextPreset;
        vfx.setPreset(nextPreset);
      }

      const nextModelKey = getModelKey(curTowerId, curTowerModelPath, lv);
      if (nextModelKey !== activeModelKeyRef.current) {
        mountArchetype(curTowerId, curTowerModelPath, cat, lv);
      }

      const dt = isPaused ? 0 : rawDt;

      rangeRing.scale.setScalar(lv.range);
      rangeDisc.scale.setScalar(lv.range);
      const splash = lv.splashRadius ?? 0;
      stunRing.visible = splash > 0;
      if (splash > 0) stunRing.scale.setScalar(splash);

      const isArtillery = curTowerId === 'artillery' || cat === 'explosive';
      const orbitRadius = Math.min(lv.range * 0.72, 16);
      orbitAngle += (spd / Math.max(orbitRadius, 1)) * dt;
      dummy.position.set(Math.cos(orbitAngle) * orbitRadius, 0.9, Math.sin(orbitAngle) * orbitRadius);
      dummy.visible = !isArtillery && mode === 'track';

      const zoneScale = Math.max(1.2, lv.splashRadius ?? 2.2);
      if (isArtillery && selectingZoneRef.current && previewZonePosRef.current) {
        previewZoneGroup.visible = true;
        previewZoneGroup.position.set(previewZonePosRef.current.x, 0.045, previewZonePosRef.current.z);
        previewZoneGroup.scale.setScalar(zoneScale);
      } else {
        previewZoneGroup.visible = false;
      }
      if (isArtillery && committedZoneRef.current) {
        committedZoneGroup.visible = true;
        committedZoneGroup.position.set(committedZoneRef.current.x, 0.04, committedZoneRef.current.z);
        committedZoneGroup.scale.setScalar(zoneScale);
      } else {
        committedZoneGroup.visible = false;
      }

      let hasMuzzle = false;
      if (activeRig) {
        if (activeRig.isM777Howitzer()) {
          activeRig.setM777TimingMode(m777TimingModeRef.current);
          activeRig.setM777BarrageEnabled(barrageEnabledRef.current);
          activeRig.setM777RecoilCorridorVisible(showCorridorRef.current);
          activeRig.setM777ArcsGizmoVisible(showArcsRef.current);
          activeRig.setM777IkGizmoVisible(showIkRef.current);
          activeRig.updateArtilleryTargetZone(committedZoneRef.current, lv.turnSpeedRad, dt);

          const fireQueued = manualShotQueueRef.current > 0;
          if (fireQueued) {
            manualShotQueueRef.current--;
            activeRig.triggerRecoil(1.0);
          }

          vfx.setChargeGlow(0);
          activeRig.updatePhysics(dt);

          // Spawn muzzle blast + 3-5 s drifting smoke + spade dust puffs strictly on real FSM FIRE events!
          for (const shotEv of activeRig.consumeM777ShotEvents()) {
            if (committedZoneRef.current) {
              targetWorldPos.copy(committedZoneRef.current);
            }
            vfx.triggerShot({
              muzzlePos: shotEv.muzzlePos,
              muzzleDir: shotEv.muzzleDir,
              targetPos: committedZoneRef.current ? targetWorldPos : null,
              projectileSpeed: lv.projectileSpeed,
              pierceCount: lv.pierceCount,
              deferCasingEject: true,
              scaleMul: 1.55,
            });
            for (const spadePos of shotEv.spadePositions) {
              vfx.spawnSpadeDustPuff(spadePos, 1.85);
            }
          }

          for (const slotIdx of activeRig.consumePendingEjects()) {
            const ej = activeRig.getEjectWorldPoseForSlot(slotIdx, ejectPos, ejectRight, ejectUp, ejectBack);
            if (ej.ok) {
              vfx.spawnEjectedCasing({
                ejectPos,
                ejectRight,
                ejectUp,
                ejectBack,
                casingStyle: ej.casingStyle,
                casingRadius: ej.casingRadius,
                scaleMul: 1.45,
              });
            }
          }

          hasMuzzle = activeRig.getMuzzleWorldPose(muzzleWorldPos, muzzleWorldDir);
          const mt = activeRig.getM777Telemetry();
          if (mt && telemetryRef.current) {
            const clampTag = mt.traverseClamped ? ' [CLAMP]' : '';
            const safeTag = mt.corridorClear ? 'CORRIDOR CLEAR' : 'CORRIDOR BLOCKED';
            telemetryRef.current.textContent = `${mt.state} · TRAV ${mt.traverseDeg >= 0 ? '+' : ''}${mt.traverseDeg}°${clampTag} · ELEV ${mt.elevationDeg >= 0 ? '+' : ''}${mt.elevationDeg}° · RECOIL ${mt.recoilMm} mm · ${safeTag}`;
          }
          if (mt && now - lastM777HudSync >= 90) {
            lastM777HudSync = now;
            setM777Hud(mt);
          }
        } else {
          activeRig.applyMuzzleTrim(mo);
          const telemetry = isArtillery
            ? activeRig.updateArtilleryTargetZone(committedZoneRef.current, lv.turnSpeedRad, dt)
            : mode === 'track'
              ? activeRig.updateTrackTarget(dummy.position, lv.turnSpeedRad, cat, dt)
              : activeRig.updateIdleScan(dt, lv.turnSpeedRad, cat);

          const fireQueued = manualShotQueueRef.current > 0;
          if (fireQueued) {
            manualShotQueueRef.current--;
          }

          fireCooldown -= dt;
          vfx.setChargeGlow(0);
          const autoReady = isArtillery
            ? barrageEnabledRef.current && committedZoneRef.current !== null && dt > 0 && telemetry.aligned && fireCooldown <= 0
            : mode === 'track' && dt > 0 && telemetry.aligned && fireCooldown <= 0;
          const shouldFire = autoReady || fireQueued;

          activeRig.updatePhysics(dt);
          for (const slotIdx of activeRig.consumePendingEjects()) {
            const ej = activeRig.getEjectWorldPoseForSlot(slotIdx, ejectPos, ejectRight, ejectUp, ejectBack);
            if (ej.ok) {
              vfx.spawnEjectedCasing({
                ejectPos,
                ejectRight,
                ejectUp,
                ejectBack,
                casingStyle: ej.casingStyle,
                casingRadius: ej.casingRadius,
                scaleMul: cat === 'explosive' ? 1.3 : 1.0,
              });
            }
          }
          hasMuzzle = activeRig.getMuzzleWorldPose(muzzleWorldPos, muzzleWorldDir);

          if (telemetryRef.current) {
            const spinSuffix = telemetry.spinRpm !== undefined ? ` · SPIN ${telemetry.spinRpm} RPM` : '';
            const crewSuffix = telemetry.crewReady !== undefined ? (telemetry.crewReady ? ' · CREW READY' : ' · CREW MOVING') : '';
            telemetryRef.current.textContent = `YAW ${telemetry.yawDeg >= 0 ? '+' : ''}${telemetry.yawDeg} deg · ELEV ${telemetry.pitchDeg >= 0 ? '+' : ''}${telemetry.pitchDeg} deg · RECOIL ${telemetry.recoilMm} mm${spinSuffix}${crewSuffix}`;
          }

          if (shouldFire && hasMuzzle) {
            fireCooldown = Math.max(0.02, lv.fireRate);
            const recoilMul = activeRig.hasChargeGlow() ? 1.65 : cat === 'explosive' ? 1.35 : cat === 'sniper' ? 1.25 : 1.0;
            activeRig.triggerRecoil(recoilMul, lv.fireRate);
            // Re-read muzzle immediately after micro-kick so VFX aligns crisply
            activeRig.updatePhysics(0);
            activeRig.getMuzzleWorldPose(muzzleWorldPos, muzzleWorldDir);
            const deferCasing = activeRig.hasDelayedBreechEject();
            const hasEject = !deferCasing && activeRig.getEjectWorldPose(ejectPos, ejectRight, ejectUp, ejectBack);

            if (isArtillery && committedZoneRef.current) {
              targetWorldPos.copy(committedZoneRef.current);
            } else {
              targetWorldPos.copy(dummy.position);
            }
            vfx.triggerShot({
              muzzlePos: muzzleWorldPos,
              muzzleDir: muzzleWorldDir,
              targetPos: isArtillery ? (committedZoneRef.current ? targetWorldPos : null) : mode === 'track' ? targetWorldPos : null,
              projectileSpeed: lv.projectileSpeed,
              pierceCount: lv.pierceCount,
              ejectPos: hasEject ? ejectPos : undefined,
              ejectRight: hasEject ? ejectRight : undefined,
              ejectUp: hasEject ? ejectUp : undefined,
              ejectBack: hasEject ? ejectBack : undefined,
              deferCasingEject: deferCasing,
              scaleMul: cat === 'explosive' ? 1.3 : 1.0,
            });
          }
        }
      }

      applyCamera();
      vfx.update(
        dt,
        camera,
        hasMuzzle ? muzzleWorldPos : null,
        hasMuzzle ? muzzleWorldDir : null,
        isArtillery ? committedZoneRef.current : mode === 'track' ? dummy.position : null,
      );

      renderer.render(scene, camera);
      rafId = requestAnimationFrame(animate);
    };
    rafId = requestAnimationFrame(animate);

    const ro = new ResizeObserver(() => {
      const nw = Math.max(container.clientWidth, 1);
      const nh = Math.max(container.clientHeight, 1);
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh, false);
    });
    ro.observe(container);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      dom.removeEventListener('mousedown', onPointerDown);
      dom.removeEventListener('contextmenu', onContextMenu);
      dom.removeEventListener('wheel', onWheel);
      window.removeEventListener('mousemove', onPointerMove);
      window.removeEventListener('mouseup', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
      activeRig?.dispose();
      rigCtrlRef.current = null;
      vfx.dispose();
      for (const g of localDisposables.geometries) g.dispose();
      for (const m of localDisposables.materials) m.dispose();
      [floorGeo, ringGeo, discGeo, dummyGeo, zoneRingGeo, zoneBullseyeGeo, zoneDiscGeo, crossHGeo, crossVGeo].forEach((g) => g.dispose());
      [floorMat, rangeMat, rangeDiscMat, stunMat, dummyMat, previewRingMat, previewDiscMat, committedRingMat, committedDiscMat].forEach((m) => m.dispose());
      scene.environment = null;
      envRT.dispose();
      renderer.dispose();
      if (dom.parentElement === container) container.removeChild(dom);
    };
  }, []);

  const effectiveCycleSec = isM777Rig
    ? (m777Hud?.displayedCycleDurationSec ?? getM777DisplayedCycleSec('burst', m777TimingMode))
    : levelCfg.fireRate;
  const dps = levelCfg.damage / Math.max(0.01, effectiveCycleSec);
  const effPer100 = totalInvestedCost > 0 ? ((dps / totalInvestedCost) * 100).toFixed(1) : '0.0';
  const isArtilleryView = towerId === 'artillery' || category === 'explosive';

  return (
    <div className="relative min-w-0 flex-1 overflow-hidden bg-[#0d1016]">
      <div
        ref={mountRef}
        className={`h-full w-full ${selectingZone && isArtilleryView ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'}`}
      />

      {isArtilleryView && selectingZone && (
        <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded-xl border border-[#f59e0b]/60 bg-[#1c1509]/92 px-4 py-2 text-[12.5px] font-medium text-[#fde68a] shadow-lg backdrop-blur-md">
          Drag mouse over terrain &amp; click to lock Artillery Target Zone · Right-click or Esc to cancel
        </div>
      )}

      {/* Top-left Studio Telemetry Pill + Live Rig Readout */}
      <div className="pointer-events-none absolute top-3.5 left-3.5 flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-white/10 bg-[#14171f]/88 px-3.5 py-2 text-[12.5px] shadow-lg backdrop-blur-md">
          <span className="font-semibold text-white">{towerName}</span>
          <span className="mono-num rounded-md bg-[#1d2c4a] px-2 py-0.5 text-[11px] font-medium text-[#93c5fd]">
            Lv.{levelCfg.level}
            {levelCfg.pathName ? ` · ${levelCfg.pathName}` : ''}
          </span>
          <span className="mono-num text-[#e5e7eb]">{dps.toFixed(1)} DPS</span>
          <span className="text-[#404859]">·</span>
          <span className="mono-num text-[#93c5fd]">{effectiveCycleSec.toFixed(1)}s</span>
          <span className="text-[#404859]">·</span>
          <span className="mono-num text-[#949db0]">{effPer100} DPS/$100</span>
          <span className="text-[#404859]">·</span>
          <span className="mono-num text-[#93c5fd]">Range {levelCfg.range}m</span>
          {levelCfg.splashRadius ? (
            <>
              <span className="text-[#404859]">·</span>
              <span className="mono-num text-[#fdba74]">Splash {levelCfg.splashRadius}m</span>
            </>
          ) : null}
          {(levelCfg.pierceCount ?? 1) > 1 ? (
            <>
              <span className="text-[#404859]">·</span>
              <span className="mono-num text-[#fde68a]">Pierce ×{levelCfg.pierceCount}</span>
            </>
          ) : null}
        </div>

        <div className="flex items-center gap-2 self-start rounded-lg border border-white/[0.08] bg-[#14171f]/82 px-3 py-1 text-[11px] text-[#94a3b8] backdrop-blur-md">
          <span ref={telemetryRef} className="mono-num">
            YAW +0 deg · ELEV 0.0 deg · RECOIL 0 mm
          </span>
          {loadingModel && <span className="text-[#93c5fd]">Loading 3D rig...</span>}
        </div>
      </div>

      {/* Top-right M777 155mm Howitzer Debug Overlay + Mechanism Sliders */}
      {isM777Rig && m777Hud && (
        <div className="absolute top-3.5 right-3.5 flex w-[288px] flex-col gap-2">
          <div className="pointer-events-none rounded-xl border border-white/10 bg-[#11151d]/92 p-3 text-[11.5px] text-[#cbd5e1] shadow-xl backdrop-blur-md">
            <div className="mb-2 flex items-center justify-between border-b border-white/10 pb-1.5">
              <span className="font-semibold tracking-wide text-white">M777 155mm TELEMETRY</span>
              <span
                className={`mono-num rounded px-1.5 py-0.5 text-[10.5px] font-bold ${
                  m777Hud.state === 'FIRE'
                    ? 'bg-[#ef4444]/25 text-[#fca5a5]'
                    : m777Hud.state === 'REPOSITION'
                      ? 'bg-[#f59e0b]/25 text-[#fde68a]'
                      : m777Hud.state === 'CLEAR'
                        ? 'bg-[#eab308]/20 text-[#fef08a]'
                        : m777Hud.state === 'IDLE'
                          ? 'bg-white/10 text-[#94a3b8]'
                          : 'bg-[#3b82f6]/25 text-[#93c5fd]'
                }`}
              >
                {m777Hud.state}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-x-3 gap-y-1">
              <div className="text-[#8b95a7]">Timing Mode</div>
              <div className="mono-num text-right font-medium text-[#e2e8f0]">
                {m777Hud.timingMode === 'realistic' ? 'Realistic (1.0x)' : `Gameplay (${m777Hud.timeScale.toFixed(1)}x)`}
              </div>

              <div className="text-[#8b95a7]">Fire Regime</div>
              <div className="mono-num text-right font-medium text-[#93c5fd]">
                {m777Hud.regime === 'burst' ? 'BURST' : 'SUSTAINED'} · {m777Hud.displayedCycleDurationSec.toFixed(1)}s
              </div>

              <div className="text-[#8b95a7]">Trail Heading</div>
              <div className="mono-num text-right text-[#e2e8f0]">
                {m777Hud.trailHeadingDeg >= 0 ? '+' : ''}
                {m777Hud.trailHeadingDeg.toFixed(1)}°
              </div>

              <div className="text-[#8b95a7]">Upper Traverse</div>
              <div className="mono-num text-right font-medium text-[#e2e8f0]">
                {m777Hud.traverseDeg >= 0 ? '+' : ''}
                {m777Hud.traverseDeg.toFixed(1)}° / ±{m777Hud.traverseLimitDeg}°
                {m777Hud.traverseClamped ? <span className="ml-1 text-[#fbbf24]">CLAMP</span> : null}
              </div>

              <div className="text-[#8b95a7]">Elevation</div>
              <div className="mono-num text-right text-[#e2e8f0]">
                {m777Hud.elevationDeg >= 0 ? '+' : ''}
                {m777Hud.elevationDeg.toFixed(1)}°
              </div>

              <div className="text-[#8b95a7]">Tray Linkage t</div>
              <div className="mono-num text-right text-[#22d3ee]">
                {m777Hud.trayT.toFixed(2)} ({m777Hud.trayAngleDeg >= 0 ? '+' : ''}
                {m777Hud.trayAngleDeg.toFixed(0)}°)
              </div>

              <div className="text-[#8b95a7]">Breech Cover t</div>
              <div className="mono-num text-right text-[#fbbf24]">
                {m777Hud.coverT.toFixed(2)} (+{m777Hud.coverAngleDeg.toFixed(0)}° ext)
              </div>

              <div className="text-[#8b95a7]">Cover Lock</div>
              <div
                className={`mono-num text-right font-semibold ${
                  m777Hud.coverLocked ? 'text-[#4ade80]' : 'text-[#fbbf24]'
                }`}
              >
                {m777Hud.coverLocked ? 'LOCKED' : 'UNLOCKED'}
              </div>

              <div className="text-[#8b95a7]">Active Wheel</div>
              <div className="mono-num text-right font-medium text-[#e2e8f0]">
                {m777Hud.activeHandwheel === 'traverse'
                  ? 'TRAVERSE (rear)'
                  : m777Hud.activeHandwheel === 'elevation'
                    ? 'ELEVATION (front)'
                    : '—'}
                {m777Hud.traverseGated ? (
                  <span className="ml-1 rounded bg-[#f59e0b]/25 px-1 text-[10px] font-bold text-[#fbbf24]">GATED</span>
                ) : null}
              </div>

              {m777Hud.traverseGated && m777Hud.traverseGateReason && (
                <>
                  <div className="text-[#fbbf24]">Traverse Gate</div>
                  <div className="text-right text-[10.5px] font-semibold text-[#fbbf24]">
                    IGNORED ({m777Hud.traverseGateReason})
                  </div>
                </>
              )}

              <div className="text-[#8b95a7]">Barrel Recoil</div>
              <div className="mono-num text-right text-[#fdba74]">
                {m777Hud.recoilMm} / {Math.round(M777_CONFIG.recoilDistanceM * 1000)} mm
              </div>

              <div className="text-[#8b95a7]">Next Shot</div>
              <div className="mono-num text-right font-semibold text-[#fcd34d]">
                {m777Hud.timeToNextShotSec.toFixed(1)}s
              </div>

              {m777Hud.state === 'REPOSITION' && (
                <>
                  <div className="text-[#fde68a]">Relay Trails</div>
                  <div className="mono-num text-right font-semibold text-[#fde68a]">
                    {m777Hud.repositionRemainingSec.toFixed(1)}s
                  </div>
                </>
              )}

              <div className="text-[#8b95a7]">Recoil Corridor</div>
              <div
                className={`mono-num text-right font-semibold ${
                  m777Hud.corridorClear ? 'text-[#4ade80]' : 'text-[#f87171]'
                }`}
              >
                {m777Hud.corridorClear ? `CLEAR (${m777Hud.minCorridorClearanceM.toFixed(2)}m)` : 'OCCUPIED'}
              </div>

              <div className="text-[#8b95a7]">Supply Reach</div>
              <div
                className={`mono-num text-right font-semibold ${
                  m777Hud.supplyReachable ? 'text-[#4ade80]' : 'text-[#f87171]'
                }`}
              >
                {m777Hud.supplyReachable ? 'OK' : `WARN (${m777Hud.supplyWarning})`}
              </div>

              <div className="text-[#8b95a7]">Collisions</div>
              <div
                className={`mono-num text-right font-semibold ${
                  m777Hud.collisionViolations === 0 ? 'text-[#4ade80]' : 'text-[#f87171]'
                }`}
              >
                {m777Hud.collisionViolations === 0
                  ? '0 violations'
                  : `${m777Hud.collisionViolations} (${m777Hud.lastViolationDetail})`}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#11151d]/92 p-3 text-[11px] text-[#cbd5e1] shadow-xl backdrop-blur-md">
            <div className="mb-2 flex items-center justify-between text-[10.5px] font-semibold tracking-wide text-[#94a3b8]">
              <span>MECHANISM INSPECTOR</span>
              {(traySlider !== null || coverSlider !== null) && (
                <button
                  type="button"
                  onClick={() => {
                    setTraySlider(null);
                    setCoverSlider(null);
                  }}
                  className="cursor-pointer rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white hover:bg-white/20"
                >
                  Auto All
                </button>
              )}
            </div>

            <div className="mb-2 flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <span className="text-[#22d3ee]">Tray t ({(traySlider ?? m777Hud.trayT).toFixed(2)})</span>
                <button
                  type="button"
                  onClick={() => setTraySlider(null)}
                  className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] ${
                    traySlider === null ? 'bg-[#22d3ee]/20 text-[#22d3ee]' : 'bg-white/10 text-white'
                  }`}
                >
                  {traySlider === null ? 'AUTO' : 'Reset'}
                </button>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={traySlider ?? m777Hud.trayT}
                onChange={(e) => setTraySlider(Number(e.target.value))}
                className="dcc-slider w-full"
              />
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <span className="text-[#fbbf24]">Cover t ({(coverSlider ?? m777Hud.coverT).toFixed(2)})</span>
                <button
                  type="button"
                  onClick={() => setCoverSlider(null)}
                  className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] ${
                    coverSlider === null ? 'bg-[#fbbf24]/20 text-[#fbbf24]' : 'bg-white/10 text-white'
                  }`}
                >
                  {coverSlider === null ? 'AUTO' : 'Reset'}
                </button>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={coverSlider ?? m777Hud.coverT}
                onChange={(e) => setCoverSlider(Number(e.target.value))}
                className="dcc-slider w-full"
              />
            </div>
          </div>
        </div>
      )}

      {/* Bottom-center Stage Controls Pill */}
      <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 flex-wrap items-center justify-center gap-2.5 rounded-xl border border-white/10 bg-[#14171f]/90 px-3.5 py-2 text-[12px] shadow-lg backdrop-blur-md">
        <button
          type="button"
          onClick={() => setPaused((v) => !v)}
          className="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.06] px-3 font-medium text-[#eef1f6] hover:bg-white/[0.1]"
        >
          {paused ? (
            <svg className="h-3.5 w-3.5" viewBox="0 0 12 12" fill="currentColor">
              <path d="M3 2.2 9.5 6 3 9.8V2.2Z" />
            </svg>
          ) : (
            <svg className="h-3.5 w-3.5" viewBox="0 0 12 12" fill="currentColor">
              <rect x="2.75" y="2.5" width="2.2" height="7" rx="0.5" />
              <rect x="7" y="2.5" width="2.2" height="7" rx="0.5" />
            </svg>
          )}
          <span>{paused ? 'Resume' : 'Pause'}</span>
        </button>

        <button
          type="button"
          title="Trigger test recoil & firing VFX"
          onClick={() => {
            manualShotQueueRef.current += 1;
          }}
          className="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#f59e0b]/45 bg-[#f59e0b]/15 px-3 font-semibold text-[#fcd34d] hover:bg-[#f59e0b]/25"
        >
          <span className="h-2 w-2 rounded-full bg-[#fbbf24]" />
          <span>Fire</span>
        </button>

        {isArtilleryView ? (
          <>
            <button
              type="button"
              title="Press F to drag & click Artillery Target Zone on terrain"
              onClick={() => setSelectingZone((v) => !v)}
              className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 font-medium transition-colors ${
                selectingZone
                  ? 'border-[#f59e0b]/75 bg-[#f59e0b]/25 text-[#fde68a]'
                  : hasTargetZone
                    ? 'border-[#fb923c]/55 bg-[#ea580c]/20 text-[#fdba74]'
                    : 'border-white/10 bg-white/[0.06] text-[#e5e7eb] hover:bg-white/[0.1]'
              }`}
            >
              <span>{selectingZone ? '[F] Picking Zone...' : `[F] Target Zone${zoneCoordsLabel ? ` (${zoneCoordsLabel})` : ''}`}</span>
            </button>

            <button
              type="button"
              title="Toggle continuous barrage on locked Target Zone"
              onClick={() => setBarrageEnabled((v) => !v)}
              className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 font-medium transition-colors ${
                barrageEnabled
                  ? 'border-[#ef4444]/60 bg-[#dc2626]/20 text-[#fca5a5]'
                  : 'border-white/10 bg-white/[0.06] text-[#a1a8b5] hover:bg-white/[0.1]'
              }`}
            >
              <span>{barrageEnabled ? 'Barrage' : 'Hold'}</span>
            </button>

            {isM777Rig && (
              <>
                <button
                  type="button"
                  title="Switch global M777 timeScale between Realistic (1.0x: 15s burst / 30s sustained) and Gameplay (3.0x)"
                  onClick={() => setM777TimingMode((m) => (m === 'realistic' ? 'gameplay' : 'realistic'))}
                  className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 font-medium transition-colors ${
                    m777TimingMode === 'realistic'
                      ? 'border-[#22c55e]/55 bg-[#15803d]/20 text-[#86efac]'
                      : 'border-[#a855f7]/60 bg-[#7e22ce]/25 text-[#e9d5ff]'
                  }`}
                >
                  <span>
                    {m777TimingMode === 'realistic'
                      ? 'Realistic (1x)'
                      : `Gameplay (${M777_CONFIG.gameplayTimeScale.toFixed(0)}x)`}
                  </span>
                </button>

                <button
                  type="button"
                  title="Show/hide 3D Recoil Corridor safety zone behind breech"
                  onClick={() => setShowCorridor((v) => !v)}
                  className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 font-medium transition-colors ${
                    showCorridor
                      ? 'border-[#ef4444]/60 bg-[#991b1b]/25 text-[#fca5a5]'
                      : 'border-white/10 bg-white/[0.06] text-[#a1a8b5] hover:bg-white/[0.1]'
                  }`}
                >
                  <span>Corridor</span>
                </button>

                <button
                  type="button"
                  title="Show/hide circular linkage arc, cover sweep arc, and +-22.5 deg traverse sector"
                  onClick={() => setShowArcs((v) => !v)}
                  className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 font-medium transition-colors ${
                    showArcs
                      ? 'border-[#22d3ee]/60 bg-[#0891b2]/25 text-[#67e8f9]'
                      : 'border-white/10 bg-white/[0.06] text-[#a1a8b5] hover:bg-white/[0.1]'
                  }`}
                >
                  <span>Arcs</span>
                </button>

                <button
                  type="button"
                  title="Show/hide crew hand IK targets"
                  onClick={() => setShowIk((v) => !v)}
                  className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 font-medium transition-colors ${
                    showIk
                      ? 'border-[#f59e0b]/60 bg-[#b45309]/25 text-[#fde68a]'
                      : 'border-white/10 bg-white/[0.06] text-[#a1a8b5] hover:bg-white/[0.1]'
                  }`}
                >
                  <span>IK</span>
                </button>
              </>
            )}

            {hasTargetZone && (
              <button
                type="button"
                title="Clear locked Target Zone"
                onClick={() => {
                  committedZoneRef.current = null;
                  setHasTargetZone(false);
                  setZoneCoordsLabel('');
                }}
                className="flex h-8 cursor-pointer items-center rounded-lg border border-white/10 bg-white/[0.06] px-2.5 font-medium text-[#fca5a5] hover:bg-white/[0.1]"
              >
                Clear Zone
              </button>
            )}
          </>
        ) : (
          <button
            type="button"
            title="Switch between Target Tracking and Autonomous Sentry Scan"
            onClick={() => setMotionMode((m) => (m === 'track' ? 'scan' : 'track'))}
            className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 font-medium transition-colors ${
              motionMode === 'scan'
                ? 'border-[#3b82f6]/60 bg-[#2563eb]/20 text-[#93c5fd]'
                : 'border-white/10 bg-white/[0.06] text-[#e5e7eb] hover:bg-white/[0.1]'
            }`}
          >
            <span>{motionMode === 'track' ? 'Track' : 'Scan'}</span>
          </button>
        )}

        <button
          type="button"
          title="Show/hide 3D bone pivots & axes"
          onClick={() => setShowRig((v) => !v)}
          className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 font-medium transition-colors ${
            showRig
              ? 'border-[#22d3ee]/60 bg-[#0891b2]/25 text-[#67e8f9]'
              : 'border-white/10 bg-white/[0.06] text-[#a1a8b5] hover:bg-white/[0.1] hover:text-white'
          }`}
        >
          <span>Rig</span>
        </button>

        <div className="flex items-center gap-2 pl-1">
          <span className="text-[#8b95a7]">Dummy</span>
          <input
            type="range"
            min={0}
            max={12}
            step={0.4}
            value={targetOrbitSpeed}
            onChange={(e) => onChangeOrbitSpeed(Number(e.target.value))}
            className="dcc-slider w-24"
          />
          <span className="mono-num w-11 text-right font-medium text-[#d1d6e0]">
            {targetOrbitSpeed.toFixed(1)}m/s
          </span>
        </div>

        <button
          type="button"
          title="Reset camera angle"
          onClick={() => {
            camRef.current = isM777Rig ? { ...M777_DEFAULT_CAM } : { ...DEFAULT_CAM };
          }}
          className="flex h-8 cursor-pointer items-center rounded-lg border border-white/10 bg-white/[0.06] px-3 font-medium text-[#a1a8b5] hover:bg-white/[0.1] hover:text-white"
        >
          Reset View
        </button>
      </div>
    </div>
  );
}
