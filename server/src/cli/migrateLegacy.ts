import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ContentAddressedStore } from '../assets/contentAddressedStore.js';
import { createDatabase } from '../db/database.js';
import { LegacyImporter } from '../import/legacyImporter.js';

type CliOptions = {
  sourceRoot: string;
  databasePath: string;
  assetsRoot: string;
  dryRun: boolean;
  batchId?: string;
};

export async function main(argv = process.argv.slice(2)): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  const database = createDatabase(options.dryRun ? ':memory:' : options.databasePath);
  try {
    const summary = await new LegacyImporter({
      sourceRoot: options.sourceRoot,
      database,
      store: new ContentAddressedStore(options.assetsRoot),
      dryRun: options.dryRun,
      batchId: options.batchId,
    }).run();
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    return 0;
  } finally {
    database.close();
  }
}

function parseArgs(argv: string[]): CliOptions {
  const values = new Map<string, string>();
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (!argument.startsWith('--')) throw new Error(`Unknown argument: ${argument}`);
    const key = argument.slice(2);
    if (!['source-root', 'db', 'assets-root', 'batch-id'].includes(key)) throw new Error(`Unknown argument: ${argument}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for --${key}`);
    values.set(key, value);
    index += 1;
  }
  const sourceRoot = values.get('source-root');
  const databasePath = values.get('db');
  const assetsRoot = values.get('assets-root');
  if (!sourceRoot || !databasePath || !assetsRoot) {
    throw new Error('Usage: migrateLegacy --source-root <path> --db <path> --assets-root <path> [--dry-run] [--batch-id <id>]');
  }
  return { sourceRoot: path.resolve(sourceRoot), databasePath: path.resolve(databasePath), assetsRoot: path.resolve(assetsRoot), dryRun, batchId: values.get('batch-id') };
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  main().then((code) => { process.exitCode = code; }).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
