import { promises as fs } from "node:fs";
import path from "node:path";
import { TrajectorySchema } from "./goal-model";
import type { ProjectInputs, SchemaSource, Trajectory } from "./types";

const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "dist", ".turbo", ".vercel"]);
const SCHEMA_EXTS = new Set([".sql"]);
const SCHEMA_FILENAMES = new Set(["schema.prisma"]);
// Drizzle schemas are .ts files; only read those in a schema-ish location (cheap path gate) and keep
// the ones that actually declare a drizzle table (Update 47).
const DRIZZLE_PATH_HINT = /(^|\/)(schema|schemas|db|database|drizzle|models?)(\/|\.tsx?$)/i;
const DRIZZLE_TABLE_RE = /\b(?:pg|sqlite|mysql)Table\s*\(/;

/** Trajectory Capture (spec §5.1) — load the user-corrections file. */
export async function loadTrajectory(file: string): Promise<Trajectory> {
  const raw = JSON.parse(await fs.readFile(file, "utf8")) as unknown;
  return TrajectorySchema.parse(raw);
}

/**
 * Collect the data model: Supabase/Postgres migrations and schema files. We scan
 * the whole tree (minus build dirs) for `.sql` and `schema.prisma` so we don't
 * assume a fixed migrations path.
 */
export async function loadSchemaSources(projectPath: string): Promise<SchemaSource[]> {
  const out: SchemaSource[] = [];
  await walk(projectPath, async (abs) => {
    const ext = path.extname(abs).toLowerCase();
    const base = path.basename(abs).toLowerCase();
    const rel = path.relative(projectPath, abs).replaceAll("\\", "/");
    if (SCHEMA_EXTS.has(ext) || SCHEMA_FILENAMES.has(base)) {
      out.push({ path: rel, content: await fs.readFile(abs, "utf8") });
    } else if ((ext === ".ts" || ext === ".tsx") && DRIZZLE_PATH_HINT.test(rel)) {
      const content = await fs.readFile(abs, "utf8");
      if (DRIZZLE_TABLE_RE.test(content)) out.push({ path: rel, content });
    }
  });
  // Deterministic order so inference prompts and tests are reproducible.
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}

export async function buildProjectInputs(projectPath: string, trajectoryFile: string): Promise<ProjectInputs> {
  const [trajectory, schemaSources] = await Promise.all([
    loadTrajectory(trajectoryFile),
    loadSchemaSources(projectPath),
  ]);
  return { projectPath, trajectory, schemaSources };
}

async function walk(dir: string, onFile: (absPath: string) => Promise<void>): Promise<void> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await walk(abs, onFile);
    } else if (entry.isFile()) {
      await onFile(abs);
    }
  }
}
