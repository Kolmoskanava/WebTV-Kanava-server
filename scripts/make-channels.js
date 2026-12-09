/* Builds channels/fi.channels.xml from the Finnish iltalehti.fi channel list that ships with iptv-org/epg.
   Only the free-to-air group is used (Yle, MTV3, Nelonen, Sub, TV5, Kutonen, Liv, Hero, JIM, ...). */
const fs = require('fs'), path = require('path');
const SRC = process.env.EPG_DIR ? path.join(process.env.EPG_DIR, 'sites/iltalehti.fi/iltalehti.fi.channels.xml')
                               : path.join(__dirname, '..', 'epg/sites/iltalehti.fi/iltalehti.fi.channels.xml');
const GROUP = 'd63736b5-7f72-45d4-8f9e-6505f1bac855';   /* free-to-air group in the Telkku API */
const xml = fs.readFileSync(SRC, 'utf8');
const seen = new Set(), out = [];
for (const m of xml.matchAll(/<channel\s+([^>]*)>([\s\S]*?)<\/channel>/g)) {
  const id = (m[1].match(/site_id="([^"]*)"/) || [])[1] || '';
  if (!id.startsWith(GROUP + '#')) continue;
  const name = m[2].trim();
  if (!name || seen.has(name)) continue;
  seen.add(name);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '') + '.fi';
  out.push(`  <channel site="iltalehti.fi" lang="fi" xmltv_id="${slug}" site_id="${id}">${name}</channel>`);
}
if (!out.length) { console.error('No channels found - check GROUP / source file'); process.exit(1); }
fs.mkdirSync(path.join(__dirname, '..', 'channels'), { recursive: true });
fs.writeFileSync(path.join(__dirname, '..', 'channels', 'fi.channels.xml'),
  '<?xml version="1.0" encoding="UTF-8"?>\n<channels>\n' + out.join('\n') + '\n</channels>\n');
console.log('channels/fi.channels.xml: ' + out.length + ' channels');
