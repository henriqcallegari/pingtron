import { describe, expect, it } from "vitest";
import { createApp, createMonitor, createProject, registerUser } from "./helpers/app";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("SLA reports (CSV)", () => {
  it("monitor report: daily uptime, incidents and downtime; project report aggregates", async () => {
    const app = createApp();
    const { userId, auth } = await registerUser(app, "reports@pingtron.test");
    const project = await createProject(app, auth, "Operações");
    const monitor = await createMonitor(app, auth, {
      name: "Site principal",
      type: "http",
      target: "https://example.com",
      project_id: project.id,
    });

    const now = Date.now();
    const todayStart = Math.floor(now / DAY_MS) * DAY_MS;
    // Today: 3 checks, 2 ok. Yesterday: 1 check ok.
    const checks: Array<[number, number]> = [
      [todayStart + 1000, 1],
      [todayStart + 2000, 1],
      [todayStart + 3000, 0],
      [todayStart - DAY_MS + 1000, 1],
    ];
    for (const [at, status] of checks) {
      await app.d1
        .prepare(
          "INSERT INTO checks (monitor_id, user_id, status, response_time_ms, status_code, error, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(monitor.id, userId, status, 120, status ? 200 : null, status ? null : "timeout", at)
        .run();
    }
    await app.d1
      .prepare("INSERT INTO incidents (monitor_id, user_id, started_at, ended_at, resolved, error) VALUES (?, ?, ?, ?, 1, ?)")
      .bind(monitor.id, userId, todayStart + 3000, todayStart + 3000 + 30 * 60 * 1000, "timeout")
      .run();

    const res = await app.fetch(`/api/v1/monitors/${monitor.id}/report.csv?days=30`, { headers: auth });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    const csv = await res.text();
    const lines = csv.replace(/^\uFEFF/, "").trim().split("\r\n");
    expect(lines[0]).toBe("monitor;tipo;destino;data;checks;checks_ok;uptime_pct;incidentes;downtime_min");
    expect(lines).toHaveLength(3); // header + 2 days
    const todayLine = lines.find((l) => l.includes(new Date(todayStart).toISOString().slice(0, 10)))!;
    expect(todayLine).toContain("Site principal");
    expect(todayLine).toContain(";3;2;66.67;1;30");

    const pres = await app.fetch(`/api/v1/projects/${project.id}/report.csv?days=30`, { headers: auth });
    expect(pres.status).toBe(200);
    const pcsv = await pres.text();
    expect(pcsv).toContain("Site principal");

    // Unauthenticated and foreign monitor are rejected.
    expect((await app.fetch(`/api/v1/monitors/${monitor.id}/report.csv`)).status).toBe(401);
    const other = await registerUser(app, "other@pingtron.test");
    expect((await app.fetch(`/api/v1/monitors/${monitor.id}/report.csv`, { headers: other.auth })).status).toBe(404);
  });
});
