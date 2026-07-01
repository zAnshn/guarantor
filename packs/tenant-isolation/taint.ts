import { Node, SyntaxKind } from "ts-morph";
import type { PrincipalOracle, Provenance } from "./types";

const REQUEST_METHODS = new Set(["json", "formData", "text"]);
const CLIENT_ROOT_RE = /\b(req|request|nextrequest)\b/i;
const CLIENT_NAME_RE = /^(params|searchparams|query|body|payload|input|formdata)$/i;
/** Reading a value out of a client-controlled accessor: `formData.get(x)`, `searchParams.get(x)`. */
const CLIENT_GET_RE = /(searchparams|formdata|form_data|querystring|\bquery\b)/i;
/** Framework auth primitives that return the authenticated principal, called BARE (not the Supabase
 *  `auth.getUser()` property form): Clerk `auth()`/`currentUser()`/`getAuth()`, NextAuth
 *  `getServerSession()`/`auth()`, and common `requireUser()`/`getCurrentUser()` wrappers. The oracle
 *  also reads this so a helper that calls one (e.g. app-06's `getSelf()` -> `currentUser()`) is itself
 *  treated as a principal source. (FINDINGS Update 49.) */
export const AUTH_PRIMITIVE_RE = /^(auth|currentUser|getAuth|getServerSession|getServerAuthSession|getCurrentUser|requireUser|requireAuth)$/i;

/** Prisma read verbs (`db.T.findFirst({ where })`). A read whose `where` is scoped by a
 *  principal-derived value returns a row the caller OWNS — see `isPrincipalScopedWhere`. */
const PRISMA_READ_RE = /^(findUnique|findFirst|findMany|findUniqueOrThrow|findFirstOrThrow)$/;

const MAX_HOPS = 3;

/**
 * Classify where a value came from (DESIGN §4). Tenant-key-AGNOSTIC: it never
 * inspects column names — which column must be principal-derived is decided by
 * the ViolationSpec, not here (the firewall). Bounded backward def-use with a
 * 3-hop budget; on exhaustion returns UNKNOWN (never auto-flag / auto-pass).
 */
export function classifyProvenance(value: Node, oracle: PrincipalOracle, depth = 0, seen = new Set<Node>()): Provenance {
  if (depth > MAX_HOPS || seen.has(value)) return "UNKNOWN";
  seen.add(value);

  if (Node.isAwaitExpression(value) || Node.isParenthesizedExpression(value) || Node.isNonNullExpression(value)) {
    return classifyProvenance(value.getExpression(), oracle, depth, seen);
  }
  if (Node.isAsExpression(value)) {
    return classifyProvenance(value.getExpression(), oracle, depth, seen);
  }

  if (Node.isCallExpression(value)) {
    const e = value.getExpression();
    if (Node.isIdentifier(e) && (oracle.functionNames.has(e.getText()) || AUTH_PRIMITIVE_RE.test(e.getText()))) return "PRINCIPAL_DERIVED";
    if (Node.isPropertyAccessExpression(e)) {
      const n = e.getName();
      const objText = e.getExpression().getText();
      if ((n === "getUser" || n === "getSession") && /\bauth\b/.test(objText)) return "PRINCIPAL_DERIVED";
      if (oracle.functionNames.has(n)) return "PRINCIPAL_DERIVED";
      if (REQUEST_METHODS.has(n) && CLIENT_ROOT_RE.test(objText)) return "CLIENT_DERIVED";
      // formData.get('x') / searchParams.get('x') — reading a client-supplied value.
      if ((n.toLowerCase() === "get" || n.toLowerCase() === "getall") && CLIENT_GET_RE.test(objText)) return "CLIENT_DERIVED";
    }
    return "UNKNOWN";
  }

  if (Node.isPropertyAccessExpression(value) || Node.isElementAccessExpression(value)) {
    // Express/auth-middleware convention: `req.user` (and `req.user.id`, `(req as any).user`)
    // is the AUTHENTICATED principal — even though other `req.*` reads are client input.
    if (isReqUserPrincipal(value)) return "PRINCIPAL_DERIVED";
    const rootId = leftmostIdentifier(value);
    if (rootId) {
      const viaRoot = classifyIdentifier(rootId, oracle, depth, seen);
      if (viaRoot) return viaRoot;
    }
    return classifyProvenance(value.getExpression(), oracle, depth + 1, seen);
  }

  if (Node.isIdentifier(value)) {
    const direct = classifyIdentifier(value, oracle, depth, seen);
    return direct ?? "UNKNOWN";
  }

  return "UNKNOWN";
}

/**
 * Owned-row idiom (FINDINGS Update 51): `value` is `X` / `X.prop` where `X` was bound to a Prisma
 * read (`findFirst`/`findUnique`/…) whose `where` is scoped by a PRINCIPAL-derived value — so the row
 * (and any field off it, e.g. `selfStream.id`) belongs to the caller. This is DELIBERATELY NARROWER
 * than "the filter value is principal-derived": a DIRECT principal attribute on a coarse column
 * (`where: { org_id: session.orgId }`, the docvault D2 over-share) is principal-derived but is NOT an
 * owned-row read and must stay flagged. Firewall-safe (provenance only, never a column's meaning).
 */
