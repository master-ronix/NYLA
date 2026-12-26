import { defineCommand, type CommandPageData, type CommandDeclaration } from '@quixotic_mnemonics/swastik';
import { TIERS, tierBlocks, type RenderBlock, type TierMeta } from '../wordguard/blocks.js';
import { repository } from '../lib/runtime.js';
import { userIdOf, type CommandInteractionLike } from './interaction.js';

/**
 * The three word lists, one command each.
 *
 * They share a builder because they are the same surface over the same table with a different tier: the
 * title carries the count and the add control, every word is bold with a red delete control beside it, and
 * the pager sits at the foot of the list.
 */
function tierCommand(tier: TierMeta): CommandDeclaration {
  return defineCommand({
    name: tier.id,
    description: `Maintain NYLA’s ${tier.label.toLowerCase()} — ${tier.note}`,
    pages: [tier.id],
    guildOnly: true,
    ephemeral: false,
    permissions: { rbac: 'ADMIN' },
    execute: async (rawInteraction, context): Promise<CommandPageData> => {
      const interaction = rawInteraction as unknown as CommandInteractionLike;
      const guildId = context.identity.guildId ?? interaction.guildId ?? null;
      const invokerId = userIdOf(interaction);
      const empty = (blocks: readonly RenderBlock[]): CommandPageData => ({
        page: tier.id,
        data: { density: 'D', blocks },
      });
      if (guildId === null) {
        return empty([{ kind: 'text', content: '**NYLA works in a guild only.**' }]);
      }
      const repo = repository();
      if (repo === undefined) {
        return empty([
          {
            kind: 'text',
            content:
              '**NYLA has no database access in this deployment.**\n-# `MODULE_SQL_GRANTS` must include `nyla`.',
          },
        ]);
      }
      const lists = await repo.words(guildId);
      return empty(tierBlocks(tier, lists[tier.id], 0, { invokerId }));
    },
  });
}

export const softwordCommand = tierCommand(TIERS[0] as TierMeta);
export const badwordCommand = tierCommand(TIERS[1] as TierMeta);
export const banwordCommand = tierCommand(TIERS[2] as TierMeta);
