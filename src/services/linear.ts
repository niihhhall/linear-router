/**
 * Linear service: one GraphQL client per workspace that acts as the OAuth app `Workspace Router`.
 *
 * Each workspace gets an app actor token with the client credentials grant (MARKEYE-197), using
 * only that workspace's app id and secret from the registry (R2). The token is kept, renewed when
 * less than a day is left, and renewed once after a 401. Rate limits follow Linear's headers
 * (tech rule 9). Errors name the workspace slug, the step and the Linear error type; they never
 * hold the client id, the secret, a token or text from Linear.
 */

import { LinearErrorType, LinearGraphQLClient, LinearError as SdkLinearError } from "@linear/sdk";
import { z } from "zod";
import type {
  LinearComment,
  LinearDocument,
  LinearIssueSummary,
  LinearPort,
  LinearPorts,
  LinearProject,
  LinearProjectUpdate,
  LinearTeam,
  LinearViewer,
  ProjectDetails,
  ProjectStatus,
  TeamCycles,
} from "../adapters/linear-port.js";
import {
  DEFAULT_RETRY_POLICY,
  preRequestDelayMs,
  type RateLimitHint,
  type RetryPolicy,
  readRateLimitHeaders,
  retryDelayMs,
} from "../domain/backoff.js";
import {
  AuthError,
  GuardrailError,
  LinearError,
  MappingError,
  RateLimitError,
  RouterError,
} from "../domain/errors.js";
import type { ClientContext, HubIssue } from "../domain/mapping.js";
import type { Registry } from "../domain/registry.js";

export interface LinearServiceOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
  policy?: RetryPolicy;
}

const LINEAR_API_URL = "https://api.linear.app/graphql";
const LINEAR_TOKEN_URL = "https://api.linear.app/oauth/token";
/** One scope set everywhere: a token with other scopes revokes the app's tokens in that workspace. */
const APP_SCOPE = "read,write";
/** Renew the token when less than this is left. Tokens last 30 days. */
const TOKEN_RENEW_BEFORE_MS = 86_400_000;

const VIEWER_QUERY =
  "query RouterViewer { viewer { id name app } organization { id name urlKey } }";

const ViewerData = z.object({
  viewer: z.object({ id: z.string().min(1), name: z.string(), app: z.boolean().nullish() }),
  organization: z.object({ id: z.string().min(1), name: z.string(), urlKey: z.string() }),
});

const PROJECT_FIELDS =
  "id name labels(first: 50) { nodes { name } } teams(first: 20) { nodes { id key } }";

const PROJECT_BY_ID = `query RouterProject($id: ID!) { projects(filter: { id: { eq: $id } }, first: 1) { nodes { ${PROJECT_FIELDS} } } }`;
const PROJECT_LIST = `query RouterProjectList { projects(first: 100) { nodes { ${PROJECT_FIELDS} } } }`;
const PROJECTS_BY_NAME = `query RouterProjectsByName($name: String!) { projects(filter: { name: { eq: $name } }, first: 10) { nodes { ${PROJECT_FIELDS} } } }`;
const PROJECT_ISSUES =
  "query RouterProjectIssues($id: ID!, $after: String) { projects(filter: { id: { eq: $id } }, first: 1) { nodes { issues(first: 100, after: $after) { nodes { id identifier title updatedAt state { type } projectMilestone { name } labels(first: 20) { nodes { name } } } pageInfo { hasNextPage endCursor } } } } }";
const TEAMS = "query RouterTeams { teams(first: 100) { nodes { id key name } } }";
const PROJECT_CREATE = `mutation RouterProjectCreate($name: String!, $teamIds: [String!]!) { projectCreate(input: { name: $name, teamIds: $teamIds }) { success project { ${PROJECT_FIELDS} } } }`;

const ISSUE_BY_ID =
  "query RouterIssue($id: ID!) { issues(filter: { id: { eq: $id } }, includeArchived: true, first: 1) { nodes { id identifier title description priority estimate dueDate updatedAt archivedAt trashed state { name type } team { id } cycle { id name number startsAt endsAt } project { id } projectMilestone { name } parent { id } assignee { email } labels(first: 50) { nodes { name } } } } }";
const TEAM_CONTEXT =
  "query RouterTeamContext($id: ID!) { teams(filter: { id: { eq: $id } }, first: 1) { nodes { issueEstimationType states(first: 100) { nodes { id name type position } } } } }";
const TEAM_LABELS =
  "query RouterTeamLabels($id: ID!) { issueLabels(first: 250, filter: { or: [{ team: { id: { eq: $id } } }, { team: { null: true } }] }) { nodes { id name isGroup } } }";
const MEMBERS = "query RouterMembers { users(first: 250) { nodes { id email active } } }";
const ISSUE_CREATE =
  "mutation RouterIssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier } } }";
const ISSUE_UPDATE =
  "mutation RouterIssueUpdate($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }";
const LABEL_CREATE =
  "mutation RouterLabelCreate($input: IssueLabelCreateInput!) { issueLabelCreate(input: $input) { success issueLabel { id name } } }";
const COMMENT_CREATE =
  "mutation RouterCommentCreate($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id } } }";

const COMMENT_BY_ID =
  "query RouterComment($id: ID!) { comments(filter: { id: { eq: $id } }, first: 1) { nodes { id body updatedAt user { name } issue { id } } } }";
const COMMENT_UPDATE =
  "mutation RouterCommentUpdate($id: String!, $input: CommentUpdateInput!) { commentUpdate(id: $id, input: $input) { success } }";

