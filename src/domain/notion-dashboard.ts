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
  summary?: string | null;
}): NotionBlock[] {
  const blocks: NotionBlock[] = [];
  if (input.summary) blocks.push(callout("💡", input.summary, "blue_background"));
  if (input.description?.trim()) {
    blocks.push(toggleHeading(3, "📝 Details", markdownBlocks(input.description, 60)));
  }
  const recent = input.comments.slice(-20);
  if (recent.length > 0) {
    const items: NotionBlock[] = [];
    if (input.comments.length > recent.length) {
      items.push(paragraph(note("Older comments are in Linear."), { color: "gray" }));
    }
    for (const c of recent) {
      const who = note(`${c.author?.trim() || "Team member"} · ${plainDate(c.at)}`);
      items.push({
        object: "block",
        type: "callout",
        callout: {
          rich_text: [
            ...richText(who, { bold: true }),
            ...richText(`\n${c.body.trim().slice(0, 1800)}`),
          ].slice(0, 100),
          icon: { type: "emoji", emoji: "💬" },
          color: "gray_background",
        },
      });
    }
    blocks.push(toggleHeading(3, note(`💬 Comments (${input.comments.length})`), items));
  }
  if (input.linearUrl) {
    blocks.push(
      divider(),
      paragraph(`[↗ Open the full technical detail in Linear](${input.linearUrl})`, {
        color: "gray",
      }),
    );
  }
  return blocks.slice(0, 100);
}

/** A callout block: an emoji, text, and a Notion color such as `blue_background`. */
export function callout(icon: string, text: string, color = "default"): NotionBlock {
  return {
    object: "block",
    type: "callout",
    callout: { rich_text: richText(text), icon: { type: "emoji", emoji: icon }, color },
  };
}

export const divider = (): NotionBlock => ({ object: "block", type: "divider", divider: {} });

/** A heading that opens and closes (collapsible), holding `children`. */
export function toggleHeading(
  level: 2 | 3,
  text: string,
  children: NotionBlock[],
  color = "default",
): NotionBlock {
  const type = `heading_${level}`;
  return {
    object: "block",
    type,
    [type]: {
      rich_text: richText(text),
      is_toggleable: true,
      color,
      children:
        children.length > 0 ? children.slice(0, 100) : [paragraph(note("Nothing here yet."))],
    },
  };
}

/** A text progress bar, for example `▰▰▰▱▱▱▱▱▱▱ 30%`. */
export function progressBar(done: number, total: number, width = 10): string {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const filled = Math.min(width, Math.round((pct / 100) * width));
  return `${"▰".repeat(filled)}${"▱".repeat(width - filled)} ${pct}%`;
}

