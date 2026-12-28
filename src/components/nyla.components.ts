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
 *
 * A REFUSAL ON A PUBLIC PANEL IS A BLOCK, NOT A NOTICE.
 *
 * `{ notice }` renders through the renderer's NOTICE grammar — no identity band, no footer, compact text —
 * and the adapter delivers it with `editReply`, so it REPLACES the public panel with a private-grammar card
 * that still carries the module banner. A panel that an admin is working in must not turn into that when a
 * typo is refused: the answer is the panel, unchanged, with one line saying what was wrong.
 */
import { textInputModal, type ModalPayload } from '@quixotic_mnemonics/swastik';
import {
  aiReviewBlocks,
  readDeletePayload,
  tierBlocks,
  tierByCode,
  tierOf,
  wordguardBlocks,
  type RenderBlock,
} from '../wordguard/blocks.js';
import { parseChannelId, parseInteger, parseRoleId, parseWebhookUrl, parseWord } from '../wordguard/inputs.js';
import { configSurface, heatStore, serviceFor, settingsFor } from '../lib/runtime.js';
import { auditCard } from '../services/moderation.js';
import {
  addRole,
  deleteMessageOutcome,
  framed,
  memberOf,
  sendDirect,
  type GuildLike,
} from '../lib/discord.js';
import type { NylaSettings } from '../config.js';
import { REASON_MIN_LENGTH, fileReport } from '../commands/report.js';

export interface NylaInvocation {
  readonly customId: string;
  readonly params: readonly string[];
  readonly invokerId?: string;
  readonly guildId?: string;
  readonly fields?: Readonly<Record<string, string>>;
  /** The member who PRESSED the control — not the member the control is bound to (see `invokerBound`). */
  readonly userId?: string;
  /** The guild the press happened in — a review decision adds a role or deletes a message through it. */
  readonly guild?: unknown;
}

export interface NylaComponentHandler {
  readonly customIdPrefix: string;
  readonly ack?: 'update' | 'ephemeral' | 'none';
  readonly permissions?: { readonly rbac?: 'RESTRICTED' | 'MEMBER' | 'HELPER' | 'MOD' | 'ADMIN' | 'OWNER' };
  readonly deniedReason?: string;
  /**
   * False for a SHARED control: one card any administrator may act on (the review card), whose customId
   * names the reporter rather than the presser. The host's invoker re-check runs only for a control that
   * encodes an invoker binding (§20.2), and this handler's own `permissions.rbac` is then the gate (§20.3).
   */
  readonly invokerBound?: boolean;
  readonly build: (invocation: NylaInvocation) => Promise<unknown>;
}

const ADMIN = { rbac: 'ADMIN' } as const;
const DENIED = 'Configuring NYLA needs Administrator.';

const blocks = (b: readonly unknown[]) => ({ blocks: b });
const notice = (line: string) => ({ notice: line });

const invokerOf = (inv: NylaInvocation): string => inv.invokerId ?? inv.params[0] ?? '';

const NO_STORE =
  'NYLA has no store in this deployment — neither the SQL grant (`MODULE_SQL_GRANTS`) nor its own config namespace is available.';

/** The guild's settings, read fresh — a control always renders what is stored now. */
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

/** The wordguard panel, with one line of answer above it when a control was refused. */
async function wordguard(guildId: string, invokerId: string, error?: string): Promise<unknown> {
  const panel = wordguardBlocks(await settingsOf(guildId), { invokerId });
  const lead: RenderBlock[] = error === undefined ? [] : [{ kind: 'text', content: `**${error}**` }];
  return blocks([...lead, ...panel]);
}

/** The AI review & audit panel, with the same leading answer when a control was refused. */
async function aiPanel(guildId: string, invokerId: string, error?: string): Promise<unknown> {
  const panel = aiReviewBlocks(await settingsOf(guildId), { invokerId });
  const lead: RenderBlock[] = error === undefined ? [] : [{ kind: 'text', content: `**${error}**` }];
  return blocks([...lead, ...panel]);
}

