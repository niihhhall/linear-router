/** JSON line logger for Render logs: one object per line with time, level, event and id fields. */

import type { LogPort, LogValue } from "../adapters/log-port.js";

type Level = "info" | "warn" | "error";

export function createJsonLog(
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
  clock: () => Date = () => new Date(),
): LogPort {
  const emit =
    (level: Level) =>
    (event: string, fields: Record<string, LogValue> = {}) => {
      // Fields first, so a field can never replace the time, level or event.
      write(JSON.stringify({ ...fields, at: clock().toISOString(), level, event }));
    };
  return { info: emit("info"), warn: emit("warn"), error: emit("error") };
}
