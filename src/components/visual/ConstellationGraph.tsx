import {
  forwardRef,
  memo,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  BaseEdge,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ViewportPortal,
  getStraightPath,
  useEdgesState,
  useNodesState,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import type {
  ConstellationEdge,
  ConstellationModel,
  ConstellationNode,
  ConstellationNodeKind,
  ConstellationVisualKind,
} from "../../domain/constellation";
import {
  CONSTELLATION_NODE_SIZE,
  CONSTELLATION_SECTORS,
  CONSTELLATION_WORLD,
  constellationRendererEdgeId,
  constellationTopologyKey,
  isConstellationAnchorPosition,
  layoutConstellation,
  sectorCenterWorld,
  sectorForWorldPosition,
  type ConstellationWorldPosition,
} from "./constellationGraphLayout";
import "@xyflow/react/dist/style.css";
import "../../styles/constellation-graph.css";

const SEMANTIC_KINDS = new Set<ConstellationNodeKind>([
  "mission",
  "attempt",
  "gap",
  "intervention",
  "artifact",
  "quest",
  "portal",
]);

const FLOW_ARIA_LABEL_CONFIG = {
  "controls.ariaLabel": "Constellation controls",
  "controls.fitView.ariaLabel": "Fit constellation to view",
  "controls.interactive.ariaLabel": "Toggle constellation interaction",
  "controls.zoomIn.ariaLabel": "Zoom in on constellation",
  "controls.zoomOut.ariaLabel": "Zoom out of constellation",
};

const FLOW_DEFAULT_EDGE_OPTIONS = {
  animated: false,
  reconnectable: false,
  selectable: true,
  type: "constellation-line" as const,
};

const FLOW_NODE_EXTENT = [[0, 0], [CONSTELLATION_WORLD.width, CONSTELLATION_WORLD.height]] as [[number, number], [number, number]];
const FLOW_TRANSLATE_EXTENT = [[-320, -220], [CONSTELLATION_WORLD.width + 320, CONSTELLATION_WORLD.height + 220]] as [[number, number], [number, number]];

const kindLabels: Record<ConstellationNodeKind, string> = {
  mission: "Mission planet",
  attempt: "Teach-back star",
  evidence: "Evidence star",
  gap: "Practice gap",
  intervention: "Intervention planet",
  artifact: "Passport comet",
  quest: "Next quest",
  portal: "Twin portal",
};

export interface ConstellationViewportMetrics {
  datasetNodes: number;
  graphStateNodes: number;
  datasetRelationships: number;
  graphStateRelationships: number;
  missingNodes: number;
  missingRelationships: number;
  orphanRelationships: number;
  duplicateNodeIds: number;
  duplicateEdgeIds: number;
  viewportNodes: number;
  viewportEdges: number;
}

export interface ConstellationGraphHandle {
  focusNode(nodeId: string): void;
  focusSector(sectorId: string): void;
  fitView(): void;
}

export interface ConstellationGraphProps {
  model: ConstellationModel;
  surface: "workspace" | "lab";
  selectedNodeId?: string;
  selectedEdgeId?: string;
  focusMode?: boolean;
  reducedMotion?: boolean;
  showControls?: boolean;
  showRings?: boolean;
  onNodeSelect?: (node: ConstellationNode) => void;
  onEdgeSelect?: (edgeId: string, edge: ConstellationEdge) => void;
  onClearSelection?: () => void;
  onNodeDragStop?: (node: ConstellationNode) => void;
  onMetricsChange?: (metrics: ConstellationViewportMetrics) => void;
  children?: ReactNode;
  className?: string;
}

type GraphNodeData = {
  record: ConstellationNode;
  related: boolean;
  linked: boolean;
  dimmed: boolean;
  selected: boolean;
  sector: string;
  onSelect: (node: ConstellationNode) => void;
};

type GraphNode = Node<GraphNodeData, "constellation-glyph">;

type GraphEdgeData = {
  edge: ConstellationEdge;
  sourceLabel: string;
  targetLabel: string;
  related: boolean;
  selected: boolean;
  particle: boolean;
  reducedMotion: boolean;
  semantic: boolean;
  teachBack: boolean;
};

type GraphEdge = Edge<GraphEdgeData, "constellation-line">;

function visualKind(node: ConstellationNode): ConstellationVisualKind {
  if (node.kind === "attempt" || node.kind === "quest") return "star";
  return node.visual ?? "star";
}

function stateLabel(node: ConstellationNode) {
  switch (node.state) {
    case "current": return "current mission";
    case "captured": return "captured";
    case "hypothesis": return "hypothesis — needs your decision";
    case "upcoming": return "up next";
    case "supported": return "supported evidence";
    case "partial": return "partial evidence";
    case "unsupported": return "unresolved evidence";
    case "confirmed": return "confirmed memory";
    case "corrected": return "corrected wording";
    case "repaired": return "repaired";
    case "dismissed": return "dismissed — not retrieved";
    case "forgotten": return "forgotten — not searchable";
    case "stale": return "stale";
    case "available": return "available action";
    case "locked": return "locked — reason shown below";
    case "pending": return "pending";
    case "ready": return "ready";
    case "failed": return "failed — memory remains separate";
    case "memory-present": return "memory present";
    case "memory-deleted": return "memory deleted";
    default: return node.state;
  }
}

function positionForFlow(position: ConstellationWorldPosition) {
  return {
    x: position.x - CONSTELLATION_NODE_SIZE / 2,
    y: position.y - CONSTELLATION_NODE_SIZE / 2,
  };
}

function selectedNeighborhood(model: ConstellationModel, selectedNodeId?: string, selectedEdgeId?: string) {
  const related = new Set<string>();
  if (selectedNodeId) {
    related.add(selectedNodeId);
    model.edges.forEach((edge) => {
      if (edge.from === selectedNodeId || edge.to === selectedNodeId) {
        related.add(edge.from);
        related.add(edge.to);
      }
    });
  }
  if (selectedEdgeId) {
    const edge = model.edges.find((candidate, index) => constellationRendererEdgeId(candidate, index) === selectedEdgeId);
    if (edge) {
      related.add(edge.from);
      related.add(edge.to);
    }
  }
  return related;
}

function edgeIsTeachBack(edge: ConstellationEdge, nodesById: Map<string, ConstellationNode>) {
  return nodesById.get(edge.from)?.kind === "attempt" || nodesById.get(edge.to)?.kind === "attempt";
}

const GlyphNode = memo(function GlyphNode({ data, selected }: NodeProps<GraphNode>) {
  const { record, related, linked, dimmed, onSelect, sector } = data;
  const label = `${kindLabels[record.kind]}: ${record.label}. ${stateLabel(record)}. Sector: ${sector}.`;
  return (
    <>
      <Handle aria-hidden="true" className="constellation-graph__handle" id="target" isConnectable={false} position={Position.Top} type="target" />
      <button
        aria-label={label}
        aria-pressed={selected || data.selected}
        className={`constellation-graph__glyph constellation-graph__glyph--${record.state} constellation-graph__glyph--${record.kind}${related ? " constellation-graph__glyph--related" : ""}${linked ? " constellation-graph__glyph--linked" : ""}${dimmed ? " constellation-graph__glyph--dimmed" : ""}${selected || data.selected ? " constellation-graph__glyph--selected" : ""}`}
        onClick={(event) => {
          event.stopPropagation();
          onSelect(record);
        }}
        title={label}
        type="button"
      >
        <span aria-hidden="true" className={`constellation-graph__visual constellation-graph__visual--${visualKind(record)}`} />
      </button>
      <Handle aria-hidden="true" className="constellation-graph__handle" id="source" isConnectable={false} position={Position.Bottom} type="source" />
    </>
  );
});

const LineEdge = memo(function LineEdge({ id, sourceX, sourceY, targetX, targetY, data }: EdgeProps<GraphEdge>) {
  const [path] = getStraightPath({ sourceX, sourceY, targetX, targetY });
  return (
    <>
      <BaseEdge
        className={`constellation-graph__edge${data?.related ? " constellation-graph__edge--related" : ""}${data?.semantic ? " constellation-graph__edge--semantic" : ""}${data?.teachBack ? " constellation-graph__edge--teach-back" : ""}${data?.selected ? " constellation-graph__edge--selected" : ""}`}
        id={id}
        interactionWidth={12}
        path={path}
      />
      {data?.selected ? <title>{`${data.sourceLabel} ${data.edge.label} ${data.targetLabel}`}</title> : null}
      {data?.particle && !data.reducedMotion ? (
        <circle className="constellation-graph__particle" r="2.5">
          <animateMotion dur="1.5s" path={path} repeatCount="1" />
        </circle>
      ) : null}
    </>
  );
});

const nodeTypes = { "constellation-glyph": GlyphNode };
const edgeTypes = { "constellation-line": LineEdge };

function NavigationRings() {
  return (
    <ViewportPortal>
      <svg aria-hidden="true" className="constellation-graph__rings" height={CONSTELLATION_WORLD.height} viewBox={`0 0 ${CONSTELLATION_WORLD.width} ${CONSTELLATION_WORLD.height}`} width={CONSTELLATION_WORLD.width}>
        <g className="constellation-graph__ring-lines" fill="none">
          <circle cx={CONSTELLATION_WORLD.center.x} cy={CONSTELLATION_WORLD.center.y} r="180" />
          <circle cx={CONSTELLATION_WORLD.center.x} cy={CONSTELLATION_WORLD.center.y} r="330" />
          <circle cx={CONSTELLATION_WORLD.center.x} cy={CONSTELLATION_WORLD.center.y} r="500" />
          {CONSTELLATION_SECTORS.map((sector) => {
            const end = sectorCenterWorld(sector);
            const dx = end.x - CONSTELLATION_WORLD.center.x;
            const dy = end.y - CONSTELLATION_WORLD.center.y;
            const length = Math.hypot(dx, dy) || 1;
            return <line key={sector.id} x1={CONSTELLATION_WORLD.center.x} x2={CONSTELLATION_WORLD.center.x + (dx / length) * 500} y1={CONSTELLATION_WORLD.center.y} y2={CONSTELLATION_WORLD.center.y + (dy / length) * 500} />;
          })}
        </g>
      </svg>
    </ViewportPortal>
  );
}

function deferFitView(instance: ReactFlowInstance<GraphNode, GraphEdge>, padding: number) {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => instance.fitView({ padding, maxZoom: 1.3, minZoom: .08 }));
  });
}

