import { HttpError } from "../env";
import { getAccessibleProject, requireProjectRole } from "../owned";
import { iso, nowMs } from "../db";
import { json, obj, reqString, type Ctx, type Handler } from "../http";

type MemberRole = "viewer" | "editor";

interface MemberRow {
  user_id: string;
  email: string;
  role: MemberRole;
  invited_by: string;
  created_at: number;
}

async function listMembersOf(ctx: Ctx, projectId: string): Promise<MemberRow[]> {
  const res = await ctx.env.DB.prepare(
    `SELECT pm.user_id, u.email, pm.role, pm.invited_by, pm.created_at
       FROM project_members pm JOIN users u ON u.id = pm.user_id
      WHERE pm.project_id = ?
      ORDER BY pm.created_at ASC`,
  )
    .bind(projectId)
    .all<MemberRow>();
  return res.results;
}

function memberOut(r: MemberRow) {
  return { user_id: r.user_id, email: r.email, role: r.role, invited_by: r.invited_by, created_at: iso(r.created_at) };
}

export const listMembers: Handler = async (ctx) => {
  const { project } = await getAccessibleProject(ctx.env, ctx.userId!, ctx.params.id!);
  return json((await listMembersOf(ctx, project.id)).map(memberOut));
};

/** Owner-only: invite an existing Pingtron account (by email) as viewer/editor. */
export const inviteMember: Handler = async (ctx) => {
  const project = await requireProjectRole(ctx.env, ctx.userId!, ctx.params.id!, "owner");
  const body = obj(ctx.body);
  const email = reqString(body, "email", 254).toLowerCase();
  const roleRaw = String(body.role ?? "viewer");
  if (roleRaw !== "viewer" && roleRaw !== "editor") {
    throw new HttpError(400, "Papel inválido. Use: viewer, editor", "validation");
  }
  const role = roleRaw as MemberRole;
  const user = await ctx.env.DB.prepare("SELECT id, email FROM users WHERE email = ?").bind(email).first<{ id: string; email: string }>();
  if (!user) throw new HttpError(404, "Nenhuma conta Pingtron com este email. Convide após a pessoa criar a conta grátis.", "not_found");
  if (user.id === project.user_id) throw new HttpError(400, "Você já é o dono deste projeto", "validation");

  await ctx.env.DB.prepare(
    `INSERT INTO project_members (project_id, user_id, role, invited_by, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role`,
  )
    .bind(project.id, user.id, role, ctx.userId!, nowMs())
    .run();
  return json({ user_id: user.id, email: user.email, role, project_id: project.id }, 201);
};

/** Owner-only: remove a member (the owner cannot be removed). */
export const removeMember: Handler = async (ctx) => {
  const project = await requireProjectRole(ctx.env, ctx.userId!, ctx.params.id!, "owner");
  const targetId = ctx.params.userId!;
  if (targetId === project.user_id) throw new HttpError(400, "O dono do projeto não pode ser removido", "validation");
  const res = await ctx.env.DB.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?")
    .bind(project.id, targetId)
    .run();
  if (Number(res.meta?.changes ?? 0) === 0) throw new HttpError(404, "Membro não encontrado", "not_found");
  return new Response(null, { status: 204 });
};
