import { describe, expect, it } from "vitest";
import {
  COMMENT_NOTE_PRIVATE,
  COMMENT_NOTE_REMOVED,
  commentHash,
  copiedCommentBody,
  isInternalComment,
} from "../../src/domain/comments.js";
import { caught, data, fetchRegistry, linearHarness, status } from "../support/linear-fetch.js";

const PREFIX = "[internal]";

describe("isInternalComment (R10)", () => {
  it("is true when the text starts with [internal], case and outer spaces ignored", () => {
    expect(isInternalComment("[internal] budget talk", PREFIX)).toBe(true);
    expect(isInternalComment("  [INTERNAL]budget", PREFIX)).toBe(true);
  });

  it("is false when [internal] is not at the start", () => {
    expect(isInternalComment("Not [internal] at all", PREFIX)).toBe(false);
    expect(isInternalComment("internal note", PREFIX)).toBe(false);
  });
});

describe("copiedCommentBody (R9)", () => {
  it("adds a From line and keeps the original text exactly", () => {
    const text = "Looks good \u2014 ship it.\n\n- one\n- two";
    expect(copiedCommentBody("Nihal Mishra", text)).toBe(`From Nihal Mishra:\n\n${text}`);
  });

  it("cleans dashes in the From line only, because that line is router text", () => {
    const body = copiedCommentBody("Anne\u2014Marie", "Text \u2013 kept");
    expect(body.split("\n")[0]).toBe("From Anne, Marie:");
    expect(body).toContain("Text \u2013 kept");
  });

  it("names an unknown author", () => {
    expect(copiedCommentBody(null, "Hi").split("\n")[0]).toBe("From a Markeye member:");
  });
});

describe("commentHash and notes", () => {
  it("changes when the copied text changes", () => {
    expect(commentHash("a")).toBe(commentHash("a"));
    expect(commentHash("a")).not.toBe(commentHash("b"));
    expect(commentHash("a")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("has router notes without dashes", () => {
    expect(COMMENT_NOTE_REMOVED).not.toMatch(/[\u2013\u2014]/);
    expect(COMMENT_NOTE_PRIVATE).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("Linear service: comments", () => {
  it("gets one comment with its issue and author, or null when it is gone", async () => {
    const h = linearHarness([
      data({
        comments: {
          nodes: [
            {
              id: "k1",
              body: "Hello",
              updatedAt: "2026-12-03T10:00:00.000Z",
              user: { name: "Nihal" },
              issue: { id: "i1" },
            },
          ],
        },
      }),
      data({ comments: { nodes: [] } }),
    ]);
    const port = h.ports.forWorkspace("markeye");
    expect(await port.getComment("k1")).toEqual({
      id: "k1",
      body: "Hello",
      issueId: "i1",
      authorName: "Nihal",
      updatedAt: "2026-12-03T10:00:00.000Z",
    });
    expect(await port.getComment("gone")).toBeNull();
  });

  it("updates a comment body", async () => {
    const h = linearHarness([data({ commentUpdate: { success: true } })]);
    await h.ports.forWorkspace("acme").updateComment("k1", "New text");
    expect(h.calls[0]?.variables).toEqual({ id: "k1", input: { body: "New text" } });
  });

  it("blocks the update in test mode for a workspace without test: true, and never repeats it after a server error", async () => {
    const blocked = linearHarness([], fetchRegistry({ ROUTER_TEST_MODE: "1" }));
    expect(
      (await caught(blocked.ports.forWorkspace("markeye").updateComment("k1", "x"))).name,
    ).toBe("GuardrailError");
    expect(blocked.calls).toHaveLength(0);
    const h = linearHarness([status(502), data({ commentUpdate: { success: true } })]);
    expect((await caught(h.ports.forWorkspace("acme").updateComment("k1", "x"))).name).toBe(
      "LinearError",
    );
    expect(h.calls).toHaveLength(1);
  });
});
