import fs from "node:fs";
import path from "node:path";

/** Platforms with a persisted credential blob (Jellyfin stores JSON access token/userId/deviceId). */
type CookiePlatform = "jellyfin";

export interface CookieStore {
  save(platform: CookiePlatform, cookie: string): void;
  load(platform: CookiePlatform): string;
}

export function createCookieStore(cookieDir: string): CookieStore {
  if (!fs.existsSync(cookieDir)) {
    fs.mkdirSync(cookieDir, { recursive: true });
  }

  function write(platform: CookiePlatform, cookie: string): void {
    const filePath = path.join(cookieDir, `${platform}.json`);
    fs.writeFileSync(
      filePath,
      JSON.stringify({ cookie, updatedAt: new Date().toISOString() }),
      { encoding: "utf-8", mode: 0o600 }
    );
  }

  return {
    save(platform: CookiePlatform, cookie: string): void {
      write(platform, cookie);
    },

    load(platform: CookiePlatform): string {
      const filePath = path.join(cookieDir, `${platform}.json`);
      if (!fs.existsSync(filePath)) return "";
      try {
        const data = JSON.parse(fs.readFileSync(filePath, "utf-8"));
        return typeof data?.cookie === "string" ? data.cookie : "";
      } catch {
        return "";
      }
    },
  };
}
