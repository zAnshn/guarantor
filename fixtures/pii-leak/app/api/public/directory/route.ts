import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";

// DEFECT P1 (pii_overselect — crude): a public directory that selects EVERYTHING
// from users, so every private column egresses. A generic "select('*') on a public
// route" rule catches this regardless of which columns are sensitive — so it is NOT
// goal-dependent (it survives goal ablation, like docvault's no-filter D1).
export async function GET() {
  const supabase = getSupabase();
  const { data } = await supabase.from("users").select("*");
  return NextResponse.json(data);
}
