export type ConnectionErrorCode =
  | "unreachable"
  | "timeout"
  | "server_password"
  | "channel_password"
  | "duplicate_identity"
  | "unknown";

export interface ClassifiedConnectionError {
  code: ConnectionErrorCode;
  message: string;
}

export function classifyConnectionError(
  error: unknown,
  context: { host?: string; port?: number } = {},
): ClassifiedConnectionError {
  const errObj = (error && typeof error === "object" ? error : {}) as {
    code?: unknown;
    message?: unknown;
  };
  const errCode = typeof errObj.code === "string" ? errObj.code : "";
  const errNumCode = typeof errObj.code === "number" ? errObj.code : null;
  const rawMessage = typeof errObj.message === "string" ? errObj.message : String(error ?? "");
  const lower = rawMessage.toLowerCase();
  const target = context.host
    ? `${context.host}${context.port ? `:${context.port}` : ""}`
    : "the TeamSpeak server";

  if (
    errNumCode === 781 ||
    lower.includes("invalid channel password") ||
    lower.includes("channel password") ||
    lower.includes("id=781") ||
    /\(code\s+781\)/i.test(rawMessage)
  ) {
    return {
      code: "channel_password",
      message: "Could not join the configured channel: invalid channel password.",
    };
  }

  if (
    errNumCode === 1028 ||
    lower.includes("invalid server password") ||
    lower.includes("server password") ||
    lower.includes("id=1028") ||
    /\(code\s+1028\)/i.test(rawMessage)
  ) {
    return {
      code: "server_password",
      message: "TeamSpeak server rejected the connection: invalid server password.",
    };
  }

  if (
    errNumCode === 513 ||
    lower.includes("nickname is already in use") ||
    lower.includes("already in use") ||
    lower.includes("same identity") ||
    lower.includes("duplicate identity") ||
    lower.includes("already connected") ||
    lower.includes("id=513") ||
    /\(code\s+513\)/i.test(rawMessage)
  ) {
    return {
      code: "duplicate_identity",
      message: "Another client with this bot identity or nickname is already connected to the TeamSpeak server.",
    };
  }

  if (
    errCode === "ETIMEDOUT" ||
    lower.includes("connect timeout") ||
    lower.includes("handshake timeout") ||
    lower.includes("timed out")
  ) {
    return {
      code: "timeout",
      message: `Timed out connecting to ${target}. Verify the server address, voice port, and firewall rules.`,
    };
  }

  if (
    errCode === "ENOTFOUND" ||
    errCode === "EAI_AGAIN" ||
    lower.includes("could not resolve") ||
    lower.includes("enotfound") ||
    lower.includes("getaddrinfo")
  ) {
    return {
      code: "unreachable",
      message: `Could not resolve TeamSpeak server address ${target}. Check the hostname, port, DNS/SRV records, and network connectivity.`,
    };
  }

  if (
    errCode === "ECONNREFUSED" ||
    errCode === "EHOSTUNREACH" ||
    errCode === "ENETUNREACH" ||
    lower.includes("econnrefused") ||
    lower.includes("ehostunreach") ||
    lower.includes("enetunreach")
  ) {
    return {
      code: "unreachable",
      message: `Could not reach TeamSpeak server at ${target}. Check the server address, port, and network connectivity.`,
    };
  }

  return {
    code: "unknown",
    message: rawMessage
      ? `Failed to connect to ${target}: ${rawMessage}`
      : `Failed to connect to ${target}.`,
  };
}

export function formatConnectionError(
  error: unknown,
  context: { host?: string; port?: number } = {},
): Error {
  const classified = classifyConnectionError(error, context);
  const formatted = new Error(classified.message);
  (formatted as Error & { connectionCode?: ConnectionErrorCode }).connectionCode = classified.code;
  return formatted;
}
