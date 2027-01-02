import { HttpError } from "../env";
import { getAccessibleMonitor, getAccessibleProject, requireMonitorRole, requireProjectRole } from "../owned";
import { iso, newId, nowMs, type MaintenanceRow } from "../db";
import { json, obj, optString, reqString, type Handler } from "../http";

function out(r: MaintenanceRow) {
  return {
    id: r.id,
    project_id: r.project_id,
    monitor_id: r.monitor_id,
    title: r.title,
    description: r.description,
    starts_at: iso(r.starts_at),
    ends_at: iso(r.ends_at),
    created_at: iso(r.created_at),
  };
}

export const listMaintenance: Handler = async (ctx) => {
  const res = await ctx.env.DB.prepare(
    `SELECT * FROM maintenance_windows
      WHERE user_id = ?
         OR project_id IN (SELECT project_id FROM project_members WHERE user_id = ?)
         OR project_id IN (SELECT id FROM projects WHERE user_id = ?)
      ORDER BY starts_at DESC`,
  )
    .bind(ctx.userId!, ctx.userId!, ctx.userId!)
    .all<MaintenanceRow>();
  return json(res.results.map(out));
};

export const createMaintenance: Handler = async (ctx) => {
  const body = obj(ctx.body);
  const title = reqString(body, "title", 160);
  const description = optString(body, "description", 500) ?? "";
  const startsRaw = reqString(body, "starts_at", 100);
  const endsRaw = reqString(body, "ends_at", 100);
  const startsAt = Date.parse(startsRaw);
  const endsAt = Date.parse(endsRaw);
  if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt) {
    throw new HttpError(400, "Janela inválida: ends_at deve ser depois de starts_at", "validation");
  }
  const projectId = typeof body.project_id === "string" ? body.project_id : null;
  const monitorId = typeof body.monitor_id === "string" ? body.monitor_id : null;
  if (projectId) await requireProjectRole(ctx.env, ctx.userId!, projectId, "editor");
  if (monitorId) await requireMonitorRole(ctx.env, ctx.userId!, monitorId, "editor");
  if (!projectId && !monitorId) throw new HttpError(400, "Informe project_id ou monitor_id", "validation");

  const row: MaintenanceRow = {
    id: newId(),
    user_id: ctx.userId!,
    project_id: projectId,
    monitor_id: monitorId,
    title,
    description,
    starts_at: startsAt,
    ends_at: endsAt,
    created_at: nowMs(),
  };
  await ctx.env.DB.prepare(
    "INSERT INTO maintenance_windows (id, user_id, project_id, monitor_id, title, description, starts_at, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(row.id, row.user_id, row.project_id, row.monitor_id, row.title, row.description, row.starts_at, row.ends_at, row.created_at)
    .run();
  return json(out(row), 201);
};

export const deleteMaintenance: Handler = async (ctx) => {
  const row = await ctx.env.DB.prepare("SELECT * FROM maintenance_windows WHERE id = ?")
    .bind(ctx.params.id!)
    .first<MaintenanceRow>();
  if (!row) throw new HttpError(404, "Janela não encontrada", "not_found");
  // Allowed: creator, or editor+ on the target project/monitor.
  let allowed = row.user_id === ctx.userId;
  if (!allowed && row.project_id) {
    try { await requireProjectRole(ctx.env, ctx.userId!, row.project_id, "editor"); allowed = true; } catch { /* keep false */ }
  }
  if (!allowed && row.monitor_id) {
    try { await requireMonitorRole(ctx.env, ctx.userId!, row.monitor_id, "editor"); allowed = true; } catch { /* keep false */ }
  }
  if (!allowed) throw new HttpError(404, "Janela não encontrada", "not_found");
  await ctx.env.DB.prepare("DELETE FROM maintenance_windows WHERE id = ?").bind(row.id).run();
  return new Response(null, { status: 204 });
};
