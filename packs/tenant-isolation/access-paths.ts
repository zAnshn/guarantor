import fs from "node:fs";
import path from "node:path";
import { Node, Project, SyntaxKind, ts } from "ts-morph";
import type { CallExpression, PropertyAccessExpression, SourceFile } from "ts-morph";
import type { ProjectInputs } from "../../engine/types";
import { AUTH_PRIMITIVE_RE } from "./taint";
import type { AccessPath, FilterConstraint, Operation, PayloadProp, PrincipalOracle } from "./types";

const SUPABASE_OPS = new Set(["select", "insert", "update", "upsert", "delete"]);
const FILTER_METHODS = new Set(["eq", "match", "filter", "in", "is", "neq", "or"]);
const CLIENT_FACTORIES = /getSupabase|createServerClient|createClient|createServerComponentClient|createRouteHandlerClient|createBrowserClient/;
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const ROLE_GATE_RE = /requireAdmin|isAdmin|assertAdmin|role\s*[=!]==?\s*['"]admin['"]|['"]admin['"]\s*[=!]==?\s*\w+\.role/;
const AUTH_CALL_RE = /getUser|getSession|getCurrentAccountId|requireAuth|requireUser|\bauth\(/;
// A tenant-membership guard: require/verify/assert/ensure/check + a tenant noun
// (verifyWorkspaceMembership, requireTargetWorkspaceAccess, requireIntendedWorkspace, …),
// OR a permission-helper guard — a call that resolves the caller's permissions on the
// tenant and a 401/403/null check on it. Surfaced by the app-17 write audit: every
// `[wsId]` route gates the write with `getPermissions({ wsId })` / `withoutPermission(…)`
// before writing the same ws_id — a membership check the verb+noun pattern missed.
const TENANT_GUARD_RE =
  /\b(require|verify|assert|ensure|check|guard|protect)[a-z0-9_]*(workspace|tenant|organization|org|account|team)|\b(getPermissions|hasPermission|withoutPermission|containsPermission|verifyWorkspaceMembership|authorize[A-Za-z]*Workspace|require[A-Za-z]*Access)\b/i;
// A Next.js dynamic route segment named after a tenant key: [wsId], [workspaceId], [orgId], …
const TENANT_SEGMENT_RE = /\[\.{0,3}(ws_?id|workspace_?id|org_?id|organization_?id|account_?id|team_?id|tenant_?id)\]/i;
// A generic access/ownership guard call (`checkProjectAccess`, `verifyOwnership`, …).
// Checked at the ENCLOSING-FUNCTION level (the handler that calls it), so it suppresses
// that handler's data reads but not unguarded handlers in the same file.
const ACCESS_GUARD_RE = /\b(check|verify|require|ensure|assert|authorize)[A-Za-z]*(Access|Permission|Membership|Ownership)\b/i;
// An INLINE ownership assertion: an owner-column `.eq` bound to the authenticated principal
// (`.eq("user_id", req.user!.id)`) — the app-02 shape where the handler fetches a parent's owner
// and verifies `from("workspaces").eq("id", x).eq("user_id", req.user.id)` -> 403 before operating by
// id. Checked at the ENCLOSING-FUNCTION level so it suppresses only that handler's reads (a clean idor
// like `getPage`, which has no owner `.eq`, keeps its flag). Requires a PRINCIPAL-derived RHS so a
// client-supplied `.eq("user_id", req.body.x)` does NOT count as a guard. (FINDINGS Update 39.)
const INLINE_OWNERSHIP_RE =
  /\.eq\(\s*['"`](?:user_id|owner_id|created_by|creator_id|author_id)['"`]\s*,\s*(?:req\.user|request\.user|user!?\.id|userId|currentUserId|currentUser|session\.user|locals\.user|auth\.uid)/i;
// A webhook / cron / system handler (trusted server->DB sync, not user-facing access).
const SYSTEM_PATH_RE = /(^|\/)(webhooks?|cron|jobs?)(\/|[._-]|\.tsx?$)/i;
const WEBHOOK_SIG_RE = /\b(constructEvent|verifyWebhook|webhooks\.construct|svix|x-signature)\b/i;

export function buildProject(projectPath: string): Project {
  const root = projectPath.replaceAll("\\", "/");
  const tsconfig = path.join(projectPath, "tsconfig.json");
  const project = fs.existsSync(tsconfig)
    ? new Project({ tsConfigFilePath: tsconfig, skipAddingFilesFromTsConfig: true, skipFileDependencyResolution: true })
    : new Project({
        compilerOptions: { allowJs: true, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, noResolve: true },
        skipFileDependencyResolution: true,
      });
  project.addSourceFilesAtPaths([`${root}/**/*.{ts,tsx}`, `!${root}/**/node_modules/**`, `!${root}/**/.next/**`, `!${root}/**/dist/**`]);
  return project;
}

/**
 * Principal oracle (DESIGN §2.4): every exported function that transitively reads
 * `supabase.auth.getUser()` / `getSession()`. Detected structurally and
 * tenant-key-AGNOSTICALLY — we never check what column it returns. Its name set
 * is the seed for the taint pass and the allowlist (its own queries are skipped).
 */
export function detectPrincipalOracle(project: Project): PrincipalOracle {
  const functionNames = new Set<string>();
  for (const sf of project.getSourceFiles()) {
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const expr = call.getExpression();
      // Supabase `auth.getUser()`/`getSession()` (property form) OR a bare framework auth primitive
      // (`auth()`/`currentUser()`/`getServerSession()` — Clerk/NextAuth). A function reading either is
      // a principal source, so a wrapper helper that calls it (e.g. `getSelf()`) enters the oracle.
      let isAuthRead = false;
      if (Node.isPropertyAccessExpression(expr)) {
        const name = expr.getName();
        isAuthRead = (name === "getUser" || name === "getSession") && /\bauth\b/.test(expr.getExpression().getText());
      } else if (Node.isIdentifier(expr)) {
        isAuthRead = AUTH_PRIMITIVE_RE.test(expr.getText());
      }
      if (!isAuthRead) continue;
      const enc = enclosingFunction(call);
      // The oracle keys on the function NAME (so a `getCurrentUser` helper is matched
      // wherever it's called — the cross-file taint channel). So names that are NOT reusable
      // principal helpers must NOT enter the set, or they allowlist unrelated functions:
      //  - sentinels: "(anonymous)"/"(module)" — an Express arrow handler is "(anonymous)";
      //    adding it hid ALL of app-01's grant routes;
      //  - HTTP-method names: every Next.js route handler is GET/POST/…, so one GET that reads
      //    auth would allowlist EVERY GET handler in the repo (the app-17 sibling-sweep bug,
      //    FINDINGS Update 32). A route handler is an entry point, never a reusable oracle.
      if (
        enc?.name &&
        enc.name !== "(anonymous)" &&
        enc.name !== "(module)" &&
        !HTTP_METHODS.has(enc.name)
      ) {
        functionNames.add(enc.name);
      }
    }
  }
  return { functionNames };
}

/** Two-phase ts-morph walk: find Supabase sinks, reconstruct each fluent chain. */
export function discoverAccessPaths(inputs: ProjectInputs, project: Project, oracle: PrincipalOracle): AccessPath[] {
  const out: AccessPath[] = [];
  const root = inputs.projectPath.replaceAll("\\", "/");
  const helperIndex = buildHelperIndex(project);

  for (const sf of project.getSourceFiles()) {
    const relFile = path.relative(root, sf.getFilePath()).replaceAll("\\", "/");
    if (relFile.startsWith("..")) continue;

    // File-level access-control signals (a query's isolation is often established by
    // a guard in the same route file, e.g. a helper queries by parent id while the
    // route handler verifies workspace membership).
    const fileText = sf.getFullText();
    const fileHasGuard = TENANT_GUARD_RE.test(fileText);
    const fileInTenantSegment = TENANT_SEGMENT_RE.test(relFile) && (fileHasGuard || AUTH_CALL_RE.test(fileText));
    // A webhook / cron / system path is a trusted server->DB sync (the external
    // system drives it across all tenants by design); it is not user-facing tenant
    // access, so its cross-tenant writes are not an isolation violation. (Surfaced
    // by the real-repo run: app-04's Stripe `webhook.ts` handler.)
    const fileIsSystemPath = SYSTEM_PATH_RE.test(relFile) || WEBHOOK_SIG_RE.test(fileText);

    for (const fromCall of findFromCalls(sf)) {
      const enc = enclosingFunction(fromCall);
      const symbol = enc?.name ?? "(module)";
      // Allowlist the principal oracle's own queries — they DEFINE principal derivation.
      // (Never allowlist by a sentinel name — see detectPrincipalOracle.)
      if (enc && symbol !== "(anonymous)" && symbol !== "(module)" && oracle.functionNames.has(symbol)) continue;

      const table = resolveTableName(fromCall);
      const chain = collectChain(fromCall);
      const operation = pickOperation(chain);
      if (!operation) continue;

      const filters = collectFilters(chain);
      const { props: payload, clientSpreadIndex } = collectPayload(chain);
      const nestedSelects = collectNestedSelects(chain);
      const client = resolveClient(fromCall);

      out.push({
        location: `${relFile}:${symbol}`,
        enclosingFunction: symbol,
        enclosingSource: enrichSource(enc?.bodyText ?? "", symbol, helperIndex),
        pathKind: classifyPathKind(sf, relFile, symbol),
        table,
        operation,
        filters,
        payload,
        payloadClientSpreadIndex: clientSpreadIndex,
        nestedSelects,
        isServiceRoleClient: client.serviceRole,
        hasRoleGate: enc ? ROLE_GATE_RE.test(enc.bodyText) : false,
        hasTenantGuard: fileHasGuard || (enc ? ACCESS_GUARD_RE.test(enc.bodyText) || INLINE_OWNERSHIP_RE.test(enc.bodyText) : false),
        inTenantRouteSegment: fileInTenantSegment,
        isSystemPath: fileIsSystemPath,
        authPresent: enc ? AUTH_CALL_RE.test(enc.bodyText) || [...oracle.functionNames].some((n) => enc.bodyText.includes(n)) : false,
        confidence: table === "UNKNOWN" ? "low" : "high",
      });
    }

    // SECOND FRONT-END: Prisma (`prisma.model.findMany({ where: {…} })`). Same engine, same firewall,
    // same downstream taint/analyze — only the query syntax differs. Prisma bypasses RLS by default,
    // so app-layer scoping is the ONLY defense; we never mark it service-role/trusted.
    for (const { call, model, op } of findPrismaCalls(sf)) {
      const enc = enclosingFunction(call);
      const symbol = enc?.name ?? "(module)";
      if (enc && symbol !== "(anonymous)" && symbol !== "(module)" && oracle.functionNames.has(symbol)) continue;
      const { filters, payload, clientSpreadIndex } = collectPrismaArgs(call.getArguments()[0]);
      out.push({
        location: `${relFile}:${symbol}`,
        enclosingFunction: symbol,
        enclosingSource: enrichSource(enc?.bodyText ?? "", symbol, helperIndex),
        pathKind: classifyPathKind(sf, relFile, symbol),
        table: model,
        operation: op,
        filters,
        payload,
        payloadClientSpreadIndex: clientSpreadIndex,
        nestedSelects: [],
        isServiceRoleClient: false,
        hasRoleGate: enc ? ROLE_GATE_RE.test(enc.bodyText) : false,
        hasTenantGuard: fileHasGuard || (enc ? ACCESS_GUARD_RE.test(enc.bodyText) || INLINE_OWNERSHIP_RE.test(enc.bodyText) : false),
        inTenantRouteSegment: fileInTenantSegment,
        isSystemPath: fileIsSystemPath,
        authPresent: enc ? AUTH_CALL_RE.test(enc.bodyText) || [...oracle.functionNames].some((n) => enc.bodyText.includes(n)) : false,
        confidence: "high",
      });
    }

    // THIRD FRONT-END: Drizzle (query builder + relational). Like Prisma, no RLS -> never trusted.
    for (const dp of findDrizzleCalls(sf)) {
      const enc = enclosingFunction(dp.call);
      const symbol = enc?.name ?? "(module)";
      if (enc && symbol !== "(anonymous)" && symbol !== "(module)" && oracle.functionNames.has(symbol)) continue;
      out.push({
        location: `${relFile}:${symbol}`,
        enclosingFunction: symbol,
        enclosingSource: enrichSource(enc?.bodyText ?? "", symbol, helperIndex),
        pathKind: classifyPathKind(sf, relFile, symbol),
        table: dp.table,
        operation: dp.op,
        filters: dp.filters,
        payload: dp.payload,
        payloadClientSpreadIndex: dp.clientSpreadIndex,
        nestedSelects: [],
        isServiceRoleClient: false,
        hasRoleGate: enc ? ROLE_GATE_RE.test(enc.bodyText) : false,
        hasTenantGuard: fileHasGuard || (enc ? ACCESS_GUARD_RE.test(enc.bodyText) || INLINE_OWNERSHIP_RE.test(enc.bodyText) : false),
        inTenantRouteSegment: fileInTenantSegment,
        isSystemPath: fileIsSystemPath,
        authPresent: enc ? AUTH_CALL_RE.test(enc.bodyText) || [...oracle.functionNames].some((n) => enc.bodyText.includes(n)) : false,
        confidence: dp.table === "UNKNOWN" ? "low" : "high",
      });
    }
  }
  return out;
}

// --- chain reconstruction ---

function findFromCalls(sf: SourceFile): CallExpression[] {
  const out: CallExpression[] = [];
  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const expr = call.getExpression();
    if (Node.isPropertyAccessExpression(expr) && expr.getName() === "from") out.push(call);
  }
  return out;
}

function collectChain(fromCall: CallExpression): { name: string; call: CallExpression }[] {
  const methods: { name: string; call: CallExpression }[] = [];
  let node: Node = fromCall;
  // walk upward through `.method(...)` continuations
  while (true) {
    const parent = node.getParent();
    if (parent && Node.isPropertyAccessExpression(parent)) {
      const grand = parent.getParent();
      if (grand && Node.isCallExpression(grand) && grand.getExpression() === parent) {
        methods.push({ name: parent.getName(), call: grand });
        node = grand;
        continue;
      }
    }
    break;
  }
  return methods;
}

function pickOperation(chain: { name: string }[]): Operation | undefined {
  const m = chain.find((c) => SUPABASE_OPS.has(c.name));
  return m?.name as Operation | undefined;
}

function resolveTableName(fromCall: CallExpression): string {
  const arg = fromCall.getArguments()[0];
  if (!arg) return "UNKNOWN";
  if (Node.isStringLiteral(arg)) return arg.getLiteralValue().toLowerCase();
  if (Node.isIdentifier(arg)) {
    const init = resolveInitializer(arg);
    if (init && Node.isStringLiteral(init)) return init.getLiteralValue().toLowerCase();
  }
  return "UNKNOWN";
}

function collectFilters(chain: { name: string; call: CallExpression }[]): FilterConstraint[] {
  const filters: FilterConstraint[] = [];
  for (const { name, call } of chain) {
    if (!FILTER_METHODS.has(name)) continue;
    const args = call.getArguments();
    if (name === "match" && args[0] && Node.isObjectLiteralExpression(args[0])) {
      for (const prop of args[0].getProperties()) {
        if (Node.isPropertyAssignment(prop)) {
          filters.push({ column: prop.getName().toLowerCase(), valueNode: prop.getInitializerOrThrow() });
        }
      }
    } else if (args[0] && Node.isStringLiteral(args[0])) {
      const column = args[0].getLiteralValue().toLowerCase();
      filters.push({ column, valueNode: args[args.length - 1] ?? args[0] });
    }
  }
  return filters;
}

/** A spread `...x` pulls in a client-controlled object (mass assignment) — `...req.body`,
 * `...request.body`, `...body`, `...payload`, `...input`, `...await req.json()`. */
const CLIENT_SPREAD_RE = /\b(req|request|body|payload|input|formdata|searchparams)\b/i;

/** Extract the write-payload props (and the last client-spread index) from a write OBJECT literal —
 *  shared by the Supabase `.insert({…})` and the Prisma `{ data: {…} }` front-ends. */
function collectObjectPayload(obj: Node): { props: PayloadProp[]; clientSpreadIndex: number } {
  if (!Node.isObjectLiteralExpression(obj)) return { props: [], clientSpreadIndex: -1 };
  const props: PayloadProp[] = [];
  let clientSpreadIndex = -1;
  const all = obj.getProperties();
  for (let i = 0; i < all.length; i++) {
    const p = all[i]!;
    if (Node.isPropertyAssignment(p)) props.push({ property: p.getName().toLowerCase(), valueNode: p.getInitializerOrThrow(), index: i });
    else if (Node.isShorthandPropertyAssignment(p)) props.push({ property: p.getName().toLowerCase(), valueNode: p.getNameNode(), index: i });
    else if (Node.isSpreadAssignment(p) && CLIENT_SPREAD_RE.test(p.getExpression().getText())) clientSpreadIndex = i;
  }
  return { props, clientSpreadIndex };
}

function collectPayload(chain: { name: string; call: CallExpression }[]): { props: PayloadProp[]; clientSpreadIndex: number } {
  const writer = chain.find((c) => c.name === "insert" || c.name === "update" || c.name === "upsert");
  if (!writer) return { props: [], clientSpreadIndex: -1 };
  let arg = writer.call.getArguments()[0];
  if (arg && Node.isArrayLiteralExpression(arg)) arg = arg.getElements()[0];
  return arg ? collectObjectPayload(arg) : { props: [], clientSpreadIndex: -1 };
}

// --- Prisma front-end ---

/** Prisma model-operation -> the engine's Operation. */
const PRISMA_OPS: Record<string, Operation> = {
  findmany: "select",
  findfirst: "select",
  findfirstorthrow: "select",
  findunique: "select",
  finduniqueorthrow: "select",
  count: "select",
  aggregate: "select",
  groupby: "select",
  create: "insert",
  createmany: "insert",
  createmanyandreturn: "insert",
  update: "update",
  updatemany: "update",
  upsert: "upsert",
  delete: "delete",
  deletemany: "delete",
};
/** A Prisma client identifier the model hangs off: `prisma`, `db`, `tx`, `this.prisma`, `ctx.db`, … */
const PRISMA_CLIENT_RE = /^(prisma|db|client|tx|trx|prismaclient|dbclient|datasource)$/i;

/** Find `<client>.<model>.<op>(args)` Prisma calls — the second discovery front-end. */
function findPrismaCalls(sf: SourceFile): { call: CallExpression; model: string; op: Operation }[] {
  const out: { call: CallExpression; model: string; op: Operation }[] = [];
  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const expr = call.getExpression();
    if (!Node.isPropertyAccessExpression(expr)) continue;
    const op = PRISMA_OPS[expr.getName().toLowerCase()];
    if (!op) continue;
    const obj = expr.getExpression();
    if (!Node.isPropertyAccessExpression(obj)) continue; // <client>.<model>
    const clientText = obj.getExpression().getText();
    const clientRoot = clientText.includes(".") ? clientText.slice(clientText.lastIndexOf(".") + 1) : clientText;
    if (!PRISMA_CLIENT_RE.test(clientRoot)) continue;
    out.push({ call, model: obj.getName().toLowerCase(), op });
  }
  return out;
}

/** A Prisma options object `{ where: {…}, data: {…} }` -> filters + write payload. */
function collectPrismaArgs(arg: Node | undefined): { filters: FilterConstraint[]; payload: PayloadProp[]; clientSpreadIndex: number } {
  if (!arg || !Node.isObjectLiteralExpression(arg)) return { filters: [], payload: [], clientSpreadIndex: -1 };
  let filters: FilterConstraint[] = [];
  let payload: PayloadProp[] = [];
  let clientSpreadIndex = -1;
  for (const prop of arg.getProperties()) {
    if (!Node.isPropertyAssignment(prop)) continue;
    const key = prop.getName().toLowerCase();
    const val = prop.getInitializer();
    if (!val) continue;
    if (key === "where") filters = collectPrismaWhere(val);
    else if (key === "data" || key === "create") {
      const r = collectObjectPayload(val);
      payload = r.props;
      clientSpreadIndex = r.clientSpreadIndex;
    }
  }
  return { filters, payload, clientSpreadIndex };
}

/** A Prisma `where` object -> FilterConstraints. Unwraps `{ col: { equals: v } }`; skips AND/OR/NOT
 *  combinators (v1: top-level scalar filters, the tenant-scoping case). */
function collectPrismaWhere(where: Node): FilterConstraint[] {
  if (!Node.isObjectLiteralExpression(where)) return [];
  const out: FilterConstraint[] = [];
  for (const prop of where.getProperties()) {
    let column: string;
    let val: Node | undefined;
    if (Node.isPropertyAssignment(prop)) {
      column = prop.getName().toLowerCase();
      val = prop.getInitializer();
    } else if (Node.isShorthandPropertyAssignment(prop)) {
      column = prop.getName().toLowerCase(); // `{ id }` -> column `id`, value the bound identifier
      val = prop.getNameNode();
    } else continue;
    if (column === "and" || column === "or" || column === "not") continue;
    if (!val) continue;
    if (Node.isObjectLiteralExpression(val)) {
      const inner = val.getProperties().find((p) => Node.isPropertyAssignment(p) && /^(equals|in|lte?|gte?|contains|startswith)$/i.test(p.getName()));
      if (inner && Node.isPropertyAssignment(inner)) {
        const iv = inner.getInitializer();
        if (iv) val = iv;
      }
    }
    out.push({ column, valueNode: val });
  }
  return out;
}

// --- Drizzle front-end ---

const DRIZZLE_VERBS = new Set(["select", "insert", "update", "delete"]);
const DRIZZLE_CLIENT_RE = /^(db|database|drizzle|conn|client|tx|trx)$/i;
const DRIZZLE_REL_OPS: Record<string, Operation> = { findmany: "select", findfirst: "select" };
const DRIZZLE_CMP = new Set(["eq", "ne", "gt", "gte", "lt", "lte", "inarray", "notinarray", "like", "ilike"]);

interface DrizzlePath {
  call: CallExpression;
  table: string;
  op: Operation;
  filters: FilterConstraint[];
  payload: PayloadProp[];
  clientSpreadIndex: number;
}

function leftName(node: Node | undefined): string {
  if (!node) return "";
  if (Node.isIdentifier(node)) return node.getText();
  if (Node.isPropertyAccessExpression(node)) return node.getName();
  return node.getText();
}

/** A drizzle table arg (`users` / `schema.users`) -> the table identifier name, lowercased. */
function drizzleTable(node: Node | undefined): string {
  if (node && Node.isIdentifier(node)) return node.getText().toLowerCase();
  if (node && Node.isPropertyAccessExpression(node)) return node.getName().toLowerCase();
  return "UNKNOWN";
}

/** Parse a drizzle `where` — `eq(t.col, v)`, `and(eq(…), eq(…))`, or a `(t, { eq }) => …` callback —
 *  into FilterConstraints. The column comes from the `t.col` property access; AND/OR recurse. */
function collectDrizzleWhere(arg: Node | undefined, out: FilterConstraint[] = []): FilterConstraint[] {
  if (!arg) return out;
  let n: Node = arg;
  if (Node.isArrowFunction(n) || Node.isFunctionExpression(n)) {
    const body = n.getBody();
    n = Node.isBlock(body) ? (body.getStatements().map((s) => (Node.isReturnStatement(s) ? s.getExpression() : undefined)).find(Boolean) ?? n) : body;
  }
  if (Node.isParenthesizedExpression(n)) n = n.getExpression();
  if (!Node.isCallExpression(n)) return out;
  const e = n.getExpression();
  const fn = (Node.isPropertyAccessExpression(e) ? e.getName() : e.getText()).toLowerCase();
  if (fn === "and" || fn === "or") {
    for (const a of n.getArguments()) collectDrizzleWhere(a, out);
  } else if (DRIZZLE_CMP.has(fn)) {
    const args = n.getArguments();
    const colNode = args[0];
    const col = colNode && Node.isPropertyAccessExpression(colNode) ? colNode.getName().toLowerCase() : undefined;
    if (col) out.push({ column: col, valueNode: args[1] ?? colNode! });
  }
  return out;
}

/** Discover drizzle query-builder roots (`db.select().from(t)…`, `db.insert(t).values(…)`) and
 *  relational calls (`db.query.model.findMany({ where })`). Only a BARE drizzle client identifier
 *  roots a query-builder verb, so this never collides with Supabase's `.from(t).delete()` (whose
 *  `.delete()` hangs off a call, not the `db` identifier). */
function findDrizzleCalls(sf: SourceFile): DrizzlePath[] {
  const out: DrizzlePath[] = [];
  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const expr = call.getExpression();
    if (!Node.isPropertyAccessExpression(expr)) continue;
    const verb = expr.getName().toLowerCase();
    const clientNode = expr.getExpression();

    if (DRIZZLE_VERBS.has(verb) && Node.isIdentifier(clientNode) && DRIZZLE_CLIENT_RE.test(clientNode.getText())) {
      const chain = collectChain(call);
      const table = verb === "select" ? drizzleTable(chain.find((c) => c.name === "from")?.call.getArguments()[0]) : drizzleTable(call.getArguments()[0]);
      const whereCall = chain.find((c) => c.name === "where");
      const filters = whereCall ? collectDrizzleWhere(whereCall.call.getArguments()[0]) : [];
      const writeCall = chain.find((c) => c.name === (verb === "insert" ? "values" : "set"));
      let writeArg = writeCall?.call.getArguments()[0];
      if (writeArg && Node.isArrayLiteralExpression(writeArg)) writeArg = writeArg.getElements()[0];
      const { props: payload, clientSpreadIndex } = writeArg ? collectObjectPayload(writeArg) : { props: [], clientSpreadIndex: -1 };
      out.push({ call, table, op: verb as Operation, filters, payload, clientSpreadIndex });
      continue;
    }

    const relOp = DRIZZLE_REL_OPS[verb];
    if (relOp && Node.isPropertyAccessExpression(clientNode)) {
      const q = clientNode.getExpression();
      if (Node.isPropertyAccessExpression(q) && q.getName().toLowerCase() === "query" && DRIZZLE_CLIENT_RE.test(leftName(q.getExpression()))) {
        const optArg = call.getArguments()[0];
        let filters: FilterConstraint[] = [];
        if (optArg && Node.isObjectLiteralExpression(optArg)) {
          const w = optArg.getProperties().find((p) => Node.isPropertyAssignment(p) && p.getName() === "where");
          if (w && Node.isPropertyAssignment(w)) filters = collectDrizzleWhere(w.getInitializer());
        }
        out.push({ call, table: clientNode.getName().toLowerCase(), op: relOp, filters, payload: [], clientSpreadIndex: -1 });
      }
    }
  }
  return out;
}

