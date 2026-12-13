import type { RoadNode, RoadSegment } from '../../types/protocol';
import { measureRoadSegment, round2 } from '../graph/segmentCurve';
import { sampleCenterline } from './centerline';
import { analyzeSectionCurvature } from './curvatureSafety';
import type { RoadSection, ShapeOperationResult, SlopeSectionOptions } from './types';

export const MAX_RECOMMENDED_SLOPE_PCT = 22;

function measureSectionMaxSlopePct(
  nodes: readonly RoadNode[],
  segments: readonly RoadSegment[],
  segmentIds: readonly string[],
): number {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const segMap = new Map(segments.map((s) => [s.id, s]));
  let peak = 0;
  for (const sid of segmentIds) {
    const seg = segMap.get(sid);
    if (!seg) continue;
    const a = nodeMap.get(seg.a);
    const b = nodeMap.get(seg.b);
    if (!a || !b) continue;
    const m = measureRoadSegment(a, b, seg, nodes, segments);
    if (m.maxSlopePct > peak) peak = m.maxSlopePct;
  }
  return peak;
}

function measureSectionLength3D(
  section: RoadSection,
  nodes: readonly RoadNode[],
  segments: readonly RoadSegment[],
): number {
  const samples = sampleCenterline(
    { nodeIds: section.nodeIds, segmentIds: section.segmentIds, nodes, segments },
    1.5,
    (5 * Math.PI) / 180,
  );
  return samples.length > 0 ? samples[samples.length - 1]!.s : section.length;
}

/**
 * Network Multitool Slope Mode: redistributes intermediate node elevations along horizontal
 * arc length between Start and End nodes to achieve the minimum possible peak grade.
 */
