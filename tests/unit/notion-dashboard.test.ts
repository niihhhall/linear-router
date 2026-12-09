import { describe, expect, it } from "vitest";
import { markdownBlocks, richText } from "../../src/domain/notion-blocks.js";
import {
  boardViewConfiguration,
  cardBody,
  cardProperties,
  clientSummary,
  columnOf,
  dashboardBlocks,
  plainDate,
  priorityName,
} from "../../src/domain/notion-dashboard.js";

const text = (blocks: Record<string, unknown>[]) => JSON.stringify(blocks);

describe("client dashboard rules (Notion)", () => {
  it("puts Linear states in Linear's board columns", () => {
    expect(
      ["backlog", "triage", "unstarted", "started", "completed", "canceled", "duplicate"].map(
        columnOf,
      ),
    ).toEqual(["Backlog", "Backlog", "To do", "In progress", "Done", "Canceled", "Canceled"]);
    expect([0, 1, 2, 3, 4].map(priorityName)).toEqual([
      "No priority",
      "Urgent",
      "High",
      "Medium",
      "Low",
    ]);
  });

  it("reads the Client: line of a description, and dates in plain words", () => {
    expect(clientSummary("Tech notes\nclient:  Reads your bank statements.\nMore")).toBe(
      "Reads your bank statements.",
    );
    expect(clientSummary("No such line")).toBeNull();
    expect(plainDate("2026-12-06")).toBe("6 Dec 2026");
    expect(plainDate("2026-12-09T17:14:42.772Z")).toBe("9 Dec 2026");
  });

  it("turns markdown into Notion blocks without losing text", () => {
    const blocks = markdownBlocks(
      "## Goal\nLine one\nline two\n- item [ESP-16](https://linear.app/especia/issue/ESP-16/x)\n1. first\n- [x] done\n> quote\n```\ncode\n```",
    );
    expect(blocks.map((b) => b.type)).toEqual([
      "heading_3",
      "paragraph",
      "bulleted_list_item",
      "numbered_list_item",
      "to_do",
      "quote",
      "code",
    ]);
    expect(text(blocks)).toContain('"url":"https://linear.app/especia/issue/ESP-16/x"');
    expect(text(blocks)).toContain("Line one\\nline two");
    expect(richText("x".repeat(4500)).map((r) => r.text.content.length)).toEqual([2000, 2000, 500]);
    expect(richText("[a](<https://x.io/y>) and [b](javascript:alert)")).toEqual([
      { type: "text", text: { content: "a", link: { url: "https://x.io/y" } } },
      { type: "text", text: { content: " and " } },
      { type: "text", text: { content: "b" } },
    ]);
  });

  it("builds card properties and keeps commas out of stage names", () => {
    const p = cardProperties({
      title: "T02 Client sync job",
      column: "Done",
      priority: 2,
      stage: "M1 Setup, deploy",
      due: "2026-12-10",
      needsInput: true,
      summary: "Copies the code.",
      linearUrl: "https://linear.app/especia/issue/ESP-15/t02",
      updatedAt: "2026-12-09T10:00:00.000Z",
    });
    expect(p.Status).toEqual({ select: { name: "Done" } });
    expect(p.Priority).toEqual({ select: { name: "High" } });
    expect(p.Stage).toEqual({ select: { name: "M1 Setup deploy" } });
    expect(p["Needs your input"]).toEqual({ checkbox: true });
    expect(p["Open in Linear"]).toEqual({ url: "https://linear.app/especia/issue/ESP-15/t02" });
  });

  it("shows the board grouped by status with the plain fields on cards", () => {
    const c = boardViewConfiguration({ Name: "t", Status: "s", Priority: "p", Updated: "u" });
    expect(c).toMatchObject({ type: "board", group_by: { type: "select", property_id: "s" } });
    expect(c.properties).toEqual([
      { property_id: "t", visible: true },
      { property_id: "s", visible: false },
      { property_id: "p", visible: true },
      { property_id: "u", visible: false },
    ]);
  });

  it("writes card insides and dashboard sections with real numbers only, and no dashes", () => {
    const body = cardBody({
      description: "Does X",
      comments: [{ author: "Nihal Mishra", at: "2026-12-06T10:00:00.000Z", body: "Looks good" }],
      linearUrl: "https://linear.app/especia/issue/ESP-15/t02",
    });
    expect(text(body)).toContain("Nihal Mishra, 6 Dec 2026");
    expect(text(body)).toContain("Full technical detail in Linear");
    const d = dashboardBlocks({
      title: "Especia",
      health: "onTrack",
      projectStatus: "In Progress",
      targetDate: "2026-12-10",
      counts: { total: 38, done: 7, inProgress: 2 },
      needsInput: [],
      latestUpdate: null,
      stages: [{ name: "M1 Setup", done: 3, total: 4, targetDate: null }],
      recent: [{ title: "T02", column: "Done", at: "2026-12-06T10:00:00.000Z" }],
      lastChange: "2026-12-09T10:00:00.000Z",
    });
    const all = text(d);
    expect(all).toContain(
      "On track. 7 of 38 tasks done (18%), 2 in progress. Target date: 10 Dec 2026.",
    );
    expect(all).toContain("Nothing is waiting on you right now.");
    expect(all).toContain("M1 Setup: 3 of 4 done");
    expect(all).not.toMatch(/[\u2013\u2014]/);
  });
});
