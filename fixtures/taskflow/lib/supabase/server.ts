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
