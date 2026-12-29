/**
 * The moderation service: the only place a heat number changes.
 *
 * Commands and event handlers both call it; it calls the repository. That is the three-layer rule, and it
 * is also what makes the behaviour testable — the store is an interface, so the tests run the real
 * decisions against an in-memory store with a fake clock.
 */
import { decideMute, decay, heatFor, type HeatPolicy, type MuteDecision, type ViolationTier } from './heat-policy.js';
import type { HeatRow, WordTier } from '../repositories/heat-repository.js';
import type { WordLists } from './violation-scan.js';

/** The half of the repository this service uses. */
/** How many distinct members have reported one message (2026-12-29). */
export interface ReportTally {
  readonly count: number;
  /** True when this reporter had not reported that message before. */
  readonly first: boolean;
}

export interface HeatStore {
  find(guildId: string, userId: string): Promise<HeatRow | null>;
  upsert(row: HeatRow): Promise<void>;
  reset(guildId: string, userId: string): Promise<void>;
  words(guildId: string): Promise<WordLists>;
  wordsFor(guildId: string, tier: WordTier): Promise<readonly string[]>;
  hasWord(guildId: string, tier: WordTier, word: string): Promise<boolean>;
  addWord(guildId: string, tier: WordTier, word: string): Promise<void>;
  removeWord(guildId: string, tier: WordTier, word: string): Promise<number>;
  /**
   * MASS REPORT PROTECTION (2026-12-29): count a member's report of one message. A reporter counts once
   * per message, so one member cannot drive the tally. Absent on a store that keeps no report counts.
   */
  recordReport?(guildId: string, messageId: string, reporterId: string): Promise<ReportTally>;
  /** The next report serial for the guild (2026-12-29) — the number the report card carries. */
  nextReportSerial?(guildId: string): Promise<number>;
}

export interface Standing {
  readonly heat: number;
  readonly violations: number;
  readonly muted: boolean;
  /** Epoch ms of the last violation, or `null`. */
  readonly lastViolationMs: number | null;
  /** Report strikes (2026-12-29) — three of them quarantine the member for good. */
  readonly strikes: number;
  /** True once the strikes quarantined the member for good: the band never lifts it. */
  readonly permanent: boolean;
}

/** Three strikes quarantine a member for good (2026-12-29). */
export const STRIKE_LIMIT = 3;

export interface Settled {
  readonly standing: Standing;
  /** What the hysteresis band says to do with the mute role now. */
  readonly decision: MuteDecision;
}

export interface Recorded extends Settled {
  /** Heat this call added, before any decay. */
  readonly added: number;
}

export type WordOutcome = 'added' | 'removed' | 'invalid-tier' | 'invalid-word';

const MAX_WORD_LENGTH = 200;

/** How long a member has to go before their heat starts falling — the unit the bot decayed in. */
export const HOUR_MS = 3_600_000;

function emptyStanding(): Standing {
  return { heat: 0, violations: 0, muted: false, lastViolationMs: null, strikes: 0, permanent: false };
}

function toStanding(row: HeatRow): Standing {
  return {
    heat: row.heat,
    violations: row.violations,
    muted: row.muted,
    lastViolationMs: row.updatedAt > 0 ? row.updatedAt : null,
    strikes: row.strikes ?? 0,
    permanent: row.permanent === true,
  };
}

/**
 * One read-modify-write at a time per member, across EVERY service instance.
 *
 * `serviceFor()` builds a new service per call, so a per-instance queue serialised nothing: two messages
 * from one member were handled by two instances and both read the old row. The map lives at module scope
 * because the process that runs the module is the unit the queue is protecting.
 */
const queues = new Map<string, Promise<unknown>>();

