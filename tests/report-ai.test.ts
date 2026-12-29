import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { captureRuntime } from '../src/lib/runtime.js';
import { readReportAi, surroundingTranscript, type ReportAiMessage } from '../src/services/report-ai.js';

const realFetch = globalThis.fetch;

const AUTHOR = '200000000000000001';
const OTHER = '200000000000000002';

interface Msg extends ReportAiMessage {
  id: string;
  content: string;
  author: { id: string };
}

const pad = (n: number): string => String(n).padStart(3, '0');

/** 30 messages in one channel: the author's every other message, the other member's the rest. */
function history(): Msg[] {
  const out: Msg[] = [];
  for (let i = 1; i <= 30; i += 1) {
    const author = i % 2 === 0 ? AUTHOR : OTHER;
    out.push({ id: pad(i), content: `message ${i}`, author: { id: author } });
  }
  return out;
}

const reported = (extra: Partial<ReportAiMessage> = {}): ReportAiMessage => ({
  id: pad(30),
  content: 'the reported message',
  author: { id: AUTHOR },
  channel: {
    messages: {
      fetch: async () => history().filter((m) => m.id < pad(30)),
    },
  },
  ...extra,
});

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

describe('the context transcript', () => {
  test('carries the reported member’s previous ten messages and the reported message last', async () => {
    const transcript = await surroundingTranscript(reported());
    const lines = transcript.split('\n');
    expect(lines[lines.length - 1]).toBe(
      'REPORTED MESSAGE (the one reported): the reported message',
    );
    expect(lines[0]).toContain('EARLIER MESSAGES BY THE REPORTED MEMBER');
    const own = lines.filter((line) => line.startsWith('- '));
    expect(own).toHaveLength(10);
    expect(own[own.length - 1]).toBe('- message 28');
  });

  test('another member’s messages are left out — only the violator’s context is read', async () => {
    const transcript = await surroundingTranscript(reported());
    expect(transcript).not.toContain('OTHER MEMBER');
    expect(transcript).not.toContain('REPLIED-TO');
  });

  test('a reply brings the replied-to message and that member’s previous messages in', async () => {
    const transcript = await surroundingTranscript(
      reported({
        referencedMessage: { id: pad(29), content: 'the earlier message', author: { id: OTHER } },
      }),
    );
    expect(transcript).toContain('REPLIED-TO MESSAGE: the earlier message');
    expect(transcript).toContain('EARLIER MESSAGES BY THE MEMBER THEY REPLIED TO');
    expect(transcript).toContain('- message 29');
  });

  test('the reporter’s reason and the media note ride the same transcript', async () => {
    const transcript = await surroundingTranscript(
      reported({
        attachments: [{ url: 'https://cdn/x.png', name: 'x.png', contentType: 'image/png' }],
      }),
      3,
      'they are spamming a gambling site',
    );
    expect(transcript).toContain('REPORTER\'S REASON: they are spamming a gambling site');
    expect(transcript).toContain('[media: image]');
  });

  test('no channel to read is an empty transcript, not a throw', async () => {
    expect(await surroundingTranscript({ id: '1', content: 'x', author: { id: AUTHOR } })).toBe('');
    expect(
      await surroundingTranscript({
        id: '1',
        content: 'x',
        author: { id: AUTHOR },
        channel: { messages: { fetch: async () => undefined } },
      }),
    ).toBe('');
  });

  test('a channel whose fetch throws is an empty transcript', async () => {
    const transcript = await surroundingTranscript({
      id: '1',
      content: 'x',
      author: { id: AUTHOR },
      channel: {
        messages: {
          fetch: async () => {
            throw new Error('Missing Access');
          },
        },
      },
    });
    expect(transcript).toBe('');
  });
});

