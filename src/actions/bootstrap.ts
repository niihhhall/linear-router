/**
 * At start, record each registry workspace in the store with its Linear org id and the router's
 * own app user id. Jobs reference the workspace row, and the echo guard (R13) needs the app user.
 *
 * A workspace where the router is not the OAuth app is refused (MARKEYE-197). One failing workspace
 * does not stop the others; programming errors are not hidden.
 */

import type { LinearPorts } from "../adapters/linear-port.js";
import type { LogPort } from "../adapters/log-port.js";
import type { StorePort } from "../adapters/store-port.js";
import { type ErrorCode, GuardrailError, RouterError } from "../domain/errors.js";
import type { Registry } from "../domain/registry.js";

export interface BootstrapDeps {
  registry: Registry;
  ports: LinearPorts;
  store: StorePort;
  log: LogPort;
}

export type BootstrapResult =
  | { slug: string; ok: true }
  | { slug: string; ok: false; errorClass: ErrorCode };

export async function recordWorkspaces(deps: BootstrapDeps): Promise<BootstrapResult[]> {
  const { registry, ports, store, log } = deps;
  const results: BootstrapResult[] = [];
  for (const workspace of registry.list()) {
    try {
      const viewer = await ports.forWorkspace(workspace.slug).viewer();
      if (!viewer.isApp) {
        throw new GuardrailError(
          `workspace "${workspace.slug}": the router must act as the Workspace Router app`,
        );
      }
      await store.upsertWorkspace({
        slug: workspace.slug,
        role: workspace.role,
        linearOrgId: viewer.organizationId,
        routerUserId: viewer.userId,
        test: workspace.test,
      });
      log.info("bootstrap.workspace_recorded", { workspace: workspace.slug, role: workspace.role });
      results.push({ slug: workspace.slug, ok: true });
    } catch (err) {
      if (!(err instanceof RouterError)) throw err;
      log.error("bootstrap.workspace_failed", { workspace: workspace.slug, errorClass: err.code });
      results.push({ slug: workspace.slug, ok: false, errorClass: err.code });
    }
  }
  return results;
}
