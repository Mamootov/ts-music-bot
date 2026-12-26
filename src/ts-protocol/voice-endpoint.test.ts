import { describe, expect, it, vi } from "vitest";
import { ResolveSource } from "@honeybbq/teamspeak/client";
import type { AddrResolver, ResolvedAddr, SrvRecord } from "@honeybbq/teamspeak/client";
import {
  DEFAULT_FALLBACK_DNS_SERVERS,
  TrackingVoiceEndpointResolver,
  createResilientIpv4Resolver,
  createResilientSrvResolver,
  formatVoiceAddress,
  getFallbackDnsServers,
  isLocalOnlyHostname,
  normalizeServerAddress,
  parseServerAddress,
} from "./voice-endpoint.js";

function result(addr: string): ResolvedAddr {
  return { addr, source: "test", expiry: new Date(0) };
}

function delegate(...addresses: string[]): AddrResolver {
  return {
    resolve: vi.fn(async () => addresses.map(result)),
  };
}

describe("TrackingVoiceEndpointResolver", () => {
  it("pins a DNS alias to the IPv4 endpoint used by the UDP connection", async () => {
    const resolveHost = vi.fn(async () => "203.0.113.20");
    const resolver = new TrackingVoiceEndpointResolver(
      delegate("voice-alias.example.com:9987"),
      resolveHost,
    );

    const resolved = await resolver.resolve("voice.example.com:9987");

    expect(resolveHost).toHaveBeenCalledWith("voice-alias.example.com");
    expect(resolved[0]?.addr).toBe("203.0.113.20:9987");
    expect(resolver.getEndpoint()).toEqual({ host: "203.0.113.20", port: 9987 });
  });

  it("preserves the port chosen by SRV/TSDNS discovery", async () => {
    const resolver = new TrackingVoiceEndpointResolver(
      delegate("srv-target.example.com:12000"),
      async () => "198.51.100.8",
    );

    expect((await resolver.resolve("voice.example.com:9987"))[0]?.addr).toBe(
      "198.51.100.8:12000",
    );
    expect(resolver.getEndpoint()?.port).toBe(12000);
  });

  it("keeps the SDK target as a safe fallback when A-record lookup fails", async () => {
    const original = "voice.example.com:9987";
    const resolver = new TrackingVoiceEndpointResolver(
      delegate(original),
      async () => {
        throw new Error("dns unavailable");
      },
    );

    expect((await resolver.resolve(original))[0]?.addr).toBe(original);
    expect(resolver.getEndpoint()).toEqual({ host: "voice.example.com", port: 9987 });
  });

  it("does not mutate secondary SDK candidates", async () => {
    const resolver = new TrackingVoiceEndpointResolver(
      delegate("first.example.com:9987", "second.example.com:9988"),
      async () => "192.0.2.4",
    );

    const resolved = await resolver.resolve("voice.example.com:9987");
    expect(resolved.map((candidate) => candidate.addr)).toEqual([
      "192.0.2.4:9987",
      "second.example.com:9988",
    ]);
  });

  it("clears the observed endpoint before a reconnect", async () => {
    const resolver = new TrackingVoiceEndpointResolver(
      delegate("voice.example.com:9987"),
      async () => "192.0.2.5",
    );
    await resolver.resolve("voice.example.com:9987");

    resolver.reset();

    expect(resolver.getEndpoint()).toBeNull();
  });

  it("rescues SRV-only domains when delegate returned Direct and A-record lookup fails", async () => {
    const directDelegate: AddrResolver = {
      resolve: vi.fn(async () => [
        { addr: "srv-only.example.ir:9987", source: ResolveSource.Direct, expiry: new Date(0) },
      ]),
    };
    const resolveHost = vi.fn(async (host: string) => {
      if (host === "srv-only.example.ir") {
        throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
      }
      if (host === "target.example.ir") {
        return "198.51.100.42";
      }
      throw new Error(`unexpected host ${host}`);
    });
    const fallbackSrv = vi.fn(async (name: string): Promise<readonly SrvRecord[]> => {
      expect(name).toBe("_ts3._udp.srv-only.example.ir");
      return [
        { name: "backup.example.ir.", port: 9988, priority: 20, weight: 1 },
        { name: "target.example.ir.", port: 6536, priority: 5, weight: 10 },
      ];
    });

    const resolver = new TrackingVoiceEndpointResolver(
      directDelegate,
      resolveHost,
      fallbackSrv,
    );

    const resolved = await resolver.resolve("srv-only.example.ir:9987");
    expect(fallbackSrv).toHaveBeenCalledTimes(1);
    expect(resolved[0]?.addr).toBe("198.51.100.42:6536");
    expect(resolved[0]?.source).toBe(ResolveSource.SRV);
    expect(resolved[1]?.addr).toBe("backup.example.ir:9988");
    expect(resolver.getEndpoint()).toEqual({ host: "198.51.100.42", port: 6536 });
  });
});