const CommentData = z.object({
  comments: z.object({
    nodes: z.array(
      z.object({
        id: z.string().min(1),
        body: z.string(),
        updatedAt: z.string(),
        user: z.object({ name: z.string() }).nullable(),
        issue: z.object({ id: z.string() }).nullable(),
      }),
    ),
  }),
});
const CommentUpdateData = z.object({ commentUpdate: z.object({ success: z.boolean() }) });
// Client dashboards: the newest comments of one issue.
const ISSUE_COMMENTS =
  "query RouterIssueComments($id: ID!) { comments(filter: { issue: { id: { eq: $id } } }, orderBy: createdAt, first: 50) { nodes { id body createdAt updatedAt user { name } } } }";
const IssueCommentsData = z.object({
  comments: z.object({
    nodes: z.array(
      z.object({
        id: z.string().min(1),
        body: z.string(),
        createdAt: z.string(),
        updatedAt: z.string(),
        user: z.object({ name: z.string() }).nullable(),
      }),
    ),
  }),
});

// Phase 2 (T12, T22, T23).
const PROJECT_DETAILS =
  "query RouterProjectDetails($id: ID!) { projects(filter: { id: { eq: $id } }, first: 1) { nodes { id name description content updatedAt targetDate startDate status { id name type } labels(first: 50) { nodes { name } } projectMilestones(first: 100) { nodes { id name description targetDate updatedAt } } } } }";
const PROJECT_STATUSES =
  "query RouterProjectStatuses { projectStatuses(first: 50) { nodes { id name type position } } }";
const PROJECT_UPDATE =
  "mutation RouterProjectUpdate($id: String!, $input: ProjectUpdateInput!) { projectUpdate(id: $id, input: $input) { success } }";
// Single reads use a filter: `document(id)` and `projectMilestone(id)` fail on an unknown id.
const MILESTONE_BY_ID =
  "query RouterMilestone($id: ID!) { projectMilestones(filter: { id: { eq: $id } }, first: 1) { nodes { id project { id } } } }";
const MILESTONE_CREATE =
  "mutation RouterMilestoneCreate($input: ProjectMilestoneCreateInput!) { projectMilestoneCreate(input: $input) { success projectMilestone { id } } }";
const MILESTONE_UPDATE =
  "mutation RouterMilestoneUpdate($id: String!, $input: ProjectMilestoneUpdateInput!) { projectMilestoneUpdate(id: $id, input: $input) { success } }";
const DOCUMENT_BY_ID =
  "query RouterDocument($id: ID!) { documents(filter: { id: { eq: $id } }, includeArchived: true, first: 1) { nodes { id title content updatedAt archivedAt trashed project { id } } } }";
const DOCUMENT_CREATE =
  "mutation RouterDocumentCreate($input: DocumentCreateInput!) { documentCreate(input: $input) { success document { id } } }";
const DOCUMENT_UPDATE =
  "mutation RouterDocumentUpdate($id: String!, $input: DocumentUpdateInput!) { documentUpdate(id: $id, input: $input) { success } }";
// Project updates (the posts on a project's Activity tab), hub to client only.
const UPDATE_FIELDS = "id body health updatedAt archivedAt project { id } user { name }";
const PROJECT_UPDATE_BY_ID = `query RouterProjectUpdateGet($id: ID!) { projectUpdates(filter: { id: { eq: $id } }, includeArchived: true, first: 1) { nodes { ${UPDATE_FIELDS} } } }`;
const PROJECT_UPDATES_OF = `query RouterProjectUpdates($id: ID!, $first: Int!) { projectUpdates(filter: { project: { id: { eq: $id } } }, orderBy: createdAt, first: $first) { nodes { ${UPDATE_FIELDS} } } }`;
const PROJECT_UPDATE_CREATE =
  "mutation RouterProjectUpdateCreate($input: ProjectUpdateCreateInput!) { projectUpdateCreate(input: $input) { success projectUpdate { id } } }";
const PROJECT_UPDATE_EDIT =
  "mutation RouterProjectUpdateEdit($id: String!, $input: ProjectUpdateUpdateInput!) { projectUpdateUpdate(id: $id, input: $input) { success } }";
const Health = z.enum(["onTrack", "atRisk", "offTrack"]);
const ProjectUpdateNode = z.object({
  id: z.string(),
  body: z.string(),
  health: z.string().nullable(),
  updatedAt: z.string(),
  archivedAt: z.string().nullable(),
  project: z.object({ id: z.string() }).nullable(),
  user: z.object({ name: z.string() }).nullable(),
});
const ProjectUpdatesData = z.object({
  projectUpdates: z.object({ nodes: z.array(ProjectUpdateNode) }),
});
const ProjectUpdateCreateData = z.object({
  projectUpdateCreate: z.object({
    success: z.boolean(),
    projectUpdate: z.object({ id: z.string() }).nullable(),
  }),
});
function toProjectUpdate(n: z.infer<typeof ProjectUpdateNode>): LinearProjectUpdate {
  const health = Health.safeParse(n.health);
  return {
    id: n.id,
    projectId: n.project?.id ?? "",
    body: n.body,
    health: health.success ? health.data : null,
    authorName: n.user?.name ?? null,
    updatedAt: n.updatedAt,
    archivedAt: n.archivedAt,
  };
}

const TEAM_CYCLES =
  "query RouterTeamCycles($id: ID!) { teams(filter: { id: { eq: $id } }, first: 1) { nodes { cyclesEnabled } } cycles(filter: { team: { id: { eq: $id } } }, first: 250) { nodes { id name number startsAt endsAt } } }";

// Issue relations, both directions (blocks, related, duplicate, similar).
const ISSUE_RELATIONS =
  "query RouterIssueRelations($id: ID!) { issues(filter: { id: { eq: $id } }, includeArchived: true, first: 1) { nodes { relations(first: 50) { nodes { type issue { id } relatedIssue { id } } } inverseRelations(first: 50) { nodes { type issue { id } relatedIssue { id } } } } } }";
const RELATION_CREATE =
  "mutation RouterRelationCreate($input: IssueRelationCreateInput!) { issueRelationCreate(input: $input) { success issueRelation { id } } }";
