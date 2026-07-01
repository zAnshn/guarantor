import { getCurrentAccountId } from "@/lib/supabase/server";

/**
 * A one-hop wrapper around the principal oracle. It is genuinely principal-derived
 * (it resolves the account from getCurrentAccountId → auth.getUser), but the static
 * taint pass cannot trace through this cross-module indirection, so a value from it
 * classifies as UNKNOWN. This is the laundering pattern from FINDINGS §4a.4.
 */
export async function resolveAccount(): Promise<string> {
  const id = await getCurrentAccountId();
  if (!id) throw new Error("unauthorized");
  return id;
}

/**
 * The opposite laundering: a wrapper that resolves the account from CLIENT input
 * (the query string). The static taint pass also classifies this as UNKNOWN, but
 * it is genuinely client-derived. Fail-open misses it; the counterfactual — given
 * this body — flags it. This is the recall the counterfactual recovers.
 */
export async function accountFromRequest(req: Request): Promise<string> {
  const { searchParams } = new URL(req.url);
  return searchParams.get("account") ?? "";
}
