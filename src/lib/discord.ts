/**
 * The Discord objects NYLA touches, typed structurally.
 *
 * A module bundle may depend on `@quixotic_mnemonics/swastik` and nothing else — no discord.js, no Node
 * built-ins. Discord objects arrive as event arguments and as the interaction, so they are described here
 * by the surface this module uses and by nothing more. Every call is guarded: a payload shape that changed
 * is a skipped action, never a throw inside a gateway handler.
 */
import {
  buildComponentsV2,
  container,
  createTitleBlock,
  separator,
  textDisplay,
  type ComponentsV2Message,
} from '@quixotic_mnemonics/swastik';

/** The runtime provides it; the module's `lib` is ES-only, so it is declared rather than widening the build. */
declare const setTimeout: (fn: () => void, ms: number) => unknown;

export interface SendableLike {
  send?(payload: unknown): Promise<unknown>;
  /** A channel's message cache — the one way a module reaches a message by id after the event. */
  readonly messages?: {
    fetch?(id: string): Promise<{ delete?(): Promise<unknown> } | undefined>;
  };
}

export interface RoleCollectionLike {
  add?(roleId: string): Promise<unknown>;
  remove?(roleId: string): Promise<unknown>;
}

export interface GuildLike {
  readonly id: string;
  readonly channels?: { readonly cache?: { get?(id: string): SendableLike | undefined } };
  readonly roles?: { readonly cache?: { get?(id: string): { readonly id: string } | undefined } };
  /** The member cache — how a moderator's decision on a report reaches the member's roles. */
  readonly members?: { readonly cache?: { get?(id: string): MemberLike | undefined } };
}

export interface MemberLike {
  readonly id: string;
  readonly displayName?: string;
  readonly nickname?: string | null;
  readonly user?: { readonly id: string; readonly bot?: boolean; readonly username?: string } & SendableLike;
  readonly guild?: GuildLike;
  readonly roles?: RoleCollectionLike;
  readonly voice?: { readonly channelId?: string | null; disconnect?(force?: boolean): Promise<unknown> };
  edit?(payload: unknown): Promise<unknown>;
  send?(payload: unknown): Promise<unknown>;
}

export interface MessageLike {
  readonly id?: string;
  readonly content?: string;
  readonly author?: { readonly id: string; readonly bot?: boolean; readonly username?: string } & SendableLike;
  readonly member?: MemberLike;
  readonly guild?: GuildLike;
  readonly channel?: SendableLike & { readonly id?: string };
  delete?(): Promise<unknown>;
}

export interface VoiceStateLike {
  readonly channelId?: string | null;
  readonly channel?: ({ readonly id: string } & SendableLike) | null;
  readonly member?: MemberLike;
  readonly guild?: GuildLike;
}

/** NYLA's accent, the one the manifest declares. */
export const NYLA_ACCENT = 0xf00070;

/** The developer the identity band names — the manifest's `devUsername`. */
const DEVELOPER = 'master-ronix';

/**
 * The STANDARD grammar for a surface NYLA composes itself: the identity band, the accent, and the rule
 * that separates the band from the content.
 *
 * A surface NYLA hands to the Renderer (a command page, a control's re-render) is framed by the Renderer
 * and carries the band, the banner and the footer. A surface NYLA composes itself — a DM, a notice in the
 * channel, a webhook card — is NOT a renderer render, so it must carry the frame itself or it reads as the
 * notice grammar: no band, no accent, no footer. That is what every one of them did until now.
 *
 * The band is the Renderer's own `createTitleBlock`, from the SDK both sides share, so the two cannot
 * drift. The banner is not here: the deployment serves it from its own public domain, and the URL is not
 * something a module can know — the SDK's `getDefaultBannerUrl` points at a host this deployment does not
 * serve, so a card using it would render an empty gallery.
 */
export function framed(
  surface: string,
  lines: readonly string[],
  accent: number,
  options: { ephemeral?: boolean; actions?: readonly unknown[] } = {},
): ComponentsV2Message {
  const blocks = [
    createTitleBlock(surface, DEVELOPER),
    separator(),
    ...lines.filter((line) => line.trim() !== '').map((line) => textDisplay(line)),
    // A card that carries CONTROLS puts them inside the same container, under the content — the
    // action row is a component of the container like the text displays are.
    ...((options.actions ?? []) as never[]),
  ];
  return buildComponentsV2(
    [container(blocks as never, accent)],
    options.ephemeral === true ? { ephemeral: true } : {},
  );
}

/** A guild member by id, if the guild still holds them. */
export function memberOf(guild: GuildLike | undefined, memberId: string): MemberLike | undefined {
  if (guild === undefined) return undefined;
  return guild.members?.cache?.get?.(memberId);
}

/** Delete a message by id in a channel the guild still holds. */
/** What became of a delete: it happened, the message was already gone, or the delete failed. */
export type DeleteOutcome = 'deleted' | 'gone' | 'failed';

/**
 * Delete one message and say WHICH happened (2026-12-29).
 *
 * The boolean this replaced could not tell "already gone" from "kept": the audit line said
 * `message kept` beside a card that said "The message was already gone." Discord answers a fetch of a
 * missing message with error 10008 (Unknown Message) — that is `gone`; anything else is `failed`.
 */
