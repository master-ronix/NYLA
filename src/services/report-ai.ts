/**
 * The AI reading a report card carries — the context around the message, an image's text, a voice note.
 *
 * Three models, three questions, all optional:
 *
 * - **sarvam-105b** reads the conversation around the reported message: the reported member's previous
 *   ten messages, and the previous ten of the member they replied to. It answers with a short summary
 *   and its own confidence.
 * - **sarvam-vision-v1** reads the text out of an image attachment.
 * - **saaras:v4** transcribes a voice note to English, and the word lists are run over the transcript.
 *
 * Nothing here can fail the report: every call returns `undefined` on error, timeout or no key, and the
 * card carries what it has.
 */
import { assessMedia, readImage, summariseReport, transcribeAudio, type AiSummary } from '../lib/sarvam.js';
import { scanText, type WordLists } from './violation-scan.js';

/** How many of each member's earlier messages go to the model. */
const CONTEXT_MESSAGES = 10;

/** How many other members' messages go to the model, so the channel's own flow is visible. */
const OTHER_CONTEXT = 8;

/** The fields of a reported message this file reads. */
export interface ReportAiMessage {
  readonly id?: string;
  readonly content?: string;
  readonly author?: { readonly id?: string; readonly username?: string };
  readonly channel?: {
    readonly messages?: {
      fetch?(options: { limit: number; before?: string }): Promise<unknown>;
    };
  };
  readonly referencedMessage?: ReportAiMessage | null;
  readonly attachments?: unknown;
}

export interface ReportAiAttachment {
  readonly url?: string;
  readonly name?: string;
  readonly contentType?: string | null;
}

/** What the AI contributed to the card. Every field is absent when its model could not answer. */
export interface ReportAi {
  readonly context?: AiSummary;
  readonly vision?: string;
  readonly voice?: string;
  /** What the media MEANS, not just the text taken from it (2026-12-29). */
  readonly imageMeaning?: AiSummary;
  readonly voiceMeaning?: AiSummary;
  /** The filtered words the transcript contains, masked — what a voice note was flagged for. */
  readonly voiceWords?: string;
  /** The filtered words an image's text contains, masked (2026-12-29). */
  readonly imageWords?: string;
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

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** The mask NYLA puts on a matched word in a card. */
function maskWord(word: string): string {
  if (word.length <= 2) return '*'.repeat(word.length);
  return `${word[0]}${'*'.repeat(word.length - 2)}${word[word.length - 1]}`;
}

/**
 * The transcript the context model reads: the reported member's previous ten messages, and the previous
 * ten of the member the reported message replied to.
 *
 * Nothing is fetched when the channel cannot be read, and the reported message itself is the last line.
 */
export async function surroundingTranscript(
  message: ReportAiMessage,
  contextMessages: number = CONTEXT_MESSAGES,
): Promise<string> {
  const channel = message.channel;
  const fetchMessages = channel?.messages?.fetch;
  const messageId = message.id ?? '';
  if (typeof fetchMessages !== 'function' || messageId === '') return '';
  const depth = Math.min(25, Math.max(1, Math.round(contextMessages)));
  let fetched: unknown;
  try {
    // Fetch enough to carry the two members' depth AND the rest of the room.
    fetched = await fetchMessages.call(channel?.messages, {
      limit: Math.min(100, Math.max(40, depth * 4)),
      before: messageId,
    });
  } catch {
    return '';
  }

  const history = items<ReportAiMessage>(fetched)
    .filter((m) => typeof m.id === 'string' && m.id !== '' && m.id < messageId)
    .sort((a, b) => ((a.id ?? '') < (b.id ?? '') ? -1 : 1));

  const authorId = message.author?.id ?? '';
  const repliedAuthorId = message.referencedMessage?.author?.id;
  const own = authorId === '' ? [] : history.filter((m) => m.author?.id === authorId).slice(-depth);
  const replied =
    repliedAuthorId === undefined || repliedAuthorId === authorId
      ? []
      : history.filter((m) => m.author?.id === repliedAuthorId).slice(-depth);
  // THE REST OF THE ROOM (2026-12-29): a conversation is not two people. The other members' lines are
  // what make a reply read as banter or as an attack, and they were missing from the transcript.
  const others = history
    .filter((m) => m.author?.id !== authorId && m.author?.id !== repliedAuthorId)
    .slice(-OTHER_CONTEXT);

  const lines: string[] = [];
  const seen = new Set<string>();
  for (const entry of [...replied, ...own, ...others].sort((a, b) =>
    (a.id ?? '') < (b.id ?? '') ? -1 : 1,
  )) {
    if (entry.id !== undefined) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
    }
    const who =
      entry.author?.id === authorId
        ? 'REPORTED MEMBER'
        : entry.author?.id === repliedAuthorId
          ? 'REPLIED-TO MEMBER'
          : 'OTHER MEMBER';
    const text = clip(entry.content ?? '', 240);
    if (text !== '') lines.push(`${who}: ${text}`);
  }
  // The message the report replied to is context in its own right, even when its author is not in the
  // fetched window (2026-12-29).
  const quoted = clip(message.referencedMessage?.content ?? '', 240);
  if (quoted !== '') lines.push(`REPLIED-TO MESSAGE: ${quoted}`);
  // No surrounding messages, no transcript: the model is asked for CONTEXT, and the card already carries
  // the reported message itself — a transcript of one line would buy a summary of nothing.
  if (lines.length === 0) return '';
  const reported = clip(message.content ?? '', 300);
  if (reported !== '') lines.push(`REPORTED MESSAGE: ${reported}`);
  return lines.join('\n');
}