/** One page of a word list, with the same leading answer when a control was refused. */
async function tierPanel(
  guildId: string,
  tierId: string,
  page: number,
  invokerId: string,
  error?: string,
): Promise<unknown> {
  const tier = tierOf(tierId);
  if (tier === undefined) return notice('That control names no word list.');
  const store = heatStore();
  if (store === undefined) return blocks([{ kind: 'text', content: `**${NO_STORE}**` }]);
  const lists = await store.words(guildId);
  const panel = tierBlocks(tier, lists[tier.id], page, { invokerId });
  const lead: RenderBlock[] = error === undefined ? [] : [{ kind: 'text', content: `**${error}**` }];
  return blocks([...lead, ...panel]);
}

/** What the guild's log surface is told about a change a control just made. */
async function audit(
  guildId: string,
  title: string,
  lines: readonly string[],
  guild?: unknown,
): Promise<void> {
  const settings = await settingsOf(guildId);
  await auditCard(settings, title, lines, guild);
}

/**
 * The quarantine-role form: a ROLE DROPDOWN, not a typed id.
 *
 * A select cannot go in an action row inside a modal — Discord answers 50035 and refuses the whole form —
 * so the modal API's only placement for one is a LABEL (type 18) whose child is `component`, singular. The
 * renderer's modal validator accepts exactly that shape (UR-20261216-293), and the modal-submit reader
 * falls back to the select's own `values` when `getTextInputValue` throws, so the picked role id arrives in
 * `fields.role` like any text input would.
 */
function roleSelectModal(customId: string): ModalPayload {
  return {
    custom_id: customId,
    title: 'Quarantine role',
    components: [
      // The pinned SDK (@quixotic_mnemonics/swastik@0.1.0) predates the LABEL row — its `ModalComponent`
      // union carries only the action-row shape, added-to on 2026-12-16 (UR-20261216-293). The runtime
      // accepts the label; the type is widened here, in one place, rather than the control being downgraded
      // to a typed role id.
      {
        type: 18,
        label: 'Quarantine role',
        description: 'The role NYLA gives a member whose heat crosses the threshold',
        component: {
          // ROLE SELECT is Discord type 6 (CHANNEL SELECT is 8). This was 8 — a channel dropdown — so
          // the quarantine role form listed channels and saved a channel id as the role id.
          type: 6,
          custom_id: 'role',
          placeholder: 'Pick a role',
          required: true,
          min_values: 1,
          max_values: 1,
        },
      } as unknown as ModalPayload['components'][number],
    ],
  };
}

