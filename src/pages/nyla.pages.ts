/**
 * The five page surfaces.
 *
 * A command that returns its own blocks answers from them; these pages are what the host renders when it
 * asks the module for its page directly (a re-render, the dashboard, a page opened without the command).
 * They build the same blocks from the same stored state, so the two paths cannot disagree.
 */
import { definePage, type ModulePageContext } from '@quixotic_mnemonics/swastik';
import { DEFAULT_SETTINGS } from '../config.js';
import { heatStore, settingsFor } from '../lib/runtime.js';
import { TIERS, tierBlocks, wordguardBlocks, type RenderBlock, type TierMeta } from '../wordguard/blocks.js';

const fallback = DEFAULT_SETTINGS as unknown as Record<string, unknown>;

interface PageBody {
  readonly data: { readonly density: string; readonly blocks: readonly RenderBlock[] };
  readonly blocks: readonly RenderBlock[];
}

const body = (blocks: readonly RenderBlock[], density = 'D'): PageBody => ({
  data: { density, blocks },
  blocks,
});

const NO_DATABASE: RenderBlock = {
  kind: 'text',
  content: '**NYLA has no store in this deployment.**\n-# Neither `MODULE_SQL_GRANTS` (SQL) nor its own config namespace is available — nothing can be saved or moderated.',
};

async function withGuild(
  context: ModulePageContext,
  build: (guildId: string) => Promise<PageBody>,
): Promise<PageBody> {
  if (context.guildId === null) {
    return body([{ kind: 'text', content: '**NYLA works in a guild only.**' }]);
  }
  try {
    return await build(context.guildId);
  } catch (err) {
    return body([
      {
        kind: 'text',
        content: `**NYLA could not read this guild’s state.**\n-# ${err instanceof Error ? err.message : String(err)}`,
      },
    ]);
  }
}

export const wordguardPage = definePage({
  id: 'wordguard',
  render: async (context) =>
    await withGuild(context, async (guildId) =>
      body(wordguardBlocks(await settingsFor(guildId, fallback), { invokerId: context.invokerId })),
    ),
});

function tierPage(tier: TierMeta) {
  return definePage({
    id: tier.id,
    render: async (context) =>
      await withGuild(context, async (guildId) => {
        const repo = heatStore();
        if (repo === undefined) return body([NO_DATABASE]);
        const lists = await repo.words(guildId);
        return body(tierBlocks(tier, lists[tier.id], 0, { invokerId: context.invokerId }));
      }),
  });
}

export const softwordPage = tierPage(TIERS[0] as TierMeta);
export const badwordPage = tierPage(TIERS[1] as TierMeta);
export const banwordPage = tierPage(TIERS[2] as TierMeta);

/** `/pardon` answers privately, so its page carries no density — a private card has none. */
export const pardonPage = definePage({
  id: 'pardon',
  render: async () =>
    body(
      [
        { kind: 'text', content: '**Pardon**' },
        {
          kind: 'text',
          content: '-# `/pardon member:@member` clears a member’s heat and lifts their quarantine role.',
        },
      ],
      'D',
    ),
});

/** `/Report` answers privately, so its page carries no density either. */
export const reportPage = definePage({
  id: 'report',
  render: async () =>
    body(
      [
        { kind: 'text', content: '**Report**' },
        {
          kind: 'text',
          content: '-# Right-click a message → Apps → Report forwards it to this server’s review channel.',
        },
      ],
      'D',
    ),
});
