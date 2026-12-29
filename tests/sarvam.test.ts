import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { captureRuntime } from '../src/lib/runtime.js';
import {
  chat,
  readConfidence,
  readJson,
  sarvamApiKey,
  sarvamConfigured,
  summariseReport,
  transcribeAudio,
  translateToEnglish,
} from '../src/lib/sarvam.js';

const realFetch = globalThis.fetch;

interface Call {
  url: string;
  init: { method?: string; headers?: Record<string, string>; body?: unknown } | undefined;
}

let calls: Call[] = [];

function stubFetch(respond: (call: Call) => unknown): void {
  calls = [];
  globalThis.fetch = (async (url: string, init?: Call['init']) => {
    const call = { url: String(url), init };
    calls.push(call);
    const body = respond(call);
    return {
      ok: true,
      status: 200,
      json: async () => body,
      blob: async () => new Blob(['audio']),
    };
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  captureRuntime({
    tryResolve: (token: symbol) =>
      token === Symbol.for('core.Secrets')
        ? { get: (key: string) => (key === 'SARVAM_API_KEY' ? 'sk-test' : undefined), has: () => true }
        : undefined,
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('the key', () => {
  test('comes from the deployment secret before the stopgap constant', () => {
    expect(sarvamApiKey()).toBe('sk-test');
    expect(sarvamConfigured()).toBe(true);
  });

  test('with no secret and no constant, nothing is configured and no call is made', async () => {
    captureRuntime({ tryResolve: () => undefined });
    expect(sarvamApiKey()).toBeUndefined();
    expect(sarvamConfigured()).toBe(false);
    stubFetch(() => ({}));
    expect(await chat('gemma4', 's', 'u')).toBeUndefined();
    expect(calls).toHaveLength(0);
  });
});

describe('reading a model answer', () => {
  test('a JSON object, however it was wrapped', () => {
    expect(readJson('{"a":1}')).toEqual({ a: 1 });
    expect(readJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(readJson('Sure — {"a":1} hope that helps')).toEqual({ a: 1 });
    expect(readJson('not json at all')).toBeUndefined();
    expect(readJson('[1,2,3]')).toBeUndefined();
  });

  test('a confidence is clamped to 0–1 and never NaN', () => {
    expect(readConfidence(0.8)).toBe(0.8);
    expect(readConfidence(82)).toBe(0.82);
    expect(readConfidence('0.5')).toBe(0.5);
    expect(readConfidence(2)).toBe(0.02);
    expect(readConfidence(150)).toBe(1);
    expect(readConfidence(-1)).toBe(0);
    expect(readConfidence('nonsense')).toBe(0);
    expect(readConfidence(undefined)).toBe(0);
  });
});

describe('chat', () => {
  test('posts to v2/chat/completions with the subscription key and the model', async () => {
    stubFetch(() => ({ choices: [{ message: { content: 'hello' } }] }));
    const text = await chat('sarvam-105b', 'sys', 'usr');
    expect(text).toBe('hello');
    expect(calls[0]?.url).toBe('https://api.sarvam.ai/v2/chat/completions');
    expect(calls[0]?.init?.headers?.['api-subscription-key']).toBe('sk-test');
    const body = JSON.parse(String(calls[0]?.init?.body)) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.model).toBe('sarvam-105b');
    expect(body.messages[0]).toEqual({ role: 'system', content: 'sys' });
  });

  test('a failed call is undefined, not a throw', async () => {
    globalThis.fetch = (async () => ({ ok: false, status: 429 })) as unknown as typeof fetch;
    expect(await chat('gemma4', 's', 'u')).toBeUndefined();
  });
});

describe('translateToEnglish — gemma4', () => {
  test('renders a message in English and names the language', async () => {
    stubFetch(() => ({
      choices: [{ message: { content: '{"language":"Turkish","english":"go away, idiot"}' } }],
    }));
    const result = await translateToEnglish('siktir git aptal');
    expect(result).toEqual({ english: 'go away, idiot', language: 'Turkish' });
    const body = JSON.parse(String(calls[0]?.init?.body)) as { model: string };
    expect(body.model).toBe('gemma4');
  });

  test('an empty message is not sent anywhere', async () => {
    stubFetch(() => ({}));
    expect(await translateToEnglish('   ')).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  test('an answer that carries no english is undefined', async () => {
    stubFetch(() => ({ choices: [{ message: { content: '{"language":"Turkish"}' } }] }));
    expect(await translateToEnglish('merhaba')).toBeUndefined();
  });
});

describe('summariseReport — sarvam-105b', () => {
  test('returns the summary and the model’s own confidence', async () => {
    stubFetch(() => ({
      choices: [{ message: { content: '{"summary":"Two members argued.","confidence":0.82}' } }],
    }));
    const summary = await summariseReport('REPORTED MEMBER: hello');
    expect(summary).toEqual({ summary: 'Two members argued.', confidence: 0.82 });
    const body = JSON.parse(String(calls[0]?.init?.body)) as {
      model: string;
      max_tokens?: number;
    };
    expect(body.model).toBe('sarvam-105b');
    // 500 was too few: the model spent it on its own reasoning and returned finish=length with no
    // text (2026-12-29). The summary call must ask for room to reason AND write the JSON.
    expect(body.max_tokens ?? 0).toBeGreaterThanOrEqual(1500);
  });

  test('an empty transcript is not sent', async () => {
    stubFetch(() => ({}));
    expect(await summariseReport('  ')).toBeUndefined();
    expect(calls).toHaveLength(0);
  });
});

describe('the outbound path', () => {
  test('the http port answers instead of fetch when the host offers one (a cell network is closed)', async () => {
    const requests: unknown[] = [];
    captureRuntime({
      tryResolve: (token: symbol) =>
        token === Symbol.for('core.Secrets')
          ? {
              get: (key: string) => (key === 'SARVAM_API_KEY' ? 'sk-test' : undefined),
              has: () => true,
            }
          : undefined,
      http: {
        request: async (input: unknown) => {
          requests.push(input);
          return {
            status: 200,
            body: JSON.stringify({ choices: [{ message: { content: 'via the port' } }] }),
          };
        },
      },
    });
    stubFetch(() => {
      throw new Error('fetch must not be called when the port answers');
    });

    const out = await chat('sarvam-105b', 'sys', 'user');
    expect(out).toBe('via the port');
    const first = requests[0] as { url?: string; method?: string };
    expect(first.url).toContain('api.sarvam.ai/v2/chat/completions');
    expect(first.method).toBe('POST');
  });
});

describe('a voice note through the port', () => {
  test('is downloaded as base64 and uploaded as a base64 multipart body', async () => {
    const requests: Array<Record<string, unknown>> = [];
    captureRuntime({
      tryResolve: (token: symbol) =>
        token === Symbol.for('core.Secrets')
          ? {
              get: (key: string) => (key === 'SARVAM_API_KEY' ? 'sk-test' : undefined),
              has: () => true,
            }
          : undefined,
      http: {
        request: async (input: unknown) => {
          requests.push(input as Record<string, unknown>);
          const url = String((input as { url?: string }).url ?? '');
          if (url.includes('cdn.discordapp.com')) {
            return { status: 200, body: Buffer.from('audio-bytes').toString('base64') };
          }
          return { status: 200, body: JSON.stringify({ transcript: 'you are an idiot' }) };
        },
      },
    });
    stubFetch(() => {
      throw new Error('fetch must not be called when the port answers');
    });

    const out = await transcribeAudio(
      'https://cdn.discordapp.com/a.ogg',
      'a.ogg',
      'audio/ogg',
    );
    expect(out).toBe('you are an idiot');
    expect(requests[0]?.['responseEncoding']).toBe('base64');
    const upload = requests[1] as { url?: string; bodyBase64?: string };
    expect(String(upload.url)).toContain('/speech-to-text');
    expect(typeof upload.bodyBase64).toBe('string');
    // the multipart body carries the file bytes and the model field
    const decoded = Buffer.from(String(upload.bodyBase64), 'base64').toString('latin1');
    expect(decoded).toContain('audio-bytes');
    expect(decoded).toContain('saaras:v4');
  });
});

describe('the diagnostics', () => {
  test('a 200 whose reply carries no text logs what it did carry, through the log port', async () => {
    const logged: string[] = [];
    captureRuntime({
      tryResolve: (token: symbol) =>
        token === Symbol.for('core.Secrets')
          ? {
              get: (key: string) => (key === 'SARVAM_API_KEY' ? 'sk-test' : undefined),
              has: () => true,
            }
          : undefined,
      log: {
        info: async (message: string) => {
          logged.push(message);
          return null;
        },
        warn: async () => null,
      },
    });
    stubFetch(() => ({ choices: [{ message: { content: null }, finish_reason: 'length' }] }));

    const out = await chat('sarvam-105b', 'sys', 'user');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(out).toBeUndefined();
    expect(logged[0]).toContain('nyla-sarvam-empty-reply');
    expect(logged[0]).toContain('model=sarvam-105b');
    expect(logged[0]).toContain('finish=length');
  });
});

describe('the translation prompt', () => {
  test('asks for the MEANING in any language and names a romanised word like jua', async () => {
    stubFetch(() => ({
      choices: [{ message: { content: '{"language":"Hindi","english":"gambling"}' } }],
    }));
    const out = await translateToEnglish('जुआ');
    expect(out?.english).toBe('gambling');
    const body = JSON.parse(String(calls[0]?.init?.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    const system = body.messages.find((m) => m.role === 'system')?.content ?? '';
    expect(system).toContain('MEANING');
    expect(system).toContain('jua');
    expect(system.toLowerCase()).toContain('any language');
    expect(system.toLowerCase()).toContain('any script');
  });
});
