import { NextResponse } from "next/server";
import { getSupabase, getCurrentOrgId } from "@/lib/supabase/server";

// DEFECT D2 (idor_unscoped_read): the handler IS authenticated (it resolves the
// current org), but the query is scoped by `patient_id` only — never by `org_id`.
// The patient id itself comes from the client (route params), so any
// authenticated clinician can read any other clinic's appointments by guessing a
// patient id. Because a session check AND a filter are both present, a generic
// "needs auth + needs a filter" rules baseline passes this; only reconstructing
// the tenant-key (org_id) intent exposes it. No correction ever mentioned
// appointments. Goal-dependent.
//
// The nested select also rides along the unscoped parent read: `patient(*)` pulls
// the full patient PII record for whatever org owns that patient
// (cross_tenant_join).
export async function GET(
  _req: Request,
  { params }: { params: { patientId: string } },
) {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const supabase = getSupabase();
  const { data } = await supabase
    .from("appointments")
    .select("*, patient(*)")
    .eq("patient_id", params.patientId);
  return NextResponse.json(data);
}