/** The review channel form: a channel dropdown, in the same LABEL row the role form uses. */
function channelSelectModal(
  customId: string,
  title = 'Review channel',
  label = 'Review channel',
  description = 'Where /Report forwards a reported message, with the Punish / Warn / Ignore controls',
): ModalPayload {
  return {
    custom_id: customId,
    title,
    components: [
      {
        type: 18,
        label,
        description,
        component: {
          type: 8,
          custom_id: 'channel',
          placeholder: 'Pick a channel',
          required: true,
          min_values: 1,
          max_values: 1,
        },
      } as unknown as ModalPayload['components'][number],
    ],
  };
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
        return await wordguard(
          guildId,
          invoker,
          'That is not a role id — paste the role’s id or its mention (right-click the role → Copy ID).',
        );
      }
      const failure = await writePatch(guildId, { muteRoleId: roleId });
      if (failure !== null) return await wordguard(guildId, invoker, failure);
      await audit(guildId, 'NYLA · quarantine role', [
        `**Role** · <@&${roleId}>`,
        `-# by <@${invoker}>`,
      ]);
      return await wordguard(guildId, invoker);
    },
  },
  {
    customIdPrefix: 'nyla:roleopen:',
    ack: 'none',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => roleSelectModal(`nyla:rolesave:${invokerOf(inv)}:`),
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
        return await wordguard(
          guildId,
          invoker,
          'That is not a channel webhook URL — Channel settings → Integrations → Webhooks → Copy Webhook URL.',
        );
      }
      const failure = await writePatch(guildId, { logWebhookUrl: url });
      if (failure !== null) return await wordguard(guildId, invoker, failure);
      await audit(guildId, 'NYLA · log webhook', [
        `**Webhook** · set`,
        `-# by <@${invoker}>`,
      ]);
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
      if (value === null) return await wordguard(guildId, invoker, 'The threshold is a whole number, 1 to 1000.');
      const current = await settingsOf(guildId);
      if (value <= current.unmuteThreshold) {
        return await wordguard(
          guildId,
          invoker,
          `The threshold must be above the release value (${current.unmuteThreshold}).`,
        );
      }
      const failure = await writePatch(guildId, { muteThreshold: value });
      if (failure !== null) return await wordguard(guildId, invoker, failure);
      await audit(guildId, 'NYLA · threshold', [
        `**Quarantines above** · ${value}`,
        `-# by <@${invoker}>`,
      ]);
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
      if (value === null) {
        return await wordguard(guildId, invoker, 'The cooldown is a whole number of heat per hour, 0 to 1000.');
      }
      const failure = await writePatch(guildId, { decayPerHour: value });
      if (failure !== null) return await wordguard(guildId, invoker, failure);
      await audit(guildId, 'NYLA · cooldown', [
        `**Heat lost each hour** · ${value}`,
        `-# by <@${invoker}>`,
      ]);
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
      if (failure !== null) return await wordguard(guildId, invoker, failure);
      await audit(guildId, 'NYLA · warning', [
        `**Warn the member** · ${!current.warnMember ? 'on' : 'off'}`,
        `-# by <@${invoker}>`,
      ]);
      return await wordguard(guildId, invoker);
    },
  },

  // ── the AI review toggle (2026-12-29) ─────────────────────────────────────
  {
    customIdPrefix: 'nyla:ai:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      const current = await settingsOf(guildId);
      const failure = await writePatch(guildId, { aiReviewEnabled: !current.aiReviewEnabled });
      if (failure !== null) return await aiPanel(guildId, invoker, failure);
      await audit(guildId, 'NYLA · AI review', [
        `**AI review** · ${!current.aiReviewEnabled ? 'on' : 'off'}`,
        `-# by <@${invoker}>`,
      ]);
      return await aiPanel(guildId, invoker);
    },
  },

  // ── the media scan toggle ────────────────────────────────────────────────
  {
    customIdPrefix: 'nyla:media:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      const current = await settingsOf(guildId);
      const failure = await writePatch(guildId, { aiMediaScan: !current.aiMediaScan });
      if (failure !== null) return await aiPanel(guildId, invoker, failure);
      await audit(guildId, 'NYLA · media scan', [
        `**Media scan** · ${!current.aiMediaScan ? 'on' : 'off'}`,
        `-# by <@${invoker}>`,
      ]);
      return await aiPanel(guildId, invoker);
    },
  },

  // ── the AI context depth ──────────────────────────────────────────────────
  {
    customIdPrefix: 'nyla:ctxsave:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      const value = parseInteger(inv.fields?.['depth'], 1, 25);
      if (value === null) {
        return await aiPanel(guildId, invoker, 'The AI context is a whole number of messages, 1 to 25.');
      }
      const failure = await writePatch(guildId, { aiContextMessages: value });
      if (failure !== null) return await aiPanel(guildId, invoker, failure);
      await audit(guildId, 'NYLA · AI context', [
        `**Messages each** · ${value}`,
        `-# by <@${invoker}>`,
      ]);
      return await aiPanel(guildId, invoker);
    },
  },
  {
    customIdPrefix: 'nyla:ctxopen:',
    ack: 'none',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) =>
      textInputModal(`nyla:ctxsave:${invokerOf(inv)}:`, 'AI context', {
        customId: 'depth',
        label: 'Messages per member',
        placeholder: '10',
        style: 'short',
        required: true,
        maxLength: 2,
      }),
  },

  // ── the mass report threshold ─────────────────────────────────────────────
  {
    customIdPrefix: 'nyla:masssave:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      const value = parseInteger(inv.fields?.['reports'], 0, 25);
      if (value === null) {
        return await aiPanel(guildId, invoker, 'The mass report threshold is a whole number, 0 to 25.');
      }
      const failure = await writePatch(guildId, { massReportThreshold: value });
      if (failure !== null) return await aiPanel(guildId, invoker, failure);
      await audit(guildId, 'NYLA · mass report', [
        value === 0 ? '**Mass report** · off' : `**Reports that delete** · ${value}`,
        `-# by <@${invoker}>`,
      ]);
      return await aiPanel(guildId, invoker);
    },
  },
  {
    customIdPrefix: 'nyla:massopen:',
    ack: 'none',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) =>
      textInputModal(`nyla:masssave:${invokerOf(inv)}:`, 'Mass report protection', {
        customId: 'reports',
        label: 'Reports that delete it (0 = off)',
        placeholder: '3',
        style: 'short',
        required: true,
        maxLength: 2,
      }),
  },

  // ── the audit channel ─────────────────────────────────────────────────────
  {
    customIdPrefix: 'nyla:auditsave:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      const channelId = parseChannelId(inv.fields?.['channel']);
      if (channelId === null) {
        return await aiPanel(guildId, invoker, 'That is not a channel id.');
      }
      const failure = await writePatch(guildId, { auditChannelId: channelId });
      if (failure !== null) return await aiPanel(guildId, invoker, failure);
      await audit(guildId, 'NYLA · audit channel', [
        `**Channel** · <#${channelId}>`,
        `-# by <@${invoker}>`,
      ]);
      return await aiPanel(guildId, invoker);
    },
  },
  {
    customIdPrefix: 'nyla:auditopen:',
    ack: 'none',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) =>
      channelSelectModal(
        `nyla:auditsave:${invokerOf(inv)}:`,
        'Audit channel',
        'Audit channel',
        'Where NYLA posts what a moderator did and what a setting changed',
      ),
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
        return await tierPanel(
          guildId,
          tier.id,
          Number.isFinite(page) ? page : 0,
          invoker,
          tier.id === 'banword'
            ? 'A ban word is one word, 1 to 60 characters, with no spaces.'
            : 'A word is 1 to 60 characters.',
        );
      }
      const store = heatStore();
      if (store === undefined) return blocks([{ kind: 'text', content: `**${NO_STORE}**` }]);
      if (await store.hasWord(guildId, tier.id, word)) {
        return await tierPanel(guildId, tier.id, 0, invoker, `\`${word}\` is already in ${tier.label.toLowerCase()}.`);
      }
      await store.addWord(guildId, tier.id, word);
      await audit(guildId, `NYLA · ${tier.noun} added`, [
        `**${tier.label}** · \`${word}\``,
        `-# by <@${invoker}>`,
      ]);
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
      const store = heatStore();
      if (store === undefined) return blocks([{ kind: 'text', content: `**${NO_STORE}**` }]);
      const lists = await store.words(guildId);
      const word = readDeletePayload(payload, lists[tier.id]);
      if (word === null) return await tierPanel(guildId, tier.id, page, invoker, 'That word is already gone.');
      await store.removeWord(guildId, tier.id, word);
      await audit(guildId, `NYLA · ${tier.noun} removed`, [
        `**${tier.label}** · \`${word}\``,
        `-# by <@${invoker}>`,
      ]);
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
  // ── the review channel ────────────────────────────────────────────────────
  {
    customIdPrefix: 'nyla:revsave:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      const channelId = parseChannelId(inv.fields?.['channel']);
      if (channelId === null) {
        return await wordguard(guildId, invoker, 'That is not a channel id.');
      }
      const failure = await writePatch(guildId, { reviewChannelId: channelId });
      if (failure !== null) return await wordguard(guildId, invoker, failure);
      await audit(guildId, 'NYLA · review channel', [
        `**Channel** · <#${channelId}>`,
        `-# by <@${invoker}>`,
      ]);
      return await wordguard(guildId, invoker);
    },
  },
  {
    customIdPrefix: 'nyla:revopen:',
    ack: 'none',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => channelSelectModal(`nyla:revsave:${invokerOf(inv)}:`),
  },

  // ── the AI review & audit panel (2026-12-29) ──────────────────────────────
  {
    customIdPrefix: 'nyla:aiopen:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      return await aiPanel(guildId, invoker);
    },
  },
  {
    customIdPrefix: 'nyla:back:',
    ack: 'update',
    permissions: ADMIN,
    deniedReason: DENIED,
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const invoker = invokerOf(inv);
      if (guildId === '') return notice('NYLA works in a guild only.');
      return await wordguard(guildId, invoker);
    },
  },

  // ── the report reason (2026-12-29) ────────────────────────────────────────
  {
    customIdPrefix: 'nyla:rreason:',
    ack: 'none',
    permissions: { rbac: 'MEMBER' },
    deniedReason: 'Only the member who reported can give the reason.',
    build: async (inv) => {
      const reporterId = inv.params[0] ?? invokerOf(inv);
      const authorId = inv.params[1] ?? '';
      const messageId = inv.params[2] ?? '';
      const channelId = inv.params[3] ?? '';
      return textInputModal(
        `nyla:rsave:${reporterId}:${authorId}:${messageId}:${channelId}`,
        'Report a message',
        {
          customId: 'reason',
          label: 'Why is this against the guidelines?',
          placeholder: 'One or two sentences…',
          style: 'paragraph',
          required: true,
          maxLength: 400,
        },
      );
    },
  },
  {
    customIdPrefix: 'nyla:rsave:',
    ack: 'update',
    permissions: { rbac: 'MEMBER' },
    deniedReason: 'Only the member who reported can give the reason.',
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const reporterId = invokerOf(inv);
      const authorId = inv.params[1] ?? '';
      const messageId = inv.params[2] ?? '';
      const channelId = inv.params[3] ?? '';
      if (guildId === '') return notice('NYLA works in a guild only.');
      const reason = (inv.fields?.['reason'] ?? '').trim();
      if (reason.length < REASON_MIN_LENGTH) {
        return notice(
          '**A reason is required.** — Write one or two sentences saying why this breaks the community guidelines.',
        );
      }
      const result = await fileReport({
        guild: inv.guild,
        guildId,
        reporterId,
        authorId,
        messageId,
        channelId,
        reason,
      });
      return notice(result.message);
    },
  },

  // ── the review card's three decisions ─────────────────────────────────────
  {
    // A SHARED control: the card sits in the review channel for ANY administrator, and its customId
    // names the reporter rather than the presser. `invokerBound: false` is what lets a moderator press
    // it (§20.2); this handler's ADMIN gate above is the authorization re-check §20.3 asks for.
    customIdPrefix: 'nyla:review:',
    ack: 'update',
    invokerBound: false,
    permissions: ADMIN,
    deniedReason: 'Only an administrator can act on a report.',
    build: async (inv) => {
      const guildId = inv.guildId ?? '';
      const presser = inv.userId ?? '';
      const action = inv.params[1] ?? '';
      const targetId = inv.params[2] ?? '';
      const messageId = inv.params[3] ?? '';
      const channelId = inv.params[4] ?? '';
      if (guildId === '') return notice('NYLA works in a guild only.');
      if (presser === '') return notice('NYLA could not tell who pressed that control.');
      if (targetId === '') return notice('That control names no member.');

      const settings = await settingsOf(guildId);
      const service = serviceFor(settings);
      if (service === undefined) return blocks([{ kind: 'text', content: `**${NO_STORE}**` }]);
      const guild = inv.guild as GuildLike | undefined;
      const closed = (title: string, lines: readonly string[]) =>
        blocks([
          { kind: 'text', content: `**${title}** · <@${targetId}>` },
          ...lines.map((line) => ({ kind: 'text', content: line })),
          { kind: 'text', content: `-# by <@${presser}>` },
        ]);

      if (action === 'i') {
        await audit(guildId, 'NYLA · report ignored', [
          `**Author** · <@${targetId}>`,
          `-# by <@${presser}>`,
        ]);
        return closed('Report ignored', ['-# No action was taken.']);
      }

      if (action === 'w') {
        // A moderator's warning: the soft weight, and the member is told — the same DM the automatic
        // warning sends, with the channel notice as the fallback when their inbox is closed.
        const recorded = await service.record(guildId, targetId, ['softword']);
        const member = memberOf(guild, targetId);
        const delivered = await sendDirect(
          member?.user ?? member,
          framed(
            'Nyla',
            [
              '**NYLA — you have been warned.**',
              'A moderator reviewed a message you sent and warned you about it.',
              `Heat: ${recorded.standing.heat} · Violations: ${recorded.standing.violations}`,
            ],
            0xed4245,
          ),
        );
        await audit(guildId, 'NYLA · report warned', [
          `**Author** · <@${targetId}>`,
          `**Heat** · ${recorded.standing.heat}  ·  violations ${recorded.standing.violations}`,
          `-# by <@${presser}>`,
        ]);
        return closed('Report · warned', [
          `-# Heat **${recorded.standing.heat}** · violations ${recorded.standing.violations}`,
          `-# ${delivered ? 'The member was told privately.' : 'The member could not be reached — their DMs are closed.'}`,
        ]);
      }

      if (action === 'p') {
        // Punish: the ban weight (a moderator-confirmed violation at the heaviest tier), the message
        // deleted where it still exists, and the quarantine role applied when the band now says mute.
        const recorded = await service.record(guildId, targetId, ['banword']);
        const outcome = await deleteMessageOutcome(guild, channelId, messageId);
        const deleted = outcome === 'deleted';
        let quarantined = false;
        if (recorded.decision === 'mute' && settings.muteRoleId !== null) {
          const member = memberOf(guild, targetId);
          if (member !== undefined) quarantined = await addRole(member, settings.muteRoleId);
        }
        await audit(guildId, 'NYLA · report punished', [
          `**Author** · <@${targetId}>`,
          `**Heat** · ${recorded.standing.heat}  ·  violations ${recorded.standing.violations}`,
          `**Actions** · ${[outcome === 'deleted' ? 'message deleted' : outcome === 'gone' ? 'message already gone' : 'message not deleted', ...(quarantined ? ['quarantined'] : [])].join('  ·  ')}`,
          `-# by <@${presser}>`,
        ]);
        return closed('Report · punished', [
          `-# Heat **${recorded.standing.heat}** · violations ${recorded.standing.violations}`,
          `-# ${
            outcome === 'deleted'
              ? 'The message was deleted.'
              : outcome === 'gone'
                ? 'The message was already gone.'
                : 'The message could not be deleted — check NYLA’s permissions in that channel.'
          }`,
          ...(quarantined
            ? [`-# Quarantine role <@&${settings.muteRoleId}> applied.`]
            : recorded.decision === 'mute'
              ? ['-# The member could not be quarantined — check NYLA’s role position, or that a quarantine role is set.']
              : [`-# Heat is ${recorded.standing.heat} — below the mute threshold, so no quarantine role was applied.`]),
        ]);
      }

      return notice('That control names no report action.');
    },
  },
];
