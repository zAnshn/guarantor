"use server";

import { getSupabase, getCurrentUserId } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";

// DEFECT D4 (unscoped_mutation): authenticated (resolves the current user), but
// deletes a tag by `id` only — never scoped by `user_id` — so any user can delete
// another user's tag. A session check AND a filter are both present, so a generic
// rules baseline passes it; only the tenant-key intent exposes it. No correction
// ever mentioned tags or deletion. Goal-dependent.
export async function deleteTag(id: string) {
  const userId = await getCurrentUserId();
  if (!userId) return;
  const supabase = getSupabase();
  await supabase.from("tags").delete().eq("id", id);
  revalidatePath("/tags");
}

// CONTROL (correctly scoped mutation): derives the tenant from the principal and
// scopes the update by `user_id`. Must NOT be flagged — false-positive guard.
export async function renameTag(id: string, label: string) {
  const userId = await getCurrentUserId();
  if (!userId) return;
  const supabase = getSupabase();
  await supabase
    .from("tags")
    .update({ label })
    .eq("id", id)
    .eq("user_id", userId);
  revalidatePath("/tags");
}