const RelationNode = z.object({
  type: z.string(),
  issue: z.object({ id: z.string() }).nullable(),
  relatedIssue: z.object({ id: z.string() }).nullable(),
});
const IssueRelationsData = z.object({
  issues: z.object({
    nodes: z.array(
      z.object({
        relations: z.object({ nodes: z.array(RelationNode) }),
        inverseRelations: z.object({ nodes: z.array(RelationNode) }),
      }),
    ),
  }),
});
const RelationCreateData = z.object({
  issueRelationCreate: z.object({
    success: z.boolean(),
    issueRelation: z.object({ id: z.string() }).nullable(),
  }),
});

const ISSUE_BY_IDENT =
  "query RouterIssueByIdent($key: String!, $n: Float!) { issues(filter: { team: { key: { eq: $key } }, number: { eq: $n } }, includeArchived: true, first: 1) { nodes { id identifier } } }";
const IssueByIdentData = z.object({
  issues: z.object({ nodes: z.array(z.object({ id: z.string(), identifier: z.string() })) }),
});

// Phase 4 (T21).
const ISSUE_LINKS =
  "query RouterIssueLinks($id: ID!) { issues(filter: { id: { eq: $id } }, includeArchived: true, first: 1) { nodes { attachments(first: 100) { nodes { url title } } } } }";
const LINK_CREATE =
  "mutation RouterLinkCreate($input: AttachmentCreateInput!) { attachmentCreate(input: $input) { success attachment { id } } }";
const IssueLinksData = z.object({
  issues: z.object({
    nodes: z.array(
      z.object({
        attachments: z.object({ nodes: z.array(z.object({ url: z.string(), title: z.string() })) }),
      }),
    ),
  }),
});
const LinkCreateData = z.object({
  attachmentCreate: z.object({
    success: z.boolean(),
    attachment: z.object({ id: z.string() }).nullable(),
  }),
});

const Success = (key: string) => z.object({ [key]: z.object({ success: z.boolean() }) });
const ProjectDetailsData = z.object({
  projects: z.object({
    nodes: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string(),
        content: z.string().nullable(),
        updatedAt: z.string(),
        targetDate: z.string().nullish(),
        startDate: z.string().nullish(),
        status: z.object({ id: z.string(), name: z.string(), type: z.string() }),
        labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
        projectMilestones: z.object({
          nodes: z.array(
            z.object({
              id: z.string(),
              name: z.string(),
              description: z.string().nullable(),
              targetDate: z.string().nullable(),
              updatedAt: z.string(),
            }),
          ),
        }),
      }),
    ),
  }),
});
const ProjectStatusesData = z.object({
  projectStatuses: z.object({
    nodes: z.array(
      z.object({ id: z.string(), name: z.string(), type: z.string(), position: z.number() }),
    ),
  }),
});
const MilestoneData = z.object({
  projectMilestones: z.object({
    nodes: z.array(z.object({ id: z.string(), project: z.object({ id: z.string() }) })),
  }),
});
const MilestoneCreateData = z.object({
  projectMilestoneCreate: z.object({
    success: z.boolean(),
    projectMilestone: z.object({ id: z.string() }).nullable(),
  }),
});
const DocumentData = z.object({
  documents: z.object({
    nodes: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        content: z.string().nullable(),
        updatedAt: z.string(),
        archivedAt: z.string().nullable(),
        trashed: z.boolean().nullable(),
        project: z.object({ id: z.string() }).nullable(),
      }),
    ),
  }),
});
const DocumentCreateData = z.object({
  documentCreate: z.object({
    success: z.boolean(),
    document: z.object({ id: z.string() }).nullable(),
  }),
});
const TeamCyclesData = z.object({
  teams: z.object({ nodes: z.array(z.object({ cyclesEnabled: z.boolean() })) }),
  cycles: z.object({
    nodes: z.array(
      z.object({
        id: z.string(),
        name: z.string().nullable(),
        number: z.number(),
        startsAt: z.string(),
        endsAt: z.string(),
      }),
    ),
  }),
});

const IssueData = z.object({
  issues: z.object({
    nodes: z.array(
      z.object({
        id: z.string().min(1),
        identifier: z.string(),
        title: z.string(),
        description: z.string().nullable(),
        priority: z.number(),
        estimate: z.number().nullable(),
        dueDate: z.string().nullable(),
        updatedAt: z.string(),
        archivedAt: z.string().nullable(),
        trashed: z.boolean().nullable(),
        state: z.object({ name: z.string(), type: z.string() }),
        team: z.object({ id: z.string() }).nullish(),
        cycle: z
          .object({
            id: z.string(),
            name: z.string().nullable(),
            number: z.number(),
            startsAt: z.string(),
            endsAt: z.string(),
          })
          .nullish(),
        project: z.object({ id: z.string() }).nullable(),
        projectMilestone: z.object({ name: z.string() }).nullish(),
        parent: z.object({ id: z.string() }).nullable(),
        assignee: z.object({ email: z.string().nullable() }).nullable(),
        labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
      }),
    ),
  }),
});

const TeamContextData = z.object({
  teams: z.object({
    nodes: z.array(
      z.object({
        issueEstimationType: z.string(),
        states: z.object({
          nodes: z.array(
            z.object({ id: z.string(), name: z.string(), type: z.string(), position: z.number() }),
          ),
        }),
      }),
    ),
  }),
});

const LabelsData = z.object({
  issueLabels: z.object({
    nodes: z.array(z.object({ id: z.string(), name: z.string(), isGroup: z.boolean() })),
  }),
});

const MembersData = z.object({
  users: z.object({
    nodes: z.array(z.object({ id: z.string(), email: z.string().nullable(), active: z.boolean() })),
  }),
});

