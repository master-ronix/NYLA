# NYLA — graduated moderation

A Dumby Suite module. Moderation as a control system, not a verdict: every violation adds **heat**, heat
decays hourly, and a sustained pattern crosses a mute threshold.

| | |
|---|---|
| Tier | `marketplace` — opt-in, disabled by default, guild-scoped |
| Package | `@quixotic_mnemonics/module-nyla` |
| Intents | `GuildMessages`, `MessageContent`, `GuildMembers`, `GuildVoiceStates` |
| Events | `messageCreate`, `guildMemberUpdate`, `voiceStateUpdate` |
| Commands | `/wordguard`, `/badword`, `/banword`, `/softword`, `/pardon` · message menu **Report** |
| Controls | 16 customId prefixes, every one gated on Administrator |
| Icons | 12 emoji, `ui.icons`, drawn for this module |
| Tables | `nyla_heat`, `nyla_words` — the module's own, and nothing else queries them |
| Capability | `config.write` (baseline) always; `data.sql` only when the **deployment** grants it (`MODULE_SQL_GRANTS=nyla`) |

## Where the ledger lives

`data.sql` is granted by the DEPLOYMENT, never by the tier — a deployment that does not name `nyla` in
`MODULE_SQL_GRANTS` hands the module no database at all. `config.write` is baseline for every tier, and
`guild_configs` is a real table, so the module keeps its ledger in its **own config namespace** when SQL is
not granted, and in its own tables (`nyla_heat`, `nyla_words`) when it is. One interface, chosen at load:
the panels, the events and the service do not know which one they have.

Grant the SQL to move the ledger to a row per member; the fallback is one JSON document per guild, which is
the wrong shape past a few hundred members and is serialised per member in-process to keep concurrent
messages from losing a heat increment.

## The hysteresis band is the point

```
mute    when heat crosses UP   above 50
unmute  when heat falls        to 10 or below
hold    everywhere in between
```

Without that 40-point gap a member hovering at the line is muted and unmuted repeatedly — each flap being
two API calls and two DMs. The band makes mute a **state with memory** rather than a comparison. This is
the one design decision the original bot got exactly right, and it is preserved unchanged.

## The panels

`/wordguard` is NYLA's configuration interface, rendered at the framework's full density (`D`). Six rows,
each a section — the fact on the left, an icon-only control on the right:

| Row | Shows | Pressing it |
|---|---|---|
| **Quarantine role** | the role, or "no role set" | opens a **role dropdown** |
| **Log webhook** | set, or not set | opens a form for the channel webhook URL |
| **Review channel** | the channel, or "not set" | opens a **channel dropdown** |
| **Threshold** | `50` up · `10` down | opens a form for the threshold |
| **Cooldown** | heat lost each hour | opens a form for the decay rate |
| **Warn the member** | on or off | toggles it — the icon and colour carry the state |

A refusal is a line above the panel, not a notice: the panel stays where it is and the control answers in
the standard grammar. `{ notice }` renders through the renderer's *notice* grammar — no band, no footer —
and the adapter delivers it with `editReply`, so it would replace the public panel with a private-grammar
card that still carried the banner.

The quarantine role is a **select inside the modal**. A select cannot sit in an action row inside a modal,
so the modal API's only placement for one is a LABEL row (type 18) whose child is `component`; the
renderer's modal validator accepts that shape and the modal-submit reader falls back to the select's own
`values`, so the picked role id arrives in `fields.role` like a text input would.

`/badword`, `/banword` and `/softword` are the three word lists. Each is one panel: the title carries the
count and the add control, every word is **bold** with a red delete control beside it, and the pager —
previous, home, next — sits at the foot of the list. Eight words to a page, which keeps the message inside
Discord's component budget.

Every control is icon-only and carries the invoker's id as its first customId segment: the component
adapter refuses a control whose id names someone else. The twelve icons live in `assets/emoji/` and are
declared in the manifest's `ui.icons`, so the core registers them as this module's own emoji — no Unicode
glyph stands in for one.

`/Report` is the module's **message context-menu command** — Discord's MESSAGE application command (type 3):
right-click (or long-press) a message → Apps → **Report**. It reads the message it was invoked on — the
content, every attachment (images, gifs, video, files) and the media an embed points at — and forwards it to
the guild's **review channel** as a card carrying three controls:

