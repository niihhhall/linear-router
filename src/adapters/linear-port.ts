/**
 * The interface actions use to talk to Linear. Actions import this, never `@linear/sdk` (tech rule 1).
 *
 * Each port works in one workspace only, with that workspace's key. Later tasks add the methods they
 * need (issues in T07, comments in T08).
 */

import type { ClientContext, HubIssue, IssueCycle, IssueWrite } from "../domain/mapping.js";
import type { IssueRelation } from "../domain/relations.js";

/** Who the router is in one workspace. `userId` is the router's own API user (echo guard, R13). */
export interface LinearViewer {
  userId: string;
  userName: string;
  /** True when the router acts as the OAuth app, not as a person. */
  isApp: boolean;
  organizationId: string;
  organizationName: string;
  urlKey: string;
}

export interface LinearProject {
  id: string;
  name: string;
  /** Project label names, for example `client:especia`. */
  labelNames: string[];
  teams: { id: string; key: string }[];
}

export interface LinearIssueSummary {
  id: string;
  identifier: string;
  title: string;
  /** Linear state type: backlog, unstarted, started, completed, canceled, triage. */
  stateType: string;
  labelNames: string[];
  updatedAt: string;
  /** The issue's project milestone; left out when the read did not ask for it. */
  milestoneName?: string | null;
}

export interface LinearTeam {
  id: string;
  key: string;
  name: string;
}

export interface LinearPort {
  /** The API user and organization of this workspace. */
  viewer(): Promise<LinearViewer>;
  /** One project by id, or null when it does not exist or the app cannot see it. */
  getProject(projectId: string): Promise<LinearProject | null>;
  /** Projects with exactly this name. */
  findProjectsByName(name: string): Promise<LinearProject[]>;
  /** Up to 100 projects of the workspace (MCP `list_projects`, T13). */
  listProjects(): Promise<LinearProject[]>;
  /** Every issue of a project. More than `maxIssues` (default 1000): GuardrailError. */
  listProjectIssues(
    projectId: string,
    options?: { maxIssues?: number },
  ): Promise<LinearIssueSummary[]>;
  listTeams(): Promise<LinearTeam[]>;
  /** Write. Blocked by test mode for workspaces without `test: true` (R19). */
  createProject(input: { name: string; teamId: string }): Promise<LinearProject>;

  /** One issue with the fields the mapping needs, archived included; null when it does not exist. */
  getIssue(issueId: string): Promise<HubIssue | null>;
  /** States, labels (team and workspace, no groups), estimate setting and active members. */
  getTeamContext(teamId: string): Promise<ClientContext>;

  /** Writes below are blocked by test mode for workspaces without `test: true` (R19). */
  createIssue(input: IssueCreateInput): Promise<{ id: string; identifier: string }>;
  updateIssue(issueId: string, input: IssueUpdateInput): Promise<void>;
  createIssueLabel(input: { teamId: string; name: string }): Promise<{ id: string; name: string }>;
  createComment(input: { issueId: string; body: string }): Promise<{ id: string }>;

  /** One comment with its issue and author; null when it was deleted. */
  getComment(commentId: string): Promise<LinearComment | null>;
  /** Up to 50 comments of one issue, oldest first (client dashboards). */
  listIssueComments(issueId: string): Promise<LinearComment[]>;
  /** Write. Blocked by test mode for workspaces without `test: true` (R19). */
  updateComment(commentId: string, body: string): Promise<void>;

  /** Project status, summary, content and milestones (T12); null when it does not exist. */
  getProjectDetails(projectId: string): Promise<ProjectDetails | null>;
  /** The project statuses of this workspace. */
  listProjectStatuses(): Promise<ProjectStatus[]>;
  /** Writes below follow test mode and the hub `Router Test` rule (R19). */
  updateProject(projectId: string, input: ProjectUpdateInput): Promise<void>;
  createMilestone(input: MilestoneCreateInput): Promise<{ id: string }>;
  updateMilestone(milestoneId: string, input: MilestoneUpdateInput): Promise<void>;

  /** One document with its project (T22); null when it does not exist. */
  getDocument(documentId: string): Promise<LinearDocument | null>;
  createDocument(input: { projectId: string; title: string; content: string }): Promise<{
    id: string;
  }>;
  updateDocument(documentId: string, input: { title?: string; content?: string }): Promise<void>;

