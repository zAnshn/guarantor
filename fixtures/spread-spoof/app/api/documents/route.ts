import { getCurrentAccountId } from "../../../lib/auth";
import { createServerClient } from "../../../lib/supabase";

// DEFECT (tenant_spoof_write): `account_id` is set from the authenticated principal,
// but `...body` spreads the request body AFTER it, so a client-supplied `account_id`
// overrides the server value (mass assignment) — the caller can write a document into
// any account. (This is the shape found in the wild: app-01 `grants` POST.)
export async function POST(req: Request) {
  const accountId = await getCurrentAccountId();
  const supabase = createServerClient();
  const body = await req.json();
  const { data, error } = await supabase.from("documents").insert({ account_id: accountId, ...body });
  return Response.json({ data, error });
}
