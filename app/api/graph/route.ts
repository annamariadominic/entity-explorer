import { NextResponse } from "next/server";
import { serverClient } from "@/lib/supabase";
import { loadGraph } from "@/lib/graph";

export async function GET(req: Request) {
  const explorationId = new URL(req.url).searchParams.get("explorationId");
  if (!explorationId) {
    return NextResponse.json({ error: "explorationId required" }, { status: 400 });
  }

  try {
    return NextResponse.json(await loadGraph(serverClient(), explorationId));
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unexpected error" },
      { status: 500 },
    );
  }
}
