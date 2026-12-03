/**
 * The interface actions use to talk to Linear. Actions import this, never `@linear/sdk` (tech rule 1).
 *
 * Each port works in one workspace only, with that workspace's key. Later tasks add the methods they
 * need (issues in T07, comments in T08).
 */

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

export interface LinearPort {
  /** The API user and organization of this workspace. */
  viewer(): Promise<LinearViewer>;
}

export interface LinearPorts {
  /** The port for one workspace. Unknown workspace or missing key: ConfigError (R2). */
  forWorkspace(slug: string): LinearPort;
}
