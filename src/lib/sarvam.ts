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
import { secret } from './runtime.js';

/** The Sarvam API root. */
const SARVAM_BASE = 'https://api.sarvam.ai';

/**
 * STOPGAP — the operator's key pasted here while the host has no secrets pathway.
 *
 * The supported route is the deployment variable `MODULE_SECRET_NYLA_SARVAM_API_KEY`, read through
 * `core.Secrets` and preferred over this constant. Leave this empty and set the variable.
 */
export const HARDCODED_SARVAM_API_KEY = '';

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
): Promise<string | undefined> {
  const key = sarvamApiKey();
  if (key === undefined) return undefined;
  const reply = await within(
    (async () => {
      const response = await fetch(`${SARVAM_BASE}/v2/chat/completions`, {
        method: 'POST',
        headers: { 'api-subscription-key': key, 'content-type': 'application/json' },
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
      if (response.ok === false) return undefined;
      const body = (await response.json?.()) as
        | { choices?: Array<{ message?: { content?: string } }> }
        | undefined;
      const content = body?.choices?.[0]?.message?.content;
      return typeof content === 'string' && content !== '' ? content : undefined;
    })(),
    CALL_TIMEOUT_MS,
  );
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
    'You translate Discord messages into English. Keep the original meaning, intent, tone and any ' +
      'insults or slurs exactly — never soften, censor or explain them. If the message is already ' +
      'English, return it unchanged. Reply with JSON only: ' +
      '{"language":"<language name>","english":"<the English text>"}.',
    text.slice(0, 1500),
    300,
  );
  if (raw === undefined) return undefined;
  const json = readJson(raw);
  const english = json?.['english'];
  if (typeof english !== 'string' || english.trim() === '') return undefined;
  const language = typeof json?.['language'] === 'string' ? (json['language'] as string) : 'unknown';
  return { english, language };
}

/**
 * What a reported message's surrounding conversation amounts to, with the model's own confidence.
 *
 * The transcript is built by the caller from the messages around the report; the model only reads it.
 */
export async function summariseReport(transcript: string): Promise<AiSummary | undefined> {
  if (transcript.trim() === '') return undefined;
  const raw = await chat(
    'sarvam-105b',
    'You are reading the messages around a reported Discord message. Say what happened in two or ' +
      'three short sentences, who said what to whom, and whether the reported message reads as a ' +
      'real violation or as banter. Reply with JSON only: ' +
      '{"summary":"<2-3 sentences>","confidence":<0 to 1>}. Confidence is how sure you are that ' +
      'the reported message breaks a rule.',
    transcript.slice(0, 6000),
    500,
  );
  if (raw === undefined) return undefined;
  const json = readJson(raw);
  const summary = json?.['summary'];
  if (typeof summary !== 'string' || summary.trim() === '') return undefined;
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
      const form = new FormData();
      form.append('source_url', url);
      form.append('language', 'en-IN');
      form.append('output_format', 'json');
      form.append('model', 'sarvam-vision-v1');
      const response = await fetch(`${SARVAM_BASE}/doc-ai/v1/job/parse`, {
        method: 'POST',
        headers: { 'api-subscription-key': key },
        body: form,
      });
      if (response.ok === false) return undefined;
      const body = (await response.json?.()) as { job_id?: string } | undefined;
      return typeof body?.job_id === 'string' && body.job_id !== '' ? body.job_id : undefined;
    })(),
    CALL_TIMEOUT_MS,
  );
  if (jobId === undefined) return undefined;

  for (let attempt = 0; attempt < VISION_POLLS; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, VISION_POLL_MS));
    const status = await within(
      (async () => {
        const response = await fetch(`${SARVAM_BASE}/doc-ai/v1/job/${jobId}/status`, {
          method: 'GET',
          headers: { 'api-subscription-key': key },
        });
        if (response.ok === false) return undefined;
        const body = (await response.json?.()) as { status?: string } | undefined;
        return typeof body?.status === 'string' ? body.status : undefined;
      })(),
      CALL_TIMEOUT_MS,
    );
    if (status === undefined) continue;
    if (status === 'failed' || status === 'rejected') return undefined;
    if (status !== 'completed' && status !== 'partially_completed') continue;

    const results = await within(
      (async () => {
        const response = await fetch(`${SARVAM_BASE}/doc-ai/v1/job/${jobId}/results`, {
          method: 'GET',
          headers: { 'api-subscription-key': key },
        });
        if (response.ok === false) return undefined;
        return (await response.json?.()) as unknown;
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
export async function transcribeAudio(url: string): Promise<string | undefined> {
  const key = sarvamApiKey();
  if (key === undefined || url === '') return undefined;
  return await within(
    (async () => {
      const audio = await fetch(url);
      if (audio.ok === false) return undefined;
      const bytes = await audio.blob?.();
      if (bytes === undefined) return undefined;
      const form = new FormData();
      form.append('file', bytes);
      form.append('model', 'saaras:v4');
      form.append('mode', 'translate');
      const response = await fetch(`${SARVAM_BASE}/speech-to-text`, {
        method: 'POST',
        headers: { 'api-subscription-key': key },
        body: form,
      });
      if (response.ok === false) return undefined;
      const body = (await response.json?.()) as { transcript?: string } | undefined;
      const transcript = body?.transcript;
      return typeof transcript === 'string' && transcript.trim() !== '' ? transcript.trim() : undefined;
    })(),
    CALL_TIMEOUT_MS * 2,
  );
}
