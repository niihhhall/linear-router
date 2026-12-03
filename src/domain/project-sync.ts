/**
 * Project details, milestones and documents both ways (T12 R15, T22 R26). Pure.
 *
 * Project: summary (`description`), body (`content`) and status. Milestone: name, description and
 * target date. Document: title and content. Values are compared in a compare form (a status by lower
 * case name and type), snapshots keep the values as they were on each side.
 */

import { z } from "zod";

export const PROJECT_SYNC_FIELDS = ["description", "content", "status"] as const;
export type ProjectSyncField = (typeof PROJECT_SYNC_FIELDS)[number];
export const MILESTONE_SYNC_FIELDS = ["name", "description", "targetDate"] as const;
export type MilestoneSyncField = (typeof MILESTONE_SYNC_FIELDS)[number];
export const DOCUMENT_SYNC_FIELDS = ["title", "content"] as const;
export type DocumentSyncField = (typeof DOCUMENT_SYNC_FIELDS)[number];

export interface ProjectValues {
  description: string;
  content: string | null;
  status: { name: string; type: string };
}
export interface MilestoneValues {
  name: string;
  description: string | null;
  targetDate: string | null;
}
export interface DocumentValues {
  title: string;
  content: string | null;
}

const Status = z.object({ name: z.string(), type: z.string() });
const ProjectSnap = z.object({
  description: z.string(),
  content: z.string().nullable(),
  status: Status,
});
const MilestoneSnap = z.object({
  name: z.string(),
  description: z.string().nullable(),
  targetDate: z.string().nullable(),
});
const DocumentSnap = z.object({ title: z.string(), content: z.string().nullable() });
const pair = <T extends z.ZodType>(s: T) => z.object({ hub: s, client: s });

export interface Snapshot<T> {
  hub: T;
  client: T;
}

export const parseProjectSnapshot = (raw: unknown): Snapshot<ProjectValues> | null => {
  const r = pair(ProjectSnap).safeParse(raw);
  return r.success ? r.data : null;
};
export const parseMilestoneSnapshot = (raw: unknown): Snapshot<MilestoneValues> | null => {
  const r = pair(MilestoneSnap).safeParse(raw);
  return r.success ? r.data : null;
};
export const parseDocumentSnapshot = (raw: unknown): Snapshot<DocumentValues> | null => {
  const r = pair(DocumentSnap).safeParse(raw);
  return r.success ? r.data : null;
};

/** Compare form of project values: a status by lower case name and type. */
export function projectCompare(v: ProjectValues): Record<ProjectSyncField, unknown> {
  return {
    description: v.description,
    content: v.content,
    status: { name: v.status.name.toLowerCase(), type: v.status.type },
  };
}

export const milestoneCompare = (v: MilestoneValues): Record<MilestoneSyncField, unknown> => ({
  ...v,
});
export const documentCompare = (v: DocumentValues): Record<DocumentSyncField, unknown> => ({
  ...v,
});

/** Router mark for a removed milestone or document copy (R11, R26). Added once. */
export const REMOVED_PREFIX = "[Removed] ";
export function removedTitle(title: string): string {
  return title.startsWith(REMOVED_PREFIX) ? title : `${REMOVED_PREFIX}${title}`;
}

/** Hash marker of a mapping whose copy was marked removed. */
export const REMOVED_HASH = "removed";

/** True when a milestone name or document title starts with the internal prefix (stays in the hub). */
export function isInternalTitle(title: string, prefix: string): boolean {
  return title.trimStart().toLowerCase().startsWith(prefix.toLowerCase());
}
