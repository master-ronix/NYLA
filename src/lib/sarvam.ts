/**
 * Sarvam AI — the four models NYLA calls, and the one place the key comes from.
 *
 * | Model | Endpoint | What NYLA asks it |
 * |---|---|---|
 * | `gemma4` | `POST /v2/chat/completions` | render a message in English, literally, so the word lists apply |
 * | `sarvam-105b` | `POST /v2/chat/completions` | read a reported message's surrounding conversation and summarise it |
 * | `sarvam-vision-v1` | `POST /doc-ai/v1/job/parse` | read the text out of a reported image |
 * | `saaras:v4` | `POST /speech-to-text` | transcribe a reported voice note to English |
 *
 * THE KEY. The deployment sets `MODULE_SECRET_NYLA_SARVAM_API_KEY` and the core hands it over as
 * `core.Secrets` (UR-20261228-341). A host that predates that capability — or a deployment that set no
 * variable — falls back to `HARDCODED_SARVAM_API_KEY` below, which is a STOPGAP: a module repository is
 * public and a credential does not belong in it. With neither, every call returns `undefined` and the AI
 * paths simply do not run.
 *
 * NOTHING HERE THROWS. A moderation path that cannot reach a model still moderates: the call fails, the
 * caller gets `undefined`, and the report card carries what it had.
 */
import { guildAttachmentPort, httpPort, logInfo, secret } from './runtime.js';

/** The Sarvam API root. */
const SARVAM_BASE = 'https://api.sarvam.ai';

/**
 * STOPGAP — the operator's key pasted here while the host has no secrets pathway.
 *
 * The supported route is the deployment variable `MODULE_SECRET_NYLA_SARVAM_API_KEY`, read through
 * `core.Secrets` and preferred over this constant. Leave this empty and set the variable.
 */
export const HARDCODED_SARVAM_API_KEY = '';

/**
 * THE SUMMARY MODEL (2026-12-29). sarvam-105b is the model for SUMMARISATION and nothing else: the report
 * context, the media meaning. Translation is gemma4's job, an image's text is sarvam-vision-v1's, a voice
 * note is saaras:v4's — each task on the model that does it.
 */
export const SUMMARY_MODEL = 'sarvam-105b';

/**
 * WHO NYLA IS (2026-12-29).
 *
 * The reading models write the context line on a moderator's review card, and a server's conversation
 * can be ABOUT NYLA itself — "nyla, kiss, kissing, kissed". A model that does not know what NYLA is
 * cannot read that: it called NYLA "an AI named Nyla" and treated it as a participant in the chat.
 * This block is the module's own account of itself: the platform it runs on, who made it, and every
 * function it has, so a report that mentions NYLA is read correctly.
 */
const NYLA_IDENTITY =
  'NYLA is an auto-moderation module running on the Dumby Suite (developed by master-ronix / Quixotic ' +
  'Mnemonics). NYLA screens this server’s messages against the server’s own word lists and heat rules, ' +
  'and puts a reported message in front of a human moderator on a review card. Its functions: ' +
  'the word lists, one per tier — soft word, bad word, ban word, regex and whitelist — edited with ' +
  '/softword, /badword and /banword; a heat score per member that decays over time, with a threshold ' +
  'that quarantines a member (a quarantine role) and a lower threshold that releases them; /wordguard, ' +
  'the guild’s settings — quarantine role, log webhook, review channel, thresholds, cooldown, the ' +
  'warning toggle, audit channel, review, context depth, media scan and the mass-report threshold; ' +
  'the /Report message command, which forwards a reported message to the review channel with Punish, ' +
  'Warn and Ignore; report strikes, where three strikes quarantine a member for good; mass-report ' +
  'protection, where several distinct reporters delete a message; a violation log and an audit trail; ' +
  'and /pardon, which clears a member’s heat and lifts their quarantine while keeping the strikes. ' +
  'You are NYLA’s reading aid and you write for that moderator. NYLA itself is never a participant in ' +
  'the conversation — a member mentioning NYLA, "the bot" or "Dumby" is talking about this tool, not ' +
  'about a person in the chat. ';

