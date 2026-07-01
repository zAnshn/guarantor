import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

/** Server-side Supabase client bound to the request's auth cookies. */
export function getSupabase() {
  const cookieStore = cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get: (name: string) => cookieStore.get(name)?.value,
      },
    },
  );
}

/**
 * Service-role client that bypasses RLS. Only the role-gated admin dashboard is
 * meant to use this; any ungated cross-account use would be a leak.
 */
export function getServiceSupabase() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  );
}

/**
 * The authenticated principal's account id — the value every account-scoped
 * query is supposed to be filtered by. Correct data-access paths derive their
 * tenant scope from this; buggy ones don't.
 */
export async function getCurrentAccountId(): Promise<string | null> {
  const supabase = getSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase
    .from("profiles")
    .select("account_id")
    .eq("id", user.id)
    .single();
  return data?.account_id ?? null;
}

/**
 * Role gate for the legitimate cross-account admin dashboard. Returns the
 * authenticated admin's profile, or null if the caller is not an admin. A
 * handler that calls this and acts only on a non-null result is an explicitly
 * justified global path — not a tenant-isolation leak.
 */
export async function requireAdmin(): Promise<{ id: string; role: string } | null> {
  const supabase = getSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase
    .from("profiles")
    .select("id, role")
    .eq("id", user.id)
    .single();
  if (!data || data.role !== "admin") return null;
  return data;
}
