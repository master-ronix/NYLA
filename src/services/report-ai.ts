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

/** How many messages after the reported one are read — the replies that followed it (2026-12-29). */
const AFTER_CONTEXT = 8;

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
 * The transcript the context model reads (3.9.0).
 *
 * THE CONVERSATION, NOT A SAMPLE (2026-12-29). The first version picked ten messages of the reported
 * member and ten of the member they replied to, and left the rest of the room out — a summary of a
 * conversation nobody else was in. This is a WINDOW: the channel's last `contextMessages` messages
 * before the reported message, the reported message itself, the next few messages after it (the
 * replies), the message it replied to, the reporter's own reason, and each line's attachments.
 *
 * `readReportAi` appends the media text (an image's text, a voice transcript) to the same transcript,
 * so the context summary reads the whole picture, not only the typing.
 */
export async function surroundingTranscript(
  message: ReportAiMessage,
  contextMessages: number = CONTEXT_MESSAGES,
  reason?: string,
): Promise<string> {
  const channel = message.channel;
  const fetchMessages = channel?.messages?.fetch;
  const messageId = message.id ?? '';
  if (typeof fetchMessages !== 'function' || messageId === '') return '';
  const depth = Math.min(25, Math.max(1, Math.round(contextMessages)));

  let before: unknown;
  try {
    before = await fetchMessages.call(channel?.messages, {
      limit: Math.min(100, Math.max(depth * 3, 20)),
      before: messageId,
    });
  } catch {
    return '';
  }
  let after: unknown = [];
  try {
    after = await fetchMessages.call(channel?.messages, { limit: AFTER_CONTEXT, after: messageId });
  } catch {
    after = [];
  }

  const byId = (a: ReportAiMessage, b: ReportAiMessage): number =>
    (a.id ?? '') < (b.id ?? '') ? -1 : 1;
  const history = items<ReportAiMessage>(before)
    .filter((m) => typeof m.id === 'string' && m.id !== '' && m.id < messageId)
    .sort(byId)
    .slice(-depth);
  const later = items<ReportAiMessage>(after)
    .filter((m) => typeof m.id === 'string' && m.id !== '' && m.id > messageId)
    .sort(byId)
    .slice(0, AFTER_CONTEXT);

  const authorId = message.author?.id ?? '';
  const repliedAuthorId = message.referencedMessage?.author?.id;
  const who = (entry: ReportAiMessage): string =>
    authorId !== '' && entry.author?.id === authorId
      ? 'REPORTED MEMBER'
      : repliedAuthorId !== undefined && entry.author?.id === repliedAuthorId
        ? 'REPLIED-TO MEMBER'
        : 'OTHER MEMBER';
  const line = (entry: ReportAiMessage): string => {
    const text = clip(entry.content ?? '', 240);
    const media = mediaNote(entry);
    if (text === '' && media === '') return '';
    return `${text}${media === '' ? '' : ` ${media}`}`;
  };

  const lines: string[] = [];
  for (const entry of history) {
    const body = line(entry);
    if (body !== '') lines.push(`${who(entry)}: ${body}`);
  }
  const contextLines = lines.length;

  const quoted = clip(message.referencedMessage?.content ?? '', 240);
  if (quoted !== '') lines.push(`REPLIED-TO MESSAGE: ${quoted}`);
  const reported = line(message);
  if (reported !== '') lines.push(`REPORTED MESSAGE: ${reported}`);
  for (const entry of later) {
    const body = line(entry);
    if (body !== '') lines.push(`${who(entry)} (after): ${body}`);
  }
  const trimmedReason = reason?.trim() ?? '';
  if (trimmedReason !== '') lines.push(`REPORTER'S REASON: ${clip(trimmedReason, 400)}`);

  // No surrounding messages and no reason: the model is asked for CONTEXT, and the card already carries
  // the reported message itself — a transcript of one line would buy a summary of nothing.
  if (contextLines === 0 && later.length === 0 && trimmedReason === '') return '';
  return lines.join('\n');
}

/** A message's attachments as a short note the model can read: `[media: image, audio]`. */
function mediaNote(message: ReportAiMessage): string {
  const list = items<ReportAiAttachment>(message.attachments);
  if (list.length === 0) return '';
  const kinds = list.slice(0, 4).map((attachment) => {
    const type = ((attachment.contentType ?? '').split('/')[0] ?? '').trim();
    return type === '' ? 'file' : type;
  });
  return `[media: ${kinds.join(', ')}]`;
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
  /** The reporter's own reason — it goes into the transcript, so the summary reads why (2026-12-29). */
  readonly reason?: string;
}

export async function readReportAi(
  message: ReportAiMessage,
  lists?: WordLists,
  options: ReportAiOptions = {},
): Promise<ReportAi> {
  if (options.enabled === false) return {};
  const image = firstMedia(message, 'image');
  const audio = firstMedia(message, 'audio');

  // THE MEDIA TEXT RUNS FIRST (2026-12-29): the context summary reads the image text and the voice
  // transcript too, so the summary describes the whole message — not only the typing around it.
  const [vision, voice] = await Promise.all([
    image?.url === undefined ? Promise.resolve(undefined) : readImage(image.url),
    audio?.url === undefined ? Promise.resolve(undefined) : transcribeAudio(audio.url),
  ]);

  let transcript = await surroundingTranscript(
    message,
    options.contextMessages ?? CONTEXT_MESSAGES,
    options.reason,
  );
  if (transcript !== '') {
    if (vision !== undefined) transcript += `\nREPORTED IMAGE TEXT: ${clip(vision, 400)}`;
    if (voice !== undefined) transcript += `\nREPORTED VOICE TRANSCRIPT: ${clip(voice, 400)}`;
  }
  const context = transcript === '' ? undefined : await summariseReport(transcript);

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
