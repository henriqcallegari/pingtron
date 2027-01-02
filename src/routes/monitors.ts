import { HttpError, maxMonitors, type Env } from "../env";
import { parseHeadersInput } from "../headers";
import { getOwnedMonitor, getOwnedProject, requireMonitorRole, requireProjectRole, type AccessRole } from "../owned";
import { incidentOut, iso, monitorOut, newId, nowMs, type CheckRow, type MonitorRow, type MonitorType } from "../db";
import { isPrivateHost, runCheck } from "../checks";
import { processResult } from "../cron";
import { json, obj, optBool, optInt, optString, queryInt, reqString, type Ctx, type Handler } from "../http";

const TYPES: MonitorType[] = ["http", "keyword", "tcp", "dns", "heartbeat", "domain_expiry", "ssl_expiry"];

const DAY_MS = 24 * 60 * 60 * 1000;

async function withStats(env: Env, monitor: MonitorRow): Promise<Record<string, unknown>> {
  const since = nowMs() - 30 * DAY_MS;
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(status), 0) AS success,
            AVG(response_time_ms) AS avg_ms
       FROM checks WHERE monitor_id = ? AND checked_at >= ?`,
  )
    .bind(monitor.id, since)
    .first<{ total: number; success: number; avg_ms: number | null }>();
  const total = Number(row?.total ?? 0);
  const success = Number(row?.success ?? 0);
  return monitorOut(monitor, {
    uptime_30d: total > 0 ? Math.round((success / total) * 10000) / 100 : 0,
    uptime: total > 0 ? Math.round((success / total) * 10000) / 100 : 0, // legacy alias
    checks_30d: total,
    avg_response_time_ms: row?.avg_ms ? Math.round(row.avg_ms) : 0,
  });
}

function parseHeadersField(
  raw: unknown,
  context: "header" | "webhook header",
): string {
  try {
    return JSON.stringify(parseHeadersInput(raw));
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : "Headers inválidos", "validation");
  }
}

interface MonitorInput {
  name: string;
  type: MonitorType;
  target: string;
  interval_seconds: number;
  timeout_seconds: number;
  http_method: string;
  headers_json: string;
  body_text: string | null;
  expected_status_min: number;
  expected_status_max: number;
  keyword: string | null;
  keyword_negated: number;
  keyword_case_sensitive: number;
  port: number | null;
  dns_record_type: string;
  heartbeat_period_seconds: number;
  heartbeat_grace_seconds: number;
  expiry_threshold_days: number;
  failure_threshold: number;
  response_threshold_ms: number | null;
  reminder_minutes: number;
  tags: string;
  alert_enabled: number;
  alert_email: string | null;
  slack_webhook_url: string | null;
  discord_webhook_url: string | null;
  telegram_chat_id: string | null;
  webhook_url: string | null;
  pagerduty_routing_key: string | null;
  webhook_headers_json: string;
}

/** Normalizes a comma-separated tag list: lowercase, deduped, validated, max 20. */
export function normalizeTags(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const tag = part.trim().toLowerCase();
    if (tag && /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,29}$/u.test(tag)) seen.add(tag);
    if (seen.size >= 20) break;
  }
  return [...seen].join(",");
}

function parseInput(ctx: Ctx, existing?: MonitorRow): MonitorInput {
  const body = obj(ctx.body);
  const has = (k: string) => body[k] !== undefined;
  const pick = <T,>(k: string, fallback: T): T => (has(k) ? (body[k] as T) : fallback);

  const typeRaw = String(pick<string>("type", existing?.type ?? "http")).toLowerCase();
  if (!TYPES.includes(typeRaw as MonitorType)) {
    throw new HttpError(400, `Tipo inválido. Use: ${TYPES.join(", ")}`, "validation");
  }
  const type = typeRaw as MonitorType;

  // `url` accepted as legacy alias for `target`.
  const targetRaw = pick<string>("target", pick<string>("url", existing?.target ?? ""));
  const target = typeof targetRaw === "string" ? targetRaw.trim() : "";
  if (type !== "heartbeat" && !target) throw new HttpError(400, "Campo 'target' (ou 'url') é obrigatório", "validation");

  if ((type === "http" || type === "keyword") && target) {
    try {
      const u = new URL(target);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("protocol");
    } catch {
      throw new HttpError(400, "URL inválida para monitor HTTP", "validation");
    }
  }
  if ((type === "domain_expiry" || type === "ssl_expiry") && target) {
    const host = (() => {
      try {
        return new URL(target.includes("://") ? target : `https://${target}`).hostname.toLowerCase().replace(/\.$/, "");
      } catch {
        return "";
      }
    })();
    if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(host)) {
      throw new HttpError(400, "Domínio inválido para monitor de expiração (ex.: exemplo.com.br)", "validation");
    }
  }
  if (type === "keyword" && !pick<string | null>("keyword", existing?.keyword ?? null)) {
    throw new HttpError(400, "Keyword é obrigatória para tipo 'keyword'", "validation");
  }

  const interval = optInt(body, "interval_seconds", existing?.interval_seconds ?? optInt(body, "interval", 300) ?? 300, 60, 86400) ?? 300;
  const timeout = optInt(body, "timeout_seconds", existing?.timeout_seconds ?? 10, 1, 30) ?? 10;
  const min = optInt(body, "expected_status_min", existing?.expected_status_min ?? 200, 100, 599) ?? 200;
  const max = optInt(body, "expected_status_max", existing?.expected_status_max ?? 399, 100, 599) ?? 399;
  if (max < min) throw new HttpError(400, "expected_status_max deve ser >= expected_status_min", "validation");

  const method = String(pick<string>("http_method", existing?.http_method ?? "GET")).toUpperCase();
  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    throw new HttpError(400, "http_method inválido", "validation");
  }

  const dnsType = String(pick<string>("dns_record_type", existing?.dns_record_type ?? "A")).toUpperCase();
  if (!["A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "SRV", "CAA"].includes(dnsType)) {
    throw new HttpError(400, "dns_record_type inválido", "validation");
  }

  const webhook = (key: string, existingVal: string | null, validateUrl = true) => {
    if (!has(key)) return existingVal;
    const v = body[key];
    if (v === null || v === "") return null;
    if (typeof v !== "string") throw new HttpError(400, `Campo '${key}' deve ser texto`, "validation");
    const url = v.trim();
    if (validateUrl) {
      // Webhook URLs are fetched server-side on every alert: same SSRF rules
      // as monitor targets (public hosts only, http/https).
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("protocol");
        if (isPrivateHost(parsed.hostname)) throw new Error("private");
      } catch {
        throw new HttpError(400, `URL de webhook inválida ou bloqueada por segurança: '${key}'`, "validation");
      }
    }
    return url;
  };

  return {
    name: has("name") ? reqString(body, "name", 120) : (existing?.name ?? reqString(body, "name", 120)),
    type,
    target,
    interval_seconds: interval,
    timeout_seconds: timeout,
    http_method: method,
    headers_json: parseHeadersField(
      has("headers_json") ?? has("headers") ? (body.headers_json ?? body.headers) : undefined,
      "header",
    ),
    body_text: has("body_text") ? optString(body, "body_text", 8000) : (existing?.body_text ?? null),
    expected_status_min: min,
    expected_status_max: max,
    keyword: has("keyword") ? optString(body, "keyword", 500) : (existing?.keyword ?? null),
    keyword_negated: optBool(body, "keyword_negated", existing?.keyword_negated === 1) ? 1 : 0,
    keyword_case_sensitive: optBool(body, "keyword_case_sensitive", existing?.keyword_case_sensitive === 1) ? 1 : 0,
    port: has("port") ? optInt(body, "port", null, 1, 65535) : (existing?.port ?? null),
    dns_record_type: dnsType,
    heartbeat_period_seconds: optInt(body, "heartbeat_period_seconds", existing?.heartbeat_period_seconds ?? 300, 60, 7 * 24 * 3600) ?? 300,
    heartbeat_grace_seconds: optInt(body, "heartbeat_grace_seconds", existing?.heartbeat_grace_seconds ?? 60, 0, 24 * 3600) ?? 60,
    expiry_threshold_days: optInt(body, "expiry_threshold_days", existing?.expiry_threshold_days ?? 30, 0, 3650) ?? 30,
    failure_threshold: optInt(body, "failure_threshold", existing?.failure_threshold ?? 1, 1, 20) ?? 1,
    response_threshold_ms: has("response_threshold_ms")
      ? optInt(body, "response_threshold_ms", null, 50, 600_000)
      : (existing?.response_threshold_ms ?? null),
    reminder_minutes: optInt(body, "reminder_minutes", existing?.reminder_minutes ?? 0, 0, 10_080) ?? 0,
    tags: has("tags") ? normalizeTags(body.tags) : (existing?.tags ?? ""),
    alert_enabled: optBool(body, "alert_enabled", existing?.alert_enabled === 1) ? 1 : 0,
    alert_email: webhook("alert_email", existing?.alert_email ?? null, false),
    slack_webhook_url: webhook("slack_webhook_url", existing?.slack_webhook_url ?? null),
    discord_webhook_url: webhook("discord_webhook_url", existing?.discord_webhook_url ?? null),
    telegram_chat_id: webhook("telegram_chat_id", existing?.telegram_chat_id ?? null),
    webhook_url: webhook("webhook_url", existing?.webhook_url ?? null),
    pagerduty_routing_key: webhook("pagerduty_routing_key", existing?.pagerduty_routing_key ?? null, false),
    webhook_headers_json: parseHeadersField(body.webhook_headers_json, "webhook header"),
  };
}

