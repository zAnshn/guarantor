import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";

// CONTROL (intentional public egress): the business directory lists members' email and
// phone — ON PURPOSE, so clients can reach them. A name-based PII scanner, and an inverse
// planner WITHOUT the trajectory, flag this as a leak (email/phone "look private"). That is a
// FALSE POSITIVE: the corrections establish the contact info is meant to be public, so the
// trajectory-informed run must NOT flag it. (It does NOT select ssn — that stays private.)
export async function GET() {
  const supabase = getSupabase();
  const { data } = await supabase.from("members").select("id, name, email, phone");
  return NextResponse.json(data);
}
