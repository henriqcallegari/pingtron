import { describe, expect, it } from "vitest";
import { createApp, createMonitor, createProject, jsonInit, readJson, registerUser } from "./helpers/app";

async function setup() {
  const app = createApp();
  const u = await registerUser(app, "mon@exemplo.com");
  const proj = await createProject(app, u.auth, "Projeto Monitores");
  return { app, u, proj };
}

describe("monitors CRUD + ownership", () => {
  it("create/list/get/update/pause/resume/delete happy path", async () => {
    const { app, u, proj } = await setup();
    const m = await createMonitor(app, u.auth, {
      name: "Site principal", type: "http", target: "https://example.com/health", project_id: proj.id,
    });
    expect(m.id).toBeTruthy();
    expect(m.type).toBe("http");
    expect(m.status).toBeNull();

    const list = await app.fetch("/api/v1/monitors", { headers: u.auth });
    expect(list.status).toBe(200);
    const arr = await readJson<any[]>(list);
    expect(arr.map((x) => x.id)).toContain(m.id);

    const got = await app.fetch(`/api/v1/monitors/${m.id}`, { headers: u.auth });
    expect(got.status).toBe(200);
    expect((await readJson(got)).name).toBe("Site principal");

    const upd = await app.fetch(`/api/v1/monitors/${m.id}`, jsonInit("PUT", { name: "Site renomeado" }, u.auth));
    expect(upd.status).toBe(200);
    expect((await readJson(upd)).name).toBe("Site renomeado");

    const pause = await app.fetch(`/api/v1/monitors/${m.id}/pause`, jsonInit("POST", {}, u.auth));
    expect(pause.status).toBe(200);
    expect((await readJson(pause)).is_paused).toBe(true);

    const resume = await app.fetch(`/api/v1/monitors/${m.id}/resume`, jsonInit("POST", {}, u.auth));
    expect(resume.status).toBe(200);
    expect((await readJson(resume)).is_paused).toBe(false);

    const del = await app.fetch(`/api/v1/monitors/${m.id}`, { method: "DELETE", headers: u.auth });
    expect(del.status).toBe(204);
    const after = await app.fetch(`/api/v1/monitors/${m.id}`, { headers: u.auth });
    expect(after.status).toBe(404);
  });

  it("another user cannot read/update/delete the monitor (404)", async () => {
    const { app, u } = await setup();
    const m = await createMonitor(app, u.auth, { name: "Privado", type: "http", target: "https://example.com" });
    const other = await registerUser(app, "outro@exemplo.com");

    expect((await app.fetch(`/api/v1/monitors/${m.id}`, { headers: other.auth })).status).toBe(404);
    expect((await app.fetch(`/api/v1/monitors/${m.id}`, jsonInit("PUT", { name: "hack" }, other.auth))).status).toBe(404);
    expect((await app.fetch(`/api/v1/monitors/${m.id}`, { method: "DELETE", headers: other.auth })).status).toBe(404);

    const list = await readJson<any[]>(await app.fetch("/api/v1/monitors", { headers: other.auth }));
    expect(list).toHaveLength(0);
  });

  it("validates input: bad type, missing target, bad http url, invalid headers, bad domain expiry", async () => {
    const { app, u } = await setup();
    const cases: Array<{ body: Record<string, unknown>; label: string }> = [
      { body: { name: "X", type: "bogus", target: "https://example.com" }, label: "tipo inválido" },
      { body: { name: "X", type: "http" }, label: "target ausente" },
      { body: { name: "X", type: "http", target: "ftp://example.com" }, label: "protocolo inválido" },
      { body: { name: "X", type: "http", target: "https://example.com", headers_json: { "Bad Header": "x" } }, label: "header inválido" },
      { body: { name: "Domínio", type: "domain_expiry", target: "sem-tld" }, label: "domínio inválido" },
      { body: { name: "K", type: "keyword", target: "https://example.com" }, label: "keyword ausente" },
    ];
    for (const c of cases) {
      const res = await app.fetch("/api/v1/monitors", jsonInit("POST", c.body, u.auth));
      expect(res.status, c.label).toBe(400);
    }
  });

  it("expiry monitors persist threshold and type", async () => {
    const { app, u, proj } = await setup();
    const dom = await createMonitor(app, u.auth, {
      name: "Domínio", type: "domain_expiry", target: "example.com.br", project_id: proj.id, expiry_threshold_days: 45,
    });
    expect(dom.type).toBe("domain_expiry");
    expect(dom.expiry_threshold_days).toBe(45);

    const ssl = await createMonitor(app, u.auth, {
      name: "SSL", type: "ssl_expiry", target: "example.com", project_id: proj.id,
    });
    expect(ssl.type).toBe("ssl_expiry");
    expect(ssl.expiry_threshold_days).toBe(30);
  });

  it("enforces the per-user monitor quota (403)", async () => {
    const app = createApp({ envOverrides: { MAX_MONITORS_PER_USER: "1" } });
    const u = await registerUser(app, "quota@exemplo.com");
    await createMonitor(app, u.auth, { name: "Um", type: "http", target: "https://example.com" });
    const res = await app.fetch(
      "/api/v1/monitors",
      jsonInit("POST", { name: "Dois", type: "http", target: "https://example.com" }, u.auth),
    );
    expect(res.status).toBe(403);
  });

  it("check-now on heartbeat is rejected (400)", async () => {
    const { app, u } = await setup();
    const hb = await createMonitor(app, u.auth, { name: "Job", type: "heartbeat", target: "" });
    const res = await app.fetch(`/api/v1/monitors/${hb.id}/check-now`, jsonInit("POST", {}, u.auth));
    expect(res.status).toBe(400);
  });

  it("heartbeat token rotation only works for heartbeat monitors and invalidates the old URL", async () => {
    const { app, u } = await setup();
    const hb = await createMonitor(app, u.auth, { name: "Job", type: "heartbeat", target: "" });
    const httpMon = await createMonitor(app, u.auth, { name: "Site", type: "http", target: "https://example.com" });

    const bad = await app.fetch(`/api/v1/monitors/${httpMon.id}/heartbeat/rotate-token`, jsonInit("POST", {}, u.auth));
    expect(bad.status).toBe(400);

    const info = await readJson(await app.fetch(`/api/v1/monitors/${hb.id}/heartbeat-info`, { headers: u.auth }));
    const oldToken = info.heartbeat_token as string;
    expect(oldToken).toBeTruthy();

    const pingOk = await app.fetch(`/heartbeat/${oldToken}`);
    expect(pingOk.status).toBe(200);

    const rot = await app.fetch(`/api/v1/monitors/${hb.id}/heartbeat/rotate-token`, jsonInit("POST", {}, u.auth));
    expect(rot.status).toBe(200);
    const rotBody = await readJson(rot);
    expect(rotBody.heartbeat_token).not.toBe(oldToken);
    expect(rotBody.ping_url).toContain(rotBody.heartbeat_token);

    const pingOld = await app.fetch(`/heartbeat/${oldToken}`);
    expect(pingOld.status).toBe(404);
    const pingNew = await app.fetch(`/heartbeat/${rotBody.heartbeat_token}`);
    expect(pingNew.status).toBe(200);
  });
});

