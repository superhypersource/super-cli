import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { executeCoreTool, findToolByName, ToolArgumentValidationError } from "../core/tools.ts";
import { handleMcpMessage } from "../mcp/server.ts";
import type { ToolContext } from "../types.ts";
import { renderMissionControlHtml } from "./dashboard.ts";

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw.length === 0) return {};
  return JSON.parse(raw);
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

export function createUiServer(ctx: ToolContext): Server {
  return createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const pathname = (req.url ?? "/").split("?")[0];

    if (method === "GET" && pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(renderMissionControlHtml(ctx.cwd, { mode: "live" }));
      return;
    }

    if (method === "POST" && pathname === "/api/run") {
      let body: Record<string, unknown>;
      try {
        body = (await readJsonBody(req)) as Record<string, unknown>;
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : "Invalid JSON request",
        });
        return;
      }

      const toolName = typeof body.tool === "string" ? body.tool : "";
      if (!findToolByName(toolName)) {
        sendJson(res, 400, { ok: false, error: `Unknown tool: ${toolName}` });
        return;
      }
      if (
        body.arguments !== undefined &&
        (typeof body.arguments !== "object" || body.arguments === null || Array.isArray(body.arguments))
      ) {
        sendJson(res, 400, { ok: false, error: "Field \"arguments\" must be a JSON object" });
        return;
      }
      const args = (body.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = await executeCoreTool(toolName, args, ctx);
        sendJson(res, 200, result);
      } catch (err) {
        if (err instanceof ToolArgumentValidationError) {
          sendJson(res, 400, { ok: false, error: err.message, errors: err.errors });
          return;
        }
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : "Internal server error",
        });
      }
      return;
    }

    if (method === "POST" && pathname === "/api/mcp") {
      try {
        const body = await readJsonBody(req);
        const response = await handleMcpMessage(body, ctx);
        sendJson(res, 200, response);
      } catch {
        sendJson(res, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
      }
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  });
}

export async function startUiServer(ctx: ToolContext, port = 4173): Promise<Server> {
  const server = createUiServer(ctx);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  return server;
}
