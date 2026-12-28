import { describe, expect, test } from 'vitest';
import { deleteMessageOutcome } from '../src/lib/discord.js';

const guildWith = (fetch: (id: string) => Promise<unknown>) =>
  ({
    id: 'g',
    channels: { cache: { get: () => ({ id: 'c', messages: { fetch } }) } },
  }) as never;

describe('deleteMessageOutcome', () => {
  test('deleted when the message is there and the delete succeeds', async () => {
    const outcome = await deleteMessageOutcome(
      guildWith(async () => ({ id: 'm', delete: async () => undefined })),
      'c',
      'm',
    );
    expect(outcome).toBe('deleted');
  });

  test('gone when Discord answers 10008 Unknown Message', async () => {
    const outcome = await deleteMessageOutcome(
      guildWith(async () => {
        throw Object.assign(new Error('Unknown Message'), { code: 10008 });
      }),
      'c',
      'm',
    );
    expect(outcome).toBe('gone');
  });

  test('failed when the delete throws for another reason', async () => {
    const outcome = await deleteMessageOutcome(
      guildWith(async () => ({
        id: 'm',
        delete: async () => {
          throw new Error('Missing Permissions');
        },
      })),
      'c',
      'm',
    );
    expect(outcome).toBe('failed');
  });

  test('failed when the guild has no such channel', async () => {
    expect(await deleteMessageOutcome(undefined, 'c', 'm')).toBe('failed');
  });
});
