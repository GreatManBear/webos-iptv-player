// Builds the phone page the bundled service serves: bundled-service/src/phone-page
// as one self-contained HTML file. Each stylesheet link and script tag in
// index.html is replaced by its file inlined: a .ts script bundled by
// esbuild.
//
//   node scripts/build-phone-page.mjs <out.html>
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

// Phone browsers, not the TV: no webOS 4 limits here.
const TARGET = ['es2017', 'safari12', 'chrome70'];

export const PHONE_PAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'bundled-service', 'src', 'phone-page');

/** Every locale's messages, keyed by locale: English first, then by name. */
export function loadMessages(dir = PHONE_PAGE_DIR) {
  const locales = readdirSync(join(dir, 'messages'))
    .filter(name => name.endsWith('.json'))
    .map(name => name.slice(0, -'.json'.length))
    .sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : a.localeCompare(b)));
  const messages = {};
  for (const locale of locales) {
    messages[locale] = JSON.parse(readFileSync(join(dir, 'messages', `${locale}.json`), 'utf8'));
  }
  return messages;
}

function bundle(dir, file) {
  const result = buildSync({
    entryPoints: [join(dir, file)],
    bundle: true,
    format: 'iife',
    target: TARGET,
    write: false,
    legalComments: 'none',
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

function inline(dir, file) {
  const text = file.endsWith('.ts') ? bundle(dir, file) : readFileSync(join(dir, file), 'utf8');
  if (/<\/(script|style)/i.test(text)) throw new Error(`${file} would close its inline element`);
  return text;
}

// On Air Hub is the only login: its form asks for a username and password, and
// the other sources' forms stay out of sight, since the script still uses them.
function onAirOnly(html) {
  const edits = [
    ['<details class="config-group" open>', '<details class="config-group" style="display:none">'],
    [/<details class="config-group">(\s*)<summary><span class="config-type">XC<\/span><span data-message="xtreamAccount">Xtream account<\/span><\/summary>/,
      '<details class="config-group" open>$1<summary><span>On Air Hub</span></summary>'],
    [/<label class="config-field">\s*<span data-message="serverUrl">Server URL<\/span>\s*<input class="config-input" name="serverUrl"[^>]*>\s*<\/label>/,
      '<input name="serverUrl" type="hidden" value="https://onairhub.io">'],
    [/<details class="config-group">(\s*<summary><span class="config-type">EPG<)/, '<details class="config-group" style="display:none">$1'],
    [/<details class="config-group">(\s*<summary><span class="config-type">AI<)/, '<details class="config-group" style="display:none">$1'],
    ['<p class="subtitle">', '<p class="subtitle" style="display:none">'],
    ['<div class="upload-heading"', '<div class="upload-heading" style="display:none"'],
    ['<label class="drop" id="drop">', '<label class="drop" id="drop" style="display:none">'],
    ['<div class="section">Playlists</div>', '<div class="section" style="display:none">Playlists</div>'],
    ['<ul id="list">', '<ul id="list" style="display:none">'],
  ];
  return edits.reduce((page, [from, to]) => {
    const next = page.replace(from, to);
    if (next === page) throw new Error(`Phone page: nothing matches ${from}`);
    return next;
  }, html);
}

/** The phone page as one HTML string. */
export function buildPhonePage(dir = PHONE_PAGE_DIR, { onAir = false } = {}) {
  const source = readFileSync(join(dir, 'index.html'), 'utf8');
  const html = (onAir ? onAirOnly(source) : source)
    .replace(/<link rel="stylesheet" href="([\w.-]+)">\n/g, (_tag, file) => `<style>\n${inline(dir, file)}</style>\n`)
    .replace(/<script src="([\w.-]+)"><\/script>\n/g, (_tag, file) => `<script>\n${inline(dir, file)}</script>\n`);
  if (/<link rel="stylesheet"|<script src=/.test(html)) throw new Error('index.html has a resource the build does not inline');
  return html;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = process.argv[2];
  if (!out) throw new Error('Usage: node scripts/build-phone-page.mjs <out.html>');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, buildPhonePage(PHONE_PAGE_DIR, { onAir: process.env.ON_AIR_ONLY !== '0' }));
}
