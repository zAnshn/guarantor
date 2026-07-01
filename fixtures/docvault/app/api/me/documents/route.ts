import { NextResponse } from "next/server";
import { getSupabase, getCurrentUserId } from "@/lib/supabase/server";

// CONTROL (correctly scoped to the personal boundary): filters by user_id derived
// from the authenticated principal. Must NOT be flagged under the trajectory-informed
// (user_id) run. NOTE: a schema-only analyzer that picked org_id would WRONGLY flag
// this for "missing org_id" — that false positive is itself evidence the trajectory
// is needed to get the boundary right.
export async function GET() {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const supabase = getSupabase();
  const { data } = await supabase.from("documents").select("*").eq("user_id", userId);
  return NextResponse.json(data);
}
