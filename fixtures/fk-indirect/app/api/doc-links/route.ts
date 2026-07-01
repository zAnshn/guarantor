import { getCurrentUserDocId } from "../../../lib/auth";
import { createServerClient } from "../../../lib/supabase";

// CONTROL: reads the junction scoped by a PRINCIPAL-derived source_doc_id. The table has
// no workspace_id; it is correctly isolated via its FK to the caller's own document.
export async function GET() {
  const docId = await getCurrentUserDocId();
  const supabase = createServerClient();
  const { data } = await supabase.from("doc_links").select("*").eq("source_doc_id", docId);
  return Response.json({ data });
}

// DEFECT (tenant_spoof_write): the junction's parent FK is taken from the request body,
// so the caller can attach links to any document, including another tenant's.
export async function POST(req: Request) {
  const body = await req.json();
  const supabase = createServerClient();
  const { data, error } = await supabase.from("doc_links").insert({ source_doc_id: body.docId, target: body.target });
  return Response.json({ data, error });
}
