import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContentAddressedStore } from './assets/contentAddressedStore.js';
import { CatalogRepository, CatalogStore } from './catalog/catalogStore.js';
import { createDatabase, type SqliteDatabase } from './db/database.js';
import { createBusinessServer } from './http/server.js';
import { ComfyClient } from './render/comfyClient.js';

export type RuntimeConfig = {
  host: string;
  port: number;
  databasePath: string;
  assetsRoot: string;
  catalogRoot?: string;
  comfyuiUrl?: string;
  comfyuiApiKey?: string;
};

export function readRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const port = Number(env.BUSINESS_PORT ?? '8787');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('BUSINESS_PORT must be an integer between 1 and 65535');
  }
  const comfyuiUrl = env.COMFYUI_URL?.trim();
  return {
    host: env.BUSINESS_HOST || '0.0.0.0',
    port,
    databasePath: env.BUSINESS_DB_PATH || '/data/business.sqlite',
    assetsRoot: env.BUSINESS_ASSETS_ROOT || '/data/assets',
    ...(env.BUSINESS_CATALOG_ROOT?.trim() ? { catalogRoot: env.BUSINESS_CATALOG_ROOT.trim() } : {}),
    ...(comfyuiUrl ? { comfyuiUrl } : {}),
    ...(env.COMFYUI_API_KEY ? { comfyuiApiKey: env.COMFYUI_API_KEY } : {}),
  };
}

export async function startBusinessServer(config = readRuntimeConfig()): Promise<{
  close: () => Promise<void>;
}> {
  const catalog = new CatalogRepository(new CatalogStore(config.catalogRoot ?? '/app/catalog'));
  await catalog.assertReady();
  await Promise.all([mkdir(dirname(config.databasePath), { recursive: true }), mkdir(config.assetsRoot, { recursive: true })]);
  const database = createDatabase(config.databasePath);
  const contentStore = new ContentAddressedStore(config.assetsRoot);
  const comfyClient = config.comfyuiUrl
    ? new ComfyClient({ baseUrl: config.comfyuiUrl, ...(config.comfyuiApiKey ? { apiKey: config.comfyuiApiKey } : {}) })
    : undefined;
  const server = createBusinessServer({ database, contentStore, catalog, comfyClient });

  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(config.port, config.host, () => {
        server.off('error', rejectListen);
        resolveListen();
      });
    });
  } catch (error) {
    database.close();
    throw error;
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => (error ? rejectClose(error) : resolveClose()));
    });
    database.close();
  };

  return { close };
}

async function main(): Promise<void> {
  const config = readRuntimeConfig();
  const running = await startBusinessServer(config);
  const shutdown = async () => {
    await running.close();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  console.log(`Wardrobe business server listening on ${config.host}:${config.port}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