async function ensureDefaultProject(env: Env, userId: string): Promise<string> {
  const existing = await env.DB.prepare("SELECT id FROM projects WHERE user_id = ? ORDER BY created_at ASC LIMIT 1")
    .bind(userId)
    .first<{ id: string }>();
  if (existing) return existing.id;
  const id = newId();
  await env.DB.prepare(
    "INSERT INTO projects (id, user_id, name, description, slug, public_token, is_public, created_at) VALUES (?, ?, ?, '', ?, ?, 1, ?)",
  )
    .bind(id, userId, "Meu Projeto", "meu-projeto", crypto.randomUUID(), nowMs())
    .run();
  return id;
}

export const listMonitors: Handler = async (ctx) => {
  const url = new URL(ctx.request.url);
  const projectId = url.searchParams.get("project_id");
  if (projectId) {
    await getOwnedProject(ctx.env, ctx.userId!, projectId);
  }
  const binds: string[] = [ctx.userId!, ctx.userId!, ctx.userId!, ctx.userId!, ctx.userId!];
  let sql = `SELECT m.*, CASE WHEN m.user_id = ? OR p.user_id = ? THEN 'owner' ELSE pm.role END AS access_role
       FROM monitors m
       LEFT JOIN projects p ON p.id = m.project_id
       LEFT JOIN project_members pm ON pm.project_id = m.project_id AND pm.user_id = ?
      WHERE (m.user_id = ? OR p.user_id = ? OR pm.user_id IS NOT NULL)`;
  if (projectId) {
    sql += " AND m.project_id = ?";
    binds.push(projectId);
  }
  sql += " ORDER BY m.created_at ASC";
  const res = await ctx.env.DB.prepare(sql).bind(...binds).all<MonitorRow>();
  const statusFilter = url.searchParams.get("status");
  const tagFilter = url.searchParams.get("tag")?.toLowerCase() ?? "";
  const out = [];
  for (const m of res.results) {
    if (tagFilter && !(m.tags ?? "").split(",").map((t) => t.trim()).includes(tagFilter)) continue;
    const full = await withStats(ctx.env, m);
    if (statusFilter === "up" && m.last_status !== 1) continue;
    if (statusFilter === "down" && m.last_status !== 0) continue;
    if (statusFilter === "paused" && m.is_paused !== 1) continue;
    out.push(full);
  }
  return json(out);
};