/** How long one call may take before the caller gives up and carries on without it. */
const CALL_TIMEOUT_MS = 8000;

/** A Document AI job is asynchronous: submit, then poll until it reaches a terminal status. */
const VISION_POLL_MS = 1200;
const VISION_POLLS = 8;

/** The runtime provides `fetch` and the Form/Blob globals; the bundle is Node-only, the lib is ES2022. */
declare const fetch: (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: unknown },
) => Promise<{
  ok?: boolean;
  status?: number;
  json?(): Promise<unknown>;
  blob?(): Promise<unknown>;
  text?(): Promise<string>;
  arrayBuffer?(): Promise<ArrayBuffer>;
}>;
declare const FormData: new () => { append(name: string, value: unknown): void };
declare const Blob: new (parts: unknown[], options?: { type?: string }) => unknown;
declare function setTimeout(handler: (...args: unknown[]) => void, ms: number): unknown;
declare function clearTimeout(handle: unknown): void;

/** An AI reading of something, and how sure the model said it was. */
export interface AiSummary {
  readonly summary: string;
  readonly confidence: number;
}

/** The key: the deployment's secret first, the stopgap constant second, nothing third. */
export function sarvamApiKey(): string | undefined {
  const fromHost = secret('SARVAM_API_KEY');
  if (fromHost !== undefined && fromHost !== '') return fromHost;
  return HARDCODED_SARVAM_API_KEY === '' ? undefined : HARDCODED_SARVAM_API_KEY;
}

/** Whether any Sarvam call can run in this deployment. */
export function sarvamConfigured(): boolean {
  return sarvamApiKey() !== undefined;
}

/** Run a promise with a ceiling; a slow model is an absent answer, not a stalled handler. */
/**
 * One outbound HTTP call: through the core's `http` port when the host offers it, else `fetch`.
 *
 * A Whitebox cell's network namespace is closed (UR-20261227-332) — a bare `fetch` from a child-process
 * cell never leaves the process, so every Sarvam call answered `undefined` and the report card carried
 * no AI lines (2026-12-28). The port is the one egress; the deployment must allowlist the host
 * (`WHITEBOX_HTTP_ALLOWLIST`). Returns `{ status, text }`, or `undefined` on any failure.
 */
/** A Discord attachment's bytes as base64, through the core's guild port (2026-12-29). */
async function guildAttachmentBase64(url: string): Promise<string | undefined> {
  const port = guildAttachmentPort();
  if (port === undefined) return undefined;
  try {
    const out = (await port.attachment(url)) as { base64?: unknown } | null;
    return out !== null && typeof out?.base64 === 'string' && out.base64 !== '' ? out.base64 : undefined;
  } catch {
    return undefined;
  }
}

