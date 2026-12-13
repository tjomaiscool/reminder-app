import type { DatabaseFile, Task } from "../src/shared/types.js";

export interface Env {
  DB: D1Database;
  REQUIRE_AUTH?: string;
  APP_PASSWORD?: string;
  SESSION_SECRET?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

export interface TaskRow {
  id: string;
  name: string;
  description: string;
  enabled: number;
  weekly_frequency: number;
  assigned_days: string;
  created_at: string;
  updated_at: string;
}

export interface CompletionRow {
  id: string;
  task_id: string;
  date_key: string;
  completed_at: string;
}

export interface PushSubscriptionRow {
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: string;
  updated_at: string;
}

export interface PushSubscriptionPayload {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export type Snapshot = DatabaseFile;

export type { Task };
