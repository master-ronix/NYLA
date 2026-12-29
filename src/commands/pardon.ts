import { defineCommand, type CommandPageData } from '@quixotic_mnemonics/swastik';
import { heatStore, serviceFor, settingsFor } from '../lib/runtime.js';
import { notice } from '../lib/discord.js';
import { guildIdOf, type CommandInteractionLike } from './interaction.js';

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

/**
 * The answer is the module's OWN Components V2 message, not a rendered page.
 *
 * The renderer's frame keeps the module banner on a private card and drops only the band and the footer —
 * so an ephemeral page comes back wearing the notice grammar plus a banner, which is not the notice
 * grammar. `CommandPageData.message` is the sanctioned route for a module that builds its own private
 * surface: the renderer inspects it (Components V2 flag, allowed component types, no embed) and sends it
 * as it is.
 */
const say = (lines: readonly string[]): CommandPageData => ({
  page: 'pardon',
  data: {},
  message: notice(lines, undefined, { ephemeral: true }),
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
    if (guildId === null) return say(['**NYLA works in a guild only.**']);
    if (heatStore() === undefined) {
      return say([
        '**NYLA has no store in this deployment.**',
        '-# Neither `MODULE_SQL_GRANTS` (SQL) nor its own config namespace is available.',
      ]);
    }

    const target = (interaction.options.getMember?.('member') ?? null) as RoleHolder | null;
    const targetId = target?.id ?? interaction.options.getUser?.('member')?.id ?? null;
    if (targetId === null) return say(['**No member was given.**']);

    const settings = await settingsFor(guildId, context.config);
    const service = serviceFor(settings);
    if (service === undefined) return say(['**NYLA could not reach its store.**']);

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

    return say([
      `**Pardon** · <@${targetId}>`,
      `-# Heat ${before.heat} → 0 · violations ${before.violations} → 0`,
      // THE STRIKES STAY (2026-12-29): a pardon clears the heat and lifts the quarantine, never the
      // report strikes — the next strike quarantines the member for good again.
      `-# Strikes ${before.strikes} — kept on the record${before.permanent ? ' (the permanent quarantine is lifted)' : ''}`,
      settings.muteRoleId === null
        ? '-# No quarantine role is set, so no role was lifted.'
        : roleLifted
          ? `-# Quarantine role <@&${settings.muteRoleId}> removed.`
          : `-# Quarantine role <@&${settings.muteRoleId}> was not removed — check NYLA’s role position, or that the member holds it.`,
    ]);
  },
});
