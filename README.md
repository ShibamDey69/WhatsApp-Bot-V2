# wa-bot

WhatsApp bot on Baileys 7.2.x. Needs Node 22.9+.

```sh
npm i
cp .env.example .env   # then set PHONE_NUMBER (and OWNER if you use a different number)
npm start              # prints the pairing code
# then: WhatsApp > Linked devices > Link a device > Link with phone number instead
```

```
src/
  index.js          startup and shutdown
  config.js         environment settings
  core/
    bot/            socket, command loader, worker threads
    database/       SQLite, JSON and MongoDB drivers
    games/          game sessions (Akinator)
    media/          stickers, YouTube and social downloads
    messaging/      message parsing and console log
    users/          access, names, premium
    utils/          errors, logger, formatting
    voice/          music in calls
  handlers/         incoming message routing
  commands/         one file per command (a file may export an array of related commands)
```

## Database

Pick the backend with `DB_DRIVER` — `sqlite` (default), `json`, or `mongodb`. All three expose the same `users`, `access` and `premium` interface (`src/core/database/`).

| Data | SQLite | MongoDB | JSON |
| --- | --- | --- | --- |
| Users (name, uses, last used, created) | `users` table | `users` collection | `users` |
| Free trials used | `trials` table | inside each user | inside each user |
| Premium plans | `premium` table | `premium` collection | `premium` |
| Permitted / banned | `access` table | `access` collection | `access` |

SQLite and JSON use `DB_FILE` (SQLite swaps the extension for `.sqlite`); MongoDB uses `MONGO_URL` and `MONGO_DB` (5.0+).

Older databases are migrated on first start. SQLite and JSON keep a `.v1.bak` copy next to the database; MongoDB renames the old `state` collection to `state_v1_<timestamp>`.

Owners can inspect the database from WhatsApp:

| Command | Does |
| --- | --- |
| `!db` | summary: driver, user/premium/allowed/banned counts |
| `!db user <mention/reply>` | one user's full record (uses, last used, premium, trials, access) |
| `!db users [page]` | all users, 10 per message, most recently used first |

Run under Bun? `bun install` after adding the dependency keeps `bun.lock` in sync with `package-lock.json`.

## Access control

