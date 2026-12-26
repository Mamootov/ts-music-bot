import {
  Resolver as DnsResolver,
  lookup,
  resolveSrv as systemResolveSrv,
} from "node:dns/promises";
import { isIP } from "node:net";
import { Resolver, ResolveSource } from "@honeybbq/teamspeak/client";
import type {
  AddrResolver,
  ResolvedAddr,
  SrvRecord,
} from "@honeybbq/teamspeak/client";

export interface ResolvedVoiceEndpoint {
  host: string;
  port: number;
}

export interface ParsedServerAddress extends ResolvedVoiceEndpoint {
  hasExplicitPort: boolean;
}

export type ResolveIpv4 = (host: string) => Promise<string>;
export type SrvLookupFn = (
  name: string,
  options?: { readonly signal?: AbortSignal },
) => Promise<readonly SrvRecord[]>;

export const DEFAULT_FALLBACK_DNS_SERVERS = [
  "8.8.8.8",
  "1.1.1.1",
  "9.9.9.9",
] as const;

const FALLBACK_DNS_TIMEOUT_MS = 2_000;
const NICKNAME_LOOKUP_TIMEOUT_MS = 3_000;
const SRV_RESCUE_CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_TS_PORT = 9_987;

function parseValidPort(raw: string | null | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return port;
}

function stripTrailingDots(host: string): string {
  return isIP(host) === 0 ? host.replace(/\.+$/, "") : host;
}

/**
 * Parse a TeamSpeak server address entered by a user. Supports plain hostnames,
 * server nicknames, IPv4, bare or bracketed IPv6, `host:port`, `[ipv6]:port`,
 * and `ts3server://` / `ts://` bookmark URLs.
 */
export function parseServerAddress(
  rawHost: string,
  fallbackPort: number = DEFAULT_TS_PORT,
): ParsedServerAddress {
  const safeFallbackPort =
    Number.isInteger(fallbackPort) && fallbackPort >= 1 && fallbackPort <= 65_535
      ? fallbackPort
      : DEFAULT_TS_PORT;
  const trimmed = rawHost.trim();
  if (!trimmed) {
    return { host: "", port: safeFallbackPort, hasExplicitPort: false };
  }

  if (/^(?:ts3server|ts):\/\//i.test(trimmed)) {
    try {
      const parsedUrl = new URL(trimmed.replace(/^(?:ts3server|ts):\/\//i, "http://"));
      const rawHostname = parsedUrl.hostname.startsWith("[") && parsedUrl.hostname.endsWith("]")
        ? parsedUrl.hostname.slice(1, -1)
        : parsedUrl.hostname;
      const host = stripTrailingDots(rawHostname);
      const explicitPort =
        parseValidPort(parsedUrl.port) ?? parseValidPort(parsedUrl.searchParams.get("port"));
      if (host) {
        return {
          host,
          port: explicitPort ?? safeFallbackPort,
          hasExplicitPort: explicitPort !== null,
        };
      }
    } catch {
      // Fall through to host:port parsing if the URI is malformed
    }
  }

  if (trimmed.startsWith("[")) {
    const closingBracket = trimmed.indexOf("]");
    if (closingBracket > 1) {
      const bracketHost = trimmed.slice(1, closingBracket);
      const rest = trimmed.slice(closingBracket + 1);
      if (rest === "") {
        return { host: bracketHost, port: safeFallbackPort, hasExplicitPort: false };
      }
      if (rest.startsWith(":")) {
        const explicitPort = parseValidPort(rest.slice(1));
        if (explicitPort !== null) {
          return { host: bracketHost, port: explicitPort, hasExplicitPort: true };
        }
      }
    }
  }

  if (isIP(trimmed) === 6) {
    return { host: trimmed, port: safeFallbackPort, hasExplicitPort: false };
  }

  const firstColon = trimmed.indexOf(":");
  if (firstColon > 0 && firstColon === trimmed.lastIndexOf(":")) {
    const candidateHost = stripTrailingDots(trimmed.slice(0, firstColon));
    const explicitPort = parseValidPort(trimmed.slice(firstColon + 1));
    if (candidateHost && explicitPort !== null) {
      return { host: candidateHost, port: explicitPort, hasExplicitPort: true };
    }
  }

  return {
    host: stripTrailingDots(trimmed),
    port: safeFallbackPort,
    hasExplicitPort: false,
  };
}

export function normalizeServerAddress(
  rawHost: string,
  fallbackPort: number = DEFAULT_TS_PORT,
): ResolvedVoiceEndpoint {
  const { host, port } = parseServerAddress(rawHost, fallbackPort);
  return { host, port };
}

function parseVoiceAddress(address: string): ResolvedVoiceEndpoint | null {
  let host: string;
  let rawPort: string;

  if (address.startsWith("[")) {
    const closingBracket = address.indexOf("]");
    if (closingBracket < 0 || address[closingBracket + 1] !== ":") return null;
    host = address.slice(1, closingBracket);
    rawPort = address.slice(closingBracket + 2);
  } else {
    const separator = address.lastIndexOf(":");
    if (separator <= 0) return null;
    host = address.slice(0, separator);
    rawPort = address.slice(separator + 1);
  }

  const port = parseValidPort(rawPort);
  if (host.length === 0 || port === null) {
    return null;
  }
  return { host, port };
}

export function formatVoiceAddress(endpoint: ResolvedVoiceEndpoint): string {
  return endpoint.host.includes(":")
    ? `[${endpoint.host}]:${endpoint.port}`
    : `${endpoint.host}:${endpoint.port}`;
}

export function getFallbackDnsServers(
  envValue: string | undefined = process.env.TS_DNS_SERVERS,
): string[] {
  if (envValue) {
    const configured = envValue
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => isIP(entry) !== 0);
    if (configured.length > 0) return configured;
  }
  return [...DEFAULT_FALLBACK_DNS_SERVERS];
}

export function isLocalOnlyHostname(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/\.+$/, "");
  if (!clean) return true;
  if (isIP(clean) !== 0) return true;
  if (
    clean === "localhost" ||
    clean.endsWith(".localhost") ||
    clean.endsWith(".local") ||
    clean.endsWith(".lan") ||
    clean.endsWith(".internal") ||
    clean.endsWith(".home.arpa")
  ) {
    return true;
  }
  return !clean.includes(".");
}

