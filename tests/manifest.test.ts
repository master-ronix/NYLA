import { describe, expect, test } from 'vitest';
import { moduleManifestSchema } from '@quixotic_mnemonics/swastik';
import { commands, components, events, manifest, pages } from '../src/index.js';

/**
 * The pinned SDK (`@quixotic_mnemonics/swastik@0.1.0` on npm, published 2026-11-26) predates three things
 * the host's own schema carries: `source` (UR-20261223-318, which the release watcher reads), the tier
 * co-constraint refinement (UR-20261215-282), and the application-command `type` on a command entry —
 * which is also what lets a context-menu command carry no description (Discord refuses one on it). The
 * host parses a manifest with ITS copy of the schema, so the manifest here is validated against the SDK's
 * copy minus what that copy does not know, and each of those fields is asserted on its own below.
 */
const sdkKnown: Record<string, unknown> = { ...(manifest as unknown as Record<string, unknown>) };
delete sdkKnown['source'];
sdkKnown['commands'] = (manifest.commands as unknown as Array<Record<string, unknown>>).map(
  (command) => {
    const { type, ...rest } = command;
    // SDK 0.1.0 requires a description on every command; the host's schema requires it only on `chat`.
    return type === 'message' ? { ...rest, description: 'Report a message' } : rest;
  },
);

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

  test('requests GUILD_MESSAGES, without which Discord sends no messageCreate at all', () => {
    // MESSAGE_CONTENT (1 << 15) is privileged and only decides whether `content` is POPULATED on messages
    // that arrive. Whether a message event arrives at all is GUILD_MESSAGES (1 << 9). The appendix says
    // Dumby declares GUILD_MESSAGES by default; computeIntentsBitfield declares GUILDS plus whatever a
    // module asks for (DOC-290, code-gap REC-070), so a module that wants messageCreate must ask.
    expect(manifest.intents).toContain('GuildMessages');
    expect(manifest.intents).toContain('MessageContent');
  });
});

describe('the named exports the host reads', () => {
  test('every declared command is exported, and every export is declared', () => {
    const declared = manifest.commands.map((c) => c.name).sort();
    const exported = commands.map((c) => c.name).sort();
    expect(exported).toEqual(declared);
    expect(exported).toEqual([
      'Report',
      'badword',
      'banword',
      'pardon',
      'softword',
      'wordguard',
    ]);
    expect(new Set(exported).size).toBe(exported.length);
  });

  test('every declared event has a handler, and every handler is declared', () => {
    expect(events.map((e) => e.event).sort()).toEqual([...manifest.events].sort());
  });

  test('every page a command opens exists', () => {
    const ids = new Set(pages.map((p) => p.id));
    for (const command of commands) {
      for (const page of command.pages) expect(ids.has(page)).toBe(true);
    }
  });

  test('the manifest’s command descriptions are the commands’ own', () => {
    for (const command of commands) {
      const declared = manifest.commands.find((c) => c.name === command.name);
      expect(declared?.description).toBe(command.description);
    }
  });
});

describe('the component surface', () => {
  test('every handler prefix is declared in the manifest, and every declared prefix has a handler', () => {
    const declared = [...manifest.components].sort();
    const exported = components.map((c) => c.customIdPrefix).sort();
    expect(exported).toEqual(declared);
  });

  test('no prefix is a prefix of another, because the registry resolves by startsWith', () => {
    const prefixes = components.map((c) => c.customIdPrefix);
    for (const a of prefixes) {
      for (const b of prefixes) {
        if (a === b) continue;
        expect(b.startsWith(a), `${b} starts with ${a}`).toBe(false);
      }
    }
  });

  test('a control that opens a modal does not acknowledge the press', () => {
    // `nyla:aiopen:` opens the AI & audit PANEL (a re-rendered page, ack update), not a modal.
    const PANEL_OPENERS = new Set(['nyla:aiopen:']);
    for (const handler of components) {
      if (handler.customIdPrefix.endsWith('open:') && !PANEL_OPENERS.has(handler.customIdPrefix)) {
        expect(handler.ack).toBe('none');
      }
    }
  });

  test('every control is gated on Administrator, except the report-reason pair (a member reports)', () => {
    // The two controls that carry the report's reason are MEMBER-level: any member may report a
    // message (the command itself is rbac MEMBER), so its button and modal must open for them too.
    const MEMBER_LEVEL = new Set(['nyla:rreason:', 'nyla:rsave:']);
    for (const handler of components) {
      expect(handler.permissions?.rbac).toBe(
        MEMBER_LEVEL.has(handler.customIdPrefix) ? 'MEMBER' : 'ADMIN',
      );
    }
  });
});

describe('the command contract with the host', () => {
  test('no command declares requiresDefer', () => {
    // The host answers with a buffer (`sendBuffer`) BEFORE the middleware pipeline runs, so the interaction
    // is already replied when DeferMiddleware would defer it: `deferReply` then throws
    // InteractionAlreadyReplied — "The reply to this interaction has already been sent or deferred" — and
    // every command failed with MODULE_ERROR on 2026-12-26 for exactly this reason.
    for (const command of commands) expect(command.requiresDefer).toBeUndefined();
  });

  test('the panels are public so the renderer can frame them at density D; the pardon and the report are private', () => {
    const PRIVATE = new Set(['pardon', 'Report']);
    for (const command of commands) {
      expect(command.guildOnly).toBe(true);
      expect(command.ephemeral).toBe(PRIVATE.has(command.name));
    }
  });

  test('Report is a MESSAGE context-menu command: type message, no description, no options', () => {
    const report = commands.find((c) => c.name === 'Report');
    expect(report?.type).toBe('message');
    expect(report?.description).toBeUndefined();
    expect(report?.options).toBeUndefined();
    const declared = manifest.commands.find((c) => c.name === 'Report') as
      | { type?: string; description?: string }
      | undefined;
    expect(declared?.type).toBe('message');
    expect(declared?.description).toBeUndefined();
  });
});
