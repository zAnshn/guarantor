import { Node, Project, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";
import { classifyProvenance, isOwnedRowValue } from "./taint";
import type { PrincipalOracle } from "./types";

const noOracle: PrincipalOracle = { functionNames: new Set() };

/** The last property-access node whose full text equals `text` (e.g. `owned.id`, `session.orgId`). */
function propAccess(code: string, text: string): Node {
  const project = new Project({ useInMemoryFileSystem: true });
  const sf = project.createSourceFile("t.ts", code);
  const hit = sf.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression).reverse().find((n) => n.getText() === text);
  if (!hit) throw new Error(`no property access '${text}'`);
  return hit;
}

function valueOfEq(code: string): ReturnType<typeof getArg> {
  const project = new Project({ useInMemoryFileSystem: true });
  const sf = project.createSourceFile("t.ts", code);
  return getArg(sf);
}
function getArg(sf: ReturnType<Project["createSourceFile"]>) {
  const call = sf
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((c) => {
      const e = c.getExpression();
      return e.getKind() === SyntaxKind.PropertyAccessExpression && e.getText().endsWith(".eq");
    })!;
  return call.getArguments()[1]!;
}

describe("classifyProvenance — client .get() accessors", () => {
  it("treats searchParams.get(...) as CLIENT_DERIVED", () => {
    const v = valueOfEq(`function h(searchParams: any, sb: any) { const x = searchParams.get('account_id'); sb.from('t').eq('account_id', x); }`);
    // value resolves to searchParams.get(...) via the variable initializer
    expect(classifyProvenance(v, noOracle)).toBe("CLIENT_DERIVED");
  });

  it("treats formData.get(...) as CLIENT_DERIVED inline", () => {
    const v = valueOfEq(`function h(formData: any, sb: any) { sb.from('t').eq('account_id', formData.get('account_id')); }`);
    expect(classifyProvenance(v, noOracle)).toBe("CLIENT_DERIVED");
  });

  it("treats a bare wrapper call as UNKNOWN (not principal, not client)", () => {
    const v = valueOfEq(`function h(sb: any) { const a = resolveAccount(); sb.from('t').eq('account_id', a); }`);
    expect(classifyProvenance(v, noOracle)).toBe("UNKNOWN");
  });

  it("treats an oracle-derived value as PRINCIPAL_DERIVED", () => {
    const oracle: PrincipalOracle = { functionNames: new Set(["getCurrentAccountId"]) };
    const v = valueOfEq(`function h(sb: any) { const a = await getCurrentAccountId(); sb.from('t').eq('account_id', a); }`);
    expect(classifyProvenance(v, oracle)).toBe("PRINCIPAL_DERIVED");
  });

  it("treats Express `req.user.id` (auth-middleware principal) as PRINCIPAL_DERIVED, not client", () => {
    const v = valueOfEq(`function h(req: any, sb: any) { const user = (req as any).user; sb.from('t').eq('created_by', user.id); }`);
    expect(classifyProvenance(v, noOracle)).toBe("PRINCIPAL_DERIVED");
  });

  it("still treats `req.body.x` as CLIENT_DERIVED (only `.user` off req is principal)", () => {
    const v = valueOfEq(`function h(req: any, sb: any) { sb.from('t').eq('account_id', req.body.accountId); }`);
    expect(classifyProvenance(v, noOracle)).toBe("CLIENT_DERIVED");
  });

  it("traces a DESTRUCTURED user from auth.getUser() as PRINCIPAL_DERIVED", () => {
    // const { data: { user } } = await sb.auth.getUser(); ... eq('user_id', user.id)
    const v = valueOfEq(
      `async function h(sb: any) { const { data: { user } } = await sb.auth.getUser(); sb.from('t').eq('user_id', user?.id); }`,
    );
    expect(classifyProvenance(v, noOracle)).toBe("PRINCIPAL_DERIVED");
  });

  it("treats Clerk `auth()` (bare) as PRINCIPAL_DERIVED (Update 49)", () => {
    const v = valueOfEq(`async function h(sb: any) { const { userId } = await auth(); sb.from('t').eq('account_id', userId); }`);
    expect(classifyProvenance(v, noOracle)).toBe("PRINCIPAL_DERIVED");
  });

  it("treats Clerk `currentUser()` / NextAuth `getServerSession()` as PRINCIPAL_DERIVED", () => {
    const clerk = valueOfEq(`async function h(sb: any) { const user = await currentUser(); sb.from('t').eq('user_id', user.id); }`);
    expect(classifyProvenance(clerk, noOracle)).toBe("PRINCIPAL_DERIVED");
    const next = valueOfEq(`async function h(sb: any) { const session = await getServerSession(); sb.from('t').eq('user_id', session.user.id); }`);
    expect(classifyProvenance(next, noOracle)).toBe("PRINCIPAL_DERIVED");
  });

  it("does NOT treat an arbitrary bare call as principal", () => {
    const v = valueOfEq(`async function h(sb: any) { const x = await fetchThing(); sb.from('t').eq('account_id', x); }`);
    expect(classifyProvenance(v, noOracle)).toBe("UNKNOWN");
  });
});

