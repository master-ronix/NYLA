/**
 * The four page surfaces.
 *
 * A command that returns its own `message` short-circuits the page render, and every NYLA command does —
 * so these are the surfaces a member reaches when the host renders the declared page directly (the
 * dashboard, a re-render, a page opened without a command). They read what they show; none of them returns
 * a fixed sentence.
 */
import { definePage, type ModulePageContext } from '@quixotic_mnemonics/swastik';
import { repository, serviceFor, settingsFor } from '../lib/runtime.js';
import { DEFAULT_SETTINGS } from '../config.js';

export interface PageBody {
  readonly title: string;
  readonly lines: readonly string[];
}

const NO_DATABASE: PageBody = {
  title: 'NYLA',
  lines: [
    'This deployment granted NYLA no database access.',
    'MODULE_SQL_GRANTS must include `nyla` for the heat ledger and the word lists to be readable.',
  ],
};

async function body(context: ModulePageContext, build: (guildId: string) => Promise<PageBody>): Promise<PageBody> {
  if (context.guildId === null) return { title: 'NYLA', lines: ['NYLA works in a guild only.'] };
  if (repository() === undefined) return NO_DATABASE;
  try {
    return await build(context.guildId);
  } catch (err) {
    return {
      title: 'NYLA',
      lines: [`NYLA could not read this guild’s state: ${err instanceof Error ? err.message : String(err)}`],
    };
  }
}

export const nylaStatusPage = definePage({
  id: 'nyla-status',
  render: async (context) =>
    await body(context, async (guildId) => {
      const settings = await settingsFor(guildId, DEFAULT_SETTINGS as unknown as Record<string, unknown>);
      const service = serviceFor(settings);
      const lists = service === undefined ? undefined : await service.lists(guildId);
      const lines = [
        'Heat accrues per violation and decays hourly.',
        'A member is muted above the threshold and released only below the lower one.',
        `Mute above ${settings.muteThreshold} · release at ${settings.unmuteThreshold} or below · decay ${settings.decayPerHour}/hour.`,
        `Weights: soft ${settings.softHeat} · bad ${settings.badHeat} · ban ${settings.banHeat} · regex ${settings.regexHeat} · nickname ${settings.nicknameHeat}.`,
        settings.muteRoleId === null
          ? 'No mute role is set — `/nyla-config mute-role:@role` enables muting.'
          : `Mute role: <@&${settings.muteRoleId}>.`,
        lists === undefined
          ? 'Word lists are unreadable.'
          : `Word lists: ${lists.softword.length} soft · ${lists.badword.length} bad · ${lists.banword.length} ban · ${lists.whitelist.length} whitelisted · ${lists.regex.length} regex.`,
      ];
      return { title: 'NYLA — status', lines };
    }),
});

export const nylaResetPage = definePage({
  id: 'nyla-reset',
  render: async (context) =>
    await body(context, async (guildId) => {
      const settings = await settingsFor(guildId, DEFAULT_SETTINGS as unknown as Record<string, unknown>);
      return {
        title: 'NYLA — reset',
        lines: [
          '`/nyla-reset member:@member` sets a member’s heat and violations to zero and lifts the mute role.',
          settings.muteRoleId === null
            ? 'No mute role is configured, so there is no role to lift.'
            : `The mute role is <@&${settings.muteRoleId}>.`,
        ],
      };
    }),
});

export const nylaWordlistPage = definePage({
  id: 'nyla-wordlist',
  render: async (context) =>
    await body(context, async (guildId) => {
      const settings = await settingsFor(guildId, DEFAULT_SETTINGS as unknown as Record<string, unknown>);
      const service = serviceFor(settings);
      if (service === undefined) return NO_DATABASE;
      const lists = await service.lists(guildId);
      const preview = (words: readonly string[]): string =>
        words.length === 0 ? '(empty)' : words.slice(0, 10).join(', ') + (words.length > 10 ? ', …' : '');
      return {
        title: 'NYLA — word lists',
        lines: [
          'The word lists belong to this guild. NYLA ships none of its own.',
          `softword (${lists.softword.length}): ${preview(lists.softword)}`,
          `badword (${lists.badword.length}): ${preview(lists.badword)}`,
          `banword (${lists.banword.length}): ${preview(lists.banword)}`,
          `whitelist (${lists.whitelist.length}): ${preview(lists.whitelist)}`,
          `regex (${lists.regex.length}): ${preview(lists.regex)}`,
        ],
      };
    }),
});

export const nylaConfigPage = definePage({
  id: 'nyla-config',
  render: async (context) =>
    await body(context, async (guildId) => {
      const settings = await settingsFor(guildId, DEFAULT_SETTINGS as unknown as Record<string, unknown>);
      return {
        title: 'NYLA — configuration',
        lines: [
          `Mute role: ${settings.muteRoleId === null ? 'none' : `<@&${settings.muteRoleId}>`}`,
          `Log channel: ${settings.logChannelId === null ? 'none' : `<#${settings.logChannelId}>`} · webhook: ${settings.logWebhookUrl === null ? 'none' : 'set'}`,
          `Mute above ${settings.muteThreshold} · release at ${settings.unmuteThreshold} or below · decay ${settings.decayPerHour}/hour`,
          `Delete a message on: bad word ${settings.deleteOnBadWord ? 'yes' : 'no'} · ban word ${settings.deleteOnBanWord ? 'yes' : 'no'} · regex ${settings.deleteOnRegex ? 'yes' : 'no'}`,
          `Warn the member: ${settings.warnMember ? 'yes' : 'no'}`,
        ],
      };
    }),
});
