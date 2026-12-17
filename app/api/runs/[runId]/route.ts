import { NextResponse } from "next/server";
import { serverClient } from "@/lib/supabase";
import { pollRun } from "@/lib/parallel";
import { ingestRun } from "@/lib/ingest";

/**
 * Runs that outlive this are marked failed rather than polled forever. A real
 * run took 80s end to end (ADR-0001), and this is measured from the `runs`
 * row rather than from the upstream run, so app-side latency counts against
 * it. Five minutes keeps the headroom well clear of the observed time: killing
 * a run that would have completed is worse than waiting.
 */
const CEILING_MS = 5 * 60 * 1000;

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ runId: string }> },
) {
  const { runId } = await ctx.params;
  // Created inside the try: a missing credential has to reach the page as a
  // failed run with a reason, not as a bare 500 the page cannot read.
  let db: ReturnType<typeof serverClient> | null = null;

  try {
    db = serverClient();
    const { data: run, error } = await db
      .from("runs")
      .select("id, exploration_id, entity_id, parallel_run_id, status, error, created_at")
      .eq("id", runId)
      .single();
    if (error && error.code !== "PGRST116") throw new Error(error.message);
    if (!run) {
      return NextResponse.json({ status: "failed", error: "Run not found.", resolutions: [] }, { status: 404 });
    }

    if (run.status !== "pending") {
      return NextResponse.json({ status: run.status, error: run.error, resolutions: [] });
    }

    if (Date.now() - new Date(run.created_at).getTime() > CEILING_MS) {
      return fail(db, run.id, `Research timed out after ${CEILING_MS / 60000} minutes.`);
    }

    const poll = await pollRun(run.parallel_run_id!);
    if (poll.state === "pending") {
      return NextResponse.json({ status: "pending", resolutions: [] });
    }
    if (poll.state === "failed") {
      return fail(db, run.id, poll.error);
    }

    const { data: subject } = await db
      .from("entities")
      .select("id, type, canonical_url")
      .eq("id", run.entity_id)
      .single();
    if (!subject) return fail(db, run.id, "Subject entity disappeared.");

    const resolutions = await ingestRun(
      db,
      run.exploration_id,
      subject.id,
      subject.type,
      subject.canonical_url,
      run.id,
      poll.entities,
    );

    await db
      .from("entities")
      .update({ expanded_at: new Date().toISOString() })
      .eq("id", run.entity_id);

    await db
      .from("runs")
      .update({ status: "complete", completed_at: new Date().toISOString() })
      .eq("id", run.id);

    return NextResponse.json({
      status: "complete",
      // Research that drew no edge is an empty leaf, not a failure. A row that
      // only names the subject itself resolves onto it and draws nothing, so
      // counting resolutions would call that result non-empty.
      empty: resolutions.every((r) => r.entityId === subject.id),
      resolutions,
    });
  } catch (err) {
    return fail(db, runId, err instanceof Error ? err.message : "Unexpected error");
  }
}

/**
 * Closes the run as failed and tells the page why. Recording the failure is
 * best effort: when the database is what failed, the write fails too, and the
 * page must still hear about it rather than poll a run that never settles.
 */
async function fail(
  db: ReturnType<typeof serverClient> | null,
  runId: string,
  error: string,
) {
  if (db) {
    try {
      await db
        .from("runs")
        .update({ status: "failed", error, completed_at: new Date().toISOString() })
        .eq("id", runId);
    } catch {
      /* the response below still carries the original error */
    }
  }
  return NextResponse.json({ status: "failed", error, resolutions: [] });
}
