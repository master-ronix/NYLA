import { definePage } from '@quixotic_mnemonics/swastik';

/** The `/nyla-wordlist` surface. Command data is drawn by the renderer; this page is the fallback surface. */
export const nylaWordlistPage = definePage({
  id: 'nyla-wordlist',
  render: async () => ({
    title: 'NYLA — wordlist',
    lines: [
      'Heat accrues per violation and decays hourly.',
      'A member is muted above the threshold and released only below the lower one.',
    ],
  }),
});
