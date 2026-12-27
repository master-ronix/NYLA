import { afterEach, describe, expect, test } from 'vitest';
import { DEFAULT_SETTINGS, parseSettings } from '../src/config.js';
import { auditCard, logViolation } from '../src/services/moderation.js';

interface Sent {
  url: string;
  body: Record<string, unknown>;
}

let sent: Sent[] = [];
const realFetch = globalThis.fetch;

function recordFetch(): void {
  sent = [];
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    return { ok: true, status: 200 };
  }) as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

const WEBHOOK = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789';
const settings = parseSettings({ logWebhookUrl: WEBHOOK, muteRoleId: '123456789012345678' });

const textOf = (body: Record<string, unknown>): string => {
  const container = (body['components'] as Array<{ components?: Array<{ content?: string }> }>)[0];
  return (container?.components ?? []).map((c) => c.content ?? '').join('\n');
};

describe('the violation card on the webhook', () => {
  test('is a Components V2 message: the flag, a container, and nothing a 400 would refuse', async () => {
    recordFetch();
    await logViolation(undefined, settings, {
      title: 'Violation detected',
      userId: '1174286711497429046',
      channelId: '1349762667828744233',
      heat: 20,
      violations: 1,
      words: '******  (badword)',
      deleted: true,
      muted: false,
      content: 'Gamble',
    });
    expect(sent).toHaveLength(1);
    const body = sent[0]?.body ?? {};
    // IS_COMPONENTS_V2. With it set, Discord refuses `content` and `embeds` with a 400.
    expect(body['flags']).toBe(32768);
    expect(body['content']).toBeUndefined();
    expect(body['embeds']).toBeUndefined();
    expect(body['allowed_mentions']).toBeUndefined();
    const container = (body['components'] as Array<{ type: number; accent_color?: number }>)[0];
    expect(container?.type).toBe(17);
    expect(container?.accent_color).toBe(0xed4245);
  });

  test('the URL carries with_components=true, or Discord silently drops the components', async () => {
    recordFetch();
    await auditCard(settings, 'NYLA · threshold', ['**Quarantines above** · 60']);
    expect(sent[0]?.url).toBe(`${WEBHOOK}?with_components=true`);
  });

  test('a URL that already has a query gets the parameter appended, not a second question mark', async () => {
    recordFetch();
    await auditCard(parseSettings({ logWebhookUrl: `${WEBHOOK}?wait=true` }), 'NYLA · threshold', []);
    expect(sent[0]?.url).toBe(`${WEBHOOK}?wait=true&with_components=true`);
  });

  test('carries the standard grammar — the identity band above the content, not the notice grammar', async () => {
    recordFetch();
    await auditCard(settings, 'NYLA · threshold', ['**Quarantines above** · 60']);
    const container = (sent[0]?.body?.['components'] as Array<{ components: Array<{ type: number; content?: string }> }>)[0];
    const children = container?.components ?? [];
    // 1 — the band the Renderer uses, from the SDK both sides share.
    expect(children[0]?.content).toBe('**Dumby Suite | Nyla**\n-# Developed by master-ronix');
    // 2 — the rule under it.
    expect(children[1]?.type).toBe(14);
    // 3 — then the content.
    expect(children[2]?.content).toBe('**NYLA · threshold**');
  });

  test('the card carries the original bot’s fields', async () => {
    recordFetch();
    await logViolation(undefined, settings, {
      title: 'Violation detected',
      userId: '1174286711497429046',
      channelId: '1349762667828744233',
      heat: 20,
      violations: 1,
      words: '******  (banword)',
      deleted: true,
      muted: true,
      content: 'Gamble',
      note: 'quarantined',
    });
    const text = textOf(sent[0]?.body ?? {});
    expect(text).toContain('**Violation detected**');
    expect(text).toContain('**User** · <@1174286711497429046>');
    expect(text).toContain('<#1349762667828744233>');
    expect(text).toContain('**Heat** · 20');
    expect(text).toContain('violations 1');
    expect(text).toContain('**Detected** · ******  (banword)');
    expect(text).toContain('message deleted');
    expect(text).toContain('quarantined');
    expect(text).toContain('Gamble');
    expect(text).toContain('-# user 1174286711497429046');
  });

  test('the spoiler in the Detected line is not inside a code span — a code span makes it literal', async () => {
    recordFetch();
    await logViolation(undefined, settings, {
      title: 'Violation detected',
      userId: '1',
      channelId: '2',
      heat: 10,
      violations: 1,
      words: '||gamble||  (badword)',
      deleted: true,
      muted: false,
      content: 'Gamble',
    });
    const text = textOf(sent[0]?.body ?? {});
    expect(text).toContain('**Detected** · ||gamble||  (badword)');
    expect(text).not.toContain('`||');
  });

  test('a fence in the content cannot break out of the code block', async () => {
    recordFetch();
    await logViolation(undefined, settings, {
      title: 'Violation detected',
      userId: '1',
      heat: 5,
      violations: 1,
      words: '**  (softword)',
      deleted: false,
      muted: false,
      content: 'before ``` after',
    });
    const text = textOf(sent[0]?.body ?? {});
    expect(text).toContain("before ''' after");
    expect(text.split('```').length).toBe(3); // one opening fence, one closing fence
  });

  test('no content line when the message had none, and nothing at all without a webhook', async () => {
    recordFetch();
    await logViolation(undefined, settings, {
      title: 'Voice action',
      userId: '1',
      heat: 0,
      violations: 0,
      words: '(quarantined)',
      muted: true,
      content: '',
      note: 'disconnected',
    });
    const voiceText = textOf(sent[0]?.body ?? {});
    expect(voiceText).not.toContain('Content (partial)');
    // A voice action has no message: it must not claim one was kept.
    expect(voiceText).not.toContain('message kept');

    recordFetch();
    await logViolation(undefined, DEFAULT_SETTINGS, {
      title: 'Violation detected',
      userId: '1',
      heat: 5,
      violations: 1,
      words: '**',
      deleted: false,
      muted: false,
      content: 'x',
    });
    expect(sent).toHaveLength(0);
  });
});