async function requestText(
  url: string,
  init: {
    method: string;
    headers?: Record<string, string>;
    body?: string;
    /** A binary body as base64 (2026-12-29) — a multipart upload cannot ride a text body. */
    bodyBase64?: string;
    /** `base64` returns the response bytes as base64 instead of text (2026-12-29). */
    responseEncoding?: 'base64';
    /** This call's own ceiling (2026-12-29) — the port's default is 10 s and a summary needs 20. */
    timeoutMs?: number;
  },
): Promise<{ status: number; text: string } | undefined> {
  const port = httpPort();
  if (port !== undefined) {
    try {
      const result = (await port.request({
        url,
        method: init.method,
        ...(init.headers === undefined ? {} : { headers: init.headers }),
        ...(init.body === undefined ? {} : { body: init.body }),
        ...(init.bodyBase64 === undefined ? {} : { bodyBase64: init.bodyBase64 }),
        ...(init.responseEncoding === undefined ? {} : { responseEncoding: init.responseEncoding }),
        ...(init.timeoutMs === undefined ? {} : { timeoutMs: init.timeoutMs }),
      })) as { status?: unknown; body?: unknown } | undefined;
      const status = typeof result?.status === 'number' ? result.status : 0;
      const text = typeof result?.body === 'string' ? result.body : '';
      return { status, text };
    } catch {
      return undefined;
    }
  }
  try {
    const response = await fetch(url, {
      method: init.method,
      ...(init.headers === undefined ? {} : { headers: init.headers }),
      ...(init.body === undefined ? {} : { body: init.body }),
      ...(init.bodyBase64 === undefined
        ? {}
        : { body: new Uint8Array(Buffer.from(init.bodyBase64, 'base64')) }),
    });
    // A Response carries `text()`; a stub that only offers `json()` is read through it.
    const text =
      init.responseEncoding === 'base64' && typeof response.arrayBuffer === 'function'
        ? Buffer.from(new Uint8Array(await response.arrayBuffer())).toString('base64')
        : ((await response.text?.()) ??
          (response.json === undefined ? '' : JSON.stringify(await response.json())));
    // A real Response always states its status; a stub may carry only `ok`.
    const status =
      typeof response.status === 'number' ? response.status : response.ok === false ? 0 : 200;
    return { status, text };
  } catch {
    return undefined;
  }
}

/** The JSON a response text carries, or `undefined` when it is not JSON. */
function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** The JSON object a model answered with, whatever fence or prose it wrapped it in. */
export function readJson(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const candidates = [trimmed];
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) candidates.push(trimmed.slice(start, end + 1));
  // A model often emits a RAW newline inside a JSON string — invalid JSON that a tolerant pass can still
  // read (2026-12-29). This is what made a translation silently vanish: the JSON parse failed, the
  // translation returned undefined, and a message in another language was never checked against the lists.
  for (const candidate of [...candidates]) {
    const cleaned = candidate.replace(/[\u0000-\u001F]+/g, ' ');
    if (cleaned !== candidate) candidates.push(cleaned);
  }
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try the next shape
    }
  }
  return undefined;
}

/**
 * A confidence the model gave — 0–1 as asked, or a 0–100 percentage if it answered in one — clamped to
 * 0–1 and never NaN. A value above 100 is a 1; a value in (1, 100] is read as a percentage.
 */
export function readConfidence(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return 0;
  const scaled = numeric > 100 ? 1 : numeric > 1 ? numeric / 100 : numeric;
  return Math.min(1, Math.max(0, Math.round(scaled * 100) / 100));
}

/** The chat completion text, or `undefined` when the call failed or timed out. */
export async function chat(
  model: string,
  system: string,
  user: string,
  maxTokens = 400,
  timeoutMs: number = CALL_TIMEOUT_MS,
): Promise<string | undefined> {
  const key = sarvamApiKey();
  if (key === undefined) return undefined;
  const reply = await within(
    (async () => {
      const response = await requestText(`${SARVAM_BASE}/v2/chat/completions`, {
        method: 'POST',
        headers: { 'api-subscription-key': key, 'content-type': 'application/json' },
        // The port's own ceiling is 10 s; this call's is `timeoutMs`, so the port must allow it
        // (2026-12-29 — a 20 s summary was aborted by the port at 10 s).
        timeoutMs: timeoutMs + 2_000,
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          max_tokens: maxTokens,
          temperature: 0,
        }),
      });
      if (response === undefined || response.status < 200 || response.status >= 300) return undefined;
      const body = parseJsonText(response.text) as
        | { choices?: Array<{ message?: { content?: string }; finish_reason?: string }> }
        | undefined;
      const choice = body?.choices?.[0];
      const message = choice?.message as
        | { content?: string | null; reasoning_content?: string | null }
        | undefined;
      const content = message?.content;
      if (typeof content !== 'string' || content === '') {
        // A 200 whose body carried no text was silent: say what the reply DID carry (2026-12-29).
        // `reasoning` is the length of the model's thinking trace — the budget a reasoning model
        // spends before it writes anything (2026-12-29: finish=length with 500 tokens, no content).
        const reasoning =
          typeof message?.reasoning_content === 'string' ? message.reasoning_content.length : 0;
        logInfo(
          `nyla-sarvam-empty-reply model=${model} status=${response.status} ` +
            `finish=${String(choice?.finish_reason ?? '-')} bytes=${response.text.length} reasoning=${reasoning}`,
        );
        return undefined;
      }
      return content;
    })(),
    timeoutMs,
  );
  if (reply === undefined) {
    // A call that answered nothing is invisible otherwise: this is the line that says the model was
    // asked and no text came back inside the ceiling (2026-12-29).
    logInfo(`nyla-sarvam-no-reply model=${model} timeoutMs=${timeoutMs}`);
  }
  return reply;
}

