import type { NormalizedPipeline, PipelineBindings, PipelineEdge, PipelineStep } from './definition.ts';

export type FlowchartNodeItem = {
  id: number | null;
  label: string;
  missing?: boolean;
};

export type FlowchartNode = {
  id: string;
  type: PipelineStep['type'];
  subtitle: string;
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
  joinKind: 'none' | 'all' | 'any' | 'all-and-any';
  stopIfDealBreakers: boolean;
  missingBinding: boolean;
  items: FlowchartNodeItem[];
};

export type FlowchartEdge = {
  id: string;
  from: string;
  to: string;
  mode: 'all' | 'any';
  result?: boolean;
  label: string | null;
  path: string;
  labelX: number;
  labelY: number;
};

export type FlowchartLayout = {
  width: number;
  height: number;
  nodes: FlowchartNode[];
  edges: FlowchartEdge[];
};

const CARD_WIDTH = 178;
const COLUMN_GAP = 54;
const ROW_GAP = 20;
const PAD_X = 18;
const PAD_BOTTOM = 24;
const BASE_PAD_TOP = 24;
const LANE_SPACING = 26;

function subtitleFor(step: PipelineStep): string {
  switch (step.type) {
    case 'description-check': return step.source === 'intake' ? 'fallback · intake' : 'check · job page';
    case 'fetch-page': return 'fetch · job page';
    case 'prompt': return 'prompt';
    case 'prompt-array': return 'prompt array · parallel';
    case 'final-score': return 'final score';
  }
}

function joinKindFor(step: PipelineStep): FlowchartNode['joinKind'] {
  const hasAll = step.requires.length > 0;
  const hasAny = step.requiresOneOf.length > 0;
  if (hasAll && hasAny) return 'all-and-any';
  if (hasAny) return 'any';
  if (step.requires.length > 1) return 'all';
  return 'none';
}

function itemsFor(
  step: PipelineStep,
  bindings: PipelineBindings,
  promptTitles: Map<number, string>,
): { items: FlowchartNodeItem[]; missingBinding: boolean } {
  const resolve = (id: number | null): FlowchartNodeItem => {
    if (id === null) return { id: null, label: 'Unbound — pick a Prompt', missing: true };
    return { id, label: promptTitles.get(id) || `Prompt #${id}` };
  };
  if (step.type === 'description-check') {
    const item = resolve(bindings.descriptionCheck);
    return { items: [item], missingBinding: Boolean(item.missing) };
  }
  if (step.type === 'fetch-page') {
    return { items: [{ id: null, label: 'Live or cached page' }, { id: null, label: 'Closed ends the Pipeline' }], missingBinding: false };
  }
  if (step.type === 'final-score') {
    const item = resolve(bindings.finalScore);
    return { items: [item], missingBinding: Boolean(item.missing) };
  }
  if (step.type === 'prompt') {
    const bound = bindings.steps[step.id];
    const item = resolve(typeof bound === 'number' ? bound : null);
    return { items: [item], missingBinding: Boolean(item.missing) };
  }
  const bound = bindings.steps[step.id];
  const ids = Array.isArray(bound) ? bound : [];
  if (!ids.length) {
    return { items: [{ id: null, label: 'Unbound — select Prompts', missing: true }], missingBinding: true };
  }
  return { items: ids.map(id => resolve(id)), missingBinding: false };
}

