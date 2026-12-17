"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import GraphCanvas from "@/components/GraphCanvas";
import { describeRelationship } from "@/lib/predicates";
import {
  ENTITY_TYPES,
  type EntityType,
  type Evidence,
  type GraphEdge,
  type GraphNode,
  type GraphPayload,
  type NodeState,
} from "@/lib/types";

const POLL_MS = 2000;
const HIGHLIGHT_MS = 2500;

/**
 * Creating an exploration waits on the upstream research call before it can
 * answer with real ids, which takes a second or two. The seed is drawn from
 * the typed name in the meantime so the request is visibly accepted rather
 * than leaving an empty canvas that reads as a dropped click. The real seed
 * replaces it as soon as the ids arrive.
 */
const PENDING_SEED_ID = "pending-seed";

type PendingRun = { runId: string; entityId: string };

type Notice = { text: string; tone: "info" | "error" };

type EvidenceState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; items: Evidence[] };

/**
 * Reads a route's JSON body without trusting it to be JSON. A route that
 * crashed before its own error handling answers with an HTML page, and a
 * parse error is no use to someone watching the demo: the status is.
 */
async function readBody(res: Response): Promise<Record<string, unknown> & { error?: string }> {
  try {
    return await res.json();
  } catch {
    return { error: `The server answered ${res.status} ${res.statusText} without a readable body.` };
  }
}

function messageOf(err: unknown, fallback: string) {
  return err instanceof Error ? err.message : fallback;
}