| Control | What it does |
|---|---|
| **Punish** | charges the ban weight, deletes the reported message where it still exists, and applies the quarantine role when the member's heat crosses the mute threshold |
| **Warn** | charges the soft weight and tells the member privately |
| **Ignore** | closes the report, changing nothing |

The reporter gets a private answer and never sees the review channel. The review channel is a `/wordguard`
control; with none set, `/Report` says so and posts nothing.

The review controls are **shared**: the card sits in the review channel for any administrator, so their
customIds name the reporter rather than the presser, and the handler declares `invokerBound: false` — §20.2
runs the invoker re-check only for a control whose id encodes a binding, and the handler's own Administrator
gate is the authorization re-check §20.3 asks for.

`/pardon` clears a member's heat and lifts their quarantine role. It answers with the module's own
Components V2 message, not a rendered page: the renderer keeps the module banner on a private card and
drops only the band and the footer, so an ephemeral page comes back wearing the notice grammar *plus* a
banner. `CommandPageData.message` is the sanctioned route for a private surface the module builds itself.

**Report id (3.11.0).** Every report carries a per-guild serial — `NYLA-0001`, `NYLA-0002` — on the review
card, in the reporter's DM confirmation and in the ephemeral reply. The report-filed confirmation is the
**reporter's DM**, not a change-log card; when the reporter's DMs are closed the confirmation is carried by
the private reply instead. The reason prompt is the **notice grammar** (no accent, no band) and a slow
handler shows the renderer's working notice while the summary is compiled.

**Report strikes (3.11.0).** A moderator's Punish adds one strike and the ban tier's heat. Three strikes
quarantine the member **permanently**: `permanent` is set and the hysteresis band stops applying, so the
quarantine never decays. `/pardon` lifts the quarantine and clears the heat, but the strikes stay on the
record — the next strike quarantines the member for good again.

## The reading — Sarvam

Four Sarvam models, every one optional: with no key, nothing is called and NYLA behaves exactly as it did.

| Model | When | What it gives |
|---|---|---|
| `gemma4` | a message the English word lists did not catch | a literal English rendering, then the same tier rules |
| `sarvam-105b` | a `/Report` | the context summary AND the media meaning — the only model NYLA summarises with (`SUMMARY_MODEL`) |
| `sarvam-vision-v1` | a reported image | the text inside it (a document parse) |
| `saaras:v4` | a reported voice note | an English transcript, run through the word lists |

### The Sarvam products, every one

| Sarvam product | Model id | Endpoint | What NYLA asks it |
|---|---|---|---|
| Sarvam-105b (chat) | `sarvam-105b` | `POST https://api.sarvam.ai/v2/chat/completions` | the report context summary and the meaning of an image or a voice note |
| Gemma 4 (chat) | `gemma4` | `POST https://api.sarvam.ai/v2/chat/completions` | renders a message into English so the word lists apply |
| Sarvam Vision (Document AI) | `sarvam-vision-v1` | `POST /doc-ai/v1/job/parse`, then `GET /doc-ai/v1/job/<id>/status` and `/results` | the text inside a reported image |
| Saaras (speech-to-text) | `saaras:v4` | `POST https://api.sarvam.ai/speech-to-text` | an English transcript of a reported voice note |

One key — `MODULE_SECRET_NYLA_SARVAM_API_KEY` — one host — `api.sarvam.ai` — and every call optional: with
no key, nothing is called and NYLA behaves exactly as it did.

**Media (3.12.0).** A reported message's attachments come from the channel history, so the card reads an
image's text and a voice note's transcript again. The voice note is downloaded as base64 through the core's
`guild.attachment(url)` (2026-12-29 — a Discord CDN host only, so `cdn.discordapp.com` need not be on
`WHITEBOX_HTTP_ALLOWLIST`) and uploaded as a base64 multipart body through the http port
(`bodyBase64`, `responseEncoding: 'base64'`).

**The context transcript (3.10.0).** The reported member's own previous `aiContextMessages` messages, the
reported message, the reporter's reason, and each line's attachments (`[media: image]`). Another member's
context is added ONLY when the reported message is a reply — then the replied-to message and that member's
previous messages go in too. The image text and the voice transcript are appended to the same transcript
(`REPORTED IMAGE TEXT`, `REPORTED VOICE TRANSCRIPT`), so the summary reads the whole message. One line per
message, labelled `REPORTED MEMBER` / `REPLIED-TO MEMBER`.