function extractSrvDomain(srvName: string): string {
  return srvName.replace(/^(?:_[^.]+\.)+/i, "");
}

function isDefinitiveNoRecordError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "ENODATA" || code === "ENOTFOUND";
}

function createFallbackDnsResolver(): DnsResolver {
  const resolver = new DnsResolver({
    timeout: FALLBACK_DNS_TIMEOUT_MS,
    tries: 1,
  });
  resolver.setServers(getFallbackDnsServers());
  return resolver;
}

async function queryFallbackSrv(
  name: string,
  options?: { readonly signal?: AbortSignal },
): Promise<readonly SrvRecord[]> {
  const signal = options?.signal;
  if (signal?.aborted) {
    throw signal.reason ?? new Error("Aborted");
  }
  const resolver = createFallbackDnsResolver();
  const onAbort = () => {
    try {
      resolver.cancel();
    } catch {
      // Ignore cancel errors if lookup already settled
    }
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await resolver.resolveSrv(name);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Wraps Node's c-ares `resolveSrv` with a public-DNS fallback.
 *
 * On Windows (especially when virtual network adapters advertise IPv6 site-local
 * DNS like `fec0:0:0:ffff::1`), Node's c-ares can fall back to `127.0.0.1` and
 * reject every SRV query with `ECONNREFUSED`. Some routers/VPN stubs also fail
 * SRV queries with `ETIMEOUT`/`ESERVFAIL`/`EREFUSED`. Falling back to public
 * recursive DNS restores SRV/TSDNS discovery while keeping healthy OS/LAN DNS
 * untouched.
 */
export function createResilientSrvResolver(deps?: {
  primaryResolveSrv?: (name: string) => Promise<readonly SrvRecord[]>;
  fallbackResolveSrv?: SrvLookupFn;
}): SrvLookupFn {
  const primary = deps?.primaryResolveSrv ?? ((name: string) => systemResolveSrv(name));
  const fallback = deps?.fallbackResolveSrv ?? queryFallbackSrv;

  return async (name: string, options?: { readonly signal?: AbortSignal }) => {
    try {
      return await primary(name);
    } catch (primaryError) {
      if (
        options?.signal?.aborted ||
        isDefinitiveNoRecordError(primaryError) ||
        isLocalOnlyHostname(extractSrvDomain(name))
      ) {
        throw primaryError;
      }
      return await fallback(name, options);
    }
  };
}

export function createResilientIpv4Resolver(deps?: {
  lookupIpv4?: (host: string) => Promise<string>;
  fallbackResolve4?: (host: string) => Promise<string[]>;
}): ResolveIpv4 {
  const primaryLookup =
    deps?.lookupIpv4 ??
    (async (host: string) => (await lookup(host, { family: 4 })).address);
  const fallbackResolve4 =
    deps?.fallbackResolve4 ??
    (async (host: string) => {
      const resolver = createFallbackDnsResolver();
      return resolver.resolve4(host);
    });

  return async (host: string): Promise<string> => {
    if (isIP(host) !== 0) return host;
    try {
      return await primaryLookup(host);
    } catch (primaryError) {
      if (isLocalOnlyHostname(host)) {
        throw primaryError;
      }
      try {
        const addresses = await fallbackResolve4(host);
        const first = addresses.find((addr) => isIP(addr) === 4);
        if (first) return first;
      } catch {
        // Preserve primary error if fallback also fails
      }
      throw primaryError;
    }
  };
}

function createBoundedNicknameFetch(
  baseFetch: typeof globalThis.fetch = globalThis.fetch,
): typeof globalThis.fetch {
  return (input, init) => {
    const timeoutSignal = AbortSignal.timeout(NICKNAME_LOOKUP_TIMEOUT_MS);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
    return baseFetch(input, { ...init, signal });
  };
}

function createDefaultVoiceDelegate(): AddrResolver {
  return new Resolver({
    resolveSrv: createResilientSrvResolver(),
    nicknameLookup: true,
    fetch: createBoundedNicknameFetch(),
  });
}

/**
 * Uses the SDK's normal SRV/TSDNS/nickname discovery, then pins its selected
 * hostname to the IPv4 address that the UDP connection will use. Besides making
 * the connection target observable, this gives all bots a common registry scope
 * when one is configured with a DNS alias and another with the underlying IP.
 */
export class TrackingVoiceEndpointResolver implements AddrResolver {
  private endpoint: ResolvedVoiceEndpoint | null = null;
  private readonly delegate: AddrResolver;
  private readonly resolveHost: ResolveIpv4;
  private readonly fallbackSrv: SrvLookupFn | null;

  constructor(
    delegate?: AddrResolver,
    resolveHost?: ResolveIpv4,
    fallbackSrv?: SrvLookupFn | null,
  ) {
    this.delegate = delegate ?? createDefaultVoiceDelegate();
    this.resolveHost = resolveHost ?? createResilientIpv4Resolver();
    // Only enable secondary public-DNS SRV rescue when using the default
    // delegate (or when explicitly supplied), so unit tests that inject a
    // mock delegate remain completely offline and deterministic.
    this.fallbackSrv =
      fallbackSrv !== undefined
        ? fallbackSrv
        : delegate === undefined
          ? queryFallbackSrv
          : null;
  }

  async resolve(
    input: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<readonly ResolvedAddr[]> {
    this.endpoint = null;
    const candidates = await this.delegate.resolve(input, options);
    const selected = candidates[0];
    if (!selected) return candidates;

    const parsed = parseVoiceAddress(selected.addr);
    if (!parsed) return candidates;

    try {
      const pinned = {
        host: await this.resolveHost(parsed.host),
        port: parsed.port,
      };
      this.endpoint = pinned;
      return [
        { ...selected, addr: formatVoiceAddress(pinned) },
        ...candidates.slice(1),
      ];
    } catch {
      // If the delegate fell back to a direct lookup (e.g., a router or VPN
      // DNS stub falsely returned ENODATA/ENOTFOUND for SRV) and the hostname
      // has no A record either, try public DNS SRV once before giving up.
      if (
        this.fallbackSrv &&
        selected.source === ResolveSource.Direct &&
        !isLocalOnlyHostname(parsed.host) &&
        !options?.signal?.aborted
      ) {
        const rescued = await this.tryRescueViaFallbackSrv(parsed.host, options?.signal);
        if (rescued) return rescued;
      }

      // Preserve the SDK's original target if local A-record resolution fails.
      // The connection may still succeed through platform-specific resolution;
      // the registry then falls back to the logical host + resolved port.
      this.endpoint = parsed;
      return candidates;
    }
  }

  private async tryRescueViaFallbackSrv(
    host: string,
    signal?: AbortSignal,
  ): Promise<readonly ResolvedAddr[] | null> {
    if (!this.fallbackSrv) return null;
    try {
      const records = await this.fallbackSrv(`_ts3._udp.${host}`, { signal });
      if (!records || records.length === 0) return null;
      const sorted = [...records].sort((a, b) =>
        a.priority !== b.priority ? a.priority - b.priority : b.weight - a.weight,
      );
      const expiry = new Date(Date.now() + SRV_RESCUE_CACHE_TTL_MS);
      const srvCandidates: ResolvedAddr[] = sorted
        .map((srv) => ({
          host: stripTrailingDots(srv.name.trim()),
          port: srv.port,
        }))
        .filter(
          (entry) =>
            entry.host.length > 0 &&
            Number.isInteger(entry.port) &&
            entry.port >= 1 &&
            entry.port <= 65_535,
        )
        .map((entry) => ({
          addr: formatVoiceAddress(entry),
          source: ResolveSource.SRV,
          expiry,
        }));
      const first = srvCandidates[0];
      if (!first) return null;
      const firstParsed = parseVoiceAddress(first.addr);
      if (!firstParsed) return srvCandidates;
      try {
        const pinned = {
          host: await this.resolveHost(firstParsed.host),
          port: firstParsed.port,
        };
        this.endpoint = pinned;
        return [
          { ...first, addr: formatVoiceAddress(pinned) },
          ...srvCandidates.slice(1),
        ];
      } catch {
        this.endpoint = firstParsed;
        return srvCandidates;
      }
    } catch {
      return null;
    }
  }

  reset(): void {
    this.endpoint = null;
  }

  getEndpoint(): ResolvedVoiceEndpoint | null {
    return this.endpoint ? { ...this.endpoint } : null;
  }
}