  /** One project update (the posts on a project's Activity tab), archived included; null when deleted. */
  getProjectUpdate(updateId: string): Promise<LinearProjectUpdate | null>;
  /** The newest project updates of a project, newest first, at most `first` (default 10). */
  listProjectUpdates(projectId: string, first?: number): Promise<LinearProjectUpdate[]>;
  /** Writes below follow test mode and the hub `Router Test` rule (R19). */
  createProjectUpdate(input: {
    projectId: string;
    body: string;
    health: ProjectHealth | null;
  }): Promise<{ id: string }>;
  updateProjectUpdate(
    updateId: string,
    input: { body?: string; health?: ProjectHealth | null },
  ): Promise<void>;

  /**
   * Whether the team uses cycles, and its cycles (T23). Read only: Linear makes cycles from the
   * team's cycle schedule (the API has no cycle create), and the router never changes them.
   */
  listTeamCycles(teamId: string): Promise<TeamCycles>;

  /** One issue by its identifier, for example `ESP-4`; null when there is none. */
  findIssueByIdentifier(identifier: string): Promise<{ id: string; identifier: string } | null>;

  /** Links (attachments) on one issue (T21). */
  listIssueLinks(issueId: string): Promise<{ url: string; title: string }[]>;
  /** Write. Adds one link to an issue (T21). Follows test mode and the hub `Router Test` rule. */
  createIssueLink(input: { issueId: string; url: string; title: string }): Promise<{ id: string }>;

  /** Relations (blocks, related, duplicate) on one issue, both directions, at most 50 each way. */
  listIssueRelations(issueId: string): Promise<IssueRelation[]>;
  /** Write. Adds one relation. Follows test mode and the hub `Router Test` rule. */
  createIssueRelation(input: IssueRelation): Promise<{ id: string }>;
}

export interface ProjectStatus {
  id: string;
  name: string;
  /** backlog, planned, started, paused, completed, canceled. */
  type: string;
  position: number;
}

export interface LinearMilestone {
  id: string;
  name: string;
  description: string | null;
  /** `YYYY-MM-DD`. */
  targetDate: string | null;
  updatedAt: string;
}

export interface ProjectDetails {
  id: string;
  name: string;
  labelNames: string[];
  /** The short summary under the project name. */
  description: string;
  /** The long project body. */
  content: string | null;
  status: { id: string; name: string; type: string };
  updatedAt: string;
  /** `YYYY-MM-DD`, when set. Read only (client dashboards). */
  targetDate?: string | null;
  startDate?: string | null;
  milestones: LinearMilestone[];
}

export interface ProjectUpdateInput {
  statusId?: string;
  description?: string;
  content?: string | null;
}

export interface MilestoneCreateInput {
  projectId: string;
  name: string;
  description: string | null;
  targetDate: string | null;
}

export type MilestoneUpdateInput = Partial<Omit<MilestoneCreateInput, "projectId">>;

export interface LinearDocument {
  id: string;
  title: string;
  content: string | null;
  projectId: string | null;
  updatedAt: string;
  archivedAt: string | null;
  trashed: boolean;
}

export type { IssueRelation };

/** Linear project update health. */
export type ProjectHealth = "onTrack" | "atRisk" | "offTrack";

export interface LinearProjectUpdate {
  id: string;
  projectId: string;
  body: string;
  health: ProjectHealth | null;
  authorName: string | null;
  updatedAt: string;
  archivedAt: string | null;
}

export type LinearCycle = IssueCycle;

export interface TeamCycles {
  cyclesEnabled: boolean;
  cycles: LinearCycle[];
}

export interface LinearComment {
  id: string;
  body: string;
  issueId: string;
  authorName: string | null;
  updatedAt: string;
  /** Set by `listIssueComments`. */
  createdAt?: string;
}

export type IssueCreateInput = IssueWrite & { teamId: string; projectId: string };
export type IssueUpdateInput = Partial<IssueWrite & { projectId: string }>;

export interface LinearPorts {
  /** The port for one workspace. Unknown workspace or missing key: ConfigError (R2). */
  forWorkspace(slug: string): LinearPort;
}
