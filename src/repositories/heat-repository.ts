/**
 * NYLA's own tables, and nothing else's.
 *
 * The deployment grants this module `data.sql` by name (`MODULE_SQL_GRANTS`), which is the only route to a
 * database handle: no tier grants it, and a manifest cannot declare it. The client arrives from the core
 * through `Symbol.for('core.Db')` — a `DbClient` whose knex instance is `db.knex`, NOT the client itself.
 * The first version of this file called `db(table)` on the client and would have thrown on the first row it
 * ever tried to read; it never did, because nothing called it.
 *
 * Typed structurally rather than against knex: a module bundle may not depend on the host's type packages.
 */
import type { WordLists } from '../services/violation-scan.js';

export const DB_TOKEN: symbol = Symbol.for('core.Db');

export interface SqlQuery {
  where(column: string, value: unknown): SqlQuery;
  andWhere(column: string, value: unknown): SqlQuery;
  first(): Promise<unknown>;
  select(columns: readonly string[]): Promise<readonly unknown[]>;
  insert(row: Record<string, unknown>): Promise<unknown>;
  update(row: Record<string, unknown>): Promise<unknown>;
  del(): Promise<number>;
}

/** The knex instance the core's `DbClient` carries. Callable, and it has `raw` for DDL. */
export interface SqlKnex {
  (table: string): SqlQuery;
  raw(sql: string): Promise<unknown>;
}

/** What `Symbol.for('core.Db')` actually resolves to in the host. */
export interface DbClientLike {
  readonly knex: SqlKnex;
}

export interface HeatRow {
  readonly guildId: string;
  readonly userId: string;
  readonly heat: number;
  readonly violations: number;
  readonly muted: boolean;
  readonly updatedAt: number;
  /** Report strikes (2026-12-29) — three of them quarantine the member for good. */
  readonly strikes?: number;
  /** True once the strikes quarantined the member for good: the band never lifts it. */
  readonly permanent?: boolean;
}

export const TABLE_HEAT = 'nyla_heat';
export const TABLE_WORDS = 'nyla_words';
export const TABLE_REPORTS = 'nyla_reports';

export const WORD_TIERS = ['softword', 'badword', 'banword', 'whitelist', 'regex'] as const;
export type WordTier = (typeof WORD_TIERS)[number];

function rowToHeat(row: Record<string, unknown>): HeatRow {
  return {
    guildId: String(row['guild_id']),
    userId: String(row['user_id']),
    heat: Number(row['heat'] ?? 0),
    violations: Number(row['violations'] ?? 0),
    muted: row['muted'] === true || row['muted'] === 1,
    updatedAt: Number(row['updated_at'] ?? 0),
    strikes: Number(row['strikes'] ?? 0),
    permanent: row['permanent'] === true || row['permanent'] === 1,
  };
}

export class HeatRepository {
  constructor(private readonly db: DbClientLike) {}

  /**
   * Create the two tables if they are absent.
   *
   * The framework's migrate entrypoint runs CORE migrations only — nothing in `apps/main/src` reads a
   * manifest's `migrations` array — so a module whose tables exist only in its own migration file has no
   * tables at all. This is idempotent, runs once at load, and the migration file stays as the declared
   * shape for the day the host runs module migrations.
   */
  async ensureSchema(): Promise<void> {
    await this.db.knex.raw(`
      CREATE TABLE IF NOT EXISTS nyla_heat (
        guild_id    TEXT    NOT NULL,
        user_id     TEXT    NOT NULL,
        heat        INTEGER NOT NULL DEFAULT 0,
        violations  INTEGER NOT NULL DEFAULT 0,
        muted       BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at  BIGINT  NOT NULL,
        strikes     INTEGER NOT NULL DEFAULT 0,
        permanent   BOOLEAN NOT NULL DEFAULT FALSE,
        PRIMARY KEY (guild_id, user_id)
      )
    `);
    // A deployment that created the table before the strikes existed gets the columns here.
    await this.db.knex.raw('ALTER TABLE nyla_heat ADD COLUMN IF NOT EXISTS strikes INTEGER NOT NULL DEFAULT 0');
    await this.db.knex.raw('ALTER TABLE nyla_heat ADD COLUMN IF NOT EXISTS permanent BOOLEAN NOT NULL DEFAULT FALSE');
    // THE REPORT SERIAL (2026-12-29): one counter per guild, the number the report card carries.
    await this.db.knex.raw(`
      CREATE TABLE IF NOT EXISTS nyla_serial (
        guild_id TEXT    NOT NULL PRIMARY KEY,
        serial   INTEGER NOT NULL DEFAULT 0
      )
    `);
    await this.db.knex.raw(
      'CREATE INDEX IF NOT EXISTS nyla_heat_updated_at_idx ON nyla_heat (updated_at)',
    );
    await this.db.knex.raw(`
      CREATE TABLE IF NOT EXISTS nyla_words (
        guild_id TEXT NOT NULL,
        tier     TEXT NOT NULL,
        word     TEXT NOT NULL,
        PRIMARY KEY (guild_id, tier, word)
      )
    `);
    // MASS REPORT PROTECTION (2026-12-29): one row per (message, reporter).
    await this.db.knex.raw(`
      CREATE TABLE IF NOT EXISTS nyla_reports (
        guild_id    TEXT   NOT NULL,
        message_id  TEXT   NOT NULL,
        reporter_id TEXT   NOT NULL,
        created_at  BIGINT NOT NULL,
        PRIMARY KEY (guild_id, message_id, reporter_id)
      )
    `);
  }

