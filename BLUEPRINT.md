# NYLA — blueprint: from a Discord bot to a Dumby marketplace module

**Date:** 2026-12-26 · **Source artefact:** `Nyla-4.rar` (the running bot) · **Target:** `master-ronix/NYLA`
**Framework:** `master-ronix/Dumby-Suite` @ `feature/dev` = `9ee9651e`

---

## 1. What the bot is (measured from the archive)

`Nyla-4.rar` unpacks to a single-file Python bot: `app.py` (1,074 lines), `old_app.py` (255, an earlier
draft), four word lists, `heat_data.json` (33 members), `bot.log` (3.0 MB) and a venv.

| Feature | Where in `app.py` | Behaviour |
|---|---|---|
| Word filter | `WordFilter` | three tiers (`softword`/`badword`/`banword`), a `whitelist`, and `regex.txt`; NLTK WordNet lemmatisation; emoji folding (regional indicators, enclosed alphanumerics); `:name:` and `<:name:id>` stripping; spoiler extraction |
| Obfuscation | `check_ban_words` | `b.a.d` matches; `b.a-d` does not (separators must be consistent); `badge` does not match `bad` |
| Heat ledger | `HeatSystem` | per user: `heat`, `violations`, `last_violation`, `muted`; persisted to `heat_data.json` |
| Weights | module constants | soft 5 · bad 10 · ban 20 · regex 15 · nickname 2 |
| Hysteresis | `MUTE_THRESHOLD=50`, `UNMUTE_THRESHOLD=10` | mute above 50, release at 10 or below; `HEAT_DECAY_AMOUNT=5` per hour |
| Message moderation | `on_message` | nickname check first → delete → warn → mute; then content (spoilers scanned separately); delete on bad/ban/regex; one DM per violation, channel fallback when DMs are closed |
| Nickname moderation | `is_bad_nickname`, `on_member_update`, `check_nickname` | exact-word match against the lists, no lemmatisation; fires on message, on nickname change, on voice join |
| Voice | `on_voice_state_update` | disconnect a member whose nickname is bad or who is muted |
| Commands | `/heat`, `/resetuser`, `/reloadwords`, `/addword`, `/removeword` | gated by four hard-coded role ids; `/removeword` toggles the whitelist and has autocomplete |
| Logging | `log_to_webhook` | an embed per violation, per reset, per word-list edit, to a hard-coded webhook URL |
| Config | module constants | guild id, mute role id, four allowed role ids, the webhook URL — all literal in the file |

**Two facts about the source that are not code defects but must not travel:** a live webhook URL and a bot
token are literal in the archive. Neither is reproduced anywhere in this blueprint or in the module.

## 2. What the module repository holds today (measured)

`master-ronix/NYLA` @ `892ff29`, version 1.2.0, one branch (`main`), nine commits.

```
manifest.json   tier marketplace · category security · devUsername master-ronix · 3 commands · 2 events
src/index.ts    exports commands, pages, manifest  —  and no events
src/commands/   nyla-status, nyla-reset, nyla-wordlist  (no options; return a page id and nothing else)
src/pages/      three pages, each rendering two fixed sentences
src/services/   heat-policy.ts, text-normalise.ts  (pure, tested)
src/repositories/heat-repository.ts  (SQL over nyla_heat + nyla_words)
src/migrations/001_nyla_heat.ts
tests/          16 assertions over the two pure services
```

Baseline I ran in this session:

| Check | Result |
|---|---|
| `npm ci` | ok |
| `npx tsc -p tsconfig.json --noEmit` | exit 0 |
| `npx vitest run` | 16 passed |
| `npm run build` | one file, `dist/index.js`, 773 KB |
| `node vendor/check-module-contract.mjs manifest.json --tag v1.2.0` | `OK: nyla@1.2.0 satisfies the module contract` |
| `import('./dist/index.js')` | exports `commands, default, manifest, pages` — **`events` is `undefined`** |

### 2.1 The gap, in one line

