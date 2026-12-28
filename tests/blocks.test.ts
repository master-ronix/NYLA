import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseInteger, parseRoleId, parseWebhookUrl, parseWord } from '../src/wordguard/inputs.js';
import {
  PAGE_SIZE,
  TIERS,
  aiReviewBlocks,
  deleteCustomId,
  paginate,
  readDeletePayload,
  tierBlocks,
  tierOf,
  wordguardBlocks,
  type RenderBlock,
} from '../src/wordguard/blocks.js';
import { manifest } from '../src/index.js';

const INV = '1174286711497429046';

const SETTINGS = {
  muteRoleId: '123456789012345678',
  logWebhookUrl: null,
  reviewChannelId: null,
  muteThreshold: 50,
  unmuteThreshold: 10,
  decayPerHour: 5,
  warnMember: true,
  auditChannelId: null,
  aiReviewEnabled: true,
  aiContextMessages: 10,
  aiMediaScan: true,
  massReportThreshold: 3,
};

const sections = (blocks: readonly RenderBlock[]) =>
  blocks.filter((b): b is Extract<RenderBlock, { kind: 'section' }> => b.kind === 'section');

describe('the wordguard panel', () => {
  const blocks = wordguardBlocks(SETTINGS, { invokerId: INV });

  test('carries exactly the seven controls — six settings and the AI & audit row', () => {
    // ELEVEN ROWS WAS PAST DISCORD'S 40-COMPONENT CEILING (2026-12-29) — /wordguard failed with
    // MODULE_ERROR. The five AI/audit rows live on their own panel now.
    expect(sections(blocks)).toHaveLength(7);
    expect(sections(blocks).map((s) => s.accessory.customId)).toEqual([
      `nyla:roleopen:${INV}:`,
      `nyla:hookopen:${INV}:`,
      `nyla:revopen:${INV}:`,
      `nyla:limitopen:${INV}:`,
      `nyla:coolopen:${INV}:`,
      `nyla:warn:${INV}:`,
      `nyla:aiopen:${INV}:`,
    ]);
  });

  test('the AI review & audit panel carries the audit channel, AI review, context, media and mass report', () => {
    const panel = aiReviewBlocks(SETTINGS, { invokerId: INV });
    expect(sections(panel)).toHaveLength(6);
    expect(sections(panel).map((s) => s.accessory.customId)).toEqual([
      `nyla:auditopen:${INV}:`,
      `nyla:ai:${INV}:`,
      `nyla:ctxopen:${INV}:`,
      `nyla:media:${INV}:`,
      `nyla:massopen:${INV}:`,
      `nyla:back:${INV}:`,
    ]);
    expect(sections(panel)[0]?.content).toContain('Audit channel');
    expect(sections(panel)[0]?.content).toContain('not set');
    expect(sections(panel)[1]?.content).toContain('AI review');
    expect(sections(panel)[2]?.content).toContain('AI context');
    expect(sections(panel)[3]?.content).toContain('Media scan');
    expect(sections(panel)[4]?.content).toContain('Mass report');
    const off = aiReviewBlocks(
      { ...SETTINGS, aiReviewEnabled: false, aiMediaScan: false, massReportThreshold: 0 },
      { invokerId: INV },
    );
    expect(sections(off)[1]?.content).toContain('off');
    expect(sections(off)[3]?.content).toContain('off');
    expect(sections(off)[4]?.content).toContain('off');
  });

  test('the review channel row shows the channel it is set to, or that none is', () => {
    expect(sections(blocks)[2]?.content).toContain('Review channel');
    expect(sections(blocks)[2]?.content).toContain('not set');
    const set = wordguardBlocks({ ...SETTINGS, reviewChannelId: '123456789012345678' }, { invokerId: INV });
    expect(sections(set)[2]?.content).toContain('<#123456789012345678>');
  });

  test('every control is icon-only with a declared emoji, and carries the invoker', () => {
    for (const section of sections(blocks)) {
      const button = section.accessory;
      expect(button.label).toBeUndefined();
      expect(button.emojiName).toBeDefined();
      expect(button.customId?.split(':')[2]).toBe(INV);
    }
  });

  test('every emoji it names is declared in the manifest, and the file exists', () => {
    const icons = (manifest.ui as { icons?: Record<string, string> }).icons ?? {};
    for (const section of sections(blocks)) {
      const name = section.accessory.emojiName;
      expect(name).toBeDefined();
      expect(Object.keys(icons)).toContain(name);
      expect(() => readFileSync(icons[name as string])).not.toThrow();
    }
  });

  test('the toggle shows its state in the icon and the colour', () => {
    const on = sections(blocks)[5]?.accessory;
    expect(on?.emojiName).toBe('nyla_toggle_on');
    expect(on?.style).toBe(3);
    const off = sections(wordguardBlocks({ ...SETTINGS, warnMember: false }, { invokerId: INV }))[5]
      ?.accessory;
    expect(off?.emojiName).toBe('nyla_toggle_off');
    expect(off?.style).toBe(4);
  });

  test('a row reads the stored value, not a placeholder', () => {
    expect(sections(blocks)[0]?.content).toContain('<@&123456789012345678>');
    expect(sections(blocks)[0]?.content).toContain('Quarantine role');
    expect(sections(blocks)[1]?.content).toContain('not set');
    expect(sections(wordguardBlocks({ ...SETTINGS, logWebhookUrl: 'https://x' }, { invokerId: INV }))[1]?.content).toContain('set');
  });
});

