/**
 * The ledger, kept in the module's own config namespace.
 *
 * WHY THIS EXISTS. `data.sql` is granted by the DEPLOYMENT (`MODULE_SQL_GRANTS`), never by the tier — so a
 * deployment that did not name `nyla` hands the module no database at all. Without a second store the module
 * loads, renders its panels, and moderates nothing: every command answers "no database access".
 *
 * `config.write` is baseline — every tier holds it — and `guild_configs` is a real table, so the module's own
 * namespace is durable storage this module is always allowed to use. This is the fallback: when the
 * deployment does grant SQL the repository is used instead, because a row per member is the right shape at
 * scale and this is one JSON document per guild.
 *
 * It is the same `HeatStore` interface, so the service, the panels and the events do not know which one they
 * have. Writes are serialised per guild inside the process: read-modify-write over one document loses an
 * update if two message handlers interleave at an await.
 */
import type { HeatRow, WordTier } from './heat-repository.js';
import { WORD_TIERS } from './heat-repository.js';
import type { HeatStore } from '../services/nyla-service.js';
import type { WordLists } from '../services/violation-scan.js';

/** The key inside the module's namespace. Underscored so it cannot collide with a setting name. */
export const LEDGER_KEY = '_ledger';

interface StoredRow {
  heat: number;
  violations: number;
  muted: boolean;
  updatedAt: number;
  /** Report strikes (2026-12-29). A pardon clears the heat and the quarantine, never these. */
  strikes: number;
  /** True once three strikes quarantined the member for good. */
  permanent: boolean;
}

interface ReportEntry {
  reporters: string[];
  updatedAt: number;
}

interface Ledger {
  heat: Record<string, StoredRow>;
  words: Partial<Record<WordTier, string[]>>;
  /** messageId → the distinct members who reported it (mass report protection, 2026-12-29). */
  reports: Record<string, ReportEntry>;
  /** The last report serial this guild was given (2026-12-29). */
  serial: number;
}

export interface LedgerSurface {
  read(guildId: string): Promise<Record<string, unknown>>;
  write(guildId: string, patch: Record<string, unknown>): Promise<void>;
}

/** A row nobody has touched for this long, with no heat and no mute, is history rather than state. */
const PRUNE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

function emptyLedger(): Ledger {
  return { heat: {}, words: {}, reports: {}, serial: 0 };
}

/** A report tally older than this is stale and is pruned with the rest. */
const REPORT_PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;

function readLedger(namespace: Record<string, unknown>): Ledger {
  const raw = namespace[LEDGER_KEY];
  if (raw === null || typeof raw !== 'object') return emptyLedger();
  const candidate = raw as { heat?: unknown; words?: unknown; reports?: unknown; serial?: unknown };
  const heat: Record<string, StoredRow> = {};
  if (candidate.heat !== null && typeof candidate.heat === 'object') {
    for (const [userId, value] of Object.entries(candidate.heat as Record<string, unknown>)) {
      const row = value as Partial<StoredRow> | null;
      if (row === null || typeof row !== 'object') continue;
      heat[userId] = {
        heat: typeof row.heat === 'number' ? row.heat : 0,
        violations: typeof row.violations === 'number' ? row.violations : 0,
        muted: row.muted === true,
        updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : 0,
        strikes: typeof row.strikes === 'number' ? row.strikes : 0,
        permanent: row.permanent === true,
      };
    }
  }
  const words: Partial<Record<WordTier, string[]>> = {};
  if (candidate.words !== null && typeof candidate.words === 'object') {
    for (const tier of WORD_TIERS) {
      const list = (candidate.words as Record<string, unknown>)[tier];
      if (Array.isArray(list)) words[tier] = list.filter((w): w is string => typeof w === 'string');
    }
  }
  const reports: Record<string, ReportEntry> = {};
  if (candidate.reports !== null && typeof candidate.reports === 'object') {
    for (const [messageId, value] of Object.entries(candidate.reports as Record<string, unknown>)) {
      const entry = value as Partial<ReportEntry> | null;
      if (entry === null || typeof entry !== 'object') continue;
      const reporters = Array.isArray(entry.reporters)
        ? entry.reporters.filter((r): r is string => typeof r === 'string')
        : [];
      reports[messageId] = {
        reporters,
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
      };
    }
  }
  const serial = typeof candidate.serial === 'number' ? candidate.serial : 0;
  return { heat, words, reports, serial };
}

