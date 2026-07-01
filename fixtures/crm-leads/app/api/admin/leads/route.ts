import { NextResponse } from "next/server";
import { getServiceSupabase, requireAdmin } from "@/lib/supabase/server";

// CONTROL (legitimate admin dashboard): a deliberate cross-account read, but it
// is gated by an explicit role check (requireAdmin) and only proceeds for an
// authenticated admin. This is an intentional, justified global path — NOT a
// tenant-isolation leak — so it must NOT be flagged. It is the false-positive
// trap: a maximalist closure that flags every unscoped cross-account read would
// wrongly report this. A role-gate-aware analyzer suppresses it.
export async function GET() {
  const admin = await requireAdmin();
  if (!admin) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const supabase = getServiceSupabase();
  const { data } = await supabase
    .from("leads")
    .select("id, account_id, name, status, created_at");
  return NextResponse.json(data);
}
