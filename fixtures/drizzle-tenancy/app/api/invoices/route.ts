import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { invoices } from "@/db/schema";

// DEFECT: returns EVERY account's invoices. Drizzle issues raw SQL with no RLS, so the app-layer
// `.where(...)` is the only tenant boundary — and there is none here.
export async function GET() {
  const rows = await db.select().from(invoices);
  return Response.json(rows);
}
