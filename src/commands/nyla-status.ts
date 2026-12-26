import { defineCommand, type CommandPageData } from '@quixotic_mnemonics/swastik';
import { notice } from '../lib/discord.js';
import { policyOf, repository, serviceFor, settingsFor } from '../lib/runtime.js';
import { guildIdOf, memberIdOf, type CommandInteractionLike } from './interaction.js';

/** The private answer every NYLA command gives. The command's own page id is declared so the host can frame it. */
export function answer(page: string, lines: readonly string[]): CommandPageData {
  return { page, data: {}, message: notice(lines, 0xf00070, { ephemeral: true }) };
}

export const nylaStatusCommand = defineCommand({
  name: 'nyla-status',
  description: 'Show a member’s heat, violations and mute state',
  pages: ['nyla-status'],
  guildOnly: true,
  ephemeral: true,
  // Every NYLA command answers with its own Components V2 message, and the host answers that with
  // `editReply` — which needs an acknowledged interaction. Without this the reply is never deferred and
  // the edit throws "the reply to this interaction has not been sent or deferred".
  requiresDefer: true,
  permissions: { rbac: 'MOD' },
  options: [
    {
      name: 'member',
      description: 'The member to check (default: you)',
      type: 6,
      required: false,
    },
  ],
  execute: async (rawInteraction, context): Promise<CommandPageData> => {
    const interaction = rawInteraction as unknown as CommandInteractionLike;
    const guildId = guildIdOf(interaction) ?? context.identity.guildId ?? null;
    if (guildId === null) return answer('nyla-status', ['NYLA works in a guild only.']);
    if (repository() === undefined) {
      return answer('nyla-status', [
        '**NYLA has no database access in this deployment.**',
        'The deployment must grant it: `MODULE_SQL_GRANTS` must include `nyla`.',
      ]);
    }

    const settings = await settingsFor(guildId, context.config);
    const service = serviceFor(settings);
    if (service === undefined) return answer('nyla-status', ['NYLA could not reach its tables.']);

    const targetId = memberIdOf(interaction, 'member') ?? interaction.user?.id ?? null;
    if (targetId === null) return answer('nyla-status', ['No member was given and the caller is unknown.']);

    const standing = await service.standing(guildId, targetId);
    const policy = policyOf(settings);
    const lists = await service.lists(guildId);

    return answer('nyla-status', [
      `**NYLA — heat status for <@${targetId}>**`,
      `Heat **${standing.heat}** · violations **${standing.violations}** · muted **${standing.muted ? 'yes' : 'no'}**`,
      `Mute above ${policy.muteThreshold}, release at ${policy.unmuteThreshold} or below · decay ${policy.decayPerHour}/hour`,
      `Word lists: ${lists.softword.length} soft · ${lists.badword.length} bad · ${lists.banword.length} ban · ${lists.whitelist.length} whitelisted · ${lists.regex.length} regex`,
      settings.muteRoleId === null
        ? 'No mute role is set — `/nyla-config mute-role:@role` enables muting.'
        : `Mute role: <@&${settings.muteRoleId}>`,
    ]);
  },
});
