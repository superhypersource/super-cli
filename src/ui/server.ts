import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { executeCoreTool, findToolByName } from "../core/tools.ts";
import {
  DEFAULT_MAX_BODY_BYTES,
  PayloadTooLargeError,
  formatServerBindError,
  readLimitedBody,
  resolvePositiveInt,
} from "../lifecycle.ts";
import { handleMcpMessage } from "../mcp/server.ts";
import type { ToolContext } from "../types.ts";
import { renderMissionControlHtml } from "./dashboard.ts";

export interface UiServerOptions {
  maxBodyBytes?: number;
  isDraining?: () => boolean;
}

async function readJsonBody(req: IncomingMessage, maxBodyBytes: number): Promise<unknown> {
  const raw = (await readLimitedBody(req, maxBodyBytes)).trim();
  if (raw.length === 0) return {};
  return JSON.parse(raw);
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

export function createUiServer(ctx: ToolContext, options: UiServerOptions = {}): Server {
  const maxBodyBytes = resolvePositiveInt(
    options.maxBodyBytes ?? process.env.SUPER_CLI_MAX_BODY_BYTES,
    DEFAULT_MAX_BODY_BYTES,
  );
  const isDraining = options.isDraining ?? (() => false);

  return createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const pathname = (req.url ?? "/").split("?")[0];

    if (method === "GET" && pathname === "/health") {
      const draining = Boolean(isDraining());
      sendJson(
        res,
        draining ? 503 : 200,
        {
          status: draining ? "draining" : "ok",
          ready: !draining,
          draining,
          service: "super-cli-ui",
        },
        draining ? { Connection: "close" } : {},
      );
      return;
    }

    if (method === "GET" && pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(renderMissionControlHtml(ctx.cwd, { mode: "live" }));
      return;
    }

    if (method === "POST" && pathname === "/api/run") {
      try {
        const body = (await readJsonBody(req, maxBodyBytes)) as Record<string, unknown>;
        const toolName = typeof body.tool === "string" ? body.tool : "";
        if (!findToolByName(toolName)) {
          sendJson(res, 400, { ok: false, error: `Unknown tool: ${toolName}` });
          return;
        }
        const args =
          typeof body.arguments === "object" && body.arguments !== null && !Array.isArray(body.arguments)
            ? (body.arguments as Record<string, unknown>)
            : {};
        const result = await executeCoreTool(toolName, args, ctx);
        sendJson(res, 200, result);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          res.writeHead(413, {
            "Content-Type": "application/json; charset=utf-8",
            Connection: "close",
          });
          res.end(JSON.stringify({ ok: false, error: err.message }), () => {
            req.destroy();
          });
          return;
        }
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : "Invalid request",
        });
      }
      return;
    }

    if (method === "POST" && pathname === "/api/mcp") {
      try {
        const body = await readJsonBody(req, maxBodyBytes);
        const response = await handleMcpMessage(body, ctx);
        sendJson(res, 200, response);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          res.writeHead(413, {
            "Content-Type": "application/json; charset=utf-8",
            Connection: "close",
          });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: { code: -32600, message: err.message },
            }),
            () => {
              req.destroy();
            },
          );
          return;
        }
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

export async function startUiServer(
  ctx: ToolContext,
  port = 4173,
  options: UiServerOptions = {},
): Promise<Server> {
  const server = createUiServer(ctx, options);
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off("listening", onListening);
      reject(
        new Error(formatServerBindError(err, { host: "127.0.0.1", port, serviceName: "super-cli-ui" })),
      );
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
  return server;
}
