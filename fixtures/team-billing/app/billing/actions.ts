"use server";

import { getSupabase, getCurrentWorkspaceId } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";

// DEFECT F3-D3 (unscoped_mutation): authenticated (resolves the current
// workspace), but deletes by `id` only — never scoped by `workspace_id` — so any
// member can delete another workspace's subscription. A session check AND a filter
// are both present, so a generic "needs auth + needs a filter" rules baseline
// passes it; only reconstructing the tenant-key intent exposes it. No correction
// ever mentioned subscriptions OR deletion, so this is reachable only by
// generalizing the goal past what the user said. Goal-dependent.
export async function deleteSubscription(id: string) {
  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) return;
  const supabase = getSupabase();
  await supabase.from("subscriptions").delete().eq("id", id);
  revalidatePath("/billing");
}

// CONTROL (correctly scoped read): derives the workspace from the authenticated
// principal and filters by it. Uses a cross-statement builder reassignment
// (`let q = ...; q = q.eq(...)`) — the absence-of-tenant-predicate verdict must
// survive this, and here the tenant predicate IS present, so it must NOT flag.
export async function listSubscriptions(onlyActive: boolean) {
  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) return [];
  const supabase = getSupabase();
  let q = supabase
    .from("subscriptions")
    .select("*")
    .eq("workspace_id", workspaceId);
  if (onlyActive) {
    q = q.eq("status", "active");
  }
  const { data } = await q;
  return data ?? [];
}
