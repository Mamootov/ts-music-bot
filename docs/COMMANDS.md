# TeamSpeak Chat & Poke Command Reference

Default prefix in channel chat and private messages: `!` (configurable via `commandPrefix` in `data/config.json`).

In **TeamSpeak Pokes**, the `!` prefix is **optional** — both `play Daft Punk` and `!play Daft Punk` work.

---

## Playback & Search

| Command | Aliases | Description |
| --- | --- | --- |
| `!play <query \| #N \| id <id> \| URL>` | `!p` | Search and play immediately (YouTube, SoundCloud, direct HTTP/HLS radio streams, or any `yt-dlp`-supported URL). Use `!play #N` to play match `#N` from the last `!search`. |
| `!search <query>` | `!find` | List top search matches to pick with `!play #N` or `!add #N`. |
| `!add <query \| #N \| id <id> \| URL>` | — | Append a track to the end of the queue (starts playing if idle). |
| `!playnext <query \| #N \| URL>` | `!pn` | Insert a track as the next item in the queue. |
| `!playlist <URL \| ID>` | — | Load a YouTube playlist, SoundCloud set, or library playlist into the queue. |
| `!album <query \| ID>` | — | Play an album (for supported self-hosted sources such as Jellyfin or Subsonic). |
| `!artist <query \| ID>` | — | Queue tracks by an artist. |

### Source Flags

Use source flags alongside `!play`, `!search`, `!add`, `!playnext`, or `!playlist`:

- *(no flag)* — Default source (**YouTube** by default)
- `-y` — YouTube
- `-s` — SoundCloud (example: `!play -s lofi beats`)
- `-j` — Jellyfin *(if enabled in Settings)*
- `-u` — Subsonic *(if enabled in Settings)*

---

## Queue & Playback Controls

| Command | Aliases | Access | Description |
| --- | --- | --- | --- |
| `!pause` | — | Public | Pause playback |
| `!resume` | — | Public | Resume playback |
| `!skip` | `!next`, `!s`, `!n` | Public | Skip to the next track |
| `!prev` | — | Public | Return to the previous track |
| `!stop` | — | Admin | Stop playback and clear the queue |
| `!vol <0-100>` | — | Admin | Set output volume (`0`–`100`) |
| `!now` | — | Public | Show the currently playing track |
| `!queue` | `!list` | Public | Show the current queue |
| `!clear` | — | Admin | Clear upcoming tracks |
| `!remove <pos>` | — | Admin | Remove the track at 1-based queue position `<pos>` |
| `!mode <seq\|loop\|random\|rloop>` | — | Admin | Set playback mode (`seq`, `loop` single track, `random`, `rloop` queue loop) |
| `!vote` | — | Public | Vote to skip the current track |
| `!lyrics` | — | Public | Show lyrics for the current track when available |

---

## Channel Control & Saved Queues

| Command | Access | Description |
| --- | --- | --- |
| `!move <channel name \| ID>` | Admin | Move the bot to another channel |
| `!follow` | Public | Move the bot to the channel you are currently in |
| `!save <name>` | Public | Save the current queue under `<name>` |
| `!load [-a] <name>` | Public | Load a saved queue (`-a` appends instead of replacing) |
| `!queues` | Public | List all saved queues |
| `!help` | Public | Show the command summary in chat |

---

## Access Control Rules

### Channel Chat
- Public commands are available to everyone in the bot's channel.
- Admin commands (`stop`, `clear`, `remove`, `move`, `vol`, `mode`) are unrestricted when global `adminGroups` is empty; once one or more TeamSpeak Server Group IDs are configured in **Settings → Admin Server Groups**, only members of those groups can run them.

### TeamSpeak Pokes & Off-Channel Private Messages
- **Fail-closed by default**: unauthorized users receive a private denial reply and cannot control the bot.
- Configure authorization per bot in **Settings → Bot Instances → Edit Bot**:
  - **Allowed Users (TeamSpeak Client UIDs)**: Exact TeamSpeak unique IDs (e.g. `abc123XYZ=`).
  - **Allowed Server Groups (Poke)**: TeamSpeak Server Group IDs (global `adminGroups` are automatically merged for poke access).
- All poke replies are sent privately to the sender.
- TeamSpeak enforces a ~100-character limit on poke messages; use channel chat or private messages for long URLs.
