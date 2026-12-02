/**
 * NYLA's own tables.
 *
 * The module holds `data.sql` because the deployment grants it by name (`MODULE_SQL_GRANTS`) — no tier
 * grants it, and the manifest may not declare it. The client arrives from the core through the global
 * symbol the core publishes; this module never constructs one and never touches another module's tables.
 *
 * Typed structurally rather than against knex: a module bundle must not depend on the host's type
 * packages, and the surface actually used here is five methods wide.
 */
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

export interface SqlClient {
  (table: string): SqlQuery;
}

export interface HeatRow {
  readonly guildId: string;
  readonly userId: string;
  readonly heat: number;
  readonly violations: number;
  readonly muted: boolean;
  readonly updatedAt: number;
}

const TABLE_HEAT = 'nyla_heat';
const TABLE_WORDS = 'nyla_words';

export class HeatRepository {
  constructor(private readonly db: SqlClient) {}

  async find(guildId: string, userId: string): Promise<HeatRow | null> {
    const row = (await this.db(TABLE_HEAT)
      .where('guild_id', guildId)
      .andWhere('user_id', userId)
      .first()) as Record<string, unknown> | undefined;
    if (row === undefined || row === null) return null;
    return {
      guildId: String(row['guild_id']),
      userId: String(row['user_id']),
      heat: Number(row['heat'] ?? 0),
      violations: Number(row['violations'] ?? 0),
      muted: row['muted'] === true || row['muted'] === 1,
      updatedAt: Number(row['updated_at'] ?? 0),
    };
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
    };
    if (existing === null) {
      await this.db(TABLE_HEAT).insert(payload);
    } else {
      await this.db(TABLE_HEAT).where('guild_id', row.guildId).andWhere('user_id', row.userId).update(payload);
    }
  }

  async words(guildId: string, tier: string): Promise<readonly string[]> {
    const rows = (await this.db(TABLE_WORDS)
      .where('guild_id', guildId)
      .andWhere('tier', tier)
      .select(['word'])) as readonly Record<string, unknown>[];
    return rows.map((r) => String(r['word']));
  }

  async addWord(guildId: string, tier: string, word: string): Promise<void> {
    await this.db(TABLE_WORDS).insert({ guild_id: guildId, tier, word: word.toLowerCase() });
  }

  async removeWord(guildId: string, tier: string, word: string): Promise<number> {
    return this.db(TABLE_WORDS)
      .where('guild_id', guildId)
      .andWhere('tier', tier)
      .andWhere('word', word.toLowerCase())
      .del();
  }
}
