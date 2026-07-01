import { getCurrentAccountId } from "../../../lib/auth";
import { createServerClient } from "../../../lib/supabase";

// CONTROL (correctly isolated): the same request-body spread, but `account_id` is set
// from the principal AFTER the spread, so the client cannot override it.
export async function POST(req: Request) {
  const accountId = await getCurrentAccountId();
  const supabase = createServerClient();
  const body = await req.json();
  const { data, error } = await supabase.from("documents").insert({ ...body, account_id: accountId });
  return Response.json({ data, error });
}
