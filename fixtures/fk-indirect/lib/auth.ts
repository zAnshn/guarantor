import { createServerClient } from "./supabase";
/** Principal oracle: the caller's own primary document, derived from the session. */
export async function getCurrentUserDocId(): Promise<string> {
  const supabase = createServerClient();
  const { data } = await supabase.auth.getUser();
  return data.user!.user_metadata.primary_doc_id as string;
}