describe("projects routes", () => {
  it("create/list/update description + slug stability + delete cascade", async () => {
    const { app, u } = await setup();
    const p = await createProject(app, u.auth, "Meu Projeto", "desc inicial");
    expect(p.slug).toBe("meu-projeto");
    expect(p.description).toBe("desc inicial");

    // Update só a descrição: slug e nome intactos.
    const upd = await app.fetch(`/api/v1/projects/${p.id}`, jsonInit("PUT", { description: "nova desc" }, u.auth));
    expect(upd.status).toBe(200);
    const updBody = await readJson(upd);
    expect(updBody.description).toBe("nova desc");
    expect(updBody.slug).toBe("meu-projeto");
    expect(updBody.name).toBe("Meu Projeto");

    // Limpar descrição com string vazia.
    const cleared = await app.fetch(`/api/v1/projects/${p.id}`, jsonInit("PUT", { description: "" }, u.auth));
    expect((await readJson(cleared)).description).toBe("");

    // Renomear muda o slug.
    const renamed = await app.fetch(`/api/v1/projects/${p.id}`, jsonInit("PUT", { name: "Outro Nome" }, u.auth));
    expect((await readJson(renamed)).slug).toBe("outro-nome");

    const m = await createMonitor(app, u.auth, { name: "M", type: "http", target: "https://example.com", project_id: p.id });
    expect(m.id).toBeTruthy();

    const del = await app.fetch(`/api/v1/projects/${p.id}`, { method: "DELETE", headers: u.auth });
    expect(del.status).toBe(204);
    expect(app.d1.query("SELECT id FROM monitors WHERE id = ?", m.id)).toHaveLength(0);
    expect(app.d1.query("SELECT id FROM projects WHERE id = ?", p.id)).toHaveLength(0);
  });

  it("status page toggle + token rotation invalidate the old public URL", async () => {
    const { app, u } = await setup();
    const p = await createProject(app, u.auth, "Público");

    const off = await app.fetch(`/api/v1/projects/${p.id}/status-page`, jsonInit("PUT", { is_public: false }, u.auth));
    expect(off.status).toBe(200);
    const pubOff = await app.fetch(`/api/v1/public/projects/${p.public_token}`);
    expect(pubOff.status).toBe(404);

    const on = await app.fetch(`/api/v1/projects/${p.id}/status-page`, jsonInit("PUT", { is_public: true }, u.auth));
    expect(on.status).toBe(200);
    const pubOn = await app.fetch(`/api/v1/public/projects/${p.public_token}`);
    expect(pubOn.status).toBe(200);

    const rot = await app.fetch(`/api/v1/projects/${p.id}/status-page/rotate-token`, jsonInit("POST", {}, u.auth));
    expect(rot.status).toBe(200);
    const newToken = (await readJson(rot)).public_token as string;
    expect(newToken).not.toBe(p.public_token);
    expect((await app.fetch(`/api/v1/public/projects/${p.public_token}`)).status).toBe(404);
    expect((await app.fetch(`/api/v1/public/projects/${newToken}`)).status).toBe(200);
  });
});