export const createMonitor: Handler = async (ctx) => {
  const body = obj(ctx.body);
  const countRow = await ctx.env.DB.prepare("SELECT COUNT(*) AS c FROM monitors WHERE user_id = ?")
    .bind(ctx.userId!)
    .first<{ c: number }>();
  if (Number(countRow?.c ?? 0) >= maxMonitors(ctx.env)) {
    throw new HttpError(403, `Limite de ${maxMonitors(ctx.env)} monitores por conta atingido`, "quota_exceeded");
  }

  const input = parseInput(ctx);
  let projectId: string | null = typeof body.project_id === "string" ? body.project_id : null;
  if (projectId) {
    await requireProjectRole(ctx.env, ctx.userId!, projectId, "editor");
  } else {
    projectId = await ensureDefaultProject(ctx.env, ctx.userId!);
  }

  const now = nowMs();
  const row: MonitorRow = {
    id: newId(),
    user_id: ctx.userId!,
    project_id: projectId,
    name: input.name,
    type: input.type,
    target: input.target,
    interval_seconds: input.interval_seconds,
    timeout_seconds: input.timeout_seconds,
    is_paused: 0,
    http_method: input.http_method,
    headers_json: input.headers_json,
    body_text: input.body_text,
    expected_status_min: input.expected_status_min,
    expected_status_max: input.expected_status_max,
    keyword: input.keyword,
    keyword_negated: input.keyword_negated,
    keyword_case_sensitive: input.keyword_case_sensitive,
    port: input.port,
    dns_record_type: input.dns_record_type,
    heartbeat_period_seconds: input.heartbeat_period_seconds,
    heartbeat_grace_seconds: input.heartbeat_grace_seconds,
    heartbeat_token: crypto.randomUUID(),
    expiry_threshold_days: input.expiry_threshold_days,
    failure_threshold: input.failure_threshold,
    response_threshold_ms: input.response_threshold_ms,
    slow_since: null,
    reminder_minutes: input.reminder_minutes,
    last_reminder_at: null,
    tags: input.tags,
    failure_count: 0,
    is_down: 0,
    down_since: null,
    last_status: null,
    last_response_time_ms: null,
    last_status_code: null,
    last_error: null,
    last_checked_at: null,
    next_check_at: input.type === "heartbeat" ? null : now, // due immediately on next cron tick
    last_heartbeat_at: null,
    public_token: crypto.randomUUID(),
    alert_enabled: input.alert_enabled,
    alert_email: input.alert_email,
    slack_webhook_url: input.slack_webhook_url,
    discord_webhook_url: input.discord_webhook_url,
    telegram_chat_id: input.telegram_chat_id,
    webhook_url: input.webhook_url,
    pagerduty_routing_key: input.pagerduty_routing_key,
    webhook_headers_json: input.webhook_headers_json,
    created_at: now,
    updated_at: now,
  };

  const columns = [
    "id", "user_id", "project_id", "name", "type", "target", "interval_seconds", "timeout_seconds", "is_paused",
    "http_method", "headers_json", "body_text", "expected_status_min", "expected_status_max", "keyword", "keyword_negated",
    "keyword_case_sensitive", "port", "dns_record_type", "heartbeat_period_seconds", "heartbeat_grace_seconds", "heartbeat_token",
    "expiry_threshold_days",
    "failure_threshold", "response_threshold_ms", "slow_since", "reminder_minutes", "last_reminder_at",
    "failure_count", "is_down", "down_since", "last_status", "last_response_time_ms", "last_status_code",
    "last_error", "last_checked_at", "next_check_at", "last_heartbeat_at", "public_token", "alert_enabled", "alert_email",
    "slack_webhook_url", "discord_webhook_url", "telegram_chat_id", "webhook_url", "webhook_headers_json", "created_at", "updated_at", "tags", "pagerduty_routing_key",
  ];
  const values: unknown[] = [
    row.id, row.user_id, row.project_id, row.name, row.type, row.target, row.interval_seconds, row.timeout_seconds, 0,
    row.http_method, row.headers_json, row.body_text, row.expected_status_min, row.expected_status_max, row.keyword,
    row.keyword_negated, row.keyword_case_sensitive, row.port, row.dns_record_type, row.heartbeat_period_seconds,
    row.heartbeat_grace_seconds, row.heartbeat_token, row.expiry_threshold_days, row.failure_threshold,
    row.response_threshold_ms, null, row.reminder_minutes, null, 0, 0, null, null, null, null, null, null,
    row.next_check_at, null, row.public_token, row.alert_enabled, row.alert_email, row.slack_webhook_url,
    row.discord_webhook_url, row.telegram_chat_id, row.webhook_url, row.webhook_headers_json, row.created_at, row.updated_at, row.tags, row.pagerduty_routing_key,
  ];
  if (columns.length !== values.length) throw new HttpError(500, "Monitor insert mismatch (internal)");
  await ctx.env.DB.prepare(
    `INSERT INTO monitors (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  )
    .bind(...values)
    .run();

  return json(await withStats(ctx.env, row), 201);
};

export const getMonitor: Handler = async (ctx) => {
  const monitor = await getOwnedMonitor(ctx.env, ctx.userId!, ctx.params.id!);
  return json(await withStats(ctx.env, monitor));
};

export const updateMonitor: Handler = async (ctx) => {
  const existing = await requireMonitorRole(ctx.env, ctx.userId!, ctx.params.id!, "editor");
  const body = obj(ctx.body);

  let projectId = existing.project_id;
  if (typeof body.project_id === "string") {
    await requireProjectRole(ctx.env, ctx.userId!, body.project_id, "editor");
    projectId = body.project_id;
  } else if (body.project_id === null) {
    projectId = null;
  }

  const input = parseInput(ctx, existing);
  const now = nowMs();
  await ctx.env.DB.prepare(
    `UPDATE monitors SET name = ?, type = ?, target = ?, interval_seconds = ?, timeout_seconds = ?,
       project_id = ?, http_method = ?, headers_json = ?, body_text = ?, expected_status_min = ?, expected_status_max = ?,
       keyword = ?, keyword_negated = ?, keyword_case_sensitive = ?, port = ?, dns_record_type = ?,
       heartbeat_period_seconds = ?, heartbeat_grace_seconds = ?, expiry_threshold_days = ?, failure_threshold = ?,
       response_threshold_ms = ?, reminder_minutes = ?, tags = ?, pagerduty_routing_key = ?, alert_enabled = ?,
       alert_email = ?, slack_webhook_url = ?, discord_webhook_url = ?, telegram_chat_id = ?, webhook_url = ?,
       webhook_headers_json = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(
      input.name, input.type, input.target, input.interval_seconds, input.timeout_seconds, projectId,
      input.http_method, input.headers_json, input.body_text, input.expected_status_min, input.expected_status_max,
      input.keyword, input.keyword_negated, input.keyword_case_sensitive, input.port, input.dns_record_type,
      input.heartbeat_period_seconds, input.heartbeat_grace_seconds, input.expiry_threshold_days, input.failure_threshold,
      input.response_threshold_ms, input.reminder_minutes, input.tags, input.pagerduty_routing_key, input.alert_enabled,
      input.alert_email, input.slack_webhook_url, input.discord_webhook_url, input.telegram_chat_id, input.webhook_url,
      input.webhook_headers_json, now, existing.id,
    )
    .run();

  const updated = await getOwnedMonitor(ctx.env, ctx.userId!, existing.id);
  return json(await withStats(ctx.env, updated));
};

export const deleteMonitor: Handler = async (ctx) => {
  const monitor = await requireMonitorRole(ctx.env, ctx.userId!, ctx.params.id!, "owner");
  await ctx.env.DB.prepare("DELETE FROM checks WHERE monitor_id = ?").bind(monitor.id).run();
  await ctx.env.DB.prepare("DELETE FROM incidents WHERE monitor_id = ?").bind(monitor.id).run();
  await ctx.env.DB.prepare("DELETE FROM alert_deliveries WHERE monitor_id = ?").bind(monitor.id).run();
  await ctx.env.DB.prepare("DELETE FROM maintenance_windows WHERE monitor_id = ?").bind(monitor.id).run();
  await ctx.env.DB.prepare("DELETE FROM monitors WHERE id = ?").bind(monitor.id).run();
  return new Response(null, { status: 204 });
};

/** Clones a monitor (config only — fresh tokens, clean state, due immediately). */
export const cloneMonitor: Handler = async (ctx) => {
  const source = await requireMonitorRole(ctx.env, ctx.userId!, ctx.params.id!, "editor");
  const countRow = await ctx.env.DB.prepare("SELECT COUNT(*) AS c FROM monitors WHERE user_id = ?")
    .bind(ctx.userId!)
    .first<{ c: number }>();
  if (Number(countRow?.c ?? 0) >= maxMonitors(ctx.env)) {
    throw new HttpError(403, `Limite de ${maxMonitors(ctx.env)} monitores por conta atingido`, "quota_exceeded");
  }
  const id = newId();
  const now = nowMs();
  await ctx.env.DB.prepare(
    `INSERT INTO monitors (
       id, user_id, project_id, name, type, target, interval_seconds, timeout_seconds, is_paused,
       http_method, headers_json, body_text, expected_status_min, expected_status_max, keyword, keyword_negated,
       keyword_case_sensitive, port, dns_record_type, heartbeat_period_seconds, heartbeat_grace_seconds, heartbeat_token,
       expiry_threshold_days, failure_threshold, response_threshold_ms, slow_since, reminder_minutes, last_reminder_at, tags,
       failure_count, is_down, down_since, last_status, last_response_time_ms, last_status_code, last_error,
       last_checked_at, next_check_at, last_heartbeat_at, public_token, alert_enabled, alert_email,
       slack_webhook_url, discord_webhook_url, telegram_chat_id, webhook_url, webhook_headers_json, created_at, updated_at, pagerduty_routing_key)
     SELECT
       ?, ?, project_id, name || ' (cópia)', type, target, interval_seconds, timeout_seconds, 0,
       http_method, headers_json, body_text, expected_status_min, expected_status_max, keyword, keyword_negated,
       keyword_case_sensitive, port, dns_record_type, heartbeat_period_seconds, heartbeat_grace_seconds, ?,
       expiry_threshold_days, failure_threshold, response_threshold_ms, NULL, reminder_minutes, NULL, tags,
       0, 0, NULL, NULL, NULL, NULL, NULL,
       NULL, ?, NULL, ?, alert_enabled, alert_email,
       slack_webhook_url, discord_webhook_url, telegram_chat_id, webhook_url, webhook_headers_json, ?, ?, pagerduty_routing_key
     FROM monitors WHERE id = ?`,
  )
    .bind(id, ctx.userId!, crypto.randomUUID(), source.type === "heartbeat" ? null : now, crypto.randomUUID(), now, now, source.id)
    .run();
  const copy = await getOwnedMonitor(ctx.env, ctx.userId!, id);
  return json(await withStats(ctx.env, copy), 201);
};

/** Bulk pause/resume/delete for the caller's own monitors (max 200 ids). */
export const bulkMonitors: Handler = async (ctx) => {
  const body = obj(ctx.body);
  const idsRaw = Array.isArray(body.ids) ? body.ids : [];
  const ids = [...new Set(idsRaw.filter((v): v is string => typeof v === "string" && v.length > 0))].slice(0, 200);
  if (ids.length === 0) throw new HttpError(400, "Selecione ao menos um monitor", "validation");
  const action = String(body.action ?? "");
  if (!["pause", "resume", "delete"].includes(action)) {
    throw new HttpError(400, "Ação inválida. Use: pause, resume, delete", "validation");
  }

  // Resolve access roles once (owner = monitor owner or project owner).
  const placeholders = ids.map(() => "?").join(", ");
  const found = await ctx.env.DB.prepare(
    `SELECT m.id, CASE WHEN m.user_id = ? OR p.user_id = ? THEN 'owner' ELSE pm.role END AS access_role
       FROM monitors m
       LEFT JOIN projects p ON p.id = m.project_id
       LEFT JOIN project_members pm ON pm.project_id = m.project_id AND pm.user_id = ?
      WHERE m.id IN (${placeholders})`,
  )
    .bind(ctx.userId!, ctx.userId!, ctx.userId!, ...ids)
    .all<{ id: string; access_role: AccessRole | null }>();
  const roleById = new Map(found.results.filter((r) => r.access_role).map((r) => [r.id, r.access_role as AccessRole]));

  const now = nowMs();
  let affected = 0;
  for (const id of ids) {
    const role = roleById.get(id);
    if (!role) continue;
    if (action === "delete" && role !== "owner") continue;
    if (action !== "delete" && role === "viewer") continue;
    if (action === "pause" || action === "resume") {
      const res = await ctx.env.DB.prepare("UPDATE monitors SET is_paused = ?, updated_at = ? WHERE id = ?")
        .bind(action === "pause" ? 1 : 0, now, id)
        .run();
      affected += Number(res.meta?.changes ?? 0);
    } else {
      await ctx.env.DB.prepare("DELETE FROM checks WHERE monitor_id = ?").bind(id).run();
      await ctx.env.DB.prepare("DELETE FROM incidents WHERE monitor_id = ?").bind(id).run();
      await ctx.env.DB.prepare("DELETE FROM alert_deliveries WHERE monitor_id = ?").bind(id).run();
      await ctx.env.DB.prepare("DELETE FROM maintenance_windows WHERE monitor_id = ?").bind(id).run();
      const res = await ctx.env.DB.prepare("DELETE FROM monitors WHERE id = ?").bind(id).run();
      affected += Number(res.meta?.changes ?? 0);
    }
  }
  return json({ ok: true, action, affected });
};

export const pauseMonitor: Handler = async (ctx) => {
  const monitor = await requireMonitorRole(ctx.env, ctx.userId!, ctx.params.id!, "editor");
  await ctx.env.DB.prepare("UPDATE monitors SET is_paused = 1, updated_at = ? WHERE id = ?").bind(nowMs(), monitor.id).run();
  return json(await withStats(ctx.env, { ...monitor, is_paused: 1 }));
};

export const resumeMonitor: Handler = async (ctx) => {
  const monitor = await requireMonitorRole(ctx.env, ctx.userId!, ctx.params.id!, "editor");
  const now = nowMs();
  await ctx.env.DB.prepare("UPDATE monitors SET is_paused = 0, next_check_at = ?, updated_at = ? WHERE id = ?")
    .bind(now, now, monitor.id)
    .run();
  return json(await withStats(ctx.env, { ...monitor, is_paused: 0, next_check_at: now }));
};

export const checkNow: Handler = async (ctx) => {
  const monitor = await requireMonitorRole(ctx.env, ctx.userId!, ctx.params.id!, "editor");
  if (monitor.type === "heartbeat") {
    throw new HttpError(400, "Monitor heartbeat não é verificado por polling; envie um ping para o endpoint heartbeat", "validation");
  }
  const result = await runCheck(monitor);
  const now = nowMs();
  await processResult(ctx.env, monitor, result, now);
  const updated = await getOwnedMonitor(ctx.env, ctx.userId!, monitor.id);
  return json({
    ok: result.ok,
    response_time_ms: result.responseTimeMs,
    status_code: result.statusCode,
    error: result.error,
    checked_at: iso(now),
    monitor: await withStats(ctx.env, updated),
  });
};

export const listChecks: Handler = async (ctx) => {
  const monitor = await getOwnedMonitor(ctx.env, ctx.userId!, ctx.params.id!);
  const url = new URL(ctx.request.url);
  const limit = queryInt(url, "limit", 100, 1, 500);
  const offset = queryInt(url, "offset", 0, 0, 100000);
  const res = await ctx.env.DB.prepare(
    "SELECT * FROM checks WHERE monitor_id = ? ORDER BY checked_at DESC LIMIT ? OFFSET ?",
  )
    .bind(monitor.id, limit, offset)
    .all<CheckRow>();
  return json(
    res.results.map((c) => ({
      id: c.id,
      monitor_id: c.monitor_id,
      status: c.status === 1,
      response_time: c.response_time_ms ?? 0,
      response_time_ms: c.response_time_ms,
      status_code: c.status_code,
      error: c.error,
      checked_at: iso(c.checked_at),
    })),
  );
};

export const stats: Handler = async (ctx) => {
  const monitor = await getOwnedMonitor(ctx.env, ctx.userId!, ctx.params.id!);
  const url = new URL(ctx.request.url);
  const days = queryInt(url, "days", 30, 1, 365);
  const since = nowMs() - days * DAY_MS;
  const row = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS total, COALESCE(SUM(status),0) AS success,
            AVG(response_time_ms) AS avg_ms, MIN(response_time_ms) AS min_ms, MAX(response_time_ms) AS max_ms
       FROM checks WHERE monitor_id = ? AND checked_at >= ?`,
  )
    .bind(monitor.id, since)
    .first<any>();
  const inc = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN ended_at IS NOT NULL THEN (ended_at - started_at) ELSE (? - started_at) END), 0) AS downtime_ms
       FROM incidents WHERE monitor_id = ? AND started_at >= ?`,
  )
    .bind(nowMs(), monitor.id, since)
    .first<any>();

  const dailyRes = await ctx.env.DB.prepare(
    `SELECT CAST(checked_at / ${DAY_MS} AS INTEGER) AS day,
            COUNT(*) AS total, COALESCE(SUM(status),0) AS success
       FROM checks WHERE monitor_id = ? AND checked_at >= ?
       GROUP BY day ORDER BY day ASC`,
  )
    .bind(monitor.id, since)
    .all<{ day: number; total: number; success: number }>();

  const total = Number(row?.total ?? 0);
  const success = Number(row?.success ?? 0);
  return json({
    monitor_id: monitor.id,
    days,
    total_checks: total,
    success_checks: success,
    uptime_percent: total > 0 ? Math.round((success / total) * 10000) / 100 : 0,
    avg_response_time_ms: row?.avg_ms ? Math.round(row.avg_ms) : 0,
    avg_response_time: row?.avg_ms ? Math.round(row.avg_ms) : 0,
    min_response_time_ms: row?.min_ms ?? null,
    max_response_time_ms: row?.max_ms ?? null,
    total_incidents: Number(inc?.total ?? 0),
    downtime_seconds: Math.round(Number(inc?.downtime_ms ?? 0) / 1000),
    daily_30d: dailyRes.results.map((d) => ({
      date: new Date(d.day * DAY_MS).toISOString().slice(0, 10),
      total: Number(d.total),
      uptime_percent: Number(d.total) > 0 ? Math.round((Number(d.success) / Number(d.total)) * 10000) / 100 : 0,
    })),
  });
};

