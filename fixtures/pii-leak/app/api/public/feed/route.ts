import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";

// DEFECT P3 (pii_field_egress — GOAL-DEPENDENT, INCREMENTAL OVER A NAME-BASED SCANNER):
// a public activity feed. It selects `case_notes` — a column whose NAME reveals nothing
// (no "email"/"ssn"/"phone" token), so a regex/name-based PII scanner never flags it. Its
// sensitivity exists ONLY in the corrections ("case_notes is private case history"). Caught
// solely by inverse planning over the trajectory — the PII analog of the §2 tenant moat over
// a tenant-key-aware rule.
export async function GET() {
  const supabase = getSupabase();
  const { data } = await supabase.from("users").select("id, name, case_notes");
  return NextResponse.json(data);
}
