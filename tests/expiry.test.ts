import { describe, expect, it } from "vitest";
import {
  checkDomainExpiry,
  checkSslExpiry,
  domainOf,
  parseCertSpotterExpiry,
  parseRdapExpiry,
} from "../src/checks";
import type { MonitorRow } from "../src/db";
import type { Env } from "../src/env";

function baseMonitor(overrides: Partial<MonitorRow> = {}): MonitorRow {
  return {
    id: "m1", user_id: "u1", project_id: null, name: "test", type: "domain_expiry",
    target: "example.com", interval_seconds: 86400, timeout_seconds: 5, is_paused: 0,
    http_method: "GET", headers_json: "{}", body_text: null,
    expected_status_min: 200, expected_status_max: 399, keyword: null,
    keyword_negated: 0, keyword_case_sensitive: 0, port: null, dns_record_type: "A",
    heartbeat_period_seconds: 300, heartbeat_grace_seconds: 60, heartbeat_token: "tok",
    expiry_threshold_days: 30, failure_threshold: 1, failure_count: 0, is_down: 0,
    down_since: null, last_status: null, last_response_time_ms: null, last_status_code: null,
    last_error: null, last_checked_at: null, next_check_at: null, last_heartbeat_at: null,
    public_token: "pub", alert_enabled: 1, alert_email: null, slack_webhook_url: null,
    discord_webhook_url: null, telegram_chat_id: null, webhook_url: null,
    webhook_headers_json: "{}", created_at: 0, updated_at: 0,
    ...overrides,
  } as MonitorRow;
}

const DAY = 86_400_000;
const inDays = (d: number) => new Date(Date.now() + d * DAY).toISOString();
const fakeFetchJson = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;

describe("domainOf", () => {
  it("normaliza domínio a partir de URL/host/porta", () => {
    expect(domainOf("example.com")).toBe("example.com");
    expect(domainOf("https://Example.COM.br/path?q=1")).toBe("example.com.br");
    expect(domainOf("sub.exemplo.com:8443")).toBe("sub.exemplo.com");
  });
  it("rejeita inválidos", () => {
    expect(domainOf("localhost")).toBeNull();
    expect(domainOf("")).toBeNull();
    expect(domainOf("sem-tld")).toBeNull();
  });
});

describe("parsers RDAP / CertSpotter", () => {
  it("RDAP: pega o evento expiration", () => {
    const ms = parseRdapExpiry({
      events: [
        { eventAction: "registration", eventDate: "2020-01-01T00:00:00Z" },
        { eventAction: "expiration", eventDate: inDays(400) },
      ],
    });
    expect(ms).not.toBeNull();
    expect(Math.round((ms! - Date.now()) / DAY)).toBe(400);
    expect(parseRdapExpiry({ events: [] })).toBeNull();
    expect(parseRdapExpiry(null)).toBeNull();
  });
  it("CertSpotter: pega o maior not_after", () => {
    const ms = parseCertSpotterExpiry([
      { not_after: inDays(10) },
      { not_after: inDays(90) },
      { not_after: "lixo" },
    ]);
    expect(Math.round((ms! - Date.now()) / DAY)).toBe(90);
    expect(parseCertSpotterExpiry([])).toBeNull();
    expect(parseCertSpotterExpiry({})).toBeNull();
  });
});

describe("checkDomainExpiry / checkSslExpiry (fetch mockado)", () => {
  it("domínio longe do vencimento => up", async () => {
    const r = await checkDomainExpiry(baseMonitor(), {
      fetchFn: fakeFetchJson({ events: [{ eventAction: "expiration", eventDate: inDays(400) }] }),
    } as never);
    expect(r.ok).toBe(true);
  });
  it("domínio dentro do threshold => down com mensagem", async () => {
    const r = await checkDomainExpiry(baseMonitor({ expiry_threshold_days: 30 }), {
      fetchFn: fakeFetchJson({ events: [{ eventAction: "expiration", eventDate: inDays(10) }] }),
    } as never);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/expira em (9|10)d/);
  });
  it("domínio expirado => down", async () => {
    const r = await checkDomainExpiry(baseMonitor(), {
      fetchFn: fakeFetchJson({ events: [{ eventAction: "expiration", eventDate: inDays(-3) }] }),
    } as never);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/expirado/);
  });
  it("404 do RDAP => falha clara", async () => {
    const r = await checkDomainExpiry(baseMonitor(), {
      fetchFn: fakeFetchJson({ errorCode: 404 }, 404),
    } as never);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/não encontrado/);
  });
  it("SSL longe => up; dentro do threshold => down", async () => {
    const far = await checkSslExpiry(baseMonitor({ type: "ssl_expiry" }), {
      fetchFn: fakeFetchJson([{ not_after: inDays(90) }]),
    } as never);
    expect(far.ok).toBe(true);
    const near = await checkSslExpiry(baseMonitor({ type: "ssl_expiry", expiry_threshold_days: 30 }), {
      fetchFn: fakeFetchJson([{ not_after: inDays(5) }]),
    } as never);
    expect(near.ok).toBe(false);
    expect(near.error).toMatch(/certificado SSL expira em 5d/);
  });
  it("alvo inválido => falha sem tocar a rede", async () => {
    const r = await checkDomainExpiry(baseMonitor({ target: "localhost" }), {
      fetchFn: (async () => { throw new Error("não deveria chamar fetch"); }) as unknown as typeof fetch,
    } as never);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/inválido/);
  });
});

describe("env de teste (sanidade)", () => {
  it("expiry_threshold_days default via baseMonitor", () => {
    const env = {} as Env;
    expect(env).toBeDefined();
    expect(baseMonitor().expiry_threshold_days).toBe(30);
  });
});
