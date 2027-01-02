export type MonitorType = "http" | "keyword" | "tcp" | "dns" | "heartbeat" | "domain_expiry" | "ssl_expiry";

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  api_key_hash: string | null;
  api_key_prefix: string | null;
  token_version: number;
  email_verified_at: number | null;
  totp_secret: string | null;
  totp_enabled_at: number | null;
  last_totp_counter: number | null;
  created_at: number;
}

export interface ProjectRow {
  id: string;
  user_id: string;
  name: string;
  description: string;
  slug: string;
  public_token: string;
  is_public: number;
  created_at: number;
}

export interface MonitorRow {
  id: string;
  user_id: string;
  project_id: string | null;
  name: string;
  type: MonitorType;
  target: string;
  interval_seconds: number;
  timeout_seconds: number;
  is_paused: number;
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
  heartbeat_token: string;
  expiry_threshold_days: number;
  failure_threshold: number;
  response_threshold_ms: number | null;
  slow_since: number | null;
  reminder_minutes: number;
  last_reminder_at: number | null;
  tags: string;
  failure_count: number;
  is_down: number;
  down_since: number | null;
  last_status: number | null;
  last_response_time_ms: number | null;
  last_status_code: number | null;
  last_error: string | null;
  last_checked_at: number | null;
  next_check_at: number | null;
  last_heartbeat_at: number | null;
  public_token: string;
  alert_enabled: number;
  alert_email: string | null;
  slack_webhook_url: string | null;
  discord_webhook_url: string | null;
  telegram_chat_id: string | null;
  webhook_url: string | null;
  pagerduty_routing_key: string | null;
  webhook_headers_json: string;
  created_at: number;
  updated_at: number;
}

export interface CheckRow {
  id: number;
  monitor_id: string;
  user_id: string;
  status: number;
  response_time_ms: number | null;
  status_code: number | null;
  error: string | null;
  checked_at: number;
}

export interface IncidentRow {
  id: number;
  monitor_id: string;
  user_id: string;
  started_at: number;
  ended_at: number | null;
  resolved: number;
  error: string | null;
}

export interface MaintenanceRow {
  id: string;
  user_id: string;
  project_id: string | null;
  monitor_id: string | null;
  title: string;
  description: string;
  starts_at: number;
  ends_at: number;
  created_at: number;
}

/** Public shape of a monitor. Webhook secrets are never exposed, only booleans. */
export function monitorOut(m: MonitorRow, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: m.id,
    project_id: m.project_id,
    name: m.name,
    type: m.type,
    target: m.target,
    url: m.target, // legacy alias (old Python API used `url`)
    interval_seconds: m.interval_seconds,
    interval: m.interval_seconds,
    timeout_seconds: m.timeout_seconds,
    is_paused: m.is_paused === 1,
    http_method: m.http_method,
    headers_json: m.headers_json,
    body_text: m.body_text,
    expected_status_min: m.expected_status_min,
    expected_status_max: m.expected_status_max,
    keyword: m.keyword,
    keyword_negated: m.keyword_negated === 1,
    keyword_case_sensitive: m.keyword_case_sensitive === 1,
    port: m.port,
    dns_record_type: m.dns_record_type,
    heartbeat_period_seconds: m.heartbeat_period_seconds,
    heartbeat_grace_seconds: m.heartbeat_grace_seconds,
    heartbeat_token: m.heartbeat_token,
    expiry_threshold_days: m.expiry_threshold_days ?? 30,
    failure_threshold: m.failure_threshold,
    failure_count: m.failure_count,
    response_threshold_ms: m.response_threshold_ms ?? null,
    is_slow: m.slow_since != null,
    slow_since: m.slow_since ? new Date(m.slow_since).toISOString() : null,
    reminder_minutes: m.reminder_minutes ?? 0,
    last_reminder_at: m.last_reminder_at ? new Date(m.last_reminder_at).toISOString() : null,
    tags: m.tags ?? "",
    tags_list: (m.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean),
    access_role: (m as MonitorRow & { access_role?: string }).access_role ?? "owner",
    is_down: m.is_down === 1,
    down_since: m.down_since ? new Date(m.down_since).toISOString() : null,
    status: m.last_status === null ? null : m.last_status === 1,
    last_status: m.last_status,
    response_time: m.last_response_time_ms ?? 0,
    last_response_time_ms: m.last_response_time_ms,
    last_status_code: m.last_status_code,
    last_error: m.last_error,
    last_checked_at: m.last_checked_at ? new Date(m.last_checked_at).toISOString() : null,
    next_check_at: m.next_check_at ? new Date(m.next_check_at).toISOString() : null,
    last_heartbeat_at: m.last_heartbeat_at ? new Date(m.last_heartbeat_at).toISOString() : null,
    public_token: m.public_token,
    alert_enabled: m.alert_enabled === 1,
    alert_email: m.alert_email,
    telegram_chat_id: m.telegram_chat_id,
    alerts_configured: {
      slack: !!m.slack_webhook_url,
      discord: !!m.discord_webhook_url,
      telegram: !!m.telegram_chat_id,
      webhook: !!m.webhook_url,
      pagerduty: !!m.pagerduty_routing_key,
      email: !!m.alert_email,
    },
    created_at: new Date(m.created_at).toISOString(),
    updated_at: new Date(m.updated_at).toISOString(),
    ...extra,
  };
}

export function projectOut(p: ProjectRow, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const role = (p as ProjectRow & { access_role?: string }).access_role ?? "owner";
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    slug: p.slug,
    public_token: p.public_token,
    is_public: p.is_public === 1,
    my_role: role,
    is_owner: role === "owner",
    user_id: p.user_id,
    created_at: new Date(p.created_at).toISOString(),
    ...extra,
  };
}

export function incidentOut(i: IncidentRow): Record<string, unknown> {
  return {
    id: i.id,
    monitor_id: i.monitor_id,
    started_at: new Date(i.started_at).toISOString(),
    ended_at: i.ended_at ? new Date(i.ended_at).toISOString() : null,
    resolved: i.resolved === 1,
    duration_seconds: i.ended_at ? Math.round((i.ended_at - i.started_at) / 1000) : null,
    error: i.error,
  };
}

export const iso = (ms: number | null | undefined): string | null =>
  ms === null || ms === undefined ? null : new Date(ms).toISOString();

export const nowMs = (): number => Date.now();
export const newId = (): string => crypto.randomUUID();
