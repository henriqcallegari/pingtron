import { describe, expect, it } from "vitest";
import { createApp, createMonitor, createProject, jsonInit, readJson, registerUser } from "./helpers/app";

describe("project teams (members + roles)", () => {
  it("owner invites editor/viewer; roles gate reads and writes", async () => {
    const app = createApp();
    const owner = await registerUser(app, "owner@pingtron.test");
    const editor = await registerUser(app, "editor@pingtron.test");
    const viewer = await registerUser(app, "viewer@pingtron.test");
    const outsider = await registerUser(app, "outsider@pingtron.test");

    const project = await createProject(app, owner.auth, "Operações");
    const monitor = await createMonitor(app, owner.auth, {
      name: "Site",
      type: "http",
      target: "https://example.com",
      project_id: project.id,
    });

    // Invite existing accounts; unknown email and owner self-invite are rejected.
    const inv = await app.fetch(`/api/v1/projects/${project.id}/members`, jsonInit("POST", { email: "editor@pingtron.test", role: "editor" }, owner.auth));
    expect(inv.status).toBe(201);
    await app.fetch(`/api/v1/projects/${project.id}/members`, jsonInit("POST", { email: "viewer@pingtron.test", role: "viewer" }, owner.auth));
    expect((await app.fetch(`/api/v1/projects/${project.id}/members`, jsonInit("POST", { email: "ghost@pingtron.test", role: "viewer" }, owner.auth))).status).toBe(404);
    expect((await app.fetch(`/api/v1/projects/${project.id}/members`, jsonInit("POST", { email: "owner@pingtron.test", role: "editor" }, owner.auth))).status).toBe(400);
    // Non-owner cannot invite.
    expect((await app.fetch(`/api/v1/projects/${project.id}/members`, jsonInit("POST", { email: "outsider@pingtron.test", role: "viewer" }, editor.auth))).status).toBe(403);

    const members = await readJson(await app.fetch(`/api/v1/projects/${project.id}/members`, { headers: owner.auth }));
    expect(members.map((m: any) => m.email).sort()).toEqual(["editor@pingtron.test", "viewer@pingtron.test"]);

    // Shared project shows up for members with my_role; outsider sees nothing.
    const editorProjects = await readJson(await app.fetch("/api/v1/projects", { headers: editor.auth }));
    expect(editorProjects.find((p: any) => p.id === project.id)?.my_role).toBe("editor");
    const viewerProjects = await readJson(await app.fetch("/api/v1/projects", { headers: viewer.auth }));
    expect(viewerProjects.find((p: any) => p.id === project.id)?.my_role).toBe("viewer");
    const outsiderProjects = await readJson(await app.fetch("/api/v1/projects", { headers: outsider.auth }));
    expect(outsiderProjects.some((p: any) => p.id === project.id)).toBe(false);

    // Viewer: reads OK (monitor w/ access_role, stats), writes 403.
    const vm = await readJson(await app.fetch(`/api/v1/monitors/${monitor.id}`, { headers: viewer.auth }));
    expect(vm.access_role).toBe("viewer");
    expect((await app.fetch(`/api/v1/monitors/${monitor.id}/stats?days=7`, { headers: viewer.auth })).status).toBe(200);
    expect((await app.fetch(`/api/v1/monitors/${monitor.id}`, jsonInit("PUT", { name: "Invadido" }, viewer.auth))).status).toBe(403);
    expect((await app.fetch(`/api/v1/monitors/${monitor.id}/pause`, jsonInit("POST", {}, viewer.auth))).status).toBe(403);
    expect((await app.fetch(`/api/v1/monitors`, jsonInit("POST", { name: "X", type: "http", target: "https://example.com", project_id: project.id }, viewer.auth))).status).toBe(403);
    // Viewer report (read) works.
    expect((await app.fetch(`/api/v1/projects/${project.id}/report.csv`, { headers: viewer.auth })).status).toBe(200);

    // Editor: can create + edit in the shared project, cannot delete monitor/project status settings.
    const created = await app.fetch(
      "/api/v1/monitors",
      jsonInit("POST", { name: "Do editor", type: "http", target: "https://example.org", project_id: project.id }, editor.auth),
    );
    expect(created.status).toBe(201);
    const createdBody = await readJson(created);
    expect(app.d1.queryOne<any>("SELECT user_id FROM monitors WHERE id = ?", createdBody.id)?.user_id).toBe(editor.userId);
    expect((await app.fetch(`/api/v1/monitors/${monitor.id}`, jsonInit("PUT", { name: "Renomeado" }, editor.auth))).status).toBe(200);
    expect((await app.fetch(`/api/v1/monitors/${monitor.id}`, jsonInit("DELETE", undefined, editor.auth))).status).toBe(403);
    expect((await app.fetch(`/api/v1/projects/${project.id}/status-page/rotate-token`, jsonInit("POST", {}, editor.auth))).status).toBe(403);
    // Project owner sees the editor-created monitor in the project listing.
    const ownerList = await readJson(await app.fetch(`/api/v1/monitors?project_id=${project.id}`, { headers: owner.auth }));
    expect(ownerList.map((m: any) => m.name)).toContain("Do editor");

    // Outsider: 404 everywhere on this project/monitor.
    expect((await app.fetch(`/api/v1/monitors/${monitor.id}`, { headers: outsider.auth })).status).toBe(404);

    // Removal by owner revokes access immediately.
    const del = await app.fetch(`/api/v1/projects/${project.id}/members/${viewer.userId}`, jsonInit("DELETE", undefined, owner.auth));
    expect(del.status).toBe(204);
    expect((await app.fetch(`/api/v1/monitors/${monitor.id}`, { headers: viewer.auth })).status).toBe(404);
  });
});
