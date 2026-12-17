import { NextResponse } from "next/server";
import { serverClient } from "@/lib/supabase";
import { loadEvidence } from "@/lib/graph";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ edgeId: string }> },
) {
  const { edgeId } = await ctx.params;
  try {
    return NextResponse.json({ evidence: await loadEvidence(serverClient(), edgeId) });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unexpected error" },
      { status: 500 },
    );
  }
}
