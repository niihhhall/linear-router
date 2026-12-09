/**
 * Field mapping from a hub issue to its client mirror (R8). Pure: no Linear calls.
 *
 * Title and description are copied as they are (the operator's own text is never rewritten). The
 * state keeps its meaning: the same name and type in the client team, else the first state of the
 * same type. Labels go by name, never `internal` or `client:*`; missing ones are listed so the
 * caller can create them. Assignee by email only when that person is a client member. The hash
 * names the result, so an unchanged issue is never written again.
 */

import { createHash } from "node:crypto";
import { MappingError } from "./errors.js";
import { TEXT_RULES } from "./issue-links.js";
import { hasLabel } from "./link-plan.js";

export interface HubIssue {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  /** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  priority: number;
  estimate: number | null;
  /** `YYYY-MM-DD`. */
  dueDate: string | null;
  state: { name: string; type: string };
  labelNames: string[];
  assigneeEmail: string | null;
  parentId: string | null;
  projectId: string | null;
  /** The issue's project milestone name (client dashboards). Set by the Linear service. */
  milestoneName?: string | null;
  /** The issue's team. Set by the Linear service; needed to pick a state when writing back (T11). */
  teamId?: string;
  /** The issue's cycle (T23). Set by the Linear service; null when in no cycle. */
  cycle?: IssueCycle | null;
  updatedAt: string;
  archivedAt: string | null;
  trashed: boolean;
}

export interface ClientState {
  id: string;
  name: string;
  type: string;
  position: number;
}

export interface ClientContext {
  states: ClientState[];
  labels: { id: string; name: string }[];
  /** False when the client team does not use estimates; the estimate is then left out. */
  usesEstimates: boolean;
  members: { id: string; email: string }[];
}

export interface IssueWrite {
  title: string;
  description: string | null;
  priority: number;
  estimate?: number | null;
  dueDate: string | null;
  stateId: string;
  /** Labels that already exist in the client team. */
  labelIds: string[];
  assigneeId: string | null;
  parentId: string | null;
  /** Client team cycle (T23). Left out when the client team has no cycles. */
  cycleId?: string | null;
}

export interface IssueCycle {
  id: string;
  name: string | null;
  number: number;
  startsAt: string;
  endsAt: string;
}

export interface MappedIssue {
  write: IssueWrite;
  /** Label names to create in the client team first; their ids then join `labelIds`. */
  missingLabels: string[];
  /** Every label name the copy should carry (internal and `client:` labels left out). */
  labelNames: string[];
  /** SHA-256 of the result, for change detection and the echo guard (R13). */
  hash: string;
}

const CLIENT_LABEL = /^client:/i;

const byPosition = (a: ClientState, b: ClientState) => a.position - b.position;

/** The state of the same name and type in a team, else the first of the same type (both ways). */
export function pickState(
  hubState: { name: string; type: string },
  states: readonly ClientState[],
): string {
  const sameType = states.filter((s) => s.type === hubState.type).sort(byPosition);
  const sameName = sameType.find((s) => s.name.toLowerCase() === hubState.name.toLowerCase());
  const chosen = sameName ?? sameType[0];
  if (!chosen) {
    throw new MappingError(`the client team has no workflow state of type ${hubState.type}`);
  }
  return chosen.id;
}

/** The first canceled state of the client team, for removed or internal issues (R10, R11). */
export function cancelStateId(ctx: ClientContext): string {
  const canceled = ctx.states.filter((s) => s.type === "canceled").sort(byPosition)[0];
  if (!canceled) throw new MappingError("the client team has no canceled workflow state");
  return canceled.id;
}

export function mapIssue(
  issue: HubIssue,
  ctx: ClientContext,
  options: {
    internalLabel: string;
    parentClientId: string | null;
    /** Client cycle id (T23): null for no cycle, undefined when the client team has no cycles. */
    cycleClientId?: string | null;
  },
): MappedIssue {
  const wanted: string[] = [];
  for (const name of issue.labelNames) {
    if (hasLabel([name], options.internalLabel) || CLIENT_LABEL.test(name.trim())) continue;
    if (!wanted.some((w) => w.toLowerCase() === name.toLowerCase())) wanted.push(name);
  }
  const labelIds: string[] = [];
  const missingLabels: string[] = [];
  for (const name of wanted) {
    const found = ctx.labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (found) labelIds.push(found.id);
    else missingLabels.push(name);
  }

  const email = issue.assigneeEmail?.toLowerCase() ?? null;
  const assigneeId =
    email === null ? null : (ctx.members.find((m) => m.email.toLowerCase() === email)?.id ?? null);

  const write: IssueWrite = {
    title: issue.title,
    description: issue.description,
    priority: issue.priority,
    dueDate: issue.dueDate,
    stateId: pickState(issue.state, ctx.states),
    labelIds,
    assigneeId,
    parentId: options.parentClientId,
  };
  if (ctx.usesEstimates) write.estimate = issue.estimate;
  if (options.cycleClientId !== undefined) write.cycleId = options.cycleClientId;

  const mapped = { write, missingLabels, labelNames: wanted, hash: "" };
  mapped.hash = mappedHash(mapped, []);
  return mapped;
}

/**
 * The content hash of a copy. `unapplied` names the wanted labels the copy still lacks because
 * the client team forbids label creation: then the saved hash differs from the next run's, so the
 * copy is written again (and gets the label once it exists) instead of being skipped as up to date.
 */
export function mappedHash(
  mapped: Pick<MappedIssue, "write" | "labelNames">,
  unapplied: readonly string[],
): string {
  const { write } = mapped;
  return createHash("sha256")
    .update(
      JSON.stringify({
        rules: TEXT_RULES,
        ...(write.cycleId !== undefined ? { cycleId: write.cycleId } : {}),
        title: write.title,
        description: write.description,
        priority: write.priority,
        estimate: write.estimate ?? null,
        dueDate: write.dueDate,
        stateId: write.stateId,
        labels: mapped.labelNames.map((n) => n.toLowerCase()).sort(),
        ...(unapplied.length > 0
          ? { unapplied: unapplied.map((n) => n.toLowerCase()).sort() }
          : {}),
        assigneeId: write.assigneeId,
        parentId: write.parentId,
      }),
    )
    .digest("hex");
}
