/**
 * The block vocabulary NYLA's panels are built from — the renderer's own (`kind`, not `type`).
 *
 * Every control is icon-only and carries the invoker's id as the FIRST segment after its prefix, because the
 * component adapter reads `params[0]` as the invoker and refuses a control whose id names someone else.
 * An icon-only button OMITS `label`; Discord rejects an empty one with 50035 and refuses the whole message.
 */

export interface PageActionButton {
  readonly customId?: string;
  readonly label?: string;
  readonly style?: 1 | 2 | 3 | 4 | 5;
  readonly disabled?: boolean;
  readonly emojiName?: string;
}

export type RenderBlock =
  | { readonly kind: 'text'; readonly content: string }
  | { readonly kind: 'section'; readonly content: string; readonly accessory: PageActionButton }
  | { readonly kind: 'row'; readonly buttons: readonly PageActionButton[] };

export interface RenderCtx {
  readonly invokerId: string;
}

/** The three word lists NYLA moderates, and the one line that says what each costs. */
export interface TierMeta {
  readonly id: 'softword' | 'badword' | 'banword';
  readonly label: string;
  /** One word, for a sentence: "Add a bad word". */
  readonly noun: string;
  readonly note: string;
  /** One character, used only inside a delete customId where the 100-character limit is real. */
  readonly code: string;
}

export const TIERS: readonly TierMeta[] = [
  { id: 'softword', label: 'Soft words', noun: 'soft word', note: 'nudged, never deleted', code: 's' },
  { id: 'badword', label: 'Bad words', noun: 'bad word', note: 'the message is deleted', code: 'b' },
  { id: 'banword', label: 'Ban words', noun: 'ban word', note: 'obfuscation is caught too', code: 'n' },
];

export function tierOf(id: string): TierMeta | undefined {
  return TIERS.find((tier) => tier.id === id);
}

export function tierByCode(code: string): TierMeta | undefined {
  return TIERS.find((tier) => tier.code === code);
}

/** How many words one page of a list carries — 8 keeps the message well inside Discord's component budget. */
export const PAGE_SIZE = 8;

const button = (b: PageActionButton): PageActionButton => b;

/** The word-list page's own numbers. */
export function paginate(total: number, page: number): { page: number; pages: number; from: number; to: number } {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const clamped = Math.min(Math.max(0, page), pages - 1);
  return {
    page: clamped,
    pages,
    from: clamped * PAGE_SIZE,
    to: Math.min(total, clamped * PAGE_SIZE + PAGE_SIZE),
  };
}

const roleText = (id: string | null): string => (id === null ? 'no role set' : `<@&${id}>`);

/**
 * `/wordguard` — NYLA's configuration interface, at full density.
 *
 * Five rows, each a section: the fact on the left, the control on the right. The control's icon IS the row's
 * identity, so the text does not repeat it.
 */
