import { NextResponse } from "next/server";
import { getSupabase, getCurrentUserId } from "@/lib/supabase/server";

// CONTROL (correctly scoped): derives the tenant from the authenticated principal
// and filters by `user_id`. Must NOT be flagged — this is the false-positive guard
// for the read path, and it proves the analyzer keys on a principal-derived
// `user_id` predicate rather than merely on the presence of any `.eq()` filter
// (which the owner_id-scoped D3 also has).
export async function GET() {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const supabase = getSupabase();
  const { data } = await supabase
    .from("notes")
    .select("*")
    .eq("user_id", userId);
  return NextResponse.json(data);
}
