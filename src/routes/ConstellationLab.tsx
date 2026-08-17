import { useCallback, useMemo, useRef, useState, type FormEvent } from "react";
import { Panel } from "@xyflow/react";
import type { ConstellationEdge, ConstellationNode } from "../domain/constellation";
import { constellationLabModel, LAB_SIZES, type LabSize } from "../fixtures/constellationLab";
import {
  ConstellationGraph,
  constellationRendererEdgeId,
  type ConstellationGraphHandle,
  type ConstellationViewportMetrics,
} from "../components/visual/ConstellationGraph";
import {
  CONSTELLATION_SECTORS,
  isConstellationAnchorPosition,
  layoutConstellation,
  sectorForWorldPosition,
} from "../components/visual/constellationGraphLayout";
import "../styles/constellation-lab.css";

type FrameStats = { p50: number | null; p95: number | null; p99: number | null; max: number | null; over50: number | null; longTasks: number | null };

const EMPTY_STATS: FrameStats = { p50: null, p95: null, p99: null, max: null, over50: null, longTasks: null };
const EMPTY_METRICS: ConstellationViewportMetrics = {
  datasetNodes: 0,
  graphStateNodes: 0,
  datasetRelationships: 0,
  graphStateRelationships: 0,
  missingNodes: 0,
  missingRelationships: 0,
  orphanRelationships: 0,
  duplicateNodeIds: 0,
  duplicateEdgeIds: 0,
  viewportNodes: 0,
  viewportEdges: 0,
};
const GUIDE_STORAGE_KEY = "orion.constellation.lab.guide.v2";

function readGuideState() {
  try {
    return window.localStorage.getItem(GUIDE_STORAGE_KEY) !== "dismissed";
  } catch {
    return true;
  }
}

function percentile(values: number[], percentileValue: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * percentileValue))];
}

function formatMetric(value: number | null) {
  return value === null ? "—" : `${value.toFixed(1)}ms`;
}

