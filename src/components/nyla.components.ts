/**
 * NYLA's controls.
 *
 * Every customId carries the invoker as its FIRST segment after the prefix — `nyla:roleopen:<userId>:` —
 * because the component adapter reads `params[0]` as the invoker and refuses a control whose id names
 * somebody else. A modal's `custom_id` is routed by the same prefix, so the `:save:` prefix answers the form
 * its `:open:` sibling opened.
 *
 * The prefixes are flat and none is a prefix of another, because the registry resolves by `startsWith` and
 * the first match wins.
 */
import { textInputModal } from '@quixotic_mnemonics/swastik';
import { readDeletePayload, tierBlocks, tierByCode, tierOf, wordguardBlocks } from '../wordguard/blocks.js';
import { parseInteger, parseRoleId, parseWebhookUrl, parseWord } from '../wordguard/inputs.js';
import { configSurface, heatStore, settingsFor } from '../lib/runtime.js';
import type { NylaSettings } from '../config.js';

export interface NylaInvocation {
  readonly customId: string;
  readonly params: readonly string[];
  readonly invokerId?: string;
  readonly guildId?: string;
  readonly fields?: Readonly<Record<string, string>>;
}

export interface NylaComponentHandler {
  readonly customIdPrefix: string;
  readonly ack?: 'update' | 'ephemeral' | 'none';
  readonly permissions?: { readonly rbac?: 'RESTRICTED' | 'MEMBER' | 'HELPER' | 'MOD' | 'ADMIN' | 'OWNER' };
  readonly deniedReason?: string;
  readonly build: (invocation: NylaInvocation) => Promise<unknown>;
}

const ADMIN = { rbac: 'ADMIN' } as const;
const DENIED = 'Configuring NYLA needs Administrator.';

const blocks = (b: readonly unknown[]) => ({ blocks: b });
const notice = (line: string) => ({ notice: line });

const invokerOf = (inv: NylaInvocation): string => inv.invokerId ?? inv.params[0] ?? '';

/** The guild's settings, read fresh — a control always renders what is stored now, never what it read before. */
async function settingsOf(guildId: string): Promise<NylaSettings> {
  return settingsFor(guildId);
}

async function writePatch(guildId: string, patch: Record<string, unknown>): Promise<string | null> {
  const surface = configSurface();
  if (surface === undefined) return 'This deployment granted NYLA no config writer, so nothing can be saved.';
  try {
    await surface.write(guildId, patch);
    return null;
  } catch (err) {
    return `NYLA could not save that: ${err instanceof Error ? err.message : String(err)}`;
  }
}

async function wordguard(guildId: string, invokerId: string): Promise<unknown> {
  return blocks(wordguardBlocks(await settingsOf(guildId), { invokerId }));
}

async function tierPanel(
  guildId: string,
  tierId: string,
  page: number,
  invokerId: string,
): Promise<unknown> {
  const tier = tierOf(tierId);
  if (tier === undefined) return notice('That control names no word list.');
  const repo = heatStore();
  if (repo === undefined) {
    return notice('NYLA has no store in this deployment — neither the SQL grant (`MODULE_SQL_GRANTS`) nor its own config namespace is available.');
  }
  const lists = await repo.words(guildId);
  return blocks(tierBlocks(tier, lists[tier.id], page, { invokerId }));
}