export default function Home() {
  const [seed, setSeed] = useState("");
  const [seedType, setSeedType] = useState<EntityType>("company");
  const [graph, setGraph] = useState<GraphPayload | null>(null);
  const [nodeStates, setNodeStates] = useState<Record<string, NodeState>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [highlighted, setHighlighted] = useState<Set<string>>(new Set());
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<GraphEdge | null>(null);
  const [evidence, setEvidence] = useState<EvidenceState | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [starting, setStarting] = useState(false);

  const pending = useRef<PendingRun[]>([]);
  const polling = useRef(false);
  const selectedEdgeRef = useRef<string | null>(null);
  const graphRef = useRef<GraphPayload | null>(null);
  const explorationId = graph?.explorationId ?? null;

  useEffect(() => {
    graphRef.current = graph;
  }, [graph]);

  /** Informational notices clear themselves; errors stay until replaced. */
  const notify = useCallback((text: string, tone: Notice["tone"] = "info", clearAfterMs?: number) => {
    const next = { text, tone };
    setNotice(next);
    if (clearAfterMs) setTimeout(() => setNotice((cur) => (cur === next ? null : cur)), clearAfterMs);
  }, []);

  // A failed refresh leaves the last good graph on screen and says so: a
  // silently stale graph reads as research that found nothing.
  const refreshGraph = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/graph?explorationId=${id}`);
      const body = await readBody(res);
      if (!res.ok) throw new Error(body.error ?? `Graph request failed (${res.status}).`);
      setGraph(body as unknown as GraphPayload);
    } catch (err) {
      notify(`Could not load the graph: ${messageOf(err, "network error")}`, "error");
    }
  }, [notify]);

  const flash = useCallback((ids: string[]) => {
    if (!ids.length) return;
    setHighlighted((prev) => new Set([...prev, ...ids]));
    setTimeout(() => {
      setHighlighted((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
    }, HIGHLIGHT_MS);
  }, []);

  // One interval drives every in-flight run, so several expansions can be
  // outstanding at once and resolve out of order. Each tick polls them all
  // together rather than one after another, so a run that finishes second is
  // not held up behind the ingest of the one that finished first.
  useEffect(() => {
    if (!explorationId) return;
    const timer = setInterval(async () => {
      // Ticks must not overlap. Polling is what triggers ingest server-side,
      // and ingest takes longer than the interval, so a second poll of the
      // same run finds its row still pending and ingests the same results a
      // second time — concurrently with the first.
      if (polling.current || !pending.current.length) return;
      polling.current = true;

      try {
        const runs = [...pending.current];
        // A poll that cannot be read settles its run as failed with the reason
        // instead of being skipped: skipping it is what left a node spinning
        // forever with the cause only in the server log. Retry re-attaches to
        // the run if the server still has it pending.
        const bodies = await Promise.all(
          runs.map(async (run) => {
            try {
              const res = await fetch(`/api/runs/${run.runId}`);
              const body = await readBody(res);
              if (!res.ok && body.status !== "failed") {
                return { status: "failed", error: body.error ?? `Run poll failed (${res.status}).` };
              }
              return body;
            } catch (err) {
              return { status: "failed", error: `Could not reach the server: ${messageOf(err, "network error")}` };
            }
          }),
        );

        const settled: string[] = [];
        let changed = false;

        for (const [i, run] of runs.entries()) {
          const body = bodies[i];
          if (body.status === "pending") continue;

          settled.push(run.runId);
          changed = true;
          const current = graphRef.current;
          const name = current?.nodes.find((n) => n.id === run.entityId)?.name ?? "this entity";
          const isSeed = current?.seedEntityId === run.entityId;

          if (body.status === "failed") {
            const reason = typeof body.error === "string" && body.error ? body.error : "Research failed.";
            setNodeStates((s) => ({ ...s, [run.entityId]: "failed" }));
            setErrors((e) => ({ ...e, [run.entityId]: reason }));
            notify(`Research on ${name} failed: ${reason}`, "error");
            // Put the retry in front of the user rather than making them find
            // the red node first.
            const node = current?.nodes.find((n) => n.id === run.entityId);
            if (node && isSeed) {
              setSelectedNode(node);
              setSelectedEdge(null);
              selectedEdgeRef.current = null;
            }
            continue;
          }

          setNodeStates((s) => ({
            ...s,
            [run.entityId]: body.empty ? "empty" : "complete",
          }));

          if (body.empty) {
            notify(
              isSeed
                ? `Research on "${name}" finished but found no relationships it could cite. ` +
                    `Check the spelling and the entity type, or try a better-known name.`
                : `${name} is an empty leaf: research finished but found no relationships it could cite.`,
              "info",
              isSeed ? undefined : 6000,
            );
            continue;
          }

          const resolutions = (body.resolutions ?? []) as { outcome: string; entityId: string }[];
          flash(resolutions.filter((r) => r.outcome === "created").map((r) => r.entityId));

          const merged = resolutions.filter((r) => r.outcome !== "created").length;
          if (merged > 0) {
            notify(
              `${merged} discovered ${merged === 1 ? "entity" : "entities"} resolved to existing nodes`,
              "info",
              4000,
            );
          }
        }

        pending.current = pending.current.filter((r) => !settled.includes(r.runId));
        if (changed) await refreshGraph(explorationId);
      } finally {
        polling.current = false;
      }
    }, POLL_MS);

    return () => clearInterval(timer);
  }, [explorationId, refreshGraph, flash, notify]);

  async function startExploration(e: React.FormEvent) {
    e.preventDefault();
    if (!seed.trim() || starting) return;
    setStarting(true);
    setNotice(null);
    setErrors({});
    setSelectedNode(null);
    setSelectedEdge(null);
    selectedEdgeRef.current = null;
    setEvidence(null);

    // The placeholder's "loading" state is also what stops the click handler
    // from trying to expand an id the server has never seen.
    setNodeStates({ [PENDING_SEED_ID]: "loading" });
    setGraph({
      explorationId: "",
      seedEntityId: PENDING_SEED_ID,
      nodes: [
        {
          id: PENDING_SEED_ID,
          name: seed.trim(),
          type: seedType,
          aliasCount: 0,
          expanded: false,
          isSeed: true,
        },
      ],
      edges: [],
    });

    try {
      const res = await fetch("/api/explorations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: seed, type: seedType }),
      });
      const body = await readBody(res);
      if (!res.ok) throw new Error(body.error ?? "Could not start exploration.");

      const seedEntityId = body.seedEntityId as string;
      pending.current = [{ runId: body.runId as string, entityId: seedEntityId }];
      setNodeStates({ [seedEntityId]: "loading" });
      await refreshGraph(body.explorationId as string);
    } catch (err) {
      // Drop the placeholder: leaving it would show a seed that is not being
      // researched and cannot be clicked.
      setGraph(null);
      setNodeStates({});
      notify(`Could not start research: ${messageOf(err, "something went wrong")}`, "error");
    } finally {
      setStarting(false);
    }
  }

  async function expand(entityId: string) {
    // Starting research is acting on whatever error was showing; leaving it
    // up would report a failure the retry may already have fixed.
    setNotice((n) => (n?.tone === "error" ? null : n));
    setNodeStates((s) => ({ ...s, [entityId]: "loading" }));
    setErrors((e) => {
      const next = { ...e };
      delete next[entityId];
      return next;
    });

    let body: Awaited<ReturnType<typeof readBody>>;
    try {
      const res = await fetch("/api/expand", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entityId }),
      });
      body = await readBody(res);
      if (!res.ok) throw new Error(body.error ?? `Could not start research (${res.status}).`);
    } catch (err) {
      const reason = messageOf(err, "Could not start research.");
      setNodeStates((s) => ({ ...s, [entityId]: "failed" }));
      setErrors((e) => ({ ...e, [entityId]: reason }));
      notify(`Could not start research: ${reason}`, "error");
      return;
    }

    // The server refused because this entity has already been researched, so
    // the graph this click was made against was out of date. Re-read it rather
    // than leaving the node showing research that is not happening.
    if (body.alreadyExpanded) {
      setNodeStates((s) => ({ ...s, [entityId]: "complete" }));
      if (explorationId) await refreshGraph(explorationId);
      return;
    }

    // Retrying a run the page gave up on can hand back that same run while
    // the server still has it pending; polling it twice would ingest twice.
    const runId = body.runId as string;
    if (!pending.current.some((r) => r.runId === runId)) {
      pending.current = [...pending.current, { runId, entityId }];
    }
  }

  function onNodeClick(node: GraphNode) {
    setSelectedNode(node);
    setSelectedEdge(null);
    selectedEdgeRef.current = null;
    setEvidence(null);
    // An expanded node selects; an unexpanded one researches. `expanded` comes
    // from the last graph payload, so this is a fast path rather than the
    // decision — /api/expand refuses a second expansion on its own.
    const state = nodeStates[node.id];
    if (node.id === PENDING_SEED_ID) return;
    if (!node.expanded && state !== "loading" && state !== "complete" && state !== "empty") {
      expand(node.id);
    }
  }

  async function onEdgeClick(edge: GraphEdge) {
    setSelectedEdge(edge);
    setSelectedNode(null);
    selectedEdgeRef.current = edge.id;
    setEvidence({ status: "loading" });

    let next: EvidenceState;
    try {
      const res = await fetch(`/api/edges/${edge.id}/evidence`);
      const body = await readBody(res);
      if (!res.ok) throw new Error(body.error ?? `Evidence request failed (${res.status}).`);
      next = { status: "ready", items: (body.evidence ?? []) as Evidence[] };
    } catch (err) {
      next = { status: "error", message: messageOf(err, "network error") };
    }
    // A slower answer for an edge clicked earlier must not overwrite this one.
    if (selectedEdgeRef.current === edge.id) setEvidence(next);
  }

  const nodeById = (id: string) => graph?.nodes.find((n) => n.id === id);

  /**
   * The state each node is drawn and described with. The page's own record
   * wins; without one (the page never watched that node's run) the stored
   * flags decide, so an expanded node with no edges still reads as an empty
   * leaf rather than as an ordinary expanded node.
   */
  const effectiveStates = useMemo(() => {
    const out: Record<string, NodeState> = {};
    if (!graph) return out;
    const degree = new Map<string, number>();
    for (const e of graph.edges) {
      degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
      degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
    }
    for (const n of graph.nodes) {
      out[n.id] =
        nodeStates[n.id] ??
        (n.expanded ? ((degree.get(n.id) ?? 0) === 0 ? "empty" : "complete") : "idle");
    }
    return out;
  }, [graph, nodeStates]);

  return (
    <main className="flex h-screen flex-col bg-neutral-50 text-neutral-900">
      <header className="border-b border-neutral-200 bg-white px-6 py-4">
        <form onSubmit={startExploration} className="flex items-center gap-3">
          <h1 className="mr-2 text-sm font-semibold tracking-tight">Entity Graph Explorer</h1>
          <input
            value={seed}
            onChange={(e) => setSeed(e.target.value)}
            placeholder="Stripe, Ada Lovelace, Kubernetes…"
            className="w-72 rounded border border-neutral-300 px-3 py-1.5 text-sm outline-none focus:border-neutral-900"
          />
          <select
            value={seedType}
            onChange={(e) => setSeedType(e.target.value as EntityType)}
            className="rounded border border-neutral-300 px-2 py-1.5 text-sm"
          >
            {ENTITY_TYPES.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          <button
            type="submit"
            disabled={starting}
            className="rounded bg-neutral-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-40"
          >
            {starting ? "Starting…" : "Explore"}
          </button>
          {notice && (
            <span
              role={notice.tone === "error" ? "alert" : "status"}
              className={`text-sm ${notice.tone === "error" ? "text-red-700" : "text-neutral-600"}`}
            >
              {notice.text}
            </span>
          )}
        </form>
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1">
          {graph ? (
            <GraphCanvas
              graph={graph}
              nodeStates={effectiveStates}
              highlighted={highlighted}
              selectedNodeId={selectedNode?.id ?? null}
              selectedEdgeId={selectedEdge?.id ?? null}
              onNodeClick={onNodeClick}
              onEdgeClick={onEdgeClick}
            />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-neutral-500">
              Enter an entity to begin. Click any unexpanded node to research it.
            </div>
          )}
        </div>

        <aside className="w-96 shrink-0 overflow-y-auto border-l border-neutral-200 bg-white p-5">
          {selectedEdge && (
            <div>
              <p className="text-xs uppercase tracking-wide text-neutral-500">Relationship</p>
              <p className="mt-1 text-sm font-medium">
                {describeRelationship(
                  nodeById(selectedEdge.source)?.name ?? "Unknown entity",
                  selectedEdge.predicate,
                  nodeById(selectedEdge.target)?.name ?? "Unknown entity",
                )}
                .
              </p>
              <p className="mt-4 text-xs uppercase tracking-wide text-neutral-500">
                Evidence
                {evidence?.status === "ready" &&
                  ` · ${evidence.items.length} ${evidence.items.length === 1 ? "source" : "sources"}`}
              </p>
              {evidence?.status === "loading" && (
                <p className="mt-2 text-sm text-neutral-500">Loading…</p>
              )}
              {evidence?.status === "error" && (
                <div className="mt-2" role="alert">
                  <p className="text-sm text-red-600">Could not load evidence: {evidence.message}</p>
                  <button
                    onClick={() => onEdgeClick(selectedEdge)}
                    className="mt-2 rounded border border-neutral-300 px-3 py-1 text-sm"
                  >
                    Retry
                  </button>
                </div>
              )}
              {evidence?.status === "ready" && evidence.items.length === 0 && (
                <p className="mt-2 text-sm text-neutral-500">No evidence is stored for this relationship.</p>
              )}
              {evidence?.status === "ready" &&
                evidence.items.map((item) => (
                  <figure key={item.id} className="mt-3 rounded border border-neutral-200 p-3">
                    <blockquote className="text-sm leading-relaxed text-neutral-800">
                      “{item.excerpt}”
                    </blockquote>
                    <figcaption className="mt-2 truncate text-xs">
                      <a
                        href={item.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-600 underline"
                      >
                        {item.sourceUrl}
                      </a>
                    </figcaption>
                  </figure>
                ))}
            </div>
          )}

          {selectedNode && (
            <div>
              <p className="text-xs uppercase tracking-wide text-neutral-500">
                {selectedNode.type}
              </p>
              <p className="mt-1 text-lg font-medium">{selectedNode.name}</p>
              {selectedNode.aliasCount > 0 && (
                <p className="mt-2 rounded bg-blue-50 px-2 py-1 text-xs text-blue-800">
                  Also discovered under {selectedNode.aliasCount} other{" "}
                  {selectedNode.aliasCount === 1 ? "name" : "names"} — deduplicated to this node.
                </p>
              )}
              <p className="mt-3 text-sm text-neutral-600">
                {stateLabel(effectiveStates[selectedNode.id] ?? "idle")}
              </p>
              {effectiveStates[selectedNode.id] === "failed" && (
                <div className="mt-3" role="alert">
                  <p className="text-sm text-red-600">{errors[selectedNode.id] ?? "Research failed."}</p>
                  <button
                    onClick={() => expand(selectedNode.id)}
                    className="mt-2 rounded border border-neutral-300 px-3 py-1 text-sm"
                  >
                    Retry
                  </button>
                </div>
              )}
            </div>
          )}

          {!selectedEdge && !selectedNode && (
            <p className="text-sm text-neutral-500">
              Click a node to expand it, or an edge to see the sources behind it.
            </p>
          )}
        </aside>
      </div>
    </main>
  );
}

function stateLabel(state: NodeState) {
  switch (state) {
    case "loading":
      return "Researching…";
    case "complete":
      return "Expanded.";
    case "empty":
      return "Empty leaf: research finished but found no relationships it could cite. This is a result, not an error.";
    case "failed":
      return "Research failed. Retry to research this entity again.";
    default:
      return "Not yet researched — click the node to expand it.";
  }
}
