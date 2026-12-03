/**
 * The interface actions use to talk to Linear. Actions import this, never `@linear/sdk` (tech rule 1).
 *
 * Each port works in one workspace only, with that workspace's key. Later tasks add the methods they
 * need (issues in T07, comments in T08).
 */

import type { ClientContext, HubIssue, IssueWrite } from "../domain/mapping.js";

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
  /** Write. Blocked by test mode for workspaces without `test: true` (R19). */
  updateComment(commentId: string, body: string): Promise<void>;
}

export interface LinearComment {
  id: string;
  body: string;
  issueId: string;
  authorName: string | null;
  updatedAt: string;
}

export type IssueCreateInput = IssueWrite & { teamId: string; projectId: string };
export type IssueUpdateInput = Partial<IssueWrite & { projectId: string }>;

export interface LinearPorts {
  /** The port for one workspace. Unknown workspace or missing key: ConfigError (R2). */
  forWorkspace(slug: string): LinearPort;
}
