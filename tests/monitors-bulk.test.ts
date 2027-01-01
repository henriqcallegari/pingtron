import { describe, expect, it } from "vitest";
import { createApp, createMonitor, jsonInit, readJson, registerUser } from "./helpers/app";
import { normalizeTags } from "../src/routes/monitors";

describe("monitor tags", () => {
  it("normalizes tag lists (lowercase, dedupe, validation, cap)", () => {
    expect(normalizeTags(" Prod, API ,prod, api,, xpto-1 ")).toBe("prod,api,xpto-1");
    expect(normalizeTags("válida! , ok-tag , " + "a".repeat(40))).toBe("ok-tag");
    expect(normalizeTags("")).toBe("");
    expect(normalizeTags(undefined)).toBe("");
  });

  it("persists tags and filters list by ?tag=", async () => {
    const app = createApp();
    const { auth } = await registerUser(app, "tags@pingtron.test");
    await createMonitor(app, auth, { name: "A", type: "http", target: "https://example.com", tags: "Prod, API" });
    const b = await createMonitor(app, auth, { name: "B", type: "http", target: "https://example.org", tags: "staging" });
    expect(b.tags_list).toEqual(["staging"]);

    const filtered = await readJson(await app.fetch("/api/v1/monitors?tag=prod", { headers: auth }));
    expect(filtered.map((m: any) => m.name)).toEqual(["A"]);
    expect(filtered[0].tags).toBe("prod,api");
  });
});

describe("clone + bulk", () => {
  it("clone copies config with fresh tokens and clean state", async () => {
    const app = createApp();
    const { auth } = await registerUser(app, "clone@pingtron.test");
    const src = await createMonitor(app, auth, {
      name: "Original",
      type: "http",
      target: "https://example.com",
      tags: "prod",
      webhook_url: "https://hooks.example.com/x",
    });

    const res = await app.fetch(`/api/v1/monitors/${src.id}/clone`, jsonInit("POST", {}, auth));
    expect(res.status).toBe(201);
    const copy = await readJson(res);
    expect(copy.id).not.toBe(src.id);
    expect(copy.name).toBe("Original (cópia)");
    expect(copy.target).toBe("https://example.com");
    expect(copy.tags).toBe("prod");
    expect(copy.public_token).not.toBe(src.public_token);
    expect(copy.is_down).toBe(false);
    expect(copy.last_checked_at).toBeNull();
  });

  it("bulk pause/resume/delete only affects owned monitors", async () => {
    const app = createApp();
    const a = await registerUser(app, "bulk-a@pingtron.test");
    const b = await registerUser(app, "bulk-b@pingtron.test");
    const m1 = await createMonitor(app, a.auth, { name: "M1", type: "http", target: "https://example.com" });
    const m2 = await createMonitor(app, a.auth, { name: "M2", type: "http", target: "https://example.org" });
    const foreign = await createMonitor(app, b.auth, { name: "F", type: "http", target: "https://example.net" });

    const pause = await readJson(
      await app.fetch("/api/v1/monitors/bulk", jsonInit("POST", { ids: [m1.id, m2.id, foreign.id], action: "pause" }, a.auth)),
    );
    expect(pause.affected).toBe(2);
    const mine = await readJson(await app.fetch("/api/v1/monitors", { headers: a.auth }));
    expect(mine.every((m: any) => m.is_paused)).toBe(true);
    const foreignNow = await readJson(await app.fetch(`/api/v1/monitors/${foreign.id}`, { headers: b.auth }));
    expect(foreignNow.is_paused).toBe(false);

    const resume = await readJson(
      await app.fetch("/api/v1/monitors/bulk", jsonInit("POST", { ids: [m1.id, m2.id], action: "resume" }, a.auth)),
    );
    expect(resume.affected).toBe(2);

    const del = await readJson(
      await app.fetch("/api/v1/monitors/bulk", jsonInit("POST", { ids: [m1.id], action: "delete" }, a.auth)),
    );
    expect(del.affected).toBe(1);
    expect((await app.fetch(`/api/v1/monitors/${m1.id}`, { headers: a.auth })).status).toBe(404);

    const badAction = await app.fetch("/api/v1/monitors/bulk", jsonInit("POST", { ids: [m2.id], action: "explode" }, a.auth));
    expect(badAction.status).toBe(400);
    const noIds = await app.fetch("/api/v1/monitors/bulk", jsonInit("POST", { ids: [], action: "pause" }, a.auth));
    expect(noIds.status).toBe(400);
  });
});