/** The first attachment of a media kind, by its content type. */
function firstMedia(
  message: ReportAiMessage,
  kind: 'image' | 'audio',
): ReportAiAttachment | undefined {
  for (const attachment of items<ReportAiAttachment>(message.attachments)) {
    const type = (attachment.contentType ?? '').toLowerCase();
    if (type.startsWith(`${kind}/`) && typeof attachment.url === 'string' && attachment.url !== '') {
      return attachment;
    }
  }
  return undefined;
}

/**
 * Ask the three models about a reported message.
 *
 * The context transcript is read first, then the two media readings run together — one slow model must
 * not hold the other up. A word list, when given, is run over a voice transcript so the card can say
 * which filtered words were spoken.
 */
/** What the guild's AI review settings say about this reading (2026-12-29). */
export interface ReportAiOptions {
  /** `false` = no AI at all: no transcript is read and no model is called. */
  readonly enabled?: boolean;
  /** How many messages per member the transcript carries (1-25). */
  readonly contextMessages?: number;
  /** Whether the meaning of media is scanned, not just its text extracted. */
  readonly mediaScan?: boolean;
}

export async function readReportAi(
  message: ReportAiMessage,
  lists?: WordLists,
  options: ReportAiOptions = {},
): Promise<ReportAi> {
  if (options.enabled === false) return {};
  const transcript = await surroundingTranscript(message, options.contextMessages ?? CONTEXT_MESSAGES);
  const image = firstMedia(message, 'image');
  const audio = firstMedia(message, 'audio');

  const [context, vision, voice] = await Promise.all([
    transcript === '' ? Promise.resolve(undefined) : summariseReport(transcript),
    image?.url === undefined ? Promise.resolve(undefined) : readImage(image.url),
    audio?.url === undefined ? Promise.resolve(undefined) : transcribeAudio(audio.url),
  ]);

  let voiceWords: string | undefined;
  if (voice !== undefined && lists !== undefined) {
    const hits = scanText(voice, lists);
    if (hits.length > 0) {
      voiceWords = hits.map((hit) => `${maskWord(hit.word)} (${hit.tier})`).join('  ·  ');
    }
  }
  // THE WORD LISTS RUN OVER AN IMAGE'S TEXT TOO (2026-12-29): the same rule as a voice note.
  let imageWords: string | undefined;
  if (vision !== undefined && lists !== undefined) {
    const hits = scanText(vision, lists);
    if (hits.length > 0) {
      imageWords = hits.map((hit) => `${maskWord(hit.word)} (${hit.tier})`).join('  ·  ');
    }
  }

  // THE MEANING OF THE MEDIA (2026-12-29) — the summary model reads what the extracted text MEANS in a
  // moderation sense, not just what it says. Off when the guild turned the media scan off.
  const mediaScan = options.mediaScan !== false;
  const [imageMeaning, voiceMeaning] = await Promise.all([
    mediaScan && vision !== undefined ? assessMedia('image', vision) : Promise.resolve(undefined),
    mediaScan && voice !== undefined ? assessMedia('voice', voice) : Promise.resolve(undefined),
  ]);

  return {
    ...(context === undefined ? {} : { context }),
    ...(vision === undefined ? {} : { vision }),
    ...(voice === undefined ? {} : { voice }),
    ...(voiceWords === undefined ? {} : { voiceWords }),
    ...(imageWords === undefined ? {} : { imageWords }),
    ...(imageMeaning === undefined ? {} : { imageMeaning }),
    ...(voiceMeaning === undefined ? {} : { voiceMeaning }),
  };
}
