import { definePage } from '@quixotic_mnemonics/swastik';

/** The `/nyla-reset` surface. Command data is drawn by the renderer; this page is the fallback surface. */
export const nylaresetPage = definePage({
  id: 'nyla-reset',
  render: async () => ({
    title: 'NYLA — reset',
    lines: [
      'Heat accrues per violation and decays hourly.',
      'A member is muted above the threshold and released only below the lower one.',
    ],
  }),
});
