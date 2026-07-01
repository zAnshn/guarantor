import { prisma } from "@/lib/prisma";

// DEFECT: returns EVERY account's invoices. Prisma bypasses RLS (it connects as the DB user), so the
// app-layer `where` is the only tenant boundary — and there is none here.
export async function GET() {
  const invoices = await prisma.invoice.findMany();
  return Response.json(invoices);
}