export const nylaComponents: readonly NylaComponentHandler[] = [
  // ── quarantine role ───────────────────────────────────────────────────────
  {
    customIdPrefix: 'nyla:rolesave:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      const roleId = parseRoleId(inv.fields?.['role']);
      if (roleId === null) {
        return notice(
          'That is not a role id. Paste the role’s id, or its mention — right-click the role and Copy ID.',
        );
      }
      const failure = await writePatch(guildId, { muteRoleId: roleId });
      if (failure !== null) return notice(failure);
      return await wordguard(guildId, invoker);
    },
  },
  {
    customIdPrefix: 'nyla:roleopen:',
    ack: 'none',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) =>
      textInputModal(`nyla:rolesave:${invokerOf(inv)}:`, 'Quarantine role', {
        customId: 'role',
        label: 'Role id or mention',
        placeholder: '123456789012345678 or <@&123456789012345678>',
        style: 'short',
        required: true,
        maxLength: 40,
      }),
  },

  // ── log webhook ───────────────────────────────────────────────────────────
  {
    customIdPrefix: 'nyla:hooksave:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      const url = parseWebhookUrl(inv.fields?.['url']);
      if (url === null) {
        return notice(
          'That is not a channel webhook URL. It looks like `https://discord.com/api/webhooks/<id>/<token>` — Channel settings → Integrations → Webhooks → Copy Webhook URL.',
        );
      }
      const failure = await writePatch(guildId, { logWebhookUrl: url });
      if (failure !== null) return notice(failure);
      return await wordguard(guildId, invoker);
    },
  },
  {
    customIdPrefix: 'nyla:hookopen:',
    ack: 'none',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) =>
      textInputModal(`nyla:hooksave:${invokerOf(inv)}:`, 'Log webhook', {
        customId: 'url',
        label: 'Discord channel webhook URL',
        placeholder: 'https://discord.com/api/webhooks/…',
        style: 'short',
        required: true,
        maxLength: 200,
      }),
  },

  // ── quarantine threshold ──────────────────────────────────────────────────
  {
    customIdPrefix: 'nyla:limitsave:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      const value = parseInteger(inv.fields?.['threshold'], 1, 1000);
      if (value === null) return notice('The threshold is a whole number from 1 to 1000.');
      const current = await settingsOf(guildId);
      if (value <= current.unmuteThreshold) {
        return notice(
          `The threshold must be above the release value (${current.unmuteThreshold}), or a member is quarantined and released by the same comparison.`,
        );
      }
      const failure = await writePatch(guildId, { muteThreshold: value });
      if (failure !== null) return notice(failure);
      return await wordguard(guildId, invoker);
    },
  },
  {
    customIdPrefix: 'nyla:limitopen:',
    ack: 'none',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) =>
      textInputModal(`nyla:limitsave:${invokerOf(inv)}:`, 'Quarantine threshold', {
        customId: 'threshold',
        label: 'Heat at which a member is quarantined',
        placeholder: '50',
        style: 'short',
        required: true,
        maxLength: 4,
      }),
  },

  // ── cooldown ──────────────────────────────────────────────────────────────
  {
    customIdPrefix: 'nyla:coolsave:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      const value = parseInteger(inv.fields?.['decay'], 0, 1000);
      if (value === null) return notice('The cooldown is a whole number of heat per hour, 0 to 1000.');
      const failure = await writePatch(guildId, { decayPerHour: value });
      if (failure !== null) return notice(failure);
      return await wordguard(guildId, invoker);
    },
  },
  {
    customIdPrefix: 'nyla:coolopen:',
    ack: 'none',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) =>
      textInputModal(`nyla:coolsave:${invokerOf(inv)}:`, 'Heat cooldown', {
        customId: 'decay',
        label: 'Heat a member loses each hour',
        placeholder: '5',
        style: 'short',
        required: true,
        maxLength: 4,
      }),
  },

  // ── the warning toggle ────────────────────────────────────────────────────
  {
    customIdPrefix: 'nyla:warn:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      const current = await settingsOf(guildId);
      const failure = await writePatch(guildId, { warnMember: !current.warnMember });
      if (failure !== null) return notice(failure);
      return await wordguard(guildId, invoker);
    },
  },

  // ── word lists ────────────────────────────────────────────────────────────
  {
    customIdPrefix: 'nyla:addsave:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      const tierId = inv.params[1] ?? '';
      const page = Number(inv.params[2] ?? '0');
      if (guildId === '') return notice('NYLA works in a guild only.');
      const tier = tierOf(tierId);
      if (tier === undefined) return notice('That control names no word list.');
      const word = parseWord(inv.fields?.['word'], tier.id);
      if (word === null) {
        return notice(
          tier.id === 'banword'
            ? 'A ban word is one word, 1 to 60 characters, with no spaces.'
            : 'A word is 1 to 60 characters.',
        );
      }
      const repo = heatStore();
      if (repo === undefined) {
        return notice('NYLA has no store in this deployment — neither the SQL grant (`MODULE_SQL_GRANTS`) nor its own config namespace is available.');
      }
      if (await repo.hasWord(guildId, tier.id, word)) {
        return notice(`\`${word}\` is already in ${tier.label.toLowerCase()}.`);
      }
      await repo.addWord(guildId, tier.id, word);
      return await tierPanel(guildId, tier.id, Number.isFinite(page) ? page : 0, invoker);
    },
  },
  {
    customIdPrefix: 'nyla:addopen:',
    ack: 'none',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const invoker = invokerOf(inv);
      const tier = tierOf(inv.params[1] ?? '');
      const page = inv.params[2] ?? '0';
      if (tier === undefined) return notice('That control names no word list.');
      return textInputModal(`nyla:addsave:${invoker}:${tier.id}:${page}`, `Add a ${tier.noun}`, {
        customId: 'word',
        label: 'Word to add',
        placeholder: tier.id === 'banword' ? 'one word, no spaces' : 'e.g. example',
        style: 'short',
        required: true,
        maxLength: 60,
      });
    },
  },
  {
    customIdPrefix: 'nyla:del:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      const head = inv.params[1] ?? '';
      const payload = inv.params[2] ?? '';
      if (guildId === '') return notice('NYLA works in a guild only.');
      const tier = tierByCode(head.charAt(0));
      const page = Number(head.slice(1));
      if (tier === undefined || !Number.isFinite(page)) return notice('That control names no word list.');
      const repo = heatStore();
      if (repo === undefined) {
        return notice('NYLA has no store in this deployment — neither the SQL grant (`MODULE_SQL_GRANTS`) nor its own config namespace is available.');
      }
      const lists = await repo.words(guildId);
      const word = readDeletePayload(payload, lists[tier.id]);
      if (word === null) return notice('That word is no longer on the list — reopen the panel.');
      await repo.removeWord(guildId, tier.id, word);
      return await tierPanel(guildId, tier.id, page, invoker);
    },
  },
  {
    customIdPrefix: 'nyla:page:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      const tierId = inv.params[1] ?? '';
      const page = Number(inv.params[2] ?? '0');
      if (guildId === '') return notice('NYLA works in a guild only.');
      return await tierPanel(guildId, tierId, Number.isFinite(page) ? page : 0, invoker);
    },
  },
];