describe("createResilientSrvResolver", () => {
  it("returns primary SRV records without calling fallback when system DNS works", async () => {
    const expected: SrvRecord[] = [
      { name: "ts.example.com", port: 9987, priority: 5, weight: 1 },
    ];
    const primaryResolveSrv = vi.fn(async () => expected);
    const fallbackResolveSrv = vi.fn(async () => []);

    const resolveSrv = createResilientSrvResolver({
      primaryResolveSrv,
      fallbackResolveSrv,
    });

    expect(await resolveSrv("_ts3._udp.example.com")).toEqual(expected);
    expect(primaryResolveSrv).toHaveBeenCalledWith("_ts3._udp.example.com");
    expect(fallbackResolveSrv).not.toHaveBeenCalled();
  });

  it("falls back to public DNS when system c-ares fails with ECONNREFUSED or ETIMEOUT", async () => {
    const expected: SrvRecord[] = [
      { name: "tstg.ir", port: 6536, priority: 5, weight: 1 },
    ];
    for (const code of ["ECONNREFUSED", "ETIMEOUT", "ESERVFAIL", "EREFUSED"]) {
      const primaryResolveSrv = vi.fn(async () => {
        throw Object.assign(new Error(`querySrv ${code}`), { code });
      });
      const fallbackResolveSrv = vi.fn(async () => expected);

      const resolveSrv = createResilientSrvResolver({
        primaryResolveSrv,
        fallbackResolveSrv,
      });

      expect(await resolveSrv("_ts3._udp.scarix.ir")).toEqual(expected);
      expect(fallbackResolveSrv).toHaveBeenCalledTimes(1);
    }
  });

  it("does not query fallback DNS on definitive ENODATA or ENOTFOUND", async () => {
    for (const code of ["ENODATA", "ENOTFOUND"]) {
      const primaryError = Object.assign(new Error(`querySrv ${code}`), { code });
      const primaryResolveSrv = vi.fn(async () => {
        throw primaryError;
      });
      const fallbackResolveSrv = vi.fn(async () => [
        { name: "unexpected.example.com", port: 9987, priority: 1, weight: 1 },
      ]);

      const resolveSrv = createResilientSrvResolver({
        primaryResolveSrv,
        fallbackResolveSrv,
      });

      await expect(resolveSrv("_ts3._udp.plain.example.com")).rejects.toBe(primaryError);
      expect(fallbackResolveSrv).not.toHaveBeenCalled();
    }
  });

  it("skips fallback DNS for local-only hostnames and aborted signals", async () => {
    const primaryError = Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
    const primaryResolveSrv = vi.fn(async () => {
      throw primaryError;
    });
    const fallbackResolveSrv = vi.fn(async () => []);
    const resolveSrv = createResilientSrvResolver({
      primaryResolveSrv,
      fallbackResolveSrv,
    });

    await expect(resolveSrv("_ts3._udp.localhost")).rejects.toBe(primaryError);
    await expect(resolveSrv("_ts3._udp.office.local")).rejects.toBe(primaryError);
    await expect(resolveSrv("_ts3._udp.myserver")).rejects.toBe(primaryError);

    const ac = new AbortController();
    ac.abort(new Error("cancelled"));
    await expect(resolveSrv("_ts3._udp.scarix.ir", { signal: ac.signal })).rejects.toBe(
      primaryError,
    );
    expect(fallbackResolveSrv).not.toHaveBeenCalled();
  });
});

