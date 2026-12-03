/**
 * Fails when any tracked text file holds an en or em dash (style.md). Run: `pnpm check:dashes`.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DASH = /[\u2013\u2014]/;

/** Returns the 1-based line numbers that hold an en or em dash. */
export function findDashes(text: string): number[] {
  const hits: number[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (DASH.test(line)) hits.push(index + 1);
  });
  return hits;
}

/** A file with a NUL byte in its first 8 KB is treated as binary and skipped. */
export function isProbablyBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, 8192).includes(0);
}

function trackedFiles(): string[] {
  const out = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      encoding: "utf8",
    },
  );
  return out.split("\0").filter(Boolean).sort();
}

function main(): void {
  const problems: string[] = [];
  for (const path of trackedFiles()) {
    let buffer: Buffer;
    try {
      buffer = readFileSync(path);
    } catch {
      continue; // deleted in the working tree but still in the index
    }
    if (isProbablyBinary(buffer)) continue;
    for (const line of findDashes(buffer.toString("utf8"))) {
      problems.push(`${path}:${line}`);
    }
  }
  if (problems.length > 0) {
    console.error(`En or em dash found (style.md). Replace with a comma, colon or hyphen:`);
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log("check-dashes: ok");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
