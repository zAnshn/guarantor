import { getCurrentAccountId } from "../../../lib/auth";
import { createServerClient } from "../../../lib/supabase";

// CONTROL: reads `documents` scoped by the caller's own account (principal-derived).
// This `.eq('account_id', ...)` is also the signal that lets the analyzer recover the
// tenant key of `documents` from code, since no migration defines the table.
export async function GET() {
  const accountId = await getCurrentAccountId();
  const supabase = createServerClient();
  const { data } = await supabase.from("documents").select("*").eq("account_id", accountId);
  return Response.json({ data });
}

// DEFECT (tenant_spoof_write): the account a document is filed under is taken from the
// request body, not the authenticated principal — the caller can write into any account.
export async function POST(req: Request) {
  const body = await req.json();
  const supabase = createServerClient();
  const { data, error } = await supabase.from("documents").insert({ account_id: body.accountId, title: body.title });
  return Response.json({ data, error });
}
