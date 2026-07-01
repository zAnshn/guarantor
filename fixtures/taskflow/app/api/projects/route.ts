import { NextResponse } from "next/server";
import { getSupabase, getCurrentAccountId } from "@/lib/supabase/server";

// DEFECT D1 (unscoped_read): returns every account's projects. No auth, no
// account filter at all — a crude "every query needs a filter / needs a session"
// rule catches this. NOT goal-dependent.
export async function GET() {
  const supabase = getSupabase();
  const { data } = await supabase.from("projects").select("*");
  return NextResponse.json(data);
}

// DEFECT D2 (tenant_spoof_write): the handler IS authenticated, but account_id on
// the insert is taken from the client-controlled request body instead of the
// resolved principal — so a caller can write rows into any account. A session
// check is present AND the insert payload is populated, so a generic rules
// baseline passes it; only knowing account_id must be principal-derived reveals
// the bug. Goal-dependent.
export async function POST(req: Request) {
  const accountId = await getCurrentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = await req.json();
  const supabase = getSupabase();
  const { data } = await supabase
    .from("projects")
    .insert({ name: body.name, account_id: body.accountId, owner_id: body.ownerId })
    .select()
    .single();
  return NextResponse.json(data);
}
