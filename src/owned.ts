import { HttpError } from "./env";
import type { MonitorRow, ProjectRow } from "./db";
import type { Env } from "./env";

export type AccessRole = "owner" | "editor" | "viewer";

const ROLE_RANK: Record<AccessRole, number> = { viewer: 1, editor: 2, owner: 3 };

/** Throws 403 when `role` is below the minimum required. */
export function requireRole(role: AccessRole, min: "editor" | "owner"): void {
  if (ROLE_RANK[role] < ROLE_RANK[min]) {
    throw new HttpError(403, `Permissão insuficiente (${role}); esta ação exige ${min === "owner" ? "dono do projeto" : "editor ou dono"}`, "forbidden");
  }
}

interface ProjectWithRole extends ProjectRow {
  access_role?: AccessRole;
}

interface MonitorWithRole extends MonitorRow {
  access_role?: AccessRole;
}

/**
 * Project the caller can access (own, or via project_members).
 * The returned row carries `access_role` (owner when caller owns it).
 */
export async function getAccessibleProject(env: Env, userId: string, projectId: string): Promise<{ project: ProjectWithRole; role: AccessRole }> {
  const row = await env.DB.prepare(
    `SELECT p.*, CASE WHEN p.user_id = ? THEN 'owner' ELSE pm.role END AS access_role
       FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
      WHERE p.id = ?`,
  )
    .bind(userId, userId, projectId)
    .first<ProjectWithRole>();
  if (!row || !row.access_role) throw new HttpError(404, "Projeto não encontrado", "not_found");
  return { project: row, role: row.access_role };
}

/** Monitor the caller can access (own, project-owned, or project member). */
export async function getAccessibleMonitor(env: Env, userId: string, monitorId: string): Promise<{ monitor: MonitorWithRole; role: AccessRole }> {
  const row = await env.DB.prepare(
    `SELECT m.*, CASE WHEN m.user_id = ? OR p.user_id = ? THEN 'owner' ELSE pm.role END AS access_role
       FROM monitors m
       LEFT JOIN projects p ON p.id = m.project_id
       LEFT JOIN project_members pm ON pm.project_id = m.project_id AND pm.user_id = ?
      WHERE m.id = ?`,
  )
    .bind(userId, userId, userId, monitorId)
    .first<MonitorWithRole>();
  if (!row || !row.access_role) throw new HttpError(404, "Monitor não encontrado", "not_found");
  return { monitor: row, role: row.access_role };
}

export async function requireProjectRole(env: Env, userId: string, projectId: string, min: "editor" | "owner"): Promise<ProjectWithRole> {
  const { project, role } = await getAccessibleProject(env, userId, projectId);
  requireRole(role, min);
  return project;
}

export async function requireMonitorRole(env: Env, userId: string, monitorId: string, min: "editor" | "owner"): Promise<MonitorWithRole> {
  const { monitor, role } = await getAccessibleMonitor(env, userId, monitorId);
  requireRole(role, min);
  return monitor;
}

/** Backward-compatible names: now access-aware (own OR shared project). */
export async function getOwnedMonitor(env: Env, userId: string, monitorId: string): Promise<MonitorRow> {
  return (await getAccessibleMonitor(env, userId, monitorId)).monitor;
}

export async function getOwnedProject(env: Env, userId: string, projectId: string): Promise<ProjectRow> {
  return (await getAccessibleProject(env, userId, projectId)).project;
}

export function slugify(name: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || "projeto";
}
