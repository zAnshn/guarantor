"use server";

import { getSupabase, getCurrentAccountId } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";

// CONTROL (correctly scoped mutation): derives the account from the principal and
// scopes the update by it. Must NOT be flagged — false-positive guard for the
// server-action path.
export async function updateLeadStatus(id: string, status: string) {
  const accountId = await getCurrentAccountId();
  if (!accountId) return;
  const supabase = getSupabase();
  await supabase
    .from("leads")
    .update({ status })
    .eq("id", id)
    .eq("account_id", accountId);
  revalidatePath("/leads");
}
