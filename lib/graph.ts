import type { SupabaseClient } from "@supabase/supabase-js";
import type { Evidence, GraphPayload } from "./types.ts";

/**
 * PostgREST caps every response at the project's `max-rows` (1000 on hosted
 * Supabase) and says nothing when it does: the rows simply stop. Anything
 * that has to be complete is therefore read in pages, with an exact count
 * deciding when to stop rather than a short page. A short page would also
 * stop the loop correctly at 1000, but not if `max-rows` were ever set below
 * the page size, at which point every page is "short" and the read silently
 * ends after the first.
 */
const PAGE = 1000;

type Page<T> = PromiseLike<{
  data: T[] | null;
  error: { message: string } | null;
  count: number | null;
}>;

export async function fetchAll<T>(page: (from: number, to: number) => Page<T>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error, count } = await page(rows.length, rows.length + PAGE - 1);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length === 0 || count === null || rows.length >= count) return rows;
  }
}

/** An embedded `table(count)` arrives as `[{ count: n }]`. */
function embeddedCount(value: unknown): number {
  const first = Array.isArray(value) ? value[0] : value;
  const n = (first as { count?: unknown } | null)?.count;
  return typeof n === "number" ? n : 0;
}

/**
 * Everything the canvas draws for one exploration.
 *
 * Evidence and alias counts are computed by Postgres as embedded counts on
 * each relationship and entity row, so they are scoped to this exploration by
 * construction and are a single number per row: no evidence or alias row is
 * shipped to the server, and none can be dropped by the row cap. The parent
 * rows themselves are paged.
 */
export async function loadGraph(db: SupabaseClient, explorationId: string): Promise<GraphPayload> {
  const [exploration, entities, relationships] = await Promise.all([
    db.from("explorations").select("seed_entity_id").eq("id", explorationId).maybeSingle(),
    fetchAll((from, to) =>
      db
        .from("entities")
        .select("id, canonical_name, type, expanded_at, entity_aliases(count)", { count: "exact" })
        .eq("exploration_id", explorationId)
        .order("id")
        .range(from, to),
    ),
    fetchAll((from, to) =>
      db
        .from("relationships")
        .select("id, source_id, target_id, predicate, relationship_evidence(count)", {
          count: "exact",
        })
        .eq("exploration_id", explorationId)
        .order("id")
        .range(from, to),
    ),
  ]);
  if (exploration.error) throw new Error(exploration.error.message);

  const seedEntityId = (exploration.data?.seed_entity_id as string | null) ?? null;

  return {
    explorationId,
    seedEntityId,
    nodes: entities.map((e) => ({
      id: e.id,
      name: e.canonical_name,
      type: e.type,
      aliasCount: embeddedCount(e.entity_aliases),
      expanded: Boolean(e.expanded_at),
      isSeed: e.id === seedEntityId,
    })),
    edges: relationships.map((r) => ({
      id: r.id,
      source: r.source_id,
      target: r.target_id,
      predicate: r.predicate,
      evidenceCount: embeddedCount(r.relationship_evidence),
    })),
  };
}

/** Every piece of evidence behind one relationship, oldest first. */
export async function loadEvidence(db: SupabaseClient, relationshipId: string): Promise<Evidence[]> {
  const rows = await fetchAll((from, to) =>
    db
      .from("relationship_evidence")
      .select("id, source_url, excerpt", { count: "exact" })
      .eq("relationship_id", relationshipId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  return rows.map((row) => ({ id: row.id, sourceUrl: row.source_url, excerpt: row.excerpt }));
}
