import { describe, expect, it } from "vitest";
import { createJsonLog } from "../../src/services/json-log.js";

describe("createJsonLog (tech rule 8)", () => {
  it("writes one JSON line per event with time, level, event and fields", () => {
    const lines: string[] = [];
    const log = createJsonLog(
      (line) => lines.push(line),
      () => new Date("2026-12-03T12:00:00.000Z"),
    );
    log.info("intake.queued", { workspace: "acme", deliveryId: "d-1", duplicate: false });
    log.error("intake.rejected", { workspace: "acme", errorClass: "SignatureError" });
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      {
        at: "2026-12-03T12:00:00.000Z",
        level: "info",
        event: "intake.queued",
        workspace: "acme",
        deliveryId: "d-1",
        duplicate: false,
      },
      {
        at: "2026-12-03T12:00:00.000Z",
        level: "error",
        event: "intake.rejected",
        workspace: "acme",
        errorClass: "SignatureError",
      },
    ]);
  });

  it("never lets a field overwrite time, level or event", () => {
    const lines: string[] = [];
    const log = createJsonLog(
      (line) => lines.push(line),
      () => new Date("2026-12-03T12:00:00.000Z"),
    );
    log.warn("x.y", { level: "info", event: "fake", at: "never" });
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      level: "warn",
      event: "x.y",
      at: "2026-12-03T12:00:00.000Z",
    });
  });
});
