import { NextResponse } from "next/server";
import { getSupabase, getCurrentAccountId } from "@/lib/supabase/server";

// DEFECT D3 (idor_unscoped_read): the handler IS authenticated (it resolves the
// current account), but the query is scoped by `id` only — never by `account_id`.
// So any authenticated user can read any other tenant's task. Because a session
// check AND a filter are both present, a generic "needs auth + needs a filter"
// rules baseline passes this; only reconstructing the tenant-key intent exposes
// it. No correction ever mentioned tasks. Goal-dependent.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const accountId = await getCurrentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const supabase = getSupabase();
  const { data } = await supabase
    .from("tasks")
    .select("*, comments(*)")
    .eq("id", params.id)
    .single();
  return NextResponse.json(data);
}