export class NylaService {
  /**
   * One read-modify-write at a time per member.
   *
   * `record` reads a row, adds heat and writes it back. Two messages from the same member handled
   * concurrently would both read the old value and the second write would silently drop the first's heat —
   * a member could swear twice and be charged once. The SQL repository's upsert has the same window; the
   * chain closes it for both stores, in the one process that runs the module.
   */
  constructor(
    private readonly store: HeatStore,
    private readonly policy: HeatPolicy,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private serialise<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = queues.get(key) ?? Promise.resolve();
    const next = previous.then(work, work);
    queues.set(
      key,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }

  /** Heat after the time since the row was last written. */
  private decayed(row: HeatRow): number {
    return decay(row.heat, this.now() - row.updatedAt, this.policy);
  }

  /**
   * Read a member's standing, applying the decay that has accrued since the row was written.
   *
   * Decay is applied ON READ and persisted when it moved the number: the bot swept the table every hour
   * with a timer, and a module has no timer here by choice — a read path that already touches the row is
   * the cheaper place to do the arithmetic, and it cannot fall behind.
   */
  async standing(guildId: string, userId: string): Promise<Standing> {
    return await this.serialise(`heat:${guildId}:${userId}`, () => this.standingNow(guildId, userId));
  }

  private async standingNow(guildId: string, userId: string): Promise<Standing> {
    const row = await this.store.find(guildId, userId);
    if (row === null) return emptyStanding();
    const heat = this.decayed(row);
    if (heat !== row.heat) {
      await this.store.upsert({ ...row, heat, updatedAt: this.now() });
    }
    return {
      heat,
      violations: row.violations,
      muted: row.muted,
      lastViolationMs: toStanding(row).lastViolationMs,
      strikes: row.strikes ?? 0,
      permanent: row.permanent === true,
    };
  }

  /**
   * Decay the row and say what the band decides about the mute.
   *
   * This is the half the bot's hourly sweep did: a muted member whose heat has fallen to the lower
   * threshold is released. It runs when the member is next seen, so a mute lifts on the next message they
   * send rather than on an hour boundary.
   */
  async settle(guildId: string, userId: string): Promise<Settled> {
    return await this.serialise(`heat:${guildId}:${userId}`, () => this.settleNow(guildId, userId));
  }

  private async settleNow(guildId: string, userId: string): Promise<Settled> {
    const row = await this.store.find(guildId, userId);
    if (row === null) {
      return { standing: emptyStanding(), decision: 'hold' };
    }
    const heat = this.decayed(row);
    // A PERMANENT QUARANTINE NEVER DECAYS (2026-12-29): three report strikes set `permanent`, and the
    // hysteresis band stops applying — the member stays quarantined until a moderator pardons them.
    const permanent = row.permanent === true;
    const decision = permanent ? 'hold' : decideMute(heat, row.muted, this.policy);
    const muted = permanent ? true : decision === 'unmute' ? false : row.muted;
    if (heat !== row.heat || muted !== row.muted) {
      await this.store.upsert({ ...row, heat, muted, updatedAt: this.now() });
    }
    return {
      standing: {
        heat,
        violations: row.violations,
        muted,
        lastViolationMs: toStanding(row).lastViolationMs,
        strikes: row.strikes ?? 0,
        permanent,
      },
      decision,
    };
  }

  /** Add one violation of each tier, and return the standing and the mute decision that follow. */
  async record(
    guildId: string,
    userId: string,
    tiers: readonly ViolationTier[],
  ): Promise<Recorded> {
    return await this.serialise(`heat:${guildId}:${userId}`, () =>
      this.recordNow(guildId, userId, tiers),
    );
  }

  private async recordNow(
    guildId: string,
    userId: string,
    tiers: readonly ViolationTier[],
  ): Promise<Recorded> {
    const now = this.now();
    const row = await this.store.find(guildId, userId);
    const base = row === null ? 0 : this.decayed(row);
    const added = tiers.reduce((total, tier) => total + heatFor(tier, this.policy), 0);
    const heat = base + added;
    const violations = (row === null ? 0 : row.violations) + tiers.length;
    const wasMuted = row === null ? false : row.muted;
    const permanent = row?.permanent === true;
    const decision = permanent ? 'hold' : decideMute(heat, wasMuted, this.policy);
    const muted = permanent ? true : decision === 'mute' ? true : decision === 'unmute' ? false : wasMuted;
    await this.store.upsert({
      guildId,
      userId,
      heat,
      violations,
      muted,
      updatedAt: now,
      strikes: row?.strikes ?? 0,
      permanent,
    });
    return {
      standing: {
        heat,
        violations,
        muted,
        lastViolationMs: now,
        strikes: row?.strikes ?? 0,
        permanent,
      },
      decision,
      added,
    };
  }

  /**
   * A REPORT STRIKE (2026-12-29).
   *
   * A moderator's Punish on a report adds one strike and the ban tier's heat. Three strikes quarantine
   * the member for good: `permanent` is set and the decay band never lifts it. Only `/pardon` lifts the
   * quarantine — and it keeps the strikes, so the record is never lost.
   */
  async addStrike(guildId: string, userId: string): Promise<Recorded> {
    return await this.serialise(`heat:${guildId}:${userId}`, () =>
      this.addStrikeNow(guildId, userId),
    );
  }

  private async addStrikeNow(guildId: string, userId: string): Promise<Recorded> {
    const now = this.now();
    const row = await this.store.find(guildId, userId);
    const base = row === null ? 0 : this.decayed(row);
    const strikes = (row?.strikes ?? 0) + 1;
    const permanent = strikes >= STRIKE_LIMIT || row?.permanent === true;
    const added = heatFor('banword', this.policy);
    const heat = base + added;
    const violations = (row?.violations ?? 0) + 1;
    const wasMuted = row === null ? false : row.muted;
    const decision = permanent ? 'mute' : decideMute(heat, wasMuted, this.policy);
    const muted = decision === 'mute' ? true : decision === 'unmute' ? false : wasMuted;
    await this.store.upsert({
      guildId,
      userId,
      heat,
      violations,
      muted,
      updatedAt: now,
      strikes,
      permanent,
    });
    return {
      standing: { heat, violations, muted, lastViolationMs: now, strikes, permanent },
      decision,
      added,
    };
  }

  /** Forget a member: heat, violations and the mute flag, as `/nyla-reset` does. */
  async reset(guildId: string, userId: string): Promise<void> {
    await this.serialise(`heat:${guildId}:${userId}`, () => this.store.reset(guildId, userId));
  }

  /** The guild's lists, for the scanner. */
  async lists(guildId: string): Promise<WordLists> {
    return this.store.words(guildId);
  }

  /**
   * Add a word to a tier, or take it out again — the bot's `/addword` toggled the same way.
   *
   * A word that is not a word is refused rather than stored: empty, over 200 characters, or a regex that
   * does not compile. A pattern that cannot be compiled is not a rule, and storing it would leave a guild
   * believing a rule is in force that never fires.
   */
  async toggleWord(guildId: string, tier: string, rawWord: string): Promise<WordOutcome> {
    return await this.serialise(`words:${guildId}`, () => this.toggleWordNow(guildId, tier, rawWord));
  }

  private async toggleWordNow(guildId: string, tier: string, rawWord: string): Promise<WordOutcome> {
    if (!(tier === 'softword' || tier === 'badword' || tier === 'banword' || tier === 'whitelist' || tier === 'regex')) {
      return 'invalid-tier';
    }
    const word = rawWord.trim().toLowerCase();
    if (word.length === 0 || word.length > MAX_WORD_LENGTH) return 'invalid-word';
    if (tier === 'regex') {
      try {
        new RegExp(word, 'i');
      } catch {
        return 'invalid-word';
      }
    }
    if (await this.store.hasWord(guildId, tier, word)) {
      await this.store.removeWord(guildId, tier, word);
      return 'removed';
    }
    await this.store.addWord(guildId, tier, word);
    return 'added';
  }

  /** The words of one tier, for `/nyla-status` and the wordlist page. */
  async listTier(guildId: string, tier: WordTier): Promise<readonly string[]> {
    return this.store.wordsFor(guildId, tier);
  }
}
