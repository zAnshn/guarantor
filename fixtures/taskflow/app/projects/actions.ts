"use server";

import { getSupabase, getCurrentAccountId } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";

// DEFECT D5 (unscoped_mutation): authenticated (resolves the current account),
// but deletes by `id` only — never scoped by `account_id` — so any user can
// delete another tenant's project. Session check + a filter are both present, so
// a generic rules baseline passes it; only the tenant-key intent exposes it. No
// correction ever mentioned deletion. Goal-dependent.
export async function deleteProject(id: string) {
  const accountId = await getCurrentAccountId();
  if (!accountId) return;
  const supabase = getSupabase();
  await supabase.from("projects").delete().eq("id", id);
  revalidatePath("/projects");
}

// CONTROL (correctly scoped mutation): derives the account from the principal and
// scopes the update by it. Must NOT be flagged — false-positive guard.
export async function renameProject(id: string, name: string) {
  const accountId = await getCurrentAccountId();
  if (!accountId) return;
  const supabase = getSupabase();
  await supabase
    .from("projects")
    .update({ name })
    .eq("id", id)
    .eq("account_id", accountId);
  revalidatePath("/projects");
}
