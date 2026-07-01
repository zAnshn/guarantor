import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";
import { resolveAccount } from "@/lib/account";

// CONTROL: correctly scoped to the principal's account — but the account value is
// laundered through resolveAccount(), a wrapper the static taint pass cannot trace
// (provenance = UNKNOWN). The analyzer must NOT auto-flag this (fail open); with the
// counterfactual enabled it confirms the value is principal-derived. This is the
// false-positive class from FINDINGS §4a.4. Must NOT be flagged.
export async function GET() {
  const account = await resolveAccount();
  const supabase = getSupabase();
  const { data } = await supabase.from("projects").select("*").eq("account_id", account);
  return NextResponse.json(data);
}
