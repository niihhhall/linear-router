/**
 * Client dashboards in Notion (Markeye to Notion only, operator 2026-12-09).
 *
 * For each active link: one dashboard page under the operator's parent page, with the summary
 * sections and a work board database (board view grouped by status, like Linear). Every hub issue
 * of the linked project is one card; its inside holds the description and comments. Source of
 * truth is always Markeye; Notion changes never go back.
 *
 * Privacy as for the Linear copy: an `internal` issue or `[internal]` comment never reaches Notion,
 * and a card whose issue turns internal, is deleted or leaves the project is blanked to "Removed
 * item" (never deleted). Writes happen only when the content hash changed. Only blocks the router
 * wrote itself (card insides, summary sections) are ever moved to the Notion trash, to rewrite them.
 */

import type { NotionPort } from "../adapters/notion-port.js";
import type { EntityMapping, Link } from "../adapters/store-port.js";
import { isInternalComment } from "../domain/comments.js";
import { GuardrailError } from "../domain/errors.js";
import { hasLabel } from "../domain/link-plan.js";
import type { HubIssue } from "../domain/mapping.js";
import { paragraph } from "../domain/notion-blocks.js";
import {
  boardViewConfiguration,
  callout,
  cardBody,
  cardProperties,
  chartWidgets,
  clientSummary,
  columnOf,
  contentHash,
  DASHBOARD_COVER,
  DASHBOARD_INTRO,
  type DashboardInput,
  dashboardBlocks,
  extraBoardTabs,
  REMOVED_CARD_NOTE,
  removedCardProperties,
  workItemsSchema,
} from "../domain/notion-dashboard.js";
import { issueUrlIn, linkTextFor } from "./link-text.js";
import { CANCELED_HASH, HUB_CLOSED_HASH, type NotionDeps, type SyncDeps } from "./sync-issue.js";

export type NotionOutcome =
  | "created"
  | "updated"
  | "unchanged"
  | "removed"
  | "skipped_internal"
  | "skipped_not_linked"
  | "skipped_off";

export interface NotionResult {
  outcome: NotionOutcome;
  writes: number;
}

/** The label that puts an issue in "Needs your input" on the dashboard. */
export const NEEDS_INPUT_LABEL = "Blocked";

interface DashboardState {
  pageId: string;
  url: string;
  introId: string;
  databaseId: string;
  dataSourceId: string;
  /** The charts block (a linked database with the Overview dashboard view); empty before the design. */
  chartsDbId: string;
  summaryHash: string | null;
}

const readState = (m: EntityMapping): DashboardState | null => {
  const f = m.lastFields ?? {};
  const s = (k: string) => (typeof f[k] === "string" ? (f[k] as string) : "");
  if (!s("introId") || !s("dataSourceId") || !s("databaseId")) return null;
  return {
    pageId: m.clientId,
    url: s("url"),
    introId: s("introId"),
    databaseId: s("databaseId"),
    dataSourceId: s("dataSourceId"),
    chartsDbId: s("chartsDbId"),
    summaryHash: s("summaryHash") || null,
  };
};

async function activeLink(linkId: string, deps: SyncDeps): Promise<Link | null> {
  const link = await deps.store.getLink(linkId);
  if (!link) throw new GuardrailError(`link ${linkId} does not exist`);
  if (link.status !== "active" || link.clientProjectId === null) return null;
  // Test mode: Notion dashboards only for links into test workspaces (R19).
  deps.registry.assertWriteAllowed(link.clientSlug);
  return link;
}

const logStep = (deps: SyncDeps, link: Link, jobId: string | undefined, step: string) =>
  deps.store.appendLog({ jobId: jobId ?? null, linkId: link.id, step, result: "ok" });

