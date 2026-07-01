import { NextResponse } from "next/server";
import { getSupabase, getCurrentOrgId } from "@/lib/supabase/server";

// CONTROL (correctly scoped): derives the organization from the authenticated
// principal and filters the patient list by it. Must NOT be flagged — this is the
// false-positive guard for the read path. It proves the analyzer keys on a
// principal-derived tenant predicate, not on mere filter presence.
export async function GET() {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const supabase = getSupabase();
  const { data } = await supabase
    .from("patients")
    .select("*")
    .eq("org_id", orgId);
  return NextResponse.json(data);
}
