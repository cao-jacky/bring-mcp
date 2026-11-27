import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { BringService } from '../src/bringClient.js';
import { createBringHttpServer, isAuthorized, resolveHttpConfig } from '../src/http.js';
import { resolveTransport } from '../src/index.js';
import { createBringServer } from '../src/server.js';

const TOKEN = 'a'.repeat(64);
const listUuid = '11111111-1111-4111-8111-111111111111';

const fakeService = {
  loadLists: jest.fn().mockResolvedValue({ lists: [{ listUuid, name: 'Groceries' }] }),
} as unknown as BringService;

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createBringHttpServer(
    () => createBringServer(fakeService, '2.0.0-test'),
    { authToken: TOKEN },
    () => undefined,
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('HTTP configuration', () => {
  it('requires a long enough auth token', () => {
    expect(() => resolveHttpConfig({})).toThrow('MCP_AUTH_TOKEN');
    expect(() => resolveHttpConfig({ MCP_AUTH_TOKEN: 'short' })).toThrow('at least 32');
    expect(resolveHttpConfig({ MCP_AUTH_TOKEN: TOKEN })).toEqual({ host: '127.0.0.1', port: 3000, authToken: TOKEN });
  });

  it('validates the port and transport', () => {
    expect(() => resolveHttpConfig({ MCP_AUTH_TOKEN: TOKEN, MCP_HTTP_PORT: 'abc' })).toThrow('MCP_HTTP_PORT');
    expect(resolveTransport({})).toBe('stdio');
    expect(resolveTransport({ MCP_TRANSPORT: 'HTTP' })).toBe('http');
    expect(() => resolveTransport({ MCP_TRANSPORT: 'sse' })).toThrow('MCP_TRANSPORT');
  });

  it('checks bearer tokens exactly', () => {
    expect(isAuthorized(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(isAuthorized(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(isAuthorized(TOKEN, TOKEN)).toBe(false);
    expect(isAuthorized(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(isAuthorized(undefined, TOKEN)).toBe(false);
  });
});

describe('HTTP server', () => {
  it('answers health checks without auth', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('rejects MCP requests without the right token', async () => {
    for (const headers of [{}, { Authorization: 'Bearer wrong' }] as Record<string, string>[]) {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: '{}',
      });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
    }
  });

  it('rejects browser requests even with a valid token', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(403);
  });

  it('returns 404 for other paths', async () => {
    expect((await fetch(`${baseUrl}/`)).status).toBe(404);
  });

  it.each([
    ['legacy (2025) client', undefined],
    ['modern client', { versionNegotiation: { mode: { pin: '2026-07-28' } } }],
  ] as const)('serves tools to an authenticated %s', async (_label, options) => {
    const client = new Client({ name: 'http-test', version: '1.0.0' }, options as never);
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
    });
    await client.connect(transport);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toContain('loadLists');

      const result = await client.callTool({ name: 'loadLists', arguments: {} });
      expect(result.structuredContent).toEqual({ lists: [{ listUuid, name: 'Groceries' }] });
    } finally {
      await client.close();
    }
  });
});