**The media meaning (3.8.0).** The vision text and the voice transcript are not only read out — `sarvam-105b`
is asked what they MEAN in a moderation sense (what it shows, whether it reads as a violation, with a
confidence). Both texts also run through the word lists (`imageWords`, `voiceWords`). Off when the guild
turns `aiMediaScan` off.

**Why the translation.** The word lists are English, so a Turkish or Russian insult is invisible to them.
The English scan runs first because it is free; only a message it did not catch goes to `gemma4`, which is
asked for the LITERAL English — insult kept, meaning kept, nothing softened — and the same lists then run
over the translation. A message already in English comes back unchanged and is not charged twice.

**The confidence dot (3.9.0).** A summary carries a confidence band as one of NYLA's own generated dots —
`:nyla_conf_green:` (unlikely a violation), `:nyla_conf_yellow:` (unclear), `:nyla_conf_orange:` (possibly),
`:nyla_conf_red:` (likely) — not a numeric score. The card's controls are icon-only too (`nyla_punish`,
`nyla_warn`, `nyla_ignore`).

**The report reason (3.9.0).** `/Report` asks for a reason before it files anything: the command answers
with one button, the button opens a modal with a required paragraph input (at least 10 characters), and the
submit posts the card. The reason rides the card (`**Reason** · …`) and the transcript (`REPORTER'S REASON`).

**The key.** `MODULE_SECRET_NYLA_SARVAM_API_KEY` in the deployment, handed over as `core.Secrets`
(UR-20261228-341) and read through `secret('SARVAM_API_KEY')`. A host that predates that capability falls
back to `HARDCODED_SARVAM_API_KEY` in `src/lib/sarvam.ts` — a stopgap only, because a module repository is
public. With neither, every call returns `undefined`.

**Nothing here can fail a report.** Each call has a ceiling and returns `undefined` on error, timeout or no
key; the card carries what it has. A confidence is the model's own, clamped to 0–1.

## What it does

| Trigger | What NYLA does |
|---|---|
| a message in a guild | checks the author's display name, then the content (spoilers scanned separately); deletes on a bad word, a ban word or a regex; charges heat per hit; warns the member; mutes above the threshold; logs it |
| a nickname change | checks the new name; charges `nicknameHeat`; warns |
| a member joining voice | disconnects a muted member, or one whose display name is flagged |
| the next message after a decay | lifts the mute if heat has fallen to the unmute threshold |

Weights, exactly as the Python bot had them: **soft 5 · bad 10 · ban 20 · regex 15 · nickname 2**; decay
**5 per hour**; thresholds **50 / 10**.

## Detection

Three evasions, all cheap to defeat:

1. **Look-alikes** — regional indicators (`🇧🇦🇩`) and enclosed alphanumerics (`🅱🅰🅳`) fold to letters.
2. **Repeated letters** — runs collapse, so `baaaad` compares equal to `bad`.
3. **Separators** — `b.a.d` and `b-a-d` match; `b.a-d` does not, because a real word does not alternate its
   separators; and `badge` does not match `bad`, because a hit embedded in a longer alphanumeric run is
   refused.

Soft and bad words match whole tokens with the suffix forms in `src/services/inflection.ts`
(`bitches` → `bitch`), which stands in for the WordNet lemmatiser the Python bot imported — a module
bundle cannot carry a WordNet corpus. Nicknames match whole tokens exactly, as the bot matched them.

**Word lists ship empty, deliberately.** An operator seeds their own with `/nyla-wordlist`. A repository is
not the place for a slur list: it is policy, it is jurisdiction-specific, and it belongs to the guild.
Five tiers: `softword`, `badword`, `banword`, `whitelist`, `regex` — `/nyla-wordlist` toggles a word in or
out of any of them.

## The log surface

A guild points NYLA at a channel (`logChannelId`) or a webhook (`logWebhookUrl`) with `/wordguard`. Every
violation, every voice action and every control change is posted there as a **Components V2 card** — the
same components the renderer uses, not a classic embed (ADR-001 bans the embed for module code outright).

