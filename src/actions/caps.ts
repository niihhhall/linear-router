/** Write caps checked before any write (R18). Values come from `config/guardrails.yaml`. */

import type { StorePort } from "../adapters/store-port.js";
import { GuardrailError } from "../domain/errors.js";
import type { Guardrails } from "../domain/guardrails.js";

const HOUR_MS = 60 * 60 * 1000;

/** Throws GuardrailError when `planned` writes would pass the per job or per hour cap. */
export async function checkWriteCaps(
  store: StorePort,
  guardrails: Guardrails,
  clientSlug: string,
  planned: number,
  now: Date,
): Promise<void> {
  if (planned > guardrails.maxWritesPerJob) {
    throw new GuardrailError(
      `this sync needs ${planned} writes, over the write cap of ${guardrails.maxWritesPerJob} per job (R18)`,
    );
  }
  const lastHour = await store.countWrites(clientSlug, new Date(now.getTime() - HOUR_MS));
  if (lastHour + planned > guardrails.maxWritesPerHourPerWorkspace) {
    throw new GuardrailError(
      `workspace "${clientSlug}" would pass ${guardrails.maxWritesPerHourPerWorkspace} writes per hour (R18)`,
    );
  }
}