**The module is a contract-shaped shell: it declares the events and the tables and the services, and it
moderates nothing.** Every command answers with a static page; no event handler exists; the repository is
constructed nowhere; the heat ledger is never written; the word lists are never read.

### 2.2 The defects, enumerated

| # | Defect | Evidence |
|---|---|---|
| D1 | The manifest declares `events: ["messageCreate","guildMemberUpdate"]` and the bundle exports no `events` | `import('./dist/index.js')` → `events: undefined`; `swastik-loader.ts:442` copies `pkg.events` when present, so nothing is registered |
| D2 | No voice handler, and `GuildVoiceStates` is not requested | the bot disconnects muted/bad-nick members from voice; the manifest's `intents` are `MessageContent`, `GuildMembers` only |
| D3 | All three commands are stubs — no options, no repository read, no config write | `nyla-reset` returns `{page:'nyla-reset', data:{}}` and resets nothing |
| D4 | The three pages render two fixed sentences, whatever the data | `render: async () => ({title, lines:[…]})` — no `data` is read |
| D5 | `HeatRepository` and the migration are unreachable: no `onLoad` captures the DB or config surface | `index.ts` has no `onLoad`; the bundle exports no hook |
| D6 | The nickname weight is 3 where the bot used 2 | `heatFor('nickname')` = `Math.round(softHeat/2)` = 3 with `softHeat: 5`; bot: `HEAT_PER_NICKNAME_VIOLATION = 2` |
| D7 | No decay task and no decay-on-read, so heat never falls | `decay()` is pure and called by nothing |
| D8 | `source.repository` is absent, so the release watcher does not watch this module | `bootstrap.ts:2497` reads `manifest.source?.repository`; BARD declares it |
| D9 | No `LICENSE` file, though `package.json` says MIT and the repo is public | `ls` at root |
| D10 | The vendored contract tool is stale — it predates the packed-layout rule | 9,018 B vs 11,462 B in the framework; the diff is the `main: dist/…` layout rule |
| D11 | The bot's per-guild identity is hard-coded (guild id, role ids, mute role, webhook) | the module must take all of it from config; today only part of it exists |
| D12 | The bot's lemmatisation has no counterpart | `nltk` WordNet cannot ship in a module bundle; the module matches exact words only |

## 3. What "a proper marketplace module" requires (from the framework, not from opinion)

Read from `docs/spec/modules/` and the SDK at `packages/swastik/src/`:

- **The manifest is the table of contents** — `.strict()`, no field the code does not read; `tier:
  marketplace` needs `marketplaceCategory`; `devUsername` present (third-party).
- **Named exports only.** The host reads `pkg.commands`, `pkg.pages`, `pkg.events`, `pkg.jobs`, `pkg.tasks`
  and the lifecycle hooks off the namespace, by name, with no `default` fallback (`swastik-loader.ts`).
- **Three-layer rule** — command → service → repository; a command handler must not reach SQL.
- **A module may depend on `@quixotic_mnemonics/swastik` and nothing else** — no Node built-ins, no discord.js.
  Discord objects arrive as event arguments and are typed structurally.
- **Capabilities**: `config.read`/`config.write` are baseline; `data.sql` is granted per module by the
  deployment (`MODULE_SQL_GRANTS`) and reaches the module as `Symbol.for('core.Db')` from the guarded container.
- **Handlers**: `{ event, handle: async (...args) => void }`, args are the raw discord.js arguments.
- **Commands** declare `options`, `permissions.rbac`, `guildOnly`, `ephemeral`; the handler returns
  `{ page, data }`, or `{ page, data, message }`.
- **Config** is read from `context.config` (commands) and written through `Symbol.for('core.ConfigWriter')`,
  captured once at `onLoad` — the pattern BARD uses (`src/station/writer.ts`).
- **One bundle, one file**, `main: dist/index.js` — the deploy flow hoists exactly that file.

## 4. Goal and non-goals

**Goal.** NYLA as a module that does what the bot did, in the framework's shape, and can be proved to:
every behaviour below is implemented, wired, and covered by a test that runs.

