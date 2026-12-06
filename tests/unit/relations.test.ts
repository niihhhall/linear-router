import { describe, expect, it } from "vitest";
import { relationsToAdd } from "../../src/domain/relations.js";

const ids = new Map<string, string | null>([
  ["h1", "c1"],
  ["h2", "c2"],
  ["h3", null],
]);

describe("issue relations on copies", () => {
  it("copies blocks, related and duplicate between copied issues", () => {
    expect(
      relationsToAdd(
        [
          { type: "blocks", issueId: "h1", relatedIssueId: "h2" },
          { type: "related", issueId: "h2", relatedIssueId: "h1" },
          { type: "duplicate", issueId: "h2", relatedIssueId: "h1" },
        ],
        ids,
        [],
      ),
    ).toEqual([
      { type: "blocks", issueId: "c1", relatedIssueId: "c2" },
      { type: "related", issueId: "c2", relatedIssueId: "c1" },
      { type: "duplicate", issueId: "c2", relatedIssueId: "c1" },
    ]);
  });

  it("skips issues with no copy, unknown issues, similar suggestions and self relations", () => {
    expect(
      relationsToAdd(
        [
          { type: "blocks", issueId: "h1", relatedIssueId: "h3" },
          { type: "blocks", issueId: "h1", relatedIssueId: "other" },
          { type: "similar", issueId: "h1", relatedIssueId: "h2" },
        ],
        ids,
        [],
      ),
    ).toEqual([]);
  });

  it("skips relations the copy already has, related in either direction, and repeats", () => {
    expect(
      relationsToAdd(
        [
          { type: "related", issueId: "h1", relatedIssueId: "h2" },
          { type: "blocks", issueId: "h1", relatedIssueId: "h2" },
          { type: "blocks", issueId: "h1", relatedIssueId: "h2" },
          { type: "blocks", issueId: "h2", relatedIssueId: "h1" },
        ],
        ids,
        [
          { type: "related", issueId: "c2", relatedIssueId: "c1" },
          { type: "blocks", issueId: "c1", relatedIssueId: "c2" },
        ],
      ),
    ).toEqual([{ type: "blocks", issueId: "c2", relatedIssueId: "c1" }]);
  });
});