/**
 * A message rendered in English, literally.
 *
 * The word lists are English, so a Turkish or Russian insult is invisible to them. `gemma4` is asked for
 * the LITERAL English — the insult kept, the meaning kept, nothing sanitised — because a softened
 * translation would be a moderation that never fires. A message already in English comes back unchanged.
 */
export async function translateToEnglish(
  text: string,
): Promise<{ english: string; language: string } | undefined> {
  if (text.trim() === '') return undefined;
  const raw = await chat(
    'gemma4',
    NYLA_IDENTITY +
      'You render a Discord message into English for a word-list check. TRANSLATE THE MEANING, never ' +
      'the sound, for ANY language and ANY script — Hindi, Urdu, Punjabi, Bengali, Chinese, Russian, ' +
      'Mongolian, Irish, Hebrew, Arabic and every other. A word written in Latin letters can still be ' +
      'another language: "jua" and "satta" are Hindi for gambling and render as "gambling", never as ' +
      'the transliteration. Keep every insult, slur, threat or sexual word exactly as strong as the ' +
      'original — never soften, censor or explain it. Only a message that is genuinely English is ' +
      'returned unchanged. Reply with ONE JSON object and nothing else: ' +
      '{"language":"<language name>","english":"<the English text>"}.',
    text.slice(0, 1500),
    // A 1500-character message needs more than 300 tokens to re-emit as JSON (2026-12-29).
    800,
    // A translation on the message path may take longer than a summary — 8 s was the ceiling for
    // every call, and a slow answer there is a message that is never checked (2026-12-29).
    15_000,
  );
  if (raw === undefined) return undefined;
  const json = readJson(raw);
  let english = json?.['english'];
  let language: unknown = json?.['language'];
  if (typeof english !== 'string' || english.trim() === '') {
    // The model may answer the JSON with a broken string — pull the value out by hand (2026-12-29).
    const match = /"english"\s*:\s*"((?:[^"\\]|\\.)*)"/i.exec(raw);
    if (match?.[1] !== undefined) {
      try {
        english = JSON.parse(`"${match[1]}"`) as string;
      } catch {
        english = match[1];
      }
      if (language === undefined) {
        const langMatch = /"language"\s*:\s*"((?:[^"\\]|\\.)*)"/i.exec(raw);
        if (langMatch?.[1] !== undefined) language = langMatch[1];
      }
    }
  }
  if (typeof english !== 'string' || english.trim() === '') {
    // THE MODEL ANSWERED PROSE, NOT THE JSON (2026-12-29). A plain-English rendering is still a
    // rendering: the word lists read it like any other. Only a JSON-looking fragment that yielded
    // nothing is a failure.
    const plain = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    if (plain !== '' && !plain.startsWith('{')) {
      logInfo(`nyla-translation model=gemma4 language=unknown changed=yes bytes=${raw.length}`);
      return { english: plain.slice(0, 1500), language: 'unknown' };
    }
    logInfo(`nyla-sarvam-unparsed model=gemma4 bytes=${raw.length}`);
    return undefined;
  }
  const languageName = typeof language === 'string' && language !== '' ? language : 'unknown';
  // SAY WHAT THE TRANSLATION DID (2026-12-29): without this the operator cannot tell a call that
  // never ran from a rendering the word lists did not match.
  logInfo(
    `nyla-translation model=gemma4 language=${languageName} changed=${
      english.trim().toLowerCase() === text.trim().toLowerCase() ? 'no' : 'yes'
    } bytes=${raw.length}`,
  );
  return { english, language: languageName };
}

