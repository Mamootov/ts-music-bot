import { describe, it, expect, vi } from "vitest";
import { classifyConnectionError, formatConnectionError } from "./connection-errors.js";

describe("TeamSpeak connection error classification", () => {
  it("classifies unreachable server / DNS / timeout errors with actionable English hints", () => {
    const refused = classifyConnectionError(
      Object.assign(new Error("connect ECONNREFUSED 192.0.2.10:9987"), { code: "ECONNREFUSED" }),
      { host: "192.0.2.10", port: 9987 },
    );
    expect(refused.code).toBe("unreachable");
    expect(refused.message).toContain("192.0.2.10:9987");
    expect(refused.message).toMatch(/reachable|address|port/i);

    const dns = classifyConnectionError(
      Object.assign(new Error("getaddrinfo ENOTFOUND ts.invalid"), { code: "ENOTFOUND" }),
      { host: "ts.invalid", port: 9987 },
    );
    expect(dns.code).toBe("unreachable");
    expect(dns.message).toContain("ts.invalid");

    const sdkResolve = classifyConnectionError(
      new Error("could not resolve scarix.ir"),
      { host: "scarix.ir", port: 9987 },
    );
    expect(sdkResolve.code).toBe("unreachable");
    expect(sdkResolve.message).toContain("scarix.ir:9987");
    expect(sdkResolve.message).toMatch(/resolve|dns|srv/i);

    const timeout = classifyConnectionError(new Error("connect timeout after 15000ms"), {
      host: "ts.example.com",
      port: 9987,
    });
    expect(timeout.code).toBe("timeout");
    expect(timeout.message).toContain("ts.example.com:9987");
  });

  it("classifies wrong server password cleanly", () => {
    const result = classifyConnectionError(new Error("TS3 error id=1028 msg=invalid server password"));
    expect(result.code).toBe("server_password");
    expect(result.message).toMatch(/invalid server password/i);

    // @honeybbq/teamspeak ServerError shape: numeric code + "invalid password (code 1028)"
    const sdkErr = Object.assign(
      new Error("TeamSpeak server error: invalid password (code 1028)"),
      { code: 1028 },
    );
    expect(classifyConnectionError(sdkErr).code).toBe("server_password");
  });

  it("classifies wrong channel password cleanly", () => {
    const result = classifyConnectionError(new Error("TS3 error id=781 msg=invalid channel password"));
    expect(result.code).toBe("channel_password");
    expect(result.message).toMatch(/channel password/i);

    const sdkErr = Object.assign(
      new Error("TeamSpeak server error: invalid password (code 781)"),
      { code: 781 },
    );
    expect(classifyConnectionError(sdkErr).code).toBe("channel_password");
  });

  it("classifies duplicate bot identity / nickname already connected cleanly", () => {
    const nickInUse = classifyConnectionError(new Error("TS3 error id=513 msg=nickname is already in use"));
    expect(nickInUse.code).toBe("duplicate_identity");
    expect(nickInUse.message).toMatch(/already connected|already in use/i);

    const sdkNick = Object.assign(new Error("TeamSpeak server error: in use (code 513)"), { code: 513 });
    expect(classifyConnectionError(sdkNick).code).toBe("duplicate_identity");

    const sameId = classifyConnectionError(new Error("max clients with same identity reached"));
    expect(sameId.code).toBe("duplicate_identity");
    expect(sameId.message).toMatch(/identity/i);
  });

  it("formats an Error instance without crashing or emitting CJK characters", () => {
    const formatted = formatConnectionError(new Error("invalid server password"), { host: "127.0.0.1", port: 9987 });
    expect(formatted).toBeInstanceOf(Error);
    expect(formatted.message).toMatch(/server password/i);
    expect(formatted.message).not.toMatch(/[\u4e00-\u9fff]/);
    // Non-Error throwable handled safely
    const unknown = formatConnectionError("unexpected failure");
    expect(unknown.message).toContain("unexpected failure");
  });
});
