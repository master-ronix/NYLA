import { describe, expect, test } from 'vitest';
import { ConfigHeatStore, LEDGER_KEY, type LedgerSurface } from '../src/repositories/config-store.js';
import { NylaService } from '../src/services/nyla-service.js';
import { DEFAULT_POLICY } from '../src/services/heat-policy.js';

/** The module's config namespace, as `guild_configs` holds it: one JSON document per guild. */
function namespace(): LedgerSurface & { store: Record<string, Record<string, unknown>> } {
  const store: Record<string, Record<string, unknown>> = {};
  return {
    store,
    read: async (guildId) => ({ ...(store[guildId] ?? {}) }),
    write: async (guildId, patch) => {
      store[guildId] = { ...(store[guildId] ?? {}), ...patch };
    },
  };
}

const GUILD = '1349762667828744233';
const USER = '1174286711497429046';

describe('the ledger in the module’s own config namespace', () => {
  test('a violation is recorded and read back', async () => {
    const surface = namespace();
    const store = new ConfigHeatStore(surface, () => 1_000);
    await store.upsert({ guildId: GUILD, userId: USER, heat: 20, violations: 1, muted: false, updatedAt: 1_000 });
    const row = await store.find(GUILD, USER);
    expect(row).toMatchObject({ heat: 20, violations: 1, muted: false, updatedAt: 1_000 });
    expect(surface.store[GUILD]?.[LEDGER_KEY]).toBeDefined();
  });

  test('a member with no row reads as null, not as a zero row', async () => {
    const store = new ConfigHeatStore(namespace());
    expect(await store.find(GUILD, '999999999999999999')).toBeNull();
  });

  test('words are kept per tier, and a tier is never shared with another', async () => {
    const store = new ConfigHeatStore(namespace());
    await store.addWord(GUILD, 'badword', 'bad');
    await store.addWord(GUILD, 'banword', 'worse');
    expect(await store.hasWord(GUILD, 'badword', 'bad')).toBe(true);
    expect(await store.hasWord(GUILD, 'banword', 'bad')).toBe(false);
    expect(await store.wordsFor(GUILD, 'badword')).toEqual(['bad']);
    expect(await store.words(GUILD)).toEqual({
      softword: [],
      badword: ['bad'],
      banword: ['worse'],
      whitelist: [],
      regex: [],
    });
  });

  test('adding the same word twice keeps one copy; removing answers how many went', async () => {
    const store = new ConfigHeatStore(namespace());
    await store.addWord(GUILD, 'softword', 'meh');
    await store.addWord(GUILD, 'softword', 'meh');
    expect(await store.wordsFor(GUILD, 'softword')).toEqual(['meh']);
    expect(await store.removeWord(GUILD, 'softword', 'meh')).toBe(1);
    expect(await store.removeWord(GUILD, 'softword', 'meh')).toBe(0);
  });

  test('the settings in the same namespace survive a ledger write', async () => {
    const surface = namespace();
    surface.store[GUILD] = { muteThreshold: 60, warnMember: false };
    const store = new ConfigHeatStore(surface);
    await store.addWord(GUILD, 'badword', 'bad');
    expect(surface.store[GUILD]?.['muteThreshold']).toBe(60);
    expect(surface.store[GUILD]?.['warnMember']).toBe(false);
  });

  test('a cold row with no heat is pruned, a muted one is not', async () => {
    const now = 100 * 24 * 60 * 60 * 1000;
    const surface = namespace();
    const store = new ConfigHeatStore(surface, () => now);
    await store.upsert({ guildId: GUILD, userId: 'u1', heat: 0, violations: 0, muted: false, updatedAt: 0 });
    await store.upsert({ guildId: GUILD, userId: 'u2', heat: 0, violations: 0, muted: true, updatedAt: 0 });
    await store.addWord(GUILD, 'badword', 'bad');
    expect(await store.find(GUILD, 'u1')).toBeNull();
    expect(await store.find(GUILD, 'u2')).not.toBeNull();
  });

  test('concurrent writes do not lose an increment', async () => {
    const surface = namespace();
    const store = new ConfigHeatStore(surface);
    const service = new NylaService(store, DEFAULT_POLICY, () => 1_000);
    await Promise.all([
      service.record(GUILD, USER, ['softword']),
      service.record(GUILD, USER, ['softword']),
      service.record(GUILD, USER, ['softword']),
    ]);
    const row = await store.find(GUILD, USER);
    expect(row?.heat).toBe(15);
    expect(row?.violations).toBe(3);
  });

  test('a namespace holding something else entirely reads as an empty ledger', async () => {
    const surface = namespace();
    surface.store[GUILD] = { [LEDGER_KEY]: 'not a ledger', muteRoleId: '123' };
    const store = new ConfigHeatStore(surface);
    expect(await store.find(GUILD, USER)).toBeNull();
    expect(await store.words(GUILD)).toEqual({
      softword: [],
      badword: [],
      banword: [],
      whitelist: [],
      regex: [],
    });
  });
});

describe('mass report protection', () => {
  test('a reporter counts once per message and distinct reporters add up', async () => {
    const store = new ConfigHeatStore(namespace(), () => 1_000);
    expect(await store.recordReport(GUILD, 'm1', 'u1')).toEqual({ count: 1, first: true });
    expect(await store.recordReport(GUILD, 'm1', 'u1')).toEqual({ count: 1, first: false });
    expect(await store.recordReport(GUILD, 'm1', 'u2')).toEqual({ count: 2, first: true });
    // another message is its own tally
    expect(await store.recordReport(GUILD, 'm2', 'u1')).toEqual({ count: 1, first: true });
  });

  test('a tally older than a day is pruned with the rest', async () => {
    let now = 1_000;
    const surface = namespace();
    const store = new ConfigHeatStore(surface, () => now);
    await store.recordReport(GUILD, 'm1', 'u1');
    now = 1_000 + 25 * 60 * 60 * 1000;
    await store.addWord(GUILD, 'badword', 'bad');
    const ledger = surface.store[GUILD]?.[LEDGER_KEY] as
      | { reports?: Record<string, unknown> }
      | undefined;
    expect(ledger?.reports?.['m1']).toBeUndefined();
  });
});
