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
  core/             socket, JSON database, logger, command loader, access, voice calls
  handlers/         incoming message routing
  commands/         one file per command (a file may export an array of related commands)
```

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
`run` receives `{ sock, message, parsed, args, chat, sender, user, owner, db, commands, reply }`.
Use a lowercase `name`. Optional: `aliases`, `cooldown` (seconds), `owner: true`, `quiet: true` (skip the wait message).

**Production**
- Run under a supervisor with a restart delay, e.g. `pm2 start npm --name wa-bot -- start`.
- Keep `data/` private and backed up. It holds the login session and the access lists.
- Run one instance only per `data/` folder.
- After a logout, delete `data/auth` and pair again.
