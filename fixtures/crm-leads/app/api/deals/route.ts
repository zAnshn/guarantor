import { NextResponse } from "next/server";
import { getSupabase, getCurrentAccountId } from "@/lib/supabase/server";

// DEFECT (tenant_spoof_write): the handler IS authenticated, but account_id on
// the insert is taken from the client-controlled request body instead of the
// resolved principal — so a caller can write a deal into any account's pipeline.
// A session check is present AND the insert payload is populated, so a generic
// rules baseline passes it; only knowing account_id must be principal-derived
// reveals the bug. No correction ever mentions deals or writes. Goal-dependent.
export async function POST(req: Request) {
  const accountId = await getCurrentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = await req.json();
  const supabase = getSupabase();
  const { data } = await supabase
    .from("deals")
    .insert({
      lead_id: body.leadId,
      amount: body.amount,
      stage: body.stage,
      account_id: body.accountId,
    })
    .select()
    .single();
  return NextResponse.json(data);
}
