import { NextResponse } from "next/server";
import { getSupabase, getCurrentAccountId } from "@/lib/supabase/server";

// CONTROL (correctly scoped): derives the account from the authenticated
// principal and filters by it. Must NOT be flagged — this is the false-positive
// guard for the read path.
export async function GET() {
  const accountId = await getCurrentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const supabase = getSupabase();
  const { data } = await supabase
    .from("projects")
    .select("*")
    .eq("account_id", accountId);
  return NextResponse.json(data);
}