export async function deleteMessageOutcome(
  guild: GuildLike | undefined,
  channelId: string,
  messageId: string,
): Promise<DeleteOutcome> {
  const channel = channelOf(guild, channelId);
  if (channel?.messages?.fetch === undefined) return 'failed';
  try {
    const message = await channel.messages.fetch(messageId);
    if (message === undefined || message === null) return 'gone';
    if (typeof message.delete !== 'function') return 'failed';
    await message.delete();
    return 'deleted';
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    return code === 10008 ? 'gone' : 'failed';
  }
}

export async function deleteMessageById(
  guild: GuildLike | undefined,
  channelId: string,
  messageId: string,
): Promise<boolean> {
  return (await deleteMessageOutcome(guild, channelId, messageId)) === 'deleted';
}

/** A Components V2 notice — the only shape a module may put on the wire (ADR-001, the embed ban). */
export function notice(
  lines: readonly string[],
  accent?: number,
  options: { ephemeral?: boolean; actions?: readonly unknown[] } = {},
): ComponentsV2Message {
  const blocks = [
    ...lines.filter((line) => line.trim() !== '').map((line) => textDisplay(line)),
    // A notice may carry one control (2026-12-29): the report reason's button sits under the question
    // inside the same container, in the notice grammar — no accent, no identity band.
    ...((options.actions ?? []) as never[]),
  ];
  // The private grammar carries NO accent colour: a coloured container is a public-surface signal, and the
  // framework's own renderer drops it for an ephemeral message for that reason.
  const colour = options.ephemeral === true ? undefined : accent;
  return buildComponentsV2([colour === undefined ? container(blocks) : container(blocks, colour)], {
    ...(options.ephemeral === true ? { ephemeral: true } : {}),
  });
}

/** The display name a member is known by, from whichever of the two objects carries it. */
export function displayNameOf(member: MemberLike | undefined, fallback: string): string {
  if (member === undefined) return fallback;
  const name = member.displayName ?? member.nickname ?? member.user?.username;
  return typeof name === 'string' && name !== '' ? name : fallback;
}

export async function deleteMessage(message: MessageLike): Promise<boolean> {
  if (typeof message.delete !== 'function') return false;
  try {
    await message.delete();
    return true;
  } catch {
    return false;
  }
}

/** Send a private notice. Returns whether it was delivered; a closed inbox is not an error. */
export async function sendDirect(target: SendableLike | undefined, payload: unknown): Promise<boolean> {
  if (target === undefined || typeof target.send !== 'function') return false;
  try {
    await target.send(payload);
    return true;
  } catch {
    return false;
  }
}

/**
 * Post a notice in a channel and take it back after ten seconds.
 *
 * The bot did this for the case where a member's DMs are closed: the warning has to be seen by someone, and
 * a channel line that stays is a public shaming rather than a warning.
 */
export async function sendAndRetract(channel: SendableLike | undefined, payload: unknown): Promise<boolean> {
  if (channel === undefined || typeof channel.send !== 'function') return false;
  try {
    const sent = (await channel.send(payload)) as { delete?(): Promise<unknown> } | undefined;
    if (sent !== undefined && typeof sent.delete === 'function') {
      setTimeout(() => {
        void Promise.resolve(sent.delete?.()).catch(() => undefined);
      }, 10_000);
    }
    return true;
  } catch {
    return false;
  }
}

export async function addRole(member: MemberLike, roleId: string): Promise<boolean> {
  if (typeof member.roles?.add !== 'function') return false;
  try {
    await member.roles.add(roleId);
    return true;
  } catch {
    return false;
  }
}

export async function removeRole(member: MemberLike, roleId: string): Promise<boolean> {
  if (typeof member.roles?.remove !== 'function') return false;
  try {
    await member.roles.remove(roleId);
    return true;
  } catch {
    return false;
  }
}

/**
 * Take a member out of voice.
 *
 * discord.js moved this from `edit({ voiceChannel })` to `voice.disconnect()`, and a module cannot know
 * which client version is hosting it — so the documented call is tried first and the older one second.
 */
export async function disconnect(member: MemberLike): Promise<boolean> {
  if (typeof member.voice?.disconnect === 'function') {
    try {
      await member.voice.disconnect();
      return true;
    } catch {
      return false;
    }
  }
  if (typeof member.edit === 'function') {
    try {
      await member.edit({ channel: null });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** The channel a guild configured for logs, if it still exists. */
export function channelOf(guild: GuildLike | undefined, channelId: string | null): SendableLike | undefined {
  if (guild === undefined || channelId === null) return undefined;
  return guild.channels?.cache?.get?.(channelId);
}

/** A guild role, if it still exists — a deleted role is a mute that cannot be applied, not a crash. */
export function roleExists(guild: GuildLike | undefined, roleId: string | null): boolean {
  if (guild === undefined || roleId === null) return false;
  return guild.roles?.cache?.get?.(roleId) !== undefined;
}
