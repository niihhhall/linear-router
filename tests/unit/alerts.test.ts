import { describe, expect, it } from "vitest";
import type { Alert } from "../../src/adapters/alert-port.js";
import { createAlertThrottle, formatAlert } from "../../src/domain/alerts.js";
import { FIX_LINES } from "../../src/domain/errors.js";
import { createWebhookAlerts } from "../../src/services/alert-webhook.js";
import { recordingLog } from "../support/fakes.js";

const alert = (over: Partial<Alert> = {}): Alert => ({
  workspace: "acme",
  linkId: "l1",
  jobId: "j1",
  jobType: "Issue",
  errorClass: "AuthError",
  attempts: 1,
  ...over,
});

describe("alerts (T17, R21)", () => {
  it("names ids, class, fix line and log link, with no dashes", () => {
    const text = formatAlert(alert(), "https://dashboard.render.com/worker/srv-x/logs");
    expect(text).toContain("Workspace: acme");
    expect(text).toContain("Link: l1");
    expect(text).toContain("Job: j1 (tries: 1)");
    expect(text).toContain(`Fix: ${FIX_LINES.AuthError}`);
    expect(text).toContain("Log: https://dashboard.render.com/worker/srv-x/logs");
    expect(text).not.toMatch(/[\u2013\u2014]/);
  });

  it("sends at most one alert per workspace and class in the window", () => {
    const t = createAlertThrottle(60_000);
    const at = new Date("2026-12-03T12:00:00.000Z");
    expect(t.allow(alert(), at)).toBe(true);
    expect(t.allow(alert({ jobId: "j2" }), new Date(at.getTime() + 1000))).toBe(false);
    expect(t.allow(alert({ errorClass: "MappingError" }), at)).toBe(true);
    expect(t.allow(alert({ workspace: "beta" }), at)).toBe(true);
    expect(t.allow(alert(), new Date(at.getTime() + 61_000))).toBe(true);
  });

  it("posts the Slack text format, logs only ids, and never throws", async () => {
    const calls: { url: string; body: string }[] = [];
    const log = recordingLog();
    const ok = createWebhookAlerts({
      url: "https://hooks.example/secret-path",
      log,
      fetch: async (url, init) => {
        calls.push({ url: String(url), body: String(init?.body) });
        return new Response(null, { status: 200 });
      },
    });
    await ok.send(alert());
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}").text).toContain("AuthError");
    expect(JSON.stringify(log.lines)).not.toContain("secret-path");

    const broken = createWebhookAlerts({
      url: "https://hooks.example/x",
      log,
      fetch: async () => {
        throw new Error("network down");
      },
    });
    await expect(broken.send(alert())).resolves.toBeUndefined();
  });

  it("logs a warning when no alert URL is set", async () => {
    const log = recordingLog();
    await createWebhookAlerts({ url: "", log }).send(alert());
    expect(JSON.stringify(log.lines)).toContain("alert.not_configured");
  });
});
