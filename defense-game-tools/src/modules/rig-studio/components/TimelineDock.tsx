import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CUBIC_PRESETS,
  evaluateSegmentAlpha,
  getKeyframeChannelValue,
  setKeyframeChannelValue,
  sortKeyframes,
} from '../StudioMath';
import type {
  ChannelKey,
  CubicBezierTuple,
  InterpMode,
  StudioClip,
  StudioKeyframe,
  StudioTimelineTab,
} from '../StudioTypes';

export interface TimelineDockProps {
  clips: StudioClip[];
  activeClip: StudioClip | null;
  activeTrackName: string | null;
  frame: number;
  playing: boolean;
  loop: boolean;
  autoKey: boolean;
  initialTab?: StudioTimelineTab;
  onSelectClip: (clipId: string) => void;
  onCreateClip: () => void;
  onUpdateClipMeta: (patch: Partial<Pick<StudioClip, 'fps' | 'totalFrames' | 'name'>>) => void;
  onSelectTrack: (trackName: string) => void;
  onRemoveTrack: (trackName: string) => void;
  onSeekFrame: (frame: number) => void;
  onTogglePlay: () => void;
  onStopReset: () => void;
  onToggleLoop: () => void;
  onToggleAutoKey: () => void;
  onInsertKeyframe: () => void;
  onDeleteKeyframe: (trackName: string, keyId: string) => void;
  onMoveKeyframe: (trackName: string, keyId: string, nextFrame: number) => void;
  onUpdateKeyframe: (trackName: string, keyId: string, patch: Partial<StudioKeyframe>) => void;
}

const CHANNEL_GROUPS: Record<'rot' | 'pos' | 'scale', Array<{ key: ChannelKey; label: string; color: string }>> = {
  rot: [
    { key: 'rx', label: 'Rot X', color: '#fb7185' },
    { key: 'ry', label: 'Rot Y', color: '#34d399' },
    { key: 'rz', label: 'Rot Z', color: '#38bdf8' },
  ],
  pos: [
    { key: 'px', label: 'Pos X', color: '#fb7185' },
    { key: 'py', label: 'Pos Y', color: '#34d399' },
    { key: 'pz', label: 'Pos Z', color: '#38bdf8' },
  ],
  scale: [
    { key: 'sx', label: 'Scale X', color: '#fb7185' },
    { key: 'sy', label: 'Scale Y', color: '#34d399' },
    { key: 'sz', label: 'Scale Z', color: '#38bdf8' },
  ],
};

type DragState =
  | { kind: 'resize'; startY: number; startHeight: number }
  | { kind: 'scrub' }
  | { kind: 'dope-key'; trackName: string; keyId: string }
  | { kind: 'graph-key'; trackName: string; keyId: string; channel: ChannelKey }
  | {
      kind: 'bezier-handle';
      trackName: string;
      keyId: string;
      handleIndex: 1 | 2;
      k0Frame: number;
      k1Frame: number;
      v0: number;
      v1: number;
      currentTuple: CubicBezierTuple;
    };

