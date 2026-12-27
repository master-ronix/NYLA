/**
 * NYLA's gateway handlers.
 *
 * Three events, and each one carries the raw discord.js arguments the host passes to `handle`. The handlers
 * carry no rules of their own: they read the guild's settings and hand the payload to the moderation
 * service, so a handler that looks wrong is a wiring bug rather than a logic bug.
 */
import type { ModerationEnv } from '../services/moderation.js';
import { enforceVoice, moderateMessage, moderateNickname } from '../services/moderation.js';
import { heatStore, serviceFor, settingsFor } from '../lib/runtime.js';
import type { GuildLike, MemberLike, MessageLike, VoiceStateLike } from '../lib/discord.js';

/** The runtime provides it; the module's `lib` is ES-only, so it is declared rather than widening the build. */
declare const console: { log: (...args: unknown[]) => void };

export interface ModuleEventHandler {
  readonly event: string;
  readonly handle: (...args: unknown[]) => Promise<void>;
}

let announcedFirstMessage = false;
let emptyStreak = 0;
let warnedEmpty = false;
let warnedNoStore = false;

/**
 * Say, once, that a message arrived — and say so loudly only when messages arrive EMPTY.
 *
 * A message whose content is empty is the signature of an application without the MESSAGE CONTENT intent:
 * Discord still delivers `messageCreate`, with `content` blank, and every scan of it finds nothing. But one
 * empty message is not that — a message that is only an attachment is legitimately empty, and a bot's own
 * message is not scanned at all. So the warning waits for three consecutive empty messages from a member,
 * which is a pattern no attachment-only user produces and no missing intent avoids.
 */
function noteMessage(guildId: string, message: { readonly content?: string; readonly author?: { readonly bot?: boolean } }): void {
  const length = (message.content ?? '').length;
  if (!announcedFirstMessage) {
    announcedFirstMessage = true;
    console.log(`nyla-message-seen guild=${guildId} contentLength=${length}`);
  }
  if (message.author?.bot === true) return;
  if (length > 0) {
    emptyStreak = 0;
    return;
  }
  emptyStreak += 1;
  if (emptyStreak >= 3 && !warnedEmpty) {
    warnedEmpty = true;
    console.log(
      'nyla-empty-content: three messages in a row arrived with no content — enable the MESSAGE CONTENT intent for this application in the Discord Developer Portal, or every message reads as blank and nothing is moderated',
    );
  }
}

function warnNoStore(): void {
  if (warnedNoStore) return;
  warnedNoStore = true;
  console.log(
    'nyla-no-store: NYLA has neither the SQL grant nor its own config namespace in this deployment, so it can neither read a word list nor record heat — every event is ignored',
  );
}

/** The guild's settings, service and lists — or `undefined` when this deployment gave the module no store. */
async function environmentFor(guildId: string): Promise<ModerationEnv | undefined> {
  if (heatStore() === undefined) {
    warnNoStore();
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
      noteMessage(guildId, message);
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
