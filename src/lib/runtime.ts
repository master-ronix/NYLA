/**
 * What the module captured at load.
 *
 * `onLoad` is the only hook that receives the guarded container; a command handler and an event handler do
 * not. Both capabilities this module needs — its own config namespace and the database handle the
 * deployment granted it — are captured once, here, and read from everywhere else.
 *
 * Nothing here throws on a missing capability. A deployment that granted no SQL is a deployment where the
 * module answers its commands and says why it cannot moderate; it is not a deployment where the module
 * refuses to load.
 */
import { DEFAULT_SETTINGS, parseSettings, type NylaSettings } from '../config.js';
import type { HeatPolicy } from '../services/heat-policy.js';
import { NylaService } from '../services/nyla-service.js';
import { HeatRepository, type DbClientLike } from '../repositories/heat-repository.js';
import { ConfigHeatStore } from '../repositories/config-store.js';
import type { HeatStore } from '../services/nyla-service.js';

/** The core's config surface for THIS module's namespace. Read-modify-write, scoped by execution context. */
export interface ModuleConfigSurface {
  read(guildId: string): Promise<Record<string, unknown>>;
  write(guildId: string, patch: Record<string, unknown>): Promise<void>;
}

export const DB_TOKEN: symbol = Symbol.for('core.Db');
export const CONFIG_WRITER_TOKEN: symbol = Symbol.for('core.ConfigWriter');
/** UR-20261228-341 — the deployment's secrets, named for THIS module: `MODULE_SECRET_NYLA_<KEY>`. */
export const SECRETS_TOKEN: symbol = Symbol.for('core.Secrets');

/** The secrets surface the core hands a module. Scoped by the execution context, never by an argument. */
export interface ModuleSecretsSurface {
  get(key: string): string | undefined;
  has(key: string): boolean;
}

/** The outbound HTTP port a Whitebox cell exposes — the ONLY way out of a cell's closed network. */
export interface HttpPortSurface {
  request(input: unknown): Promise<unknown>;
}

/** The guild port's attachment read (2026-12-29): a Discord CDN file's bytes, base64. */
export interface GuildAttachmentPort {
  attachment(url: string): Promise<unknown>;
}

/** The core's log port — the module's own lines, beside the core's (2026-12-29). */
export interface LogPortSurface {
  info(message: string, meta?: Record<string, unknown>): Promise<unknown>;
  warn(message: string, meta?: Record<string, unknown>): Promise<unknown>;
}

interface Runtime {
  readonly db?: DbClientLike;
  readonly config?: ModuleConfigSurface;
  readonly secrets?: ModuleSecretsSurface;
  readonly http?: HttpPortSurface;
  readonly log?: LogPortSurface;
  readonly guild?: GuildAttachmentPort;
}

let runtime: Runtime = {};

interface Resolvable {
  tryResolve?: (token: symbol) => unknown;
  resolve?: (token: symbol) => unknown;
}

/**
 * Resolve a capability, or `undefined` when this deployment did not grant it.
 *
 * `tryResolve` is NOT a soft question on the guarded container: `withModuleCapabilities` returns `deny(token)`
 * for a capability the tier or the deployment did not grant, and `deny` THROWS `ModuleCapabilityDeniedError`.
 * On 2026-12-26 this module asked for `core.Db` first — `data.sql` is granted only when `MODULE_SQL_GRANTS`
 * names the module — and the throw escaped `onLoad`: the module was logged `module-load-failed`, the config
 * writer two lines below was never captured, and every panel answered "this deployment granted NYLA no
 * config writer". A denied capability is an ANSWER, not a crash.
 */
function resolveFrom(container: unknown, token: symbol): unknown {
  const candidate = container as Resolvable | undefined;
  if (candidate === undefined || candidate === null) return undefined;
  try {
    if (typeof candidate.tryResolve === 'function') return candidate.tryResolve(token);
    if (typeof candidate.resolve === 'function') return candidate.resolve(token);
  } catch {
    return undefined;
  }
  return undefined;
}