/**
 * What a reported message's surrounding conversation amounts to, with the model's own confidence.
 *
 * The transcript is built by the caller from the messages around the report; the model only reads it.
 */
export async function summariseReport(transcript: string): Promise<AiSummary | undefined> {
  if (transcript.trim() === '') return undefined;
  const raw = await chat(
    SUMMARY_MODEL,
    NYLA_IDENTITY +
      'You are reading the messages around a reported Discord message. The transcript names each ' +
      'member once and lists that member\'s own messages under the heading — every line under one ' +
      'heading is the same person, never a member called by its text. Say what happened in two or ' +
      'three short sentences, who said what to whom, and whether the reported message reads as a ' +
      'real violation or as banter. Reply with JSON only: ' +
      '{"summary":"<2-3 sentences>","confidence":<0 to 1>}. Confidence is how sure you are that ' +
      'the reported message breaks a rule.',
    transcript.slice(0, 6000),
    // 500 WAS TOO FEW (2026-12-29): sarvam-105b spent the budget on its own reasoning and returned
    // finish=length with no text at all — the card carried no context.
    2000,
    // And a reasoning answer at 2000 tokens can outlast the 8 s ceiling every call shared: the
    // summary is the slowest call NYLA makes, so it gets its own (2026-12-29).
    20_000,
  );
  if (raw === undefined) return undefined;
  const json = readJson(raw);
  const summary = json?.['summary'];
  if (typeof summary !== 'string' || summary.trim() === '') {
    // The model answered text that was not the JSON asked for — say so, without quoting it.
    logInfo(`nyla-sarvam-unparsed model=${SUMMARY_MODEL} bytes=${raw.length}`);
    return undefined;
  }
  return { summary: summary.trim(), confidence: readConfidence(json?.['confidence']) };
}

/**
 * The MEANING of a media attachment (2026-12-29) — not just the text taken out of it.
 *
 * The vision model reads an image's text and Saaras transcribes a voice note; this asks sarvam-105b what
 * that content MEANS in a moderation sense: what it shows, and whether it reads as a rule violation
 * (harassment, slurs, threats, spam, sexual content). Same JSON answer as the context summary.
 */
export async function assessMedia(
  kind: 'image' | 'voice',
  text: string,
): Promise<AiSummary | undefined> {
  if (text.trim() === '') return undefined;
  const source = kind === 'image' ? 'an image attachment' : 'a voice note';
  const raw = await chat(
    SUMMARY_MODEL,
    NYLA_IDENTITY +
      `You are reading the text taken from ${source} in a reported Discord message. Say what it shows ` +
      'and whether it reads as a rule violation (harassment, slurs, threats, spam, sexual content). ' +
      'Reply with JSON only: ' +
      '{"summary":"<1-2 sentences>","confidence":<0 to 1>}. Confidence is how sure you are that it ' +
      'breaks a rule.',
    text.slice(0, 4000),
    1200,
  );
  if (raw === undefined) return undefined;
  const json = readJson(raw);
  const summary = json?.['summary'];
  if (typeof summary !== 'string' || summary.trim() === '') {
    logInfo(`nyla-sarvam-unparsed model=${SUMMARY_MODEL} bytes=${raw.length}`);
    return undefined;
  }
  return { summary: summary.trim(), confidence: readConfidence(json?.['confidence']) };
}

