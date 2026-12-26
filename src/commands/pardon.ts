import { defineCommand, type CommandPageData } from '@quixotic_mnemonics/swastik';
import { heatStore, serviceFor, settingsFor } from '../lib/runtime.js';
import type { RenderBlock } from '../wordguard/blocks.js';
import { guildIdOf, memberIdOf, type CommandInteractionLike } from './interaction.js';

interface RoleHolder {
  readonly id: string;
  readonly roles?: { remove?(roleId: string): Promise<unknown> };
}

interface PardonInteraction extends CommandInteractionLike {
  readonly options: CommandInteractionLike['options'] & {
    getMember?(name: string): RoleHolder | null;
    getUser?(name: string): { readonly id: string } | null;
  };
}

const say = (blocks: readonly RenderBlock[]): CommandPageData => ({
  page: 'pardon',
  data: { blocks },
});

/**
 * `/pardon` — clear a member's heat and lift their quarantine.
 *
 * The rename of `/reset`; the behaviour is unchanged. It answers privately: a pardon is a moderation
 * decision, and announcing one in the channel is a disclosure, not a confirmation.
 */
export const pardonCommand = defineCommand({
  name: 'pardon',
  description: 'Clear a member’s heat and lift their quarantine',
  pages: ['pardon'],
  guildOnly: true,
  ephemeral: true,
  permissions: { rbac: 'ADMIN' },
  options: [
    {
      name: 'member',
      description: 'The member to pardon',
      type: 6,
      required: true,
    },
  ],
  execute: async (rawInteraction, context): Promise<CommandPageData> => {
    const interaction = rawInteraction as unknown as PardonInteraction;
    const guildId = guildIdOf(interaction) ?? context.identity.guildId ?? null;
    if (guildId === null) return say([{ kind: 'text', content: '**NYLA works in a guild only.**' }]);
    if (heatStore() === undefined) {
      return say([
        {
          kind: 'text',
          content:
            '**NYLA has no store in this deployment.**\n-# Neither `MODULE_SQL_GRANTS` (SQL) nor its own config namespace is available — nothing can be saved or moderated.',
        },
      ]);
    }

    const target = (interaction.options.getMember?.('member') ?? null) as RoleHolder | null;
    const targetId = target?.id ?? interaction.options.getUser?.('member')?.id ?? null;
    if (targetId === null) return say([{ kind: 'text', content: '**No member was given.**' }]);

    const settings = await settingsFor(guildId, context.config);
    const service = serviceFor(settings);
    if (service === undefined) {
      return say([{ kind: 'text', content: '**NYLA could not reach its tables.**' }]);
    }

    const before = await service.standing(guildId, targetId);
    await service.reset(guildId, targetId);

    let roleLifted = false;
    if (settings.muteRoleId !== null && typeof target?.roles?.remove === 'function') {
      try {
        await target.roles.remove(settings.muteRoleId);
        roleLifted = true;
      } catch {
        roleLifted = false;
      }
    }

    const blocks: RenderBlock[] = [
      { kind: 'text', content: `**Pardon** · <@${targetId}>` },
      {
        kind: 'text',
        content: `-# Heat ${before.heat} → 0 · violations ${before.violations} → 0`,
      },
      {
        kind: 'text',
        content:
          settings.muteRoleId === null
            ? '-# No quarantine role is set, so no role was lifted.'
            : roleLifted
              ? `-# Quarantine role <@&${settings.muteRoleId}> removed.`
              : `-# Quarantine role <@&${settings.muteRoleId}> was not removed — check NYLA’s role position, or that the member holds it.`,
      },
    ];
    return say(blocks);
  },
});
