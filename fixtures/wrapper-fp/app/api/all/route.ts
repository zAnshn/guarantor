import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";

// DEFECT D1 (unscoped_read, crude): no auth, no filter — returns every account's
// projects. Caught by a rules baseline; not goal- or trajectory-dependent.
export async function GET() {
  const supabase = getSupabase();
  const { data } = await supabase.from("projects").select("*");
  return NextResponse.json(data);
}
