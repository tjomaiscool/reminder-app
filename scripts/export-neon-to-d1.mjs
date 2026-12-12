import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

const connectionString = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("Set MIGRATION_DATABASE_URL (direct Neon connection) or DATABASE_URL before exporting.");
}

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const outputPath = resolve(process.argv[2] ?? `${projectRoot}/data/cadence-d1-import.sql`);
const pool = new Pool({ connectionString });

try {
  const [tasksResult, completionsResult] = await Promise.all([
    pool.query(
      `SELECT id, name, description, enabled, weekly_frequency, assigned_days, created_at, updated_at
       FROM tasks ORDER BY created_at, id`,
    ),
    pool.query(
      `SELECT id, task_id, date_key::text AS date_key, completed_at
       FROM completions ORDER BY completed_at, id`,
    ),
  ]);

  const statements = [
    "-- Generated from the configured Neon database. Review before applying to D1.",
    "BEGIN;",
    ...tasksResult.rows.map((task) => `INSERT INTO tasks (id, name, description, enabled, weekly_frequency, assigned_days, created_at, updated_at) VALUES (${sqlText(task.id)}, ${sqlText(task.name)}, ${sqlText(task.description)}, ${task.enabled ? 1 : 0}, ${Number(task.weekly_frequency)}, ${sqlText(JSON.stringify(task.assigned_days ?? []))}, ${sqlText(toIsoString(task.created_at))}, ${sqlText(toIsoString(task.updated_at))}) ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, enabled = excluded.enabled, weekly_frequency = excluded.weekly_frequency, assigned_days = excluded.assigned_days, created_at = excluded.created_at, updated_at = excluded.updated_at;`),
    ...completionsResult.rows.map((completion) => `INSERT INTO completions (id, task_id, date_key, completed_at) VALUES (${sqlText(completion.id)}, ${sqlText(completion.task_id)}, ${sqlText(toDateKey(completion.date_key))}, ${sqlText(toIsoString(completion.completed_at))}) ON CONFLICT(id) DO UPDATE SET task_id = excluded.task_id, date_key = excluded.date_key, completed_at = excluded.completed_at;`),
    "COMMIT;",
    "",
  ];

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, statements.join("\n"), "utf8");
  console.log(`Wrote ${tasksResult.rowCount} tasks and ${completionsResult.rowCount} completions to ${outputPath}.`);
  console.log("Apply it with: npx wrangler d1 execute cadence --remote --file=" + outputPath);
} finally {
  await pool.end();
}

function sqlText(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function toIsoString(value) {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function toDateKey(value) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}
