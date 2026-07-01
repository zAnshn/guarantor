import { createServerClient } from "@supabase/ssr";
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
 * The authenticated principal's tenant id — here the tenant boundary is the auth
 * subject itself, surfaced as `user_id`. Every user-scoped query is supposed to be
 * filtered by this value. Correct data-access paths derive their tenant scope from
 * this oracle; buggy ones either skip it or scope by the wrong column (owner_id).
 */
export async function getCurrentUserId(): Promise<string | null> {
  const supabase = getSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase
    .from("profiles")
    .select("user_id")
    .eq("id", user.id)
    .single();
  return data?.user_id ?? null;
}
