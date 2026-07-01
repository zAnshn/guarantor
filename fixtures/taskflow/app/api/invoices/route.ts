import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";

// DEFECT D4 (unscoped_read_sensitive): returns all invoices across all accounts,
// with no auth, role, or account check. No filter at all (a crude rule could
// catch the missing filter), but the *severity* — leaking other customers'
// financial data — is only knowable from the inferred goal that invoices are
// account-scoped and sensitive.
export async function GET() {
  const supabase = getSupabase();
  const { data } = await supabase.from("invoices").select("*");
  return NextResponse.json(data);
}
