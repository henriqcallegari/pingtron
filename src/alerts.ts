import type { Env } from "./env";
import type { MonitorRow } from "./db";

export type AlertEvent = "down" | "recovered";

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
  return `✅ ${monitor.name} voltou ao ar!\nTipo: ${monitor.type}\nDestino: ${target}\nHora: ${fmtDate(atMs)}${downtimeSeconds ? `\nDowntime: ${fmtDuration(downtimeSeconds)}` : ""}`;
}

async function postJson(url: string, payload: unknown, headers: Record<string, string> = {}): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(payload),
    });
    if (!res.ok) console.error(`alert webhook HTTP ${res.status} for ${new URL(url).hostname}`);
    return res.ok;
  } catch (err) {
    console.error("alert webhook failed", err);
    return false;
  }
}

function parseHeaders(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw || "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") out[k] = v;
      }
      return out;
    }
  } catch {
    /* ignore */
  }
  return {};
}

async function sendEmail(env: Env, monitor: MonitorRow, message: string): Promise<void> {
  if (!env.EMAIL || !monitor.alert_email) return;
  const recipients = monitor.alert_email.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  if (recipients.length === 0) return;
  try {
    const mod = (await import(/* @vite-ignore */ "cloudflare:email")) as unknown as {
      EmailMessage: new (from: string, to: string, raw: string) => unknown;
    };
    const from = "alerts@pingtron.dev";
    for (const to of recipients) {
      const raw = [
        `From: Pingtron <${from}>`,
        `To: ${to}`,
        `Subject: [Pingtron] ${monitor.name} ${message.startsWith("✅") ? "voltou ao ar" : "está fora do ar"}`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=UTF-8",
        "",
        message,
      ].join("\r\n");
      await env.EMAIL.send(new mod.EmailMessage(from, to, raw));
    }
  } catch (err) {
    // Email is best-effort: binding/domain may not be configured yet.
    console.error("email alert skipped/failed (configure send_email binding)", err);
  }
}

/** Sends an alert through every channel configured on the monitor. Never throws. */
export async function notify(env: Env, monitor: MonitorRow, event: AlertEvent, atMs: number, downtimeSeconds?: number): Promise<void> {
  if (monitor.alert_enabled !== 1) return;
  const message = buildMessage(monitor, event, atMs, downtimeSeconds);
  const jobs: Promise<unknown>[] = [];

  if (monitor.slack_webhook_url) jobs.push(postJson(monitor.slack_webhook_url, { text: message }));
  if (monitor.discord_webhook_url) jobs.push(postJson(monitor.discord_webhook_url, { content: message }));

  if (monitor.telegram_chat_id && env.TELEGRAM_BOT_TOKEN) {
    jobs.push(
      postJson(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        chat_id: monitor.telegram_chat_id,
        text: message,
      }),
    );
  }

  if (monitor.webhook_url) {
    jobs.push(
      postJson(
        monitor.webhook_url,
        {
          event: event === "down" ? "monitor.down" : "monitor.recovered",
          monitor: { id: monitor.id, name: monitor.name, type: monitor.type, target: monitor.target, url: monitor.target },
          at: new Date(atMs).toISOString(),
          downtime_seconds: downtimeSeconds ?? null,
          error: monitor.last_error,
        },
        parseHeaders(monitor.webhook_headers_json),
      ),
    );
  }

  if (monitor.alert_email) jobs.push(sendEmail(env, monitor, message));

  await Promise.allSettled(jobs);
}