describe("createResilientIpv4Resolver", () => {
  it("returns IPv4 and IPv6 literals directly without DNS queries", async () => {
    const lookupIpv4 = vi.fn(async () => "192.0.2.1");
    const fallbackResolve4 = vi.fn(async () => ["192.0.2.2"]);
    const resolveHost = createResilientIpv4Resolver({ lookupIpv4, fallbackResolve4 });

    expect(await resolveHost("5.42.223.100")).toBe("5.42.223.100");
    expect(await resolveHost("::1")).toBe("::1");
    expect(lookupIpv4).not.toHaveBeenCalled();
    expect(fallbackResolve4).not.toHaveBeenCalled();
  });

  it("falls back to public resolve4 when OS lookup fails on a public domain", async () => {
    const lookupIpv4 = vi.fn(async () => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    });
    const fallbackResolve4 = vi.fn(async () => ["5.42.223.100"]);
    const resolveHost = createResilientIpv4Resolver({ lookupIpv4, fallbackResolve4 });

    expect(await resolveHost("tstg.ir")).toBe("5.42.223.100");
    expect(fallbackResolve4).toHaveBeenCalledWith("tstg.ir");
  });

  it("does not query public resolve4 for local-only hostnames", async () => {
    const err = Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    const lookupIpv4 = vi.fn(async () => {
      throw err;
    });
    const fallbackResolve4 = vi.fn(async () => ["192.0.2.9"]);
    const resolveHost = createResilientIpv4Resolver({ lookupIpv4, fallbackResolve4 });

    await expect(resolveHost("nas.local")).rejects.toBe(err);
    expect(fallbackResolve4).not.toHaveBeenCalled();
  });
});

describe("parseServerAddress / normalizeServerAddress", () => {
  it("extracts embedded ports, strips trailing dots, and preserves fallback port", () => {
    expect(parseServerAddress("ts.epiczone.top:5414", 9987)).toEqual({
      host: "ts.epiczone.top",
      port: 5414,
      hasExplicitPort: true,
    });
    expect(parseServerAddress("  scarix.ir.  ", 9987)).toEqual({
      host: "scarix.ir",
      port: 9987,
      hasExplicitPort: false,
    });
    expect(parseServerAddress("127.0.0.1:10000", 9987)).toEqual({
      host: "127.0.0.1",
      port: 10000,
      hasExplicitPort: true,
    });
    expect(parseServerAddress("[::1]:9988", 9987)).toEqual({
      host: "::1",
      port: 9988,
      hasExplicitPort: true,
    });
    expect(parseServerAddress("::1", 9987)).toEqual({
      host: "::1",
      port: 9987,
      hasExplicitPort: false,
    });
    expect(parseServerAddress("ts3server://freeroom.ir?port=11537", 9987)).toEqual({
      host: "freeroom.ir",
      port: 11537,
      hasExplicitPort: true,
    });
    expect(parseServerAddress("ts3server://ts.epiczone.top:5414", 9987)).toEqual({
      host: "ts.epiczone.top",
      port: 5414,
      hasExplicitPort: true,
    });
    expect(normalizeServerAddress("teamspeak", 9987)).toEqual({
      host: "teamspeak",
      port: 9987,
    });
    expect(formatVoiceAddress(normalizeServerAddress("::1", 9987))).toBe("[::1]:9987");
  });

  it("parses TS_DNS_SERVERS overrides and classifies local-only hostnames", () => {
    expect(getFallbackDnsServers(undefined)).toEqual([...DEFAULT_FALLBACK_DNS_SERVERS]);
    expect(getFallbackDnsServers("9.9.9.9, invalid, 1.1.1.1")).toEqual(["9.9.9.9", "1.1.1.1"]);
    expect(isLocalOnlyHostname("localhost")).toBe(true);
    expect(isLocalOnlyHostname("box.local")).toBe(true);
    expect(isLocalOnlyHostname("myserver")).toBe(true);
    expect(isLocalOnlyHostname("scarix.ir")).toBe(false);
  });
});
