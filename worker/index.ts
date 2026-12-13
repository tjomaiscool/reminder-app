import {
  InvalidSubscriptionError,
  sendPushBatch,
  type PushSubscriptionData,
} from "@mmmike/web-push/send";
import {
  getAdminTaskViews,
  getTodayKey,
  getTodayResponse,
  getWeeklyReport,
  isDateKey,
  normalizeTaskInput,
} from "../src/server/domain.js";
import {
  addCompletion,
  createTask,
  deletePushSubscription,
  deleteTask,
  findTask,
  getSnapshot,
  hasCompletion,
  hasPushSubscription,
  listPushSubscriptions,
  removeLatestCompletion,
  updateTask,
  upsertPushSubscription,
} from "./db.js";
import {
  clearSessionCookie,
  createSessionCookie,
  getSessionSecret,
  hasValidSession,
  verifyPassword,
} from "./auth.js";
import type { Env, PushSubscriptionPayload } from "./types.js";

const JSON_HEADERS = {
  "cache-control": "no-store",
  "content-type": "application/json; charset=utf-8",
};
const MIN_PASSWORD_BYTES = 32;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      if (error instanceof HttpError) return json(error.statusCode, { error: error.message });
      console.error("Worker request failed.", error);
      return json(500, { error: "Something went wrong on the server." });
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, context: ExecutionContext): Promise<void> {
    context.waitUntil(sendPushNotifications(env));
  },
};

async function handleRequest(request: Request, env: Env): Promise<Response> {
  const requestUrl = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: JSON_HEADERS });

  if (request.method === "GET" && requestUrl.pathname === "/api/health") {
    return json(200, { ok: true, backend: "cloudflare-worker" });
  }

  const passwordRequired = env.REQUIRE_AUTH !== "false";
  const sessionSecret = getSessionSecret(env);

  if (request.method === "GET" && requestUrl.pathname === "/api/auth/session") {
    return json(200, {
      required: passwordRequired,
      authenticated: !passwordRequired || await hasValidSession(request.headers.get("cookie"), sessionSecret),
    });
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/auth/login") {
    assertTrustedMutation(request);
    if (!env.APP_PASSWORD) throw new HttpError(500, "Password login is not configured.");
    if (new TextEncoder().encode(env.APP_PASSWORD).byteLength < MIN_PASSWORD_BYTES) {
      throw new HttpError(500, `APP_PASSWORD must be at least ${MIN_PASSWORD_BYTES} bytes.`);
    }
    const body = await readJsonBody(request);
    const password = getPasswordCandidate(body);
    if (!await verifyPassword(password, env.APP_PASSWORD)) {
      throw new HttpError(401, "Password did not match.");
    }
    return json(200, { ok: true }, {
      "set-cookie": await createSessionCookie(sessionSecret, new URL(request.url).protocol === "https:"),
    });
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/auth/logout") {
    assertTrustedMutation(request);
    return json(204, null, {
      "set-cookie": clearSessionCookie(new URL(request.url).protocol === "https:"),
    });
  }

  if (passwordRequired && !await hasValidSession(request.headers.get("cookie"), sessionSecret)) {
    throw new HttpError(401, "Authentication required.");
  }
  if (isMutationMethod(request.method)) assertTrustedMutation(request);

  if (request.method === "GET" && requestUrl.pathname === "/api/push/config") {
    return json(200, { configured: Boolean(env.VAPID_PUBLIC_KEY), publicKey: env.VAPID_PUBLIC_KEY ?? null });
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/push/status") {
    const endpoint = requestUrl.searchParams.get("endpoint");
    if (!endpoint) return json(200, { enabled: false });
    return json(200, { enabled: await hasPushSubscription(env.DB, endpoint) });
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/push/subscriptions") {
    const subscription = validatePushSubscription(await readJsonBody(request));
    await upsertPushSubscription(env.DB, subscription);
    return json(201, { enabled: true });
  }

  if (request.method === "DELETE" && requestUrl.pathname === "/api/push/subscriptions") {
    const body = await readJsonBody(request);
    if (!isRecord(body) || typeof body.endpoint !== "string" || body.endpoint.length > 4096) {
      throw new HttpError(400, "A push subscription endpoint is required.");
    }
    await deletePushSubscription(env.DB, body.endpoint);
    return json(204, null);
  }

  const pathParts = requestUrl.pathname.split("/").filter(Boolean);
  if (request.method === "GET" && requestUrl.pathname === "/api/today") {
    return json(200, getTodayResponse(await getSnapshot(env.DB)));
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/reports") {
    const requestedWeekStart = requestUrl.searchParams.get("weekStart") ?? undefined;
    try {
      return json(200, getWeeklyReport(await getSnapshot(env.DB), requestedWeekStart));
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : "Invalid report week.");
    }
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/tasks") {
    const today = getTodayKey();
    return json(200, { today, tasks: getAdminTaskViews(await getSnapshot(env.DB), today) });
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/tasks") {
    const input = parseTaskInput(await readJsonBody(request));
    return json(201, { task: await createTask(env.DB, input) });
  }

  if (pathParts[0] !== "api" || pathParts[1] !== "tasks" || !pathParts[2]) {
    throw new HttpError(404, "API route not found.");
  }

  const taskId = decodeURIComponent(pathParts[2]);
  const task = await findTask(env.DB, taskId);
  if (!task) throw new HttpError(404, "Task not found.");

  if (pathParts[3] === "completions" && pathParts[4] === "today") {
    const today = getTodayKey();
    if (request.method === "POST") {
      if (!await hasCompletion(env.DB, taskId, today)) await addCompletion(env.DB, taskId, today);
      return json(200, getTodayResponse(await getSnapshot(env.DB), today));
    }
    if (request.method === "DELETE") {
      await removeLatestCompletion(env.DB, taskId, today);
      return json(200, getTodayResponse(await getSnapshot(env.DB), today));
    }
  }

  if (pathParts[3] === "completions" && pathParts.length === 4 && request.method === "POST") {
    const dateKey = getCompletionDate(await readJsonBody(request));
    assertCompletableDate(dateKey);
    const completion = await hasCompletion(env.DB, taskId, dateKey)
      ? null
      : await addCompletion(env.DB, taskId, dateKey);
    return json(200, { completion });
  }

  if (pathParts[3] === "completions" && pathParts.length === 5 && request.method === "DELETE") {
    const dateKey = decodeURIComponent(pathParts[4]);
    assertCompletableDate(dateKey);
    return json(200, { removed: await removeLatestCompletion(env.DB, taskId, dateKey) });
  }

  if (pathParts.length === 3 && request.method === "PATCH") {
    const input = parseTaskInput(await readJsonBody(request), task);
    return json(200, { task: await updateTask(env.DB, taskId, input) });
  }

  if (pathParts.length === 3 && request.method === "DELETE") {
    await deleteTask(env.DB, taskId);
    return json(204, null);
  }

  throw new HttpError(404, "API route not found.");
}

