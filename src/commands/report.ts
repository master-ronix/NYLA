/**
 * `/Report` — the message context-menu command.
 *
 * It is Discord's MESSAGE application command (type 3): a member right-clicks (or long-presses) a message,
 * opens Apps and picks **Report**. The interaction carries the message itself (`targetMessage`), so the
 * command can read its content, its author, its attachments and its embeds without fetching anything.
 *
 * NYLA forwards that message to the guild's **review channel** as a card carrying the Punish / Warn /
 * Ignore controls. The reporter gets a private answer and never sees the review channel.
 *
 * The declaration carries `type: 'message'`, a field the pinned SDK (0.1.0) predates — the host reads it
 * and builds a `{ name, type: 3 }` payload from it (no description, no options; Discord refuses both on a
 * context-menu command). The cast is the same one the manifest's `source` field needed.
 */
import {
  actionRow,
  button,
  defineCommand,
  type CommandContext,
  type CommandDeclaration,
  type CommandPageData,
  type ComponentsV2Message,
} from '@quixotic_mnemonics/swastik';
import { channelOf, deleteMessageOutcome, framed, memberOf, notice, sendDirect } from '../lib/discord.js';
import { heatStore, settingsFor } from '../lib/runtime.js';
import { readReportAi, type ReportAi } from '../services/report-ai.js';
import { auditCard } from '../services/moderation.js';
import { guildIdOf, userIdOf, type CommandInteractionLike } from './interaction.js';

/** Discord's red — an incident, as on a violation card. */
const ACCENT_REPORT = 0xed4245;

/** The discord.js Message a MESSAGE context-menu command was invoked on, read structurally. */
export interface ReportedMessage {
  readonly id?: string;
  readonly content?: string;
  readonly url?: string;
  readonly channelId?: string;
  readonly author?: { readonly id?: string; readonly username?: string; readonly bot?: boolean };
  readonly attachments?: unknown;
  readonly embeds?: readonly ReportedEmbed[];
  /** The message's own channel — where the previous messages for the context model are read from. */
  readonly channel?: {
    readonly messages?: { fetch?(options: { limit: number; before?: string }): Promise<unknown> };
  };
  /** The message this one replied to, when it is a reply. */
  readonly referencedMessage?: ReportedMessage | null;
}

export interface ReportedEmbed {
  readonly url?: string;
  readonly title?: string;
  readonly image?: { readonly url?: string };
  readonly video?: { readonly url?: string };
  readonly thumbnail?: { readonly url?: string };
}

export interface ReportedAttachment {
  readonly url?: string;
  readonly name?: string;
  readonly contentType?: string | null;
}

/** A discord.js Collection is a Map with `values()`; an array is an array. Read either. */
function items<T>(collection: unknown): T[] {
  if (collection === null || collection === undefined) return [];
  if (Array.isArray(collection)) return collection as T[];
  const values = (collection as { values?: () => Iterable<T> }).values;
  if (typeof values === 'function') {
    try {
      return [...values.call(collection)];
    } catch {
      return [];
    }
  }
  return [];
}