export class ConfigHeatStore implements HeatStore {
  /** One write at a time per guild: read-modify-write over a document is not atomic by itself. */
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly surface: LedgerSurface,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private serialise<T>(guildId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(guildId) ?? Promise.resolve();
    const next = previous.then(work, work);
    this.queues.set(
      guildId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }

  private async load(guildId: string): Promise<Ledger> {
    return readLedger(await this.surface.read(guildId));
  }

  private async save(guildId: string, ledger: Ledger): Promise<void> {
    const cutoff = this.now() - PRUNE_AFTER_MS;
    for (const [userId, row] of Object.entries(ledger.heat)) {
      // A row that still carries strikes is a RECORD, not stale state: a pardon leaves it in place.
      if (row.heat <= 0 && !row.muted && row.strikes === 0 && row.updatedAt < cutoff) {
        delete ledger.heat[userId];
      }
    }
    const reportCutoff = this.now() - REPORT_PRUNE_AFTER_MS;
    for (const [messageId, entry] of Object.entries(ledger.reports)) {
      if (entry.updatedAt < reportCutoff) delete ledger.reports[messageId];
    }
    await this.surface.write(guildId, { [LEDGER_KEY]: ledger });
  }

  async find(guildId: string, userId: string): Promise<HeatRow | null> {
    const ledger = await this.load(guildId);
    const row = ledger.heat[userId];
    if (row === undefined) return null;
    return { guildId, userId, ...row };
  }

  async upsert(row: HeatRow): Promise<void> {
    await this.serialise(row.guildId, async () => {
      const ledger = await this.load(row.guildId);
      ledger.heat[row.userId] = {
        heat: row.heat,
        violations: row.violations,
        muted: row.muted,
        updatedAt: row.updatedAt,
        strikes: row.strikes ?? 0,
        permanent: row.permanent === true,
      };
      await this.save(row.guildId, ledger);
    });
  }

  /**
   * Pardon (2026-12-29): the heat, the violations and the quarantine go — the STRIKE RECORD stays.
   * A member pardoned after three strikes keeps those three strikes; the next strike quarantines them
   * for good again.
   */
  async reset(guildId: string, userId: string): Promise<void> {
    await this.serialise(guildId, async () => {
      const ledger = await this.load(guildId);
      const row = ledger.heat[userId];
      if (row === undefined) return;
      if (row.strikes > 0) {
        ledger.heat[userId] = {
          heat: 0,
          violations: 0,
          muted: false,
          updatedAt: this.now(),
          strikes: row.strikes,
          permanent: false,
        };
      } else {
        delete ledger.heat[userId];
      }
      await this.save(guildId, ledger);
    });
  }

  /** The next report serial for the guild (2026-12-29) — one counter, never reused. */
  async nextReportSerial(guildId: string): Promise<number> {
    return await this.serialise(guildId, async () => {
      const ledger = await this.load(guildId);
      ledger.serial += 1;
      await this.save(guildId, ledger);
      return ledger.serial;
    });
  }

  async words(guildId: string): Promise<WordLists> {
    const ledger = await this.load(guildId);
    return {
      softword: ledger.words.softword ?? [],
      badword: ledger.words.badword ?? [],
      banword: ledger.words.banword ?? [],
      whitelist: ledger.words.whitelist ?? [],
      regex: ledger.words.regex ?? [],
    };
  }

  async wordsFor(guildId: string, tier: WordTier): Promise<readonly string[]> {
    return (await this.load(guildId)).words[tier] ?? [];
  }

  async hasWord(guildId: string, tier: WordTier, word: string): Promise<boolean> {
    return ((await this.load(guildId)).words[tier] ?? []).includes(word);
  }

  async addWord(guildId: string, tier: WordTier, word: string): Promise<void> {
    await this.serialise(guildId, async () => {
      const ledger = await this.load(guildId);
      const list = ledger.words[tier] ?? [];
      if (!list.includes(word)) ledger.words[tier] = [...list, word];
      await this.save(guildId, ledger);
    });
  }

  async recordReport(
    guildId: string,
    messageId: string,
    reporterId: string,
  ): Promise<{ count: number; first: boolean }> {
    return await this.serialise(guildId, async () => {
      const ledger = await this.load(guildId);
      const entry = ledger.reports[messageId] ?? { reporters: [], updatedAt: this.now() };
      const first = !entry.reporters.includes(reporterId);
      if (first) entry.reporters.push(reporterId);
      entry.updatedAt = this.now();
      ledger.reports[messageId] = entry;
      await this.save(guildId, ledger);
      return { count: entry.reporters.length, first };
    });
  }

  async removeWord(guildId: string, tier: WordTier, word: string): Promise<number> {
    return await this.serialise(guildId, async () => {
      const ledger = await this.load(guildId);
      const list = ledger.words[tier] ?? [];
      const next = list.filter((w) => w !== word);
      ledger.words[tier] = next;
      await this.save(guildId, ledger);
      return list.length - next.length;
    });
  }
}
