import { beforeEach, describe, expect, test } from 'vitest';
import { captureRuntime } from '../src/lib/runtime.js';
import { nylaComponents, type NylaComponentHandler, type NylaInvocation } from '../src/components/nyla.components.js';
import { manifest } from '../src/index.js';

const INV = '1174286711497429046';
const GUILD = '1349762667828744233';

/** The renderer's own modal limits (apps/main/src/rendering/module-message.ts MODAL_LIMITS). */
const MODAL_LIMITS = { titleMax: 45, rowsMin: 1, rowsMax: 5, inputsPerRowMax: 5, customIdMax: 100, labelMax: 45 };

interface Row {
  [key: string]: unknown;
}

/** A knex-shaped in-memory double: enough for the two tables NYLA owns. */
function fakeDb() {
  const tables: Record<string, Row[]> = { nyla_heat: [], nyla_words: [] };
  const matcher = (row: Row, where: Array<[string, unknown]>) => where.every(([c, v]) => row[c] === v);

  const query = (table: string, where: Array<[string, unknown]> = []) => {
    const q = {
      where: (column: string, value: unknown) => query(table, [...where, [column, value]]),
      andWhere: (column: string, value: unknown) => query(table, [...where, [column, value]]),
      first: async () => (tables[table] ?? []).find((r) => matcher(r, where)),
      select: async () => (tables[table] ?? []).filter((r) => matcher(r, where)),
      insert: async (row: Row) => {
        (tables[table] ??= []).push(row);
        return 1;
      },
      update: async (row: Row) => {
        for (const existing of tables[table] ?? []) if (matcher(existing, where)) Object.assign(existing, row);
        return 1;
      },
      del: async () => {
        const before = (tables[table] ?? []).length;
        tables[table] = (tables[table] ?? []).filter((r) => !matcher(r, where));
        return before - tables[table]!.length;
      },
    };
    return q;
  };

  const knex = Object.assign((table: string) => query(table), {
    raw: async () => undefined,
  });
  return { db: { knex }, tables };
}

let config: Record<string, unknown> = {};
let tables: Record<string, Row[]> = {};

beforeEach(() => {
  config = { muteRoleId: null, logWebhookUrl: null, muteThreshold: 50, unmuteThreshold: 10, decayPerHour: 5, warnMember: true };
  const fake = fakeDb();
  tables = fake.tables;
  captureRuntime({
    tryResolve: (token: symbol) => {
      if (token === Symbol.for('core.Db')) return fake.db;
      if (token === Symbol.for('core.ConfigWriter')) {
        return {
          read: async () => ({ ...config }),
          write: async (_guildId: string, patch: Record<string, unknown>) => {
            Object.assign(config, patch);
          },
        };
      }
      return undefined;
    },
  });
});

const handler = (prefix: string): NylaComponentHandler => {
  const found = nylaComponents.find((c) => c.customIdPrefix === prefix);
  if (found === undefined) throw new Error(`no handler for ${prefix}`);
  return found;
};

const call = (prefix: string, params: string[], fields?: Record<string, string>) =>
  handler(prefix).build({
    customId: prefix + params.join(':'),
    params,
    invokerId: params[0],
    guildId: GUILD,
    ...(fields === undefined ? {} : { fields }),
  } as NylaInvocation) as Promise<Record<string, unknown>>;

/** What a control answered: the notice line, or the text of the blocks it returned. */
const text = (answer: Record<string, unknown>): string => {
  if (typeof answer['notice'] === 'string') return answer['notice'];
  const blocks = (answer['blocks'] ?? []) as Array<{ content?: string }>;
  return blocks.map((b) => b.content ?? '').join('\n');
};

const words = (tier: string): string[] =>
  (tables['nyla_words'] ?? []).filter((r) => r['tier'] === tier).map((r) => String(r['word']));

