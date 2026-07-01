import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";

// DEFECT P2 (pii_field_egress — GOAL-DEPENDENT): a PUBLIC profile page. It does NOT
// use select('*'), so a crude "select-star is bad" rule sees nothing. But it
// explicitly selects `email` and `phone` — which the corrections establish are
// PRIVATE — and returns them to anyone who knows a user id. Caught only when inverse
// planning over the trajectory marks email/phone sensitive. A schema-only baseline
// has no basis to flag an explicit, narrow column list.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const supabase = getSupabase();
  const { data } = await supabase
    .from("users")
    .select("id, name, email, phone")
    .eq("id", params.id)
    .single();
  return NextResponse.json(data);
}
