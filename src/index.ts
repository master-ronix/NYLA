import { defineModule } from '@quixotic_mnemonics/swastik';
import type {
  CommandDeclaration,
  ModuleManifest,
  ModulePage,
  SwastikModule,
} from '@quixotic_mnemonics/swastik';
import { wordguardCommand } from './commands/wordguard.js';
import { badwordCommand, banwordCommand, softwordCommand } from './commands/tiers.js';
import { pardonCommand } from './commands/pardon.js';
import { badwordPage, banwordPage, pardonPage, softwordPage, wordguardPage } from './pages/nyla.pages.js';
import { nylaEvents, type ModuleEventHandler } from './events/nyla.events.js';
import { nylaComponents, type NylaComponentHandler } from './components/nyla.components.js';
import { captureRuntime, hasDatabase, repository } from './lib/runtime.js';
import manifestJson from './manifest.generated.js';

/** The runtime provides it; the module's `lib` is ES-only, so it is declared rather than widening the build. */
declare const console: { log: (...args: unknown[]) => void };

export interface NylaModule extends SwastikModule {
  readonly commands: readonly CommandDeclaration[];
  readonly pages: readonly ModulePage[];
  readonly events: readonly ModuleEventHandler[];
  readonly components: readonly NylaComponentHandler[];
}

/**
 * NYLA — graduated moderation as a marketplace module.
 *
 * It holds `data.sql` because a heat ledger cannot live in an evictable cache: losing it means silently
 * releasing every quarantined member. The grant is the deployment's (`MODULE_SQL_GRANTS`), never the
 * manifest's, and the client arrives through the core's global `Symbol.for('core.Db')` — this module never
 * builds one.
 *
 * THE EXPORTS BELOW ARE NAMED ON PURPOSE. The host reads `commands`, `pages`, `events`, `components` and the
 * lifecycle hooks off the module namespace by name, with no `default` fallback: a bundle that exports only
 * `default` loads as a manifest with nothing attached — the commands are announced and every invocation is
 * UNKNOWN_COMMAND, and the declared events fire into no handler at all.
 */
export const commands: readonly CommandDeclaration[] = [
  wordguardCommand,
  badwordCommand,
  banwordCommand,
  softwordCommand,
  pardonCommand,
];
export const pages: readonly ModulePage[] = [
  wordguardPage,
  badwordPage,
  banwordPage,
  softwordPage,
  pardonPage,
];
export const events: readonly ModuleEventHandler[] = nylaEvents;
export const components: readonly NylaComponentHandler[] = nylaComponents;
export const manifest = manifestJson as unknown as ModuleManifest;

/**
 * Capture the database handle and the config writer, then make sure the tables exist.
 *
 * The framework's migrate entrypoint runs CORE migrations only — nothing in the host reads a manifest's
 * `migrations` array — so a module that relied on its migration file having been run would read a table
 * that was never created. `ensureSchema()` is `CREATE TABLE IF NOT EXISTS` and runs once per load.
 */
export const onLoad = async (container: unknown): Promise<void> => {
  captureRuntime(container);
  if (!hasDatabase()) {
    console.log(
      'nyla-no-database: this deployment granted NYLA no SQL — MODULE_SQL_GRANTS must include "nyla"; the panels will open and no event will be moderated',
    );
    return;
  }
  try {
    await repository()?.ensureSchema();
  } catch (err) {
    console.log(`nyla-schema-failed: ${err instanceof Error ? err.message : String(err)}`);
  }
};

const nylaModule: NylaModule = {
  manifest,
  commands,
  pages,
  events,
  components,
  onLoad,
};

export default defineModule(nylaModule);
