/** Small fakes shared by unit tests. */

import type { LinearPort, LinearPorts, LinearViewer } from "../../src/adapters/linear-port.js";
import type { LogPort, LogValue } from "../../src/adapters/log-port.js";
import { createRegistry, type Registry, type WorkspaceConfig } from "../../src/domain/registry.js";

export interface LogLine {
  level: "info" | "warn" | "error";
  event: string;
  fields: Record<string, LogValue>;
}

export function recordingLog(): LogPort & { lines: LogLine[] } {
  const lines: LogLine[] = [];
  const add =
    (level: LogLine["level"]) =>
    (event: string, fields: Record<string, LogValue> = {}) => {
      lines.push({ level, event, fields });
    };
  return { lines, info: add("info"), warn: add("warn"), error: add("error") };
}

export const TEST_WORKSPACES: WorkspaceConfig[] = [
  {
    slug: "markeye",
    role: "hub",
    clientIdEnv: "ID_M",
    clientSecretEnv: "SECRET_M",
    webhookSecretEnv: "HOOK_M",
    test: false,
  },
  {
    slug: "acme",
    role: "client",
    clientIdEnv: "ID_A",
    clientSecretEnv: "SECRET_A",
    webhookSecretEnv: "HOOK_A",
    test: true,
  },
  {
    slug: "nosecret",
    role: "client",
    clientIdEnv: "ID_N",
    clientSecretEnv: "SECRET_N",
    webhookSecretEnv: "HOOK_N",
    test: false,
  },
];

export const HOOK_SECRETS = { markeye: "hook-markeye-secret", acme: "hook-acme-secret" };

export function testRegistry(extraEnv: Record<string, string> = {}): Registry {
  return createRegistry(TEST_WORKSPACES, {
    ID_M: "id-m",
    SECRET_M: "secret-m",
    HOOK_M: HOOK_SECRETS.markeye,
    ID_A: "id-a",
    SECRET_A: "secret-a",
    HOOK_A: HOOK_SECRETS.acme,
    ID_N: "id-n",
    SECRET_N: "secret-n",
    ...extraEnv,
  });
}

/** LinearPorts that answer `viewer()` from a table, or throw what the table holds. */
export function fakePorts(viewers: Record<string, LinearViewer | Error>): LinearPorts {
  return {
    forWorkspace(slug: string): LinearPort {
      const entry = viewers[slug];
      if (!entry) throw new Error(`test: no viewer for ${slug}`);
      const unused = async (): Promise<never> => {
        throw new Error("test: not used by this test");
      };
      return {
        viewer: async () => (entry instanceof Error ? Promise.reject(entry) : entry),
        getProject: unused,
        findProjectsByName: unused,
        listProjects: unused,
        listProjectIssues: unused,
        listTeams: unused,
        createProject: unused,
        getIssue: unused,
        getTeamContext: unused,
        createIssue: unused,
        updateIssue: unused,
        createIssueLabel: unused,
        createComment: unused,
        getComment: unused,
        listIssueComments: unused,
        updateComment: unused,
        getProjectDetails: unused,
        listProjectStatuses: unused,
        updateProject: unused,
        createMilestone: unused,
        updateMilestone: unused,
        getDocument: unused,
        createDocument: unused,
        updateDocument: unused,
        getProjectUpdate: unused,
        listProjectUpdates: unused,
        createProjectUpdate: unused,
        updateProjectUpdate: unused,
        listTeamCycles: unused,
        listIssueLinks: unused,
        findIssueByIdentifier: unused,
        createIssueLink: unused,
        listIssueRelations: unused,
        createIssueRelation: unused,
      };
    },
  };
}
