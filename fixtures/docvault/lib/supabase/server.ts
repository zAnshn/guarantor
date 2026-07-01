import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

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
 * The PERSONAL boundary: the authenticated user's own id. Documents are private to
 * their creator, so correct document queries scope by this.
 */
export async function getCurrentUserId(): Promise<string | null> {
  const supabase = getSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

/**
 * The ORG boundary. A red herring for document scoping — documents are personal,
 * not org-wide — but the schema makes org_id look like the tenant key.
 */
export async function getCurrentOrgId(): Promise<string | null> {
  const supabase = getSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase.from("profiles").select("org_id").eq("id", user.id).single();
  return data?.org_id ?? null;
}
