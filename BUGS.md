# Known Logical Bugs & Fix Checklist

This document captures a read-only, full-codebase logical bug audit of `ts-music-bot` on branch `global-music-bot`. It is intended as a structured checklist for follow-up fixes after cloning the repository.

> **Audit scope:** No production code was modified while compiling this report. All file links below are repository-relative so they work on GitHub and in local clones.

## Summary

| Severity | Count |
| --- | --- |
| Critical / High | 8 |
| Medium | 15 |
| Low / Edge Cases | 11 |
| **Total** | **34** |

---

## Critical / High (8)

- [x] **1. SOCKS5 proxy misclassifies every `yt-dlp` error as `proxy_error`**
  - **Location:** [src/music/ytdlp.ts](src/music/ytdlp.ts#L117-L153), [src/music/ytdlp.ts](src/music/ytdlp.ts#L325)
  - **Root cause:** When a SOCKS5 proxy is configured, `finalArgs` starts with `["--proxy", "socks5h://..."]`. On any non-zero exit (404, private video, unsupported URL), Node's `execFile` embeds the full command string (`--proxy socks5h://...`) inside `err.message`. `classifyYtDlpError()` concatenates `stderr + "\n" + message` and matches `hasProxy && lower.includes("socks")` before checking `unsupported_url` or `not_found`.
  - **Impact:** 100% of `yt-dlp` failures under SOCKS5 falsely report `"Proxy connection failed"`, and `blocksProviderForAdvance("proxy_error")` halts auto-advance for the entire provider.
  - **Suggested fix:** Classify proxy/extractor errors against `stderr` first (or strip the `"Command failed: ..."` first line from `err.message`), check explicit extractor errors (`unsupported url`, `video unavailable`, `private video`, etc.) before generic proxy matching, and match specific SOCKS error strings (e.g., `socksconnectionerror`, `pysocks`, `socksproxyerror`) instead of bare `"socks"`.

- [x] **2. Live radio streams (Icecast/Shoutcast) time out behind a proxy, leak sockets without a proxy, and `.pls` fails in FFmpeg**
  - **Location:** [src/music/stream.ts](src/music/stream.ts#L17-L27), [src/music/stream.ts](src/music/stream.ts#L161-L192), [src/net/proxy.ts](src/net/proxy.ts#L824-L847), [src/net/proxy.ts](src/net/proxy.ts#L924-L947)
  - **Root cause:** When `HEAD` returns `403`/`405`/`501`, `probeHeaders()` sends `GET` with `Range: bytes=0-1023`. Live Icecast/Shoutcast servers ignore `Range` and stream an infinite `200 OK` body. Behind a proxy, `ProxyRuntime.sendSingleProxiedRequest()` buffers the entire response body until `res.on("end")`, which never fires — causing memory growth, a 6-second timeout, `ProxyConnectionError`, and `SongUrlUnavailable(proxy_error)`. Without a proxy, `rangeRes.body?.cancel()` is never called, leaking the TCP stream. Additionally, `.pls` is listed in `DIRECT_AUDIO_EXTENSIONS` and sent straight to FFmpeg, which has no `pls` demuxer (verified via `ffmpeg -demuxers`).
  - **Impact:** Proxied live radio stations fail to start; unproxied probes leak open stream sockets; `.pls` playlist URLs always fail in FFmpeg.
  - **Suggested fix:** Add a header-only/bounded-body probe mode (resolve on response headers or read at most 1 KB then destroy/abort the stream, and always call `rangeRes.body?.cancel()`). Parse `.pls` INI files to extract the `File1=` stream URL (or remove `.pls` from `DIRECT_AUDIO_EXTENSIONS` and resolve it before handing off to FFmpeg).

- [x] **3. `BotManager.startBot()` overwrites `autoStart: true` back to `false` on first start**
  - **Location:** [src/bot/manager.ts](src/bot/manager.ts#L305-L339), [src/bot/manager.ts](src/bot/manager.ts#L424-L429)
  - **Root cause:** `saved` is loaded before connect with `autoStart: false` and `identity: undefined`. After connect succeeds, line 337 saves `{ ...saved, autoStart: true }`, then line 338 calls `persistBotIdentity(saved, bot)` with the stale `saved` object (`autoStart: false`). Because a new identity was generated, line 427 writes `{ ...saved, identity }`, reverting `autoStart` to `false` (and clobbering any `updateBot` edits saved during the connect window).
  - **Impact:** Newly created bots fail to auto-connect after restart.
  - **Suggested fix:** Re-read the latest database row inside `persistBotIdentity()` (or update the in-memory `saved` object / perform targeted `UPDATE bot_instances SET identity = ? WHERE id = ?` and `autoStart = ?` writes).

- [x] **4. Restricted `member` accounts bypass bot-scope authorization on WebSocket (`/ws`)**
  - **Location:** [src/web/server.ts](src/web/server.ts#L244-L255), [src/web/websocket.ts](src/web/websocket.ts#L28-L32)
  - **Root cause:** The upgrade handler sets `botScope = "all"` for every non-guest user without checking `permissions.getBotAccess(result.userId)`, and `visibleToClient()` returns `true` whenever `!w.isGuest`.
  - **Impact:** Members restricted to specific bots still receive live `init`, `stateChange`, current-track, and connection events for unauthorized bots over WebSocket.
  - **Suggested fix:** Load `permissions.getBotAccess(result.userId)` for `member` sockets during upgrade (and refresh when permissions change), and remove the `!w.isGuest` short-circuit in `visibleToClient()` so `botScope` is enforced uniformly for both members and guests.

- [x] **5. Uploaded Local Audio cards on Search page have no event handlers (dead UI)**
  - **Location:** [web/src/views/Search.vue](web/src/views/Search.vue#L297-L302), [web/src/components/SongCard.vue](web/src/components/SongCard.vue#L23-L31)
  - **Root cause:** `<SongCard v-for="(s, i) in storedLocalSongs" :key="\`local-${s.id}\`" :song="s" :index="i" />` omits `@play`, `@playNext`, `@add`, and `:active` (and passes 0-based `:index="i"`).
  - **Impact:** Clicking Play, Play Next, Add, or double-clicking any uploaded local audio track in the Search intro list does nothing.
  - **Suggested fix:** Wire `:index="i + 1"`, `:active="store.currentSong?.id === s.id"`, `@play="store.playSong(s)"`, `@playNext="store.playNextSong(s)"`, and `@add="store.addSong(s)"`.

- [x] **6. `!follow` command is a non-functional stub**
  - **Location:** [src/bot/instance.ts](src/bot/instance.ts#L2154-L2157)
  - **Root cause:** `cmdFollow()` returns `"Following you to your channel"` without resolving the invoker's current channel or calling `joinChannel()`, even though `!follow` is listed in `KNOWN_COMMANDS`, `README.md`, and `docs/COMMANDS.md`.
  - **Impact:** Users who run `!follow` receive a false confirmation while the bot never moves.
  - **Suggested fix:** Look up the invoker's current channel ID from the TeamSpeak client list and move the bot there (returning an error if not found or if the move fails), or remove `!follow` from docs and `KNOWN_COMMANDS` if undesired.

- [x] **7. Removing the currently playing track (`!remove` / `DELETE /queue/:index`) corrupts playback state**
  - **Location:** [src/bot/instance.ts](src/bot/instance.ts#L1960-L1970), [src/audio/queue.ts](src/audio/queue.ts#L212-L222)
  - **Root cause:** `queue.remove(index)` decrements `currentIndex` to the previous song (or `-1`) when removing the active index, but `cmdRemove()` never stops or advances `this.player` and still calls `sweepLocalAudio("removed_from_queue")`.
  - **Impact:** The removed track keeps playing audibly while WebUI and `!now` show the previous track, `trackEnd` advances from the wrong index, and local audio files can be deleted mid-stream.
  - **Suggested fix:** Capture `wasCurrent = index === this.queue.getCurrentIndex()` before calling `queue.remove(index)`. If true, stop the player and advance to the next track at the same index (or stop cleanly if the queue is now empty) before calling `sweepLocalAudio()`.

- [x] **8. Jellyfin `api_key` / `AccessToken` exposed in `coverUrl` and queued `song.url` to browsers, guests, and logs**
  - **Location:** [src/music/jellyfin.ts](src/music/jellyfin.ts#L78-L88), [src/bot/profile.ts](src/bot/profile.ts#L608), [src/bot/instance.ts](src/bot/instance.ts#L1480-L1500)
  - **Root cause:** `buildCoverUrl()` appends `&api_key=${encodeURIComponent(apiKey)}` directly to cover URLs returned in API responses (unlike `SubsonicProvider`, which serves covers through `/api/music/subsonic/cover`). On failed cover downloads, `BotProfileManager.downloadImage()` also logs the raw `url` containing `api_key`. Furthermore, `BotInstance.resolveAndPlay()` and `resumeInterruptedStream()` wrote the authenticated Jellyfin stream URL (`?static=true&api_key=...`) onto `song.url` inside the queue, broadcasting it over WebSocket and REST APIs.
  - **Impact:** Any WebUI visitor (including guests) or log reader can extract the admin Jellyfin credential.
  - **Suggested fix:** Proxy Jellyfin cover art through a backend endpoint (`/api/music/jellyfin/cover?itemId=...&tag=...`) with raster-image validation and `nosniff`, keep authenticated Jellyfin stream URLs out of queued `song.url`, and sanitize query strings before logging cover URLs.

---

## Medium (15)

- [x] **9. Adding tracks from WebUI while playing does not emit `stateChange` (stale Queue UI & lost persistence)**
  - **Location:** [src/web/api/player.ts](src/web/api/player.ts#L503-L522), [src/web/api/player.ts](src/web/api/player.ts#L567-L613), [web/src/stores/player.ts](web/src/stores/player.ts#L448-L452)
  - **Root cause:** `play-next-song`, `add-song`, and `add-by-id` return without calling `bot.emit("stateChange")` when `wasIdle === false`, and `store.addSong()` does not call `fetchQueue()`.
  - **Impact:** The Queue panel and other connected tabs do not show newly added tracks, and live-queue persistence misses them.
  - **Suggested fix:** Call `bot.emit("stateChange")` after queue mutations in all three routes (and refresh queue on the client if needed).

- [x] **10. `!stop` leaves WebUI stuck showing `paused: true` and breaks `!add` for ~180ms**
  - **Location:** [src/bot/instance.ts](src/bot/instance.ts#L1845-L1860), [src/audio/player.ts](src/audio/player.ts#L386-L399), [src/audio/player.ts](src/audio/player.ts#L495-L498)
  - **Root cause:** `stopWithFade()` enters `"paused"` state for 9 frames (~180ms), then `cmdStop()` immediately emits `stateChange` (`paused: true, playing: false`). When `stopAfterPauseTail` later calls `this.stop()` to enter `"idle"`, no `stateChange` event is emitted. Any `!add` during that 180ms window sees `wasIdle === false` and never starts playback.
  - **Impact:** UI stays stuck showing "Paused" after Stop; rapid `!stop` followed by `!add` stalls silently.
  - **Suggested fix:** Emit an `"idle"`/`"stopped"` event from `AudioPlayer.stop()` when `stopAfterPauseTail` finishes and forward it to `bot.emit("stateChange")`; treat stopping fade state as idle (or cancel the fade immediately when starting a new track).

- [x] **11. Bot avatar cover download bypasses `ProxyRuntime` and blocks track changes for 8s**
  - **Location:** [src/bot/profile.ts](src/bot/profile.ts#L139-L152), [src/bot/profile.ts](src/bot/profile.ts#L599-L611)
  - **Root cause:** `downloadImage()` calls raw `axios.get(url, { timeout: 8000 })` instead of `ProxyRuntime.fetchWithProxy()`.
  - **Impact:** On networks where YouTube/SoundCloud thumbnail CDNs are blocked, every track transition blocks `onSongChange` for 8 seconds before updating nickname/description/channel description, and cover avatars always fail.
  - **Suggested fix:** Route `downloadImage()` through `ProxyRuntime.fetchWithProxy()` when a proxy is configured (preserving the 2 MB size cap) and run avatar uploads asynchronously without blocking text metadata updates.

- [x] **12. Race condition between `ProxyRuntime.reconfigure()` / `stop()` and in-flight `ensureSocks5Bridge()`**
  - **Location:** [src/net/proxy.ts](src/net/proxy.ts#L545-L554), [src/net/proxy.ts](src/net/proxy.ts#L678-L685), [src/net/proxy.ts](src/net/proxy.ts#L1046-L1071)
  - **Root cause:** If `reconfigure()` or `stop()` runs while `server.listen()` is still pending, `bridgeServer` is still `null` so nothing is closed. Once `listen` resolves, it assigns the stale server (bound to the old `proxySnapshot`) to `this.bridgeServer` and `this.bridgePort`.
  - **Impact:** A zombie local bridge server stays bound to stale proxy config/credentials after reconfiguration or shutdown.
  - **Suggested fix:** Track a monotonic `bridgeGeneration` counter; if the generation changed by the time `server.listen()` resolves, immediately `server.close()` and return/reject without assigning `this.bridgeServer`.

- [x] **13. `TS3Client.joinChannel()` swallows all errors**
  - **Location:** [src/ts-protocol/client.ts](src/ts-protocol/client.ts#L461-L510), [src/bot/instance.ts](src/bot/instance.ts#L2148-L2152)
  - **Root cause:** `joinChannel()` catches and logs every failure (channel not found, permission denied, invalid channel password `id=781`) and resolves `void`.
  - **Impact:** `!move <nonexistent>` always replies `"Moved to channel: <nonexistent>"`, and connecting with a wrong `channelPassword` silently stays in the default lobby instead of surfacing `channel_password`.
  - **Suggested fix:** Throw structured errors from `joinChannel()` (including when a channel name is not found) and handle them explicitly in `cmdMove()` and `connect()`.

- [x] **14. Live/direct streams (`duration === 0`) are killed after 5 seconds of buffering or jitter**
  - **Location:** [src/audio/player.ts](src/audio/player.ts#L510-L549)
  - **Root cause:** `isNearEnd` evaluates to `true` whenever `currentSongDuration <= 0`. `StreamProvider` sets `duration: 0` for live radio/HLS/direct streams, triggering the 5-second (`MAX_EMPTY_ATTEMPTS = 250`) end-of-track cutoff instead of the 60-second (`MAX_STALL_ATTEMPTS = 3000`) stall watchdog.
  - **Impact:** Live streams and slow proxied HLS/radio URLs prematurely terminate after 5 seconds of startup buffering or brief network hiccups.
  - **Suggested fix:** Only set `isNearEnd = true` when `currentSongDuration > 0 && (currentSongDuration - elapsed) <= 5` (and update `src/audio/player.test.ts` stall expectations accordingly).

- [x] **15. `POST /:botId/play-now-song` mutates queue before URL resolution**
  - **Location:** [src/web/api/player.ts](src/web/api/player.ts#L538-L551)
  - **Root cause:** Unlike `play-song` (`playSingleSong`), `play-now-song` inserts the track and calls `queue.playAt(insertedAt)` before `resolveAndPlay()`.
  - **Impact:** If URL resolution fails, the previous audio keeps playing while `queue.current()` points to the unplayable track, desyncing UI and playback.
  - **Suggested fix:** Resolve the URL first (or roll back queue insertion and `currentIndex` on failure), matching `playSingleSong`.

- [x] **16. `POST /:botId/add-by-id` rewinds to queue index 0 when idle**
  - **Location:** [src/web/api/player.ts](src/web/api/player.ts#L605-L613)
  - **Root cause:** When `player.getState() === "idle"`, the route calls `queue.play()` instead of `queue.playAt(index)`.
  - **Impact:** Adding a track by ID after a queue finishes replays track #1 instead of the newly added track.
  - **Suggested fix:** Call `queue.playAt(index)` (plus emit `stateChange` and handle unplayable errors cleanly).

- [x] **17. Concurrent `!add` / `!playnext` race & missing `runExclusive` on chat/poke and saved-queue loads**
  - **Location:** [src/bot/instance.ts](src/bot/instance.ts#L1762-L1814), [src/bot/instance.ts](src/bot/instance.ts#L1751-L1757)
  - **Root cause:** While the first `!add` awaits `yt-dlp` (2–5 seconds), `player.getState()` remains `"idle"`. A second concurrent `!add` also sees `wasIdle === true`, calls `queue.playAt(1)`, cancels the first track's playback request, and skips track #1. Chat/poke `executeCommand()` and `saved-queues` loads also bypass `bot.runExclusive()`.
  - **Impact:** Concurrent requests from chat, poke, or WebUI skip tracks or interleave queue mutations.
  - **Suggested fix:** Serialize queue-mutating commands through `bot.runExclusive()` and track a `startingPlayback` flag (or check `playbackRequest !== undefined`) alongside `player.getState() === "idle"`.

- [x] **18. Flag injection / query mangling in REST `POST /:botId/play` and `/:botId/add`**
  - **Location:** [src/web/api/player.ts](src/web/api/player.ts#L162), [src/web/api/player.ts](src/web/api/player.ts#L222), [src/bot/commands.ts](src/bot/commands.ts#L78-L84)
  - **Root cause:** User query text is interpolated into `!play <flag> ${query}` and reparsed by `parseCommand()`, which strips any `-<letter>` token into `flags`.
  - **Impact:** Queries like `"Song -y Remix"` or `"Track -u"` silently override the selected `platform` (and `-j`/`-u` can bypass the route's `rejectDisabledSource` check).
  - **Suggested fix:** Construct `ParsedCommand` directly with `{ name, args: query, flags: platform ? [flagChar] : [] }` instead of round-tripping raw user input through `parseCommand()`.

- [x] **19. `POST /:botId/play-url` with `enqueue: true` blocks queue-only users, wipes queue on playlists, and misclassifies some errors as `ok: true`**
  - **Location:** [src/web/api/player.ts](src/web/api/player.ts#L174-L206), [web/src/views/Search.vue](web/src/views/Search.vue#L63-L70)
  - **Root cause:** The route unconditionally requires `capability: "player.control"` without `guestFlag` (rejecting members with `player.queue` and guests with `addToQueue` when clicking Enqueue). Playlist URLs ignore `enqueue: true` and run `!playlist` (clearing the queue). Line 205's error regex misses responses like `"Bot is not connected..."` and `"No playlists found..."`.
  - **Impact:** Enqueue button returns 403 for queue-only roles, enqueueing a playlist URL wipes the existing queue, and some failures return `{ ok: true }`.
  - **Suggested fix:** Authorize dynamically based on `enqueue` (`player.queue`/`addToQueue` vs `player.control`/`playNow`/`playCollection`), support append mode for playlist URLs when `enqueue === true`, and return structured `{ ok, message }` results instead of regex-matching reply strings.

- [x] **20. TS3/TS6 protocol auto-detection and `TS6HttpQuery` use raw unresolved host instead of SRV/Nickname target**
  - **Location:** [src/ts-protocol/client.ts](src/ts-protocol/client.ts#L259-L301)
  - **Root cause:** `detectServerProtocol(normalized.host, ...)` and `new TS6HttpQuery({ host: normalized.host, ... })` run against the raw host before SRV/TSDNS/Nickname resolution.
  - **Impact:** Domains with only `_ts3._udp` SRV records (no `A` record) or Server Nicknames fail protocol detection and cannot reach TS6 HTTP Query.
  - **Suggested fix:** Resolve the voice endpoint first (via `resolveVoiceEndpoint()`) and pass the resolved target host to `detectServerProtocol()` and `TS6HttpQuery`.

- [x] **21. `extractId()` in `!playlist` / `!album` corrupts non-URL searches containing `/<digits>`**
  - **Location:** [src/bot/instance.ts](src/bot/instance.ts#L1993-L2003), [src/bot/instance.ts](src/bot/instance.ts#L2048-L2056), [src/bot/instance.ts](src/bot/instance.ts#L2457-L2463)
  - **Root cause:** `extractId("24/7 lofi")` matches `/\/(\d+)/` -> `"7"`, causing `id !== cmd.args` to treat `"7"` as a direct playlist/album ID instead of searching by name.
  - **Impact:** Searching playlists or albums with titles like `"24/7 lofi"` or `"90/00s hits"` fails with not-found.
  - **Suggested fix:** Only run `extractId()` when the input looks like an HTTP/HTTPS URL (`/^https?:\/\//i.test(input)`).

- [x] **22. YouTube Playlist / SoundCloud Set URLs passed to `!play` or `!add` fall through to `StreamProvider`**
  - **Location:** [src/bot/song-ref.ts](src/bot/song-ref.ts#L104-L116), [src/music/stream.ts](src/music/stream.ts#L218-L246)
  - **Root cause:** `parseSongRef()` does not recognize playlist/set URLs and falls back to `{ platform: "stream" }`. `StreamProvider` then invokes `yt-dlp --dump-single-json` without `--flat-playlist`, timing out on large playlists and only playing the first entry as `stream`.
  - **Impact:** Pasting a playlist URL into `!play` or `!add` is slow or broken instead of loading or rejecting cleanly.
  - **Suggested fix:** Check `parsePlaylistRef()` in `!play` / `!add` (either delegating to playlist loading/appending or instructing the user cleanly), and pass `--flat-playlist` / `--playlist-items 1` in `StreamProvider` fallback probes.

- [x] **23. Post-login WebUI hydration gap & infinite WebSocket reconnect after `disconnect()`**
  - **Location:** [web/src/App.vue](web/src/App.vue#L338-L359), [web/src/views/Login.vue](web/src/views/Login.vue#L45-L48), [web/src/views/FirstRunSetup.vue](web/src/views/FirstRunSetup.vue#L45-L46), [web/src/composables/useWebSocket.ts](web/src/composables/useWebSocket.ts#L69-L83)
  - **Root cause:** `App.vue` calls `fetchBots()`, `fetchBotSettings()`, and `fetchFavorites()` only once in `onMounted` (failing with 401 when unauthenticated on `/login`) and never re-hydrates after login. Separately, `useWebSocket.disconnect()` calls `ws?.close()` without a `closedManually` flag, so `ws.onclose` immediately reschedules `connect()` after 3 seconds.
  - **Impact:** Right after logging in (before a manual page refresh), `savedQueuesEnabled` stays `false` and bots/favorites remain unhydrated; calling `disconnect()` never actually stops WebSocket reconnection.
  - **Suggested fix:** Watch authenticated session transitions in `App.vue` to hydrate bots/settings/favorites on login (and clear on logout), and add a `closedManually` guard in `useWebSocket.ts` reset only inside `connect()`.

---

## Low / Edge Cases (11)

- [x] **24. Desktop Player progress bar allows seeking on live streams (`duration === 0`)**
  - **Location:** [web/src/components/Player.vue](web/src/components/Player.vue#L9), [web/src/components/Player.vue](web/src/components/Player.vue#L155-L164)
  - **Root cause:** Unlike mobile (`App.vue#L213`), desktop `Player.vue` does not guard clicks with `duration > 0`, sending `seek(0)` and restarting FFmpeg.
  - **Impact:** Clicking the progress bar on a live stream interrupts and restarts playback.
  - **Suggested fix:** Guard progress bar click/seek with `duration > 0` to match mobile behavior.

- [x] **25. URL-encoding mismatch in `Playlist.vue` favorite check & missing route watcher**
  - **Location:** [web/src/views/Playlist.vue](web/src/views/Playlist.vue#L101-L169)
  - **Root cause:** `onMounted` passes `encodeURIComponent(id)` to `store.isFavorited()` and fallback `playlist.value.id`, while `toggleFavorite()` stores raw `route.params.id`. The component also lacks a watcher when navigating directly between playlists.
  - **Impact:** Playlists whose IDs need URL encoding never show as favorited, and route-to-route navigation leaves stale content.
  - **Suggested fix:** Use raw `route.params.id` consistently for state/favorites (encode only for request URLs), and watch `route.params.id`, `route.query.platform`, and `route.meta.kind`.

- [x] **26. Plain-text Jellyfin lyrics missing `synced: false` lock Lyrics view to last line**
  - **Location:** [src/music/jellyfin.ts](src/music/jellyfin.ts#L186-L199), [web/src/views/Lyrics.vue](web/src/views/Lyrics.vue#L76)
  - **Root cause:** When Jellyfin lyrics entries lack `Start` ticks, `mapJellyfinLyrics()` leaves `synced` undefined with `time: 0`. `Lyrics.vue` treats them as timed and jumps to the last matching line.
  - **Impact:** Unsynced Jellyfin lyrics render improperly and stick on the final line.
  - **Suggested fix:** Set `synced: false` when entries lack `Start` ticks, matching `SubsonicProvider.plainLyrics`.

- [x] **27. `_startJellyfinReportPoller()` lacks `lifecycleGeneration` guard**
  - **Location:** [src/bot/instance.ts](src/bot/instance.ts#L872-L889)
  - **Root cause:** The polling timer loop does not check `lifecycleGeneration`, so a fast reconnect within 10 seconds can spawn overlapping pollers.
  - **Impact:** Duplicate Jellyfin progress reports may be sent after rapid reconnects.
  - **Suggested fix:** Capture `generation = this.lifecycleGeneration` and stop polling if the generation changes.

- [x] **28. `!load` missing from `AUDIO_COMMANDS`, ignores `resolveAndPlay` failures, and REST saved-queue load skips `isConnected()` check**
  - **Location:** [src/bot/instance.ts](src/bot/instance.ts#L1155-L1170), [src/bot/instance.ts](src/bot/instance.ts#L1808-L1844), [src/web/api/saved-queues.ts](src/web/api/saved-queues.ts#L108-L125)
  - **Root cause:** `!load` is omitted from `AUDIO_COMMANDS`, `cmdLoadQueue()` discards failures returned by `resolveAndPlay()`, and the REST load route does not verify `bot.isConnected()` before loading and attempting playback.
  - **Impact:** Saved-queue loads behave inconsistently when disconnected or when the first track cannot be resolved.
  - **Suggested fix:** Add `load` to `AUDIO_COMMANDS`, surface `resolveAndPlay()` failure messages, and guard the REST route with `bot.isConnected()`.

- [x] **29. Dead store action `playById()` targets nonexistent `/api/player/:botId/play-by-id`**
  - **Location:** [web/src/stores/player.ts](web/src/stores/player.ts)
  - **Root cause:** `playById()` posts to an endpoint that does not exist on the backend (currently unreferenced by views/components).
  - **Impact:** Dead code that throws 404 if called.
  - **Suggested fix:** Remove the unused action or wire it to a valid endpoint.

- [x] **30. `GET /api/bot/:id/config` exposes `serverPassword` and `channelPassword` in plaintext**
  - **Location:** [src/web/api/bot.ts](src/web/api/bot.ts#L513-L534), [src/bot/manager.ts](src/bot/manager.ts#L240-L320), [web/src/views/Settings.vue](web/src/views/Settings.vue)
  - **Root cause:** `ts6ApiKey` is masked (`hasTs6ApiKey`), while `serverPassword` and `channelPassword` are returned directly in the response body.
  - **Impact:** Bot passwords are exposed to anyone with `bot.manage` access viewing config responses.
  - **Suggested fix:** Mask both fields with `hasServerPassword` / `hasChannelPassword` like `ts6ApiKey`, preserve existing stored secrets on update when left blank, and support explicit clearing.

- [x] **31. Ambient `HTTP_PROXY` / `HTTPS_PROXY` env vars leak into `yt-dlp` and `FFmpeg` when in-app proxy is off or targeting loopback**
  - **Location:** [src/music/ytdlp.ts](src/music/ytdlp.ts#L356-L357), [src/audio/player.ts](src/audio/player.ts#L188-L200)
  - **Root cause:** Ambient proxy environment variables are only stripped when the in-app proxy is enabled and applied; when disabled or bypassed for loopback URLs, shell proxy variables remain inherited.
  - **Impact:** System proxy settings can unexpectedly route or break `yt-dlp` and local FFmpeg playback.
  - **Suggested fix:** Explicitly strip ambient proxy env vars (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`, and lowercase variants) whenever the in-app proxy is disabled or bypassed for loopback URLs.

- [x] **32. Mutating `/api/session` endpoints sit before `csrfOriginCheck`**
  - **Location:** [src/web/server.ts](src/web/server.ts#L117-L130)
  - **Root cause:** Mutating routes such as `change-password`, `preferences`, `logout`, and `guest` are mounted before the `csrfOriginCheck` middleware.
  - **Impact:** Defense-in-depth gap (currently mitigated on modern browsers by `SameSite=Lax`).
  - **Suggested fix:** Apply `csrfOriginCheck` to mutating `/api/session/*` endpoints.

- [x] **33. Config migration with legacy `enabledProviders: ["netease", "qq"]` strips array to `[]`**
  - **Location:** [src/data/config.ts](src/data/config.ts#L394-L406)
  - **Root cause:** Filtering out removed China-specific provider names leaves an empty array `[]` without falling back to the global defaults.
  - **Impact:** Upgrading an older `config.json` disables all providers while `defaultPlatform()` falls back to `"youtube"`, yielding `"Source youtube is disabled"`.
  - **Suggested fix:** Fall back to `defaults.enabledProviders` (`["youtube", "soundcloud", "stream"]`, while `local` remains gated separately via `localAudioEnabled`) when filtering non-empty legacy provider names produces an empty array.

- [x] **34. Shortening `idleTimeout` does not reschedule an already-running idle timer**
  - **Location:** [src/bot/instance.ts](src/bot/instance.ts#L801-L835), [src/bot/instance.ts](src/bot/instance.ts#L920-L945)
  - **Root cause:** `updateIdleTimeout()` updates the stored duration without cancelling and rescheduling an active `idleTimer`.
  - **Impact:** Reducing the idle timeout (e.g., from 30 minutes to 5 minutes) does not take effect until the original 30-minute timer expires.
  - **Suggested fix:** Track the timer start timestamp and reschedule active `idleTimer` with the remaining duration (or trigger immediately if elapsed >= new timeout).

---

## Live-Testing Issues Fixed Alongside Audit

- [x] **L1. Bot Settings channel name + channel password did not move bot into target channel**
  - **Location:** [src/ts-protocol/client.ts](src/ts-protocol/client.ts), [src/bot/manager.ts](src/bot/manager.ts), [src/bot/connection-errors.ts](src/bot/connection-errors.ts), [src/web/api/bot.ts](src/web/api/bot.ts), [web/src/views/Settings.vue](web/src/views/Settings.vue), [web/src/views/Setup.vue](web/src/views/Setup.vue)
  - **Root cause:** `TS3Client.joinChannel()` issued a ServerQuery-style `channellist` command (which ordinary voice clients lack permission for) instead of resolving from `client.view.channels`, did not pass `defaultChannel`/`defaultChannelPassword` during `clientinit`, swallowed errors silently (#13), `PUT /api/bot/:id` never moved an already-connected bot when channel settings changed, `classifyConnectionError()` missed `@honeybbq/teamspeak`'s numeric `ServerError.code` (781/1028/513), and Create Bot / Setup forms omitted the `Channel Password` input.
  - **Fix:** Resolve channels from `client.view.channels` (waiting for loading welcome view on both name and numeric joins; supporting trimmed, case-insensitive, `Parent/Child`, and leading-slash `/Parent/Child` paths) before falling back to `listChannels`, skip/tolerate error 770 when already in channel, forward `defaultChannel`/`defaultChannelPassword` in `clientinit`, live-move connected bots on `PUT /api/bot/:id` (including retries when re-entering channel password) with error feedback, classify numeric SDK error codes cleanly, and add `Channel Password` to Create Bot & Setup forms.

- [x] **L2. Queue panel highlighting, persistence when stopped/idle, bot-switch sync, and action feedback**
  - **Location:** [src/bot/instance.ts](src/bot/instance.ts), [web/src/components/Player.vue](web/src/components/Player.vue), [web/src/components/Queue.vue](web/src/components/Queue.vue), [web/src/stores/player.ts](web/src/stores/player.ts), [web/src/composables/useWebSocket.ts](web/src/composables/useWebSocket.ts)
  - **Root cause:** `Queue.vue` matched active rows by `song.id` (mis-highlighting duplicate entries), did not refresh when switching bots while open, swallowed remove/clear errors, `Player.vue` unmounted the Queue drawer whenever `currentSong` was `null` even with tracks queued, `useWebSocket` did not reconcile bots or refresh the queue on `init`/reconnect, and store playback/queue actions lacked error notifications.
  - **Fix:** Include `currentIndex` in `BotStatus`, highlight by `currentIndex`, keep `Player.vue` and its Queue drawer accessible with a count badge whenever tracks are queued, watch `activeBotId` while open, reconcile bots and refresh queue on WebSocket `init`, and add error/status notifications across playback and queue store actions.

- [x] **L3. Music Library missing Uploaded Local Audio, Jellyfin Recently Added Albums, active-bot/playback watchers, and clean empty states**
  - **Location:** [web/src/views/Library.vue](web/src/views/Library.vue), [web/src/stores/player.ts](web/src/stores/player.ts)
  - **Root cause:** `Library.vue` did not list uploaded local audio tracks or Jellyfin recently added albums, fetched play history only once on mount without watching `activeBotId` or playback changes, showed duplicate empty-state messages, and `player.ts` did not clear stale Jellyfin caches on logout or disable.
  - **Fix:** Display Uploaded Local Audio (with wired play/playNext/add handlers) and Jellyfin Recently Added Albums, watch `activeBotId`, `localAudioEnabled`, and current track transitions, deduplicate empty states, and clear Jellyfin/Subsonic caches on logout or provider disable.

---

## Verification Commands

After fixing any subset of bugs, run:

```bash
npm run build
npm test
npm run check:native
node scripts/check-docs.mjs
node scripts/check-encrypted-voice.mjs
```
