import { defineCommand } from '@quixotic_mnemonics/swastik';

/** Resetting is a state change owned by the service; the command only states the intent. */
export const nylaResetCommand = defineCommand({
  name: 'nyla-reset',
  description: 'Reset a member\u2019s heat and lift their mute',
  pages: ['nyla-reset'],
  guildOnly: true,
  ephemeral: true,
  permissions: { rbac: 'ADMIN' },
  execute: () => ({ page: 'nyla-reset', data: {} }),
});
