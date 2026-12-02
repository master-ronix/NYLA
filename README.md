# NYLA — graduated moderation

A Dumby Suite module. Moderation as a control system, not a verdict: every violation adds **heat**, heat
decays hourly, and a sustained pattern crosses a mute threshold.

| | |
|---|---|
| Tier | `marketplace` — opt-in, disabled by default, guild-scoped |
| Package | `@quixotic_mnemonics/module-nyla` |
| Intents | `MessageContent`, `GuildMembers` |
| Tables | `nyla_heat`, `nyla_words` — the module's own, and nothing else queries them |
| Capability | `data.sql`, granted by the **deployment** (`MODULE_SQL_GRANTS`), never by the manifest |

## The hysteresis band is the point

```
mute    when heat crosses UP   above 50
unmute  when heat falls        to 10 or below
hold    everywhere in between
```

Without that 40-point gap a member hovering at the line is muted and unmuted repeatedly — each flap being
two API calls and two DMs. The band makes mute a **state with memory** rather than a comparison. This is
the one design decision the original bot got exactly right, and it is preserved unchanged.

## Detection

Three evasions, all cheap to defeat:

1. **Look-alikes** — regional indicators (`🇧🇦🇩`) and enclosed alphanumerics (`🅱🅰🅳`) fold to letters.
2. **Repeated letters** — runs collapse, so `baaaad` compares equal to `bad`.
3. **Separators** — `b.a.d` and `b-a-d` match; `b.a-d` does not, because a real word does not alternate its
   separators; and `badge` does not match `bad`, because a hit embedded in a longer alphanumeric run is
   refused.

**Word lists ship empty, deliberately.** An operator seeds their own with `/nyla-wordlist`. A repository is
not the place for a slur list: it is policy, it is jurisdiction-specific, and it belongs to the guild.

## Prerequisites — outside this repository

- **`MessageContent` and `GuildMembers` are privileged.** The host accepts a module-declared privileged
  intent and warns at boot (`gateway-privileged-intents-requested`, `UR-20261128-251`), but each intent must
  *also* be enabled for the application in the **Discord Developer Portal**. Without it the gateway closes
  `4014` and NYLA receives no messages.
- **`MODULE_SQL_GRANTS` must include `nyla`.** No tier grants `data.sql`; the deployment grants it per
  module. Without the grant the module cannot reach its own tables — and a heat ledger in an evictable
  cache would silently release every muted member.

## Why the heat lives in SQL and not the cache

Losing heat is not losing a metric: it is releasing every muted member without a decision. The doctrine's
durability rule (I10) makes that unacceptable, so the module declares `repositories` and `migrations` and
holds `data.sql`.

## Verified

- 26 assertions over the pure services executed and passing: tier weights, the hysteresis band at every
  boundary, decay, lowest-tier-wins, look-alike folding, repeat collapse, and separator-consistent
  obfuscation matching including the negative cases.
- `manifest.json` parses.

**Not verified here:** the SDK-facing surface (`index.ts`, commands, pages, repository) was **not**
typechecked in this environment, because the host's workspace cannot install — `apps/main` depends on
`@quixotic_mnemonics/module-dashboard@1.0.1`, which is not published. That surface mirrors BARD's, which
was typechecked against the SDK. It needs a CI run with the real SDK to be proven.
