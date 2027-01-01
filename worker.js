// PitchPulse Worker: keeps your API keys secret and caches answers for everyone.
// Add Secrets in Cloudflare: APIF_KEY, GUARDIAN_KEY and, for match highlights, YT_KEY.
const SITE = 'https://mohammedpatel4554-ui.github.io';

// Cloudflare's cache does nothing on a free workers.dev address, so answers are also held in the
// Worker's own memory. It lasts while the Worker stays busy, and every visitor on it shares it.
const memory = new Map();
let held = 0;
const forget = k => { const m = memory.get(k); if (m) { held -= m.body.length; memory.delete(k); } };
const store = {
  async match(req) {
    const m = memory.get(req.url);
    if (m && Date.now() < m.until) return new Response(m.body, { headers: m.headers });
    if (m) forget(req.url);
    return caches.default.match(req);
  },
  async put(req, res) {
    const headers = [...res.headers], age = Number((/max-age=(\d+)/.exec(res.headers.get('Cache-Control') || '') || [])[1]) || 0;
    const body = await res.text();
    forget(req.url);
    if (age && body.length < 4e6) {
      memory.set(req.url, { body, headers, until: Date.now() + age * 1000 });
      held += body.length;
      for (const k of memory.keys()) { if (held <= 24e6) break; forget(k); }
    }
    return caches.default.put(req, new Response(body, { headers }));
  }
};

const refused = (res, text) => res.status === 429 || /too many requests|"ratelimit"/i.test(text);

// A whole day of fixtures, or everything live. These answers are big, so they are passed
// straight through without being unpacked, which keeps within the free plan's processing time.
async function fixtures(url, env, ctx, cors) {
  const headers = { ...cors, 'Content-Type': 'application/json' };
  const date = url.searchParams.get('date');
  const today = new Date().toISOString().slice(0, 10);
  // the days either side of today count as current, because of time zones
  const seconds = !date || Math.abs(Date.parse(date) - Date.parse(today)) <= 86400000 ? 30 : date < today ? 3600 : 600;
  const cache = store, key = new Request(url.toString());
  const hit = await cache.match(key);
  if (hit) return new Response(hit.body, { headers: { ...headers, 'Cache-Control': 'public, max-age=' + seconds } });
  const spareKey = new Request(url.toString() + (url.search ? '&' : '?') + 'spare=1');
  const ask = async () => {
    let res, body;
    for (const pause of [0, 300, 700, 1500]) {
      if (pause) await new Promise(done => setTimeout(done, pause));
      res = await fetch('https://v3.football.api-sports.io/fixtures' + url.search, { headers: { 'x-apisports-key': env.APIF_KEY } });
      body = await res.text();
      if (!refused(res, body.slice(0, 600))) break;
    }
    const good = res.ok && /"errors":\s*\[\]/.test(body.slice(0, 600));
    if (good) ctx.waitUntil(Promise.all([
      cache.put(key, new Response(body, { headers: { 'Cache-Control': 'public, max-age=' + seconds } })),
      cache.put(spareKey, new Response(body, { headers: { 'Cache-Control': 'public, max-age=86400', 'X-Saved': String(Date.now()) } }))
    ]));
    return { good, out: new Response(body, { status: res.ok ? 200 : res.status, headers: { ...headers, 'Cache-Control': good ? 'public, max-age=' + seconds : 'no-store' } }) };
  };
  const spare = await cache.match(spareKey);
  const age = spare ? (Date.now() - Number(spare.headers.get('X-Saved'))) / 1000 : Infinity;
  const old = () => new Response(spare.body, { headers: { ...headers, 'Cache-Control': 'no-store' } });
  // a recent copy goes out straight away and the new one is fetched behind it
  if (age < (seconds === 30 ? 60 : 6 * 3600)) { ctx.waitUntil(ask().catch(() => {})); return old(); }
  const fresh = await ask().catch(() => null);
  // if the data service says no, a slightly older list beats an error
  if ((!fresh || !fresh.good) && age < (seconds === 30 ? 600 : 86400)) return old();
  return fresh ? fresh.out : new Response('{"errors":["Data service unreachable"]}', { status: 502, headers });
}