Every card opens with the identity band — `Dumby Suite | Nyla` over `Developed by master-ronix` — then a
rule, then the content, inside NYLA's accent.

A violation card carries the original bot's fields: who (`<@user>`), where (`<#channel>`), heat and
violation count, the masked word with its tier, what was done (deleted / quarantined), the message content
in a code block, and a footer line with the user id and the UTC time.

A control change posts a smaller card — what changed and who changed it.

Two things a webhook needs that are easy to miss, and both are load-bearing:

- **`?with_components=true`** on the URL. Without it Discord accepts the request and silently drops
  `components` — a webhook that receives nothing looks exactly like a webhook that works.
- With `IS_COMPONENTS_V2` set the body may carry `components` **only**; a `content` or `embeds` field
  beside them is a 400.

## Configuration

`/wordguard` shows the guild's settings and every control writes the one key it governs.

| Key | Default | Meaning |
|---|---|---|
| `muteRoleId` | `null` | the quarantine role a member is given; `null` means nobody is quarantined |
| `logChannelId` | `null` | channel NYLA logs a violation to — the fallback when no webhook is set |
| `logWebhookUrl` | `null` | webhook NYLA posts the change-log and the moderation log to — first choice; the channels are the fallback |
| `muteThreshold` / `unmuteThreshold` | `50` / `10` | the hysteresis band |
| `softHeat` `badHeat` `banHeat` `regexHeat` `nicknameHeat` | `5 10 20 15 2` | what one violation is worth |
| `decayPerHour` | `5` | heat lost per hour, applied on read |
| `deleteOnBadWord` `deleteOnBanWord` `deleteOnRegex` | `true` | which tiers delete the message |
| `warnMember` | `true` | whether the member is told |
| `reviewChannelId` | `null` | where `/Report` forwards a reported message, with Punish / Warn / Ignore |
| `auditChannelId` | `null` | fallback channel for the change-log when no webhook is set |
| `aiReviewEnabled` | `true` | the report card's reading; off means no model is called |
| `aiContextMessages` | `10` | messages per member in the context transcript (1-25) |
| `aiMediaScan` | `true` | scan the MEANING of media, not just its text |
| `massReportThreshold` | `3` | distinct reporters on one message before NYLA deletes it; `0` = off, one reporter counts once |

`/wordguard` carries all eleven rows on one page and no heading block: 11 sections are 33 components and the
frame is 7 — exactly Discord's 40-component ceiling. A heading made it 41 and the page was refused (2026-12-29).

## Prerequisites — outside this repository

- **`GuildMessages` is what makes Discord send `messageCreate` at all**; `MessageContent` only decides
  whether `content` is populated on what arrives. The appendix says Dumby declares `GUILD_MESSAGES` by
  default, but `computeIntentsBitfield` declares `GUILDS` plus whatever a module asks for (DOC-290,
  code-gap REC-070), so NYLA asks for it explicitly. Without it the module receives no message event and
  moderates nothing — which is exactly what 3.2.0 did.
- **`MessageContent`, `GuildMembers` and `GuildVoiceStates` are privileged / intent-gated.** The host
  accepts a module-declared privileged intent and warns at boot (`gateway-privileged-intents-requested`,
  `UR-20261128-251`), but `MessageContent` and `GuildMembers` must *also* be enabled for the application in
  the **Discord Developer Portal**. Without them the gateway closes `4014` and NYLA receives no messages.
- **`MODULE_SQL_GRANTS` must include `nyla`.** No tier grants `data.sql`; the deployment grants it per
  module. Without the grant NYLA loads, answers its commands with the reason, and moderates nothing.
- **The bot's role must sit above the mute role.** Discord refuses a role edit that is above the caller.
- The framework's migrate entrypoint runs **core** migrations only — nothing in the host reads a module's
  `migrations` array — so NYLA creates its own tables at `onLoad` with `CREATE TABLE IF NOT EXISTS`. The
  migration file stays as the declared shape for the day the host runs module migrations.

## Why the heat lives in SQL and not the cache

Losing heat is not losing a metric: it is releasing every muted member without a decision. The doctrine's
durability rule (I10) makes that unacceptable, so the module declares `repositories` and `migrations` and
holds `data.sql`.

## Verified

The suite is counted by the runner, not transcribed here — a hand-typed count is the number that goes
stale the moment a test is added.

