/** Text rules for everything the router writes into Linear (style.md: no en or em dash). */

import { GuardrailError } from "./errors.js";

const DASH = "[\\u2013\\u2014]";
const NUMBER_RANGE = /(\d)\s*\u2013\s*(\d)/g;
const SPACED_DASH = new RegExp(`\\s+${DASH}+\\s+`, "g");
const EM_RUN = /\u2014+/g;
const EN_RUN = /\u2013+/g;
const ANY_DASH = new RegExp(DASH);

/**
 * Replaces en and em dashes with plain punctuation.
 * Number ranges get a hyphen, spaced dashes and em dashes get a comma, other en dashes a hyphen.
 * Only for text the router writes itself; text copied from the operator's issues stays as is.
 */
export function cleanDashes(text: string): string {
  return text
    .replace(NUMBER_RANGE, "$1-$2")
    .replace(SPACED_DASH, ", ")
    .replace(EM_RUN, ", ")
    .replace(EN_RUN, "-")
    .replace(/^, /, "")
    .replace(/,\s*,/g, ",")
    .replace(/, $/, "");
}

/** Throws GuardrailError when the text still holds an en or em dash. Call after `cleanDashes`. */
export function assertNoDashes(text: string): void {
  if (ANY_DASH.test(text)) {
    throw new GuardrailError("router text holds an en or em dash");
  }
}