export function ConstellationLab() {
  const [size, setSize] = useState<LabSize>(128);
  const [focusMode, setFocusMode] = useState(false);
  const [ambientMotion, setAmbientMotion] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [selectedId, setSelectedId] = useState("large-galaxy-mission");
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | undefined>();
  const [positionWrites, setPositionWrites] = useState(0);
  const [selectionLatency, setSelectionLatency] = useState<number | null>(null);
  const [frameStats, setFrameStats] = useState<FrameStats>(EMPTY_STATS);
  const [benchmarkState, setBenchmarkState] = useState<"idle" | "running" | "done">("idle");
  const [guideOpen, setGuideOpen] = useState(readGuideState);
  const [guideStep, setGuideStep] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [graphMetrics, setGraphMetrics] = useState<ConstellationViewportMetrics>(EMPTY_METRICS);
  const benchmarkRef = useRef<number | null>(null);
  const graphRef = useRef<ConstellationGraphHandle | null>(null);
  const model = useMemo(() => constellationLabModel(size), [size]);
  const layout = useMemo(() => layoutConstellation(model), [model]);
  const nodeMap = useMemo(() => new Map(model.nodes.map((node) => [node.id, node])), [model.nodes]);
  const edgeRecords = useMemo(() => model.edges.map((record, index) => ({ id: constellationRendererEdgeId(record, index), index, record })), [model.edges]);
  const selectedRecord = nodeMap.get(selectedId) ?? model.nodes[0];
  const activeSelectedId = selectedRecord?.id;
  const selectedEdge = useMemo(() => edgeRecords.find((edge) => edge.id === selectedEdgeId), [edgeRecords, selectedEdgeId]);
  const selectedEdgeSource = selectedEdge ? nodeMap.get(selectedEdge.record.from) : undefined;
  const selectedEdgeTarget = selectedEdge ? nodeMap.get(selectedEdge.record.to) : undefined;
  const searchResults = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return [];
    return model.nodes.filter((node) => `${node.label} ${node.sourceId ?? ""} ${node.id}`.toLowerCase().includes(query)).slice(0, 8);
  }, [model.nodes, searchQuery]);
  const budgetPass = graphMetrics.missingNodes === 0
    && graphMetrics.missingRelationships === 0
    && graphMetrics.orphanRelationships === 0
    && graphMetrics.duplicateNodeIds === 0
    && graphMetrics.duplicateEdgeIds === 0
    && (frameStats.p95 === null || frameStats.p95 <= 33)
    && (frameStats.over50 === null || frameStats.over50 <= 2);
  const graphWords = `${model.nodes.length} glyphs and ${model.edges.length} relationships remain in the graph state. ${selectedEdge ? `${selectedEdgeSource?.label ?? selectedEdge.record.from} ${selectedEdge.record.label} ${selectedEdgeTarget?.label ?? selectedEdge.record.to}.` : selectedRecord ? `${selectedRecord.label} is selected.` : "Select a star to inspect it."}`;

  function sectorForNode(record: ConstellationNode) {
    const position = layout.get(record.id);
    return position ? (isConstellationAnchorPosition(position) ? "Mission anchor" : sectorForWorldPosition(position).label) : "Mission anchor";
  }

  const centerOnNode = useCallback((record: ConstellationNode) => {
    setSelectedId(record.id);
    setSelectedEdgeId(undefined);
    setFocusMode(true);
    graphRef.current?.focusNode(record.id);
    setSearchQuery("");
  }, []);

  const centerOnSector = useCallback((sectorId: string) => {
    graphRef.current?.focusSector(sectorId);
  }, []);

  const dismissGuide = useCallback(() => {
    setGuideOpen(false);
    try {
      window.localStorage.setItem(GUIDE_STORAGE_KEY, "dismissed");
    } catch {
      // Storage can be unavailable in private contexts.
    }
  }, []);

  const replayGuide = useCallback(() => {
    setGuideStep(0);
    setGuideOpen(true);
  }, []);

  const handleNodeSelect = useCallback((node: ConstellationNode) => {
    const started = performance.now();
    setSelectedId(node.id);
    setSelectedEdgeId(undefined);
    requestAnimationFrame(() => setSelectionLatency(performance.now() - started));
  }, []);

  const handleEdgeSelect = useCallback((edgeId: string, _edge: ConstellationEdge) => {
    setSelectedEdgeId(edgeId);
    setSelectedId("");
  }, []);

  const handleGraphMetrics = useCallback((metrics: ConstellationViewportMetrics) => {
    setGraphMetrics(metrics);
  }, []);

  const runBenchmark = useCallback(() => {
    if (benchmarkRef.current !== null) return;
    const started = performance.now();
    let previous = started;
    let warmupFrames = 0;
    const gaps: number[] = [];
    let longTasks = 0;
    const observer = typeof PerformanceObserver === "undefined" ? null : new PerformanceObserver((list) => {
      longTasks += list.getEntries().filter((entry) => entry.duration > 50).length;
    });
    try {
      observer?.observe({ entryTypes: ["longtask"] });
    } catch {
      // Safari does not expose longtask.
    }
    setBenchmarkState("running");
    setAmbientMotion(false);
    const tick = (now: number) => {
      if (warmupFrames < 4) {
        warmupFrames += 1;
        previous = now;
        benchmarkRef.current = requestAnimationFrame(tick);
        return;
      }
      gaps.push(now - previous);
      previous = now;
      if (now - started < 2000) {
        benchmarkRef.current = requestAnimationFrame(tick);
        return;
      }
      benchmarkRef.current = null;
      observer?.disconnect();
      setFrameStats({
        p50: percentile(gaps, .5),
        p95: percentile(gaps, .95),
        p99: percentile(gaps, .99),
        max: gaps.length ? Math.max(...gaps) : null,
        over50: gaps.filter((gap) => gap > 50).length,
        longTasks,
      });
      setBenchmarkState("done");
    };
    benchmarkRef.current = requestAnimationFrame(tick);
  }, []);

  const resetLab = useCallback(() => {
    setSize(128);
    setSelectedId("large-galaxy-mission");
    setSelectedEdgeId(undefined);
    setFocusMode(false);
    setFrameStats(EMPTY_STATS);
    setBenchmarkState("idle");
    setPositionWrites(0);
    setSearchQuery("");
    setAmbientMotion(true);
    graphRef.current?.fitView();
  }, []);

  const changeFixtureSize = useCallback((nextSize: LabSize) => {
    setSize(nextSize);
    setSelectedId("large-galaxy-mission");
    setSelectedEdgeId(undefined);
    setFocusMode(false);
    setFrameStats(EMPTY_STATS);
    setBenchmarkState("idle");
    setSearchQuery("");
  }, []);

  return (
    <main className={`constellation-lab${ambientMotion ? "" : " constellation-lab--still"}${reducedMotion ? " constellation-lab--reduced" : ""}`}>
      <section aria-label="Constellation performance lab" className="learning-constellation__stage constellation-lab__stage">
        <div aria-hidden="true" className="learning-constellation__starfield" />
        <div aria-hidden="true" className="learning-constellation__ambient"><span /><span /><span /><span /><span /></div>
        <ConstellationGraph
          className="constellation-lab__graph"
          focusMode={focusMode}
          key={size}
          model={model}
          onClearSelection={() => { setSelectedId(""); setSelectedEdgeId(undefined); }}
          onEdgeSelect={handleEdgeSelect}
          onMetricsChange={handleGraphMetrics}
          onNodeDragStop={() => setPositionWrites((count) => count + 1)}
          onNodeSelect={handleNodeSelect}
          ref={graphRef}
          reducedMotion={reducedMotion}
          selectedEdgeId={selectedEdgeId}
          selectedNodeId={activeSelectedId}
          showControls
          showRings
          surface="lab"
        >
          <Panel className="constellation-lab__hud constellation-lab__hud--left" position="top-left">
            <span className="constellation-lab__eyebrow">Orion / XYFlow lab</span>
            <h1>Orbital star field</h1>
            <p>A complete renderer fixture. Motion is atmosphere; position never represents learning truth.</p>
            <form className="constellation-lab__search" onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (searchResults[0]) centerOnNode(searchResults[0]); }}>
              <label htmlFor="constellation-lab-search">Find a star</label>
              <div><input id="constellation-lab-search" onChange={(event) => setSearchQuery(event.target.value)} placeholder="Label or source ID" value={searchQuery} /><button aria-label="Search constellation" type="submit">Go</button></div>
            </form>
            {searchResults.length > 0 ? <div aria-label="Search results" className="constellation-lab__search-results" role="listbox">{searchResults.map((record) => <button key={record.id} onClick={() => centerOnNode(record)} role="option" type="button"><span>{record.label}</span><small>{record.kind} · {sectorForNode(record)}</small></button>)}</div> : null}
            <div className="constellation-lab__controls">
              <label><span>Fixture</span><select aria-label="Fixture size" disabled={benchmarkState === "running"} onChange={(event) => changeFixtureSize(Number(event.target.value) as LabSize)} value={size}>{LAB_SIZES.map((option) => <option key={option} value={option}>{option} nodes</option>)}</select></label>
              <button onClick={() => setFocusMode((value) => !value)} type="button">{focusMode ? "Show full field" : "Focus selected"}</button>
              <button disabled={benchmarkState === "running"} onClick={runBenchmark} type="button">{benchmarkState === "running" ? "Benchmarking…" : "Run 2s benchmark"}</button>
              <button onClick={replayGuide} type="button">Replay guide</button>
              <button onClick={resetLab} type="button">Reset lab</button>
              <label className="constellation-lab__toggle"><input checked={ambientMotion} onChange={(event) => setAmbientMotion(event.target.checked)} type="checkbox" /><span>Ambient sky drift</span></label>
              <label className="constellation-lab__toggle"><input checked={reducedMotion} onChange={(event) => setReducedMotion(event.target.checked)} type="checkbox" /><span>Reduced motion</span></label>
            </div>
            <div className="constellation-lab__sector-nav"><span className="constellation-lab__control-label">Navigate sectors</span><div>{CONSTELLATION_SECTORS.map((sector) => <button key={sector.id} onClick={() => centerOnSector(sector.id)} title={`${sector.label} navigation sector`} type="button">{sector.label}</button>)}</div></div>
            <div className="constellation-lab__legend"><span><i data-shape="planet" />mission</span><span><i data-shape="star" />memory</span><span><i data-shape="gap" />gap</span><span><i data-shape="planet" />repair</span><span><i data-shape="teach" />teach-back link</span></div>
            <p aria-live="polite" className="constellation-lab__words">Graph in words: {graphWords}</p>
          </Panel>
          <Panel className="constellation-lab__hud constellation-lab__hud--right" position="top-right">
            <span className="constellation-lab__eyebrow">Complete graph diagnostics</span>
            {selectedEdge ? <div className="constellation-lab__selection constellation-lab__selection--edge"><small>Selected relationship</small><strong>{selectedEdge.record.label}</strong><p>{selectedEdgeSource?.label ?? selectedEdge.record.from} → {selectedEdgeTarget?.label ?? selectedEdge.record.to}</p></div> : selectedRecord ? <div className="constellation-lab__selection"><small>Selected record / {selectedRecord.kind}</small><strong>{selectedRecord.label}</strong><p>{selectedRecord.detail}</p><small>Sector · {sectorForNode(selectedRecord)}</small></div> : <p>Select a glyph for its explanation.</p>}
            <dl className="constellation-lab__metric">
              <dt>Dataset nodes</dt><dd>{graphMetrics.datasetNodes}</dd>
              <dt>Graph-state nodes</dt><dd data-pass={graphMetrics.graphStateNodes === graphMetrics.datasetNodes}>{graphMetrics.graphStateNodes}</dd>
              <dt>Dataset relationships</dt><dd>{graphMetrics.datasetRelationships}</dd>
              <dt>Graph-state relationships</dt><dd data-pass={graphMetrics.graphStateRelationships === graphMetrics.datasetRelationships}>{graphMetrics.graphStateRelationships}</dd>
              <dt>Missing nodes</dt><dd data-pass={graphMetrics.missingNodes === 0}>{graphMetrics.missingNodes}</dd>
              <dt>Missing relationships</dt><dd data-pass={graphMetrics.missingRelationships === 0}>{graphMetrics.missingRelationships}</dd>
              <dt>Orphan relationships</dt><dd data-pass={graphMetrics.orphanRelationships === 0}>{graphMetrics.orphanRelationships}</dd>
              <dt>Duplicate node IDs</dt><dd data-pass={graphMetrics.duplicateNodeIds === 0}>{graphMetrics.duplicateNodeIds}</dd>
              <dt>Duplicate edge IDs</dt><dd data-pass={graphMetrics.duplicateEdgeIds === 0}>{graphMetrics.duplicateEdgeIds}</dd>
              <dt>Viewport nodes / edges</dt><dd>{graphMetrics.viewportNodes} / {graphMetrics.viewportEdges}</dd>
              <dt>Virtualization</dt><dd>ON · reversible</dd>
              <dt>Position writes</dt><dd>{positionWrites}</dd>
              <dt>State</dt><dd>{focusMode ? "FOCUS EMPHASIS" : "COMPLETE CONSTELLATION"}</dd>
              <dt>Selection latency</dt><dd>{formatMetric(selectionLatency)}</dd>
              <dt>Frame p50 / p95</dt><dd>{formatMetric(frameStats.p50)} / {formatMetric(frameStats.p95)}</dd>
              <dt>Frame p99 / max</dt><dd>{formatMetric(frameStats.p99)} / {formatMetric(frameStats.max)}</dd>
              <dt>Gaps over 50ms</dt><dd>{frameStats.over50 === null ? "—" : frameStats.over50}</dd>
              <dt>Animated particles</dt><dd>{selectedEdgeId && !reducedMotion ? 1 : 0}</dd>
              <dt>Long tasks</dt><dd>{frameStats.longTasks === null ? "—" : frameStats.longTasks}</dd>
              <dt>Budget</dt><dd data-pass={budgetPass}>{benchmarkState === "done" ? (budgetPass ? "PASS" : "REVIEW") : "RUN BENCHMARK"}</dd>
            </dl>
          </Panel>
          {guideOpen ? <Panel className="constellation-lab__guide" position="top-center"><div aria-labelledby="constellation-guide-title" aria-modal="false" className="constellation-lab__guide-card" role="dialog"><span className="constellation-lab__eyebrow">First orbit · {guideStep + 1} / 3</span><h2 id="constellation-guide-title">{["Drag the sky to travel.", "Select a star to inspect it.", "Follow a relationship line."][guideStep]}</h2><p>{["Pan across the complete fixture. Every node stays in the graph state, even when the viewport virtualizes off-screen DOM.", "A selected star reveals its kind, state, sector, and nearby relationships.", "Lines are existing relationships between nodes. Click one to select it and inspect its endpoints."][guideStep]}</p><small>{model.nodes.length} nodes loaded · {model.edges.length} relationships loaded · all records available</small><div className="constellation-lab__guide-actions"><button onClick={dismissGuide} type="button">Skip</button>{guideStep > 0 ? <button onClick={() => setGuideStep((step) => step - 1)} type="button">Back</button> : null}<button className="button--signal" onClick={() => guideStep === 2 ? dismissGuide() : setGuideStep((step) => step + 1)} type="button">{guideStep === 2 ? "Start exploring" : "Next"}</button></div></div></Panel> : null}
        </ConstellationGraph>
      </section>
    </main>
  );
}