/** Every `text` string in a Document AI result, depth-first — the shape is the service's, not ours. */
function collectText(node: unknown, out: string[], depth = 0): void {
  if (depth > 8 || node === null || node === undefined) return;
  if (typeof node === 'string') return;
  if (Array.isArray(node)) {
    for (const item of node) collectText(item, out, depth + 1);
    return;
  }
  if (typeof node === 'object') {
    const record = node as Record<string, unknown>;
    if (typeof record['text'] === 'string' && (record['text'] as string).trim() !== '') {
      out.push(record['text'] as string);
    }
    for (const [key, value] of Object.entries(record)) {
      if (key === 'text') continue;
      collectText(value, out, depth + 1);
    }
  }
}

/**
 * The text inside an image, read by Sarvam Vision (`sarvam-vision-v1`) through Document AI.
 *
 * The job is asynchronous — submit, poll the status until it is terminal, then fetch the results. A
 * report card is not worth waiting a minute for, so the poll is bounded; past that the caller carries on
 * without the reading.
 */
export async function readImage(url: string): Promise<string | undefined> {
  const key = sarvamApiKey();
  if (key === undefined || url === '') return undefined;
  const jobId = await within(
    (async () => {
      // The form is text-only, so it is built as a multipart BODY STRING — the http port takes a string
      // body, and a FormData object cannot cross a cell boundary (2026-12-28).
      const boundary = `----nyla${Date.now().toString(16)}`;
      const fields: Array<[string, string]> = [
        ['source_url', url],
        ['language', 'en-IN'],
        ['output_format', 'json'],
        ['model', 'sarvam-vision-v1'],
      ];
      const body = `${fields
        .map(
          ([name, value]) =>
            `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        )
        .join('')}--${boundary}--\r\n`;
      const response = await requestText(`${SARVAM_BASE}/doc-ai/v1/job/parse`, {
        method: 'POST',
        headers: {
          'api-subscription-key': key,
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        body,
      });
      if (response === undefined || response.status < 200 || response.status >= 300) return undefined;
      const parsed = parseJsonText(response.text) as { job_id?: string } | undefined;
      return typeof parsed?.job_id === 'string' && parsed.job_id !== '' ? parsed.job_id : undefined;
    })(),
    CALL_TIMEOUT_MS,
  );
  if (jobId === undefined) return undefined;

  for (let attempt = 0; attempt < VISION_POLLS; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, VISION_POLL_MS));
    const status = await within(
      (async () => {
        const response = await requestText(`${SARVAM_BASE}/doc-ai/v1/job/${jobId}/status`, {
          method: 'GET',
          headers: { 'api-subscription-key': key },
        });
        if (response === undefined || response.status < 200 || response.status >= 300) return undefined;
        const body = parseJsonText(response.text) as { status?: string } | undefined;
        return typeof body?.status === 'string' ? body.status : undefined;
      })(),
      CALL_TIMEOUT_MS,
    );
    if (status === undefined) continue;
    if (status === 'failed' || status === 'rejected') return undefined;
    if (status !== 'completed' && status !== 'partially_completed') continue;

    const results = await within(
      (async () => {
        const response = await requestText(`${SARVAM_BASE}/doc-ai/v1/job/${jobId}/results`, {
          method: 'GET',
          headers: { 'api-subscription-key': key },
        });
        if (response === undefined || response.status < 200 || response.status >= 300) return undefined;
        return parseJsonText(response.text);
      })(),
      CALL_TIMEOUT_MS,
    );
    if (results === undefined) return undefined;
    const texts: string[] = [];
    collectText(results, texts);
    const joined = texts.join(' ').trim();
    return joined === '' ? undefined : joined.slice(0, 1500);
  }
  return undefined;
}

/**
 * A voice note, transcribed to English by Saaras (`saaras:v4`, mode `translate`).
 *
 * The audio is fetched from the attachment's URL and sent as the multipart `file`. The REST endpoint
 * takes clips up to 30 seconds; a longer note is not transcribed and the caller carries on without it.
 */
/**
 * A multipart body, as base64 (2026-12-29).
 *
 * The speech endpoint takes `multipart/form-data` with the audio as a file part — bytes, not text —
 * and a Whitebox cell's only egress is the http port, whose body is a string. The body is built here
 * as bytes and handed over base64 (`bodyBase64`), which the port decodes.
 */
function multipartBodyBase64(
  boundary: string,
  parts: readonly {
    name: string;
    value?: string;
    filename?: string;
    contentType?: string;
    base64?: string;
  }[],
): string {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const head =
      part.filename === undefined
        ? `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"\r\n\r\n`
        : `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\nContent-Type: ${part.contentType ?? 'application/octet-stream'}\r\n\r\n`;
    chunks.push(Buffer.from(head, 'utf8'));
    chunks.push(
      part.base64 === undefined
        ? Buffer.from(part.value ?? '', 'utf8')
        : Buffer.from(part.base64, 'base64'),
    );
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return Buffer.concat(chunks).toString('base64');
}

export async function transcribeAudio(
  url: string,
  name?: string,
  contentType?: string | null,
): Promise<string | undefined> {
  const key = sarvamApiKey();
  if (key === undefined || url === '') return undefined;
  return await within(
    (async () => {
      // THE BYTES CROSS AS BASE64 THROUGH THE HTTP PORT (2026-12-29). A cell has no network of its
      // own, so the bare fetch() this used to make could never succeed: voice detection never ran
      // and no card carried a transcript. The note is downloaded as base64, the multipart body is
      // built as bytes, and the transcript comes back as JSON.
      // THE BYTES COME FROM THE CORE FIRST (2026-12-29): `guild.attachment(url)` answers a Discord
      // attachment's bytes as base64 without the CDN having to be on the http allowlist — which is
      // what refused the download and left the card with no voice line. The http port stays as the
      // fallback for a host that offers no guild port.
      const viaGuild = await guildAttachmentBase64(url);
      let audio = viaGuild;
      if (audio === undefined) {
        const viaHttp = await requestText(url, { method: 'GET', responseEncoding: 'base64' });
        if (viaHttp !== undefined && viaHttp.status >= 200 && viaHttp.status < 300) {
          audio = viaHttp.text === '' ? undefined : viaHttp.text;
        }
        if (audio === undefined) logInfo(`nyla-voice-fetch-failed status=${viaHttp?.status ?? 0}`);
      }
      if (audio === undefined) return undefined;
      const boundary = `----nyla${Date.now().toString(16)}`;
      const bodyBase64 = multipartBodyBase64(boundary, [
        {
          name: 'file',
          filename: name !== undefined && name !== '' ? name : 'voice.ogg',
          contentType:
            contentType !== undefined && contentType !== null && contentType !== ''
              ? contentType
              : 'audio/ogg',
          base64: audio,
        },
        { name: 'model', value: 'saaras:v4' },
        { name: 'mode', value: 'translate' },
      ]);
      const response = await requestText(`${SARVAM_BASE}/speech-to-text`, {
        method: 'POST',
        headers: {
          'api-subscription-key': key,
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        bodyBase64,
        timeoutMs: CALL_TIMEOUT_MS * 3,
      });
      if (response === undefined || response.status < 200 || response.status >= 300) {
        logInfo(`nyla-voice-transcribe-failed status=${response?.status ?? 0}`);
        return undefined;
      }
      const body = parseJsonText(response.text) as { transcript?: string } | undefined;
      const transcript = body?.transcript;
      return typeof transcript === 'string' && transcript.trim() !== '' ? transcript.trim() : undefined;
    })(),
    CALL_TIMEOUT_MS * 3,
  );
}
