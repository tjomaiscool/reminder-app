import {
  getAdminTaskViews,
  getTodayKey,
  getTodayResponse,
  getWeeklyReport,
  isDateKey,
  normalizeTaskInput,
} from "../shared/domain.js";
import type {
  Completion,
  CreateTaskInput,
  DatabaseFile,
  Task,
} from "../shared/types.js";

const STORAGE_KEY = "cadence.database.v1";

const EMPTY_DATABASE: DatabaseFile = {
  version: 1,
  tasks: [],
  completions: [],
};

let database = loadDatabase();

export async function localApiRequest<T>(url: string, options: RequestInit = {}): Promise<T> {
  const requestUrl = new URL(url, window.location.origin);
  const pathParts = requestUrl.pathname.split("/").filter(Boolean);
  const method = (options.method ?? "GET").toUpperCase();

  if (method === "GET" && requestUrl.pathname === "/api/today") {
    return getTodayResponse(database) as T;
  }

  if (method === "GET" && requestUrl.pathname === "/api/tasks") {
    const today = getTodayKey();
    return { today, tasks: getAdminTaskViews(database, today) } as T;
  }

  if (method === "GET" && requestUrl.pathname === "/api/reports") {
    const requestedWeekStart = requestUrl.searchParams.get("weekStart") ?? undefined;
    try {
      return getWeeklyReport(database, requestedWeekStart) as T;
    } catch (error) {
      throw new LocalApiError(error instanceof Error ? error.message : "Invalid report week.", 400);
    }
  }

  if (method === "POST" && requestUrl.pathname === "/api/tasks") {
    const input = parseTaskInput(readBody(options));
    const now = new Date().toISOString();
    const task: Task = {
      id: createId(),
      name: input.name,
      description: input.description ?? "",
      enabled: input.enabled ?? true,
      weeklyFrequency: input.weeklyFrequency,
      assignedDays: input.assignedDays ?? [],
      createdAt: now,
      updatedAt: now,
    };
    database.tasks.push(task);
    persistDatabase();
    return { task } as T;
  }

  if (pathParts[0] !== "api" || pathParts[1] !== "tasks" || !pathParts[2]) {
    throw new LocalApiError("API route not found.", 404);
  }

  const taskId = decodeURIComponent(pathParts[2]);
  const task = database.tasks.find((item) => item.id === taskId);
  if (!task) throw new LocalApiError("Task not found.", 404);

  if (pathParts[3] === "completions" && pathParts[4] === "today") {
    const today = getTodayKey();
    if (method === "POST") {
      const alreadyCompleted = database.completions.some(
        (completion) => completion.taskId === taskId && completion.dateKey === today,
      );
      if (!alreadyCompleted) {
        addCompletion(taskId, today);
        persistDatabase();
      }
      return getTodayResponse(database, today) as T;
    }

    if (method === "DELETE") {
      const removed = removeLatestCompletion(taskId, today);
      if (removed) persistDatabase();
      return getTodayResponse(database, today) as T;
    }
  }

  if (pathParts[3] === "completions" && pathParts.length === 4 && method === "POST") {
    const body = readBody(options);
    const dateKey = getCompletionDate(body);
    assertCompletableDate(dateKey);
    const alreadyCompleted = database.completions.some(
      (completion) => completion.taskId === taskId && completion.dateKey === dateKey,
    );
    const completion = alreadyCompleted ? null : addCompletion(taskId, dateKey);
    if (completion) persistDatabase();
    return { completion } as T;
  }

  if (pathParts[3] === "completions" && pathParts.length === 5 && method === "DELETE") {
    const dateKey = decodeURIComponent(pathParts[4]);
    assertCompletableDate(dateKey);
    const removed = removeLatestCompletion(taskId, dateKey);
    if (removed) persistDatabase();
    return { removed } as T;
  }

  if (pathParts.length === 3 && method === "PATCH") {
    const input = parseTaskInput(readBody(options), task);
    Object.assign(task, input, { updatedAt: new Date().toISOString() });
    persistDatabase();
    return { task } as T;
  }

  if (pathParts.length === 3 && method === "DELETE") {
    database.tasks = database.tasks.filter((item) => item.id !== taskId);
    database.completions = database.completions.filter((completion) => completion.taskId !== taskId);
    persistDatabase();
    return null as T;
  }

  throw new LocalApiError("API route not found.", 404);
}

function loadDatabase(): DatabaseFile {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (!stored) return structuredClone(EMPTY_DATABASE);
    const parsed = JSON.parse(stored) as Partial<DatabaseFile>;
    return {
      version: 1,
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      completions: Array.isArray(parsed.completions) ? parsed.completions : [],
    };
  } catch {
    return structuredClone(EMPTY_DATABASE);
  }
}

function persistDatabase(): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(database));
}

function readBody(options: RequestInit): unknown {
  if (!options.body) return {};
  if (typeof options.body !== "string") {
    throw new LocalApiError("Request body must be JSON.", 400);
  }
  try {
    return JSON.parse(options.body) as unknown;
  } catch {
    throw new LocalApiError("Request body must be valid JSON.", 400);
  }
}

function parseTaskInput(body: unknown, existing?: Task): CreateTaskInput {
  try {
    return normalizeTaskInput(body, existing);
  } catch (error) {
    throw new LocalApiError(error instanceof Error ? error.message : "Invalid task settings.", 400);
  }
}

function getCompletionDate(body: unknown): string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new LocalApiError("A completion date is required.", 400);
  }
  const dateKey = (body as { dateKey?: unknown }).dateKey;
  if (typeof dateKey !== "string" || !isDateKey(dateKey)) {
    throw new LocalApiError("Completion date must use YYYY-MM-DD format.", 400);
  }
  return dateKey;
}

function assertCompletableDate(dateKey: string): void {
  if (!isDateKey(dateKey)) throw new LocalApiError("Completion date must use YYYY-MM-DD format.", 400);
  if (dateKey > getTodayKey()) throw new LocalApiError("Future completions cannot be added.", 400);
}

function addCompletion(taskId: string, dateKey: string): Completion {
  const completion: Completion = {
    id: createId(),
    taskId,
    dateKey,
    completedAt: new Date().toISOString(),
  };
  database.completions.push(completion);
  return completion;
}

function removeLatestCompletion(taskId: string, dateKey: string): boolean {
  for (let index = database.completions.length - 1; index >= 0; index -= 1) {
    const completion = database.completions[index];
    if (completion.taskId === taskId && completion.dateKey === dateKey) {
      database.completions.splice(index, 1);
      return true;
    }
  }
  return false;
}

function createId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return String(Date.now()) + "-" + Math.random().toString(16).slice(2);
}

export class LocalApiError extends Error {
  public constructor(message: string, public readonly statusCode: number) {
    super(message);
  }
}
