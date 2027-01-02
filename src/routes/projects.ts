import { HttpError } from "../env";
import { getOwnedProject, requireProjectRole, slugify } from "../owned";
import { newId, nowMs, projectOut, type ProjectRow } from "../db";
import { json, obj, optBool, optString, reqString, type Handler } from "../http";

async function uniqueSlug(env: CtxEnv, userId: string, name: string, exceptId?: string): Promise<string> {
  const base = slugify(name);
  for (let i = 0; i < 50; i++) {
    const slug = i === 0 ? base : `${base}-${i + 1}`;
    const row = await env.DB.prepare("SELECT id FROM projects WHERE user_id = ? AND slug = ?")
      .bind(userId, slug)
      .first<{ id: string }>();
    if (!row || row.id === exceptId) return slug;
  }
  return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}

type CtxEnv = { DB: D1Database };

export const listProjects: Handler = async (ctx) => {
  const res = await ctx.env.DB.prepare(
    `SELECT p.*, CASE WHEN p.user_id = ? THEN 'owner' ELSE pm.role END AS access_role
       FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
      WHERE p.user_id = ? OR pm.user_id IS NOT NULL
      ORDER BY p.created_at ASC`,
  )
    .bind(ctx.userId!, ctx.userId!, ctx.userId!)
    .all<ProjectRow>();
  const out = [];
  for (const p of res.results) {
    const count = await ctx.env.DB.prepare("SELECT COUNT(*) AS c FROM monitors WHERE project_id = ?")
      .bind(p.id)
      .first<{ c: number }>();
    out.push(projectOut(p, { monitors_count: Number(count?.c ?? 0) }));
  }
  return json(out);
};

export const createProject: Handler = async (ctx) => {
  const body = obj(ctx.body);
  const name = reqString(body, "name", 120);
  const description = optString(body, "description", 500) ?? "";
  const slug = await uniqueSlug(ctx.env, ctx.userId!, name);
  const row: ProjectRow = {
    id: newId(),
    user_id: ctx.userId!,
    name,
    description,
    slug,
    public_token: crypto.randomUUID(),
    is_public: 1,
    created_at: nowMs(),
  };
  await ctx.env.DB.prepare(
    "INSERT INTO projects (id, user_id, name, description, slug, public_token, is_public, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(row.id, row.user_id, row.name, row.description, row.slug, row.public_token, row.is_public, row.created_at)
    .run();
  return json(projectOut(row, { monitors_count: 0 }), 201);
};

export const updateProject: Handler = async (ctx) => {
  const project = await requireProjectRole(ctx.env, ctx.userId!, ctx.params.id!, "editor");
  const body = obj(ctx.body);
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 120) : project.name;
  // description presente (inclusive "") substitui; ausente mantém. null não é texto => mantém.
  const description =
    body.description === undefined || body.description === null
      ? project.description
      : typeof body.description === "string"
        ? body.description.slice(0, 500)
        : project.description;
  const slug =
    typeof body.name === "string" && body.name.trim() && name !== project.name
      ? await uniqueSlug(ctx.env, project.user_id, name, project.id)
      : project.slug;
  await ctx.env.DB.prepare("UPDATE projects SET name = ?, description = ?, slug = ? WHERE id = ?")
    .bind(name, description, slug, project.id)
    .run();
  return json(projectOut({ ...project, name, description, slug }));
};

export const deleteProject: Handler = async (ctx) => {
  const project = await requireProjectRole(ctx.env, ctx.userId!, ctx.params.id!, "owner");
  // D1 does not guarantee FK cascade enforcement in every context: delete explicitly (ids first).
  const monitors = await ctx.env.DB.prepare("SELECT id FROM monitors WHERE project_id = ?")
    .bind(project.id)
    .all<{ id: string }>();
  for (const m of monitors.results) {
    await ctx.env.DB.prepare("DELETE FROM checks WHERE monitor_id = ?").bind(m.id).run();
    await ctx.env.DB.prepare("DELETE FROM incidents WHERE monitor_id = ?").bind(m.id).run();
    await ctx.env.DB.prepare("DELETE FROM alert_deliveries WHERE monitor_id = ?").bind(m.id).run();
    await ctx.env.DB.prepare("DELETE FROM maintenance_windows WHERE monitor_id = ?").bind(m.id).run();
    await ctx.env.DB.prepare("DELETE FROM monitors WHERE id = ?").bind(m.id).run();
  }
  await ctx.env.DB.prepare("DELETE FROM project_members WHERE project_id = ?").bind(project.id).run();
  await ctx.env.DB.prepare("DELETE FROM maintenance_windows WHERE project_id = ?").bind(project.id).run();
  await ctx.env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(project.id).run();
  return new Response(null, { status: 204 });
};

export const updateStatusPage: Handler = async (ctx) => {
  const project = await requireProjectRole(ctx.env, ctx.userId!, ctx.params.id!, "owner");
  const body = obj(ctx.body);
  const isPublic = optBool(body, "is_public", project.is_public === 1);
  await ctx.env.DB.prepare("UPDATE projects SET is_public = ? WHERE id = ?")
    .bind(isPublic ? 1 : 0, project.id)
    .run();
  const url = new URL(ctx.request.url);
  return json({
    ...projectOut({ ...project, is_public: isPublic ? 1 : 0 }),
    public_url: `${url.origin}/status/${project.public_token}`,
  });
};

export const rotatePublicToken: Handler = async (ctx) => {
  const project = await requireProjectRole(ctx.env, ctx.userId!, ctx.params.id!, "owner");
  const token = crypto.randomUUID();
  await ctx.env.DB.prepare("UPDATE projects SET public_token = ? WHERE id = ?").bind(token, project.id).run();
  if (!token) throw new HttpError(500, "Falha ao rotacionar token");
  return json({ public_token: token });
};
