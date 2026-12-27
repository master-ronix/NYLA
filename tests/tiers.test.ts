import { describe, expect, test } from 'vitest';
import { TIERS, tierBlocks, tierByCode, tierOf, wordText, type RenderBlock } from '../src/wordguard/blocks.js';
import { parseWord } from '../src/wordguard/inputs.js';
import { captureRuntime, CONFIG_WRITER_TOKEN } from '../src/lib/runtime.js';
import { heatCommand } from '../src/commands/heat.js';
import { tierCommands } from '../src/commands/tiers.js';
import { tierPages } from '../src/pages/nyla.pages.js';
import { NylaService } from '../src/services/nyla-service.js';
import { DEFAULT_POLICY } from '../src/services/heat-policy.js';
import { ConfigHeatStore, type LedgerSurface } from '../src/repositories/config-store.js';
import type { CommandContext } from '@quixotic_mnemonics/swastik';

const GUILD = '1349762667828744233';
const INV = '1174286711497429046';
const TARGET = '200000000000000001';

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

const sections = (blocks: readonly RenderBlock[]) =>
  blocks.filter((b): b is Extract<RenderBlock, { kind: 'section' }> => b.kind === 'section');

describe('five word lists, not three', () => {
  test('every tier the store keeps is a tier the module exposes', () => {
    expect(TIERS.map((t) => t.id)).toEqual(['softword', 'badword', 'banword', 'whitelist', 'regex']);
  });

  test('each tier has its own delete code — one character, because the customId limit is real', () => {
    const codes = TIERS.map((t) => t.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code).toHaveLength(1);
    expect(tierByCode('w')?.id).toBe('whitelist');
    expect(tierByCode('r')?.id).toBe('regex');
  });

  test('a command and a page exist for every tier', () => {
    expect(tierCommands.map((c) => c.name)).toEqual(TIERS.map((t) => t.id));
    expect(tierPages.map((p) => p.id)).toEqual(TIERS.map((t) => t.id));
    for (const command of tierCommands) {
      for (const page of command.pages) expect(tierPages.some((p) => p.id === page)).toBe(true);
    }
  });

  test('the whitelist panel is a word list like the others', () => {
    const tier = tierOf('whitelist');
    expect(tier).toBeDefined();
    const blocks = tierBlocks(tier!, ['gamble'], 0, { invokerId: INV });
    expect((blocks[0] as Extract<RenderBlock, { kind: 'section' }>).content).toBe('**Whitelist** · 1');
    const row = sections(blocks)[1]!;
    expect(row.content).toBe('**gamble**');
    expect(row.accessory.customId).toContain(`nyla:del:${INV}:w0:`);
  });

  test('a regex pattern is a code span, so its own * and _ are not read as markdown', () => {
    const tier = tierOf('regex')!;
    expect(wordText(tier, 'a.*b')).toBe('`a.*b`');
    expect(wordText(tier, 'x`y')).toBe('`xˋy`');
    expect(wordText(tierOf('badword')!, 'bad')).toBe('**bad**');
    const blocks = tierBlocks(tier, ['a.*b'], 0, { invokerId: INV });
    expect(sections(blocks)[1]!.content).toBe('`a.*b`');
  });

  test('a long pattern still yields a delete customId inside Discord’s 100 characters', () => {
    const tier = tierOf('regex')!;
    // 60 characters that percent-encode to three each: 180 encoded, well past the head's room.
    const long = '\\S'.repeat(30);
    const blocks = tierBlocks(tier, [long], 0, { invokerId: INV });
    const id = sections(blocks)[1]!.accessory.customId ?? '';
    expect(id.length).toBeLessThanOrEqual(100);
    expect(id.startsWith(`nyla:del:${INV}:r0:~`)).toBe(true);
    expect(id).toBe(`nyla:del:${INV}:r0:~0`);
  });
});

describe('what a pattern may say', () => {
  test('a pattern that compiles is kept, and one that does not is refused', () => {
    expect(parseWord('site\\.com', 'regex')).toBe('site\\.com');
    expect(parseWord('(', 'regex')).toBeNull();
  });

  test('a pattern is NOT lower-cased — \\S would become \\s, the opposite meaning', () => {
    expect(parseWord('\\S+', 'regex')).toBe('\\S+');
    expect(parseWord('  Bad  ', 'badword')).toBe('bad');
    expect(parseWord('  Good  ', 'whitelist')).toBe('good');
  });

  test('the service keeps a pattern’s case too', async () => {
    const surface = namespace();
    const store = new ConfigHeatStore(surface, () => 1_000);
    const service = new NylaService(store, DEFAULT_POLICY, () => 1_000);
    expect(await service.toggleWord(GUILD, 'regex', '\\S+')).toBe('added');
    expect(await service.listTier(GUILD, 'regex')).toEqual(['\\S+']);
    expect(await service.toggleWord(GUILD, 'regex', '(')).toBe('invalid-word');
  });
});

describe('/heat', () => {
  function context(): CommandContext {
    return {
      config: {},
      identity: { guildId: GUILD },
      module: {},
      data: {},
    } as unknown as CommandContext;
  }

  function interaction(memberId: string | null) {
    return {
      guildId: GUILD,
      user: { id: INV },
      options: {
        getString: () => null,
        getMember: (name: string) => (name === 'member' && memberId !== null ? { id: memberId } : null),
        getUser: () => null,
      },
    } as unknown as Parameters<typeof heatCommand.execute>[0];
  }

  test('shows the standing of the member named, and nothing when no member was given', async () => {
    const surface = namespace();
    captureRuntime({ tryResolve: (token: symbol) => (token === CONFIG_WRITER_TOKEN ? surface : undefined) });

    // `standing()` decays from the row's `updatedAt` against the real clock, so the row is written "now".
    const now = Date.now();
    const store = new ConfigHeatStore(surface, () => now);
    await store.upsert({ guildId: GUILD, userId: TARGET, heat: 35, violations: 3, muted: false, updatedAt: now });

    const answer = await heatCommand.execute(interaction(TARGET), context());
    const body = JSON.stringify(answer.message);
    expect(body).toContain(`<@${TARGET}>`);
    expect(body).toContain('35');
    expect(body).toContain('violations 3');
    expect(body).toContain('not quarantined');

    const missing = await heatCommand.execute(interaction(null), context());
    expect(JSON.stringify(missing.message)).toContain('No member was given');
  });

  test('the answer is the module’s own private message — no page render carries it', async () => {
    expect(heatCommand.ephemeral).toBe(true);
    expect(heatCommand.guildOnly).toBe(true);
    expect(heatCommand.pages).toEqual(['heat']);
  });
});
