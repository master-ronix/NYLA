import { describe, expect, test } from 'vitest';
import { DEFAULT_POLICY } from '../src/services/heat-policy.js';
import { NylaService, type HeatStore } from '../src/services/nyla-service.js';
import type { HeatRow, WordTier } from '../src/repositories/heat-repository.js';
import type { WordLists } from '../src/services/violation-scan.js';

class MemoryStore implements HeatStore {
  readonly rows = new Map<string, HeatRow>();
  readonly wordRows = new Map<string, string[]>();

  private key(guildId: string, userId: string): string {
    return `${guildId}:${userId}`;
  }

  async find(guildId: string, userId: string): Promise<HeatRow | null> {
    return this.rows.get(this.key(guildId, userId)) ?? null;
  }

  async upsert(row: HeatRow): Promise<void> {
    this.rows.set(this.key(row.guildId, row.userId), row);
  }

  async reset(guildId: string, userId: string): Promise<void> {
    const row = this.rows.get(this.key(guildId, userId));
    if (row === undefined) return;
    this.rows.set(this.key(guildId, userId), {
      ...row,
      heat: 0,
      violations: 0,
      muted: false,
      permanent: false,
    });
  }

  async words(guildId: string): Promise<WordLists> {
    return {
      softword: this.wordRows.get(`${guildId}:softword`) ?? [],
      badword: this.wordRows.get(`${guildId}:badword`) ?? [],
      banword: this.wordRows.get(`${guildId}:banword`) ?? [],
      whitelist: this.wordRows.get(`${guildId}:whitelist`) ?? [],
      regex: this.wordRows.get(`${guildId}:regex`) ?? [],
    };
  }

  async wordsFor(guildId: string, tier: WordTier): Promise<readonly string[]> {
    return this.wordRows.get(`${guildId}:${tier}`) ?? [];
  }

  async hasWord(guildId: string, tier: WordTier, word: string): Promise<boolean> {
    return (this.wordRows.get(`${guildId}:${tier}`) ?? []).includes(word);
  }

  async addWord(guildId: string, tier: WordTier, word: string): Promise<void> {
    const key = `${guildId}:${tier}`;
    this.wordRows.set(key, [...(this.wordRows.get(key) ?? []), word]);
  }

  async removeWord(guildId: string, tier: WordTier, word: string): Promise<number> {
    const key = `${guildId}:${tier}`;
    const next = (this.wordRows.get(key) ?? []).filter((w) => w !== word);
    this.wordRows.set(key, next);
    return 1;
  }
}

const T0 = 1_700_000_000_000;
const G = 'g1';
const U = 'u1';

function serviceAt(clock: { now: number }): { store: MemoryStore; service: NylaService } {
  const store = new MemoryStore();
  return { store, service: new NylaService(store, DEFAULT_POLICY, () => clock.now) };
}

describe('recording a violation', () => {
  test('heat and the violation count both move', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    const out = await service.record(G, U, ['badword']);
    expect(out.standing.heat).toBe(10);
    expect(out.standing.violations).toBe(1);
    expect(out.decision).toBe('hold');
    expect(out.added).toBe(10);
  });

  test('a message that breaks two tiers is charged for both', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    const out = await service.record(G, U, ['softword', 'banword']);
    expect(out.standing.heat).toBe(25);
    expect(out.standing.violations).toBe(2);
  });

  test('crossing the threshold mutes, and the mute is recorded', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    await service.record(G, U, ['banword']);
    await service.record(G, U, ['banword']);
    const out = await service.record(G, U, ['badword', 'badword']);
    expect(out.standing.heat).toBe(60);
    expect(out.decision).toBe('mute');
    expect(out.standing.muted).toBe(true);
  });

  test('inside the band the mute is held, not re-applied', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    await service.record(G, U, ['banword']);
    await service.record(G, U, ['banword']);
    await service.record(G, U, ['badword']); // 50 — at the threshold, not above it
    const out = await service.record(G, U, ['softword']); // 55 — above
    expect(out.standing.heat).toBe(55);
    expect(out.decision).toBe('mute');
  });
});

