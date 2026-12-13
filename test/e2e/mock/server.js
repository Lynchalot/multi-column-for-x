// Serves the stand-in x.com pages, its API, and the extension's own files under /ext/ (so the pages load them like a content script would).
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { makeApi } = require('./api.js');
const { pageFor, NEWX } = require('./pages.js');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const TYPES = { '.js': 'application/javascript; charset=utf-8', '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.png': 'image/png' };

// A small solid-colour PNG (so that a picture costs the page one image and no document).
function png(shade) {
  const zlib = require('node:zlib');
  const w = 16, h = 10, raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = shade; raw[o + 1] = 90 + shade % 80; raw[o + 2] = 200 - shade % 120; }
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// tls: { key, cert } serves https. bare: pages without the extension's scripts and stylesheet (an installed extension puts them there itself).
// publicOrigin: what the pages call themselves (e.g. https://x.com, when the browser maps that name to this server).
// twimg: pictures and videos are said to live on pbs.twimg.com and video.twimg.com, as on X (the browser must map those names to this server too).
// raster: pictures are small PNGs, not SVG (every SVG used as an image is a document of its own in the browser, which a count of documents and nodes would show as growth).
// csp: a Content-Security-Policy header for the pages (a strict one, like X's, shows what the extension's frames and styles do under it).
function start({ pages = 30, port = 0, tls = null, bare = false, publicOrigin = '', csp = '', twimg = false, raster = false, sensEvery = 0 } = {}) {
  let origin = '';
  let api = null;
  let cspHeader = csp;
  const handler = (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
    // a stylesheet as the new X serves its own (seen 2026-12-13): from another address, so the page cannot read its rules. Its search header's backing layer
    // (::before) and search box are X's black
    if (u.pathname === '/xcss/newx.css') return send(200, 'text/css', '.x-page-header-surface { position: sticky; top: 0; } .x-page-header-surface::before { content: ""; position: absolute; inset: 0; z-index: -1; background-color: rgb(0, 0, 0); } .bg-primary { background-color: rgb(0, 0, 0); }');
    const gql = /^(?:\/i\/api)?\/graphql\/[^/]+\/(\w+)/.exec(u.pathname); // (the new X asks /graphql/ID/Op: ?newx=1)
    if (gql) {
      // (the new X sends Grok's translation with a post in another language: here every other Japanese post, i % 14 === 0, on /graphql/ only)
      // The rest say is_available: false in a timeline, and have it on the post's own page (TweetDetail), as on real X (seen 2026-12-13)
      const page = gql[1] === 'TweetDetail' && !u.searchParams.get('nogrok'); // (nogrok: as a post page without it, window.__noGrokPage)
      const grok = (o) => { if (!o || typeof o !== 'object') return; if (o.legacy && o.rest_id && o.legacy.lang === 'ja') o.grok_translated_post_with_availability = page || Number(o.rest_id) % 14 === 0 ? { __typename: 'ApiGrokTranslateResponse', is_available: true, data: { entities: {}, source_language: 'ja', translation: 'Grok: post ' + o.rest_id + ' in English' } } : { __typename: 'ApiGrokTranslateResponse', is_available: false }; for (const k in o) grok(o[k]); };
      const finish = (vars) => { const out = api.respond(gql[1], vars); if (!u.pathname.startsWith('/i/api')) grok(out); send(200, 'application/json', JSON.stringify(out)); };
      if (req.method === 'POST') {
        let raw = ''; req.on('data', (c) => { raw += c; });
        req.on('end', () => { let v = {}; try { v = JSON.parse(raw || '{}').variables || {}; } catch { /* empty */ } finish(v); });
      } else { let v = {}; try { v = JSON.parse(u.searchParams.get('variables') || '{}'); } catch { /* empty */ } finish(v); }
      return;
    }
    if (raster && u.pathname.startsWith('/img/')) {
      const n = path.basename(u.pathname).replace(/\.\w+$/, ''); const hue = [...n].reduce((a, c) => a + c.charCodeAt(0), 0) * 37 % 256;
      return send(200, 'image/png', png(hue));
    }
    if (u.pathname.startsWith('/img/')) {
      const n = path.basename(u.pathname).replace(/\.\w+$/, ''); const hue = [...n].reduce((a, c) => a + c.charCodeAt(0), 0) * 37 % 360;
      return send(200, 'image/svg+xml', `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800"><rect width="1200" height="800" fill="hsl(${hue},60%,45%)"/><text x="60" y="400" font-size="90" fill="white">${n}</text></svg>`);
    }
    if (u.pathname.startsWith('/vid/')) return send(200, 'video/mp4', fs.readFileSync(path.join(__dirname, 'vid', 'lo.mp4')));
    if (u.pathname.startsWith('/ext/')) {
      const f = path.join(ROOT, u.pathname.slice(5));
      if (f.startsWith(ROOT) && fs.existsSync(f) && fs.statSync(f).isFile()) return send(200, TYPES[path.extname(f)] || 'application/octet-stream', fs.readFileSync(f));
      return send(404, 'text/plain', 'not found');
    }
    if (u.pathname === '/favicon.ico') return send(204, 'image/x-icon', '');
    let html = pageFor(u.pathname);
    if (html && u.searchParams.get('newx') === '1') html = html.replace('<div id="layers"></div>', '<div id="layers"></div>' + NEWX);
    // ?stream=1 (a profile on the new X, seen 2026-12-13): the first page of posts is not asked for; X's server puts its answer in the page, in a
    // script that hands it to X's app ($R), under a key made of the query's id and its variables. Later pages are asked for as usual.
    if (html && u.searchParams.get('stream') === '1') {
      const handle = u.pathname.split('/').filter(Boolean)[0] || '';
      const sub = u.pathname.split('/').filter(Boolean)[1] || '';
      // (Following and Followers come the same way, seen on real X 2026-12-13; their variables are the account's number, not its handle)
      const newNames = u.searchParams.get('names') === 'new'; // (?names=new: X's new names for them, seen 2026-12-13)
      const op = (newNames ? { following: 'followingQuery', followers: 'followersQuery' } : { following: 'Following', followers: 'Followers' })[sub] || 'UserOriginalsTimeline';
      const vars = op === 'UserOriginalsTimeline' ? { count: 20, cursor: null, screenName: handle } : { count: 20, userId: '5', includePromotedContent: false };
      const key = 'strm1' + JSON.stringify(vars), value = JSON.stringify(api.respond(op, vars));
      // the profile, in the new shape (seen 2026-12-13): a short answer first (no counts), then the whole one
      const who = { screenName: handle, withIdentity: true };
      const short = { data: { user_result_by_screen_name: { id: 'u', result: { __typename: 'User', rest_id: '5', core: { screen_name: handle }, legacy: { withheld_scope: '' } } } } };
      const whole = { data: { user_result_by_screen_name: { id: 'u', result: { __typename: 'User', rest_id: '5', core: { name: 'Streamed Five', screen_name: handle, created_at_ms: Date.UTC(2008, 5, 1) },
        avatar: { image_url: origin + '/img/a5_normal.svg' }, banner: { image_url: origin + '/img/b5' }, location: { location: 'Low Orbit' },
        profile_bio: { description: 'A bio that came inside the page', entities: { description: { urls: [] } } }, relationship_counts: { followers: 4321, following: 12 }, legacy: { withheld_scope: '' } } } } };
      const prof = (b) => '<script>($R=>$R.tsr.next({kind:1,requestId:2,key:' + lit('prof1' + JSON.stringify(who)) + ',result:{kind:0,value:' + lit(JSON.stringify(b)) + '}}))(window.$R);document.currentScript.remove()</script>';
      const lit = (t) => JSON.stringify(t).replace(/<\//g, '<\\/');
      html = html.replace('<div id="layers"></div>', '<div id="layers"></div><script>window.$R=window.$R||{tsr:{next:(x)=>{window.__streamFirst=JSON.parse(x.result.value);}}};window.__streamFeed=' + JSON.stringify(op) + ';window.__streamVars=' + JSON.stringify(op === 'UserOriginalsTimeline' ? { screenName: handle } : { userId: '5' }) + ';</script>'
        + prof(short) + prof(whole)
        + (u.searchParams.get('hidden') === '1' ? '<script>window.__streamFirst=JSON.parse(atob(' + JSON.stringify(Buffer.from(value).toString('base64')) + '));</script><!--' : '') + '<script>($R=>$R.tsr.next({kind:1,requestId:4,key:' + lit(key) + ',result:{kind:0,value:' + lit(value).replace(/^(.{2000})/s, '$1\u0000SPLIT\u0000') + '}}))(window.$R);' + (u.searchParams.get('keep') === '1' ? '' : 'document.currentScript.remove()') + '</script>' + (u.searchParams.get('hidden') === '1' ? '-->' : '') + '<div id="after-stream"></div>');
      // (?hidden=1: the answer is in the page's text but never runs as a script anyone can watch, as Verified Followers on real X, 2026-12-13)
      // (?keep=1: as on real X, seen 2026-12-13, the script stays where it is while the page loads: nothing tells anyone its text is whole)
      // and the extension's own scripts start late, as a browser's "document idle" does on real X: after X has made a handful of other requests
      const srcs = [...html.matchAll(/<script src="(\/ext\/src\/(?!hook)[^"]+)"><\/script>/g)].map((m) => m[1]);
      html = html.replace(/<script src="\/ext\/src\/(?!hook)[^"]+"><\/script>/g, '');
      html = html.replace('</body>', '<script>(async()=>{ for(let i=0;i<8;i++) await fetch((window.__gql||"/graphql/")+"n"+i+"/SidebarNoise",{method:"POST",body:"{}"}); for(const s of ' + JSON.stringify(srcs) + '){ await new Promise((ok)=>{ const e=document.createElement("script"); e.src=s; e.onload=ok; e.onerror=ok; document.body.append(e); }); } })();</script></body>');
    }
    if (html && u.searchParams.get('names') === 'new') html = html.replace('<div id="layers"></div>', '<div id="layers"></div><script>window.__newNames={Following:"followingQuery",Followers:"followersQuery",Likes:"likesQuery"};</script>');
    if (html && bare) html = html.replace(/<script src="\/ext\/src\/[^"]+"><\/script>/g, '').replace('<link rel="stylesheet" href="/ext/src/styles.css">', '');
    if (html && cspHeader) res.setHeader('Content-Security-Policy', cspHeader);
    if (html && html.includes('\u0000SPLIT\u0000')) { // (?stream=1: the page comes in two pieces, the break inside the big script, as a network delivers it)
      const [a, b] = html.split('\u0000SPLIT\u0000');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.write(a);
      return void setTimeout(() => res.end(b), 400);
    }
    return html ? send(200, 'text/html; charset=utf-8', html) : send(404, 'text/plain', 'not found');
  };
  const server = tls ? require('node:https').createServer(tls, handler) : http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      origin = publicOrigin || ('http://127.0.0.1:' + server.address().port);
      api = makeApi(origin, pages, twimg ? { img: 'https://pbs.twimg.com', vid: 'https://video.twimg.com' } : null, sensEvery);
      resolve({ origin, port: server.address().port, setCsp: (v) => { cspHeader = v; }, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

module.exports = { start };

if (require.main === module) { // npm run mock: look at the pages by hand
  start({ port: Number(process.env.PORT) || 8766 }).then((s) => console.log('mock x.com at', s.origin + '/home/'));
}
