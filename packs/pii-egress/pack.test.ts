import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Goal, ProjectInputs } from "../../engine/types";
import { analyze, selectColumns } from "./analyze";
import { closure } from "./closure";
import type { PiiViolationSpec } from "./types";

const piiGoal = (fields: string[]): Goal => ({
  id: "g-pii",
  statement: "private fields must not reach a public audience",
  class: "pii_egress",
  probability: 0.9,
  evidence: [],
  scope: [],
  params: { sensitiveFields: fields },
});

describe("pii-egress closure — the firewall channel", () => {
  it("emits a single GENERIC spec (no field knowledge) when goals are empty (ablated mode)", () => {
    const specs = closure([], {} as ProjectInputs);
    expect(specs.length).toBe(1);
    expect((specs[0] as PiiViolationSpec).generic).toBe(true);
    expect((specs[0] as PiiViolationSpec).sensitiveFields).toEqual([]);
    expect(specs[0]!.kind).toBe("pii_overselect");
  });
  it("extracts + lowercases the sensitive fields from a PII goal", () => {
    const specs = closure([piiGoal(["Email", "Case_Notes"])], {} as ProjectInputs);
    const s = specs[0] as PiiViolationSpec;
    expect(s.generic).toBe(false);
    expect(s.sensitiveFields).toEqual(["email", "case_notes"]);
    expect(s.kind).toBe("pii_field_egress");
  });
});

describe("selectColumns — Supabase select dialect (audit, Update 37)", () => {
  it("returns '*' for a whole-row select", () => {
    expect(selectColumns("'*'")).toBe("*");
  });
  it("parses a simple comma list (unchanged behaviour)", () => {
    expect(selectColumns("'id, name, email'")).toEqual(["id", "name", "email"]);
  });
  it("strips a !inner/!left relation hint — the recall bug: `thoughts!inner` hid a `thoughts` leak", () => {
    expect(selectColumns("'thoughts!inner'")).toEqual(["thoughts"]);
  });
  it("strips a ::cast", () => {
    expect(selectColumns("'id::text, ssn::text'")).toEqual(["id", "ssn"]);
  });
  it("takes the real DB column from an `alias:col` rename", () => {
    expect(selectColumns("'fullName:full_name'")).toEqual(["full_name"]);
  });
  it("recurses into an embedded relation's nested columns (they egress too)", () => {
    expect(selectColumns("'id, author:profiles!inner(name, secret_budget)'")).toEqual(["id", "name", "secret_budget"]);
  });
  it("does not let nested commas mis-split the top-level list", () => {
    expect(selectColumns("'id, team(a, b), email'")).toEqual(["id", "a", "b", "email"]);
  });
});

describe("pii-egress analyze — dedup keeps DISTINCT leaks in one handler (the recall bug)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "guarantor-pii-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("two .select()s leaking DIFFERENT fields in the same route method BOTH survive", () => {
    const routeDir = path.join(dir, "app", "api", "public", "wide");
    mkdirSync(routeDir, { recursive: true });
    writeFileSync(
      path.join(routeDir, "route.ts"),
      `export async function GET() {\n` +
        `  const a = await supabase.from("users").select("id, email");\n` +
        `  const b = await supabase.from("orders").select("id, credit_card");\n` +
        `  return Response.json({ a, b });\n}\n`,
    );
    const specs = closure([piiGoal(["email", "credit_card"])], {} as ProjectInputs);
    const inputs: ProjectInputs = { projectPath: dir, trajectory: { corrections: [] }, schemaSources: [] };
    const found = analyze(specs, [], inputs).filter((d) => d.kind === "pii_field_egress");
    // pre-fix the credit_card leak was dropped: both share `route.ts:GET` + kind.
    expect(found.length).toBe(2);
    expect(found.some((d) => d.description.includes("email"))).toBe(true);
    expect(found.some((d) => d.description.includes("credit_card"))).toBe(true);
  });
});