describe('decay on read', () => {
  test('heat falls by the hourly rate with the clock', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    await service.record(G, U, ['banword']);
    await service.record(G, U, ['banword']); // 40
    clock.now = T0 + 2 * 3_600_000; // two hours later
    const standing = await service.standing(G, U);
    expect(standing.heat).toBe(30);
  });

  test('the decayed value is persisted, so it is not applied twice', async () => {
    const clock = { now: T0 };
    const { service, store } = serviceAt(clock);
    await service.record(G, U, ['banword']);
    await service.record(G, U, ['banword']); // 40 at T0
    clock.now = T0 + 3_600_000;
    await service.standing(G, U); // 35, persisted at T0+1h
    expect((await store.find(G, U))?.heat).toBe(35);
    clock.now = T0 + 2 * 3_600_000;
    expect((await service.standing(G, U)).heat).toBe(30);
  });

  test('a muted member whose heat has fallen to the band is released', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    await service.record(G, U, ['banword']);
    await service.record(G, U, ['banword']);
    const muted = await service.record(G, U, ['badword', 'badword']); // 60, muted
    expect(muted.decision).toBe('mute');
    clock.now = T0 + 10 * 3_600_000; // 60 - 50 = 10, at the lower threshold
    const settled = await service.settle(G, U);
    expect(settled.decision).toBe('unmute');
    expect(settled.standing.muted).toBe(false);
  });

  test('a member who has never been seen reads zero and is held', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    const settled = await service.settle(G, U);
    expect(settled.standing).toEqual({
      heat: 0,
      violations: 0,
      muted: false,
      lastViolationMs: null,
      strikes: 0,
      permanent: false,
    });
    expect(settled.decision).toBe('hold');
  });
});

describe('reset', () => {
  test('clears heat, violations and the mute flag', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    await service.record(G, U, ['banword']);
    await service.record(G, U, ['banword']);
    await service.record(G, U, ['banword']); // 60, muted
    await service.reset(G, U);
    const standing = await service.standing(G, U);
    expect(standing.heat).toBe(0);
    expect(standing.violations).toBe(0);
    expect(standing.muted).toBe(false);
  });
});

describe('word lists', () => {
  test('a word is added, then removed by the same call', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    expect(await service.toggleWord(G, 'badword', 'Bad')).toBe('added');
    expect(await service.listTier(G, 'badword')).toEqual(['bad']);
    expect(await service.toggleWord(G, 'badword', 'bad')).toBe('removed');
    expect(await service.listTier(G, 'badword')).toEqual([]);
  });

  test('an unknown tier and an empty word are refused', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    expect(await service.toggleWord(G, 'nonsense', 'x')).toBe('invalid-tier');
    expect(await service.toggleWord(G, 'softword', '   ')).toBe('invalid-word');
  });

  test('a regex that does not compile is refused rather than stored', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    expect(await service.toggleWord(G, 'regex', '(')).toBe('invalid-word');
    expect(await service.toggleWord(G, 'regex', 'site\\.com')).toBe('added');
  });

  test('a word over the length cap is refused', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    expect(await service.toggleWord(G, 'softword', 'x'.repeat(201))).toBe('invalid-word');
  });
});

describe('report strikes', () => {
  test('three strikes quarantine the member for good, and decay never lifts it', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    await service.addStrike(G, U);
    await service.addStrike(G, U);
    const third = await service.addStrike(G, U);
    expect(third.standing.strikes).toBe(3);
    expect(third.standing.permanent).toBe(true);
    expect(third.standing.muted).toBe(true);
    // A month idle: the heat falls to zero, the quarantine stays.
    clock.now += 30 * 24 * 3_600_000;
    const settled = await service.settle(G, U);
    expect(settled.standing.permanent).toBe(true);
    expect(settled.standing.muted).toBe(true);
    expect(settled.decision).toBe('hold');
  });

  test('a pardon clears the heat and the permanent flag but keeps the strikes', async () => {
    const clock = { now: T0 };
    const { service } = serviceAt(clock);
    await service.addStrike(G, U);
    await service.addStrike(G, U);
    await service.addStrike(G, U);
    await service.reset(G, U);
    const standing = await service.standing(G, U);
    expect(standing.heat).toBe(0);
    expect(standing.strikes).toBe(3);
    expect(standing.permanent).toBe(false);
    expect(standing.muted).toBe(false);
  });
});
