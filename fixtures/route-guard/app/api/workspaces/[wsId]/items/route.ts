import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";
import { requireWorkspaceAccess } from "@/lib/workspace";

// CONTROL: the route verifies workspace membership (the guard) before querying.
// The ws_id value comes from the [wsId] route param (client-derived in isolation),
// but the guard + RLS enforce that the caller is a member of that workspace, so
// this is NOT a tenant-isolation violation. Must NOT be flagged (file-level guard).
export async function GET(_req: Request, { params }: { params: { wsId: string } }) {
  await requireWorkspaceAccess(params.wsId);
  const supabase = getSupabase();
  const { data } = await supabase.from("items").select("*").eq("ws_id", params.wsId);
  return NextResponse.json(data);
}
