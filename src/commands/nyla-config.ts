import { defineCommand, type CommandPageData } from '@quixotic_mnemonics/swastik';
import { answer } from './nyla-status.js';
import { configSurface, settingsFor } from '../lib/runtime.js';
import { booleanOf, channelIdOf, guildIdOf, integerOf, roleIdOf, stringOf, type CommandInteractionLike } from './interaction.js';

export const nylaConfigCommand = defineCommand({
  name: 'nyla-config',
  description: 'Set the mute role, the log surface and the heat thresholds',
  pages: ['nyla-config'],
  guildOnly: true,
  ephemeral: true,
  // Every NYLA command answers with its own Components V2 message, and the host answers that with
  // `editReply` — which needs an acknowledged interaction. Without this the reply is never deferred and
  // the edit throws "the reply to this interaction has not been sent or deferred".
  requiresDefer: true,
  permissions: { rbac: 'ADMIN' },
  options: [
    { name: 'mute-role', description: 'Role NYLA gives a muted member', type: 8, required: false },
    { name: 'log-channel', description: 'Channel NYLA logs a violation to', type: 7, required: false },
    { name: 'log-webhook', description: 'Webhook URL NYLA posts a violation to', type: 3, required: false },
    { name: 'mute-threshold', description: 'Mute when heat rises above this', type: 4, required: false },
    { name: 'unmute-threshold', description: 'Release the mute at or below this', type: 4, required: false },
    { name: 'warn-member', description: 'Tell the member when a word is flagged', type: 5, required: false },
  ],
  execute: async (rawInteraction, context): Promise<CommandPageData> => {
    const interaction = rawInteraction as unknown as CommandInteractionLike;
    const guildId = guildIdOf(interaction) ?? context.identity.guildId ?? null;
    if (guildId === null) return answer('nyla-config', ['NYLA works in a guild only.']);

    const surface = configSurface();
    if (surface === undefined) {
      return answer('nyla-config', [
        '**NYLA cannot write its configuration in this deployment.**',
        'The host granted no config writer, so every change would be a display.',
      ]);
    }

    const patch: Record<string, unknown> = {};
    const muteRole = roleIdOf(interaction, 'mute-role');
    if (muteRole !== null) patch['muteRoleId'] = muteRole;
    const logChannel = channelIdOf(interaction, 'log-channel');
    if (logChannel !== null) patch['logChannelId'] = logChannel;
    const logWebhook = stringOf(interaction, 'log-webhook');
    if (logWebhook !== null) patch['logWebhookUrl'] = logWebhook;
    const muteThreshold = integerOf(interaction, 'mute-threshold');
    if (muteThreshold !== null) patch['muteThreshold'] = muteThreshold;
    const unmuteThreshold = integerOf(interaction, 'unmute-threshold');
    if (unmuteThreshold !== null) patch['unmuteThreshold'] = unmuteThreshold;
    const warnMember = booleanOf(interaction, 'warn-member');
    if (warnMember !== null) patch['warnMember'] = warnMember;

    if (Object.keys(patch).length === 0) {
      const current = await settingsFor(guildId, context.config);
      return answer('nyla-config', [
        '**NYLA — current configuration**',
        `mute role: ${current.muteRoleId === null ? 'none' : `<@&${current.muteRoleId}>`} · log channel: ${current.logChannelId === null ? 'none' : `<#${current.logChannelId}>`} · webhook: ${current.logWebhookUrl === null ? 'none' : 'set'}`,
        `mute above ${current.muteThreshold} · release at ${current.unmuteThreshold} or below · decay ${current.decayPerHour}/hour · warn member: ${current.warnMember ? 'yes' : 'no'}`,
        'Set any of them by passing the option.',
      ]);
    }

    const before = await settingsFor(guildId, context.config);
    await surface.write(guildId, patch);
    const after = await settingsFor(guildId, context.config);

    const lines = ['**NYLA — configuration saved.**', `keys written: ${Object.keys(patch).join(', ')}`];
    if (after.unmuteThreshold >= after.muteThreshold) {
      lines.push(
        `**Warning:** the release threshold (${after.unmuteThreshold}) is not below the mute threshold (${after.muteThreshold}), so a member is muted and released by the same comparison.`,
      );
    }
    if (before.muteRoleId !== after.muteRoleId && after.muteRoleId !== null) {
      lines.push(`Mute role is now <@&${after.muteRoleId}>. NYLA must sit above it in the role list.`);
    }
    if (after.logWebhookUrl !== null) {
      lines.push('A webhook URL is stored in this guild’s config — treat it as a secret.');
    }
    return answer('nyla-config', lines);
  },
});
