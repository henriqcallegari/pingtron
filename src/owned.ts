import { HttpError } from "./env";
import type { MonitorRow, ProjectRow } from "./db";
import type { Env } from "./env";

export async function getOwnedMonitor(env: Env, userId: string, monitorId: string): Promise<MonitorRow> {
  const row = await env.DB.prepare("SELECT * FROM monitors WHERE id = ? AND user_id = ?")
    .bind(monitorId, userId)
    .first<MonitorRow>();
  if (!row) throw new HttpError(404, "Monitor não encontrado", "not_found");
  return row;
}

export async function getOwnedProject(env: Env, userId: string, projectId: string): Promise<ProjectRow> {
  const row = await env.DB.prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
    .bind(projectId, userId)
    .first<ProjectRow>();
  if (!row) throw new HttpError(404, "Projeto não encontrado", "not_found");
  return row;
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
