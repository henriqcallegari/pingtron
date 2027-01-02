import { HttpError, type Env } from "../env";
import { nowMs } from "../db";
import { queryInt, type Handler } from "../http";
import { sendTransactionalEmail } from "../mail";
import { getAccessibleMonitor, getAccessibleProject } from "../owned";

const DAY_MS = 24 * 60 * 60 * 1000;

interface MonitorLite {
  id: string;
  name: string;
  type: string;
  target: string;
}

interface ReportRow {
  monitor: MonitorLite;
  day: number;
  total: number;
  ok: number;
  incidents: number;
  downtimeMin: number;
}

function csvField(v: string | number): string {
  const s = String(v);
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function loadMonitors(env: Env, userId: string, filter: { monitorId?: string; projectId?: string }): Promise<MonitorLite[]> {
  // With an explicit monitor/project filter the caller has already been
  // authorized (owner/member), so don't re-filter by creator user_id —
  // shared-project monitors may have been created by an editor.
  const scoped = !!(filter.monitorId || filter.projectId);
  let sql = scoped
    ? "SELECT id, name, type, target FROM monitors WHERE 1 = 1"
    : "SELECT id, name, type, target FROM monitors WHERE user_id = ?";
  const binds: string[] = scoped ? [] : [userId];
  if (filter.monitorId) {
    sql += " AND id = ?";
    binds.push(filter.monitorId);
  }
  if (filter.projectId) {
    sql += " AND project_id = ?";
    binds.push(filter.projectId);
  }
  sql += " ORDER BY name ASC";
  const res = await env.DB.prepare(sql).bind(...binds).all<MonitorLite>();
  return res.results;
}

/** Daily SLA rows (checks, uptime %, incidents, downtime) for the given monitors. */
async function buildRows(env: Env, userId: string, monitors: MonitorLite[], days: number): Promise<ReportRow[]> {
  if (monitors.length === 0) return [];
  const since = nowMs() - days * DAY_MS;
  const ids = monitors.map((m) => m.id);
  const placeholders = ids.map(() => "?").join(", ");

  // Scoped by monitor_id only: shared-project monitors may belong (in
  // checks/incidents rows) to the member who created them, not the owner.
  const daily = await env.DB.prepare(
    `SELECT monitor_id, CAST(checked_at / ${DAY_MS} AS INTEGER) AS day,
            COUNT(*) AS total, COALESCE(SUM(status), 0) AS ok
       FROM checks WHERE checked_at >= ? AND monitor_id IN (${placeholders})
      GROUP BY monitor_id, day ORDER BY day ASC`,
  )
    .bind(since, ...ids)
    .all<{ monitor_id: string; day: number; total: number; ok: number }>();

  const inc = await env.DB.prepare(
    `SELECT monitor_id, CAST(started_at / ${DAY_MS} AS INTEGER) AS day,
            COUNT(*) AS n,
            COALESCE(SUM(CASE WHEN ended_at IS NOT NULL THEN ended_at - started_at ELSE (? - started_at) END), 0) AS downtime_ms
       FROM incidents WHERE started_at >= ? AND monitor_id IN (${placeholders})
      GROUP BY monitor_id, day`,
  )
    .bind(nowMs(), since, ...ids)
    .all<{ monitor_id: string; day: number; n: number; downtime_ms: number }>();

  const byMonitor = new Map(monitors.map((m) => [m.id, m]));
  const rows = new Map<string, ReportRow>();
  const key = (monitorId: string, day: number) => `${monitorId}|${day}`;
  for (const d of daily.results) {
    const monitor = byMonitor.get(d.monitor_id);
    if (!monitor) continue;
    rows.set(key(d.monitor_id, d.day), {
      monitor,
      day: d.day,
      total: Number(d.total),
      ok: Number(d.ok),
      incidents: 0,
      downtimeMin: 0,
    });
  }
  for (const i of inc.results) {
    const k = key(i.monitor_id, i.day);
    const row = rows.get(k);
    if (row) {
      row.incidents = Number(i.n);
      row.downtimeMin = Math.round(Number(i.downtime_ms) / 60000);
    }
  }
  return [...rows.values()].sort((a, b) => a.monitor.name.localeCompare(b.monitor.name) || a.day - b.day);
}

function toCsv(rows: ReportRow[]): string {
  const header = ["monitor", "tipo", "destino", "data", "checks", "checks_ok", "uptime_pct", "incidentes", "downtime_min"];
  const lines = rows.map((r) =>
    [
      r.monitor.name,
      r.monitor.type,
      r.monitor.target || "",
      new Date(r.day * DAY_MS).toISOString().slice(0, 10),
      r.total,
      r.ok,
      r.total > 0 ? ((r.ok / r.total) * 100).toFixed(2) : "0.00",
      r.incidents,
      r.downtimeMin,
    ]
      .map(csvField)
      .join(";"),
  );
  return "\uFEFF" + [header.join(";"), ...lines].join("\r\n") + "\r\n";
}

function csvResponse(csv: string, filename: string): Response {
  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=UTF-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}

export const monitorReportCsv: Handler = async (ctx) => {
  const days = queryInt(new URL(ctx.request.url), "days", 30, 1, 90);
  const { monitor } = await getAccessibleMonitor(ctx.env, ctx.userId!, ctx.params.id!);
  const monitors = await loadMonitors(ctx.env, ctx.userId!, { monitorId: monitor.id });
  const rows = await buildRows(ctx.env, monitor.user_id, monitors, days);
  return csvResponse(toCsv(rows), `pingtron-sla-${monitor.id.slice(0, 8)}-${days}d.csv`);
};

export const projectReportCsv: Handler = async (ctx) => {
  const days = queryInt(new URL(ctx.request.url), "days", 30, 1, 90);
  const { project } = await getAccessibleProject(ctx.env, ctx.userId!, ctx.params.id!);
  const monitors = await loadMonitors(ctx.env, ctx.userId!, { projectId: project.id });
  const rows = await buildRows(ctx.env, project.user_id, monitors, days);
  return csvResponse(toCsv(rows), `pingtron-sla-projeto-${days}d.csv`);
};

/** Weekly SLA summary by email (called from the daily cron on Mondays).
 *  Degrades to log-only when no send_email binding is configured. */
export async function sendWeeklyReports(env: Env): Promise<void> {
  const users = await env.DB.prepare(
    "SELECT DISTINCT u.id, u.email FROM users u JOIN monitors m ON m.user_id = u.id LIMIT 200",
  ).all<{ id: string; email: string }>();

  for (const user of users.results) {
    const monitors = await loadMonitors(env, user.id, {});
    const rows = await buildRows(env, user.id, monitors, 7);
    if (rows.length === 0) continue;

    const perMonitor = new Map<string, { total: number; ok: number; incidents: number; downtimeMin: number }>();
    for (const r of rows) {
      const agg = perMonitor.get(r.monitor.id) ?? { total: 0, ok: 0, incidents: 0, downtimeMin: 0 };
      agg.total += r.total;
      agg.ok += r.ok;
      agg.incidents += r.incidents;
      agg.downtimeMin += r.downtimeMin;
      perMonitor.set(r.monitor.id, agg);
    }

    const lines = monitors.map((m) => {
      const a = perMonitor.get(m.id);
      const pct = a && a.total > 0 ? ((a.ok / a.total) * 100).toFixed(2) : "100.00";
      return `- ${m.name}: uptime ${pct}% · ${a?.incidents ?? 0} incidentes · ${a?.downtimeMin ?? 0} min de indisponibilidade`;
    });

    const body = [
      "Relatório semanal de SLA — últimos 7 dias",
      "",
      ...lines,
      "",
      "Exporte o relatório completo (CSV, até 90 dias) no painel do Pingtron.",
    ].join("\n");
    await sendTransactionalEmail(env, user.email, "[Pingtron] Relatório semanal de SLA", body);
  }
}