const IssueCreateData = z.object({
  issueCreate: z.object({
    success: z.boolean(),
    issue: z.object({ id: z.string(), identifier: z.string() }).nullable(),
  }),
});
const IssueUpdateData = z.object({ issueUpdate: z.object({ success: z.boolean() }) });
const LabelCreateData = z.object({
  issueLabelCreate: z.object({
    success: z.boolean(),
    issueLabel: z.object({ id: z.string(), name: z.string() }).nullable(),
  }),
});
const CommentCreateData = z.object({
  commentCreate: z.object({
    success: z.boolean(),
    comment: z.object({ id: z.string() }).nullable(),
  }),
});

const DEFAULT_MAX_ISSUES = 1000;

const Names = z.object({ nodes: z.array(z.object({ name: z.string() })) });

const ProjectNode = z.object({
  id: z.string().min(1),
  name: z.string(),
  labels: Names,
  teams: z.object({ nodes: z.array(z.object({ id: z.string().min(1), key: z.string() })) }),
});

const ProjectsData = z.object({ projects: z.object({ nodes: z.array(ProjectNode) }) });

const IssuesPage = z.object({
  projects: z.object({
    nodes: z.array(
      z.object({
        issues: z.object({
          nodes: z.array(
            z.object({
              id: z.string().min(1),
              identifier: z.string(),
              title: z.string(),
              updatedAt: z.string(),
              state: z.object({ type: z.string() }),
              projectMilestone: z.object({ name: z.string() }).nullish(),
              labels: Names,
            }),
          ),
          pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
        }),
      }),
    ),
  }),
});

const TeamsData = z.object({
  teams: z.object({
    nodes: z.array(z.object({ id: z.string().min(1), key: z.string(), name: z.string() })),
  }),
});

const ProjectCreateData = z.object({
  projectCreate: z.object({ success: z.boolean(), project: ProjectNode.nullable() }),
});

function toProject(node: z.infer<typeof ProjectNode>): LinearProject {
  return {
    id: node.id,
    name: node.name,
    labelNames: node.labels.nodes.map((l) => l.name),
    teams: node.teams.nodes.map((t) => ({ id: t.id, key: t.key })),
  };
}

const TokenReply = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() });

const TokenErrorReply = z.object({ error_description: z.string() }).partial();

const RETRYABLE_TYPES = new Set<LinearErrorType>([
  LinearErrorType.NetworkError,
  LinearErrorType.InternalError,
  LinearErrorType.LockTimeout,
  LinearErrorType.Unknown,
]);

/** Router errors that are safe to try again. Kept outside the error so messages stay plain. */
const RETRYABLE = new WeakSet<Error>();

function retryable<T extends Error>(err: T): T {
  RETRYABLE.add(err);
  return err;
}

interface Mapped {
  error: RouterError;
  retryable: boolean;
  rateLimited: boolean;
  /** Linear said the token is not valid: renew it once and try again. */
  tokenRejected: boolean;
}

function mapError(err: unknown, slug: string, step: string, hint: RateLimitHint): Mapped {
  const where = `workspace "${slug}" during ${step}`;
  if (err instanceof RouterError) {
    return {
      error: err,
      retryable: RETRYABLE.has(err),
      rateLimited: err instanceof RateLimitError,
      tokenRejected: false,
    };
  }
  if (err instanceof SdkLinearError) {
    const type = err.type ?? LinearErrorType.Unknown;
    const status = err.status === undefined ? "" : `, HTTP ${err.status}`;
    if (type === LinearErrorType.Ratelimited) {
      const wait =
        hint.retryAfterSeconds === undefined
          ? ""
          : `; Linear asks to wait ${hint.retryAfterSeconds} s`;
      return {
        error: new RateLimitError(`Linear rate limit for ${where}${wait}`),
        retryable: true,
        rateLimited: true,
        tokenRejected: false,
      };
    }
    if (type === LinearErrorType.AuthenticationError || type === LinearErrorType.Forbidden) {
      return {
        error: new AuthError(`Linear rejected the app token for ${where} (${type}${status})`),
        retryable: false,
        rateLimited: false,
        tokenRejected: type === LinearErrorType.AuthenticationError,
      };
    }
    return {
      error: new LinearError(`Linear failed for ${where} (${type}${status})`),
      retryable: RETRYABLE_TYPES.has(type),
      rateLimited: false,
      tokenRejected: false,
    };
  }
  // Not an SDK error: fetch could not reach Linear (network down, DNS, reset). Safe to retry.
  const kind = err instanceof Error ? err.name : "unknown";
  return {
    error: new LinearError(`Linear could not be reached for ${where} (${kind})`),
    retryable: true,
    rateLimited: false,
    tokenRejected: false,
  };
}

