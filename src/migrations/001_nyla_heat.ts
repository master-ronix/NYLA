/**
 * NYLA's tables. Reversible, indexed on the read path, and entirely its own — P2 says a module's tables
 * belong to it alone.
 */
export const name = '001_nyla_heat';

export async function up(db: {
  raw(sql: string, bindings?: readonly unknown[]): Promise<unknown>;
}): Promise<void> {
  await db.raw(`
    CREATE TABLE IF NOT EXISTS nyla_heat (
      guild_id    TEXT    NOT NULL,
      user_id     TEXT    NOT NULL,
      heat        INTEGER NOT NULL DEFAULT 0,
      violations  INTEGER NOT NULL DEFAULT 0,
      muted       BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at  BIGINT  NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    )
  `);
  // The decay sweep reads by updated_at; the per-member read uses the primary key.
  await db.raw('CREATE INDEX IF NOT EXISTS nyla_heat_updated_at_idx ON nyla_heat (updated_at)');
  await db.raw(`
    CREATE TABLE IF NOT EXISTS nyla_words (
      guild_id TEXT NOT NULL,
      tier     TEXT NOT NULL,
      word     TEXT NOT NULL,
      PRIMARY KEY (guild_id, tier, word)
    )
  `);
}

export async function down(db: {
  raw(sql: string, bindings?: readonly unknown[]): Promise<unknown>;
}): Promise<void> {
  await db.raw('DROP TABLE IF EXISTS nyla_words');
  await db.raw('DROP TABLE IF EXISTS nyla_heat');
}
