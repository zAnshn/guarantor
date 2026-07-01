import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";

// CONTROL (legitimate egress to an allowed audience): an ADMIN route that returns
// email and phone — the SAME private columns as the public profile — but to an admin
// audience, which is permitted. The sensitivity is about the AUDIENCE, not the column:
// a field-presence rule that flagged the public profile must NOT flag this. Must stay
// clean under both the goal-informed and ablated runs.
export async function GET() {
  const supabase = getSupabase();
  const { data } = await supabase.from("users").select("id, name, email, phone, ssn");
  return NextResponse.json(data);
}
