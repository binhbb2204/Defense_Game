import { useMemo, useRef } from 'react';
import { DEFAULT_CONSTRAINT } from '../StudioMath';
import type {
  HingeAxisType,
  StudioConstraint,
  StudioGizmoMode,
  StudioNodeInfo,
  Vec3,
} from '../StudioTypes';

export interface JointInspectorProps {
  nodes: StudioNodeInfo[];
  selectedNode: StudioNodeInfo | null;
  constraint: StudioConstraint;
  gizmoMode: StudioGizmoMode;
  onSetGizmoMode: (mode: StudioGizmoMode) => void;
  onFocusSelected: () => void;
  onResetNode: (nodeId: string) => void;
  onReparent: (childId: string, newParentId: string) => void;
  onShiftPivotToMesh: (mode: 'center' | 'bottom') => void;
  onUpdateConstraint: (nodeId: string, next: StudioConstraint) => void;
  onHingeAngleChange: (nodeId: string, angleDeg: number, constraint: StudioConstraint) => void;
  onTransformChange: (nodeId: string, pos: Vec3, rotDeg: Vec3, scale: Vec3) => void;
  onInsertKeyframe: () => void;
}

function Vec3Row({
  label,
  value,
  step = 0.01,
  onChange,
  onReset,
}: {
  label: string;
  value: Vec3;
  step?: number;
  onChange: (next: Vec3) => void;
  onReset?: () => void;
}) {
  const axes: Array<{ idx: 0 | 1 | 2; tag: string; color: string }> = [
    { idx: 0, tag: 'X', color: 'text-rose-400' },
    { idx: 1, tag: 'Y', color: 'text-emerald-400' },
    { idx: 2, tag: 'Z', color: 'text-sky-400' },
  ];

  const scrubCleanupRef = useRef<(() => void) | null>(null);

  const startScrub = (idx: 0 | 1 | 2, startClientX: number) => {
    scrubCleanupRef.current?.();
    const startVal = Number.isFinite(value[idx]) ? value[idx] : 0;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startClientX;
      const mult = ev.shiftKey ? 0.2 : 1.0;
      const delta = (dx / 2) * step * mult;
      const nextVal = Math.round((startVal + delta) * 1000) / 1000;
      const copy: Vec3 = [value[0], value[1], value[2]];
      copy[idx] = nextVal;
      onChange(copy);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      scrubCleanupRef.current = null;
    };

    scrubCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold tracking-wider uppercase" style={{ color: 'var(--text-secondary)' }}>
          {label}
        </span>
        {onReset && (
          <button
            type="button"
            onClick={onReset}
            className="rounded px-1.5 py-0.5 text-[10px] hover:bg-white/[0.06]"
            style={{ color: 'var(--text-muted)' }}
            title={`Reset ${label} to rest pose`}
          >
            Reset
          </button>
        )}
      </div>
      <div className="grid grid-cols-3 gap-1">
        {axes.map(({ idx, tag, color }) => (
          <div
            key={tag}
            className="flex items-center gap-1 rounded border px-1.5 py-1 focus-within:border-blue-500"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <span
              onPointerDown={(e) => {
                e.preventDefault();
                startScrub(idx, e.clientX);
              }}
              title="Drag horizontally to scrub (hold Shift for fine step)"
              className={`cursor-ew-resize px-0.5 font-mono text-[10px] font-bold select-none ${color}`}
            >
              {tag}
            </span>
            <input
              type="number"
              step={step}
              value={Number.isFinite(value[idx]) ? value[idx] : 0}
              onChange={(e) => {
                const parsed = parseFloat(e.target.value);
                if (Number.isNaN(parsed)) return;
                const copy: Vec3 = [value[0], value[1], value[2]];
                copy[idx] = parsed;
                onChange(copy);
              }}
              className="w-full min-w-0 bg-transparent font-mono text-[11px] outline-none"
              style={{ color: 'var(--text-primary)' }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

export function JointInspector({
  nodes,
  selectedNode,
  constraint,
  gizmoMode,
  onSetGizmoMode,
  onFocusSelected,
  onResetNode,
  onReparent,
  onShiftPivotToMesh,
  onUpdateConstraint,
  onHingeAngleChange,
  onTransformChange,
  onInsertKeyframe,
}: JointInspectorProps) {
  const validParents = useMemo(() => {
    if (!selectedNode) return [];
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const isDescOrSelf = (candidateId: string, ancestorId: string): boolean => {
      let cur: string | null = candidateId;
      while (cur) {
        if (cur === ancestorId) return true;
        cur = byId.get(cur)?.parentId ?? null;
      }
      return false;
    };
    return nodes.filter((candidate) => {
      if (candidate.id === selectedNode.id) return false;
      return !isDescOrSelf(candidate.id, selectedNode.id);
    });
  }, [nodes, selectedNode]);

  if (!selectedNode) {
    return (
      <aside
        className="flex h-full w-72 shrink-0 flex-col border-l p-3 text-xs"
        style={{
          backgroundColor: 'var(--bg-panel)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-secondary)',
        }}
      >
        <div
          className="border-b pb-2 text-[11px] font-semibold tracking-wider uppercase"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          Joint &amp; Rig Inspector
        </div>
        <div className="mt-8 text-center leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          Click any part on the model or in Hierarchy to edit its parent attachment, 3D pivot, hinge axis, and keyframe transform.
        </div>
      </aside>
    );
  }

  const c = constraint ?? DEFAULT_CONSTRAINT;
  const activeAxisAngle =
    c.hingeAxis === 'x'
      ? selectedNode.rotDeg[0]
      : c.hingeAxis === 'y'
        ? selectedNode.rotDeg[1]
        : c.hingeAxis === 'z'
          ? selectedNode.rotDeg[2]
          : 0;

  const axisPills: Array<{ key: HingeAxisType; label: string }> = [
    { key: 'free', label: 'Free' },
    { key: 'x', label: 'X' },
    { key: 'y', label: 'Y' },
    { key: 'z', label: 'Z' },
    { key: 'custom', label: 'Custom' },
  ];

  return (
    <aside
      className="flex h-full w-72 shrink-0 flex-col border-l text-xs select-none"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderColor: 'var(--border-subtle)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between gap-2 border-b px-3 py-2"
        style={{
          backgroundColor: 'var(--bg-header)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-semibold text-white" title={selectedNode.name}>
            {selectedNode.name}
          </span>
          <span
            className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] uppercase"
            style={{ backgroundColor: 'var(--bg-input)', color: 'var(--text-secondary)' }}
          >
            {selectedNode.kind}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onFocusSelected}
            title="Focus camera on selected [F]"
            className="rounded border px-1.5 py-0.5 text-[10px] hover:bg-white/[0.06]"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            Focus
          </button>
          <button
            type="button"
            onClick={() => onResetNode(selectedNode.id)}
            title="Reset Position, Rotation & Scale to rest pose"
            className="rounded border px-1.5 py-0.5 text-[10px] hover:bg-white/[0.06]"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            Reset
          </button>
        </div>
      </div>

      <div className="flex-1 space-y-3.5 overflow-y-auto p-3">
        {/* Moves With (Parent) */}
        <section className="space-y-1.5">
          <label
            className="block text-[10px] font-semibold tracking-wider uppercase"
            style={{ color: 'var(--text-secondary)' }}
          >
            Moves With (Parent)
          </label>
          <select
            value={selectedNode.parentId ?? ''}
            disabled={selectedNode.depth === 0}
            onChange={(e) => {
              if (e.target.value) onReparent(selectedNode.id, e.target.value);
            }}
            className="w-full rounded border px-2 py-1.5 text-xs outline-none focus:border-blue-500 disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {selectedNode.depth === 0 && <option value="">Scene Root</option>}
            {validParents.map((p) => (
              <option key={p.id} value={p.id}>
                {'- '.repeat(Math.min(p.depth, 5))}
                {p.name}
              </option>
            ))}
          </select>
        </section>

        {/* Pivot Tools */}
        <section
          className="space-y-2 rounded border p-2.5"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold tracking-wider uppercase" style={{ color: 'var(--text-secondary)' }}>
              Pivot &amp; Origin
            </span>
            <button
              type="button"
              onClick={() => onSetGizmoMode(gizmoMode === 'pivot' ? 'rotate' : 'pivot')}
              className={`rounded px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                gizmoMode === 'pivot'
                  ? 'bg-amber-500 text-slate-950'
                  : 'border border-white/10 bg-[#1f2430] text-amber-300 hover:border-amber-400'
              }`}
            >
              {gizmoMode === 'pivot' ? 'Editing Pivot [P]' : 'Edit Pivot [P]'}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => onShiftPivotToMesh('center')}
              className="dcc-btn border border-white/10 text-[11px]"
              style={{ minHeight: '24px' }}
            >
              Center to Mesh
            </button>
            <button
              type="button"
              onClick={() => onShiftPivotToMesh('bottom')}
              className="dcc-btn border border-white/10 text-[11px]"
              style={{ minHeight: '24px' }}
            >
              Bottom Center
            </button>
          </div>
        </section>

        {/* Hinge Axis & Limits */}
        <section
          className="space-y-2 rounded border p-2.5"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="text-[10px] font-semibold tracking-wider uppercase" style={{ color: 'var(--text-secondary)' }}>
            Hinge Axis &amp; Limits
          </div>

          <div className="dcc-seg-group">
            {axisPills.map((pill) => (
              <button
                key={pill.key}
                type="button"
                onClick={() =>
                  onUpdateConstraint(selectedNode.id, { ...c, hingeAxis: pill.key })
                }
                className={`dcc-seg-btn ${c.hingeAxis === pill.key ? 'active' : ''}`}
              >
                {pill.label}
              </button>
            ))}
          </div>

          {c.hingeAxis === 'custom' && (
            <Vec3Row
              label="Custom Axis Vector"
              value={c.customAxis}
              step={0.05}
              onChange={(nextAxis) =>
                onUpdateConstraint(selectedNode.id, { ...c, customAxis: nextAxis })
              }
            />
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <label
              className="flex items-center justify-between rounded border px-2 py-1"
              style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
            >
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Min</span>
              <input
                type="number"
                value={c.minDeg}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (!Number.isNaN(v)) onUpdateConstraint(selectedNode.id, { ...c, minDeg: v });
                }}
                className="w-14 bg-transparent text-right font-mono text-[11px] outline-none"
                style={{ color: 'var(--text-primary)' }}
              />
            </label>
            <label
              className="flex items-center justify-between rounded border px-2 py-1"
              style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
            >
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Max</span>
              <input
                type="number"
                value={c.maxDeg}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (!Number.isNaN(v)) onUpdateConstraint(selectedNode.id, { ...c, maxDeg: v });
                }}
                className="w-14 bg-transparent text-right font-mono text-[11px] outline-none"
                style={{ color: 'var(--text-primary)' }}
              />
            </label>
          </div>

          {c.hingeAxis !== 'free' && (
            <div className="space-y-1 pt-1">
              <div className="flex items-center justify-between text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                <span>Live Hinge Test</span>
                <span className="font-mono text-sky-400">{activeAxisAngle.toFixed(1)} deg</span>
              </div>
              <input
                type="range"
                min={c.minDeg}
                max={c.maxDeg}
                step={0.5}
                value={Math.max(c.minDeg, Math.min(c.maxDeg, activeAxisAngle))}
                onChange={(e) => {
                  const deg = parseFloat(e.target.value);
                  onHingeAngleChange(selectedNode.id, deg, c);
                }}
                className="h-1.5 w-full cursor-pointer accent-blue-500"
              />
            </div>
          )}
        </section>

        {/* Numeric & Scrubbable Transform */}
        <section className="space-y-2.5">
          <Vec3Row
            label="Position (local)"
            value={selectedNode.pos}
            step={0.02}
            onChange={(nextPos) =>
              onTransformChange(selectedNode.id, nextPos, selectedNode.rotDeg, selectedNode.scale)
            }
            onReset={() =>
              onTransformChange(
                selectedNode.id,
                [...selectedNode.restPos],
                selectedNode.rotDeg,
                selectedNode.scale,
              )
            }
          />
          <Vec3Row
            label="Rotation (deg)"
            value={selectedNode.rotDeg}
            step={1}
            onChange={(nextRot) =>
              onTransformChange(selectedNode.id, selectedNode.pos, nextRot, selectedNode.scale)
            }
            onReset={() =>
              onTransformChange(
                selectedNode.id,
                selectedNode.pos,
                [...selectedNode.restRotDeg],
                selectedNode.scale,
              )
            }
          />
          <Vec3Row
            label="Scale"
            value={selectedNode.scale}
            step={0.05}
            onChange={(nextScale) =>
              onTransformChange(selectedNode.id, selectedNode.pos, selectedNode.rotDeg, nextScale)
            }
            onReset={() =>
              onTransformChange(
                selectedNode.id,
                selectedNode.pos,
                selectedNode.rotDeg,
                [...selectedNode.restScale],
              )
            }
          />
        </section>
      </div>

      <div className="border-t p-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
        <button
          type="button"
          onClick={onInsertKeyframe}
          className="w-full rounded py-1.5 font-semibold text-white transition-colors hover:brightness-110"
          style={{ backgroundColor: 'var(--accent)' }}
        >
          Insert Keyframe [K]
        </button>
      </div>
    </aside>
  );
}
