import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CJK_RE = /[\u4e00-\u9fff]/;

const EXCLUDED_FILES = new Set([
  "scripts/lib/console-log.mjs",
]);

function walkActiveFiles(relDir: string): string[] {
  const absDir = path.join(ROOT, relDir);
  if (!fs.existsSync(absDir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const relPath = path.posix.join(relDir.replace(/\\/g, "/"), entry.name);
    if (entry.isDirectory()) {
      results.push(...walkActiveFiles(relPath));
    } else {
      if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) continue;
      if (EXCLUDED_FILES.has(relPath)) continue;
      results.push(relPath);
    }
  }
  return results;
}

describe("China dependency & CJK regression gates (T060 / SC-003 / SC-004)", () => {
  it("contains zero CJK characters in all active non-test backend, WebUI, and launcher files (SC-003)", () => {
    const explicitFiles = [
      "README.md",
      "CHANGELOG.md",
      "web/index.html",
      "scripts/check-native.mjs",
      "scripts/download-binaries.mjs",
      "scripts/setup-ytdlp.mjs",
      "scripts/start.bat",
      "scripts/setup.bat",
      "scripts/setup.sh",
      "scripts/install.sh",
      "run.bat",
      "run.sh",
    ].filter((rel) => fs.existsSync(path.join(ROOT, rel)));

    const allFiles = [
      ...walkActiveFiles("src"),
      ...walkActiveFiles("web/src"),
      ...walkActiveFiles("docs"),
      ...walkActiveFiles("scripts/docker"),
      ...explicitFiles,
    ];

    expect(allFiles.length).toBeGreaterThan(20);

    const offenders: Array<{ file: string; line: number; sample: string }> = [];
    for (const rel of allFiles) {
      if (EXCLUDED_FILES.has(rel)) continue;
      const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (CJK_RE.test(lines[i])) {
          offenders.push({
            file: rel,
            line: i + 1,
            sample: lines[i].trim().slice(0, 120),
          });
        }
      }
    }

    expect(offenders, `Found unexpected CJK characters:\n${JSON.stringify(offenders, null, 2)}`).toEqual([]);
  });

  it("contains zero China-specific runtime packages in package.json (SC-004)", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };

    const allDeps = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ]);

    const banned = [
      "NeteaseCloudMusicApi",
      "@sansenjian/qq-music-api",
      "koa",
      "@koa/router",
      "koa-bodyparser",
      "koa-static",
    ];

    const found = banned.filter((name) => allDeps.has(name));
    expect(found, `Forbidden China runtime dependencies still present: ${found.join(", ")}`).toEqual([]);
  });
});
