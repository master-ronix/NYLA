/**
 * The interaction surface these commands read.
 *
 * Structural, because a module may not import discord.js. The host hands the command a read-only proxy over
 * the real interaction; `options` is forwarded by it, and `reply`/`showModal` are refused by design.
 */
export interface OptionReader {
  getString(name: string): string | null;
  getInteger?(name: string): number | null;
  getBoolean?(name: string): boolean | null;
  getUser?(name: string): { readonly id: string; readonly username?: string } | null;
  getMember?(name: string): { readonly id: string } | null;
  getRole?(name: string): { readonly id: string } | null;
  getChannel?(name: string): { readonly id: string } | null;
}

export interface CommandInteractionLike {
  readonly options: OptionReader;
  readonly user?: { readonly id: string; readonly username?: string };
  readonly guildId?: string | null;
}

/** Who ran the command — every control the answer carries is minted for this id. */
export function userIdOf(interaction: CommandInteractionLike): string {
  const id = interaction.user?.id;
  return typeof id === 'string' ? id : '';
}

/** The guild id a command is running in, or `null` when it is not in a guild. */
export function guildIdOf(interaction: CommandInteractionLike): string | null {
  const id = interaction.guildId ?? null;
  return typeof id === 'string' && id !== '' ? id : null;
}

/** The member id an option names, preferring the guild member over the bare user. */
export function memberIdOf(interaction: CommandInteractionLike, option: string): string | null {
  const member = interaction.options.getMember?.(option) ?? null;
  if (member !== null && typeof member.id === 'string') return member.id;
  const user = interaction.options.getUser?.(option) ?? null;
  if (user !== null && typeof user.id === 'string') return user.id;
  return null;
}

/** A string option, or `null` when it was not supplied. */
export function stringOf(interaction: CommandInteractionLike, option: string): string | null {
  const value = interaction.options.getString(option);
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

export function integerOf(interaction: CommandInteractionLike, option: string): number | null {
  const value = interaction.options.getInteger?.(option) ?? null;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function booleanOf(interaction: CommandInteractionLike, option: string): boolean | null {
  const value = interaction.options.getBoolean?.(option) ?? null;
  return typeof value === 'boolean' ? value : null;
}

export function roleIdOf(interaction: CommandInteractionLike, option: string): string | null {
  const role = interaction.options.getRole?.(option) ?? null;
  return role !== null && typeof role.id === 'string' ? role.id : null;
}

export function channelIdOf(interaction: CommandInteractionLike, option: string): string | null {
  const channel = interaction.options.getChannel?.(option) ?? null;
  return channel !== null && typeof channel.id === 'string' ? channel.id : null;
}
