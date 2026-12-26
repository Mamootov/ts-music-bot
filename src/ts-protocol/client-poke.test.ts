import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Client as SDKClient, ClientOptions as SDKClientOptions } from "@honeybbq/teamspeak/client";
import { asClientID, type PokeEvent, type UID } from "@honeybbq/teamspeak";
import { TS3Client, toTS3PokeEvent, type TS3PokeEvent } from "./client.js";
import type { Logger } from "../logger.js";

class FakeSdkClient extends EventEmitter {
  clientID = 0;
  channelID = 1n;
  uid = "bot-uid=";
  readonly addr: string;
  readonly options: SDKClientOptions;

  constructor(addr: string, options: SDKClientOptions) {
    super();
    this.addr = addr;
    this.options = options;
  }

  async connect(): Promise<void> {
    this.clientID = 42;
  }

  async disconnect(): Promise<void> {
    this.emit("disconnected", { error: undefined, willReconnect: false });
  }

  async send(): Promise<Record<string, string>[]> {
    return [];
  }
}

describe("TS3Client poke event handling", () => {
  let client: TS3Client;
  let sdk: FakeSdkClient;

  beforeEach(async () => {
    const logger = {
      info() {},
      warn() {},
      error() {},
      debug() {},
    } as unknown as Logger;

    client = new TS3Client(
      {
        host: "localhost",
        port: 9987,
        queryPort: 10011,
        nickname: "PokeBot",
        serverProtocol: "ts3",
        sdkClientFactory: (_identity, addr, _nickname, sdkOptions) => {
          sdk = new FakeSdkClient(addr, sdkOptions);
          return sdk as unknown as SDKClient;
        },
      },
      logger,
    );
    await client.connect();
  });

  afterEach(() => {
    client.disconnect();
  });

  it("maps PokeEvent to TS3PokeEvent with normalized string invokerId", () => {
    const raw: PokeEvent = {
      invokerID: asClientID(17),
      invokerName: "Alice",
      invokerUID: "alice-uid=" as UID,
      message: "play Pink Floyd",
    };
    expect(toTS3PokeEvent(raw)).toEqual({
      invokerId: "17",
      invokerName: "Alice",
      invokerUid: "alice-uid=",
      message: "play Pink Floyd",
    });
  });

  it("binds sdkClient 'poked' event and emits typed TS3PokeEvent", () => {
    const received: TS3PokeEvent[] = [];
    client.on("poked", (ev: TS3PokeEvent) => received.push(ev));

    sdk.emit("poked", {
      invokerID: asClientID(12),
      invokerName: "Bob",
      invokerUID: "bob-uid=" as UID,
      message: "!skip",
    } satisfies PokeEvent);

    expect(received).toEqual([
      {
        invokerId: "12",
        invokerName: "Bob",
        invokerUid: "bob-uid=",
        message: "!skip",
      },
    ]);
  });

  it("ignores self-pokes where invokerID matches this.clientId", () => {
    const received: TS3PokeEvent[] = [];
    client.on("poked", (ev: TS3PokeEvent) => received.push(ev));

    sdk.emit("poked", {
      invokerID: asClientID(42),
      invokerName: "PokeBot",
      invokerUID: "bot-uid=" as UID,
      message: "skip",
    } satisfies PokeEvent);

    expect(received).toHaveLength(0);
  });

  it("ignores pokes arriving after disconnect", () => {
    const received: TS3PokeEvent[] = [];
    client.on("poked", (ev: TS3PokeEvent) => received.push(ev));

    client.disconnect();

    sdk.emit("poked", {
      invokerID: asClientID(12),
      invokerName: "Bob",
      invokerUID: "bob-uid=" as UID,
      message: "pause",
    } satisfies PokeEvent);

    expect(received).toHaveLength(0);
  });

  it("normalizes host:port server addresses before passing addr to the SDK client", async () => {
    const logger = {
      info() {},
      warn() {},
      error() {},
      debug() {},
    } as unknown as Logger;
    let capturedAddr = "";
    const hostPortClient = new TS3Client(
      {
        host: "ts.epiczone.top:5414",
        port: 9987,
        queryPort: 10011,
        nickname: "AddrBot",
        serverProtocol: "ts3",
        sdkClientFactory: (_identity, addr, _nickname, sdkOptions) => {
          capturedAddr = addr;
          return new FakeSdkClient(addr, sdkOptions) as unknown as SDKClient;
        },
      },
      logger,
    );

    await hostPortClient.connect();
    expect(capturedAddr).toBe("ts.epiczone.top:5414");
    expect(hostPortClient.getHost()).toBe("ts.epiczone.top");
    hostPortClient.disconnect();
  });
});