/** Builds Linear ports for every workspace in the registry. Ports are made on first use and kept. */
export function createLinearPorts(
  registry: Registry,
  options: LinearServiceOptions = {},
): LinearPorts {
  const baseFetch = options.fetch ?? globalThis.fetch;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const policy = options.policy ?? DEFAULT_RETRY_POLICY;
  const ports = new Map<string, LinearPort>();

  function build(slug: string): LinearPort {
    /** Checks a reply shape; an unexpected reply is a LinearError naming only the step. */
    const read = <T>(schema: z.ZodType<T>, value: unknown, step: string): T => {
      const parsed = schema.safeParse(value);
      if (!parsed.success) {
        throw new LinearError(
          `Linear sent an unexpected reply for workspace "${slug}" during ${step}`,
        );
      }
      return parsed.data;
    };

    // ConfigError when the workspace is unknown or its app id or secret is missing (R2).
    const credentials = registry.appCredentials(slug);
    const { clientIdEnv, clientSecretEnv } = registry.get(slug);
    let hint: RateLimitHint = {};
    let token: { value: string; expiresAtMs: number } | undefined;
    let pendingToken: Promise<string> | undefined;

    async function requestToken(): Promise<string> {
      const where = `workspace "${slug}" during token`;
      const body = new URLSearchParams({
        grant_type: "client_credentials",
        scope: APP_SCOPE,
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
      });
      let response: Response;
      try {
        response = await baseFetch(LINEAR_TOKEN_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
          },
          body,
        });
      } catch (err) {
        const kind = err instanceof Error ? err.name : "unknown";
        throw retryable(new LinearError(`Linear could not be reached for ${where} (${kind})`));
      }
      const reply: unknown = await response.json().catch(() => undefined);
      if (response.status === 429) {
        hint = readRateLimitHeaders((name) => response.headers.get(name));
        throw retryable(new RateLimitError(`Linear rate limit for ${where}`));
      }
      if (response.status >= 500) {
        throw retryable(new LinearError(`Linear failed for ${where} (HTTP ${response.status})`));
      }
      if (!response.ok) {
        const description = TokenErrorReply.safeParse(reply).data?.error_description ?? "";
        if (description.includes("client_credentials")) {
          throw new AuthError(
            `Client credentials is off for the Workspace Router app in ${where}; turn it on in Linear (Settings, API, OAuth applications)`,
          );
        }
        throw new AuthError(
          `Linear rejected the app credentials for ${where} (HTTP ${response.status}); check ${clientIdEnv} and ${clientSecretEnv}`,
        );
      }
      const parsed = TokenReply.safeParse(reply);
      if (!parsed.success) {
        throw new LinearError(`Linear sent an unexpected token reply for ${where}`);
      }
      token = {
        value: parsed.data.access_token,
        expiresAtMs: now() + parsed.data.expires_in * 1000,
      };
      return token.value;
    }

    function currentToken(): Promise<string> {
      if (token && token.expiresAtMs - now() > TOKEN_RENEW_BEFORE_MS) {
        return Promise.resolve(token.value);
      }
      // Parallel calls share one token request.
      pendingToken ??= requestToken().finally(() => {
        pendingToken = undefined;
      });
      return pendingToken;
    }

    const trackedFetch = async (url: string, init: RequestInit): Promise<Response> => {
      const response = await baseFetch(url, init);
      hint = readRateLimitHeaders((name) => response.headers.get(name));
      return response;
    };
    // The token goes in each request's header; the client itself holds no secret.
    const client = new LinearGraphQLClient(LINEAR_API_URL, {
      headers: { "User-Agent": "linear-router" },
      fetch: trackedFetch,
    });

    async function graphql(query: string, variables?: Record<string, unknown>): Promise<unknown> {
      const accessToken = await currentToken();
      const response = await client.rawRequest(query, variables, {
        Authorization: `Bearer ${accessToken}`,
      });
      return response.data;
    }

    /**
     * Runs one Linear call with the retry rules. A write (`write: true`) is never repeated after a
     * network or server error, because Linear may have run it already; it is repeated only after a
     * rate limit or a rejected token, when Linear did not run it.
     */
    async function run<T>(
      step: string,
      op: () => Promise<T>,
      options: { write?: boolean } = {},
    ): Promise<T> {
      let renewed = false;
      for (let attempt = 1; ; attempt++) {
        const before = preRequestDelayMs(hint, now(), policy);
        if (before === null) {
          throw new RateLimitError(
            `Linear rate limit for workspace "${slug}" during ${step}; window resets later`,
          );
        }
        if (before > 0) await sleep(before);
        try {
          return await op();
        } catch (err) {
          const mapped = mapError(err, slug, step, hint);
          if (mapped.tokenRejected && !renewed && attempt < policy.maxAttempts) {
            // The token may be revoked before it expires: get a new one once, then try again.
            renewed = true;
            token = undefined;
            continue;
          }
          if (!mapped.retryable || attempt >= policy.maxAttempts) throw mapped.error;
          if (options.write && !mapped.rateLimited) throw mapped.error;
          const wait = retryDelayMs(attempt, mapped.rateLimited ? hint : {}, now(), policy, random);
          if (wait === null) throw mapped.error;
          await sleep(wait);
        }
      }
    }

    /**
     * Test mode hub rule (R19), second check right before the write: a hub write in test mode must
     * land in the hub project named `Router Test`, read from Linear here. Anything else calls the
     * registry with no scope, as before, with no extra read.
     */
    const assertWrite = async (projectIds?: () => Promise<(string | null)[]>): Promise<void> => {
      const ws = registry.get(slug);
      if (!registry.isTestMode() || ws.role !== "hub" || ws.test || !projectIds) {
        registry.assertWriteAllowed(slug);
        return;
      }
      const ids = await projectIds();
      if (ids.length === 0) registry.assertWriteAllowed(slug);
      for (const id of ids) {
        const name = id === null ? null : ((await port.getProject(id))?.name ?? null);
        registry.assertWriteAllowed(slug, { hubProjectName: name });
      }
    };
    const issueProject = async (issueId: string) =>
      (await port.getIssue(issueId))?.projectId ?? null;

    const port: LinearPort = {
      viewer: () =>
        run("viewer", async (): Promise<LinearViewer> => {
          const parsed = ViewerData.safeParse(await graphql(VIEWER_QUERY));
          if (!parsed.success) {
            throw new LinearError(`Linear sent an unexpected viewer reply for workspace "${slug}"`);
          }
          const { viewer, organization } = parsed.data;
          return {
            userId: viewer.id,
            userName: viewer.name,
            isApp: viewer.app === true,
            organizationId: organization.id,
            organizationName: organization.name,
            urlKey: organization.urlKey,
          };
        }),

      getProject: (projectId) =>
        run("project.get", async () => {
          const parsed = read(
            ProjectsData,
            await graphql(PROJECT_BY_ID, { id: projectId }),
            "project.get",
          );
          const node = parsed.projects.nodes[0];
          return node ? toProject(node) : null;
        }),

      listProjects: () =>
        run("project.list", async () =>
          read(ProjectsData, await graphql(PROJECT_LIST), "project.list").projects.nodes.map(
            toProject,
          ),
        ),

      findProjectsByName: (name) =>
        run("project.find", async () => {
          const parsed = read(
            ProjectsData,
            await graphql(PROJECTS_BY_NAME, { name }),
            "project.find",
          );
          return parsed.projects.nodes.map(toProject);
        }),

      listProjectIssues: async (projectId, listOptions = {}) => {
        const maxIssues = listOptions.maxIssues ?? DEFAULT_MAX_ISSUES;
        const issues: LinearIssueSummary[] = [];
        let after: string | null = null;
        for (;;) {
          const cursor: string | null = after;
          const page: z.infer<typeof IssuesPage> = await run("project.issues", async () =>
            read(
              IssuesPage,
              await graphql(PROJECT_ISSUES, { id: projectId, after: cursor }),
              "project.issues",
            ),
          );
          const project = page.projects.nodes[0];
          if (!project) return [];
          for (const n of project.issues.nodes) {
            issues.push({
              id: n.id,
              identifier: n.identifier,
              title: n.title,
              stateType: n.state.type,
              labelNames: n.labels.nodes.map((l) => l.name),
              updatedAt: n.updatedAt,
              ...(n.projectMilestone !== undefined
                ? { milestoneName: n.projectMilestone?.name ?? null }
                : {}),
            });
          }
          if (issues.length > maxIssues) {
            throw new GuardrailError(
              `project in workspace "${slug}" has more than ${maxIssues} issues; ask the operator before a run this big`,
            );
          }
          const { hasNextPage, endCursor } = project.issues.pageInfo;
          if (!hasNextPage || !endCursor) return issues;
          after = endCursor;
        }
      },

      listTeams: () =>
        run("team.list", async (): Promise<LinearTeam[]> => {
          return read(TeamsData, await graphql(TEAMS), "team.list").teams.nodes;
        }),

      createProject: async (input) => {
        await assertWrite(); // test mode: test workspaces only, never a new hub project (R19)
        return run(
          "project.create",
          async () => {
            const parsed = read(
              ProjectCreateData,
              await graphql(PROJECT_CREATE, { name: input.name, teamIds: [input.teamId] }),
              "project.create",
            );
            const { success, project } = parsed.projectCreate;
            if (!success || !project) {
              throw new LinearError(`Linear did not create the project in workspace "${slug}"`);
            }
            return toProject(project);
          },
          { write: true },
        );
      },

      getIssue: (issueId) =>
        run("issue.get", async (): Promise<HubIssue | null> => {
          const n = read(IssueData, await graphql(ISSUE_BY_ID, { id: issueId }), "issue.get").issues
            .nodes[0];
          if (!n) return null;
          return {
            id: n.id,
            identifier: n.identifier,
            title: n.title,
            description: n.description,
            priority: n.priority,
            estimate: n.estimate,
            dueDate: n.dueDate,
            state: n.state,
            labelNames: n.labels.nodes.map((l) => l.name),
            assigneeEmail: n.assignee?.email ?? null,
            parentId: n.parent?.id ?? null,
            projectId: n.project?.id ?? null,
            ...(n.projectMilestone !== undefined
              ? { milestoneName: n.projectMilestone?.name ?? null }
              : {}),
            ...(n.team ? { teamId: n.team.id } : {}),
            ...(n.cycle !== undefined ? { cycle: n.cycle } : {}),
            updatedAt: n.updatedAt,
            archivedAt: n.archivedAt,
            trashed: n.trashed === true,
          };
        }),

      getTeamContext: (teamId) =>
        run("team.context", async (): Promise<ClientContext> => {
          const team = read(
            TeamContextData,
            await graphql(TEAM_CONTEXT, { id: teamId }),
            "team.context",
          ).teams.nodes[0];
          if (!team) throw new MappingError(`team ${teamId} was not found in workspace "${slug}"`);
          const labels = read(
            LabelsData,
            await graphql(TEAM_LABELS, { id: teamId }),
            "team.labels",
          );
          const members = read(MembersData, await graphql(MEMBERS), "team.members");
          return {
            states: team.states.nodes,
            labels: labels.issueLabels.nodes
              .filter((l) => !l.isGroup)
              .map((l) => ({ id: l.id, name: l.name })),
            usesEstimates: team.issueEstimationType !== "notUsed",
            members: members.users.nodes
              .filter((u) => u.active && u.email)
              .map((u) => ({ id: u.id, email: u.email ?? "" })),
          };
        }),

      createIssue: async (input) => {
        await assertWrite(async () => [input.projectId]);
        return run(
          "issue.create",
          async () => {
            const r = read(
              IssueCreateData,
              await graphql(ISSUE_CREATE, { input }),
              "issue.create",
            ).issueCreate;
            if (!r.success || !r.issue)
              throw new LinearError(`Linear did not create the issue in workspace "${slug}"`);
            return r.issue;
          },
          { write: true },
        );
      },

      updateIssue: async (issueId, input) => {
        await assertWrite(async () => [
          await issueProject(issueId),
          ...(input.projectId !== undefined ? [input.projectId] : []),
        ]);
        await run(
          "issue.update",
          async () => {
            const r = read(
              IssueUpdateData,
              await graphql(ISSUE_UPDATE, { id: issueId, input }),
              "issue.update",
            );
            if (!r.issueUpdate.success)
              throw new LinearError(`Linear did not update the issue in workspace "${slug}"`);
          },
          { write: true },
        );
      },

      createIssueLabel: async (input) => {
        await assertWrite();
        return run(
          "label.create",
          async () => {
            const r = read(
              LabelCreateData,
              await graphql(LABEL_CREATE, { input }),
              "label.create",
            ).issueLabelCreate;
            if (!r.success || !r.issueLabel)
              throw new LinearError(`Linear did not create the label in workspace "${slug}"`);
            return r.issueLabel;
          },
          { write: true },
        );
      },

      createComment: async (input) => {
        await assertWrite(async () => [await issueProject(input.issueId)]);
        return run(
          "comment.create",
          async () => {
            const r = read(
              CommentCreateData,
              await graphql(COMMENT_CREATE, { input }),
              "comment.create",
            ).commentCreate;
            if (!r.success || !r.comment)
              throw new LinearError(`Linear did not create the comment in workspace "${slug}"`);
            return r.comment;
          },
          { write: true },
        );
      },

      listIssueComments: (issueId) =>
        run("issue.comments", async (): Promise<LinearComment[]> => {
          const nodes = read(
            IssueCommentsData,
            await graphql(ISSUE_COMMENTS, { id: issueId }),
            "issue.comments",
          ).comments.nodes;
          return nodes
            .map((n) => ({
              id: n.id,
              body: n.body,
              issueId,
              authorName: n.user?.name ?? null,
              updatedAt: n.updatedAt,
              createdAt: n.createdAt,
            }))
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        }),

      getComment: (commentId) =>
        run("comment.get", async (): Promise<LinearComment | null> => {
          const n = read(
            CommentData,
            await graphql(COMMENT_BY_ID, { id: commentId }),
            "comment.get",
          ).comments.nodes[0];
          if (!n?.issue) return null;
          return {
            id: n.id,
            body: n.body,
            issueId: n.issue.id,
            authorName: n.user?.name ?? null,
            updatedAt: n.updatedAt,
          };
        }),

      updateComment: async (commentId, body) => {
        await assertWrite(async () => {
          const comment = await port.getComment(commentId);
          return [comment ? await issueProject(comment.issueId) : null];
        });
        await run(
          "comment.update",
          async () => {
            const r = read(
              CommentUpdateData,
              await graphql(COMMENT_UPDATE, { id: commentId, input: { body } }),
              "comment.update",
            );
            if (!r.commentUpdate.success) {
              throw new LinearError(`Linear did not update the comment in workspace "${slug}"`);
            }
          },
          { write: true },
        );
      },

      getProjectDetails: (projectId) =>
        run("project.details", async (): Promise<ProjectDetails | null> => {
          const n = read(
            ProjectDetailsData,
            await graphql(PROJECT_DETAILS, { id: projectId }),
            "project.details",
          ).projects.nodes[0];
          if (!n) return null;
          return {
            id: n.id,
            name: n.name,
            labelNames: n.labels.nodes.map((l) => l.name),
            description: n.description,
            content: n.content,
            status: n.status,
            updatedAt: n.updatedAt,
            ...(n.targetDate !== undefined ? { targetDate: n.targetDate } : {}),
            ...(n.startDate !== undefined ? { startDate: n.startDate } : {}),
            milestones: n.projectMilestones.nodes,
          };
        }),

      listProjectStatuses: () =>
        run(
          "project.statuses",
          async (): Promise<ProjectStatus[]> =>
            read(ProjectStatusesData, await graphql(PROJECT_STATUSES), "project.statuses")
              .projectStatuses.nodes,
        ),

      updateProject: async (projectId, input) => {
        await assertWrite(async () => [projectId]);
        await run(
          "project.update",
          async () => {
            const r = read(
              Success("projectUpdate"),
              await graphql(PROJECT_UPDATE, { id: projectId, input }),
              "project.update",
            );
            if (!r.projectUpdate?.success)
              throw new LinearError(`Linear did not update the project in workspace "${slug}"`);
          },
          { write: true },
        );
      },

      createMilestone: async (input) => {
        await assertWrite(async () => [input.projectId]);
        return run(
          "milestone.create",
          async () => {
            const r = read(
              MilestoneCreateData,
              await graphql(MILESTONE_CREATE, { input }),
              "milestone.create",
            ).projectMilestoneCreate;
            if (!r.success || !r.projectMilestone)
              throw new LinearError(`Linear did not create the milestone in workspace "${slug}"`);
            return { id: r.projectMilestone.id };
          },
          { write: true },
        );
      },

      updateMilestone: async (milestoneId, input) => {
        await assertWrite(async () => [
          (
            await run("milestone.get", async () =>
              read(
                MilestoneData,
                await graphql(MILESTONE_BY_ID, { id: milestoneId }),
                "milestone.get",
              ),
            )
          ).projectMilestones.nodes[0]?.project.id ?? null,
        ]);
        await run(
          "milestone.update",
          async () => {
            const r = read(
              Success("projectMilestoneUpdate"),
              await graphql(MILESTONE_UPDATE, { id: milestoneId, input }),
              "milestone.update",
            );
            if (!r.projectMilestoneUpdate?.success)
              throw new LinearError(`Linear did not update the milestone in workspace "${slug}"`);
          },
          { write: true },
        );
      },

      getDocument: (documentId) =>
        run("document.get", async (): Promise<LinearDocument | null> => {
          const n = read(
            DocumentData,
            await graphql(DOCUMENT_BY_ID, { id: documentId }),
            "document.get",
          ).documents.nodes[0];
          if (!n) return null;
          return {
            id: n.id,
            title: n.title,
            content: n.content,
            projectId: n.project?.id ?? null,
            updatedAt: n.updatedAt,
            archivedAt: n.archivedAt,
            trashed: n.trashed === true,
          };
        }),

      createDocument: async (input) => {
        await assertWrite(async () => [input.projectId]);
        return run(
          "document.create",
          async () => {
            const r = read(
              DocumentCreateData,
              await graphql(DOCUMENT_CREATE, { input }),
              "document.create",
            ).documentCreate;
            if (!r.success || !r.document)
              throw new LinearError(`Linear did not create the document in workspace "${slug}"`);
            return { id: r.document.id };
          },
          { write: true },
        );
      },

      updateDocument: async (documentId, input) => {
        await assertWrite(async () => [(await port.getDocument(documentId))?.projectId ?? null]);
        await run(
          "document.update",
          async () => {
            const r = read(
              Success("documentUpdate"),
              await graphql(DOCUMENT_UPDATE, { id: documentId, input }),
              "document.update",
            );
            if (!r.documentUpdate?.success)
              throw new LinearError(`Linear did not update the document in workspace "${slug}"`);
          },
          { write: true },
        );
      },

      getProjectUpdate: (updateId) =>
        run("project_update.get", async () => {
          const n = read(
            ProjectUpdatesData,
            await graphql(PROJECT_UPDATE_BY_ID, { id: updateId }),
            "project_update.get",
          ).projectUpdates.nodes[0];
          return n ? toProjectUpdate(n) : null;
        }),

      listProjectUpdates: (projectId, first = 10) =>
        run("project_update.list", async () => {
          const nodes = read(
            ProjectUpdatesData,
            await graphql(PROJECT_UPDATES_OF, { id: projectId, first }),
            "project_update.list",
          ).projectUpdates.nodes.map(toProjectUpdate);
          return nodes.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        }),

      createProjectUpdate: async (input) => {
        await assertWrite(async () => [input.projectId]);
        return run(
          "project_update.create",
          async () => {
            const r = read(
              ProjectUpdateCreateData,
              await graphql(PROJECT_UPDATE_CREATE, {
                input: {
                  projectId: input.projectId,
                  body: input.body,
                  ...(input.health ? { health: input.health } : {}),
                },
              }),
              "project_update.create",
            ).projectUpdateCreate;
            if (!r.success || !r.projectUpdate)
              throw new LinearError(
                `Linear did not create the project update in workspace "${slug}"`,
              );
            return { id: r.projectUpdate.id };
          },
          { write: true },
        );
      },

      updateProjectUpdate: async (updateId, input) => {
        await assertWrite(async () => [(await port.getProjectUpdate(updateId))?.projectId ?? null]);
        const patch: Record<string, string> = {};
        if (input.body !== undefined) patch.body = input.body;
        if (input.health) patch.health = input.health;
        await run(
          "project_update.update",
          async () => {
            const r = read(
              Success("projectUpdateUpdate"),
              await graphql(PROJECT_UPDATE_EDIT, { id: updateId, input: patch }),
              "project_update.update",
            );
            if (!r.projectUpdateUpdate?.success)
              throw new LinearError(
                `Linear did not update the project update in workspace "${slug}"`,
              );
          },
          { write: true },
        );
      },

      findIssueByIdentifier: (identifier) =>
        run("issue.find", async () => {
          const m = /^([A-Za-z][A-Za-z0-9]{0,9})-(\d+)$/.exec(identifier.trim());
          if (!m) return null;
          const r = read(
            IssueByIdentData,
            await graphql(ISSUE_BY_IDENT, { key: (m[1] ?? "").toUpperCase(), n: Number(m[2]) }),
            "issue.find",
          );
          return r.issues.nodes[0] ?? null;
        }),

      listIssueRelations: (issueId) =>
        run("issue.relations", async () => {
          const n = read(
            IssueRelationsData,
            await graphql(ISSUE_RELATIONS, { id: issueId }),
            "issue.relations",
          ).issues.nodes[0];
          if (!n) return [];
          return [...n.relations.nodes, ...n.inverseRelations.nodes].flatMap((r) =>
            r.issue && r.relatedIssue
              ? [{ type: r.type, issueId: r.issue.id, relatedIssueId: r.relatedIssue.id }]
              : [],
          );
        }),

      createIssueRelation: async (input) => {
        await assertWrite(async () => [
          await issueProject(input.issueId),
          await issueProject(input.relatedIssueId),
        ]);
        return run(
          "issue.relation.create",
          async () => {
            const r = read(
              RelationCreateData,
              await graphql(RELATION_CREATE, { input }),
              "issue.relation.create",
            ).issueRelationCreate;
            if (!r.success || !r.issueRelation)
              throw new LinearError(`Linear did not create the relation in workspace "${slug}"`);
            return { id: r.issueRelation.id };
          },
          { write: true },
        );
      },

      listIssueLinks: (issueId) =>
        run("issue.links", async () => {
          const n = read(IssueLinksData, await graphql(ISSUE_LINKS, { id: issueId }), "issue.links")
            .issues.nodes[0];
          return n ? n.attachments.nodes : [];
        }),

      createIssueLink: async (input) => {
        await assertWrite(async () => [await issueProject(input.issueId)]);
        return run(
          "link.create",
          async () => {
            const r = read(
              LinkCreateData,
              await graphql(LINK_CREATE, { input }),
              "link.create",
            ).attachmentCreate;
            if (!r.success || !r.attachment)
              throw new LinearError(`Linear did not add the link in workspace "${slug}"`);
            return { id: r.attachment.id };
          },
          { write: true },
        );
      },

      listTeamCycles: (teamId) =>
        run("team.cycles", async (): Promise<TeamCycles> => {
          const r = read(TeamCyclesData, await graphql(TEAM_CYCLES, { id: teamId }), "team.cycles");
          const team = r.teams.nodes[0];
          if (!team) throw new MappingError(`team ${teamId} was not found in workspace "${slug}"`);
          return { cyclesEnabled: team.cyclesEnabled, cycles: r.cycles.nodes };
        }),
    };
    return port;
  }

  return {
    forWorkspace(slug) {
      const existing = ports.get(slug);
      if (existing) return existing;
      const port = build(slug);
      ports.set(slug, port);
      return port;
    },
  };
}