export function slopeSection(
  nodes: readonly RoadNode[],
  segments: readonly RoadSegment[],
  section: RoadSection,
  options: SlopeSectionOptions = {},
): ShapeOperationResult {
  const profile = options.profile ?? 'linear';
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const segMap = new Map(segments.map((s) => [s.id, s]));
  const beforeMaxSlopePct = measureSectionMaxSlopePct(nodes, segments, section.segmentIds);
  const nodeA = nodeMap.get(section.startNodeId);
  const nodeB = nodeMap.get(section.endNodeId);

  if (!nodeA || !nodeB) {
    return {
      allowed: false,
      blockedReason: 'Start or end node does not exist.',
      warnings: [],
      nodes: [...nodes],
      segments: [...segments],
      affectedNodeIds: [...section.nodeIds],
      affectedSegmentIds: [...section.segmentIds],
      minRadius: Infinity,
      maxSlopePct: beforeMaxSlopePct,
      beforeMaxSlopePct,
      length: section.length,
      violations: [],
      handles: [],
    };
  }

  const slopeModeValue = profile === 'smooth' ? ('pchip_smooth' as const) : ('straight_slope' as const);

  // Single-segment selection: only applicable when leveling an explicit curve control's Y bulge
  if (section.nodeIds.length < 3) {
    const singleSeg = section.segmentIds.length === 1 ? segMap.get(section.segmentIds[0]!) : undefined;
    const midY = Math.max(0, round2((nodeA.y + nodeB.y) * 0.5));
    if (singleSeg?.kind === 'curve' && singleSeg.control && Math.abs(singleSeg.control.y - midY) > 0.05) {
      const nextNodes = nodes.map((n) => ({ ...n }));
      const nextSegments = segments.map((s) =>
        s.id === singleSeg.id
          ? {
              ...s,
              slopeMode: slopeModeValue,
              control: s.control ? { ...s.control, y: midY } : undefined,
            }
          : { ...s },
      );
      const maxSlopePct = measureSectionMaxSlopePct(nextNodes, nextSegments, section.segmentIds);
      const safety = analyzeSectionCurvature(nextNodes, nextSegments, section.segmentIds);
      const warnings: string[] = [];
      if (maxSlopePct > MAX_RECOMMENDED_SLOPE_PCT) {
        warnings.push(
          `Min grade ${maxSlopePct.toFixed(1)}% still exceeds ${MAX_RECOMMENDED_SLOPE_PCT}% — pick Start/End nodes further apart for a gentler ramp.${
            options.anarchyEnabled ? ' (Anarchy warning only)' : ''
          }`,
        );
      }
      return {
        allowed: true,
        warnings,
        nodes: nextNodes,
        segments: nextSegments,
        affectedNodeIds: [...section.nodeIds],
        affectedSegmentIds: [...section.segmentIds],
        minRadius: safety.minRadius,
        maxSlopePct,
        beforeMaxSlopePct,
        length: measureSectionLength3D(section, nextNodes, nextSegments),
        violations: [],
        handles: [],
      };
    }

    return {
      allowed: false,
      blockedReason: 'Pick Start and End nodes with at least 1 interior node between them to distribute slope.',
      warnings: [],
      nodes: [...nodes],
      segments: [...segments],
      affectedNodeIds: [...section.nodeIds],
      affectedSegmentIds: [...section.segmentIds],
      minRadius: Infinity,
      maxSlopePct: beforeMaxSlopePct,
      beforeMaxSlopePct,
      length: section.length,
      violations: [],
      handles: [],
    };
  }

  // Cumulative horizontal XZ arc length at each node in the section
  const cumHoriz: number[] = [0];
  for (let i = 0; i < section.segmentIds.length; i++) {
    const seg = segMap.get(section.segmentIds[i]!);
    const fromId = section.nodeIds[i]!;
    const toId = section.nodeIds[i + 1]!;
    let horizSpan = 0;
    if (seg) {
      const pts = sampleCenterline(
        { segment: seg, nodes, segments, reversed: seg.a !== fromId },
        1.5,
        (5 * Math.PI) / 180,
      );
      if (pts.length >= 2) {
        for (let k = 1; k < pts.length; k++) {
          horizSpan += Math.hypot(pts[k]!.x - pts[k - 1]!.x, pts[k]!.z - pts[k - 1]!.z);
        }
      } else {
        const na = nodeMap.get(fromId);
        const nb = nodeMap.get(toId);
        if (na && nb) horizSpan = Math.hypot(nb.x - na.x, nb.z - na.z);
      }
    }
    cumHoriz.push(cumHoriz[cumHoriz.length - 1]! + horizSpan);
  }

  const nLen = section.nodeIds.length;
  const totalHoriz = cumHoriz[nLen - 1]!;
  const yStart = nodeA.y;
  const yEnd = nodeB.y;
  const newYById = new Map<string, number>();

  for (let i = 1; i < nLen - 1; i++) {
    const u = totalHoriz > 1e-4 ? cumHoriz[i]! / totalHoriz : i / (nLen - 1);
    const w = profile === 'smooth' ? 0.65 * u + 0.35 * (u * u * (3 - 2 * u)) : u;
    const targetY = Math.max(0, round2(yStart + (yEnd - yStart) * w));
    newYById.set(section.nodeIds[i]!, targetY);
  }

  const nextNodes = nodes.map((n) => {
    const nextY = newYById.get(n.id);
    return nextY === undefined ? { ...n } : { ...n, y: nextY };
  });
  const nextNodeMap = new Map(nextNodes.map((n) => [n.id, n]));
  const segSet = new Set(section.segmentIds);
  const nextSegments = segments.map((s) => {
    if (!segSet.has(s.id)) return { ...s };
    if (!s.control) {
      return { ...s, slopeMode: slopeModeValue };
    }
    const na = nextNodeMap.get(s.a)!;
    const nb = nextNodeMap.get(s.b)!;
    return {
      ...s,
      slopeMode: slopeModeValue,
      control: {
        ...s.control,
        y: Math.max(0, round2((na.y + nb.y) * 0.5)),
      },
    };
  });

  const maxSlopePct = measureSectionMaxSlopePct(nextNodes, nextSegments, section.segmentIds);
  const safety = analyzeSectionCurvature(nextNodes, nextSegments, section.segmentIds);
  const warnings: string[] = [];
  if (maxSlopePct > MAX_RECOMMENDED_SLOPE_PCT) {
    warnings.push(
      `Min grade ${maxSlopePct.toFixed(1)}% still exceeds ${MAX_RECOMMENDED_SLOPE_PCT}% — pick Start/End nodes further apart for a gentler ramp.${
        options.anarchyEnabled ? ' (Anarchy warning only)' : ''
      }`,
    );
  }
  if (section.hasInteriorSpawnOrBase) {
    warnings.push('Interior Spawn/Base node elevation will be adjusted to match the slope.');
  }

  return {
    allowed: true,
    warnings,
    nodes: nextNodes,
    segments: nextSegments,
    affectedNodeIds: [...section.nodeIds],
    affectedSegmentIds: [...section.segmentIds],
    minRadius: safety.minRadius,
    maxSlopePct,
    beforeMaxSlopePct,
    length: measureSectionLength3D(section, nextNodes, nextSegments),
    violations: [],
    handles: [],
  };
}
