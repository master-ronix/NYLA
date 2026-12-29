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
import { translateToEnglish } from '../lib/sarvam.js';
import {
  addRole,
  channelOf,
  deleteMessage,
  disconnect,
  displayNameOf,
  framed,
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

/**
 * The matched word behind a Discord spoiler.
 *
 * The mask used to be `******`, which Discord parses as markdown and renders as `**` — a card that read
 * "Detected · ** (badword)". A spoiler says the same thing and can be opened: the moderator sees the word,
 * a member scrolling the log does not. A pipe inside the word would close the spoiler early, so it is
 * replaced; a spoiler cannot sit inside a code span, so the card does not use one.
 */
function mask(word: string): string {
  const clean = word.replace(/\|/g, '¦').slice(0, 60);
  return `||${clean}||`;
}

/**
 * Post one line about a violation.
 *
 * Two surfaces, both the guild's own: a configured channel if it still exists, and a webhook URL if the
 * guild set one. A guild that set neither gets no log — which is a choice, not a failure, and the command
 * that shows the configuration says so.
 */
/** Discord's red, for an incident; NYLA's own accent, for an audit line. */
const ACCENT_VIOLATION = 0xed4245;
const ACCENT_AUDIT = 0xf00070;

/**
 * POST a Components V2 card to a channel webhook.
 *
 * `?with_components=true` is REQUIRED, and its absence is why a webhook that received nothing looked like a
 * webhook that worked: without it Discord accepts the request and silently drops `components`. With the
 * `IS_COMPONENTS_V2` flag set the message may carry components ONLY — a `content` or `embeds` field beside
 * them is a 400. The URL may already carry a query, so the parameter is appended, never concatenated.
 */
async function postWebhook(url: string, payload: unknown): Promise<boolean> {
  const target = url.includes('?') ? `${url}&with_components=true` : `${url}?with_components=true`;
  try {
    const response = await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return response?.ok !== false;
  } catch {
    // A log that cannot be delivered must never take the moderation path down with it.
    return false;
  }
}

/** One line of a card: never lets a fence inside the content break the code block around it. */
function clip(text: string, max: number): string {
  const flat = text.replace(/```/g, "'''").replace(/\r?\n/g, ' ');
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * A control's change, posted to the guild's AUDIT surface (2026-12-29).
 *
 * The audit channel has its own row on `/wordguard` (`auditChannelId`), separate from the violation log:
 * when the handler has a guild object and a channel is set, the card goes there; otherwise the log
 * webhook receives it, as before.
 */
export async function auditCard(
  settings: NylaSettings,
  title: string,
  lines: readonly string[],
  guild?: unknown,
): Promise<void> {
  const payload = framed('Nyla', [`**${title}**`, ...lines], ACCENT_AUDIT);
  // THE WEBHOOK FIRST (2026-12-29, the owner's rule): the change-log and the moderation log are the
  // webhook's job; the audit channel is the fallback when no webhook is set. The review card is the
  // one thing that belongs to the review channel.
  if (settings.logWebhookUrl !== null) {
    await postWebhook(settings.logWebhookUrl, payload);
    return;
  }
  const channel =
    guild === undefined ? undefined : channelOf(guild as GuildLike, settings.auditChannelId);
  if (channel !== undefined) await sendDirect(channel, payload);
}

/** What a violation card says — the original bot's fields, in the framework's own components. */
export interface ViolationReport {
  readonly title: string;
  readonly userId: string;
  readonly channelId?: string;
  readonly heat: number;
  readonly violations: number;
  /** The matched word, already masked. */
  readonly words: string;
  /** Omitted when there was no message to keep or delete — a voice action, a name change. */
  readonly deleted?: boolean;
  readonly muted: boolean;
  readonly content: string;
  /** One extra fact: `nickname`, `voice`, and so on. */
  readonly note?: string;
}

/**
 * Post a violation card to the guild's log surface: the configured channel if it still exists, else the
 * configured webhook.
 *
 * The card is Components V2, not a classic embed. ADR-001 bans the embed for module code outright, and a
 * webhook accepts the same components the renderer uses — `IS_COMPONENTS_V2` plus a container, sent with
 * `with_components=true`. The information is the original bot's: who, where, heat, the detected word, what
 * was done, and the message as it stood.
 */
export async function logViolation(
  guild: GuildLike | undefined,
  settings: NylaSettings,
  report: ViolationReport,
): Promise<void> {
  const actions = [
    ...(report.deleted === undefined ? [] : [report.deleted ? 'message deleted' : 'message kept']),
    ...(report.muted ? ['quarantined'] : []),
    ...(report.note === undefined ? [] : [report.note]),
  ];
  const lines: string[] = [
    `**${report.title}**`,
    `**User** · <@${report.userId}>${report.channelId === undefined ? '' : `  ·  **Channel** · <#${report.channelId}>`}`,
    `**Heat** · ${report.heat}  ·  violations ${report.violations}`,
    `**Detected** · ${report.words}`,
    `**Actions** · ${actions.join('  ·  ')}`,
  ];
  if (report.content.trim() !== '') {
    lines.push(`**Content (partial)**\n\`\`\`\n${clip(report.content, 300)}\n\`\`\``);
  }
  lines.push(
    `-# user ${report.userId}  ·  ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC`,
  );

  const payload = framed('Nyla', lines, ACCENT_VIOLATION);
  // THE WEBHOOK FIRST (2026-12-29, the owner's rule): the moderation log is the webhook's job; the
  // log channel, then the audit channel, are the fallback when no webhook is set.
  if (settings.logWebhookUrl !== null) {
    await postWebhook(settings.logWebhookUrl, payload);
    return;
  }
  const channel =
    channelOf(guild, settings.logChannelId) ?? channelOf(guild, settings.auditChannelId);
  if (channel !== undefined) await sendDirect(channel, payload);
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
  // A TRIGGERED RESPONSE IN DM IS ALLOWED — on every profile, every tier, every module.
  //
  // UR-20261227-329 (the owner's correction of 2026-12-27): what is gated is `dm.in`, accepting commands
  // in a DM, and it is gated on the main profile. `dm.out` — answering an action the module handled with
  // a direct message — is never gated. NYLA's warning is a triggered, action-based response: the member
  // broke a rule, and NYLA answers it. So the DM is the first surface, and the channel notice is the
  // fallback when the member's DMs are closed.
  //
  // The payload is the standard grammar, not the notice grammar: the identity band, the accent, the rule.
  // The DM grammar's footer carries the build id and the assigned module id, which only the core knows —
  // a module cannot render them (UR-20261227-329 §8.4).
  const payload = framed('Nyla', lines, ACCENT_VIOLATION);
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
    await logViolation(guild, settings, {
      title: 'Violation detected · display name',
      userId: author.id,
      ...(message.channel?.id === undefined ? {} : { channelId: message.channel.id }),
      heat,
      violations,
      words: `${mask(name)}  (${nickTier})`,
      deleted,
      muted,
      content: name,
    });
  }

  const content = message.content ?? '';
  if (content.trim() === '') return { hits: allHits, deleted, muted, heat, violations };

  const nonSpoilerHits = scanText(stripSpoilers(content), lists);
  const spoilerHits = hasSpoilers(content)
    ? extractSpoilers(content).flatMap((spoiler) => scanText(spoiler, lists))
    : [];
  let hits = [...nonSpoilerHits, ...spoilerHits];
  let translatedFrom: string | undefined;

  if (hits.length === 0) {
    // THE WORD LISTS ARE ENGLISH, SO ANOTHER LANGUAGE IS INVISIBLE TO THEM.
    //
    // The English scan runs first because it is free; only a message it did NOT catch is sent to gemma4
    // for a literal English rendering, and then the same lists run over the translation. A Turkish or
    // Russian insult therefore lands on the same tier rules as an English one. No key, no call: the
    // translation returns undefined and the message passes as it always did.
    const translation = await translateToEnglish(content);
    if (
      translation !== undefined &&
      translation.english.trim().toLowerCase() !== content.trim().toLowerCase()
    ) {
      const translatedHits = scanText(translation.english, lists);
      if (translatedHits.length > 0) {
        hits = translatedHits;
        translatedFrom = translation.language;
      }
    }
  }

  if (hits.length === 0) return { hits: allHits, deleted, muted, heat, violations };

  allHits.push(...hits);

  const shouldDelete = (translatedFrom === undefined ? nonSpoilerHits : hits).some(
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
    await logViolation(guild, settings, {
      title: 'Violation detected',
      userId: author.id,
      ...(message.channel?.id === undefined ? {} : { channelId: message.channel.id }),
      heat,
      violations,
      words: `${mask(hit.word)}  (${hit.tier})`,
      deleted,
      muted,
      content,
      ...(translatedFrom === undefined
        ? {}
        : { note: `translated from ${translatedFrom}` }),
    });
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
  // A nickname change carries no channel, so the DM is the only surface — and a triggered response in DM
  // is allowed on every profile (UR-20261227-329).
  await warn(member, member.user, undefined, env.settings, [
    `**NYLA — your display name was flagged.**`,
    `The name "${name}" contains a word this server filters (${tier}).`,
    `Heat: ${recorded.standing.heat} · Violations: ${recorded.standing.violations}`,
  ]);
  await logViolation(guild, env.settings, {
    title: 'Violation detected · display name',
    userId: member.id,
    heat: recorded.standing.heat,
    violations: recorded.standing.violations,
    words: `${mask(name)}  (${tier})`,
    deleted: false,
    muted: recorded.standing.muted,
    content: name,
  });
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
    await warn(member, member.user, after?.channel ?? undefined, env.settings, [
      `**NYLA — you were removed from voice.**`,
      `Your display name "${name}" contains a word this server filters.`,
      `Heat: ${recorded.standing.heat} · Violations: ${recorded.standing.violations}`,
    ]);
    await logViolation(guild, env.settings, {
      title: 'Voice action',
      userId: member.id,
      heat: recorded.standing.heat,
      violations: recorded.standing.violations,
      words: `${mask(name)}  (display name)`,
      muted: recorded.standing.muted,
      content: name,
      note: 'disconnected',
    });
  } else {
    await logViolation(guild, env.settings, {
      title: 'Voice action',
      userId: member.id,
      heat: settled.standing.heat,
      violations: settled.standing.violations,
      words: '(quarantined)',
      muted: settled.standing.muted,
      content: '',
      note: 'disconnected',
    });
  }
  return gone;
}
