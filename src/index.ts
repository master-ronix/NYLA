import { defineModule } from '@quixotic_mnemonics/swastik';
import type {
  CommandDeclaration,
  ModuleManifest,
  ModulePage,
  SwastikModule,
} from '@quixotic_mnemonics/swastik';
import { nylaStatusCommand } from './commands/nyla-status.js';
import { nylaResetCommand } from './commands/nyla-reset.js';
import { nylaWordlistCommand } from './commands/nyla-wordlist.js';
import { nylaStatusPage } from './pages/nyla-status.page.js';
import { nylaResetPage } from './pages/nyla-reset.page.js';
import { nylaWordlistPage } from './pages/nyla-wordlist.page.js';
import manifestJson from '../manifest.json' with { type: 'json' };

export interface NylaModule extends SwastikModule {
  readonly commands: readonly CommandDeclaration[];
  readonly pages: readonly ModulePage[];
}

/**
 * NYLA — graduated moderation as a marketplace module.
 *
 * It holds `data.sql` because a heat ledger cannot live in an evictable cache: losing it means silently
 * releasing every muted member. The grant is the deployment's (`MODULE_SQL_GRANTS`), never the manifest's,
 * and the client arrives through the core's global `Symbol.for('core.Db')` — this module never builds one.
 */
const nylaModule: NylaModule = {
  manifest: manifestJson as unknown as ModuleManifest,
  commands: [nylaStatusCommand, nylaWordlistCommand, nylaResetCommand],
  pages: [nylaStatusPage, nylaWordlistPage, nylaResetPage],
};

export default defineModule(nylaModule);
