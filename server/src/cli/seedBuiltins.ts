import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ContentAddressedStore } from '../assets/contentAddressedStore.js';
import { createDatabase } from '../db/database.js';
import { seedBuiltins, type BuiltinSeedOptions } from '../import/builtinSeeder.js';

export type SeedCliOptions = Omit<BuiltinSeedOptions, 'database' | 'store'> & {
  databasePath: string;
  assetsRoot: string;
  dryRun: boolean;
};

export function parseSeedArgs(argv: string[]): SeedCliOptions {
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
    if (!['source-root', 'db', 'assets-root'].includes(key)) throw new Error(`Unknown argument: ${argument}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for --${key}`);
    values.set(key, value);
    index += 1;
  }
  const sourceRoot = values.get('source-root');
  if (!sourceRoot) throw new Error('Usage: seed:builtins --source-root <path> [--db <path>] [--assets-root <path>] [--dry-run]');
  const resolvedSourceRoot = path.resolve(sourceRoot);
  if (!fs.existsSync(resolvedSourceRoot) || !fs.statSync(resolvedSourceRoot).isDirectory()) {
    throw new Error(`source-root does not exist or is not a directory: ${resolvedSourceRoot}`);
  }
  return {
    sourceRoot: resolvedSourceRoot,
    databasePath: path.resolve(values.get('db') ?? '.data/business.sqlite'),
    assetsRoot: path.resolve(values.get('assets-root') ?? '.data/assets'),
    dryRun,
  };
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  let options: SeedCliOptions;
  try {
    options = parseSeedArgs(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  const database = createDatabase(options.dryRun ? ':memory:' : options.databasePath);
  try {
    const summary = await seedBuiltins({
      sourceRoot: options.sourceRoot,
      database,
      store: new ContentAddressedStore(options.assetsRoot),
      dryRun: options.dryRun,
    });
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    return 1;
  } finally {
    database.close();
  }
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  main().then((code) => { process.exitCode = code; }).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