function valueOfInsertShorthand(code: string) {
  const project = new Project({ useInMemoryFileSystem: true });
  const sf = project.createSourceFile("t.ts", code);
  const call = sf
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((c) => c.getExpression().getText().endsWith(".insert"))!;
  const obj = call.getArguments()[0]!.asKindOrThrow(SyntaxKind.ObjectLiteralExpression);
  const shorthand = obj.getFirstDescendantByKindOrThrow(SyntaxKind.ShorthandPropertyAssignment);
  return shorthand.getNameNode();
}

describe("classifyProvenance — shorthand write payloads", () => {
  it("resolves a SHORTHAND insert property to its variable, not the property symbol (insert({ user_id }))", () => {
    // The ubiquitous `insert({ user_id })` pattern: the shorthand's symbol is the
    // object property, so it must be followed to the real `const user_id = ...`.
    const v = valueOfInsertShorthand(
      `async function h(sb: any) { const { data: { user } } = await sb.auth.getUser(); const user_id = user?.id; sb.from('t').insert({ user_id }); }`,
    );
    expect(classifyProvenance(v, noOracle)).toBe("PRINCIPAL_DERIVED");
  });
});

describe("isOwnedRowValue — the owned-row idiom (Update 51)", () => {
  it("recognizes `owned.id` where `owned` was fetched by a principal-scoped read (app-06 updateStream)", () => {
    // const self = await currentUser(); const owned = await db.stream.findFirst({ where: { userId: self.id } });
    //   ... db.stream.update({ where: { id: owned.id }, data: {} })
    const code = `async function h(db: any) {
      const self = await currentUser();
      const owned = await db.stream.findFirst({ where: { userId: self.id } });
      db.stream.update({ where: { id: owned.id }, data: {} });
    }`;
    expect(isOwnedRowValue(propAccess(code, "owned.id"), noOracle)).toBe(true);
  });

  it("does NOT treat a DIRECT principal attribute on a coarse column as owned-row (the docvault D2 over-share)", () => {
    // `where: { org_id: session.orgId }` is principal-derived but reads EVERYONE in the org — it must
    // stay flagged. `session.orgId` is not a value read off a principal-scoped row.
    const code = `async function h(db: any) {
      const session = await currentUser();
      db.doc.findMany({ where: { org_id: session.orgId } });
    }`;
    expect(isOwnedRowValue(propAccess(code, "session.orgId"), noOracle)).toBe(false);
  });

  it("does NOT treat a row fetched by a CLIENT-supplied id as owned (`findFirst({ where: { id: req.body.id } })`)", () => {
    const code = `async function h(db: any, req: any) {
      const row = await db.stream.findFirst({ where: { id: req.body.id } });
      db.stream.update({ where: { id: row.id }, data: {} });
    }`;
    expect(isOwnedRowValue(propAccess(code, "row.id"), noOracle)).toBe(false);
  });
});
