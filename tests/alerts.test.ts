import { describe, expect, it } from "vitest";
import {
  MAX_ALERT_ATTEMPTS,
  nextRetryAt,
  queueAndSend,
  retryDueDeliveries,
  type SendDeps,
} from "../src/alerts";
import type { Env } from "../src/env";
import type { MonitorRow } from "../src/db";

/** Fake D1 mínimo: só as queries de monitors/alert_deliveries usadas aqui. */
class FakeDb {
  monitors = new Map<string, MonitorRow>();
  deliveries: Array<Record<string, unknown>> = [];
  private seq = 1;

  prepare(sql: string) {
    const db = this;
    return {
      bind(...params: unknown[]) {
        return {
          async run() {
            if (sql.includes("INSERT INTO alert_deliveries")) {
              const [monitor_id, user_id, channel, event, next_attempt_at, payload_json, created_at, updated_at] = params as [
                string, string, string, string, number, string, number, number,
              ];
              const row: Record<string, unknown> = {
                id: db.seq++,
                monitor_id, user_id, channel, event,
                status: "pending", attempt_count: 0,
                next_attempt_at, last_error: null, sent_at: null,
                payload_json, created_at, updated_at,
              };
              db.deliveries.push(row);
              return { meta: { last_row_id: row.id, changes: 1 } };
            }
            if (sql.includes("UPDATE alert_deliveries")) {
              const id = params[params.length - 1] as number;
              const row = db.deliveries.find((d) => d.id === id)!;
              if (sql.includes("status = 'sent'")) {
                const [attempt_count, sent_at, updated_at] = params as [number, number, number];
                row.status = "sent"; row.attempt_count = attempt_count; row.sent_at = sent_at; row.last_error = null; row.updated_at = updated_at;
              } else {
                const [status, attempt_count, next_attempt_at, last_error, updated_at] = params as [string, number, number, string, number];
                row.status = status; row.attempt_count = attempt_count; row.next_attempt_at = next_attempt_at; row.last_error = last_error; row.updated_at = updated_at;
              }
              return { meta: { changes: 1 } };
            }
            throw new Error(`run não suportado: ${sql.slice(0, 60)}`);
          },
          async first<T>() {
            if (sql.includes("FROM monitors")) {
              const m = db.monitors.get(String(params[0]));
              return (m ?? null) as T;
            }
            throw new Error(`first não suportado: ${sql.slice(0, 60)}`);
          },
          async all<T>() {
            if (sql.includes("FROM alert_deliveries")) {
              const [now, limit] = params as [number, number];
              const rows = db.deliveries
                .filter((d) => d.status === "pending" && (d.next_attempt_at as number) <= now)
                .sort((a, b) => (a.next_attempt_at as number) - (b.next_attempt_at as number))
                .slice(0, limit)
                .map((d) => ({
                  id: d.id, monitor_id: d.monitor_id, channel: d.channel,
                  payload_json: d.payload_json, attempt_count: d.attempt_count,
                }));
              return { results: rows as T[] };
            }
            throw new Error(`all não suportado: ${sql.slice(0, 60)}`);
          },
        };
      },
    };
  }
}

function baseMonitor(overrides: Partial<MonitorRow> = {}): MonitorRow {
  return {
    id: "m1", user_id: "u1", project_id: null, name: "Site", type: "http",
    target: "https://example.com", interval_seconds: 300, timeout_seconds: 5,
    is_paused: 0, http_method: "GET", headers_json: "{}", body_text: null,
    expected_status_min: 200, expected_status_max: 399, keyword: null,
    keyword_negated: 0, keyword_case_sensitive: 0, port: null, dns_record_type: "A",
    heartbeat_period_seconds: 300, heartbeat_grace_seconds: 60,
    heartbeat_token: "tok", failure_threshold: 1, failure_count: 0, is_down: 0,
    down_since: null, last_status: null, last_response_time_ms: null,
    last_status_code: null, last_error: null, last_checked_at: null,
    next_check_at: null, last_heartbeat_at: null, public_token: "pub",
    alert_enabled: 1, alert_email: null, slack_webhook_url: null, discord_webhook_url: null,
    telegram_chat_id: null, webhook_url: null, webhook_headers_json: "{}",
    created_at: 0, updated_at: 0,
    ...overrides,
  };
}

function envWith(db: FakeDb): Env {
  return { DB: db } as unknown as Env;
}

describe("nextRetryAt", () => {
  const t = 1_000_000;
  it("agenda com backoff crescente e esgota na 5ª tentativa", () => {
    expect(nextRetryAt(1, t)).toBe(t + 60_000);
    expect(nextRetryAt(2, t)).toBe(t + 5 * 60_000);
    expect(nextRetryAt(3, t)).toBe(t + 15 * 60_000);
    expect(nextRetryAt(4, t)).toBe(t + 30 * 60_000);
    expect(nextRetryAt(MAX_ALERT_ATTEMPTS, t)).toBeNull();
  });
});