describe('a word-list panel', () => {
  const tier = tierOf('badword') ?? TIERS[1]!;
  const words = Array.from({ length: 20 }, (_, i) => `word${i + 1}`);

  test('the title carries the count and the add control', () => {
    const blocks = tierBlocks(tier, words, 0, { invokerId: INV });
    expect(blocks[0]?.kind).toBe('section');
    const title = blocks[0] as Extract<RenderBlock, { kind: 'section' }>;
    expect(title.content).toBe('**Bad words** · 20');
    expect(title.accessory.customId).toBe(`nyla:addopen:${INV}:badword:0`);
    expect(title.accessory.emojiName).toBe('nyla_add');
  });

  test('a page carries PAGE_SIZE words, each bold with a red delete control', () => {
    const blocks = tierBlocks(tier, words, 0, { invokerId: INV });
    const rows = sections(blocks).slice(1);
    expect(rows).toHaveLength(PAGE_SIZE);
    expect(rows[0]?.content).toBe('**word1**');
    for (const row of rows) {
      expect(row.accessory.style).toBe(4);
      expect(row.accessory.emojiName).toBe('nyla_delete');
      expect(row.accessory.label).toBeUndefined();
    }
  });

  test('the pager sits at the foot of the list and moves between pages', () => {
    const first = tierBlocks(tier, words, 0, { invokerId: INV });
    const row = first.find((b) => b.kind === 'row') as Extract<RenderBlock, { kind: 'row' }>;
    expect(first.indexOf(row)).toBeGreaterThan(first.length - 3);
    expect(row.buttons.map((b) => b.emojiName)).toEqual(['nyla_prev', 'nyla_home', 'nyla_next']);
    expect(row.buttons[0]?.disabled).toBe(true);
    expect(row.buttons[1]?.disabled).toBe(true);
    expect(row.buttons[2]?.customId).toBe(`nyla:page:${INV}:badword:1:next`);

    const last = tierBlocks(tier, words, 2, { invokerId: INV });
    const lastRow = last.find((b) => b.kind === 'row') as Extract<RenderBlock, { kind: 'row' }>;
    expect(lastRow.buttons[0]?.disabled).toBeUndefined();
    expect(lastRow.buttons[2]?.disabled).toBe(true);
  });

  test('the three pager controls never share a customId — the renderer drops duplicates', () => {
    // With one page prev, home and next all resolved to `nyla:page:<inv>:<tier>:0`, and dedupeCustomIds
    // removed two of them: a one-word list rendered a single disabled chevron.
    const blocks = tierBlocks(tier, words, 0, { invokerId: INV });
    const row = blocks.find((b) => b.kind === 'row') as Extract<RenderBlock, { kind: 'row' }>;
    const ids = row.buttons.map((b) => b.customId);
    expect(new Set(ids).size).toBe(3);
  });

  test('a list that fits on one page carries no pager at all', () => {
    const single = tierBlocks(tier, ['gamble'], 0, { invokerId: INV });
    expect(single.some((b) => b.kind === 'row')).toBe(false);
    expect(single.some((b) => b.kind === 'text' && b.content.includes('Page'))).toBe(false);
  });

  test('a page past the end is clamped, and an empty list says so', () => {
    expect(paginate(20, 99).page).toBe(2);
    expect(paginate(0, 0)).toEqual({ page: 0, pages: 1, from: 0, to: 0 });
    const empty = tierBlocks(tier, [], 0, { invokerId: INV });
    expect(empty.some((b) => b.kind === 'text' && b.content.includes('No bad words yet'))).toBe(true);
  });

  test('a delete customId stays inside Discord’s 100-character limit', () => {
    const short = deleteCustomId(INV, tier, 3, 'bad', 0);
    expect(short).toBe(`nyla:del:${INV}:b0:bad`);
    expect(short.length).toBeLessThanOrEqual(100);

    // A 60-character non-ASCII word percent-encodes to 360 characters, far past the limit.
    const long = deleteCustomId(INV, tier, 3, 'é'.repeat(60), 2);
    expect(long.length).toBeLessThanOrEqual(100);
    expect(long).toContain('~3');
    expect(readDeletePayload(long.split(':')[4] ?? '', words)).toBe('word4');
  });

  test('a delete payload resolves back to the word, by value or by position', () => {
    expect(readDeletePayload(encodeURIComponent('bad word'), words)).toBe('bad word');
    expect(readDeletePayload('~1', words)).toBe('word2');
    expect(readDeletePayload('~999', words)).toBeNull();
  });
});

describe('what a modal may say', () => {
  test('a role id is read however it was pasted', () => {
    expect(parseRoleId('123456789012345678')).toBe('123456789012345678');
    expect(parseRoleId('<@&123456789012345678>')).toBe('123456789012345678');
    expect(parseRoleId('@everyone')).toBeNull();
    expect(parseRoleId('')).toBeNull();
  });

  test('a webhook url must be the one Discord issues', () => {
    const good = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789';
    expect(parseWebhookUrl(good)).toBe(good);
    expect(parseWebhookUrl('https://discordapp.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789')).not.toBeNull();
    expect(parseWebhookUrl('https://example.com/hook')).toBeNull();
    expect(parseWebhookUrl('http://discord.com/api/webhooks/1/2')).toBeNull();
  });

  test('a number must be a whole number inside its range', () => {
    expect(parseInteger('50', 1, 1000)).toBe(50);
    expect(parseInteger('0', 1, 1000)).toBeNull();
    expect(parseInteger('1001', 1, 1000)).toBeNull();
    expect(parseInteger('5.5', 1, 1000)).toBeNull();
    expect(parseInteger('-3', 1, 1000)).toBeNull();
  });

  test('a word is trimmed, lower-cased and length-checked', () => {
    expect(parseWord('  Bad  ', 'badword')).toBe('bad');
    expect(parseWord('', 'badword')).toBeNull();
    expect(parseWord('x'.repeat(61), 'badword')).toBeNull();
    expect(parseWord('two words', 'banword')).toBeNull();
  });
});