**Non-goals.** No port of `old_app.py`. No webhook URL, token or role id carried across. No slur list
shipped in the repository — the word lists are the guild's, seeded empty and managed by command (the
current README already states this and it is right). No change to the Dumby framework itself.

## 5. Target design

```
manifest.json          commands (4, with options) · events (3) · intents (+GuildVoiceStates) · source
src/index.ts           manifest · commands · pages · events · onLoad (capture Db + ConfigWriter)
src/config.ts          NylaSettings + parseSettings(config) — every threshold, the mute role, the log channel
src/services/
  heat-policy.ts       weights, hysteresis, decay            (exists — D6 fixed)
  text-normalise.ts    folding, repeats, obfuscation         (exists)
  inflection.ts        suffix normaliser                     (new — D12)
  violation-scan.ts    message -> matched tiers, whitelist   (new — pure)
  nyla-service.ts      the orchestrator: read heat, add, decide, persist, apply role
src/repositories/heat-repository.ts   SQL only              (exists — completed)
src/events/nyla.events.ts             messageCreate · guildMemberUpdate · voiceStateUpdate
src/commands/          nyla-status · nyla-wordlist · nyla-reset · nyla-config
src/pages/             four pages that render the data they are given
src/migrations/001_nyla_heat.ts       nyla_heat + nyla_words (exists)
src/lib/discord.ts     structural types for message/member/guild
tests/                 pure services + the service orchestrator against an in-memory repository
```

**The one design decision that must not change** — the hysteresis band (mute above 50, release at 10 or
below). It is the part the bot got right and the module's README already says so.

## 6. Work items

| # | Item | Acceptance |
|---|---|---|
| 1 | `onLoad` captures `core.Db` and `core.ConfigWriter`; a missing grant is reported, never guessed | a module loaded without the grant still loads and answers `/nyla-status` with the reason |
| 2 | Word lists in `nyla_words`, per guild, seeded empty; read into the scanner | a scan with no rows matches nothing; an added word matches |
| 3 | `messageCreate`: nickname check → delete → heat → warn → mute; content scan (spoilers separately) → delete on bad/ban/regex → one warn per violation → mute above threshold | tests over the orchestrator with a fake message |
| 4 | `guildMemberUpdate`: nickname change re-checked | test |
| 5 | `voiceStateUpdate`: disconnect a muted member or one with a bad nickname | test |
| 6 | Decay: hourly task or decay-on-read — **decide** (see §8) | a heat of 50 after three hours is 35 |
| 7 | `/nyla-status [member]`, `/nyla-reset <member>`, `/nyla-wordlist <tier> <word>`, `/nyla-config` with options | each writes or reads through the service; no command touches SQL |
| 8 | Manifest: `GuildVoiceStates`, `source.repository`, four commands, three events, config defaults | contract tool passes at the new tag |
| 9 | Sync `vendor/check-module-contract.mjs` with the framework's copy | byte-identical |
| 10 | `LICENSE` (MIT), README rewritten to the shipped behaviour | file present; README names what is proved and what is not |
| 11 | Version bump and release notes | `package.json` == `manifest.json` == tag |

## 7. Verification

```
npm ci && npm run typecheck && npm test && npm run build
node vendor/check-module-contract.mjs manifest.json --tag v<new>
node -e "import('./dist/index.js').then(m=>console.log(Object.keys(m)))"   # must include events
```

## 8. Open decisions for the owner

1. **Where the work lands** — the NYLA repository's `main`, a branch there, or a deliverable only.
2. **Decay** — a `tasks` cron (hourly sweep over the table, as the bot did) or decay-on-read (compute
   from `updated_at`, no task). Recommendation: decay-on-read, because a cron on a marketplace module is
   a global process and the read path already touches the row; a task is added only if the owner wants
   the table swept.
3. **The log channel** — the bot posted embeds to a webhook. Recommendation: a configured channel id in
   config (`logChannelId`), written through the guild the event carries; a webhook URL is a secret and
   does not belong in a manifest or a config row.
