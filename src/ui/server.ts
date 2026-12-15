import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { executeCoreTool, findToolByName } from "../core/tools.ts";
import { handleMcpMessage } from "../mcp/server.ts";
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

function getAllowedLoopbackHosts(server: Server): Set<string> {
  const addr = server.address();
  if (!addr || typeof addr !== "object" || !addr.port) {
    return new Set();
  }
  const boundHost = addr.family === "IPv6" ? `[${addr.address}]` : addr.address;
  const hosts = new Set<string>([`${boundHost}:${addr.port}`.toLowerCase()]);
  if (addr.address === "127.0.0.1" || addr.address === "::1") {
    hosts.add(`127.0.0.1:${addr.port}`);
    hosts.add(`localhost:${addr.port}`);
  }
  return hosts;
}

function validateHostHeader(
  req: IncomingMessage,
  server: Server,
): { ok: true; host: string } | { ok: false; error: string } {
  const allowedHosts = getAllowedLoopbackHosts(server);
  if (allowedHosts.size === 0) {
    return { ok: false, error: "Forbidden: server loopback address unavailable" };
  }

  const hostHeader = req.headers.host;
  const normalizedHost = typeof hostHeader === "string" ? hostHeader.trim().toLowerCase() : "";
  if (!normalizedHost || !allowedHosts.has(normalizedHost)) {
    return { ok: false, error: "Forbidden: invalid Host header" };
  }

  return { ok: true, host: normalizedHost };
}

function isJsonContentType(header: string | string[] | undefined): boolean {
  if (typeof header !== "string") return false;
  const mediaType = header.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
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
  const hostCheck = validateHostHeader(req, server);
  if (!hostCheck.ok) {
    return hostCheck.error;
  }

  const originHeader = req.headers.origin;
  if (originHeader !== undefined) {
    if (
      typeof originHeader !== "string" ||
      originHeader.trim().toLowerCase() !== `http://${hostCheck.host}`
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

  const server = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const pathname = (req.url ?? "/").split("?")[0];

    if (method === "GET" && pathname === "/") {
      const hostCheck = validateHostHeader(req, server);
      if (!hostCheck.ok) {
        sendJson(res, 403, { ok: false, error: hostCheck.error });
        return;
      }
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

      try {
        const response = await handleMcpMessage(body, ctx);
        sendJson(res, 200, response);
      } catch (err) {
        const reqId =
          typeof body === "object" &&
          body !== null &&
          !Array.isArray(body) &&
          "id" in body &&
          (typeof (body as { id: unknown }).id === "string" ||
            typeof (body as { id: unknown }).id === "number")
            ? (body as { id: string | number }).id
            : null;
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
