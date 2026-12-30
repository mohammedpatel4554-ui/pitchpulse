// Runs worker.js on your own server. No keys are written in here: they come from /etc/pitchpulse.env
import http from 'node:http';

// Cloudflare has a built-in cache. Here worker.js uses its own memory copy, so this one does nothing.
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const worker = (await import('./worker.mjs')).default;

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
    const url = new URL('https://' + (req.headers.host || 'localhost') + req.url);
    const request = new Request(url, { headers: req.headers.origin ? { Origin: req.headers.origin } : {} });
    const out = url.pathname === '/health' ? await health()
      : await worker.fetch(request, process.env, { waitUntil: p => Promise.resolve(p).catch(() => {}) });
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  } catch (e) {
    console.error(e.message);
    res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://mohammedpatel4554-ui.github.io' });
    res.end('{"errors":["Server problem"]}');
  }
}).listen(Number(process.env.PORT) || 8787, '127.0.0.1');