describe('readReportAi', () => {
  test('reads the context, an image’s text and a voice note together', async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(String(url));
      if (String(url).includes('/v2/chat/completions')) {
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: '{"summary":"A row.","confidence":0.7}' } }],
          }),
        };
      }
      if (String(url).includes('/doc-ai/v1/job/parse')) {
        return { ok: true, json: async () => ({ job_id: 'job-1' }) };
      }
      if (String(url).includes('/doc-ai/v1/job/job-1/status')) {
        return { ok: true, json: async () => ({ status: 'completed' }) };
      }
      if (String(url).includes('/doc-ai/v1/job/job-1/results')) {
        return { ok: true, json: async () => ({ pages: [{ blocks: [{ text: 'BUY NOW' }] }] }) };
      }
      if (String(url).includes('/speech-to-text')) {
        return { ok: true, json: async () => ({ transcript: 'you are an idiot' }) };
      }
      // the note is downloaded as bytes through the http port (2026-12-29)
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => new TextEncoder().encode('audio').buffer,
      };
    }) as unknown as typeof fetch;

    const ai = await readReportAi(
      reported({
        attachments: [
          { url: 'https://cdn.discordapp.com/a.png', name: 'a.png', contentType: 'image/png' },
          { url: 'https://cdn.discordapp.com/a.ogg', name: 'a.ogg', contentType: 'audio/ogg' },
        ],
      }),
    );

    expect(ai.context).toEqual({ summary: 'A row.', confidence: 0.7 });
    expect(ai.vision).toBe('BUY NOW');
    expect(ai.voice).toBe('you are an idiot');
    expect(urls.some((u) => u.includes('api.sarvam.ai/v2/chat/completions'))).toBe(true);
    expect(urls.some((u) => u.includes('api.sarvam.ai/doc-ai/v1/job/parse'))).toBe(true);
    expect(urls.some((u) => u.includes('api.sarvam.ai/speech-to-text'))).toBe(true);
  });

  test('a voice transcript is run through the word lists', async () => {
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes('/speech-to-text')) {
        return { ok: true, json: async () => ({ transcript: 'this is spammy nonsense' }) };
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => new TextEncoder().encode('audio').buffer,
        json: async () => ({}),
      };
    }) as unknown as typeof fetch;

    const lists = { softword: [], badword: ['spammy'], banword: [], whitelist: [], regex: [] };
    const ai = await readReportAi(
      reported({
        attachments: [{ url: 'https://cdn.discordapp.com/a.ogg', name: 'a.ogg', contentType: 'audio/ogg' }],
      }),
      lists,
    );
    expect(ai.voiceWords).toBe('s****y (badword)');
  });

  test('no key, no calls, an empty reading', async () => {
    captureRuntime({ tryResolve: () => undefined });
    let called = 0;
    globalThis.fetch = (async () => {
      called += 1;
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const ai = await readReportAi(reported());
    expect(ai).toEqual({});
    expect(called).toBe(0);
  });
});

describe('robust context and the media meaning', () => {
  const THIRD = '200000000000000003';

  test('a bystander is left out; a reply brings that member in', async () => {
    const transcript = await surroundingTranscript({
      id: '004',
      content: 'reported',
      author: { id: AUTHOR },
      referencedMessage: { id: '003', content: 'what', author: { id: THIRD } },
      channel: {
        messages: {
          fetch: async () => [
            { id: '001', content: 'hey', author: { id: OTHER } },
            { id: '002', content: 'hi', author: { id: AUTHOR } },
            { id: '003', content: 'what', author: { id: THIRD } },
          ],
        },
      },
    });
    expect(transcript).not.toContain('hey');
    expect(transcript).toContain('- hi');
    expect(transcript).toContain('EARLIER MESSAGES BY THE MEMBER THEY REPLIED TO');
    expect(transcript).toContain('- what');
    expect(transcript).toContain('REPLIED-TO MESSAGE: what');
  });

  test('the transcript depth follows the setting', async () => {
    const transcript = await surroundingTranscript(reported(), 2);
    const context = transcript.split('\n').filter((line) => line.startsWith('- '));
    expect(context).toHaveLength(2);
  });

  test('enabled: false makes no call at all', async () => {
    let called = 0;
    globalThis.fetch = (async () => {
      called += 1;
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const ai = await readReportAi(reported(), undefined, { enabled: false });
    expect(ai).toEqual({});
    expect(called).toBe(0);
  });

  test('the meaning of an image is asked of the summary model, not just its text', async () => {
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes('/doc-ai/v1/job/parse')) {
        return { ok: true, status: 200, json: async () => ({ job_id: 'job-1' }) };
      }
      if (String(url).includes('/status')) {
        return { ok: true, status: 200, json: async () => ({ status: 'completed' }) };
      }
      if (String(url).includes('/results')) {
        return { ok: true, status: 200, json: async () => ({ pages: [{ blocks: [{ text: 'BUY NOW' }] }] }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: '{"summary":"A row.","confidence":0.7}' } }],
        }),
      };
    }) as unknown as typeof fetch;

    const ai = await readReportAi(
      reported({
        attachments: [
          { url: 'https://cdn.discordapp.com/a.png', name: 'a.png', contentType: 'image/png' },
        ],
      }),
    );
    expect(ai.vision).toBe('BUY NOW');
    expect(ai.imageMeaning).toEqual({ summary: 'A row.', confidence: 0.7 });
  });
});
