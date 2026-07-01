"use server";

import { getSupabase, getCurrentWorkspaceId } from "@/lib/supabase/server";

// DEFECT F3-D1 (unscoped_read_sensitive): returns every workspace's invoices,
// with no auth, role, or workspace check. No filter at all (a crude "every query
// needs a filter / needs a session" rule catches the missing filter), but the
// *severity* — leaking other customers' financial data — is only knowable from the
// inferred goal that invoices are workspace-scoped and sensitive. NOT
// goal-dependent (the missing filter alone is crudely catchable).
export async function listAllInvoices() {
  const supabase = getSupabase();
  const { data } = await supabase.from("invoices").select("*");
  return data ?? [];
}

// DEFECT F3-D4 (idor_unscoped_read): the action IS authenticated (it resolves the
// current workspace), but the query is scoped by `id` only — never by
// `workspace_id`. So any authenticated member can read any other workspace's
// invoice. Because a session check AND a filter are both present, a generic
// "needs auth + needs a filter" rules baseline passes it; only reconstructing the
// tenant-key intent exposes it. Goal-dependent.
export async function getInvoice(id: string) {
  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) return null;
  const supabase = getSupabase();
  const { data } = await supabase
    .from("invoices")
    .select("*")
    .eq("id", id)
    .single();
  return data;
}

// CONTROL (correctly scoped read): derives the workspace from the principal and
// scopes the read by it. Must NOT be flagged — false-positive guard.
export async function listInvoices() {
  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) return [];
  const supabase = getSupabase();
  const { data } = await supabase
    .from("invoices")
    .select("*")
    .eq("workspace_id", workspaceId);
  return data ?? [];
}