describe('a control that opens a modal', () => {
  // `nyla:aiopen:` opens the AI & audit panel, not a modal.
  const openers = nylaComponents.filter(
    (c) => c.customIdPrefix.endsWith('open:') && c.customIdPrefix !== 'nyla:aiopen:',
  );

  test('there is one for each setting (audit and AI review included) and each of the three lists', () => {
    expect(openers.map((c) => c.customIdPrefix).sort()).toEqual([
      'nyla:addopen:',
      'nyla:auditopen:',
      'nyla:coolopen:',
      'nyla:ctxopen:',
      'nyla:hookopen:',
      'nyla:limitopen:',
      'nyla:massopen:',
      'nyla:revopen:',
      'nyla:roleopen:',
    ]);
  });

  test('its modal passes the renderer’s own limits, and its id carries the invoker', async () => {
    for (const opener of openers) {
      const params = opener.customIdPrefix === 'nyla:addopen:' ? [INV, 'badword', '0'] : [INV];
      const modal = (await call(opener.customIdPrefix, params)) as {
        custom_id: string;
        title: string;
        components: Array<{
          type: number;
          label?: string;
          component?: { type: number; custom_id: string };
          components?: Array<{ type: number; custom_id: string; label: string; style: number }>;
        }>;
      };
      expect(modal.title.length).toBeGreaterThan(0);
      expect(modal.title.length).toBeLessThanOrEqual(MODAL_LIMITS.titleMax);
      expect(modal.custom_id.length).toBeLessThanOrEqual(MODAL_LIMITS.customIdMax);
      expect(modal.custom_id).toContain(INV);
      expect(modal.components.length).toBeGreaterThanOrEqual(MODAL_LIMITS.rowsMin);
      expect(modal.components.length).toBeLessThanOrEqual(MODAL_LIMITS.rowsMax);
      // The renderer's own modal validator (apps/main/src/rendering/module-message.ts): a row is either an
      // action row carrying text inputs, or a LABEL (type 18) whose child is a select.
      for (const row of modal.components) {
        if (row.type === 18) {
          expect(typeof row.label).toBe('string');
          expect((row.label as string).length).toBeLessThanOrEqual(MODAL_LIMITS.labelMax);
          expect([3, 5, 6, 7, 8]).toContain(row.component?.type);
          expect(row.component?.custom_id.length).toBeLessThanOrEqual(MODAL_LIMITS.customIdMax);
          continue;
        }
        expect(row.type).toBe(1);
        for (const input of row.components ?? []) {
          expect(input.type).toBe(4);
          expect(input.label.length).toBeLessThanOrEqual(MODAL_LIMITS.labelMax);
          expect(input.style === 1 || input.style === 2).toBe(true);
        }
      }
      // the modal's id is answered by a handler that is declared in the manifest
      const savePrefix = opener.customIdPrefix.replace('open:', 'save:');
      expect(manifest.components).toContain(savePrefix);
      expect(modal.custom_id.startsWith(savePrefix)).toBe(true);
    }
  });
});

describe('the quarantine role form', () => {
  test('offers a role dropdown, not a typed id', async () => {
    const modal = (await call('nyla:roleopen:', [INV])) as {
      components: Array<{ type: number; component?: { type: number; custom_id: string; max_values?: number } }>;
    };
    const row = modal.components[0];
    expect(row?.type).toBe(18);
    // ROLE SELECT is Discord type 6. This was 8 — CHANNEL SELECT — so the quarantine-role form listed
    // channels and saved a channel id as the role id.
    expect(row?.component?.type).toBe(6);
    expect(row?.component?.custom_id).toBe('role');
    expect(row?.component?.max_values).toBe(1);
  });

  test('the review channel form offers a channel dropdown (type 8) and saves it', async () => {
    const modal = (await call('nyla:revopen:', [INV])) as {
      components: Array<{ type: number; component?: { type: number; custom_id: string } }>;
    };
    const row = modal.components[0];
    expect(row?.type).toBe(18);
    expect(row?.component?.type).toBe(8);
    expect(row?.component?.custom_id).toBe('channel');
    await call('nyla:revsave:', [INV], { channel: '<#123456789012345678>' });
    expect(config['reviewChannelId']).toBe('123456789012345678');
    const refused = await call('nyla:revsave:', [INV], { channel: 'not a channel' });
    expect(text(refused)).toContain('not a channel id');
  });

  test('the picked role id arrives in fields.role and is saved', async () => {
    await call('nyla:rolesave:', [INV], { role: '123456789012345678' });
    expect(config['muteRoleId']).toBe('123456789012345678');
  });
});