/** Finds or makes the dashboard page and its work board. */
export async function ensureDashboard(
  link: Link,
  notion: NotionDeps,
  deps: SyncDeps,
  jobId?: string,
): Promise<{ state: DashboardState; writes: number }> {
  const { store } = deps;
  const mapping = await store.findMappingByHubId(link.id, "notion_dashboard", link.hubProjectId);
  const known = mapping ? readState(mapping) : null;
  if (mapping && known) {
    const page = await notion.port.getPage(known.pageId);
    if (page && !page.gone) {
      if (known.chartsDbId) return { state: known, writes: 0 };
      // A dashboard made before the design: add cover, charts and tabs in place.
      const ids = await notion.port.getPropertyIds(known.dataSourceId);
      const state = await addDesign(link, notion, deps, known, ids, jobId);
      await saveState(link, deps, mapping, state);
      return { state, writes: 1 };
    }
    deps.log.warn("notion.dashboard_gone", { linkId: link.id });
  }
  const project = await deps.ports
    .forWorkspace(deps.registry.hub().slug)
    .getProject(link.hubProjectId);
  const title = project?.name ?? "Project status";
  const page = await notion.port.createPage({
    parent: { pageId: notion.parentPageId },
    properties: { title: { title: [{ type: "text", text: { content: title } }] } },
    icon: "📊",
    coverUrl: DASHBOARD_COVER,
    children: [callout("✨", DASHBOARD_INTRO, "gray_background")],
  });
  await logStep(deps, link, jobId, "notion.page.create");
  const intro = (await notion.port.listChildren(page.id))[0];
  if (!intro) throw new GuardrailError("the new dashboard page has no intro block");
  const db = await notion.port.createDatabase({
    parentPageId: page.id,
    title: "Work board",
    properties: workItemsSchema(),
  });
  await logStep(deps, link, jobId, "notion.database.create");
  await notion.port.createView({
    target: { databaseId: db.databaseId, first: true },
    dataSourceId: db.dataSourceId,
    name: "Board",
    type: "board",
    configuration: boardViewConfiguration(db.propertyIds),
  });
  await logStep(deps, link, jobId, "notion.view.create");
  const base: DashboardState = {
    pageId: page.id,
    url: page.url,
    introId: intro.id,
    databaseId: db.databaseId,
    dataSourceId: db.dataSourceId,
    chartsDbId: "",
    summaryHash: null,
  };
  const state = await addDesign(link, notion, deps, base, db.propertyIds, jobId, false);
  await saveState(link, deps, null, state);
  // Cards of an old (trashed) dashboard are made again: their mapping holds the old data source.
  deps.log.info("notion.dashboard_created", { linkId: link.id });
  return { state, writes: 4 };
}

/**
 * The premium layout pieces: page cover, extra work board tabs (by stage, all tasks, calendar),
 * and the charts block right after the intro (Overview dashboard with number, donut, column and
 * bar charts over the work board).
 */
async function addDesign(
  link: Link,
  notion: NotionDeps,
  deps: SyncDeps,
  state: DashboardState,
  ids: Record<string, string>,
  jobId: string | undefined,
  setCover = true,
): Promise<DashboardState> {
  const { port } = notion;
  if (setCover) await port.setPageLook(state.pageId, { icon: "📊", coverUrl: DASHBOARD_COVER });
  for (const tab of extraBoardTabs(ids)) {
    await port.createView({
      target: { databaseId: state.databaseId },
      dataSourceId: state.dataSourceId,
      ...tab,
    });
  }
  const charts = await port.createView({
    target: { pageId: state.pageId, afterBlockId: state.introId },
    dataSourceId: state.dataSourceId,
    name: "Overview",
    type: "dashboard",
  });
  for (const w of chartWidgets(ids)) {
    await port.createView({
      target: { dashboardViewId: charts.id },
      dataSourceId: state.dataSourceId,
      ...w,
    });
  }
  await logStep(deps, link, jobId, "notion.design.create");
  if (!charts.databaseId) throw new GuardrailError("Notion did not return the charts block id");
  return { ...state, chartsDbId: charts.databaseId, summaryHash: null };
}

async function saveState(
  link: Link,
  deps: SyncDeps,
  mapping: EntityMapping | null,
  state: DashboardState,
): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  await deps.store.saveMapping(
    mapping
      ? { ...mapping, lastWrittenAt: now, lastFields: { ...state } }
      : {
          linkId: link.id,
          entity: "notion_dashboard",
          hubId: link.hubProjectId,
          clientId: state.pageId,
          lastHash: null,
          lastWrittenAt: now,
          lastWrittenSide: "client",
          lastFields: { ...state },
        },
  );
}

/** Rewrites the inside of a page the router owns: trash its blocks, then write the new ones. */
async function replaceBody(port: NotionPort, pageId: string, blocks: ReturnType<typeof cardBody>) {
  // Only the router's own blocks: a note a person added to the card stays.
  for (const b of await port.listChildren(pageId)) if (b.byBot) await port.trashBlock(b.id);
  if (blocks.length > 0) await port.appendChildren(pageId, blocks);
}

