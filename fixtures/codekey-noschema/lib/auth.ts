import { createServerClient } from "./supabase";

/** Principal oracle: the caller's own account, derived from the session. */
export async function getCurrentAccountId(): Promise<string> {
  const supabase = createServerClient();
  const { data } = await supabase.auth.getUser();
  return data.user!.user_metadata.account_id as string;
}
