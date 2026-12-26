import { existsSync, readdirSync, readFileSync } from "node:fs";
import { posix, join } from "node:path";

function collectMarkdownFiles() {
  const files = [];
  for (const rootDoc of ["README.md", "CHANGELOG.md"]) {
    if (existsSync(rootDoc)) files.push(rootDoc);
  }
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = posix.join(dir, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith(".md")) files.push(rel);
    }
  };
  walk("docs");
  return files;
}

const docs = new Map();
for (const file of collectMarkdownFiles()) {
  const body = readFileSync(file, "utf8").replace(/^\x60{3}.*?^\x60{3}/gms, "");
  const anchors = new Set([...body.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)].map(m => m[1]));
  for (const [, title] of body.matchAll(/^#{1,6} +(.+)$/gm)) {
    const base = title.trim().toLowerCase().replace(/<[^>]*>/g, "").replace(/[^\p{L}\p{N} _-]/gu, "").replaceAll(" ", "-");
    let id = base;
    for (let n = 1; anchors.has(id); n++) id = base + "-" + n;
    anchors.add(id);
  }
  docs.set(file, { body, anchors });
}

let links = 0;
for (const [file, { body }] of docs) {
  for (const [, md, html] of body.matchAll(/\]\(([^)\s]+)\)|(?:src|href)="([^"]+)"/g)) {
    const url = md ?? html;
    if (/^(?:https?:|mailto:|\/\/)/i.test(url)) continue;
    const [rawPath, hash] = url.split("#").map(decodeURIComponent);
    const target = rawPath ? posix.join(posix.dirname(file), rawPath) : file;
    links++;
    const exists = target.startsWith("..") ? false : existsSync(join(...target.split("/")));
    if (!exists || (hash && !docs.get(target)?.anchors.has(hash))) {
      console.error(file, "→", url, "missing file or heading");
      process.exitCode = 1;
    }
  }
}
console.log("Checked", links, "local references across", docs.size, "documents");
