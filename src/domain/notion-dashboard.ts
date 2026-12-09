/**
 * Client dashboards in Notion (Markeye to Notion only). Pure: what the client sees, in plain words.
 *
 * One dashboard page per linked hub project: an "At a glance" summary, what is waiting on the
 * client, the latest project update, stages (milestones), recent changes, and a work board (a
 * Notion database shown as a board, grouped by status like Linear). Technical fields (ids, labels,
 * estimates, cycles, relations, code links) stay in Linear; each card links to its Linear copy.
 * Every number is counted from Linear, never made up. Router text passes the dash rule (style.md);
 * the operator's own text is copied as written.
 */

import { createHash } from "node:crypto";
import {
  bullet,
  heading,
  markdownBlocks,
  type NotionBlock,
  type NotionProperties,
  paragraph,
  richText,
} from "./notion-blocks.js";
import { assertNoDashes, cleanDashes } from "./text.js";

/** Board columns, in Linear's order. */
export const BOARD_COLUMNS = ["Backlog", "To do", "In progress", "Done", "Canceled"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

const COLUMN_COLORS: Record<BoardColumn, string> = {
  Backlog: "gray",
  "To do": "default",
  "In progress": "yellow",
  Done: "green",
  Canceled: "red",
};
const PRIORITIES = ["Urgent", "High", "Medium", "Low", "No priority"] as const;
const PRIORITY_COLORS = ["red", "orange", "yellow", "blue", "gray"];

/** Linear state type to the board column. */
export function columnOf(stateType: string): BoardColumn {
  switch (stateType) {
    case "started":
      return "In progress";
    case "unstarted":
      return "To do";
    case "completed":
      return "Done";
    case "canceled":
    case "duplicate":
      return "Canceled";
    default:
      return "Backlog";
  }
}

/** Linear priority (0 none, 1 urgent ... 4 low) to its name. */
export function priorityName(priority: number): (typeof PRIORITIES)[number] {
  return PRIORITIES[priority >= 1 && priority <= 4 ? priority - 1 : 4] ?? "No priority";
}

/** The line of a description that starts with `Client:`, without the prefix; null when none. */
export function clientSummary(description: string | null): string | null {
  for (const line of (description ?? "").split(/\r?\n/)) {
    const m = /^\s*client:\s*(.+)$/i.exec(line);
    if (m?.[1]?.trim()) return m[1].trim().slice(0, 2000);
  }
  return null;
}

/** Notion select names cannot hold commas. */
const selectName = (name: string) =>
  name.replace(/,/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);

const note = (text: string): string => {
  const clean = cleanDashes(text);
  assertNoDashes(clean);
  return clean;
};

/** `2026-12-06` or an ISO time to `6 Dec 2026` (UTC). */
export function plainDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00.000Z` : iso);
  if (Number.isNaN(d.getTime())) return "";
  const m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d.getUTCDate()} ${m[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** The work board database schema. */
export function workItemsSchema(): Record<string, unknown> {
  const options = (names: readonly string[], colors: readonly string[]) => ({
    options: names.map((name, i) => ({ name, color: colors[i] ?? "default" })),
  });
  return {
    Name: { title: {} },
    Status: {
      select: options(
        BOARD_COLUMNS,
        BOARD_COLUMNS.map((c) => COLUMN_COLORS[c]),
      ),
    },
    Priority: { select: options(PRIORITIES, PRIORITY_COLORS) },
    Stage: { select: { options: [] } },
    Due: { date: {} },
    "Needs your input": { checkbox: {} },
    Summary: { rich_text: {} },
    "Open in Linear": { url: {} },
    Updated: { date: {} },
  };
}

/** The board view: columns by Status in Linear's order, cards show stage, priority and due date. */
export function boardViewConfiguration(
  propertyIds: Record<string, string>,
): Record<string, unknown> {
  const id = (name: string) => propertyIds[name] ?? name;
  const shown = ["Stage", "Priority", "Due", "Needs your input", "Summary"];
  return {
    type: "board",
    group_by: {
      type: "select",
      property_id: id("Status"),
      sort: { type: "manual" },
      hide_empty_groups: false,
    },
    properties: Object.keys(propertyIds).map((name) => ({
      property_id: id(name),
      visible: name === "Name" || shown.includes(name),
    })),
    card_layout: "list",
  };
}

export interface CardInput {
  title: string;
  column: BoardColumn;
  priority: number;
  stage: string | null;
  due: string | null;
  needsInput: boolean;
  summary: string | null;
  linearUrl: string | null;
  updatedAt: string;
}

export function cardProperties(card: CardInput): NotionProperties {
  return {
    Name: { title: richText(card.title.slice(0, 2000)) },
    Status: { select: { name: card.column } },
    Priority: { select: { name: priorityName(card.priority) } },
    Stage: { select: card.stage ? { name: selectName(card.stage) } : null },
    Due: { date: card.due ? { start: card.due } : null },
    "Needs your input": { checkbox: card.needsInput },
    Summary: { rich_text: card.summary ? richText(card.summary) : [] },
    "Open in Linear": { url: card.linearUrl },
    Updated: { date: { start: card.updatedAt } },
  };
}

/** Properties of a card whose issue is no longer shared (deleted, moved out or internal). */
export function removedCardProperties(updatedAt: string): NotionProperties {
  return {
    Name: { title: richText(note("Removed item")) },
    Status: { select: { name: "Canceled" } },
    Stage: { select: null },
    Due: { date: null },
    "Needs your input": { checkbox: false },
    Summary: { rich_text: [] },
    "Open in Linear": { url: null },
    Updated: { date: { start: updatedAt } },
  };
}

export const REMOVED_CARD_NOTE = note("This item is no longer part of the shared project.");

export interface CardComment {
  author: string | null;
  at: string;
  body: string;
}

/** The inside of a card: description, comments, and the link to Linear. */
export function cardBody(input: {
  description: string | null;
  comments: CardComment[];
  linearUrl: string | null;
}): NotionBlock[] {
  const blocks: NotionBlock[] = [];
  if (input.description?.trim()) {
    blocks.push(heading(3, "Details"), ...markdownBlocks(input.description, 50));
  }
  const recent = input.comments.slice(-15);
  if (recent.length > 0) {
    blocks.push(heading(3, "Comments"));
    if (input.comments.length > recent.length) {
      blocks.push(paragraph(note("Older comments are in Linear."), { color: "gray" }));
    }
    for (const c of recent) {
      blocks.push(
        paragraph(note(`${c.author?.trim() || "Team member"}, ${plainDate(c.at)}`), {
          bold: true,
        }),
        ...markdownBlocks(c.body, 8),
      );
    }
  }
  if (input.linearUrl) {
    blocks.push(
      paragraph(`[Full technical detail in Linear](${input.linearUrl})`, { color: "gray" }),
    );
  }
  return blocks.slice(0, 100);
}

export interface DashboardInput {
  title: string;
  /** Health of the latest project update, or null when there is none. */
  health: "onTrack" | "atRisk" | "offTrack" | null;
  projectStatus: string;
  targetDate: string | null;
  counts: { total: number; done: number; inProgress: number };
  needsInput: { title: string; url: string | null }[];
  latestUpdate: { author: string | null; at: string; body: string } | null;
  stages: { name: string; done: number; total: number; targetDate: string | null }[];
  recent: { title: string; column: BoardColumn; at: string }[];
  lastChange: string | null;
}

const HEALTH: Record<string, { icon: string; words: string }> = {
  onTrack: { icon: "🟢", words: "On track" },
  atRisk: { icon: "🟡", words: "At risk" },
  offTrack: { icon: "🔴", words: "Off track" },
  none: { icon: "⚪", words: "No status update yet" },
};

/** The dashboard sections above the work board, rebuilt on every change. */
export function dashboardBlocks(d: DashboardInput): NotionBlock[] {
  const h = HEALTH[d.health ?? "none"] ?? { icon: "⚪", words: "No status update yet" };
  const { total, done, inProgress } = d.counts;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const glance = [
    `${h.words}.`,
    total > 0
      ? `${done} of ${total} tasks done (${pct}%), ${inProgress} in progress.`
      : "No tasks yet.",
    d.targetDate ? `Target date: ${plainDate(d.targetDate)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const blocks: NotionBlock[] = [
    heading(2, "At a glance"),
    {
      object: "block",
      type: "callout",
      callout: { rich_text: richText(note(glance)), icon: { type: "emoji", emoji: h.icon } },
    },
    paragraph(
      note(
        `Project stage: ${d.projectStatus}.${d.lastChange ? ` Last change: ${plainDate(d.lastChange)}.` : ""}`,
      ),
      { color: "gray" },
    ),
    heading(2, "Needs your input"),
  ];
  if (d.needsInput.length === 0) {
    blocks.push(paragraph(note("Nothing is waiting on you right now.")));
  } else {
    for (const n of d.needsInput.slice(0, 15)) {
      blocks.push(
        bullet(
          n.url ? richText(`[${n.title.replace(/[[\]]/g, "")}](${n.url})`) : richText(n.title),
        ),
      );
    }
  }
  blocks.push(heading(2, "Latest update"));
  if (d.latestUpdate) {
    blocks.push(
      paragraph(
        note(
          `Posted by ${d.latestUpdate.author?.trim() || "the team"} on ${plainDate(d.latestUpdate.at)}`,
        ),
        { color: "gray" },
      ),
      ...markdownBlocks(d.latestUpdate.body, 40),
    );
  } else {
    blocks.push(paragraph(note("No update yet.")));
  }
  blocks.push(heading(2, "Stages"));
  if (d.stages.length === 0) blocks.push(paragraph(note("No stages yet.")));
  for (const s of d.stages) {
    const target = s.targetDate ? `, target ${plainDate(s.targetDate)}` : "";
    blocks.push(bullet(richText(note(`${s.name}: ${s.done} of ${s.total} done${target}`))));
  }
  blocks.push(heading(2, "Recent changes"));
  if (d.recent.length === 0) blocks.push(paragraph(note("No changes yet.")));
  for (const r of d.recent.slice(0, 8)) {
    blocks.push(bullet(richText(note(`${r.column}: ${r.title}, ${plainDate(r.at)}`))));
  }
  blocks.push(
    heading(2, "Work board"),
    paragraph(
      note(
        "Every task, grouped by status like the team's board. Open a card for its details and comments. Changes come from the team's tracker; moving a card here is not saved.",
      ),
      { color: "gray" },
    ),
  );
  return blocks;
}

/** The first block of a dashboard page; it stays, the sections above the board follow it. */
export const DASHBOARD_INTRO = note(
  "Live project status. This page updates by itself whenever the team changes something.",
);

export function contentHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