function roundedOrthogonalPath(points: [number, number][], radius = 8): string {
  if (points.length < 2) return '';
  const cleaned: [number, number][] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const prev = cleaned[cleaned.length - 1]!;
    const curr = points[i]!;
    if (Math.abs(prev[0] - curr[0]) > 0.5 || Math.abs(prev[1] - curr[1]) > 0.5) cleaned.push(curr);
  }
  if (cleaned.length === 2) {
    const [[x1, y1], [x2, y2]] = cleaned as [[number, number], [number, number]];
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  let d = `M ${cleaned[0]![0]} ${cleaned[0]![1]}`;
  for (let i = 1; i < cleaned.length - 1; i++) {
    const [px, py] = cleaned[i - 1]!;
    const [cx, cy] = cleaned[i]!;
    const [nx, ny] = cleaned[i + 1]!;
    const dx1 = cx - px;
    const dy1 = cy - py;
    const dx2 = nx - cx;
    const dy2 = ny - cy;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    const r = Math.min(radius, len1 / 2, len2 / 2);
    const sx = cx - (dx1 / len1) * r;
    const sy = cy - (dy1 / len1) * r;
    const ex = cx + (dx2 / len2) * r;
    const ey = cy + (dy2 / len2) * r;
    d += ` L ${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}`;
  }
  const [lx, ly] = cleaned[cleaned.length - 1]!;
  return `${d} L ${lx} ${ly}`;
}