describe("queueAndSend + retryDueDeliveries", () => {
  it("marca sent quando o canal responde 2xx na primeira tentativa", async () => {
    const db = new FakeDb();
    const m = baseMonitor({ slack_webhook_url: "https://hooks.slack.com/x" });
    db.monitors.set(m.id, m);
    const deps: SendDeps = { fetchFn: (async () => new Response("ok", { status: 200 })) as unknown as typeof fetch };
    const n = await queueAndSend(envWith(db), m, "down", 1000, undefined, deps);
    expect(n).toBe(1);
    expect(db.deliveries).toHaveLength(1);
    expect(db.deliveries[0]!.status).toBe("sent");
    expect(db.deliveries[0]!.attempt_count).toBe(1);
    expect(db.deliveries[0]!.sent_at).toBe(1000);
  });

  it("agenda retry em falha HTTP e entrega na retentativa", async () => {
    const db = new FakeDb();
    const m = baseMonitor({ discord_webhook_url: "https://discord.com/api/webhooks/x" });
    db.monitors.set(m.id, m);
    let calls = 0;
    const deps: SendDeps = {
      fetchFn: (async () => new Response("", { status: calls++ === 0 ? 500 : 200 })) as unknown as typeof fetch,
    };
    await queueAndSend(envWith(db), m, "down", 1000, undefined, deps);
    const d = db.deliveries[0]!;
    expect(d.status).toBe("pending");
    expect(d.attempt_count).toBe(1);
    expect(d.last_error).toBe("HTTP 500");
    expect(d.next_attempt_at).toBe(1000 + 60_000);

    // Antes do horário agendado, nada é retentado.
    expect(await retryDueDeliveries(envWith(db), 1000, 20, deps)).toBe(0);

    const retried = await retryDueDeliveries(envWith(db), 1000 + 60_000, 20, deps);
    expect(retried).toBe(1);
    expect(d.status).toBe("sent");
    expect(d.attempt_count).toBe(2);
  });

  it("esgota após MAX_ALERT_ATTEMPTS e não retenta mais", async () => {
    const db = new FakeDb();
    const m = baseMonitor({ slack_webhook_url: "https://hooks.slack.com/x" });
    db.monitors.set(m.id, m);
    const deps: SendDeps = { fetchFn: (async () => new Response("", { status: 503 })) as unknown as typeof fetch };
    await queueAndSend(envWith(db), m, "down", 0, undefined, deps);
    let now = 0;
    for (let i = 0; i < 10 && db.deliveries[0]!.status === "pending"; i++) {
      now = (db.deliveries[0]!.next_attempt_at as number) + 1;
      await retryDueDeliveries(envWith(db), now, 20, deps);
    }
    const d = db.deliveries[0]!;
    expect(d.status).toBe("failed");
    expect(d.attempt_count).toBe(MAX_ALERT_ATTEMPTS);
  });

  it("não enfileira quando alertas estão desligados ou sem canais", async () => {
    const db = new FakeDb();
    const deps: SendDeps = { fetchFn: (async () => new Response("ok")) as unknown as typeof fetch };
    expect(await queueAndSend(envWith(db), baseMonitor({ slack_webhook_url: "https://x", alert_enabled: 0 }), "down", 0, undefined, deps)).toBe(0);
    expect(await queueAndSend(envWith(db), baseMonitor({}), "down", 0, undefined, deps)).toBe(0);
    expect(db.deliveries).toHaveLength(0);
  });

  it("não grava segredos no payload enfileirado", async () => {
    const db = new FakeDb();
    const m = baseMonitor({
      slack_webhook_url: "https://hooks.slack.com/SEGREDO",
      webhook_url: "https://hooks.example.com/SEGREDO2",
      telegram_chat_id: "-123",
    });
    db.monitors.set(m.id, m);
    const env = envWith(db);
    (env as Env & { TELEGRAM_BOT_TOKEN?: string }).TELEGRAM_BOT_TOKEN = "bot-token";
    const deps: SendDeps = { fetchFn: (async () => new Response("ok")) as unknown as typeof fetch };
    await queueAndSend(env, m, "recovered", 5000, 120, deps);
    const blob = JSON.stringify(db.deliveries);
    expect(blob).not.toContain("SEGREDO");
    expect(blob).not.toContain("bot-token");
    expect(db.deliveries.map((d) => d.channel).sort()).toEqual(["slack", "telegram", "webhook"]);
  });
});