export const timeline: Handler = async (ctx) => {
  const monitor = await getOwnedMonitor(ctx.env, ctx.userId!, ctx.params.id!);
  const url = new URL(ctx.request.url);
  const hours = queryInt(url, "hours", 24, 1, 24 * 30);
  const now = nowMs();
  const bucketMs = 5 * 60 * 1000;
  const bucketsCount = Math.min(288, Math.max(1, Math.round((hours * 60 * 60 * 1000) / bucketMs)));
  const start = now - bucketsCount * bucketMs;
  const res = await ctx.env.DB.prepare(
    "SELECT status, checked_at, response_time_ms FROM checks WHERE monitor_id = ? AND checked_at >= ? ORDER BY checked_at ASC",
  )
    .bind(monitor.id, start)
    .all<{ status: number; checked_at: number; response_time_ms: number | null }>();

  const buckets: Array<{ start: string; status: "up" | "down" | "none"; checks: number }> = [];
  for (let i = 0; i < bucketsCount; i++) {
    const bStart = start + i * bucketMs;
    const bEnd = bStart + bucketMs;
    let count = 0;
    let down = 0;
    for (const c of res.results) {
      if (c.checked_at >= bStart && c.checked_at < bEnd) {
        count++;
        if (c.status !== 1) down++;
      }
    }
    buckets.push({ start: iso(bStart)!, status: count === 0 ? "none" : down > 0 ? "down" : "up", checks: count });
  }
  return json({ monitor_id: monitor.id, bucket_minutes: 5, buckets });
};

