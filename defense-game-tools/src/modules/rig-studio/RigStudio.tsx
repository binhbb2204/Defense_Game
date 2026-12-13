import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HierarchyOutliner } from './components/HierarchyOutliner';
import { JointInspector } from './components/JointInspector';
import { TimelineDock } from './components/TimelineDock';
import { DEFAULT_CONSTRAINT, sortKeyframes, uid } from './StudioMath';
import type {
  RigOverlayMode,
  StudioClip,
  StudioConstraint,
  StudioGizmoMode,
  StudioKeyframe,
  StudioModelEntry,
  StudioNodeInfo,
  StudioRigFile,
  StudioTimelineTab,
  Vec3,
} from './StudioTypes';
import { StudioViewport, type CameraPreset } from './StudioViewport';

export interface RigStudioProps {
  onNotify?: (type: 'ok' | 'err', text: string) => void;
  initialTab?: StudioTimelineTab;
}

interface TransformSnapshot {
  pos: Vec3;
  rotDeg: Vec3;
  scale: Vec3;
}

interface TransformUndoEntry {
  nodeId: string;
  prev: TransformSnapshot;
  next: TransformSnapshot;
}

const FALLBACK_MODELS: StudioModelEntry[] = [
  {
    name: 'Artillery_level_1.glb',
    category: 'towers',
    relPath: 'packages/shared/towers/Artillery/Artillery_level_1.glb',
    url: '/@fs/D:/GAME_PROJ/Defense_game/packages/shared/towers/Artillery/Artillery_level_1.glb',
  },
];

function cloneSnap(s: TransformSnapshot): TransformSnapshot {
  return { pos: [...s.pos], rotDeg: [...s.rotDeg], scale: [...s.scale] };
}

function sameVec3(a: Vec3, b: Vec3): boolean {
  return Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4 && Math.abs(a[2] - b[2]) < 1e-4;
}

function sameSnap(a: TransformSnapshot, b: TransformSnapshot): boolean {
  return sameVec3(a.pos, b.pos) && sameVec3(a.rotDeg, b.rotDeg) && sameVec3(a.scale, b.scale);
}

