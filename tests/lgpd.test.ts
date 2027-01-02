import { describe, expect, it } from "vitest";
import { createApp, createMonitor, createProject, jsonInit, readJson, registerUser } from "./helpers/app";
import { issueEmailChange } from "../src/auth";

describe("LGPD: export + email change", () => {
  it("export returns own data without credential material", async () => {
    const app = createApp();
    const { auth } = await registerUser(app, "export@pingtron.test");
    const project = await createProject(app, auth, "Ops");
    await createMonitor(app, auth, {
      name: "Site",
      type: "http",
      target: "https://example.com",
      project_id: project.id,
      slack_webhook_url: "https://hooks.slack.com/services/secret",
    });

    const res = await app.fetch("/api/v1/me/export", { headers: auth });
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.lgpd_export.account.email).toBe("export@pingtron.test");
    expect(body.lgpd_export.projects).toHaveLength(1);
    expect(body.lgpd_export.monitors).toHaveLength(1);
    expect(body.lgpd_export.monitors[0].name).toBe("Site");

    const raw = JSON.stringify(body);
    expect(raw).not.toContain("password_hash");
    expect(raw).not.toContain("api_key_hash");
    expect(raw).not.toContain("totp_secret");
    expect(raw).not.toContain("hooks.slack.com/services/secret");

    expect((await app.fetch("/api/v1/me/export")).status).toBe(401);
  });

  it("email change: request → confirm swaps the address and verifies it; token is single-use", async () => {
    const app = createApp();
    const { userId, auth } = await registerUser(app, "old@pingtron.test");

    const req = await app.fetch("/api/v1/me/change-email", jsonInit("POST", { new_email: "NewMail@Pingtron.Test" }, auth));
    expect(req.status).toBe(200);

    const raw = await issueEmailChange(app.env, userId, "newmail@pingtron.test");
    const confirm = await app.fetch("/api/v1/auth/email-change/confirm", jsonInit("POST", { token: raw }));
    expect(confirm.status).toBe(200);
    expect((await readJson(confirm)).email).toBe("newmail@pingtron.test");

    const login = await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "newmail@pingtron.test", password: "senha-teste-123" }));
    expect(login.status).toBe(200);
    const me = await readJson(await app.fetch("/api/v1/me", { headers: auth }));
    expect(me.email).toBe("newmail@pingtron.test");
    expect(me.email_verified).toBe(true);

    // Replaying the consumed token fails.
    expect((await app.fetch("/api/v1/auth/email-change/confirm", jsonInit("POST", { token: raw }))).status).toBe(401);
  });

  it("email change to an address already in use is rejected", async () => {
    const app = createApp();
    const a = await registerUser(app, "a@pingtron.test");
    await registerUser(app, "b@pingtron.test");
    const res = await app.fetch("/api/v1/me/change-email", jsonInit("POST", { new_email: "b@pingtron.test" }, a.auth));
    expect(res.status).toBe(409);
  });
});