function subscribeToReducedMotion(onChange: () => void) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (query.addEventListener) query.addEventListener("change", onChange);
  else query.addListener?.(onChange);
  return () => {
    if (query.removeEventListener) query.removeEventListener("change", onChange);
    else query.removeListener?.(onChange);
  };
}

function reducedMotionSnapshot() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function reducedMotionServerSnapshot() {
  return false;
}

function graphIntegrity(model: ConstellationModel, graphNodes: GraphNode[], edges: GraphEdge[]): Omit<ConstellationViewportMetrics, "viewportNodes" | "viewportEdges"> {
  const datasetNodeIds = new Set(model.nodes.map((node) => node.id));
  const graphNodeIds = new Set(graphNodes.map((node) => node.id));
  const edgeRendererIds = new Set(edges.map((edge) => edge.id));
  const datasetOrphans = model.edges.filter((edge) => !datasetNodeIds.has(edge.from) || !datasetNodeIds.has(edge.to)).length;
  const graphOrphans = edges.filter((edge) => !graphNodeIds.has(edge.source) || !graphNodeIds.has(edge.target)).length;
  return {
    datasetNodes: model.nodes.length,
    graphStateNodes: graphNodes.length,
    datasetRelationships: model.edges.length,
    graphStateRelationships: edges.length,
    missingNodes: model.nodes.filter((node) => !graphNodeIds.has(node.id)).length,
    missingRelationships: Math.max(0, model.edges.length - edges.length),
    orphanRelationships: Math.max(datasetOrphans, graphOrphans),
    duplicateNodeIds: graphNodes.length - graphNodeIds.size,
    duplicateEdgeIds: edges.length - edgeRendererIds.size,
  };
}

