import type { ProjectInputs } from "../../engine/types";
import type { TableColumns } from "./types";

/** Column names that LOOK like contact/identity PII — a seed for inverse planning ONLY.
 *  The analyzer never uses this list; which columns are actually private comes from the goal. */
export const PII_NAME_RE =
  /\b(email|e_mail|phone|mobile|ssn|social_security|dob|date_of_birth|birth|address|street|postal|zip|tax_id|passport|credit|card_number|iban|account_number|salary)\b/i;

const CREATE_TABLE_RE = /create\s+table\s+(?:if\s+not\s+exists\s+)?["']?(\w+)["']?\s*\(([\s\S]*?)\)\s*;/gi;

/** Parse `create table` blocks into {table, columns} from the migration SQL. */
export function parseTables(inputs: ProjectInputs): TableColumns[] {
  const out: TableColumns[] = [];
  for (const src of inputs.schemaSources) {
    for (const m of src.content.matchAll(CREATE_TABLE_RE)) {
      const table = m[1]!.toLowerCase();
      // strip `-- …` line comments first: a trailing comment after a column's comma would
      // otherwise land at the head of the NEXT comma-segment and block its column regex.
      const body = m[2]!.replace(/--[^\n]*/g, "");
      const columns: string[] = [];
      for (const line of body.split(",")) {
        const col = /^\s*["']?(\w+)["']?\s+/.exec(line);
        // skip table-level constraints (primary key, foreign key, unique, check, constraint)
        if (col && !/^\s*(primary|foreign|unique|check|constraint)\b/i.test(line)) columns.push(col[1]!.toLowerCase());
      }
      if (columns.length) out.push({ table, columns });
    }
  }
  return out;
}
