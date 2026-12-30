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
    const request = new Request(url, { headers: req.headers.origin ? { Origin: req.headers.origin } : {} });
    const out = url.pathname === '/health' ? await health()
      : await shared(request, (req.headers.origin || '') + ' ' + req.url);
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
