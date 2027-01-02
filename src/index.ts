import { HttpError, type Env } from "./env";
import { authenticate } from "./auth";
import { applyCors, errorResponse, json, preflight, readJson, type Ctx, type Handler } from "./http";
import { recordHeartbeat, runCleanup, runDueChecks } from "./cron";
import type { MonitorRow } from "./db";
import * as authRoutes from "./routes/auth";
import * as monitorRoutes from "./routes/monitors";
import * as projectRoutes from "./routes/projects";
import * as publicRoutes from "./routes/public";
import * as maintenanceRoutes from "./routes/maintenance";
import * as reportRoutes from "./routes/reports";
import * as memberRoutes from "./routes/members";
import * as oauthRoutes from "./routes/oauth";

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
  auth: boolean;
}

const routes: Route[] = [];

function on(method: string, path: string, handler: Handler, auth = false): void {
  const keys: string[] = [];
  const pattern = new RegExp(
    "^" +
      path.replace(/:[a-zA-Z_]+/g, (m) => {
        keys.push(m.slice(1));
        return "([^/]+)";
      }) +
      "$",
  );
  routes.push({ method, pattern, keys, handler, auth });
}

// health
on("GET", "/api/v1/health", async () => json({ status: "ok", service: "pingtron", version: "0.1.0", timestamp: new Date().toISOString() }));

// auth
on("POST", "/api/v1/auth/register", authRoutes.register);
on("POST", "/api/v1/auth/login", authRoutes.login);
on("POST", "/api/v1/auth/refresh", authRoutes.refresh);
on("POST", "/api/v1/auth/logout", authRoutes.logout);
on("POST", "/api/v1/auth/password-reset/request", authRoutes.requestPasswordReset);
on("POST", "/api/v1/auth/password-reset/confirm", authRoutes.resetPassword);
on("POST", "/api/v1/auth/verify-email", authRoutes.verifyEmail);
on("POST", "/api/v1/auth/login/totp", authRoutes.loginTotp);
on("GET", "/api/v1/auth/oauth/:provider/start", oauthRoutes.oauthStart);
on("GET", "/api/v1/auth/oauth/:provider/callback", oauthRoutes.oauthCallback);
on("GET", "/api/v1/me/oauth", oauthRoutes.listOAuthAccounts, true);
on("DELETE", "/api/v1/me/oauth/:provider", oauthRoutes.unlinkOAuth, true);
on("POST", "/api/v1/me/set-password", oauthRoutes.setPassword, true);
on("POST", "/api/v1/me/change-email", authRoutes.requestEmailChange, true);
on("POST", "/api/v1/auth/email-change/confirm", authRoutes.confirmEmailChange);
on("GET", "/api/v1/me/export", authRoutes.exportMyData, true);
on("POST", "/api/v1/me/2fa/setup", authRoutes.setupTotp, true);
on("POST", "/api/v1/me/2fa/enable", authRoutes.enableTotp, true);
on("POST", "/api/v1/me/2fa/disable", authRoutes.disableTotp, true);
on("POST", "/api/v1/me/resend-verification", authRoutes.resendVerification, true);
on("POST", "/api/v1/me/change-password", authRoutes.changePassword, true);
on("DELETE", "/api/v1/me", authRoutes.deleteAccount, true);
on("GET", "/api/v1/me", authRoutes.me, true);
on("POST", "/api/v1/me/api-key/rotate", authRoutes.rotateApiKey, true);
on("GET", "/api/v1/me/usage", authRoutes.usage, true);

// projects
on("GET", "/api/v1/projects", projectRoutes.listProjects, true);
on("POST", "/api/v1/projects", projectRoutes.createProject, true);
on("PUT", "/api/v1/projects/:id", projectRoutes.updateProject, true);
on("DELETE", "/api/v1/projects/:id", projectRoutes.deleteProject, true);
on("PUT", "/api/v1/projects/:id/status-page", projectRoutes.updateStatusPage, true);
on("POST", "/api/v1/projects/:id/status-page/rotate-token", projectRoutes.rotatePublicToken, true);
on("GET", "/api/v1/projects/:id/members", memberRoutes.listMembers, true);
on("POST", "/api/v1/projects/:id/members", memberRoutes.inviteMember, true);
on("DELETE", "/api/v1/projects/:id/members/:userId", memberRoutes.removeMember, true);

