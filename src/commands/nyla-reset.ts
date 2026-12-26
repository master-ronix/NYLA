import { defineCommand, type CommandPageData } from '@quixotic_mnemonics/swastik';
import { answer } from './nyla-status.js';
import { repository, serviceFor, settingsFor } from '../lib/runtime.js';
import { guildIdOf, type CommandInteractionLike } from './interaction.js';

interface RoleHolder {
  readonly id: string;
  readonly roles?: { remove?(roleId: string): Promise<unknown> };
}

interface ResetInteraction extends CommandInteractionLike {
  readonly options: CommandInteractionLike['options'] & {
    getMember?(name: string): RoleHolder | null;
    getUser?(name: string): { readonly id: string } | null;
  };
}

export const nylaResetCommand = defineCommand({
  name: 'nyla-reset',
  description: 'Reset a member’s heat and lift their mute',
  pages: ['nyla-reset'],
  guildOnly: true,
  ephemeral: true,
  // Every NYLA command answers with its own Components V2 message, and the host answers that with
  // `editReply` — which needs an acknowledged interaction. Without this the reply is never deferred and
  // the edit throws "the reply to this interaction has not been sent or deferred".
  requiresDefer: true,
  permissions: { rbac: 'ADMIN' },
  options: [
    {
      name: 'member',
      description: 'The member whose heat is reset',
      type: 6,
      required: true,
    },
  ],
  execute: async (rawInteraction, context): Promise<CommandPageData> => {
    const interaction = rawInteraction as unknown as ResetInteraction;
    const guildId = guildIdOf(interaction) ?? context.identity.guildId ?? null;
    if (guildId === null) return answer('nyla-reset', ['NYLA works in a guild only.']);
    if (repository() === undefined) {
      return answer('nyla-reset', [
        '**NYLA has no database access in this deployment.**',
        'The deployment must grant it: `MODULE_SQL_GRANTS` must include `nyla`.',
      ]);
    }

    const target = (interaction.options.getMember?.('member') ?? null) as RoleHolder | null;
    const targetId = target?.id ?? interaction.options.getUser?.('member')?.id ?? null;
    if (targetId === null) return answer('nyla-reset', ['No member was given.']);

    const settings = await settingsFor(guildId, context.config);
    const service = serviceFor(settings);
    if (service === undefined) return answer('nyla-reset', ['NYLA could not reach its tables.']);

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

    return answer('nyla-reset', [
      `**NYLA — reset <@${targetId}>**`,
      `Heat ${before.heat} → 0 · violations ${before.violations} → 0`,
      settings.muteRoleId === null
        ? 'No mute role is set, so no role was lifted.'
        : roleLifted
          ? `Mute role <@&${settings.muteRoleId}> removed.`
          : `Mute role <@&${settings.muteRoleId}> was not removed — check NYLA’s role position, or that the member holds it.`,
    ]);
  },
});
