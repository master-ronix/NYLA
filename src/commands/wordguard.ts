import { defineCommand, type CommandPageData } from '@quixotic_mnemonics/swastik';
import { wordguardBlocks } from '../wordguard/blocks.js';
import { settingsFor } from '../lib/runtime.js';
import { userIdOf, type CommandInteractionLike } from './interaction.js';

/**
 * `/wordguard` — NYLA's configuration interface, at the renderer's full density (`D`).
 *
 * A page that declares its density has no D/M/C control: the declaration wins, which is the point — this is
 * a control panel, and a condensed view of it would drop the controls it exists to offer.
 */
export const wordguardCommand = defineCommand({
  name: 'wordguard',
  description: 'Configure NYLA — quarantine role, log webhook, threshold, cooldown and warnings',
  pages: ['wordguard'],
  guildOnly: true,
  ephemeral: false,
  permissions: { rbac: 'ADMIN' },
  execute: async (rawInteraction, context): Promise<CommandPageData> => {
    const interaction = rawInteraction as unknown as CommandInteractionLike;
    const guildId = context.identity.guildId ?? interaction.guildId ?? null;
    const invokerId = userIdOf(interaction);
    if (guildId === null) {
      return {
        page: 'wordguard',
        data: { density: 'D', blocks: [{ kind: 'text', content: '**NYLA works in a guild only.**' }] },
      };
    }
    const settings = await settingsFor(guildId, context.config);
    return {
      page: 'wordguard',
      data: { density: 'D', blocks: wordguardBlocks(settings, { invokerId }) },
    };
  },
});
