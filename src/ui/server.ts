import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { executeCoreTool, findToolByName } from "../core/tools.ts";
import { handleMcpMessage, type McpLogLevelState } from "../mcp/server.ts";
import type { ToolContext } from "../types.ts";
import { renderMissionControlHtml } from "./dashboard.ts";

export const CSRF_HEADER_NAME = "X-Super-CSRF-Token";
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

export interface UiServerOptions {
  maxBodyBytes?: number;
  csrfToken?: string;
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds limit of ${maxBytes} bytes`);
    this.name = "PayloadTooLargeError";
  }
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const contentLengthHeader = req.headers["content-length"];
  if (typeof contentLengthHeader === "string") {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw.length === 0) return {};
  return JSON.parse(raw);
}

function getExpectedLoopbackHost(server: Server): string | null {
  const addr = server.address();
  if (!addr || typeof addr !== "object") {
    return null;
  }
  const host = addr.family === "IPv6" ? `[${addr.address}]` : addr.address;
  return `${host}:${addr.port}`.toLowerCase();
}

function isJsonContentType(header: string | string[] | undefined): boolean {
  if (typeof header !== "string") return false;
  const mediaType = header.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

function acceptsEventStream(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (typeof raw !== "string") return false;
  return raw
    .split(",")
    .some((part) => part.split(";")[0]?.trim().toLowerCase() === "text/event-stream");
}

function tokensMatch(provided: string | string[] | undefined, expected: string): boolean {
  if (typeof provided !== "string" || provided.length === 0 || expected.length === 0) {
    return false;
  }
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

function validateApiRequest(
  req: IncomingMessage,
  server: Server,
  csrfToken: string,
): string | null {
  const expectedHost = getExpectedLoopbackHost(server);
  if (!expectedHost) {
    return "Forbidden: server loopback address unavailable";
  }

  const hostHeader = req.headers.host;
  if (typeof hostHeader !== "string" || hostHeader.trim().toLowerCase() !== expectedHost) {
    return "Forbidden: invalid Host header";
  }

  const originHeader = req.headers.origin;
  if (originHeader !== undefined) {
    if (
      typeof originHeader !== "string" ||
      originHeader.trim().toLowerCase() !== `http://${expectedHost}`
    ) {
      return "Forbidden: invalid Origin header";
    }
  }

  if (!isJsonContentType(req.headers["content-type"])) {
    return "Forbidden: Content-Type must be application/json";
  }

  const providedToken = req.headers[CSRF_HEADER_NAME.toLowerCase()];
  if (!tokensMatch(providedToken, csrfToken)) {
    return "Forbidden: invalid or missing CSRF token";
  }

  return null;
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

export function createUiServer(ctx: ToolContext, options: UiServerOptions = {}): Server {
  const csrfToken = options.csrfToken ?? randomBytes(32).toString("hex");
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const logLevelState: McpLogLevelState = { level: "debug" };

  const server = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const pathname = (req.url ?? "/").split("?")[0];

    if (method === "GET" && pathname === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(renderMissionControlHtml(ctx.cwd, { mode: "live", csrfToken }));
      return;
    }

    if (method === "POST" && pathname === "/api/run") {
      const authError = validateApiRequest(req, server, csrfToken);
      if (authError) {
        sendJson(res, 403, { ok: false, error: authError });
        return;
      }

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
          sendJson(res, 413, { ok: false, error: err.message });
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
      const authError = validateApiRequest(req, server, csrfToken);
      if (authError) {
        sendJson(res, 403, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32003, message: authError },
        });
        return;
      }

      let body: unknown;
      try {
        body = await readJsonBody(req, maxBodyBytes);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJson(res, 413, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32000, message: err.message },
          });
          return;
        }
        sendJson(res, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
        return;
      }

      const wantsSse = acceptsEventStream(req.headers.accept);
      const reqId =
        typeof body === "object" &&
        body !== null &&
        !Array.isArray(body) &&
        "id" in body &&
        (typeof (body as { id: unknown }).id === "string" ||
          typeof (body as { id: unknown }).id === "number")
          ? (body as { id: string | number }).id
          : null;

      if (wantsSse) {
        const abortController = new AbortController();
        let streamClosed = false;
        const onDisconnect = () => {
          if (!res.writableEnded) {
            streamClosed = true;
            abortController.abort(new Error("Client disconnected"));
          }
        };
        req.on("aborted", onDisconnect);
        res.on("close", onDisconnect);

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        res.flushHeaders?.();

        const writeSseEvent = (payload: unknown): void => {
          if (streamClosed || res.writableEnded || res.destroyed) return;
          res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
        };

        try {
          const response = await handleMcpMessage(body, ctx, {
            signal: abortController.signal,
            logLevelState,
            sendNotification: (frame) => {
              writeSseEvent(frame);
            },
          });
          if (response !== null && !streamClosed && !res.writableEnded) {
            writeSseEvent(response);
          }
          if (!res.writableEnded) {
            res.end();
          }
        } catch (err) {
          if (!streamClosed && !res.writableEnded) {
            writeSseEvent({
              jsonrpc: "2.0",
              id: reqId,
              error: {
                code: -32603,
                message: err instanceof Error ? err.message : "Internal error",
              },
            });
            res.end();
          }
        } finally {
          req.off("aborted", onDisconnect);
          res.off("close", onDisconnect);
        }
        return;
      }

      try {
        const response = await handleMcpMessage(body, ctx, { logLevelState });
        sendJson(res, 200, response);
      } catch (err) {
        sendJson(res, 500, {
          jsonrpc: "2.0",
          id: reqId,
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : "Internal error",
          },
        });
      }
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  });

  return server;
}

export async function startUiServer(ctx: ToolContext, port = 4173): Promise<Server> {
  const server = createUiServer(ctx);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  return server;
}