/** One line of a card: never lets a fence inside the content break the code block around it. */
function clip(text: string, max: number): string {
  const flat = text.replace(/```/g, "'''").replace(/\r?\n/g, ' ');
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * Every piece of media a reported message carries — its attachments (images, gifs, video, files) and the
 * media an embed points at. Each one is a link a moderator can open; the URLs are Discord's own.
 */
export function mediaOf(message: ReportedMessage): string[] {
  const out: string[] = [];
  for (const attachment of items<ReportedAttachment>(message.attachments)) {
    const url = attachment.url;
    if (typeof url !== 'string' || url === '') continue;
    const kind = (attachment.contentType ?? '').split('/')[0];
    const name = (attachment.name ?? 'file').replace(/[[\]]/g, '');
    out.push(`[${name}](${url})${kind === '' ? '' : ` · ${kind}`}`);
  }
  for (const embed of message.embeds ?? []) {
    for (const url of [embed.image?.url, embed.video?.url, embed.thumbnail?.url]) {
      if (typeof url === 'string' && url !== '') out.push(`[embed media](${url})`);
    }
  }
  return out;
}

/** The three controls a review card carries, in the order a moderator reads them. */
export const REVIEW_ACTIONS = [
  { key: 'p', label: 'Punish', style: 4, emoji: 'nyla_punish' },
  { key: 'w', label: 'Warn', style: 2, emoji: 'nyla_warn' },
  { key: 'i', label: 'Ignore', style: 2, emoji: 'nyla_ignore' },
] as const;

/** The confidence band, as one of the four generated dots (2026-12-29) — no raw Unicode, no score. */
export function confidenceEmoji(confidence: number): string {
  if (confidence >= 0.75) return ':nyla_conf_red:';
  if (confidence >= 0.5) return ':nyla_conf_orange:';
  if (confidence >= 0.25) return ':nyla_conf_yellow:';
  return ':nyla_conf_green:';
}

/** One line under a summary: the dot and the band in words — the numeric score is not shown. */
function confidenceLine(confidence: number): string {
  const word =
    confidence >= 0.75
      ? 'likely a violation'
      : confidence >= 0.5
        ? 'possibly a violation'
        : confidence >= 0.25
          ? 'unclear'
          : 'unlikely a violation';
  return `-# ${confidenceEmoji(confidence)} ${word}`;
}

/**
 * A review control's customId: `nyla:review:<reporter>:<action>:<author>:<message>:<channel>`.
 *
 * `params[0]` is the REPORTER, the module's convention for the first segment — not the member who will
 * press the control, because the card sits in a review channel for any administrator. That is why the
 * handler declares `invokerBound: false`: §20.2 runs the invoker re-check only for a control whose id
 * encodes a binding, and §20.3 makes the handler's own `permissions.rbac` the gate.
 */
export function reviewCustomId(
  reporterId: string,
  action: string,
  authorId: string,
  messageId: string,
  channelId: string,
): string {
  return `nyla:review:${reporterId}:${action}:${authorId}:${messageId}:${channelId}`;
}

/**
 * The card the review channel receives.
 *
 * It is the standard grammar — the identity band, NYLA's accent, the rule — because a review channel is a
 * public surface of this module, not a private notice. The controls sit inside the same container, under
 * the content.
 */
export function reportCard(
  message: ReportedMessage,
  reporterId: string,
  ai: ReportAi = {},
  reason?: string,
  reportId?: string,
): ComponentsV2Message {
  const authorId = message.author?.id ?? '';
  const channelId = message.channelId ?? '';
  const messageId = message.id ?? '';

  const lines: string[] = [
    // THE REPORT ID (2026-12-29): the serial a moderator, the reporter and the record all quote.
    ...(reportId === undefined ? [] : [`**Report** · \`${reportId}\``]),
    `**Reported message** · <@${authorId}>${channelId === '' ? '' : `  ·  <#${channelId}>`}`,
    `**Reported by** · <@${reporterId}>`,
    ...(reason === undefined || reason.trim() === ''
      ? []
      : [`**Reason** · ${clip(reason.trim(), 400)}`]),
  ];

  const content = (message.content ?? '').trim();
  if (content !== '') {
    lines.push(`**Content**\n\`\`\`\n${clip(content, 300)}\n\`\`\``);
  }

  const media = mediaOf(message);
  if (media.length > 0) {
    lines.push(`**Media** · ${media.length}\n${media.slice(0, 10).map((m) => `• ${m}`).join('\n')}`);
  }

  if (ai.context !== undefined) {
    lines.push(`**Context** · ${ai.context.summary}\n${confidenceLine(ai.context.confidence)}`);
  }
  if (ai.vision !== undefined) lines.push(`**Image text** · ${clip(ai.vision, 400)}`);
  if (ai.imageWords !== undefined) lines.push(`**Words in the image** · ${ai.imageWords}`);
  if (ai.imageMeaning !== undefined) {
    lines.push(
      `**Image meaning** · ${ai.imageMeaning.summary}\n${confidenceLine(ai.imageMeaning.confidence)}`,
    );
  }
  if (ai.voice !== undefined) lines.push(`**Voice note** · ${clip(ai.voice, 400)}`);
  if (ai.voiceMeaning !== undefined) {
    lines.push(
      `**Voice meaning** · ${ai.voiceMeaning.summary}\n${confidenceLine(ai.voiceMeaning.confidence)}`,
    );
  }
  if (ai.voiceWords !== undefined) lines.push(`**Words in the voice note** · ${ai.voiceWords}`);

  if (message.url !== undefined) lines.push(`-# [jump to the message](${message.url})`);

  // ICON-ONLY (2026-12-29): the three controls carry NYLA's own generated glyphs, no text label.
  const controls = actionRow(
    REVIEW_ACTIONS.map((action) =>
      button(
        reviewCustomId(reporterId, action.key, authorId, messageId, channelId),
        '',
        action.style,
        false,
        { name: action.emoji },
      ),
    ),
  );

  return framed('Nyla', lines, ACCENT_REPORT, { actions: [controls] });
}

/** The interaction a MESSAGE context-menu command receives: the message it was invoked on, and the guild. */
export interface ReportInteraction extends CommandInteractionLike {
  readonly targetMessage?: ReportedMessage;
  readonly guild?: unknown;
}

const say = (lines: readonly string[]): CommandPageData => ({
  page: 'report',
  data: {},
  message: notice(lines, undefined, { ephemeral: true }),
});

/** The control that asks for a reason: `nyla:rreason:<reporter>:<author>:<message>:<channel>`. */
export function reasonCustomId(
  reporterId: string,
  authorId: string,
  messageId: string,
  channelId: string,
): string {
  return `nyla:rreason:${reporterId}:${authorId}:${messageId}:${channelId}`;
}

/** The modal that carries the reason: `nyla:rsave:<reporter>:<author>:<message>:<channel>`. */
export function reasonSaveCustomId(
  reporterId: string,
  authorId: string,
  messageId: string,
  channelId: string,
): string {
  return `nyla:rsave:${reporterId}:${authorId}:${messageId}:${channelId}`;
}

/** The shortest reason NYLA accepts — a blank or a one-word answer is refused. */
export const REASON_MIN_LENGTH = 10;

export interface FileReportInput {
  readonly guild: unknown;
  readonly guildId: string;
  readonly reporterId: string;
  readonly authorId: string;
  readonly messageId: string;
  readonly channelId: string;
  readonly reason: string;
}

export interface FileReportResult {
  readonly ok: boolean;
  readonly message: string;
}

/**
 * File one report: the card, the AI reading (with the reporter's reason), the mass-report tally.
 *
 * Shared by the modal submit — the command itself only asks for the reason (2026-12-29).
 */
export async function fileReport(input: FileReportInput): Promise<FileReportResult> {
  const { guild, guildId, reporterId, authorId, messageId, channelId, reason } = input;
  const settings = await settingsFor(guildId);
  const reviewChannelId = settings.reviewChannelId;
  if (reviewChannelId === null) {
    return {
      ok: false,
      message:
        '**No review channel is set.**\n-# An administrator sets one in `/wordguard` → Review channel.',
    };
  }
  const reviewChannel = channelOf(guild as never, reviewChannelId);
  if (reviewChannel === undefined) {
    return {
      ok: false,
      message: `**The review channel is gone.**\n-# <#${reviewChannelId}> no longer exists — an administrator sets another in \`/wordguard\`.`,
    };
  }

  // THE MESSAGE, FROM THE CHANNEL HISTORY (2026-12-29).
  //
  // A modal submit carries ids only. The channel shim's fetch answers a LIST of messages (a
  // `{ limit, before }` read), not one by id — calling it with the id returned an array, so the card
  // had no content, no attachments and no channel, and the whole AI reading was skipped. The message
  // is found by id in the history, and the channel is attached so the transcript can read around it.
  const sourceChannel = channelOf(guild as never, channelId);
  let found: ReportedMessage | undefined;
  try {
    const fetchMessages = (
      sourceChannel as
        | { messages?: { fetch?(options: unknown): Promise<unknown> } }
        | undefined
    )?.messages?.fetch;
    const fetched =
      typeof fetchMessages === 'function'
        ? await fetchMessages.call((sourceChannel as { messages?: unknown }).messages, {
            limit: 100,
          })
        : undefined;
    const list = items<ReportedMessage>(fetched);
    found = list.find((entry) => entry.id === messageId);
  } catch {
    found = undefined;
  }
  const message: ReportedMessage = {
    id: messageId,
    channelId,
    author: found?.author ?? { id: authorId },
    ...(found?.content === undefined ? {} : { content: found.content }),
    ...(found?.url === undefined ? {} : { url: found.url }),
    ...(found?.attachments === undefined ? {} : { attachments: found.attachments }),
    ...(found?.embeds === undefined ? {} : { embeds: found.embeds }),
    ...(found?.referencedMessage === undefined
      ? {}
      : { referencedMessage: found.referencedMessage }),
    ...(sourceChannel === undefined
      ? {}
      : { channel: sourceChannel as unknown as NonNullable<ReportedMessage['channel']> }),
  };

  const store = heatStore();
  const lists = store === undefined ? undefined : await store.words(guildId).catch(() => undefined);

  // THE REPORT ID (2026-12-29): a per-guild serial, never reused — the number the card, the reporter's
  // DM and the reply all carry.
  const serial =
    store?.nextReportSerial === undefined ? 0 : await store.nextReportSerial(guildId).catch(() => 0);
  const reportId = serial > 0 ? `NYLA-${String(serial).padStart(4, '0')}` : undefined;

  // MASS REPORT PROTECTION (2026-12-29): enough DISTINCT members reporting one message delete it,
  // without waiting for a moderator. A reporter counts once per message; `massReportThreshold` 0 = off.
  const threshold = settings.massReportThreshold;
  let massOutcome: 'deleted' | 'gone' | 'failed' | undefined;
  if (threshold > 0 && store?.recordReport !== undefined) {
    const tally = await store.recordReport(guildId, messageId, reporterId).catch(() => undefined);
    if (tally !== undefined && tally.count >= threshold) {
      massOutcome = await deleteMessageOutcome(guild as never, channelId, messageId);
      await auditCard(
        settings,
        'NYLA · mass report',
        [
          `**Message** · <@${authorId}>  ·  <#${channelId}>`,
          `**Reporters** · ${tally.count}`,
          `**Actions** · ${
            massOutcome === 'deleted'
              ? 'message deleted'
              : massOutcome === 'gone'
                ? 'message already gone'
                : 'message not deleted'
          }`,
        ],
        guild,
      );
    }
  }

  const ai = await readReportAi(message, lists, {
    enabled: settings.aiReviewEnabled,
    contextMessages: settings.aiContextMessages,
    mediaScan: settings.aiMediaScan,
    reason,
  });
  const delivered = await sendDirect(
    reviewChannel,
    reportCard(message, reporterId, ai, reason, reportId),
  );
  if (!delivered) {
    return {
      ok: false,
      message: `**NYLA could not post to the review channel.**\n-# Check that NYLA can see and write in <#${reviewChannelId}>.`,
    };
  }
  // THE CONFIRMATION IS THE REPORTER'S DM, NOT THE LOG (2026-12-29): the reporter is told in private
  // what was filed and under which id; the change-log no longer carries a report-filed card.
  const reporter = memberOf(guild as never, reporterId);
  const dmDelivered = await sendDirect(
    reporter?.user ?? reporter,
    framed(
      'Nyla',
      [
        `**Report filed**${reportId === undefined ? '' : `  ·  \`${reportId}\``}`,
        `**Message** · <@${authorId}>  ·  <#${channelId}>`,
        `**Reason** · ${clip(reason, 400)}`,
        `-# A moderator will review it in <#${reviewChannelId}>.`,
      ],
      ACCENT_REPORT,
    ),
  );
  return {
    ok: true,
    message: [
      `**Report sent** · <#${reviewChannelId}>${reportId === undefined ? '' : `  ·  \`${reportId}\``}`,
      ...(massOutcome === 'deleted'
        ? ['-# Enough members reported it — the message was deleted.']
        : []),
      // WHEN THE DM IS CLOSED (2026-12-29): the confirmation is carried by this private reply instead —
      // the reporter is never left with no record of what they filed.
      ...(dmDelivered
        ? ['-# A moderator will review it. A copy is in your DMs.']
        : [
            '-# A moderator will review it.',
            '-# Your DMs are closed, so the confirmation is shown here only:',
            `-# **Report filed**${reportId === undefined ? '' : ` · \`${reportId}\``} · <@${authorId}> · <#${channelId}> · reason: ${clip(reason, 200)}`,
          ]),
    ].join('\n'),
  };
}