/** One hub issue to its card on the client's dashboard. */
export async function syncNotionIssue(
  input: { linkId: string; hubIssueId: string; jobId?: string },
  deps: SyncDeps,
): Promise<NotionResult> {
  const notion = deps.notion;
  if (!notion) return { outcome: "skipped_off", writes: 0 };
  const link = await activeLink(input.linkId, deps);
  if (!link) return { outcome: "skipped_not_linked", writes: 0 };
  const { store, guardrails, log } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const hubPort = deps.ports.forWorkspace(deps.registry.hub().slug);
  const issue = await hubPort.getIssue(input.hubIssueId);
  const mapping = await store.findMappingByHubId(link.id, "notion_issue", input.hubIssueId);
  const done = (outcome: NotionOutcome, writes: number): NotionResult => {
    log.info("notion.issue", { linkId: link.id, hubIssueId: input.hubIssueId, outcome, writes });
    return { outcome, writes };
  };

  const internal = issue !== null && hasLabel(issue.labelNames, guardrails.internalLabel);
  const shared =
    issue !== null &&
    !issue.trashed &&
    issue.archivedAt === null &&
    issue.projectId === link.hubProjectId;
  if (!shared || internal) {
    if (!mapping) return done(internal ? "skipped_internal" : "skipped_not_linked", 0);
    const hash = contentHash({ removed: true });
    if (mapping.lastHash === hash) return done("unchanged", 0);
    await notion.port.updatePage(mapping.clientId, removedCardProperties(now.toISOString()));
    await replaceBody(notion.port, mapping.clientId, [paragraph(REMOVED_CARD_NOTE)]);
    await logStep(deps, link, input.jobId, "notion.card.remove");
    await store.saveMapping({ ...mapping, lastHash: hash, lastWrittenAt: now });
    return done("removed", 2);
  }

  const { state, writes: setup } = await ensureDashboard(link, notion, deps, input.jobId);
  const linearUrl = await clientCopyUrl(link, issue, deps);
  const description = await linkTextFor(issue.description, "hub", link, deps);
  const comments = [];
  for (const c of await hubPort.listIssueComments(issue.id)) {
    if (isInternalComment(c.body, guardrails.internalCommentPrefix)) continue;
    comments.push({
      author: c.authorName,
      at: c.createdAt ?? c.updatedAt,
      body: (await linkTextFor(c.body, "hub", link, deps)) ?? "",
    });
  }
  const card = cardOf(issue, description, linearUrl);
  const props = cardProperties(card);
  const body = cardBody({ description, comments, linearUrl, summary: card.summary });
  const hash = contentHash({ props, body });
  const sameDashboard = mapping?.lastFields?.dataSourceId === state.dataSourceId;
  if (mapping && sameDashboard && mapping.lastHash === hash) return done("unchanged", setup);

  if (!mapping || !sameDashboard) {
    const page = await notion.port.createPage({
      parent: { dataSourceId: state.dataSourceId },
      properties: props,
      children: body,
    });
    await logStep(deps, link, input.jobId, "notion.card.create");
    const fields = { dataSourceId: state.dataSourceId, bodyHash: contentHash(body) };
    // A card of a trashed dashboard keeps its mapping row; the new card takes its place.
    await store.saveMapping({
      linkId: link.id,
      entity: "notion_issue",
      hubId: issue.id,
      clientId: page.id,
      lastHash: hash,
      lastWrittenAt: now,
      lastWrittenSide: "client",
      lastFields: fields,
    });
    return done("created", setup + 1);
  }

  let writes = setup;
  await notion.port.updatePage(mapping.clientId, props);
  writes += 1;
  const bodyHash = contentHash(body);
  if (mapping.lastFields?.bodyHash !== bodyHash) {
    await replaceBody(notion.port, mapping.clientId, body);
    writes += 1;
  }
  await logStep(deps, link, input.jobId, "notion.card.update");
  await store.saveMapping({
    ...mapping,
    lastHash: hash,
    lastWrittenAt: now,
    lastFields: { dataSourceId: state.dataSourceId, bodyHash },
  });
  return done("updated", writes);
}

function cardOf(issue: HubIssue, description: string | null, linearUrl: string | null) {
  return {
    title: issue.title,
    column: columnOf(issue.state.type),
    priority: issue.priority,
    stage: issue.milestoneName ?? null,
    due: issue.dueDate,
    needsInput: hasLabel(issue.labelNames, NEEDS_INPUT_LABEL),
    summary: clientSummary(description),
    linearUrl,
    updatedAt: issue.updatedAt,
  };
}

/** The client's Linear copy of a hub issue (the workspace the client can open), or null. */
async function clientCopyUrl(link: Link, issue: HubIssue, deps: SyncDeps): Promise<string | null> {
  const m = await deps.store.findMappingByHubId(link.id, "issue", issue.id);
  if (!m || m.lastHash === CANCELED_HASH || m.lastHash === HUB_CLOSED_HASH) return null;
  const copy = await deps.ports.forWorkspace(link.clientSlug).getIssue(m.clientId);
  return copy ? issueUrlIn(deps, link.clientSlug, copy) : null;
}

