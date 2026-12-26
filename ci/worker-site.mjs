// Stage only public assets. Never write provider credentials to disk.
import { cpSync, mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const { WORKER_NAME: name, WORKER_HOST: host } = process.env;
if (!/^[a-z0-9][a-z0-9-]*$/.test(name || '') ||
    !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host || '')) {
  throw new Error('Set WORKER_NAME and WORKER_HOST (hostname only)');
}

const cache = 'public, max-age=300, no-transform';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function stage() {
  const dir = mkdtempSync(join(tmpdir(), 'worker-site-'));
  cpSync('docs', join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'assets', '_headers'), '/*\n  Cache-Control: ' + cache + '\n');
  const config = join(dir, 'wrangler.json');
  writeFileSync(config, JSON.stringify({
    name, compatibility_date: '2026-12-01', workers_dev: false, preview_urls: false,
    routes: [{ pattern: host, custom_domain: true }],
    assets: { directory: './assets', html_handling: 'auto-trailing-slash' },
  }));
  console.log(config);
}

async function verify(file, versioned) {
  const path = file.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '');
  const expected = digest(readFileSync(join('docs', file)));
  const url = new URL('/' + path, 'https://' + host);
  if (versioned) url.searchParams.set('revision', expected);
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (response.status !== 200 || digest(new Uint8Array(await response.arrayBuffer())) !== expected) {
    throw new Error('Content mismatch for ' + file);
  }
  const directives = (response.headers.get('cache-control') || '').toLowerCase().split(/,\s*/);
  if (!cache.split(', ').every(value => directives.includes(value))) {
    throw new Error('Cache policy mismatch for ' + file);
  }
  console.log(file, expected);
}

if (process.argv[2] === 'stage') stage();
else if (process.argv[2] === 'verify') {
  const files = readdirSync('docs', { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice('docs/'.length));
  for (let attempt = 0; ; attempt++) {
    try {
      await Promise.all(files.flatMap(file => [verify(file, true), verify(file, false)]));
      break;
    } catch (error) {
      if (attempt >= 11) throw error;
      console.warn(error.message);
      await sleep(30000);
    }
  }
} else throw new Error('Expected stage or verify');
