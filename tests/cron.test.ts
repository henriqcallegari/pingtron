import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, createMonitor, createProject, registerUser, runCron, type TestApp } from "./helpers/app";
import { processResult } from "../src/cron";
import type { MonitorRow } from "../src/db";

/** The cron's checkHttp runs with SSRF protection on (127.0.0.1 is blocked),
 *  so tests stub the global fetch with a public-looking host instead of a
 *  real loopback server. `targetStatus` controls the mocked response. */
const PUBLIC_URL = "https://example.com/health";
let targetStatus = 200;

beforeEach(() => {
  targetStatus = 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("ok", { status: targetStatus })),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

function monitorRow(overrides: Partial<MonitorRow> = {}): MonitorRow {
  return {
    id: "m-test", user_id: "u-test", project_id: null, name: "Teste", type: "http",
    target: PUBLIC_URL, interval_seconds: 300, timeout_seconds: 5, is_paused: 0,
    http_method: "GET", headers_json: "{}", body_text: null,
    expected_status_min: 200, expected_status_max: 399, keyword: null,
    keyword_negated: 0, keyword_case_sensitive: 0, port: null, dns_record_type: "A",
    heartbeat_period_seconds: 300, heartbeat_grace_seconds: 60, heartbeat_token: "tok",
    expiry_threshold_days: 30, failure_threshold: 1, failure_count: 0, is_down: 0,
    response_threshold_ms: null, slow_since: null, reminder_minutes: 0, last_reminder_at: null,
    down_since: null, last_status: null, last_response_time_ms: null, last_status_code: null,
    last_error: null, last_checked_at: null, next_check_at: null, last_heartbeat_at: null,
    public_token: "pub", alert_enabled: 1, alert_email: null, slack_webhook_url: null,
    discord_webhook_url: null, telegram_chat_id: null, webhook_url: null,
    webhook_headers_json: "{}", created_at: 0, updated_at: 0,
    ...overrides,
  } as MonitorRow;
}

async function seedMonitor(app: TestApp, userId: string, overrides: Partial<MonitorRow> = {}): Promise<MonitorRow> {
  const m = monitorRow({ user_id: userId, ...overrides });
  const cols = Object.keys(m);
  const vals = cols.map((c) => (m as any)[c]);
  await app.env.DB.prepare(`INSERT INTO monitors (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
    .bind(...vals)
    .run();
  return m;
}

describe("processResult state machine", () => {
  it("opens incident + alert on first failure, resolves on recovery", async () => {
    const app = createApp();
    const u = await registerUser(app, "sm@exemplo.com");
    const m = await seedMonitor(app, u.userId, { failure_threshold: 1, webhook_url: "https://hooks.example.com/x" });

    const fetchSpy = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const t0 = Date.now();
    await processResult(app.env, m, { ok: false, responseTimeMs: 12, statusCode: 500, error: "HTTP 500" }, t0);
    const afterDown = app.d1.queryOne<any>("SELECT * FROM monitors WHERE id = ?", m.id)!;
    expect(afterDown.is_down).toBe(1);
    expect(afterDown.last_status).toBe(0);
    const incidents = app.d1.query<any>("SELECT * FROM incidents WHERE monitor_id = ?", m.id);
    expect(incidents).toHaveLength(1);
    expect(incidents[0].resolved).toBe(0);
    const deliveries = app.d1.query<any>("SELECT * FROM alert_deliveries WHERE monitor_id = ?", m.id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].event).toBe("down");

    await processResult(app.env, { ...m, is_down: 1, down_since: t0 }, { ok: true, responseTimeMs: 9, statusCode: 200, error: null }, t0 + 120_000);
    const afterUp = app.d1.queryOne<any>("SELECT * FROM monitors WHERE id = ?", m.id)!;
    expect(afterUp.is_down).toBe(0);
    expect(afterUp.last_status).toBe(1);
    const inc2 = app.d1.query<any>("SELECT * FROM incidents WHERE monitor_id = ?", m.id);
    expect(inc2[0].resolved).toBe(1);
    expect(inc2[0].ended_at).toBe(t0 + 120_000);
    const deliveries2 = app.d1.query<any>("SELECT * FROM alert_deliveries WHERE monitor_id = ? AND event = 'recovered'", m.id);
    expect(deliveries2).toHaveLength(1);
  });

  it("respects failure_threshold (2 failures before opening)", async () => {
    const app = createApp();
    const u = await registerUser(app, "thr@exemplo.com");
    const m = await seedMonitor(app, u.userId, { failure_threshold: 2 });
    const t0 = Date.now();

    await processResult(app.env, m, { ok: false, responseTimeMs: 1, statusCode: null, error: "x" }, t0);
    let row = app.d1.queryOne<any>("SELECT * FROM monitors WHERE id = ?", m.id)!;
    expect(row.is_down).toBe(0);
    expect(row.failure_count).toBe(1);
    expect(app.d1.query("SELECT id FROM incidents WHERE monitor_id = ?", m.id)).toHaveLength(0);

    await processResult(app.env, { ...m, failure_count: 1 }, { ok: false, responseTimeMs: 1, statusCode: null, error: "x" }, t0 + 1000);
    row = app.d1.queryOne<any>("SELECT * FROM monitors WHERE id = ?", m.id)!;
    expect(row.is_down).toBe(1);
    expect(app.d1.query("SELECT id FROM incidents WHERE monitor_id = ?", m.id)).toHaveLength(1);
  });

  it("does not alert while already down (no state change)", async () => {
    const app = createApp();
    const u = await registerUser(app, "nodup@exemplo.com");
    const m = await seedMonitor(app, u.userId, { is_down: 1, down_since: Date.now() - 60000, webhook_url: "https://hooks.example.com/x" });
    await processResult(app.env, m, { ok: false, responseTimeMs: 1, statusCode: null, error: "ainda fora" }, Date.now());
    expect(app.d1.query("SELECT id FROM alert_deliveries WHERE monitor_id = ?", m.id)).toHaveLength(0);
    expect(app.d1.query("SELECT id FROM incidents WHERE monitor_id = ?", m.id)).toHaveLength(0);
  });

  it("slow alert fires once on the edge over threshold, recovers when fast again", async () => {
    const app = createApp();
    const u = await registerUser(app, "slow@exemplo.com");
    const m = await seedMonitor(app, u.userId, { response_threshold_ms: 1000, webhook_url: "https://hooks.example.com/x" });
    const t0 = Date.now();

    await processResult(app.env, m, { ok: true, responseTimeMs: 1500, statusCode: 200, error: null }, t0);
    let row = app.d1.queryOne<any>("SELECT * FROM monitors WHERE id = ?", m.id)!;
    expect(row.slow_since).toBe(t0);
    expect(row.is_down).toBe(0);
    expect(app.d1.query<any>("SELECT event FROM alert_deliveries WHERE monitor_id = ?", m.id).map((d) => d.event)).toEqual(["slow"]);
    expect(app.d1.query("SELECT id FROM incidents WHERE monitor_id = ?", m.id)).toHaveLength(0);

    // Still slow: no duplicate alert.
    await processResult(app.env, { ...m, slow_since: t0 }, { ok: true, responseTimeMs: 1800, statusCode: 200, error: null }, t0 + 60_000);
    expect(app.d1.query("SELECT id FROM alert_deliveries WHERE monitor_id = ?", m.id)).toHaveLength(1);

    // Fast again: slow_recovered, state cleared.
    await processResult(app.env, { ...m, slow_since: t0 }, { ok: true, responseTimeMs: 200, statusCode: 200, error: null }, t0 + 120_000);
    row = app.d1.queryOne<any>("SELECT * FROM monitors WHERE id = ?", m.id)!;
    expect(row.slow_since).toBeNull();
    const events = app.d1.query<any>("SELECT event FROM alert_deliveries WHERE monitor_id = ? ORDER BY id", m.id).map((d) => d.event);
    expect(events).toEqual(["slow", "slow_recovered"]);
  });

  it("down reminder repeats at cadence while down, stops after recovery", async () => {
    const app = createApp();
    const u = await registerUser(app, "remind@exemplo.com");
    const m = await seedMonitor(app, u.userId, { failure_threshold: 1, reminder_minutes: 30, webhook_url: "https://hooks.example.com/x" });
    const t0 = Date.now();

    await processResult(app.env, m, { ok: false, responseTimeMs: 1, statusCode: null, error: "x" }, t0);
    // 10 min later: cadence (30m) not yet reached — no reminder.
    await processResult(app.env, { ...m, is_down: 1, down_since: t0, last_reminder_at: t0 }, { ok: false, responseTimeMs: 1, statusCode: null, error: "x" }, t0 + 10 * 60_000);
    expect(app.d1.query("SELECT id FROM alert_deliveries WHERE monitor_id = ? AND event = 'reminder'", m.id)).toHaveLength(0);

    // 31 min: reminder fires once.
    await processResult(app.env, { ...m, is_down: 1, down_since: t0, last_reminder_at: t0 }, { ok: false, responseTimeMs: 1, statusCode: null, error: "x" }, t0 + 31 * 60_000);
    expect(app.d1.query("SELECT id FROM alert_deliveries WHERE monitor_id = ? AND event = 'reminder'", m.id)).toHaveLength(1);
    expect(app.d1.queryOne<any>("SELECT last_reminder_at FROM monitors WHERE id = ?", m.id).last_reminder_at).toBe(t0 + 31 * 60_000);

    // Recovery clears reminder state.
    await processResult(app.env, { ...m, is_down: 1, down_since: t0, last_reminder_at: t0 + 31 * 60_000 }, { ok: true, responseTimeMs: 5, statusCode: 200, error: null }, t0 + 40 * 60_000);
    const row = app.d1.queryOne<any>("SELECT last_reminder_at, is_down FROM monitors WHERE id = ?", m.id)!;
    expect(row.is_down).toBe(0);
    expect(row.last_reminder_at).toBeNull();
  });
});

describe("runDueChecks (cron)", () => {
  it("checks a due monitor (mocked fetch) and records outcomes", async () => {
    const app = createApp();
    const u = await registerUser(app, "cron@exemplo.com");
    await seedMonitor(app, u.userId, { next_check_at: Date.now() - 1000 });

    targetStatus = 200;
    const { checked } = await (async () => {
      await runCron(app);
      return { checked: app.d1.query("SELECT id FROM checks WHERE monitor_id = 'm-test'").length };
    })();
    expect(checked).toBe(1);
    const check = app.d1.queryOne<any>("SELECT * FROM checks WHERE monitor_id = 'm-test'")!;
    expect(check.status).toBe(1);
    const mon = app.d1.queryOne<any>("SELECT * FROM monitors WHERE id = 'm-test'")!;
    expect(mon.last_status).toBe(1);
    expect(Number(mon.next_check_at)).toBeGreaterThan(Date.now());
  });

  it("records a failing check when the target returns 500", async () => {
    const app = createApp();
    const u = await registerUser(app, "cron2@exemplo.com");
    await seedMonitor(app, u.userId, { next_check_at: Date.now() - 1000 });
    targetStatus = 500;
    await runCron(app);
    const mon = app.d1.queryOne<any>("SELECT * FROM monitors WHERE id = 'm-test'")!;
    // failure_threshold default 1 => down + incident
    expect(mon.is_down).toBe(1);
    expect(app.d1.query("SELECT id FROM incidents WHERE monitor_id = 'm-test'")).toHaveLength(1);
  });

  it("skips monitors inside an active maintenance window", async () => {
    const app = createApp();
    const u = await registerUser(app, "maint@exemplo.com");
    const m = await seedMonitor(app, u.userId, { next_check_at: Date.now() - 1000 });
    const now = Date.now();
    app.d1.exec(
      "INSERT INTO maintenance_windows (id, user_id, monitor_id, title, starts_at, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      "w1", u.userId, m.id, "Deploy", now - 1000, now + 3600_000, now,
    );
    await runCron(app);
    expect(app.d1.query("SELECT id FROM checks WHERE monitor_id = ?", m.id)).toHaveLength(0);
    const mon = app.d1.queryOne<any>("SELECT * FROM monitors WHERE id = ?", m.id)!;
    expect(Number(mon.next_check_at)).toBeGreaterThan(now);
  });

  it("heartbeat sweep opens an incident when the ping goes stale", async () => {
    const app = createApp();
    const u = await registerUser(app, "hb@exemplo.com");
    const now = Date.now();
    await seedMonitor(app, u.userId, {
      id: "m-hb", type: "heartbeat", target: "", next_check_at: null,
      heartbeat_period_seconds: 60, heartbeat_grace_seconds: 30,
      last_heartbeat_at: now - 10 * 60_000, created_at: now - 3600_000,
    });
    await runCron(app);
    const mon = app.d1.queryOne<any>("SELECT * FROM monitors WHERE id = 'm-hb'")!;
    expect(mon.is_down).toBe(1);
    expect(app.d1.query("SELECT id FROM incidents WHERE monitor_id = 'm-hb'")).toHaveLength(1);
    expect(app.d1.query("SELECT id FROM checks WHERE monitor_id = 'm-hb'")).toHaveLength(1);
  });

  it("heartbeat ping endpoint clears a down heartbeat monitor", async () => {
    const app = createApp();
    const u = await registerUser(app, "hb2@exemplo.com");
    const now = Date.now();
    const m = await seedMonitor(app, u.userId, {
      id: "m-hb2", type: "heartbeat", target: "", is_down: 1, down_since: now - 300_000,
      heartbeat_token: "tok-hb2", heartbeat_period_seconds: 300, heartbeat_grace_seconds: 60,
      last_heartbeat_at: now - 600_000, created_at: now - 3600_000,
    });
    app.d1.exec(
      "INSERT INTO incidents (monitor_id, user_id, started_at, resolved, error) VALUES (?, ?, ?, 0, ?)",
      m.id, u.userId, now - 300_000, "stale",
    );
    const res = await app.fetch(`/heartbeat/${m.heartbeat_token}`);
    expect(res.status).toBe(200);
    const mon = app.d1.queryOne<any>("SELECT * FROM monitors WHERE id = 'm-hb2'")!;
    expect(mon.is_down).toBe(0);
    expect(mon.last_heartbeat_at).toBeGreaterThan(0);
    const inc = app.d1.queryOne<any>("SELECT * FROM incidents WHERE monitor_id = 'm-hb2'")!;
    expect(inc.resolved).toBe(1);
  });

  it("createMonitor via API defaults next_check_at so the cron picks it up", async () => {
    const app = createApp();
    const u = await registerUser(app, "api@exemplo.com");
    const proj = await createProject(app, u.auth, "Cron API");
    const created = await createMonitor(app, u.auth, {
      name: "Local", type: "http", target: PUBLIC_URL, project_id: proj.id,
    });
    void created;
    const row = app.d1.queryOne<any>("SELECT next_check_at, type FROM monitors WHERE user_id = ?", u.userId)!;
    expect(row.type).toBe("http");
    expect(Number(row.next_check_at)).toBeLessThanOrEqual(Date.now());
  });
});