/** Capture the two capabilities. Called once from `onLoad`. */
export function captureRuntime(container: unknown): void {
  const db = resolveFrom(container, DB_TOKEN) as DbClientLike | undefined;
  const config = resolveFrom(container, CONFIG_WRITER_TOKEN) as ModuleConfigSurface | undefined;
  const secrets = resolveFrom(container, SECRETS_TOKEN) as ModuleSecretsSurface | undefined;
  // THE HTTP PORT (2026-12-28). A Whitebox cell's network namespace is closed, so a bare `fetch` from
  // the Sarvam calls never leaves the child process — the core's `http` port is the one egress, and
  // it is a plain member of the port object the hooks receive (`container.http.request`).
  const httpCandidate = (container as { http?: { request?: unknown } } | undefined)?.http;
  const http =
    httpCandidate !== undefined && typeof httpCandidate.request === 'function'
      ? (httpCandidate as HttpPortSurface)
      : undefined;
  // THE LOG PORT (2026-12-29). A Sarvam reply that parsed to nothing was silent: the card simply
  // carried no AI lines and no log line said why. The module writes its own diagnostic.
  const logCandidate = (container as { log?: { info?: unknown } } | undefined)?.log;
  const log =
    logCandidate !== undefined && typeof logCandidate.info === 'function'
      ? (logCandidate as LogPortSurface)
      : undefined;
  // THE GUILD PORT (2026-12-29): `guild.attachment(url)` answers a Discord attachment's bytes as
  // base64. The http port is allowlisted per host and the CDN is not on that list, so a voice note
  // was never downloaded — the bytes come from the core, which already holds the client.
  const guildCandidate = (container as { guild?: { attachment?: unknown } } | undefined)?.guild;
  const guild =
    guildCandidate !== undefined && typeof guildCandidate.attachment === 'function'
      ? (guildCandidate as GuildAttachmentPort)
      : undefined;
  runtime = {
    ...(db !== undefined && db !== null && typeof db.knex === 'function' ? { db } : {}),
    ...(config !== undefined && config !== null ? { config } : {}),
    ...(secrets !== undefined && secrets !== null && typeof secrets.get === 'function'
      ? { secrets }
      : {}),
    ...(http !== undefined ? { http } : {}),
    ...(log !== undefined ? { log } : {}),
    ...(guild !== undefined ? { guild } : {}),
  };
}

/** The guild port's attachment read, or `undefined` when this host offers none. */
export function guildAttachmentPort(): GuildAttachmentPort | undefined {
  return runtime.guild;
}

/** One line through the core's log port — a no-op when the host offers none. */
export function logInfo(message: string, meta?: Record<string, unknown>): void {
  try {
    void runtime.log?.info(message, meta).catch(() => undefined);
  } catch {
    // A log line never fails a moderation path.
  }
}

/** The core's outbound HTTP port, or `undefined` when this host offers none (the old in-process host). */
export function httpPort(): HttpPortSurface | undefined {
  return runtime.http;
}

/**
 * One secret of THIS module, from the deployment's environment — `MODULE_SECRET_NYLA_<KEY>`.
 *
 * `undefined` when the deployment set none, or when this host predates `core.Secrets`: the caller falls
 * back to its own constant and the feature that needs it stays off rather than failing to load.
 */
export function secret(key: string): string | undefined {
  try {
    const value = runtime.secrets?.get(key);
    return typeof value === 'string' && value !== '' ? value : undefined;
  } catch {
    return undefined;
  }
}

export function hasDatabase(): boolean {
  return runtime.db !== undefined;
}

export function hasConfigSurface(): boolean {
  return runtime.config !== undefined;
}

/** The SQL repository, or `undefined` when the deployment granted this module no SQL. */
export function repository(): HeatRepository | undefined {
  return runtime.db === undefined ? undefined : new HeatRepository(runtime.db);
}

/**
 * The store the service reads and writes — SQL when the deployment granted it, the module's own config
 * namespace when it did not.
 *
 * `data.sql` is the deployment's to grant, and it is not granted here. `config.write` is baseline, and
 * `guild_configs` is a real table, so a module is never without durable storage of its own. The two implement
 * one interface: nothing above this line knows which one it has.
 */
export function heatStore(): HeatStore | undefined {
  const sql = repository();
  if (sql !== undefined) return sql;
  const config = runtime.config;
  if (config === undefined) return undefined;
  return new ConfigHeatStore(config);
}

export function configSurface(): ModuleConfigSurface | undefined {
  return runtime.config;
}

/** The policy a guild's settings imply. */
export function policyOf(settings: NylaSettings): HeatPolicy {
  return {
    softHeat: settings.softHeat,
    badHeat: settings.badHeat,
    banHeat: settings.banHeat,
    regexHeat: settings.regexHeat,
    nicknameHeat: settings.nicknameHeat,
    muteThreshold: settings.muteThreshold,
    unmuteThreshold: settings.unmuteThreshold,
    decayPerHour: settings.decayPerHour,
  };
}

/**
 * The guild's settings, read through the config surface.
 *
 * The manifest's `config` block is the default set; `guild_configs` holds only what a guild changed. A
 * missing surface, or a read that throws, falls back to the defaults rather than to no settings at all —
 * moderation must not switch off because a read failed.
 */
export async function settingsFor(
  guildId: string,
  fallback: Readonly<Record<string, unknown>> = DEFAULT_SETTINGS as unknown as Record<string, unknown>,
): Promise<NylaSettings> {
  const surface = runtime.config;
  if (surface === undefined) return parseSettings(fallback);
  try {
    const stored = await surface.read(guildId);
    return parseSettings({ ...fallback, ...stored });
  } catch {
    return parseSettings(fallback);
  }
}

/** The service for one guild's settings. `undefined` when the module has no store at all. */
export function serviceFor(settings: NylaSettings): NylaService | undefined {
  const store = heatStore();
  if (store === undefined) return undefined;
  return new NylaService(store, policyOf(settings));
}
