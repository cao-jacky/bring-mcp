import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, type McpServer } from '@modelcontextprotocol/server';

export const MCP_PATH = '/mcp';
export const HEALTH_PATH = '/health';
const MIN_TOKEN_LENGTH = 32;

export type HttpConfig = {
  host: string;
  port: number;
  authToken: string;
};

/**
 * Reads the HTTP settings from the environment. A bearer token is mandatory:
 * this server holds the Bring! password, so anything that can reach the port
 * must not be able to use the account without it.
 */
export function resolveHttpConfig(environment: NodeJS.ProcessEnv = process.env): HttpConfig {
  const authToken = environment.MCP_AUTH_TOKEN ?? '';
  if (authToken.length < MIN_TOKEN_LENGTH) {
    throw new Error(
      `MCP_AUTH_TOKEN must be set to a random secret of at least ${MIN_TOKEN_LENGTH} characters when MCP_TRANSPORT=http ` +
        '(for example the output of `openssl rand -hex 32`).',
    );
  }

  const port = Number(environment.MCP_HTTP_PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid MCP_HTTP_PORT: ${environment.MCP_HTTP_PORT}`);
  }

  return { host: environment.MCP_HTTP_HOST ?? '127.0.0.1', port, authToken };
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Constant-time check of an `Authorization: Bearer <token>` header. */
export function isAuthorized(header: string | undefined, expectedToken: string): boolean {
  const match = /^Bearer\s+(.+)$/i.exec(header ?? '');
  if (!match) return false;
  // Hashing first gives equal-length buffers, so timingSafeEqual never throws or leaks the length.
  return timingSafeEqual(digest(match[1].trim()), digest(expectedToken));
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

/**
 * Builds the HTTP server: `GET /health` for container health checks (no auth,
 * reveals nothing), and the MCP endpoint at `/mcp` behind the bearer token.
 */
export function createBringHttpServer(
  serverFactory: () => McpServer,
  config: Pick<HttpConfig, 'authToken'>,
  onerror: (error: Error) => void = (error) => console.error('MCP HTTP error:', error),
): Server {
  const mcpHandler = toNodeHandler(createMcpHandler(serverFactory, { onerror }), { onerror });

  return createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;

    if (path === HEALTH_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
      sendJson(res, 200, { status: 'ok' });
      return;
    }

    if (path !== MCP_PATH) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }

    // MCP clients like Hermes call server-to-server and send no Origin header.
    // A browser always does, so refusing it blocks web pages from reaching this
    // endpoint (DNS rebinding, cross-site requests).
    if (req.headers.origin) {
      sendJson(res, 403, { error: 'Browser requests are not allowed' });
      return;
    }

    if (!isAuthorized(req.headers.authorization, config.authToken)) {
      sendJson(res, 401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
      return;
    }

    mcpHandler(req, res).catch((error: unknown) => {
      onerror(error instanceof Error ? error : new Error(String(error)));
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
    });
  });
}
