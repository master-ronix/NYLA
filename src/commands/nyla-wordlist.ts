import { defineCommand } from '@quixotic_mnemonics/swastik';

export const nylaWordlistCommand = defineCommand({
  name: 'nyla-wordlist',
  description: 'Add or remove a word from a tier, or the whitelist',
  pages: ['nyla-wordlist'],
  guildOnly: true,
  ephemeral: true,
  permissions: { rbac: 'MOD' },
  execute: () => ({ page: 'nyla-wordlist', data: {} }),
});
