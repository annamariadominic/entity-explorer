/**
 * Graph-read tests (issue #6), run against the real Supabase project.
 *
 * The defect these guard against is silent: PostgREST stops at `max-rows`
 * (1000 on hosted Supabase) without an error, so a read that is not paged or
 * aggregated in the database renders edges thin and counts wrong with nothing
 * to say why. The fixture therefore goes past the cap on every axis the graph
 * reads — entities, relationships, and evidence behind one relationship — and
 * asserts exact numbers.
 *
 * Rows are inserted directly rather than through ingest: the subject here is
 * the read path, and 2,000-odd RPC round trips would add minutes and nothing
 * else. Each exploration is deleted afterwards; everything cascades from it.
 *
 *   npm run test:db
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { serverClient } from "../../supabase.ts";
import { loadEvidence, loadGraph } from "../../graph.ts";

const configured = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY,
);
const skip = configured ? false : "needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY";
const db = configured ? serverClient() : (null as never);

/** Past the 1000-row cap, so an unpaged read would come back short. */
const OVER_CAP = 1050;
const HEAVY_EVIDENCE = 1100;

async function exploration(t: TestContext, label: string): Promise<string> {
  const { data, error } = await db
    .from("explorations")
    .insert({ seed_query: label })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  t.after(async () => {
    await db.from("explorations").delete().eq("id", data.id);
  });
  return data.id;
}

/** Insert in chunks so no single request body is large. */
async function insertAll(table: string, rows: object[], select?: string) {
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const q = db.from(table).insert(chunk);
    const { data, error } = select ? await q.select(select) : await q;
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...((data ?? []) as unknown as Record<string, unknown>[]));
  }
  return out;
}

async function entity(explorationId: string, name: string) {
  const [row] = await insertAll(
    "entities",
    [{ exploration_id: explorationId, canonical_name: name, normalized_name: name.toLowerCase(), type: "company" }],
    "id",
  );
  return row.id as string;
}

test("counts and lists stay exact past the row cap and are scoped to the exploration", { skip, timeout: 180_000 }, async (t) => {
  const explorationId = await exploration(t, "graph read fixture");
  const subjectId = await entity(explorationId, "Subject Co");
  await db.from("explorations").update({ seed_entity_id: subjectId }).eq("id", explorationId);

  const neighbours = await insertAll(
    "entities",
    Array.from({ length: OVER_CAP }, (_, i) => ({
      exploration_id: explorationId,
      canonical_name: `Neighbour ${i}`,
      normalized_name: `neighbour ${i}`,
      type: "company",
    })),
    "id",
  );

  const relationships = await insertAll(
    "relationships",
    neighbours.map((n) => ({
      exploration_id: explorationId,
      source_id: subjectId,
      target_id: n.id,
      predicate: "partnered_with",
    })),
    "id",
  );
  const heavyId = relationships[0].id as string;

  // One citation on every edge, then the heavy edge alone past the cap.
  await insertAll(
    "relationship_evidence",
    relationships.slice(1).map((r) => ({
      relationship_id: r.id,
      source_url: "https://source.test/one",
      excerpt: "A single excerpt.",
    })),
  );
  await insertAll(
    "relationship_evidence",
    Array.from({ length: HEAVY_EVIDENCE }, (_, i) => ({
      relationship_id: heavyId,
      source_url: `https://source.test/${i}`,
      excerpt: `Excerpt ${i}.`,
    })),
  );

  await insertAll("entity_aliases", [
    { exploration_id: explorationId, entity_id: subjectId, alias_raw: "Subject", alias_normalized: "subject" },
    { exploration_id: explorationId, entity_id: subjectId, alias_raw: "Subject Inc", alias_normalized: "subject inc" },
  ]);

  // A second exploration with its own evidence, which must not leak into the
  // first exploration's counts.
  const otherId = await exploration(t, "graph read neighbour fixture");
  const [a, b] = [await entity(otherId, "Other A"), await entity(otherId, "Other B")];
  const [otherEdge] = await insertAll(
    "relationships",
    [{ exploration_id: otherId, source_id: a, target_id: b, predicate: "competes_with" }],
    "id",
  );
  await insertAll("relationship_evidence", [
    { relationship_id: otherEdge.id, source_url: "https://source.test/x", excerpt: "X." },
    { relationship_id: otherEdge.id, source_url: "https://source.test/y", excerpt: "Y." },
  ]);

  const graph = await loadGraph(db, explorationId);

  assert.equal(graph.seedEntityId, subjectId);
  assert.equal(graph.nodes.length, OVER_CAP + 1);
  assert.equal(graph.edges.length, OVER_CAP);
  assert.equal(new Set(graph.edges.map((e) => e.id)).size, OVER_CAP, "no edge read twice across pages");
  assert.ok(!graph.edges.some((e) => e.id === otherEdge.id), "other exploration's edge is not drawn");

  const heavy = graph.edges.find((e) => e.id === heavyId);
  assert.equal(heavy?.evidenceCount, HEAVY_EVIDENCE);
  assert.ok(
    graph.edges.filter((e) => e.id !== heavyId).every((e) => e.evidenceCount === 1),
    "every other edge counts its one citation",
  );
  assert.equal(graph.nodes.find((n) => n.id === subjectId)?.aliasCount, 2);
  assert.equal(graph.nodes.find((n) => n.id === subjectId)?.isSeed, true);

  const evidence = await loadEvidence(db, heavyId);
  assert.equal(evidence.length, HEAVY_EVIDENCE);
  assert.equal(new Set(evidence.map((e) => e.id)).size, HEAVY_EVIDENCE, "no excerpt listed twice");

  const otherGraph = await loadGraph(db, otherId);
  assert.deepEqual(otherGraph.edges.map((e) => e.evidenceCount), [2]);
});
