// Runs worker.js on your own server. No keys are written in here: they come from /etc/pitchpulse.env
import http from 'node:http';

// Cloudflare has a built-in cache. Here worker.js uses its own memory copy, so this one does nothing.
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const worker = (await import('./worker.mjs')).default;

// API-Football's Pro plan refuses more than 5 calls a second or 300 a minute. Calls wait their turn here.
const straight = globalThis.fetch, sent = [];
let line = Promise.resolve();
function turn() {
  line = line.then(async () => {
    for (;;) {
      const now = Date.now();
      while (sent.length && now - sent[0] >= 60000) sent.shift();
      const lately = sent.filter(t => now - t < 1050);
      if (lately.length < 4 && sent.length < 280) break;
      await new Promise(done => setTimeout(done, lately.length >= 4 ? lately[0] + 1050 - now : sent[0] + 60000 - now));
    }
    sent.push(Date.now());
  });
  return line;
}
globalThis.fetch = async (url, options) => {
  if (String(url).startsWith('https://v3.football.api-sports.io/') && !String(url).endsWith('/status')) await turn();
  return straight(url, options);
};

// Requests for the same thing that arrive together share one call to the data service
const waiting = new Map();
function shared(request, key) {
  let job = waiting.get(key);
  if (!job) {
    job = worker.fetch(request, process.env, { waitUntil: p => Promise.resolve(p).catch(() => {}) })
      .then(async out => ({ status: out.status, headers: [...out.headers], body: await out.arrayBuffer() }))
      .finally(() => waiting.delete(key));
    waiting.set(key, job);
  }
  return job.then(x => new Response(x.body, { status: x.status, headers: x.headers }));
}

// The app itself is passed on from GitHub Pages, so uploading there updates this address too
const PAGES = 'https://mohammedpatel4554-ui.github.io', HOST = 'pitchpulse.duckdns.org';
const FILES = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/sw.js': ['sw.js', 'text/javascript'], '/manifest.json': ['manifest.json', 'application/manifest+json'], '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'], '/icon-512.png': ['icon-512.png', 'image/png'] };
const copies = new Map();
async function page(path) {
  const [file, type] = FILES[path];
  let copy = copies.get(file);
  if (!copy || Date.now() - copy.at > 60000) {
    try {
      const res = await fetch(PAGES + '/pitchpulse/' + file);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      copy = { at: Date.now(), body: await res.arrayBuffer() };
      copies.set(file, copy);
    } catch (e) { if (!copy) throw e; } // GitHub being slow or down: keep serving the last copy
  }
  return new Response(copy.body, { headers: { 'Content-Type': type, 'Cache-Control': 'no-cache' } });
}

// A browser sends no Origin when the app and its data share an address, so it is filled in
function originOf(req) {
  const { origin, referer } = req.headers, own = 'https://' + HOST;
  if (origin === own || (!origin && (req.headers['sec-fetch-site'] === 'same-origin' || String(referer || '').startsWith(own + '/')))) return PAGES;
  return origin || '';
}

// open /health in a browser to check the server. It never shows a key.
async function health() {
  const keys = Object.fromEntries(['APIF_KEY', 'GUARDIAN_KEY', 'YT_KEY', 'BSD_KEY'].map(k => [k, process.env[k] ? 'added' : 'missing']));
  let apiFootball = 'ok';
  try {
    const res = await fetch('https://v3.football.api-sports.io/status', { headers: { 'x-apisports-key': process.env.APIF_KEY || '' } });
    const errors = Object.values((await res.json()).errors || {});
    if (!res.ok || errors.length) apiFootball = errors.join(' ') || 'HTTP ' + res.status;
  } catch (e) { apiFootball = 'could not be reached'; }
  return new Response(JSON.stringify({ apiFootball, keys }, null, 2), { headers: { 'Content-Type': 'application/json' } });
}

http.createServer(async (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    const started = Date.now();
    const url = new URL('https://' + (req.headers.host || 'localhost') + req.url);
    const origin = originOf(req);
    const request = new Request(url, { headers: origin ? { Origin: origin } : {} });
    const out = url.pathname === '/health' ? await health()
      : Object.hasOwn(FILES, url.pathname) ? await page(url.pathname)
      : await shared(request, origin + ' ' + req.url);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    const body = Buffer.from(await out.arrayBuffer());
    res.end(body);
    // note anything slow or refused, to find what holds the app up. No keys are in these lines.
    const ms = Date.now() - started, problem = (body.toString('utf8', 0, 600).match(/"errors":\s*(\{[^}]*\}|\["[^\]]*\])/) || [])[1];
    if (ms > 700 || problem || out.status >= 400) console.log(out.status, ms + 'ms', body.length + 'b', url.pathname + url.search, problem || '');
  } catch (e) {
    console.error(e.message);
    res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://mohammedpatel4554-ui.github.io' });
    res.end('{"errors":["Server problem"]}');
  }
}).listen(Number(process.env.PORT) || 8787, '127.0.0.1');
