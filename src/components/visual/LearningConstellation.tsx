import { useCallback, useId, useMemo, useState, type Ref } from "react";
import type {
  ConstellationAction,
  ConstellationEdge,
  ConstellationModel,
  ConstellationNode,
  ConstellationNodeKind,
} from "../../domain/constellation";
import {
  ConstellationGraph,
  constellationRendererEdgeId,
  constellationTopologyKey,
  type ConstellationGraphHandle,
} from "./ConstellationGraph";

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

const actionLabels: Record<ConstellationAction, string> = {
  select: "Inspect",
  start: "View quest details",
  confirm: "Confirm gap",
  correct: "Correct wording",
  defer: "Not sure yet",
  dismiss: "Dismiss",
  repair: "Repair connection",
  forget: "Forget memory",
  compare: "Compare memory states",
  "open-artifact": "Open Passport",
};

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

function domId(prefix: string, value: string) {
  return `${prefix}-${value.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

export interface LearningConstellationProps {
  model: ConstellationModel;
  compact?: boolean;
  onNodeSelect?: (node: ConstellationNode) => void;
  onClearSelection?: () => void;
  onAction?: (action: ConstellationAction, node: ConstellationNode) => void;
  selectedNodeId?: string;
  selectedEdgeId?: string | null;
  onEdgeSelect?: (edgeId: string, edge: ConstellationEdge) => void;
  graphRef?: Ref<ConstellationGraphHandle>;
  fullscreen?: boolean;
  showCaption?: boolean;
  showLegend?: boolean;
  showSelectionDetails?: boolean;
  showTextEquivalent?: boolean;
}

export function LearningConstellation({
  model,
  compact = false,
  onNodeSelect,
  onClearSelection,
  onAction,
  selectedNodeId,
  selectedEdgeId: controlledSelectedEdgeId,
  onEdgeSelect,
  graphRef,
  fullscreen = false,
  showCaption = true,
  showLegend = true,
  showSelectionDetails = true,
  showTextEquivalent = true,
}: LearningConstellationProps) {
  const [internalSelectedNodeId, setInternalSelectedNodeId] = useState<string>();
  const [internalSelectedEdgeId, setInternalSelectedEdgeId] = useState<string>();
  const graphId = `learning-constellation-${useId().replace(/:/g, "")}`;
  const selectedId = selectedNodeId ?? internalSelectedNodeId;
  const effectiveSelectedId = selectedId && model.nodes.some((node) => node.id === selectedId) ? selectedId : undefined;
  const effectiveSelectedEdgeId = controlledSelectedEdgeId !== undefined ? controlledSelectedEdgeId ?? undefined : internalSelectedEdgeId;
  const resolvedSelectedEdgeId = effectiveSelectedEdgeId && model.edges.some((edge, index) => constellationRendererEdgeId(edge, index) === effectiveSelectedEdgeId)
    ? effectiveSelectedEdgeId
    : undefined;
  const selectedNode = model.nodes.find((node) => node.id === effectiveSelectedId);
  const nodesById = useMemo(() => new Map(model.nodes.map((node) => [node.id, node])), [model.nodes]);
  const selectedEdge = resolvedSelectedEdgeId
    ? model.edges.find((edge, index) => constellationRendererEdgeId(edge, index) === resolvedSelectedEdgeId)
    : undefined;
  const topologyKey = useMemo(() => constellationTopologyKey(model), [model]);
  const titleId = `${graphId}-title`;
  const descriptionId = `${graphId}-description`;

  const selectNode = useCallback((node: ConstellationNode) => {
    setInternalSelectedEdgeId(undefined);
    if (selectedNodeId === undefined) setInternalSelectedNodeId(node.id);
    onNodeSelect?.(node);
  }, [onNodeSelect, selectedNodeId]);

  const selectEdge = useCallback((edgeId: string, edge: ConstellationEdge) => {
    setInternalSelectedNodeId(undefined);
    setInternalSelectedEdgeId(edgeId);
    onEdgeSelect?.(edgeId, edge);
  }, [onEdgeSelect]);

  const clearSelection = useCallback(() => {
    setInternalSelectedNodeId(undefined);
    setInternalSelectedEdgeId(undefined);
    onClearSelection?.();
  }, [onClearSelection]);

  return (
    <figure className={`learning-constellation${compact ? " learning-constellation--compact" : ""}${fullscreen ? " learning-constellation--fullscreen" : ""}`}>
      <div aria-label={showCaption ? undefined : "Memory constellation graph"} aria-labelledby={showCaption ? `${titleId} ${descriptionId}` : undefined} className="learning-constellation__stage" role="group">
        <div aria-hidden="true" className="learning-constellation__starfield" />
        <div aria-hidden="true" className="learning-constellation__ambient">
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
        <ConstellationGraph
          className="learning-constellation__graph"
          focusMode={Boolean(effectiveSelectedId || resolvedSelectedEdgeId)}
          key={topologyKey}
          model={model}
          onClearSelection={clearSelection}
          onEdgeSelect={selectEdge}
          onNodeSelect={selectNode}
          ref={graphRef}
          selectedEdgeId={resolvedSelectedEdgeId}
          selectedNodeId={effectiveSelectedId}
          showControls
          showRings
          surface="workspace"
        />
      </div>

      {showLegend ? <div aria-label="Constellation visual legend" className="learning-constellation__legend">
        <span><i className="learning-constellation__legend-shape learning-constellation__legend-shape--planet" /> Planet / mission or intervention</span>
        <span><i className="learning-constellation__legend-shape learning-constellation__legend-shape--star" /> Star / explanation or evidence</span>
        <span><i className="learning-constellation__legend-shape learning-constellation__legend-shape--nebula" /> Nebula / hypothesis</span>
        <span><i className="learning-constellation__legend-shape learning-constellation__legend-shape--portal" /> Portal / memory comparison</span>
        <span><i className="learning-constellation__legend-shape learning-constellation__legend-shape--comet" /> Comet / Passport artifact</span>
      </div> : null}

      {showSelectionDetails && selectedEdge ? (
        <aside aria-live="polite" className="learning-constellation__selection learning-constellation__selection--edge">
          <span className="section-kicker">Selected relationship</span>
          <strong>{selectedEdge.label}</strong>
          <p>{nodesById.get(selectedEdge.from)?.label ?? selectedEdge.from} → {nodesById.get(selectedEdge.to)?.label ?? selectedEdge.to}</p>
          <span>Click a star to return to its learning details.</span>
        </aside>
      ) : showSelectionDetails && selectedNode ? (
        <aside aria-live="polite" className="learning-constellation__selection">
          <span className="section-kicker">Selected node / {kindLabels[selectedNode.kind]}</span>
          <strong>{selectedNode.label}</strong>
          <p>{selectedNode.detail}</p>
          <span>{stateLabel(selectedNode)}{selectedNode.sourceId ? ` · source ${selectedNode.sourceId}` : ""}</span>
          {selectedNode.actions && selectedNode.actions.length > 0 ? (
            <div className="learning-constellation__actions">
              <span className="section-kicker">Available actions</span>
              <div>
                {selectedNode.actions.map((action) => action === "select" ? null : onAction ? (
                  <button key={action} onClick={() => onAction(action, selectedNode)} type="button">{actionLabels[action]}</button>
                ) : <span key={action}>{actionLabels[action]}</span>)}
              </div>
            </div>
          ) : null}
        </aside>
      ) : null}

      {showCaption ? <figcaption>
        <strong id={titleId}>{model.title}</strong>
        <span id={descriptionId}>{model.description}</span>
      </figcaption> : null}

      {showTextEquivalent ? <section aria-labelledby={`${graphId}-equivalent-title`} className="learning-constellation__equivalent">
        <div className="learning-constellation__equivalent-heading">
          <div>
            <span className="section-kicker" id={`${graphId}-equivalent-title`}>Graph in words</span>
            <p>Select any node below to inspect the same content without relying on position, color, hover, or motion.</p>
          </div>
          <span>{model.nodes.length} objects · {model.edges.length} labeled relationships</span>
        </div>
        <ol aria-label="Constellation objects" className="learning-constellation__node-list">
          {model.nodes.map((node) => {
            const detailId = domId(`${graphId}-detail`, node.id);
            return (
              <li className={`learning-constellation__node-item learning-constellation__node-item--${node.state}`} id={detailId} key={node.id}>
                <button aria-pressed={effectiveSelectedId === node.id} className="learning-constellation__text-action" onClick={() => selectNode(node)} type="button">
                  <span>{kindLabels[node.kind]}</span>
                  <strong>{node.label}</strong>
                  <em>{stateLabel(node)}</em>
                </button>
                <p>{node.detail}</p>
                {node.actions && node.actions.length > 0 ? <small>actions / {node.actions.filter((action) => action !== "select").map((action) => actionLabels[action]).join(" · ")}</small> : null}
                {node.sourceId ? <small>source / {node.sourceId}</small> : null}
              </li>
            );
          })}
        </ol>
        <div className="learning-constellation__relationship-list">
          <span className="section-kicker">Relationships</span>
          <ul aria-label="Constellation relationships">
            {model.edges.map((edge, index) => {
              const from = nodesById.get(edge.from);
              const to = nodesById.get(edge.to);
              return (
                <li key={`${edge.from}-${edge.to}-${edge.label}-${index}`}>
                  <span>{from?.label ?? edge.from}</span>
                  <strong>{edge.label}</strong>
                  <span>{to?.label ?? edge.to}</span>
                </li>
              );
            })}
          </ul>
        </div>
      </section> : null}
    </figure>
  );
}
