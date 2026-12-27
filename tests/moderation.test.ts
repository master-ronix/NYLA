import { describe, expect, test } from 'vitest';
import { DEFAULT_POLICY } from '../src/services/heat-policy.js';
import { NylaService, type HeatStore } from '../src/services/nyla-service.js';
import { moderateMessage, moderateNickname, enforceVoice, type ModerationEnv } from '../src/services/moderation.js';
import { parseSettings, DEFAULT_SETTINGS } from '../src/config.js';
import type { HeatRow, WordTier } from '../src/repositories/heat-repository.js';
import type { WordLists } from '../src/services/violation-scan.js';
import type { GuildLike, MemberLike, MessageLike } from '../src/lib/discord.js';

class MemoryStore implements HeatStore {
  readonly rows = new Map<string, HeatRow>();
  readonly wordRows = new Map<string, string[]>();
  async find(guildId: string, userId: string): Promise<HeatRow | null> {
    return this.rows.get(`${guildId}:${userId}`) ?? null;
  }
  async upsert(row: HeatRow): Promise<void> {
    this.rows.set(`${row.guildId}:${row.userId}`, row);
  }
  async reset(guildId: string, userId: string): Promise<void> {
    const row = this.rows.get(`${guildId}:${userId}`);
    if (row !== undefined) this.rows.set(`${guildId}:${userId}`, { ...row, heat: 0, violations: 0, muted: false });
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
    this.wordRows.set(key, (this.wordRows.get(key) ?? []).filter((w) => w !== word));
    return 1;
  }
}

interface Spy {
  readonly calls: string[];
}

function fakeMember(id: string, name: string, spy: Spy, opts: { dmFails?: boolean } = {}): MemberLike {
  const roles = new Set<string>();
  return {
    id,
    displayName: name,
    user: { id, bot: false, username: name, send: async () => {
      if (opts.dmFails === true) throw new Error('Cannot send messages to this user');
      spy.calls.push(`dm:${id}`);
      return undefined;
    } },
    roles: {
      add: async (roleId: string) => {
        roles.add(roleId);
        spy.calls.push(`role+:${roleId}`);
        return undefined;
      },
      remove: async (roleId: string) => {
        roles.delete(roleId);
        spy.calls.push(`role-:${roleId}`);
        return undefined;
      },
    },
    voice: { channelId: 'vc1', disconnect: async () => { spy.calls.push('disconnect'); return undefined; } },
  };
}

function fakeGuild(id: string, spy: Spy): GuildLike {
  return {
    id,
    channels: { cache: { get: () => ({ send: async () => { spy.calls.push('channel-send'); return undefined; } }) } },
    roles: { cache: { get: (roleId: string) => ({ id: roleId }) } },
  };
}

function fakeMessage(content: string, member: MemberLike, guild: GuildLike, spy: Spy): MessageLike {
  return {
    id: 'm1',
    content,
    author: member.user as never,
    member,
    guild,
    channel: { send: async () => { spy.calls.push('channel-send'); return undefined; } },
    delete: async () => { spy.calls.push('delete'); return undefined; },
  };
}

const GUILD = 'g1';
const USER = 'u1';

function envWith(over: Partial<Record<string, unknown>> = {}): { env: ModerationEnv; spy: Spy; store: MemoryStore } {
  const spy: Spy = { calls: [] };
  const store = new MemoryStore();
  const settings = parseSettings({ ...DEFAULT_SETTINGS, muteRoleId: 'r-mute', ...over });
  const service = new NylaService(store, DEFAULT_POLICY, () => 1_700_000_000_000);
  return { env: { service, settings, lists: { softword: [], badword: [], banword: [], whitelist: [], regex: [] } }, spy, store };
}

describe('a message with a ban word', () => {
  test('is deleted, charged 20 heat, and warned', async () => {
    const { env, spy } = envWith();
    env.lists.banword.push('bad');
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'Someone', spy);
    const result = await moderateMessage(fakeMessage('you bad person', member, guild, spy), env);
    expect(result.deleted).toBe(true);
    expect(result.heat).toBe(20);
    expect(spy.calls).toContain('delete');
    // Ban 3 (ADR-002, D-1.7): the main bot NEVER sends a direct message. The warning is a channel notice
    // that is taken back after ten seconds.
    expect(spy.calls).not.toContain(`dm:${USER}`);
    expect(spy.calls).toContain('channel-send');
  });

  test('never opens a DM, whatever the member’s state', async () => {
    const { env, spy } = envWith();
    env.lists.badword.push('gamble');
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'Rachit', spy);
    await moderateMessage(fakeMessage('gamble', member, guild, spy), env);
    expect(spy.calls.filter((c) => c.startsWith('dm:'))).toEqual([]);
  });
});