export function layoutPipelineFlowchart(
  definition: NormalizedPipeline,
  bindings: PipelineBindings,
  prompts: { id: number; title: string }[],
): FlowchartLayout {
  const promptTitles = new Map(prompts.map(prompt => [prompt.id, prompt.title.trim() || 'Untitled Prompt']));
  const layers = new Map<string, number>();

  for (const id of definition.order) {
    const step = definition.byId[id]!;
    const parents = [...step.requires, ...step.requiresOneOf].map(ref => ref.step);
    layers.set(id, parents.length ? Math.max(...parents.map(parent => (layers.get(parent) ?? 0) + 1)) : 0);
  }

  const maxLayer = Math.max(0, ...layers.values());
  const columns: PipelineStep[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const id of definition.order) {
    columns[layers.get(id)!]!.push(definition.byId[id]!);
  }

  const prelimNodes = new Map<string, Omit<FlowchartNode, 'x' | 'y'>>();
  const columnHeights = columns.map(column => {
    let total = 0;
    for (const [index, step] of column.entries()) {
      const { items, missingBinding } = itemsFor(step, bindings, promptTitles);
      const stopIfDealBreakers = (step.type === 'prompt' || step.type === 'prompt-array') && step.stopIfDealBreakers;
      const joinKind = joinKindFor(step);
      const headerHeight = 48;
      const bodyHeight = Math.max(1, items.length) * 30 + 10;
      const footerHeight = stopIfDealBreakers ? 26 : 0;
      const height = headerHeight + bodyHeight + footerHeight;
      prelimNodes.set(step.id, {
        id: step.id,
        type: step.type,
        subtitle: subtitleFor(step),
        layer: layers.get(step.id)!,
        width: CARD_WIDTH,
        height,
        joinKind,
        stopIfDealBreakers,
        missingBinding,
        items,
      });
      total += height + (index > 0 ? ROW_GAP : 0);
    }
    return total;
  });

  const skipEdges = definition.edges.filter(edge => (layers.get(edge.to)! - layers.get(edge.from)!) > 1);
  const topPad = BASE_PAD_TOP + skipEdges.length * LANE_SPACING;
  const maxColumnHeight = Math.max(0, ...columnHeights);

  const nodes: FlowchartNode[] = [];
  const nodeById = new Map<string, FlowchartNode>();

  for (let col = 0; col < columns.length; col++) {
    const column = columns[col]!;
    const x = PAD_X + col * (CARD_WIDTH + COLUMN_GAP);
    let y = topPad + Math.round((maxColumnHeight - columnHeights[col]!) / 2);
    for (const step of column) {
      const prelim = prelimNodes.get(step.id)!;
      const node: FlowchartNode = { ...prelim, x, y };
      nodes.push(node);
      nodeById.set(node.id, node);
      y += node.height + ROW_GAP;
    }
  }

  const outgoing = new Map<string, PipelineEdge[]>();
  const incoming = new Map<string, PipelineEdge[]>();
  for (const edge of definition.edges) {
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    if (!incoming.has(edge.to)) incoming.set(edge.to, []);
    outgoing.get(edge.from)!.push(edge);
    incoming.get(edge.to)!.push(edge);
  }

  for (const [, list] of outgoing) {
    list.sort((a, b) => {
      const aSkip = nodeById.get(a.to)!.layer - nodeById.get(a.from)!.layer > 1 ? 0 : 1;
      const bSkip = nodeById.get(b.to)!.layer - nodeById.get(b.from)!.layer > 1 ? 0 : 1;
      if (aSkip !== bSkip) return aSkip - bSkip;
      return nodeById.get(a.to)!.y - nodeById.get(b.to)!.y;
    });
  }
  for (const [, list] of incoming) {
    list.sort((a, b) => {
      const aSkip = nodeById.get(a.to)!.layer - nodeById.get(a.from)!.layer > 1 ? 0 : 1;
      const bSkip = nodeById.get(b.to)!.layer - nodeById.get(b.from)!.layer > 1 ? 0 : 1;
      if (aSkip !== bSkip) return aSkip - bSkip;
      return nodeById.get(a.from)!.y - nodeById.get(b.from)!.y;
    });
  }

  const anchorY = (node: FlowchartNode, list: PipelineEdge[], edge: PipelineEdge) => {
    const index = list.indexOf(edge);
    if (list.length <= 1) return Math.round(node.y + node.height / 2);
    const top = node.y + Math.min(28, node.height * 0.25);
    const bottom = node.y + node.height - Math.min(28, node.height * 0.25);
    return Math.round(top + ((bottom - top) * index) / (list.length - 1));
  };

  let skipIndex = 0;
  const edges: FlowchartEdge[] = definition.edges.map((edge, index) => {
    const fromNode = nodeById.get(edge.from)!;
    const toNode = nodeById.get(edge.to)!;
    const x1 = fromNode.x + fromNode.width;
    const y1 = anchorY(fromNode, outgoing.get(edge.from)!, edge);
    const x2 = toNode.x;
    const y2 = anchorY(toNode, incoming.get(edge.to)!, edge);
    const label = edge.result === undefined ? null : String(edge.result);
    const spansColumns = toNode.layer - fromNode.layer > 1;

    if (spansColumns) {
      const laneY = Math.max(16, topPad - 18 - skipIndex * LANE_SPACING);
      skipIndex++;
      const exitX = x1 + 16;
      const enterX = x2 - 16;
      const points: [number, number][] = [
        [x1, y1],
        [exitX, y1],
        [exitX, laneY],
        [enterX, laneY],
        [enterX, y2],
        [x2, y2],
      ];
      return {
        id: `${edge.from}->${edge.to}:${index}`,
        from: edge.from,
        to: edge.to,
        mode: edge.mode,
        ...(edge.result === undefined ? {} : { result: edge.result }),
        label,
        path: roundedOrthogonalPath(points),
        labelX: Math.round((exitX + enterX) / 2),
        labelY: laneY,
      };
    }

    const midX = Math.round((x1 + x2) / 2);
    const points: [number, number][] = Math.abs(y1 - y2) <= 1
      ? [[x1, y1], [x2, y2]]
      : [[x1, y1], [midX, y1], [midX, y2], [x2, y2]];
    return {
      id: `${edge.from}->${edge.to}:${index}`,
      from: edge.from,
      to: edge.to,
      mode: edge.mode,
      ...(edge.result === undefined ? {} : { result: edge.result }),
      label,
      path: roundedOrthogonalPath(points),
      labelX: midX,
      labelY: Math.round((y1 + y2) / 2),
    };
  });

  const width = PAD_X * 2 + (maxLayer + 1) * CARD_WIDTH + maxLayer * COLUMN_GAP;
  const height = topPad + maxColumnHeight + PAD_BOTTOM;

  return { width, height, nodes, edges };
}
