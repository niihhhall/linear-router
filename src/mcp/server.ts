/**
 * The router's MCP server (T13): registers every tool of `tools.ts` with the MCP SDK.
 *
 * A tool result is JSON text. A RouterError comes back as an error result with its class, message
 * and fix line (tech rule 11); any other error as a short internal error with no detail. Logs hold
 * the tool name, workspace slug and error class only (tech rule 8).
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RouterError } from "../domain/errors.js";
import { type McpDeps, ROUTER_TOOLS, type RouterTool } from "./tools.js";

export const MCP_SERVER_NAME = "linear-workspace-router";
export const MCP_SERVER_VERSION = "0.3.0";

export interface ToolReply {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

/** Runs one tool and shapes the reply. Exported for tests. */
export async function callTool(tool: RouterTool, args: unknown, deps: McpDeps): Promise<ToolReply> {
  const workspace =
    typeof args === "object" && args !== null && "workspace" in args
      ? String((args as { workspace: unknown }).workspace)
      : null;
  try {
    const result = await tool.run((args ?? {}) as Record<string, unknown>, deps);
    deps.log.info("mcp.tool", { tool: tool.name, workspace, ok: true });
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    const errorClass =
      err instanceof RouterError ? err.code : err instanceof Error ? err.name : "unknown";
    deps.log.warn("mcp.tool", { tool: tool.name, workspace, ok: false, errorClass });
    const text =
      err instanceof RouterError
        ? `${err.code}: ${err.message}\nFix: ${err.fixLine}`
        : errorClass === "ZodError"
          ? `Invalid input: ${err instanceof Error ? err.message : "check the arguments"}`
          : "Internal error: the router could not run this tool; check the router logs";
    return { content: [{ type: "text", text }], isError: true };
  }
}

export function createMcpServer(deps: McpDeps): McpServer {
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  for (const tool of ROUTER_TOOLS) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.input },
      async (args: unknown) => callTool(tool, args, deps),
    );
  }
  return server;
}
