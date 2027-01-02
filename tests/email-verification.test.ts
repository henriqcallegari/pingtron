import { describe, expect, it } from "vitest";
import { createApp, jsonInit, readJson, registerUser } from "./helpers/app";
import { issueEmailVerification, issuePasswordReset } from "../src/auth";

describe("email verification", () => {
  it("register issues a pending token; verify consumes it and marks the user", async () => {
    const app = createApp();
    const { userId, auth } = await registerUser(app, "confirm@pingtron.test");

    const me = await readJson(await app.fetch("/api/v1/me", { headers: auth }));
    expect(me.email_verified).toBe(false);

    // The raw token only travels by email; mint one directly for the test.
    const raw = await issueEmailVerification(app.env, userId);
    const bad = await app.fetch("/api/v1/auth/verify-email", jsonInit("POST", { token: "invalid" }));
    expect(bad.status).toBe(401);

    const res = await app.fetch("/api/v1/auth/verify-email", jsonInit("POST", { token: raw }));
    expect(res.status).toBe(200);
    const me2 = await readJson(await app.fetch("/api/v1/me", { headers: auth }));
    expect(me2.email_verified).toBe(true);
    expect(me2.email_verified_at).toBeTruthy();

    // Single use: replaying the same token fails.
    expect((await app.fetch("/api/v1/auth/verify-email", jsonInit("POST", { token: raw }))).status).toBe(401);
  });

  it("login is blocked for unverified users only when REQUIRE_EMAIL_VERIFICATION=1", async () => {
    const app = createApp({ envOverrides: { REQUIRE_EMAIL_VERIFICATION: "1" } });
    const { userId } = await registerUser(app, "gate@pingtron.test");

    const blocked = await app.fetch(
      "/api/v1/auth/login",
      jsonInit("POST", { email: "gate@pingtron.test", password: "senha-teste-123" }),
    );
    expect(blocked.status).toBe(403);

    const raw = await issueEmailVerification(app.env, userId);
    await app.fetch("/api/v1/auth/verify-email", jsonInit("POST", { token: raw }));

    const ok = await app.fetch(
      "/api/v1/auth/login",
      jsonInit("POST", { email: "gate@pingtron.test", password: "senha-teste-123" }),
    );
    expect(ok.status).toBe(200);
  });

  it("password reset marks the email verified (mailbox control proof)", async () => {
    const app = createApp();
    const { userId, auth } = await registerUser(app, "resetver@pingtron.test");
    const before = await readJson(await app.fetch("/api/v1/me", { headers: auth }));
    expect(before.email_verified).toBe(false);

    const raw = await issuePasswordReset(app.env, userId);
    const res = await app.fetch("/api/v1/auth/password-reset/confirm", jsonInit("POST", { token: raw, new_password: "nova-senha-123" }));
    expect(res.status).toBe(200);

    const login = await readJson(
      await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "resetver@pingtron.test", password: "nova-senha-123" })),
    );
    expect(login.access_token).toBeTruthy();
    const me = await readJson(await app.fetch("/api/v1/me", { headers: { Authorization: `Bearer ${login.access_token}` } }));
    expect(me.email_verified).toBe(true);
  });

  it("resend is idempotent for already verified users", async () => {
    const app = createApp();
    const { userId, auth } = await registerUser(app, "resend@pingtron.test");
    const raw = await issueEmailVerification(app.env, userId);
    await app.fetch("/api/v1/auth/verify-email", jsonInit("POST", { token: raw }));

    const res = await app.fetch("/api/v1/me/resend-verification", jsonInit("POST", {}, auth));
    expect(res.status).toBe(200);
    expect((await readJson(res)).email_verified).toBe(true);
    // No new pending token was issued for a verified user.
    const pending = app.d1.query("SELECT user_id FROM email_verifications WHERE user_id = ?", userId);
    expect(pending).toHaveLength(0);
  });
});