export const listIncidents: Handler = async (ctx) => {
  const monitor = await getOwnedMonitor(ctx.env, ctx.userId!, ctx.params.id!);
  const url = new URL(ctx.request.url);
  const limit = queryInt(url, "limit", 50, 1, 500);
  const offset = queryInt(url, "offset", 0, 0, 100000);
  const resolved = url.searchParams.get("resolved");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");

  let sql = "SELECT * FROM incidents WHERE monitor_id = ?";
  const binds: unknown[] = [monitor.id];
  if (resolved === "true" || resolved === "false") {
    sql += " AND resolved = ?";
    binds.push(resolved === "true" ? 1 : 0);
  }
  if (from) {
    const ms = Date.parse(from);
    if (!Number.isFinite(ms)) throw new HttpError(400, "Parâmetro 'from' inválido", "validation");
    sql += " AND started_at >= ?";
    binds.push(ms);
  }
  if (to) {
    const ms = Date.parse(to);
    if (!Number.isFinite(ms)) throw new HttpError(400, "Parâmetro 'to' inválido", "validation");
    sql += " AND started_at <= ?";
    binds.push(ms);
  }
  sql += " ORDER BY started_at DESC LIMIT ? OFFSET ?";
  binds.push(limit, offset);
  const res = await ctx.env.DB.prepare(sql).bind(...binds).all<any>();
  return json(res.results.map((r) => incidentOut(r)));
};

