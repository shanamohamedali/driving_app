// Draws the Povaam logo and writes every app's icons. Run after changing the logo:
//   node scripts/make-icons.mjs
// Needs Google Chrome or Microsoft Edge installed (used headless to turn the SVG into PNGs).
// Set CHROME=/path/to/chrome if it isn't found.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The mark: a P whose bowl is a forward arrow ("Povaam" means "let's go"), stroked like the site's road-sign arrows. */
export const markPath = 'M10.5 24.75V7.75m0 0h5.25l5.75 5.75-5.75 5.75H10.5';

const mark = (color, scale = 1) =>
  `<path d="${markPath}" transform="translate(16 16) scale(${scale}) translate(-16 -16)" stroke="${color}" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;

/** Rounded tile for browsers and home screens; full-bleed square with a smaller mark for "maskable" (Android crops it). */
const tile = ([bg, fg]) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${bg}"/>${mark(fg)}</svg>`;
const maskable = ([bg, fg]) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="${bg}"/>${mark(fg, 0.8)}</svg>`;

const GREEN = ['#00684a', '#ffffff'];
const apps = {
  web: GREEN,
  customer: GREEN,
  driver: ['#16181d', '#3ecf8e'],
  admin: ['#2c3e55', '#ffffff'],
};

const chrome = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p));
if (!chrome) throw new Error('Chrome or Edge not found. Set CHROME=/path/to/chrome');

const work = mkdtempSync(join(tmpdir(), 'povaam-icons-'));
const render = (svg, size, out) => {
  const html = join(work, 'icon.html');
  writeFileSync(html, `<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  execFileSync(chrome, [
    '--headless',
    '--disable-gpu',
    '--hide-scrollbars',
    `--user-data-dir=${join(work, 'profile')}`,
    '--default-background-color=00000000',
    `--window-size=${size},${size}`,
    `--screenshot=${out}`,
    pathToFileURL(html).href,
  ], { stdio: 'ignore' });
};

try {
  for (const [app, colors] of Object.entries(apps)) {
    const dir = new URL(`../apps/${app}/public/`, import.meta.url);
    writeFileSync(new URL('favicon.svg', dir), tile(colors));
    render(tile(colors), 192, fileURLToPath(new URL('icon-192.png', dir)));
    render(tile(colors), 512, fileURLToPath(new URL('icon-512.png', dir)));
    render(maskable(colors), 512, fileURLToPath(new URL('icon-maskable-512.png', dir)));
    console.log(`icons written: apps/${app}/public`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
