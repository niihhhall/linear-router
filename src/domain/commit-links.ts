/**
 * Commit links on copied issues (T21, R25). Pure.
 *
 * A GitHub commit link of a listed hub repo maps to the same commit in the client repo (the copy
 * keeps commit ids, T20). PR links never map: only `main` is copied, so a hub PR does not exist in
 * the client repo. Links of other repos never map, so nothing from another client leaks.
 */

import type { RepoPair } from "./registry.js";

const COMMIT =
  /^https:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+)\/commit\/([0-9a-f]{7,40})(?:[/?#].*)?$/i;

/** The client repo address of a hub commit link, or null when it must not be copied. */
export function clientCommitUrl(url: string, pairs: readonly RepoPair[]): string | null {
  const m = COMMIT.exec(url.trim());
  if (!m) return null;
  const repo = `${m[1]}/${m[2]}`.toLowerCase();
  const pair = pairs.find((p) => p.hubRepo.toLowerCase() === repo);
  return pair ? `https://github.com/${pair.clientRepo}/commit/${m[3]?.toLowerCase()}` : null;
}

/** Client links to add: mapped, once each, and not already on the copy. */
export function commitLinksToAdd(
  hubLinks: readonly { url: string; title: string }[],
  clientUrls: readonly string[],
  pairs: readonly RepoPair[],
): { url: string; title: string }[] {
  const have = new Set(clientUrls.map((u) => u.toLowerCase()));
  const out: { url: string; title: string }[] = [];
  for (const link of hubLinks) {
    const url = clientCommitUrl(link.url, pairs);
    if (!url || have.has(url.toLowerCase())) continue;
    have.add(url.toLowerCase());
    out.push({ url, title: link.title || "Commit" });
  }
  return out;
}
