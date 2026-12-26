import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const source = () => readFileSync(join(currentDir, "Artist.vue"), "utf8");

describe("Artist page layout", () => {
  it("has no paginated All Songs browser section (play buttons queue the catalogue instead)", () => {
    const src = source();

    expect(src).not.toContain("ALL_SONGS_PAGE");
    expect(src).not.toContain("loadMoreSongs");
    expect(src).not.toContain("allSongs");
    expect(src).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it("keeps the English top tracks and albums sections", () => {
    const src = source();

    expect(src).toContain("Top Tracks");
    expect(src).toContain("Albums");
    expect(src).toContain("Show all");
  });

  it("plays through playArtist without an all flag (the server always loads everything)", () => {
    const src = source();

    expect(src).toContain("store.playArtist(artistId(), platform.value)");
    expect(src).not.toContain("playArtist(artistId(), platform.value, true)");
  });

  it("refetches when navigating between artists", () => {
    const src = source();

    expect(src).toContain("watch(");
    expect(src).toContain("route.params.id");
  });
});
