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

/** The core's config surface for THIS module's namespace. Read-modify-write, scoped by execution context. */
export interface ModuleConfigSurface {
  read(guildId: string): Promise<Record<string, unknown>>;
  write(guildId: string, patch: Record<string, unknown>): Promise<void>;
}

export const DB_TOKEN: symbol = Symbol.for('core.Db');
export const CONFIG_WRITER_TOKEN: symbol = Symbol.for('core.ConfigWriter');

interface Runtime {
  readonly db?: DbClientLike;
  readonly config?: ModuleConfigSurface;
}

let runtime: Runtime = {};

interface Resolvable {
  tryResolve?: (token: symbol) => unknown;
  resolve?: (token: symbol) => unknown;
}

function resolveFrom(container: unknown, token: symbol): unknown {
  const candidate = container as Resolvable | undefined;
  if (candidate === undefined || candidate === null) return undefined;
  if (typeof candidate.tryResolve === 'function') return candidate.tryResolve(token);
  if (typeof candidate.resolve === 'function') return candidate.resolve(token);
  return undefined;
}

/** Capture the two capabilities. Called once from `onLoad`. */
export function captureRuntime(container: unknown): void {
  const db = resolveFrom(container, DB_TOKEN) as DbClientLike | undefined;
  const config = resolveFrom(container, CONFIG_WRITER_TOKEN) as ModuleConfigSurface | undefined;
  runtime = {
    ...(db !== undefined && db !== null && typeof db.knex === 'function' ? { db } : {}),
    ...(config !== undefined && config !== null ? { config } : {}),
  };
}

export function hasDatabase(): boolean {
  return runtime.db !== undefined;
}

export function hasConfigSurface(): boolean {
  return runtime.config !== undefined;
}

/** The repository, or `undefined` when the deployment granted this module no SQL. */
export function repository(): HeatRepository | undefined {
  return runtime.db === undefined ? undefined : new HeatRepository(runtime.db);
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

/** The service for one guild's settings. `undefined` when no SQL was granted. */
export function serviceFor(settings: NylaSettings): NylaService | undefined {
  const repo = repository();
  if (repo === undefined) return undefined;
  return new NylaService(repo, policyOf(settings));
}
