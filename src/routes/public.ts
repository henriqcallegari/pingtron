import { HttpError } from "../env";
import { iso, type MonitorRow, type ProjectRow } from "../db";
import { json, type Ctx, type Handler } from "../http";

const DAY_MS = 24 * 60 * 60 * 1000;

async function monitorPublic(ctx: Ctx, m: MonitorRow) {
  const now = Date.now();
  const since30 = now - 30 * DAY_MS;
  const row = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS total, COALESCE(SUM(status),0) AS success, AVG(response_time_ms) AS avg_ms
       FROM checks WHERE monitor_id = ? AND checked_at >= ?`,
  )
    .bind(m.id, since30)
    .first<any>();
  const total = Number(row?.total ?? 0);
  const success = Number(row?.success ?? 0);

  // 24h timeline in 5-minute buckets (288 blocks), same idea as the legacy status page.
  const start24 = now - 24 * 60 * 60 * 1000;
  const logs = await ctx.env.DB.prepare(
    "SELECT status, checked_at FROM checks WHERE monitor_id = ? AND checked_at >= ? ORDER BY checked_at ASC",
  )
    .bind(m.id, start24)
    .all<{ status: number; checked_at: number }>();
  const timeline: Array<"up" | "down" | "none"> = [];
  const bucketMs = 5 * 60 * 1000;
  for (let i = 0; i < 288; i++) {
    const bStart = start24 + i * bucketMs;
    const bEnd = bStart + bucketMs;
    let count = 0;
    let down = 0;
    for (const l of logs.results) {
      if (l.checked_at >= bStart && l.checked_at < bEnd) {
        count++;
        if (l.status !== 1) down++;
      }
    }
    timeline.push(count === 0 ? "none" : down > 0 ? "down" : "up");
  }

  // Monthly SLA from incidents.
  const monthStart = new Date(now);
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const inc = await ctx.env.DB.prepare(
    "SELECT started_at, ended_at FROM incidents WHERE monitor_id = ? AND started_at >= ?",
  )
    .bind(m.id, monthStart.getTime())
    .all<{ started_at: number; ended_at: number | null }>();
  let downtimeMs = 0;
  for (const i of inc.results) downtimeMs += Math.max(0, (i.ended_at ?? now) - i.started_at);
  const totalMs = now - monthStart.getTime();
  const sla = totalMs > 0 ? Math.round(((totalMs - downtimeMs) / totalMs) * 100 * 10000) / 10000 : 100;

  const recentIncidents = await ctx.env.DB.prepare(
    "SELECT * FROM incidents WHERE monitor_id = ? ORDER BY started_at DESC LIMIT 5",
  )
    .bind(m.id)
    .all<any>();

  return {
    name: m.name,
    url: m.target,
    target: m.target,
    type: m.type,
    status: m.last_status === null ? null : m.last_status === 1,
    is_down: m.is_down === 1,
    uptime_30d: total > 0 ? Math.round((success / total) * 10000) / 100 : 0,
    uptime_percent: total > 0 ? Math.round((success / total) * 10000) / 100 : 0,
    avg_response_ms: row?.avg_ms ? Math.round(row.avg_ms) : 0,
    response: row?.avg_ms ? Math.round(row.avg_ms) : 0,
    last_checked_at: iso(m.last_checked_at),
    last_heartbeat_at: iso(m.last_heartbeat_at),
    timeline_24h: timeline,
    sla_30d: sla,
    sla: sla,
    recent_incidents: recentIncidents.results.map((i: any) => ({
      started_at: iso(i.started_at),
      ended_at: iso(i.ended_at),
      resolved: i.resolved === 1,
      duration_seconds: i.ended_at ? Math.round((i.ended_at - i.started_at) / 1000) : null,
    })),
  };
}

export const publicProjectStatus: Handler = async (ctx) => {
  const token = ctx.params.token!;
  const project = await ctx.env.DB.prepare("SELECT * FROM projects WHERE public_token = ?")
    .bind(token)
    .first<ProjectRow>();
  if (!project || project.is_public !== 1) throw new HttpError(404, "Página de status não encontrada", "not_found");

  const monitors = await ctx.env.DB.prepare("SELECT * FROM monitors WHERE project_id = ? ORDER BY created_at ASC")
    .bind(project.id)
    .all<MonitorRow>();

  const processed = [];
  let online = 0;
  let offline = 0;
  let lastUpdate: number | null = null;
  for (const m of monitors.results) {
    const pub = await monitorPublic(ctx, m);
    if (pub.status === true) online++;
    else if (pub.status === false) offline++;
    if (m.last_checked_at && (!lastUpdate || m.last_checked_at > lastUpdate)) lastUpdate = m.last_checked_at;
    processed.push(pub);
  }

  const overall =
    processed.length === 0 ? "no_data" : offline === 0 ? "all_operational" : "issues_detected";

  return json({
    project: { name: project.name, description: project.description, slug: project.slug },
    status_global: overall,
    overall,
    total_monitors: processed.length,
    monitors_online: online,
    monitors_offline: offline,
    last_update_at: iso(lastUpdate),
    generated_at: iso(Date.now()),
    monitors: processed,
  });
};

export const publicMonitorStatus: Handler = async (ctx) => {
  const token = ctx.params.token!;
  const monitor = await ctx.env.DB.prepare("SELECT * FROM monitors WHERE public_token = ?")
    .bind(token)
    .first<MonitorRow>();
  if (!monitor) throw new HttpError(404, "Monitor não encontrado", "not_found");
  const pub = await monitorPublic(ctx, monitor);
  return json({ name: pub.name, url: pub.url, status: pub.status, uptime_percent: pub.uptime_percent, last_response_time: pub.avg_response_ms });
};
