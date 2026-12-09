/* WebTV TV guide service: keeps a fresh XMLTV file per country and serves it to the WebTV simulator.
   Data is grabbed with the open-source iptv-org/epg tool (cloned in the build step). */
const express = require('express');
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path');

const PORT = process.env.PORT || 10000;
const REFRESH_MS = (+process.env.REFRESH_HOURS || 6) * 3600e3;
const DAYS = +process.env.DAYS || 3;
const OUT_DIR = path.join(__dirname, 'public');
const COUNTRIES = { fi: 'channels/fi.channels.xml' };      /* add more countries here later */
const state = {};                                          /* cc -> {running, lastOk, lastError} */
fs.mkdirSync(OUT_DIR, { recursive: true });

const file = cc => path.join(OUT_DIR, cc + '.xml');
const age = cc => { try { return Date.now() - fs.statSync(file(cc)).mtimeMs; } catch (_) { return Infinity; } };

function refresh(cc) {
  const s = state[cc] = state[cc] || {};
  if (s.running || process.env.NO_GRAB) return;
  s.running = true;
  const tmp = file(cc) + '.tmp';
  const p = spawn('npm', ['run', 'grab', '--', '--channels=' + path.join(__dirname, COUNTRIES[cc]),
    '--output=' + tmp, '--days=' + DAYS, '--maxConnections=5'], { cwd: path.join(__dirname, 'epg'), shell: process.platform === 'win32' });
  let log = '';
  p.stdout.on('data', d => log = (log + d).slice(-4000));
  p.stderr.on('data', d => log = (log + d).slice(-4000));
  p.on('close', code => {
    s.running = false;
    try {
      const ok = code === 0 && fs.existsSync(tmp) && /<programme\s/.test(fs.readFileSync(tmp, 'utf8'));
      if (ok) { fs.renameSync(tmp, file(cc)); s.lastOk = new Date().toISOString(); s.lastError = null; }
      else { s.lastError = 'grab failed (code ' + code + '): ' + log.slice(-500); try { fs.unlinkSync(tmp); } catch (_) {} }
    } catch (e) { s.lastError = String(e); }
    console.log('[' + cc + '] ' + (s.lastError || 'updated'));
  });
}

const app = express();
app.use((req, res, next) => { res.set('Access-Control-Allow-Origin', '*'); next(); });
app.get('/health', (req, res) => res.json({ ok: true, countries: Object.keys(COUNTRIES).map(cc => ({ cc, ageMin: Math.round(age(cc) / 6e4), ...state[cc] })) }));
app.get('/:cc.xml', (req, res) => {
  const cc = req.params.cc.toLowerCase();
  if (!COUNTRIES[cc]) return res.status(404).send('Unknown country');
  if (age(cc) > REFRESH_MS * 2) refresh(cc);               /* server was asleep: refresh in the background */
  if (!fs.existsSync(file(cc))) return res.status(503).set('Retry-After', '120').send('Guide is being prepared, try again in a few minutes');
  res.set('Content-Type', 'application/xml; charset=utf-8').set('Cache-Control', 'public, max-age=900');
  fs.createReadStream(file(cc)).pipe(res);
});
app.get('/', (req, res) => res.send('WebTV TV guide service. Feeds: ' + Object.keys(COUNTRIES).map(c => '/' + c + '.xml').join(', ')));

app.listen(PORT, '0.0.0.0', () => {
  console.log('Listening on ' + PORT);
  Object.keys(COUNTRIES).forEach(cc => { if (age(cc) > REFRESH_MS) refresh(cc); });
  setInterval(() => Object.keys(COUNTRIES).forEach(refresh), REFRESH_MS);
});
