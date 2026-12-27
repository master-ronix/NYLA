import { describe, expect, test, vi } from 'vitest';

const GUILD = '1349762667828744233';

interface FakeMessage {
  content: string;
  guild: { id: string };
  author: { id: string; bot?: boolean; username: string };
}

const msg = (content: string, bot = false): FakeMessage => ({
  content,
  guild: { id: GUILD },
  author: { id: '1174286711497429046', ...(bot ? { bot: true } : {}), username: 'Rachit' },
});

/** A fresh module instance — its first-message and empty-streak counters start at zero. */
async function freshHandler(): Promise<{ handle: (...args: unknown[]) => Promise<void>; logged: string[] }> {
  vi.resetModules();
  const logged: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  });
  const mod = await import('../src/events/nyla.events.js');
  const handler = mod.nylaEvents.find((e) => e.event === 'messageCreate');
  return {
    logged,
    handle: async (...args: unknown[]) => {
      await handler?.handle(...args);
      void spy;
    },
  };
}

describe('the first-message diagnostic', () => {
  test('says the message arrived and how long its content was', async () => {
    const { handle, logged } = await freshHandler();
    await handle(msg('Gamble'));
    expect(logged.some((l) => l.startsWith('nyla-message-seen') && l.includes('contentLength=6'))).toBe(true);
    expect(logged.some((l) => l.includes('nyla-empty-content'))).toBe(false);
  });

  test('one empty message is an attachment, not a missing intent — no alarm', async () => {
    const { handle, logged } = await freshHandler();
    await handle(msg(''));
    expect(logged.some((l) => l.includes('nyla-empty-content'))).toBe(false);
  });

  test('three empty messages in a row from a member raise the intent warning, once', async () => {
    const { handle, logged } = await freshHandler();
    await handle(msg(''));
    await handle(msg(''));
    await handle(msg(''));
    await handle(msg(''));
    const alarms = logged.filter((l) => l.includes('nyla-empty-content'));
    expect(alarms).toHaveLength(1);
    expect(alarms[0]).toContain('MESSAGE CONTENT intent');
  });

  test('a bot message does not count towards the streak', async () => {
    const { handle, logged } = await freshHandler();
    await handle(msg('', true));
    await handle(msg('', true));
    await handle(msg('', true));
    await handle(msg('', true));
    expect(logged.some((l) => l.includes('nyla-empty-content'))).toBe(false);
  });

  test('content resets the streak', async () => {
    const { handle, logged } = await freshHandler();
    await handle(msg(''));
    await handle(msg(''));
    await handle(msg('hi'));
    await handle(msg(''));
    await handle(msg(''));
    expect(logged.some((l) => l.includes('nyla-empty-content'))).toBe(false);
  });
});
