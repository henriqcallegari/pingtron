import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, createMonitor, registerUser } from "./helpers/app";
import { sendEmailMessage } from "../src/mail";
import { queueAndSend } from "../src/alerts";
import type { MonitorRow } from "../src/db";

afterEach(() => vi.unstubAllGlobals());

describe("Resend transport (temporary, until a verified domain exists)", () => {
  it("sendEmailMessage posts to Resend with the onboarding sender when EMAIL_FROM is the placeholder", async () => {
    const calls: Array<{ url: string; init: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        calls.push({ url: String(url), init });
        return new Response(JSON.stringify({ id: "re_123" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    const app = createApp({ envOverrides: { RESEND_API_KEY: "re_test_key", EMAIL_FROM: "alerts@pingtron.dev" } });

    const ok = await sendEmailMessage(app.env, { to: "dono@exemplo.com", subject: "[Pingtron] Teste", text: "corpo" });
    expect(ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.resend.com/emails");
    expect(calls[0].init.headers.Authorization).toBe("Bearer re_test_key");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.from).toBe("Pingtron <onboarding@resend.dev>");
    expect(body.to).toEqual(["dono@exemplo.com"]);
    expect(body.subject).toBe("[Pingtron] Teste");
  });

  it("uses EMAIL_FROM as-is once a real domain is configured", async () => {
    let from: string | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: any, init: any) => {
        from = JSON.parse(String(init.body)).from;
        return new Response(JSON.stringify({ id: "re_456" }), { status: 200 });
      }),
    );
    const app = createApp({ envOverrides: { RESEND_API_KEY: "re_test_key", EMAIL_FROM: "alerts@empresa.com.br" } });
    expect(await sendEmailMessage(app.env, { to: "a@b.com", subject: "s", text: "t" })).toBe(true);
    expect(from).toBe("alerts@empresa.com.br");
  });

  it("alert email channel goes through Resend when the key is set", async () => {
    const app = createApp({ envOverrides: { RESEND_API_KEY: "re_test_key" } });
    const { auth } = await registerUser(app, "resendalert@pingtron.test");
    const monitor = await createMonitor(app, auth, {
      name: "Serviço",
      type: "http",
      target: "https://example.com",
      alert_enabled: true,
      alert_email: "ops@exemplo.com",
    });
    const row = app.d1.queryOne<MonitorRow>("SELECT * FROM monitors WHERE id = ?", monitor.id)!;

    const sent: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: any, init: any) => {
        sent.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ id: "re_789" }), { status: 200 });
      }),
    );

    const enqueued = await queueAndSend(app.env, row, "down", Date.now());
    expect(enqueued).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["ops@exemplo.com"]);
    expect(sent[0].subject).toContain("Serviço");
    const delivery = app.d1.queryOne<any>("SELECT * FROM alert_deliveries WHERE monitor_id = ?", monitor.id)!;
    expect(delivery.status).toBe("sent");
  });

  it("without Resend key or binding it skips gracefully (log-only)", async () => {
    const app = createApp();
    expect(await sendEmailMessage(app.env, { to: "a@b.com", subject: "s", text: "t" })).toBe(false);
  });
});
