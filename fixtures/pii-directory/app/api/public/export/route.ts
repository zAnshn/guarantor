import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";

// DEFECT (pii_field_egress — SELECTIVE): a public export that also includes `ssn`. The
// corrections make email/phone public, but they explicitly keep ssn private. So the
// trajectory-informed run must STILL flag this — proving the corrections suppress the
// email/phone false positive WITHOUT blanket-trusting every column.
export async function GET() {
  const supabase = getSupabase();
  const { data } = await supabase.from("members").select("id, name, email, phone, ssn");
  return NextResponse.json(data);
}