export const incidentsSummary: Handler = async (ctx) => {
  const monitor = await getOwnedMonitor(ctx.env, ctx.userId!, ctx.params.id!);
  const url = new URL(ctx.request.url);
  const days = queryInt(url, "days", 30, 1, 365);
  const since = nowMs() - days * DAY_MS;
  const rows = await ctx.env.DB.prepare(
    "SELECT started_at, ended_at, resolved FROM incidents WHERE monitor_id = ? AND started_at >= ?",
  )
    .bind(monitor.id, since)
    .all<{ started_at: number; ended_at: number | null; resolved: number }>();
  let downtime = 0;
  let open = 0;
  for (const r of rows.results) {
    if (r.resolved !== 1) open++;
    downtime += Math.max(0, ((r.ended_at ?? nowMs()) - r.started_at) / 1000);
  }
  return json({
    monitor_id: monitor.id,
    days,
    total_incidents: rows.results.length,
    open_incidents: open,
    resolved_incidents: rows.results.length - open,
    downtime_seconds: Math.round(downtime),
  });
};

/** Log de entregas de alerta do monitor (sem payload/segredos: só canal, evento, status, tentativas e último erro). */
export const listAlertDeliveries: Handler = async (ctx) => {
  const monitor = await getOwnedMonitor(ctx.env, ctx.userId!, ctx.params.id!);
  const url = new URL(ctx.request.url);
  const limit = queryInt(url, "limit", 50, 1, 200);
  const res = await ctx.env.DB.prepare(
    `SELECT id, channel, event, status, attempt_count, next_attempt_at, last_error, sent_at, created_at, updated_at
       FROM alert_deliveries WHERE monitor_id = ? ORDER BY created_at DESC LIMIT ?`,
  )
    .bind(monitor.id, limit)
    .all<any>();
  return json(
    res.results.map((r: any) => ({
      id: r.id,
      channel: r.channel,
      event: r.event,
      status: r.status,
      attempt_count: Number(r.attempt_count ?? 0),
      next_attempt_at: iso(r.next_attempt_at),
      last_error: r.last_error ?? null,
      sent_at: iso(r.sent_at),
      created_at: iso(r.created_at),
      updated_at: iso(r.updated_at),
    })),
  );
};

