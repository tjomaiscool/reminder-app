import type {
  Completion,
  CreateTaskInput,
  DatabaseFile,
  Task,
  UpdateTaskInput,
} from "../src/shared/types.js";
import type {
  CompletionRow,
  PushSubscriptionPayload,
  PushSubscriptionRow,
  TaskRow,
} from "./types.js";

export async function getSnapshot(db: D1Database): Promise<DatabaseFile> {
  const [tasksResult, completionsResult] = await db.batch([
    db.prepare(
      `SELECT id, name, description, enabled, weekly_frequency, assigned_days, created_at, updated_at
       FROM tasks ORDER BY created_at, id`,
    ),
    db.prepare(
      `SELECT id, task_id, date_key, completed_at
       FROM completions ORDER BY completed_at, id`,
    ),
  ]);

  return {
    version: 1,
    tasks: (tasksResult.results as unknown as TaskRow[]).map(mapTask),
    completions: (completionsResult.results as unknown as CompletionRow[]).map(mapCompletion),
  };
}

export async function findTask(db: D1Database, id: string): Promise<Task | undefined> {
  const row = await db.prepare(
    `SELECT id, name, description, enabled, weekly_frequency, assigned_days, created_at, updated_at
     FROM tasks WHERE id = ?1`,
  ).bind(id).first<TaskRow>();
  return row ? mapTask(row) : undefined;
}

export async function createTask(db: D1Database, input: CreateTaskInput): Promise<Task> {
  const now = new Date().toISOString();
  const task: Task = {
    id: crypto.randomUUID(),
    name: input.name,
    description: input.description ?? "",
    enabled: input.enabled ?? true,
    weeklyFrequency: input.weeklyFrequency,
    assignedDays: input.assignedDays ?? [],
    createdAt: now,
    updatedAt: now,
  };

  await db.prepare(
    `INSERT INTO tasks
       (id, name, description, enabled, weekly_frequency, assigned_days, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  ).bind(
    task.id,
    task.name,
    task.description,
    task.enabled ? 1 : 0,
    task.weeklyFrequency,
    JSON.stringify(task.assignedDays),
    task.createdAt,
    task.updatedAt,
  ).run();
  return task;
}

export async function updateTask(db: D1Database, id: string, input: UpdateTaskInput): Promise<Task | undefined> {
  const task = await findTask(db, id);
  if (!task) return undefined;
  Object.assign(task, input, { updatedAt: new Date().toISOString() });

  await db.prepare(
    `UPDATE tasks
     SET name = ?2, description = ?3, enabled = ?4, weekly_frequency = ?5,
         assigned_days = ?6, updated_at = ?7
     WHERE id = ?1`,
  ).bind(
    id,
    task.name,
    task.description,
    task.enabled ? 1 : 0,
    task.weeklyFrequency,
    JSON.stringify(task.assignedDays),
    task.updatedAt,
  ).run();
  return task;
}

export async function deleteTask(db: D1Database, id: string): Promise<boolean> {
  const [, taskResult] = await db.batch([
    db.prepare("DELETE FROM completions WHERE task_id = ?1").bind(id),
    db.prepare("DELETE FROM tasks WHERE id = ?1").bind(id),
  ]);
  return taskResult.meta.changes > 0;
}

export async function hasCompletion(db: D1Database, taskId: string, dateKey: string): Promise<boolean> {
  const row = await db.prepare(
    "SELECT 1 AS present FROM completions WHERE task_id = ?1 AND date_key = ?2 LIMIT 1",
  ).bind(taskId, dateKey).first<{ present: number }>();
  return row !== null;
}

export async function addCompletion(db: D1Database, taskId: string, dateKey: string): Promise<Completion> {
  const completion: Completion = {
    id: crypto.randomUUID(),
    taskId,
    dateKey,
    completedAt: new Date().toISOString(),
  };
  await db.prepare(
    `INSERT INTO completions (id, task_id, date_key, completed_at)
     VALUES (?1, ?2, ?3, ?4)`,
  ).bind(completion.id, completion.taskId, completion.dateKey, completion.completedAt).run();
  return completion;
}

export async function removeLatestCompletion(db: D1Database, taskId: string, dateKey: string): Promise<boolean> {
  const result = await db.prepare(
    `DELETE FROM completions
     WHERE id = (
       SELECT id FROM completions
       WHERE task_id = ?1 AND date_key = ?2
       ORDER BY completed_at DESC, id DESC
       LIMIT 1
     )`,
  ).bind(taskId, dateKey).run();
  return result.meta.changes > 0;
}

export async function upsertPushSubscription(db: D1Database, subscription: PushSubscriptionPayload): Promise<void> {
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?4)
     ON CONFLICT(endpoint) DO UPDATE SET
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       updated_at = excluded.updated_at`,
  ).bind(subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, now).run();
}

export async function deletePushSubscription(db: D1Database, endpoint: string): Promise<void> {
  await db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?1").bind(endpoint).run();
}

export async function hasPushSubscription(db: D1Database, endpoint: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 AS present FROM push_subscriptions WHERE endpoint = ?1 LIMIT 1")
    .bind(endpoint)
    .first<{ present: number }>();
  return row !== null;
}

export async function listPushSubscriptions(db: D1Database): Promise<PushSubscriptionRow[]> {
  const result = await db.prepare(
    "SELECT endpoint, p256dh, auth, created_at, updated_at FROM push_subscriptions ORDER BY created_at, endpoint",
  ).all<PushSubscriptionRow>();
  return result.results;
}

function mapTask(row: TaskRow): Task {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    enabled: Boolean(row.enabled),
    weeklyFrequency: row.weekly_frequency,
    assignedDays: parseAssignedDays(row.assigned_days),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCompletion(row: CompletionRow): Completion {
  return {
    id: row.id,
    taskId: row.task_id,
    dateKey: row.date_key,
    completedAt: row.completed_at,
  };
}

function parseAssignedDays(value: string): number[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map(Number).filter(Number.isInteger) : [];
  } catch {
    return [];
  }
}
