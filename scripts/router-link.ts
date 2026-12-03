/**
 * Operator command for links (R5, R6, R28). Run: `pnpm router:link <command>`.
 *
 *   preview --dry-run --hub <id or name> --client <slug> [--client-project <id or name>] [--team <KEY>]
 *       Shows the plan. Needs no database. Stores and writes nothing.
 *   propose --hub <id or name> --client <slug> [--client-project <id or name>] [--team <KEY>]
 *       Saves a proposed link and shows its plan. No Linear writes.
 *   preview <link id>
 *       Shows the current plan of a link.
 *   confirm <link id> --plan <hash>
 *       Runs the plan you saw. Stops if the plan changed.
 *
 * Prints ids, issue numbers and titles for the operator. Never prints secrets or tokens.
 */

import { pathToFileURL } from "node:url";
import { recordWorkspaces } from "../src/actions/bootstrap.js";
import {
  confirmLink,
  dryRunPlan,
  type LinkDeps,
  previewLink,
  proposeLink,
  resolveProjectId,
} from "../src/actions/link.js";
import { ConfigError, RouterError } from "../src/domain/errors.js";
import type { MatchPlan } from "../src/domain/link-plan.js";
import { loadConfig } from "../src/services/config.js";
import { createJsonLog } from "../src/services/json-log.js";
import { createLinearPorts } from "../src/services/linear.js";
import { createPostgresStore } from "../src/services/postgres-store.js";

const USAGE = [
  "usage:",
  "  pnpm router:link preview --dry-run --hub <id or name> --client <slug> [--client-project <id or name>] [--team <KEY>]",
  "  pnpm router:link propose --hub <id or name> --client <slug> [--client-project <id or name>] [--team <KEY>]",
  "  pnpm router:link preview <link id>",
  "  pnpm router:link confirm <link id> --plan <hash>",
].join("\n");

interface Target {
  hub: string;
  client: string;
  clientProject?: string;
  team?: string;
}

export type LinkArgs =
  | ({ command: "propose" } & Target)
  | ({ command: "dry-run" } & Target)
  | { command: "preview"; linkId: string }
  | { command: "confirm"; linkId: string; planHash: string };

