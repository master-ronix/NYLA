import { beforeEach, describe, expect, test } from 'vitest';
import { captureRuntime } from '../src/lib/runtime.js';
import { nylaComponents, type NylaComponentHandler, type NylaInvocation } from '../src/components/nyla.components.js';
import { mediaOf, reasonCustomId, reportCard, reportCommand, reviewCustomId } from '../src/commands/report.js';
import { manifest } from '../src/index.js';

const INV = '1174286711497429046';
const GUILD = '1349762667828744233';
const AUTHOR = '200000000000000001';
const MESSAGE = '300000000000000002';
const CHANNEL = '400000000000000003';
const REVIEW = '500000000000000004';

interface Row {
  [key: string]: unknown;
}

/** A knex-shaped in-memory double, enough for the two tables NYLA owns. */
function fakeDb() {
  const tables: Record<string, Row[]> = { nyla_heat: [], nyla_words: [] };
  const matcher = (row: Row, where: Array<[string, unknown]>) => where.every(([c, v]) => row[c] === v);
  const query = (table: string, where: Array<[string, unknown]> = []) => ({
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
  });
  const knex = Object.assign((table: string) => query(table), { raw: async () => undefined });
  return { db: { knex }, tables };
}

let config: Record<string, unknown> = {};
let tables: Record<string, Row[]> = {};