Default deny. Nobody gets a reply unless they were permitted. Owners (the bot's own number and `OWNER`) always can.

| Command | Does |
| --- | --- |
| `!permit` | permit the chat you are in (group or DM), or `@mention` / reply |
| `!revoke` | remove permission |
| `!ban` | block a user or group, wins over any permission |
| `!unban` | remove a ban (does not permit) |
| `!acl` | list permitted and banned users and groups |

A permitted group lets everyone in it use the bot. A permitted user can use it anywhere that is not banned. Unpermitted and banned users, and non-owners calling owner-only commands, get a short reply explaining why the command is unavailable.

## Premium (paid features)

Commands marked `premium: true` are only for premium subscribers. Every permitted user gets `trial` free tries per premium command before being asked to upgrade — a built-in freemium funnel. Owners (and the bot itself) bypass the gate.

| Command | Does |
| --- | --- |
| `!plan` | see your subscription status and remaining free trials |
| `!premium @user [days]` | owner: grant or extend premium (mention or reply; default 30 days, `0` = lifetime) |
| `!unpremium @user` | owner: revoke premium |
| `!premiums` | owner: list premium users and expiry |

A trial is only used up when the command succeeds.

Premium is stored in the `premium` table (or collection).

### AI assistant (premium)

`!ask` and `!imagine` call any OpenAI-compatible API. Set `AI_API_KEY` (required) and optionally `AI_BASE_URL`, `AI_MODEL`, `AI_IMAGE_MODEL` — so it works with OpenAI, Groq, OpenRouter, Gemini's OpenAI endpoint, or a local LLM. No extra dependencies.

| Command | Does |
| --- | --- |
| `!ask <question>` | chat with an AI, with conversation memory per chat (5 free trials) |
| `!imagine <prompt>` | generate an image from text (2 free trials) |
| `!reset` | clear this chat's AI conversation memory |

The business model: you pay the AI provider per request, and charge your users for `!premium` access.


### Akinator (premium)

`!aki` starts a game, `!aki <1-5>` answers (yes, no, don't know, probably, probably not), `!aki back` undoes an answer and `!aki stop` ends it. Questions come with **Yes** and **No** buttons and a **More** menu for the other answers, back and stop; a guess is followed by **Play again**. Typed commands still work. Only starting a game uses a free trial (3 per user). A game ends after 5 minutes without a move, on a restart, or after Akinator's first guess. It uses the unofficial [`@aqul/akinator-api`](https://www.npmjs.com/package/@aqul/akinator-api) package, so it can break if akinator.com changes.

## Downloads and stickers

| Command | Does |
| --- | --- |
| `!sticker` (`!s`) | image, video or GIF to sticker — send it with the command or reply to it. `--sound` / `-s` on a video also keeps its sound (not possible for images). Needs ffmpeg. Pack and author via `STICKER_PACK` / `STICKER_AUTHOR` |
| `!ytdl <url>` | YouTube video (aliases `yt`, `youtube`) |
| `!igdl <url>` | Instagram photos and videos (aliases `ig`, `instagram`) |
| `!fbdl <url>` | Facebook videos (aliases `fb`, `facebook`) |

Add `-a` or `--audio` to `ytdl`, `igdl` or `fbdl` to get the audio only. Share links work too.

## Compress (premium)

`!compress <size>` (aliases `cmp`, `shrink`) shrinks an image or document to a target such as `500kb` or `2mb`. Send the file with the command or reply to it. The result comes back as a document, so WhatsApp does not recompress it.

It keeps quality as high as the target allows and only then lowers quality or resolution. If the target cannot be reached, it sends the closest result and says so.

| File | How |
| --- | --- |
| JPG, PNG, WebP, BMP, TIFF, HEIC, AVIF | lossless first, then the best JPEG or WebP quality that fits, then resizing (ffmpeg, jimp as backup) |
| GIF, animated WebP | resize and lower the frame rate |
| PDF | built-in rewriter first (cleans the file and re-encodes embedded JPEG photos, fast and needs nothing installed), then `qpdf` and Ghostscript for everything else |
| DOCX, XLSX, PPTX, ODT, EPUB, ZIP | lossless repack, then embedded images re-encoded |
| Anything else | lossless ZIP |

Needs ffmpeg. `ghostscript` and `qpdf` are optional and only used when the built-in rewriter can't reach the target (PDFs whose images are not JPEG, encrypted PDFs) (`pkg install ghostscript qpdf` on Termux, `apt install ghostscript qpdf` on Debian). Files up to 50 MB.

### Website monitoring (premium)

`!monitor add <url>` starts checking a website in the background — on a timer that runs on its own, independently of incoming WhatsApp messages, not only when someone sends a command. `!monitor` alone lists every subcommand. The first monitor is free; more need premium (`MAX_MONITORS` total across the bot, 5 per user).

| Command | Does |
| --- | --- |
| `!monitor add <url>` | start monitoring a site |
| `!monitor list` | your monitors and their current status |
| `!monitor status <id>` | one monitor's detail, with buttons to reconfigure |
| `!monitor remove <id>` | stop monitoring it |
| `!monitor interval <id> <1m\|5m\|15m\|30m\|1h\|6h\|12h\|24h>` | how often to check (1 minute to 24 hours) |
| `!monitor method <id> <GET\|HEAD\|POST\|PUT\|DELETE\|PATCH>` | request method used to check it |
| `!monitor alert <id> <down\|slow>` | notify only when it's down, or also when it's slow (over 5s) |
| `!monitor notify <id> <changes\|every>` | message only on a status change, or on every check |
| `!monitor set <id> <username\|password> <value>` | HTTP Basic Auth credentials sent with each check |
| `!monitor set <id> <email\|number> <value>` | stored on the record for your own reference only — **not sent anywhere**, since this bot has no email or SMS sending built in |
| `!monitor unset <id> <field>` | clear one of those fields |

A check counts as down on a non-2xx/3xx status, a timeout, or any network error; you're notified by WhatsApp message the moment it goes down and again when it recovers, not on every check, unless you ask for `every`. Configuration buttons cover every choice that has a fixed set of values (interval, method, alert mode, notify mode); WhatsApp's buttons can't collect typed text, so credentials are always set with the typed `!monitor set` command — there's no way around that on this platform, buttons or not.

## Music in calls

| Command | Does |
| --- | --- |
| `!play <name or link>` | rings the group, plays, or queues if a call is running |
| `!skip` | skip the current song |
| `!shuffle` | shuffle the songs waiting in the queue (not the one playing) |
| `!queue` | now playing and queue |
| `!stop` | stop and leave |

- One call at a time for the whole bot. Another chat gets a "busy" reply.
- The bot leaves after 2 minutes (`IDLE_MS`) with nobody in the call, or with nothing playing.
- Needs `node-datachannel` (native, prebuilt) and ffmpeg (bundled via `ffmpeg-static`, or set `FFMPEG_PATH`).
- The call engine is loaded on the first `!play`, so it costs nothing until used.

**Add a command:** create a file in `src/commands/` exporting `{ name, description, run }`.
`run` receives `{ sock, message, parsed, args, chat, sender, user, owner, db, commands, reply }` — `user` is the sender's record `{ uses, lastUsed, trials, name }`, and `db.users` exposes async `get`, `name`, `setName`, `recordUse`, `bumpTrial`, `count`, `list` queries.
Use a lowercase `name`. Optional: `aliases`, `cooldown` (seconds), `owner: true`, `quiet: true` (skip the wait message), `media: true` (needs an attached or replied file, so typo suggestions show no button), `premium: true` with `trial: N` free tries per user, `requireEnv: ["configKeys"]` (must be non-empty in the environment).

**Production**
- Run under a supervisor with a restart delay, e.g. `pm2 start npm --name wa-bot -- start`.
- Keep `data/` private and backed up. It holds the login session and the database (JSON or SQLite file, or your MongoDB data).
- Run one instance only per `data/` folder.
- After a logout, delete `data/auth` and pair again.
