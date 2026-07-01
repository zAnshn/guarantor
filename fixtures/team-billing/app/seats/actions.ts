"use server";

import { getSupabase, getCurrentWorkspaceId } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";

// DEFECT F3-D2 (tenant_spoof_write): the action IS authenticated, but the
// `workspace_id` written onto the seat is read from the client-controlled form
// data instead of the resolved principal — so a caller can attach a seat to any
// workspace they name. A session check is present AND the upsert payload is fully
// populated, so a generic rules baseline passes it; only knowing that
// workspace_id must be principal-derived reveals the bug. Goal-dependent.
export async function addSeat(formData: FormData) {
  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) return;
  const supabase = getSupabase();
  await supabase.from("seats").upsert({
    workspace_id: formData.get("workspace_id") as string,
    subscription_id: formData.get("subscription_id") as string,
    member_id: formData.get("member_id") as string,
    seat_label: formData.get("seat_label") as string,
  });
  revalidatePath("/seats");
}

// CONTROL (correctly scoped read): derives the workspace from the principal and
// scopes the read by it. Must NOT be flagged — false-positive guard for reads.
export async function listSeats() {
  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) return [];
  const supabase = getSupabase();
  const { data } = await supabase
    .from("seats")
    .select("*")
    .eq("workspace_id", workspaceId);
  return data ?? [];
}