// monitors (order matters: literal segments before :id where ambiguous)
on("GET", "/api/v1/monitors", monitorRoutes.listMonitors, true);
on("POST", "/api/v1/monitors", monitorRoutes.createMonitor, true);
on("GET", "/api/v1/monitors/:id", monitorRoutes.getMonitor, true);
on("PUT", "/api/v1/monitors/:id", monitorRoutes.updateMonitor, true);
on("DELETE", "/api/v1/monitors/:id", monitorRoutes.deleteMonitor, true);
on("POST", "/api/v1/monitors/bulk", monitorRoutes.bulkMonitors, true);
on("POST", "/api/v1/monitors/:id/clone", monitorRoutes.cloneMonitor, true);
on("POST", "/api/v1/monitors/:id/pause", monitorRoutes.pauseMonitor, true);
on("POST", "/api/v1/monitors/:id/resume", monitorRoutes.resumeMonitor, true);
on("POST", "/api/v1/monitors/:id/check-now", monitorRoutes.checkNow, true);
on("GET", "/api/v1/monitors/:id/checks", monitorRoutes.listChecks, true);
on("GET", "/api/v1/monitors/:id/stats", monitorRoutes.stats, true);
on("GET", "/api/v1/monitors/:id/timeline", monitorRoutes.timeline, true);
on("GET", "/api/v1/monitors/:id/incidents", monitorRoutes.listIncidents, true);
on("GET", "/api/v1/monitors/:id/incidents/summary", monitorRoutes.incidentsSummary, true);
on("GET", "/api/v1/monitors/:id/heartbeat-info", monitorRoutes.heartbeatInfo, true);
on("POST", "/api/v1/monitors/:id/heartbeat/rotate-token", monitorRoutes.rotateHeartbeatToken, true);
on("GET", "/api/v1/monitors/:id/alert-deliveries", monitorRoutes.listAlertDeliveries, true);
on("GET", "/api/v1/monitors/:id/report.csv", reportRoutes.monitorReportCsv, true);
on("GET", "/api/v1/projects/:id/report.csv", reportRoutes.projectReportCsv, true);

// maintenance windows
on("GET", "/api/v1/maintenance", maintenanceRoutes.listMaintenance, true);
on("POST", "/api/v1/maintenance", maintenanceRoutes.createMaintenance, true);
on("DELETE", "/api/v1/maintenance/:id", maintenanceRoutes.deleteMaintenance, true);

// public status pages
on("GET", "/api/v1/public/projects/:token", publicRoutes.publicProjectStatus);
on("GET", "/api/v1/public/monitors/:token", publicRoutes.publicMonitorStatus);

// legacy-compatible alias (old Python API: GET /monitors/status/{token})
on("GET", "/api/v1/monitors/status/:token", publicRoutes.publicMonitorStatus);

async function handleHeartbeat(env: Env, request: Request, token: string, ctx: ExecutionContext): Promise<Response> {
  const monitor = await env.DB.prepare("SELECT * FROM monitors WHERE heartbeat_token = ?")
    .bind(token)
    .first<MonitorRow>();
  if (!monitor || monitor.type !== "heartbeat") throw new HttpError(404, "Heartbeat não encontrado", "not_found");
  if (monitor.is_paused !== 1) {
    const work = recordHeartbeat(env, monitor);
    ctx.waitUntil(work);
    // waitUntil is best-effort after disconnect; also await when cheap so tests/local see the effect.
    await work.catch(() => undefined);
  } else {
    await env.DB.prepare("UPDATE monitors SET last_heartbeat_at = ?, updated_at = ? WHERE id = ?")
      .bind(Date.now(), Date.now(), monitor.id)
      .run();
  }
  return json({ ok: true, monitor_id: monitor.id, received_at: new Date().toISOString() });
}

async function dispatch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const pre = preflight(request, env);
  if (pre) return pre;

  const url = new URL(request.url);
  const path = url.pathname;

  if (path.startsWith("/heartbeat/") && (request.method === "GET" || request.method === "POST")) {
    const token = decodeURIComponent(path.slice("/heartbeat/".length).split("/")[0] ?? "");
    if (!token) throw new HttpError(404, "Heartbeat não encontrado", "not_found");
    return handleHeartbeat(env, request, token, ctx);
  }

  if (!path.startsWith("/api/")) {
    // Static assets / SPA fallback.
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Pingtron API. Frontend não construído (rode `npm run build`).", { status: 200 });
  }

  for (const route of routes) {
    if (route.method !== request.method) continue;
    const match = route.pattern.exec(path);
    if (!match) continue;
    const params: Record<string, string> = {};
    route.keys.forEach((k, i) => {
      params[k] = decodeURIComponent(match[i + 1] ?? "");
    });
    // DELETE /me carries the current password in its JSON body.
    const body = request.method === "GET" ? {} : await readJson(request);
    const c: Ctx = { env, request, params, userId: null, body };
    if (route.auth) c.userId = await authenticate(c);
    return applyCors(request, env, await route.handler(c));
  }

  throw new HttpError(404, "Rota não encontrada", "not_found");
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return await dispatch(request, env, ctx);
    } catch (err) {
      return applyCors(request, env, errorResponse(err));
    }
  },

  async scheduled(controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    if (controller.cron === "30 3 * * *") {
      await runCleanup(env);
      return;
    }
    // Every-minute tick: due polling checks + heartbeat staleness.
    await runDueChecks(env);
  },
};