const execute = async (
  rawInteraction: unknown,
  context: CommandContext,
): Promise<CommandPageData> => {
  const interaction = rawInteraction as unknown as ReportInteraction;
  const guildId = guildIdOf(interaction) ?? context.identity.guildId ?? null;
  const reporterId = userIdOf(interaction);
  if (guildId === null) return say(['**NYLA works in a guild only.**']);

  const target = interaction.targetMessage;
  if (target === undefined || target === null) {
    return say([
      '**NYLA could not read that message.**',
      '-# Try again, or report it from the channel.',
    ]);
  }
  const authorId = target.author?.id ?? '';
  if (authorId === '') return say(['**NYLA could not read that message’s author.**']);
  if (target.author?.bot === true) return say(['**That message is a bot’s — it cannot be reported.**']);

  const settings = await settingsFor(guildId, context.config);
  const reviewChannelId = settings.reviewChannelId;
  if (reviewChannelId === null) {
    return say([
      '**No review channel is set.**',
      '-# An administrator sets one in `/wordguard` → Review channel.',
    ]);
  }
  const channel = channelOf(interaction.guild as never, reviewChannelId);
  if (channel === undefined) {
    return say([
      '**The review channel is gone.**',
      `-# <#${reviewChannelId}> no longer exists — an administrator sets another in \`/wordguard\`.`,
    ]);
  }

  // A REASON IS REQUIRED (2026-12-29): the report is filed from the modal this control opens. The
  // reason is part of the context the summary is written with, and it keeps a stray click from
  // filling the review channel.
  const messageId = target.id ?? '';
  const channelId = target.channelId ?? '';
  // THE NOTICE GRAMMAR, NOT A PAGE (2026-12-29). This is a private follow-up to a context-menu
  // command: an ephemeral message is a notice — no accent colour, no identity band, no footer. The
  // old card wrapped it in the page frame (band + accent + banner) and read as a public page.
  const prompt = notice(
    [
      `**Report a message** · <@${authorId}>${channelId === '' ? '' : `  ·  <#${channelId}>`}`,
      '**Why does this break the community guidelines?**',
      '-# Press the button and write one or two sentences. A moderator reads the report with the message and the context around it.',
    ],
    undefined,
    {
      ephemeral: true,
      actions: [
        actionRow([
          button(reasonCustomId(reporterId, authorId, messageId, channelId), '', 2, false, {
            name: 'nyla_reason',
          }),
        ]),
      ],
    },
  );
  return { page: 'report', data: {}, message: prompt };
};

export const reportCommand = defineCommand({
  name: 'Report',
  type: 'message',
  pages: ['report'],
  guildOnly: true,
  ephemeral: true,
  permissions: { rbac: 'MEMBER' },
  execute,
} as unknown as CommandDeclaration);