export function isOwnedRowValue(value: Node, oracle: PrincipalOracle): boolean {
  let base: Node = unwrap(value);
  while (Node.isPropertyAccessExpression(base) || Node.isElementAccessExpression(base)) base = unwrap(base.getExpression());
  if (!Node.isIdentifier(base)) return false;
  const init = resolveVarInit(base);
  if (!init) return false;
  const call = unwrap(init);
  if (!Node.isCallExpression(call)) return false;
  const e = call.getExpression();
  if (!Node.isPropertyAccessExpression(e) || !PRISMA_READ_RE.test(e.getName())) return false;
  return isPrincipalScopedWhere(call, oracle, 0, new Set());
}

/** A Prisma read call is scoped to the caller iff its `{ where: { … } }` binds ANY column to a
 *  PRINCIPAL-derived value. Recursion shares the hop budget + `seen` set so it can't loop or run
 *  away. Tenant-key-agnostic (any principal-equality filter proves ownership — the firewall). */
function isPrincipalScopedWhere(call: Node, oracle: PrincipalOracle, depth: number, seen: Set<Node>): boolean {
  if (!Node.isCallExpression(call)) return false;
  const arg = call.getArguments()[0];
  if (!arg || !Node.isObjectLiteralExpression(arg)) return false;
  const whereProp = arg.getProperties().find((p) => Node.isPropertyAssignment(p) && p.getName() === "where");
  if (!whereProp || !Node.isPropertyAssignment(whereProp)) return false;
  const whereObj = whereProp.getInitializer();
  if (!whereObj || !Node.isObjectLiteralExpression(whereObj)) return false;
  for (const wp of whereObj.getProperties()) {
    let val: Node | undefined;
    if (Node.isPropertyAssignment(wp)) val = wp.getInitializer();
    else if (Node.isShorthandPropertyAssignment(wp)) val = wp.getNameNode();
    if (val && classifyProvenance(val, oracle, depth + 1, seen) === "PRINCIPAL_DERIVED") return true;
  }
  return false;
}

function classifyIdentifier(id: Node, oracle: PrincipalOracle, depth: number, seen: Set<Node>): Provenance | undefined {
  if (!Node.isIdentifier(id)) return undefined;
  const name = id.getText();

  // Follow a variable initializer (e.g. `const accountId = await getCurrentAccountId()`,
  // or `const body = await req.json()`). Most reliable signal.
  const init = resolveVarInit(id);
  if (init) {
    const p = classifyProvenance(init, oracle, depth + 1, seen);
    if (p !== "UNKNOWN") return p;
  }

  if (oracle.functionNames.has(name)) return "PRINCIPAL_DERIVED";
  if (CLIENT_NAME_RE.test(name) || CLIENT_ROOT_RE.test(name)) return "CLIENT_DERIVED";
  return undefined;
}

function resolveVarInit(id: Node): Node | undefined {
  if (!Node.isIdentifier(id)) return undefined;
  const initOf = (def: Node): Node | undefined => {
    if (Node.isVariableDeclaration(def)) return def.getInitializer();
    // Destructured binding, e.g. `const { data: { user } } = await supabase.auth.getUser()`.
    // The principal is laundered through the binding pattern; trace to the enclosing
    // declaration's initializer so `user` (and `user.id`) reads as PRINCIPAL_DERIVED.
    if (Node.isBindingElement(def)) return def.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getInitializer();
    return undefined;
  };
  for (const def of id.getSymbol()?.getDeclarations() ?? []) {
    const init = initOf(def);
    if (init) return init;
  }
  // A shorthand property value (`insert({ user_id })`) resolves by symbol to the
  // property, not the variable; the language-service definition follows through to
  // the real `const user_id = …` so the write's tenant value is traced, not UNKNOWN.
  for (const def of id.getDefinitionNodes()) {
    const init = initOf(def);
    if (init) return init;
  }
  return undefined;
}

/** Strip await / parens / non-null `!` / `as` casts to the underlying expression. */
function unwrap(node: Node): Node {
  let cur = node;
  while (
    Node.isAwaitExpression(cur) ||
    Node.isParenthesizedExpression(cur) ||
    Node.isNonNullExpression(cur) ||
    Node.isAsExpression(cur)
  ) {
    cur = cur.getExpression();
  }
  return cur;
}

/** True for `req.user`, `request.user`, `(req as any).user`, and any `.prop` chained off
 * them (`req.user.id`) — the authenticated principal injected by auth middleware. */
function isReqUserPrincipal(node: Node): boolean {
  let cur: Node = unwrap(node);
  while (Node.isPropertyAccessExpression(cur)) {
    if (cur.getName() === "user") {
      const base = unwrap(cur.getExpression());
      if (Node.isIdentifier(base) && CLIENT_ROOT_RE.test(base.getText())) return true;
    }
    cur = unwrap(cur.getExpression());
  }
  return false;
}

function leftmostIdentifier(node: Node): Node | undefined {
  let cur: Node = node;
  while (Node.isPropertyAccessExpression(cur) || Node.isElementAccessExpression(cur)) {
    cur = cur.getExpression();
  }
  return Node.isIdentifier(cur) ? cur : undefined;
}
