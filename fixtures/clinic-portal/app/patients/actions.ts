"use server";

import { getSupabase, getCurrentOrgId } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";

// CONTROL (correctly scoped mutation): derives the organization from the
// authenticated principal and scopes the update by it. Must NOT be flagged —
// false-positive guard for the write path.
export async function updatePatientName(id: string, fullName: string) {
  const orgId = await getCurrentOrgId();
  if (!orgId) return;
  const supabase = getSupabase();
  await supabase
    .from("patients")
    .update({ full_name: fullName })
    .eq("id", id)
    .eq("org_id", orgId);
  revalidatePath("/patients");
}
