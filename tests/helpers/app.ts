import worker from "../../src/index";
import type { Env } from "../../src/env";
import { FakeD1 } from "./fakeD1";

export interface TestApp {
  env: Env;
  d1: FakeD1;
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
}

export interface AppOptions {
  envOverrides?: Partial<Env>;
}

/** Boots the real Worker handler against a fresh in-memory D1.
 *  Auth endpoints need JWT_SECRET; PBKDF2 iterations default low for speed. */
export function createApp(opts: AppOptions = {}): TestApp {
  const d1 = new FakeD1();
  const env: Env = {
    DB: d1 as unknown as D1Database,
    JWT_SECRET: "test-secret-at-least-32-chars-long!!",
    PASSWORD_PBKDF2_ITERATIONS: "1000",
    ENVIRONMENT: "test",
    ...opts.envOverrides,
  };
  const ctx = {
    waitUntil: () => {},
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;

  const doFetch = (path: string, init: RequestInit = {}) =>
    worker.fetch(new Request(`http://localhost${path}`, init), env, ctx);

  return { env, d1, fetch: doFetch };
}

export async function readJson<T = any>(res: Response): Promise<T> {
  return (await res.clone().json().catch(() => ({}))) as T;
}

export function authHeader(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

export function jsonInit(method: string, body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

/** Registers a user (password default "senha-teste-123") and returns session + api key. */
export async function registerUser(
  app: TestApp,
  email: string,
  password = "senha-teste-123",
): Promise<{ userId: string; accessToken: string; apiKey: string; auth: Record<string, string> }> {
  const res = await app.fetch("/api/v1/auth/register", jsonInit("POST", { email, password }));
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${await res.clone().text()}`);
  const data = await readJson(res);
  return {
    userId: data.user.id,
    accessToken: data.access_token,
    apiKey: data.api_key,
    auth: authHeader(data.access_token),
  };
}

export async function createProject(
  app: TestApp,
  auth: Record<string, string>,
  name: string,
  description = "",
): Promise<any> {
  const res = await app.fetch("/api/v1/projects", jsonInit("POST", { name, description }, auth));
  if (res.status !== 201) throw new Error(`createProject failed: ${res.status} ${await res.clone().text()}`);
  return readJson(res);
}

export async function createMonitor(
  app: TestApp,
  auth: Record<string, string>,
  body: Record<string, unknown>,
): Promise<any> {
  const res = await app.fetch("/api/v1/monitors", jsonInit("POST", body, auth));
  if (res.status !== 201) throw new Error(`createMonitor failed: ${res.status} ${await res.clone().text()}`);
  return readJson(res);
}

/** Runs the Worker's scheduled handler (every-minute cron) directly. */
export async function runCron(app: TestApp, cron = "* * * * *"): Promise<void> {
  const controller = {
    cron,
    scheduledTime: Date.now(),
    noRetry: () => {},
  } as unknown as ScheduledController;
  await worker.scheduled(controller, app.env, {} as ExecutionContext);
}
