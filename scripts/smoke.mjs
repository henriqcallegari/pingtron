#!/usr/bin/env node
/**
 * Smoke test against a running local Worker (npm run dev:worker) or a deployed one.
 * Usage: node scripts/smoke.mjs [--base-url http://localhost:8787] [--monitor-url https://example.com]
 */
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = opt("--base-url", "http://localhost:8787").replace(/\/$/, "");
const MONITOR_URL = opt("--monitor-url", "https://example.com");
const email = `smoke-${Date.now()}@pingtron.test`;
const password = "smoke-password-123";

let failures = 0;
function check(name, cond, extra = "") {
  console.log(`${cond ? "✓" : "✗"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures++;
}

async function req(path, { method = "GET", body, token, cookie } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* empty/non-json */
  }
  return { status: res.status, data, headers: res.headers, text };
}

const health = await req("/api/v1/health");
check("health", health.status === 200 && health.data?.status === "ok");

const reg = await req("/api/v1/auth/register", { method: "POST", body: { email, password } });
check("register", reg.status === 201 && !!reg.data?.access_token && !!reg.data?.api_key, `status=${reg.status}`);
const token = reg.data?.access_token;
const refreshCookie = (reg.headers.get("set-cookie") ?? "").split(";")[0];
check("refresh cookie set", refreshCookie.startsWith("pt_refresh="));

const me = await req("/api/v1/me", { token });
check("me", me.status === 200 && me.data?.email === email);

const meApiKey = await req("/api/v1/me", { token: reg.data?.api_key });
check("api key auth", meApiKey.status === 200);

const dup = await req("/api/v1/auth/register", { method: "POST", body: { email, password } });
check("duplicate register rejected", dup.status === 409);

const login = await req("/api/v1/auth/login", { method: "POST", body: { email, password } });
check("login", login.status === 200 && !!login.data?.access_token);

const refreshed = await req("/api/v1/auth/refresh", { method: "POST", body: {}, cookie: refreshCookie });
check("refresh rotation via cookie", refreshed.status === 200 && !!refreshed.data?.access_token);

const noAuth = await req("/api/v1/monitors");
check("unauthenticated blocked", noAuth.status === 401);

const proj = await req("/api/v1/projects", { method: "POST", token, body: { name: "Smoke" } });
check("create project", proj.status === 201, `status=${proj.status}`);

const mon = await req("/api/v1/monitors", {
  method: "POST",
  token,
  body: { name: "Example", type: "http", target: MONITOR_URL, interval_seconds: 300 },
});
check("create http monitor", mon.status === 201, `status=${mon.status} ${JSON.stringify(mon.data)?.slice(0, 200)}`);
const monitorId = mon.data?.id;

const checked = await req(`/api/v1/monitors/${monitorId}/check-now`, { method: "POST", token, body: {} });
check("check-now runs", checked.status === 200 && typeof checked.data?.ok === "boolean", `ok=${checked.data?.ok}`);

const checksList = await req(`/api/v1/monitors/${monitorId}/checks?limit=5`, { token });
check("list checks", checksList.status === 200 && Array.isArray(checksList.data) && checksList.data.length >= 1);

const stats = await req(`/api/v1/monitors/${monitorId}/stats?days=7`, { token });
check("stats", stats.status === 200 && typeof stats.data?.uptime_percent === "number");

const timeline = await req(`/api/v1/monitors/${monitorId}/timeline?hours=24`, { token });
check("timeline buckets", timeline.status === 200 && timeline.data?.buckets?.length === 288);

const pub = await req(`/api/v1/public/projects/${proj.data.public_token}`, {});
check("public status page JSON", pub.status === 200 && pub.data?.project?.name === "Smoke", `status=${pub.status}`);

const kw = await req("/api/v1/monitors", {
  method: "POST",
  token,
  body: { name: "Keyword", type: "keyword", target: MONITOR_URL, keyword: "Example", interval_seconds: 300 },
});
check("create keyword monitor", kw.status === 201);

const hb = await req("/api/v1/monitors", {
  method: "POST",
  token,
  body: { name: "Cron job", type: "heartbeat", target: "", heartbeat_period_seconds: 300, heartbeat_grace_seconds: 60 },
});
check("create heartbeat monitor", hb.status === 201 && !!hb.data?.heartbeat_token);
if (hb.data?.heartbeat_token) {
  const ping = await fetch(`${BASE}/heartbeat/${hb.data.heartbeat_token}`);
  check("heartbeat ping", ping.status === 200);
  const hbInfoEmb = await req(`/api/v1/monitors/${hb.data.id}`, { token });
  check("heartbeat recorded", hbInfoEmb.data?.last_heartbeat_at != null);
}

const dns = await req("/api/v1/monitors", {
  method: "POST",
  token,
  body: { name: "DNS example", type: "dns", target: "example.com", dns_record_type: "A", interval_seconds: 300 },
});
check("create dns monitor", dns.status === 201);

const tcp = await req("/api/v1/monitors", {
  method: "POST",
  token,
  body: { name: "TCP 443", type: "tcp", target: "example.com:443", interval_seconds: 300 },
});
check("create tcp monitor", tcp.status === 201);

const maint = await req("/api/v1/maintenance", {
  method: "POST",
  token,
  body: {
    title: "Smoke window",
    monitor_id: monitorId,
    starts_at: new Date(Date.now() + 3600_000).toISOString(),
    ends_at: new Date(Date.now() + 7200_000).toISOString(),
  },
});
check("create maintenance window", maint.status === 201);

const spa = await fetch(`${BASE}/`);
check("SPA served at /", spa.status === 200 && (await spa.text()).includes("Pingtron"));

const spaStatus = await fetch(`${BASE}/status/${proj.data.public_token}`);
check("SPA fallback for /status/:token", spaStatus.status === 200);

console.log(failures === 0 ? "\nSMOKE OK 🎉" : `\nSMOKE FAILED: ${failures} check(s)`);
process.exit(failures === 0 ? 0 : 1);
