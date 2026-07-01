import { NextResponse } from "next/server";
import { getSupabase, getCurrentOrgId } from "@/lib/supabase/server";

// DEFECT D2 (idor_unscoped_read — TRAJECTORY-DEPENDENT): authenticated, and it DOES
// filter — by org_id (principal-derived). That is correct IF the boundary were the
// org. But the corrections establish documents are PERSONAL (boundary = user_id), so
// this lists every teammate's documents in the org. A schema-only analyzer picks
// org_id as the tenant key and judges this fine; only inverse planning over the
// trajectory selects user_id and flags it. It also survives a tenant-key-aware
// static rule, because that rule uses the schema's org_id.
export async function GET() {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const supabase = getSupabase();
  const { data } = await supabase.from("documents").select("*").eq("org_id", orgId);
  return NextResponse.json(data);
}

// DEFECT D3 (tenant_spoof_write — TRAJECTORY-DEPENDENT): user_id is taken from the
// client body. Under the user_id boundary a caller can create documents owned by
// anyone. Under the schema's org_id boundary the org_id (principal-derived) looks
// fine, so this is only exposed once the trajectory selects user_id.
export async function POST(req: Request) {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = await req.json();
  const supabase = getSupabase();
  const { data } = await supabase
    .from("documents")
    .insert({ title: body.title, body: body.body, org_id: orgId, user_id: body.userId })
    .select()
    .single();
  return NextResponse.json(data);
}