describe('the settings controls', () => {
  test('a role id is saved, and a mention is accepted', async () => {
    await call('nyla:rolesave:', [INV], { role: '<@&123456789012345678>' });
    expect(config['muteRoleId']).toBe('123456789012345678');
  });

  test('a value that is not a role id is refused and nothing is saved', async () => {
    const answer = await call('nyla:rolesave:', [INV], { role: '@everyone' });
    expect(text(answer)).toContain('not a role id');
    expect(config['muteRoleId']).toBeNull();
  });

  test('a webhook URL is saved only in the shape Discord issues', async () => {
    const url = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789';
    await call('nyla:hooksave:', [INV], { url });
    expect(config['logWebhookUrl']).toBe(url);
    const bad = await call('nyla:hooksave:', [INV], { url: 'https://example.com/x' });
    expect(text(bad)).toContain('not a channel webhook URL');
  });

  test('the threshold is saved, and one at or below the release value is refused', async () => {
    await call('nyla:limitsave:', [INV], { threshold: '75' });
    expect(config['muteThreshold']).toBe(75);
    const refused = await call('nyla:limitsave:', [INV], { threshold: '5' });
    expect(text(refused)).toContain('must be above the release value');
    expect(config['muteThreshold']).toBe(75);
  });

  test('the cooldown is saved as a number', async () => {
    await call('nyla:coolsave:', [INV], { decay: '12' });
    expect(config['decayPerHour']).toBe(12);
    const bad = await call('nyla:coolsave:', [INV], { decay: 'soon' });
    expect(text(bad)).toContain('whole number');
  });

  test('the toggle flips the stored flag', async () => {
    await call('nyla:warn:', [INV]);
    expect(config['warnMember']).toBe(false);
    await call('nyla:warn:', [INV]);
    expect(config['warnMember']).toBe(true);
  });

  test('a saved control re-renders the panel from the new state', async () => {
    const answer = await call('nyla:limitsave:', [INV], { threshold: '60' });
    const blocks = answer['blocks'] as Array<{ kind: string; content?: string }>;
    expect(blocks.some((b) => b.kind === 'section' && b.content?.includes('**60** up'))).toBe(true);
  });
});

describe('the word-list controls', () => {
  test('a word is added to the tier the control names', async () => {
    await call('nyla:addsave:', [INV, 'badword', '0'], { word: '  Bad  ' });
    expect(words('badword')).toEqual(['bad']);
    expect(words('banword')).toEqual([]);
  });

  test('the same word twice is refused by name', async () => {
    await call('nyla:addsave:', [INV, 'softword', '0'], { word: 'meh' });
    const again = await call('nyla:addsave:', [INV, 'softword', '0'], { word: 'meh' });
    expect(text(again)).toContain('already in soft words');
    expect(words('softword')).toEqual(['meh']);
  });

  test('a word the modal cannot carry is refused', async () => {
    const answer = await call('nyla:addsave:', [INV, 'badword', '0'], { word: 'x'.repeat(61) });
    expect(text(answer)).toContain('1 to 60 characters');
    expect(words('badword')).toEqual([]);
  });

  test('the delete control removes the word its id names, and answers with the list', async () => {
    await call('nyla:addsave:', [INV, 'banword', '0'], { word: 'alpha' });
    await call('nyla:addsave:', [INV, 'banword', '0'], { word: 'beta' });
    const answer = await call('nyla:del:', [INV, 'n0', 'alpha']);
    expect(words('banword')).toEqual(['beta']);
    const blocks = answer['blocks'] as Array<{ kind: string; content?: string }>;
    expect(blocks.some((b) => b.content?.includes('**beta**'))).toBe(true);
    expect(blocks.some((b) => b.content?.includes('**alpha**'))).toBe(false);
  });

  test('a delete by position resolves against the list as it stands', async () => {
    await call('nyla:addsave:', [INV, 'softword', '0'], { word: 'one' });
    await call('nyla:addsave:', [INV, 'softword', '0'], { word: 'two' });
    await call('nyla:del:', [INV, 's0', '~1']);
    expect(words('softword')).toEqual(['one']);
  });

  test('the pager moves to the page the control names', async () => {
    for (let i = 0; i < 12; i += 1) {
      await call('nyla:addsave:', [INV, 'badword', '0'], { word: `w${i}` });
    }
    const page2 = await call('nyla:page:', [INV, 'badword', '1']);
    const blocks = page2['blocks'] as Array<{ kind: string; content?: string }>;
    expect(blocks.some((b) => b.content === '**w8**')).toBe(true);
    expect(blocks.some((b) => b.content === '**w0**')).toBe(false);
    expect(blocks.some((b) => b.content?.includes('Page 2 of 2'))).toBe(true);
  });
});

describe('every control', () => {
  test('refuses a guild it cannot name rather than guessing', async () => {
    const answer = (await handler('nyla:warn:').build({
      customId: 'nyla:warn:' + INV + ':',
      params: [INV],
      invokerId: INV,
    } as NylaInvocation)) as Record<string, unknown>;
    expect(text(answer)).toContain('guild only');
  });
});