export function TimelineDock({
  clips,
  activeClip,
  activeTrackName,
  frame,
  playing,
  loop,
  autoKey,
  initialTab = 'dopesheet',
  onSelectClip,
  onCreateClip,
  onUpdateClipMeta,
  onSelectTrack,
  onRemoveTrack,
  onSeekFrame,
  onTogglePlay,
  onStopReset,
  onToggleLoop,
  onToggleAutoKey,
  onInsertKeyframe,
  onDeleteKeyframe,
  onMoveKeyframe,
  onUpdateKeyframe,
}: TimelineDockProps) {
  const [tab, setTab] = useState<StudioTimelineTab>(initialTab);
  const [dockHeight, setDockHeight] = useState<number>(248);
  const [collapsed, setCollapsed] = useState<boolean>(false);
  const [selectedKeyRef, setSelectedKeyRef] = useState<{ trackName: string; keyId: string } | null>(null);
  const [hoveredKeyInfo, setHoveredKeyInfo] = useState<{ frame: number; interp: InterpMode } | null>(null);
  const [channelGroup, setChannelGroup] = useState<'rot' | 'pos' | 'scale'>('rot');
  const [activeChannel, setActiveChannel] = useState<ChannelKey>('ry');
  const [dragState, setDragState] = useState<DragState | null>(null);

  const laneContainerRef = useRef<HTMLDivElement | null>(null);
  const graphSvgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const totalFrames = activeClip?.totalFrames ?? 60;
  const fps = activeClip?.fps ?? 30;
  const trackEntries = useMemo(() => {
    if (!activeClip) return [];
    return Object.entries(activeClip.tracks).sort(([a], [b]) => a.localeCompare(b));
  }, [activeClip]);

  const activeTrackKeyframes = useMemo(() => {
    if (!activeClip || !activeTrackName) return [];
    return sortKeyframes(activeClip.tracks[activeTrackName] ?? []);
  }, [activeClip, activeTrackName]);

  const resolvedSelectedKey = useMemo(() => {
    if (!activeClip) return null;
    if (selectedKeyRef) {
      const list = activeClip.tracks[selectedKeyRef.trackName];
      const hit = list?.find((k) => k.id === selectedKeyRef.keyId);
      if (hit) return { trackName: selectedKeyRef.trackName, kf: hit };
    }
    if (activeTrackName && activeTrackKeyframes.length > 0) {
      let best = activeTrackKeyframes[0]!;
      let bestDist = Math.abs(best.frame - frame);
      for (const k of activeTrackKeyframes) {
        const d = Math.abs(k.frame - frame);
        if (d < bestDist) {
          best = k;
          bestDist = d;
        }
      }
      return { trackName: activeTrackName, kf: best };
    }
    return null;
  }, [activeClip, selectedKeyRef, activeTrackName, activeTrackKeyframes, frame]);

  const channels = CHANNEL_GROUPS[channelGroup];
  const graphBounds = useMemo(() => {
    let minVal = channelGroup === 'rot' ? -45 : channelGroup === 'scale' ? 0.5 : -1;
    let maxVal = channelGroup === 'rot' ? 90 : channelGroup === 'scale' ? 1.5 : 1;
    if (activeTrackKeyframes.length > 0) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const k of activeTrackKeyframes) {
        for (const ch of channels) {
          const v = getKeyframeChannelValue(k, ch.key);
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      if (Number.isFinite(lo) && Number.isFinite(hi)) {
        const pad = Math.max(channelGroup === 'rot' ? 15 : 0.25, (hi - lo) * 0.25);
        minVal = lo - pad;
        maxVal = hi + pad;
      }
    }
    if (Math.abs(maxVal - minVal) < 1e-3) {
      minVal -= 1;
      maxVal += 1;
    }
    return { minVal, maxVal };
  }, [activeTrackKeyframes, channels, channelGroup]);

  useEffect(() => {
    if (!dragState) return;

    const frameFromLaneX = (clientX: number): number => {
      const el = laneContainerRef.current;
      if (!el) return frame;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      return Math.round(ratio * totalFrames);
    };

    const coordsFromGraphClient = (clientX: number, clientY: number): { gFrame: number; gVal: number } => {
      const svg = graphSvgRef.current;
      if (!svg) return { gFrame: frame, gVal: 0 };
      const rect = svg.getBoundingClientRect();
      const padLeft = 44;
      const padRight = 14;
      const padTop = 14;
      const padBottom = 22;
      const plotW = Math.max(10, rect.width - padLeft - padRight);
      const plotH = Math.max(10, rect.height - padTop - padBottom);
      const nx = Math.max(0, Math.min(1, (clientX - rect.left - padLeft) / plotW));
      const ny = Math.max(-0.25, Math.min(1.25, (clientY - rect.top - padTop) / plotH));
      const gFrame = Math.round(nx * totalFrames);
      const gVal = graphBounds.maxVal - ny * (graphBounds.maxVal - graphBounds.minVal);
      return { gFrame, gVal };
    };

    const onMove = (ev: PointerEvent) => {
      if (dragState.kind === 'resize') {
        const nextH = Math.max(140, Math.min(420, dragState.startHeight + (dragState.startY - ev.clientY)));
        setDockHeight(nextH);
        if (collapsed) setCollapsed(false);
      } else if (dragState.kind === 'scrub') {
        onSeekFrame(frameFromLaneX(ev.clientX));
      } else if (dragState.kind === 'dope-key') {
        onMoveKeyframe(dragState.trackName, dragState.keyId, frameFromLaneX(ev.clientX));
      } else if (dragState.kind === 'graph-key') {
        const { gFrame, gVal } = coordsFromGraphClient(ev.clientX, ev.clientY);
        const list = activeClip?.tracks[dragState.trackName];
        const kf = list?.find((k) => k.id === dragState.keyId);
        if (!kf) return;
        const nextVal = Math.round(gVal * 100) / 100;
        const patched = setKeyframeChannelValue(kf, dragState.channel, nextVal);
        onUpdateKeyframe(dragState.trackName, dragState.keyId, {
          frame: gFrame,
          pos: patched.pos,
          rotDeg: patched.rotDeg,
          scale: patched.scale,
        });
      } else if (dragState.kind === 'bezier-handle') {
        const { gFrame, gVal } = coordsFromGraphClient(ev.clientX, ev.clientY);
        const frameSpan = Math.max(1, dragState.k1Frame - dragState.k0Frame);
        const valSpan = Math.abs(dragState.v1 - dragState.v0) > 1e-4 ? dragState.v1 - dragState.v0 : 1;
        const normX = Math.max(0.02, Math.min(0.98, (gFrame - dragState.k0Frame) / frameSpan));
        const normY = Math.max(-0.5, Math.min(1.5, (gVal - dragState.v0) / valSpan));
        const nextTuple: CubicBezierTuple = [...dragState.currentTuple];
        if (dragState.handleIndex === 1) {
          nextTuple[0] = Math.round(normX * 100) / 100;
          nextTuple[1] = Math.round(normY * 100) / 100;
        } else {
          nextTuple[2] = Math.round(normX * 100) / 100;
          nextTuple[3] = Math.round(normY * 100) / 100;
        }
        dragState.currentTuple = nextTuple;
        onUpdateKeyframe(dragState.trackName, dragState.keyId, {
          interp: 'cubic',
          cubicBezier: nextTuple,
        });
      }
    };

    const onUp = () => setDragState(null);

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [dragState, collapsed, frame, totalFrames, graphBounds, activeClip, onSeekFrame, onMoveKeyframe, onUpdateKeyframe]);

  const rulerTicks = useMemo(() => {
    const step = totalFrames <= 60 ? 5 : totalFrames <= 150 ? 15 : 30;
    const ticks: number[] = [];
    for (let f = 0; f <= totalFrames; f += step) ticks.push(f);
    if (ticks[ticks.length - 1] !== totalFrames) ticks.push(totalFrames);
    return ticks;
  }, [totalFrames]);

  const playheadPct = totalFrames > 0 ? Math.max(0, Math.min(100, (frame / totalFrames) * 100)) : 0;

  const SVG_W = 820;
  const SVG_H = 195;
  const PAD_L = 44;
  const PAD_R = 14;
  const PAD_T = 14;
  const PAD_B = 22;
  const PLOT_W = SVG_W - PAD_L - PAD_R;
  const PLOT_H = SVG_H - PAD_T - PAD_B;

  const toSvgX = (f: number) => PAD_L + (Math.max(0, Math.min(totalFrames, f)) / Math.max(1, totalFrames)) * PLOT_W;
  const toSvgY = (v: number) => {
    const norm = (v - graphBounds.minVal) / (graphBounds.maxVal - graphBounds.minVal);
    return PAD_T + (1 - norm) * PLOT_H;
  };

  const selectedInterp: InterpMode = resolvedSelectedKey?.kf.interp ?? 'linear';

  return (
    <section
      style={{
        height: collapsed ? 40 : dockHeight,
        backgroundColor: 'var(--bg-panel)',
        borderColor: 'var(--border-subtle)',
        color: 'var(--text-primary)',
      }}
      className="relative flex shrink-0 flex-col border-t text-xs select-none"
    >
      {/* Top Drag Resize Strip */}
      <div
        onPointerDown={(e) => {
          e.preventDefault();
          setDragState({ kind: 'resize', startY: e.clientY, startHeight: dockHeight });
        }}
        title="Drag vertically to resize Timeline Dock"
        className="h-1 w-full shrink-0 cursor-ns-resize transition-colors hover:bg-blue-500/70"
      />

      {/* Top Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1"
        style={{
          backgroundColor: 'var(--bg-header)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        {/* Left: Collapse + Tabs + Clip */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            title={collapsed ? 'Expand timeline' : 'Collapse timeline'}
            className="flex h-6 w-6 items-center justify-center rounded border border-white/10 hover:bg-white/[0.06]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <svg
              viewBox="0 0 12 12"
              className={`h-3 w-3 transition-transform ${collapsed ? 'rotate-180' : ''}`}
              fill="currentColor"
            >
              <path d="M2 4 L6 8.5 L10 4 Z" />
            </svg>
          </button>

          <div className="dcc-seg-group">
            <button
              type="button"
              onClick={() => {
                setTab('dopesheet');
                if (collapsed) setCollapsed(false);
              }}
              className={`dcc-seg-btn px-2.5 ${tab === 'dopesheet' ? 'active' : ''}`}
            >
              Dopesheet
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('graph');
                if (collapsed) setCollapsed(false);
              }}
              className={`dcc-seg-btn px-2.5 ${tab === 'graph' ? 'active' : ''}`}
            >
              Graph Editor
            </button>
          </div>

          <select
            value={activeClip?.id ?? ''}
            onChange={(e) => onSelectClip(e.target.value)}
            className="rounded border px-2 py-1 text-[11px] outline-none focus:border-blue-500"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {clips.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({Object.keys(c.tracks).length} tracks)
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onCreateClip}
            className="dcc-btn border border-white/10 text-[11px]"
            style={{ minHeight: '24px' }}
          >
            + New Clip
          </button>
        </div>

        {/* Center: Transport */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onStopReset}
            title="Stop & Reset to Frame 0"
            className="dcc-btn border border-white/10 text-[11px]"
            style={{ minHeight: '24px' }}
          >
            Stop
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            title="Play / Pause [Space]"
            className={`rounded px-3 py-1 text-[11px] font-semibold transition-colors ${
              playing ? 'bg-amber-500 text-slate-950' : 'text-white hover:brightness-110'
            }`}
            style={playing ? undefined : { backgroundColor: 'var(--accent)' }}
          >
            {playing ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            onClick={onToggleLoop}
            className={`dcc-btn border text-[11px] ${loop ? 'active' : 'border-white/10'}`}
            style={{ minHeight: '24px' }}
          >
            Loop
          </button>

          <div
            className="ml-1 flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px]"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
          >
            <span className="text-sky-400">{frame}</span>
            <span style={{ color: 'var(--text-muted)' }}>/</span>
            <input
              type="number"
              min={10}
              max={600}
              value={totalFrames}
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                if (!Number.isNaN(v) && v >= 5) onUpdateClipMeta({ totalFrames: v });
              }}
              className="w-10 bg-transparent outline-none"
              style={{ color: 'var(--text-primary)' }}
              title="Total Frames"
            />
            <span style={{ color: 'var(--text-muted)' }}>f</span>
          </div>

          <button
            type="button"
            onClick={() => onUpdateClipMeta({ fps: fps === 30 ? 60 : 30 })}
            className="dcc-btn border border-white/10 font-mono text-[11px]"
            style={{ minHeight: '24px' }}
            title="Toggle 30 / 60 FPS"
          >
            {fps} FPS
          </button>
        </div>

        {/* Right: Keyframe & Interpolation */}
        <div className="flex items-center gap-1.5">
          {hoveredKeyInfo && (
            <span
              className="rounded border px-2 py-0.5 font-mono text-[10px]"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: '#38bdf8',
              }}
            >
              {hoveredKeyInfo.frame}f ({hoveredKeyInfo.interp})
            </span>
          )}

          <button
            type="button"
            onClick={onToggleAutoKey}
            className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
              autoKey
                ? 'border-rose-400 bg-rose-500/20 text-rose-300'
                : 'border-white/10 text-slate-400 hover:text-white'
            }`}
          >
            Auto-Key
          </button>
          <button
            type="button"
            onClick={onInsertKeyframe}
            className="rounded px-2.5 py-0.5 text-[11px] font-semibold text-white hover:brightness-110"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            Key [K]
          </button>
          {resolvedSelectedKey && (
            <>
              <button
                type="button"
                onClick={() => onDeleteKeyframe(resolvedSelectedKey.trackName, resolvedSelectedKey.kf.id)}
                className="rounded border border-rose-500/40 bg-rose-950/50 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-900/60"
              >
                Del Key
              </button>
              <div className="dcc-seg-group ml-1">
                {(['linear', 'cubic', 'step'] as InterpMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() =>
                      onUpdateKeyframe(resolvedSelectedKey.trackName, resolvedSelectedKey.kf.id, {
                        interp: mode,
                      })
                    }
                    className={`dcc-seg-btn capitalize ${selectedInterp === mode ? 'active' : ''}`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Body (hidden when collapsed) */}
      {!collapsed &&
        (tab === 'dopesheet' ? (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Left Track Names */}
            <div
              className="flex w-56 shrink-0 flex-col border-r"
              style={{
                backgroundColor: 'var(--bg-header)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div
                className="flex h-7 items-center justify-between border-b px-2.5 text-[10px] font-semibold tracking-wider uppercase"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
              >
                <span>Animated Tracks</span>
                <span>{(frame / Math.max(1, fps)).toFixed(2)}s</span>
              </div>
              <div className="flex-1 overflow-y-auto">
                {trackEntries.length === 0 && (
                  <div className="p-3 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Select any part and press [K] or click + in Hierarchy to animate it.
                  </div>
                )}
                {trackEntries.map(([trackName, kfs]) => {
                  const isSelected = trackName === activeTrackName;
                  return (
                    <div
                      key={trackName}
                      onClick={() => onSelectTrack(trackName)}
                      style={{
                        borderColor: 'var(--border-subtle)',
                        backgroundColor: isSelected ? 'var(--bg-active)' : undefined,
                        color: isSelected ? '#ffffff' : 'var(--text-secondary)',
                      }}
                      className="group flex h-7 cursor-pointer items-center justify-between border-b px-2.5 text-[11px] hover:bg-white/[0.04]"
                    >
                      <span className="truncate font-medium" title={trackName}>
                        {trackName}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {kfs.length}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveTrack(trackName);
                          }}
                          title="Remove track"
                          className="hidden h-4 w-4 items-center justify-center rounded text-slate-400 hover:bg-rose-600/40 hover:text-rose-200 group-hover:flex"
                        >
                          x
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right Ruler & Keyframe Lanes */}
            <div
              ref={laneContainerRef}
              className="relative flex flex-1 flex-col overflow-y-auto"
              style={{ backgroundColor: 'var(--bg-app)' }}
            >
              {/* Frame Ruler */}
              <div
                onPointerDown={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                  onSeekFrame(Math.round(ratio * totalFrames));
                  setDragState({ kind: 'scrub' });
                }}
                className="relative h-7 shrink-0 cursor-ew-resize border-b"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                {rulerTicks.map((t) => {
                  const pct = (t / Math.max(1, totalFrames)) * 100;
                  return (
                    <div
                      key={t}
                      style={{ left: `${pct}%` }}
                      className="pointer-events-none absolute top-0 bottom-0 flex -translate-x-1/2 flex-col items-center justify-between py-0.5"
                    >
                      <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {t}
                      </span>
                      <div className="h-1.5 w-px bg-white/20" />
                    </div>
                  );
                })}
              </div>

              {/* Track Keyframe Lanes */}
              <div className="relative flex-1">
                {rulerTicks.map((t) => (
                  <div
                    key={`grid_${t}`}
                    style={{ left: `${(t / Math.max(1, totalFrames)) * 100}%` }}
                    className="pointer-events-none absolute top-0 bottom-0 w-px bg-white/[0.04]"
                  />
                ))}

                {trackEntries.map(([trackName, kfs]) => {
                  const isSelectedTrack = trackName === activeTrackName;
                  return (
                    <div
                      key={`lane_${trackName}`}
                      onClick={() => onSelectTrack(trackName)}
                      style={{ borderColor: 'var(--border-subtle)' }}
                      className={`relative h-7 border-b ${
                        isSelectedTrack ? 'bg-blue-500/[0.07]' : ''
                      }`}
                    >
                      <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-white/[0.06]" />
                      {kfs.map((kf) => {
                        const pct = (kf.frame / Math.max(1, totalFrames)) * 100;
                        const isKeySelected =
                          resolvedSelectedKey?.trackName === trackName && resolvedSelectedKey?.kf.id === kf.id;
                        const markerShape =
                          kf.interp === 'cubic'
                            ? 'rotate-45 rounded-[1px]'
                            : kf.interp === 'step'
                              ? 'rounded-[1px]'
                              : 'rounded-full';
                        return (
                          <button
                            key={kf.id}
                            type="button"
                            onPointerEnter={() => setHoveredKeyInfo({ frame: kf.frame, interp: kf.interp })}
                            onPointerLeave={() => setHoveredKeyInfo(null)}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              onSelectTrack(trackName);
                              setSelectedKeyRef({ trackName, keyId: kf.id });
                              onSeekFrame(kf.frame);
                              setDragState({ kind: 'dope-key', trackName, keyId: kf.id });
                            }}
                            style={{ left: `${pct}%` }}
                            title={`${trackName} @ ${kf.frame}f (${kf.interp})`}
                            className="group/kf absolute top-1/2 flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize items-center justify-center"
                          >
                            <span
                              className={`block h-2.5 w-2.5 transition-transform ${markerShape} ${
                                isKeySelected
                                  ? 'scale-125 border border-white bg-sky-400'
                                  : 'border border-sky-200/80 bg-blue-500 group-hover/kf:scale-115 group-hover/kf:bg-sky-400'
                              }`}
                            />
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>

              {/* Crisp Blue Playhead Line */}
              <div
                style={{ left: `${playheadPct}%`, backgroundColor: '#38bdf8' }}
                className="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 -translate-x-1/2"
              >
                <div
                  className="mx-auto h-2.5 w-2.5 -translate-x-[4px] [clip-path:polygon(0_0,100%_0,50%_100%)]"
                  style={{ backgroundColor: '#38bdf8' }}
                />
              </div>
            </div>
          </div>
        ) : (
          /* Graph Editor */
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Left Channel & Preset Controls */}
            <div
              className="flex w-56 shrink-0 flex-col justify-between border-r p-2.5"
              style={{
                backgroundColor: 'var(--bg-header)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold tracking-wider uppercase" style={{ color: 'var(--text-muted)' }}>
                    Curve Track
                  </span>
                  <span className="max-w-[120px] truncate font-mono text-[10px] text-sky-400">
                    {activeTrackName ?? 'None'}
                  </span>
                </div>

                <div className="dcc-seg-group">
                  {(['rot', 'pos', 'scale'] as const).map((grp) => (
                    <button
                      key={grp}
                      type="button"
                      onClick={() => {
                        setChannelGroup(grp);
                        setActiveChannel(CHANNEL_GROUPS[grp][0]!.key);
                      }}
                      className={`dcc-seg-btn uppercase ${channelGroup === grp ? 'active' : ''}`}
                    >
                      {grp}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-3 gap-1">
                  {channels.map((ch) => (
                    <button
                      key={ch.key}
                      type="button"
                      onClick={() => setActiveChannel(ch.key)}
                      style={{
                        borderColor: activeChannel === ch.key ? ch.color : 'var(--border-subtle)',
                        color: activeChannel === ch.key ? ch.color : 'var(--text-secondary)',
                        backgroundColor: 'var(--bg-input)',
                      }}
                      className="rounded border py-0.5 font-mono text-[10px] font-semibold"
                    >
                      {ch.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-[10px] font-semibold tracking-wider uppercase" style={{ color: 'var(--text-muted)' }}>
                  Easing Presets
                </div>
                <div className="grid grid-cols-2 gap-1">
                  {CUBIC_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      disabled={!resolvedSelectedKey}
                      onClick={() => {
                        if (!resolvedSelectedKey) return;
                        onUpdateKeyframe(resolvedSelectedKey.trackName, resolvedSelectedKey.kf.id, {
                          interp: preset.label === 'Linear' ? 'linear' : 'cubic',
                          cubicBezier: preset.tuple,
                        });
                      }}
                      className="dcc-btn border border-white/10 text-[10px]"
                      style={{ minHeight: '22px' }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Right SVG Curve Plot */}
            <div className="relative flex-1" style={{ backgroundColor: 'var(--bg-app)' }}>
              {!activeTrackName || activeTrackKeyframes.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  Select an animated track with at least 1 keyframe to view or edit interpolation curves.
                </div>
              ) : (
                <svg
                  ref={graphSvgRef}
                  viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                  preserveAspectRatio="none"
                  onPointerDown={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left - PAD_L) / Math.max(1, rect.width - PAD_L - PAD_R)));
                    onSeekFrame(Math.round(nx * totalFrames));
                  }}
                  className="h-full w-full cursor-crosshair"
                >
                  {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                    const val = graphBounds.minVal + t * (graphBounds.maxVal - graphBounds.minVal);
                    const y = toSvgY(val);
                    return (
                      <g key={t}>
                        <line x1={PAD_L} y1={y} x2={SVG_W - PAD_R} y2={y} stroke="#1f2533" strokeWidth="1" />
                        <text x={PAD_L - 6} y={y + 3} textAnchor="end" fill="#707887" fontSize="9" fontFamily="monospace">
                          {val.toFixed(channelGroup === 'rot' ? 0 : 2)}
                        </text>
                      </g>
                    );
                  })}

                  {rulerTicks.map((t) => {
                    const x = toSvgX(t);
                    return (
                      <g key={`gx_${t}`}>
                        <line x1={x} y1={PAD_T} x2={x} y2={SVG_H - PAD_B} stroke="#181d28" strokeWidth="1" />
                        <text x={x} y={SVG_H - 6} textAnchor="middle" fill="#707887" fontSize="9" fontFamily="monospace">
                          {t}
                        </text>
                      </g>
                    );
                  })}

                  {channels.map((ch) => {
                    const isFocused = ch.key === activeChannel;
                    const pts: string[] = [];

                    if (activeTrackKeyframes.length === 1) {
                      const v = getKeyframeChannelValue(activeTrackKeyframes[0]!, ch.key);
                      pts.push(`${toSvgX(0)},${toSvgY(v)}`, `${toSvgX(totalFrames)},${toSvgY(v)}`);
                    } else {
                      const first = activeTrackKeyframes[0]!;
                      pts.push(`${toSvgX(0)},${toSvgY(getKeyframeChannelValue(first, ch.key))}`);
                      for (let i = 0; i < activeTrackKeyframes.length - 1; i++) {
                        const k0 = activeTrackKeyframes[i]!;
                        const k1 = activeTrackKeyframes[i + 1]!;
                        const v0 = getKeyframeChannelValue(k0, ch.key);
                        const v1 = getKeyframeChannelValue(k1, ch.key);
                        const steps = k0.interp === 'cubic' ? 24 : k0.interp === 'step' ? 2 : 4;
                        if (k0.interp === 'step') {
                          pts.push(`${toSvgX(k0.frame)},${toSvgY(v0)}`);
                          pts.push(`${toSvgX(k1.frame)},${toSvgY(v0)}`);
                          pts.push(`${toSvgX(k1.frame)},${toSvgY(v1)}`);
                        } else {
                          for (let s = 0; s <= steps; s++) {
                            const u = s / steps;
                            const fSample = k0.frame + (k1.frame - k0.frame) * u;
                            const alpha = evaluateSegmentAlpha(k0, u);
                            const vSample = v0 + (v1 - v0) * alpha;
                            pts.push(`${toSvgX(fSample).toFixed(1)},${toSvgY(vSample).toFixed(1)}`);
                          }
                        }
                      }
                      const last = activeTrackKeyframes[activeTrackKeyframes.length - 1]!;
                      pts.push(`${toSvgX(totalFrames)},${toSvgY(getKeyframeChannelValue(last, ch.key))}`);
                    }

                    return (
                      <polyline
                        key={ch.key}
                        fill="none"
                        stroke={ch.color}
                        strokeOpacity={isFocused ? 1 : 0.28}
                        strokeWidth={isFocused ? 2.2 : 1.2}
                        points={pts.join(' ')}
                      />
                    );
                  })}

                  {resolvedSelectedKey &&
                    (() => {
                      const idx = activeTrackKeyframes.findIndex((k) => k.id === resolvedSelectedKey.kf.id);
                      if (idx < 0 || idx >= activeTrackKeyframes.length - 1) return null;
                      const k0 = activeTrackKeyframes[idx]!;
                      const k1 = activeTrackKeyframes[idx + 1]!;
                      if (k0.interp !== 'cubic') return null;

                      const v0 = getKeyframeChannelValue(k0, activeChannel);
                      const v1 = getKeyframeChannelValue(k1, activeChannel);
                      const valSpan = Math.abs(v1 - v0) > 1e-4 ? v1 - v0 : 1;
                      const [x1, y1, x2, y2] = k0.cubicBezier;

                      const p0x = toSvgX(k0.frame);
                      const p0y = toSvgY(v0);
                      const p1x = toSvgX(k0.frame + (k1.frame - k0.frame) * x1);
                      const p1y = toSvgY(v0 + valSpan * y1);

                      const p3x = toSvgX(k1.frame);
                      const p3y = toSvgY(v1);
                      const p2x = toSvgX(k0.frame + (k1.frame - k0.frame) * x2);
                      const p2y = toSvgY(v0 + valSpan * y2);

                      return (
                        <g>
                          <line x1={p0x} y1={p0y} x2={p1x} y2={p1y} stroke="#fbbf24" strokeDasharray="3 2" strokeWidth="1.2" />
                          <line x1={p3x} y1={p3y} x2={p2x} y2={p2y} stroke="#fbbf24" strokeDasharray="3 2" strokeWidth="1.2" />
                          <circle
                            cx={p1x}
                            cy={p1y}
                            r="5"
                            fill="#fbbf24"
                            stroke="#0e1015"
                            strokeWidth="1.5"
                            className="cursor-grab"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setDragState({
                                kind: 'bezier-handle',
                                trackName: resolvedSelectedKey.trackName,
                                keyId: k0.id,
                                handleIndex: 1,
                                k0Frame: k0.frame,
                                k1Frame: k1.frame,
                                v0,
                                v1,
                                currentTuple: [...k0.cubicBezier],
                              });
                            }}
                          />
                          <circle
                            cx={p2x}
                            cy={p2y}
                            r="5"
                            fill="#fbbf24"
                            stroke="#0e1015"
                            strokeWidth="1.5"
                            className="cursor-grab"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setDragState({
                                kind: 'bezier-handle',
                                trackName: resolvedSelectedKey.trackName,
                                keyId: k0.id,
                                handleIndex: 2,
                                k0Frame: k0.frame,
                                k1Frame: k1.frame,
                                v0,
                                v1,
                                currentTuple: [...k0.cubicBezier],
                              });
                            }}
                          />
                        </g>
                      );
                    })()}

                  {activeTrackKeyframes.map((kf) => {
                    const val = getKeyframeChannelValue(kf, activeChannel);
                    const cx = toSvgX(kf.frame);
                    const cy = toSvgY(val);
                    const isSel = resolvedSelectedKey?.kf.id === kf.id;
                    return (
                      <circle
                        key={`gdot_${kf.id}`}
                        cx={cx}
                        cy={cy}
                        r={isSel ? 5 : 3.8}
                        fill={isSel ? '#38bdf8' : '#eef1f6'}
                        stroke="#0e1015"
                        strokeWidth="1.5"
                        className="cursor-move"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          setSelectedKeyRef({ trackName: activeTrackName, keyId: kf.id });
                          onSeekFrame(kf.frame);
                          setDragState({
                            kind: 'graph-key',
                            trackName: activeTrackName,
                            keyId: kf.id,
                            channel: activeChannel,
                          });
                        }}
                      />
                    );
                  })}

                  <line
                    x1={toSvgX(frame)}
                    y1={PAD_T}
                    x2={toSvgX(frame)}
                    y2={SVG_H - PAD_B}
                    stroke="#38bdf8"
                    strokeWidth="1.5"
                  />
                </svg>
              )}
            </div>
          </div>
        ))}
    </section>
  );
}