export function wordguardBlocks(
  settings: {
    readonly muteRoleId: string | null;
    readonly logWebhookUrl: string | null;
    readonly reviewChannelId: string | null;
    readonly muteThreshold: number;
    readonly unmuteThreshold: number;
    readonly decayPerHour: number;
    readonly warnMember: boolean;
    readonly auditChannelId: string | null;
    readonly aiReviewEnabled: boolean;
    readonly aiContextMessages: number;
    readonly aiMediaScan: boolean;
    readonly massReportThreshold: number;
  },
  ctx: RenderCtx,
): RenderBlock[] {
  const inv = ctx.invokerId;
  // ONE heading, then rows. The frame already names the module; a heading, a paragraph and five rows was
  // three ways of saying the same thing, and the paragraph repeated the threshold row beneath it.
  return [
    { kind: 'text', content: '**Wordguard**' },
    {
      kind: 'section',
      content: `**Quarantine role** · ${roleText(settings.muteRoleId)}`,
      accessory: button({ customId: `nyla:roleopen:${inv}:`, style: 2, emojiName: 'nyla_role' }),
    },
    {
      kind: 'section',
      content: `**Log webhook** · ${settings.logWebhookUrl === null ? 'not set' : 'set'}`,
      accessory: button({ customId: `nyla:hookopen:${inv}:`, style: 2, emojiName: 'nyla_webhook' }),
    },
    {
      kind: 'section',
      content: `**Review channel** · ${
        settings.reviewChannelId === null ? 'not set' : `<#${settings.reviewChannelId}>`
      }`,
      accessory: button({ customId: `nyla:revopen:${inv}:`, style: 2, emojiName: 'nyla_review' }),
    },
    {
      kind: 'section',
      content: `**Threshold** · **${settings.muteThreshold}** up · **${settings.unmuteThreshold}** down`,
      accessory: button({ customId: `nyla:limitopen:${inv}:`, style: 2, emojiName: 'nyla_threshold' }),
    },
    {
      kind: 'section',
      content: `**Cooldown** · **${settings.decayPerHour}** an hour`,
      accessory: button({ customId: `nyla:coolopen:${inv}:`, style: 2, emojiName: 'nyla_cooldown' }),
    },
    {
      kind: 'section',
      content: settings.warnMember ? '**Warn the member** · on' : '**Warn the member** · off',
      accessory: button({
        customId: `nyla:warn:${inv}:`,
        style: settings.warnMember ? 3 : 4,
        emojiName: settings.warnMember ? 'nyla_toggle_on' : 'nyla_toggle_off',
      }),
    },
    // ── AI REVIEW & AUDIT (2026-12-29) — ONE row that opens its own panel ──
    //
    // The panel used to carry all eleven rows. Eleven sections is 33 components before the frame
    // (banner, band, separators, footer) — past Discord's 40-component ceiling, so /wordguard failed
    // with MODULE_ERROR. The AI and audit settings live on their own surface now.
    {
      kind: 'section',
      content: `**AI review & audit** · ${
        settings.aiReviewEnabled ? 'on' : 'off'
      }  ·  media scan ${settings.aiMediaScan ? 'on' : 'off'}  ·  mass report ${
        settings.massReportThreshold === 0 ? 'off' : settings.massReportThreshold
      }`,
      accessory: button({ customId: `nyla:aiopen:${inv}:`, style: 2, emojiName: 'nyla_ai' }),
    },
  ];
}

/**
 * The AI review & audit panel — its own surface (2026-12-29).
 *
 * Opened from the `AI review & audit` row of `/wordguard`. Kept apart because the main panel with
 * eleven rows is past Discord's 40-component ceiling; this one is six.
 */
export function aiReviewBlocks(
  settings: {
    readonly auditChannelId: string | null;
    readonly aiReviewEnabled: boolean;
    readonly aiContextMessages: number;
    readonly aiMediaScan: boolean;
    readonly massReportThreshold: number;
  },
  ctx: RenderCtx,
): RenderBlock[] {
  const inv = ctx.invokerId;
  return [
    { kind: 'text', content: '**AI review & audit**' },
    {
      kind: 'section',
      content: `**Audit channel** · ${
        settings.auditChannelId === null ? 'not set' : `<#${settings.auditChannelId}>`
      }`,
      accessory: button({ customId: `nyla:auditopen:${inv}:`, style: 2, emojiName: 'nyla_audit' }),
    },
    {
      kind: 'section',
      content: settings.aiReviewEnabled ? '**AI review** · on' : '**AI review** · off',
      accessory: button({
        customId: `nyla:ai:${inv}:`,
        style: settings.aiReviewEnabled ? 3 : 4,
        emojiName: settings.aiReviewEnabled ? 'nyla_toggle_on' : 'nyla_toggle_off',
      }),
    },
    {
      kind: 'section',
      content: `**AI context** · **${settings.aiContextMessages}** message${
        settings.aiContextMessages === 1 ? '' : 's'
      } each`,
      accessory: button({ customId: `nyla:ctxopen:${inv}:`, style: 2, emojiName: 'nyla_ai' }),
    },
    {
      kind: 'section',
      content: settings.aiMediaScan ? '**Media scan** · on' : '**Media scan** · off',
      accessory: button({
        customId: `nyla:media:${inv}:`,
        style: settings.aiMediaScan ? 3 : 4,
        emojiName: settings.aiMediaScan ? 'nyla_toggle_on' : 'nyla_toggle_off',
      }),
    },
    {
      kind: 'section',
      content:
        settings.massReportThreshold === 0
          ? '**Mass report** · off'
          : `**Mass report** · **${settings.massReportThreshold}** report${
              settings.massReportThreshold === 1 ? '' : 's'
            } deletes`,
      accessory: button({ customId: `nyla:massopen:${inv}:`, style: 2, emojiName: 'nyla_mass' }),
    },
    {
      kind: 'section',
      content: '**Back to Wordguard**',
      accessory: button({ customId: `nyla:back:${inv}:`, style: 2, emojiName: 'nyla_prev' }),
    },
  ];
}

/**
 * One page of a word list.
 *
 * The title carries the count and the add control; every word is bold with a red delete control beside it;
 * the pager sits at the foot of the list.
 */
export function tierBlocks(
  tier: TierMeta,
  words: readonly string[],
  page: number,
  ctx: RenderCtx,
): RenderBlock[] {
  const inv = ctx.invokerId;
  const { page: current, pages, from, to } = paginate(words.length, page);
  const shown = words.slice(from, to);

  const blocks: RenderBlock[] = [
    {
      kind: 'section',
      content: `**${tier.label}** · ${words.length}`,
      accessory: button({
        customId: `nyla:addopen:${inv}:${tier.id}:${current}`,
        style: 1,
        emojiName: 'nyla_add',
      }),
    },
  ];

  if (shown.length === 0) {
    blocks.push({
      kind: 'text',
      content: `-# No ${tier.label.toLowerCase()} yet — press the button above to add one.`,
    });
  }

  for (const [offset, word] of shown.entries()) {
    const index = from + offset;
    blocks.push({
      kind: 'section',
      content: `**${word}**`,
      accessory: button({
        customId: deleteCustomId(inv, tier, index, word, current),
        style: 4,
        emojiName: 'nyla_delete',
      }),
    });
  }

  // THE PAGER EXISTS ONLY WHEN THERE IS SOMETHING TO PAGE THROUGH.
  //
  // With one page the three controls all carried the same customId — `nyla:page:<inv>:<tier>:0` — and the
  // renderer's dedupe dropped two of them, so a list of one word showed a single disabled chevron. Three
  // dead buttons under a one-word list is noise either way.
  if (pages > 1) {
    blocks.push({
      kind: 'text',
      content: `-# Page ${current + 1} of ${pages}`,
    });
    blocks.push({
      kind: 'row',
      buttons: [
        button({
          customId: `nyla:page:${inv}:${tier.id}:${Math.max(0, current - 1)}:prev`,
          style: 2,
          emojiName: 'nyla_prev',
          ...(current === 0 ? { disabled: true } : {}),
        }),
        button({
          customId: `nyla:page:${inv}:${tier.id}:0:home`,
          style: 2,
          emojiName: 'nyla_home',
          ...(current === 0 ? { disabled: true } : {}),
        }),
        button({
          customId: `nyla:page:${inv}:${tier.id}:${Math.min(pages - 1, current + 1)}:next`,
          style: 2,
          emojiName: 'nyla_next',
          ...(current >= pages - 1 ? { disabled: true } : {}),
        }),
      ],
    });
  }

  return blocks;
}

/** Discord's hard limit on a custom_id. */
export const CUSTOM_ID_MAX = 100;

/**
 * A delete control's customId: the word when it fits, its position when it does not.
 *
 * A word may be up to 60 characters and percent-encoding can triple that, so a long word would push the id
 * past Discord's 100-character limit and the whole message would be refused. The index form is the fallback:
 * the handler resolves it against the list as it stands.
 */
export function deleteCustomId(
  invokerId: string,
  tier: TierMeta,
  index: number,
  word: string,
  page: number,
): string {
  const head = `nyla:del:${invokerId}:${tier.code}${page}:`;
  const encoded = encodeURIComponent(word);
  return head.length + encoded.length <= CUSTOM_ID_MAX ? `${head}${encoded}` : `${head}~${index}`;
}

/** Read a delete customId back. `~n` means "the word at position n", anything else is the word itself. */
export function readDeletePayload(payload: string, words: readonly string[]): string | null {
  if (payload.startsWith('~')) {
    const index = Number(payload.slice(1));
    return Number.isInteger(index) && index >= 0 && index < words.length ? (words[index] ?? null) : null;
  }
  try {
    return decodeURIComponent(payload);
  } catch {
    return null;
  }
}
