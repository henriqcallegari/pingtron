import type { Env } from "./env";
import type { MonitorRow } from "./db";
import { parseHeadersLenient } from "./headers";

export type AlertEvent = "down" | "recovered" | "slow" | "slow_recovered" | "reminder";
export type AlertChannel = "slack" | "discord" | "telegram" | "webhook" | "email" | "pagerduty";

/** Máx. tentativas por entrega (1 inicial + retries agendados no cron). */
export const MAX_ALERT_ATTEMPTS = 5;
/** Atraso entre tentativas (ms): 1min, 5min, 15min, 30min, 1h. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000];

/** Próximo retry após a tentativa `attemptsMade` (1-based) falhar; null = esgotou. */
export function nextRetryAt(attemptsMade: number, now: number): number | null {
  if (attemptsMade >= MAX_ALERT_ATTEMPTS) return null;
  const delay = RETRY_DELAYS_MS[Math.min(attemptsMade - 1, RETRY_DELAYS_MS.length - 1)] ?? 60_000;
  return now + delay;
}

function fmtDate(ms: number): string {
  return new Date(ms).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

function fmtDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function buildMessage(monitor: MonitorRow, event: AlertEvent, atMs: number, downtimeSeconds?: number): string {
  const target = monitor.target || "(heartbeat)";
  if (event === "down") {
    return `🚨 ${monitor.name} está FORA DO AR!\nTipo: ${monitor.type}\nDestino: ${target}\nHora: ${fmtDate(atMs)}${monitor.last_error ? `\nErro: ${monitor.last_error}` : ""}`;
  }
  if (event === "reminder") {
    return `🚨 ${monitor.name} continua FORA DO AR há ${downtimeSeconds ? fmtDuration(downtimeSeconds) : "?"}!\nTipo: ${monitor.type}\nDestino: ${target}\nHora: ${fmtDate(atMs)}${monitor.last_error ? `\nErro: ${monitor.last_error}` : ""}`;
  }
  if (event === "slow") {
    return `🐢 ${monitor.name} está LENTO!\nTipo: ${monitor.type}\nDestino: ${target}\nResposta: ${monitor.last_response_time_ms ?? "?"}ms (limite: ${monitor.response_threshold_ms ?? "?"}ms)\nHora: ${fmtDate(atMs)}`;
  }
  if (event === "slow_recovered") {
    return `✅ ${monitor.name} voltou ao tempo normal de resposta (${monitor.last_response_time_ms ?? "?"}ms).\nTipo: ${monitor.type}\nDestino: ${target}\nHora: ${fmtDate(atMs)}`;
  }
  return `✅ ${monitor.name} voltou ao ar!\nTipo: ${monitor.type}\nDestino: ${target}\nHora: ${fmtDate(atMs)}${downtimeSeconds ? `\nDowntime: ${fmtDuration(downtimeSeconds)}` : ""}`;
}

export interface DeliveryResult {
  ok: boolean;
  error: string | null;
}

export interface SendDeps {
  fetchFn?: typeof fetch;
  sendEmailFn?: (env: Env, monitor: MonitorRow, message: string) => Promise<DeliveryResult>;
}

async function postJson(
  url: string,
  payload: unknown,
  headers: Record<string, string> = {},
  fetchFn: typeof fetch = fetch,
): Promise<DeliveryResult> {
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      console.error(`alert webhook HTTP ${res.status} for ${new URL(url).hostname}`);
      return { ok: false, error: `HTTP ${res.status}` };
    }
    return { ok: true, error: null };
  } catch (err) {
    console.error("alert webhook failed", err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function parseHeaders(raw: string): Record<string, string> {
  return parseHeadersLenient(raw);
}

async function sendEmail(env: Env, monitor: MonitorRow, message: string): Promise<DeliveryResult> {
  if (!env.EMAIL || !monitor.alert_email) return { ok: false, error: "email não configurado (binding send_email ausente)" };
  const recipients = monitor.alert_email.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  if (recipients.length === 0) return { ok: false, error: "sem destinatários" };
  try {
    const mod = (await import(/* @vite-ignore */ "cloudflare:email")) as unknown as {
      EmailMessage: new (from: string, to: string, raw: string) => unknown;
    };
    const from = env.EMAIL_FROM || "alerts@pingtron.dev";
    for (const to of recipients) {
      const raw = [
        `From: Pingtron <${from}>`,
        `To: ${to}`,
        `Subject: [Pingtron] ${monitor.name} ${message.includes("está LENTO") ? "está lento" : message.startsWith("✅") ? "voltou ao normal" : "está fora do ar"}`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=UTF-8",
        "",
        message,
      ].join("\r\n");
      await env.EMAIL.send(new mod.EmailMessage(from, to, raw));
    }
    return { ok: true, error: null };
  } catch (err) {
    // Email is best-effort: binding/domain may not be configured yet.
    console.error("email alert skipped/failed (configure send_email binding)", err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Payload gravado na fila (sem segredos: URLs/credenciais vêm do monitor atual no retry). */
export interface QueuedDelivery {
  channel: AlertChannel;
  payload: Record<string, unknown>;
}

function channelPayloads(
  env: Env,
  monitor: MonitorRow,
  event: AlertEvent,
  message: string,
  atMs: number,
  downtimeSeconds?: number,
): QueuedDelivery[] {
  const out: QueuedDelivery[] = [];
  if (monitor.slack_webhook_url) out.push({ channel: "slack", payload: { text: message } });
  if (monitor.discord_webhook_url) out.push({ channel: "discord", payload: { content: message } });
  if (monitor.telegram_chat_id && env.TELEGRAM_BOT_TOKEN) {
    out.push({ channel: "telegram", payload: { chat_id: monitor.telegram_chat_id, text: message } });
  }
  if (monitor.webhook_url) {
    out.push({
      channel: "webhook",
      payload: {
        event:
          event === "down"
            ? "monitor.down"
            : event === "recovered"
              ? "monitor.recovered"
              : event === "slow"
                ? "monitor.slow"
                : event === "slow_recovered"
                  ? "monitor.slow_recovered"
                  : "monitor.down_reminder",
        monitor: { id: monitor.id, name: monitor.name, type: monitor.type, target: monitor.target, url: monitor.target },
        at: new Date(atMs).toISOString(),
        downtime_seconds: downtimeSeconds ?? null,
        response_time_ms: monitor.last_response_time_ms ?? null,
        error: monitor.last_error,
      },
    });
  }
  if (monitor.alert_email) out.push({ channel: "email", payload: { message } });
  if (monitor.pagerduty_routing_key) {
    // Routing key is re-read from the monitor at send time (never queued).
    out.push({
      channel: "pagerduty",
      payload: {
        event_action: event === "recovered" || event === "slow_recovered" ? "resolve" : "trigger",
        severity: event === "slow" ? "warning" : "critical",
        dedup_key: `pingtron-${monitor.id}`,
        summary: message.split("\n")[0] ?? message,
      },
    });
  }
  return out;
}

interface DeliveryRow {
  id: number;
  monitor_id: string;
  channel: AlertChannel;
  payload_json: string | null;
  attempt_count: number;
}

/** Envia UMA entrega (1 canal). Canal/destino são relidos do monitor atual
 *  (retry usa a configuração vigente); o payload da fila é só o fallback
 *  quando o monitor sumiu — nesse caso marca como falha terminal. */
export async function sendDelivery(
  env: Env,
  delivery: DeliveryRow,
  deps: SendDeps = {},
): Promise<DeliveryResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const monitor = await env.DB.prepare("SELECT * FROM monitors WHERE id = ?")
    .bind(delivery.monitor_id)
    .first<MonitorRow>();
  if (!monitor) return { ok: false, error: "monitor removido" };

  let payload: Record<string, unknown> = {};
  try {
    payload = delivery.payload_json ? (JSON.parse(delivery.payload_json) as Record<string, unknown>) : {};
  } catch {
    payload = {};
  }
  const message = typeof payload.message === "string" ? payload.message : String(payload.text ?? payload.content ?? "");

  switch (delivery.channel) {
    case "slack":
      if (!monitor.slack_webhook_url) return { ok: false, error: "Slack não configurado" };
      return postJson(monitor.slack_webhook_url, { text: message }, {}, fetchFn);
    case "discord":
      if (!monitor.discord_webhook_url) return { ok: false, error: "Discord não configurado" };
      return postJson(monitor.discord_webhook_url, { content: message }, {}, fetchFn);
    case "telegram":
      if (!monitor.telegram_chat_id || !env.TELEGRAM_BOT_TOKEN) {
        return { ok: false, error: "Telegram não configurado (chat_id/token)" };
      }
      return postJson(
        `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
        { chat_id: monitor.telegram_chat_id, text: message },
        {},
        fetchFn,
      );
    case "webhook":
      if (!monitor.webhook_url) return { ok: false, error: "Webhook não configurado" };
      return postJson(monitor.webhook_url, payload, parseHeaders(monitor.webhook_headers_json), fetchFn);
    case "email":
      return deps.sendEmailFn ? deps.sendEmailFn(env, monitor, message) : sendEmail(env, monitor, message);
    case "pagerduty": {
      if (!monitor.pagerduty_routing_key) return { ok: false, error: "PagerDuty não configurado (routing key ausente)" };
      return postJson(
        "https://events.pagerduty.com/v2/enqueue",
        {
          routing_key: monitor.pagerduty_routing_key,
          event_action: typeof payload.event_action === "string" ? payload.event_action : "trigger",
          dedup_key: typeof payload.dedup_key === "string" ? payload.dedup_key : `pingtron-${monitor.id}`,
          payload: {
            summary: typeof payload.summary === "string" ? payload.summary : message.split("\n")[0] ?? message,
            severity: typeof payload.severity === "string" ? payload.severity : "critical",
            source: "Pingtron",
            component: monitor.name,
            custom_details: {
              monitor_id: monitor.id,
              type: monitor.type,
              target: monitor.target,
              response_time_ms: monitor.last_response_time_ms,
            },
          },
        },
        {},
        fetchFn,
      );
    }
    default:
      return { ok: false, error: "canal desconhecido" };
  }
}

/** Grava a entrega, tenta enviar na hora e agenda retry em caso de falha.
 *  Retorna quantas entregas foram enfileiradas. Nunca lança.
 *  `attemptImmediate=false` (usado pelo cron): só enfileira — o envio drena
 *  em retryDueDeliveries ainda no mesmo tick, dentro do orçamento de
 *  subrequests da invocação (teto de 50 no plano free). */
export async function queueAndSend(
  env: Env,
  monitor: MonitorRow,
  event: AlertEvent,
  atMs: number,
  downtimeSeconds?: number,
  deps: SendDeps & { attemptImmediate?: boolean } = {},
): Promise<number> {
  if (monitor.alert_enabled !== 1) return 0;
  const message = buildMessage(monitor, event, atMs, downtimeSeconds);
  const queued = channelPayloads(env, monitor, event, message, atMs, downtimeSeconds);
  let enqueued = 0;
  for (const item of queued) {
    const payloadJson = JSON.stringify(item.payload);
    const ins = await env.DB.prepare(
      `INSERT INTO alert_deliveries
         (monitor_id, user_id, channel, event, status, attempt_count, next_attempt_at, payload_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)`,
    )
      .bind(monitor.id, monitor.user_id, item.channel, event, atMs, payloadJson, atMs, atMs)
      .run();
    const id = Number(ins.meta?.last_row_id ?? 0);
    enqueued++;
    if (!id || deps.attemptImmediate === false) continue;
    const result = await sendDelivery(env, { id, monitor_id: monitor.id, channel: item.channel, payload_json: payloadJson, attempt_count: 0 }, deps);
    const attempts = 1;
    if (result.ok) {
      await env.DB.prepare(
        "UPDATE alert_deliveries SET status = 'sent', attempt_count = ?, sent_at = ?, last_error = NULL, updated_at = ? WHERE id = ?",
      )
        .bind(attempts, atMs, atMs, id)
        .run();
    } else {
      const next = nextRetryAt(attempts, atMs);
      await env.DB.prepare(
        "UPDATE alert_deliveries SET status = ?, attempt_count = ?, next_attempt_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
      )
        .bind(next === null ? "failed" : "pending", attempts, next ?? atMs, result.error, atMs, id)
        .run();
    }
  }
  return enqueued;
}

/** Envia um alerta: enfileira (+ tenta na hora, salvo opt-out do cron). Nunca lança. */
export async function notify(
  env: Env,
  monitor: MonitorRow,
  event: AlertEvent,
  atMs: number,
  downtimeSeconds?: number,
  deps: SendDeps & { attemptImmediate?: boolean } = {},
): Promise<void> {
  await queueAndSend(env, monitor, event, atMs, downtimeSeconds, deps);
}

/** Orçamento de subrequests por invocação do cron (teto do free: 50).
 *  Checks consomem 1 fetch cada; a folga vira tentativas de entrega. */
export const CRON_SUBREQUEST_BUDGET = 45;
export function alertBudgetForTick(checked: number): number {
  return Math.max(0, CRON_SUBREQUEST_BUDGET - checked);
}

/** Retenta entregas pendentes vencidas (chamado pelo cron de 1 min).
 *  Limite por execução para respeitar subrequests; nunca lança. */
export async function retryDueDeliveries(env: Env, now: number, limit = 20, deps: SendDeps = {}): Promise<number> {
  const res = await env.DB.prepare(
    `SELECT id, monitor_id, channel, payload_json, attempt_count
       FROM alert_deliveries
      WHERE status = 'pending' AND next_attempt_at <= ?
      ORDER BY next_attempt_at ASC LIMIT ?`,
  )
    .bind(now, limit)
    .all<DeliveryRow>();
  let retried = 0;
  for (const row of res.results) {
    retried++;
    const result = await sendDelivery(env, row, deps);
    const attempts = row.attempt_count + 1;
    if (result.ok) {
      await env.DB.prepare(
        "UPDATE alert_deliveries SET status = 'sent', attempt_count = ?, sent_at = ?, last_error = NULL, updated_at = ? WHERE id = ?",
      )
        .bind(attempts, now, now, row.id)
        .run();
    } else {
      const next = nextRetryAt(attempts, now);
      await env.DB.prepare(
        "UPDATE alert_deliveries SET status = ?, attempt_count = ?, next_attempt_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
      )
        .bind(next === null ? "failed" : "pending", attempts, next ?? now, result.error, now, row.id)
        .run();
    }
  }
  return retried;
}