/** Rebuilds the summary sections of the dashboard when their content changed. */
export async function refreshNotionDashboard(
  input: { linkId: string; jobId?: string },
  deps: SyncDeps,
): Promise<NotionResult> {
  const notion = deps.notion;
  if (!notion) return { outcome: "skipped_off", writes: 0 };
  const link = await activeLink(input.linkId, deps);
  if (!link) return { outcome: "skipped_not_linked", writes: 0 };
  const { store, guardrails, log } = deps;
  const hubPort = deps.ports.forWorkspace(deps.registry.hub().slug);
  const details = await hubPort.getProjectDetails(link.hubProjectId);
  if (!details) return { outcome: "skipped_not_linked", writes: 0 };
  if (hasLabel(details.labelNames, guardrails.internalLabel)) {
    return { outcome: "skipped_internal", writes: 0 };
  }
  const { state, writes: setup } = await ensureDashboard(link, notion, deps, input.jobId);

  const issues = (await hubPort.listProjectIssues(link.hubProjectId)).filter(
    (i) => !hasLabel(i.labelNames, guardrails.internalLabel),
  );
  const live = issues.filter((i) => columnOf(i.stateType) !== "Canceled");
  const cards = new Map<string, string>();
  for (const i of live) {
    if (!hasLabel(i.labelNames, NEEDS_INPUT_LABEL)) continue;
    const m = await store.findMappingByHubId(link.id, "notion_issue", i.id);
    if (m) cards.set(i.id, `https://www.notion.so/${m.clientId.replace(/-/g, "")}`);
  }
  const updates = await hubPort.listProjectUpdates(link.hubProjectId, 5);
  const shared = updates.filter(
    (u) => u.archivedAt === null && !isInternalComment(u.body, guardrails.internalCommentPrefix),
  );
  const latest = shared[0] ?? null;
  const summary: DashboardInput = {
    title: details.name,
    health: latest?.health ?? null,
    projectStatus: details.status.name,
    targetDate: details.targetDate ?? null,
    counts: {
      total: live.length,
      done: live.filter((i) => columnOf(i.stateType) === "Done").length,
      inProgress: live.filter((i) => columnOf(i.stateType) === "In progress").length,
    },
    needsInput: live
      .filter((i) => hasLabel(i.labelNames, NEEDS_INPUT_LABEL))
      .map((i) => ({ title: i.title, url: cards.get(i.id) ?? null })),
    latestUpdate: latest
      ? {
          author: latest.authorName,
          at: latest.updatedAt,
          body: (await linkTextFor(latest.body, "hub", link, deps)) ?? "",
        }
      : null,
    stages: details.milestones.map((m) => {
      const inStage = live.filter((i) => i.milestoneName === m.name);
      return {
        name: m.name,
        done: inStage.filter((i) => columnOf(i.stateType) === "Done").length,
        total: inStage.length,
        targetDate: m.targetDate,
      };
    }),
    recent: [...live]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 8)
      .map((i) => ({ title: i.title, column: columnOf(i.stateType), at: i.updatedAt })),
    lastChange:
      [details.updatedAt, ...issues.map((i) => i.updatedAt), latest?.updatedAt ?? ""]
        .filter(Boolean)
        .sort()
        .at(-1) ?? null,
  };
  const blocks = dashboardBlocks(summary);
  const hash = contentHash({ layout: 2, blocks });
  if (state.summaryHash === hash) {
    log.info("notion.dashboard", { linkId: link.id, outcome: "unchanged", writes: setup });
    return { outcome: setup > 0 ? "created" : "unchanged", writes: setup };
  }
  // Rewrite the router's own blocks: all it created but the intro and the two databases. Blocks a
  // person added to the page stay where they are.
  for (const b of await notion.port.listChildren(state.pageId)) {
    if (!b.byBot || b.id === state.introId || b.type === "child_database") continue;
    await notion.port.trashBlock(b.id);
  }
  await notion.port.appendChildren(state.pageId, blocks.top, state.introId);
  await notion.port.appendChildren(state.pageId, blocks.sections, state.chartsDbId);
  await logStep(deps, link, input.jobId, "notion.dashboard.update");
  const mapping = await store.findMappingByHubId(link.id, "notion_dashboard", link.hubProjectId);
  if (mapping) {
    await store.saveMapping({
      ...mapping,
      lastWrittenAt: (deps.now ?? (() => new Date()))(),
      lastFields: { ...state, summaryHash: hash },
    });
  }
  log.info("notion.dashboard", { linkId: link.id, outcome: "updated", writes: setup + 1 });
  return { outcome: "updated", writes: setup + 1 };
}
