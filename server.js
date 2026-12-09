/* WebTV TV guide service (lightweight). Fetches Finnish TV listings straight from the Telkku API
   (the same source iptv-org/epg uses for iltalehti.fi), builds an XMLTV file and serves it as /fi.xml. */
const express = require('express');
const fs = require('fs'), path = require('path');

const PORT = process.env.PORT || 10000;
const REFRESH_MS = (+process.env.REFRESH_HOURS || 6) * 3600e3;
const DAYS = +process.env.DAYS || 2;                       /* days ahead, starting today */
const OUT_DIR = path.join(__dirname, 'public');
const API = 'https://il-telkku-api.prod.il.fi/v1/channel-groups';
const FTA_GROUP = 'd63736b5-7f72-45d4-8f9e-6505f1bac855';  /* free-to-air group: Yle, MTV3, Nelonen, Sub, TV5, ... */
fs.mkdirSync(OUT_DIR, { recursive: true });

const esc = s => String(s == null ? '' : s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const xmltvTime = iso => { const d = new Date(iso); if (isNaN(d)) return null; return d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000'; };

/* Helsinki midnight of (today + n days) as an ISO string with the right UTC offset */
function helsinkiMidnight(n) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Helsinki', year: 'numeric', month: '2-digit', day: '2-digit' });
  const base = new Date(Date.now() + n * 864e5);
  const ymd = fmt.format(base);                             /* YYYY-MM-DD in Helsinki */
  const noon = new Date(ymd + 'T12:00:00Z');
  const off = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Helsinki', timeZoneName: 'longOffset' }).formatToParts(noon).find(p => p.type === 'timeZoneName').value;
  const o = off === 'GMT' ? '+00:00' : off.replace('GMT', '');
  return ymd + 'T00:00:00' + o;
}

async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'WebTV-guide/2.0', 'Accept': 'application/json' }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' from ' + url.slice(0, 80));
  return r.json();
}

async function buildFi() {
  const groups = (await getJson(API)).response || [];
  const group = groups.find(g => g.id === FTA_GROUP);
  if (!group) throw new Error('Free-to-air channel group not found in API');
  const channels = new Map();                               /* channelId -> {id, name} */
  for (const c of group.channels || []) if (c.name && !channels.has(String(c.id))) channels.set(String(c.id), { id: String(c.id), name: c.name, progs: new Map() });

  for (let n = -1; n < DAYS; n++) {                         /* start from yesterday so shows spanning midnight are included */
    const url = API + '/' + FTA_GROUP + '/offering?startTime=' + encodeURIComponent(helsinkiMidnight(n)) + '&endTime=' + encodeURIComponent(helsinkiMidnight(n + 1));
    const data = await getJson(url);
    for (const ch of data.response || []) {
      const c = channels.get(String(ch.channelId)); if (!c || !ch.programs || typeof ch.programs !== 'object') continue;
      for (const slot of Object.values(ch.programs)) {
        if (!Array.isArray(slot)) continue;
        for (const p of slot) {
          const s = xmltvTime(p.startTime), e = xmltvTime(p.endTime);
          if (!s || !e || !p.programName) continue;
          c.progs.set(s + e, { s, e, t: p.programName, d: p.description ? String(p.description).slice(0, 300) : '' });
        }
      }
    }
  }
  let out = '<?xml version="1.0" encoding="UTF-8"?>\n<tv generator-info-name="webtv-tv-guide">\n', count = 0;
  for (const c of channels.values()) out += '<channel id="' + esc(c.id) + '"><display-name lang="fi">' + esc(c.name) + '</display-name></channel>\n';
  for (const c of channels.values())
    for (const p of [...c.progs.values()].sort((a, b) => a.s < b.s ? -1 : 1)) {
      out += '<programme start="' + p.s + '" stop="' + p.e + '" channel="' + esc(c.id) + '"><title lang="fi">' + esc(p.t) + '</title>' + (p.d ? '<desc lang="fi">' + esc(p.d) + '</desc>' : '') + '</programme>\n';
      count++;
    }
  out += '</tv>\n';
  if (!count) throw new Error('API returned no programmes');
  return out;
}

const COUNTRIES = { fi: buildFi };                          /* add more countries here later */
const state = {};
const file = cc => path.join(OUT_DIR, cc + '.xml');
const age = cc => { try { return Date.now() - fs.statSync(file(cc)).mtimeMs; } catch (_) { return Infinity; } };

async function refresh(cc) {
  const s = state[cc] = state[cc] || {};
  if (s.running || process.env.NO_GRAB) return;
  s.running = true;
  try {
    const xml = await COUNTRIES[cc]();
    fs.writeFileSync(file(cc) + '.tmp', xml); fs.renameSync(file(cc) + '.tmp', file(cc));
    s.lastOk = new Date().toISOString(); s.lastError = null;
  } catch (e) { s.lastError = String(e && e.message || e); }
  s.running = false;
  console.log('[' + cc + '] ' + (s.lastError || 'updated'));
}

const app = express();
app.use((req, res, next) => { res.set('Access-Control-Allow-Origin', '*'); next(); });
app.get('/health', (req, res) => res.json({ ok: true, countries: Object.keys(COUNTRIES).map(cc => ({ cc, ageMin: Math.round(age(cc) / 6e4), ...state[cc] })) }));
app.get('/:cc.xml', (req, res) => {
  const cc = req.params.cc.toLowerCase();
  if (!COUNTRIES[cc]) return res.status(404).send('Unknown country');
  if (age(cc) > REFRESH_MS * 2) refresh(cc);                /* server was asleep: refresh in the background */
  if (!fs.existsSync(file(cc))) return res.status(503).set('Retry-After', '60').send('Guide is being prepared, try again in a minute');
  res.set('Content-Type', 'application/xml; charset=utf-8').set('Cache-Control', 'public, max-age=900');
  fs.createReadStream(file(cc)).pipe(res);
});
app.get('/', (req, res) => res.send('WebTV TV guide service. Feeds: ' + Object.keys(COUNTRIES).map(c => '/' + c + '.xml').join(', ')));

app.listen(PORT, '0.0.0.0', () => {
  console.log('Listening on ' + PORT);
  Object.keys(COUNTRIES).forEach(cc => { if (age(cc) > REFRESH_MS) refresh(cc); });
  setInterval(() => Object.keys(COUNTRIES).forEach(refresh), REFRESH_MS);
});
