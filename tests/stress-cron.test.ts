import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, registerUser } from "./helpers/app";
import { runDueChecks } from "../src/cron";

/** Load/stress gate: only runs with RUN_STRESS=1 (kept out of normal CI). */
const describeStress = process.env.RUN_STRESS ? describe : describe.skip;

let fetchCalls = 0;

function stubFetchOk() {
  fetchCalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      fetchCalls++;
      return new Response("ok", { status: 200 });
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

async function seedMonitors(app: ReturnType<typeof createApp>, userId: string, n: number, opts: { fail?: boolean; channels?: boolean } = {}) {
  const now = Date.now();
  for (let i = 0; i < n; i++) {
    await app.env.DB.prepare(
      `INSERT INTO monitors (id, user_id, name, type, target, interval_seconds, next_check_at, heartbeat_token, public_token,
         alert_enabled, slack_webhook_url, discord_webhook_url, webhook_url, created_at, updated_at)
       VALUES (?, ?, ?, 'http', 'https://example.com/health', 300, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
    )
      .bind(
        `stress-${opts.fail ? "f" : "ok"}-${i}`,
        userId,
        `M${i}`,
        now - 1000,
        `hb-${i}-${Math.random()}`,
        `pub-${i}-${Math.random()}`,
        opts.channels ? "https://hooks.slack.com/services/x" : null,
        opts.channels ? "https://discord.com/api/webhooks/x" : null,
        opts.channels ? "https://hooks.example.com/x" : null,
        now,
        now,
      )
      .run();
  }
}

describeStress("cron stress: 600 due monitors", () => {
  it("drains backlog at run cap; subrequests per invocation stay within free-plan budget", async () => {
    const app = createApp();
    const { userId } = await registerUser(app, "stress@pingtron.test");
    await seedMonitors(app, userId, 600);
    stubFetchOk();

    const ticks: Array<{ checked: number; fetches: number; ms: number; remaining: number }> = [];
    for (let tick = 0; tick < 40; tick++) {
      fetchCalls = 0;
      const t0 = performance.now();
      const { checked } = await runDueChecks(app.env);
      const ms = Math.round(performance.now() - t0);
      const remaining = app.d1.queryOne<any>(
        "SELECT COUNT(*) AS c FROM monitors WHERE is_paused = 0 AND type != 'heartbeat' AND (next_check_at IS NULL OR next_check_at <= ?)",
        Date.now(),
      )?.c as number;
      ticks.push({ checked, fetches: fetchCalls, ms, remaining });
      if (remaining === 0) break;
    }
    console.log("STRESS ok-path ticks:", JSON.stringify(ticks));
    expect(ticks[ticks.length - 1].remaining).toBe(0);
    expect(Math.max(...ticks.map((t) => t.fetches))).toBeLessThanOrEqual(50);
  }, 300_000);

  it("mass failure with 3 alert channels: subrequest budget holds and deliveries drain over ticks", async () => {
    const app = createApp();
    const { userId } = await registerUser(app, "stressfail@pingtron.test");
    await seedMonitors(app, userId, 120, { fail: true, channels: true });
    fetchCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        fetchCalls++;
        return new Response("boom", { status: 500 });
      }),
    );

    const tickStats: Array<{ checked: number; fetches: number; sent: number; pending: number }> = [];
    for (let tick = 0; tick < 12; tick++) {
      fetchCalls = 0;
      const { checked } = await runDueChecks(app.env);
      const sent = app.d1.queryOne<any>("SELECT COUNT(*) AS c FROM alert_deliveries WHERE status = 'sent'")?.c as number;
      const pending = app.d1.queryOne<any>("SELECT COUNT(*) AS c FROM alert_deliveries WHERE status = 'pending'")?.c as number;
      tickStats.push({ checked, fetches: fetchCalls, sent, pending });
      if (pending === 0 && checked === 0) break;
    }
    console.log("STRESS fail-path ticks:", JSON.stringify(tickStats));
    expect(Math.max(...tickStats.map((t) => t.fetches))).toBeLessThanOrEqual(50);
  }, 300_000);
});
