// Every place that names a logo picture must name one that exists, at the size it says.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { GET } from "../app/sw.js/route";

vi.mock("next/font/local", () => ({ default: () => ({ variable: "" }) }));
vi.mock("@/components/Nav", () => ({ default: () => null }));
vi.mock("@/components/RegisterServiceWorker", () => ({ default: () => null }));
vi.mock("../app/globals.css", () => ({}));

const file = (url: string) => `public${url}`;
function size(url: string) {
  const png = readFileSync(file(url));
  expect(png.toString("latin1", 1, 4)).toBe("PNG");
  return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;
}

describe("the logo pictures", () => {
  it("the app's own list (Android) names real pictures of the right size", () => {
    const { icons } = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8")) as { icons: { src: string; sizes: string; purpose?: string }[] };
    for (const i of icons) {
      if (i.src.endsWith(".png")) expect(size(i.src)).toBe(i.sizes);
      else expect(existsSync(file(i.src))).toBe(true);
    }
    expect(icons.some((i) => i.purpose === "maskable")).toBe(true);
  });

  it("so do the pages: browser tab, iPhone icon, iPhone opening screens and the shared link", async () => {
    const { metadata } = await import("../app/layout");
    const icons = metadata.icons as { icon: { url: string; sizes: string }[]; apple: string };
    expect(size(icons.icon[0].url)).toBe(icons.icon[0].sizes);
    expect(existsSync(file(icons.icon[1].url))).toBe(true);
    expect(size(icons.apple)).toBe("180x180");

    const opening = (metadata.appleWebApp as { startupImage: { url: string; media: string }[] }).startupImage;
    for (const o of opening) {
      const [w, h, dots] = [...o.media.matchAll(/: (\d+)/g)].map((m) => Number(m[1]));
      expect(size(o.url)).toBe(`${w * dots}x${h * dots}`);
    }
    expect(opening.map((o) => o.url.split("/").pop()).sort()).toEqual(readdirSync("public/opening").sort());

    const [share] = (metadata.openGraph as { images: { url: string; width: number; height: number }[] }).images;
    expect(size(share.url)).toBe(`${share.width}x${share.height}`);
    // WhatsApp leaves out pictures that are too heavy.
    expect(readFileSync(file(share.url)).length).toBeLessThan(300_000);
  });

  it("the old icon names, still in pages saved on phones, lead to the new pictures", async () => {
    const { default: config } = await import("../next.config.mjs");
    const rules = (await config.rewrites!()) as { source: string; destination: string }[];
    expect(rules.map((r) => r.source).sort()).toEqual(["/icon-180.png", "/icon-192.png", "/icon-512.png", "/icon-mask-512.png", "/icon.svg"]);
    for (const r of rules) expect(existsSync(file(r.destination))).toBe(true);
  });

  it("the files saved for offline use exist, or no phone could finish an update", async () => {
    const shell = JSON.parse(/const SHELL = (\[.*?\]);/.exec(await GET().text())![1]) as string[];
    const files = shell.filter((s) => s.includes("."));
    expect(files).toContain("/logo.svg");
    for (const f of files) expect(existsSync(file(f))).toBe(true);
  });
});
