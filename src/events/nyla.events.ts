/**
 * NYLA's gateway handlers.
 *
 * Three events, and each one carries the raw discord.js arguments the host passes to `handle`. The handlers
 * carry no rules of their own: they read the guild's settings and hand the payload to the moderation
 * service, so a handler that looks wrong is a wiring bug rather than a logic bug.
 */
import type { ModerationEnv } from '../services/moderation.js';
import { enforceVoice, moderateMessage, moderateNickname } from '../services/moderation.js';
import { repository, serviceFor, settingsFor } from '../lib/runtime.js';
import type { GuildLike, MemberLike, MessageLike, VoiceStateLike } from '../lib/discord.js';

/** The runtime provides it; the module's `lib` is ES-only, so it is declared rather than widening the build. */
declare const console: { log: (...args: unknown[]) => void };

export interface ModuleEventHandler {
  readonly event: string;
  readonly handle: (...args: unknown[]) => Promise<void>;
}

let warnedNoDatabase = false;

function warnNoDatabase(): void {
  if (warnedNoDatabase) return;
  warnedNoDatabase = true;
  console.log(
    'nyla-no-database: this deployment granted NYLA no SQL (MODULE_SQL_GRANTS must include "nyla"), so it can neither read a word list nor record heat — every event is ignored',
  );
}

/** The guild's settings, service and lists — or `undefined` when this deployment granted no database. */
async function environmentFor(guildId: string): Promise<ModerationEnv | undefined> {
  if (repository() === undefined) {
    warnNoDatabase();
    return undefined;
  }
  const settings = await settingsFor(guildId);
  const service = serviceFor(settings);
  if (service === undefined) return undefined;
  const lists = await service.lists(guildId);
  return { service, settings, lists };
}

function guildIdOf(guild: GuildLike | undefined): string | undefined {
  const id = guild?.id;
  return typeof id === 'string' && id !== '' ? id : undefined;
}

export const nylaEvents: readonly ModuleEventHandler[] = [
  {
    event: 'messageCreate',
    handle: async (...args) => {
      const message = args[0] as MessageLike | undefined;
      const guildId = guildIdOf(message?.guild);
      if (message === undefined || guildId === undefined) return;
      try {
        const env = await environmentFor(guildId);
        if (env === undefined) return;
        await moderateMessage(message, env);
      } catch (err) {
        console.log(`nyla-message-error guild=${guildId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  },
  {
    event: 'guildMemberUpdate',
    handle: async (...args) => {
      // discord.js sends (oldMember, newMember); the new one is the truth.
      const member = (args[1] ?? args[0]) as MemberLike | undefined;
      const guildId = guildIdOf(member?.guild);
      if (member === undefined || guildId === undefined) return;
      try {
        const env = await environmentFor(guildId);
        if (env === undefined) return;
        await moderateNickname(member, member.guild, env);
      } catch (err) {
        console.log(`nyla-nickname-error guild=${guildId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  },
  {
    event: 'voiceStateUpdate',
    handle: async (...args) => {
      // discord.js sends (oldState, newState); a join is a newState with a channel.
      const after = (args[1] ?? args[0]) as VoiceStateLike | undefined;
      const guildId = guildIdOf(after?.guild);
      if (after === undefined || guildId === undefined) return;
      try {
        const env = await environmentFor(guildId);
        if (env === undefined) return;
        await enforceVoice(after, after.guild, env);
      } catch (err) {
        console.log(`nyla-voice-error guild=${guildId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  },
];
