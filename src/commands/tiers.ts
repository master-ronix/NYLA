import { defineCommand, type CommandPageData, type CommandDeclaration } from '@quixotic_mnemonics/swastik';
import { TIERS, tierBlocks, type RenderBlock, type TierMeta } from '../wordguard/blocks.js';
import { heatStore } from '../lib/runtime.js';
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
      const repo = heatStore();
      if (repo === undefined) {
        return empty([
          {
            kind: 'text',
            content:
              '**NYLA has no store in this deployment.**\n-# Neither `MODULE_SQL_GRANTS` (SQL) nor its own config namespace is available — nothing can be saved or moderated.',
          },
        ]);
      }
      const lists = await repo.words(guildId);
      return empty(tierBlocks(tier, lists[tier.id], 0, { invokerId }));
    },
  });
}

/**
 * One command per tier, built from TIERS.
 *
 * Until 3.6.0 this file named three commands by index, so the whitelist and the regex tier — both of which
 * the scanner reads and the store keeps — had no command at all. The list is the same list the panels and
 * the scanner use, so a tier cannot exist in one place and not the others.
 */
export const tierCommands: readonly CommandDeclaration[] = TIERS.map((tier) => tierCommand(tier));
