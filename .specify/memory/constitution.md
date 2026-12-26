# TS Music Bot Constitution

## Core Principles

### I. Simplicity First
The application MUST run as a single Node.js process with a minimal, focused feature set appropriate for a small TeamSpeak server. Unneeded subsystems, unused music providers, and dead compatibility layers MUST be deleted rather than hidden behind feature flags or configuration toggles. New abstractions MUST justify their existence by serving an active requirement.

*Rationale*: Smaller surface area reduces maintenance cost, startup failures, dependency exposure, and onboarding effort in a fork maintained by one operator.

### II. No China-Specific Runtime Dependencies
The runtime MUST NOT include NetEase Cloud Music, QQ Music, Kugou, or Bilibili providers, nor any embedded Koa/NeteaseCloudMusicApi server, `@sansenjian/qq-music-api`, or QQ Python login scripts. All user-facing text—WebUI labels, TeamSpeak chat and poke replies, error messages, and user-visible logs—MUST be in English by default. Optional localization (such as Persian with RTL support) MAY be added without restoring Chinese UI strings.

*Rationale*: Removing China-specific services eliminates dead dependencies, broken logins, heavy embedded API processes, and unreadable default interfaces for non-Chinese users.

### III. Free Sources Only
Supported playback sources MUST be usable without paid subscriptions: YouTube, SoundCloud, and other `yt-dlp`-supported sites, direct HTTP/HLS audio streams and internet radio URLs, and local audio files. Optional self-hosted library adapters (Jellyfin, Subsonic/OpenSubsonic) MAY remain if disabled by default and free of extra runtime overhead. Paid-only integrations (such as Spotify Premium / `librespot`) MUST be removed.

*Rationale*: The bot targets free, self-operated playback without vendor developer apps or paid accounts.

### IV. Proxy-Aware Networking
Every outbound network fetch for audio streams, metadata, search, or stream resolution—including `yt-dlp`, FFmpeg HTTP/HTTPS inputs, and Node HTTP clients—MUST be capable of routing through a single configured HTTP or SOCKS5 proxy. When no proxy is configured, requests MUST connect directly. Failures caused by unreachable targets or broken proxies MUST surface clear, actionable error messages rather than silent empty results.

*Rationale*: Several free media sources are geo-restricted or filtered in some regions; centralized proxy routing keeps playback reliable without per-provider workarounds.

### V. Cross-Platform, Local-First
The application MUST run consistently across Windows, Linux, and macOS using standard `npm` commands (`npm start`) against a local or remote TeamSpeak 3 or TeamSpeak 6 server, without requiring a GUI TeamSpeak client, virtual audio cable, or OS-specific runtime paths. Optional convenience launchers (`run.bat` for Windows, `run.sh` for Linux/macOS) MAY be provided as thin wrappers around `npm start`. The WebUI MUST bind to `127.0.0.1` by default on a configurable, high-range non-standard port. Docker support is optional and MUST NOT block local cross-platform execution.

*Rationale*: Standard Node.js execution lets the operator run the bot on their own desktop machine today and move it seamlessly to Linux or macOS later without rewriting setup or runtime code.

### VI. Keep the Protocol Core Intact
The upstream TeamSpeak 3/6 protocol layer (`src/ts-protocol` using `@honeybbq/teamspeak`), the audio pipeline (`src/audio`), and the core queue engine MUST be preserved intact. Modifications to these modules MUST be strictly scoped to meeting an active specification requirement (such as poke command handling, proxy propagation, or removing dead provider references). Upstream rewrites or protocol replacements are out of scope unless a defect blocks TS3/TS6 playback.

*Rationale*: Protocol handshake, encryption, and real-time Opus packet pacing are the highest-risk parts of a headless TeamSpeak bot; preserving upstream behavior protects stability.

### VII. Tested Changes
`npm test` (Vitest) and `npm run build` MUST pass before any implementation task is marked complete. When a module, provider, or UI feature is removed, its dedicated unit/integration tests and obsolete dependencies MUST be removed in the same task. New behavior (such as poke command parsing, proxy forwarding, and source routing) MUST include automated tests covering success and primary failure paths.

*Rationale*: Keeping the test suite green after every slice prevents regressions while aggressively pruning upstream code.

### VIII. Version Control Discipline
Automated agents MUST NEVER run `git commit` or `git push` without explicit approval from the user. Changes remain in the working tree for user review before committing. The upstream repository remote is kept as `upstream`; the user's own fork remote is managed separately as `origin`.

*Rationale*: Preserves explicit human control over fork history and upstream synchronization.

## Additional Constraints

- **License Compliance**: Retain upstream MIT license notices and attribution to `ZHANGTIANYAO1/teamspeak-music-bot` and its referenced projects.
- **No Premature Implementation**: During Spec Kit `constitution`, `specify`, and `clarify` phases, application source code, dependencies, and build artifacts MUST NOT be modified.
- **Binary Tooling Clarity**: External executables required at runtime (`ffmpeg`, `yt-dlp`) MUST be checked explicitly at startup or on first use and report clear remediation instructions when missing or outdated.
- **Secrets Hygiene**: Server passwords, proxy credentials, session secrets, and user identities MUST stay in local ignored configuration/data directories and MUST NOT be hardcoded or logged in full.

## Development Workflow & Quality Gates

- Follow the Spec Kit sequence strictly: `Constitution -> Specify -> Clarify -> Plan -> Tasks -> Analyze -> Implement -> Converge`.
- Keep changes minimal and scoped to the active feature spec and task list.
- Each task touching source code, dependencies, or UI strings MUST verify:
  1. `npm test` exits with code 0.
  2. `npm run build` exits with code 0.
  3. No China-specific packages remain in `package.json` or Chinese strings remain in active user-facing UI/chat paths once the de-localization task completes.

## Governance

This constitution supersedes ad-hoc preferences and upstream conventions where they conflict.

- **Amendments**: Proposed changes to any principle require explicit user review and approval, accompanied by an update to the `Last Amended` date and a semantic version bump:
  - **MAJOR**: Removal or backward-incompatible redefinition of a core principle.
  - **MINOR**: Addition of a new principle or material expansion of governance guidance.
  - **PATCH**: Clarifications, wording fixes, or non-semantic refinements.
- **Compliance Review**: Every specification, plan, task breakdown, and implementation review MUST verify alignment with Principles I–VIII before advancing to the next phase.
- **Sync Policy**: Templates under `.specify/templates/` are read dynamically at command time and must remain unmodified; conflicts between a feature artifact and this constitution are resolved in favor of this constitution.

**Version**: 1.0.0 | **Ratified**: 2026-12-25 | **Last Amended**: 2026-12-25