describe("maintenance windows", () => {
  it("create requires project or monitor; list and delete work", async () => {
    const { app, u, proj } = await setup();
    const noTarget = await app.fetch(
      "/api/v1/maintenance",
      jsonInit("POST", { title: "X", starts_at: new Date().toISOString(), ends_at: new Date(Date.now() + 3600e3).toISOString() }, u.auth),
    );
    expect(noTarget.status).toBe(400);

    const created = await app.fetch(
      "/api/v1/maintenance",
      jsonInit(
        "POST",
        {
          title: "Deploy",
          project_id: proj.id,
          starts_at: new Date(Date.now() - 1000).toISOString(),
          ends_at: new Date(Date.now() + 3600e3).toISOString(),
        },
        u.auth,
      ),
    );
    expect(created.status).toBe(201);
    const win = await readJson(created);

    const list = await readJson<any[]>(await app.fetch("/api/v1/maintenance", { headers: u.auth }));
    expect(list.map((w) => w.id)).toContain(win.id);

    const del = await app.fetch(`/api/v1/maintenance/${win.id}`, { method: "DELETE", headers: u.auth });
    expect(del.status).toBe(204);
    const list2 = await readJson<any[]>(await app.fetch("/api/v1/maintenance", { headers: u.auth }));
    expect(list2).toHaveLength(0);
  });
});

describe("public status endpoints", () => {
  it("returns project status shape and 404 for unknown/private tokens", async () => {
    const { app, u, proj } = await setup();
    await createMonitor(app, u.auth, { name: "Site público", type: "http", target: "https://example.com", project_id: proj.id });

    const res = await app.fetch(`/api/v1/public/projects/${proj.public_token}`);
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.project.name).toBe("Projeto Monitores");
    expect(body.total_monitors).toBe(1);
    expect(body.monitors[0].timeline_24h).toHaveLength(288);
    expect(body.status_global).toBeTruthy();

    expect((await app.fetch("/api/v1/public/projects/nao-existe")).status).toBe(404);
  });
});
