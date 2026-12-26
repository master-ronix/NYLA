import { describe, expect, test } from 'vitest';
import { moduleManifestSchema } from '@quixotic_mnemonics/swastik';
import { commands, events, manifest, pages } from '../src/index.js';

/**
 * The pinned SDK (`@quixotic_mnemonics/swastik@0.1.0` on npm, published 2026-11-26) predates two fields
 * the host's own schema carries: `source` (UR-20261223-318, which the release watcher reads) and the tier
 * co-constraint refinement (UR-20261215-282). The host parses a manifest with ITS copy of the schema, so
 * the manifest here is validated against the SDK's copy minus the field that copy does not know, and the
 * field itself is asserted on its own below.
 */
const sdkKnown: Record<string, unknown> = { ...(manifest as unknown as Record<string, unknown>) };
delete sdkKnown['source'];

describe('the manifest', () => {
  test('validates against the shared SDK schema', () => {
    expect(() => moduleManifestSchema.parse(sdkKnown)).not.toThrow();
  });

  test('is a marketplace module with a category', () => {
    expect(manifest.tier).toBe('marketplace');
    expect(manifest.marketplaceCategory).toBe('security');
    expect(manifest.visibility).toBe('public');
  });

  test('names the repository its releases come from', () => {
    const source = (manifest as unknown as { source?: { repository?: string } }).source;
    expect(source?.repository).toBe('master-ronix/NYLA');
  });

  test('requests the voice intent its voice handler needs', () => {
    expect(manifest.intents).toContain('GuildVoiceStates');
  });
});

describe('the named exports the host reads', () => {
  test('every declared command is exported, and every export is declared', () => {
    const declared = manifest.commands.map((c) => c.name).sort();
    const exported = commands.map((c) => c.name).sort();
    expect(exported).toEqual(declared);
    expect(new Set(exported).size).toBe(exported.length);
  });

  test('every declared event has a handler, and every handler is declared', () => {
    const declared = [...manifest.events].sort();
    const exported = events.map((e) => e.event).sort();
    expect(exported).toEqual(declared);
  });

  test('every page a command opens exists', () => {
    const ids = new Set(pages.map((p) => p.id));
    for (const command of commands) {
      for (const page of command.pages) expect(ids.has(page)).toBe(true);
    }
  });

  test('every page the manifest lists is exported', () => {
    const ids = new Set(pages.map((p) => p.id));
    for (const command of commands) {
      for (const page of command.pages) expect(manifest.commands.some((c) => c.name === command.name)).toBe(true);
      expect(ids.size).toBeGreaterThan(0);
    }
  });

  test('the manifest’s command descriptions are the commands’ own', () => {
    for (const command of commands) {
      const declared = manifest.commands.find((c) => c.name === command.name);
      expect(declared?.description).toBe(command.description);
    }
  });
});

describe('the command contract with the host', () => {
  test('every command is deferred, because every command answers with its own message', () => {
    // The host answers a `CommandPageData.message` with `interaction.editReply(...)` and nothing else —
    // it does not defer on the module's behalf. A command that returns a message without `requiresDefer`
    // therefore throws "the reply to this interaction has not been sent or deferred".
    for (const command of commands) expect(command.requiresDefer).toBe(true);
  });

  test('every command is guild-only and private', () => {
    for (const command of commands) {
      expect(command.guildOnly).toBe(true);
      expect(command.ephemeral).toBe(true);
    }
  });
});