```
npm run typecheck      # tsc --noEmit, exit 0
npm test               # the suite: every file passes
npm run build          # dist/index.js, one file, the SDK inlined
node vendor/check-module-contract.mjs manifest.json --tag v3.7.0
```

The suite covers: tier weights, the hysteresis band at every boundary, decay on read and its persistence,
mute crossing, reset, the word-list toggle and its refusals, look-alike folding, repeat collapse,
separator-consistent obfuscation matching including the negative cases, suffix inflection, spoiler
handling, the full message flow against a fake Discord (delete / heat / warn / mute / DM-closed fallback),
the nickname and voice paths, the container capture (`core.Db` is the client, its `knex` is the callable one), and the manifest against the SDK schema and the named exports the host reads.

**Not verified here:** a live gateway. The tests drive the handlers with fake Discord objects typed
structurally; nothing in this repository can prove the API accepts what they build.

## Changelog

- **3.7.0** — the Sarvam reading. `gemma4` renders a message the English word lists did not catch into
  English and the tier rules run over it; `sarvam-105b` summarises the conversation around a report (the
  reported member's previous ten messages, and the previous ten of the member they replied to) with a
  confidence; `sarvam-vision-v1` reads the text out of a reported image; `saaras:v4` transcribes a voice
  note and the word lists run over the transcript. The key is the deployment secret
  `MODULE_SECRET_NYLA_SARVAM_API_KEY` through `core.Secrets`, with a hardcoded stopgap.
- **3.6.0** — `/Report`: a **message context-menu command** (Discord type 3) that forwards a reported message —
  its content, attachments and embed media — to the guild's review channel as a card with **Punish**,
  **Warn** and **Ignore**. Three new controls (`nyla:review:`, `nyla:revopen:`, `nyla:revsave:`), the
  `reviewChannelId` setting and its wordguard row, a twelfth icon (`nyla_review`). The quarantine-role form
  offered a **channel** dropdown (component type 8) where a role dropdown is type 6; fixed.
- **3.0.0** — the command surface redesigned. `/wordguard` (a `D`-density panel with four form controls and
  one toggle), `/badword`, `/banword`, `/softword` (paginated lists with an add control and a red delete
  control beside every word), `/pardon` (the renamed reset). Thirteen component handlers, eleven emoji drawn
  for the module. **Breaking:** the four `nyla-*` commands are gone.
- **3.5.2** — a base word that already ends in a doubled consonant now catches its `-ing` and `-ed` forms.
  `undouble` exists for `stopped` → `stopp` → `stop`; applied alone it cut `kissed` → stem `kiss` → `kis`,
  which matches nothing. A guild that listed `kiss` caught `kiss` and `kisses` and missed `kissing` and
  `kissed` — half its list, and exactly the 6-message live test that reported it (3 hits out of 6). The
  stem is added as it stands *and* undoubled; the same for miss, buzz, pass, boss, class.
- **3.5.1** — the spoiler in the violation cards was still inside a code span, so it printed as `||Gamble||`
  instead of blurring: 3.4.0 changed the mask to a spoiler and left the backticks around it. A code span makes
  a spoiler literal. The four card lines no longer wrap it; the DM line, which never had the backticks,
  already blurred correctly.
- **3.5.0** — the triggered DM response is back, and it is allowed.
  The owner's correction of the DM and voice policy (`UR-20261227-329` in the Dumby corpus): what is
  gated is **`dm.in`** — accepting commands in a DM — and it is gated on the **main profile**. A
  **triggered, action-based response in DM (`dm.out`) is never gated**: allowed on every profile, every
  tier, every module. NYLA's warning is exactly that — the member broke a rule and NYLA answers it — so
  the DM is the first surface again, with the channel notice as the fallback when the member's DMs are
  closed. The payload is the standard grammar (identity band, accent, rule), not the notice grammar; the
  DM grammar's footer carries the build id and the assigned module id, which only the core knows.
  3.4.0 had removed the DM on the old Ban 3 reading — that reading was wrong and this is its correction.
- **3.4.0** — the grammar, the spoiler, and the DM ban (superseded by 3.5.0).
  - **Every surface NYLA composes carries the standard grammar.** A DM, a channel notice and a webhook card
    are not renderer renders, so the band is NYLA's to add: the identity band (`createTitleBlock`, the SDK
    helper the Renderer itself uses), a separator, then the content, inside the module's accent. Until now
    all three were `notice()` — no band, no accent, no footer, which is the notice grammar.
  - **The mask is a Discord spoiler** (`||gamble||`), not `******`, which Discord parsed as markdown and
    rendered as `**`. A pipe inside a word is replaced so it cannot close the spoiler early.
  - ~~**NYLA sends no direct messages.**~~ — **wrong, and reversed in 3.5.0.** The DM is a triggered
    response (`dm.out`), which the owner's correction of 2026-12-27 allows on every profile.
