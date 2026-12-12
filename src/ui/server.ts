import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { executeCoreTool, findToolByName, HTTP_READONLY_TOOLS } from "../core/tools.ts";
import { handleMcpMessage, MCP_TOOL_FORBIDDEN_CODE } from "../mcp/server.ts";
import type { ToolContext } from "../types.ts";
import { renderMissionControlHtml } from "./dashboard.ts";

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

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

function isJsonContentType(contentTypeHeader: string | undefined): boolean {
  if (!contentTypeHeader) return false;
  const mediaType = contentTypeHeader.split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType === "application/json";
}

function hasValidSessionToken(
  tokenHeader: string | string[] | undefined,
  expectedToken: string,
): boolean {
  if (typeof tokenHeader !== "string" || tokenHeader.length === 0) return false;
  const actualBuf = Buffer.from(tokenHeader, "utf8");
  const expectedBuf = Buffer.from(expectedToken, "utf8");
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

function validateApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  boundPort: number | null,
  apiToken: string,
): boolean {
  if (!isValidLoopbackHost(req.headers.host, boundPort)) {
    sendJson(res, 403, { ok: false, error: "Forbidden: invalid Host header" });
    return false;
  }
  if (!isValidLoopbackOrigin(req.headers.origin, boundPort)) {
    sendJson(res, 403, { ok: false, error: "Forbidden: cross-origin request rejected" });
    return false;
  }
  if (!hasValidSessionToken(req.headers["x-super-token"], apiToken)) {
    sendJson(res, 401, { ok: false, error: "Unauthorized: missing or invalid X-Super-Token" });
    return false;
  }
  if (!isJsonContentType(req.headers["content-type"])) {
    sendJson(res, 415, { ok: false, error: "Unsupported Media Type: expected application/json" });
    return false;
  }
  return true;
}

export function createUiServer(ctx: ToolContext): Server {
  const apiToken = randomBytes(32).toString("hex");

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
      res.end(renderMissionControlHtml(ctx.cwd, { mode: "live", apiToken }));
      return;
    }

    if (method === "POST" && pathname === "/api/run") {
      if (!validateApiRequest(req, res, boundPort, apiToken)) {
        return;
      }
      try {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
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
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : "Invalid request",
        });
      }
      return;
    }

    if (method === "POST" && pathname === "/api/mcp") {
      if (!validateApiRequest(req, res, boundPort, apiToken)) {
        return;
      }
      try {
        const body = await readJsonBody(req);
        const response = await handleMcpMessage(body, ctx, {
          allowedTools: HTTP_READONLY_TOOLS,
        });
        const statusCode =
          response && "error" in response && response.error?.code === MCP_TOOL_FORBIDDEN_CODE
            ? 403
            : 200;
        sendJson(res, statusCode, response);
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
