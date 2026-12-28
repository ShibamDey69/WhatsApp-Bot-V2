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
  core/             socket, database (JSON/SQLite/MongoDB), logger, command loader, access, voice calls
  handlers/         incoming message routing
  commands/         one file per command (a file may export an array of related commands)
```

## Database

Pick the backend with `DB_DRIVER` — `json`, `sqlite`, or `mongodb`. The small curated collections (`allow`, `ban`, `premium`) always live in memory with debounced writes. The per-user records (`uses`, `lastUsed`, `trials`, `name`) live per driver — for `sqlite` and `mongodb` every lookup is a query and users are never loaded into memory:

| Driver | Settings | Users storage |
| --- | --- | --- |
| `json` (default) | `DB_FILE` | in the same file, one object per user |
| `sqlite` | `DB_FILE` (extension becomes `.sqlite`) | a `users` table — every read/write is a prepared-statement query. Uses `bun:sqlite` on Bun and `node:sqlite` on Node, picked at runtime. Node 23.4+, or Node 22.5+ with `--experimental-sqlite` |
| `mongodb` | `MONGO_URL`, `MONGO_DB` | a `users` collection — `findOne`/`findOneAndUpdate`/`countDocuments` queries, never a full load. Needs MongoDB 5.0+ (user ids contain dots). The `mongodb` driver is imported only when selected |

Older databases that kept `names` as a separate map are migrated into the user records on first load.

Owners can inspect the database from WhatsApp:

| Command | Does |
| --- | --- |
| `!db` | summary: driver, user/premium/allowed/banned counts |
| `!db user <mention/reply/number>` | one user's full record (uses, last used, premium, trials, access) |
| `!db users [page]` | all users, 10 per message, most recently used first |

Run under Bun? `bun install` after adding the dependency keeps `bun.lock` in sync with `package-lock.json`.

## Access control

Default deny. Nobody gets a reply unless they were permitted. Owners (the bot's own number and `OWNER`) always can.

| Command | Does |
| --- | --- |
| `!permit` | permit the chat you are in (group or DM), or `@mention` / reply / group JID |
| `!revoke` | remove permission |
| `!ban` | block a user or group, wins over any permission |
| `!unban` | remove a ban (does not permit) |
| `!acl` | list permitted and banned ids |

A permitted group lets everyone in it use the bot. A permitted user can use it anywhere that is not banned. Unpermitted and banned users, and non-owners calling owner-only commands, get a short reply explaining why the command is unavailable.

## Premium (paid features)

Commands marked `premium: true` are only for premium subscribers. Every permitted user gets `trial` free tries per premium command before being asked to upgrade — a built-in freemium funnel. Owners (and the bot itself) bypass the gate.

| Command | Does |
| --- | --- |
| `!plan` | see your subscription status and remaining free trials |
| `!premium @user [days]` | owner: grant or extend premium (mention, reply, or number; default 30 days, `0` = lifetime) |
| `!unpremium @user` | owner: revoke premium |
| `!premiums` | owner: list premium users and expiry |

A trial is only used up when the command succeeds.

Premium is stored per user in the database (`premium` key), alongside the access lists.

### AI assistant (premium)

`!ask` and `!imagine` call any OpenAI-compatible API. Set `AI_API_KEY` (required) and optionally `AI_BASE_URL`, `AI_MODEL`, `AI_IMAGE_MODEL` — so it works with OpenAI, Groq, OpenRouter, Gemini's OpenAI endpoint, or a local LLM. No extra dependencies.

| Command | Does |
| --- | --- |
| `!ask <question>` | chat with an AI, with conversation memory per chat (5 free trials) |
| `!imagine <prompt>` | generate an image from text (2 free trials) |
| `!reset` | clear this chat's AI conversation memory |

The business model: you pay the AI provider per request, and charge your users for `!premium` access.


## Downloads

| Command | Does |
| --- | --- |
| `!igdl <url>` | Instagram / Facebook photos and videos (aliases `ig`, `instagram`, `fbdl`, `fb`), via snapsave.app |

## Music in calls

| Command | Does |
| --- | --- |
| `!play <name or link>` | rings the group, plays, or queues if a call is running |
| `!skip` | skip the current song |
| `!queue` | now playing and queue |
| `!stop` | stop and leave |

- One call at a time for the whole bot. Another chat gets a "busy" reply.
- The bot leaves after 2 minutes (`IDLE_MS`) with nobody in the call, or with nothing playing.
- Needs `node-datachannel` (native, prebuilt) and ffmpeg (bundled via `ffmpeg-static`, or set `FFMPEG_PATH`).
- The call engine is loaded on the first `!play`, so it costs nothing until used.

**Add a command:** create a file in `src/commands/` exporting `{ name, description, run }`.
`run` receives `{ sock, message, parsed, args, chat, sender, user, owner, db, commands, reply }` — `user` is the sender's record `{ uses, lastUsed, trials, name }`, and `db.users` exposes async `get`, `name`, `setName`, `recordUse`, `bumpTrial`, `count`, `list` queries.
Use a lowercase `name`. Optional: `aliases`, `cooldown` (seconds), `owner: true`, `quiet: true` (skip the wait message), `premium: true` with `trial: N` free tries per user, `requireEnv: ["configKeys"]` (must be non-empty in the environment).

**Production**
- Run under a supervisor with a restart delay, e.g. `pm2 start npm --name wa-bot -- start`.
- Keep `data/` private and backed up. It holds the login session and the database (JSON or SQLite file, or your MongoDB data).
- Run one instance only per `data/` folder.
- After a logout, delete `data/auth` and pair again.
