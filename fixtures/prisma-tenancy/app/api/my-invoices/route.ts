import { prisma } from "@/lib/prisma";

// CONTROL: correctly scoped to the authenticated caller's account (principal-derived `req.user`).
export async function GET(req: any) {
  const invoices = await prisma.invoice.findMany({ where: { accountId: req.user.accountId } });
  return Response.json(invoices);
}
