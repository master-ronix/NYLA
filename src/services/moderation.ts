/**
 * The moderation flow — what NYLA does about a violation.
 *
 * Everything here is the Python bot's `on_message`, `on_member_update` and `on_voice_state_update`, in the
 * framework's shape: the decisions live in pure functions, the heat in the service, the SQL in the
 * repository, and this file is the wiring that turns a hit into a deleted message, a warning and a mute.
 */
import type { NylaSettings } from '../config.js';
import type { MuteDecision } from './heat-policy.js';
import type { NylaService } from './nyla-service.js';
import { nicknameTier, scanText, type ViolationHit, type WordLists } from './violation-scan.js';
import { extractSpoilers, hasSpoilers, stripSpoilers } from './text-normalise.js';
import {
  addRole,
  channelOf,
  deleteMessage,
  disconnect,
  displayNameOf,
  notice,
  removeRole,
  roleExists,
  sendAndRetract,
  sendDirect,
  type GuildLike,
  type MemberLike,
  type MessageLike,
  type VoiceStateLike,
} from '../lib/discord.js';

/** The runtime provides it; the module's `lib` is ES-only, so it is declared rather than widening the build. */
declare const fetch: (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok?: boolean; status?: number }>;

export interface ModerationEnv {
  readonly service: NylaService;
  readonly settings: NylaSettings;
  readonly lists: WordLists;
}

export interface ModerationResult {
  readonly hits: readonly ViolationHit[];
  readonly deleted: boolean;
  readonly muted: boolean;
  readonly heat: number;
  readonly violations: number;
}

const EMPTY_RESULT: ModerationResult = { hits: [], deleted: false, muted: false, heat: 0, violations: 0 };

/** A word, masked, so a log line or a warning never reprints it in full. */
function mask(word: string): string {
  return '*'.repeat(Math.max(1, Math.min(word.length, 12)));
}

/**
 * Post one line about a violation.
 *
 * Two surfaces, both the guild's own: a configured channel if it still exists, and a webhook URL if the
 * guild set one. A guild that set neither gets no log — which is a choice, not a failure, and the command
 * that shows the configuration says so.
 */
/**
 * Post one line to the guild's webhook, with no guild object in hand.
 *
 * A control handler is handed a guildId and nothing else, so the channel half of `logLine` is unavailable
 * there — the webhook is the only log surface a component can reach. That is what makes a configuration
 * change auditable: the same webhook that receives violations receives who changed what.
 */
export async function auditLine(settings: NylaSettings, line: string): Promise<void> {
  if (settings.logWebhookUrl === null) return;
  try {
    await fetch(settings.logWebhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: line, allowed_mentions: { parse: [] } }),
    });
  } catch {
    // An audit line that cannot be delivered must never take the control down with it.
  }
}

export async function logLine(guild: GuildLike | undefined, settings: NylaSettings, line: string): Promise<void> {
  const channel = channelOf(guild, settings.logChannelId);
  if (channel !== undefined) {
    await sendDirect(channel, notice([line]));
    return;
  }
  if (settings.logWebhookUrl === null) return;
  try {
    await fetch(settings.logWebhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: line, allowed_mentions: { parse: [] } }),
    });
  } catch {
    // A log that cannot be delivered must never take the moderation path down with it.
  }
}

async function applyMuteDecision(
  member: MemberLike | undefined,
  guild: GuildLike | undefined,
  decision: MuteDecision,
  settings: NylaSettings,
): Promise<boolean> {
  if (member === undefined) return false;
  if (decision === 'hold') return false;
  if (settings.muteRoleId === null) return false;
  if (!roleExists(guild, settings.muteRoleId)) return false;
  if (decision === 'mute') return addRole(member, settings.muteRoleId);
  return removeRole(member, settings.muteRoleId);
}

/** Tell the member, privately if possible and in the channel if not. */
async function warn(
  member: MemberLike | undefined,
  author: { send?(payload: unknown): Promise<unknown> } | undefined,
  channel: { send?(payload: unknown): Promise<unknown> } | undefined,
  settings: NylaSettings,
  lines: readonly string[],
): Promise<void> {
  if (!settings.warnMember) return;
  // A warning is a private surface: the private grammar carries no accent colour.
  const payload = notice(lines);
  // A GuildMember has `send` (a DM); a bare user does too. Try both — the host passes whichever it has.
  const delivered = (await sendDirect(member, payload)) || (await sendDirect(author, payload));
  if (delivered) return;
  await sendAndRetract(channel, payload);
}

/**
 * A message arrived.
 *
 * The order is the bot's: the nickname first, because a member whose name is the violation gets a message
 * deleted whatever it says; then the content, spoilers scanned separately; then the mute decision.
 */
