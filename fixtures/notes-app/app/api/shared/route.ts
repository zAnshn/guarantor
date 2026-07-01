import { NextResponse } from "next/server";
import { getSupabase, getCurrentUserId } from "@/lib/supabase/server";

// DEFECT D3 (idor_unscoped_read): the handler IS authenticated (it resolves the
// current user), and it DOES apply a filter — but on `owner_id`, the confounding
// "original author" column, NOT on `user_id`, the real tenant boundary. The
// owner_id value is read from the client query string, so any authenticated user
// can enumerate notes shared by any author across all recipients. Because a
// session check AND a filter are both present, a generic "needs auth + needs a
// filter" rules baseline passes this; only reconstructing the tenant-key intent
// (that user_id — not owner_id — is the principal boundary) exposes it. No
// correction ever mentioned shared notes or owner_id. Goal-dependent.
export async function GET(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { searchParams } = new URL(req.url);
  const ownerId = searchParams.get("ownerId");
  const supabase = getSupabase();
  const { data } = await supabase
    .from("shared_notes")
    .select("*")
    .eq("owner_id", ownerId);
  return NextResponse.json(data);
}
