#!/usr/bin/env node

import 'dotenv/config';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { BringClient } from './bringClient.js';
import { createBringHttpServer, MCP_PATH, resolveHttpConfig } from './http.js';
import { readPackageVersion } from './packageInfo.js';
import { createBringServer } from './server.js';

export type BringCredentials = {
  email: string;
  password: string;
  usesLegacyNames: boolean;
};

export function resolveCredentials(environment: NodeJS.ProcessEnv = process.env): BringCredentials {
  const email = environment.BRING_EMAIL ?? environment.MAIL;
  const password = environment.BRING_PASSWORD ?? environment.PW;

  if (!email || !password) {
    throw new Error(
      'Missing BRING_EMAIL or BRING_PASSWORD environment variables. Please provide your Bring! credentials through the environment or a .env file.',
    );
  }

  return {
    email,
    password,
    usesLegacyNames: !environment.BRING_EMAIL || !environment.BRING_PASSWORD,
  };
}

export type Transport = 'stdio' | 'http';

export function resolveTransport(environment: NodeJS.ProcessEnv = process.env): Transport {
  const transport = (environment.MCP_TRANSPORT ?? 'stdio').toLowerCase();
  if (transport !== 'stdio' && transport !== 'http') {
    throw new Error(`Invalid MCP_TRANSPORT "${environment.MCP_TRANSPORT}". Use "stdio" or "http".`);
  }
  return transport;
}

export function main(): void {
  const credentials = resolveCredentials();
  if (credentials.usesLegacyNames) {
    console.error(
      'Deprecation warning: MAIL and PW are legacy aliases. Please migrate to BRING_EMAIL and BRING_PASSWORD.',
    );
  }

  const transport = resolveTransport();
  const version = readPackageVersion();
  // One client for the whole process, so the Bring! login is reused across
  // connections and HTTP requests instead of repeated for each one.
  const client = new BringClient(credentials.email, credentials.password);
  const serverFactory = () => createBringServer(client, version);

  if (transport === 'http') {
    const config = resolveHttpConfig();
    const httpServer = createBringHttpServer(serverFactory, config);
    httpServer.listen(config.port, config.host, () => {
      console.error(
        `MCP server for Bring! API v${version} is listening on http://${config.host}:${config.port}${MCP_PATH}`,
      );
    });
    const shutdown = () => httpServer.close(() => process.exit(0));
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
    return;
  }

  serveStdio(serverFactory, {
    legacy: 'serve',
    onerror: (error) => console.error('MCP transport error:', error),
  });
  console.error(`MCP server for Bring! API v${version} is running on STDIO`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error('Fatal error starting MCP server:', error);
    process.exitCode = 1;
  }
}
