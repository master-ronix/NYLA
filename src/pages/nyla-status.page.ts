import { definePage } from '@quixotic_mnemonics/swastik';

/** The `/nyla-status` surface. Command data is drawn by the renderer; this page is the fallback surface. */
export const nylastatusPage = definePage({
  id: 'nyla-status',
  render: async () => ({
    title: 'NYLA — status',
    lines: [
      'Heat accrues per violation and decays hourly.',
      'A member is muted above the threshold and released only below the lower one.',
    ],
  }),
});