function collectNestedSelects(chain: { name: string; call: CallExpression }[]): string[] {
  const sel = chain.find((c) => c.name === "select");
  const arg = sel?.call.getArguments()[0];
  if (!arg || !Node.isStringLiteral(arg)) return [];
  const text = arg.getLiteralValue();
  const out: string[] = [];
  for (const m of text.matchAll(/([a-z0-9_]+)\s*\(/gi)) out.push(m[1]!.toLowerCase());
  return out;
}

/** An admin/service-role client referenced by an IMPORTED name (no local initializer to inspect) —
 *  `supabaseAdmin.from(...)`, `sbAdmin`, `adminClient`. This is the cross-file case the single-file
 *  SERVICE_ROLE text-scan missed (DESIGN gotcha #5: real admin clients are imported, e.g. app-01's
 *  `supabaseAdmin`, app-17's `createAdminClient`). Kept tight: the name must signal admin/service-role
 *  (a plain `supabase`/`client` cookie client never matches). */
const ADMIN_CLIENT_NAME_RE = /admin|service[_-]?role|service[_-]?client|svc[_-]?role/i;
/** An admin-client FACTORY call in the initializer — `const sb = await createAdminClient()` (imported
 *  from a shared module, so the body's SERVICE_ROLE key is invisible here). NOT `createServerClient`
 *  (that is the @supabase/ssr COOKIE client) and NOT `createBrowserClient`. */
const ADMIN_FACTORY_RE = /\b(createAdminClient|createServiceClient|createServiceRoleClient|createSupabaseAdmin|getServiceClient|getAdminClient|serviceRoleClient)\b/;

function resolveClient(fromCall: CallExpression): { serviceRole: boolean } {
  const expr = fromCall.getExpression() as PropertyAccessExpression;
  const obj = expr.getExpression();
  // 1) The client identifier's NAME — catches an admin client IMPORTED from another module, where
  //    there is no local initializer to read (`supabaseAdmin.from(...)`). Cross-file by construction.
  if (Node.isIdentifier(obj) && ADMIN_CLIENT_NAME_RE.test(obj.getText())) {
    return { serviceRole: true };
  }
  // 2) The initializer text — an inline SERVICE_ROLE key, OR a call to an admin-client factory
  //    (`createAdminClient()` whose service-role body lives in the imported module).
  let initText = "";
  if (Node.isIdentifier(obj)) {
    const init = resolveInitializer(obj);
    if (init) initText = init.getText();
  } else {
    initText = obj.getText();
  }
  return { serviceRole: /SERVICE_ROLE/i.test(initText) || ADMIN_FACTORY_RE.test(initText) };
}

// --- shared resolution helpers ---

function resolveInitializer(id: Node): Node | undefined {
  if (!Node.isIdentifier(id)) return undefined;
  for (const def of id.getSymbol()?.getDeclarations() ?? []) {
    if (Node.isVariableDeclaration(def)) return def.getInitializer();
  }
  return undefined;
}

function enclosingFunction(node: Node): { name: string; bodyText: string } | undefined {
  const fns = node
    .getAncestors()
    .filter((a) => Node.isFunctionDeclaration(a) || Node.isArrowFunction(a) || Node.isFunctionExpression(a) || Node.isMethodDeclaration(a));
  const fn = fns[fns.length - 1]; // outermost function-like
  if (!fn) return undefined;
  let name = "";
  if ((Node.isFunctionDeclaration(fn) || Node.isMethodDeclaration(fn)) && fn.getName()) {
    name = fn.getName()!;
  } else {
    const vd = fn.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
    if (vd) name = vd.getName();
  }
  return { name: name || "(anonymous)", bodyText: fn.getText() };
}

/** Index project-local function-like declarations by name (for counterfactual context). */
function buildHelperIndex(project: Project): Map<string, string> {
  const index = new Map<string, string>();
  for (const sf of project.getSourceFiles()) {
    for (const fn of sf.getFunctions()) {
      const name = fn.getName();
      if (name && !index.has(name)) index.set(name, truncate(fn.getText()));
    }
    for (const v of sf.getVariableDeclarations()) {
      const init = v.getInitializer();
      if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init)) && !index.has(v.getName())) {
        index.set(v.getName(), truncate(v.getText()));
      }
    }
  }
  return index;
}

