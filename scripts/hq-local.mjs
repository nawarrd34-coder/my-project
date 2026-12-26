#!/usr/bin/env node
/**
 * The local test version of the headquarters, in one command: npm run hq:local
 *
 * Installs what is missing, builds when something changed, and opens the headquarters on this computer only. The records stay in the
 * folder .data. Nothing is published. Works on Windows, macOS, Linux and in a GitHub Codespace, whose address is private to its owner.
 *
 *   npm run hq:local -- --phone       also reachable from a phone on the same Wi-Fi (asks for a code before the owner account is made)
 *   npm run hq:local -- --port 3001   another port
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), data = path.join(root, '.data'), args = process.argv.slice(2);
const phone = args.includes('--phone'), buildOnly = args.includes('--build-only'), port = Number(args[args.indexOf('--port') + 1] && args.includes('--port') ? args[args.indexOf('--port') + 1] : process.env.PORT || 3000);
const say = (s = '') => console.log(s), stop = (s) => { console.error(`\n${s}\n`); process.exit(1); };
const env = { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' };

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 20 || (major === 20 && minor < 18)) stop(`This needs Node.js 20.18 or newer, and this computer has ${process.versions.node}. Install the LTS version from https://nodejs.org and try again.`);
if (!Number.isInteger(port) || port < 1024 || port > 65535) stop('The port must be a number from 1024 to 65535.');
process.chdir(root); mkdirSync(data, { recursive: true });

const run = (what, file, list, extra = {}) => { say(what); const r = spawnSync(process.execPath, [file, ...list], { cwd: root, stdio: 'inherit', env: { ...env, ...extra } }); if (r.status !== 0) stop('That step failed. The lines above say why.'); };
const sum = (parts) => { const h = createHash('sha256'); for (const p of parts) h.update(p); return h.digest('hex'); };
const mark = (name) => path.join(data, `${name}.done`), done = (name, v) => existsSync(mark(name)) && readFileSync(mark(name), 'utf8') === v;
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => { const f = path.join(dir, e.name); return e.isDirectory() ? files(f) : [f]; }).sort();

// 1. Packages, exactly as the lock file lists them
const lock = sum([readFileSync('package-lock.json')]);
if (!existsSync('node_modules/next/package.json') || !done('packages', lock)) {
  const npm = process.env.npm_execpath;
  if (!npm || !/npm-cli\.js$/.test(npm)) { if (!existsSync('node_modules/next/package.json')) stop('Start this with: npm run hq:local'); }
  else { run('Installing packages. The first time takes a few minutes.', npm, ['ci', '--no-audit', '--no-fund'], { NODE_ENV: 'development' }); writeFileSync(mark('packages'), lock); }
}
const { default: nextEnv } = await import(pathToFileURL(path.join(root, 'node_modules', '@next', 'env', 'dist', 'index.js')).href);
const settings = { ...nextEnv.loadEnvConfig(root, false, { info() {}, error: console.error }).combinedEnv, ...process.env };
if (phone && settings.DATABASE_URL?.trim()) stop('Phone mode is not encrypted, so it only works with the test records on this computer. Remove DATABASE_URL first, or start without --phone.');
if (args.includes('--check')) process.exit(0);
// 2. The build, only when a source file changed
const sources = ['src', 'public', 'assets'].filter(existsSync).flatMap(files).concat(['next.config.ts', 'postcss.config.mjs', 'tsconfig.json', 'package-lock.json'].filter(existsSync));
const code = sum(sources.flatMap((f) => { const s = statSync(f); return [f, String(s.size), s.size < 2e6 ? readFileSync(f) : String(s.mtimeMs)]; }));
if (!existsSync('.next/BUILD_ID') || !done('build', code)) {
  rmSync(mark('build'), { force: true });
  run('Preparing the headquarters. This takes a minute or two after an update.', path.join('node_modules', 'next', 'dist', 'bin', 'next'), ['build']);
  writeFileSync(mark('build'), code);
}
if (buildOnly) { say('Ready.'); process.exit(0); }

// 3. The server
const host = phone ? '0.0.0.0' : '127.0.0.1';
const free = await new Promise((ok) => { const s = createServer(); s.once('error', () => ok(false)); s.listen(port, host, () => s.close(() => ok(true))); });
if (!free) stop(`Something already uses port ${port}. If that is the headquarters, open http://localhost:${port}/hq. Otherwise try: npm run hq:local -- --port ${port + 1}`);

const { CODESPACE_NAME: space, GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: domain } = process.env;
const away = space && domain ? `https://${space}-${port}.${domain}` : null, secret = randomBytes(24).toString('hex'), code1 = phone ? randomBytes(4).toString('hex') : '';
// An empty value here wins over the same name in .env.local, so a setting meant for the real site can't end up in the test version.
const child = spawn(process.execPath, [path.join('node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-H', host, '-p', String(port)], {
  cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...env, HQ_EMBEDDED_DB: '1', CRON_SECRET: secret, HQ_SETUP_TOKEN: code1, HQ_PUBLIC_URL: away ?? '' },
});
let ready = false;
child.stdout.on('data', (d) => { if (ready && !/^\s*$/.test(String(d))) process.stdout.write(d); });
let ending = false;
const end = () => { if (ending) return; ending = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 8000).unref(); };
process.on('SIGINT', end); process.on('SIGTERM', end);
child.on('exit', (c) => { say('\nThe headquarters is closed. Its records are kept in the folder .data.'); process.exit(c ?? 0); });

const here = `http://127.0.0.1:${port}`;
let health = null;
for (let i = 0; i < 120 && !health; i++) { await new Promise((r) => setTimeout(r, 500)); health = await fetch(`${here}/api/hq/health`).then((r) => r.json()).catch(() => null); }
if (!health?.database) { console.error('\nThe headquarters started, but its records could not be opened. The lines above say why.'); end(); }
else {
  ready = true;
  const lan = phone ? Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => `http://${a.address}:${port}/hq`) : [];
  say('\n  YouthStudio headquarters: local test version\n');
  say(`  Open            ${away ? `${away}/hq   (private: GitHub asks for your own account)` : `http://localhost:${port}/hq`}`);
  for (const a of lan) say(`  On your phone   ${a}`);
  if (phone) { say(`  Setup token     ${code1}   (asked once, to create the owner account)`); say('  Everyone on this Wi-Fi can reach the sign-in page, and the connection is not encrypted. Use it at home, with demo data only.'); }
  say(`  Records         ${settings.DATABASE_URL?.trim() ? 'your own database (DATABASE_URL)' : 'the folder .data on this computer'}`);
  say('  Close it        Ctrl + C\n');
  // The background work a host's schedule would start: every five minutes, and once now.
  const work = () => fetch(`${here}/api/hq/cron`, { headers: { authorization: `Bearer ${secret}` } }).catch(() => {});
  void work(); setInterval(work, 300_000).unref();
}