function readFlags(argv: string[]): { flags: Map<string, string | true>; positional: string[] } {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg.startsWith("--")) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags.set(arg.slice(2), next);
        i++;
      } else {
        flags.set(arg.slice(2), true);
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function need(flags: Map<string, string | true>, name: string): string {
  const value = flags.get(name);
  if (typeof value !== "string" || value.trim() === "")
    throw new ConfigError(`--${name} is needed\n${USAGE}`);
  return value.trim();
}

function target(flags: Map<string, string | true>): Target {
  const t: Target = { hub: need(flags, "hub"), client: need(flags, "client") };
  const clientProject = flags.get("client-project");
  if (typeof clientProject === "string") t.clientProject = clientProject.trim();
  const team = flags.get("team");
  if (typeof team === "string") t.team = team.trim();
  return t;
}

export function parseLinkArgs(argv: string[]): LinkArgs {
  const [command, ...rest] = argv;
  const { flags, positional } = readFlags(rest);
  if (command === "propose") return { command: "propose", ...target(flags) };
  if (command === "preview" && flags.get("dry-run") === true)
    return { command: "dry-run", ...target(flags) };
  if (command === "preview" && positional[0]) return { command: "preview", linkId: positional[0] };
  if (command === "confirm" && positional[0]) {
    return { command: "confirm", linkId: positional[0], planHash: need(flags, "plan") };
  }
  throw new ConfigError(USAGE);
}

export interface PlanView {
  mode: "new_project" | "existing_project";
  hubProjectName: string;
  clientProjectName: string | null;
  clientSlug: string;
  clientTeamKey: string;
  plan: MatchPlan;
  /** Null for a dry run. */
  linkId: string | null;
}

export function formatPlan(view: PlanView): string {
  const { plan } = view;
  const target =
    view.mode === "new_project"
      ? `a new project in team ${view.clientTeamKey}`
      : `"${view.clientProjectName}" (team ${view.clientTeamKey})`;
  const lines = [
    `Link plan: "${view.hubProjectName}" (hub) -> ${target} in workspace ${view.clientSlug}`,
    `Plan hash: ${plan.hash}`,
    "",
    `Matched pairs (joined, nothing changed): ${plan.matched.length}`,
    ...plan.matched.map((m) => `  ${m.hub.identifier} <-> ${m.client.identifier}  ${m.hub.title}`),
    `Hub only (copied to the client after you confirm): ${plan.hubOnly.length}`,
    ...plan.hubOnly.map((i) => `  ${i.identifier}  ${i.title}`),
    `Client only (stay in the client project): ${plan.clientOnly.length}`,
    ...plan.clientOnly.map((i) => `  ${i.identifier}  ${i.title}`),
    `Titles used more than once (wait for you): ${plan.duplicateTitles.length}`,
    ...plan.duplicateTitles.map(
      (d) =>
        `  "${d.title}": hub ${d.hub.map((i) => i.identifier).join(", ") || "none"}; client ${d.client.map((i) => i.identifier).join(", ") || "none"}`,
    ),
    `Skipped: hub ${plan.skipped.hubClosed} closed, ${plan.skipped.hubInternal} internal; client ${plan.skipped.clientClosed} closed, ${plan.skipped.clientInternal} internal`,
    "",
    view.linkId === null
      ? "Dry run: nothing was stored or written."
      : `To run this plan: pnpm router:link confirm ${view.linkId} --plan ${plan.hash}`,
  ];
  return lines.join("\n");
}

async function main(argv: string[]): Promise<void> {
  const args = parseLinkArgs(argv);
  const { registry, guardrails } = loadConfig();
  const ports = createLinearPorts(registry);
  const log = createJsonLog((line) => process.stderr.write(`${line}\n`));
  const readDeps = { registry, ports, guardrails, log };

  const resolveTarget = async (t: Target) => {
    const hubProjectId = await resolveProjectId(ports.forWorkspace(registry.hub().slug), t.hub);
    const input: {
      hubProjectId: string;
      clientSlug: string;
      clientProjectId?: string;
      clientTeamKey?: string;
    } = {
      hubProjectId,
      clientSlug: t.client,
    };
    if (t.clientProject !== undefined) {
      input.clientProjectId = await resolveProjectId(ports.forWorkspace(t.client), t.clientProject);
    }
    if (t.team !== undefined) input.clientTeamKey = t.team;
    return input;
  };

  if (args.command === "dry-run") {
    const result = await dryRunPlan(await resolveTarget(args), readDeps);
    console.log(formatPlan({ ...result, clientSlug: args.client, linkId: null }));
    return;
  }

  const databaseUrl = (process.env.DATABASE_URL ?? "").trim();
  if (databaseUrl === "")
    throw new ConfigError(
      "DATABASE_URL is empty or missing; use preview --dry-run without a database",
    );
  const store = createPostgresStore(databaseUrl, { max: 1 });
  try {
    const deps: LinkDeps = { ...readDeps, store };
    await recordWorkspaces({ registry, ports, store, log });
    if (args.command === "propose") {
      const p = await proposeLink(await resolveTarget(args), deps);
      console.log(formatPlan({ ...p, clientSlug: p.link.clientSlug, linkId: p.link.id }));
    } else if (args.command === "preview") {
      const p = await previewLink(args.linkId, deps);
      console.log(formatPlan({ ...p, clientSlug: p.link.clientSlug, linkId: p.link.id }));
    } else {
      const r = await confirmLink(
        args.linkId,
        { planHash: args.planHash, confirmedBy: "operator (cli)" },
        deps,
      );
      console.log(
        [
          `Link ${r.link.id} is ${r.link.status}.`,
          r.createdProjectId
            ? `Created client project ${r.createdProjectId}.`
            : "No project was created.",
          `Joined ${r.matched} matched issue(s). Queued ${r.queued} issue copy job(s) for the worker.`,
        ].join("\n"),
      );
    }
  } finally {
    await store.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    if (err instanceof RouterError) {
      console.error(`${err.code}: ${err.message}\nFix: ${err.fixLine}`);
    } else {
      console.error(`Error: ${err instanceof Error ? err.name : "unknown"}`);
    }
    process.exit(1);
  });
}