/** Append the source of project-local helpers the function calls, so the LLM counterfactual can trace them. */
function enrichSource(body: string, selfName: string, helperIndex: Map<string, string>): string {
  const called = new Set<string>();
  for (const m of body.matchAll(/\b([a-zA-Z_]\w*)\s*\(/g)) called.add(m[1]!);
  const extras: string[] = [];
  for (const name of called) {
    if (name === selfName) continue;
    const src = helperIndex.get(name);
    if (src) extras.push(`// helper ${name}:\n${src}`);
    if (extras.length >= 4) break;
  }
  return extras.length ? `${body}\n\n${extras.join("\n\n")}` : body;
}

function truncate(s: string, n = 1500): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/**
 * Keep a caller body readable while preserving BOTH the auth/guard (usually at the top) and
 * the actual call site (often lower). Full body if short; otherwise head + a window centered
 * on the helper call so the passed argument is visible.
 */
function windowAround(body: string, needle: string, head = 1400, win = 1400): string {
  if (body.length <= head + win) return body;
  const at = body.indexOf(`${needle}(`);
  const headPart = body.slice(0, head);
  if (at < 0 || at < head) return `${headPart}…`;
  const start = Math.max(head, at - Math.floor(win / 2));
  return `${headPart}\n// …\n${body.slice(start, start + win)}…`;
}

/**
 * Index the CALLERS of each project-local function by callee name (roadmap #3b helper lever).
 * A flagged HELPER scopes by a bare parameter, so whether it's tenant-safe is established at
 * its call sites. AST-based (matches the callee identifier syntactically), so it works
 * cross-file under `noResolve`. Up to `cap` distinct caller bodies, windowed around the call.
 */
export function buildCallerIndex(project: Project, cap = 4): Map<string, string[]> {
  const idx = new Map<string, string[]>();
  const seen = new Map<string, Set<string>>(); // callee -> caller names already captured
  for (const sf of project.getSourceFiles()) {
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const ex = call.getExpression().getText();
      const name = ex.includes(".") ? ex.slice(ex.lastIndexOf(".") + 1) : ex;
      if (!/^[a-zA-Z_]\w*$/.test(name)) continue;
      const arr = idx.get(name);
      if (arr && arr.length >= cap) continue;
      const enc = enclosingFunction(call);
      if (!enc || enc.name === name) continue; // skip recursion / self-reference
      const names = seen.get(name) ?? new Set<string>();
      if (names.has(enc.name)) continue; // one entry per distinct caller function
      names.add(enc.name);
      seen.set(name, names);
      const list = arr ?? [];
      list.push(`// caller ${enc.name}:\n${windowAround(enc.bodyText, name)}`);
      idx.set(name, list);
    }
  }
  return idx;
}

function classifyPathKind(sf: SourceFile, relFile: string, symbol: string): AccessPath["pathKind"] {
  const isRoute = /(^|\/)route\.tsx?$/.test(relFile);
  if (isRoute && HTTP_METHODS.has(symbol)) return "route_handler";
  const first = sf.getStatements()[0]?.getText().replace(/['";]/g, "").trim();
  const useServer = first === "use server" || /^['"]use server['"]/m.test(sf.getFullText().slice(0, 40));
  if (useServer || /(^|\/)actions(\.|\/)/.test(relFile)) return "server_action";
  if (relFile.endsWith(".tsx")) return "server_component";
  return "helper";
}
