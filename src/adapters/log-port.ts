/**
 * The interface every part of the router logs through (tech rule 8).
 *
 * Fields are plain values: ids, slugs, codes and counts. Never issue text, comment text, secrets or
 * tokens.
 */

export type LogValue = string | number | boolean | null;

export interface LogPort {
  info(event: string, fields?: Record<string, LogValue>): void;
  warn(event: string, fields?: Record<string, LogValue>): void;
  error(event: string, fields?: Record<string, LogValue>): void;
}
