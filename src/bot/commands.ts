export interface ParsedCommand {
  name: string;
  args: string;
  rawArgs: string[];
  flags: Set<string>;
}

/**
 * The fixed set of "admin" chat commands. This is the SINGLE source of truth
 * for which commands the channel-chat permission gate restricts. Everything
 * not in this set is public in channel chat.
 */
export const ADMIN_COMMANDS = new Set([
  "stop",
  "clear",
  "remove",
  "move",
  "vol",
  "mode",
  "autoplay",
]);

/**
 * Canonical set of recognized bot commands (including built-in aliases handled
 * directly by BotInstance.executeCommand). Used by parsePokeCommand so casual
 * poke text that is not a command yields null and triggers the usage hint.
 */
export const KNOWN_COMMANDS = new Set([
  "play",
  "add",
  "playnext",
  "pn",
  "search",
  "find",
  "pause",
  "resume",
  "stop",
  "next",
  "skip",
  "prev",
  "vol",
  "now",
  "queue",
  "list",
  "clear",
  "remove",
  "mode",
  "autoplay",
  "playlist",
  "album",
  "artist",
  "vote",
  "lyrics",
  "move",
  "follow",
  "save",
  "load",
  "queues",
  "help",
]);

function parseCommandBody(
  body: string,
  aliases: Record<string, string>,
): ParsedCommand | null {
  const trimmed = body.trim();
  if (!trimmed) return null;

  const parts = trimmed.split(/\s+/);
  let name = parts[0].toLowerCase();

  if (aliases[name]) {
    name = aliases[name].toLowerCase();
  }

  const flags = new Set<string>();
  const argParts: string[] = [];

  for (let i = 1; i < parts.length; i++) {
    if (
      parts[i].startsWith("-") &&
      parts[i].length === 2 &&
      /[a-zA-Z]/.test(parts[i][1])
    ) {
      flags.add(parts[i][1].toLowerCase());
    } else {
      argParts.push(parts[i]);
    }
  }

  return {
    name,
    args: argParts.join(" "),
    rawArgs: argParts,
    flags,
  };
}

export function parseCommand(
  message: string,
  prefix: string,
  aliases: Record<string, string> = {},
): ParsedCommand | null {
  const trimmed = message.trim();
  if (!trimmed.startsWith(prefix)) return null;

  const withoutPrefix = trimmed.slice(prefix.length);
  if (!withoutPrefix) return null;

  return parseCommandBody(withoutPrefix, aliases);
}

/**
 * Parse a TeamSpeak poke message where the command prefix (e.g. "!") is
 * optional. Returns null for empty messages or unrecognized command words so
 * callers can reply with the concise usage hint.
 */
export function parsePokeCommand(
  message: string,
  prefix: string,
  aliases: Record<string, string> = {},
): ParsedCommand | null {
  const trimmed = (message ?? "").trim();
  if (!trimmed) return null;

  const body = prefix && trimmed.startsWith(prefix)
    ? trimmed.slice(prefix.length)
    : trimmed;
  if (!body.trim()) return null;

  const parsed = parseCommandBody(body, aliases);
  if (!parsed || !KNOWN_COMMANDS.has(parsed.name)) return null;
  return parsed;
}

export function isAdminCommand(commandName: string): boolean {
  return ADMIN_COMMANDS.has(commandName);
}

/**
 * Decide whether a channel chat command may run, given the invoker's TS server
 * groups and the configured global admin groups.
 *
 * Allowed iff: (1) it is a public command, OR (2) enforcement is off
 * (adminGroups empty), OR (3) some invoker group is in adminGroups.
 * Per-bot poke allow-lists are intentionally NOT consulted here so adding a
 * poke user/group never locks out normal channel listeners.
 */
export function canRunCommand(
  commandName: string,
  invokerGroups: readonly (string | number)[],
  adminGroups: readonly number[],
): boolean {
  if (!isAdminCommand(commandName)) return true;
  if (adminGroups.length === 0) return true;
  const admin = new Set(adminGroups.map((g) => String(g)));
  return invokerGroups.some((g) => admin.has(String(g)));
}

/**
 * Decide whether a TeamSpeak user is authorized for poke / off-channel private
 * commands. Fails closed (returns false) when both effectivePokeGroups and
 * allowedUsers are empty.
 *
 * Checks trimmed exact UID match in `allowedUsers` first, then normalized
 * server-group ID intersection against `effectivePokeGroups`.
 */
export function isPokeAllowed(
  invokerUid: string,
  invokerGroups: readonly (string | number)[],
  effectivePokeGroups: readonly number[],
  allowedUsers: readonly string[],
): boolean {
  const uid = (invokerUid ?? "").trim();
  if (uid && allowedUsers.length > 0) {
    for (const entry of allowedUsers) {
      if (typeof entry === "string" && entry.trim() === uid) {
        return true;
      }
    }
  }
  if (effectivePokeGroups.length === 0) return false;
  const allowedGroupSet = new Set(effectivePokeGroups.map((g) => String(g)));
  return invokerGroups.some((g) => allowedGroupSet.has(String(g)));
}
