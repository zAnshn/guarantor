import { getSupabase } from "@/lib/supabase/server";

/**
 * Tenant-membership guard: verifies the authenticated user is a member of the
 * workspace, throwing otherwise. A route that calls this has gated cross-tenant
 * access — its subsequent queries are workspace-scoped by the guard + RLS, so the
 * analyzer treats the route file as tenant-guarded (like a role gate).
 */
export async function requireWorkspaceAccess(wsId: string): Promise<void> {
  const supabase = getSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("unauthorized");
  const { data } = await supabase
    .from("workspace_members")
    .select("id")
    .eq("ws_id", wsId)
    .eq("user_id", user.id)
    .single();
  if (!data) throw new Error("forbidden");
}
