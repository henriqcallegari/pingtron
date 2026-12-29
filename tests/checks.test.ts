import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { checkDns, checkHttp, hostnameOf, isPrivateHost, parseTcpTarget, runCheck } from "../src/checks";
import type { MonitorRow } from "../src/db";

function baseMonitor(overrides: Partial<MonitorRow> = {}): MonitorRow {
  return {
    id: "m1",
    user_id: "u1",
    project_id: null,
    name: "test",
    type: "http",
    target: "https://example.com",
    interval_seconds: 300,
    timeout_seconds: 5,
    is_paused: 0,
    http_method: "GET",
    headers_json: "{}",
    body_text: null,
    expected_status_min: 200,
    expected_status_max: 399,
    keyword: null,
    keyword_negated: 0,
    keyword_case_sensitive: 0,
    port: null,
    dns_record_type: "A",
    heartbeat_period_seconds: 300,
    heartbeat_grace_seconds: 60,
    heartbeat_token: "tok",
    failure_threshold: 1,
    failure_count: 0,
    is_down: 0,
    down_since: null,
    last_status: null,
    last_response_time_ms: null,
    last_status_code: null,
    last_error: null,
    last_checked_at: null,
    next_check_at: null,
    last_heartbeat_at: null,
    public_token: "pub",
    alert_enabled: 1,
    alert_email: null,
    slack_webhook_url: null,
    discord_webhook_url: null,
    telegram_chat_id: null,
    webhook_url: null,
    webhook_headers_json: "{}",
    created_at: 0,
    updated_at: 0,
    ...overrides,
  };
}

describe("isPrivateHost (SSRF guard)", () => {
  it.each([
    ["127.0.0.1", true],
    ["10.0.0.5", true],
    ["172.16.0.1", true],
    ["172.31.255.255", true],
    ["192.168.1.1", true],
    ["169.254.169.254", true],
    ["100.64.0.1", true],
    ["localhost", true],
    ["db.internal", true],
    ["::1", true],
    ["example.com", false],
    ["8.8.8.8", false],
    ["172.32.0.1", false],
  ])("%s => %s", (host, expected) => {
    expect(isPrivateHost(host as string)).toBe(expected);
  });
});

describe("target parsing", () => {
  it("parses host:port", () => {
    expect(parseTcpTarget("db.example.com:5432", 80)).toEqual({ host: "db.example.com", port: 5432 });
  });
  it("parses url targets", () => {
    expect(parseTcpTarget("https://example.com:8443/path", 443)).toEqual({ host: "example.com", port: 8443 });
    expect(hostnameOf("https://sub.example.com/path")).toBe("sub.example.com");
  });
});

async function withServer(handler: (req: any, res: any) => void, fn: (port: number) => Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    await fn(port);
  } finally {
    server.close();
  }
}

describe("checkHttp / keyword against a local server", () => {
  it("http up when status in range", async () => {
    await withServer(
      (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("hello pingtron");
      },
      async (port) => {
        const m = baseMonitor({ target: `http://127.0.0.1:${port}/` });
        const r = await checkHttp(m, { allowPrivate: true });
        expect(r.ok).toBe(true);
        expect(r.statusCode).toBe(200);
      },
    );
  });

  it("http down when status out of range", async () => {
    await withServer(
      (_req, res) => {
        res.writeHead(503);
        res.end("down");
      },
      async (port) => {
        const m = baseMonitor({ target: `http://127.0.0.1:${port}/` });
        const r = await checkHttp(m, { allowPrivate: true });
        expect(r.ok).toBe(false);
        expect(r.statusCode).toBe(503);
      },
    );
  });

  it("keyword present/absent/negated", async () => {
    await withServer(
      (_req, res) => {
        res.writeHead(200);
        res.end("Everything is OK here");
      },
      async (port) => {
        const url = `http://127.0.0.1:${port}/`;
        const found = await checkHttp(baseMonitor({ type: "keyword", target: url, keyword: "ok" }), { allowPrivate: true });
        expect(found.ok).toBe(true); // case-insensitive by default
        const missing = await checkHttp(baseMonitor({ type: "keyword", target: url, keyword: "maintenance" }), { allowPrivate: true });
        expect(missing.ok).toBe(false);
        const negated = await checkHttp(baseMonitor({ type: "keyword", target: url, keyword: "OK", keyword_negated: 1 }), { allowPrivate: true });
        expect(negated.ok).toBe(false);
      },
    );
  });

  it("blocks private targets by default", async () => {
    const m = baseMonitor({ target: "http://127.0.0.1:9/" });
    const r = await checkHttp(m);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/SSRF/);
  });
});

describe("checkDns (mocked DoH)", () => {
  it("up when DoH returns an Answer", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ Status: 0, Answer: [{ name: "example.com", type: 1, data: "93.184.216.34" }] }), {
        status: 200,
        headers: { "Content-Type": "application/dns-json" },
      })) as unknown as typeof fetch;
    const r = await checkDns(baseMonitor({ type: "dns", target: "example.com" }), { fetchFn: fakeFetch });
    expect(r.ok).toBe(true);
  });

  it("down on NXDOMAIN", async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ Status: 3 }), { status: 200 })) as unknown as typeof fetch;
    const r = await checkDns(baseMonitor({ type: "dns", target: "nope.invalid" }), { fetchFn: fakeFetch });
    expect(r.ok).toBe(false);
  });
});

describe("runCheck dispatch", () => {
  it("heartbeat is not polled", async () => {
    const r = await runCheck(baseMonitor({ type: "heartbeat", target: "" }));
    expect(r.ok).toBe(false);
  });
});
