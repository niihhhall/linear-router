import { describe, expect, it } from "vitest";
import { issueSlug, linkedIdentifiers, rewriteIssueLinks } from "../../src/domain/issue-links.js";

const map = new Map<string, string | null>([
  ["ESP-4", "ESP-14"],
  ["ESP-5", null],
]);

describe("issue links in copied text", () => {
  it("points a markdown link to the copy, with the copy's identifier", () => {
    expect(
      rewriteIssueLinks(
        "See [ESP-4](https://linear.app/markeye/issue/ESP-4/setup-repo).",
        "markeye",
        "especia",
        map,
      ),
    ).toBe("See [ESP-14](https://linear.app/especia/issue/ESP-14).");
  });

  it("keeps a custom link text, points it to the copy", () => {
    expect(
      rewriteIssueLinks(
        "[the repo task](https://linear.app/markeye/issue/esp-4)",
        "markeye",
        "especia",
        map,
      ),
    ).toBe("[the repo task](https://linear.app/especia/issue/ESP-14)");
  });

  it("rewrites bare links, and drops links to issues with no copy", () => {
    expect(
      rewriteIssueLinks(
        "https://linear.app/markeye/issue/ESP-4 and https://linear.app/markeye/issue/ESP-5/x and [ESP-9](https://linear.app/markeye/issue/ESP-9)",
        "markeye",
        "especia",
        map,
      ),
    ).toBe("https://linear.app/especia/issue/ESP-14 and ESP-5 and ESP-9");
  });

  it("leaves other text and other workspaces alone", () => {
    const t = "Plain ESP-4, https://linear.app/other/issue/ESP-4, `code`";
    expect(rewriteIssueLinks(t, "markeye", "especia", map)).toBe(t);
    expect(rewriteIssueLinks(null, "markeye", "especia", map)).toBeNull();
  });

  it("adds the copy's title to the link address, so Linear shows the title", () => {
    const titled = new Map([
      ["ESP-4", { identifier: "ESP-14", title: "T01 Repo setup (Node.js 20)" }],
    ]);
    expect(
      rewriteIssueLinks(
        "[ESP-4](https://linear.app/markeye/issue/ESP-4/x) and https://linear.app/markeye/issue/ESP-4",
        "markeye",
        "especia",
        titled,
      ),
    ).toBe(
      "[ESP-14](https://linear.app/especia/issue/ESP-14/t01-repo-setup-nodejs-20) and https://linear.app/especia/issue/ESP-14/t01-repo-setup-nodejs-20",
    );
  });

  it("makes Linear style slugs", () => {
    expect(issueSlug("T27 GSTR-1, 2B and 3B readers")).toBe("t27-gstr-1-2b-and-3b-readers");
    expect(issueSlug("Update checkout action in the sync job (Node.js 20 warning)")).toBe(
      "update-checkout-action-in-the-sync-job-nodejs-20-warning",
    );
    expect(issueSlug("???")).toBe("");
    expect(issueSlug("a ".repeat(60)).length).toBeLessThanOrEqual(80);
    expect(issueSlug("a ".repeat(60)).endsWith("-")).toBe(false);
  });

  it("lists linked identifiers once", () => {
    expect(
      linkedIdentifiers(
        "[ESP-4](https://linear.app/markeye/issue/ESP-4) https://linear.app/markeye/issue/esp-4",
        "markeye",
      ),
    ).toEqual(["ESP-4"]);
  });
});