describe('a message with a soft word', () => {
  test('is charged 5 heat and is not deleted', async () => {
    const { env, spy } = envWith();
    env.lists.softword.push('gay');
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'Someone', spy);
    const result = await moderateMessage(fakeMessage('thats gay', member, guild, spy), env);
    expect(result.deleted).toBe(false);
    expect(result.heat).toBe(5);
    expect(spy.calls).not.toContain('delete');
  });
});

describe('a whitelisted word', () => {
  test('is not a hit at all', async () => {
    const { env, spy } = envWith();
    env.lists.badword.push('bad');
    env.lists.whitelist.push('bad');
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'Someone', spy);
    const result = await moderateMessage(fakeMessage('not bad at all', member, guild, spy), env);
    expect(result.hits).toEqual([]);
    expect(result.heat).toBe(0);
  });
});

describe('a word behind a spoiler', () => {
  test('is still found, and does not delete the message on its own', async () => {
    const { env, spy } = envWith();
    env.lists.banword.push('bad');
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'Someone', spy);
    const result = await moderateMessage(fakeMessage('look ||bad|| here', member, guild, spy), env);
    expect(result.hits.map((h) => h.tier)).toEqual(['banword']);
    expect(result.deleted).toBe(false);
    expect(result.heat).toBe(20);
  });
});

describe('the nickname', () => {
  test('is flagged on a message and charged 2 heat', async () => {
    const { env, spy } = envWith();
    env.lists.badword.push('bad');
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'bad', spy);
    const result = await moderateMessage(fakeMessage('hello', member, guild, spy), env);
    expect(result.heat).toBe(2);
    expect(result.deleted).toBe(true);
  });

  test('a nickname change is checked on its own', async () => {
    const { env, spy } = envWith();
    env.lists.badword.push('bad');
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'bad', spy);
    expect(await moderateNickname(member, guild, env)).toBe(true);
  });
});

describe('the mute', () => {
  test('is applied when heat crosses the threshold, and not before', async () => {
    const { env, spy } = envWith();
    env.lists.banword.push('bad');
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'Someone', spy);

    await moderateMessage(fakeMessage('bad', member, guild, spy), env); // 20
    expect(spy.calls).not.toContain('role+:r-mute');
    await moderateMessage(fakeMessage('bad', member, guild, spy), env); // 40
    expect(spy.calls).not.toContain('role+:r-mute');
    await moderateMessage(fakeMessage('bad', member, guild, spy), env); // 60 — over the line
    expect(spy.calls).toContain('role+:r-mute');
  });

  test('is not attempted when the guild has set no mute role', async () => {
    const { env, spy } = envWith({ muteRoleId: null });
    env.lists.banword.push('bad');
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'Someone', spy);
    for (let i = 0; i < 4; i += 1) {
      await moderateMessage(fakeMessage('bad', member, guild, spy), env);
    }
    expect(spy.calls.filter((c) => c.startsWith('role+'))).toEqual([]);
  });
});

describe('a member whose DMs are closed', () => {
  test('gets the warning in the channel instead', async () => {
    const { env, spy } = envWith();
    env.lists.badword.push('bad');
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'Someone', spy, { dmFails: true });
    await moderateMessage(fakeMessage('bad', member, guild, spy), env);
    expect(spy.calls).toContain('channel-send');
  });
});

describe('voice', () => {
  test('a muted member is disconnected', async () => {
    const { env, spy } = envWith();
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'Someone', spy);
    await env.service.record(GUILD, USER, ['banword']);
    await env.service.record(GUILD, USER, ['banword']);
    await env.service.record(GUILD, USER, ['banword']); // 60 — muted
    const gone = await enforceVoice({ channelId: 'vc1', member, guild }, guild, env);
    expect(gone).toBe(true);
    expect(spy.calls).toContain('disconnect');
  });

  test('a member with a flagged name is disconnected and charged', async () => {
    const { env, spy } = envWith();
    env.lists.badword.push('bad');
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'bad', spy);
    await enforceVoice({ channelId: 'vc1', member, guild }, guild, env);
    expect(spy.calls).toContain('disconnect');
    expect((await env.service.standing(GUILD, USER)).heat).toBe(2);
  });

  test('an ordinary member in voice is left alone', async () => {
    const { env, spy } = envWith();
    const guild = fakeGuild(GUILD, spy);
    const member = fakeMember(USER, 'Someone', spy);
    expect(await enforceVoice({ channelId: 'vc1', member, guild }, guild, env)).toBe(false);
    expect(spy.calls).toEqual([]);
  });
});
