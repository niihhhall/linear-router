import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const text = readFileSync("templates/client-mirror.yml", "utf8");
const workflow = parse(text) as {
  on: { push: { branches: string[] } };
  permissions: Record<string, string>;
  jobs: { copy: { steps: { name: string; run?: string; uses?: string }[] } };
};

describe("client GitHub copy workflow (T20, R24)", () => {
  it("runs on a push to main with read only repo permissions", () => {
    expect(workflow.on.push.branches).toEqual(["main"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  it("pushes main to the client repo and never force pushes", () => {
    const pushes = workflow.jobs.copy.steps
      .flatMap((s) => (s.run ?? "").split("\n"))
      .filter((line) => line.includes("git push"));
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toContain(
      ["git push ", '"git@github.com:$', '{CLIENT_REPO}.git" ', '"HEAD:refs/heads/main"'].join(""),
    );
    expect(pushes[0]).not.toMatch(/--force|\s-f\b|\+HEAD|--mirror|--delete/);
  });

  it("checks its settings first and removes the key at the end", () => {
    const steps = workflow.jobs.copy.steps;
    expect(steps[0]?.name).toBe("Check the settings");
    expect(steps.at(-1)?.run).toContain("rm -f ~/.ssh/client_deploy");
  });
});