// Only these channels, or the two clubs' own, count as official
const CHANNELS = /^(sky sports( football| premier league| efl)?|premier sports|tnt sports( football)?|premier league|bbc sport|match of the day|itv sport|efl|sky bet efl|the emirates fa cup|bundesliga|laliga( ea sports)?|serie a|ligue 1( mcdonald's)?|uefa|dazn( football)?|cbs sports golazo( america)?|spfl|conmebol libertadores|major league soccer|eredivisie|liga portugal)$/i;

// The main UK channel for each competition is picked first; other official ones are the backup
function preferred(league) {
  const sky = [/^sky sports premier league$/i, /^sky sports( football| efl)?$/i], tnt = [/^tnt sports/i];
  const list = {
    'eng.1': sky, 'eng.2': [sky[1]], 'eng.3': [sky[1]], 'eng.4': [sky[1]], 'eng.league_cup': [sky[1]], 'sco.1': [sky[1]],
    'eng.fa': [...tnt, /^the emirates fa cup$/i, /^bbc sport$/i],
    'uefa.champions': tnt, 'uefa.europa': tnt, 'uefa.europa.conf': tnt,
    'esp.1': [/^premier sports$/i, /^laliga/i], 'ita.1': [...tnt, /^serie a$/i],
    'ger.1': [/^sky sports football$/i, /^sky sports/i, /^bundesliga$/i], 'fra.1': [/^ligue 1/i]
  };
  return list[league] || [];
}

// ---- Team names as video titles write them ----
const plain = t => String(t).toLowerCase().replace(/&#39;|&quot;|[.'’]/g, '').replace(/&amp;|&/g, ' and ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ø/g, 'o').replace(/[^a-z0-9]+/g, ' ').trim();
const ALIASES = [
  ['manchester united', 'man united', 'man utd', 'manchester utd'], ['manchester city', 'man city'], ['tottenham', 'spurs', 'tottenham hotspur'],
  ['wolves', 'wolverhampton wanderers', 'wolverhampton'], ['nottingham forest', 'nottm forest', 'notts forest', 'forest'], ['newcastle', 'newcastle united'],
  ['brighton', 'brighton and hove albion'], ['west ham', 'west ham united'], ['leeds', 'leeds united'], ['sheffield united', 'sheffield utd', 'sheff utd', 'sheff united'],
  ['sheffield wednesday', 'sheffield wed', 'sheff wed'], ['west brom', 'west bromwich albion', 'west bromwich'], ['qpr', 'queens park rangers'],
  ['paris saint germain', 'psg', 'paris sg'], ['bayern munich', 'bayern munchen', 'bayern'], ['borussia monchengladbach', 'monchengladbach', 'gladbach'],
  ['borussia dortmund', 'dortmund', 'bvb'], ['bayer leverkusen', 'leverkusen'], ['inter', 'inter milan', 'internazionale'], ['ac milan', 'milan'],
  ['atletico madrid', 'atletico', 'atleti'], ['athletic club', 'athletic bilbao'], ['sporting cp', 'sporting lisbon', 'sporting'], ['marseille', 'olympique marseille'], ['lyon', 'olympique lyonnais']
];
// first words that belong to more than one club, so they can't stand alone
const SHARED = ['manchester', 'sheffield', 'bristol', 'west', 'real', 'dundee', 'inter', 'sporting', 'athletic', 'new york'];
function teamNames(...given) {
  const out = new Set();
  given.map(plain).filter(Boolean).forEach(name => {
    const short = name.replace(/^(afc|fc) | (fc|afc)$/g, '');
    const stem = short.replace(/ (united|city|town|albion|hotspur|wanderers|rovers)$/, '');
    [name, short, SHARED.includes(stem) ? short : stem].forEach(n => out.add(n));
    ALIASES.filter(group => group.includes(short)).forEach(group => group.forEach(n => out.add(n)));
  });
  return [...out].filter(n => n.length > 2);
}
function named(title, names) {
  // "Inter Milan" is not AC Milan
  const text = ' ' + (names.includes('ac milan') ? title.replace(/inter milan/g, 'inter') : title) + ' ';
  return names.some(n => text.includes(' ' + n + ' '));
}

// Newest uploads of the official channels. This costs 1 YouTube unit, where a search costs 100 out of 10,000 a day.
const HANDLES = ['SkySportsPremierLeague', 'SkySportsFootball', 'footballontntsports', 'bbcsport'];
const channelIds = new Map(); // also filled in by searches, as they turn up official channels
let handlesAsked = 0, uploadsAt = 0, uploadList = [], uploadJob = null;
const youtube = (path, env) => fetch('https://www.googleapis.com/youtube/v3/' + path + '&key=' + env.YT_KEY);
async function uploads(env) {
  if (Date.now() - uploadsAt < 600000) return uploadList;
  if (!uploadJob) uploadJob = (async () => {
    if (Date.now() - handlesAsked > 21600000) {
      handlesAsked = Date.now();
      await Promise.all(HANDLES.map(async h => {
        const res = await youtube('channels?part=id&forHandle=' + h, env);
        const id = res.ok && ((await res.json()).items || [])[0]?.id;
        if (id) channelIds.set(id, true);
      }));
    }
    const lists = await Promise.all([...channelIds.keys()].slice(0, 20).map(async id => {
      const res = await youtube('playlistItems?part=snippet&maxResults=50&playlistId=UU' + id.slice(2), env);
      return res.ok ? ((await res.json()).items || []).map(v => ({ id: { videoId: v.snippet.resourceId.videoId }, snippet: v.snippet })) : [];
    }));
    uploadList = lists.flat(); uploadsAt = Date.now();
    return uploadList;
  })().catch(() => uploadList).finally(() => { uploadJob = null; });
  return uploadJob;
}

async function highlights(url, env, ctx, cors) {
  const p = k => (url.searchParams.get(k) || '').slice(0, 60);
  const json = (body, seconds) => new Response(JSON.stringify(body), { headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': seconds ? 'public, max-age=' + seconds : 'no-store' } });
  // open /highlights?...&test=1 in a browser to see why nothing shows. The key is never printed.
  const test = url.searchParams.has('test');
  const report = info => new Response(JSON.stringify(info, null, 2), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  if (test && !env.YT_KEY) return report({ problem: 'No secret called YT_KEY was found. Check the name, then Deploy.' });
  if (!env.YT_KEY || !p('home') || !p('away') || !/^\d{4}-\d{2}-\d{2}$/.test(p('date'))) return json({});
  const key = new Request(url.toString()), searched = new Request(url.toString() + '&searched=1');
  const hit = await store.match(key);
  if (hit && !test) return hit;

  const home = teamNames(p('home'), p('h2')), away = teamNames(p('away'), p('a2'));
  const clubs = [p('home'), p('away'), p('h2'), p('a2')].map(plain);
  const from = Date.parse(p('date') + 'T00:00:00Z'), order = preferred(p('league'));
  const rank = v => { const i = order.findIndex(r => r.test(v.snippet.channelTitle.trim())); return i < 0 ? order.length : i; };
  const pick = items => items.filter(v => {
    const title = plain(v.snippet.title), channel = v.snippet.channelTitle.trim(), at = Date.parse(v.snippet.publishedAt);
    // only videos from this game's week or so, not the reverse fixture or an old season
    return at >= from && at < from + 10 * 86400000 &&
      /highlights/.test(title) && !/efootball|fc ?2\d|gameplay|prediction|preview|reaction|u18|u21|women|wsl/.test(title) &&
      (CHANNELS.test(channel) || clubs.includes(plain(channel).replace(/ (fc|football club|official)$/, ''))) &&
      named(title, home) && named(title, away);
  }).sort((a, b) => rank(a) - rank(b))[0];

  let found = pick(await uploads(env)), items = [], problem = '';
  if (!found && (test || !(await store.match(searched)))) {
    const res = await youtube('search?part=snippet&type=video&maxResults=50&q=' + encodeURIComponent(p('home') + ' v ' + p('away') + ' highlights') + '&publishedAfter=' + p('date') + 'T00:00:00Z&publishedBefore=' + new Date(from + 10 * 86400000).toISOString().slice(0, 19) + 'Z', env);
    if (res.ok) {
      items = (await res.json()).items || [];
      items.filter(v => CHANNELS.test(v.snippet.channelTitle.trim())).forEach(v => { if (v.snippet.channelId) channelIds.set(v.snippet.channelId, true); });
      found = pick(items);
    } else {
      const why = await res.json().catch(() => ({}));
      problem = (why.error && why.error.message) || 'HTTP ' + res.status;
      console.log('YouTube refused the search', res.status, problem);
    }
    // don't spend another search on this game for a while (sooner if YouTube said no)
    await store.put(searched, new Response('1', { headers: { 'Cache-Control': 'max-age=' + (res.ok ? 7200 : 600) } }));
  }
  if (test) return report({ chosen: found ? found.snippet.title : 'none', youtubeProblem: problem || undefined, results: items.map(v => v.snippet.channelTitle + ' | ' + v.snippet.title) });
  const out = json(found ? { id: found.id.videoId, title: found.snippet.title.replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"'), channel: found.snippet.channelTitle } : {}, found ? 86400 : 600);
  ctx.waitUntil(store.put(key, out.clone()));
  return out;
}

// Where each shootout penalty went, from BSD. Only asked for matches that reach penalties.
async function bsdShots(url, env, ctx, cors) {
  const reply = (body, age) => new Response(JSON.stringify(body), { headers: { ...cors, 'Content-Type': 'application/json', ...(age ? { 'Cache-Control': 'public, max-age=' + age } : {}) } });
  const p = k => (url.searchParams.get(k) || '').slice(0, 60);
  if (!env.BSD_KEY || !p('home') || !p('away') || !/^\d{4}-\d{2}-\d{2}$/.test(p('date'))) return reply({ found: false });
  const cache = store, key = new Request(url.toString()), hit = await cache.match(key);
  if (hit) return hit;
  const ask = async path => {
    const res = await fetch('https://sports.bzzoiro.com/api/v2/' + path, { headers: { Authorization: 'Token ' + env.BSD_KEY } });
    if (!res.ok) throw new Error('BSD ' + res.status);
    return res.json();
  };
  const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\b(afc|fc|cf)\b/g, '').replace(/[^a-z0-9]/g, '');
  const same = (a, b) => { const x = plain(a), y = plain(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };
  const named = (e, side) => { const t = e[side + '_team'] || e[side]; return t && typeof t === 'object' ? t.name : t; };
  try {
    const day = 86400000, at = Date.parse(p('date')), iso = t => new Date(t).toISOString().slice(0, 10);
    let found;
    for (const name of [p('home'), p('away')]) {
      const list = await ask('events/?' + new URLSearchParams({ team_name: name, date_from: iso(at - day), date_to: iso(at + day) }));
      found = (list.results || list || []).find(e => same(named(e, 'home'), p('home')) && same(named(e, 'away'), p('away')));
      if (found) break;
    }
    if (!found) return reply({ found: false }, 60);
    const stats = await ask('events/' + Number(found.id) + '/stats/');
    const shots = (stats.shotmap || (stats.stats && stats.stats.shotmap) || []).filter(s => s.sit === 'shootout')
      .map(s => ({ home: !!s.home, min: s.min, type: s.type, where: s.gml || '' }));
    const out = reply({ found: true, shots }, 20);
    ctx.waitUntil(cache.put(key, out.clone()));
    return out;
  } catch (e) {
    return reply({ found: false });
  }
}

// Market value and advanced stats from BSD (sports.bzzoiro.com).
// Its player numbers differ from API-Football's, so a player is matched on date of birth and name.
async function bsdPlayer(url, env, ctx, cors) {
  const reply = (body, age) => new Response(JSON.stringify(body), { headers: { ...cors, 'Content-Type': 'application/json', ...(age ? { 'Cache-Control': 'public, max-age=' + age } : {}) } });
  const p = k => url.searchParams.get(k) || '';
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!env.BSD_KEY || !p('name') || ![p('dob'), p('from'), p('to')].every(d => day.test(d))) return reply({ found: false });
  const cache = store, key = new Request(url.toString()), hit = await cache.match(key);
  if (hit) return hit;
  const ask = async path => {
    const res = await fetch('https://sports.bzzoiro.com/api/v2/' + path, { headers: { Authorization: 'Token ' + env.BSD_KEY } });
    if (!res.ok) throw new Error('BSD ' + res.status);
    return res.json();
  };
  const plain = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ');
  const words = plain(p('name').slice(0, 60)).split(' ').filter(w => w.length > 1);
  if (!words.length) return reply({ found: false });
  try {
    let player;
    // full name first, then surname alone
    for (const term of new Set([words.join(' '), words[words.length - 1]])) {
      const list = await ask('players/?name=' + encodeURIComponent(term) + '&gender=all&ordering=-market_value_eur&limit=100');
      player = (list.results || []).find(x => x.date_of_birth === p('dob') && words.some(w => plain(x.name).includes(w)));
      if (player) break;
    }
    if (!player) { const none = reply({ found: false }, 3600); ctx.waitUntil(cache.put(key, none.clone())); return none; }
    const log = await ask('players/' + player.id + '/stats/?date_from=' + p('from') + '&date_to=' + p('to') + '&limit=200').catch(() => null);
    const played = ((log && log.results) || []).filter(m => m.minutes_played > 0);
    const skip = /^(id|player_id|event_id|team_id|market_value_eur|rating|bsd_rating|best_ball_carry_progression)$|_normalized$/;
    const sums = {};
    played.forEach(m => Object.entries(m).forEach(([k, v]) => { if (typeof v === 'number' && !skip.test(k)) sums[k] = (sums[k] || 0) + v; }));
    const short = Date.parse(p('to')) - Date.parse(p('from')) <= 2 * 86400000;
    const out = reply({ found: true, value: player.market_value_eur, wage: player.wage_eur_annual, foot: player.preferred_foot, contract: player.contract_until,
      availability: player.availability, injury: player.injury_type, back: player.injury_expected_return, attributes: player.attributes, overall: player.rating,
      strengths: player.strengths, weaknesses: player.weaknesses, games: played.length, sums }, log ? (short ? 60 : 21600) : 0);
    if (log) ctx.waitUntil(cache.put(key, out.clone()));
    return out;
  } catch (e) { return reply({ found: false, problem: e.message }); }
}

// Football news from several outlets. No keys are needed.
const FEEDS = [
  ['BBC Sport', 'https://feeds.bbci.co.uk/sport/football/rss.xml'],
  ['Sky Sports', 'https://www.skysports.com/rss/11095'],
  ['The Guardian', 'https://www.theguardian.com/football/rss'],
  ['The Mirror', 'https://www.mirror.co.uk/sport/football/?service=rss'],
  ['talkSPORT', 'https://talksport.com/football/feed/'],
  // club websites: only those that publish a feed
  ['Arsenal.com', 'http://feeds.arsenal.com/arsenal-news'],
  ['ManUtd.com', 'https://www.manutd.com/Feeds/NewsSecondRSSFeed'],
  // wider cover for other countries
  ['Bundesliga.com', 'https://www.bundesliga.com/en/bundesliga/feed/rss'],
  ['Marca', 'https://e00-marca.uecdn.es/rss/en/index.xml', /\/football\//],
  ['Football Scotland', 'https://www.footballscotland.co.uk/?service=rss']
];

const unescape_ = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'")
  .replace(/&#(x?)([0-9a-f]+);/gi, (m, hex, n) => { const c = parseInt(n, hex ? 16 : 10); return c < 0x110000 ? String.fromCodePoint(c) : m; })
  .replace(/&amp;/g, '&');
const plainText = s => unescape_(unescape_(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

function parseFeed(xml, source) {
  return (xml.match(/<item[\s>][\s\S]*?<\/item>/g) || []).slice(0, 30).map(item => {
    const tag = name => { const m = item.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>')); return m ? m[1] : ''; };
    // the widest picture the feed offers
    let image = '', widest = -1;
    for (const m of item.matchAll(/<(?:media:content|media:thumbnail|enclosure)\s[^>]*>/g)) {
      const url = (m[0].match(/\surl="([^"]+)"/) || [])[1], width = Number((m[0].match(/\swidth="(\d+)"/) || [])[1] || 0);
      if (url && width > widest) { image = unescape_(url); widest = width; }
    }
    if (!image) image = unescape_((unescape_(item).match(/<img\s[^>]*src=["']([^"']+)["']/) || [])[1] || '');
    const summary = plainText(tag('description')).replace(/\s*Continue reading\.*$/i, '');
    const date = new Date(plainText(tag('pubDate')).replace(/\bBST$/, '+0100'));
    return { title: plainText(tag('title')), summary: summary.length > 180 ? summary.slice(0, 177) + '…' : summary, url: plainText(tag('link')).replace(/^http:/, 'https:'), image: image.replace(/^http:/, 'https:'), time: isNaN(date) ? '' : date.toISOString(), source };
  // a feed that has stopped updating must not fill the page with old stories
  }).filter(x => x.title && x.url && !(Date.now() - Date.parse(x.time) > 7 * 86400000));
}

async function newsFeed(ctx, cors) {
  const cache = store, key = new Request('https://pitchpulse.cache/news-v4');
  const hit = await cache.match(key);
  if (hit) return new Response(hit.body, { headers: { ...cors, 'Content-Type': 'application/json' } });
  const get = async url => { const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PitchPulse/1.0)' } }); if (!r.ok) throw new Error('HTTP ' + r.status); return r; };
  const jobs = FEEDS.map(async ([source, url, only]) => {
    // "only" keeps the football out of a feed that covers every sport
    const items = parseFeed(await (await get(url)).text(), source).filter(x => !only || only.test(x.url));
    if (!items.length) throw new Error('empty');
    return items;
  });
  const results = await Promise.allSettled(jobs);
  const names = FEEDS.map(f => f[0]);
  const items = results.flatMap(r => r.value || []);
  const failed = names.filter((_, i) => results[i].status === 'rejected');
  const body = JSON.stringify({ items, failed });
  if (items.length) ctx.waitUntil(cache.put(key, new Response(body, { headers: { 'Cache-Control': 'max-age=' + (failed.length ? 120 : 600) } })));
  return new Response(body, { headers: { ...cors, 'Content-Type': 'application/json' } });
}

export default {
  async fetch(request, env, ctx) {
    const cors = { 'Access-Control-Allow-Origin': SITE };
    const reply = (body, status) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    if (url.pathname === '/highlights' && (origin === SITE || (!origin && url.searchParams.has('test')))) return highlights(url, env, ctx, cors);
    // headlines are public, so /news can also be opened directly to test
    if (url.pathname === '/news' && (!origin || origin === SITE)) return newsFeed(ctx, cors);
    if (url.pathname === '/bsd/player' && origin === SITE) return bsdPlayer(url, env, ctx, cors);
    if (url.pathname === '/bsd/shots' && origin === SITE) return bsdShots(url, env, ctx, cors);
    if (origin !== SITE) return reply({ errors: ['Not allowed'] }, 403);

    const path = url.pathname.slice(1) + url.search;
    // fixtures for a day (in the viewer's time zone) and live matches
    if (/^af\/fixtures\?date=\d{4}-\d{2}-\d{2}(&timezone=[A-Za-z_-]+(%2F[A-Za-z_-]+){1,2})?$/.test(path) || path === 'af/fixtures?live=all')
      return fixtures(url, env, ctx, cors);
    let target, headers = {}, hours;

    // Only the exact requests the app makes are allowed
    if (/^af\/fixtures\/players\?fixture=\d+$/.test(path)) hours = 0.08;
    else if (/^af\/fixtures\/headtohead\?h2h=\d+-\d+$/.test(path)) hours = 24;
    else if (/^af\/players\/squads\?team=\d+$/.test(path)) hours = 168;
    else if (/^af\/fixtures\?id=\d+$/.test(path)) hours = 1 / 60; // player ratings and stats change during a match
    else if (/^af\/injuries\?fixture=\d+$/.test(path)) hours = 1;
    else if (/^af\/players\?id=\d+&season=\d{4}$/.test(path)) hours = 6; // a player's season record
    // player profiles and player search
    else if (/^af\/players\/profiles\?search=[a-z]{3,20}$/.test(path)) hours = 24;
    else if (/^af\/players\/profiles\?player=\d+$/.test(path)) hours = 168;
    else if (/^af\/(players\/squads|transfers|trophies)\?player=\d+$/.test(path)) hours = 24;
    else if (/^af\/fixtures\?team=\d+&last=\d{1,2}$/.test(path)) hours = 0.5;
    else if (/^af\/fixtures\?ids=\d+(-\d+){0,19}$/.test(path)) hours = 0.5;
    // team pages
    else if (/^af\/teams\?id=\d+$/.test(path)) hours = 168;
    else if (/^af\/teams\?search=([a-z0-9]|%20){3,60}$/.test(path)) hours = 168;
    else if (/^af\/coachs\?team=\d+$/.test(path)) hours = 24;
    else if (/^af\/leagues\?team=\d+&current=true$/.test(path)) hours = 24;
    else if (/^af\/standings\?league=\d+&season=\d{4}$/.test(path)) hours = 0.25;
    else if (/^af\/teams\/statistics\?league=\d+&season=\d{4}&team=\d+$/.test(path)) hours = 3;
    else if (/^af\/fixtures\?team=\d+&next=\d{1,2}$/.test(path)) hours = 0.5;
    else if (/^af\/players\?team=\d+&season=\d{4}&page=[1-4]$/.test(path)) hours = 6;
    else if (/^af\/transfers\?team=\d+$/.test(path)) hours = 24;
    // league pages
    else if (/^af\/fixtures\?league=\d+&season=\d{4}$/.test(path)) hours = 1 / 60; // live scores
    else if (/^af\/players\/top(scorers|assists|yellowcards)\?league=\d+&season=\d{4}$/.test(path)) hours = 3;
    else if (/^af\/teams\?league=\d+&season=\d{4}$/.test(path)) hours = 24;

    if (hours) {
      target = 'https://v3.football.api-sports.io/' + path.slice(3);
      headers = { 'x-apisports-key': env.APIF_KEY };
    } else if (url.pathname === '/guardian' && url.searchParams.get('q')) {
      const q = url.searchParams.get('q').slice(0, 120);
      target = 'https://content.guardianapis.com/search?section=football&order-by=newest&page-size=5&q=' + encodeURIComponent(q) + '&api-key=' + env.GUARDIAN_KEY;
      hours = 0.25;
    } else return reply({ errors: ['Unknown request'] }, 404);

    const cache = store;
    const key = new Request(url.toString());
    const hit = await cache.match(key);
    if (hit) return hit;

    // Workers share an address, so API-Football may refuse even when your plan has room.
    // Short pauses first, because a refusal often clears within a moment.
    const spareKey = new Request(url.toString() + (url.search ? '&' : '?') + 'spare=1');
    const ask = async () => {
      let res, data;
      for (const pause of [0, 300, 700, 1500, 2500]) {
        if (pause) await new Promise(done => setTimeout(done, pause));
        res = await fetch(target, { headers });
        data = await res.json().catch(() => ({ errors: ['Bad reply from the data service'] }));
        if (res.status !== 429 && !/too many requests/i.test(JSON.stringify(data.errors || ''))) break;
      }
      const out = reply(data, res.status);
      const failed = !res.ok || Object.keys(data.errors || {}).length > 0;
      if (!failed) {
        out.headers.set('Cache-Control', 'public, max-age=' + hours * 3600);
        const spare = out.clone();
        spare.headers.set('Cache-Control', 'public, max-age=86400');
        spare.headers.set('X-Saved', String(Date.now()));
        ctx.waitUntil(Promise.all([cache.put(key, out.clone()), cache.put(spareKey, spare)]));
      }
      return out;
    };

    // A recent answer goes out straight away and the new one is fetched behind it.
    // Match reports change quickly, so theirs is only reused for 90 seconds.
    const spare = await cache.match(spareKey);
    const keep = /fixtures(\/players)?\?(id|ids|fixture)=/.test(path) ? 90 : /headtohead|squads|transfers|trophies|profiles|teams\?|coachs|leagues/.test(path) ? 86400 : 3600;
    if (spare && Date.now() - Number(spare.headers.get('X-Saved')) < keep * 1000) {
      ctx.waitUntil(ask().catch(() => {}));
      const old = new Response(spare.body, spare);
      old.headers.set('Cache-Control', 'no-store');
      return old;
    }
    return ask();
  }
};