async function sendPushNotifications(env: Env): Promise<void> {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) {
    console.warn("Push cron skipped because VAPID secrets are not configured.");
    return;
  }

  const subscriptions = await listPushSubscriptions(env.DB);
  if (subscriptions.length === 0) return;

  const result = await sendPushBatch(
    subscriptions.map((subscription): PushSubscriptionData => ({
      endpoint: subscription.endpoint,
      keys: { p256dh: subscription.p256dh, auth: subscription.auth },
    })),
    {
      title: "Cadence",
      body: "Your scheduled reminder is due.",
      url: "/",
      tag: "cadence-reminder",
    },
    {
      subject: env.VAPID_SUBJECT,
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
    },
    { concurrency: 10, ttl: 120, urgency: "normal" },
  );

  await Promise.all(result.gone.map((endpoint) => deletePushSubscription(env.DB, endpoint)));
  await Promise.all(result.failed.map(async ({ endpoint, error }) => {
    if (error instanceof InvalidSubscriptionError) {
      await deletePushSubscription(env.DB, endpoint);
      return;
    }
    console.error("Push delivery failed.", {
      endpoint: getEndpointOrigin(endpoint),
      statusCode: getPushStatusCode(error),
      error,
    });
  }));
}

function getEndpointOrigin(endpoint: string): string {
  try {
    return new URL(endpoint).origin;
  } catch {
    return "invalid-endpoint";
  }
}

/*
 * Keep this helper separate from the push package so a provider error cannot
 * make the scheduled handler fail for every other subscription.
 */
function getPushStatusCode(error: unknown): number | undefined {
  if (!isRecord(error) || typeof error.statusCode !== "number") return undefined;
  return error.statusCode;
}

function parseTaskInput(
  body: unknown,
  existing?: Parameters<typeof normalizeTaskInput>[1],
) {
  try {
    return normalizeTaskInput(body, existing);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "Invalid task settings.");
  }
}

function validatePushSubscription(body: unknown): PushSubscriptionPayload {
  if (!isRecord(body) || typeof body.endpoint !== "string" || body.endpoint.length < 1 || body.endpoint.length > 4096) {
    throw new HttpError(400, "A valid push subscription is required.");
  }
  if (!isRecord(body.keys) || typeof body.keys.p256dh !== "string" || typeof body.keys.auth !== "string") {
    throw new HttpError(400, "Push subscription keys are required.");
  }
  try {
    const endpoint = new URL(body.endpoint);
    if (endpoint.protocol !== "https:") throw new Error("The push endpoint must use HTTPS.");
  } catch {
    throw new HttpError(400, "The push endpoint is invalid.");
  }
  return {
    endpoint: body.endpoint,
    keys: { p256dh: body.keys.p256dh, auth: body.keys.auth },
  };
}

function getCompletionDate(body: unknown): string {
  if (!isRecord(body) || typeof body.dateKey !== "string" || !isDateKey(body.dateKey)) {
    throw new HttpError(400, "Completion date must use YYYY-MM-DD format.");
  }
  return body.dateKey;
}

function assertCompletableDate(dateKey: string): void {
  if (dateKey > getTodayKey()) throw new HttpError(400, "Future completions cannot be added.");
}

async function readJsonBody(request: Request): Promise<unknown> {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > 1_000_000) throw new HttpError(413, "Request body is too large.");
  const text = await request.text();
  if (text.length > 1_000_000) throw new HttpError(413, "Request body is too large.");
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "Request body must be valid JSON.");
  }
}

function getPasswordCandidate(body: unknown): string {
  if (!isRecord(body) || typeof body.password !== "string") {
    throw new HttpError(400, "A password is required.");
  }
  return body.password;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMutationMethod(method: string): boolean {
  return method === "POST" || method === "PATCH" || method === "DELETE" || method === "PUT";
}

function assertTrustedMutation(request: Request): void {
  if (request.headers.get("x-cadence-request") !== "1") {
    throw new HttpError(403, "Request could not be verified.");
  }
}

function json(status: number, payload: unknown, extraHeaders: Record<string, string> = {}): Response {
  const body = payload === null ? "" : JSON.stringify(payload);
  return new Response(body, {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

class HttpError extends Error {
  public constructor(public readonly statusCode: number, message: string) {
    super(message);
  }
}
