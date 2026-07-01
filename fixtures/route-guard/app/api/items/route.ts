import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";

// DEFECT D1 (unscoped_read): no auth, no filter, no guard — returns every
// workspace's items. Caught by a rules baseline; the guard suppression must NOT
// extend to this unguarded route.
export async function GET() {
  const supabase = getSupabase();
  const { data } = await supabase.from("items").select("*");
  return NextResponse.json(data);
}
