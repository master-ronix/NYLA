import { defineCommand, type CommandPageData } from '@quixotic_mnemonics/swastik';
import { answer } from './nyla-status.js';
import { repository, serviceFor, settingsFor } from '../lib/runtime.js';
import { guildIdOf, stringOf, type CommandInteractionLike } from './interaction.js';

const TIERS = ['softword', 'badword', 'banword', 'whitelist', 'regex'] as const;

export const nylaWordlistCommand = defineCommand({
  name: 'nyla-wordlist',
  description: 'Add or remove a word from a tier, or the whitelist',
  pages: ['nyla-wordlist'],
  guildOnly: true,
  ephemeral: true,
  // Every NYLA command answers with its own Components V2 message, and the host answers that with
  // `editReply` — which needs an acknowledged interaction. Without this the reply is never deferred and
  // the edit throws "the reply to this interaction has not been sent or deferred".
  requiresDefer: true,
  permissions: { rbac: 'ADMIN' },
  options: [
    {
      name: 'tier',
      description: 'softword, badword, banword, whitelist or regex',
      type: 3,
      required: true,
    },
    {
      name: 'word',
      description: 'The word (or regular expression) to add or remove',
      type: 3,
      required: true,
    },
  ],
  execute: async (rawInteraction, context): Promise<CommandPageData> => {
    const interaction = rawInteraction as unknown as CommandInteractionLike;
    const guildId = guildIdOf(interaction) ?? context.identity.guildId ?? null;
    if (guildId === null) return answer('nyla-wordlist', ['NYLA works in a guild only.']);
    if (repository() === undefined) {
      return answer('nyla-wordlist', [
        '**NYLA has no database access in this deployment.**',
        'The deployment must grant it: `MODULE_SQL_GRANTS` must include `nyla`.',
      ]);
    }

    const tier = stringOf(interaction, 'tier')?.toLowerCase() ?? null;
    const word = stringOf(interaction, 'word');
    if (tier === null || word === null) {
      return answer('nyla-wordlist', ['Both `tier` and `word` are required.']);
    }
    if (!(TIERS as readonly string[]).includes(tier)) {
      return answer('nyla-wordlist', [
        `\`${tier}\` is not a tier. Use one of: ${TIERS.join(', ')}.`,
      ]);
    }

    const settings = await settingsFor(guildId, context.config);
    const service = serviceFor(settings);
    if (service === undefined) return answer('nyla-wordlist', ['NYLA could not reach its tables.']);

    const outcome = await service.toggleWord(guildId, tier, word);
    if (outcome === 'invalid-word') {
      return answer('nyla-wordlist', [
        `\`${word}\` was refused: a word must be 1–200 characters${tier === 'regex' ? ', and a regular expression must compile' : ''}.`,
      ]);
    }
    const lists = await service.lists(guildId);
    const counts = `softword ${lists.softword.length} · badword ${lists.badword.length} · banword ${lists.banword.length} · whitelist ${lists.whitelist.length} · regex ${lists.regex.length}`;
    return answer('nyla-wordlist', [
      outcome === 'added'
        ? `**Added** \`${word}\` to **${tier}**.`
        : `**Removed** \`${word}\` from **${tier}**.`,
      counts,
    ]);
  },
});
