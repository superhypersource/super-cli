import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { executeCoreTool, findToolByName, HTTP_READONLY_TOOLS } from "../core/tools.ts";
import { handleMcpMessage, MCP_TOOL_FORBIDDEN_CODE } from "../mcp/server.ts";
import type { ToolContext } from "../types.ts";
import { renderMissionControlHtml } from "./dashboard.ts";

export const CSRF_HEADER_NAME = "X-Super-CSRF-Token";
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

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

function getBoundPort(server: Server): number | null {
  const addr = server.address();
  if (addr && typeof addr === "object") {
    return addr.port;
  }
  return null;
}

function isValidLoopbackHost(hostHeader: string | undefined, boundPort: number | null): boolean {
  if (!hostHeader || boundPort === null) return false;
  const normalized = hostHeader.trim().toLowerCase();
  const allowed = new Set([
    `127.0.0.1:${boundPort}`,
    `localhost:${boundPort}`,
    `[::1]:${boundPort}`,
  ]);
  if (boundPort === 80) {
    allowed.add("127.0.0.1");
    allowed.add("localhost");
    allowed.add("[::1]");
  }
  return allowed.has(normalized);
}

function isValidLoopbackOrigin(originHeader: string | undefined, boundPort: number | null): boolean {
  if (originHeader === undefined) return true;
  if (boundPort === null) return false;

  const trimmed = originHeader.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" || trimmed !== parsed.origin) {
    return false;
  }
  if (!LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    return false;
  }
  const originPort = parsed.port ? Number(parsed.port) : 80;
  return originPort === boundPort;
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
  boundPort: number | null,
  csrfToken: string,
): string | null {
  if (boundPort === null) {
    return "Forbidden: server loopback address unavailable";
  }

  if (!isValidLoopbackHost(req.headers.host, boundPort)) {
    return "Forbidden: invalid Host header";
  }

  if (!isValidLoopbackOrigin(req.headers.origin, boundPort)) {
    return "Forbidden: invalid Origin header";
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
    const boundPort = getBoundPort(server);

    if (method === "GET" && pathname === "/") {
      if (!isValidLoopbackHost(req.headers.host, boundPort)) {
        sendJson(res, 403, { ok: false, error: "Forbidden: invalid Host header" });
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
      const authError = validateApiRequest(req, boundPort, csrfToken);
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
        if (!HTTP_READONLY_TOOLS.has(toolName)) {
          sendJson(res, 403, {
            ok: false,
            error: `Forbidden: tool "${toolName}" is not allowed over HTTP`,
          });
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
      const authError = validateApiRequest(req, boundPort, csrfToken);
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
        const response = await handleMcpMessage(body, ctx, {
          allowedTools: HTTP_READONLY_TOOLS,
        });
        const statusCode =
          response && "error" in response && response.error?.code === MCP_TOOL_FORBIDDEN_CODE
            ? 403
            : 200;
        sendJson(res, statusCode, response);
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
