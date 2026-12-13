// Bookmark folders: your own folders of posts, kept by the extension on this device (no X Premium needed). Pure functions, no DOM, no storage,
// so they can be tested on their own; main.js keeps the data (storage key 'xmcFolders') and draws it.
// Each saved post keeps a copy of itself (its words, author, pictures), so a folder shows at once, all of it, without asking X.
var XMCFolders = (() => {
  'use strict';
  const MAX_FOLDERS = 200, MAX_NAME = 50, MAX_POSTS = 5000;
  const empty = () => ({ v: 1, folders: [], posts: {} });
  const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  const newId = () => 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  // whatever came out of storage -> a well-formed copy (anything odd is dropped, never thrown)
  function normalize(raw) {
    const out = empty();
    if (!raw || typeof raw !== 'object') return out;
    const ids = new Set();
    for (const f of Array.isArray(raw.folders) ? raw.folders : []) {
      if (!f || typeof f.id !== 'string' || ids.has(f.id) || !cleanName(f.name)) continue;
      ids.add(f.id);
      out.folders.push({ id: f.id, name: cleanName(f.name), at: Number(f.at) || 0 });
      if (out.folders.length >= MAX_FOLDERS) break;
    }
    const posts = raw.posts && typeof raw.posts === 'object' ? raw.posts : {};
    for (const [id, p] of Object.entries(posts)) {
      if (!/^\d{1,25}$/.test(id) || !p || typeof p !== 'object' || !p.t || typeof p.t !== 'object') continue;
      const f = (Array.isArray(p.f) ? p.f : []).filter((x) => ids.has(x));
      if (f.length) out.posts[id] = { f: [...new Set(f)], at: Number(p.at) || 0, t: p.t };
    }
    return out;
  }

  // the folder with this name (any case), or null
  const byName = (data, name) => { const n = cleanName(name).toLowerCase(); return data.folders.find((f) => f.name.toLowerCase() === n) || null; };

  // -> the folder (an existing one of the same name, or a new one), or null when the name is empty or there are too many
  function addFolder(data, name, now) {
    const n = cleanName(name);
    if (!n) return null;
    const have = byName(data, n);
    if (have) return have;
    if (data.folders.length >= MAX_FOLDERS) return null;
    const f = { id: newId(), name: n, at: now || Date.now() };
    data.folders.push(f);
    return f;
  }
  function renameFolder(data, id, name) {
    const f = data.folders.find((x) => x.id === id), n = cleanName(name);
    if (!f || !n) return false;
    const other = byName(data, n);
    if (other && other.id !== id) return false;
    f.name = n;
    return true;
  }
  // the folder goes; its posts stay in the other folders they are in, and the rest are forgotten
  function removeFolder(data, id) {
    data.folders = data.folders.filter((f) => f.id !== id);
    for (const [pid, p] of Object.entries(data.posts)) { p.f = p.f.filter((x) => x !== id); if (!p.f.length) delete data.posts[pid]; }
  }

  // A post's copy, to draw its card from later: the post as main.js has it, without what belongs to this page (its card, the posts it answers, timers)
  const DROP = new Set(['el', 'elSig', 'parent', 'parents', 'thread', 'moduleParent', 'revealed', 'xlateLater', 'ctxSince', 'ctxTried', 'expanded', 'seenAt']);
  function snapshot(t) {
    const seen = new WeakSet();
    const json = JSON.stringify(t, function (k, v) {
      if (DROP.has(k) || typeof v === 'function') return undefined;
      if (v && typeof v === 'object') {
        if (typeof v.nodeType === 'number' && typeof v.nodeName === 'string') return undefined; // a piece of the page
        if (seen.has(v)) return undefined;
        seen.add(v);
      }
      return v;
    });
    return json ? JSON.parse(json) : null;
  }

  const inFolder = (data, postId, folderId) => !!(data.posts[postId] && data.posts[postId].f.includes(folderId));
  const foldersOf = (data, postId) => (data.posts[postId] ? data.posts[postId].f.slice() : []);
  // put the post in the folder, or take it out; -> true when it is in the folder now
  function toggle(data, folderId, t, now) {
    if (!t || !t.id || !data.folders.some((f) => f.id === folderId)) return false;
    const p = data.posts[t.id];
    if (p && p.f.includes(folderId)) {
      p.f = p.f.filter((x) => x !== folderId);
      if (!p.f.length) delete data.posts[t.id];
      return false;
    }
    if (p) { p.f.push(folderId); p.t = snapshot(t) || p.t; p.at = now || Date.now(); return true; }
    if (Object.keys(data.posts).length >= MAX_POSTS) return false;
    const snap = snapshot(t);
    if (!snap) return false;
    data.posts[t.id] = { f: [folderId], at: now || Date.now(), t: snap };
    return true;
  }
  // the posts in a folder, the last saved first: [{id, at, t}]
  function postsIn(data, folderId) {
    return Object.entries(data.posts).filter(([, p]) => p.f.includes(folderId)).map(([id, p]) => ({ id, at: p.at, t: p.t })).sort((a, b) => b.at - a.at);
  }
  const count = (data, folderId) => { let n = 0; for (const p of Object.values(data.posts)) if (p.f.includes(folderId)) n++; return n; };
  // the folders, the one you used last first (for the picker): a folder's "used" is the newest save in it, or when it was made
  function recent(data) {
    const used = new Map(data.folders.map((f) => [f.id, f.at]));
    for (const p of Object.values(data.posts)) for (const id of p.f) if (p.at > (used.get(id) || 0)) used.set(id, p.at);
    return data.folders.slice().sort((a, b) => (used.get(b.id) || 0) - (used.get(a.id) || 0));
  }

  // a backup read back: its folders join these (one of the same name is the same folder), its posts join theirs; -> how many folders and posts are new
  function merge(data, backup) {
    const b = normalize(backup), map = new Map(); let nf = 0, np = 0;
    for (const f of b.folders) { const had = byName(data, f.name); const to = had || addFolder(data, f.name, f.at); if (!to) continue; if (!had) nf++; map.set(f.id, to.id); }
    for (const [id, p] of Object.entries(b.posts)) {
      const f = p.f.map((x) => map.get(x)).filter(Boolean);
      if (!f.length) continue;
      const have = data.posts[id];
      if (have) { for (const x of f) if (!have.f.includes(x)) have.f.push(x); } else if (Object.keys(data.posts).length < MAX_POSTS) { data.posts[id] = { f: [...new Set(f)], at: p.at, t: p.t }; np++; }
    }
    return { folders: nf, posts: np };
  }

  const api = { merge, empty, normalize, addFolder, renameFolder, removeFolder, snapshot, toggle, inFolder, foldersOf, postsIn, count, recent, byName, cleanName, MAX_FOLDERS, MAX_POSTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  return api;
})();