export function RigStudio({ onNotify, initialTab = 'dopesheet' }: RigStudioProps) {
  const viewportHostRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<StudioViewport | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [models, setModels] = useState<StudioModelEntry[]>(FALLBACK_MODELS);
  const [selectedModelUrl, setSelectedModelUrl] = useState<string>('');
  const [loadingModel, setLoadingModel] = useState<boolean>(true);
  const [statusMsg, setStatusMsg] = useState<string>('Ready');
  const [hoveredName, setHoveredName] = useState<string | null>(null);

  const [nodes, setNodes] = useState<StudioNodeInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [gizmoMode, setGizmoMode] = useState<StudioGizmoMode>('rotate');
  const [gizmoSpace, setGizmoSpace] = useState<'local' | 'world'>('local');
  const [snapEnabled, setSnapEnabled] = useState<boolean>(false);
  const [overlayMode, setOverlayMode] = useState<RigOverlayMode>('focus');
  const [pinScale, setPinScale] = useState<number>(0.75);
  const [showHierarchy, setShowHierarchy] = useState<boolean>(true);
  const [showInspector, setShowInspector] = useState<boolean>(true);

  const [constraints, setConstraints] = useState<Record<string, StudioConstraint>>({});
  const [reparents, setReparents] = useState<Array<{ child: string; parent: string }>>([]);
  const [pivotShifts, setPivotShifts] = useState<Record<string, Vec3>>({});

  const [clips, setClips] = useState<StudioClip[]>([]);
  const [activeClipId, setActiveClipId] = useState<string>('');
  const [activeTrackName, setActiveTrackName] = useState<string | null>(null);
  const [frame, setFrame] = useState<number>(0);
  const [playing, setPlaying] = useState<boolean>(false);
  const [loop, setLoop] = useState<boolean>(true);
  const [autoKey, setAutoKey] = useState<boolean>(false);

  const [undoStack, setUndoStack] = useState<TransformUndoEntry[]>([]);
  const [redoStack, setRedoStack] = useState<TransformUndoEntry[]>([]);
  const pendingDragStartRef = useRef<{ nodeId: string; snap: TransformSnapshot } | null>(null);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedId) ?? null,
    [nodes, selectedId],
  );

  const activeClip = useMemo(
    () => clips.find((c) => c.id === activeClipId) ?? clips[0] ?? null,
    [clips, activeClipId],
  );

  const trackNamesSet = useMemo(() => {
    const s = new Set<string>();
    if (activeClip) {
      for (const k of Object.keys(activeClip.tracks)) s.add(k);
    }
    return s;
  }, [activeClip]);

  const currentModelEntry = useMemo(
    () => models.find((m) => m.url === selectedModelUrl) ?? models[0] ?? FALLBACK_MODELS[0]!,
    [models, selectedModelUrl],
  );

  const autoKeyRef = useRef(autoKey);
  autoKeyRef.current = autoKey;
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const activeClipRef = useRef(activeClip);
  activeClipRef.current = activeClip;
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  const pushUndoEntry = useCallback((entry: TransformUndoEntry) => {
    if (sameSnap(entry.prev, entry.next)) return;
    setUndoStack((prev) => [...prev.slice(-59), { nodeId: entry.nodeId, prev: cloneSnap(entry.prev), next: cloneSnap(entry.next) }]);
    setRedoStack([]);
  }, []);

  const upsertKeyframeOnNode = useCallback(
    (nodeName: string, pos: Vec3, rotDeg: Vec3, scale: Vec3, targetFrame: number) => {
      const clip = activeClipRef.current;
      if (!clip) return;
      setClips((prev) =>
        prev.map((c) => {
          if (c.id !== clip.id) return c;
          const existing = c.tracks[nodeName] ?? [];
          const hit = existing.find((k) => Math.round(k.frame) === Math.round(targetFrame));
          let nextList: StudioKeyframe[];
          if (hit) {
            nextList = existing.map((k) =>
              k.id === hit.id ? { ...k, pos: [...pos], rotDeg: [...rotDeg], scale: [...scale] } : k,
            );
          } else {
            nextList = sortKeyframes([
              ...existing,
              {
                id: uid('kf'),
                frame: Math.round(targetFrame),
                pos: [...pos],
                rotDeg: [...rotDeg],
                scale: [...scale],
                interp: 'linear',
                cubicBezier: [0.42, 0, 0.58, 1],
              },
            ]);
          }
          return {
            ...c,
            tracks: {
              ...c.tracks,
              [nodeName]: nextList,
            },
          };
        }),
      );
      setActiveTrackName(nodeName);
    },
    [],
  );

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1]!;
      viewportRef.current?.setNodeTransform(last.nodeId, last.prev.pos, last.prev.rotDeg, last.prev.scale);
      setNodes((ns) =>
        ns.map((n) => (n.id === last.nodeId ? { ...n, ...cloneSnap(last.prev) } : n)),
      );
      setSelectedId(last.nodeId);
      setRedoStack((r) => [...r.slice(-59), last]);
      setStatusMsg(`Undo ${last.nodeId}`);
      return prev.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1]!;
      viewportRef.current?.setNodeTransform(last.nodeId, last.next.pos, last.next.rotDeg, last.next.scale);
      setNodes((ns) =>
        ns.map((n) => (n.id === last.nodeId ? { ...n, ...cloneSnap(last.next) } : n)),
      );
      setSelectedId(last.nodeId);
      setUndoStack((u) => [...u.slice(-59), last]);
      setStatusMsg(`Redo ${last.nodeId}`);
      return prev.slice(0, -1);
    });
  }, []);

  useEffect(() => {
    const host = viewportHostRef.current;
    if (!host) return;

    const vp = new StudioViewport(host, {
      onSelectNode: (nodeId) => {
        setSelectedId(nodeId);
        if (nodeId) {
          const hit = nodesRef.current.find((n) => n.id === nodeId);
          if (hit && activeClipRef.current?.tracks[hit.name]) {
            setActiveTrackName(hit.name);
          }
        }
      },
      onHoverNode: (_nodeId, nodeName) => {
        setHoveredName(nodeName);
      },
      onHierarchyChanged: (nextNodes) => {
        setNodes(nextNodes);
      },
      onGizmoDragStart: (nodeId) => {
        const snap = viewportRef.current?.getNodeCurrentTransform(nodeId);
        pendingDragStartRef.current = snap ? { nodeId, snap } : null;
      },
      onGizmoDragEnd: (nodeId) => {
        const start = pendingDragStartRef.current;
        pendingDragStartRef.current = null;
        if (!start || start.nodeId !== nodeId) return;
        const end = viewportRef.current?.getNodeCurrentTransform(nodeId);
        if (end) pushUndoEntry({ nodeId, prev: start.snap, next: end });
      },
      onNodeTransformChanged: (nodeId, pos, rotDeg, scale) => {
        setNodes((prev) =>
          prev.map((n) => (n.id === nodeId ? { ...n, pos, rotDeg, scale } : n)),
        );
        if (autoKeyRef.current) {
          const hit = nodesRef.current.find((n) => n.id === nodeId);
          if (hit) {
            upsertKeyframeOnNode(hit.name, pos, rotDeg, scale, frameRef.current);
          }
        }
      },
      onPivotShifted: (nodeName, delta) => {
        setPivotShifts((prev) => {
          const cur = prev[nodeName] ?? [0, 0, 0];
          return {
            ...prev,
            [nodeName]: [cur[0] + delta[0], cur[1] + delta[1], cur[2] + delta[2]],
          };
        });
        setStatusMsg(`Shifted pivot of ${nodeName}`);
      },
    });

    viewportRef.current = vp;
    return () => {
      vp.dispose();
      viewportRef.current = null;
    };
  }, [upsertKeyframeOnNode, pushUndoEntry]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/studio/models')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        const list: StudioModelEntry[] = data
          ? Array.isArray(data)
            ? data
            : (data.models ?? [])
          : [];
        if (list.length > 0) {
          setModels(list);
          const preferred =
            list.find((m) => m.name === 'Artillery_level_1.glb') ?? list[0]!;
          setSelectedModelUrl(preferred.url);
        } else {
          setSelectedModelUrl(FALLBACK_MODELS[0]!.url);
        }
      })
      .catch(() => {
        if (!cancelled) setSelectedModelUrl(FALLBACK_MODELS[0]!.url);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp || !selectedModelUrl) return;
    let cancelled = false;
    setLoadingModel(true);
    setPlaying(false);
    setFrame(0);
    setUndoStack([]);
    setRedoStack([]);
    setStatusMsg(`Loading ${selectedModelUrl.split('/').pop() ?? 'model'}...`);

    vp.loadModel(selectedModelUrl)
      .then(({ nodes: loadedNodes, clips: loadedClips }) => {
        if (cancelled) return;
        setNodes(loadedNodes);
        setReparents([]);
        setPivotShifts({});

        const initialClip: StudioClip =
          loadedClips[0] ?? {
            id: uid('clip'),
            name: 'New_Animation',
            fps: 30,
            totalFrames: 60,
            tracks: {},
          };
        const allClips = loadedClips.length > 0 ? loadedClips : [initialClip];
        setClips(allClips);
        setActiveClipId(allClips[0]!.id);
        const firstTrack = Object.keys(allClips[0]!.tracks)[0] ?? null;
        setActiveTrackName(firstTrack);

        const defaultSel =
          (firstTrack ? loadedNodes.find((n) => n.name === firstTrack) : undefined) ??
          loadedNodes.find((n) => n.name === 'Fix_Loading_Tray') ??
          loadedNodes.find((n) => n.name === 'Breech_Cover' || n.name === 'M777_1_Breech_Cover') ??
          loadedNodes[0] ??
          null;
        setSelectedId(defaultSel?.id ?? null);
        setLoadingModel(false);
        setStatusMsg(
          `Loaded ${loadedNodes.length} nodes, ${allClips.length} clip(s)`,
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = `Load error: ${err instanceof Error ? err.message : String(err)}`;
        setLoadingModel(false);
        setStatusMsg(msg);
        onNotify?.('err', msg);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedModelUrl, onNotify]);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const node = nodesRef.current.find((n) => n.id === selectedId);
    const c = node ? (constraints[node.id] ?? constraints[node.name] ?? DEFAULT_CONSTRAINT) : undefined;
    vp.selectNode(selectedId, c);
  }, [selectedId, constraints]);

  useEffect(() => {
    viewportRef.current?.setGizmoMode(gizmoMode);
  }, [gizmoMode]);

  useEffect(() => {
    viewportRef.current?.setGizmoSpace(gizmoSpace);
  }, [gizmoSpace]);

  useEffect(() => {
    viewportRef.current?.setSnapEnabled(snapEnabled);
  }, [snapEnabled]);

  useEffect(() => {
    viewportRef.current?.setOverlayMode(overlayMode);
  }, [overlayMode]);

  useEffect(() => {
    viewportRef.current?.setPinScale(pinScale);
  }, [pinScale]);

  const seekFrame = useCallback(
    (targetFrame: number) => {
      const clip = activeClipRef.current;
      const total = clip?.totalFrames ?? 60;
      const clamped = Math.max(0, Math.min(total, Math.round(targetFrame)));
      setFrame(clamped);
      if (clip && viewportRef.current) {
        viewportRef.current.applyPoseAtFrame(clip, clamped);
        const selId = selectedIdRef.current;
        if (selId) {
          const cur = viewportRef.current.getNodeCurrentTransform(selId);
          if (cur) {
            setNodes((prev) =>
              prev.map((n) => (n.id === selId ? { ...n, ...cur } : n)),
            );
          }
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!playing || !activeClip) return;
    let rafId = 0;
    let lastTime = performance.now();
    let floatFrame = frameRef.current;

    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;
      const clip = activeClipRef.current;
      if (!clip) return;

      floatFrame += dt * clip.fps;
      if (floatFrame > clip.totalFrames) {
        if (loop) {
          floatFrame = floatFrame % Math.max(1, clip.totalFrames);
        } else {
          floatFrame = clip.totalFrames;
          setFrame(clip.totalFrames);
          viewportRef.current?.applyPoseAtFrame(clip, clip.totalFrames);
          setPlaying(false);
          return;
        }
      }

      const discrete = Math.round(floatFrame);
      viewportRef.current?.applyPoseAtFrame(clip, floatFrame);
      setFrame(discrete);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, loop, activeClip?.id]);

  const handleInsertKeyframe = useCallback(() => {
    const node = nodesRef.current.find((n) => n.id === selectedIdRef.current);
    if (!node || !viewportRef.current) return;
    const live = viewportRef.current.getNodeCurrentTransform(node.id) ?? {
      pos: node.pos,
      rotDeg: node.rotDeg,
      scale: node.scale,
    };
    upsertKeyframeOnNode(node.name, live.pos, live.rotDeg, live.scale, frameRef.current);
    setStatusMsg(`Keyframed ${node.name} at frame ${frameRef.current}`);
  }, [upsertKeyframeOnNode]);

  const handleReparent = useCallback((childId: string, newParentId: string) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const child = nodesRef.current.find((n) => n.id === childId);
    const parent = nodesRef.current.find((n) => n.id === newParentId);
    const ok = vp.reparentNode(childId, newParentId);
    if (ok && child && parent) {
      setReparents((prev) => [
        ...prev.filter((r) => r.child !== child.name),
        { child: child.name, parent: parent.name },
      ]);
      setStatusMsg(`Attached ${child.name} -> ${parent.name}`);
    }
  }, []);

  const handleAddTrack = useCallback(
    (nodeName: string) => {
      const node = nodesRef.current.find((n) => n.name === nodeName);
      if (!node) return;
      upsertKeyframeOnNode(nodeName, node.pos, node.rotDeg, node.scale, frameRef.current);
      setStatusMsg(`Added track for ${nodeName}`);
    },
    [upsertKeyframeOnNode],
  );

  const handleFocusSelected = useCallback(() => {
    const sid = selectedIdRef.current;
    if (sid) viewportRef.current?.focusNode(sid);
    else viewportRef.current?.setCameraPreset('reset');
  }, []);

  const handleCameraPreset = useCallback((preset: CameraPreset) => {
    viewportRef.current?.setCameraPreset(preset);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      if (key === 'w') setGizmoMode('translate');
      else if (key === 'e') setGizmoMode('rotate');
      else if (key === 'r') setGizmoMode('scale');
      else if (key === 'p') setGizmoMode((m) => (m === 'pivot' ? 'rotate' : 'pivot'));
      else if (key === 'f') {
        e.preventDefault();
        handleFocusSelected();
      } else if (e.key === 'Home') {
        e.preventDefault();
        viewportRef.current?.setCameraPreset('reset');
      } else if (key === 'k') {
        e.preventDefault();
        handleInsertKeyframe();
      } else if (e.code === 'Space') {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleInsertKeyframe, handleFocusSelected, handleUndo, handleRedo]);

  const buildRigFile = (): StudioRigFile => ({
    version: 1,
    modelRelPath: currentModelEntry.relPath,
    reparents,
    pivotShifts,
    constraints,
    clips,
  });

  const handleSaveJson = async () => {
    const rigFile = buildRigFile();
    const baseName = currentModelEntry.name.replace(/\.glb$/i, '');
    const fileName = `${baseName}.rig.json`;
    try {
      const res = await fetch('/api/studio/save-json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: fileName, data: rigFile }),
      });
      if (res.ok) {
        const out = await res.json();
        const savedPath = out.relPath ?? fileName;
        setStatusMsg(`Saved rig JSON: ${savedPath}`);
        onNotify?.('ok', `Saved ${savedPath}`);
        return;
      }
    } catch {
      // Fallback to browser download below
    }
    const blob = new Blob([JSON.stringify(rigFile, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(a.href);
    setStatusMsg(`Downloaded ${fileName}`);
    onNotify?.('ok', `Downloaded ${fileName}`);
  };

  const applyRigFile = (rig: StudioRigFile) => {
    const vp = viewportRef.current;
    if (vp && Array.isArray(rig.reparents)) {
      for (const r of rig.reparents) {
        const cNode = nodesRef.current.find((n) => n.name === r.child);
        const pNode = nodesRef.current.find((n) => n.name === r.parent);
        if (cNode && pNode) vp.reparentNode(cNode.id, pNode.id);
      }
    }
    if (rig.constraints) setConstraints(rig.constraints);
    if (rig.reparents) setReparents(rig.reparents);
    if (rig.pivotShifts) setPivotShifts(rig.pivotShifts);
    if (Array.isArray(rig.clips) && rig.clips.length > 0) {
      setClips(rig.clips);
      setActiveClipId(rig.clips[0]!.id);
      setActiveTrackName(Object.keys(rig.clips[0]!.tracks)[0] ?? null);
    }
    setStatusMsg('Applied rig & animation JSON');
    onNotify?.('ok', 'Applied rig & animation JSON');
  };

  const handleExportGlb = async (saveToDisk: boolean) => {
    const vp = viewportRef.current;
    if (!vp) return;
    setStatusMsg('Exporting binary GLB...');
    try {
      const buffer = await vp.exportGlbBuffer(clips);
      const baseName = currentModelEntry.name.replace(/\.glb$/i, '');
      const outName = `${baseName}_edited.glb`;
      if (saveToDisk) {
        const res = await fetch('/api/studio/save-glb', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'x-studio-filename': outName,
          },
          body: buffer,
        });
        if (res.ok) {
          const info = await res.json();
          const savedPath = info.relPath ?? outName;
          setStatusMsg(`Saved GLB to workspace: ${savedPath}`);
          onNotify?.('ok', `Saved ${savedPath}`);
          return;
        }
      }
      const blob = new Blob([buffer], { type: 'model/gltf-binary' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = outName;
      a.click();
      URL.revokeObjectURL(a.href);
      setStatusMsg(`Downloaded ${outName}`);
      onNotify?.('ok', `Downloaded ${outName}`);
    } catch (err: unknown) {
      const msg = `Export failed: ${err instanceof Error ? err.message : String(err)}`;
      setStatusMsg(msg);
      onNotify?.('err', msg);
    }
  };

  const activeConstraint = selectedNode
    ? (constraints[selectedNode.id] ?? constraints[selectedNode.name] ?? DEFAULT_CONSTRAINT)
    : DEFAULT_CONSTRAINT;

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-app)', color: 'var(--text-primary)' }}
    >
      {/* Top Studio Sub-Bar */}
      <header
        className="flex h-10 shrink-0 items-center justify-between gap-2 border-b px-3 text-xs"
        style={{
          backgroundColor: 'var(--bg-header)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2.5">
          <select
            value={selectedModelUrl}
            onChange={(e) => setSelectedModelUrl(e.target.value)}
            className="max-w-[230px] rounded border px-2 py-1 text-xs outline-none focus:border-blue-500"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {models.map((m) => (
              <option key={m.url} value={m.url}>
                {m.category} / {m.name}
              </option>
            ))}
          </select>

          {/* Overlay Mode Segmented Control */}
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] font-semibold uppercase" style={{ color: 'var(--text-muted)' }}>
              Pins
            </span>
            <div className="dcc-seg-group">
              {(
                [
                  { id: 'focus', label: 'Focus' },
                  { id: 'rig', label: 'Rig' },
                  { id: 'all', label: 'All' },
                  { id: 'off', label: 'Off' },
                ] as Array<{ id: RigOverlayMode; label: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setOverlayMode(m.id)}
                  className={`dcc-seg-btn ${overlayMode === m.id ? 'active' : ''}`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {overlayMode !== 'off' && (
            <label className="flex items-center gap-1.5" title="Joint pin size">
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Size
              </span>
              <input
                type="range"
                min={0.35}
                max={1.5}
                step={0.05}
                value={pinScale}
                onChange={(e) => setPinScale(parseFloat(e.target.value))}
                className="h-1 w-16 cursor-pointer accent-blue-500"
              />
            </label>
          )}

          <div className="h-4 w-px bg-white/10" />

          <button
            type="button"
            onClick={() => setShowHierarchy((v) => !v)}
            className={`dcc-btn border text-[11px] ${showHierarchy ? 'active' : 'border-white/10'}`}
            style={{ minHeight: '24px' }}
          >
            Hierarchy
          </button>
          <button
            type="button"
            onClick={() => setShowInspector((v) => !v)}
            className={`dcc-btn border text-[11px] ${showInspector ? 'active' : 'border-white/10'}`}
            style={{ minHeight: '24px' }}
          >
            Inspector
          </button>
        </div>

        {/* Right File Actions */}
        <div className="flex items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              file.text().then((txt) => {
                try {
                  applyRigFile(JSON.parse(txt) as StudioRigFile);
                } catch {
                  setStatusMsg('Invalid rig JSON file');
                  onNotify?.('err', 'Invalid rig JSON file');
                }
              });
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="dcc-btn border border-white/10 text-[11px]"
            style={{ minHeight: '26px' }}
          >
            Load JSON
          </button>
          <button
            type="button"
            onClick={handleSaveJson}
            className="dcc-btn border border-white/10 text-[11px]"
            style={{ minHeight: '26px' }}
          >
            Save JSON
          </button>
          <button
            type="button"
            onClick={() => handleExportGlb(true)}
            className="dcc-btn border border-blue-500/40 bg-blue-600/20 text-[11px] text-blue-200 hover:bg-blue-600/35"
            style={{ minHeight: '26px' }}
          >
            Save GLB
          </button>
          <button
            type="button"
            onClick={() => handleExportGlb(false)}
            className="rounded px-2.5 py-1 text-[11px] font-semibold text-white hover:brightness-110"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            Download GLB
          </button>
        </div>
      </header>

      {/* Main Middle Area: Left CAD Rail + Outliner + 3D Viewport + Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Vertical CAD Tool Rail */}
        <aside
          className="flex w-10 shrink-0 flex-col items-center gap-1 border-r py-2 select-none"
          style={{
            backgroundColor: 'var(--bg-header)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <button
            type="button"
            onClick={() => setGizmoMode('translate')}
            title="Move [W]"
            className={`dcc-rail-btn ${gizmoMode === 'translate' ? 'active' : ''}`}
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M12 2v20M2 12h20M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3" />
            </svg>
            <span className="dcc-rail-key">W</span>
          </button>

          <button
            type="button"
            onClick={() => setGizmoMode('rotate')}
            title="Rotate [E]"
            className={`dcc-rail-btn ${gizmoMode === 'rotate' ? 'active' : ''}`}
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <path d="M21 3v6h-6" />
            </svg>
            <span className="dcc-rail-key">E</span>
          </button>

          <button
            type="button"
            onClick={() => setGizmoMode('scale')}
            title="Scale [R]"
            className={`dcc-rail-btn ${gizmoMode === 'scale' ? 'active' : ''}`}
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
              <rect x="8" y="8" width="8" height="8" rx="1" strokeDasharray="2 2" />
            </svg>
            <span className="dcc-rail-key">R</span>
          </button>

          <button
            type="button"
            onClick={() => setGizmoMode((m) => (m === 'pivot' ? 'rotate' : 'pivot'))}
            title="Edit Pivot [P]"
            className={`dcc-rail-btn ${gizmoMode === 'pivot' ? 'active' : ''}`}
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <circle cx="12" cy="12" r="3" />
              <path d="M12 2v5M12 17v5M2 12h5M17 12h5" />
            </svg>
            <span className="dcc-rail-key">P</span>
          </button>

          <div className="my-1 h-px w-6 bg-white/10" />

          <button
            type="button"
            onClick={() => setGizmoSpace((s) => (s === 'local' ? 'world' : 'local'))}
            title={`Toggle Space (Currently ${gizmoSpace.toUpperCase()})`}
            className={`dcc-rail-btn ${gizmoSpace === 'world' ? 'active' : ''}`}
          >
            <span className="font-mono text-[9px] font-bold">
              {gizmoSpace === 'local' ? 'LOC' : 'WLD'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSnapEnabled((v) => !v)}
            title="Toggle Snap (15 deg rotate / 0.05 move)"
            className={`dcc-rail-btn ${snapEnabled ? 'active' : ''}`}
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M6 14V7a6 6 0 0 1 12 0v7" />
              <path d="M6 14v3a2 2 0 0 0 2 2h1v-5H6zM15 14v5h1a2 2 0 0 0 2-2v-3h-3z" />
            </svg>
          </button>

          <div className="my-1 h-px w-6 bg-white/10" />

          <button
            type="button"
            onClick={handleFocusSelected}
            title="Focus Camera on Selected [F]"
            className="dcc-rail-btn"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <circle cx="12" cy="12" r="5" />
              <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
            </svg>
            <span className="dcc-rail-key">F</span>
          </button>

          <button
            type="button"
            onClick={() => handleCameraPreset('reset')}
            title="Reset Camera [Home]"
            className="dcc-rail-btn"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M3 10.5L12 3l9 7.5" />
              <path d="M5 9.5V20h14V9.5" />
            </svg>
          </button>

          <div className="my-1 h-px w-6 bg-white/10" />

          <button
            type="button"
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            title="Undo Transform [Ctrl+Z]"
            className="dcc-rail-btn"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M9 14L4 9l5-5" />
              <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
            </svg>
          </button>

          <button
            type="button"
            disabled={redoStack.length === 0}
            onClick={handleRedo}
            title="Redo Transform [Ctrl+Y]"
            className="dcc-rail-btn"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M15 14l5-5-5-5" />
              <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
            </svg>
          </button>
        </aside>

        {showHierarchy && (
          <HierarchyOutliner
            nodes={nodes}
            selectedId={selectedId}
            trackNames={trackNamesSet}
            onSelect={(id) => {
              setSelectedId(id);
              const hit = nodes.find((n) => n.id === id);
              if (hit && activeClip?.tracks[hit.name]) setActiveTrackName(hit.name);
            }}
            onFocusNode={(id) => viewportRef.current?.focusNode(id)}
            onReparent={handleReparent}
            onToggleVisibility={(id, visible) => {
              viewportRef.current?.setNodeVisibility(id, visible);
              setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, visible } : n)));
            }}
            onAddTrack={handleAddTrack}
          />
        )}

        {/* Center 3D Viewport */}
        <div className="relative min-w-0 flex-1" style={{ backgroundColor: 'var(--bg-app)' }}>
          <div ref={viewportHostRef} className="h-full w-full" />

          {/* Top-Left Status & Hover Indicator */}
          <div className="pointer-events-none absolute top-2.5 left-3 flex flex-col items-start gap-1">
            <div
              className="flex items-center gap-2 rounded border px-2.5 py-1 font-mono text-[11px]"
              style={{
                backgroundColor: 'rgba(20, 23, 31, 0.88)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  loadingModel ? 'animate-pulse bg-amber-400' : 'bg-emerald-400'
                }`}
              />
              <span>{statusMsg}</span>
            </div>

            {hoveredName && (
              <div
                className="rounded border px-2 py-0.5 font-mono text-[10px]"
                style={{
                  backgroundColor: 'rgba(20, 23, 31, 0.88)',
                  borderColor: 'var(--border-subtle)',
                  color: '#fbbf24',
                }}
              >
                Hover: {hoveredName}
              </div>
            )}
          </div>

          {/* Top-Right Camera Presets */}
          <div
            className="dcc-seg-group absolute top-2.5 right-3"
            style={{ backgroundColor: 'rgba(20, 23, 31, 0.9)' }}
          >
            {(
              [
                { id: 'persp', label: 'Persp' },
                { id: 'front', label: 'Front' },
                { id: 'side', label: 'Side' },
                { id: 'top', label: 'Top' },
                { id: 'reset', label: 'Reset' },
              ] as Array<{ id: CameraPreset; label: string }>
            ).map((cam) => (
              <button
                key={cam.id}
                type="button"
                onClick={() => handleCameraPreset(cam.id)}
                className="dcc-seg-btn px-2"
              >
                {cam.label}
              </button>
            ))}
          </div>

          <div
            className="pointer-events-none absolute bottom-2.5 left-3 rounded border px-2 py-1 text-[10px]"
            style={{
              backgroundColor: 'rgba(20, 23, 31, 0.8)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            Click: Select | Double-click / F: Focus | Orbit: Drag | Pan: Right-drag | W/E/R/P/K/Space/Ctrl+Z
          </div>
        </div>

        {showInspector && (
          <JointInspector
            nodes={nodes}
            selectedNode={selectedNode}
            constraint={activeConstraint}
            gizmoMode={gizmoMode}
            onSetGizmoMode={setGizmoMode}
            onFocusSelected={handleFocusSelected}
            onResetNode={(nodeId) => {
              const prevSnap = viewportRef.current?.getNodeCurrentTransform(nodeId);
              const nextSnap = viewportRef.current?.resetNodeTransform(nodeId);
              if (prevSnap && nextSnap) {
                pushUndoEntry({ nodeId, prev: prevSnap, next: nextSnap });
                setStatusMsg(`Reset ${nodeId} to rest pose`);
              }
            }}
            onReparent={handleReparent}
            onShiftPivotToMesh={(mode) => viewportRef.current?.shiftSelectedPivotToMeshBounds(mode)}
            onUpdateConstraint={(nodeId, next) => {
              setConstraints((prev) => ({ ...prev, [nodeId]: next }));
              viewportRef.current?.setConstraintPreview(next);
            }}
            onHingeAngleChange={(nodeId, angleDeg, c) => {
              const prevSnap = viewportRef.current?.getNodeCurrentTransform(nodeId);
              const newRot = viewportRef.current?.rotateNodeAlongHinge(nodeId, angleDeg, c);
              if (!newRot) return;
              const cur = viewportRef.current?.getNodeCurrentTransform(nodeId);
              if (!cur) return;
              if (prevSnap) pushUndoEntry({ nodeId, prev: prevSnap, next: cur });
              setNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, ...cur } : n)));
              if (autoKeyRef.current) {
                const hit = nodesRef.current.find((n) => n.id === nodeId);
                if (hit) upsertKeyframeOnNode(hit.name, cur.pos, cur.rotDeg, cur.scale, frameRef.current);
              }
            }}
            onTransformChange={(nodeId, pos, rotDeg, scale) => {
              const prevSnap = viewportRef.current?.getNodeCurrentTransform(nodeId);
              viewportRef.current?.setNodeTransform(nodeId, pos, rotDeg, scale);
              if (prevSnap) pushUndoEntry({ nodeId, prev: prevSnap, next: { pos, rotDeg, scale } });
              setNodes((prev) =>
                prev.map((n) => (n.id === nodeId ? { ...n, pos, rotDeg, scale } : n)),
              );
              if (autoKeyRef.current) {
                const hit = nodesRef.current.find((n) => n.id === nodeId);
                if (hit) upsertKeyframeOnNode(hit.name, pos, rotDeg, scale, frameRef.current);
              }
            }}
            onInsertKeyframe={handleInsertKeyframe}
          />
        )}
      </div>

      {/* Bottom Moon Animator-Style Dopesheet + Cubic/Linear Graph Editor */}
      <TimelineDock
        clips={clips}
        activeClip={activeClip}
        activeTrackName={activeTrackName}
        frame={frame}
        playing={playing}
        loop={loop}
        autoKey={autoKey}
        initialTab={initialTab}
        onSelectClip={(id) => {
          setPlaying(false);
          setActiveClipId(id);
          const next = clips.find((c) => c.id === id);
          setActiveTrackName(next ? (Object.keys(next.tracks)[0] ?? null) : null);
          setFrame(0);
          if (next) viewportRef.current?.applyPoseAtFrame(next, 0);
        }}
        onCreateClip={() => {
          const nextClip: StudioClip = {
            id: uid('clip'),
            name: `Clip_${clips.length + 1}`,
            fps: 30,
            totalFrames: 60,
            tracks: {},
          };
          setClips((prev) => [...prev, nextClip]);
          setActiveClipId(nextClip.id);
          setActiveTrackName(null);
          setFrame(0);
        }}
        onUpdateClipMeta={(patch) => {
          if (!activeClip) return;
          setClips((prev) =>
            prev.map((c) => (c.id === activeClip.id ? { ...c, ...patch } : c)),
          );
        }}
        onSelectTrack={(trackName) => {
          setActiveTrackName(trackName);
          const match = nodes.find((n) => n.name === trackName);
          if (match) setSelectedId(match.id);
        }}
        onRemoveTrack={(trackName) => {
          if (!activeClip) return;
          setClips((prev) =>
            prev.map((c) => {
              if (c.id !== activeClip.id) return c;
              const copy = { ...c.tracks };
              delete copy[trackName];
              return { ...c, tracks: copy };
            }),
          );
          if (activeTrackName === trackName) setActiveTrackName(null);
        }}
        onSeekFrame={seekFrame}
        onTogglePlay={() => setPlaying((p) => !p)}
        onStopReset={() => {
          setPlaying(false);
          seekFrame(0);
        }}
        onToggleLoop={() => setLoop((l) => !l)}
        onToggleAutoKey={() => setAutoKey((a) => !a)}
        onInsertKeyframe={handleInsertKeyframe}
        onDeleteKeyframe={(trackName, keyId) => {
          if (!activeClip) return;
          setClips((prev) =>
            prev.map((c) => {
              if (c.id !== activeClip.id) return c;
              const filtered = (c.tracks[trackName] ?? []).filter((k) => k.id !== keyId);
              return { ...c, tracks: { ...c.tracks, [trackName]: filtered } };
            }),
          );
        }}
        onMoveKeyframe={(trackName, keyId, nextFrame) => {
          if (!activeClip) return;
          const clamped = Math.max(0, Math.min(activeClip.totalFrames, Math.round(nextFrame)));
          setClips((prev) =>
            prev.map((c) => {
              if (c.id !== activeClip.id) return c;
              const list = sortKeyframes(
                (c.tracks[trackName] ?? []).map((k) =>
                  k.id === keyId ? { ...k, frame: clamped } : k,
                ),
              );
              return { ...c, tracks: { ...c.tracks, [trackName]: list } };
            }),
          );
        }}
        onUpdateKeyframe={(trackName, keyId, patch) => {
          if (!activeClip) return;
          setClips((prev) =>
            prev.map((c) => {
              if (c.id !== activeClip.id) return c;
              const list = sortKeyframes(
                (c.tracks[trackName] ?? []).map((k) => (k.id === keyId ? { ...k, ...patch } : k)),
              );
              return { ...c, tracks: { ...c.tracks, [trackName]: list } };
            }),
          );
        }}
      />
    </div>
  );
}