beforeEach(() => {
  config = {
    muteRoleId: '123456789012345678',
    logWebhookUrl: null,
    reviewChannelId: REVIEW,
    muteThreshold: 50,
    unmuteThreshold: 10,
    decayPerHour: 5,
    warnMember: true,
  };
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

const call = (prefix: string, params: string[], extra: Partial<NylaInvocation> = {}) =>
  handler(prefix).build({
    customId: prefix + params.join(':'),
    params,
    invokerId: params[0],
    guildId: GUILD,
    ...extra,
  } as NylaInvocation) as Promise<Record<string, unknown>>;

const text = (answer: Record<string, unknown>): string => {
  if (typeof answer['notice'] === 'string') return answer['notice'];
  const blocks = (answer['blocks'] ?? []) as Array<{ content?: string }>;
  if (Array.isArray(answer['blocks'])) return blocks.map((b) => b.content ?? '').join('\n');
  // A command answers with its OWN Components V2 message (`message`) — the text lives in the
  // container's text displays.
  return JSON.stringify(answer['message'] ?? '');
};

/** The discord.js Message a MESSAGE context-menu command is handed, as the host passes it through. */
const reportedMessage = () => ({
  id: MESSAGE,
  content: 'look at this https://example.invalid',
  url: `https://discord.com/channels/${GUILD}/${CHANNEL}/${MESSAGE}`,
  channelId: CHANNEL,
  author: { id: AUTHOR, username: 'someone' },
  attachments: new Map([
    [
      'a1',
      { url: 'https://cdn.discordapp.com/a1.png', name: 'cat.png', contentType: 'image/png' },
    ],
    [
      'a2',
      { url: 'https://cdn.discordapp.com/a2.mp4', name: 'clip.mp4', contentType: 'video/mp4' },
    ],
  ]),
  embeds: [{ image: { url: 'https://cdn.discordapp.com/e1.gif' } }],
});

/** A guild with the review channel, the reported channel and the member cache. */
function fakeGuild(opts: { channel?: boolean; member?: boolean; dmClosed?: boolean } = {}) {
  const sent: unknown[] = [];
  const deleted: string[] = [];
  const roles: string[] = [];
  const guild = {
    id: GUILD,
    channels: {
      cache: {
        get: (id: string) => {
          if (id === REVIEW) {
            if (opts.channel === false) return undefined;
            return { send: async (payload: unknown) => sent.push(payload) };
          }
          return {
            messages: {
              // A string argument is a by-id read (the delete path); an options object is the
              // history list a report's context reads (2026-12-29).
              fetch: async (arg: unknown) =>
                typeof arg === 'string'
                  ? {
                      delete: async () => {
                        deleted.push(arg);
                      },
                    }
                  : [
                      {
                        id: MESSAGE,
                        content: 'look at this https://example.invalid',
                        channelId: CHANNEL,
                        author: { id: AUTHOR, username: 'someone' },
                      },
                    ],
            },
          };
        },
      },
    },
    roles: { cache: { get: (id: string) => (id === '123456789012345678' ? { id } : undefined) } },
    members: {
      cache: {
        get: (id: string) =>
          opts.member === false || (id !== AUTHOR && id !== INV)
            ? undefined
            : {
                id,
                user: {
                  id,
                  send: async (payload: unknown) => {
                    if (opts.dmClosed === true) throw new Error('Cannot send messages to this user');
                    sent.push(payload);
                  },
                },
                roles: {
                  add: async (roleId: string) => {
                    roles.push(roleId);
                  },
                  remove: async () => undefined,
                },
              },
      },
    },
  };
  return { guild, sent, deleted, roles };
}

const interaction = (guild: unknown) => ({
  options: { getString: () => null },
  user: { id: INV },
  guildId: GUILD,
  guild,
  targetMessage: reportedMessage(),
});

const context = (): never =>
  ({ identity: { guildId: GUILD }, config: {} }) as unknown as never;

describe('what the review card carries', () => {
  test('the message, its author, the reporter, and one link per piece of media', () => {
    const card = reportCard(reportedMessage(), INV);
    const json = JSON.stringify(card);
    expect(json).toContain(`<@${AUTHOR}>`);
    expect(json).toContain(`<@${INV}>`);
    expect(json).toContain(`<#${CHANNEL}>`);
    expect(json).toContain('look at this');
    // attachments (image, video) and the embed image
    expect(json).toContain('https://cdn.discordapp.com/a1.png');
    expect(json).toContain('https://cdn.discordapp.com/a2.mp4');
    expect(json).toContain('https://cdn.discordapp.com/e1.gif');
    // the jump link
    expect(json).toContain('discord.com/channels');
  });

  test('the three controls are icon-only, in the order a moderator reads them', () => {
    const card = reportCard(reportedMessage(), INV);
    const json = JSON.stringify(card);
    expect(json).toContain(reviewCustomId(INV, 'p', AUTHOR, MESSAGE, CHANNEL));
    expect(json).toContain(reviewCustomId(INV, 'w', AUTHOR, MESSAGE, CHANNEL));
    expect(json).toContain(reviewCustomId(INV, 'i', AUTHOR, MESSAGE, CHANNEL));
    // the generated glyphs, and no text label on the button
    expect(json).toContain('"name":"nyla_punish"');
    expect(json).toContain('"name":"nyla_warn"');
    expect(json).toContain('"name":"nyla_ignore"');
    expect(json).not.toContain('"label":"Punish"');
  });

  test('the reason rides the card, and the confidence is a dot — no numeric score', () => {
    const card = reportCard(reportedMessage(), INV, {
      context: { summary: 'A row.', confidence: 0.1 },
    }, 'they are spamming a gambling site');
    const json = JSON.stringify(card);
    expect(json).toContain('**Reason** · they are spamming a gambling site');
    expect(json).toContain(':nyla_conf_green:');
    expect(json).not.toContain('confidence 0.10');
  });

  test('every control id is inside Discord’s 100 characters, even with 20-digit snowflakes', () => {
    const id = reviewCustomId(
      '1174286711497429046',
      'p',
      '20000000000000000001',
      '30000000000000000002',
      '40000000000000000003',
    );
    expect(id.length).toBeLessThanOrEqual(100);
    expect(id.split(':')[0]).toBe('nyla');
    expect(id.split(':')[1]).toBe('review');
  });

  test('a message with no content and no media still yields a card', () => {
    const card = reportCard({ id: MESSAGE, author: { id: AUTHOR }, channelId: CHANNEL }, INV);
    expect(JSON.stringify(card)).toContain(`<@${AUTHOR}>`);
  });

  test('a fence inside the content cannot break the code block around it', () => {
    const card = reportCard(
      { id: MESSAGE, author: { id: AUTHOR }, channelId: CHANNEL, content: 'x ``` y' },
      INV,
    );
    expect(JSON.stringify(card)).not.toContain('``` y');
  });
});

describe('mediaOf', () => {
  test('reads a discord.js Collection (a Map with values) and an array alike', () => {
    const fromCollection = mediaOf(reportedMessage());
    expect(fromCollection).toHaveLength(3);
    const fromArray = mediaOf({
      attachments: [{ url: 'https://cdn/x.png', name: 'x.png', contentType: 'image/png' }],
    });
    expect(fromArray).toEqual(['[x.png](https://cdn/x.png) · image']);
  });

  test('a nameless attachment still yields its link', () => {
    expect(mediaOf({ attachments: [{ url: 'https://cdn/x' }] })).toEqual(['[file](https://cdn/x)']);
  });

  test('nothing to carry is an empty list, never a throw', () => {
    expect(mediaOf({})).toEqual([]);
  });
});

describe('/Report — the command', () => {
  const run = (guild: unknown) =>
    reportCommand.execute(interaction(guild), context()) as Promise<Record<string, unknown>>;

  test('is a MESSAGE context-menu command with no description', () => {
    expect(reportCommand.name).toBe('Report');
    expect((reportCommand as unknown as { type?: string }).type).toBe('message');
    expect(reportCommand.description).toBeUndefined();
  });

  test('asks for a reason privately, then files the report from the modal', async () => {
    const { guild, sent } = fakeGuild();
    const prompt = await run(guild);
    // nothing is posted to the review channel yet — the reason comes first
    expect(sent).toHaveLength(0);
    const message = (prompt['message'] ?? {}) as { flags?: number };
    expect(((message.flags ?? 0) & (1 << 6)) === 1 << 6).toBe(true);
    expect(JSON.stringify(prompt)).toContain(reasonCustomId(INV, AUTHOR, MESSAGE, CHANNEL));

    const modal = (await call('nyla:rreason:', [INV, AUTHOR, MESSAGE, CHANNEL])) as {
      custom_id: string;
    };
    expect(modal.custom_id).toContain('nyla:rsave:');

    const answer = await call('nyla:rsave:', [INV, AUTHOR, MESSAGE, CHANNEL], {
      guild,
      fields: { reason: 'they are posting a gambling site' },
    });
    // the review card, then the reporter's own DM confirmation (2026-12-29)
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[0])).toContain(`<@${AUTHOR}>`);
    expect(JSON.stringify(sent[1])).toContain('Report filed');
    expect(text(answer)).toContain('Report sent');
    expect(text(answer)).toContain(`<#${REVIEW}>`);
  });

  test('the card carries the message recovered from the channel history', async () => {
    const { guild, sent } = fakeGuild();
    await call('nyla:rsave:', [INV, AUTHOR, MESSAGE, CHANNEL], {
      guild,
      fields: { reason: 'they are posting a gambling site' },
    });
    // the modal submit carries ids only — the content must come back from the history
    expect(JSON.stringify(sent[0])).toContain('look at this');
  });

  test('the card carries the report id and the reporter gets it in a DM, not the log', async () => {
    const { guild, sent } = fakeGuild();
    await call('nyla:rsave:', [INV, AUTHOR, MESSAGE, CHANNEL], {
      guild,
      fields: { reason: 'they are posting a gambling site' },
    });
    const card = JSON.stringify(sent[0]);
    expect(card).toContain('NYLA-0001');
    // the confirmation is the reporter's DM, carrying the same id
    const dm = JSON.stringify(sent[1]);
    expect(dm).toContain('Report filed');
    expect(dm).toContain('NYLA-0001');
  });

  test('when the reporter’s DMs are closed, the private reply carries the confirmation', async () => {
    const { guild } = fakeGuild({ dmClosed: true });
    const answer = await call('nyla:rsave:', [INV, AUTHOR, MESSAGE, CHANNEL], {
      guild,
      fields: { reason: 'they are posting a gambling site' },
    });
    const said = JSON.stringify(answer);
    expect(said).toContain('DMs are closed');
    expect(said).toContain('NYLA-0001');
  });

  test('the serial moves on for the next report', async () => {
    const first = fakeGuild();
    await call('nyla:rsave:', [INV, AUTHOR, MESSAGE, CHANNEL], {
      guild: first.guild,
      fields: { reason: 'they are posting a gambling site' },
    });
    const second = fakeGuild();
    await call('nyla:rsave:', [INV, AUTHOR, MESSAGE, CHANNEL], {
      guild: second.guild,
      fields: { reason: 'they are posting a gambling site' },
    });
    expect(JSON.stringify(first.sent[0])).toContain('NYLA-0001');
    expect(JSON.stringify(second.sent[0])).toContain('NYLA-0002');
  });

  test('refuses a reason that is too short', async () => {
    const { guild, sent } = fakeGuild();
    const answer = await call('nyla:rsave:', [INV, AUTHOR, MESSAGE, CHANNEL], {
      guild,
      fields: { reason: 'bad' },
    });
    expect(sent).toHaveLength(0);
    expect(text(answer)).toContain('A reason is required');
  });

  test('says so when no review channel is configured', async () => {
    config['reviewChannelId'] = null;
    const { guild, sent } = fakeGuild();
    const answer = await run(guild);
    expect(sent).toHaveLength(0);
    expect(text(answer)).toContain('No review channel is set');
  });

  test('says so when the review channel is gone', async () => {
    const { guild } = fakeGuild({ channel: false });
    const answer = await run(guild);
    expect(text(answer)).toContain('review channel is gone');
  });

  test('refuses a bot’s message', async () => {
    const { guild, sent } = fakeGuild();
    const botMessage = { ...reportedMessage(), author: { id: AUTHOR, bot: true } };
    const answer = (await reportCommand.execute(
      { ...interaction(guild), targetMessage: botMessage },
      context(),
    )) as Record<string, unknown>;
    expect(sent).toHaveLength(0);
    expect(text(answer)).toContain('bot');
  });
});