  /** Count a member's report of one message; a reporter counts once per message (2026-12-29). */
  async recordReport(
    guildId: string,
    messageId: string,
    reporterId: string,
  ): Promise<{ count: number; first: boolean }> {
    const existing = (await this.db
      .knex(TABLE_REPORTS)
      .where('guild_id', guildId)
      .andWhere('message_id', messageId)
      .andWhere('reporter_id', reporterId)
      .first()) as Record<string, unknown> | undefined;
    const first = existing === undefined || existing === null;
    if (first) {
      await this.db.knex(TABLE_REPORTS).insert({
        guild_id: guildId,
        message_id: messageId,
        reporter_id: reporterId,
        created_at: Date.now(),
      });
    }
    const rows = (await this.db
      .knex(TABLE_REPORTS)
      .where('guild_id', guildId)
      .andWhere('message_id', messageId)
      .select(['reporter_id'])) as readonly Record<string, unknown>[];
    return { count: rows.length, first };
  }

  async find(guildId: string, userId: string): Promise<HeatRow | null> {
    const row = (await this.db
      .knex(TABLE_HEAT)
      .where('guild_id', guildId)
      .andWhere('user_id', userId)
      .first()) as Record<string, unknown> | undefined;
    if (row === undefined || row === null) return null;
    return rowToHeat(row);
  }

  async upsert(row: HeatRow): Promise<void> {
    const existing = await this.find(row.guildId, row.userId);
    const payload = {
      guild_id: row.guildId,
      user_id: row.userId,
      heat: row.heat,
      violations: row.violations,
      muted: row.muted,
      updated_at: row.updatedAt,
      strikes: row.strikes ?? 0,
      permanent: row.permanent === true,
    };
    if (existing === null) {
      await this.db.knex(TABLE_HEAT).insert(payload);
    } else {
      await this.db
        .knex(TABLE_HEAT)
        .where('guild_id', row.guildId)
        .andWhere('user_id', row.userId)
        .update(payload);
    }
  }

  /** Pardon: heat, violations and the quarantine go; the strike records stay (2026-12-29). */
  async reset(guildId: string, userId: string): Promise<void> {
    await this.db
      .knex(TABLE_HEAT)
      .where('guild_id', guildId)
      .andWhere('user_id', userId)
      .update({
        heat: 0,
        violations: 0,
        muted: false,
        permanent: false,
        updated_at: Date.now(),
      });
  }

  /** The next report serial for the guild (2026-12-29). */
  async nextReportSerial(guildId: string): Promise<number> {
    const existing = (await this.db
      .knex('nyla_serial')
      .where('guild_id', guildId)
      .first()) as Record<string, unknown> | undefined;
    const next = existing === undefined || existing === null ? 1 : Number(existing['serial'] ?? 0) + 1;
    if (existing === undefined || existing === null) {
      await this.db.knex('nyla_serial').insert({ guild_id: guildId, serial: next });
    } else {
      await this.db.knex('nyla_serial').where('guild_id', guildId).update({ serial: next });
    }
    return next;
  }

  /** Every list for one guild, in one read. */
  async words(guildId: string): Promise<WordLists> {
    const rows = (await this.db
      .knex(TABLE_WORDS)
      .where('guild_id', guildId)
      .select(['tier', 'word'])) as readonly Record<string, unknown>[];
    const out: Record<WordTier, string[]> = {
      softword: [],
      badword: [],
      banword: [],
      whitelist: [],
      regex: [],
    };
    for (const row of rows) {
      const tier = String(row['tier']) as WordTier;
      if (tier in out) out[tier].push(String(row['word']));
    }
    return out;
  }

  async wordsFor(guildId: string, tier: WordTier): Promise<readonly string[]> {
    const rows = (await this.db
      .knex(TABLE_WORDS)
      .where('guild_id', guildId)
      .andWhere('tier', tier)
      .select(['word'])) as readonly Record<string, unknown>[];
    return rows.map((row) => String(row['word']));
  }

  async hasWord(guildId: string, tier: WordTier, word: string): Promise<boolean> {
    const row = (await this.db
      .knex(TABLE_WORDS)
      .where('guild_id', guildId)
      .andWhere('tier', tier)
      .andWhere('word', word)
      .first()) as Record<string, unknown> | undefined;
    return row !== undefined && row !== null;
  }

  async addWord(guildId: string, tier: WordTier, word: string): Promise<void> {
    await this.db.knex(TABLE_WORDS).insert({ guild_id: guildId, tier, word });
  }

  async removeWord(guildId: string, tier: WordTier, word: string): Promise<number> {
    return this.db
      .knex(TABLE_WORDS)
      .where('guild_id', guildId)
      .andWhere('tier', tier)
      .andWhere('word', word)
      .del();
  }
}
