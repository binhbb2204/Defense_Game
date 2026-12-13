import { useEffect, useMemo, useRef, useState } from 'react';
import type { StudioNodeInfo } from '../StudioTypes';

export interface HierarchyOutlinerProps {
  nodes: StudioNodeInfo[];
  selectedId: string | null;
  trackNames: Set<string>;
  onSelect: (id: string) => void;
  onFocusNode: (id: string) => void;
  onReparent: (childId: string, newParentId: string) => void;
  onToggleVisibility: (id: string, visible: boolean) => void;
  onAddTrack: (nodeName: string) => void;
}

type OutlinerFilter = 'all' | 'gun' | 'crew' | 'keys';

function NodeKindIcon({ kind }: { kind: StudioNodeInfo['kind'] }) {
  if (kind === 'bone') {
    return (
      <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-sky-400" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="4" cy="12" r="2" />
        <circle cx="12" cy="4" r="2" />
        <path d="M5.5 10.5 L10.5 5.5" />
      </svg>
    );
  }
  if (kind === 'skinned') {
    return (
      <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-indigo-400" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="3" y="3" width="10" height="10" rx="2" />
        <circle cx="8" cy="8" r="2" />
      </svg>
    );
  }
  if (kind === 'mesh') {
    return (
      <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-amber-300" fill="none" stroke="currentColor" strokeWidth="1.5">
        <polygon points="8,2 14,5.5 14,11 8,14.5 2,11 2,5.5" />
        <path d="M8,2 L8,14.5 M2,5.5 L14,5.5" strokeOpacity="0.65" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M2 5.5 L8 2.5 L14 5.5 L14 11.5 L8 14.5 L2 11.5 Z" />
    </svg>
  );
}

function EyeIcon({ visible }: { visible: boolean }) {
  return visible ? (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M1.5 8 C3.5 4.5 12.5 4.5 14.5 8 C12.5 11.5 3.5 11.5 1.5 8 Z" />
      <circle cx="8" cy="8" r="1.8" fill="currentColor" />
    </svg>
  ) : (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 opacity-45" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M2 2 L14 14" />
      <path d="M2.5 8 C4.5 5 11.5 5 13.5 8" />
    </svg>
  );
}

function FocusCrosshairIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="8" cy="8" r="4" />
      <path d="M8 1.5v2.2M8 12.3v2.2M1.5 8h2.2M12.3 8h2.2" />
    </svg>
  );
}

function defaultRigCollapsedSet(nodes: StudioNodeInfo[]): Set<string> {
  const next = new Set<string>();
  for (const n of nodes) {
    if (/^(Soldier_Rig_|mixamorigHips)/i.test(n.name) && n.childIds.length > 0) {
      next.add(n.id);
    }
  }
  return next;
}