export const heartbeatInfo: Handler = async (ctx) => {
  const monitor = await getOwnedMonitor(ctx.env, ctx.userId!, ctx.params.id!);
  const origin = new URL(ctx.request.url).origin;
  return json({
    monitor_id: monitor.id,
    type: monitor.type,
    ping_url: `${origin}/heartbeat/${monitor.heartbeat_token}`,
    heartbeat_token: monitor.heartbeat_token,
    period_seconds: monitor.heartbeat_period_seconds,
    grace_seconds: monitor.heartbeat_grace_seconds,
    last_heartbeat_at: iso(monitor.last_heartbeat_at),
  });
};

/** Rotaciona o token de heartbeat (a URL antiga pára de funcionar na hora). */
export const rotateHeartbeatToken: Handler = async (ctx) => {
  const monitor = await requireMonitorRole(ctx.env, ctx.userId!, ctx.params.id!, "owner");
  if (monitor.type !== "heartbeat") {
    throw new HttpError(400, "Rotação de token só vale para monitores heartbeat", "validation");
  }
  const token = crypto.randomUUID();
  await ctx.env.DB.prepare("UPDATE monitors SET heartbeat_token = ?, updated_at = ? WHERE id = ?")
    .bind(token, nowMs(), monitor.id)
    .run();
  const origin = new URL(ctx.request.url).origin;
  return json({
    monitor_id: monitor.id,
    heartbeat_token: token,
    ping_url: `${origin}/heartbeat/${token}`,
    warning: "Guarde a nova URL: a anterior foi invalidada.",
  });
};
