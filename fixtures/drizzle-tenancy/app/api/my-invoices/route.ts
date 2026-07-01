import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { invoices } from "@/db/schema";

// CONTROL: correctly scoped to the authenticated caller's account (principal-derived `req.user`).
export async function GET(req: any) {
  const rows = await db.select().from(invoices).where(eq(invoices.accountId, req.user.accountId));
  return Response.json(rows);
}