export const ConstellationGraph = forwardRef<ConstellationGraphHandle, ConstellationGraphProps>(function ConstellationGraph({
  model,
  surface,
  selectedNodeId,
  selectedEdgeId,
  focusMode = false,
  reducedMotion = false,
  showControls = true,
  showRings = true,
  onNodeSelect,
  onEdgeSelect,
  onClearSelection,
  onNodeDragStop,
  onMetricsChange,
  children,
  className,
}, ref) {
  const flowRootRef = useRef<HTMLDivElement | null>(null);
  const flowRef = useRef<ReactFlowInstance<GraphNode, GraphEdge> | null>(null);
  const layout = useMemo(() => layoutConstellation(model), [model]);
  const nodesById = useMemo(() => new Map(model.nodes.map((node) => [node.id, node])), [model.nodes]);
  const relatedIds = useMemo(() => selectedNeighborhood(model, selectedNodeId, selectedEdgeId), [model, selectedEdgeId, selectedNodeId]);
  const linkedIds = useMemo(() => new Set(model.edges.flatMap((edge) => [edge.from, edge.to])), [model.edges]);
  const systemReducedMotion = useSyncExternalStore(subscribeToReducedMotion, reducedMotionSnapshot, reducedMotionServerSnapshot);
  const effectiveReducedMotion = reducedMotion || systemReducedMotion;
  const initialNodes = useMemo<GraphNode[]>(() => model.nodes.map((record) => {
    const worldPosition = layout.get(record.id) ?? CONSTELLATION_WORLD.center;
    const sector = isConstellationAnchorPosition(worldPosition) ? undefined : sectorForWorldPosition(worldPosition);
    return {
      ariaLabel: `${kindLabels[record.kind]}: ${record.label}`,
      data: {
        dimmed: focusMode && Boolean(selectedNodeId || selectedEdgeId) && !relatedIds.has(record.id),
        linked: linkedIds.has(record.id),
        onSelect: onNodeSelect ?? (() => undefined),
        record,
        related: relatedIds.has(record.id),
        sector: sector?.label ?? "Mission anchor",
        selected: record.id === selectedNodeId,
      },
      draggable: true,
      extent: FLOW_NODE_EXTENT,
      id: record.id,
      initialHeight: CONSTELLATION_NODE_SIZE,
      initialWidth: CONSTELLATION_NODE_SIZE,
      position: positionForFlow(worldPosition),
      selectable: true,
      sourcePosition: Position.Bottom,
      targetPosition: Position.Top,
      type: "constellation-glyph",
    };
  }), [focusMode, layout, linkedIds, model.nodes, onNodeSelect, relatedIds, selectedEdgeId, selectedNodeId]);
  const [nodes, , onNodesChange] = useNodesState<GraphNode>(initialNodes);
  const initialEdges = useMemo<GraphEdge[]>(() => model.edges.flatMap((edge, index) => {
    const source = nodesById.get(edge.from);
    const target = nodesById.get(edge.to);
    if (!source || !target) return [];
    const id = constellationRendererEdgeId(edge, index);
    return [{
      ariaLabel: `${source.label} ${edge.label} ${target.label}`,
      data: {
        edge,
        particle: id === selectedEdgeId,
        reducedMotion: effectiveReducedMotion,
        related: relatedIds.has(edge.from) && relatedIds.has(edge.to),
        selected: id === selectedEdgeId,
        semantic: SEMANTIC_KINDS.has(source.kind) || SEMANTIC_KINDS.has(target.kind),
        sourceLabel: source.label,
        targetLabel: target.label,
        teachBack: edgeIsTeachBack(edge, nodesById),
      },
      id,
      interactionWidth: 12,
      reconnectable: false,
      selectable: true,
      source: edge.from,
      sourceHandle: "source",
      target: edge.to,
      targetHandle: "target",
      type: "constellation-line",
    }];
  }), [effectiveReducedMotion, model.edges, nodesById, relatedIds, selectedEdgeId]);
  const [edges, , onEdgesChange] = useEdgesState<GraphEdge>(initialEdges);
  const [viewportMetrics, setViewportMetrics] = useState<ConstellationViewportMetrics>(() => ({
    ...graphIntegrity(model, initialNodes, initialEdges),
    viewportEdges: 0,
    viewportNodes: 0,
  }));
  const fitPadding = surface === "lab" ? .2 : .24;

  const displayNodes = useMemo<GraphNode[]>(() => nodes.map((node) => {
    const record = nodesById.get(node.id) ?? node.data.record;
    const worldPosition = { x: node.position.x + CONSTELLATION_NODE_SIZE / 2, y: node.position.y + CONSTELLATION_NODE_SIZE / 2 };
    const sector = isConstellationAnchorPosition(worldPosition) ? undefined : sectorForWorldPosition(worldPosition);
    const isRelated = relatedIds.has(node.id);
    return {
      ...node,
      ariaLabel: `${kindLabels[record.kind]}: ${record.label}`,
      data: {
        ...node.data,
        dimmed: focusMode && Boolean(selectedNodeId || selectedEdgeId) && !isRelated,
        onSelect: onNodeSelect ?? (() => undefined),
        record,
        related: isRelated,
        sector: sector?.label ?? "Mission anchor",
        selected: record.id === selectedNodeId,
      },
      selected: record.id === selectedNodeId,
    };
  }), [focusMode, nodes, nodesById, onNodeSelect, relatedIds, selectedEdgeId, selectedNodeId]);

  const displayEdges = useMemo<GraphEdge[]>(() => edges.map((edge) => {
    const edgeData = edge.data as GraphEdgeData;
    const record = nodesById.get(edge.source) && nodesById.get(edge.target) ? edgeData.edge : undefined;
    const isRelated = Boolean(record && relatedIds.has(record.from) && relatedIds.has(record.to));
    return {
      ...edge,
      data: {
        ...edgeData,
        particle: edge.id === selectedEdgeId,
        reducedMotion: effectiveReducedMotion,
        related: isRelated,
        selected: edge.id === selectedEdgeId,
      },
      selected: edge.id === selectedEdgeId,
    };
  }), [edges, effectiveReducedMotion, nodesById, relatedIds, selectedEdgeId]);

  const refreshMetrics = useCallback(() => {
    window.requestAnimationFrame(() => {
      const root = flowRootRef.current;
      if (!root) return;
      const nextMetrics = {
        ...graphIntegrity(model, nodes, displayEdges),
        viewportEdges: root.querySelectorAll(".react-flow__edge").length,
        viewportNodes: root.querySelectorAll(".react-flow__node").length,
      };
      setViewportMetrics(nextMetrics);
      onMetricsChange?.(nextMetrics);
    });
  }, [displayEdges, model, nodes, onMetricsChange]);

  useImperativeHandle(ref, () => ({
    fitView: () => {
      flowRef.current?.fitView({ padding: fitPadding, maxZoom: 1.3, minZoom: .08 });
    },
    focusNode: (nodeId: string) => {
      const node = nodes.find((candidate) => candidate.id === nodeId);
      if (!node) return;
      flowRef.current?.setCenter(node.position.x + CONSTELLATION_NODE_SIZE / 2, node.position.y + CONSTELLATION_NODE_SIZE / 2, { duration: effectiveReducedMotion ? 0 : 420, zoom: surface === "lab" ? .7 : .85 });
    },
    focusSector: (sectorId: string) => {
      const sector = CONSTELLATION_SECTORS.find((candidate) => candidate.id === sectorId);
      if (!sector) return;
      const target = sectorCenterWorld(sector);
      flowRef.current?.setCenter(target.x, target.y, { duration: effectiveReducedMotion ? 0 : 420, zoom: surface === "lab" ? .45 : .65 });
    },
  }), [effectiveReducedMotion, fitPadding, nodes, surface]);

  const onInit = useCallback((instance: ReactFlowInstance<GraphNode, GraphEdge>) => {
    flowRef.current = instance;
    deferFitView(instance, fitPadding);
    refreshMetrics();
  }, [fitPadding, refreshMetrics]);

  const handleNodeClick = useCallback((_: ReactMouseEvent, node: GraphNode) => {
    const record = nodesById.get(node.id) ?? node.data.record;
    onNodeSelect?.(record);
  }, [nodesById, onNodeSelect]);

  const handleEdgeClick = useCallback((event: ReactMouseEvent, edge: GraphEdge) => {
    event.stopPropagation();
    if (edge.data?.edge) onEdgeSelect?.(edge.id, edge.data.edge);
  }, [onEdgeSelect]);

  const handleNodeDragStop = useCallback((_: unknown, node: GraphNode) => {
    const record = nodesById.get(node.id) ?? node.data.record;
    onNodeDragStop?.(record);
    onNodeSelect?.(record);
    refreshMetrics();
  }, [nodesById, onNodeDragStop, onNodeSelect, refreshMetrics]);

  const handlePaneClick = useCallback(() => onClearSelection?.(), [onClearSelection]);

  return (
    <div className={`constellation-graph constellation-graph--${surface}${className ? ` ${className}` : ""}`} data-graph-nodes={viewportMetrics.graphStateNodes} data-graph-relationships={viewportMetrics.graphStateRelationships} ref={flowRootRef}>
      <ReactFlow<GraphNode, GraphEdge>
        aria-label="Interactive memory constellation"
        ariaLabelConfig={FLOW_ARIA_LABEL_CONFIG}
        className="constellation-graph__flow"
        colorMode="dark"
        deleteKeyCode={null}
        defaultEdgeOptions={FLOW_DEFAULT_EDGE_OPTIONS}
        edges={displayEdges}
        edgesFocusable
        edgesReconnectable={false}
        edgeTypes={edgeTypes}
        elementsSelectable
        fitViewOptions={{ padding: fitPadding, maxZoom: 1.3, minZoom: .08 }}
        maxZoom={2.2}
        minZoom={.08}
        nodeTypes={nodeTypes}
        nodes={displayNodes}
        nodesConnectable={false}
        nodesDraggable
        nodesFocusable={false}
        nodeExtent={FLOW_NODE_EXTENT}
        onEdgeClick={handleEdgeClick}
        onEdgesChange={onEdgesChange}
        onInit={onInit}
        onMoveEnd={refreshMetrics}
        onNodeClick={handleNodeClick}
        onNodeDragStop={handleNodeDragStop}
        onNodesChange={onNodesChange}
        onPaneClick={handlePaneClick}
        onlyRenderVisibleElements
        panOnDrag
        panOnScroll={false}
        preventScrolling={false}
        proOptions={{ hideAttribution: true }}
        selectionOnDrag={false}
        selectNodesOnDrag
        translateExtent={FLOW_TRANSLATE_EXTENT}
        zoomOnDoubleClick
        zoomOnPinch
        zoomOnScroll={false}
      >
        {showRings ? <NavigationRings /> : null}
        {showControls ? <Controls aria-label="Constellation controls" className="constellation-graph__controls" position="bottom-left" showInteractive={false} /> : null}
        {children}
      </ReactFlow>
    </div>
  );
});

export { constellationRendererEdgeId, constellationTopologyKey };
