/**
 * The mass report tally (2026-12-29): one row per (message, reporter).
 *
 * A reporter counts once per message, so the primary key is what makes the tally distinct-reporter only.
 */
export const name = '002_nyla_reports';

export async function up(db: {
  raw(sql: string, bindings?: readonly unknown[]): Promise<unknown>;
}): Promise<void> {
  await db.raw(`
    CREATE TABLE IF NOT EXISTS nyla_reports (
      guild_id    TEXT   NOT NULL,
      message_id  TEXT   NOT NULL,
      reporter_id TEXT   NOT NULL,
      created_at  BIGINT NOT NULL,
      PRIMARY KEY (guild_id, message_id, reporter_id)
    )
  `);
}

export async function down(db: {
  raw(sql: string, bindings?: readonly unknown[]): Promise<unknown>;
}): Promise<void> {
  await db.raw('DROP TABLE IF EXISTS nyla_reports');
}
