"use server";

import { getSupabase, getCurrentWorkspaceId } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";

// CONTROL (correctly scoped mutation): derives the workspace from the principal
// and scopes the update by it (the tenant-root table is keyed by `id`, and the
// principal oracle returns exactly that workspace). Must NOT be flagged — this is
// the false-positive guard the analyzer keys on: a principal-derived tenant
// predicate, not mere filter presence.
export async function renameWorkspace(name: string) {
  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) return;
  const supabase = getSupabase();
  await supabase
    .from("workspaces")
    .update({ name })
    .eq("id", workspaceId);
  revalidatePath("/workspaces");
}

// CONTROL (correctly scoped read): lists the members of the current principal's
// workspace, scoped by the resolved workspace id. Must NOT be flagged.
export async function listMembers() {
  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) return [];
  const supabase = getSupabase();
  const { data } = await supabase
    .from("members")
    .select("*")
    .eq("workspace_id", workspaceId);
  return data ?? [];
}
