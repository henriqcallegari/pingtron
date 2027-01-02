import { CHECK_CONCURRENCY, CHECKS_PER_RUN_CAP, type Env } from "./env";
import { nowMs, type MonitorRow } from "./db";
import { runCheck, type CheckResult } from "./checks";
import { alertBudgetForTick, notify, retryDueDeliveries } from "./alerts";
import { sendWeeklyReports } from "./routes/reports";

interface MonitorState extends MonitorRow {}

function nextAfter(monitor: MonitorRow, scheduledAt: number, now: number): number {
  const intervalMs = Math.max(60, monitor.interval_seconds) * 1000;
  const base = scheduledAt > 0 ? scheduledAt : now;
  const next = base + intervalMs;
  return next > now ? next : now + intervalMs;
}

/**
 * Records one check, drives the up/down state machine, opens/resolves
 * incidents and fires alerts on transitions (same semantics as the legacy
 * Python worker, plus a configurable failure threshold).
 */
export async function processResult(
  env: Env,
  monitor: MonitorState,
  result: CheckResult,
  now: number,
  opts: { recordCheck?: boolean } = {},
): Promise<void> {
  const db = env.DB;

  if (opts.recordCheck !== false) {
    await db
      .prepare(
        "INSERT INTO checks (monitor_id, user_id, status, response_time_ms, status_code, error, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(monitor.id, monitor.user_id, result.ok ? 1 : 0, result.responseTimeMs, result.statusCode, result.error, now)
      .run();
  }

  let isDown = monitor.is_down;
  let downSince = monitor.down_since;
  let failureCount = monitor.failure_count;
  let slowSince = monitor.slow_since ?? null;
  let lastReminderAt = monitor.last_reminder_at ?? null;
  let alertEvent: "down" | "recovered" | "slow" | "slow_recovered" | "reminder" | null = null;
  let downtimeSeconds: number | undefined;

  if (result.ok) {
    failureCount = 0;
    if (isDown === 1) {
      isDown = 0;
      if (downSince) downtimeSeconds = Math.max(0, Math.round((now - downSince) / 1000));
      downSince = null;
      lastReminderAt = null;
      const open = await db
        .prepare("SELECT id FROM incidents WHERE monitor_id = ? AND resolved = 0 ORDER BY started_at DESC LIMIT 1")
        .bind(monitor.id)
        .first<{ id: number }>();
      if (open) {
        await db.prepare("UPDATE incidents SET ended_at = ?, resolved = 1 WHERE id = ?").bind(now, open.id).run();
      }
      alertEvent = "recovered";
    }
  } else {
    failureCount += 1;
    const threshold = Math.max(1, monitor.failure_threshold);
    if (isDown !== 1 && failureCount >= threshold) {
      isDown = 1;
      downSince = now;
      lastReminderAt = now;
      await db
        .prepare("INSERT INTO incidents (monitor_id, user_id, started_at, resolved, error) VALUES (?, ?, ?, 0, ?)")
        .bind(monitor.id, monitor.user_id, now, result.error)
        .run();
      alertEvent = "down";
    } else if (isDown === 1 && downSince && monitor.reminder_minutes > 0) {
      // Persistent-down reminder: re-alert at the configured cadence.
      const cadenceMs = monitor.reminder_minutes * 60_000;
      if (now - downSince >= cadenceMs && (!lastReminderAt || now - lastReminderAt >= cadenceMs)) {
        alertEvent = "reminder";
        downtimeSeconds = Math.max(0, Math.round((now - downSince) / 1000));
        lastReminderAt = now;
      }
    }
  }

  // Slow-response edge detection (only on successful, timed checks while up).
  if (result.ok && isDown === 0 && result.responseTimeMs != null) {
    const limit = monitor.response_threshold_ms;
    if (limit != null && result.responseTimeMs > limit) {
      if (!slowSince) {
        slowSince = now;
        alertEvent = "slow"; // supersedes a same-check "recovered" notice
      }
    } else if (slowSince) {
      slowSince = null;
      if (!alertEvent) alertEvent = "slow_recovered";
    }
  } else if (isDown === 1) {
    slowSince = null;
  }

  await db
    .prepare(
      `UPDATE monitors SET failure_count = ?, is_down = ?, down_since = ?,
         slow_since = ?, last_reminder_at = ?,
         last_status = ?, last_response_time_ms = ?, last_status_code = ?, last_error = ?,
         last_checked_at = ?, updated_at = ? WHERE id = ?`,
    )
    .bind(
      failureCount,
      isDown,
      downSince,
      slowSince,
      lastReminderAt,
      result.ok ? 1 : 0,
      result.responseTimeMs,
      result.statusCode,
      result.ok ? null : result.error,
      now,
      now,
      monitor.id,
    )
    .run();

  if (alertEvent) {
    const updated: MonitorRow = {
      ...monitor,
      is_down: isDown,
      down_since: downSince,
      failure_count: failureCount,
      slow_since: slowSince,
      last_reminder_at: lastReminderAt,
      last_response_time_ms: result.responseTimeMs,
      last_error: result.ok ? null : result.error,
    };
    // Queue-only: immediate sending here would blow the per-invocation
    // subrequest budget in mass outages; retryDueDeliveries drains the
    // queue right after the batch, within budget (see alerts.ts).
    await notify(env, updated, alertEvent, now, downtimeSeconds, { attemptImmediate: false });
  }
}

async function activeMaintenanceMonitorIds(env: Env, now: number): Promise<Set<string>> {
  const rows = await env.DB.prepare(
    "SELECT monitor_id, project_id FROM maintenance_windows WHERE starts_at <= ? AND ends_at > ?",
  )
    .bind(now, now)
    .all<{ monitor_id: string | null; project_id: string | null }>();
  const blockedMonitors = new Set<string>();
  const blockedProjects = new Set<string>();
  for (const r of rows.results) {
    if (r.monitor_id) blockedMonitors.add(r.monitor_id);
    if (r.project_id) blockedProjects.add(r.project_id);
  }
  return new Set([...blockedMonitors, ...[...blockedProjects].map((p) => `project:${p}`)]);
}

async function runBatch(env: Env, monitors: MonitorRow[], now: number, maintenance: Set<string>): Promise<void> {
  for (let i = 0; i < monitors.length; i += CHECK_CONCURRENCY) {
    const chunk = monitors.slice(i, i + CHECK_CONCURRENCY);
    await Promise.allSettled(
      chunk.map(async (monitor) => {
        if (maintenance.has(monitor.id) || (monitor.project_id && maintenance.has(`project:${monitor.project_id}`))) {
          const next = nextAfter(monitor, now, now);
          await env.DB.prepare("UPDATE monitors SET next_check_at = ?, updated_at = ? WHERE id = ?")
            .bind(next, now, monitor.id)
            .run();
          return;
        }
        const result = await runCheck(monitor);
        await processResult(env, monitor, result, now);
        const next = nextAfter(monitor, monitor.next_check_at ?? now, now);
        await env.DB.prepare("UPDATE monitors SET next_check_at = ?, updated_at = ? WHERE id = ?")
          .bind(next, now, monitor.id)
          .run();
      }),
    );
  }
}

async function heartbeatSweep(env: Env, now: number): Promise<void> {
  const rows = await env.DB.prepare(
    "SELECT * FROM monitors WHERE type = 'heartbeat' AND is_paused = 0",
  ).all<MonitorRow>();
  for (const monitor of rows.results) {
    if (monitor.is_down === 1) continue;
    const reference = monitor.last_heartbeat_at ?? monitor.created_at;
    const deadline = reference + (monitor.heartbeat_period_seconds + monitor.heartbeat_grace_seconds) * 1000;
    if (now <= deadline) continue;
    const result: CheckResult = {
      ok: false,
      responseTimeMs: null,
      statusCode: null,
      error: monitor.last_heartbeat_at
        ? `Nenhum heartbeat há ${Math.round((now - monitor.last_heartbeat_at) / 1000)}s (limite ${monitor.heartbeat_period_seconds + monitor.heartbeat_grace_seconds}s)`
        : "Nenhum heartbeat recebido desde a criação",
    };
    await processResult(env, monitor, result, now);
  }
}

/** Every-minute cron: run due checks (polling types) + heartbeat staleness sweep. */
export async function runDueChecks(env: Env, onlyUserId?: string): Promise<{ checked: number }> {
  const now = nowMs();
  const maintenance = await activeMaintenanceMonitorIds(env, now);

  let due: MonitorRow[] = [];
  if (onlyUserId) {
    const res = await env.DB.prepare(
      "SELECT * FROM monitors WHERE user_id = ? AND is_paused = 0 AND type != 'heartbeat' AND (next_check_at IS NULL OR next_check_at <= ?) ORDER BY next_check_at ASC LIMIT ?",
    )
      .bind(onlyUserId, now, CHECKS_PER_RUN_CAP)
      .all<MonitorRow>();
    due = res.results;
  } else {
    const res = await env.DB.prepare(
      "SELECT * FROM monitors WHERE is_paused = 0 AND type != 'heartbeat' AND (next_check_at IS NULL OR next_check_at <= ?) ORDER BY next_check_at ASC LIMIT ?",
    )
      .bind(now, CHECKS_PER_RUN_CAP)
      .all<MonitorRow>();
    due = res.results;
  }

  if (due.length > 0) await runBatch(env, due, now, maintenance);
  // Isolate phases: a failure in one must not skip the others.
  try {
    await heartbeatSweep(env, now);
  } catch (err) {
    console.error("heartbeat sweep falhou", err);
  }
  try {
    await retryDueDeliveries(env, nowMs(), alertBudgetForTick(due.length));
  } catch (err) {
    console.error("retry de entregas falhou", err);
  }
  return { checked: due.length };
}

/** Handles an incoming heartbeat ping (push monitoring). */
export async function recordHeartbeat(env: Env, monitor: MonitorRow): Promise<void> {
  const now = nowMs();
  await env.DB.prepare("UPDATE monitors SET last_heartbeat_at = ?, updated_at = ? WHERE id = ?")
    .bind(now, now, monitor.id)
    .run();
  const result: CheckResult = { ok: true, responseTimeMs: null, statusCode: null, error: null };
  await processResult(env, { ...monitor, last_heartbeat_at: now }, result, now);
  await env.DB.prepare("UPDATE monitors SET last_heartbeat_at = ?, last_checked_at = ? WHERE id = ?")
    .bind(now, now, monitor.id)
    .run();
}

/** Daily cron: prune old checks and dead refresh tokens in bounded batches. */
export async function runCleanup(env: Env): Promise<void> {
  const retentionDays = Number(env.CHECK_RETENTION_DAYS ?? "90");
  const cutoff = nowMs() - (Number.isFinite(retentionDays) && retentionDays > 0 ? retentionDays : 90) * 24 * 60 * 60 * 1000;

  for (let i = 0; i < 20; i++) {
    const res = await env.DB.prepare(
      "DELETE FROM checks WHERE id IN (SELECT id FROM checks WHERE checked_at < ? ORDER BY checked_at ASC LIMIT 1000)",
    )
      .bind(cutoff)
      .run();
    if (!res.meta || res.meta.changes === 0) break;
  }

  await env.DB.prepare("DELETE FROM refresh_tokens WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)")
    .bind(nowMs(), nowMs() - 7 * 24 * 60 * 60 * 1000)
    .run();

  // Used/expired opaque tokens and stale rate-limit rows (security hygiene).
  await env.DB.prepare("DELETE FROM password_resets WHERE used_at IS NOT NULL OR expires_at < ?").bind(nowMs()).run();
  await env.DB.prepare("DELETE FROM email_verifications WHERE expires_at < ?").bind(nowMs()).run();
  await env.DB.prepare("DELETE FROM auth_rate_limits WHERE window_start < ?").bind(nowMs() - 60 * 60 * 1000).run();

  // Segunda-feira: relatório semanal de SLA por email (log-only sem binding).
  if (new Date().getUTCDay() === 1) {
    await sendWeeklyReports(env).catch((err) => console.error("relatório semanal falhou", err));
  }

  // Entregas de alerta antigas (enviadas ou esgotadas) saem da fila de log.
  for (let i = 0; i < 10; i++) {
    const res = await env.DB.prepare(
      "DELETE FROM alert_deliveries WHERE id IN (SELECT id FROM alert_deliveries WHERE status IN ('sent','failed') AND created_at < ? ORDER BY created_at ASC LIMIT 1000)",
    )
      .bind(cutoff)
      .run();
    if (!res.meta || res.meta.changes === 0) break;
  }
}
