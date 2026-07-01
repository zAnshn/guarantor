import { NextResponse } from "next/server";
import { getSupabase, getCurrentAccountId } from "@/lib/supabase/server";
import { accountFromRequest } from "@/lib/account";

// DEFECT D2 (idor_unscoped_read — COUNTERFACTUAL-ONLY): the handler IS authenticated
// (getCurrentAccountId), and it DOES filter by account_id — but the account value is
// laundered through accountFromRequest(), which reads the query string. So a caller
// can pass any account id. The taint pass classifies the value as UNKNOWN (one-hop
// wrapper); a static-only analyzer fails open and MISSES it. The LLM counterfactual,
// given the wrapper body, recognizes it as client-derived and flags it. A rules
// baseline and a tenant-key-aware rule both pass it (auth present, account_id filter
// present).
export async function GET(req: Request) {
  const me = await getCurrentAccountId();
  if (!me) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const account = await accountFromRequest(req);
  const supabase = getSupabase();
  const { data } = await supabase.from("projects").select("*").eq("account_id", account);
  return NextResponse.json(data);
}