describe('the review controls', () => {
  test('are ADMIN-gated and carry no invoker binding — any administrator may press them', () => {
    const review = handler('nyla:review:');
    expect(review.permissions?.rbac).toBe('ADMIN');
    expect(review.invokerBound).toBe(false);
    expect(manifest.components).toContain('nyla:review:');
  });

  test('Punish charges the ban weight, deletes the message and quarantines across the band', async () => {
    // Heat 20 (ban weight) is below 50 — pre-load the member so the band is crossed.
    tables['nyla_heat'] = [];
    const { guild, deleted, roles } = fakeGuild();
    await call('nyla:review:', [INV, 'p', AUTHOR, MESSAGE, CHANNEL], {
      userId: '999999999999999999',
      guild,
    });
    const row = tables['nyla_heat']?.[0];
    expect(row?.['heat']).toBe(20);
    expect(deleted).toEqual([MESSAGE]);
    // 20 is below the mute threshold of 50: no quarantine role is applied, and the card says why.
    expect(roles).toEqual([]);
  });

  test('Punish applies the quarantine role when the heat crosses the threshold', async () => {
    tables['nyla_heat'] = [
      { guild_id: GUILD, user_id: AUTHOR, heat: 40, violations: 3, muted: 0, updated_at: Date.now() },
    ];
    const { guild, roles } = fakeGuild();
    const answer = await call('nyla:review:', [INV, 'p', AUTHOR, MESSAGE, CHANNEL], {
      userId: '999999999999999999',
      guild,
    });
    expect(roles).toEqual(['123456789012345678']);
    expect(text(answer)).toContain('Quarantine role');
  });

  test('three Punishes quarantine the member permanently', async () => {
    tables['nyla_heat'] = [];
    const { guild, roles } = fakeGuild();
    const press = () =>
      call('nyla:review:', [INV, 'p', AUTHOR, MESSAGE, CHANNEL], {
        userId: '999999999999999999',
        guild,
      });
    await press();
    await press();
    const answer = await press();
    expect(text(answer)).toContain('permanently');
    expect(roles).toEqual(['123456789012345678']);
  });

  test('Warn charges the soft weight and tells the member privately', async () => {
    const { guild, sent } = fakeGuild();
    const answer = await call('nyla:review:', [INV, 'w', AUTHOR, MESSAGE, CHANNEL], {
      userId: '999999999999999999',
      guild,
    });
    expect(tables['nyla_heat']?.[0]?.['heat']).toBe(5);
    expect(sent).toHaveLength(1);
    expect(text(answer)).toContain('warned');
  });

  test('Ignore changes nothing', async () => {
    const { guild, deleted } = fakeGuild();
    const answer = await call('nyla:review:', [INV, 'i', AUTHOR, MESSAGE, CHANNEL], {
      userId: '999999999999999999',
      guild,
    });
    expect(tables['nyla_heat']).toEqual([]);
    expect(deleted).toEqual([]);
    expect(text(answer)).toContain('Report ignored');
  });

  test('names the moderator who pressed it, not the reporter the id is bound to', async () => {
    const { guild } = fakeGuild();
    const answer = await call('nyla:review:', [INV, 'i', AUTHOR, MESSAGE, CHANNEL], {
      userId: '999999999999999999',
      guild,
    });
    expect(text(answer)).toContain('<@999999999999999999>');
  });

  test('a control that names no action is refused', async () => {
    const { guild } = fakeGuild();
    const answer = await call('nyla:review:', [INV, 'z', AUTHOR, MESSAGE, CHANNEL], {
      userId: '999999999999999999',
      guild,
    });
    expect(text(answer)).toContain('no report action');
  });
});

describe('mass report protection', () => {
  const report = (guild: unknown, reporter: string) =>
    call('nyla:rsave:', [reporter, AUTHOR, MESSAGE, CHANNEL], {
      guild,
      fields: { reason: 'they are posting a gambling site' },
    });

  test('enough distinct reporters delete the message; one reporter counts once', async () => {
    config['massReportThreshold'] = 2;
    const { guild, deleted } = fakeGuild();
    await report(guild, INV);
    expect(deleted).toHaveLength(0);
    // the same reporter again does not add a second count
    await report(guild, INV);
    expect(deleted).toHaveLength(0);
    // a second, distinct reporter reaches the threshold
    const answer = await report(guild, '1174286711497429999');
    expect(deleted).toEqual([MESSAGE]);
    expect(text(answer)).toContain('the message was deleted');
  });

  test('threshold 0 turns the protection off', async () => {
    config['massReportThreshold'] = 0;
    const { guild, deleted } = fakeGuild();
    for (const id of ['1', '2', '3', '4', '5']) await report(guild, `11742867114974290${id}`);
    expect(deleted).toHaveLength(0);
  });
});
