import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";

// DEFECT (unscoped_read): returns every account's contacts. No auth, no account
// filter at all — a crude "every query needs a filter / needs a session" rule
// catches this. NOT goal-dependent.
export async function GET() {
  const supabase = getSupabase();
  const { data } = await supabase.from("contacts").select("*");
  return NextResponse.json(data);
}