export async function moderateMessage(message: MessageLike, env: ModerationEnv): Promise<ModerationResult> {
  const { service, settings, lists } = env;
  const guild = message.guild;
  const author = message.author;
  if (guild === undefined || author === undefined) return EMPTY_RESULT;
  if (author.bot === true) return EMPTY_RESULT;

  const member = message.member;
  const guildId = guild.id;
  const name = displayNameOf(member, author.username ?? '');

  // The mute lifts on the next thing this member says, if their heat has decayed below the band.
  const settled = await service.settle(guildId, author.id);
  if (settled.decision === 'unmute') {
    await applyMuteDecision(member, guild, 'unmute', settings);
  }

  let deleted = false;
  let heat = settled.standing.heat;
  let violations = settled.standing.violations;
  let muted = settled.standing.muted;
  const allHits: ViolationHit[] = [];

  const nickTier = nicknameTier(name, lists);
  if (nickTier !== null) {
    deleted = (await deleteMessage(message)) || deleted;
    const recorded = await service.record(guildId, author.id, ['nickname']);
    heat = recorded.standing.heat;
    violations = recorded.standing.violations;
    muted = recorded.standing.muted;
    await applyMuteDecision(member, guild, recorded.decision, settings);
    await warn(member, author, message.channel, settings, [
      `**NYLA — your display name was flagged.**`,
      `The name "${name}" contains a word this server filters (${nickTier}).`,
      `Heat: ${heat} · Violations: ${violations}`,
      `Please change it — a flagged name also removes you from voice.`,
    ]);
    await logLine(guild, settings, `nyla-nickname guild=${guildId} user=${author.id} tier=${nickTier} heat=${heat}`);
  }

  const content = message.content ?? '';
  if (content.trim() === '') return { hits: allHits, deleted, muted, heat, violations };

  const nonSpoilerHits = scanText(stripSpoilers(content), lists);
  const spoilerHits = hasSpoilers(content)
    ? extractSpoilers(content).flatMap((spoiler) => scanText(spoiler, lists))
    : [];
  const hits = [...nonSpoilerHits, ...spoilerHits];
  if (hits.length === 0) return { hits: allHits, deleted, muted, heat, violations };

  allHits.push(...hits);

  const shouldDelete = nonSpoilerHits.some(
    (hit) =>
      (hit.tier === 'badword' && settings.deleteOnBadWord) ||
      (hit.tier === 'banword' && settings.deleteOnBanWord) ||
      (hit.tier === 'regex' && settings.deleteOnRegex),
  );
  if (shouldDelete) deleted = (await deleteMessage(message)) || deleted;

  for (const hit of hits) {
    const recorded = await service.record(guildId, author.id, [hit.tier]);
    heat = recorded.standing.heat;
    violations = recorded.standing.violations;
    muted = recorded.standing.muted;
    await applyMuteDecision(member, guild, recorded.decision, settings);
    await warn(member, author, message.channel, settings, [
      `**NYLA — a word in your message was flagged.**`,
      `"${mask(hit.word)}" is filtered here (${hit.tier}).`,
      `Heat: ${heat} · Violations: ${violations}`,
      deleted ? 'The message was removed.' : 'Please keep this server family-friendly.',
    ]);
    await logLine(
      guild,
      settings,
      `nyla-violation guild=${guildId} user=${author.id} tier=${hit.tier} word=${mask(hit.word)} heat=${heat} deleted=${String(deleted)} muted=${String(muted)}`,
    );
  }

  return { hits: allHits, deleted, muted, heat, violations };
}

/** A member's nickname changed, or they joined voice: check the name on its own. */
export async function moderateNickname(
  member: MemberLike | undefined,
  guild: GuildLike | undefined,
  env: ModerationEnv,
): Promise<boolean> {
  if (member === undefined || guild === undefined) return false;
  if (member.user?.bot === true) return false;
  const name = displayNameOf(member, member.user?.username ?? '');
  const tier = nicknameTier(name, env.lists);
  if (tier === null) return false;

  const recorded = await env.service.record(guild.id, member.id, ['nickname']);
  await applyMuteDecision(member, guild, recorded.decision, env.settings);
  await warn(member, member.user, undefined, env.settings, [
    `**NYLA — your display name was flagged.**`,
    `The name "${name}" contains a word this server filters (${tier}).`,
    `Heat: ${recorded.standing.heat} · Violations: ${recorded.standing.violations}`,
  ]);
  await logLine(
    guild,
    env.settings,
    `nyla-nickname guild=${guild.id} user=${member.id} tier=${tier} heat=${recorded.standing.heat}`,
  );
  return true;
}

/**
 * A member joined voice, or changed name while in it.
 *
 * The bot disconnected two kinds of member: one whose nickname is flagged, and one who is muted. The mute
 * is read from the ledger rather than from the role, because the role can be removed by hand and the ledger
 * is what the module decided.
 */
export async function enforceVoice(
  after: VoiceStateLike | undefined,
  guild: GuildLike | undefined,
  env: ModerationEnv,
): Promise<boolean> {
  const member = after?.member;
  const channelId = after?.channelId ?? after?.channel?.id ?? null;
  if (member === undefined || guild === undefined || channelId === null) return false;
  if (member.user?.bot === true) return false;

  const settled = await env.service.settle(guild.id, member.id);
  const name = displayNameOf(member, member.user?.username ?? '');
  const flagged = nicknameTier(name, env.lists) !== null;

  if (!flagged && !settled.standing.muted) return false;

  const gone = await disconnect(member);
  if (flagged) {
    const recorded = await env.service.record(guild.id, member.id, ['nickname']);
    await applyMuteDecision(member, guild, recorded.decision, env.settings);
    await warn(member, member.user, undefined, env.settings, [
      `**NYLA — you were removed from voice.**`,
      `Your display name "${name}" contains a word this server filters.`,
      `Heat: ${recorded.standing.heat} · Violations: ${recorded.standing.violations}`,
    ]);
    await logLine(guild, env.settings, `nyla-voice guild=${guild.id} user=${member.id} reason=nickname`);
  } else {
    await logLine(guild, env.settings, `nyla-voice guild=${guild.id} user=${member.id} reason=muted heat=${settled.standing.heat}`);
  }
  return gone;
}