- **3.3.1** — after the first live run of the message path.
  - **One violation per matched word, at the mildest tier that lists it.** `scanText` charged every tier
    holding the word, so a word in both `badword` and `banword` was billed twice for one message — 10 then
    30, two violations where the original bot recorded one (it resolved with `min(containing_tiers,
    key=tier_heat)`).
  - The mask is a code span: `******` was eaten by Discord markdown and rendered as `**`.
  - Display-name and voice cards name the masked name beside the tier instead of a bare `(badword)`, and a
    voice action no longer says "message kept" — there is no message.
  - `nyla-empty-content` waits for **three** empty messages in a row from a member: one attachment-only
    message raised a false alarm about the MESSAGE CONTENT intent, which was enabled all along.
- **3.3.0** — the log surface is a card, not a line. Violation and audit posts are Components V2 messages
  sent to the webhook with `with_components=true`, carrying the original bot's fields (user, channel, heat,
  detected word, actions, message content, footer). A fence in the message content cannot break out of the
  code block around it.
- **3.2.1** — `GuildMessages` added to the manifest intents. 3.0.0–3.2.0 declared `MessageContent` alone:
  the privileged bit that populates `content`, not the bit that delivers the event. Discord sent no
  `messageCreate`, so nothing was scanned and nothing was logged — the `nyla-message-seen` diagnostic added
  in 3.2.0 was right and simply never fired.
- **3.2.0** — the panels, after the first live run.
  - The pager's three controls shared one customId on a single-page list (`nyla:page:<inv>:<tier>:0`), so
    the renderer's duplicate-id guard dropped two of them: one disabled chevron. The ids are distinct now,
    and a list that fits on one page carries no pager at all.
  - A refused control answered with `{ notice }`, which replaced the public panel with the private
    grammar — banner and all. It answers with the panel and one line above it.
  - `/pardon` answers with the module's own private message: no banner, no band, no footer.
  - The quarantine role is a **role dropdown** (a LABEL row holding a role select), not a typed id.
  - Tighter panels: one heading, no paragraph, `50 up · 10 down`, `Bad words · 1`.
  - Every control change posts an audit line to the configured webhook.
  - `nyla-message-seen` once per process (and `nyla-empty-content` when that first message is blank) —
    the two facts that separate "the gateway never delivered it" from "it arrived with no content".
- **3.1.0** — a denied capability is an answer, not a crash. `tryResolve` on the guarded container THROWS
  `ModuleCapabilityDeniedError` when a token is not granted; `onLoad` asked for `core.Db` first, the throw
  escaped, the module logged `module-load-failed` and the config writer two lines below was never captured —
  which is why every panel answered "this deployment granted NYLA no config writer". Resolution is wrapped;
  a module with no SQL grant keeps its ledger in its own config namespace instead of moderating nothing.
  The service serialises its read-modify-write per member, so two concurrent messages cannot lose a
  heat increment.
- **Also in 3.0.0** — `requiresDefer` removed. 2.0.0 declared it, and the host answers with a buffer
  (`sendBuffer`) before the middleware pipeline runs: the defer was a second acknowledgement and every
  command failed with `MODULE_ERROR` — "The reply to this interaction has already been sent or deferred".
- **2.0.0** — the moderation the Python bot did, ported to the framework's shape: event handlers that
  actually exist (`messageCreate`, `guildMemberUpdate`, `voiceStateUpdate`), commands that read and write
  instead of returning a fixed page, the database handle and config writer captured at `onLoad`, tables
  created idempotently at load, `GuildVoiceStates` requested, `source.repository` declared so the release
  watcher can see this repository.
- 1.2.0 — the bundle is one file; the exports are named.