export function HierarchyOutliner({
  nodes,
  selectedId,
  trackNames,
  onSelect,
  onFocusNode,
  onReparent,
  onToggleVisibility,
  onAddTrack,
}: HierarchyOutlinerProps) {
  const [query, setQuery] = useState('');
  const [filterMode, setFilterMode] = useState<OutlinerFilter>('all');
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => defaultRigCollapsedSet(nodes));
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const prevModelSigRef = useRef<string>('');

  // Auto-collapse heavy crew bone trees when a model is newly loaded
  useEffect(() => {
    const sig = `${nodes.length}:${nodes[0]?.id ?? ''}:${nodes[1]?.id ?? ''}`;
    if (sig !== prevModelSigRef.current) {
      prevModelSigRef.current = sig;
      setCollapsedIds(defaultRigCollapsedSet(nodes));
    }
  }, [nodes]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, StudioNodeInfo>();
    for (const n of nodes) m.set(n.id, n);
    return m;
  }, [nodes]);

  const crewNodeIds = useMemo(() => {
    const s = new Set<string>();
    for (const n of nodes) {
      let cur: StudioNodeInfo | undefined = n;
      while (cur) {
        if (/^(Soldier_Rig_|mixamorig)/i.test(cur.name)) {
          s.add(n.id);
          break;
        }
        cur = cur.parentId ? nodeMap.get(cur.parentId) : undefined;
      }
    }
    return s;
  }, [nodes, nodeMap]);

  const visibleNodes = useMemo(() => {
    const q = query.trim().toLowerCase();
    const isFlatFiltered = q.length > 0 || filterMode !== 'all';

    if (isFlatFiltered) {
      return nodes.filter((n) => {
        if (q && !n.name.toLowerCase().includes(q)) return false;
        if (filterMode === 'gun' && crewNodeIds.has(n.id)) return false;
        if (filterMode === 'crew' && !crewNodeIds.has(n.id)) return false;
        if (filterMode === 'keys' && !trackNames.has(n.name)) return false;
        return true;
      });
    }

    const out: StudioNodeInfo[] = [];
    for (const n of nodes) {
      let curParent = n.parentId;
      let hiddenByCollapse = false;
      while (curParent) {
        if (collapsedIds.has(curParent)) {
          hiddenByCollapse = true;
          break;
        }
        curParent = nodeMap.get(curParent)?.parentId ?? null;
      }
      if (!hiddenByCollapse) out.push(n);
    }
    return out;
  }, [nodes, query, filterMode, collapsedIds, nodeMap, crewNodeIds, trackNames]);

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const isFlat = query.trim().length > 0 || filterMode !== 'all';

  return (
    <aside
      className="flex h-full w-64 shrink-0 flex-col border-r text-xs select-none"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderColor: 'var(--border-subtle)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between border-b px-2.5 py-2"
        style={{
          backgroundColor: 'var(--bg-header)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold tracking-wider uppercase" style={{ color: 'var(--text-secondary)' }}>
            Hierarchy
          </span>
          <span
            className="rounded px-1.5 py-0.5 font-mono text-[10px]"
            style={{ backgroundColor: 'var(--bg-input)', color: 'var(--accent)' }}
          >
            {visibleNodes.length}/{nodes.length}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setCollapsedIds(new Set())}
            className="rounded px-1.5 py-0.5 text-[10px] transition-colors hover:bg-white/[0.06]"
            style={{ color: 'var(--text-secondary)' }}
            title="Expand all nodes"
          >
            Expand
          </button>
          <button
            type="button"
            onClick={() => setCollapsedIds(defaultRigCollapsedSet(nodes))}
            className="rounded px-1.5 py-0.5 text-[10px] transition-colors hover:bg-white/[0.06]"
            style={{ color: 'var(--text-secondary)' }}
            title="Collapse crew skeletons"
          >
            Collapse
          </button>
        </div>
      </div>

      {/* Search + Quick Filter Pills */}
      <div className="space-y-1.5 border-b p-2" style={{ borderColor: 'var(--border-subtle)' }}>
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter parts / bones..."
          className="w-full rounded border px-2 py-1 text-xs outline-none focus:border-blue-500"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        />
        <div className="dcc-seg-group">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'gun', label: 'Gun' },
              { id: 'crew', label: 'Crew' },
              { id: 'keys', label: 'Keys' },
            ] as Array<{ id: OutlinerFilter; label: string }>
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilterMode(f.id)}
              className={`dcc-seg-btn ${filterMode === f.id ? 'active' : ''}`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tree List */}
      <div className="flex-1 overflow-y-auto py-1">
        {visibleNodes.map((node) => {
          const isSelected = node.id === selectedId;
          const isDropTarget = node.id === dropTargetId && draggedId !== node.id;
          const hasChildren = node.childIds.length > 0;
          const isCollapsed = collapsedIds.has(node.id);
          const hasTrack = trackNames.has(node.name);
          const indentPx = isFlat ? 8 : Math.min(node.depth, 8) * 12 + 6;

          return (
            <div
              key={node.id}
              draggable={node.depth > 0}
              onDragStart={(e) => {
                setDraggedId(node.id);
                e.dataTransfer.setData('text/plain', node.id);
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => {
                setDraggedId(null);
                setDropTargetId(null);
              }}
              onDragOver={(e) => {
                if (!draggedId || draggedId === node.id) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dropTargetId !== node.id) setDropTargetId(node.id);
              }}
              onDragLeave={() => {
                if (dropTargetId === node.id) setDropTargetId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const childId = e.dataTransfer.getData('text/plain') || draggedId;
                setDraggedId(null);
                setDropTargetId(null);
                if (childId && childId !== node.id) {
                  onReparent(childId, node.id);
                }
              }}
              onClick={() => onSelect(node.id)}
              onDoubleClick={() => {
                onSelect(node.id);
                onFocusNode(node.id);
              }}
              style={{
                paddingLeft: `${indentPx}px`,
                backgroundColor: isDropTarget
                  ? 'var(--accent-subtle)'
                  : isSelected
                    ? 'var(--bg-active)'
                    : undefined,
                color: isSelected ? '#ffffff' : 'var(--text-secondary)',
              }}
              className={`group flex cursor-pointer items-center gap-1 pr-2 py-1 transition-colors hover:bg-white/[0.04] ${
                isDropTarget ? 'ring-1 ring-blue-500' : ''
              }`}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (hasChildren && !isFlat) toggleCollapse(node.id);
                }}
                className={`flex h-4 w-4 shrink-0 items-center justify-center opacity-70 hover:opacity-100 ${
                  hasChildren && !isFlat ? 'opacity-100' : 'pointer-events-none opacity-0'
                }`}
                title={isCollapsed ? 'Expand' : 'Collapse'}
              >
                <svg
                  viewBox="0 0 12 12"
                  className={`h-2.5 w-2.5 transition-transform ${isCollapsed ? '-rotate-90' : ''}`}
                  fill="currentColor"
                >
                  <path d="M2 4 L6 8.5 L10 4 Z" />
                </svg>
              </button>

              <NodeKindIcon kind={node.kind} />

              <span className="min-w-0 flex-1 truncate font-medium" title={node.name}>
                {node.name}
              </span>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect(node.id);
                  onFocusNode(node.id);
                }}
                title="Focus camera on part (double-click)"
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded opacity-0 transition-opacity hover:bg-white/10 hover:text-white group-hover:opacity-100"
              >
                <FocusCrosshairIcon />
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onAddTrack(node.name);
                }}
                title={hasTrack ? 'Track active in timeline' : 'Add animation track'}
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded text-[11px] font-bold transition-opacity ${
                  hasTrack
                    ? 'bg-blue-500/25 text-blue-300 opacity-100'
                    : 'opacity-0 hover:bg-white/10 hover:text-blue-300 group-hover:opacity-100'
                }`}
              >
                +
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleVisibility(node.id, !node.visible);
                }}
                title={node.visible ? 'Hide part' : 'Show part'}
                className="flex h-4 w-4 shrink-0 items-center justify-center opacity-70 hover:opacity-100"
              >
                <EyeIcon visible={node.visible} />
              </button>
            </div>
          );
        })}
      </div>

      <div
        className="border-t px-2.5 py-1.5 text-[10px]"
        style={{
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        Drag node onto parent to attach | Double-click to focus
      </div>
    </aside>
  );
}
