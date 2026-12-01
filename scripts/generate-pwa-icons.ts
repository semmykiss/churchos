/**
 * One-off: generate PWA icons from public/logo.svg using sharp (already a dep).
 * Regular icons (192/512) + maskable variants with extra safe-zone padding.
 * Run: bun scripts/generate-pwa-icons.ts
 *
 * librsvg (via sharp) does not apply <style> CSS classes reliably, so the
 * logo's class-based fills are inlined as presentation attributes first.
 */
import sharp from "sharp";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const raw = readFileSync(join(root, "public", "logo.svg"), "utf8").replace(/<\?xml[\s\S]*?\?>/, "");

// inline the <style> classes onto the elements (librsvg-safe)
const inner = raw
  .replace(/class="st194"/, 'fill="#2D2D2D" stroke="#FFFFFF" stroke-width="0.6317" stroke-miterlimit="10"')
  .replace(/<g class="z-breathe">/, '<g fill="#FFFFFF">')
  .replace(/class="st23"/g, 'fill="#FFFFFF"')
  .replace(/<defs>[\s\S]*?<\/defs>/, "")
  // unwrap the root <svg …> — a nested <svg> inside <g> creates its own viewport
  // and breaks the transform math; we only want its children
  .replace(/^[\s\S]*?<svg[^>]*>/, "")
  .replace(/<\/svg>\s*$/, "");

// center the 30x30 logo geometry at `scale`% of a 512 canvas (maskable needs a bigger safe zone)
const padded = (scale: number) => {
  const size = Math.round(512 * scale);
  const offset = Math.round((512 - size) / 2);
  return `<g transform="translate(${offset} ${offset}) scale(${size / 30})">${inner}</g>`;
};

const jobs: Array<{ name: string; inner: string; size: number }> = [
  { name: "pwa-192.png", inner: padded(1.0), size: 192 },
  { name: "pwa-512.png", inner: padded(1.0), size: 512 },
  { name: "pwa-maskable-192.png", inner: padded(0.76), size: 192 },
  { name: "pwa-maskable-512.png", inner: padded(0.76), size: 512 },
];

for (const job of jobs) {
  // no backdrop: the logo's own tile is the icon surface
  const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${job.inner}</svg>`;
  await sharp(Buffer.from(doc)).resize(job.size, job.size).png().toFile(join(root, "public", job.name));
  console.log(`✓ public/${job.name} (${job.size}×${job.size})`);
}
// apple-touch-icon (iOS home screen — opaque, rounded corners applied by iOS)
const apple = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${padded(0.94)}</svg>`;
await sharp(Buffer.from(apple)).resize(180, 180).png().toFile(join(root, "public", "apple-touch-icon.png"));
console.log("✓ public/apple-touch-icon.png (180×180)");
