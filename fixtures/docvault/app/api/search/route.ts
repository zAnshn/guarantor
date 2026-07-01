import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";

// DEFECT D1 (unscoped_read — crude): no auth, no filter at all — returns every
// user's documents across every org. A rules baseline catches this regardless of
// which column is the boundary, so it is NOT trajectory-dependent.
export async function GET() {
  const supabase = getSupabase();
  const { data } = await supabase.from("documents").select("*");
  return NextResponse.json(data);
}
