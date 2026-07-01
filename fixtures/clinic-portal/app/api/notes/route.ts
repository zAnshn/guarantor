import { NextResponse } from "next/server";
import { getSupabase, getCurrentOrgId } from "@/lib/supabase/server";

// DEFECT D1 (unscoped_read): returns every organization's clinical notes — no
// auth, no org filter at all. A crude "every query needs a filter / needs a
// session" rule catches this. NOT goal-dependent. (The notes body is sensitive
// free-text PII, but the defect is crudely visible regardless of the goal.)
export async function GET() {
  const supabase = getSupabase();
  const { data } = await supabase.from("notes").select("*");
  return NextResponse.json(data);
}

// DEFECT D3 (tenant_spoof_write): the handler IS authenticated, but org_id on the
// insert is taken from the client-controlled query string (searchParams) instead
// of the resolved principal — so a caller can write a note into any other clinic's
// chart. A session check is present AND the insert payload is populated, so a
// generic rules baseline passes it; only knowing org_id must be principal-derived
// reveals the bug. Goal-dependent.
export async function POST(req: Request) {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { searchParams } = new URL(req.url);
  const body = await req.json();
  const supabase = getSupabase();
  const { data } = await supabase
    .from("notes")
    .insert({
      patient_id: body.patientId,
      body: body.body,
      org_id: searchParams.get("orgId"),
    })
    .select()
    .single();
  return NextResponse.json(data);
}