/** A simple table with a header row. Cells are plain text. */
export function table(header: string[], rows: string[][]): NotionBlock {
  const cells = (r: string[]) => r.map((c) => richText(c));
  return {
    object: "block",
    type: "table",
    table: {
      table_width: header.length,
      has_column_header: true,
      has_row_header: false,
      children: [header, ...rows].slice(0, 100).map((r) => ({
        object: "block",
        type: "table_row",
        table_row: { cells: cells(r) },
      })),
    },
  };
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

const HEALTH: Record<string, { icon: string; words: string; color: string }> = {
  onTrack: { icon: "🟢", words: "On track", color: "green_background" },
  atRisk: { icon: "🟡", words: "At risk", color: "yellow_background" },
  offTrack: { icon: "🔴", words: "Off track", color: "red_background" },
  none: { icon: "⚪", words: "No update yet", color: "gray_background" },
};

/** A KPI card: a callout with an emoji, a big value and a small grey label. */
function kpi(icon: string, value: string, label: string, color: string): NotionBlock {
  return {
    object: "block",
    type: "column",
    column: {
      children: [
        {
          object: "block",
          type: "callout",
          callout: {
            rich_text: [
              ...richText(note(value), { bold: true }),
              ...richText(note(`\n${label}`), { color: "gray" }),
            ],
            icon: { type: "emoji", emoji: icon },
            color,
          },
        },
      ],
    },
  };
}

/**
 * The dashboard, rebuilt on every change, in two parts: `top` goes right after the intro (KPI cards
 * and the progress bar), `sections` go after the charts (collapsible sections, then the heading of
 * the work board, which itself stays in place below).
 */
export function dashboardBlocks(d: DashboardInput): {
  top: NotionBlock[];
  sections: NotionBlock[];
} {
  const h = HEALTH[d.health ?? "none"] ?? {
    icon: "⚪",
    words: "No update yet",
    color: "gray_background",
  };
  const { total, done, inProgress } = d.counts;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const top: NotionBlock[] = [
    {
      object: "block",
      type: "column_list",
      column_list: {
        children: [
          kpi(h.icon, h.words, "Project health", h.color),
          kpi("✅", `${done} of ${total}`, `Tasks done · ${pct}%`, "green_background"),
          kpi("⚡", String(inProgress), "In progress now", "yellow_background"),
          kpi(
            "🎯",
            d.targetDate ? plainDate(d.targetDate) : "Not set",
            "Target date",
            "blue_background",
          ),
        ],
      },
    },
    paragraph(note(`Overall progress   ${progressBar(done, total, 20)}`), { bold: true }),
    paragraph(
      note(
        `Stage: ${d.projectStatus}${d.lastChange ? ` · Last change ${plainDate(d.lastChange)}` : ""}`,
      ),
      { color: "gray" },
    ),
    divider(),
    heading(2, "📊 Overview"),
  ];

  const needs: NotionBlock[] =
    d.needsInput.length === 0
      ? [callout("🎉", note("Nothing is waiting on you right now."), "green_background")]
      : d.needsInput.slice(0, 20).map((n) => ({
          object: "block",
          type: "callout",
          callout: {
            rich_text: n.url
              ? richText(`[${n.title.replace(/[[\]]/g, "")}](${n.url})`)
              : richText(n.title),
            icon: { type: "emoji", emoji: "🙋" },
            color: "orange_background",
          },
        }));

  const update: NotionBlock[] = d.latestUpdate
    ? [
        callout(
          h.icon,
          note(
            `${h.words} · posted by ${d.latestUpdate.author?.trim() || "the team"} on ${plainDate(d.latestUpdate.at)}`,
          ),
          h.color,
        ),
        ...markdownBlocks(d.latestUpdate.body, 60),
      ]
    : [paragraph(note("No update yet."))];

  const stages: NotionBlock[] =
    d.stages.length === 0
      ? [paragraph(note("No stages yet."))]
      : [
          table(
            ["Stage", "Progress", "Done", "Target"],
            d.stages.map((s) => [
              s.name,
              progressBar(s.done, s.total),
              note(`${s.done} of ${s.total}`),
              s.targetDate ? plainDate(s.targetDate) : "",
            ]),
          ),
        ];

  const recent: NotionBlock[] =
    d.recent.length === 0
      ? [paragraph(note("No changes yet."))]
      : [
          table(
            ["Task", "Status", "When"],
            d.recent
              .slice(0, 10)
              .map((r) => [r.title, `${COLUMN_EMOJI[r.column]} ${r.column}`, plainDate(r.at)]),
          ),
        ];

  const sections: NotionBlock[] = [
    divider(),
    toggleHeading(2, note(`🙋 Needs your input (${d.needsInput.length})`), needs),
    toggleHeading(2, "📣 Latest update", update),
    toggleHeading(2, note(`🧭 Stages (${d.stages.length})`), stages),
    toggleHeading(2, "🕒 Recent changes", recent),
    divider(),
    heading(2, "📋 Work board"),
    paragraph(
      note(
        "Every task, grouped by status like the team's board. Switch tabs for stages, a table or a calendar. Open a card for details and comments. The team's tracker is the source, so a card moved here goes back on its next update.",
      ),
      { color: "gray" },
    ),
  ];
  return { top, sections };
}

const COLUMN_EMOJI: Record<BoardColumn, string> = {
  Backlog: "⚪",
  "To do": "🔵",
  "In progress": "🟡",
  Done: "🟢",
  Canceled: "🔴",
};

/** The first block of a dashboard page; it stays, the router's sections follow it. */
export const DASHBOARD_INTRO = note(
  "Live project status. This page updates by itself whenever the team changes something.",
);

/** Cover image of a dashboard page (one of Notion's own gradients). */
export const DASHBOARD_COVER = "https://www.notion.so/images/page-cover/gradients_8.png";

/** One chart widget of the Overview dashboard. */
export interface ChartWidget {
  name: string;
  type: "chart";
  configuration: Record<string, unknown>;
  filter?: Record<string, unknown>;
}

/** The Overview charts: four numbers, status donut, stage columns stacked by status, priority bars. */
export function chartWidgets(ids: Record<string, string>): ChartWidget[] {
  const id = (name: string) => ids[name] ?? name;
  const by = (name: string) => ({
    type: "select",
    property_id: id(name),
    sort: { type: "manual" },
    hide_empty_groups: true,
  });
  const count = { aggregator: "count" };
  const number = (name: string, filter?: Record<string, unknown>): ChartWidget => ({
    name,
    type: "chart",
    configuration: { type: "chart", chart_type: "number", value: count },
    ...(filter ? { filter } : {}),
  });
  const status = (s: string) => ({ property: "Status", select: { equals: s } });
  return [
    number("Total tasks", { property: "Status", select: { does_not_equal: "Canceled" } }),
    number("Done", status("Done")),
    number("In progress", status("In progress")),
    number("Needs your input", { property: "Needs your input", checkbox: { equals: true } }),
    {
      name: "Tasks by status",
      type: "chart",
      configuration: {
        type: "chart",
        chart_type: "donut",
        x_axis: by("Status"),
        y_axis: count,
        color_theme: "colorful",
        donut_labels: "name_and_value",
        legend_position: "side",
        height: "medium",
      },
    },
    {
      name: "Progress by stage",
      type: "chart",
      configuration: {
        type: "chart",
        chart_type: "column",
        x_axis: by("Stage"),
        y_axis: count,
        stack_by: by("Status"),
        color_theme: "colorful",
        show_data_labels: true,
        legend_position: "bottom",
        height: "medium",
      },
    },
    {
      name: "Tasks by priority",
      type: "chart",
      configuration: {
        type: "chart",
        chart_type: "bar",
        x_axis: by("Priority"),
        y_axis: count,
        color_theme: "orange",
        color_by_value: true,
        show_data_labels: true,
        height: "small",
      },
    },
  ];
}

/** Extra tabs on the work board after Board: by stage, all tasks, and a calendar by due date. */
export function extraBoardTabs(
  ids: Record<string, string>,
): { name: string; type: string; configuration: Record<string, unknown> }[] {
  const id = (name: string) => ids[name] ?? name;
  const shown = ["Status", "Priority", "Stage", "Due", "Needs your input"];
  const props = Object.keys(ids).map((name) => ({
    property_id: id(name),
    visible: name === "Name" || shown.includes(name),
  }));
  return [
    {
      name: "By stage",
      type: "board",
      configuration: {
        type: "board",
        group_by: { type: "select", property_id: id("Stage"), sort: { type: "manual" } },
        properties: props,
        card_layout: "list",
      },
    },
    { name: "All tasks", type: "table", configuration: { type: "table", properties: props } },
    {
      name: "Calendar",
      type: "calendar",
      configuration: { type: "calendar", date_property_id: id("Due"), properties: props },
    },
  ];
}

export function contentHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
