// Multi-Column for X: content script.
//
// X's own page keeps running, hidden. We read the timeline data it downloads (src/hook.js -> parse.js),
// draw our own cards from that data, and use X's real (hidden) buttons for the actions that must go
// through X: like, repost, bookmark, reply and navigation.
(() => {
  'use strict';
  if (window.__xmcLoaded) return;
  window.__xmcLoaded = true;

  const GAP = 12;
  // SHELVED: post size (Compact / Text only). The code and tests stay, but the Compact layout is wrong, so it is switched off:
  // no setting, no top-bar button, and the size is always Normal. Set to false (and un-hide `density` in settings.js) to bring it back.
  const DENSITY_SHELVED = true;
  const TICK_MS = 100;
  const RESERVED = new Set(['home', 'explore', 'notifications', 'messages', 'settings', 'compose',
    'i', 'search', 'jobs', 'premium', 'tos', 'privacy', 'login', 'logout', 'signup', 'communities']);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- settings ----------
  const settings = XMCSettings.normalize();
  const ext = (() => { const a = typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null; return a && a.runtime && a.runtime.id ? a : null; })(); // (Firefox's `browser`, or Chrome's `chrome`: both give promises; null on a page that is not an extension's, as in the tests)
  // The extension reloaded or updated under an open tab: this copy of the script runs on, but every call to the extension now throws "Extension
  // context invalidated" (the owner found a page of them in Chrome's error list, 2026-12-16). So once it is gone, storage reads give nothing and
  // writes do nothing, and the page says once that a reload brings the new version.
  const extAlive = () => { try { return !ext || !!ext.runtime.id; } catch { return false; } };
  const lostExt = (err) => /context invalidated/i.test(String((err && err.message) || err || ''));
  let orphanSaid = false;
  function orphaned() {
    if (orphanSaid) return;
    orphanSaid = true;
    try { trace('orphan', 'the extension was reloaded or updated under this tab'); } catch { /* not ready */ }
    setTimeout(() => { try { toast('Multi-Column for X was updated. Reload this page to use the new version.', null, null, 12000); } catch { /* not ready */ } }, 0);
  }
  const rawStorage = ext && ext.storage && ext.storage.local;
  const viaExt = (fn, none) => (...a) => { if (!extAlive()) { orphaned(); return Promise.resolve(none); } try { return Promise.resolve(fn(...a)); } catch (err) { if (lostExt(err)) { orphaned(); return Promise.resolve(none); } return Promise.reject(err); } };
  const storage = rawStorage && { get: viaExt((k) => rawStorage.get(k), {}), set: viaExt((o) => rawStorage.set(o), undefined), remove: viaExt((k) => rawStorage.remove(k), undefined) };
  // ---------- the master switch ----------
  // "Enabled" at the top of the settings. Off: nothing is drawn, changed, watched or recorded, and X's page is X's own (hook.js looks at the same
  // note before X has booted). The note is kept in this site's storage (xmcOff) because the hook runs before the extension's storage can be asked.
  // Turning it on or off while an X tab is open reloads that tab: a page put back by hand is never quite the page X made.
  const OFF_NOTE = 'xmcOff';
  const offNote = (off) => { try { if (off) localStorage.setItem(OFF_NOTE, '1'); else localStorage.removeItem(OFF_NOTE); } catch { /* storage blocked */ } };
  const enabledIn = (v) => !v || v.enabled !== false;
  let switchedOff = false;
  const noteSaysOff = (() => { try { return localStorage.getItem(OFF_NOTE) === '1'; } catch { return false; } })();
  if (noteSaysOff) { // stand down: only the switch is watched, to come back when it is turned on (or when the note is out of date: switched on while no X tab was open)
    const back = () => { offNote(false); location.reload(); };
    document.documentElement.classList.remove('xmc-veil');
    if (ext && ext.runtime && ext.runtime.onMessage) ext.runtime.onMessage.addListener((msg, sender, reply) => { if (msg && msg.type === 'xmc-ping' && sender.id === ext.runtime.id) { reply({ ok: true, off: true }); return true; } return false; }); // (the toolbar panel asks whether this tab is running)
    if (storage && ext.storage.onChanged) {
      ext.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.enabled && ch.enabled.newValue !== false) back(); });
      storage.get('enabled').then((v) => { if (enabledIn(v)) back(); }).catch(() => {});
    } else {
      window.addEventListener('storage', (e) => { if (e.key === 'xmc.settings') { try { if (enabledIn(JSON.parse(e.newValue || '{}'))) back(); } catch { /* ignore */ } } });
      try { if (enabledIn(JSON.parse(localStorage.getItem('xmc.settings') || '{}'))) back(); } catch { /* ignore */ }
    }
    return;
  }
  let ready = false;
  let logCache = [], logPending = []; // the event log kept across reloads (see trace)
  const LOG_KEY = 'xmcLog', LOG_MAX = 300;
  let savedDownloads = new Map(); // tweet id -> {id, handle, n, at}   (what has been downloaded)
  // Bookmark folders (src/folders.js): kept under their own key, 'xmcFolders' (localStorage 'xmc.folders' where there is no extension storage)
  const FOLDERS_KEY = 'xmcFolders';
  let folders = XMCFolders.empty();
  function saveFolders() {
    if (storage) { storage.set({ [FOLDERS_KEY]: folders }).catch((e) => toast('Could not save the folders: ' + String((e && e.message) || e).slice(0, 80))); return; }
    try { localStorage.setItem('xmc.folders', JSON.stringify(folders)); } catch { toast('Could not save the folders: the browser’s storage is full'); }
  }

  function save() {
    const { set, clear } = XMCSettings.diff(settings); // only what differs from the defaults
    if (storage) { storage.set(set).catch(() => {}); if (clear.length) storage.remove(clear).catch(() => {}); return; }
    try { localStorage.setItem('xmc.settings', JSON.stringify(set)); } catch { /* private mode */ }
  }
  function loadHistory(list) {
    savedDownloads = new Map((Array.isArray(list) ? list : []).map((e) => [e.id, e]));
  }
  async function loadAll() {
    try {
      const v = storage ? await storage.get(null) : JSON.parse(localStorage.getItem('xmc.settings') || '{}');
      Object.assign(settings, XMCSettings.normalize(v));
      loadHistory(v.dlHistory);
      loadSeen(storage ? v.seenPosts : JSON.parse(localStorage.getItem('xmc.seen') || '[]'));
      logCache = validLog(storage ? v[LOG_KEY] : JSON.parse(localStorage.getItem('xmc.log') || '[]'));
      folders = XMCFolders.normalize(storage ? v[FOLDERS_KEY] : JSON.parse(localStorage.getItem('xmc.folders') || 'null'));
      if (!settings.keepLog) clearLog();
    } catch { /* defaults */ }
  }
  function onExternalChange(next, hist) {
    if ('enabled' in next) { // the master switch was turned over on a settings page: this page starts again, or goes back to being X's
      const on = next.enabled !== false;
      if (on === switchedOff) { offNote(!on); location.reload(); return; }
    }
    if (switchedOff) return;
    Object.assign(settings, XMCSettings.normalize(Object.assign({}, settings, next)));
    if (hist !== undefined) loadHistory(hist);
    settingsChanged();
  }
  if (storage && ext.storage.onChanged) {
    ext.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      const next = {};
      if (changes[LOG_KEY]) logCache = validLog(changes[LOG_KEY].newValue);
      for (const k in changes) if (k !== 'dlHistory' && k !== 'seenPosts' && k !== LOG_KEY && k !== 'xmcFeatures' && k !== 'xmcBoot' && k !== FOLDERS_KEY) next[k] = changes[k].newValue;
      if (changes[FOLDERS_KEY]) foldersChanged(XMCFolders.normalize(changes[FOLDERS_KEY].newValue)); // (another tab: the counts and the buttons follow; a folder on screen is kept as it is)
      if (changes.seenPosts) mergeSeen(changes.seenPosts.newValue);
      if (Object.keys(next).length || changes.dlHistory) onExternalChange(next, changes.dlHistory ? changes.dlHistory.newValue : undefined);
    });
  } else {
    window.addEventListener('storage', (e) => {
      if (e.key === 'xmc.settings') { try { onExternalChange(JSON.parse(e.newValue || '{}')); } catch { /* ignore */ } }
      if (e.key === 'xmc.seen') { try { mergeSeen(JSON.parse(e.newValue || '[]')); } catch { /* ignore */ } }
      if (e.key === 'xmc.folders') { try { foldersChanged(XMCFolders.normalize(JSON.parse(e.newValue || 'null'))); } catch { /* ignore */ } }
      if (e.key === 'xmc.log') { try { logCache = validLog(JSON.parse(e.newValue || '[]')); } catch { /* ignore */ } }
    });
  }

  // A note of the last time this script started on x.com, for the settings page's "is it running" line: it separates "never ran" from "ran, but not in this tab".
  if (storage) storage.set({ xmcBoot: { at: Date.now(), version: ext.runtime.getManifest().version, path: location.pathname } }).catch(() => {});

  // names that change with the Twitter/X branding setting
  const STR = {
    x: { repost: 'Repost', reposted: 'reposted', reposts: 'Reposts', posts: 'Posts', quote: 'Quote', undo: 'Undo repost', quotes: 'Quotes' },
    twitter: { repost: 'Retweet', reposted: 'retweeted', reposts: 'Retweets', posts: 'Tweets', quote: 'Quote Tweet', undo: 'Undo Retweet', quotes: 'Quote Tweets' },
  };
  const T = (k) => STR[settings.branding === 'twitter' ? 'twitter' : 'x'][k];

  // ---------- what works and what does not ----------
  // Every press of one of X's buttons, every load of comments or translation, and every timeline that arrives is counted by feature. A run of
  // failures switches that one feature off for a few minutes (see featureTracker), with a plain sentence on pressing it; the numbers are in
  // Copy diagnostics and, as a table, on the settings page. (`why` says what was looked for and not found, which is what a fix needs.)
  const feat = XMCLogic.featureTracker();
  const FEATURE_NAMES = { timeline: 'Timeline data from X', like: 'Like', bookmark: 'Bookmark', repost: 'Repost and quote', comments: 'Comments', 'comment actions': 'Like and bookmark on a comment', translate: 'Translate' };
  const syncOffClasses = () => { for (const k of ['like', 'bookmark', 'repost']) root.classList.toggle('xmc-off-' + k, feat.off(k)); };
  const featOk = (k) => { feat.ok(k); syncOffClasses(); };
  const featFail = (k, why) => { feat.fail(k, why); syncOffClasses(); };
  const offSentence = (k) => 'X\u2019s ' + FEATURE_NAMES[k] + ' button could not be found three times in a row, so it is switched off for a few minutes' + (feat.snapshot()[k] && feat.snapshot()[k].why ? ' (' + feat.snapshot()[k].why + ')' : '') + '. \u201cReport a problem\u201d sends the details.';

  // ---------- the new X ----------
  // Seen 2026-12 (the owner's Zen): X's rebuilt web app has almost none of the test ids this script finds its way by, and no <header role=banner>:
  // the timeline is in <main>, the menu is nav[aria-label="Primary"] (in plain boxes), the Post button is a#sidebar-compose-post, the right panel an
  // <aside>. On such a page the parts are found by that structure and given the names the old X had (data-testid; data-xmc-bar="nav" for the menu,
  // which is not a <header>), so the rest of the script and the stylesheet find them as before. X's React leaves attributes it did not set alone;
  // a part it builds again is named again by the next tick. Nothing happens on the old X (it has primaryColumn and the banner).
  function nameNewX() {
    if (document.querySelector('header[role="banner"]')) return; // the old X
    const main = document.querySelector('main');
    const nav = document.querySelector('nav[aria-label="Primary"]');
    // the highest box that holds el and not the main column: the whole of a side column
    const column = (el) => { // (a box that takes no room, such as a wrapper round a fixed menu, is passed over: the one pinned must have a width)
      let n = el, best = el;
      while (n.parentElement && n.parentElement !== document.body && !(main && n.parentElement.contains(main))) { n = n.parentElement; if (n.getBoundingClientRect().width > 0) best = n; }
      return best;
    };
    const name = (el, attr, v) => { if (el && el.getAttribute(attr) !== v) el.setAttribute(attr, v); };
    if (main && !document.querySelector('[data-testid="primaryColumn"]') && !(nav && main.contains(nav))) name(main, 'data-testid', 'primaryColumn');
    if (nav && !(main && main.contains(nav))) {
      const bar = column(nav);
      if (!document.querySelector('[data-xmc-bar="nav"]') || document.querySelector('[data-xmc-bar="nav"]') !== bar) { for (const o of document.querySelectorAll('[data-xmc-bar="nav"]')) if (o !== bar && o.id !== 'xmc-navfreeze') o.removeAttribute('data-xmc-bar'); name(bar, 'data-xmc-bar', 'nav'); }
      name(nav.querySelector('a[href="/home"]'), 'data-testid', 'AppTabBar_Home_Link');
      name(nav.querySelector('a[aria-label="Profile"]'), 'data-testid', 'AppTabBar_Profile_Link');
    }
    name(document.getElementById('sidebar-compose-post'), 'data-testid', 'SideNav_NewTweet_Button');
    const aside = document.querySelector('aside');
    if (aside && !document.querySelector('[data-testid="sidebarColumn"]') && !(main && main.contains(aside))) name(column(aside), 'data-testid', 'sidebarColumn');
  }
  // A post on the new X (read on real X, 2026-12-13): a timeline post is div[role=article][data-href="/user/status/ID"] > article[role=none]; the post
  // on its own page is a plain <article> in div[tabindex=-1]; a quoted post is an <article> inside another, without an action row. The parts have
  // ids ending -author, -time (the date link, with no <time> in it), -text and -counts (the row, role=group). Each post with a row of its own is given
  // the old names: data-testid tweet, tweetText, User-Name, and its buttons' (XMCLogic.rowNames), plus data-xmc-time on its date link. Named again
  // every time posts are looked for, so a button's name follows aria-pressed after X redraws it. Posts that already have test ids are left alone.
  function namePosts(scope) {
    if (!scope || document.querySelector('header[role="banner"]')) return; // the old X
    const own = (art, sel) => [...art.querySelectorAll(sel)].filter((e) => e.closest('article') === art);
    const name = (el, attr, v) => { if (el && el.getAttribute(attr) !== v) el.setAttribute(attr, v); };
    for (const art of scope.querySelectorAll('article')) {
      if (art.hasAttribute('data-testid') && !art.hasAttribute('data-xmc-post')) continue; // (old markup)
      const groups = own(art, '[role="group"]'); // (a video's player is a group of its own, ahead of the row: "Video", with View media and Play)
      const row = groups.find((g) => /-counts$/.test(g.id)) || groups.find((g) => g.querySelector('button[aria-pressed]')) || null;
      if (!row) continue;
      if (!art.hasAttribute('data-xmc-post')) { art.setAttribute('data-xmc-post', ''); name(art, 'data-testid', 'tweet'); }
      const btns = [...row.querySelectorAll('button')].filter((b) => b.closest('article') === art);
      const names = XMCLogic.rowNames(btns.map((b) => ({ label: b.getAttribute('aria-label') || '', pressed: b.getAttribute('aria-pressed'), popup: b.hasAttribute('aria-haspopup'), share: b.hasAttribute('data-engagement-action') })));
      btns.forEach((b, i) => { if (names[i]) name(b, 'data-testid', names[i]); else if (b.hasAttribute('data-testid') && /^(un)?(like|retweet|reply|bookmark)$|^removeBookmark$/.test(b.getAttribute('data-testid'))) b.removeAttribute('data-testid'); });
      if (!art.querySelector('[data-testid="tweetText"]')) { // (translated words have no lang: the last dir=auto box that is not the name, which X truncates)
        const words = own(art, '[id$="-text"]')[0] || own(art, '[lang]')[0] || own(art, 'div[dir="auto"]').filter((d) => !d.closest('a, [role="group"]') && !/\btruncate\b/.test(d.className)).pop();
        name(words, 'data-testid', 'tweetText');
      }
      if (!art.querySelector('[data-testid="User-Name"]')) name(own(art, '[id$="-author"]')[0], 'data-testid', 'User-Name');
      if (!art.querySelector('[data-xmc-time]')) {
        const outer = art.parentElement && art.parentElement.closest('[role="article"][data-href]');
        const id = outer ? (/\/status\/(\d+)/.exec(outer.getAttribute('data-href')) || [])[1] : null;
        const link = own(art, 'a[id$="-time"][href]')[0] || own(art, 'a[href]').find((a) => { const m = /^\/[^/]+\/status\/(\d+)\/?$/.exec(a.getAttribute('href')); return m && (!id || m[1] === id); });
        if (link) link.setAttribute('data-xmc-time', '');
      }
    }
  }

  // ---------- routes ----------
  // Explore (and its Trending, News, Sports, Entertainment tabs) is mostly Today's News, trends and "Who to follow", with
  // posts only at the bottom: columns of posts would hide most of what's there. X's page is left alone, with a pill to
  // try columns anyway.
  const isExploreSub = (p) => p === '/explore' || p.startsWith('/explore/') || XMCLogic.isStoryPage(p);
  // Search is X's own page with the Columns pill to try it (the owner's call, 2026-12-13: on the new X its columns stalled), as Explore is
  const canTry = () => { const p = location.pathname.replace(/\/+$/, '') || '/'; return isExploreSub(p) || p === '/search'; };
  function eligible() {
    const p = location.pathname.replace(/\/+$/, '') || '/';
    if (p === '/search') return state.trial === trialKey();
    if (p === '/home' || XMCLogic.isBookmarksPage(p) || p === '/i/history/likes' || XMCLogic.isListPage(p) || XMCLogic.isPeoplePage(p)) return true; // (a List's posts or its people; not /i/lists/suggested, which is cards of lists)
    if (isExploreSub(p)) return state.trial === trialKey(); // Explore: X's own page unless you press the Columns pill
    const seg = p.split('/').filter(Boolean);
    if (seg.length === 1) return !RESERVED.has(seg[0].toLowerCase());
    if (seg.length === 2 && !RESERVED.has(seg[0].toLowerCase())) {
      return ['with_replies', 'media', 'likes', 'highlights', 'articles', 'reposts', 'followers', 'following', 'verified_followers', 'followers_you_follow'].includes(seg[1]) || xHasTab(seg[0], seg[1]);
    }
    return false;
  }
  // X shows the compose box (replies) as a modal over the page you came from.
  const isModalRoute = () => location.pathname.startsWith('/compose');
  const routeKey = () => location.pathname + location.search;
  // what the Columns pill's "try it here" is kept for: Search as a whole (its tabs, Top / Latest / People / Media, and a new search change the address,
  // and each used to drop back to X's own page), an Explore page by its address
  const trialKey = () => ((location.pathname.replace(/\/+$/, '') || '/') === '/search' ? '/search' : routeKey());
  const where = () => XMCLogic.routeKind(location.pathname);

  // ---------- feeds (what X downloaded) ----------
  // Rule: what you are looking at is never replaced behind your back. X sends fresh "first pages" now and
  // then (tab regains focus, periodic checks); those wait behind a "N new" button instead.
  const state = {
    feeds: new Map(),         // feedKey -> { key, items[], keys:Set, index:Map(id -> position), version, pending[], cursors:Set, topCursors:Set }
    latestByRoute: new Map(), // route -> feedKey of the most recent first page
    feedByTab: new Map(),     // route|tabIndex -> feedKey
    reelsAsk: '', // the feed route a post was asked for in Reels on (a profile's button, a post's menu)
    focusLeft: false, focusRight: false, // Reels focus: the menu / right panel brought back for as long as Reels is up
    cur: { route: '', key: null }, // the feed currently on screen for this route; changes only when YOU change it
    awaiting: null,           // {until, cached}: you just switched tabs and we are waiting for the new feed
    refreshing: null,         // {until}: you pressed refresh and the next first page should replace the view
    sel: -1,                  // selected tab index on X's own tab bar
    route: '',
    routeSince: 0,
    failed: '',               // route on which we gave up and showed X's normal feed
    shown: false,
    proxyUntil: 0,            // while X's hidden page is being driven for an action, don't scroll it for loading
    lastJump: 0,
    waitingPage: false,
    waitSince: 0,             // when we started waiting for X's next page (not reset by our nudges)
    fail: null,               // {status, at, reset}: X refused our last request for more posts
    seenOps: {},
    details: new Map(),       // post id -> its conversation {replies, more}
    peek: null,               // {id, replies}: X's hidden page is on a post's page, fetching its comments
    posting: false,           // we are typing your comment into X's reply box (out of sight)
    homeInit: false, homeHold: false, lastKeep: 0, searchInit: '',
    subDefault: {},           // route|tab -> the dropdown item X was on before the first pick (its feed is the one with no suffix)
    loadedAt: Date.now(),
    sub: {},                  // route|tab -> the item picked from that tab's dropdown (Videos/Photos, Popular/Recent...), lower case
    byId: new Map(),          // post id -> post, for every post seen (so buttons on X's own pages know a post's media)
    menuTabs: new Set(),      // route|tab that turned out to have a dropdown
    actionFails: [],          // when a like / repost / bookmark couldn't reach X's button (for the health check)
    commentFails: [],         // when comments couldn't be loaded
    health: [],               // what the health check currently sees wrong
    showSeen: false,          // you asked to see the posts you've read (this page only)
    listNames: new Map(),     // list id -> its name (read from what X sends when a list page opens)
    profiles: new Map(),      // handle (lower case) -> a profile's header (read from what X sends when a profile opens)
  };
  function remember(list) {
    for (const t of list) { if (t && t.id) { state.byId.delete(t.id); state.byId.set(t.id, t); } }
    while (state.byId.size > 4000) state.byId.delete(state.byId.keys().next().value);
  }

  // X sends a list's name when a list page opens (the tab title it sets itself just says "List")
  function noteList(op, body) {
    const data = body && body.data;
    if (!data || typeof data !== 'object' || !/^List/.test(op || '')) return;
    for (const v of Object.values(data)) {
      if (v && typeof v === 'object' && typeof v.name === 'string' && v.name && /^\d+$/.test(String(v.id_str || v.rest_id || ''))) {
        state.listNames.set(String(v.id_str || v.rest_id), v.name.slice(0, 100));
        while (state.listNames.size > 100) state.listNames.delete(state.listNames.keys().next().value);
      }
    }
  }
  // the last timeline and conversation X sent, kept (as they arrived) for "Save sample"; a response is only referred to here, not copied
  const rawByOp = new Map();
  function onResponse(url, body, reqBody) {
    const op = XMCParse.opOf(url);
    if (op) state.seenOps[op] = (state.seenOps[op] || 0) + 1;
    if (op && body && typeof body === 'object' && /Timeline|TweetDetail|Bookmarks|Likes|ListLatest|SearchTimeline|UserTweets|UserMedia|Followers|Following|ListMembers/.test(op)) { rawByOp.delete(op); rawByOp.set(op, { url: url.split('?')[0], body }); while (rawByOp.size > 8) rawByOp.delete(rawByOp.keys().next().value); }
    try { noteList(op, body); } catch { /* not a list */ }
    if (/^User(Result)?By/.test(op || '')) {
      try {
        const p = XMCParse.parseProfile(body);
        if (p) { state.profiles.set(p.handle.toLowerCase(), p); while (state.profiles.size > 50) state.profiles.delete(state.profiles.keys().next().value); }
      } catch { /* not a profile */ }
    }
    const isConversation = op === 'TweetDetail' || !!(body && body.data && body.data.threaded_conversation_with_injections_v2);
    if (isConversation) {
      const d = XMCParse.parseDetail(body, url, reqBody, state.peek ? state.peek.id : idOfHref(location.pathname));
      const addPage = (old, pg) => { // more comments for a conversation we already have: only the new ones are added
        const have = new Set(old.replies.map((x) => x.id));
        const fresh = pg.replies.filter((x) => !have.has(x.id));
        if (fresh.length) { old.replies = old.replies.concat(fresh); old.more = pg.more; } // (a page we had already says nothing new about what is left)
        if (state.peek && state.peek.id === pg.focalId) { state.peek.page = (state.peek.page || 0) + 1; state.peek.fresh = (state.peek.fresh || 0) + fresh.length; }
        remember(fresh);
        const draw = pagers.get(pg.focalId); if (draw) setTimeout(draw, 0);
      };
      if (d) takeTranslations([d.focal].concat(d.replies)); // (X sends Grok's translation with a post's own page even when the timeline said it had none)
      const have = d ? state.details.get(d.focalId) : null;
      if (d && have) addPage(have, d); // X sends the first page again whenever the post is opened again, then the later ones
      else if (d && d.paged) { const w = waitingPages.get(d.focalId) || []; w.push(d); waitingPages.set(d.focalId, w); } // arrived before the first page: kept for it
      else if (d) {
        state.details.set(d.focalId, d); if (state.peek && state.peek.id === d.focalId) state.peek.replies = d;
        for (const pg of waitingPages.get(d.focalId) || []) addPage(d, pg);
        waitingPages.delete(d.focalId);
        while (state.details.size > 200) state.details.delete(state.details.keys().next().value);
        remember([d.focal].concat(d.ancestors || [], d.replies));
      }
      return;
    }
    const r = XMCParse.parseResponse(body, url, reqBody, { any: XMCLogic.isStoryPage(location.pathname.replace(/\/+$/, '') || '/') });
    if (!r) return;
    if (r.items.length) featOk('timeline');
    else if (r.seen.tweetItems > 0) featFail('timeline', 'X sent ' + r.seen.tweetItems + ' posts and none could be read (' + droppedSummary() + ')');
    remember(r.items);
    libraryRecord(r.items);
    // Which feed is this? A page asked for with a "next page" marker we handed out belongs to the feed that gave it
    // out, whatever X put in the request. A first page belongs to the feed of the dropdown item picked on the tab
    // (Videos / Photos, Popular / Recent): those share the same request name, so they'd otherwise be mixed up.
    const base = r.feedKey, sub = subFor(state.sel), want = sub ? base + '#' + sub : base;
    const cands = r.reqCursor ? [...state.feeds.values()].filter((x) => (x.key === base || x.key.startsWith(base + '#')) && x.cursors.has(r.reqCursor)) : [];
    const owner = cands.find((x) => x.key === want) || cands[0];
    r.feedKey = owner ? owner.key : want;
    const asked = Date.now() - state.lastJump < 20000; // we asked X for more a moment ago
    state.waitingPage = false; state.waitSince = 0;
    state.fail = null;
    let f = state.feeds.get(r.feedKey);
    if (!f) {
      f = { key: r.feedKey, items: [], keys: new Set(), index: new Map(), version: 0, exhausted: false, empty: 0, misses: 0, pending: [], cursors: new Set(), topCursors: new Set() };
      state.feeds.set(r.feedKey, f);
    }
    const rk = routeKey();
    const isRefreshOfTop = f.topCursors.has(r.reqCursor);
    const repeatedBottom = !!r.bottomCursor && f.cursors.has(r.bottomCursor); // X pointed at a page we already followed
    if (r.bottomCursor) f.cursors.add(r.bottomCursor);
    if (r.topCursor) f.topCursors.add(r.topCursor);

    const first = r.known ? r.first : false; // never assume "first page" when the request couldn't be read
    const kind = XMCLogic.classifyResponse({
      hasItems: f.items.length > 0, known: r.known, first: r.first, topRefresh: isRefreshOfTop, asked,
      refreshing: !!state.refreshing && state.cur.key === f.key,
    });
    const established = kind === 'establish' && r.items.length > 0; // the first data we have for this feed
    if (kind === 'establish') {
      addItems(f, r.items);
      if (established) { state.latestByRoute.set(rk, f.key); state.feedByTab.set(slotFor(state.sel), f.key); }
    } else if (kind === 'refresh') { // you asked for a refresh
      f.items = []; f.keys.clear(); f.index.clear(); f.pending = []; f.exhausted = false; f.empty = 0; f.version++;
      foldSeen();
      f.cursors = new Set(r.bottomCursor ? [r.bottomCursor] : []);
      addItems(f, r.items);
      state.refreshing = null;
    } else if (kind === 'pending') { // X refreshed on its own: keep what you're reading, offer the new posts
      const have = new Set(f.pending.map((t) => t.key));
      for (const t of r.items) if (!f.keys.has(t.key) && !have.has(t.key)) f.pending.push(t);
    } else { // 'append': "load more", added at the bottom
      const before = f.items.length;
      addItems(f, r.items);
      const p = XMCLogic.nextPaging(f, { added: f.items.length - before, bottomCursor: r.bottomCursor, repeated: repeatedBottom });
      f.empty = p.empty; f.exhausted = p.exhausted;
    }
    queueMicrotask(() => { if (state.shown && !state.peek && !state.posting && !onPostPage()) guard('pump', pump); }); // ask for the next page now, not at the next tick
    if ((first || established) && r.items.length) {
      state.latestByRoute.set(rk, state.latestByRoute.get(rk) || f.key);
      if (state.feedByTab.get(slotFor(state.sel)) === undefined) state.feedByTab.set(slotFor(state.sel), f.key);
      if (state.awaiting) { state.cur = { route: rk, key: f.key }; state.feedByTab.set(slotFor(state.sel), f.key); state.awaiting = null; }
      else if (state.late && Date.now() < state.late.until && slotFor(state.sel) === state.late.slot && state.cur.key !== f.key) { // the feed of the tab you switched to, after we had stopped waiting for it (a slow connection)
        state.cur = { route: rk, key: f.key }; state.feedByTab.set(state.late.slot, f.key); state.late = null;
      }
    }
  }
  function addItems(f, items) {
    for (const t of items) {
      if (f.keys.has(t.key)) continue;
      f.keys.add(t.key);
      f.items.push(t);
      if (!f.index.has(t.id)) f.index.set(t.id, f.items.length - 1);
    }
  }
  function applyPending(f) {
    const m = XMCLogic.mergeNew(f.items, f.pending);
    f.pending = [];
    if (!m.added) return;
    foldSeen();
    f.items = m.items;
    f.keys = new Set(f.items.map((t) => t.key));
    f.index = new Map();
    f.items.forEach((t, i) => { if (!f.index.has(t.id)) f.index.set(t.id, i); });
    f.version++;
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d) return;
    if (d.source === 'xmc') {
      try { onResponse(d.url, d.body, d.reqBody); } catch (err) { console.error('[xmc] could not read a timeline response', err); }
    } else if (d.source === 'xmc-age') {
      state.ageFlag = d.age; console.info('[xmc] age flag', JSON.stringify(d.age));
    } else if (d.source === 'xmc-fail') {
      const op = XMCParse.opOf(d.url) || '';
      if (/TweetDetail/.test(op)) state.detailFail = { status: d.status, at: Date.now() };
      if (/Timeline|Tweets|Likes|Bookmarks/.test(op)) state.fail = { status: d.status, at: Date.now(), reset: d.reset };
    } else if (d.source === 'xmc-key') {
      if (d.key === 'Escape') closeLightbox();
      else if (d.key === 'ArrowRight') stepLightbox(1);
      else if (d.key === 'ArrowLeft') stepLightbox(-1);
    }
  });
  window.postMessage({ source: 'xmc-ready' }, location.origin); // ask the page hook to replay what it saw before we loaded

  // The dropdown item chosen on tab i (X shows Videos/Photos on the tab itself; others we remember from what was picked)
  function subFor(i) {
    const own = state.sub[routeKey() + '|' + i];
    if (own) return own;
    const tab = realTabs()[i];
    const label = tab ? tabText(tab).toLowerCase() : '';
    return label === 'videos' || label === 'photos' ? label : '';
  }
  const slotFor = (i) => { const sub = subFor(i); return routeKey() + '|' + i + (sub ? '#' + sub : ''); };

  function activeFeed() {
    const rk = routeKey();
    if (state.awaiting) { // you switched tabs: show the new feed as soon as we know which it is
      const mapped = state.feedByTab.get(slotFor(state.sel));
      if (mapped && state.feeds.get(mapped) && state.feeds.get(mapped).items.length && state.awaiting.cached) {
        state.cur = { route: rk, key: mapped }; state.awaiting = null; return state.feeds.get(mapped);
      }
      if (Date.now() < state.awaiting.until) return null;
      state.late = { slot: slotFor(state.sel), until: Date.now() + 120000 }; // gave up waiting; if that tab's feed turns up after all, it is taken then
      state.awaiting = null;
    }
    if (state.cur.route === rk && state.cur.key && state.feeds.has(state.cur.key)) return state.feeds.get(state.cur.key);
    const k = state.feedByTab.get(slotFor(state.sel)) || state.latestByRoute.get(rk);
    if (k && state.feeds.get(k) && state.feeds.get(k).items.length) { state.cur = { route: rk, key: k }; return state.feeds.get(k); }
    return null;
  }

  // ---------- tiny DOM helpers ----------
  const h = (tag, props, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) { if (k.startsWith('aria-')) n.setAttribute(k, v); else n[k] = v; } // aria-* are attributes, not properties
    n.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
    return n;
  };
  const SVGNS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    reply: ['M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z'],
    search: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M21 21l-4.3-4.3'],
    repost: ['M17 1l4 4-4 4', 'M3 11V9a4 4 0 0 1 4-4h14', 'M7 23l-4-4 4-4', 'M21 13v2a4 4 0 0 1-4 4H3'],
    like: ['M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21.2l7.8-7.7 1.1-1.1a5.5 5.5 0 0 0 0-7.8z'],
    bookmark: ['M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z'],
    folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
    plus: ['M12 5v14', 'M5 12h14'],
    download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3'],
    done: ['M20 6L9 17l-5-5'],
    image: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M8.5 9h.01', 'M21 15l-5-5L5 21'],
    emoji: ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M8 14s1.5 2 4 2 4-2 4-2', 'M9 9.5h.01', 'M15 9.5h.01'],
    keyboard: ['M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z', 'M6 10h.01', 'M10 10h.01', 'M14 10h.01', 'M18 10h.01', 'M7 14h10'],
    sound: ['M11 5L6 9H2v6h4l5 4V5z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M19 5a9 9 0 0 1 0 14'],
    mute: ['M11 5L6 9H2v6h4l5 4V5z', 'M23 9l-6 6', 'M17 9l6 6'],
    link: ['M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7', 'M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7'],
    more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
    menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
    list: ['M9 6h12', 'M9 12h12', 'M9 18h12', 'M4 6h.01', 'M4 12h.01', 'M4 18h.01'],
    check: ['M5 12.5l4.5 4.5L19 7'],
    bird: [XMCSite.BIRD],
    refresh: ['M21 12a9 9 0 1 1-2.6-6.4', 'M21 4v5h-5'],
    filter: ['M3 5h18', 'M6 12h12', 'M10 19h4'],
    chev: ['M6 9l6 6 6-6'],
    eye: ['M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
    eyeoff: ['M17.9 17.9A10.1 10.1 0 0 1 12 20c-7 0-11-8-11-8a18.5 18.5 0 0 1 5.1-5.9', 'M9.9 4.2A9.1 9.1 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.2 3.2', 'M14.1 14.1a3 3 0 1 1-4.2-4.2', 'M1 1l22 22'],
    ban: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M5.6 5.6l12.8 12.8'],
    gear: ['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'],
    close: ['M18 6L6 18', 'M6 6l12 12'],
    columns: ['M4 4h4.5v16H4z', 'M9.75 4h4.5v10.5h-4.5z', 'M15.5 4H20v13h-4.5z'],
    grid: ['M4 4h7v9H4z', 'M13 4h7v5h-7z', 'M4 15h7v5H4z', 'M13 11h7v9h-7z'], // (Pins: tiles of different heights)
    play: ['M8 5l11 7-11 7z'],
    prev: ['M15 18l-6-6 6-6'],
    next: ['M9 18l6-6-6-6'],
  };
  function icon(name, cls) {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    if (cls) s.setAttribute('class', cls);
    for (const d of ICONS[name]) { const p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', d); s.append(p); }
    return s;
  }
  const spinner = () => h('span', { className: 'xmc-spin' });
  function relTime(ms) {
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60) return Math.floor(s) + 's';
    if (s < 3600) return Math.floor(s / 60) + 'm';
    if (s < 86400) return Math.floor(s / 3600) + 'h';
    const d = new Date(ms);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function fmt(n) {
    if (!n) return '';
    if (n < 1000) return String(n);
    if (n < 1e6) return (n / 1000).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, '') + 'K';
    return (n / 1e6).toFixed(n < 1e7 ? 1 : 0).replace(/\.0$/, '') + 'M';
  }

  // ---------- card rendering ----------
  const tweetOf = new WeakMap(); // card element -> tweet
  // GIFs (and videos, if you asked for autoplay) play while mostly on screen and pause when not. A video you started
  // yourself is paused as soon as it is half scrolled away (it is only watched while it plays).
  const playObserver = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const v = en.target;
      if (document.fullscreenElement === v || document.pictureInPictureElement === v) continue;
      if (v.closest('.xmc-media.sensitive') && !document.documentElement.classList.contains('xmc-nsfw-show')) { if (!v.paused) v.pause(); continue; } // (a clip under the blur is not played: the blur is worked out again for every frame of it)
      const act = XMCLogic.videoAction({ gif: !!v.dataset.gif, ratio: en.intersectionRatio, paused: v.paused });
      if (act === 'play') v.play().catch(() => {}); else if (act === 'pause') v.pause();
    }
  }, { threshold: [0, 0.25, 0.5, 0.75] });

  // the clips in `scope` are looked at again (the observer reports only when how much of one is on screen changes, and a clip just unblurred may be on screen already)
  function rewatchVideos(scope) { for (const v of scope.querySelectorAll('video[data-gif]')) { playObserver.unobserve(v); playObserver.observe(v); } }

  // ---------- posts you've read ----------
  // A post counts as read once it has been mostly on screen for a second. What is hidden or faded is what you read on EARLIER
  // visits (seenBefore); what you read on this page only joins it when you refresh (foldSeen), so nothing vanishes while you read.
  // Only the post's id is kept (the last few thousand, on this device), and only while the setting is on.
  const SEEN_MAX = 4000;
  const CAUGHT_UP = 30; // this many read posts in a row = you're up to date: stop loading older ones
  let seenAll = new Set();    // every id remembered, oldest first
  let seenBefore = new Set(); // read on earlier visits
  const seenNow = new Set();  // read since this page loaded
  let seenEpoch = 0;          // changes whenever seenBefore does, so the view is redrawn
  let seenDirty = false;
  let seenTimer = 0;
  const cleanIds = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x.length < 30).slice(-SEEN_MAX) : []);
  function loadSeen(list) {
    seenAll = new Set(cleanIds(list));
    seenBefore = new Set(seenAll);
  }
  function mergeSeen(list) { // another tab (or the options page) changed the list
    const ids = cleanIds(list);
    if (!ids.length) { seenAll = new Set(); seenBefore = new Set(); seenNow.clear(); seenEpoch++; return; } // "forget what I've read"
    for (const id of ids) if (!seenAll.has(id)) seenAll.add(id);
  }
  function flushSeen() {
    seenTimer = 0;
    if (!seenDirty) return;
    seenDirty = false;
    while (seenAll.size > SEEN_MAX) seenAll.delete(seenAll.values().next().value);
    const ids = [...seenAll];
    if (storage) storage.set({ seenPosts: ids }).catch(() => {});
    else { try { localStorage.setItem('xmc.seen', JSON.stringify(ids)); } catch { /* private mode */ } }
  }
  const trackSeen = () => settings.seen !== 'off' || settings.skipSeen; // (the walk through a panel skips what was read, so it needs the list even when nothing is faded or hidden)
  function markRead(el) {
    const t = tweetOf.get(el);
    if (!t || !trackSeen() || document.hidden || el.dataset.recycled || postView) return; // (a panel covers the columns: only the post in it is being read)
    markSeen(t);
  }
  function markSeen(t) {
    seenNow.add(t.id);
    seenAll.delete(t.id); seenAll.add(t.id); // newest last
    seenDirty = true;
    if (!seenTimer) seenTimer = setTimeout(flushSeen, 4000);
  }
  function foldSeen() { // the posts you read on this page now count as read: they're hidden or faded the next time the feed is drawn
    if (!seenNow.size) return;
    for (const id of seenNow) seenBefore.add(id);
    seenNow.clear();
    seenEpoch++;
  }
  window.addEventListener('pagehide', flushSeen);
  const readTimers = new Map();
  const readObserver = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const el = en.target;
      const mostly = en.isIntersecting && (en.intersectionRatio >= 0.5 || (en.rootBounds && en.intersectionRect.height >= en.rootBounds.height * 0.4)); // a tall post can't reach half
      if (mostly && !readTimers.has(el)) readTimers.set(el, setTimeout(() => { readTimers.delete(el); markRead(el); }, 1000));
      else if (!mostly && readTimers.has(el)) { clearTimeout(readTimers.get(el)); readTimers.delete(el); }
    }
  }, { threshold: [0, 0.25, 0.5, 0.75, 1] });
  // where read posts are hidden or faded: Home and Lists, where the same posts come round again (not a profile or your bookmarks)
  const seenApplies = () => settings.seen !== 'off' && (where() === 'home' || where() === 'list');

  function renderSegs(segs) {
    const frag = document.createDocumentFragment();
    for (const s of segs) {
      if (s.t === 'text') frag.append(document.createTextNode(s.v));
      else if (s.t === 'url') frag.append(h('a', { href: s.href, textContent: s.label, target: '_blank', rel: 'noopener noreferrer' }));
      else if (s.t === 'mention') frag.append(h('a', { href: '/' + s.handle, textContent: '@' + s.handle, className: 'xmc-nav' }));
      else if (s.t === 'tag') frag.append(h('a', { href: '/hashtag/' + encodeURIComponent(s.tag), textContent: '#' + s.tag, className: 'xmc-nav' }));
    }
    return frag;
  }
  const textLength = (segs) => segs.reduce((n, s) => n + (s.v ? s.v.length : (s.label || s.handle || s.tag || '').length + 1), 0);

  const photoUrl = (u, size) => u + (u.includes('?') ? '&' : '?') + 'name=' + size;
  // a picture that fades in once it has arrived (over the tint of whatever holds it), as a card's do
  const fadeIn = (img) => { if (!(img.complete && img.naturalWidth)) { img.classList.add('xmc-fade'); const done = () => img.classList.remove('xmc-fade'); img.addEventListener('load', done, { once: true }); img.addEventListener('error', done, { once: true }); } return img; };
  const clampRatio = (w, hh, floor) => Math.max(floor || 0.6, Math.min(3, w / hh));
  // a single picture taller than this shape is cropped (the lightbox still shows all of it)
  // (a tall video no taller than 4:5 either: a phone video ran up to 1.7 times the column's width, too big beside the posts around it; it is fitted
  // inside that box, with bars at its sides, not cropped; full screen or the open post shows it at its own size)
  const photoFloor = (m) => (m && (m.type === 'video' || (m.type === 'photo' && settings.tallPhotos === 'cap')) ? 0.8 : 0.6);

  function pickMp4(m) {
    // cards are small: prefer the best rendition up to ~1.3 Mbps, else the smallest available
    return m.mp4.find((v) => v.bitrate <= 1300000 && v.bitrate > 0) || m.mp4[m.mp4.length - 1] || null;
  }
  function renderVideo(m, t, idle) {
    const gif = m.type === 'gif';
    const src = pickMp4(m);
    if (!src) { // HLS-only: we can't play it here, so link out
      return h('a', { className: 'xmc-video xmc-novideo', href: t.url, target: '_blank', rel: 'noopener' },
        h('img', { src: photoUrl(m.thumb, 'medium'), loading: 'lazy', alt: '' }), h('span', { textContent: 'Watch on ' + (settings.branding === 'twitter' ? 'Twitter' : 'X') }));
    }
    const auto = gif || settings.autoplayVideo === 'muted';
    const v = h('video', { poster: m.thumb, preload: auto ? 'metadata' : 'none', playsInline: true, controls: !gif, loop: gif, src: src.url });
    v.volume = settings.volume;
    v.muted = auto || settings.videoMuted; // videos that autoplay always start muted; the rest start the way you last left the volume
    if (!gif) v.dataset.video = '1';
    const goRound = () => { v.loop = gif || v.muted; }; // (a muted video starts again at its end; with its sound on it plays once)
    v.addEventListener('volumechange', goRound); goRound();
    if (auto) { v.dataset.gif = '1'; playObserver.observe(v); }
    const box = h('div', { className: 'xmc-video' }, v, gif ? h('span', { className: 'xmc-gif', textContent: 'GIF' }) : null);
    if (idle && m.thumb) { // (see idleVideo)
      box.classList.add('xmc-idle');
      const still = h('img', { className: 'xmc-vstill', src: m.thumb, alt: m.alt || '', decoding: 'async', tabIndex: gif ? -1 : 0, role: gif ? null : 'button', 'aria-label': gif ? null : 'Play video' });
      box.append(still);
      v.addEventListener('play', () => wakeVideo(v));
    }
    return box;
  }
  // A card's video is a <video> the browser draws on a layer of its own, and everything drawn over it (the buttons, the GIF mark) gets layers too:
  // while the columns scroll, Chrome works out again how all of them overlap, every frame (measured at 3400 px: about half of each frame's work).
  // So a card's clip that has not played yet is not drawn: its still picture stands in (`.xmc-idle`: the video is visibility: hidden, the same size,
  // so nothing moves), and the video shows from the moment it plays (a GIF coming on screen, a preview, a press). Pointing and pressing on the
  // picture do what they do on the video (idleVideoOf).
  const wakeVideo = (v) => { const b = v && v.parentElement; if (b && b.classList.contains('xmc-idle')) b.classList.remove('xmc-idle'); };
  const idleVideoOf = (el) => { const b = el && el.closest && el.closest('.xmc-video.xmc-idle'); return b ? b.querySelector('video') : null; };
  // A card's lone picture: X's 'medium' (1200 px on its long side) unless the card shows it bigger than that on this screen. 'large' (2048 px) in a
  // 500-px column is three times the pixels to fetch, decode and hand to the graphics card, and pictures landing while you scroll were the
  // stalls left (measured on real X at 3400 px: frames of 100 ms to 1 s with no script running). 
  function cardPhotoSize(m) {
    if (!view.colPx) view.colPx = Math.round((scroller.clientWidth || innerWidth) / Math.max(1, colCount()));
    const ratio = clampRatio(m.w, m.h, photoFloor(m)) || 1; // (width over height, as the card shows it)
    const long = Math.max(view.colPx, view.colPx / ratio) * (window.devicePixelRatio || 1);
    return long > 1300 ? 'large' : 'medium';
  }
  function renderMedia(t) {
    const list = t.media.slice(0, 4);
    const n = list.length;
    const box = h('div', { className: 'xmc-media ' + (n === 1 ? 'single' : 'grid n' + n) + (n === 1 && photoFloor(list[0]) > 0.6 ? ' xmc-cap' : '') + (n === 1 && list[0].type === 'video' && list[0].w / list[0].h < 0.8 ? ' xmc-vtall' : '') });
    let photoIdx = 0;
    const blurFrom = []; // the pictures a sensitive box is blurred from: a photo itself, or a clip's poster
    for (const m of list) {
      let node;
      if (m.type === 'photo') {
        box.classList.add('xmc-loading'); // a quiet tint until the picture has arrived, then it fades in
        node = h('img', { src: photoUrl(m.thumb, n === 1 ? cardPhotoSize(m) : 'medium'), alt: m.alt, loading: 'eager', decoding: 'async' }); // the card is only drawn a few screens ahead, so loading now keeps photos from sitting black while you scroll
        node.dataset.lb = String(photoIdx++); node.tabIndex = 0; node.setAttribute('role', 'button'); node.setAttribute('aria-label', 'Open photo');
        const arrived = () => box.classList.remove('xmc-loading');
        node.addEventListener('load', arrived); node.addEventListener('error', arrived); setTimeout(arrived, 8000);
        blurFrom.push(node);
      } else {
        node = renderVideo(m, t, true);
        if (n === 1 && node.querySelector('video')) blurFrom.push(h('img', { src: m.thumb, decoding: 'async' }));
      }
      if (n === 1) box.style.aspectRatio = String(clampRatio(m.w, m.h, photoFloor(m)));
      box.append(node);
    }
    if (t.sensitive) { // blurred or not is decided by the NSFW setting (CSS), so the top-bar button works instantly
      box.classList.add('sensitive');
      box.append(h('button', { className: 'xmc-reveal', type: 'button', textContent: 'Sensitive content — click to view' }));
      if (blurFrom.length === n) preBlur(box, blurFrom);
    }
    return box;
  }
  // A sensitive picture is blurred from a small copy of itself, drawn once and stretched over its box. A blur filter on a full-size picture is worked out again for every
  // frame of scrolling (and of a clip playing under it), and in a view of nothing but sensitive posts that was most of what was on screen. Until the copy is drawn, or if the
  // browser will not draw it, the CSS filter does the blurring.
  const BLUR_CELLS = { 1: [[0, 0, 1, 1]], 2: [[0, 0, .5, 1], [.5, 0, .5, 1]], 3: [[0, 0, .5, 1], [.5, 0, .5, .5], [.5, .5, .5, .5]], 4: [[0, 0, .5, .5], [.5, 0, .5, .5], [0, .5, .5, .5], [.5, .5, .5, .5]] }; // (where each picture sits in the box, as fractions of it)
  function halved(img, w) { // the picture made smaller by halves until it is not more than twice w wide (one big step skips most of its pixels)
    let cur = img, cw = img.naturalWidth, ch = img.naturalHeight;
    while (cw > w * 2) {
      const c = document.createElement('canvas');
      cw = Math.ceil(cw / 2); ch = Math.ceil(ch / 2); c.width = cw; c.height = ch;
      c.getContext('2d').drawImage(cur, 0, 0, cw, ch); cur = c;
    }
    return cur;
  }
  function preBlur(box, imgs) {
    const cells = BLUR_CELLS[imgs.length];
    if (!cells) return;
    const W = 48, ratio = imgs.length === 1 ? Number(box.style.aspectRatio) || 16 / 9 : 16 / 9, H = Math.max(8, Math.min(96, Math.round(W / ratio)));
    const canvas = h('canvas', { className: 'xmc-bl', width: W, height: H, 'aria-hidden': 'true' });
    let left = imgs.length;
    const draw = () => {
      try {
        const sigma = Math.max(1.5, Math.min(6, 32 * W / (box.clientWidth || 480))), pad = Math.ceil(sigma * 3); // (as strong as the 32px blur it stands in for, whatever the width of the box)
        const ctx = canvas.getContext('2d');
        ctx.filter = 'blur(' + sigma.toFixed(2) + 'px)';
        imgs.forEach((im, i) => { const [x, y, w, hh] = cells[i]; ctx.drawImage(halved(im, W * 2), x * W - pad, y * H - pad, w * W + pad * 2, hh * H + pad * 2); }); // (a little over, so the blur has no clear edge)
        box.append(canvas); box.classList.add('xmc-pre');
      } catch { /* the CSS filter stays */ }
    };
    for (const im of imgs) {
      if (im.complete && im.naturalWidth) { if (!--left) draw(); } else im.addEventListener('load', () => { if (!--left) draw(); }, { once: true });
    }
  }
  // a picture's own width and height, so its box has its shape (and so its height) before the picture has arrived: nothing below it moves when it does
  const sized = (m) => (m && m.w > 0 && m.h > 0 ? { width: m.w, height: m.h } : {});
  function renderQuote(q) {
    if (q.unavailable) return h('div', { className: 'xmc-quote xmc-dim', textContent: 'This post is unavailable.' });
    noteQuote(q);
    const first = q.media[0];
    const box = h('div', { className: 'xmc-quote' },
      h('div', { className: 'xmc-qhead' },
        h('img', { className: 'xmc-qava', src: q.author.avatar, alt: '', loading: 'lazy' }),
        h('b', { textContent: q.author.name }), h('span', { className: 'xmc-dim', textContent: ' @' + q.author.handle })),
      h('div', { className: 'xmc-text xmc-qtext' }, renderSegs(q.segs)),
      first ? h('img', Object.assign({ className: 'xmc-qmedia' + (q.sensitive ? ' sens' : ''), src: photoUrl(first.thumb, 'medium'), alt: '', loading: 'lazy' }, sized(first))) : null);
    box.dataset.href = q.url;
    return box;
  }
  function renderLinkCard(c) {
    if (c.poll) return h('div', { className: 'xmc-quote xmc-dim', textContent: 'Poll — open the post to vote' });
    return h('a', { className: 'xmc-link', href: c.url, target: '_blank', rel: 'noopener noreferrer' },
      c.image ? h('img', { src: c.image, alt: '', loading: 'lazy' }) : null,
      h('div', { className: 'xmc-linkmeta' },
        c.domain ? h('div', { className: 'xmc-dim', textContent: c.domain }) : null,
        c.title ? h('div', { className: 'xmc-linktitle', textContent: c.title }) : null));
  }

  function actionBtn(act, label, ic) {
    const b = h('button', { className: 'xmc-act', title: label, type: 'button' }, icon(ic || act), h('span', { className: 'xmc-n' }));
    b.dataset.act = act;
    return b;
  }
  // "Save" to a board of the Library (src/folders.js; the extension's own, nothing on X): a pill on the picture (or the card) when you point at it, as Pinterest's
  const savePin = (t) => { if (!settings.folderButton || !t || t.person) return null; const b = h('button', { className: 'xmc-savepin', type: 'button', title: 'Save to a board in your Library' }, icon('folder'), h('span', { className: 'xmc-sp-l', textContent: 'Save' })); b.dataset.act = 'folder'; return b; };
  const folderBtn = (t) => (settings.folderButton && t && !t.person ? actionBtn('folder', 'Save to a board', 'folder') : null); // (the open post's row)
  function moreButton() {
    const b = h('button', { className: 'xmc-act xmc-moreBtn', title: 'More', type: 'button' }, icon('more'));
    b.dataset.act = 'more';
    return b;
  }
  function badge(a) {
    if (!a.blue && !a.verified) return null;
    const paid = a.blue && !a.verified;
    return h('span', { className: 'xmc-badge' + (paid ? ' blue' : ''), title: paid ? 'Paid verification' : 'Verified' }, icon('check', 'chk'), icon('bird', 'bird'));
  }
  // "A reposted", or "A, B and 2 others reposted" when several people's reposts were folded into this card
  function ctxText(t) {
    const by = view.fold ? view.fold.who(t.id) : [];
    return XMCLogic.repostLine((by.length ? by : [t.repostedBy]).map((b) => b.name), T('reposted'));
  }
  // Text-only layout: a small label where the pictures or video would be; one click shows them
  function mediaChip(t) {
    const photos = t.media.filter((m) => m.type === 'photo').length, clips = t.media.length - photos;
    const bits = [];
    if (photos) bits.push(photos + (photos === 1 ? ' photo' : ' photos'));
    if (clips) bits.push(t.media.some((m) => m.type === 'gif') && clips === 1 ? 'GIF' : clips === 1 ? 'video' : clips + ' videos');
    return h('button', { className: 'xmc-mediachip', type: 'button', title: 'Show the pictures and video', textContent: '\u25b6 ' + bits.join(' + ') });
  }
  // A reply whose parent X did not send gets it looked up (X's own page for the post is read out of sight, as for comments), one at a
  // time, only for cards you have been looking at for a moment, only when you are not scrolling, and not more than eight a minute.
  const ctxObserver = new IntersectionObserver((entries) => {
    for (const en of entries) { const t = tweetOf.get(en.target); if (t) t.ctxSince = en.isIntersecting ? (t.ctxSince || Date.now()) : 0; }
  }, { threshold: 0.4 });
  let ctxLast = 0;
  function contextTick() {
    if (!settings.fetchContext) return;
    const now = Date.now();
    if (state.peek || state.posting || repliesWaiting || postView || state.fail || now < state.proxyUntil || now - ctxLast < 2500 || now - lastScrollAt < 1200) return;
    if (!bgAllowed()) return;
    const top = scroller.getBoundingClientRect().top - 4;
    const t = view.cards.find((x) => x.ctxSince && now - x.ctxSince > 900 && x.replyToId && !x.ctxTried && x.el && x.el.isConnected
      && !(x.parents && x.parents.length) && !contextChain(x).length && x.el.getBoundingClientRect().top >= top); // not one above you: growing it would push what you are reading
    if (!t) return;
    t.ctxTried = true; ctxLast = now; bgUsed();
    loadReplies(t, { wanted: () => !!(t.el && t.el.isConnected) }).then((res) => {
      const found = res && res.data && res.data.ancestors;
      if (found && found.length && t.el && t.el.isConnected) restoreCard(t, t.el);
      if (t.el) ctxObserver.unobserve(t.el);
    });
  }
  // like, repost, save and download, on the picture, shown when you point at it
  function hoverBar(t) {
    const bar = h('div', { className: 'xmc-hover' }, actionBtn('like', 'Like'), actionBtn('repost', T('repost')), actionBtn('bookmark', 'Bookmark'), actionBtn('download', 'Download media', 'download'));
    if (t.media.some((m) => m.type === 'video')) { // sound on or off without touching the player
      const off = icon('mute'), on = icon('sound'); off.classList.add('snd-off'); on.classList.add('snd-on');
      bar.append(h('button', { className: 'xmc-act xmc-snd' + (!settings.videoMuted && settings.autoplayVideo !== 'muted' && settings.volume > 0 ? ' on' : ''), type: 'button', title: 'Sound on / off', 'aria-label': 'Sound on or off' }, off, on));
    }
    return bar;
  }
  // the posts a reply is answering, oldest first (up to three): what X sent with it, what we have seen, or what was looked up
  function contextChain(t) {
    if (t.parents && t.parents.length) return t.parents.slice(-3);
    const looked = state.details.get(t.id);
    if (looked && looked.ancestors && looked.ancestors.length) return looked.ancestors.slice(-3);
    const chain = [];
    for (let id = t.replyToId, n = 0; id && n < 3; n++) {
      const p = state.byId.get(id);
      if (!p || !p.author || p === t) break;
      chain.unshift(p); id = p.replyToId;
    }
    return chain;
  }
  const usable = (p) => p && p.author && !p.unavailable && p.segs;
  // the post a reply is answering, above the reply: its words, pictures and what it quotes, as X shows it
  function renderParentContext(p, big) {
    const box = h('div', { className: 'xmc-pctx' },
      h('div', {}, h('b', { textContent: p.author.name }), h('span', { className: 'xmc-dim', textContent: ' @' + p.author.handle + ' · ' + relTime(p.createdAt) })),
      p.segs.length ? h('div', { className: 'xmc-pctx-text' + (big ? ' big' : '') }, renderSegs(p.segs)) : null,
      p.media.length ? renderMedia(p) : null,
      p.card ? renderLinkCard(p.card) : null,
      p.quoted ? renderQuote(p.quoted) : null);
    box.dataset.href = p.url;
    for (const img of box.querySelectorAll('[data-lb]')) delete img.dataset.lb; // the viewer would show the reply's pictures, not these
    return box;
  }
  // the rest of a person's thread, folded behind one line
  function renderThread(t) {
    const n = t.thread.length;
    const closed = n === 1 ? '1 more post in this thread' : n + ' more posts in this thread';
    const toggle = h('button', { className: 'xmc-thread-toggle', type: 'button', textContent: closed });
    const list = h('div', { className: 'xmc-thread-list', hidden: true }, ...t.thread.map((k) => {
      const post = h('div', { className: 'xmc-tpost' },
        h('a', { className: 'xmc-time xmc-nav', href: k.url, textContent: relTime(k.createdAt) }),
        k.segs.length ? h('div', { className: 'xmc-text' }, renderSegs(k.segs)) : null,
        k.media.length ? renderMedia(k) : null);
      post.dataset.href = k.url;
      for (const img of post.querySelectorAll('[data-lb]')) delete img.dataset.lb; // opening a picture here would show the first post's pictures
      return post;
    }));
    toggle.addEventListener('click', () => { list.hidden = !list.hidden; toggle.textContent = list.hidden ? closed : 'Hide thread'; });
    return h('div', { className: 'xmc-thread' }, toggle, list);
  }
  // a short post that is only words (no picture, video, link card or quote) is set larger, so it holds its own beside the pictures
  const onlyWords = (t) => settings.bigText && !t.media.length && !t.card && !t.quoted && textLength(t.segs) <= 140;
  // A person (Followers, Following, a List's members): the picture, the name, the handle, what the page says about the follow, and the bio. A press goes to their profile.
  function renderPerson(t) {
    const u = t.author, card = h('article', { className: 'xmc-card xmc-person' });
    tweetOf.set(card, t);
    card.append(h('div', { className: 'xmc-head' },
      h('a', { className: 'xmc-avatar xmc-nav', href: t.url, tabIndex: -1, 'aria-hidden': 'true' }, h('img', { src: u.avatar, alt: '', loading: 'lazy' })),
      h('div', { className: 'xmc-who' }, h('a', { className: 'xmc-name xmc-nav', href: t.url }, u.name, badge(u)), h('div', { className: 'xmc-sub', textContent: '@' + u.handle }))));
    const kind = peopleKind(); // (what the page already says is not said again: on Followers all of them follow you, on Following you follow all of them)
    const marks = [u.following && kind !== 'following' && kind !== 'known' ? 'Following' : '', t.followedBy && kind !== 'followers' ? 'Follows you' : ''].filter(Boolean);
    if (marks.length) card.append(h('div', { className: 'xmc-pmarks' }, ...marks.map((m) => h('span', { className: 'xmc-pmark' + (m === 'Following' ? ' on' : ''), textContent: m }))));
    if (t.bio) card.append(h('div', { className: 'xmc-text xmc-pbio' }, renderSegs(t.segs)));
    return card;
  }
  // What language a post is in, for the browser to choose its faces by (without it some systems draw Japanese in a serif, mincho, face): X says, and failing
  // that kana or hangul tell. The stylesheet gives each language its sans (gothic) faces.
  const CJK_SANS = '"Hiragino Kaku Gothic ProN", "Hiragino Sans", "Yu Gothic UI", "Yu Gothic", Meiryo, "Noto Sans CJK JP", "Noto Sans JP", "Source Han Sans JP", "IPAexGothic", "IPAPGothic", "VL PGothic", "TakaoPGothic"';
  function langOf(t) {
    const l = String(t.lang || '').toLowerCase();
    if (/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(l) && !/^(und|qme|qht|qam|qst|zxx|art)$/.test(l)) return l;
    const words = (t.segs || []).filter((x) => x.t === 'text').map((x) => x.v).join('');
    return /[\u3040-\u30ff]/.test(words) ? 'ja' : /[\uac00-\ud7af]/.test(words) ? 'ko' : '';
  }
  function renderCard(t) {
    if (t.person) return renderPerson(t);
    const card = h('article', { className: 'xmc-card' });
    tweetOf.set(card, t);
    const lang = langOf(t); if (lang) card.lang = lang;
    if (t.repostedBy) card.append(h('div', { className: 'xmc-ctx' }, icon('repost'), h('span', { textContent: ctxText(t) })));
    const chain = t.replyToId || t.parent ? contextChain(t).filter(usable) : [];
    for (const p of chain) card.append(renderParentContext(p, onlyWords(t)));
    const context = chain.length;
    const sub = h('div', { className: 'xmc-sub' }, '@' + t.author.handle + ' · ',
      h('a', { className: 'xmc-time xmc-nav', href: t.url, title: new Date(t.createdAt).toLocaleString(), textContent: relTime(t.createdAt) }));
    if (settings.showSource && t.source) sub.append(h('span', { className: 'xmc-src', textContent: ' · via ' + t.source }));
    card.append(h('div', { className: 'xmc-head' },
      h('a', { className: 'xmc-avatar xmc-nav', href: '/' + t.author.handle, tabIndex: -1, 'aria-hidden': 'true' }, h('img', { src: t.author.avatar, alt: '', loading: 'lazy' })), // (the name beside it goes to the same place: this one is for the pointer only)
      h('div', { className: 'xmc-who' },
        h('a', { className: 'xmc-name xmc-nav', href: '/' + t.author.handle }, t.author.name, badge(t.author)), sub),
      moreButton()));
    if (t.replyTo && !context) card.append(h('div', { className: 'xmc-dim xmc-reply', textContent: 'Replying to @' + t.replyTo }));
    if (t.segs.length) {
      const long = textLength(t.segs) > 420;
      const words = h('div', { className: 'xmc-text' + (long ? ' clamp' : '') + (onlyWords(t) ? ' big' : '') }, renderSegs(t.segs));
      card.append(words);
      if (long) card.append(h('button', { className: 'xmc-more', type: 'button', textContent: 'Show more' }));
      // X sent its own (Grok's) translation with the post: it is shown here at once, as X does with "Show X's own translations" on, and the
      // button switches between it and the original; without one the button opens the post and translates it there, as before
      if (needsTranslation(t) && xlateOf(t)) { const b = h('button', { className: 'xmc-translate xmc-xlhere', type: 'button', textContent: 'Translate post' }); card.append(b); wireTranslate(b, words, t); }
      else if (needsTranslation(t)) card.append(h('button', { className: 'xmc-translate', type: 'button', textContent: 'Translate post', title: 'Opens the post and translates it' }));
    }
    if (t.media.length) {
      const pics = pageLayout().density === 'text' && !t.revealed ? mediaChip(t) : renderMedia(t);
      if (settings.hoverActions && pics.classList.contains('xmc-media') && hasMedia(t)) pics.append(hoverBar(t));
      const pin = pics.classList.contains('xmc-media') ? savePin(t) : null;
      if (pin) pics.append(pin);
      card.append(pics);
    }
    if (t.card) card.append(renderLinkCard(t.card));
    if (t.quoted) card.append(renderQuote(t.quoted));
    card.dataset.thr = t.thread && t.thread.length ? t.thread.map((k) => k.id).join(',') : '';
    if (t.thread && t.thread.length) card.append(renderThread(t));
    const actions = h('div', { className: 'xmc-actions' });
    actions.append(actionBtn('reply', 'Show comments'), actionBtn('repost', T('repost')), actionBtn('like', 'Like'), actionBtn('bookmark', 'Bookmark'));
    actions.append(hasMedia(t) ? actionBtn('download', 'Download media', 'download') : h('span', { className: 'xmc-act xmc-gap', 'aria-hidden': 'true' }, icon('download'))); // (an empty slot keeps the icons where they are on every card)
    actions.append(actionBtn('share', 'Copy link', 'link'));
    if (t.counts.quote > 0) actions.append(h('a', { className: 'xmc-qlink xmc-nav', href: t.url + '/quotes', textContent: fmt(t.counts.quote) + ' ' + T('quotes') }));
    if (t.counts.views) actions.append(h('span', { className: 'xmc-views xmc-n', textContent: fmt(t.counts.views) + ' views' }));
    // shown when you point at the post: the row sits in the header line, over the right of the name, and takes no room of its own (the
    // card is that much shorter); always on a touch screen, which has no pointing, and with the setting at Always
    if (rowOnHover()) { card.classList.add('xmc-hrow'); card.querySelector(':scope > .xmc-head').insertBefore(actions, card.querySelector(':scope > .xmc-head > .xmc-moreBtn')); }
    else card.append(actions);
    if (!card.querySelector('.xmc-savepin')) { const pin = savePin(t); if (pin) { pin.classList.add('xmc-savepin-card'); card.append(pin); } } // (a post without pictures: at the card's corner)
    updateActions(t, card);
    return card;
  }
  const rowOnHover = () => settings.actionsRow !== 'always' && !matchMedia('(hover: none)').matches;
  function updateActions(t, card) {
    const places = card ? [card] : [t.el, postView && postView.t === t ? postView.side : null, postView && postView.t === t ? postView.rail || null : null, postView && postView.t === t ? postView.panel.querySelector('.xmc-vsticky') : null, ...(postView && postView.el ? postView.el.querySelectorAll(':scope > .xmc-explore .xmc-pin[data-id="' + CSS.escape(String(t.id)) + '"]') : [])]; // (and its tiles on the More to explore page)
    for (const where_ of places) {
      if (!where_) continue;
      const set = (act, on, n) => {
        for (const b of where_.querySelectorAll(`[data-act="${act}"]`)) {
          b.classList.toggle('on', !!on);
          const label = b.querySelector('.xmc-n');
          if (label) label.textContent = fmt(n);
        }
      };
      set('reply', !!where_.querySelector('.xmc-replies'), t.counts.reply);
      set('repost', t.state.reposted, t.counts.repost);
      set('like', t.state.liked, t.counts.like);
      set('bookmark', t.state.bookmarked, t.counts.bookmark);
      const saved = XMCFolders.foldersOf(folders, t.id).length > 0;
      set('folder', saved, 0);
      for (const sp of where_.querySelectorAll('.xmc-savepin .xmc-sp-l')) sp.textContent = saved ? 'Saved' : 'Save';
      const done = settings.dlHistory && savedDownloads.has(t.id);
      for (const dl of where_.querySelectorAll('[data-act="download"]')) {
        dl.classList.toggle('done', !!done);
        dl.title = done ? 'Downloaded — click to download again' : 'Download media';
        dl.replaceChildren(icon(done ? 'done' : 'download'));
      }
    }
  }
  const refreshDownloadMarks = () => { for (const t of view.cards) updateActions(t); };

  // rough card height, used only to spread a batch of new cards over the columns
  function estimate(t, w) {
    if (pinsOn()) { const m = pinPic(t); return Math.round((m ? Math.min(w * 2.2, w / Math.max(1 / 2.2, (m.w || 4) / (m.h || 3))) + 34 : 150) + (pinWords(t) && m ? 24 : 0)); }
    const density = pageLayout().density;
    let hh = (density === 'normal' ? 100 : 84) - (rowOnHover() ? 30 : 0) + (t.repostedBy ? 22 : 0);
    hh += Math.ceil(textLength(t.segs) / Math.max(20, w / (7.4 * textScale()))) * 21 * textScale() + 8;
    if (t.media.length) hh += density === 'text' && !t.revealed ? 36 : (t.media.length === 1 ? w * Math.min(1 / clampRatio(t.media[0].w, t.media[0].h, photoFloor(t.media[0])), 1.67) : w * 0.5625) * (density === 'compact' ? 0.7 : 1);
    if (t.card) hh += density === 'normal' ? 200 : density === 'compact' ? 150 : 70;
    if (t.quoted) hh += density === 'text' ? 100 : 130;
    return Math.round(hh);
  }

  // ---------- overlay UI ----------
  const tabsEl = h('div', { className: 'xmc-tabs' });
  // The tabs are a strip of their own that scrolls sideways when the bar has no room for them all (a home with many pinned lists): the buttons at
  // the right always stay in the window (they were pushed past its edge, Settings included, at 1300px with eight tabs). The wheel scrolls it;
  // a fade at an edge says there are more tabs that way; the chosen tab is brought into view.
  const tabsEdges = () => {
    const over = tabsEl.scrollWidth > tabsEl.clientWidth + 1;
    tabsEl.classList.toggle('xmc-tabs-l', over && tabsEl.scrollLeft > 1);
    tabsEl.classList.toggle('xmc-tabs-r', over && tabsEl.scrollLeft + tabsEl.clientWidth < tabsEl.scrollWidth - 1);
  };
  let tabsShown = null;
  const tabsShow = (b) => { // (by hand: scrollIntoView would move the page around it too)
    if (!b || tabsEl.scrollWidth <= tabsEl.clientWidth + 1) return;
    const l = b.offsetLeft - tabsEl.offsetLeft, r = l + b.offsetWidth, pad = 24;
    if (l - pad < tabsEl.scrollLeft) tabsEl.scrollLeft = Math.max(0, l - pad);
    else if (r + pad > tabsEl.scrollLeft + tabsEl.clientWidth) tabsEl.scrollLeft = r + pad - tabsEl.clientWidth;
  };
  tabsEl.addEventListener('scroll', tabsEdges, { passive: true });
  tabsEl.addEventListener('wheel', (e) => {
    if (tabsEl.scrollWidth <= tabsEl.clientWidth + 1 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault(); tabsEl.scrollLeft += e.deltaY;
  }, { passive: false });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => tabsEdges()).observe(tabsEl);
  const btn = (text, title, onclick, cls) => h('button', { textContent: text, title, onclick, type: 'button', className: cls || '' });
  const VIEW_LABELS = { all: () => 'Everything', posts: () => 'Posts only', reposts: () => T('reposts'), quotes: () => T('quotes'), replies: () => 'Replies', media: () => 'Media', nsfw: () => 'NSFW only', photos: () => 'Photos', videos: () => 'Videos' };
  const viewEls = {};
  for (const key of Object.keys(VIEW_LABELS)) viewEls[key] = btn('', '', () => setFilter(key), 'xmc-chip');
  // X's profile Media tab is now split into Videos and Photos (a dropdown on the tab); these two press X's real choice
  const kindEls = {
    videos: btn('Videos', 'Show videos (X\u2019s own Videos view)', () => pickMediaKind('Videos'), 'xmc-chip'),
    photos: btn('Photos', 'Show photos (X\u2019s own Photos view)', () => pickMediaKind('Photos'), 'xmc-chip'),
  };
  const mediaSplit = () => { const tb = realTabs()[state.sel]; return !!tb && /^(videos|photos)$/i.test(tabText(tb)); };
  const gearBtn = h('button', { className: 'xmc-gear', title: 'Settings', type: 'button', onclick: () => openOptions() }, icon('gear'));
  const healthBtn = h('button', { className: 'xmc-health', type: 'button', hidden: true, textContent: '\u26a0', onclick: () => reportProblem() });
  const reelsBtn = btn('Reels', 'One post at a time, scrolled up and down', () => enterReels(), 'xmc-reelsbtn');
  // Pins or columns, on Home, Bookmarks, Likes and a Media tab (see "Pins" below)
  const pinsBtn = h('button', { className: 'xmc-pinsbtn', type: 'button', hidden: true, 'aria-pressed': 'false', title: 'Show the posts as pins, pictures first (press again for columns)', onclick: () => togglePins() }, icon('grid'), 'Pins');
  reelsBtn.hidden = true;
  // A profile's own search (X has one on a profile): the words, from that account, newest first, as X's search page
  const psInput = h('input', { type: 'search', className: 'xmc-psq', placeholder: 'Search posts', 'aria-label': 'Search this account\u2019s posts', hidden: true });
  const psBtn = h('button', { className: 'xmc-psbtn', type: 'button', title: 'Search this account\u2019s posts', 'aria-label': 'Search this account\u2019s posts', onclick: () => { psInput.hidden = !psInput.hidden; if (!psInput.hidden) psInput.focus(); } }, icon('search'));
  const SEARCH_COLS = 'xmc.searchCols';
  const profSearch = h('span', { className: 'xmc-psearch', hidden: true }, psInput, psBtn);
  psInput.addEventListener('keydown', (e) => {
    e.stopPropagation(); // (X's own letter keys and ours stay out of the box)
    if (e.key === 'Escape') { psInput.value = ''; psInput.hidden = true; psBtn.focus(); return; }
    if (e.key !== 'Enter') return;
    const words = psInput.value.trim(), who = profSearch.dataset.handle;
    if (!words || !who) return;
    try { sessionStorage.setItem(SEARCH_COLS, '1'); } catch { /* storage blocked: X's own page, with the pill */ }
    location.assign('/search?q=' + encodeURIComponent('from:' + who + ' ' + words) + '&src=typed_query&f=live');
  });
  // A search started here, from the columns, opens in columns (a search typed into X's own box still opens on X's page, with the pill: the owner's
  // call). The search page is a page load, so the wish goes along in this tab's sessionStorage, read and cleared as the page comes up.
  try {
    if (sessionStorage.getItem(SEARCH_COLS)) {
      sessionStorage.removeItem(SEARCH_COLS);
      if ((location.pathname.replace(/\/+$/, '') || '/') === '/search') state.trial = '/search';
    }
  } catch { /* storage blocked */ }
  // Search X from the columns (asked for, 2026-12-16): on a search page the words are in the bar, to change and search again without leaving the
  // columns; elsewhere a magnifier opens the box (with Explore and the right panel hidden there was nowhere to search). A profile has its own.
  const gsInput = h('input', { type: 'search', className: 'xmc-gsq', placeholder: 'Search X', 'aria-label': 'Search X', hidden: true });
  const gsBtn = h('button', { className: 'xmc-gsbtn', type: 'button', title: 'Search X', 'aria-label': 'Search X', onclick: () => {
    if (!gsInput.hidden && gsInput.value.trim()) { searchX(); return; }
    gsInput.hidden = !gsInput.hidden;
    if (!gsInput.hidden) { gsInput.focus(); gsInput.select(); }
  } }, icon('search'));
  const xSearch = h('span', { className: 'xmc-xsearch', hidden: true }, gsInput, gsBtn);
  const searchParams = () => { const r = feedRoute(), i = r.indexOf('?'); return new URLSearchParams(i < 0 ? '' : r.slice(i)); };
  const onSearchPage = () => feedKind() === 'search';
  function searchX() {
    const words = gsInput.value.trim();
    if (!words) return;
    const now = searchParams();
    if (onSearchPage() && words === (now.get('q') || '').trim()) { gsInput.blur(); return; } // (the same words: nothing to do)
    try { sessionStorage.setItem(SEARCH_COLS, '1'); } catch { /* storage blocked: X's own page, with the pill */ }
    const f = onSearchPage() ? now.get('f') : null; // (on a search page the kind you were looking at stays: Latest, Media...)
    location.assign('/search?q=' + encodeURIComponent(words) + '&src=typed_query' + (f ? '&f=' + encodeURIComponent(f) : ''));
  }
  gsInput.addEventListener('keydown', (e) => {
    e.stopPropagation(); // (X's own letter keys and ours stay out of the box)
    if (e.key === 'Escape') {
      e.preventDefault(); // (a search box empties itself on Esc, after this: the words searched would be gone)
      if (onSearchPage()) { gsInput.value = searchParams().get('q') || ''; gsInput.blur(); } else { gsInput.value = ''; gsInput.hidden = true; gsBtn.focus(); }
      return;
    }
    if (e.key === 'Enter') searchX();
  });
  function xSearchSync() {
    const kind = feedKind();
    xSearch.hidden = kind === 'profile';
    if (kind === 'search') {
      gsInput.hidden = false;
      if (document.activeElement !== gsInput) { const q = searchParams().get('q') || ''; if (gsInput.value !== q) gsInput.value = q; }
    } else if (xSearch.dataset.was === 'search' && document.activeElement !== gsInput) { gsInput.value = ''; gsInput.hidden = true; }
    xSearch.dataset.was = kind;
  }
  function profSearchSync() {
    xSearchSync();
    const seg = feedRoute().split('?')[0].split('/').filter(Boolean);
    const who = feedKind() === 'profile' && seg.length ? seg[0] : '';
    profSearch.hidden = !who;
    if (who && profSearch.dataset.handle !== who) { profSearch.dataset.handle = who; psInput.value = ''; psInput.hidden = true; }
  }
  const refreshBtn = h('button', { className: 'xmc-refresh', title: 'Refresh', type: 'button', onclick: () => refresh() }, icon('refresh'), h('span', { className: 'xmc-newn' }));
  const nsfwBtn = h('button', { className: 'xmc-nsfw', type: 'button', onclick: () => cycleNsfw() }, h('span', { className: 'xmc-nsfwi' }), h('span', { className: 'xmc-nsfwl', textContent: 'NSFW' }));

  // One button for the number of columns: the number now, and a small arrow; it opens a short list to pick from (Auto first)
  const colLabel = h('span', { className: 'xmc-collabel' });
  const colBtn = h('button', { className: 'xmc-colbtn', type: 'button', onclick: () => openColumnsMenu() }, colLabel, icon('chev'));
  function openColumnsMenu(anchor) {
    const lay = pageLayout(), now = colCount();
    const fit = XMCLogic.autoCols(scroller.clientWidth - 24, { minColWidth: MIN_COL, maxAutoCols: 8 }, GAP); // the most that fit at this width
    const tick = (on) => (on ? '\u2713\u2002' : '\u2003\u2002');
    const items = [[tick(!lay.cols) + 'Auto (' + now + (now === 1 ? ' column)' : ' columns)'), () => setCols(0)]];
    for (let n = 1; n <= Math.max(fit, lay.cols || 0, 1); n++) items.push([tick(lay.cols === n) + n + (n === 1 ? ' column' : ' columns'), () => setCols(n)]);
    openMenu(anchor || colBtn, items);
  }
  // One "Show" menu for what to show (everything, posts only, reposts...), so the tab row above is X's alone
  const showLabel = h('span', { className: 'xmc-showlabel' });
  const showBtn = h('button', { className: 'xmc-showbtn', type: 'button', onclick: () => openShowMenu() }, icon('filter'), showLabel, icon('chev'));
  function showChoices() {
    if (mediaSplit()) { const kind = subFor(state.sel); return [['Videos', kind === 'videos', () => pickMediaKind('Videos')], ['Photos', kind === 'photos', () => pickMediaKind('Photos')]]; }
    return Object.keys(viewEls).filter((k) => !viewEls[k].hidden).map((k) => [VIEW_LABELS[k](), settings.filter === k, () => setFilter(k)]);
  }
  function openShowMenu(anchor) {
    const tick = (on) => (on ? '\u2713\u2002' : '\u2003\u2002');
    openMenu(anchor || showBtn, showChoices().map(([label, on, fn]) => [tick(on) + label, fn]));
  }
  const DENSITY_LABEL = { normal: 'Normal', compact: 'Compact', text: 'Text' };
  const densityBtn = btn('', '', () => { const all = XMCLogic.DENSITIES; setLayout({ density: all[(all.indexOf(pageLayout().density) + 1) % all.length] }); }, 'xmc-density');
  const seenBtn = btn('', '', () => toggleSeen(), 'xmc-seenbtn');
  seenBtn.hidden = true;
  densityBtn.hidden = DENSITY_SHELVED;
  // On a narrow bar the controls fold into one menu button (the refresh button, which shows "N new", and the tabs stay)
  const menuBtn = h('button', { className: 'xmc-menubtn', title: 'Menu', type: 'button', onclick: () => openBarMenu() }, icon('menu'));
  function openBarMenu() {
    const items = [];
    if (!showBtn.hidden) items.push(['Show: ' + showLabel.textContent.replace(/^Show:\s*/, '') + '  \u203a', () => openShowMenu(menuBtn)]);
    items.push(['Columns: ' + (pageLayout().cols ? colCount() : 'auto, ' + colCount()) + '  \u203a', () => openColumnsMenu(menuBtn)]);
    items.push(['Sensitive media: ' + ({ blur: 'blurred', show: 'shown', hide: 'hidden' }[settings.nsfw] || 'blurred'), () => cycleNsfw()]);
    if (!seenBtn.hidden) items.push([seenBtn.textContent, () => toggleSeen()]);
    items.push(['Settings', () => openOptions()]);
    openMenu(menuBtn, items);
  }
  const pageTitleEl = h('span', { className: 'xmc-pagetitle', hidden: true });
  const row1 = h('div', { className: 'xmc-bar1' }, pageTitleEl, tabsEl, h('span', { className: 'xmc-spacer' }), healthBtn, profSearch, xSearch, pinsBtn, reelsBtn, seenBtn, refreshBtn, showBtn, colBtn, densityBtn, nsfwBtn, gearBtn, menuBtn);
  const row2 = h('div', { className: 'xmc-bar2' }, ...Object.values(viewEls), ...Object.values(kindEls)); // the "All / Tweets / Retweets / ..." views, on a line of their own
  // Likes and Bookmarks: a row of its own under the bar (see "Search and narrowing" below): a search box (Likes only: X searches Bookmarks itself), a chip for
  // each account among the posts loaded, Pictures / Video / Links, and what has been read, with a button to read older ones
  const findInput = h('input', { className: 'xmc-find', type: 'text', placeholder: 'Search', 'aria-label': 'Search your likes', spellcheck: false, autocomplete: 'off' });
  const findChips = h('div', { className: 'xmc-fchips' });
  const findKindEls = {};
  for (const [k, label] of [['pictures', 'Pictures'], ['video', 'Video'], ['links', 'Links'], ['noback', '']]) findKindEls[k] = h('button', { className: 'xmc-fchip xmc-fkind', type: 'button', textContent: label, 'aria-pressed': 'false', onclick: () => findToggle('kinds', k) });
  const findStatus = h('div', { className: 'xmc-fstatus', role: 'status' });
  const findRow = h('div', { className: 'xmc-bar3', hidden: true }, findInput, findChips, h('div', { className: 'xmc-fkinds' }, ...Object.values(findKindEls)), findStatus);
  // Bookmarks: your folders (see "bookmark folders"), a row of their own above the search row
  const bar = h('div', { className: 'xmc-bar' }, row1, findRow); // (row2, the chips, is no longer shown: its choices are in the Show menu)
  const statusEl = h('div', { className: 'xmc-status' });
  const colsEl = h('div', { className: 'xmc-cols' });
  const loaderText = h('span', { textContent: 'Loading more…' });
  const diagBtn = btn('Report a problem', 'Opens the issue page and copies a private snapshot (no post text) to paste into it', () => reportProblem(), 'xmc-diagbtn');
  const loaderEl = h('div', { className: 'xmc-loader', hidden: true }, spinner(), loaderText, diagBtn);
  const endEl = h('div', { className: 'xmc-end', hidden: true }, h('span', { textContent: 'That’s everything X has sent.' }),
    btn('Try loading more', '', () => { const f = activeFeed(); if (f) { f.exhausted = false; f.empty = 0; f.misses = 0; f.retryOnce = true; pump(); } }));
  const caughtText = h('span');
  const caughtEl = h('div', { className: 'xmc-end', hidden: true }, caughtText,
    h('span', { className: 'xmc-endbtns' },
      btn('Show what I\u2019ve read', '', () => toggleSeen()),
      btn('Keep loading older posts', '', () => { view.keepGoing = true; view.caughtUp = false; const f = activeFeed(); if (f) pump(); guard('render', renderFeed); })));
  const profileEl = h('section', { className: 'xmc-profile', hidden: true });
  const scroller = h('div', { className: 'xmc-scroller', tabIndex: -1 }, colsEl, loaderEl, caughtEl, endEl, statusEl);
  // The columns' scrollbar, drawn here: it shows while they scroll and a moment after, or with the pointer at the right edge, and takes no room. The browser's is
  // a strip that stays on the page where there are no overlay scrollbars (Firefox on Linux, some Zen set-ups). The look is the panel's (sideScrollbar).
  const barThumb = h('div', { className: 'xmc-csthumb' });
  const colsBar = h('div', { className: 'xmc-cscroll', 'aria-hidden': 'true', hidden: true }, barThumb);
  let barQueued = 0, barHide = 0, barDrag = false;
  function barSync() {
    const ch = scroller.clientHeight, sh = scroller.scrollHeight, on = sh > ch + 2;
    colsBar.hidden = !on;
    if (!on) return;
    colsBar.style.top = scroller.offsetTop + 'px'; colsBar.style.height = ch + 'px';
    const len = Math.max(28, Math.round(ch * ch / sh));
    barThumb.style.height = len + 'px';
    barThumb.style.transform = 'translateY(' + Math.round((ch - len) * scroller.scrollTop / (sh - ch)) + 'px)';
  }
  const barSoon = () => { if (!barQueued) barQueued = requestAnimationFrame(() => { barQueued = 0; barSync(); }); };
  const barSeen = () => { colsBar.classList.add('xmc-on'); clearTimeout(barHide); barHide = setTimeout(() => { if (!barDrag) colsBar.classList.remove('xmc-on'); }, 900); };
  barThumb.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    barDrag = true; barSeen();
    barThumb.setPointerCapture(e.pointerId);
    const y0 = e.clientY, top0 = scroller.scrollTop, k = (scroller.scrollHeight - scroller.clientHeight) / Math.max(1, colsBar.clientHeight - barThumb.offsetHeight);
    const move = (m) => { scroller.scrollTop = top0 + (m.clientY - y0) * k; };
    const up = () => { barDrag = false; barSeen(); barThumb.removeEventListener('pointermove', move); barThumb.removeEventListener('pointerup', up); barThumb.removeEventListener('pointercancel', up); };
    barThumb.addEventListener('pointermove', move); barThumb.addEventListener('pointerup', up); barThumb.addEventListener('pointercancel', up);
  });
  colsBar.addEventListener('pointerdown', (e) => { if (e.target !== colsBar) return; e.stopPropagation(); scroller.scrollBy({ top: (e.clientY < barThumb.getBoundingClientRect().top ? -1 : 1) * scroller.clientHeight * 0.9 }); }); // (on the track: a page up or down)
  colsBar.addEventListener('wheel', (e) => { e.preventDefault(); scroller.scrollBy({ top: e.deltaMode === 2 ? e.deltaY * scroller.clientHeight : wheelPx(e, e.deltaY) }); }, { passive: false }); // (the wheel over it scrolls the columns, not X's page behind)
  if (typeof ResizeObserver !== 'undefined') { const ro = new ResizeObserver(barSoon); ro.observe(scroller); ro.observe(colsEl); }
  const hintEl = h('div', { className: 'xmc-hint', hidden: true },
    h('ul', {},
      ...['Click a post to open it, or press Enter to open the first one.', 'Esc closes posts and the arrow keys move between posts.', 'Point at a picture to like, repost or save it.',
        'Move between opened pictures with your mouse scroll wheel.', 'Settings are under the gear in the upper right.'].map((t) => h('li', { textContent: t })),
      h('li', {}, 'Support us ', h('a', { href: (typeof XMCMeta !== 'undefined' && XMCMeta.donate) || 'https://ko-fi.com/falsehamartia', target: '_blank', rel: 'noopener noreferrer', textContent: 'here' }), '.')),
    h('button', { type: 'button', textContent: 'Got it', onclick: () => dismissHint() }));
  const root = h('div', { id: 'xmc-root', hidden: true }, bar, hintEl, scroller, colsBar);
  const toastEl = h('div', { id: 'xmc-toast', hidden: true });
  document.body.append(root, toastEl);

  // A tab left open while the extension is updated or reloaded keeps the old copy's script running beside the new one, and both
  // draw columns on top of each other (window.__xmcLoaded can't see across that). The newest copy claims the page through the DOM;
  // an older one notices on its next tick and stands down.
  const instance = Math.random().toString(36).slice(2) + Date.now().toString(36);
  document.documentElement.dataset.xmcInstance = instance;
  let retired = false;
  let tickTimer = 0;
  function retire() {
    retired = true;
    clearInterval(tickTimer);
    try { XMCSite.stopNativeTheme(); } catch { /* none to stop */ }
    try { if (navWatch.obs) navWatch.obs.disconnect(); } catch { /* not made yet */ }
    try { if (barWatch.obs) barWatch.obs.disconnect(); } catch { /* not made yet */ }
    root.remove(); toastEl.remove();
    if (pill.isConnected) pill.remove();
  }

  // A wheel event's distance in pixels: Firefox sends a notch of a mouse wheel as lines (deltaMode 1, a deltaY of 3), Chrome as pixels (100), and a page may be a screen at a time.
  const wheelPx = (e, d) => (e.deltaMode === 1 ? d * 40 : e.deltaMode === 2 ? d * innerHeight : d);
  // Scrolling with the pointer over X's own sidebars: scroll the columns, as X does (the page scrolls wherever the pointer is).
  // Left alone if the sidebar itself has more to show in that direction. The listener sits on the sidebars, not on the document: a wheel listener that
  // may cancel, anywhere above the columns, makes Firefox wait for this script before it scrolls them, on every notch of the wheel. A sidebar gets it
  // the first time the pointer is over it, and the sidebars are looked at again every few ticks (X builds them again).
  const SIDEBARS = '[data-testid="sidebarColumn"], header[role="banner"], [data-xmc-bar="nav"]';
  const sidebarWheel = (e) => {
    const bar = e.currentTarget;
    if (retired || root.hidden || e.ctrlKey || e.defaultPrevented || bar.id === 'xmc-sidefreeze' || bar.id === 'xmc-navfreeze') return;
    const down = e.deltaY > 0;
    const room = bar.scrollHeight > bar.clientHeight + 2 && (down ? bar.scrollTop + bar.clientHeight < bar.scrollHeight - 1 : bar.scrollTop > 0);
    if (room && getComputedStyle(bar).overflowY !== 'visible') return;
    e.preventDefault();
    scroller.scrollBy({ top: e.deltaMode === 2 ? e.deltaY * scroller.clientHeight : wheelPx(e, e.deltaY) });
  };
  const wheelWired = new WeakSet();
  const wireSidebar = (bar) => { if (bar && !wheelWired.has(bar)) { wheelWired.add(bar); bar.addEventListener('wheel', sidebarWheel, { passive: false, capture: true }); } };
  document.addEventListener('pointerover', (e) => { if (e.target.closest) wireSidebar(e.target.closest(SIDEBARS)); }, { passive: true, capture: true });
  const wireSidebars = () => { for (const bar of (document.getElementById('react-root') || document).querySelectorAll(SIDEBARS)) wireSidebar(bar); }; // (X's own page: not the columns' thousands of nodes)

  // Vimium and friends scroll "the element you last clicked in", so make that our columns
  const focusScroller = () => { if (!root.hidden && !postView && !/^(input|textarea|select)$/i.test((document.activeElement || {}).tagName || '')) scroller.focus({ preventScroll: true }); };
  root.addEventListener('pointerdown', (e) => { if (!e.target.closest('input, textarea, select')) setTimeout(focusScroller, 0); });
  let drawSoon = 0;
  let lastScrollAt = 0;
  scroller.addEventListener('scroll', () => {
    if (root.hidden) return;
    lastScrollAt = Date.now();
    view.memoTop = scroller.scrollTop;
    barSoon(); barSeen();
    hoverSoon();
    if (recycled && !refillSoon) refillSoon = requestAnimationFrame(() => { refillSoon = 0; guard('restore', () => recycleCards(true)); });
    if (!drawSoon) drawSoon = setTimeout(() => { drawSoon = 0; if (!root.hidden) guard('render', renderFeed); }, 40); // fill blank space as it appears, not on the next tick
  }, { passive: true });

  // A permanent pill in X's left sidebar, shaped like its Post/Tweet button: columns on/off for this page, and the way back
  // if they ever fall back to X's normal feed. (It used to float bottom-right, where it covered X's chat button.)
  const pill = h('button', { id: 'xmc-pill', type: 'button', hidden: true, onclick: () => togglePage() });
  function togglePage() {
    const route = routeKey(), tk = trialKey();
    if (canTry() && state.trial !== tk) { state.trial = tk; state.failed = ''; state.failedBy = ''; state.routeSince = Date.now(); tick(); return; }
    if (tk === '/search' && state.failed !== route) { state.trial = ''; tick(); return; } // (off on a search: off for every search, until the pill is pressed again)
    if (state.failed === route) { state.failed = ''; state.failedBy = ''; state.routeSince = Date.now(); } else { state.failed = route; state.failedBy = 'user'; }
    tick();
  }
  // Looks like part of the sidebar: X's own font, size and height (copied from the Post button), and the icon-only
  // round shape X switches to when the sidebar is narrow.
  const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  const pillHost = () => document.querySelector('[data-testid="SideNav_NewTweet_Button"]') || document.querySelector(':is(header[role="banner"], [data-xmc-bar="nav"]) nav');
  // X folds its menu to icons when the window narrows: the moment its Post button changes size, ours follows (not on the next tick, which
  // can be seconds away while X is busy; meanwhile ours stayed wide and was cut off by the folded menu)
  let pillSeen = null;
  const pillRo = typeof ResizeObserver === 'function' ? new ResizeObserver(() => guard('pill size', placePill)) : null;
  function placePill() {
    const host = pillHost();
    if (!host) return;
    if (!pill.isConnected || pill.previousElementSibling !== host) host.after(pill);
    if (pillRo && pillSeen !== host) { if (pillSeen) pillRo.unobserve(pillSeen); pillRo.observe(host); pillSeen = host; }
    const box = host.getBoundingClientRect();
    const width = box.width || (host.closest('nav') || host).getBoundingClientRect().width; // the Post button may be hidden by a setting
    const compact = width > 0 && width < 140;
    pill.classList.toggle('compact', compact);
    const label = [...host.querySelectorAll('span')].reverse().find((n) => !n.children.length && n.textContent.trim());
    const cs = getComputedStyle(label || host);
    const family = (cs.fontFamily && cs.fontFamily !== 'serif' ? cs.fontFamily + ', ' : '') + SANS;
    if (pill.style.fontFamily !== family) pill.style.fontFamily = family;
    const size = cs.fontSize;
    if (size && pill.style.fontSize !== size) pill.style.fontSize = size;
    if (cs.color && document.documentElement.style.getPropertyValue('--xmc-postfg') !== cs.color) document.documentElement.style.setProperty('--xmc-postfg', cs.color); // (the round Post button's plus takes it)
    const height = box.height > 30 && box.height < 80 ? Math.round(box.height) + 'px' : ''; // (X's Post button read mid-redraw can be hundreds of px tall: copied, ours became a huge circle)
    if (pill.style.minHeight !== height) pill.style.minHeight = height;
    const wide = !compact && box.width > 140 ? Math.round(box.width) + 'px' : ''; // as wide as the Post button
    if (pill.style.width !== wide) pill.style.width = wide;
    // round: straight under the round Post button (centred in its box, it could sit past the folded menu's edge, out of sight)
    let shift = '';
    if (compact && box.width && !document.documentElement.classList.contains('xmc-rail')) {
      const r = pill.getBoundingClientRect(), base = r.left - (parseFloat(getComputedStyle(pill).marginLeft) || 0); // (where it would sit with no margin)
      shift = Math.round(box.left + box.width / 2 - r.width / 2 - base) + 'px';
    }
    if (pill.style.marginLeft !== shift) pill.style.marginLeft = shift;
  }
  function updatePill(show, on) {
    pill.hidden = !show || (on && !settings.offButton); // (Turn Columns Off is a setting, off unless chosen: the extension has its own switch, and the button drew the eye. Turn Columns On always shows: it is the way back)
    pill.classList.toggle('off', !on);
    const text = on ? 'Turn Columns Off' : 'Turn Columns On';
    if (pill.dataset.text !== text) { // only touch the DOM when it changes
      pill.dataset.text = text;
      pill.replaceChildren(icon('columns'), h('span', { className: 'xmc-pill-label', textContent: text }));
    }
    const title = on ? 'Columns are on for this page. Click to see X\u2019s normal feed instead.'
      : state.failedBy === 'error' && state.failed === routeKey() ? 'Columns couldn\u2019t load here, so X\u2019s own page is showing' + (state.failWhy ? ' (' + state.failWhy + ')' : '') + '. Click to try again.' : 'Click to show this page in columns';
    if (pill.title !== title) { pill.title = title; pill.setAttribute('aria-label', text); }
  }

  let toastTimer = 0;
  function toast(msg, undo, label, ms, more) { // more: [label, fn], a second button after the first
    toastEl.textContent = msg; toastEl.hidden = false;
    if (undo) toastEl.append(h('button', { type: 'button', className: 'xmc-undo', textContent: label || 'Undo', onclick: () => { toastEl.hidden = true; clearTimeout(toastTimer); undo(); } }));
    if (more) toastEl.append(h('button', { type: 'button', className: 'xmc-toast2', textContent: more[0], onclick: () => { toastEl.hidden = true; clearTimeout(toastTimer); more[1](); } }));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms || (undo ? 5000 : 2800));
  }
  // The gear opens the settings in a panel over the page: the settings page itself, in a frame (it is the same page the toolbar button
  // opens, so there is one thing to keep right). If the frame has not said it is up within three seconds (a page that will not frame it),
  // the page opens in a tab as it used to.
  let settingsPanel = null;
  function openOptionsTab() {
    if (ext && ext.runtime && ext.runtime.sendMessage) ext.runtime.sendMessage({ type: 'xmc-open-options' }).catch(() => {});
    else window.open(new URL('/ext/options.html', location.origin).href, '_blank', 'noopener');
  }
  function closeSettings() {
    if (!settingsPanel) return;
    clearTimeout(settingsPanel.timer);
    settingsPanel.wrap.remove();
    settingsPanel = null;
    if (!root.hidden && !postView) setTimeout(() => { if (!settingsPanel) focusScroller(); }, 0);
  }
  function openOptions(section) {
    const was = settingsPanel;
    closeSettings();
    if (was && !section) return; // (the gear again puts it away)
    const base = ext && ext.runtime && ext.runtime.getURL ? ext.runtime.getURL('popup.html') : new URL('/ext/popup.html', location.origin).href;
    const rgb = /(\d+)[, ]+(\d+)[, ]+(\d+)/.exec(root.style.getPropertyValue('--xmc-solid') || '');
    const dark = !rgb || (0.299 * rgb[1] + 0.587 * rgb[2] + 0.114 * rgb[3]) < 140; // (the panel is in X's colours, not the system's)
    const frame = h('iframe', { className: 'xmc-sframe', title: 'Settings', src: base + '?framed=1&theme=' + (dark ? 'dark' : 'light') + (section ? '#sec-' + section : '') });
    const panel = h('div', { id: 'xmc-settings', role: 'dialog', 'aria-label': 'Settings' }, frame);
    const wrap = h('div', { className: 'xmc-swrap' }, h('div', { className: 'xmc-sback', onpointerdown: closeSettings }), panel);
    document.body.append(wrap);
    settingsPanel = { wrap, frame, ready: false, timer: setTimeout(() => {
      if (!settingsPanel || settingsPanel.ready) return;
      trace('settings panel', 'did not come up in 3 s: the settings page was opened in a tab instead');
      closeSettings(); openOptionsTab();
    }, 3000) };
  }
  window.addEventListener('message', (e) => {
    if (!settingsPanel || e.source !== settingsPanel.frame.contentWindow || !e.data || typeof e.data !== 'object') return;
    if (e.data.xmc === 'settings-ready') { settingsPanel.ready = true; settingsPanel.frame.focus(); }
    else if (e.data.xmc === 'settings-close') closeSettings();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && settingsPanel) { e.preventDefault(); e.stopImmediatePropagation(); closeSettings(); } }, true);

  const NSFW = { blur: ['eyeoff', 'NSFW blurred'], show: ['eye', 'NSFW shown'], hide: ['ban', 'NSFW hidden'] };
  function cycleNsfw() {
    const order = ['blur', 'show', 'hide'];
    settings.nsfw = order[(order.indexOf(settings.nsfw) + 1) % order.length];
    save();
    settingsChanged();
    toast({ blur: 'Sensitive media is blurred', show: 'Sensitive media is shown', hide: 'Sensitive posts are hidden' }[settings.nsfw]);
  }

  // settings that change what's drawn
  function settingsChanged() {
    if (!settings.keepLog && (logCache.length || logPending.length)) clearLog(); // (turned off: what was kept goes)
    window.postMessage({ source: 'xmc-flags', skipAge: !!settings.skipAgeCheck }, location.origin); // the page hook turns X's age-verification flag off or on
    try { window.localStorage.setItem('xmcSkipAge', settings.skipAgeCheck ? '1' : '0'); } catch { /* storage blocked */ } // so the hook knows it at the next page load, before X draws anything
    XMCSite.apply(settings);
    rewatchVideos(colsEl);
    root.classList.toggle('xmc-flat', settings.cardStyle === 'flat');
    root.style.setProperty('--xmc-ts', String(textScale()));
    fitSync();
    if (!vimOn() && (state.kcard || vk.toks.length)) { mark(null); vimClear(); }
    root.classList.toggle('xmc-blur', !!settings.blurBehind && !blurGuard.off);
    applyBar();
    if (columns.length && (colCount() !== columns.length || layoutSig() !== view.layoutSig)) relayout(); // column or post-size settings changed
    refreshDownloadMarks();
    guard('extra nav', syncExtraNav);
  }
  function applyBar() {
    const feed = activeFeed();
    const split = mediaSplit();
    const views = split ? ['all'] : XMCLogic.availableViews(where(), settings, feed ? feed.items : [], settings.filter, { mediaTab: XMCLogic.isMediaTab(location.pathname) });
    if (!split && !XMCLogic.isMediaTab(location.pathname) && !views.includes(settings.filter)) { settings.filter = 'all'; save(); } // (a Media tab has its own Photos / Videos and only 'all' here: it left your Show choice alone, and passing one wiped it everywhere: Home's Show: Media came back as Everything)
    for (const key of Object.keys(viewEls)) {
      const el = viewEls[key];
      el.hidden = split || !views.includes(key);
      const label = VIEW_LABELS[key]();
      if (el.textContent !== label) el.textContent = label;
      el.classList.toggle('on', settings.filter === key);
    }
    const kind = subFor(state.sel);
    for (const key of Object.keys(kindEls)) { kindEls[key].hidden = !split; kindEls[key].classList.toggle('on', kind === key); }
    showBtn.hidden = (!split && views.length <= 1) || where() === 'people'; // nothing to choose between yet (and a list of people has no kinds of post)
    const cur = split ? (kind === 'photos' ? 'Photos' : 'Videos') : VIEW_LABELS[settings.filter]();
    if (showLabel.textContent !== 'Show: ' + cur) showLabel.textContent = 'Show: ' + cur;
    const [ic, label] = NSFW[settings.nsfw] || NSFW.blur;
    nsfwBtn.title = label + ' — click to change';
    nsfwBtn.classList.toggle('shown', settings.nsfw === 'show');
    nsfwBtn.classList.toggle('hidden-mode', settings.nsfw === 'hide');
    if (nsfwBtn.dataset.ic !== ic) { nsfwBtn.dataset.ic = ic; nsfwBtn.firstChild.replaceChildren(icon(ic)); }
  }
  function setFilter(key) { settings.filter = key; save(); applyBar(); guard('render', renderFeed); } // draw now, not on the next tick
  // Columns and post size: what you pick in the top bar is kept for this kind of page when "per page" is on, else for every page
  const pageLayout = () => { const l = XMCLogic.pageLayout(settings, where()); return DENSITY_SHELVED ? Object.assign({}, l, { density: 'normal' }) : l; };
  function setLayout(part) {
    if (settings.perPageLayout) {
      const w = where();
      settings.pageLayouts = Object.assign({}, settings.pageLayouts, { [w]: Object.assign({}, settings.pageLayouts[w], part) });
    } else Object.assign(settings, part);
    save(); relayout();
    guard('render', renderFeed);
  }
  const setCols = (n) => setLayout({ cols: Math.max(0, Math.min(8, n)) });
  // Tab stays inside whatever is open over the page (the viewer, else the panel), so it never walks into the covered feed
  function trapTab(e, box) {
    const items = [...box.querySelectorAll('button, a[href], textarea, input, select, [tabindex="0"]')].filter((x) => !x.disabled && x.tabIndex >= 0 && !x.closest('[hidden]') && x.getClientRects().length); // (a tabindex of -1 is not reached by Tab, so it cannot be where the walk starts or ends)
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1], now = document.activeElement;
    if (!box.contains(now)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && now === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && now === last) { e.preventDefault(); first.focus(); }
  }
  // ---------- keys in a post's panel and in the picture viewer ----------
  // For going through posts with the keyboard alone. Plain letters that Vimium leaves alone: A like, S save (bookmark), W repost, E download,
  // Q copy the link, C comment. Left and right walk the pictures and then the posts; with Shift, the posts only. Only while a panel or the
  // viewer is open and nothing is being typed into; X's own page does not see these keys (it has shortcuts of its own, S among them).
  const keyMap = () => XMCSettings.panelKeyMap(settings.keyMap); // action -> key (the defaults, or what the person chose in Settings, Keyboard)
  const keyHint = (act, bare) => {
    if (!settings.panelKeys) return '';
    const k = settings.keyScheme === 'vim' ? XMCKeys.bindings(settings.vimKeys)[act] : keyMap()[act];
    const text = !k ? '' : Array.isArray(k) ? XMCKeys.label(k) : k.toUpperCase();
    return text ? (bare ? text : ' (' + text + ')') : '';
  };
  const typingIn = (el) => !!el && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName || '') || !!(el.closest && el.closest('.xmc-emoji'))); // (the emoji picker's keys are its own)
  function keyedButton(t, kind) { // the real button for this post, in the panel if it is open for it, else on its card
    for (const scope of [postView && postView.t === t ? (postView.rail || postView.side.querySelector(':scope > .xmc-actions')) : null, t.el]) {
      const b = scope && scope.querySelector('[data-act="' + kind + '"]');
      if (b) return b;
    }
    return null;
  }
  // The video the mute key is for: the one in the browser's full screen, else the one showing in the open panel
  function activeVideo() {
    const fe = document.fullscreenElement;
    if (fe) return fe.tagName === 'VIDEO' ? fe : (fe.querySelector && fe.querySelector('video')) || null;
    if (lightbox || !postView) return null;
    return postView.panel.querySelector('.xmc-vm:not([hidden]) video[data-video], .xmc-vm:not([hidden]) video');
  }
  function toggleMute(v) {
    v.muted = !v.muted;
    if (!v.muted && v.volume === 0) v.volume = 1;
    settings.videoMuted = v.muted; settings.volume = v.volume; save(); // (kept for the next video, as a change on the player's own controls is)
    toast(v.muted ? 'Muted' : 'Sound on', null, null, 900);
  }
  function panelKey(e) {
    if (!settings.panelKeys || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.isComposing || typingIn(e.target)) return false;
    const pressed = e.key.toLowerCase(), kind = (Object.entries(keyMap()).find(([, k]) => k === pressed) || [])[0];
    if (kind === 'mute') { // as on YouTube: the video in the panel, or in the browser's full screen, is muted or not (the key is left alone when there is none)
      const v = activeVideo();
      if (!v) return false;
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) toggleMute(v);
      return true;
    }
    let t = lightbox ? lightbox.t : postView ? postView.t : null;
    // (on the columns: the post you point at, as a press on its own button would; with no post under the pointer the key does nothing)
    if (!t && kind && kind !== 'open' && vimWhere() === 'columns') { const p = hoverCard(); if (p) { t = p; flashCard(p); } }
    if (!t && kind === 'download') { // a video in the browser's own full screen shows nothing of ours, but the key can still save it
      const fe = document.fullscreenElement, card = fe && fe.tagName === 'VIDEO' && fe.closest('.xmc-card');
      t = card ? tweetOf.get(card) || null : null;
    }
    if (!kind || kind === 'open' || !t) return false; // ('open' is the feed's key: in a panel Enter opens the picture)
    e.preventDefault(); e.stopPropagation();
    if (e.repeat) return true; // (held down: once)
    postKeyAction(kind, t);
    return true;
  }
  // like, bookmark, repost, reply, share, download for a post: from the panel or viewer, and (Vim keys) from the marked card
  // a short ring on the post a key acted on, so you see which one it was (the Simple keys have no ring of their own)
  function flashCard(t) {
    const el = t && t.el; if (!el) return;
    clearTimeout(el._xmcFlash); el.classList.remove('xmc-kfade'); el.classList.add('xmc-kflash');
    el._xmcFlash = setTimeout(() => { el.classList.replace('xmc-kflash', 'xmc-kfade'); el._xmcFlash = setTimeout(() => el.classList.remove('xmc-kfade'), 250); }, 450); // (shown at once, held, then a short fade)
  }
  function postKeyAction(kind, t) {
    if (t.person) return; // (like, repost and the rest are for posts)
    const comment = !!(postView && postView.parent && postView.t === t); // a comment in the panel: its own buttons, X's page has none for it
    if (kind === 'parent') { openRelated(t); return; }
    if (kind === 'reply') {
      if (!postView && !lightbox) { act(t, 'reply', keyedButton(t, 'reply') || document.createElement('button')); return; } // (on a card: as its own button does)
      // comment: the panel's box (from the viewer: the viewer goes, and the panel opens if it was not)
      if (lightbox) { const open = postView && postView.t === t; closeLightbox(); if (!open) { openPostView(t, false, true); return; } }
      const pv = postView, take = (tries) => { // (the box is drawn with the comments: if they are still on their way it is taken the moment it is there)
        if (postView !== pv) return;
        const box = pv.side.querySelector('.xmc-cbox');
        if (box) { box.scrollIntoView({ block: 'nearest' }); box.focus({ preventScroll: true }); } else if (tries > 0) setTimeout(() => take(tries - 1), 150); else toast('The comments did not come, so there is no box yet');
      };
      take(60);
      return;
    }
    const advance = () => { if (settings.keysAdvance && postView && !lightbox) setTimeout(() => stepPostView(1), 350); };
    if (kind === 'repost') { if (!comment) { repost(t, false); advance(); } return; } // (straight away, no menu: Undo is in the toast)
    if (kind === 'download') { if (lightbox) downloadMedia(t, lightbox.photos[lightbox.i]); else if (hasMedia(t)) downloadMedia(t); return; }
    if (kind === 'share') { copyLink(t); return; }
    const b = keyedButton(t, kind);
    if (b && !comment) act(t, kind, b); // like, bookmark: the same path as pressing the button
    else if (b) b.click(); // (a comment's buttons are wired to its own handlers)
    else act(t, kind, document.createElement('button')); // (the card's contents were given back: the press still goes to X)
    advance();
  }
  // The post this one quotes, or answers (a quote first): opened in the panel as a press on it is, and Esc comes back to this one
  const cameFrom = () => { // (where Esc goes back to; with the More to explore page's scroll place and tiles, so going back lands where you were, as on Pinterest)
    if (!postView) return null;
    const ex = postView.el && postView.el.querySelector(':scope > .xmc-explore');
    return { t: postView.t, back: postView.back || null, y: ex ? postView.el.scrollTop : 0, shown: ex && ex._shown ? ex._shown() : 0, ids: ex && ex._ids ? ex._ids() : null };
  };
  function openRelated(t) {
    if (lightbox) closeLightbox();
    const host = postView && postView.t === t ? postView.side : t.el;
    const near = host && (host.querySelector('.xmc-quote[data-href]') || host.querySelector('.xmc-pctx[data-href]'));
    if (!near) { toast('Not a quote or a reply', null, null, 1400); return; }
    openHref(near.dataset.href, cameFrom());
  }
  // What the keys are, as a small card over the panel (the keyboard button at its corner opens it): the current keys, not the defaults
  function keyLegend(host) {
    if (vimOn()) { const mine = host.querySelector(':scope > .xmc-keylegend'); if (mine && !mine.classList.contains('xmc-vimlegend')) mine.remove(); vimLegend(host); return; }
    const old = host.querySelector('.xmc-keylegend');
    if (old) { old.remove(); return; }
    const km = keyMap(), row = (k, what) => h('div', { className: 'kl-row' }, h('kbd', { textContent: k }), h('span', { textContent: what }));
    const card = h('div', { className: 'xmc-keylegend', role: 'dialog', 'aria-label': 'Keyboard shortcuts' },
      ...(postView && postView.reels ? [row('\u2191 \u2193', 'Previous, next post')] : []), row('\u2190 \u2192', 'Pictures, then posts'), row('Shift \u2190 \u2192', 'Posts only'), ...(postView && postView.reels ? [row('Wheel', 'Pictures, then posts')] : []), row('Shift + wheel', 'Previous, next post'), row('Esc', 'Close'),
      ...(settings.panelKeys ? [row('Enter', 'Picture full size')].concat(XMCSettings.PANEL_KEY_ACTIONS.filter(([a]) => km[a] && a !== 'open').map(([a, label]) => row(XMCSettings.keyLabel(km[a]), label))).concat(km.open ? [row(XMCSettings.keyLabel(km.open), 'From the feed: open the first post')] : []) : [h('div', { className: 'kl-off', textContent: 'The letter keys are off.' })]),
      h('div', { className: 'kl-foot' }, h('button', { type: 'button', textContent: 'Change keys', onclick: (e) => { e.stopPropagation(); card.remove(); openOptions('keys'); } })));
    card.addEventListener('click', (e) => e.stopPropagation());
    host.append(card);
    const away = (e) => { if (e.isTrusted && !card.contains(e.target)) { card.remove(); document.removeEventListener('pointerdown', away, true); } };
    document.addEventListener('pointerdown', away, true); // (at once: the press that opened it is over by its click; a timer let a quick press elsewhere go unseen)
  }
  // Pointed out once, the first time a panel opens (what the keys are, and where to change them)
  function pointOutKeys() {
    if (settings.keysHintSeen || !settings.panelKeys || !settings.hintSeen) return;
    settings.keysHintSeen = true; save();
    if (vimOn()) { toast('Vim keys are on: ' + XMCKeys.label(XMCKeys.bindings(settings.vimKeys).help || ['?']) + ' lists them', () => openOptions('keys'), 'Change', 10000); return; }
    const km = keyMap();
    toast('Keys here: \u2190 \u2192 pictures and posts, ' + XMCSettings.PANEL_KEY_ACTIONS.filter(([a]) => km[a] && a !== 'open').map(([a, label]) => XMCSettings.keyLabel(km[a]) + ' ' + label.toLowerCase()).join(', '), () => openOptions('keys'), 'Change', 10000);
  }
  // From the feed, no panel yet: the key (Enter) opens the first post in view, and ← → carry on from there
  function feedKey(e) {
    if (postView || lightbox || menuEl || !settings.panelKeys || root.hidden || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.isComposing) return false;
    if (e.key.toLowerCase() !== keyMap().open || typingIn(e.target)) return false;
    const t = e.target;
    if (t && t.closest && t.closest('a, button, input, textarea, select, video, [role="button"]')) return false;
    const first = firstCardInView();
    if (!first) return false;
    e.preventDefault(); e.stopPropagation();
    if (!e.repeat) openPostView(first, false);
    return true;
  }
  // Put a post at `gap` px from the top of the columns and keep it there for a moment: the posts above it are drawn at their real sizes over the next frames
  // (a guess until then), which pushed it down by as much as 150 px. Any scroll, key or press of yours ends it at once.
  function holdPlace(el, gap) {
    let n = 0, done = false;
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => put()) : null; // (a column that changes size is put right after layout, before it is painted: no frame in the wrong place)
    const stop = () => { done = true; if (ro) ro.disconnect(); for (const [ev, fn] of offs) scroller.removeEventListener(ev, fn, true); };
    const offs = ['wheel', 'keydown', 'pointerdown', 'touchstart'].map((ev) => [ev, stop]);
    for (const [ev, fn] of offs) scroller.addEventListener(ev, fn, { capture: true, passive: true });
    const put = () => {
      if (done) return;
      if (!el.isConnected) { stop(); return; }
      const d = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - gap;
      if (Math.abs(d) > 1) scroller.scrollTop += d;
    };
    if (ro) for (const c of columns) ro.observe(c);
    const tick = () => { if (done) return; put(); if (++n < 30) requestAnimationFrame(tick); else stop(); };
    tick();
  }
  function firstCardInView() {
    const box = scroller.getBoundingClientRect();
    const seen = view.cards.find((c) => { const el = c.el; if (!el || !el.isConnected || el.hidden) return false; const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > box.top + 40 && r.top < box.bottom - 40; });
    return seen || view.cards.find((c) => c.el && c.el.isConnected) || null;
  }
  // ---- Reels: one post at a time over the whole page, scrolled up and down ----
  // On Home and Lists, with the setting on, the first post opens in the panel at once and the panel fills the page (the columns are behind it, unseen);
  // Esc, the cross or Back leaves it (until the page is left, or the Reels button in the top bar is pressed).
  const feedRoute = () => (state.cur && state.cur.route) || routeKey(); // (by where the feed is, not by the address: that is a post's while X's page is away on a visit)
  const feedKind = () => XMCLogic.routeKind(feedRoute().split('?')[0]);
  // Reels is wanted on Home and Lists with the setting on (until it is left there), and anywhere a post was asked for in it (a profile's Reels button, a post's menu)
  const reelsWanted = () => settings.openIn === 'view' && ((!!settings.reels && state.reelsOff !== feedRoute() && ['home', 'list'].includes(feedKind())) || (!!state.reelsAsk && state.reelsAsk === feedRoute()));
  function reelsTick() {
    if (state.reelsOff && state.reelsOff !== feedRoute()) state.reelsOff = ''; // (another page since: it starts afresh when you come back)
    if (state.reelsAsk && state.reelsAsk !== feedRoute()) state.reelsAsk = '';
    if (!settings.reels && !state.reelsAsk && root.classList.contains('xmc-reels') && !postView) root.classList.remove('xmc-reels');
    profSearchSync();
    reelsBtn.hidden = !(settings.openIn === 'view' && ((settings.reels && state.reelsOff && ['home', 'list'].includes(feedKind())) || (settings.reelsProfiles && ['profile', 'bookmarks', 'search'].includes(feedKind()) && !postView && !!view.cards.length)));
    if (!reelsWanted() || postView || lightbox || menuEl || !state.shown || root.hidden || document.hidden || state.peek || state.posting || state.reelsSwitching || isModalRoute() || !view.cards.length) return;
    const first = firstCardInView();
    if (first) openPostView(first, true);
  }
  function enterReels(at) { // the Reels button (the first post in view) or a post's menu (that post); on Home and Lists with the setting on it is the way back in
    state.reelsOff = '';
    if (settings.reels && ['home', 'list'].includes(feedKind()) && !at) { reelsTick(); return; }
    if (settings.openIn !== 'view' || postView) return;
    state.reelsAsk = feedRoute();
    const t = at || firstCardInView();
    if (t) openPostView(t, false);
  }
  // A profile's Reels: who it is and how far through (a chip at the top left of the post), and what is in it (pictures and video, or all its posts)
  function reelsWho(t) {
    const i = view.cards.indexOf(t), n = view.cards.length, f = viewFeed(), more = !!f && !f.exhausted && !view.caughtUp;
    const chip = h('button', { className: 'xmc-vwho', type: 'button', title: 'Back to the profile (Esc)', onclick: (e) => { e.stopPropagation(); closePostView(); } },
      h('img', { src: t.author.avatar, alt: '' }), h('b', { textContent: t.author.name }), h('span', { textContent: (i + 1) + ' of ' + n + (more ? '+' : '') }));
    return chip;
  }
  async function reelsFilter(kind) { // pictures and video / all posts: the Show list, from Reels; the post you are on stays put if it is still in the list
    if (state.reelsSwitching || !postView || !postView.reels || (kind === 'media') === (settings.filter === 'media')) return;
    state.reelsSwitching = true;
    const keep = postView.t.id, sig = view.sig;
    const wait = h('div', { className: 'xmc-reelswait' }, h('span', { className: 'xmc-spin' }), (kind === 'media' ? 'Pictures and video' : 'All posts') + '\u2026');
    try {
      closePostView(false, true);
      root.append(wait);
      settings.filter = kind; save(); settingsChanged();
      await waitFor(() => view.sig !== sig && view.cards.length, 5000);
      const t = view.cards.find((c) => c.id === keep) || firstCardInView();
      if (t) openPostView(t, true);
    } finally { wait.remove(); state.reelsSwitching = false; }
  }
  // For you / Following over the post, on Home (the bar that has these tabs is not showing in Reels). Pressing the other one lets the post go, has X switch its tab
  // and, when that feed is in, reelsTick opens its first post. The page stays Reels-coloured meanwhile, with a line saying what is coming.
  function reelsFeedSwitch() {
    if (feedKind() === 'profile') {
      const on = settings.filter === 'media' ? 'media' : 'all';
      const tab = (k, label) => h('button', { className: 'xmc-vfeedtab' + (on === k ? ' on' : ''), type: 'button', 'aria-pressed': String(on === k), onclick: (e) => { e.stopPropagation(); reelsFilter(k); } }, label);
      return h('div', { className: 'xmc-vfeed', role: 'group', 'aria-label': 'What is in it' }, tab('media', 'Pictures and video'), tab('all', 'All posts'));
    }
    if (feedKind() !== 'home' || settings.hideForYou || !state.homeTabs || state.homeTabs.length < 2) return null;
    const tab = (i) => h('button', { className: 'xmc-vfeedtab' + (i === state.sel ? ' on' : ''), type: 'button', 'aria-pressed': String(i === state.sel), onclick: (e) => { e.stopPropagation(); reelsFeed(i); } }, state.homeTabs[i]);
    return h('div', { className: 'xmc-vfeed', role: 'group', 'aria-label': 'Feed' }, tab(0), tab(1));
  }
  async function reelsFeed(i) {
    if (state.reelsSwitching || i === state.sel || !postView || !postView.reels) return;
    state.reelsSwitching = true;
    state.userForYou = i === 0;
    const wait = h('div', { className: 'xmc-reelswait' }, h('span', { className: 'xmc-spin' }), (state.homeTabs[i] || 'Feed') + '\u2026');
    try {
      closePostView(false, true); // (the page stays as Reels: no flash of the columns)
      root.append(wait);
      const was = (viewFeed() || {}).key;
      await waitFor(() => realTabs().length >= 2 && !state.peek, 8000); // X's page comes back to Home
      if (realTabs()[i]) { switchTab(i); await waitFor(() => { const f = viewFeed(); return f && f.key !== was && view.cards.length; }, 12000); }
      else toast('X didn\u2019t show its tabs just now. Try again');
    } finally { wait.remove(); state.reelsSwitching = false; }
  }
  // left and right: through the post's pictures, and past the last (or before the first) to the next (or previous) post; Shift skips the pictures
  function walkPanel(dir, skipPictures) {
    const car = !skipPictures && postView && postView.panel.querySelector('.xmc-car');
    if (car && car._pos) { const [i, n] = car._pos(); if (dir > 0 ? i < n - 1 : i > 0) { car._go(dir); return; } }
    stepPostView(dir);
  }
  // ---- The Vim keys (Settings, Keyboard, Keys: Vim) ----
  // src/keys.js has the table and the matching; this is what each key does, where. The places: the columns, a post's panel, Reels and the picture viewer. Keys are
  // by letter (a different layout makes different keys, as in Vim). The arrows, Enter in a panel and Esc are the same as ever; X's own letter shortcuts are kept
  // from the hidden page while these are on, since two sets of keys on one page would fight.
  const vimOn = () => settings.keyScheme === 'vim' && settings.panelKeys;
  let vimBinds = null, vimBindsFor = null;
  const vimMatch = (toks) => {
    if (!vimBinds || vimBindsFor !== settings.vimKeys) { vimBindsFor = settings.vimKeys; vimBinds = XMCKeys.matcher(XMCKeys.bindings(settings.vimKeys)); }
    return vimBinds(toks);
  };
  const vk = { toks: [], timer: 0, hudTimer: 0, at: 0, tok: '', rep: false }; // (at: when a key last did something on the columns; tok and rep: the keys just matched, and whether the press is a held key's repeat)
  const keyHud = h('div', { id: 'xmc-keyhud', hidden: true, 'aria-hidden': 'true' });
  function vimHud(text, ms) { // bottom left: the key (or the first of two) just pressed
    if (!keyHud.isConnected) document.body.append(keyHud);
    keyHud.textContent = text; keyHud.hidden = false;
    clearTimeout(vk.hudTimer);
    if (ms) vk.hudTimer = setTimeout(() => { if (!vk.toks.length) keyHud.hidden = true; }, ms);
  }
  function vimClear() { vk.toks = []; clearTimeout(vk.timer); clearTimeout(vk.hudTimer); keyHud.hidden = true; }
  const vimWhere = () => (lightbox ? 'viewer' : postView ? (postView.reels ? 'reels' : 'panel') : document.documentElement.classList.contains('xmc-on') && !root.hidden ? 'columns' : '');
  // the card the ring is on (the keys for a post in the columns are for it), if it is still there
  const marked = () => { const t = state.kcard; return t && t.el && t.el.isConnected && view.cards.includes(t) ? t : null; };
  const cardSeen = (t) => { // some of it is in view
    const el = t && t.el; if (!el || !el.isConnected || el.hidden) return false;
    const box = scroller.getBoundingClientRect(), r = el.getBoundingClientRect();
    return r.height > 0 && r.bottom > box.top + 40 && r.top < box.bottom - 40;
  };
  const cardOn = (t) => { // properly on screen: 40% of it (of the window's height, for a very tall one) shows
    const el = t && t.el; if (!el || !el.isConnected || el.hidden) return false;
    const box = scroller.getBoundingClientRect(), r = el.getBoundingClientRect();
    return r.height > 0 && Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top) >= Math.min(r.height, box.height) * 0.4;
  };
  const markedSeen = () => { const t = marked(); return t && cardOn(t) ? t : null; }; // (scrolled mostly away, it is let go: the next key starts where you are looking)
  // Where the ring starts when there is none: the card under the pointer (it is always on screen), else the one nearest the middle of the screen
  // The ring also follows the pointer: it goes to the card the mouse moves onto (and, with the mouse still, to the card the page has scrolled under it), so a key
  // for a post is for the post pointed at, with no need to aim at its button. The keys win for a moment after one is pressed, and a few pixels of drift are not a move.
  const pointerAt = { x: 0, y: 0, in: false }, hoverAt = { x: -99, y: -99, timer: 0 };
  const HOVER_QUIET = 1200;
  const VIM_MOVES = new Set(['down', 'up', 'left', 'right', 'top', 'bottom', 'halfDown', 'halfUp', 'pageDown', 'pageUp', 'cardUp', 'cardLeft', 'cardDown', 'cardRight', 'tabPrev', 'tabNext', 'newPosts']);
  function hoverCard() { // the card under the pointer (always on screen)
    if (!pointerAt.in) return null;
    const el = document.elementFromPoint(pointerAt.x, pointerAt.y), card = el && el.closest && el.closest('.xmc-card, .xmc-ptile'), t = card && tweetOf.get(card);
    return t && view.cards.includes(t) ? t : null;
  }
  const hoverFree = () => vimOn() && !postView && !lightbox && !root.hidden && Date.now() - vk.at > HOVER_QUIET;
  scroller.addEventListener('pointermove', (e) => {
    pointerAt.x = e.clientX; pointerAt.y = e.clientY; pointerAt.in = true;
    if (e.pointerType === 'touch' || !vimOn()) return;
    const dx = e.clientX - hoverAt.x, dy = e.clientY - hoverAt.y;
    if (dx * dx + dy * dy < 36) return; // (the browser repeats a move when the page scrolls under the pointer: that is not one)
    hoverAt.x = e.clientX; hoverAt.y = e.clientY;
    if (!hoverFree()) {
      // (a real move during the pause after a key: once the pause is over, the ring goes to what the pointer is on, without waiting for another move)
      const left = HOVER_QUIET - (Date.now() - vk.at);
      if (vimOn() && left > 0 && left <= HOVER_QUIET) { clearTimeout(hoverAt.timer); hoverAt.timer = setTimeout(() => { if (!hoverFree() || !pointerAt.in) return; const t = hoverCard(); if (t && t !== state.kcard) mark(t, false); }, left + 20); }
      return;
    }
    const card = e.target.closest && e.target.closest('.xmc-card, .xmc-ptile'), t = card && tweetOf.get(card);
    if (t && t !== state.kcard && view.cards.includes(t)) mark(t, false);
  }, { passive: true });
  scroller.addEventListener('pointerleave', () => { pointerAt.in = false; }, { passive: true });
  function hoverSoon() { // the page has scrolled: once it stops, the ring goes to what is now under the pointer
    if (!pointerAt.in || !vimOn()) return;
    clearTimeout(hoverAt.timer);
    hoverAt.timer = setTimeout(() => { if (!hoverFree() || !pointerAt.in) return; const t = hoverCard(); if (t && t !== state.kcard) mark(t, false); }, 140);
  }
  function startCard() {
    { const t = hoverCard(); if (t) return t; }
    const box = scroller.getBoundingClientRect(), cx = box.left + box.width / 2, cy = box.top + box.height / 2;
    let best = null, bestD = Infinity;
    for (const t of view.cards) {
      const el = t.el; if (!el || !el.isConnected || el.hidden) continue;
      const r = el.getBoundingClientRect();
      if (!r.height || r.bottom < box.top || r.top > box.bottom) continue;
      const dx = cx < r.left ? r.left - cx : cx > r.right ? cx - r.right : 0, dy = cy < r.top ? r.top - cy : cy > r.bottom ? cy - r.bottom : 0, d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = t; }
    }
    return best || firstCardInView();
  }
  function mark(t, reveal) {
    for (const el of Array.from(scroller.getElementsByClassName('xmc-kcard'))) if (!t || el !== t.el) el.classList.remove('xmc-kcard');
    state.kcard = t || null;
    if (!t || !t.el) return;
    t.el.classList.add('xmc-kcard');
    if (!reveal) return;
    const box = scroller.getBoundingClientRect(), r = t.el.getBoundingClientRect();
    if (r.height && (r.top < box.top + 8 || r.bottom > box.bottom - 8)) scroller.scrollBy({ top: r.top < box.top + 8 || r.height > box.height - 24 ? r.top - box.top - 12 : r.bottom - box.bottom + 12, behavior: 'instant' });
  }
  function moveCard(dir) { // up, down: along the column; left, right: the next column over, at about the same height
    const cur = markedSeen();
    if (!cur) { const first = startCard(); if (first) mark(first, false); return; } // (the first press only shows where it is)
    const el = cur.el, col = el.parentElement, i = columns.indexOf(col);
    const cardsIn = (c) => [...c.children].filter((x) => tweetOf.has(x) && !x.hidden);
    let next = null;
    if (i < 0) { const first = firstCardInView(); if (first) mark(first, true); return; }
    if (dir === 'up' || dir === 'down') { state.goal = null; const sib = cardsIn(col); next = sib[sib.indexOf(el) + (dir === 'down' ? 1 : -1)]; }
    else {
      const to = columns[i + (dir === 'right' ? 1 : -1)];
      if (to) {
        // The height is kept through a run of sideways presses (as a text cursor keeps its column): taken from each card's own top, a then d went to the card
        // that covers the top of the one on the left, which is higher than where it began, and a few of them crept up the page. It is a place on the scrolled
        // page, so a scroll between two presses changes nothing; a press up or down, or a ring put elsewhere, starts it again.
        const box = scroller.getBoundingClientRect(), at = (c) => c.getBoundingClientRect().top - box.top + scroller.scrollTop;
        const y = state.goal && state.goal.t === cur ? state.goal.y : Math.max(at(el), scroller.scrollTop + 40);
        const sib = cardsIn(to), over = sib.find((c) => at(c) <= y && at(c) + c.getBoundingClientRect().height > y);
        next = over || sib.slice().sort((a, b) => Math.abs(at(a) - y) - Math.abs(at(b) - y))[0];
        if (next) state.goal = { y, t: tweetOf.get(next) };
      }
    }
    if (next) mark(tweetOf.get(next), true);
  }
  scroller.addEventListener('pointerdown', (e) => { // a press on a card or a tile puts the ring there (so the keys go on from where the mouse was)
    if (!vimOn()) return;
    const card = e.target.closest && e.target.closest('.xmc-card, .xmc-ptile'), t = card && tweetOf.get(card);
    if (t) mark(t, false);
  }, true);
  const panelScroller = (dy) => { // Reels: a very tall picture scrolls first, then the words
    const tall = postView.reels && postView.panel.querySelector('.xmc-vm.xmc-tall:not([hidden])');
    if (tall && tall.scrollHeight > tall.clientHeight + 2 && (dy > 0 ? tall.scrollTop + tall.clientHeight < tall.scrollHeight - 2 : tall.scrollTop > 0)) return tall;
    return postView.side;
  };
  const interactive = (el) => !!(el && el.closest && el.closest('a, button, input, textarea, select, video, summary, [role="button"], [role="menuitem"]') && !el.closest('.xmc-vclose, .xmc-lb-close'));
  const VIM_GO = {
    goHome: ['a[data-testid="AppTabBar_Home_Link"]', 'a[href="/home"]'], goExplore: ['a[data-testid="AppTabBar_Explore_Link"]', 'a[href="/explore"]'],
    goNotifications: ['a[data-testid="AppTabBar_Notifications_Link"]', 'a[href="/notifications"]'], goProfile: ['a[data-testid="AppTabBar_Profile_Link"]'],
    goBookmarks: ['a[href="/i/bookmarks"]', 'a[href="/i/history"]'], goLists: ['nav a[href$="/lists"]', 'a[href$="/lists"]'], goMessages: ['a[data-testid="AppTabBar_DirectMessage_Link"]', 'a[href="/messages"]'],
  };
  function vimGo(act) { // X's own menu link, pressed as a mouse would (a panel or the viewer goes first)
    const link = VIM_GO[act].map((sel) => document.querySelector(sel)).find(Boolean);
    if (!link) { toast('X’s menu has no link for that just now'); return; }
    const was = !!(postView || lightbox);
    if (lightbox) closeLightbox();
    if (postView) closePostView();
    if (was) setTimeout(() => link.click(), 250); else link.click(); // (the panel's history entry is taken away first)
  }
  function vimDo(act, where) { // true: the key was for the Vim keys, whether or not there was anything to do
    const cols = where === 'columns', viewer = where === 'viewer', reels = where === 'reels', panel = where === 'panel';
    const scrollBox = (dy) => (cols ? scroller : viewer || !postView ? null : panelScroller(dy));
    const by = (frac, sign, px) => { const el = scrollBox(sign); if (el) el.scrollBy({ top: sign * (px || Math.round(el.clientHeight * frac)), behavior: 'instant' }); };
    switch (act) {
      case 'down': case 'up': {
        const d = act === 'down' ? 1 : -1;
        if (viewer) stepLightbox(d); else by(0, d, 100); // (the comments' in a panel or Reels; the posts in Reels are w s, a d, h l and the arrows)
        return true;
      }
      case 'left': case 'right': {
        const d = act === 'right' ? 1 : -1;
        if (viewer) stepLightbox(d); else if (cols) moveCard(act); else walkPanel(d, false);
        return true;
      }
      case 'top': case 'bottom': {
        const end = act === 'bottom';
        if (viewer) stepLightbox(end ? 1e3 : -1e3);
        else { const el = scrollBox(end ? 1 : -1); if (el) el.scrollTo({ top: end ? el.scrollHeight : 0, behavior: 'instant' }); }
        return true;
      }
      case 'halfDown': case 'halfUp': by(0.5, act === 'halfDown' ? 1 : -1); return true;
      case 'pageDown': case 'pageUp': {
        if (act === 'pageDown' && cols && vk.tok === 'Space') { if (!vk.rep) { const t = markedSeen() || startCard(); if (t) openPostView(t, false); } return true; } // (Space on the columns opens the card, as o does: a page down there is j and Ctrl+D; a held key opens it once)
        if (act === 'pageDown' && !cols && !viewer) { const v = activeVideo(); if (v) { if (!vk.rep) { if (v.paused) v.play().catch(() => {}); else v.pause(); } return true; } } // (Space on a video in a panel: play or pause, as on YouTube; once for a held key)
        by(0.9, act === 'pageDown' ? 1 : -1);
        return true;
      }
      case 'cardUp': case 'cardDown': case 'cardLeft': case 'cardRight':
        if (cols) moveCard(act.slice(4).toLowerCase()); else if (!viewer) stepPostView(act === 'cardDown' || act === 'cardRight' ? 1 : -1); // (in a panel: the posts, without the pictures)
        return true;
      case 'open':
        if (cols) { const t = markedSeen() || startCard(); if (t) openPostView(t, false); }
        else if (postView && !lightbox) { const pic = postView.panel.querySelector('.xmc-vm:not([hidden]) img[data-lb], img[data-lb]'); if (pic && !pic.closest('.sensitive')) openLightbox(postView.t, Number(pic.dataset.lb)); }
        return true;
      case 'like': case 'bookmark': case 'repost': case 'reply': case 'share': case 'download': case 'parent': {
        let t = viewer ? lightbox.t : postView ? postView.t : markedSeen();
        if (!t && cols) { t = hoverCard(); if (t) mark(t, false); } // (the card under the pointer: the key is for it, with no ring first)
        if (!t) { const first = startCard(); if (first) mark(first, false); return true; } // (nothing pointed at, no ring yet: it comes up where you are looking, and the next press is for that one)
        postKeyAction(act, t);
        return true;
      }
      case 'reels':
        if (reels) { if (!postView.parent) closePostView(); }
        else if (panel) { if (settings.openIn === 'view' && !postView.parent) { state.reelsAsk = feedRoute(); openPostView(postView.t, true, false, { reels: true }); } }
        else if (cols) { const t = markedSeen() || startCard(); if (t) enterReels(t); }
        return true;
      case 'mute': case 'fullscreen': {
        const t = cols ? markedSeen() || hoverCard() : null;
        const v = activeVideo() || (t && t.el.querySelector('video'));
        if (!v) return true;
        if (act === 'mute') toggleMute(v);
        else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else { try { const p = (v.requestFullscreen || v.webkitRequestFullscreen).call(v); if (p && p.catch) p.catch(() => {}); } catch { /* not allowed just now */ } }
        return true;
      }
      case 'tabPrev': case 'tabNext': {
        const d = act === 'tabNext' ? 1 : -1;
        if (reels) {
          if (feedKind() === 'profile') reelsFilter(d > 0 ? 'all' : 'media');
          else if (feedKind() === 'home' && state.homeTabs && state.homeTabs.length > 1 && !settings.hideForYou) reelsFeed(Math.max(0, Math.min(1, state.sel + d)));
        } else if (cols) {
          const bs = [...tabsEl.children].filter((b) => b.tagName === 'BUTTON'), at = bs.findIndex((b) => b.classList.contains('on')), to = bs[at + d];
          if (to) to.click();
        }
        return true;
      }
      case 'newPosts': if (cols) refreshBtn.click(); return true;
      case 'search': {
        if (cols && !findRow.hidden && !findInput.hidden) { findInput.focus(); findInput.select(); return true; } // (Likes: our own box, X has none there)
        const input = document.querySelector('[data-testid="SearchBox_Search_Input"]');
        if (!input) { toast('X’s search box is not on this page'); return true; }
        if (rightAway()) { setPanel('right'); setTimeout(() => input.focus(), 380); } else input.focus();
        return true;
      }
      case 'settings': openOptions(); return true;
      case 'help': vimLegend(postView ? postView.el : lightbox ? lightbox.el : root); return true;
      default:
        if (VIM_GO[act]) { vimGo(act); return true; }
        return false;
    }
  }
  const VIM_REPEAT = new Set(['down', 'up', 'halfDown', 'halfUp', 'pageDown', 'pageUp', 'cardUp', 'cardDown', 'cardLeft', 'cardRight', 'left', 'right']);
  function vimKey(e) {
    const no = (why) => { keyDiag.why = why; return false; };
    if (!vimOn()) return no('the Vim keys are off (' + settings.keyScheme + ', panel keys ' + (settings.panelKeys ? 'on' : 'off') + ')');
    if (e.isComposing) return no('composing text');
    if (e.altKey || e.metaKey) return no('Alt or Meta is held');
    if (typingIn(e.target)) return no('typing in ' + keyEl(e.target));
    if (menuEl) return no('a menu is open');
    if (settingsPanel) return no('the settings panel is open');
    const where = vimWhere();
    if (!where) return no('the columns are not showing (nothing for the keys to act on)');
    const tok = XMCKeys.token(e);
    if (!tok) return no('a modifier on its own, or a combination with no key name');
    if (tok === 'Esc') { // a key halfway through two goes; with none, the ring goes (in the columns); anything else is the usual Esc
      if (vk.toks.length) { vimClear(); e.preventDefault(); e.stopPropagation(); return true; }
      const card = document.querySelector('.xmc-vimlegend');
      if (card) { card.remove(); e.preventDefault(); e.stopPropagation(); return true; } // (the card of keys goes first)
      if (where === 'columns' && marked()) { mark(null); e.preventDefault(); e.stopPropagation(); return true; }
      return false;
    }
    if (/^(Enter|Space|S-Space|S-Enter)$/.test(tok) && interactive(e.target)) return no('a button, link or video has the focus: it has Enter and Space for itself (' + keyEl(e.target) + ')'); // (a button, a link or a video has these for itself)
    if (/^(Left|Right|Up|Down|Enter|S-Left|S-Right|S-Up|S-Down)$/.test(tok) && !vk.toks.length) { // (the arrows and Enter are the usual ones unless a key is bound to them)
      if (vimMatch([tok]).kind !== 'match') {
        if (tok === 'Enter' && where === 'columns' && !e.repeat) { const t = markedSeen() || startCard(); if (t) { e.preventDefault(); e.stopPropagation(); openPostView(t, false); return true; } }
        if (where === 'columns' && /^(Left|Right|Up|Down)$/.test(tok) && !(e.target && e.target.closest && e.target.closest('video'))) { // (the arrows go over the cards, as w a s d do; a video has them for seeking)
          e.preventDefault(); e.stopPropagation(); vk.at = Date.now(); markSync(); moveCard(tok.toLowerCase()); return true;
        }
        return false;
      }
    }
    let toks = vk.toks.concat(tok), r = vimMatch(toks);
    if (r.kind === 'none' && vk.toks.length) { vimClear(); toks = [tok]; r = vimMatch(toks); } // (g, then x: the g is dropped and x tried on its own)
    if (r.kind === 'none') { // not a key of ours: a plain letter is kept from X's page (its own shortcuts), the rest is left alone
      vimClear();
      if (tok.length === 1) { e.stopPropagation(); if (settings.keyEcho) vimHud(XMCKeys.label([tok]), 700); keyDiag.why = 'no key of ours is ' + tok + ' (kept from X)'; return true; }
      return no('no key of ours is ' + tok);
    }
    e.preventDefault(); e.stopPropagation();
    clearTimeout(vk.timer);
    if (r.kind === 'pending') {
      vk.toks = toks;
      vimHud(XMCKeys.label(toks) + '…');
      vk.timer = setTimeout(vimClear, 900);
      return true;
    }
    vimClear();
    if (settings.keyEcho) vimHud(XMCKeys.label(toks), 700);
    if (e.repeat && !(VIM_REPEAT.has(r.act) && (where === 'columns' || where === 'panel'))) return true;
    markSync();
    // (the mouse waits a moment only after a key that moves the ring or the page: a mouse resting there would take the ring back at once.
    // Like, save, repost and the rest leave the ring where it is, so the mouse is free straight after them: pointing at the next post
    // right after a like ringed nothing until the mouse moved again, 1.2 s later)
    if (where === 'columns' && VIM_MOVES.has(r.act)) vk.at = Date.now();
    vk.tok = toks.join(' '); vk.rep = !!e.repeat;
    vimDo(r.act, where);
    return true;
  }
  function markSync() { const t = marked(); if (t && !t.el.classList.contains('xmc-kcard')) t.el.classList.add('xmc-kcard'); } // (a card drawn again keeps its ring)
  // The Vim keys as a card (the ? key): the keys as they are now, the person's own included
  function vimLegend(host) {
    const old = host.querySelector(':scope > .xmc-keylegend.xmc-vimlegend');
    if (old) { old.remove(); return; }
    const bind = XMCKeys.bindings(settings.vimKeys), short = (l) => l.split(/[;(]/)[0].trim();
    // what a key does depends on where it is pressed: in a panel h and l are the pictures and then the posts, not cards
    const posts = { cardUp: 'Previous post', cardLeft: 'Previous post', cardDown: 'Next post', cardRight: 'Next post' };
    const open = Object.assign({ left: 'Previous picture, then post', right: 'Next picture, then post', up: 'Scroll the comments up', down: 'Scroll the comments down', top: 'Top of the comments', bottom: 'Bottom of the comments' }, posts);
    const here = { panel: open, reels: open, viewer: { left: 'Previous picture', right: 'Next picture', up: 'Previous picture', down: 'Next picture' } }[vimWhere()] || {};
    const groups = XMCKeys.GROUPS.map((g) => h('div', { className: 'kl-group' }, h('div', { className: 'kl-head', textContent: g }),
      ...XMCKeys.ACTIONS.filter(([, , grp]) => grp === g).filter(([a]) => bind[a]).map(([a, label]) => h('div', { className: 'kl-row' }, h('kbd', { textContent: XMCKeys.label(bind[a]) }), h('span', { textContent: here[a] || short(label) })))));
    const card = h('div', { className: 'xmc-keylegend xmc-vimlegend', role: 'dialog', 'aria-label': 'Keyboard shortcuts' }, h('div', { className: 'kl-cols' }, ...groups),
      h('div', { className: 'kl-foot' }, 'On the columns the arrows go over the cards; in a post they are the pictures and the posts. Enter on a picture and Esc work as they always do. ', h('button', { type: 'button', textContent: 'Change keys', onclick: (e) => { e.stopPropagation(); card.remove(); openOptions('keys'); } })));
    card.addEventListener('click', (e) => e.stopPropagation());
    host.append(card);
    const away = (e) => { if (e.isTrusted && !card.contains(e.target)) { card.remove(); document.removeEventListener('pointerdown', away, true); } };
    setTimeout(() => document.addEventListener('pointerdown', away, true), 0);
  }
  // What the last key press met, for Copy diagnostics: a key that does nothing says why (the scheme is off, a box has the focus, the columns are not showing, no
  // binding), and `seen` counting from zero says no key reaches the page at all (the focus is in the browser's own window, or something ahead of us keeps them).
  const keyDiag = { seen: 0, last: null, why: '' };
  let lettersOffSaid = false; // (said once a page: a letter pressed while the letter keys are switched off)
  const keyEl = (el) => (el && el.tagName ? el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '') : '');
  function keyNote(e) {
    keyDiag.seen++; keyDiag.why = '';
    if (/^(Shift|Control|Alt|Meta|AltGraph|CapsLock)$/.test(e.key)) return;
    keyDiag.last = { key: e.key, code: e.code, alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey, trusted: e.isTrusted, repeat: e.repeat, at: Date.now(), target: keyEl(e.target), handled: false, why: '' };
  }
  function keysReport() {
    const l = keyDiag.last;
    return { scheme: settings.keyScheme, panelKeys: settings.panelKeys, vimOn: vimOn(), where: vimWhere(), docHasFocus: document.hasFocus(), active: keyEl(document.activeElement), seen: keyDiag.seen,
      last: l ? Object.assign({}, l, { at: undefined, ago: Math.round((Date.now() - l.at) / 1000) + ' s' }) : null };
  }
  window.addEventListener('keydown', (e) => {
    keyNote(e);
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === 'BracketLeft' || e.code === 'BracketRight') && !/^(input|textarea|select)$/i.test((e.target || {}).tagName || '') && !(e.target && e.target.isContentEditable) && document.documentElement.classList.contains('xmc-on') && !root.hidden) {
      e.preventDefault(); e.stopPropagation(); setPanel(e.code === 'BracketLeft' ? 'left' : 'right'); return; // Alt+[ the menu, Alt+] the right panel
    }
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) { const open = lightbox ? lightbox.el : postView ? postView.el : null; if (open) trapTab(e, open); }
    if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.dataset && e.target.dataset.lb !== undefined && e.target.getAttribute('role') === 'button') { e.preventDefault(); e.target.click(); }
    if (e.target && e.target.closest && e.target.closest('.xmc-emoji') && (e.key === 'Escape' || /^Arrow/.test(e.key))) return; // (the emoji picker's own: it moves over the emoji and closes itself)
    if (libUi.el && !postView && !lightbox) { // the Library is up: Esc closes it (a menu first); the columns' keys and X's own wait under it
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (menuEl) closeMenu(); else closeLibrary(); return; }
      const typing = /^(input|textarea|select)$/i.test((e.target || {}).tagName || '') || (e.target && e.target.isContentEditable);
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) e.stopPropagation();
      return;
    }
    const keyDone = settings.keyScheme === 'vim' ? vimKey(e) : (panelKey(e) || feedKey(e));
    if (keyDiag.last && keyDiag.last.at) { keyDiag.last.handled = !!keyDone; keyDiag.last.why = keyDiag.why || (keyDone || settings.keyScheme === 'vim' ? '' : 'the Simple keys have no use for it'); }
    if (keyDone) return;
    // The Simple keys: a plain letter they have no use for is kept from X's page too (as the Vim keys do), while the columns or a panel are up.
    // X's own shortcuts act on its page hidden under the columns: j and k went through its posts unseen, a letter opened one of them (seen on
    // real X, Chrome: the address became a post's), and l would like a post you cannot see. On X's own page (a visit, columns off) they are X's.
    // (whatever the keys are set to: with the letter keys switched off the Vim keys let every letter through to X, and nothing on the page said why)
    if (vimWhere() && !e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1 && e.key !== ' ' && !typingIn(e.target) && !(e.target && e.target.closest && e.target.closest('[role="dialog"]:not(#xmc-root *)'))) {
      e.stopPropagation();
      if (keyDiag.last && keyDiag.last.at) keyDiag.last.why = (keyDiag.why ? keyDiag.why + '; ' : '') + 'kept from X';
      if (!settings.panelKeys && !e.repeat && !lettersOffSaid && /^[a-z]$/i.test(e.key)) { lettersOffSaid = true; toast('The letter keys are off. Turn on Letter keys in Settings \u203a Keyboard.'); }
      return;
    }
    if (e.key === 'Escape' && !lightbox && !menuEl && e.target && e.target.matches && e.target.matches('textarea.xmc-cbox')) { e.preventDefault(); e.stopPropagation(); e.target.blur(); return; } // (Esc leaves the comment box first: what is typed stays, the panel stays)
    if (e.key === 'Escape') { if (lightbox) closeLightbox(); else if (menuEl) closeMenu(); else if (postView) { if (postView.parent) openPostView(postView.parent, true); else if (postView.back) openPostView(postView.back.t, true, false, { back: postView.back.back || null, restore: postView.back }); else closePostView(); } }
    if (lightbox && e.key === 'ArrowRight') stepLightbox(1);
    if (lightbox && e.key === 'ArrowLeft') stepLightbox(-1);
    if (postView && postView.reels && !lightbox && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !/^(input|textarea|select)$/i.test((e.target || {}).tagName || '')) { // Reels: down for the next post, up for the one before
      e.preventDefault(); stepPostView(e.key === 'ArrowDown' ? 1 : -1); return;
    }
    if (postView && !lightbox && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.ctrlKey && !e.altKey && !e.metaKey && !/^(input|textarea|select)$/i.test((e.target || {}).tagName || '')) { // through the pictures, then the posts; Shift: the posts (also with a video focused: pressing on it to play leaves the focus there, and the arrows would only have skipped through the video) only
      e.preventDefault(); walkPanel(e.key === 'ArrowRight' ? 1 : -1, e.shiftKey && settings.panelKeys);
    }
    if ((postView || lightbox) && e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.metaKey && !lightbox && (!e.target || e.target === document.body || e.target === postView.el || postView.el.contains(e.target) && !e.target.closest('a, button, input, textarea, select, video, [role="button"], [tabindex]'))) { // Enter on nothing in particular: the picture showing, full size
      const pic = postView.panel.querySelector('.xmc-vm:not([hidden]) img[data-lb], img[data-lb]');
      if (pic && !pic.closest('.sensitive')) { e.preventDefault(); openLightbox(postView.t, Number(pic.dataset.lb)); }
    }
  }, true);

  // ---------- columns ----------
  let columns = [];
  const view = { feedKey: null, version: -1, sig: '', renderSig: '', upto: 0, cards: [], drawnIds: new Set() };
  let recycled = 0; // posts that have given their contents back (see recycleCards)
  // Automatic: as many as fit at the chosen width. A fixed number you picked is honoured only while columns stay at least
  // MIN_COL wide; on a narrower window it gives way (down to one) instead of squeezing them to slivers.
  const MIN_COL = 320;
  const PEOPLE_COL = 300;
  function colCount() {
    const w = colsEl.clientWidth;
    const lay = pageLayout();
    if (pinsOn()) return XMCLogic.autoCols(w, { minColWidth: PIN_COL, maxAutoCols: 20 }, GAP);
    if (lay.cols > 0) return Math.min(lay.cols, XMCLogic.autoCols(w, { minColWidth: MIN_COL, maxAutoCols: 8 }, GAP));
    if (where() === 'people') return XMCLogic.autoCols(w, { minColWidth: PEOPLE_COL, maxAutoCols: 12 }, GAP); // (a person is a small card: more of them across)
    return XMCLogic.autoCols(w, { minColWidth: XMCLogic.minColFor(settings, lay.density), maxAutoCols: settings.maxAutoCols }, GAP);
  }
  const layoutSig = () => { const l = pageLayout(); return l.cols + '|' + l.density + '|' + XMCLogic.minColFor(settings, l.density) + '|' + settings.maxAutoCols + '|' + (where() === 'people' ? 'p' : '') + (pinsOn() ? 'P' : ''); };
  // everything that changes which posts pass; when it changes the view is rebuilt
  const FILTER_KEYS = ['filter', 'repostsHome', 'quotesHome', 'repliesHome', 'repostsProfile', 'repostsLists', 'onlyFollowed',
    'hideBlueReplies', 'hideMutedQuotes', 'mutedWords', 'mutedAccounts', 'nsfw', 'seen', 'collapseReposts', 'foldThreads'];
  // everything that changes how a card is built
  const RENDER_KEYS = ['branding', 'showSource', 'autoplayVideo', 'tallPhotos', 'hoverActions', 'actionsRow', 'bigText', 'textSize', 'autoTranslate', 'folderButton'];
  const TEXT_SCALE = { small: 0.92, normal: 1, large: 1.15, xlarge: 1.3 }; // the stylesheet multiplies every text size in posts and the panel by --xmc-ts
  const textScale = () => TEXT_SCALE[settings.textSize] || 1;
  // Fit to screen: the post panel and Reels (not the posts in the columns) grow with the window, from 1 at 1600 px wide to 1.6 at 3400 and over (CSS zoom on the panel)
  const fitScale = () => (settings.textSize === 'fit' ? Math.round(Math.min(1.6, Math.max(1, 1 + (window.innerWidth - 1600) / 3000)) * 100) / 100 : 1);
  const fitSync = () => { const v = String(fitScale()); if (root.style.getPropertyValue('--xmc-fit') !== v) root.style.setProperty('--xmc-fit', v); };
  const sigOf = (keys) => keys.map((k) => String(settings[k])).join('|') + '|' + where() + '|' + settings.mutedQuoteIds.length;
  const filterSig = () => sigOf(FILTER_KEYS) + '|' + (state.showSeen ? 1 : 0) + '|' + seenEpoch + '|' + findSig();
  const renderSig = () => RENDER_KEYS.map((k) => String(settings[k])).join('|') + '|' + pageLayout().density + '|' + (rowOnHover() ? 'h|' : '') + (pinsOn() ? 'p' : '');
  const passCtx = () => ({
    s: settings, view: settings.filter, where: where(), words: XMCSettings.words(settings.mutedWords),
    accounts: new Set(XMCSettings.handles(settings.mutedAccounts)), quoteIds: new Set(settings.mutedQuoteIds), find: findCtx(),
  });

  // A card is kept painted from four screens away. Firefox moves the page by itself while its scripts are busy (X drawing a page of posts takes it a third of a
  // second), and what had not been painted came past as empty boxes: with content-visibility alone it has only half a screen ready (the owner's recording, 2026-12-29).
  const nearObserver = new IntersectionObserver((entries) => {
    for (const e of entries) e.target.classList.toggle('xmc-near', e.isIntersecting);
  }, { root: scroller, rootMargin: '400% 0px 400% 0px' });
  // Read the real column heights once per batch (one layout pass), then spread the batch using estimates.
  function placeBatch(items) {
    if (!items.length || !columns.length) return;
    // The grey placeholders go AFTER the new cards are in, never before: taking them away first made the columns shorter for a moment, and
    // Firefox pulled a view at the very end up by a card's height (the "jerk" while scrolling into posts still loading).
    const ghostOf = (c) => { const g = c.lastElementChild; return g && g.classList.contains('xmc-ghost') ? g : null; };
    const heights = columns.map((c) => { const g = ghostOf(c); return g ? Math.max(0, g.getBoundingClientRect().top - c.getBoundingClientRect().top - GAP) : c.offsetHeight; });
    const w = columns[0].clientWidth || 360;
    for (const { t, est } of items) {
      let i = 0;
      for (let j = 1; j < heights.length; j++) if (heights[j] < heights[i]) i = j;
      const guess = est || estimate(t, w);
      if (!t.el) { t.el = pinsOn() ? pinTile(t) : renderCard(t); t.elSig = renderSig(); } // elSig: how it was built, so a layout change rebuilds only what is out of date
      const el = t.el;
      if (el.dataset.recycled === '1' && !recycled) restoreCard(t, el); // (an empty shell that nothing is counting would stay empty for good)
      // a card that hasn't been drawn yet counts as our estimate (not a flat 420px), so the columns stay level
      if (!el.dataset.sized) { el.style.containIntrinsicSize = 'auto ' + guess + 'px'; el.dataset.sized = '1'; }
      const g = ghostOf(columns[i]);
      if (g) columns[i].insertBefore(el, g); else columns[i].append(el);
      if (t.replyToId && settings.fetchContext) ctxObserver.observe(el);
      nearObserver.observe(el);
      heights[i] += guess + GAP;
    }
    clearGhosts(); // (renderFeed puts them back if more are still on their way)
  }
  // Where the SHORTEST column ends, in scroller coordinates. That is what decides when to draw more: the tallest
  // column says nothing about the blank space under a short one.
  function shortestBottom() {
    if (!columns.length) return 0;
    const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
    let m = Infinity;
    for (const c of columns) {
      const g = c.lastElementChild; // a grey placeholder card at the end doesn't count as content
      m = Math.min(m, (g && g.classList.contains('xmc-ghost') ? g.getBoundingClientRect().top - GAP : c.getBoundingClientRect().bottom) - base);
    }
    return m;
  }
  // grey placeholder cards at the foot of each column, only while there is blank space on screen and posts are on their way
  const ghostCard = () => h('div', { className: 'xmc-ghost', 'aria-hidden': 'true' },
    h('div', { className: 'xmc-gh' }, h('i'), h('div', {}, h('b'), h('b'))), h('b'), h('b'), h('b', { className: 'pic' }));
  // Taking the placeholders away made the page shorter for a moment when you were at its end, and the browser pulled the view up by that much (on real X, 12 to
  // 24 px with each batch while scrolling into posts still loading). The columns keep at least the height they had: the floor goes when they are laid out again.
  // and whatever else makes the columns shorter near the end of the page (a post drawn at last a little smaller than its guessed size): while you are near
  // the end, the columns keep their height and you keep your place, put right after layout and before the frame is painted
  let colsH = 0, scrollWas = 0;
  scroller.addEventListener('scroll', () => { scrollWas = scroller.scrollTop; }, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
    const h = colsEl.offsetHeight;
    if (h < colsH - 1 && columns.length && scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - innerHeight) {
      colsEl.style.minHeight = colsH + 'px';
      if (scroller.scrollTop < scrollWas - 1) scroller.scrollTop = scrollWas;
      return;
    }
    colsH = h;
  }).observe(colsEl);
  function clearGhosts() {
    const gs = columns.map((c) => c.lastElementChild).filter((g) => g && g.classList.contains('xmc-ghost'));
    if (!gs.length) return;
    const was = colsEl.offsetHeight;
    colsEl.style.minHeight = Math.max(was, parseFloat(colsEl.style.minHeight) || 0) + 'px'; // (the floor first: put in after, the page was already shorter for a moment, which at the very end pulled the view up)
    for (const g of gs) g.remove();
  }
  function syncGhosts(on) {
    if (!on) { clearGhosts(); return; }
    for (const c of columns) { const g = c.lastElementChild; if (!(g && g.classList.contains('xmc-ghost'))) c.append(ghostCard()); }
  }
  function relayout() {
    const n = colCount();
    view.colPx = 0; // (worked out again on the next picture: cardPhotoSize)
    const lay = pageLayout();
    view.layoutSig = layoutSig();
    colLabel.textContent = String(n);
    colBtn.title = lay.cols ? 'Columns: ' + n + (lay.cols > n ? ' (all that fit at this width)' : '') + ' \u2014 click to change' : 'Columns: automatic, ' + n + ' at this width \u2014 click to change';
    root.classList.toggle('xmc-compact', lay.density === 'compact');
    root.classList.toggle('xmc-textonly', lay.density === 'text');
    densityBtn.textContent = DENSITY_LABEL[lay.density];
    densityBtn.title = 'Post size: ' + DENSITY_LABEL[lay.density].toLowerCase() + ' \u2014 click to change';
    const real = view.cards.map((t) => (t.el ? t.el.offsetHeight : 0));
    columns = Array.from({ length: n }, () => h('div', { className: 'xmc-col' }));
    colsEl.style.minHeight = ''; colsH = 0; // (the floor clearGhosts keeps: laid out afresh, no longer needed)
    colsEl.classList.toggle('auto', !lay.cols); // automatic: columns keep about one width, the window shows more or fewer
    root.style.setProperty('--xmc-colw', (pinsOn() ? PIN_COL : where() === 'people' ? PEOPLE_COL : XMCLogic.minColFor(settings, lay.density)) + 'px');
    colsEl.replaceChildren(...columns);
    if (!profileEl.hidden) columns[0].prepend(profileEl); // a profile's header is the first card of the first column; the posts flow round it
    placeBatch(view.cards.map((t, i) => ({ t, est: real[i] || undefined })));
  }
  function resetView(feed) {
    view.feedKey = feed ? feed.key : null;
    view.version = feed ? feed.version : -1;
    view.sig = filterSig();
    view.renderSig = renderSig();
    view.upto = 0;
    for (const t of view.cards) if (t.el && t.el.dataset.recycled === '1') t.el = null; // (a post that had given its contents back is drawn afresh: its empty shell would be put in the new view, and nothing would fill it, the count of them being zero below)
    view.cards = [];
    view.drawnIds = new Set();
    view.fold = settings.collapseReposts ? XMCLogic.collapser() : null; // reposts of the same post share one card
    view.seenRun = 0; view.hiddenSeen = 0; view.caughtUp = false; view.keepGoing = false;
    recycled = 0;
    view.memoTop = 0;
    scroller.scrollTop = 0;
    relayout();
    if (feed) enterCols();
  }
  // the columns fade up a little when a new set of posts is drawn (a tab, a filter, a new page), not as you scroll
  let booted = false;
  function enterCols() {
    colsEl.classList.remove('xmc-enter', 'xmc-first');
    void colsEl.offsetWidth;
    if (!booted) { // the first draw of this page load: the columns settle in one after another (see the stylesheet), and how long it took is logged
      booted = true;
      colsEl.classList.add('xmc-first');
      trace('first-draw', Math.round(performance.now()) + ' ms after the page began');
      setTimeout(() => colsEl.classList.remove('xmc-enter', 'xmc-first'), 300); // (a timer, not animationend: a tab in the background never runs the animation)
    }
    colsEl.classList.add('xmc-enter');
  }
  colsEl.addEventListener('animationend', (e) => { if (e.target === colsEl) colsEl.classList.remove('xmc-enter'); });
  let statusKey = '';
  function setStatus(msg, spinning) {
    const key = (msg || '') + '|' + (spinning ? 1 : 0);
    if (key !== statusKey) { // rebuilding it every tick restarted the spinner each time, so it never got to turn
      statusKey = key;
      statusEl.replaceChildren(...(msg ? [spinning ? spinner() : null, h('span', { textContent: msg })].filter(Boolean) : []));
    }
    statusEl.hidden = !msg;
  }
  // ---------- recycling ----------
  // After hours of scrolling the page would hold thousands of posts. A post far above or below you gives its contents back
  // (keeping its exact height, so nothing shifts) and gets them again when you scroll towards it.
  const RECYCLE_AFTER = 150; // only once this many posts are on the page
  const RECYCLE_LIVE = 300; // more than this many drawn in full: far-off ones are emptied even while the columns are moving
  // What you are looking at comes first. It used to go through the posts in feed order with a few milliseconds a go, and only while the page moved: after a fast
  // scroll or a jump back, the screen stayed empty until every post above it had been seen to (8 s measured in Firefox, five columns; the owner's recording, 2026-12-27).
  // Every place is read before anything is changed (one layout, not one for each post), what is on screen is filled at once however long it takes, the
  // rest nearest first, a little each frame until done; and posts are emptied only when nothing is left to fill.
  let refillSoon = 0;
  function recycleCards(restoreOnly) {
    if (pinsOn() || root.hidden || (!recycled && (restoreOnly || view.cards.length < RECYCLE_AFTER))) return;
    const vh = scroller.clientHeight, box = scroller.getBoundingClientRect().top;
    const fill = [], empty = [];
    for (const t of view.cards) {
      const el = t.el;
      if (!el || !el.isConnected) continue;
      const gone = el.dataset.recycled === '1';
      if (!gone && restoreOnly) continue;
      const r = el.getBoundingClientRect(), y = r.top - box, y2 = r.bottom - box;
      if (gone) { if (y2 > -4 * vh && y < 8 * vh) fill.push({ t, el, far: y2 < 0 ? -y2 : y > vh ? y - vh : 0 }); }
      else if (y2 < -6 * vh || y > 10 * vh) empty.push({ el, h: r.height });
    }
    const t0 = performance.now();
    fill.sort((a, b) => a.far - b.far);
    let left = fill.length;
    for (const { t, el, far } of fill) {
      if (far > 0 && performance.now() - t0 > 8) break;
      restoreCard(t, el); recycled--; left--;
    }
    if (left) { if (!refillSoon) refillSoon = requestAnimationFrame(() => { refillSoon = 0; guard('restore', () => recycleCards(true)); }); return; }
    if (restoreOnly) return;
    let made = 0;
    for (const { el, h: high } of empty) {
      if (made >= 40 || performance.now() - t0 > 8) break; // a little at a time
      if (cardBusy(el)) continue;
      for (const v of el.querySelectorAll('video')) playObserver.unobserve(v);
      el.style.boxSizing = 'border-box'; el.style.height = high + 'px'; // exact, fractions of a pixel included: hundreds of them add up
      el.dataset.recycled = '1';
      el.replaceChildren();
      made++; recycled++;
    }
  }
  function restoreCard(t, el) {
    const fresh = renderCard(t);
    el.replaceChildren(...fresh.childNodes);
    el.classList.toggle('xmc-hrow', fresh.classList.contains('xmc-hrow')); // (where its row is: as it is built now)
    el.style.height = ''; el.style.boxSizing = '';
    delete el.dataset.recycled;
    updateActions(t, el);
  }
  // not while you're using it: open comments, a playing video, something selected or focused in it
  function cardBusy(el) {
    if (el.querySelector('.xmc-replies') || el.matches(':focus-within')) return true;
    for (const v of el.querySelectorAll('video')) if (!v.paused) return true;
    const sel = getSelection();
    return !!(sel && sel.rangeCount && !sel.isCollapsed && el.contains(sel.anchorNode));
  }

  function dropCards(pred) { // remove cards in place (e.g. after muting) without rebuilding or losing your place
    view.cards = view.cards.filter((t) => {
      if (!pred(t)) return true;
      if (t.el) { for (const v of t.el.querySelectorAll('video')) playObserver.unobserve(v); t.el.remove(); }
      return false;
    });
  }

  // Draw only what you can reach soon (about four screens ahead) instead of every loaded post at once:
  // switching views stays instant however much is loaded, and more is drawn as you scroll.
  const CHUNK = 14;
  // which posts of this feed belong to a thread (worked out again only when the feed has changed)
  function threadsFor(f) {
    if (!settings.foldThreads) return null;
    if (!f.thr || f.thr.n !== f.items.length || f.thr.v !== f.version) f.thr = { n: f.items.length, v: f.version, plan: XMCLogic.threadPlan(f.items) };
    return f.thr.plan;
  }
  function renderFeed() {
    // Never while X's hidden side is on a post's page or the compose box (comments, translation, replying): there is no
    // feed for that page, and "no feed" would wipe the columns and throw you back to the top.
    if (state.peek || state.posting || onPostPage() || isModalRoute()) return;
    if (settings.disableHome && where() === 'home') {
      if (view.feedKey) resetView(null);
      setStatus('The Home timeline is turned off in settings.');
      loaderEl.hidden = true; endEl.hidden = true; seenBtn.hidden = true; caughtEl.hidden = true;
      return;
    }
    const f = activeFeed();
    if (!f && state.awaiting && view.cards.length) { // you switched tab and the new feed is on its way: keep what is on screen, dimmed, instead of going blank
      root.classList.add('xmc-switching');
      loaderText.textContent = 'Loading\u2026'; loaderEl.hidden = false; loaderEl.classList.add('xmc-sticky');
      return;
    }
    root.classList.remove('xmc-switching');
    if (f && f.folder && !f.items.length) { // an empty folder: nothing to wait for
      if (view.feedKey) resetView(null);
      setStatus(/^lib/.test(f.folder) ? (lib.ready ? 'Nothing kept yet. “Collect all” reads your list from X and keeps it here.' : 'Opening the library…') : 'Nothing in this folder yet. The folder button on a post puts it here.');
      loaderEl.hidden = true; endEl.hidden = true; seenBtn.hidden = true; caughtEl.hidden = true; findRow.hidden = true;
      return;
    }
    if (!f || !f.items.length || state.homeHold) {
      if (view.feedKey) resetView(null);
      setStatus('Loading…', true);
      loaderEl.hidden = true; endEl.hidden = true; seenBtn.hidden = true; caughtEl.hidden = true; findRow.hidden = true;
      updateRefreshBtn(null);
      return;
    }
    const rs = renderSig();
    const lookOnly = view.renderSig !== rs && view.feedKey === f.key && view.version === f.version && view.sig === filterSig() && scroller.scrollTop > 0; // (Pins pressed, or a setting of how posts look: the same posts)
    const keep = lookOnly ? firstCardInView() : null; // (before the cards are thrown away)
    if (view.renderSig !== rs) for (const feed of state.feeds.values()) for (const t of feed.items) if (t.el && t.elSig !== rs) t.el = null; // rebuild the cards themselves
    if (view.feedKey !== f.key || view.version !== f.version || view.sig !== filterSig() || view.renderSig !== rs) {
      const newFeed = view.feedKey !== f.key;
      resetView(f); if (newFeed) applyBar();
      view.seek = keep ? keep.id : null; // drawn as far as the post you were looking at, and that post put back at the top
    } // (the Show list and the rest of the bar match this feed from its first card, not from the next slow pass)
    if (!columns.length) relayout();
    // Draw while ANY column has room: its end is within about three screens below where you are. If there is blank
    // space on screen right now, catch up faster (up to four batches in one go).
    const c = passCtx();
    const seeking = () => !!view.seek && !view.drawnIds.has(view.seek);
    const reach = Date.now() - lastScrollAt < 1000 ? 6 : 4; // screens kept drawn below you: more while the page is moving, a fast scroll outran two
    for (let batch = 0; (batch < 4 || (seeking() && batch < 60)) && view.upto < f.items.length; batch++) {
      const bottom = contentBottom(), seen = scroller.scrollTop + scroller.clientHeight;
      if (!seeking() && view.cards.length >= 8 && bottom >= seen + scroller.clientHeight * reach) break; // every column has enough to go
      if (!seeking() && batch > 0 && bottom >= seen) break; // only the first batch of a tick unless there is blank space on screen
      const fresh = [];
      let scanned = 0;
      const readMode = seenApplies() && !state.showSeen ? settings.seen : 'off';
      const plan = threadsFor(f);
      const showing = (r) => XMCLogic.passes(r, c) && !(readMode === 'hide' && seenBefore.has(r.id)); // will this post get a card of its own?
      while (view.upto < f.items.length && fresh.length < CHUNK && scanned < 400) {
        if (view.caughtUp) break;
        const t = f.items[view.upto++];
        scanned++;
        if (t.moduleParent && where() === 'profile') continue; // the post a reply answers is shown inside that reply's card
        const root = plan && plan.rootOf.get(t.id);
        if (root && showing(root)) continue; // a reply to themselves: it is shown under the first post of the thread
        if (!XMCLogic.passes(t, c)) continue;
        const read = readMode !== 'off' && seenBefore.has(t.id);
        if (read && readMode === 'hide') {
          view.hiddenSeen++;
          if (++view.seenRun >= CAUGHT_UP && !view.keepGoing) view.caughtUp = true; // a long run of posts you've read: you're up to date
          continue;
        }
        if (view.fold) { // another repost of a post already drawn: add to its card instead of drawing it again
          const host = view.fold.offer(t);
          if (host) { const ctx = host.el && !host.el.dataset.recycled && host.el.querySelector(':scope > .xmc-ctx span'); if (ctx) ctx.textContent = ctxText(host); continue; }
        }
        view.seenRun = 0;
        const kids = plan && plan.kids.get(t.id);
        t.thread = kids ? kids.filter((k) => !view.drawnIds.has(k.id) && XMCLogic.passes(k, c)) : null;
        const thr = t.thread ? t.thread.map((k) => k.id).join(',') : '';
        if (t.el && (t.el.dataset.thr || '') !== thr) t.el = null; // its thread changed: build the card again
        fresh.push({ t, read }); view.cards.push(t); view.drawnIds.add(t.id);
      }
      placeBatch(fresh);
      for (const { t, read } of fresh) {
        t.el.classList.toggle('xmc-read', read);
        if (t.repostedBy) { const ctx = t.el.querySelector(':scope > .xmc-ctx span'); if (ctx) ctx.textContent = ctxText(t); } // a card kept from before may say something else now
        if (trackSeen()) readObserver.observe(t.el);
        feedXlate.watch(t);
      }
      if (!fresh.length) break;
    }
    if (view.seek) { // back to the post you were looking at before the look changed
      const t = view.cards.find((x) => x.id === view.seek);
      view.seek = null;
      if (t && t.el && t.el.isConnected) holdPlace(t.el, 12);
    }
    updateSeenUi(f);
    updateRefreshBtn(f);
    const drawn = view.upto >= f.items.length;
    const found = findCtx(), held = !!found && !found.deep && !postView; // (a search is on and nothing more is being asked for: no spinner, whatever was asked before)
    setStatus(!view.cards.length && drawn && (f.exhausted || !state.waitingPage || held)
      ? (view.hiddenSeen ? 'You\u2019re all caught up: everything here is posts you\u2019ve read.' : findCtx() ? 'None of the ' + f.items.length + ' that have loaded match.' : settings.filter === 'nsfw' ? 'X has marked none of the ' + f.items.length + ' posts loaded so far as sensitive' + (f.exhausted ? '.' : ', and is still being asked...') : f.exhausted ? 'Nothing in this view.' : 'Nothing here matches this view yet...') : '');
    // spinner while we're fetching more; a note when X has no more to give
    const asking = state.waitingPage && !f.exhausted && !view.caughtUp && !held;
    if (asking) state.loaderAt = Date.now();
    // between one answer from X and the next request the spinner stays while the end of what is drawn is on or near the screen: with few posts matching the view (NSFW only) that gap came round with every page and the spinner and the grey cards blinked
    const waiting = asking || (!f.exhausted && !view.caughtUp && !held && Date.now() - (state.loaderAt || 0) < 3000 && contentBottom() < scroller.scrollTop + scroller.clientHeight + innerHeight);
    // While X has more to give, the end of the feed is always half a screen of room with "Loading more" in its middle: scrolling never meets the end of
    // the page and stops dead (then springs as the next posts come in), and the note is already there rather than appearing (asked for, 2026-12-16)
    const reserve = !!view.cards.length && !f.exhausted && !view.caughtUp && !held;
    loaderEl.classList.toggle('xmc-reserve', reserve);
    loaderEl.hidden = !(waiting || reserve);
    syncGhosts(waiting && shortestBottom() < scroller.scrollTop + scroller.clientHeight + innerHeight);
    loaderEl.classList.toggle('xmc-sticky', waiting && !reserve && contentBottom() < scroller.scrollTop + scroller.clientHeight); // blank space on screen: keep the spinner in view
    const fl = state.fail && Date.now() - state.fail.at < 90000 ? state.fail : null;
    const narrowed = !!settings.filter && settings.filter !== 'all' && view.cards.length < f.items.length; // (a view that shows some of what has loaded: say how many)
    const loaderMsg = waiting && fl
      ? (fl.status === 429 ? 'X says slow down (rate limit) - retrying shortly...' : 'X returned an error (' + fl.status + ') - retrying...')
      : waiting && state.waitSince && Date.now() - state.waitSince > 12000 ? 'Still waiting for X...' : 'Loading more...' + (narrowed ? ' ' + view.cards.length + ' of ' + f.items.length + ' match' : '');
    if (loaderText.textContent !== loaderMsg) loaderText.textContent = loaderMsg;
    diagBtn.hidden = !(waiting && Date.now() - state.waitSince > 20000 || waiting && fl);
    endEl.hidden = !(f.exhausted && drawn && view.cards.length);
    const endNote = 'That\u2019s everything X has sent' + (narrowed ? ' (' + view.cards.length + ' of ' + f.items.length + ' match).' : '.');
    if (endEl.firstChild.textContent !== endNote) endEl.firstChild.textContent = endNote;
    findSync(f);
    gallerySync();
  }
  // ---- Pins ----
  // Columns or Pins (as Pinterest: narrow columns of tiles, the picture first, a few words and the name under it, like and save when you point). One
  // button in the bar switches, on the pages where pictures are the point: Home, Bookmarks and Likes (and folders), and a profile's Media tab; each
  // remembers its own choice. (Gallery, rows of pictures, was a third choice until 0.60: Pins does what it did and shows posts of words too.)
  const mediaPage = () => XMCLogic.isMediaTab(feedRoute().split('?')[0]);
  const savedPage = () => onBookmarksPage() || XMCLogic.isLikesPage(location.pathname);
  // Home by the feed under the columns, not the address: a post opened on X's side changes the address, and must not change the view
  const pinsKey = () => (savedPage() ? 'savedPins' : mediaPage() ? 'mediaPins' : feedKind() === 'home' ? 'homePins' : '');
  const pinsOn = () => { const k = pinsKey(); return !!k && !!settings[k]; };
  const contentBottom = () => shortestBottom();
  const PIN_COL = 236;
  function togglePins() { const k = pinsKey(); if (!k) return; settings[k] = !settings[k]; save(); guard('render', renderFeed); }
  // each tick (end of renderFeed): the button is in the bar on those pages, and the column count is not offered in Pins
  function gallerySync() {
    const k = pinsKey(), pins = pinsOn();
    pinsBtn.hidden = !k;
    if (pinsBtn.classList.contains('on') !== pins) { pinsBtn.classList.toggle('on', pins); pinsBtn.setAttribute('aria-pressed', String(pins)); }
    colBtn.hidden = pins;
    root.classList.toggle('xmc-pinmode', pins);
  }

  // ---- Search and narrowing on Likes and Bookmarks ----
  // The posts that have loaded (what X has sent so far) are narrowed as you type, by words, account and kind. While it is on, nothing more is asked of X unless
  // you press Read older (a thousand more posts a press, with a Stop): a search that loaded everything unasked would be a great many requests.
  // Likes has the search box (X has none there); Bookmarks does not (X searches those itself) but has the chips.
  const FIND_DEEP = 1000;
  const findPage = () => !!settings.findBar && (XMCLogic.isLikesPage(feedRoute().split('?')[0]) || feedKind() === 'bookmarks' || feedKind() === 'people');
  // which list of people this is: Followers (the ones who follow you back can be told from the rest), Following, or a List's members (no \"back\")
  const peopleKind = () => { const p = feedRoute().split('?')[0]; return feedKind() !== 'people' ? '' : /\/following\/?$/.test(p) ? 'following' : /\/followers_you_follow\/?$/.test(p) ? 'known' : /\/(followers|verified_followers)\/?$/.test(p) && !/^\/i\/lists\//.test(p) ? 'followers' : 'list'; }; // (known: the followers you know are all people you follow already)
  // Bookmarks and Likes keep loading to the end in the background (one page after another, as fast as X answers, through its own page as
  // always), so the account and kind chips and the search cover all of them, not just what you have scrolled past. Stop ends it for the visit.
  const loadingAll = (f) => !!settings.savedLoadAll && findPage() && feedKind() !== 'people' && !!f && !f.exhausted && !(state.find && state.find.stopAll);
  function findState() {
    const route = feedRoute().split('?')[0];
    if (!state.find || state.find.route !== route) state.find = { route, q: '', accounts: [], kinds: [], deep: 0, chipSig: '', statusSig: '', people: '' };
    state.find.people = peopleKind();
    return state.find;
  }
  const findCtx = () => { if (!findPage()) return null; const f = findState(); return XMCLogic.findOn(f) ? f : null; };
  const findSig = () => { const f = findCtx(); return f ? f.q.trim().toLowerCase().replace(/\s+/g, ' ') + '#' + f.accounts.join(',') + '#' + f.kinds.join(',') : ''; };
  function findToggle(group, v) {
    const f = findState(), i = f[group].indexOf(v);
    if (i >= 0) f[group].splice(i, 1); else f[group].push(v);
    guard('render', renderFeed);
  }
  let findTimer = 0;
  findInput.addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(() => { findState().q = findInput.value; guard('render', renderFeed); }, 160); });
  findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { // the words go first, then the box lets go
      e.preventDefault(); e.stopPropagation();
      if (findInput.value) { clearTimeout(findTimer); findInput.value = ''; findState().q = ''; guard('render', renderFeed); } else findInput.blur();
    } else if (e.key === 'Enter') e.stopPropagation();
  });
  function findDeep(on) {
    const fnd = findState(), f = activeFeed();
    fnd.deep = on && f ? f.items.length + FIND_DEEP : 0;
    fnd.statusSig = '';
    guard('render', renderFeed);
  }
  // in step with the page (each tick): the row is there on Likes and Bookmarks once the feed has posts; the chips are redrawn when the posts or the choices change
  function findSync(f) {
    const on = findPage() && !!f && f.items.length > 0;
    findRow.hidden = !on;
    if (!on) { if (state.find) state.find.deep = 0; return; }
    const fnd = findState(), likes = XMCLogic.isLikesPage(feedRoute().split('?')[0]), people = feedKind() === 'people', noun = people ? 'people' : likes ? 'likes' : 'bookmarks';
    findInput.hidden = !(likes || people || !!f.folder); // (a folder: our own search, X's searches only its own bookmarks)
    findInput.setAttribute('aria-label', people ? 'Search these people' : 'Search your likes');
    for (const [k, el] of Object.entries(findKindEls)) el.hidden = k === 'noback' ? !(people && fnd.people !== 'list' && fnd.people !== 'known') : people; // (people: only the one choice, and not on a List or on Followers you know, who are all people you follow)
    findKindEls.noback.textContent = fnd.people === 'following' ? 'Doesn\u2019t follow you back' : 'You don\u2019t follow back';
    if (document.activeElement !== findInput && findInput.value !== fnd.q) findInput.value = fnd.q;
    if (fnd.deep && (f.exhausted || f.items.length >= fnd.deep)) fnd.deep = 0; // (read what was asked, or all there is)
    const chipSig = f.key + '|' + f.items.length + '|' + fnd.q.trim().toLowerCase() + '|' + fnd.accounts.join(',') + '|' + fnd.kinds.join(',');
    if (fnd.chipSig !== chipSig) {
      fnd.chipSig = chipSig;
      const ctx = Object.assign({}, passCtx(), { find: null }), ok = (t) => XMCLogic.passes(t, ctx); // (counted among what the rest of the settings let through)
      const shown = new Map(people ? [] : XMCLogic.findAccounts(f.items, fnd, 8, ok).map((a) => [a.handle.toLowerCase(), a])); // (people: a chip for each would be the whole list)
      for (const hd of fnd.accounts) if (!shown.has(hd)) { const t = f.items.find((x) => x.author.handle.toLowerCase() === hd); shown.set(hd, { handle: hd, name: t ? t.author.name : hd, avatar: t ? t.author.avatar : '', n: 0 }); } // (one you chose stays, however few it has now)
      findChips.replaceChildren(...[...shown.entries()].map(([hd, a]) => {
        const picked = fnd.accounts.includes(hd);
        return h('button', { className: 'xmc-fchip' + (picked ? ' on' : ''), type: 'button', title: '@' + a.handle, 'aria-pressed': String(picked), onclick: () => findToggle('accounts', hd) },
          ...(a.avatar ? [h('img', { src: a.avatar, alt: '' })] : []), h('span', { className: 'xmc-fname', textContent: a.name || a.handle }), h('span', { className: 'xmc-fn', textContent: String(a.n) }));
      }));
      for (const [k, el] of Object.entries(findKindEls)) { const picked = fnd.kinds.includes(k); el.classList.toggle('on', picked); el.setAttribute('aria-pressed', String(picked)); }
    }
    const all = loadingAll(f), active = XMCLogic.findOn(fnd), statusSig = [active, all, f.items.length, view.cards.length, fnd.deep, f.exhausted, noun].join('|');
    if (fnd.statusSig === statusSig) return;
    fnd.statusSig = statusSig;
    const stopAll = () => h('button', { className: 'xmc-fbtn', type: 'button', textContent: 'Stop', onclick: () => { fnd.stopAll = true; fnd.statusSig = ''; findSync(f); } });
    if (!active) { findStatus.replaceChildren(...(all ? [h('span', { textContent: 'Loading all your ' + noun + ': ' + f.items.length.toLocaleString() + ' so far…' }), stopAll()] : [])); return; }
    const line = view.cards.length + ' of ' + f.items.length + ' ' + noun + ' match';
    if (all) { findStatus.replaceChildren(h('span', { textContent: line + ' · loading the rest…' }), stopAll()); return; }
    findStatus.replaceChildren(h('span', { textContent: fnd.deep ? line + ' · reading older…' : line + (f.exhausted ? ' · that is all of them' : '') }),
      ...(fnd.deep ? [h('button', { className: 'xmc-fbtn', type: 'button', textContent: 'Stop', onclick: () => findDeep(false) })]
        : !f.exhausted ? [h('button', { className: 'xmc-fbtn', type: 'button', textContent: people ? 'Read more people' : 'Read older ' + noun, onclick: () => findDeep(true) })] : []));
  }
  // the "N read" button in the top bar, and the "you're up to date" note under the posts
  function updateSeenUi(f) {
    const hiding = seenApplies() && settings.seen === 'hide';
    const n = view.hiddenSeen;
    seenBtn.hidden = !(hiding && (n > 0 || state.showSeen));
    const label = state.showSeen ? 'Hide read' : n + ' hidden';
    if (seenBtn.textContent !== label) seenBtn.textContent = label;
    seenBtn.title = state.showSeen ? 'Hide the posts you have already read again' : n + (n === 1 ? ' post' : ' posts') + ' you have already read are hidden \u2014 click to show them';
    const caught = hiding && view.caughtUp && !state.showSeen;
    caughtEl.hidden = !caught;
    if (caught) caughtText.textContent = view.cards.length ? 'You\u2019re up to date: everything older is posts you\u2019ve read.' : 'You\u2019re all caught up: nothing here you haven\u2019t read.';
  }
  function toggleSeen() { state.showSeen = !state.showSeen; guard('render', renderFeed); }
  function updateRefreshBtn(f) {
    const n = f ? f.pending.length : 0;
    const flag = n > 0 || !!state.xNewPill;
    refreshBtn.classList.toggle('has-new', flag);
    const text = n ? n + ' new' : state.xNewPill ? 'New' : '';
    const label = refreshBtn.querySelector('.xmc-newn');
    if (label.textContent !== text) label.textContent = text;
    refreshBtn.title = n ? `${n} new posts \u2014 click to show them` : state.xNewPill ? 'There are new posts \u2014 click to load them' : 'Refresh';
  }
  // X shows its own "See new posts" pill (on its hidden page) when its check finds new posts; that counts too
  function findNewPostsPill() {
    const col = mainCol();
    const el = col && col.querySelector(':scope > div > div:first-child > div[style^="transform"]');
    const text = el ? el.textContent.trim() : '';
    return text && text.length < 80 ? el : null;
  }
  // X only checks for new posts while its page sits at the top. The loader keeps the hidden page deep, so while you are reading
  // the top of the feed and nothing needs loading, put it back at the top.
  function parkAtTop(f) {
    if (!f || where() !== 'home' || state.peek || state.posting || Date.now() < state.proxyUntil || state.waitingPage) return;
    if (window.scrollY < 400 || Date.now() - lastScrollAt < 3000 || Date.now() - (state.parkedAt || 0) < 30000) return;
    if (scroller.scrollTop > scroller.clientHeight * 1.5) return; // reading deeper down: the loader may need the page where it is
    if (!f.exhausted && f.items.length - view.upto <= 30) return;
    state.parkedAt = Date.now();
    window.scrollTo(0, 0);
  }
  // Laying the columns out again moves every post into new columns, and a video that is moved leaves full screen: so while one is in full
  // screen (or has just been pressed, the window not yet full), a change of width waits. The window growing to the whole screen is
  // exactly such a change.
  let lastVideoPress = 0, layoutCatchUp = 0;
  document.addEventListener('pointerdown', (e) => { if (e.target.closest && e.target.closest('video')) lastVideoPress = Date.now(); }, true);
  const layoutHeld = () => !!document.fullscreenElement || Date.now() - lastVideoPress < 2500;
  function relayoutIfNeeded() {
    clearTimeout(layoutCatchUp);
    if (root.hidden || document.documentElement.classList.contains('xmc-panelanim') || colCount() === columns.length) return; // (not while a side panel is sliding: the posts are laid out once, when it has stopped)
    if (layoutHeld()) { layoutCatchUp = setTimeout(relayoutIfNeeded, 600); return; }
    relayout();
  }
  new ResizeObserver(relayoutIfNeeded).observe(scroller);

  // ---------- keys that scroll the page behind the columns ----------
  // Vimium (j, k, d, u, gg, G) scrolls the element last clicked, or the whole page when that is not inside something that scrolls: before any
  // click, or after one on the menu or the top bar, that is X's own page, hidden behind the columns, and nothing seems to happen. So when a
  // plain key has just been pressed and X's page moves that nobody here moved, the columns move by the same amount and X's page goes back
  // where it was. (Only letters, Space and the paging keys count: Esc closes a post, and X scrolls its own page back when we go back.)
  // X's page is also kept a little way from its top and bottom while it is idle, or "up" and "back to the top" would have no room to move.
  let ownScrollAt = 0, keyAt = 0, hiddenY = window.scrollY;
  const nativeScrollTo = window.scrollTo.bind(window), nativeScrollBy = window.scrollBy.bind(window);
  window.scrollTo = (...a) => { ownScrollAt = Date.now(); return nativeScrollTo(...a); }; // (what this script does to X's page is not a key's doing)
  window.scrollBy = (...a) => { ownScrollAt = Date.now(); return nativeScrollBy(...a); };
  window.addEventListener('keydown', (e) => { // (on the window, as the keys' own handler: a letter kept from X's page stops at the window, and must still count here)
    const t = e.target, editable = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''));
    if (e.isTrusted && !editable && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || /^(PageUp|PageDown|Home|End)$/.test(e.key))) keyAt = Date.now();
  }, true);
  function followHiddenPage() {
    if (retired) return;
    const y = window.scrollY, dy = y - hiddenY, now = Date.now();
    if (!dy) return;
    const keyed = now - keyAt < 700 && now - ownScrollAt > 60 && state.shown && !root.hidden && !state.peek && !state.posting && now - (state.lastPeekEnd || 0) > 1500 && !document.getElementById('xmc-lightbox');
    if (!keyed) { hiddenY = y; return; }
    const target = postView ? postView.side : scroller; // (with a post open, the keys are for its comments)
    if (target && target.scrollHeight > target.clientHeight) {
      const jump = Math.abs(dy) > innerHeight * 1.2; // gg and G go the whole way: so do the columns
      if (jump && y <= 60) target.scrollTop = 0;
      else if (jump && y >= document.documentElement.scrollHeight - innerHeight - 60) target.scrollTop = target.scrollHeight;
      else target.scrollTop += dy;
      traceOnce('keys', 'a key scrolled the page behind the columns by ' + Math.round(dy) + ': the columns moved instead', 20000);
    }
    nativeScrollTo(0, hiddenY); // (X's page goes back: hiddenY is left as it was, so that this scroll comes out as no change)
  }
  // Firefox moves a page whose root is overflow:hidden (X's is, under the columns) without firing a scroll event on it, so Vimium's keys would
  // do nothing there: the page's position is looked at as well, a few times a second (a read of scrollY, nothing more).
  window.addEventListener('scroll', followHiddenPage, { passive: true });
  setInterval(() => { if (!document.hidden) followHiddenPage(); }, 50);
  function keepHiddenPageRoom() {
    if (!state.shown || root.hidden || state.peek || state.posting || document.hidden || postView) return;
    const now = Date.now();
    if (now - ownScrollAt < 2000 || now - keyAt < 2000 || now - (state.lastPeekEnd || 0) < 2000) return;
    const max = document.documentElement.scrollHeight - innerHeight;
    if (max < 300) return; // (too short to give room both ways)
    const y = window.scrollY, want = Math.max(60, Math.min(max - 60, y));
    if (Math.abs(want - y) > 1) { window.scrollTo(0, want); hiddenY = want; }
  }

  // Refresh only ever happens when you press the button.
  function refresh() {
    const f = activeFeed();
    if (f && f.pending.length) { applyPending(f); return; }
    state.refreshing = { until: Date.now() + 8000 };
    state.proxyUntil = Date.now() + 8000;
    window.scrollTo(0, 0);
    const home = document.querySelector('[data-testid="AppTabBar_Home_Link"]');
    const tab = realTabs()[state.sel];
    if (where() === 'home' && home) fire(home); else if (tab) fire(tab); else if (home) fire(home);
    toast('Refreshing…');
    setTimeout(() => {
      if (state.refreshing) { state.refreshing = null; toast('Nothing new right now.'); }
    }, 8000);
  }

  // ---------- loading more ----------
  // X asks for the next page when its (hidden) list has been scrolled to the end, and it draws every screen it is
  // scrolled to, which takes it a moment. So don't pass through each screen: go most of the way in one move (like
  // dragging the scrollbar), then scroll the last couple of screens like a person. If X still doesn't answer,
  // nudge it; if that doesn't work either, switch to walking the whole way for the rest of the session.
  // Someone stepping through posts in a panel is always the next post's comments away from a visit to X's page, and the feed can only be given
  // more while no visit is on: near the end of what is loaded the feed goes first (comments wait up to four seconds for it, or until it has answered).
  const viewFeed = () => state.feeds.get(view.feedKey) || null; // (the one the columns show: activeFeed() is by the address, which is a post's while X's page is away on a visit)
  function wantMoreIfNear(t) {
    const f = viewFeed();
    if (!f || f.exhausted || view.caughtUp) return;
    const i = view.cards.indexOf(t);
    if (i < 0 || view.cards.length - 1 - i >= 10) return;
    wantMore(f);
  }
  // (done when more posts are drawn or loaded, or after four seconds)
  function wantMore(f) { state.moreUntil = Date.now() + 4000; state.moreBase = view.cards.length + f.items.length; }
  function moreWanted() { const f = viewFeed(); return !!f && Date.now() < (state.moreUntil || 0) && view.cards.length + f.items.length <= state.moreBase && !f.exhausted; }
  // When a timeline request fails X stops asking and shows "Something went wrong" with a Retry button, which a person presses. After a quiet
  // while (and not before a rate limit's own reset), the same button is pressed here: the hidden page is the only one that has it. English only,
  // like X's other words here. Not seen on real X: the wording and the markup of that button are from memory.
  const RETRY_WORD = /^\s*retry\s*$/i;
  function pressXRetry() {
    const fl = state.fail, now = Date.now();
    if (!fl || !state.shown || document.hidden || state.peek || state.posting) return;
    if (now - fl.at < (state.retryAfter || 20000) || now - fl.at > 180000 || now - (state.retryPressAt || 0) < 30000) return;
    if (fl.reset && fl.reset * 1000 > now) return; // a rate limit: not before it ends
    const col = mainCol();
    const btn = col && [...col.querySelectorAll('[role="button"], button')].find((b) => RETRY_WORD.test(b.textContent || '') && !b.closest('#xmc-root'));
    if (!btn) return;
    state.retryPressAt = now;
    trace('x-retry', 'pressed X\u2019s Retry ' + Math.round((now - fl.at) / 1000) + ' s after a ' + fl.status);
    fire(btn);
  }
  function pump() {
    if (Date.now() < state.proxyUntil) return;
    if (settings.disableHome && where() === 'home') return;
    const f = activeFeed();
    if (!f || f.exhausted || view.caughtUp) return;
    const fnd = findCtx(), held = !!fnd && !fnd.deep; // a search or narrowing is on: more is loaded only when asked (Read older), or for a panel being stepped through
    const all = loadingAll(f);
    if (held && !postView && !all) return;
    const wide = Math.max(1, Math.min(2, columns.length / 3)); // (five columns go through posts faster than three: as many screens, not as many posts)
    const ahead = (Date.now() - lastScrollAt < 4000 ? 120 : 90) * wide; // scrolling: keep about six pages waiting; reading: four or five
    if (!all && f.items.length - view.upto > (moreWanted() ? 400 : ahead)) return; // plenty already waiting to be drawn (unless something asked for more: a page's grid, stepping near the end)
    // Not in the middle of a flick, while there is plenty to draw: every page X gets, it draws in its own hidden list, and the browser does nothing else for that long
    if (!all && !moreWanted() && Date.now() - lastScrollAt < 250 && f.items.length - view.upto > 60 * wide) return;
    const need = all || !!(fnd && fnd.deep) || moreWanted() || (!held && scroller.scrollTop + scroller.clientHeight > contentBottom() - innerHeight * 8);
    if (!need) return;
    const now = Date.now();
    const doc = document.documentElement;
    const left = doc.scrollHeight - (window.scrollY + innerHeight); // how far X's list still goes below the hidden page
    if (left > 80) {
      if (now - (state.lastStep || 0) < 200) return; // space the moves out so each one registers as a scroll of its own
      state.lastStep = now;
      if (!state.walkOnly && left > innerHeight * 5) window.scrollTo(0, doc.scrollHeight - innerHeight * 4);
      else window.scrollBy(0, Math.min(innerHeight * 0.85, left));
      state.waitingPage = true; if (!state.waitSince) state.waitSince = now;
      state.lastJump = now;
      return;
    }
    // at the end of X's list: X should be fetching. If nothing arrives, wiggle the scroll to wake its end-marker
    if (!state.waitingPage) { state.waitingPage = true; if (!state.waitSince) state.waitSince = now; state.lastJump = now; f.misses = 0; return; }
    const gap = state.fail || f.misses >= 3 ? 15000 : 3500;
    if (now - state.lastJump < gap) return;
    if (f.retryOnce) { f.retryOnce = false; f.exhausted = true; state.waitingPage = false; state.waitSince = 0; return; } // you asked once; X really has nothing
    f.misses++;
    if (f.misses >= 4 && !state.fail) { // X has not answered four nudges in a row (and isn't refusing): this is the end of what it will send
      f.exhausted = true; state.waitingPage = false; state.waitSince = 0;
      return;
    }
    state.lastJump = now;
    if (f.misses === 2 && !state.walkOnly) { // the big move didn't convince X: go back up and walk down, a screen at a time
      state.walkOnly = true;
      window.scrollBy(0, -innerHeight * 6);
      xNote('walk', 'X ignored the big scroll; walking the whole way instead. ' + diag());
      return;
    }
    window.scrollBy(0, -innerHeight * 0.7);
    setTimeout(() => window.scrollTo(0, document.documentElement.scrollHeight), 180); // a timer, not a frame: frames stop in background tabs
    if (f.misses === 3 || f.misses % 10 === 0) xNote('no-more', 'X is not sending more posts. ' + diag());
  }
    // A private snapshot for when things stall (counts and request names only: no post text, no names, no cookies)
  function diagnostics() {
    const d = document.documentElement;
    return JSON.stringify({
      version: ext && ext.runtime.getManifest ? ext.runtime.getManifest().version : 'dev',
      page: location.pathname,
      off: whyOff(),
      layout: { recycledPosts: recycled, density: pageLayout().density, perPage: settings.perPageLayout, readHidden: view.hiddenSeen || 0, readRemembered: seenAll.size, caughtUp: !!view.caughtUp, domNodes: document.getElementsByTagName('*').length, columns: columns.length, shortestPx: Math.round(shortestBottom()), tallestPx: Math.round(Math.max(0, ...columns.map((c) => c.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + scroller.scrollTop))), drawn: view.upto, loaded: (activeFeed() || { items: [] }).items.length },
      hiddenPage: { scrollY: Math.round(window.scrollY), height: d.scrollHeight, viewport: innerHeight, postsMountedByX: articles().length },
      requestsSeen: state.seenOps,
      feeds: [...state.feeds.values()].map((f) => ({ name: f.key.split('|')[0] + (f.key.includes('#') ? '#' + f.key.split('#').pop() : ''), posts: f.items.length, flaggedSensitive: f.items.filter((t) => t.sensitive || (t.quoted && t.quoted.sensitive)).length, parkedNew: f.pending.length, exhausted: f.exhausted, misses: f.misses })),
      lastRefusal: state.fail, waitingForPage: state.waitingPage, secondsSinceAsked: Math.round((Date.now() - state.lastJump) / 1000), secondsWaiting: state.waitSince ? Math.round((Date.now() - state.waitSince) / 1000) : 0,
      theme: (() => { const c = document.querySelector('.xmc-card'); const ccs = c && getComputedStyle(c); const rcs = getComputedStyle(root); return { cardStyle: settings.cardStyle, seeThrough: root.classList.contains('xmc-seethru'), fg: rcs.getPropertyValue('--xmc-fg').trim(), bg: rcs.getPropertyValue('--xmc-bg').trim(), cardBg: ccs && ccs.backgroundColor, cardEdge: ccs && ccs.borderTopColor, bodyBg: getComputedStyle(document.body).backgroundColor, htmlBg: getComputedStyle(document.documentElement).backgroundColor }; })(),
      ageFlag: state.ageFlag || null,
      xTheme: (() => { try { return XMCSite.themeReport(); } catch { return null; } })(),
      features: featureReport(),
      trace: TRACE.slice(-120),
      headerButtons: (() => { try { const o = headerCopy && nativeHeader(headerCopy.handle); return o ? [...o.querySelectorAll('*')].map((n, i) => [i, n]).filter(([, n]) => n.matches('button, [role="button"], a[href]')).slice(0, 14).map(([i, n]) => ({ i, tag: n.tagName.toLowerCase(), testid: n.getAttribute('data-testid') || '', label: (n.getAttribute('aria-label') || '').slice(0, 24), text: (n.textContent || '').trim().slice(0, 20), href: (n.getAttribute('href') || '').slice(0, 30) })) : null; } catch { return null; } })(),
      log: { thisLoad: loadId, kept: !!settings.keepLog, earlier: earlierLog() }, // (from before this page load, and from other x.com tabs; the times are this computer's)
      commentTimes: state.commentTimes || [],
      commentFailures: state.commentFailures || [],
      commentsInProgress: state.peek ? state.peek.id : null, moreProbe: state.moreProbe || null, translateProbe: state.translateProbe || null, translateTimes: state.translateTimes || [], autoTranslate: state.autoXlate || null, popProbe: state.popProbe || null, panels: panelProbe(), keys: keysReport(), cachedConversations: state.details.size, tabMenuTrace: state.tabTrace || [], health: state.health.map((i) => i.key),
      tabs: { labels: realTabs().map((x) => tabText(x).slice(0, 20)), xSelected: realTabs().findIndex((x) => x.getAttribute('aria-selected') === 'true'), weThink: state.sel, homeInit: state.homeInit, awaiting: !!state.awaiting, dropdownTabs: [...state.menuTabs], picked: state.sub, onFeed: state.cur.key ? state.cur.key.split('|')[0] : null },
      floating: floatingReport(),
      corner: cornerReport(),
      mode: { walkOnly: !!state.walkOnly, tickMsAverage: Math.round(tickTimes.reduce((a, b) => a + b, 0) / Math.max(1, tickTimes.length)), tickMsWorst: Math.round(Math.max(0, ...tickTimes)) },
    }, null, 2);
  }
  // opens the project's issue page and copies the details to paste into it (nothing is sent anywhere by the extension itself)
  async function reportProblem() {
    if (typeof XMCMeta !== 'undefined' && XMCMeta.repo) window.open(XMCMeta.repo + '/issues/new/choose', '_blank', 'noopener');
    try { await navigator.clipboard.writeText(diagnostics()); toast('Details copied. Paste them into the report.'); } catch { console.log('[xmc] diagnostics', diagnostics()); toast('Couldn\u2019t copy; the details are in the browser console.'); }
  }
  // A file for whoever has to fix a change in X's pages: the shape of the last timelines X sent and the markup of the buttons this extension
  // presses, with the words, names and addresses taken out (src/sample.js). Nothing is sent; the file goes to the browser's downloads.
  function saveSample() {
    try {
      const ops = {};
      for (const [op, { url, body }] of rawByOp) {
        let j = XMCSample.sanitizeJson(body);
        const raw = JSON.stringify(j);
        if (raw.length > 600000) j = { truncated: true, note: 'over 600 kB: not kept' };
        ops[op] = { url, json: j };
      }
      const art = articles()[0], controls = {};
      if (art) {
        for (const k of ['like', 'repost', 'bookmark', 'reply', 'tweetText']) { const el = art.querySelector(XMCLogic.controlSel(k)); if (el) controls[k] = XMCSample.sanitizeMarkup(el.closest('[role="group"]') && k !== 'tweetText' ? el.closest('[role="group"]') : el); }
        try { const tc = translateControl(art); if (tc) controls.translate = XMCSample.sanitizeMarkup(tc); } catch { /* none on this post */ }
        controls.article = XMCSample.sanitizeMarkup(art).slice(0, 60000);
      }
      const tabs = document.querySelector('[data-testid="primaryColumn"] [role="tablist"]'); if (tabs) controls.tabs = XMCSample.sanitizeMarkup(tabs);
      const nav = pin.nav.el(); if (nav) { const home = nav.querySelector('a[href="/home"]'); if (home) controls.homeLink = XMCSample.sanitizeMarkup(home); const first = nav.querySelector('nav'); if (first) controls.nav = XMCSample.sanitizeMarkup(first).slice(0, 30000); }
      const sample = { kind: 'multi-column-for-x sample', version: featureReport().version, taken: new Date().toISOString().slice(0, 10), userAgent: navigator.userAgent, pageLang: document.documentElement.lang || '', ops, controls, probe: state.probe || null, features: feat.snapshot(), parse: XMCParse.stats };
      const blob = new Blob([JSON.stringify(sample, null, 1)], { type: 'application/json' });
      const a = h('a', { href: URL.createObjectURL(blob), download: 'multi-column-for-x-sample-' + sample.taken + '.json' });
      document.body.append(a); a.click(); a.remove();
      toast('Sample saved to your downloads (' + Object.keys(ops).length + ' timelines, ' + Object.keys(controls).length + ' pieces of markup). Send it with the report.');
      trace('sample', Object.keys(ops).join(',') + ' / ' + Object.keys(controls).join(','));
    } catch (err) { toast('Couldn’t make a sample: ' + String((err && err.message) || err).slice(0, 100)); }
  }
  async function copyDiagnostics() {
    try { await navigator.clipboard.writeText(diagnostics()); toast('Copied \u2014 paste it to whoever is helping you'); } catch { console.log('[xmc] diagnostics', diagnostics()); toast('Couldn\u2019t copy; it\u2019s in the browser console'); }
  }
  // a one-line snapshot for when things stall
  function diag() {
    const d = document.documentElement;
    return `hidden page ${Math.round(window.scrollY)}/${d.scrollHeight}px, X's list shows ${articles().length} posts, ` +
      `requests seen: ${JSON.stringify(state.seenOps)}` + (state.fail ? `, last refusal: ${state.fail.status}` : '');
  }

  // X's own copy of the timeline is hidden behind our columns but still alive, and X starts its videos (streaming and
  // decoding them for nothing). Keep them stopped.
  function stopHiddenVideos() {
    const col = mainCol();
    if (!col) return;
    for (const v of col.querySelectorAll('video')) { if (!v.paused) v.pause(); if (v.autoplay) v.autoplay = false; }
  }

  // ---------- driving X's real (hidden) page for actions ----------
  const mainCol = () => document.querySelector('[data-testid="primaryColumn"]');
  // a tab of a profile that X's own tab bar has (X adds one now and then: Reposts came after the list above was written), by its link
  function xHasTab(handle, seg) {
    const col = mainCol(), want = ('/' + handle + '/' + seg).toLowerCase();
    return !!col && [...col.querySelectorAll('[role="tablist"] a[href]')].some((a) => (a.getAttribute('href') || '').split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase() === want);
  }
  const idOfHref = (href) => { const m = /\/status\/(\d+)/.exec(href || ''); return m ? m[1] : null; };
  const articles = () => { const scope = mainCol() || document; namePosts(scope); return [...scope.querySelectorAll('article[data-testid="tweet"]')]; };
  const articleId = (a) => { const t = a.querySelector('a[href*="/status/"] time, a[data-xmc-time][href*="/status/"]'); return t ? idOfHref(t.closest('a').getAttribute('href')) : null; }; // (the new X's date link has no <time>: data-xmc-time, from namePosts)
  const findArticle = (id) => { const all = articles().filter((a) => articleId(a) === id); return all.find((a) => a.getClientRects().length) || all[0] || null; }; // (one that is on show, if X still has a stale copy)

  function fire(node) {
    const opts = { bubbles: true, cancelable: true, view: window, button: 0 };
    for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      node.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, opts));
    }
  }
  async function waitFor(fn, ms) {
    const end = Date.now() + ms;
    for (;;) {
      const v = fn();
      if (v || Date.now() > end) return v || null;
      await sleep(50);
    }
  }

  // Get X to mount a tweet: its list is virtual, so walk the hidden page towards the tweet's position a couple of
  // screens at a time (we know its index in the feed; the distance is corrected by looking at what is mounted).
  // Leaping instead of walking leaves X's measurements of the posts in between wrong.
  async function realArticle(t, budget) { // budget: give up after this many ms (visits then ask X's router instead of hunting on)
    state.proxyUntil = Date.now() + 20000;
    let art = findArticle(t.id);
    if (art) return art;
    const began = Date.now();
    const f = activeFeed();
    const idx = f ? f.index.get(t.id) : undefined; // (no feed for this page, a post's own page say: `f && …` gave null, which went on to read f.index and threw)
    if (idx === undefined) return null;
    for (let i = 0; i < 70 && !art; i++) {
      if (budget && Date.now() - began > budget) break;
      const here = articles().map((a) => f.index.get(articleId(a))).filter((n) => n !== undefined).sort((a, b) => a - b);
      let dy = here.length ? (idx - here[here.length >> 1]) * 520 : idx * 520 - window.scrollY;
      if (Math.abs(dy) < innerHeight * 0.5) dy = Math.sign(dy || 1) * innerHeight * 0.5;
      const hop = Math.min(innerHeight * 8, Math.max(innerHeight * 1.5, Math.abs(dy) * 0.7)); // far away: bigger steps (still steps, never one leap), small ones near the post
      window.scrollBy(0, Math.max(-hop, Math.min(hop, dy)));
      art = await waitFor(() => findArticle(t.id), 150); // as soon as X has drawn it, not after a fixed wait
    }
    if (art && !timeLinkOf(art, t.id)) await sleep(120); // (a post whose time stamp is already there needs no settling time)
    return art;
  }
  // realArticle keeps the loader away from X's page for up to 20s while it works; the moment the job is done, give it back
  // (this window used to stay shut for 20s after every like or bookmark, which is what made loading stall)
  const settleProxy = () => { state.proxyUntil = Date.now() + 800; };
  async function withReal(t, fn) {
    try {
      const art = await realArticle(t, 4000); // (a press is shown at once, so this can look longer than a comment visit does before it asks X's router)
      if (art) { return (await fn(art)) !== false; } // (a callback that returns false did not find what it presses)
      // a post that is not in X's list (one seen only as a quote, or one X has not drawn): its own page has the same buttons
      if (!t.url) return false;
      let done = false;
      await inQueue(() => visitPost(t, {}, {}, async ({ opened }) => {
        if (!opened) return;
        const page = await waitFor(() => findArticle(t.id), 6000);
        if (page) { const r = await fn(page); await sleep(500); done = r !== false; }
      }));
      return done;
    } finally { settleProxy(); }
  }
  const normHref = (s) => String(s || '').split('?')[0].toLowerCase();
  // the link on a post's time stamp, found by the post's number (exact), not by how X spells the handle
  const timeLinkOf = (art, id) => [...art.querySelectorAll('a[href]')].find((a) => idOfHref(a.getAttribute('href')) === id && (a.querySelector('time') || a.hasAttribute('data-xmc-time')));
  // a link to a post we already have opens in the panel; anything else (a profile, a post we haven't seen) in a new tab
  const quoteById = new Map(); // posts seen only as a quote inside another post: they open in the panel too
  const noteQuote = (q) => { if (q && q.id && q.author) { quoteById.delete(q.id); quoteById.set(q.id, q); while (quoteById.size > 400) quoteById.delete(quoteById.keys().next().value); } };
  function openHref(href, back) { // back: the post to come back to with Esc (from a panel), and the one before it
    const m = /^\/[^/]+\/status\/(\d+)\/?$/.exec(new URL(href, location.origin).pathname);
    const tw = m && (state.byId.get(m[1]) || quoteById.get(m[1]));
    if (tw && tw.author) { if (back && postView) openPostView(tw, true, false, { back }); else openPostView(tw); return true; }
    window.open(new URL(href, location.origin).href, '_blank', 'noopener');
    return false;
  }
  function openOnX(t) { if (settings.openIn === 'sametab') navigate(t.url, t); else window.open(new URL(t.url, location.origin).href, '_blank', 'noopener'); }
  async function navigate(href, t) {
    if (settings.openIn === 'view') { openHref(href); return; }
    if (settings.openIn === 'newtab') { window.open(new URL(href, location.origin).href, '_blank', 'noopener'); return; }
    if (t) {
      const art = await realArticle(t);
      const a = art && ([...art.querySelectorAll('a[href]')].find((x) => normHref(x.getAttribute('href')) === normHref(href))
        || (normHref(href) === normHref(t.url) ? timeLinkOf(art, t.id) : null));
      settleProxy();
      if (a) { fire(a); return; }
    }
    location.assign(href); // fallback: a normal page load
  }

  const togglePressed = new Map(); // post id|key -> when this script last pressed that toggle of X's
  async function toggleAction(t, key, onSel, offSel, countKey, quiet) {
    const want = !t.state[key];
    t.state[key] = want;
    if (countKey) t.counts[countKey] = Math.max(0, t.counts[countKey] + (want ? 1 : -1));
    updateActions(t);
    const kind = key === 'liked' ? 'like' : 'bookmark';
    let missing = false;
    const pk = t.id + '|' + key, recent = Date.now() - (togglePressed.get(pk) || 0) < 10000;
    const ok = await withReal(t, async (art) => {
      let b = art.querySelector(want ? onSel : offSel);
      // Pressed here a moment ago and X's button still shows what it was (seen on real X, 2026-12-13: bookmark, then un-bookmark 2 s later, and X's
      // button still said Bookmark, so nothing was pressed and the post stayed bookmarked): wait for X to catch up; on the new X the button is one
      // toggle (aria-pressed), so if it never does, it is pressed all the same
      if (!b && recent) {
        b = await waitFor(() => { const fresh = findArticle(t.id) || art; return fresh.querySelector(want ? onSel : offSel); }, 2500);
        if (!b && art.hasAttribute('data-xmc-post')) b = art.querySelector(want ? offSel : onSel);
      }
      if (b) { fire(b); togglePressed.set(pk, Date.now()); return true; }
      if (art.querySelector(want ? offSel : onSel)) return true; // X already shows it as wanted (liked on another device, say): nothing to press, and not a missing button
      missing = true; return false;
    });
    if (ok) featOk(kind);
    else if (missing) featFail(kind, 'not found on X\u2019s post: ' + (want ? onSel : offSel));
    if (!ok) {
      state.actionFails.push(Date.now());
      t.state[key] = !want;
      if (countKey) t.counts[countKey] = Math.max(0, t.counts[countKey] + (want ? -1 : 1));
      updateActions(t);
      toast(missing ? 'Couldn\u2019t find X\u2019s ' + (kind === 'like' ? 'Like' : 'Bookmark') + ' button on that post.' : 'Couldn’t reach that post just now — try again in a moment');
    } else if (key === 'bookmarked' && !quiet) toast(want ? 'Saved to bookmarks' : 'Removed from bookmarks', () => toggleAction(t, key, onSel, offSel, countKey, true));
  }
  async function repost(t, quote, quiet) {
    const doc = document.documentElement;
    if (!quote) doc.classList.add('xmc-acting'); // X's little repost menu is clicked for us; keep it from flashing
    try {
      let missing = '', barred = false;
      const ok = await withReal(t, async (art) => {
        const b = art.querySelector(XMCLogic.controlSel('repost'));
        if (!b) { missing = 'not found on X\u2019s post: ' + XMCLogic.controlSel('repost'); return false; }
        if (b.disabled || b.getAttribute('aria-disabled') === 'true') { barred = true; return false; } // (a protected account: X has no repost for it)
        fire(b);
        // X's little menu: in #layers on the old X; on the new X wherever it puts a [role=menu] (not seen: pressing Repost was not tried on real X,
        // so its items are taken by their words, else by place: Repost / Undo repost first, Quote second)
        const items = () => [...document.querySelectorAll('#layers [role="menuitem"], [role="menu"] [role="menuitem"]')].filter((m) => !m.closest('#xmc-root'));
        if (quote) {
          const item = await waitFor(() => items().find((m) => /quote/i.test(m.textContent)) || items()[1], 1500);
          if (item) fire(item); else { missing = 'X\u2019s repost menu did not offer Quote'; return false; }
        } else {
          const confirm = await waitFor(() => document.querySelector(XMCLogic.controlSel('repostConfirm'))
            || (!document.querySelector('header[role="banner"]') && (items().find((m) => /^\s*(undo )?repost\s*$/i.test(m.textContent)) || items().find((m) => !/quote/i.test(m.textContent)))), 1500);
          if (!confirm) { missing = 'X\u2019s repost menu did not offer Repost: ' + XMCLogic.controlSel('repostConfirm'); return false; }
          if (confirm) {
            fire(confirm);
            t.state.reposted = !t.state.reposted;
            t.counts.repost = Math.max(0, t.counts.repost + (t.state.reposted ? 1 : -1));
            updateActions(t);
            if (!quiet) toast(t.state.reposted ? 'Reposted' : 'Repost removed', () => repost(t, false, true));
          }
        }
      });
      if (ok) featOk('repost'); else if (missing) featFail('repost', missing);
      if (!ok && barred) { toast('X doesn\u2019t allow reposting this post.'); return; }
      if (!ok) { state.actionFails.push(Date.now()); toast(missing ? 'Couldn\u2019t find X\u2019s Repost button or menu on that post.' : 'Couldn’t reach that post just now — try again in a moment'); }
    } finally { setTimeout(() => doc.classList.remove('xmc-acting'), 500); }
  }

  // every history step back that we take ourselves is noted, so the Back button (the person's) can be told from them
  let ownBackAt = 0;
  // A rolling log of what the extension did and anything that looked wrong (X's own page showing through, things shifting), kept
  // for Copy diagnostics so a problem can be read from it without a recording. No post text, only ids and kinds of event.
  const TRACE = [], traceAt = Date.now(), traceSeen = {};
  // The same events are kept in the browser's own storage, so a problem is still there after a reload (a page that flickered and
  // then reloaded is otherwise forgotten). [time, page-load id, kind, info]; the newest 300 are kept, shared by every x.com tab.
  const loadId = Math.random().toString(36).slice(2, 5);
  let logTimer = 0;
  const validLog = (v) => (Array.isArray(v) ? v.filter((e) => Array.isArray(e) && typeof e[0] === 'number' && typeof e[2] === 'string') : []);
  function writeLog(list) {
    logCache = list;
    if (storage) storage.set({ [LOG_KEY]: list }).catch(() => {});
    else { try { localStorage.setItem('xmc.log', JSON.stringify(list)); } catch { /* private mode */ } }
  }
  function clearLog() {
    logPending = []; logCache = [];
    if (storage) storage.remove(LOG_KEY).catch(() => {});
    else { try { localStorage.removeItem('xmc.log'); } catch { /* private mode */ } }
  }
  async function flushLog(fast) { // fast: the page is going away, so there is no time to read the stored log first
    logTimer = 0;
    if (!logPending.length) return;
    const mine = logPending; logPending = [];
    if (!settings.keepLog) return;
    try {
      const base = fast === true ? logCache : validLog(storage ? (await storage.get(LOG_KEY))[LOG_KEY] : JSON.parse(localStorage.getItem('xmc.log') || '[]'));
      writeLog(base.concat(mine).slice(-LOG_MAX));
    } catch { /* storage unavailable */ }
  }
  function earlierLog() { // what was kept from before this page load (and from other x.com tabs), oldest first
    const p = (n) => String(n).padStart(2, '0');
    return logCache.filter((e) => e[1] !== loadId).slice(-150).map((e) => { const d = new Date(e[0]); return p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + ' ' + e[1] + ' ' + e[2] + (e[3] ? ' ' + e[3] : ''); });
  }
  function trace(kind, info) {
    const text = info === undefined ? '' : String(info).slice(0, 80);
    TRACE.push([Date.now() - traceAt, kind, text]);
    if (TRACE.length > 160) TRACE.shift();
    if (settings.keepLog) { logPending.push([Date.now(), loadId, kind, text]); if (!logTimer) logTimer = setTimeout(flushLog, 4000); }
  }
  // What the extension notices about X (it stopped sending, it ignored a scroll): for Copy diagnostics and the console, not Chrome's list of the
  // extension's errors (console.warn lands there, and these are not errors: the owner found a page of them, 2026-12-16)
  const xNote = (kind, msg) => { trace(kind, msg); console.info('[xmc] ' + msg); };
  const traceOnce = (kind, info, gapMs) => { const n = Date.now(); if (n - (traceSeen[kind] || 0) > (gapMs || 3000)) { traceSeen[kind] = n; trace(kind, info); } };
  trace('load', where() + ' v' + (ext ? ext.runtime.getManifest().version : '?'));
  window.addEventListener('pagehide', () => { trace('pagehide'); flushLog(true); });
  document.addEventListener('visibilitychange', () => { trace('tab', document.visibilityState); if (document.visibilityState === 'hidden') flushLog(true); });
  window.addEventListener('error', (e) => traceOnce('error', (e.message || '') + ' ' + String(e.filename || '').split('/').pop() + ':' + e.lineno, 20000));
  window.addEventListener('unhandledrejection', (e) => traceOnce('rejection', e.reason && e.reason.message ? e.reason.message : String(e.reason), 20000));
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput && e.value > 0.02) trace('layout-shift', e.value.toFixed(3) + ' ' + (e.sources || []).slice(0, 2).map((x) => x.node && (x.node.id || String(x.node.className).slice(0, 24) || x.node.nodeName)).join(' | ')); }).observe({ type: 'layout-shift', buffered: false }); } catch { /* not supported */ }
  let routerPoke = false;
  const ownBacks = []; // when each Back we pressed ourselves was pressed; the browser may take seconds to answer (Zen does)
  function stepBack() { ownBackAt = Date.now(); ownBacks.push(ownBackAt); trace('back', 'ours, on a ' + where() + ' page'); window.history.back(); }

  // ---------- comments ----------
  // X only sends a post's replies when its own page is opened. So we open that page on X's hidden side (nothing
  // changes on screen: our columns stay put), read the conversation as it arrives, and go straight back.
  const onPostPage = () => /\/status\/\d+/.test(location.pathname);
  // resolves to {data} or {why}: the reason is shown to the person (and tells me what X did)
  // Only one post can be open on X's hidden side at a time, so comments asked for together are fetched one after the
  // other (each panel opens at once and fills in as its turn comes), instead of refusing all but the first.
  let replyQueue = Promise.resolve();
  let repliesWaiting = 0;
  // The comments are handed over the moment they arrive; the hidden page then steps back (which the browser may take seconds to
  // do) while you are already reading them. One request per post: asking again while it is on its way waits for that same answer.
  const repliesInflight = new Map();
  const repliesWanters = new Map(); // post id -> the `wanted` checks of everyone waiting on that request
  function loadReplies(t, opts) {
    opts = opts || {};
    const cached = state.details.get(t.id);
    if (cached) return Promise.resolve({ data: cached });
    if (repliesInflight.has(t.id)) { const ws = repliesWanters.get(t.id); if (ws) ws.push(opts.wanted || (() => true)); return repliesInflight.get(t.id); } // (a panel closed and opened again asks for the same post: the one request is for whoever still wants it)
    const wanters = [opts.wanted || (() => true)];
    repliesWanters.set(t.id, wanters);
    repliesWaiting++;
    const asked = Date.now();
    let early;
    const earlyP = new Promise((resolve) => { early = resolve; });
    const run = replyQueue.then(async () => {
      repliesWaiting--;
      const again = state.details.get(t.id); // an earlier request for the same post may have fetched it meanwhile
      if (again) { settleXlate(t.id, null); return { data: again }; }
      if (!wanters.some((w) => w())) { settleXlate(t.id, null); return { why: 'Closed before it loaded.' }; }
      if (moreWanted()) await waitFor(() => !moreWanted(), 4000); // (the feed's turn: see wantMoreIfNear)
      if (!wanters.some((w) => w())) { settleXlate(t.id, null); return { why: 'Closed before it loaded.' }; }
      if (opts.onStart) opts.onStart();
      await waitFor(() => !state.posting, 15000);
      try { return await fetchReplies(t, Object.assign({}, opts, { early, asked })); } catch (err) {
        console.warn('[xmc] comments failed', err);
        return { why: 'Something went wrong while loading this (' + ((err && err.message) || err) + ').' };
      }
    });
    replyQueue = run.catch(() => {});
    const answer = Promise.race([earlyP, run]);
    repliesInflight.set(t.id, answer);
    run.catch(() => {}).then(() => { if (repliesInflight.get(t.id) === answer) { repliesInflight.delete(t.id); repliesWanters.delete(t.id); } });
    return answer;
  }
  // Opens a post's page on X's hidden side, runs body() there, and steps back (all in one place: the finding, the pressing, the
  // recovery when X ignores a press, and the way out). body gets { before, how } and returns what the caller wants.
  async function visitPost(t, opts, keep, body) {
    trace('visit', 'start ' + t.id + (opts.background ? ' (background)' : '') + (keep ? ' (more)' : ''));
    let why = '', how = 'link';
    const T = { start: Date.now() }; // where the time goes, for Copy diagnostics: waiting in line, finding the post, X opening it, X's answer
    state.peek = { id: t.id, replies: keep || null, page: 0 };
    state.proxyUntil = Date.now() + 40000;
    freezeSidebar();
    try {
      let art = await realArticle(t, 1500); // X's list is virtual and does not always draw a post far down it: after a few seconds, ask X's router instead
      T.found = Date.now();
      if (!art) why = 'post not on X’s side';
      const before = location.pathname;
      const opened = () => location.pathname !== before || (state.peek && state.peek.replies && !keep);
      // Press the post's link; X's list swaps its elements as the hidden page scrolls, so the link is found afresh each time.
      let pressed = null;
      for (let attempt = 0; art && attempt < 2 && !opened(); attempt++) {
        if (attempt) { art = findArticle(t.id) || await realArticle(t, 1500); if (!art) break; }
        const link = timeLinkOf(art, t.id);
        if (!link) { why = 'no link on the post'; continue; }
        if (link === pressed) break; // the very same link, already pressed twice: pressing it again would change nothing
        pressed = link;
        why = '';
        fire(link);
        await waitFor(opened, 1800);
        if (!opened()) { link.click(); await waitFor(opened, 1200); } // a plain click as a second try
      }
      if (!opened()) { // last resort (and the way for a post X has not drawn): ask X's own router to go there
        try {
          window.history.pushState(null, '', t.url);
          routerPoke = true; // (our own popstate listener must not take this one for you pressing Back)
          try { window.dispatchEvent(new PopStateEvent('popstate', { state: null })); } finally { routerPoke = false; }
          await waitFor(() => (keep ? onPostPage() : state.peek && state.peek.replies), 3500);
          how = 'router';
        } catch { /* ignore */ }
      }
      T.opened = Date.now();
      return await body({ before, how, why, T, opened: location.pathname !== before });
    } finally {
      if (onPostPage() && idOfHref(location.pathname) === t.id) { // still the page we opened (not one you've since gone to yourself)
        stepBack();
        await waitFor(() => !onPostPage(), 3500);
        if (onPostPage() && idOfHref(location.pathname) === t.id && window.history.state && window.history.state.xmcView) { stepBack(); await waitFor(() => !onPostPage(), 3500); } // our own entry is what is left on the post's page: one more step, rather than leave X's post page showing
      }
      state.peek = null;
      trace('visit', 'end ' + t.id);
      state.lastPeekEnd = Date.now();
      state.proxyUntil = Date.now() + 1500;
    }
  }
  async function fetchReplies(t, opts) {
    opts = opts || {};
    try { return await fetchRepliesVisit(t, opts); } finally { settleXlate(t.id, null); } // (a translation that was waiting for this visit and was not served goes on its own)
  }
  async function fetchRepliesVisit(t, opts) {
    return visitPost(t, opts, null, async ({ before, how, why, T, opened }) => {
      const got = await waitFor(() => state.peek && state.peek.replies, opened ? 9000 : 1500); // (if X never left the timeline there is nothing more to wait for)
      if (got) {
        T.data = Date.now();
        (state.commentTimes = state.commentTimes || []).push({ queueMs: T.start - (opts.asked || T.start), findMs: T.found - T.start, openMs: T.opened - T.found, answerMs: T.data - T.opened, totalMs: T.data - (opts.asked || T.start), how, background: !!opts.background });
        if (state.commentTimes.length > 12) state.commentTimes.shift();
        if (opts.early) opts.early({ data: got });
        if (xlateWaiting.has(t.id)) { // its translation was asked for while the comments were on their way: done here, on the page that is already open
          if (translations.has(t.id)) settleXlate(t.id, { ok: true, ...translations.get(t.id) });
          else { const w = xlateWaiting.get(t.id); xlateWaiting.delete(t.id); const art = findArticle(t.id); w.resolve(art ? await translateHere(t, art, null, w.lap, w.T0) : null); }
        }
        return { data: got };
      }
      (state.commentFailures = state.commentFailures || []).push({ id: t.id, how, why, pageOpened: opened, sawDetail: !!(state.seenOps && state.seenOps.TweetDetail), background: !!opts.background, ms: Date.now() - T.start });
      if (state.commentFailures.length > 8) state.commentFailures.shift();
      trace('visit', 'FAILED ' + t.id + ' ' + (why || (opened ? 'no comments came' : 'X did not open the post')));
      if (state.detailFail && Date.now() - state.detailFail.at < 60000) return { why: 'X is limiting how fast comments can be loaded (error ' + state.detailFail.status + '). Try again in a few minutes.' };
      return { why: opened
        ? 'X opened the post but sent no comments. Requests seen: ' + Object.keys(state.seenOps).join(', ')
        : 'X didn’t open the post when asked to.' };
    });
  }
  // The next page of a post's comments: X sends one more page of them when its own post page is scrolled down, so the hidden
  // page is taken to the post and scrolled, in steps, until a page arrives (merged into state.details by onResponse).
  const moreInflight = new Map();
  // X no longer sends the next comments just because its page is scrolled: at the foot of the conversation it puts a button
  // ("See all comments" and the like). It is found by its place (the last cells of the conversation: no post in it, one button, a few
  // words), not by its wording, so it works in any interface language; what it says is kept in the diagnostics.
  function showMoreCell() {
    let cells = [...document.querySelectorAll('[data-testid="cellInnerDiv"]')];
    if (!cells.length) cells = [...document.querySelectorAll('main ul > li')]; // (the new X, seen 2026-12-13: the conversation is a ul of li[data-index], no test ids)
    state.moreProbe = cells.slice(-4).map((c) => (c.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 40));
    for (let i = cells.length - 1; i >= 0 && i >= cells.length - 4; i--) {
      const c = cells[i];
      if (c.querySelector('article, [role="article"], [data-testid="UserCell"], a[href], input, textarea')) continue;
      const btns = [...c.querySelectorAll('[role="button"], button')];
      const txt = (c.innerText || '').trim();
      if (btns.length === 1 && txt.length >= 4 && txt.length <= 60 && !/spam|offensive|abusive|muted|blocked|sensitive/i.test(txt)) return { btn: btns[0], txt }; // (never the buttons that show what X has hidden)
    }
    return null;
  }
  function loadMoreReplies(t) {
    const d = state.details.get(t.id);
    if (!d || !d.more) return Promise.resolve({ added: [], more: false });
    if (moreInflight.has(t.id)) return moreInflight.get(t.id);
    const had = d.replies.length;
    const run = inQueue(() => visitPost(t, {}, d, async ({ opened }) => {
      if (!opened) return { why: 'X didn’t open the post.' };
      const end = Date.now() + 6000; // X sends the first page again, then the later ones: scroll on until one with new comments comes
      let top = 0;
      const pressed = new Set();
      while (Date.now() < end && state.peek && !state.peek.fresh && !repliesWaiting && pagers.has(t.id)) { // (gives way if another post's comments are waiting, or the panel has gone)
        top = Math.min(top + innerHeight * 1.2, document.documentElement.scrollHeight);
        window.scrollTo(0, top);
        await sleep(250);
        if (top >= document.documentElement.scrollHeight - innerHeight) { // at the foot: X's own button for the rest, if it has put one there
          window.scrollTo(0, document.documentElement.scrollHeight); top = 0; await sleep(400);
          const cell = showMoreCell();
          if (cell && !pressed.has(cell.txt)) { pressed.add(cell.txt); trace('more', 'pressed X’s “' + cell.txt + '”'); fire(cell.btn); await sleep(400); }
        }
      }
      return state.peek && state.peek.fresh ? { ok: true } : { why: 'X sent no more comments.' };
    })).then((res) => {
      const now = state.details.get(t.id);
      return { ok: !!(res && res.ok), added: now ? now.replies.slice(had) : [], more: !!(now && now.more && res && res.ok), why: res && res.why };
    }).finally(() => moreInflight.delete(t.id));
    moreInflight.set(t.id, run);
    return run;
  }
  function renderReply(r, t, panel) {
    const text = h('div', { className: 'xmc-text' }, renderSegs(r.segs));
    for (const a of text.querySelectorAll('a.xmc-nav')) { a.classList.remove('xmc-nav'); a.target = '_blank'; a.rel = 'noopener'; }
    const pics = r.media.filter((m) => m.type === 'photo');
    const photos = r.media.slice(0, 2).map((m) => {
      const a = h('a', { href: photoUrl(m.thumb, 'large'), target: '_blank', rel: 'noopener', 'aria-label': 'Open the picture' },
        h('img', { className: 'xmc-rmedia', src: photoUrl(m.thumb, 'small'), alt: '', loading: 'lazy', style: m.w > 0 && m.h > 0 ? '--ar:' + (m.w / m.h).toFixed(4) : '' })); // (its shape is set from the picture's size, so nothing moves when it arrives and it is never stretched)
      const at = pics.indexOf(m);
      a.addEventListener('click', (e) => { if (at < 0 || a.closest('.sensitive') || e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); e.stopPropagation(); openLightbox(r, at); });
      return a;
    });
    const likeBtn = h('button', { className: 'xmc-ract xmc-rlike', type: 'button', title: 'Like' }, icon('like'), h('span', { className: 'xmc-n' }));
    const replyBtn = h('button', { className: 'xmc-ract xmc-rreply', type: 'button', title: 'Reply to this comment' }, icon('reply'), h('span', { textContent: 'Reply' }));
    const markBtn = h('button', { className: 'xmc-ract xmc-rmark', type: 'button', title: 'Bookmark' }, icon('bookmark'), h('span', { className: 'xmc-n' }));
    const linkBtn = h('button', { className: 'xmc-ract xmc-rlink', type: 'button', title: 'Copy link' }, icon('link'));
    const slot = h('div', { className: 'xmc-rslot' });
    const paintLike = () => { likeBtn.classList.toggle('on', !!r.state.liked); likeBtn.querySelector('.xmc-n').textContent = r.counts.like ? fmt(r.counts.like) : ''; };
    const paintMark = () => { markBtn.classList.toggle('on', !!r.state.bookmarked); markBtn.querySelector('.xmc-n').textContent = r.counts.bookmark ? fmt(r.counts.bookmark) : ''; };
    paintLike(); paintMark();
    likeBtn.addEventListener('click', () => likeComment(t, r, paintLike));
    markBtn.addEventListener('click', () => bookmarkComment(t, r, paintMark));
    linkBtn.addEventListener('click', () => copyLink(r));
    replyBtn.addEventListener('click', () => {
      if (slot.firstChild) { slot.replaceChildren(); return; }
      const c = renderComposer(panel, t, r);
      slot.append(c);
      c.querySelector('textarea').focus();
    });
    const xl = needsTranslation(r) && r.segs.length ? h('button', { className: 'xmc-translate', type: 'button', textContent: 'Translate post', title: 'Translates it here, using X\u2019s own translation' }) : null;
    const medias = photos.length ? h('div', { className: 'xmc-rmedias' + (r.sensitive ? ' sensitive' : '') }, ...photos) : null;
    if (medias && r.sensitive) medias.append(h('button', { className: 'xmc-reveal', type: 'button', textContent: 'Sensitive content \u2014 click to view', onclick: (e) => { e.stopPropagation(); medias.classList.remove('sensitive'); e.currentTarget.remove(); } }));
    const item = h('div', { className: 'xmc-ritem d' + (r.depth || 0) },
      h('a', { className: 'xmc-ravatar', href: '/' + r.author.handle, target: '_blank', rel: 'noopener', tabIndex: -1, 'aria-hidden': 'true' }, h('img', { src: r.author.avatar, alt: '', loading: 'lazy' })),
      h('div', { className: 'xmc-rbody' },
        h('div', { className: 'xmc-rtop' },
          h('a', { className: 'xmc-name', href: '/' + r.author.handle, target: '_blank', rel: 'noopener', textContent: r.author.name }), badge(r.author),
          h('span', { className: 'xmc-dim', textContent: ' @' + r.author.handle + ' \u00b7 ' }), h('a', { className: 'xmc-dim xmc-rtime', href: new URL(r.url, location.origin).href, target: '_blank', rel: 'noopener', title: 'Open this comment on X', textContent: relTime(r.createdAt) })),
        text,
        xl,
        medias,
        h('div', { className: 'xmc-ractions' }, likeBtn, replyBtn, markBtn, linkBtn, r.counts.views ? h('span', { className: 'xmc-dim xmc-rviews', textContent: fmt(r.counts.views) + ' views' }) : null),
        slot));
    if (xl) wireTranslate(xl, text, r, t);
    // pressing the comment itself (not a link, button or box in it) opens it in the panel: its picture large, its replies beside it
    item.querySelector('.xmc-rbody').addEventListener('click', (e) => {
      if (e.target.closest('a, button, textarea, video, .xmc-rslot, .xmc-reveal') || (window.getSelection && String(window.getSelection()).length)) return;
      e.stopPropagation();
      openPostView(r, true, false, { parent: t }); // Back and Esc return to the post, whichever comment this is
    });
    return item;
  }
  const SORTS = [['relevant', 'Relevant'], ['recent', 'Recent'], ['likes', 'Most liked']];
  function fillReplies(panel, t, res, focal) {
    panel.replaceChildren();
    const d = res && res.data;
    const list = d ? XMCLogic.sortReplies(d.replies.filter((r) => !(settings.nsfw === 'hide' && r.sensitive)), settings.commentSort) : [];
    const sortSel = h('select', { className: 'xmc-rsort', title: 'Order comments' },
      ...SORTS.map(([v, l]) => h('option', { value: v, textContent: l, selected: settings.commentSort === v })));
    sortSel.addEventListener('change', () => { settings.commentSort = sortSel.value; save(); fillReplies(panel, t, res, focal); });
    panel.append(h('div', { className: 'xmc-rhead' },
      h('b', { textContent: list.length ? (focal ? 'Replies' : 'Comments') : d ? (focal ? 'No replies shown yet' : 'No comments yet') : 'Couldn’t load comments' }),
      list.length > 1 ? sortSel : null,
      h('button', { className: 'xmc-rclose', type: 'button', title: 'Close comments' }, icon('close'))));
    panel.append(focal ? renderComposer(panel, t, focal, () => {}) : renderComposer(panel, t));
    for (const r of list) panel.append(renderReply(r, t, panel));
    if (!d) {
      panel.append(h('div', { className: 'xmc-dim xmc-rempty', textContent: (res && res.why) || 'Try again in a moment.' }));
      panel.append(h('div', { className: 'xmc-rfoot' }, btn('Try again', '', () => reloadComments(panel, t), 'xmc-rbtn'), btn('Report a problem', '', () => reportProblem(), 'xmc-rbtn')));
    }
    const foot = h('div', { className: 'xmc-rfoot', hidden: true }); // (where the "loading more" line goes)
    panel.append(foot);
    // X says a post has this many replies (direct ones): once that many are here there is nothing to wait for, whatever its cursor says
    if (d && d.more && !focal && !(t.counts.reply && d.replies.filter((x) => !(x.depth > 0)).length >= t.counts.reply)) pageComments(panel, t, foot);
  }
  // More comments as you scroll down: when the end of the list comes into view the next page is fetched (see loadMoreReplies) and
  // added below, without disturbing where you are. Whatever has been merged into the stored conversation and is not drawn yet is
  // drawn, whenever it arrived (X may send a further page of its own accord while the hidden page is still on its way back).
  const pagers = new Map(), waitingPages = new Map();
  function pageComments(panel, t, foot) {
    const note = () => [spinner(), h('span', { textContent: ' Loading more comments…' })];
    const sent = h('div', { className: 'xmc-rmore' }, ...note());
    panel.insertBefore(sent, foot);
    let busy = false, shown = (state.details.get(t.id) || { replies: [] }).replies.length, io = null;
    const finish = () => { if (io) io.disconnect(); sent.remove(); pagers.delete(t.id); };
    const flush = () => {
      const cur = state.details.get(t.id);
      if (!sent.isConnected || !cur) { finish(); return null; }
      for (const r of cur.replies.slice(shown)) if (!(settings.nsfw === 'hide' && r.sensitive)) sent.before(renderReply(r, t, panel));
      shown = cur.replies.length;
      return cur;
    };
    pagers.set(t.id, () => { const cur = flush(); if (cur && !cur.more && !busy) finish(); });
    const more = async () => {
      if (busy) return;
      if (!sent.isConnected) { finish(); return; }
      busy = true;
      sent.replaceChildren(...note());
      const res = await loadMoreReplies(t);
      busy = false;
      const cur = flush();
      if (!cur) return;
      if (!cur.more) { finish(); return; }
      if (!res.ok) { // X sent nothing this time: say so, and offer the rest where X keeps it
        if (io) io.disconnect();
        sent.replaceChildren(h('span', { className: 'xmc-dim', textContent: 'That is all X sends here. ' }), btn('See all comments on X', '', () => openOnX(t), 'xmc-rbtn'), btn('Try again', '', () => { sent.replaceChildren(...note()); io.observe(sent); more(); }, 'xmc-rbtn'));
        return;
      }
      io.unobserve(sent); io.observe(sent); // still more: asked again if the end is still in view
    };
    io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) more(); }, { root: panel.closest('.xmc-vside'), rootMargin: '0px 0px 500px 0px' });
    io.observe(sent);
  }

  // Posting a comment from here: X's own reply box is opened out of sight, the text is typed into it and Send
  // is pressed, exactly as you would. If any step fails, X's reply box is left open for you to finish.
  // the part both kinds of reply share: press Reply on a (real) post, type, press Send
  // Pictures, a GIF or a video are handed to the file input X's own reply box has (as if chosen there); X then uploads them, and its Reply button
  // comes on only when it has them all (a moment is given for it to go off first), so the button is waited for, and for it to stay on.
  // X's reply box once it is open: the old X's (test ids) or the new X's (read 2026-12-13: a dialog `[role=dialog][data-composer]` in a Base UI portal, with a
  // plain textarea, a file input and a Reply button with no test id or label that is `disabled` until there is something to send; on a post's own page the
  // same box is also under the post). Words are not used to find it, so it works in any language.
  function replyBox(art) {
    const old = document.querySelector('[data-testid="tweetTextarea_0"]');
    if (old) return { editor: old, scope: old.closest('[role="dialog"]') || document, old: true };
    const dlg = [...document.querySelectorAll('[role="dialog"]')].reverse().find((d) => !d.closest('#xmc-root') && d.querySelector('textarea'));
    if (dlg) return { editor: dlg.querySelector('textarea'), scope: dlg };
    const inline = art && art.isConnected && art.querySelector('textarea');
    if (!inline) return null;
    let scope = inline;
    while (scope.parentElement && scope !== art && !scope.querySelector('input[type="file"]')) scope = scope.parentElement;
    return { editor: inline, scope, inline: true };
  }
  const sendButtonIn = (box) => (box.old ? document.querySelector('[data-testid="tweetButton"]')
    : [...box.scope.querySelectorAll('button')].filter((b) => !b.getAttribute('aria-label') && (b.textContent || '').trim() && !b.getAttribute('aria-haspopup')).pop() || null); // (the last button with words and no label: Reply; Drafts and "Replying to" come before it)
  const editorText = (ed) => (ed.tagName === 'TEXTAREA' ? ed.value : ed.textContent || '');
  let curBox = null; // (the box typeAndSend is filling, for attachTo)
  async function attachTo(files) {
    const input = await waitFor(() => (curBox && !curBox.old ? curBox.scope.querySelector('input[type="file"]') : document.querySelector('input[data-testid="fileInput"]')), 4000);
    if (!input) return { ok: false, why: 'X’s reply box has no place to attach pictures.' };
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(700);
    return { ok: true };
  }
  async function typeAndSend(art, text, files) {
    files = files || [];
    const rb = art.querySelector('[data-testid="reply"]');
    if (!rb) return { ok: false, why: 'Couldn’t find this post on X’s side.' };
    const hadDialog = new Set([...document.querySelectorAll('[role="dialog"]')]);
    fire(rb);
    // (a new dialog with a text box; failing that, after a moment, the box under a post on its own page, which Reply may only put the cursor in)
    const box = await waitFor(() => { const b = replyBox(null); return b && (b.old || !hadDialog.has(b.scope)) ? b : null; }, 2500) || await waitFor(() => replyBox(art), 2500);
    if (!box) return { ok: false, why: 'X’s reply box didn’t open.' };
    const editor = box.editor;
    curBox = box;
    editor.focus();
    if (box.old) document.execCommand('selectAll', false); else editor.select();
    if (text) document.execCommand('insertText', false, text);
    if (text && !box.old && editor.value !== text) { // (insertText did nothing: the value is set as React's own setter would and X is told)
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, text);
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (files.length) { const got = await attachTo(files); if (!got.ok) return got; }
    const slow = files.some((f) => /^video\//.test(f.type) || f.type === 'image/gif');
    let since = 0;
    const sendBtn = await waitFor(() => {
      const b = sendButtonIn(box);
      const dlg = b && b.closest('[role="dialog"]');
      const on = !!b && b.getAttribute('aria-disabled') !== 'true' && !b.disabled && !(dlg && files.length && dlg.querySelector('[role="progressbar"]'));
      if (!on) { since = 0; return null; }
      if (!files.length) return b;
      since = since || Date.now();
      return Date.now() - since >= 500 ? b : null; // (with pictures: on, and staying on)
    }, files.length ? (slow ? 120000 : 45000) : 4000);
    if (!sendBtn) return { ok: false, why: files.length ? 'X didn’t finish taking the pictures.' : 'X wouldn’t accept the text.' };
    fire(sendBtn);
    curBox = null;
    const closed = await waitFor(() => (box.old ? !document.querySelector('[data-testid="tweetTextarea_0"]') : !editor.isConnected || !box.scope.isConnected || (box.inline && !editorText(editor).trim())), files.length ? 30000 : 10000);
    return closed ? { ok: true } : { ok: false, why: 'X didn’t confirm it was sent.' };
  }
  async function postReply(t, text, files) {
    await replyQueue; // comment loads borrow the same hidden page
    state.posting = true;
    freezeSidebar();
    const doc = document.documentElement;
    doc.classList.add('xmc-acting');
    let res = { ok: false, why: 'Something went wrong.' };
    try {
      const art = await realArticle(t);
      if (!art) { res = { ok: false, why: 'Couldn’t find this post on X’s side.' }; return res; }
      res = await typeAndSend(art, text, files);
      return res;
    } finally {
      state.posting = false;
      state.lastPeekEnd = Date.now();
      settleProxy();
      if (res.ok) setTimeout(() => doc.classList.remove('xmc-acting'), 500);
      else { doc.classList.remove('xmc-acting'); toast(res.why + ' Finish it in X’s reply box.'); }
    }
  }
  // ---- the comment box's tools: pictures, emoji, and X's own box for a GIF ----
  // (everything here is made when a button is pressed: the box itself costs three buttons)
  const ATTACH_TYPES = 'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime';
  const EMOJI = [
    ['Faces', '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 😎 🤓 🥳 😏 😒 😞 😔 😕 🙁 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤬 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🤭 🤫 🙄 😬 😶 😐 😑 😴 🤤 😪 😵 🤐 🥴 🤢 🤮 🤧 😷 🤒 🤕 🤠 🥸 😈 👿 💀 ☠️ 🤡 👻 👽 🤖 💩'],
    ['Hands and people', '👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖖 👋 🤝 🙏 👏 🙌 👐 🤲 💪 ✍️ 🤳 👀 🧠 🫶 🫡 🫠 🤷 🤦 🙋 🙇 💁 🙅 🙆'],
    ['Hearts and symbols', '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💯 ✨ ⭐ 🌟 💫 🔥 💥 ⚡ 🎉 🎊 ✅ ❌ ❗ ❓ ⚠️ 🚫 ➕ ➖ ♻️ 🔞'],
    ['Animals and nature', '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🦆 🦉 🐺 🐴 🦄 🐝 🦋 🐌 🐢 🐍 🐙 🦑 🐬 🐳 🦈 🌵 🌲 🌴 🌸 🌹 🌻 🍀 🍁 🌈 ☀️ 🌙 ❄️ 🌊'],
    ['Food and drink', '🍎 🍊 🍋 🍌 🍉 🍇 🍓 🍒 🍑 🥭 🍍 🥝 🍅 🥑 🌽 🥕 🍞 🧀 🍳 🥓 🍔 🍟 🍕 🌭 🌮 🌯 🍣 🍜 🍝 🍰 🎂 🍩 🍪 🍫 🍿 ☕ 🍵 🍺 🍻 🥂 🍷 🥃 🍸 🍹'],
    ['Things', '⚽ 🏀 🏈 ⚾ 🎾 🏐 🎮 🎯 🎲 🎧 🎤 🎸 🎹 🎬 📷 📱 💻 💡 🔔 🔒 🔑 💰 💸 💎 🎁 📚 ✏️ 📌 📎 🚗 ✈️ 🚀 🛸 🏠 ⏰ 💊 ⚖️ 🗽 🌍 🇦🇺'],
  ].map(([name, list]) => [name, list.split(' ')]);
  const recentEmoji = () => { try { return JSON.parse(localStorage.getItem('xmc.emoji') || '[]').filter((x) => typeof x === 'string').slice(0, 16); } catch { return []; } };
  const rememberEmoji = (e) => { try { localStorage.setItem('xmc.emoji', JSON.stringify([e, ...recentEmoji().filter((x) => x !== e)].slice(0, 16))); } catch { /* private mode */ } };
  // The picker: a small card under the box (over the comments, or above the box where there is no room below). Arrow keys move over the emoji,
  // Enter or Space picks, Esc closes it; it stays open for more. Returns the card (the caller puts it in the page) and a function to close it.
  function emojiPicker(box, onClose) {
    const recent = recentEmoji();
    const cats = [...(recent.length ? [['Recent', recent]] : []), ...EMOJI];
    let cur = 0;
    const grid = h('div', { className: 'xmc-egrid', role: 'group', 'aria-label': 'Emoji' });
    const tabs = h('div', { className: 'xmc-etabs' });
    const el = h('div', { className: 'xmc-emoji', role: 'dialog', 'aria-label': 'Emoji', tabIndex: -1 }, tabs, grid); // (focusable itself, so Esc works after a press on its blank parts)
    const pick = (e) => { box.setRangeText(e, box.selectionStart, box.selectionEnd, 'end'); box.dispatchEvent(new Event('input')); rememberEmoji(e); };
    const draw = () => {
      tabs.replaceChildren(...cats.map(([name, list], i) => h('button', { type: 'button', className: 'xmc-etab' + (i === cur ? ' on' : ''), title: name, 'aria-label': name, 'aria-pressed': String(i === cur), textContent: name === 'Recent' ? '🕑' : list[0], onclick: () => { cur = i; draw(); tabs.children[i].focus({ preventScroll: true }); } }))); // (drawn again: the focus goes to the new button)
      grid.replaceChildren(...cats[cur][1].map((e) => h('button', { type: 'button', className: 'xmc-emo', textContent: e, onclick: () => pick(e) })));
    };
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(true); return; }
      const cells = [...grid.children], at = cells.indexOf(document.activeElement);
      if (at < 0 || !/^Arrow/.test(e.key)) return;
      const cols = Math.max(1, Math.round(grid.clientWidth / (cells[0].offsetWidth || 32)));
      const to = { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + cols, ArrowUp: at - cols }[e.key];
      if (cells[to]) { e.preventDefault(); e.stopPropagation(); cells[to].focus(); }
    }, true);
    draw();
    return el;
  }
  function renderComposer(panel, t, r, after) {
    const box = h('textarea', { className: 'xmc-cbox', placeholder: r ? 'Reply to @' + r.author.handle + '…' : 'Write a comment…', rows: 2, maxLength: 1000 });
    const send = h('button', { className: 'xmc-rbtn xmc-csend', type: 'button', textContent: 'Reply', disabled: true });
    const note = h('span', { className: 'xmc-dim xmc-cnote' });
    const files = []; // pictures, a GIF or a video that go with it
    const strip = h('div', { className: 'xmc-cstrip', hidden: true });
    const sync = () => { send.disabled = !(box.value.trim() || files.length); };
    const fit = () => { box.style.height = 'auto'; box.style.height = Math.min(box.scrollHeight, 180) + 'px'; };
    box.addEventListener('input', () => { sync(); fit(); });
    const drawStrip = () => {
      strip.hidden = !files.length;
      strip.replaceChildren(...files.map((f, i) => h('div', { className: 'xmc-cthumb' },
        /^video\//.test(f.type) ? h('video', { src: f._url, muted: true, preload: 'metadata' }) : h('img', { src: f._url, alt: f.name }),
        h('button', { type: 'button', className: 'xmc-cx', title: 'Remove', 'aria-label': 'Remove ' + f.name, textContent: '×', onclick: () => { URL.revokeObjectURL(f._url); files.splice(i, 1); drawStrip(); sync(); note.textContent = ''; } }))));
    };
    const clearFiles = () => { for (const f of files) URL.revokeObjectURL(f._url); files.length = 0; drawStrip(); };
    const addFiles = (list) => {
      const incoming = [...list];
      const plan = XMCLogic.attachPlan(files, incoming);
      for (const i of plan.taken) { incoming[i]._url = URL.createObjectURL(incoming[i]); files.push(incoming[i]); }
      drawStrip(); sync();
      note.textContent = plan.notes.join(' ');
    };
    box.addEventListener('paste', (e) => { const got = [...((e.clipboardData && e.clipboardData.files) || [])]; if (got.length) { e.preventDefault(); addFiles(got); } }); // (a picture on the clipboard)
    box.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
    box.addEventListener('drop', (e) => { const got = [...((e.dataTransfer && e.dataTransfer.files) || [])]; if (got.length) { e.preventDefault(); addFiles(got); } });
    let fileInput = null;
    const pickFiles = () => {
      if (!fileInput) {
        fileInput = h('input', { type: 'file', accept: ATTACH_TYPES, multiple: true, className: 'xmc-cfile', tabIndex: -1 });
        fileInput.setAttribute('aria-hidden', 'true');
        fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
        tools.append(fileInput);
      }
      fileInput.click();
    };
    // X's own reply box has the GIF search (it is X's own service); the web intent opens it with the words so far, in a new tab
    const gifOnX = () => {
      const u = new URL('/intent/post', location.origin);
      u.searchParams.set('in_reply_to', (r || t).id);
      if (box.value.trim()) u.searchParams.set('text', box.value.trim());
      window.open(u.href, '_blank', 'noopener');
      toast('X’s own reply box is open in a new tab, with your words in it.');
    };
    let picker = null;
    const closePicker = (refocus) => {
      if (!picker) return;
      picker.remove(); picker = null; emoBtn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', outside, true);
      if (refocus) emoBtn.focus();
    };
    const outside = (e) => { if (e.isTrusted && picker && !picker.contains(e.target) && !emoBtn.contains(e.target)) closePicker(false); }; // (a press of the person's: this script's own presses on X's hidden page, which go through the document too, are not)
    const toggleEmoji = () => {
      if (picker) { closePicker(true); return; }
      picker = emojiPicker(box, closePicker);
      wrap.append(picker);
      emoBtn.setAttribute('aria-expanded', 'true');
      const scrollBox = wrap.closest('.xmc-vside, .xmc-scroller') || document.documentElement, room = scrollBox.getBoundingClientRect().bottom - wrap.getBoundingClientRect().bottom;
      picker.classList.toggle('up', room < 250 && wrap.getBoundingClientRect().top - scrollBox.getBoundingClientRect().top > 250); // (no room under the box: above it)
      document.addEventListener('pointerdown', outside, true);
      const first = picker.querySelector('.xmc-emo'); if (first) first.focus({ preventScroll: true });
    };
    const tool = (cls, label, onclick, ...kids) => h('button', { type: 'button', className: 'xmc-ctool ' + cls, title: label, 'aria-label': label, onclick }, ...kids);
    const emoBtn = tool('xmc-cemo', 'Emoji', toggleEmoji, icon('emoji'));
    emoBtn.setAttribute('aria-haspopup', 'dialog'); emoBtn.setAttribute('aria-expanded', 'false');
    const tools = h('div', { className: 'xmc-ctools' },
      tool('xmc-cimg', 'Add pictures, a GIF or a video', pickFiles, icon('image')),
      tool('xmc-cgif', 'GIF: opens X’s own reply box with your words', gifOnX, h('span', { textContent: 'GIF' })),
      emoBtn);
    const go = async () => {
      const text = box.value.trim();
      if ((!text && !files.length) || send.disabled) return;
      closePicker(false);
      send.disabled = true; box.disabled = true; note.textContent = files.length ? 'Sending… (pictures take a moment)' : 'Sending…';
      const res = r ? await postCommentReply(t, r, text, files.slice()) : await postReply(t, text, files.slice());
      box.disabled = false;
      if (res.ok) {
        box.value = ''; box.style.height = 'auto'; note.textContent = 'Sent ✓'; clearFiles();
        toast('Reply sent');
        if (after) { state.details.delete(t.id); return; } // inside a comment's own view: the post's comments are fetched afresh when you go back to it
        t.counts.reply += 1; updateActions(t);
        reloadComments(panel, t);
      } else { sync(); note.textContent = res.why; }
    };
    send.addEventListener('click', go);
    box.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); go(); } });
    const wrap = h('div', { className: 'xmc-compose' + (r ? ' xmc-inline' : '') }, box, strip, h('div', { className: 'xmc-crow' }, tools, note, send));
    return wrap;
  }

  // ---- acting on one comment: X only has the comment's own buttons while it shows that post's page ----
  function inQueue(job) {
    const run = replyQueue.then(async () => { await waitFor(() => !state.posting, 15000); return job(); });
    replyQueue = run.catch(() => {});
    return run;
  }
  // get X to mount a comment on the post page (its list is virtual too): wait for the page, then walk down
  async function mountComment(id) {
    for (let i = 0; i < 40; i++) {
      const a = findArticle(id);
      if (a) { await sleep(100); return findArticle(id) || a; }
      if (i >= 8) window.scrollBy(0, innerHeight * 0.7);
      await sleep(150);
    }
    return null;
  }
  // Opens the post on X's hidden side, finds the comment, runs fn(its article), and goes back. fn may return {ok:false, why, stay:true}
  // (X's reply box is left open for you to finish, so the page is not left). Resolves to {ok} or {ok:false, why}.
  function actOnComment(t, commentId, fn, opts) {
    opts = opts || {};
    return inQueue(async () => {
      const doc = document.documentElement;
      state.peek = { id: t.id, replies: null };
      state.proxyUntil = Date.now() + 40000;
      freezeSidebar();
      if (opts.posting) doc.classList.add('xmc-acting');
      let stay = false, out = { ok: false, why: 'Something went wrong.' };
      try {
        const art = await realArticle(t);
        const link = art && timeLinkOf(art, t.id);
        if (!link) { out = { ok: false, why: 'Couldn’t find this post on X’s side.' }; return out; }
        const before = location.pathname;
        fire(link);
        await waitFor(() => location.pathname !== before, 3000);
        if (location.pathname === before) { link.click(); await waitFor(() => location.pathname !== before, 2500); }
        if (!onPostPage()) { out = { ok: false, why: 'X didn’t open the post.' }; return out; }
        const cart = await mountComment(commentId);
        if (!cart) { out = { ok: false, why: 'Couldn’t find that comment on X’s side.' }; return out; }
        if (opts.posting) state.posting = true;
        try { const r = await fn(cart); if (r && r.stay) stay = true; out = r && r.ok === false ? r : { ok: true }; } finally { state.posting = false; }
        if (opts.posting && !stay) await waitFor(() => !isModalRoute(), 4000); // X's reply box is still stepping back to the post
        return out;
      } catch (err) {
        console.warn('[xmc] comment action failed', err);
        out = { ok: false, why: 'Something went wrong (' + ((err && err.message) || err) + ').' };
        return out;
      } finally {
        if (!stay && onPostPage() && idOfHref(location.pathname) === t.id) { stepBack(); await waitFor(() => !onPostPage(), 3500); }
        state.peek = null;
        state.lastPeekEnd = Date.now();
        state.proxyUntil = Date.now() + 1500;
        if (opts.posting) { if (stay) doc.classList.remove('xmc-acting'); else setTimeout(() => doc.classList.remove('xmc-acting'), 500); }
        if (stay) toast(out.why + ' Finish it in X’s reply box.');
      }
    });
  }
  async function likeComment(t, r, paint) {
    const want = !r.state.liked;
    const flip = (on) => { r.state.liked = on; r.counts.like = Math.max(0, r.counts.like + (on ? 1 : -1)); paint(); };
    flip(want);
    const res = await actOnComment(t, r.id, (art) => {
      const b = art.querySelector(want ? '[data-testid="like"]' : '[data-testid="unlike"]');
      if (!b) return art.querySelector(want ? '[data-testid="unlike"]' : '[data-testid="like"]') ? { ok: true } : { ok: false, why: 'Couldn’t find that comment’s like button.' }; // (the other one there: X already shows it as wanted)
      fire(b);
      return { ok: true };
    });
    if (res.ok) featOk('comment actions'); else featFail('comment actions', res.why || 'could not reach the comment');
    if (!res.ok) { state.actionFails.push(Date.now()); flip(!want); toast(res.why || 'Couldn’t reach that comment just now. Try again in a moment'); }
  }
  // save a comment to bookmarks (or take it off): X's own button on that comment, found the same way
  async function bookmarkComment(t, r, paint) {
    const want = !r.state.bookmarked;
    const flip = (on) => { r.state.bookmarked = on; r.counts.bookmark = Math.max(0, (r.counts.bookmark || 0) + (on ? 1 : -1)); paint(); };
    flip(want);
    const res = await actOnComment(t, r.id, (art) => {
      const b = art.querySelector(want ? '[data-testid="bookmark"]' : '[data-testid="removeBookmark"]');
      if (!b) return art.querySelector(want ? '[data-testid="removeBookmark"]' : '[data-testid="bookmark"]') ? { ok: true } : { ok: false, why: 'Couldn\u2019t find that comment\u2019s bookmark button.' };
      fire(b);
      return { ok: true };
    });
    if (res.ok) featOk('comment actions'); else featFail('comment actions', res.why || 'could not reach the comment');
    if (!res.ok) { state.actionFails.push(Date.now()); flip(!want); toast(res.why || 'Couldn\u2019t reach that comment just now. Try again in a moment'); }
    else toast(want ? 'Saved to bookmarks' : 'Removed from bookmarks');
  }
  async function postCommentReply(t, r, text, files) {
    return actOnComment(t, r.id, async (art) => {
      const sent = await typeAndSend(art, text, files);
      return sent.ok ? sent : { ok: false, why: sent.why, stay: true };
    }, { posting: true });
  }
  async function reloadComments(panel, t) {
    state.details.delete(t.id);
    await sleep(1200); // give X a moment to include the new reply
    if (!panel.isConnected) return;
    panel.replaceChildren(h('div', { className: 'xmc-rhead' }, spinner(), h('span', { textContent: ' Refreshing comments…' })));
    fillReplies(panel, t, await loadReplies(t));
  }
  async function toggleComments(t) {
    const card = t.el;
    if (!card) return;
    const open = card.querySelector('.xmc-replies');
    if (open) { open.remove(); updateActions(t); return; }
    const label = h('span', { textContent: repliesWaiting || state.peek ? ' Waiting for the comments above…' : ' Loading comments…' });
    const panel = h('div', { className: 'xmc-replies' }, h('div', { className: 'xmc-rhead' }, spinner(), label));
    const row = card.querySelector(':scope > .xmc-actions');
    if (row) row.after(panel); else card.append(panel); // (the row in the header line: below everything)
    updateActions(t);
    const res = await loadReplies(t, { wanted: () => panel.isConnected, onStart: () => { label.textContent = ' Loading comments…'; } });
    if (!panel.isConnected) return; // closed while loading
    if (!res || !res.data) { state.commentFails.push(Date.now()); featFail('comments', (res && res.why) || 'no comments came'); } else featOk('comments');
    fillReplies(panel, t, res);
  }

  // A profile page: who it is. X's own header (banner, picture, name, bio with its links, counts, "followed by", buttons) is under our
  // columns, so a copy of it is shown above the posts: the same look, because it is X's own markup. Links in it open as links do
  // elsewhere here; its buttons press the real ones. If X's header can't be found, a plainer one is drawn from what X sent.
  const PROFILE_TABS = ['with_replies', 'media', 'likes', 'highlights', 'articles', 'reposts'];
  function profileHandle() {
    const seg = location.pathname.split('/').filter(Boolean);
    if (!seg.length || RESERVED.has(seg[0].toLowerCase())) return '';
    return seg.length === 1 || (seg.length === 2 && (PROFILE_TABS.includes(seg[1]) || xHasTab(seg[0], seg[1]))) ? seg[0] : '';
  }
  const plural = (n, one) => fmt(n) + ' ' + one;
  // X's own header block: the smallest element that holds the banner, the picture and the name, and stops short of the tab bar
  // The new X (seen 2026-12-13) has no box round its header and no test ids: the banner link, a box with the picture, More, the name, bio, items and
  // counts, and a box with Message and Follow are siblings of the tab bar's box. They are taken as one group that answers what the copy asks of a box.
  function headerGroup(parts) {
    const all = (sel) => parts.flatMap((p) => (p.matches(sel) ? [p] : []).concat([...p.querySelectorAll(sel)]));
    return {
      group: true, parts, tagName: 'DIV', getAttribute: () => null, matches: () => false,
      get innerHTML() { return parts.map((p) => p.outerHTML).join(''); },
      querySelectorAll: all,
      querySelector: (sel) => all(sel)[0] || null,
      contains: (n) => parts.some((p) => p.contains(n)),
      cloneNode: () => { const d = document.createElement('div'); d.className = 'xmc-hgroup'; d.append(...parts.map((p) => p.cloneNode(true))); return d; },
    };
  }
  function newHeader(handle, col) {
    const h = handle.toLowerCase(), pic = [...col.querySelectorAll('a[href$="/photo"]')].find((a) => a.getAttribute('href').toLowerCase() === '/' + h + '/photo');
    const banner = [...col.querySelectorAll('a[href$="/header_photo"]')].find((a) => a.getAttribute('href').toLowerCase() === '/' + h + '/header_photo');
    const first = banner || pic;
    if (!first || !pic) return null;
    let top = first; // (the banner, or the picture's box: whichever is the child of the parent that also holds the tab bar's box)
    while (top.parentElement && top.parentElement !== col && !top.parentElement.querySelector('[role="tablist"]')) top = top.parentElement;
    const parent = top.parentElement;
    if (!parent || !parent.querySelector('[role="tablist"]')) return null;
    const parts = [];
    for (let n = top; n; n = n.nextElementSibling) { if (n.matches('[role="tablist"]') || n.querySelector('[role="tablist"], [role="article"], article')) break; parts.push(n); }
    if (!parts.some((p) => p.contains(pic)) || !parts.some((p) => (p.textContent || '').toLowerCase().includes('@' + h))) return null;
    return headerGroup(parts);
  }
  function nativeHeader(handle) {
    const col = mainCol(), nameEl = col && col.querySelector('[data-testid="UserName"]');
    if (col && !nameEl && !document.querySelector('header[role="banner"]')) return newHeader(handle, col);
    if (!nameEl || !(nameEl.textContent || '').toLowerCase().includes('@' + handle.toLowerCase())) return null;
    const need = [col.querySelector('a[href$="/header_photo"]'), col.querySelector('[data-testid^="UserAvatar-Container-"]')].filter(Boolean);
    let box = nameEl;
    while (box.parentElement && box.parentElement !== col && !need.every((n) => box.contains(n))) {
      if (box.parentElement.querySelector('[role="tablist"]')) break; // any higher and the tabs come too
      box = box.parentElement;
    }
    return box.querySelector('[role="tablist"]') ? null : box;
  }
  // The shape of X's header: each element's tag, test id and role, in order (not its ids or classes, which X makes new each time it builds the header
  // again, as it does when the hidden page has been walked away from it and back: the copy's places are still good then)
  const headerShape = (box) => [box, ...box.querySelectorAll('*')].map((n) => n.tagName + (n.getAttribute('data-testid') || '') + (n.getAttribute('role') || '')).join('|');
  let headerCopy = null; // { handle, html, index: Map(copy element -> its position), shape }
  function copyHeader(handle) {
    const orig = nativeHeader(handle);
    if (!orig) return !!(headerCopy && headerCopy.handle === handle.toLowerCase());
    const html = orig.innerHTML;
    if (headerCopy && headerCopy.handle === handle.toLowerCase() && headerCopy.html === html) return true;
    const clone = orig.cloneNode(true);
    const copies = [clone, ...clone.querySelectorAll('*')];
    const index = new Map(copies.map((el, i) => [el, i]));
    for (const el of copies) el.removeAttribute('id');
    for (const el of clone.querySelectorAll('a[href], [role="button"]')) { // a link that is only a picture needs a name for a screen reader to say
      if (el.getAttribute('aria-label') || (el.textContent || '').trim() || el.querySelector('img[alt]:not([alt=""])')) continue;
      const href = el.getAttribute('href') || '';
      el.setAttribute('aria-label', /header_photo$/.test(href) ? 'Header picture' : /\/photo$/.test(href) ? 'Profile picture' : 'Open');
    }
    headerCopy = { handle: handle.toLowerCase(), html, index, shape: headerShape(orig) };
    profileEl.className = 'xmc-profile xmc-native';
    profileEl.replaceChildren(clone);
    return true;
  }
  // a click in the copy: a link opens as links do here; a button presses X's real one (X's header has to be mounted for that: it is
  // brought back to view first if the loader has moved X's page on)
  // What X puts up when its header button is pressed (the "About this account" popup on Joined) is drawn in its own layer at the place of
  // its hidden header. The layer is real and works as it does on X (a press outside closes it), so it is kept, and its box is moved to sit
  // under the button that was pressed here.
  async function adoptPopup(layers, before, anchor) {
    const layer = await waitFor(() => [...layers.children].find((c) => !before.has(c) && !/^xmc/.test(c.id || '') && !(c.className && String(c.className).includes('xmc')) && ((c.innerText || '').trim().length > 8) && !c.querySelector('[aria-modal="true"]')), 2500); // (a modal dialog is left where X centres it)
    state.popProbe = { found: !!layer, tag: layer ? layer.tagName : '', text: layer ? (layer.innerText || '').trim().slice(0, 50) : '' };
    if (!layer) return;
    const box = [layer, ...layer.querySelectorAll('*')].find((n) => /(^|;)\s*(top|left)\s*:/.test(n.getAttribute('style') || '') && ((n.innerText || '').trim().length > 8));
    state.popProbe.moved = !!box;
    if (!box) return;
    const a = anchor.getBoundingClientRect();
    box.style.position = 'fixed'; box.style.transform = 'none'; box.style.right = 'auto'; box.style.bottom = 'auto'; box.style.margin = '0';
    box.style.left = Math.round(a.left) + 'px'; box.style.top = Math.round(a.bottom + 6) + 'px';
    const b = box.getBoundingClientRect();
    if (b.right > innerWidth - 8) box.style.left = Math.max(8, Math.round(innerWidth - b.width - 8)) + 'px';
    if (b.bottom > innerHeight - 8) box.style.top = Math.max(8, Math.round(a.top - b.height - 6)) + 'px';
  }
  // The button of X's real header that a press on the copy is for, when the places no longer agree (X has changed the header's shape): by its test id, then its
  // label, then its words
  function headerTargetBySense(orig, hit) {
    const own = hit.closest('[data-testid]'), tid = own && own.getAttribute('data-testid');
    if (tid) { const n = [...orig.querySelectorAll('[data-testid]')].find((x) => x.getAttribute('data-testid') === tid); if (n) return n; }
    const label = hit.getAttribute('aria-label');
    if (label) { const n = [...orig.querySelectorAll('[aria-label]')].find((x) => x.getAttribute('aria-label') === label); if (n) return n; }
    const words = (hit.textContent || '').trim();
    return words ? [...orig.querySelectorAll('a[href], button, [role="button"]')].find((x) => (x.textContent || '').trim() === words) || null : null;
  }
  // What X puts up when a header button is pressed (the ... menu, Unfollow's question) is drawn in #layers, which is under the columns: while one is open
  // #layers goes over them (as it does for Grok and Chat), and is let go when it has closed.
  const LAYER_UI = '[role="menu"], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [data-testid="Dropdown"], [data-testid="sheetDialog"], [data-testid="confirmationSheetDialog"]';
  let layerPoll = 0;
  function layerWatch(layers) {
    clearInterval(layerPoll);
    const start = Date.now();
    let seen = false;
    const lift = (on) => {
      document.documentElement.classList.toggle('xmc-layers-up', on);
      if (on && !layers.dataset.xmcMenuUp && getComputedStyle(layers).position === 'static') { layers.dataset.xmcMenuUp = '1'; layers.style.setProperty('position', 'relative', 'important'); }
      else if (!on && layers.dataset.xmcMenuUp) { layers.style.removeProperty('position'); delete layers.dataset.xmcMenuUp; }
    };
    layerPoll = setInterval(() => {
      const open = !!layers.querySelector(LAYER_UI);
      if (open && !seen) { seen = true; lift(true); trace('header-layer', 'up'); }
      if (!open && (seen || Date.now() - start > 3000) || Date.now() - start > 180000 || retired) { clearInterval(layerPoll); lift(false); }
    }, 100);
  }
  // Unfollow: X's Following button asks "Unfollow @name?" in a layer of its own. The question is put on the card (a toast with the button), and on yes X's own button
  // and its question are pressed for it, out of sight, as a like is; if X does not ask, or does not say it is done, X's layer is brought up over the columns to be answered there.
  const isUnfollow = (el) => { // (X's test id says so; failing that, a button that says Following, in words or in its label (the icon next to Subscribe has no words))
    if (/\bsubscribe\b/i.test((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || ''))) return false; // (Subscribe, and Subscribe to @name, which the Following icon becomes once it has unfollowed)
    const id = el.getAttribute('data-testid') || '';
    if (/-unfollow$/.test(id)) return true;
    return (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') && (/^(Following|Unfollow)$/i.test((el.textContent || '').trim()) || /^(Following|Unfollow)\b/i.test(el.getAttribute('aria-label') || ''));
  };
  const unfollowBtn = (box) => box && ([...box.querySelectorAll('button, [role="button"]')].find((n) => isUnfollow(n)) || null);
  // What a header element is, in a line for the trace: its tag, test id, label and the first of its words
  const describeEl = (el) => (el ? (el.tagName || '').toLowerCase() + (el.getAttribute('data-testid') ? '[' + el.getAttribute('data-testid') + ']' : '') + (el.getAttribute('aria-label') ? '{' + el.getAttribute('aria-label').slice(0, 16) + '}' : '') + ' "' + (el.textContent || '').trim().slice(0, 14) + '"' : 'none');
  const buttonsSig = (box) => [...box.querySelectorAll('button, [role="button"]')].map((n) => (n.getAttribute('data-testid') || '') + ':' + (n.getAttribute('aria-label') || '') + ':' + (n.textContent || '').trim()).join('|');
  // X's real header and the element in it that the card's one stands for (by its place, or by sense when the header's shape has changed)
  async function headerTarget(position, anchor) {
    let orig = nativeHeader(headerCopy.handle);
    if (!orig) { window.scrollTo(0, 0); orig = await waitFor(() => nativeHeader(headerCopy.handle), 2500); }
    if (!orig) return { orig: null, target: null, how: 'no header' };
    let target = null, how = 'place';
    if (headerShape(orig) === headerCopy.shape) target = [orig, ...orig.querySelectorAll('*')][position];
    // What is pressed must be the same kind of thing as what was pressed here: the Following button is never taken for Subscribe or the other way round (the Following icon
    // unfollows at once, so a wrong place would be an unfollow nobody asked for); if the place gives the other kind, the button is looked for by sense, and else not pressed
    const wrong = (t) => !t || isUnfollow(t) !== isUnfollow(anchor);
    if (wrong(target)) { if (target) trace('header-mismatch', describeEl(anchor) + ' / ' + describeEl(target)); how = 'sense'; target = headerTargetBySense(orig, anchor); if (wrong(target)) target = null; }
    return { orig, target, how };
  }
  const layersSeen = (layers) => (layers ? [...layers.children].slice(0, 3).map((c) => ((c.innerText || '').trim().slice(0, 24) || '-') + '|' + [...c.querySelectorAll('[data-testid]')].slice(0, 3).map((n) => n.getAttribute('data-testid')).join(',')).join(' ; ') : '');
  // Unfollow: X's Following button asks "Unfollow @name?" in a layer of its own. The question is put on the card (a toast with the button), and on yes X's own button
  // and its question are pressed for it, out of sight, as a like is; if X does not ask, or does not say it is done, X's layer is brought up over the columns to be answered there.
  // Where X puts its menus and questions: #layers, or on the new X (no #layers) the end of <body>
  const popupRoot = () => (document.querySelector('header[role="banner"]') && document.getElementById('layers')) || document.body;
  async function unfollowViaX(handle, position, anchor) {
    const doc = document.documentElement, layers = popupRoot(), oldX = layers.id === 'layers';
    state.proxyUntil = Date.now() + 15000;
    doc.classList.add('xmc-acting'); state.actingSince = Date.now();
    let done = false, why = '';
    try {
      const { orig, target, how } = await headerTarget(position, anchor);
      const btn = orig && ((target && isUnfollow(target)) ? target : unfollowBtn(orig)); // (what was pressed, if it is still the Following button; else the Following button)
      trace('unfollow-btn', how + ' ' + describeEl(btn));
      if (!btn) why = 'X’s Following button is not there';
      else {
        const before = buttonsSig(orig);
        const sheet = () => layers.querySelector('[data-testid="confirmationSheetConfirm"]') || [...layers.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button, [aria-modal="true"] button')].find((n) => !n.closest('#xmc-root') && /^Unfollow$/i.test((n.textContent || '').trim())); // (the new X's question: by its words)
        const menu = () => [...layers.querySelectorAll('[role="menuitem"]')].find((n) => /^Unfollow\b/i.test((n.textContent || '').trim())); // (a menu with Unfollow in it, if X has one there)
        // (the header has changed and has no Following button now: X has unfollowed)
        const changed = () => { const o = nativeHeader(handle); return !!o && buttonsSig(o) !== before && !unfollowBtn(o); };
        const next = () => (changed() ? 'changed' : sheet() ? 'sheet' : menu() ? 'menu' : '');
        // One press, never a second: where X asks nothing (the icon next to Subscribe unfollows at once) that button is already a different one (Subscribe to @name),
        // and pressing it again opens X's Subscribe sheet.
        fire(btn);
        let step = await waitFor(next, 3000);
        if (step === 'menu') { fire(menu()); step = await waitFor(() => (changed() ? 'changed' : sheet() ? 'sheet' : ''), 2500); } // (the menu's Unfollow, and then the question)
        if (step === 'sheet') {
          const yes = sheet();
          fire(yes);
          done = !!(await waitFor(changed, 1500));
          if (!done && yes.isConnected) { yes.click(); done = !!(await waitFor(changed, 3000)); } // (the question's button is still there: a plain click as well)
          if (!done) why = 'X did not say it was done';
        } else if (step === 'changed') done = true;
        else { why = 'X did not ask'; trace('unfollow-saw', layersSeen(layers) || 'nothing in X\u2019s layer'); }
      }
    } finally { setTimeout(() => doc.classList.remove('xmc-acting'), 600); settleProxy(); }
    trace('unfollow', done ? 'done' : why);
    if (done) toast('Unfollowed @' + handle, null, null, 2500);
    else { toast('Couldn’t unfollow just now (' + why + '). Answer X’s question if it is up, or try again.', null, null, 5000); if (oldX) layerWatch(layers); }
  }
  async function pressHeaderButton(position, anchor) {
    toastEl.hidden = true; // (an Unfollow question from an earlier press, still up, is not the answer to this one)
    state.proxyUntil = Date.now() + 8000;
    const layers = popupRoot(), oldX = layers.id === 'layers', before = new Set([...layers.children]);
    try {
      const { orig, target, how } = await headerTarget(position, anchor);
      trace('header-anchor', describeEl(anchor));
      if (!orig) { trace('header-press', 'no header'); toast('Couldn’t reach that button just now. Try again in a moment.'); return; }
      trace('header-press', how + ' ' + position + ' ' + describeEl(target));
      if (!target) { toast('Couldn’t reach that button just now. Try again in a moment.'); return; }
      // The new X's Following button (seen 2026-12-13: "Unfollow @name" with the word Following, or "Following @name" with only an icon next to the bell) is
      // marked aria-haspopup="dialog": it asks first, in a dialog of its own in front of everything. That question is X's own and is left to be answered
      // there, in plain sight (pressing it out of sight for the person did not work on real X). The old X's is asked on the card and pressed for them.
      if (isUnfollow(target) && target.getAttribute('aria-haspopup') !== 'dialog') { toast('Unfollow @' + headerCopy.handle + '?', () => unfollowViaX(headerCopy.handle, position, anchor), 'Unfollow', 9000); return; } // (X asks it in its own layer, which has to be seen and pressed: here it is asked on the card)
      if (isUnfollow(target)) trace('unfollow', 'X asks');
      fire(target);
      if (oldX) setTimeout(() => { trace('header-saw', layersSeen(layers) || 'nothing'); if (!layers.querySelector(LAYER_UI) && /^userActions$/.test(target.getAttribute('data-testid') || '')) toast('X did not open its menu just now. Try again.', null, null, 2500); }, 1500);
      if (oldX) layerWatch(layers);
      // the Joined / location line and the ... menu are moved to sit under the button pressed here; Unfollow's question is X's own, centred as X has it
      // (the new X's More is a Base UI menu trigger; its menu is added to the end of <body>, placed by the hidden button)
      if (anchor && anchor.closest('[data-testid="UserProfileHeader_Items"], [data-testid="UserJoinDate"], [data-testid="userActions"], [aria-haspopup="menu"]')) adoptPopup(layers, before, anchor);
    } finally { settleProxy(); }
  }
  profileEl.addEventListener('click', (e) => {
    if (!headerCopy || !profileEl.classList.contains('xmc-native') || e.ctrlKey || e.metaKey || e.shiftKey) return;
    let hit = e.target.closest('a[href], button, [role="button"], [data-testid="UserJoinDate"]');
    if (!hit || !profileEl.contains(hit)) return;
    if (!hit.matches('a[href], button, [role="button"]')) hit = hit.querySelector('a[href], button, [role="button"]') || hit; // (the Joined line: press the button inside it)
    if (hit.matches('a[href]')) {
      const url = new URL(hit.getAttribute('href'), location.origin);
      if (url.origin !== location.origin) return; // a link out (the bio's): the browser opens it
      e.preventDefault(); navigate(url.pathname + url.search, null);
      return;
    }
    e.preventDefault(); e.stopPropagation();
    const position = headerCopy.index.get(hit);
    if (position !== undefined) pressHeaderButton(position, hit);
  });
  // X underlines Following, Followers, Joined and the links in the bio as you point at them, from script; a copy gets none of that, so
  // the one under the pointer is marked here (the CSS does the underline) instead of relying on :hover alone
  let hovered = null;
  profileEl.addEventListener('pointerover', (e) => {
    if (!profileEl.classList.contains('xmc-native')) return;
    const el = e.target.closest && e.target.closest('a[href], [role="button"]');
    const inItems = !!(el && el.closest('[data-testid="UserProfileHeader_Items"], [data-testid="UserJoinDate"]')); // (X puts a chevron after Joined now: an svg there is fine)
    const ok = el && profileEl.contains(el) && !el.querySelector('img') && (inItems || !el.querySelector('svg')) && /[\p{L}\p{N}]{3}/u.test(el.textContent || '')
      && (el.matches('a[href]') || inItems);
    const next = ok ? el : null;
    if (next === hovered) return;
    if (hovered) hovered.removeAttribute('data-xmc-hover');
    hovered = next; if (hovered) hovered.setAttribute('data-xmc-hover', '');
  });
  profileEl.addEventListener('pointerleave', () => { if (hovered) { hovered.removeAttribute('data-xmc-hover'); hovered = null; } });
  // the plainer header, from what X sent when the profile opened
  function profileCard(handle) {
    const p = state.profiles.get(handle.toLowerCase());
    if (!p) return null;
    const joined = p.joined ? 'Joined ' + new Date(p.joined).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : '';
    return {
      name: p.name, handle: p.handle, blue: p.blue, verified: p.verified, avatar: p.avatar, banner: p.banner, bio: p.bio,
      meta: [p.location, p.site, joined].filter(Boolean).join(' · '),
      counts: [p.following !== undefined ? plural(p.following, 'Following') : '', p.followers !== undefined ? plural(p.followers, 'Followers') : ''].filter(Boolean).join('   '),
    };
  }
  let profileSig = '';
  function placeProfile() { if (columns.length && profileEl.parentElement !== columns[0]) relayout(); } // it joins the first column, and the posts are placed again around it
  function updateProfile() {
    // While X's hidden page is away on a post for us (comments, translating, liking) the address is the post's and no profile's: the header
    // stays as it is, with its copy of X's markup, which X may not have mounted again by the time the page is back
    if (state.shown && !root.hidden && ((!!state.peek && onPostPage()) || (state.posting && isModalRoute()))) return;
    const handle = settings.profileHeader && state.shown && !root.hidden ? profileHandle() : '';
    if (!handle) { profileEl.hidden = true; profileEl.remove(); profileSig = ''; headerCopy = null; if (!listNameOnBar) pageTitleEl.hidden = true; return; }
    if (headerCopy && headerCopy.handle !== handle.toLowerCase()) { headerCopy = null; profileSig = ''; profileEl.replaceChildren(); profileEl.className = 'xmc-profile'; }
    const api = profileCard(handle);
    if (copyHeader(handle)) {
      profileEl.hidden = false; placeProfile();
      const nm = profileEl.querySelector('[data-testid="UserName"]');
      const name = (api && api.name) || (nm && nm.querySelector('span') ? nm.querySelector('span').textContent.trim() : '');
      pageTitleEl.hidden = !name; if (name && pageTitleEl.textContent !== name) pageTitleEl.textContent = name;
      return;
    }
    // X's own header is not there (yet): after a moment, the plainer one
    if (!api || Date.now() - state.routeSince < 2500) { profileEl.hidden = true; pageTitleEl.hidden = !(api || listNameOnBar); if (api) pageTitleEl.textContent = api.name; return; }
    profileEl.hidden = false; placeProfile();
    pageTitleEl.hidden = false; pageTitleEl.textContent = api.name;
    const sig = JSON.stringify(api);
    if (sig === profileSig) return;
    profileSig = sig;
    profileEl.className = 'xmc-profile';
    profileEl.replaceChildren(...[
      api.banner ? h('div', { className: 'xmc-pbanner', style: 'background-image:url("' + api.banner.replace(/"/g, '%22') + '")' }) : null,
      h('div', { className: 'xmc-pmain' },
        api.avatar ? h('img', { className: 'xmc-pavatar', src: api.avatar, alt: '' }) : null,
        h('div', { className: 'xmc-pwho' },
          h('div', { className: 'xmc-pname' }, api.name, badge(api)),
          h('div', { className: 'xmc-dim' }, '@' + api.handle))),
      api.bio ? h('div', { className: 'xmc-pbio', textContent: api.bio }) : null,
      api.meta ? h('div', { className: 'xmc-dim xmc-pmeta', textContent: api.meta }) : null,
      api.counts ? h('div', { className: 'xmc-pcounts', textContent: api.counts }) : null,
    ].filter(Boolean));
  }

  // A list page: its name in the tab title (X leaves it as "List") and at the left of the top bar
  let listNameOnBar = false;
  function listTitle() {
    const m = /^\/i\/lists\/(\d+)/.exec(location.pathname);
    const name = m && state.listNames.get(m[1]);
    listNameOnBar = !!name;
    if (!name) { if (m) pageTitleEl.hidden = true; return; }
    pageTitleEl.hidden = false;
    if (pageTitleEl.textContent !== name) pageTitleEl.textContent = name;
    const want = name + ' / ' + (settings.branding === 'twitter' ? 'Twitter' : 'X');
    if (document.title !== want && /^List( \/ |$)/.test(document.title)) document.title = want;
  }

  // On X's own pages (a post's page, a profile that asks "view profile?") X puts its own notice over sensitive media. With
  // "Sensitive media: Show" it is pressed for you. Only a Show / View button that sits inside a notice about sensitive content.
  const GATE_LABEL = /^(show|view|view post|view profile|yes, view profile|yes, view post)$/i;
  const GATE_TEXT = /sensitive|age-restricted|adult content/i;
  // X's own age gate: its Show opens a "confirm your age in the X app" dialog and nothing more unless the account is verified, so it is never pressed (Hide still removes it)
  const AGE_GATE = /age[\s\u00a0\u2010-\u2015-]*restricted|adult content|verify your age/i;
  const gatesPressed = new WeakSet();
  // "Hide": X's own notice and the picture under it are removed from X's own page (the box that holds them, never the post's words)
  function hideGates(col) {
    const walker = document.createTreeWalker(col, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!AGE_GATE.test(n.nodeValue || '') && !/potentially sensitive content/i.test(n.nodeValue || '')) continue;
      let box = n.parentElement;
      if (!box || box.closest('[data-xmc-gate]')) continue;
      for (let i = 0; i < 9 && box.parentElement && box.parentElement !== col; i++) {
        const up = box.parentElement;
        if (up.querySelector('[data-testid="tweetText"], [data-testid="User-Name"], [data-testid="UserName"]')) break;
        const r = up.getBoundingClientRect();
        if (r.width > 760 || r.height > 1000) break;
        box = up;
      }
      box.dataset.xmcGate = 'hidden'; box.style.setProperty('display', 'none', 'important');
    }
  }
  function revealNative() {
    if (settings.nsfw === 'hide' && !state.peek && !state.posting && !(state.shown && !(where() === 'profile' && !activeFeed()))) { const c = mainCol(); if (c) hideGates(c); return; }
    if (settings.nsfw !== 'show' || state.peek || state.posting) return;
    if (state.shown && !(where() === 'profile' && !activeFeed())) return; // our own columns are showing: their cards have the setting
    const col = mainCol();
    if (!col) return;
    for (const b of col.querySelectorAll('[role="button"], button, [data-testid="empty_state_button_text"]')) {
      if (gatesPressed.has(b)) continue;
      const label = (b.textContent || '').trim();
      if (label.length > 24 || !GATE_LABEL.test(label)) continue;
      let box = b, inNotice = false;
      for (let i = 0; i < 5 && box.parentElement && !inNotice; i++) {
        box = box.parentElement;
        const text = box.textContent || '';
        inNotice = text.length < 700 && GATE_TEXT.test(text);
        if (inNotice && AGE_GATE.test(text)) { gatesPressed.add(b); inNotice = false; break; }
      }
      if (!inNotice) continue;
      gatesPressed.add(b);
      state.gatesPressed = (state.gatesPressed || 0) + 1;
      fire(b);
    }
  }

  // a one-time line saying what you can do here
  function dismissHint() { hintEl.hidden = true; if (!settings.hintSeen) { settings.hintSeen = true; save(); } }
  // a panel closed while X's hidden side was busy leaves our history entry behind: remove it once things are quiet
  let needEntry = false;
  // each panel's entry carries its own number: an entry left behind by an earlier panel (or an older version, whose mark was `true`) is
  // then never taken for the open one's, so Back onto it closes the panel instead of doing nothing (seen on real X: Esc, another post
  // straight away, Back did nothing)
  let panelEntry = 0, entrySeq = Date.now() % 1e6;
  const ownPanelEntry = () => !!panelEntry && !!window.history.state && window.history.state.xmcView === panelEntry;
  function ensurePanelEntry() {
    if (!needEntry) return;
    if (!postView) { needEntry = false; return; }
    if (state.peek || state.posting || onPostPage() || isModalRoute() || Date.now() - ownBackAt < 1500) return;
    needEntry = false;
    if (!ownPanelEntry()) { try { panelEntry = ++entrySeq; window.history.pushState({ xmcView: panelEntry }, '', location.href); trace('history', 'panel entry added after the visit'); } catch { /* ignore */ } }
  }
  function tidyHistory() { // an entry of ours with nothing to show for it (Forward onto it, or what a panel left behind) is taken away once things are quiet
    if (Date.now() - ownBackAt <= 4000 || state.peek || state.posting || onPostPage()) return;
    const st = window.history.state;
    if (!st) return;
    if (st.xmcLb && !lightbox) stepBack();
    else if (st.xmcView && !postView && !lightbox) stepBack();
  }
  function updateHint() { const show = !settings.hintSeen && state.shown && view.cards.length >= 3 && !postView; if (hintEl.hidden === show) hintEl.hidden = !show; }

  // ---------- popover menus ----------
  let menuEl = null;
  let menuDismiss = null; // called when the menu is closed without choosing anything
  function closeMenu() {
    const d = menuDismiss; menuDismiss = null;
    if (menuEl) { menuEl.remove(); menuEl = null; if (d) d(); }
  }
  function openMenu(anchor, items, onDismiss) {
    closeMenu();
    const r = anchor.getBoundingClientRect(), rr = root.getBoundingClientRect();
    menuEl = h('div', { className: 'xmc-menu' }, ...items.map(([label, fn]) => h('button', {
      type: 'button', textContent: label, onclick: () => { menuDismiss = null; closeMenu(); fn(); },
    })));
    menuDismiss = onDismiss || null;
    for (const ev of ['pointerdown', 'mousedown']) menuEl.addEventListener(ev, (e) => e.stopPropagation());
    root.append(menuEl);
    const mh = menuEl.offsetHeight;
    const below = r.bottom - rr.top + 6;
    menuEl.style.left = Math.max(8, Math.min(r.left - rr.left, rr.width - 230)) + 'px';
    menuEl.style.top = (below + mh > rr.height ? Math.max(8, r.top - rr.top - mh - 6) : below) + 'px';
  }
  document.addEventListener('mousedown', (e) => { if (e.isTrusted && menuEl && !menuEl.contains(e.target)) closeMenu(); }, true);

  // ---------- the Library: boards of saved posts ----------
  // The extension's own, apart from X (nothing here presses anything on X): "Save" on a post's picture (or its card) puts it on a board; the Library (an entry
  // in X's left menu) shows the boards as Pinterest does, with their newest pictures as covers, and a board's posts as pins in columns. Kept in this browser.
  // The picker: a box to find or name a board, and the boards, the one used last first, each with a tick when the post is on it. A press puts the post on it or
  // takes it off at once; Enter on a new name makes the board and puts the post on it.
  function openFolderPicker(t, anchor) {
    closeMenu();
    const input = h('input', { className: 'xmc-fpq', type: 'text', placeholder: 'Find or name a board', 'aria-label': 'Find or name a board', spellcheck: false, autocomplete: 'off', maxLength: 50 });
    const list = h('div', { className: 'xmc-fplist', role: 'group', 'aria-label': 'Boards' });
    const put = (f) => {
      const inNow = XMCFolders.toggle(folders, f.id, t);
      saveFolders();
      afterFolderChange(t);
      if (inNow) toast('Saved to ' + f.name);
      draw();
    };
    const draw = () => {
      const q = XMCFolders.cleanName(input.value).toLowerCase();
      const all = XMCFolders.recent(folders), shown = q ? all.filter((f) => f.name.toLowerCase().includes(q)) : all;
      const rows = shown.map((f) => {
        const on = XMCFolders.inFolder(folders, t.id, f.id);
        return h('button', { type: 'button', className: 'xmc-fprow' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: () => put(f) },
          h('span', { className: 'xmc-fptick' }, on ? icon('check') : null), h('span', { className: 'xmc-fpname', textContent: f.name }), h('span', { className: 'xmc-fpn', textContent: String(XMCFolders.count(folders, f.id)) }));
      });
      if (q && !XMCFolders.byName(folders, q)) rows.push(h('button', { type: 'button', className: 'xmc-fprow xmc-fpnew', onclick: () => create() }, h('span', { className: 'xmc-fptick' }, icon('plus')), h('span', { className: 'xmc-fpname', textContent: 'New board “' + XMCFolders.cleanName(input.value) + '”' })));
      if (!rows.length) rows.push(h('div', { className: 'xmc-fpempty', textContent: all.length ? 'No board has that name.' : 'No boards yet. Type a name to make one.' }));
      list.replaceChildren(...rows);
    };
    const create = () => {
      const name = XMCFolders.cleanName(input.value);
      if (!name) return;
      const f = XMCFolders.byName(folders, name) || XMCFolders.addFolder(folders, name);
      if (!f) { toast('That is as many boards as there can be (' + XMCFolders.MAX_FOLDERS + ').'); return; }
      input.value = '';
      if (!XMCFolders.inFolder(folders, t.id, f.id)) put(f); else draw();
    };
    input.addEventListener('input', draw);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); create(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
      else e.stopPropagation(); // (the letters are words here, not keys for the columns or for X)
    });
    menuEl = h('div', { className: 'xmc-menu xmc-fpick', role: 'dialog', 'aria-label': 'Save to a board' }, h('div', { className: 'xmc-fphead', textContent: 'Save to a board' }), input, list);
    menuDismiss = null;
    for (const ev of ['pointerdown', 'mousedown']) menuEl.addEventListener(ev, (e) => e.stopPropagation());
    root.append(menuEl);
    draw();
    const rr = root.getBoundingClientRect(), mw = menuEl.offsetWidth, mh = menuEl.offsetHeight;
    const ar = anchor && anchor.isConnected ? anchor.getBoundingClientRect() : null; // (a button that is not showing, the picture's hover row say: the middle of the columns)
    const r = ar && ar.width ? ar : { left: rr.left + (rr.width - mw) / 2, top: rr.top + rr.height / 2 - mh / 2, bottom: rr.top + rr.height / 2 - mh / 2 };
    const below = r.bottom - rr.top + 6;
    menuEl.style.left = Math.max(8, Math.min(r.left - rr.left, rr.width - mw - 8)) + 'px';
    menuEl.style.top = Math.max(8, below + mh > rr.height ? r.top - rr.top - mh - 6 : below) + 'px';
    input.focus({ preventScroll: true });
  }
  // a post went on or off a board: its buttons, and the Library if it is open
  function afterFolderChange(t) {
    if (t) updateActions(t);
    if (libUi.el) libDraw();
  }
  const onBookmarksPage = () => XMCLogic.isBookmarksPage(location.pathname.replace(/\/+$/, '') || '/');
  const folderCopies = new Map(); // post id -> the post object made from its copy (so it is made once)
  // ---------- the library ----------
  // Every bookmark and like this extension sees (on Bookmarks and on your Likes) is kept, with a copy of the post, in a database in this browser ('xmc-library',
  // IndexedDB: no size limit worth the name, unlike the extension's storage). The Library shows them as two boards of their own, to look through and search.
  // Only what X sends as you browse those pages: nothing asks X for more. Kind: 'b' bookmark, 'l' like (a post can be both).
  const lib = { db: null, posts: new Map(), ready: false, loading: null, dirty: new Map(), timer: 0, seq: 0 };
  function libOpen() {
    if (lib.loading) return lib.loading;
    lib.loading = new Promise((resolve) => {
      let req;
      try { req = indexedDB.open('xmc-library', 1); } catch { resolve(null); return; }
      req.onupgradeneeded = () => { try { req.result.createObjectStore('posts', { keyPath: 'id' }); } catch { /* there already */ } };
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        lib.db = req.result;
        try {
          const all = lib.db.transaction('posts', 'readonly').objectStore('posts').getAll();
          all.onsuccess = () => { for (const p of all.result || []) if (p && p.id && p.t) lib.posts.set(p.id, p); lib.ready = true; libDraw(); resolve(lib.db); };
          all.onerror = () => { lib.ready = true; resolve(lib.db); };
        } catch { lib.ready = true; resolve(lib.db); }
      };
    });
    return lib.loading;
  }
  const libKind = () => (onBookmarksPage() ? 'b' : XMCLogic.isLikesPage(location.pathname) ? 'l' : '');
  // posts X sent for your Bookmarks or Likes: kept (the first X sends, newest first, get the highest place; ones further down a little less)
  function libraryRecord(items) {
    const k = libKind();
    if (!k || !settings.folderButton || !items || !items.length) return;
    libOpen();
    const base = Date.now();
    for (const t of items) {
      if (!t || !t.id || t.person || t.promoted) continue;
      const old = lib.posts.get(t.id) || lib.dirty.get(t.id);
      const at = old && old.k.includes(k) ? old.at : base - (lib.seq++);
      const p = { id: t.id, k: old ? (old.k.includes(k) ? old.k : old.k + k) : k, at, t: XMCFolders.snapshot(t) };
      if (!p.t) continue;
      lib.posts.set(t.id, p); lib.dirty.set(t.id, p);
    }
    clearTimeout(lib.timer);
    lib.timer = setTimeout(libFlush, 500);
  }
  addEventListener('pagehide', () => { if (lib.dirty.size) libFlush(); }); // (leaving straight after X sent some: they are written as the page goes)
  async function libFlush() {
    const db = await libOpen();
    if (!db || !lib.dirty.size) return;
    const list = [...lib.dirty.values()]; lib.dirty.clear();
    try { const st = db.transaction('posts', 'readwrite').objectStore('posts'); for (const p of list) st.put(p); } catch { /* full or closed: kept in memory for this visit */ }
  }
  // A backup: the folders and the library in one file (to the browser's downloads); restoring one adds it to what is here, never takes anything away
  async function backupDownload() {
    await libOpen();
    const data = { kind: 'multi-column-for-x folders', version: 1, saved: new Date().toISOString(), folders, library: [...lib.posts.values()] };
    const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' })), download: 'x-folders-' + new Date().toISOString().slice(0, 10) + '.json' });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast('Backup saved to your downloads: ' + folders.folders.length + ' boards, ' + lib.posts.size.toLocaleString() + ' kept bookmarks and likes.');
  }
  function backupRestore() {
    const input = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.remove();
      if (!file) return;
      let data;
      try { data = JSON.parse(await file.text()); } catch { data = null; }
      if (!data || data.kind !== 'multi-column-for-x folders') { toast('That file is not a Library backup.'); return; }
      const got = XMCFolders.merge(folders, data.folders);
      saveFolders();
      let nl = 0;
      if (Array.isArray(data.library)) {
        await libOpen();
        for (const p of data.library) {
          if (!p || typeof p.id !== 'string' || !/^\d{1,25}$/.test(p.id) || !p.t || typeof p.t !== 'object' || typeof p.k !== 'string') continue;
          const have = lib.posts.get(p.id);
          const k = [...new Set(((have ? have.k : '') + p.k).replace(/[^bl]/g, ''))].join('');
          if (!k) continue;
          if (!have) nl++;
          const next = { id: p.id, k, at: have ? Math.max(have.at, Number(p.at) || 0) : Number(p.at) || 0, t: have ? have.t : p.t };
          lib.posts.set(p.id, next); lib.dirty.set(p.id, next);
        }
        libFlush();
      }
      afterFolderChange(null);
      for (const c of view.cards) if (c && c.el) updateActions(c);
      toast('Restored: ' + got.folders + ' new boards, ' + got.posts + ' new pins, ' + nl.toLocaleString() + ' new kept bookmarks and likes.');
    });
    document.body.append(input);
    input.click();
  }
  const copyPost = (id, snap, at) => {
    let t = folderCopies.get(id);
    if (!t || t.copyAt !== at) { t = Object.assign({}, snap, { copyAt: at }); if (!t.key) t.key = t.id; if (!t.state) t.state = {}; if (!t.counts) t.counts = {}; if (!t.media) t.media = []; folderCopies.set(id, t); }
    return t;
  };

  // The Library page: over the columns (X's page and the columns stay as they are under it), opened from its entry in X's left menu. Boards first (All saves,
  // each board, and the bookmarks and likes kept as you browsed them), a press on one shows its posts as pins, newest saved first. The box searches what is
  // shown (all of it, from the boards view). A press on a pin opens the post in the panel, as a card's does.
  const libUi = { el: null, body: null, head: null, board: '', q: '', edit: '', shown: 0, pins: [], cols: [], heights: [], width: 0 };
  const PIN_W = 236, PIN_GAP = 14;
  const savedAll = () => Object.entries(folders.posts).map(([id, p]) => ({ id, at: p.at, t: p.t })).sort((a, b) => b.at - a.at);
  const keptOf = (k) => [...lib.posts.values()].filter((p) => p.k.includes(k)).sort((a, b) => b.at - a.at);
  const libBoards = () => {
    const out = [{ id: 'all', name: 'All saves', list: savedAll() }];
    for (const f of folders.folders) out.push({ id: f.id, name: f.name, list: XMCFolders.postsIn(folders, f.id), board: f });
    const kb = keptOf('b'), kl = keptOf('l');
    if (kb.length) out.push({ id: 'kb', name: 'Your bookmarks', list: kb, kept: true });
    if (kl.length) out.push({ id: 'kl', name: 'Your likes', list: kl, kept: true });
    return out;
  };
  const pinPost = (p) => state.byId.get(p.id) || copyPost(p.id, p.t, p.at);
  function openLibrary(board) {
    if (!settings.folderButton) return;
    closeMenu();
    if (postView) closePostView();
    libOpen();
    if (!libUi.el) {
      const q = h('input', { className: 'xmc-libq', type: 'search', placeholder: 'Search your Library', 'aria-label': 'Search your Library', spellcheck: false, autocomplete: 'off' });
      q.addEventListener('input', () => { libUi.q = q.value.trim(); libDraw(); });
      q.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); if (q.value) { q.value = ''; libUi.q = ''; libDraw(); } else closeLibrary(); } e.stopPropagation(); });
      libUi.q = '';
      libUi.head = h('div', { className: 'xmc-libhead' });
      libUi.body = h('div', { className: 'xmc-libbody' });
      libUi.qEl = q;
      libUi.el = h('div', { className: 'xmc-lib', role: 'dialog', 'aria-label': 'Library' }, libUi.head, libUi.body);
      libUi.body.addEventListener('scroll', () => { if (libUi.body.scrollTop + libUi.body.clientHeight > libUi.body.scrollHeight - 1200) libMorePins(); }, { passive: true });
      if (typeof ResizeObserver !== 'undefined') { libUi.ro = new ResizeObserver(() => { if (libUi.el && Math.abs(libUi.body.clientWidth - libUi.width) > 20) libDraw(); }); libUi.ro.observe(libUi.body); }
      root.append(libUi.el);
      root.classList.add('xmc-libup');
    }
    libUi.board = board || '';
    libUi.edit = '';
    libUi.route = routeKey();
    libDraw();
    libUi.qEl.focus({ preventScroll: true });
  }
  function closeLibrary() {
    if (!libUi.el) return;
    if (libUi.ro) libUi.ro.disconnect();
    libUi.el.remove();
    libUi.el = null; libUi.pins = [];
    root.classList.remove('xmc-libup');
    if (/#library$/.test(location.hash)) history.replaceState(history.state, '', location.pathname + location.search);
  }
  function libDraw() {
    if (!libUi.el) return;
    const boards = libBoards(), cur = boards.find((b) => b.id === libUi.board) || null;
    if (libUi.board && !cur) libUi.board = '';
    // the head: where you are, and what you can do there
    const kids = [];
    if (cur) kids.push(h('button', { type: 'button', className: 'xmc-libback', title: 'All boards', 'aria-label': 'All boards', onclick: () => { libUi.board = ''; libUi.edit = ''; libDraw(); } }, icon('prev')));
    if (cur && cur.board && libUi.edit === cur.id) {
      const box = h('input', { className: 'xmc-libname-in', type: 'text', value: cur.name, maxLength: 50, 'aria-label': 'Board name', spellcheck: false });
      let done = false;
      const finish = (keep) => { if (done) return; done = true; libUi.edit = ''; if (keep && !XMCFolders.renameFolder(folders, cur.id, box.value) && XMCFolders.cleanName(box.value) && XMCFolders.cleanName(box.value).toLowerCase() !== cur.name.toLowerCase()) toast('There is a board with that name already.'); saveFolders(); libDraw(); };
      box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); } });
      box.addEventListener('blur', () => finish(true));
      kids.push(box);
    } else kids.push(h('h2', { className: 'xmc-libtitle', textContent: cur ? cur.name : 'Library' }));
    if (cur) kids.push(h('span', { className: 'xmc-libcount', textContent: cur.list.length.toLocaleString() + (cur.list.length === 1 ? ' pin' : ' pins') + (cur.kept ? ' · kept as you browsed them' : '') }));
    if (cur && cur.board && libUi.edit !== cur.id) kids.push(h('button', { type: 'button', className: 'xmc-libbtn', textContent: 'Rename', onclick: () => { libUi.edit = cur.id; libDraw(); } }), h('button', { type: 'button', className: 'xmc-libbtn', textContent: 'Delete board', onclick: () => deleteBoard(cur.board) }));
    kids.push(h('span', { className: 'xmc-spacer' }), libUi.qEl);
    if (!cur) kids.push(h('button', { type: 'button', className: 'xmc-libbtn xmc-libnew', onclick: () => newBoard() }, icon('plus'), 'New board'));
    const more = h('button', { type: 'button', className: 'xmc-libbtn xmc-libmore', title: 'Backup', 'aria-label': 'Library: backup', onclick: () => openMenu(more, [['Download a backup', () => backupDownload()], ['Restore from a backup', () => backupRestore()]]) }, icon('more'));
    kids.push(more, h('button', { type: 'button', className: 'xmc-libclose', title: 'Close (Esc)', 'aria-label': 'Close the Library', onclick: () => closeLibrary() }, icon('close')));
    const focused = document.activeElement === libUi.qEl;
    libUi.head.replaceChildren(...kids);
    if (focused) libUi.qEl.focus({ preventScroll: true });
    const nameBox = libUi.head.querySelector('.xmc-libname-in');
    if (nameBox) { nameBox.focus({ preventScroll: true }); nameBox.select(); }
    // the body: boards, or pins (a board's, or every saved and kept post that matches the search)
    libUi.width = libUi.body.clientWidth;
    const q = libUi.q;
    if (!cur && !q) { libDrawBoards(boards); return; }
    let list = cur ? cur.list : (() => { const seen = new Set(), out = []; for (const b of boards) if (b.id === 'all' || b.kept) for (const p of b.list) if (!seen.has(p.id)) { seen.add(p.id); out.push(p); } return out; })();
    let posts = list.map(pinPost);
    if (q) { const find = { q, accounts: [], kinds: [] }; posts = posts.filter((t) => XMCLogic.findMatch(t, find)); }
    libDrawPins(posts, cur, q);
  }
  function libDrawBoards(boards) {
    libUi.pins = [];
    const tiles = boards.map((b) => {
      const pics = [];
      for (const p of b.list) { const m = p.t && p.t.media && p.t.media.find((x) => x.thumb); if (m) pics.push(m); if (pics.length === 3) break; }
      const cover = h('div', { className: 'xmc-bcover n' + pics.length }, ...pics.map((m, i) => fadeIn(h('img', { src: photoUrl(m.thumb, i ? 'small' : 'medium'), alt: '', loading: 'lazy', decoding: 'async' }))));
      if (!pics.length) cover.append(icon(b.kept ? 'bookmark' : 'folder'));
      return h('button', { type: 'button', className: 'xmc-board' + (b.kept ? ' kept' : ''), onclick: () => { libUi.board = b.id; libUi.body.scrollTop = 0; libDraw(); } },
        cover, h('span', { className: 'xmc-bname', textContent: b.name }), h('span', { className: 'xmc-bcount', textContent: b.list.length.toLocaleString() + (b.list.length === 1 ? ' pin' : ' pins') }));
    });
    const body = [h('div', { className: 'xmc-boards' }, ...tiles)];
    if (!folders.folders.length) body.push(h('p', { className: 'xmc-libnote', textContent: 'Point at a post’s picture and press Save to put it on a board.' }));
    libUi.body.replaceChildren(...body);
  }
  // Pins: columns of equal width, each pin going to the shortest (its height known from its picture's shape, so nothing moves as they load); drawn 60 at a time
  function libDrawPins(posts, cur, q) {
    const W = libUi.body.clientWidth - 32;
    const n = Math.max(2, Math.floor((W + PIN_GAP) / (PIN_W + PIN_GAP)));
    const colW = Math.floor((W - PIN_GAP * (n - 1)) / n);
    libUi.cols = Array.from({ length: n }, () => h('div', { className: 'xmc-pincol' }));
    libUi.heights = new Array(n).fill(0);
    libUi.colW = colW;
    libUi.pins = posts; libUi.shown = 0; libUi.cur = cur;
    const wrap = h('div', { className: 'xmc-pins' }, ...libUi.cols);
    const out = [wrap];
    if (!posts.length) out.unshift(h('p', { className: 'xmc-libnote', textContent: q ? 'Nothing here matches “' + q + '”.' : 'Nothing on this board yet. Point at a post’s picture and press Save.' }));
    libUi.body.replaceChildren(...out);
    libMorePins();
  }
  function libMorePins() {
    if (!libUi.el || libUi.shown >= libUi.pins.length) return;
    const end = Math.min(libUi.pins.length, libUi.shown + 60);
    for (; libUi.shown < end; libUi.shown++) {
      const t = libUi.pins[libUi.shown], el = renderPin(t, libUi.cur);
      let k = 0;
      for (let i = 1; i < libUi.heights.length; i++) if (libUi.heights[i] < libUi.heights[k] - 1) k = i;
      libUi.cols[k].append(el);
      libUi.heights[k] += pinHeight(t, libUi.colW) + PIN_GAP;
    }
  }
  const pinPic = (t) => (t.media || []).find((m) => m.thumb);
  const pinWords = (t) => { const x = settings.autoTranslate && xlateOf(t); return x && x.text ? x.text.trim() : pinOwnWords(t); }; // (a tile shows X's translation, as the card does)
  const pinOwnWords = (t) => (t.segs || []).map((x) => (x.t === 'text' ? x.v : x.t === 'url' ? x.label : x.t === 'mention' ? '@' + x.handle : x.t === 'tag' ? '#' + x.tag : '')).join('').trim();
  const pinHeight = (t, w) => { const m = pinPic(t); const pic = m ? Math.min(w * 2.2, w * (m.h || 3) / (m.w || 4)) : 0; const words = pinWords(t); return pic + 36 + (words ? Math.min(4, Math.ceil(words.length / 34)) * 18 + (pic ? 6 : 24) : 0); };
  // A video or GIF tile plays a muted, looping preview while you point at it (Pinterest does), from the smallest MP4 X gives; not on a
  // blurred sensitive tile, not with reduced motion. The video is made on pointing and taken away on leaving: a grid of them costs nothing.
  function pinPreview(pin, m, t) {
    const src = (m.mp4 || [])[m.mp4.length - 1];
    if (!src || !src.url) return;
    let timer = 0, v = null;
    const stop = () => { clearTimeout(timer); timer = 0; if (v) { try { v.pause(); } catch { /* gone */ } v.removeAttribute('src'); v.load(); v.remove(); v = null; } };
    pin.addEventListener('pointerenter', () => {
      if (v || timer || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const box = pin.querySelector('.xmc-pin-pic');
      if (!box || box.classList.contains('sensitive')) return;
      timer = setTimeout(() => { // (a short wait: sweeping the pointer over the grid starts nothing)
        timer = 0;
        if (!pin.isConnected || !pin.matches(':hover')) return;
        v = h('video', { className: 'xmc-pin-vid', muted: true, loop: true, playsInline: true, preload: 'auto', src: src.url, poster: m.thumb });
        v.muted = true; v.dataset.preview = '1';
        v.addEventListener('playing', () => v && v.classList.add('on'), { once: true });
        box.append(v);
        const p = v.play(); if (p && p.catch) p.catch(() => { /* not allowed or not playable: the picture stays */ });
      }, 260);
    });
    pin.addEventListener('pointerleave', stop);
    pin._stopPreview = stop;
  }
  // a post in Pins: the tile of More to explore, opening as a card does (in the panel, or on X, as set)
  function pinTile(t) { const pin = renderPin(t, null, (x) => navigate(x.url, x), true); pin.classList.add('xmc-ptile'); return pin; }
  function renderPin(t, cur, onOpen, acts) { // acts: Like and Bookmark on the tile when you point at it (More to explore)
    const m = pinPic(t), words = pinWords(t);
    const open = h('button', { type: 'button', className: 'xmc-pin-open', 'aria-label': 'Open the post by ' + ((t.author && t.author.name) || '') });
    if (m) {
      const box = h('span', { className: 'xmc-pin-pic' }, fadeIn(h('img', { src: photoUrl(m.thumb, 'small'), alt: m.alt || '', loading: 'lazy', decoding: 'async' })));
      box.style.aspectRatio = String(Math.max(1 / 2.2, (m.w || 4) / (m.h || 3)));
      if (m.type !== 'photo') box.append(h('span', { className: 'xmc-tile-play', 'aria-hidden': 'true' }, icon('play')));
      if ((t.media || []).length > 1) box.append(h('span', { className: 'xmc-tile-more', textContent: '+' + (t.media.length - 1) }));
      if (t.sensitive && settings.nsfw === 'blur') box.classList.add('sensitive');
      open.append(box);
    }
    if (words) open.append(h('span', { className: 'xmc-pin-words' + (m ? '' : ' only'), textContent: words.slice(0, 220) }));
    open.addEventListener('click', (e) => { e.stopPropagation(); if (onOpen) onOpen(t); else openPostView(t, true); });
    // The name and picture go to the account, as on a card (they were words only: a press on them did nothing, seen 2026-12-16)
    const who = t.author ? h(t.author.handle ? 'a' : 'div', { className: 'xmc-pin-who', ...(t.author.handle ? { href: '/' + t.author.handle, title: '@' + t.author.handle } : {}) }, t.author.avatar ? h('img', { src: t.author.avatar, alt: '', loading: 'lazy' }) : null, h('span', { textContent: t.author.name || '@' + t.author.handle })) : null;
    if (who && t.author.handle) who.addEventListener('click', (e) => { if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return; e.preventDefault(); e.stopPropagation(); navigate('/' + t.author.handle, t); });
    const pin = h('div', { className: 'xmc-pin' }, open, who);
    pin.dataset.id = t.id;
    if (acts && !t.person) {
      const bar = h('div', { className: 'xmc-pin-acts' }, actionBtn('like', 'Like'), actionBtn('bookmark', 'Bookmark'));
      if (m && m.type !== 'photo') pinPreview(pin, m, t);
      bar.addEventListener('click', (e) => { // (its own: a press inside the open post's page would otherwise act on the open post)
        const b = e.target.closest('[data-act]'); e.preventDefault(); e.stopPropagation();
        if (!b) return;
        Promise.resolve(act(t, b.dataset.act, b)).finally(() => updateActions(t, pin));
      });
      pin.append(bar);
    }
    const save = savePin(t);
    if (save) { save.addEventListener('click', (e) => { e.stopPropagation(); openFolderPicker(t, save); }); pin.append(save); }
    if (cur && cur.board) pin.append(h('button', { type: 'button', className: 'xmc-pin-x', title: 'Take it off this board', 'aria-label': 'Take it off this board', onclick: (e) => { e.stopPropagation(); XMCFolders.toggle(folders, cur.board.id, t); saveFolders(); updateActions(t); pin.remove(); libUi.head.querySelector('.xmc-libcount') && (libUi.head.querySelector('.xmc-libcount').textContent = XMCFolders.count(folders, cur.board.id) + ' pins'); toast('Taken off ' + cur.board.name, () => { XMCFolders.toggle(folders, cur.board.id, t); saveFolders(); updateActions(t); libDraw(); }); } }, icon('close')));
    tweetOf.set(pin, t);
    updateActions(t, pin);
    return pin;
  }
  // Under an open post, as under a pin on Pinterest: scroll down past it into more to explore (what is already loaded, most alike first
  // (XMCLogic.likeness); among equals the same person's posts, then the feed after this post, then before it; pictures first). A tile opens its post here; Esc comes back to this one.
  const EXPLORE_MAX = 240;
  function exploreList(t) {
    const mine = (t.author.handle || '').toLowerCase(), seen = new Set([t.id]), pics = [], words = [];
    const take = (x) => { if (!x || x.person || !x.author || x.promoted || seen.has(x.id)) return; seen.add(x.id); (pinPic(x) ? pics : words).push(x); };
    const cards = view.cards, i = cards.indexOf(t);
    for (const x of cards) if (x.author && (x.author.handle || '').toLowerCase() === mine) take(x);
    for (let k = i + 1; k < cards.length; k++) take(cards[k]);
    for (let k = i - 1; k >= 0; k--) take(cards[k]);
    const f = viewFeed(), ctx = passCtx(); // (then what has loaded but is not drawn yet: the columns under a page stay where they are)
    if (f) for (const x of f.items) if (XMCLogic.passes(x, ctx)) take(x);
    // most alike first ("more like this": the same account, accounts and hashtags it names, shared words); a tie keeps the order above
    const all = pics.concat(words).slice(0, EXPLORE_MAX * 2).map((x, k) => ({ x, k, n: XMCLogic.likeness(t, x) }));
    all.sort((p, q) => q.n - p.n || p.k - q.k);
    return all.slice(0, EXPLORE_MAX).map((o) => o.x);
  }
  // The close-up (Pinterest's opened pin): the post sits at the top left of a grid of tiles on the page's own colour, taking the width of a
  // few columns; the columns beside it start at the top, the ones under it start below it, and the whole page scrolls on into more. A gutter
  // on its left and a strip on its right (inside its span) keep room for the previous and next arrows, which placeNav puts just outside it.
  const CLOSE_GUTTER = 64;
  function exploreGrid(t, el, panel, after, open, keep) { // (t: what the grid is about: the post, or for a reply its post; open: what is shown, left out;
    // keep: the ids of the tiles it had, in order, when you come back to it: the same tiles in the same places, then the rest)
    const skip = (x) => open && x.id === open.id;
    let list = exploreList(t).filter((x) => !skip(x));
    if (keep && keep.length) {
      const by = new Map(list.map((x) => [x.id, x])), first = [];
      for (const id of keep) { const x = by.get(id) || state.byId.get(id); if (x && !skip(x)) { first.push(x); by.delete(id); } }
      const firstIds = new Set(first.map((x) => x.id));
      list = first.concat(list.filter((x) => !firstIds.has(x.id)));
    }
    if (list.length < 4) return null;
    const body = h('div', { className: 'xmc-pins xmc-explore-pins' });
    const sec = h('section', { className: 'xmc-explore', 'aria-label': 'More to explore' }, body);
    const g = { cols: [], heights: [], w: 0, shown: 0, sig: '' };
    const have = new Set(list.map((x) => x.id));
    const topUp = () => { // near the end of the tiles: take in what has loaded since, and ask the feed for more (Pinterest's grid goes on)
      if (list.length - g.shown > 10 || list.length >= EXPLORE_MAX) return;
      for (const x of exploreList(t)) if (!have.has(x.id) && !skip(x) && list.length < EXPLORE_MAX) { have.add(x.id); list.push(x); }
      const f = viewFeed();
      if (f && !f.exhausted && el.scrollTop > 0 && list.length - g.shown <= 10) wantMore(f); // (only once the grid is being scrolled: opening a post asks the feed for nothing)
    };
    const more = () => {
      topUp();
      const end = Math.min(list.length, g.shown + 40);
      for (; g.shown < end; g.shown++) {
        const x = list[g.shown];
        let k = 0;
        for (let i = 1; i < g.heights.length; i++) if (g.heights[i] < g.heights[k] - 1) k = i;
        const pin = renderPin(x, null, (p) => openPostView(p, true, null, { back: cameFrom() }), true);
        pin.dataset.n = g.shown; // (its place in the list: the columns hold the tiles out of order)
        g.cols[k].append(pin);
        g.heights[k] += pinHeight(x, g.w) + PIN_GAP;
      }
    };
    const lay = () => {
      const W = sec.clientWidth - CLOSE_GUTTER - 8;
      if (W <= 0) return;
      const n = Math.max(2, Math.floor((W + PIN_GAP) / (PIN_W + PIN_GAP)));
      const colW = Math.floor((W - PIN_GAP * (n - 1)) / n);
      const want = (panel.classList.contains('single') ? 640 : Math.max(900, Math.min(1180, W * 0.6))) + CLOSE_GUTTER; // (picture and words side by side need about 900 px; words alone read best narrower)
      let k = Math.max(2, Math.ceil((want + PIN_GAP) / (colW + PIN_GAP)));
      if (n - k < 2) k = n; // (narrow: the post across the top, the tiles under it)
      const span = k * colW + (k - 1) * PIN_GAP;
      const pw = span - CLOSE_GUTTER;
      // (Fit to screen zooms the panel, and a zoomed box's own left, top and width are zoomed too: given here divided by the zoom, so it takes exactly its
      // span; its height read as it is drawn. Without it the panel came out half as wide again as its room, over the tiles beside it.)
      const z = fitScale();
      panel.style.left = ((sec.offsetLeft + CLOSE_GUTTER) / z) + 'px';
      panel.style.top = (sec.offsetTop / z) + 'px';
      panel.style.width = (pw / z) + 'px';
      const ph = Math.ceil(panel.getBoundingClientRect().height);
      const sig = n + '|' + k + '|' + ph;
      if (sig === g.sig) { if (after) after(); return; }
      g.sig = sig;
      g.cols = Array.from({ length: n }, (_, i) => { const c = h('div', { className: 'xmc-pincol' }); if (i < k) c.style.paddingTop = (ph + 28) + 'px'; return c; });
      g.heights = g.cols.map((_, i) => (i < k ? ph + 28 : 0)); g.w = colW;
      const was = g.shown; g.shown = 0;
      body.style.paddingLeft = CLOSE_GUTTER + 'px';
      body.replaceChildren(...g.cols);
      while (g.shown < Math.max(was, 1) && g.shown < list.length) more();
      if (after) after();
    };
    const nearEnd = () => el.scrollTop + el.clientHeight > el.scrollHeight - 900;
    el.addEventListener('scroll', () => { if (nearEnd()) more(); }, { passive: true });
    const tick = setInterval(() => { if (!el.isConnected) { clearInterval(tick); return; } if (g.cols.length && nearEnd()) more(); }, 1000); // (at the very end the wheel makes no scroll: posts that load meanwhile still come in)
    sec._lay = lay;
    sec._shown = () => g.shown;
    sec._ids = () => list.slice(0, g.shown).map((x) => x.id);
    sec._fill = (n) => { while (g.shown < Math.min(n || 0, list.length)) { const was = g.shown; more(); if (g.shown === was) break; } }; // (as many tiles as there were, so the old scroll place exists)
    return sec;
  }
  function newBoard() {
    const box = h('input', { className: 'xmc-libname-in', type: 'text', placeholder: 'Name the board', maxLength: 50, 'aria-label': 'New board name', spellcheck: false });
    let done = false;
    const finish = (keep) => {
      if (done) return; done = true;
      const name = XMCFolders.cleanName(box.value);
      if (keep && name) { const f = XMCFolders.byName(folders, name) || XMCFolders.addFolder(folders, name); if (f) { saveFolders(); libUi.board = f.id; } else toast('That is as many boards as there can be (' + XMCFolders.MAX_FOLDERS + ').'); }
      libDraw();
    };
    box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); } });
    box.addEventListener('blur', () => finish(true));
    const btn = libUi.head.querySelector('.xmc-libnew');
    if (btn) btn.replaceWith(box); else libUi.head.append(box);
    box.focus({ preventScroll: true });
  }
  function deleteBoard(f) {
    const before = JSON.parse(JSON.stringify(folders));
    XMCFolders.removeFolder(folders, f.id);
    saveFolders();
    libUi.board = '';
    afterFolderChange(null);
    for (const c of view.cards) if (c && c.el) updateActions(c);
    toast('Deleted the board “' + f.name + '”', () => { folders = XMCFolders.normalize(before); saveFolders(); libUi.board = f.id; afterFolderChange(null); for (const c of view.cards) if (c && c.el) updateActions(c); });
  }

  // another tab changed the folders: the buttons on the cards drawn here follow; a folder on screen stays as it is until it is picked again
  function foldersChanged(next) {
    folders = next;
    for (const c of view.cards) if (c && c.el) updateActions(c);
    if (libUi.el) libDraw();
  }

  function muteAccount(handle) {
    const list = XMCSettings.handles(settings.mutedAccounts);
    if (!list.includes(handle.toLowerCase())) list.push(handle.toLowerCase());
    settings.mutedAccounts = list.join(', ');
    save();
    const c = passCtx();
    dropCards((t) => !XMCLogic.passes(t, c));
    view.sig = filterSig(); // already applied in place: don't rebuild the view and lose your place
    toast('Muted @' + handle + ' — manage in settings');
  }
  function muteQuotesOf(t) {
    if (!settings.mutedQuoteIds.includes(t.id)) settings.mutedQuoteIds = settings.mutedQuoteIds.concat(t.id).slice(-500);
    save();
    const c = passCtx();
    dropCards((x) => !XMCLogic.passes(x, c));
    view.sig = filterSig();
    toast('Hiding quotes of that post');
  }
  function openMore(t, button) {
    openMenu(button, [
      ['Mute @' + t.author.handle, () => muteAccount(t.author.handle)],
      ['Hide quotes of this post', () => muteQuotesOf(t)],
      ['Mute words…', () => openOptions('muting')],
      ['Copy post text', async () => {
        const plain = t.segs.map((s) => (s.t === 'text' ? s.v : s.t === 'url' ? s.href : s.t === 'mention' ? '@' + s.handle : '#' + s.tag)).join('');
        try { await navigator.clipboard.writeText(plain); toast('Copied'); } catch { toast('Couldn’t copy'); }
      }],
      ...(settings.reelsProfiles && settings.openIn === 'view' && !postView && t.el && t.el.isConnected && view.cards.includes(t) ? [['Open in Reels from here', () => enterReels(t)]] : []),
      ['Open in a new tab', () => window.open('https://' + location.host + t.url, '_blank', 'noopener')],
      ['Copy diagnostics', () => copyDiagnostics()],
      ['Save sample for the developer', () => saveSample()],
      ['Report a problem', () => reportProblem()],
    ]);
  }

  // ---------- media: download + viewer ----------
  function collectMedia(t) {
    // posts without media of their own may be quoting one that has some
    const own = t.media.map((m) => ({ m, src: t }));
    if (own.length) return own;
    return t.quoted && !t.quoted.unavailable ? t.quoted.media.map((m) => ({ m, src: t.quoted })) : [];
  }
  const hasMedia = (t) => collectMedia(t).length > 0;
  function mediaFiles(t, only) {
    const out = [];
    for (const [idx, { m, src }] of collectMedia(t).entries()) {
      if (only && m !== only) continue; // just this one (the image viewer)
      const base = (m.thumb.split('/').pop() || '').replace(/\.\w+(\?.*)?$/, '');
      let url, ext2;
      if (m.type === 'photo') {
        ext2 = (/\.(\w{3,4})(\?|$)/.exec(m.thumb) || [])[1] || 'jpg';
        url = `${m.thumb.split('?')[0]}?format=${ext2 === 'png' ? 'png' : 'jpg'}&name=orig`;
      } else {
        const v = m.mp4[0];
        if (!v) continue;
        url = v.url; ext2 = 'mp4';
      }
      out.push({
        url,
        filename: XMCLogic.buildDownloadPath(settings, {
          account: src.author.handle, name: src.author.name, tweetId: src.id, serial: idx + 1, hash: base,
          createdAt: src.createdAt, ext: ext2,
        }),
      });
    }
    return out;
  }
  async function downloadMedia(t, only) {
    const files = mediaFiles(t, only);
    if (!files.length) { toast('Nothing to download here (this video can only stream)'); return; }
    try {
      if (ext && ext.runtime && ext.runtime.sendMessage) {
        const res = await ext.runtime.sendMessage({
          type: 'xmc-download', files, saveAs: !!settings.dlAsk,
        });
        if (!res || !res.ok) throw new Error((res && res.error) || 'download failed');
      } else { // plain-page fallback (tests)
        for (const f of files) {
          const blob = await (await fetch(f.url)).blob();
          const a = h('a', { href: URL.createObjectURL(blob), download: f.filename.split('/').pop() });
          document.body.append(a); a.click(); a.remove();
        }
      }
    } catch (err) { console.warn('[xmc] download failed', err); toast('Download failed: ' + (err.message || err)); return; }
    toast(files.length > 1 ? `Downloading ${files.length} files…` : 'Downloading…');
    if (settings.dlHistory) recordDownload(t, files.length);
  }
  function recordDownload(t, n) {
    const src = collectMedia(t)[0].src;
    savedDownloads.set(src.id, { id: src.id, handle: src.author.handle, n, at: Date.now() });
    savedDownloads.set(t.id, { id: t.id, handle: t.author.handle, n, at: Date.now() });
    const list = [...savedDownloads.values()].sort((a, b) => b.at - a.at).slice(0, 5000);
    savedDownloads = new Map(list.map((e) => [e.id, e]));
    if (storage) storage.set({ dlHistory: list }).catch(() => {});
    updateActions(t);
  }

  let lightbox = null;
  function openLightbox(t, start) {
    const photos = t.media.filter((m) => m.type === 'photo');
    if (!photos.length) return;
    const prior = lightbox ? { entry: lightbox.entry, needEntry: lightbox.needEntry } : null; // (one viewer after another keeps the one history entry)
    if (lightbox) { lightbox.el.remove(); lightbox = null; }
    const img = h('img', { alt: '' });
    const prev = h('button', { className: 'xmc-lb-nav prev', type: 'button', title: 'Previous picture', 'aria-label': 'Previous picture', onclick: (e) => { e.stopPropagation(); stepLightbox(-1); } }, icon('prev'));
    const next = h('button', { className: 'xmc-lb-nav next', type: 'button', title: 'Next picture', 'aria-label': 'Next picture', onclick: (e) => { e.stopPropagation(); stepLightbox(1); } }, icon('next'));
    const close = h('button', { className: 'xmc-lb-close', type: 'button', title: 'Close (Esc)', onclick: () => closeLightbox() }, icon('close'));
    const tools = h('div', { className: 'xmc-lb-tools', onclick: (e) => e.stopPropagation() },
      h('button', { className: 'xmc-lb-btn', type: 'button', title: 'Download this image' + keyHint('download'), onclick: () => downloadMedia(t, lightbox && lightbox.photos[lightbox.i]) }, icon('download')),
      h('button', { className: 'xmc-lb-btn', type: 'button', title: 'Copy link to the post' + keyHint('share'), onclick: () => copyLink(t) }, icon('link')));
    const el = h('div', { id: 'xmc-lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Photo', onclick: () => closeLightbox() }, img, prev, next, close, tools);
    const was = document.activeElement;
    img.addEventListener('click', (e) => e.stopPropagation());
    let wheelAt = 0; // the wheel steps between the pictures, as it does in the panel (a trackpad sends a burst: one step per flick)
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const d = wheelPx(e, Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX);
      if (!lightbox || lightbox.photos.length < 2 || Math.abs(d) < 4 || e.timeStamp - wheelAt < 380) return;
      wheelAt = e.timeStamp; stepLightbox(d > 0 ? 1 : -1);
    }, { passive: false });
    lightbox = { el, img, photos, i: start, prev, next, was, t, entry: false, needEntry: false };
    // The viewer has a history entry of its own, so Back (the button, the mouse's, Alt+Left) closes it and nothing behind it moves; never while X's hidden
    // side is on, or on its way to, a post's page (the entry would be that page's): it is added the moment that has ended, as the panel's is.
    if (prior) { lightbox.entry = prior.entry; lightbox.needEntry = prior.needEntry; }
    else if (!state.peek && !state.posting && !onPostPage() && !isModalRoute()) { try { window.history.pushState({ xmcLb: true }, '', location.href); lightbox.entry = true; } catch { /* ignore */ } }
    else lightbox.needEntry = true;
    document.body.append(el);
    close.focus({ preventScroll: true });
    document.documentElement.classList.add('xmc-viewer'); // lets the page hook route Escape/arrows to us
    stepLightbox(0);
  }
  function stepLightbox(d) {
    if (!lightbox) return;
    const L = lightbox;
    L.i = Math.max(0, Math.min(L.photos.length - 1, L.i + d));
    L.img.src = photoUrl(L.photos[L.i].thumb, 'large');
    L.prev.hidden = L.i === 0; L.next.hidden = L.i === L.photos.length - 1;
  }
  // fromBack: the person pressed Back, which has taken the viewer's own history entry away already; otherwise it is taken away here
  function closeLightbox(fromBack) {
    if (lightbox) {
      const was = lightbox.was, entry = lightbox.entry;
      lightbox.el.remove(); lightbox = null;
      if (was && was.isConnected) was.focus({ preventScroll: true });
      if (fromBack !== true && entry && window.history.state && window.history.state.xmcLb) stepBack();
    }
    document.documentElement.classList.remove('xmc-viewer');
  }
  function ensureViewerEntry() {
    if (!lightbox || !lightbox.needEntry || needEntry) return; // (the panel's own entry first, if it is still to be added)
    if (state.peek || state.posting || onPostPage() || isModalRoute() || Date.now() - ownBackAt < 1500) return;
    lightbox.needEntry = false;
    if (!(window.history.state && window.history.state.xmcLb)) { try { window.history.pushState({ xmcLb: true }, '', location.href); lightbox.entry = true; trace('history', 'viewer entry added after the visit'); } catch { /* ignore */ } }
  }

  // ---------- the post panel ----------
  // Opens a post over the columns: its pictures at full size on one side, the words, actions and comments on the other. Esc, the
  // backdrop or the cross closes it and the columns are exactly as they were; the arrow keys go to the next or previous post.
  let postView = null; // { t, el, panel, side }
  let panelOpener = null; // what had the keyboard focus when the panel opened, so closing it gives the focus back
  function viewMedia(t) {
    let photo = 0;
    return t.media.map((m) => {
      const box = h('div', { className: 'xmc-vm' + (t.sensitive ? ' sensitive' : '') });
      if (m.type === 'photo') {
        const img = h('img', { src: photoUrl(m.thumb, 'large'), alt: m.alt || '', decoding: 'async' }); img.dataset.lb = String(photo++);
        if (m.w && m.h && m.h > m.w * 2.4) box.classList.add('xmc-tall'); // (Reels shows a very tall picture at full width and lets it scroll; any other whole)
        img.tabIndex = 0; img.setAttribute('role', 'button'); img.setAttribute('aria-label', 'Open photo full size');
        box.style.setProperty('--xmc-vbg', 'url("' + photoUrl(m.thumb, 'large') + '")'); // (the same address as the picture: nothing more to download)
        box.classList.add('xmc-loading');
        const arrived = () => box.classList.remove('xmc-loading');
        img.addEventListener('load', arrived); img.addEventListener('error', arrived); setTimeout(arrived, 8000);
        box.append(img);
      }
      else box.append(renderVideo(m, t));
      if (t.sensitive) box.append(h('button', { className: 'xmc-reveal', type: 'button', textContent: 'Sensitive content \u2014 click to view', onclick: (e) => { e.stopPropagation(); box.classList.remove('sensitive'); e.currentTarget.remove(); } }));
      return box;
    });
  }
  // A post with several pictures shows one at a time in the panel, with arrows and a dot for each, so the person can see how many there are
  // The words' side scrolls, and a system scrollbar that hides itself until the mouse moves (an overlay one, as on most Linux) gave no sign that there was more:
  // so the bar is drawn here: it shows while the words scroll (and when the mouse is on it) and fades a moment after, and can be dragged or pressed on.
  // The ordinary panel: once the row of the post's buttons has scrolled out of the words' side, a slim row with the author and the same buttons stays at its top
  // (over the comments, not in their flow: nothing moves when it comes and goes). Its buttons are copies with the same data-act, so the panel's click handler
  // and updateActions treat them as the ones below.
  function stickyActions(panel, side, t) {
    const actions = side.querySelector(':scope > .xmc-actions');
    if (!actions) return;
    const row = actions.cloneNode(true);
    for (const b of row.querySelectorAll('button')) b.tabIndex = -1;
    const bar = h('div', { className: 'xmc-vsticky', hidden: true, 'aria-hidden': 'true' }, h('span', { className: 'xmc-vsticky-av' }, h('img', { src: t.author.avatar, alt: '' })), row);
    panel.append(bar);
    const sync = () => {
      const gone = actions.getBoundingClientRect().bottom < side.getBoundingClientRect().top + 6;
      if (bar.hidden === gone) bar.hidden = !gone;
      if (gone) { const w = side.clientWidth + 'px'; if (bar.style.width !== w) bar.style.width = w; }
    };
    let queued = 0;
    const soon = () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; sync(); }); };
    side.addEventListener('scroll', soon, { passive: true });
    if (typeof ResizeObserver !== 'undefined') { const ro = new ResizeObserver(soon); ro.observe(side); (panel._so = panel._so || []).push(ro); }
  }
  function sideScrollbar(panel, side) {
    const thumb = h('div', { className: 'xmc-vsthumb' });
    const bar = h('div', { className: 'xmc-vscroll', 'aria-hidden': 'true' }, thumb);
    const sync = () => {
      const ch = side.clientHeight, sh = side.scrollHeight, on = sh > ch + 2;
      bar.hidden = !on;
      if (!on) return;
      const track = bar.clientHeight, len = Math.max(28, Math.round(track * ch / sh));
      thumb.style.height = len + 'px';
      thumb.style.transform = 'translateY(' + Math.round((track - len) * side.scrollTop / (sh - ch)) + 'px)';
    };
    let queued = 0, hideAt = 0, dragging = false;
    const soon = () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; sync(); }); };
    const seen = () => { bar.classList.add('xmc-on'); clearTimeout(hideAt); hideAt = setTimeout(() => { if (!dragging) bar.classList.remove('xmc-on'); }, 900); } // (while the words scroll, and a moment after)
    side.addEventListener('scroll', () => { soon(); seen(); }, { passive: true });
    thumb.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      dragging = true; seen();
      thumb.setPointerCapture(e.pointerId);
      const y0 = e.clientY, top0 = side.scrollTop, k = (side.scrollHeight - side.clientHeight) / Math.max(1, bar.clientHeight - thumb.offsetHeight);
      const move = (m) => { side.scrollTop = top0 + (m.clientY - y0) * k; };
      const up = () => { dragging = false; seen(); thumb.removeEventListener('pointermove', move); thumb.removeEventListener('pointerup', up); thumb.removeEventListener('pointercancel', up); };
      thumb.addEventListener('pointermove', move); thumb.addEventListener('pointerup', up); thumb.addEventListener('pointercancel', up);
    });
    bar.addEventListener('pointerdown', (e) => { if (e.target !== bar) return; e.stopPropagation(); side.scrollBy({ top: (e.clientY < thumb.getBoundingClientRect().top ? -1 : 1) * side.clientHeight * 0.9 }); }); // (on the track: a page up or down)
    panel.append(bar);
    if (typeof ResizeObserver !== 'undefined' && typeof MutationObserver !== 'undefined') {
      const ro = new ResizeObserver(soon), mo = new MutationObserver(soon);
      ro.observe(side); ro.observe(panel); mo.observe(side, { childList: true, subtree: true });
      panel._so = [ro, mo]; // (let go when the panel closes)
    }
    soon();
  }
  function carousel(pane) {
    const slides = [...pane.querySelectorAll(':scope > .xmc-vm')];
    if (slides.length < 2) return;
    let i = 0;
    const dots = h('div', { className: 'xmc-dots', 'aria-hidden': 'true' }, ...slides.map(() => h('i')));
    const prev = h('button', { className: 'xmc-cnav prev', type: 'button', title: 'Previous picture', 'aria-label': 'Previous picture', onclick: (e) => { e.stopPropagation(); pane._go(-1); } }, icon('prev'));
    const next = h('button', { className: 'xmc-cnav next', type: 'button', title: 'Next picture', 'aria-label': 'Next picture', onclick: (e) => { e.stopPropagation(); pane._go(1); } }, icon('next'));
    pane._go = (d) => {
      if (d) pane.dataset.dir = d > 0 ? 'n' : 'p'; // (the new picture slides in from that side)
      i = Math.max(0, Math.min(slides.length - 1, i + d));
      slides.forEach((sl, k) => { sl.hidden = k !== i; if (k !== i) for (const v of sl.querySelectorAll('video')) v.pause(); });
      [...dots.children].forEach((dot, k) => dot.classList.toggle('on', k === i));
      prev.hidden = i === 0; next.hidden = i === slides.length - 1;
    };
    pane._pos = () => [i, slides.length];
    pane.classList.add('xmc-car');
    pane.append(prev, next, dots);
    pane._go(0);
    // the wheel flicks between the pictures (a trackpad sends a burst: one step per flick, not one per event)
    let wheelAt = 0;
    pane.addEventListener('wheel', (e) => {
      if (pane.closest('.xmc-explorable') && pane.querySelectorAll(':scope > .xmc-vm').length < 2) return; // (one picture: the wheel goes down to more to explore)
      e.preventDefault();
      const d = wheelPx(e, Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX);
      if (Math.abs(d) < 4 || e.timeStamp - wheelAt < 380) return;
      wheelAt = e.timeStamp; pane._go(d > 0 ? 1 : -1);
    }, { passive: false });
    // the left or right third of a picture steps to the previous or next one; the middle opens it full size (so does a third with nowhere to go)
    const side = (e) => {
      const img = e.target.closest && e.target.closest('img[data-lb]');
      if (!img || img.closest('.sensitive')) return '';
      const r = img.getBoundingClientRect(), f = (e.clientX - r.left) / (r.width || 1);
      const k = slides.findIndex((x) => !x.hidden);
      return f < 0.3 && k > 0 ? 'l' : f > 0.7 && k < slides.length - 1 ? 'r' : '';
    };
    pane.addEventListener('pointermove', (e) => { const sd = side(e); if ((pane.dataset.side || '') !== sd) pane.dataset.side = sd; });
    pane.addEventListener('pointerleave', () => { pane.dataset.side = ''; });
    pane.addEventListener('click', (e) => {
      if (e.detail === 0) return; // Enter on a focused picture opens it
      const sd = side(e);
      if (sd) { e.preventDefault(); e.stopPropagation(); pane._go(sd === 'r' ? 1 : -1); }
    });
  }
  // a short row of the same person's other posts that we already have (nothing is fetched), to carry on from this one
  // Under an open post: more from the same person (what is loaded, the library and the folders), then, for each folder it is in, the rest of that folder:
  // something to go on to, as a board's other pins are on Pinterest. A tile opens its post in the panel.
  function moreStrip(title, list) {
    const tiles = list.map((x) => {
      const pic = (x.media || []).find((m) => m.thumb);
      const tile = h('button', { className: 'xmc-more-tile' + (pic ? '' : ' words'), type: 'button', title: 'Open this post', onclick: (e) => { e.stopPropagation(); openPostView(x, true); } },
        pic ? fadeIn(h('img', { src: photoUrl(pic.thumb, 'small'), alt: '', loading: 'lazy', decoding: 'async' })) : h('span', { textContent: (x.segs || []).map((s) => (s.t === 'text' ? s.v : s.label || '')).join('').trim().slice(0, 90) }));
      if (pic && pic.type !== 'photo') tile.append(h('i', { className: 'xmc-more-play' }));
      return tile;
    });
    return h('div', { className: 'xmc-morefrom' }, h('div', { className: 'xmc-more-head', textContent: title }), h('div', { className: 'xmc-more-row' }, ...tiles));
  }
  function moreFrom(t) {
    const mine = t.author.handle.toLowerCase(), out = [];
    const seen = new Set([t.id]), found = [];
    const take = (x) => { if (!x || !x.author || x.repostedBy || x.replyToId || seen.has(x.id) || x.author.handle.toLowerCase() !== mine) return; seen.add(x.id); found.push(x); };
    for (const x of state.byId.values()) take(x);
    if (settings.folderButton) {
      for (const p of lib.posts.values()) if (p.t && p.t.author && p.t.author.handle.toLowerCase() === mine) take(state.byId.get(p.id) || copyPost(p.id, p.t, p.at));
      for (const [id, p] of Object.entries(folders.posts)) if (p.t && p.t.author && p.t.author.handle.toLowerCase() === mine) take(state.byId.get(id) || copyPost(id, p.t, p.at));
    }
    found.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (found.length >= 2) out.push(moreStrip('More from @' + t.author.handle, found.slice(0, 8)));
    if (settings.folderButton) {
      for (const fid of XMCFolders.foldersOf(folders, t.id).slice(0, 3)) {
        const f = folders.folders.find((x) => x.id === fid);
        const list = XMCFolders.postsIn(folders, fid).filter((p) => p.id !== t.id).slice(0, 8).map((p) => state.byId.get(p.id) || copyPost(p.id, p.t, p.at));
        if (f && list.length) out.push(moreStrip('Also in ' + f.name, list));
      }
    }
    return out.length ? (out.length === 1 ? out[0] : h('div', { className: 'xmc-morewrap' }, ...out)) : null;
  }
  // the replies to one comment that came with its post's comments (X sends a few of each; the rest are on X)
  function repliesTo(d, id) {
    const out = [], seen = new Set([id]);
    const walk = (pid, depth) => {
      for (const x of d.replies) {
        if (x.replyToId !== pid || seen.has(x.id)) continue;
        seen.add(x.id); out.push(Object.assign(x, { depth: Math.min(depth, 1) })); walk(x.id, depth + 1);
      }
    };
    walk(id, 0);
    return out;
  }
  function viewSide(t, focusBox, parent) {
    const side = h('div', { className: 'xmc-vside' });
    { const lang = langOf(t); if (lang) side.lang = lang; }
    const ctxHost = h('div', { className: 'xmc-vctx' }, ...(parent ? [] : contextChain(t).filter(usable).map((p) => renderParentContext(p, onlyWords(t)))));
    // a reply whose parent we do not have yet keeps the room for it (a grey placeholder), so the post's own words do not jump when it arrives
    if (!parent && t.replyToId && !ctxHost.children.length) {
      ctxHost.append(h('div', { className: 'xmc-sk xmc-vctx-sk' }, h('i'), h('div', {}, h('b'), h('b'))));
      let tries = 0; // if nothing else fills it (a post with no comments to load), look for it a few times, then give the room back
      const look = () => {
        if (!ctxHost.isConnected || !ctxHost.querySelector('.xmc-vctx-sk')) return;
        const chain = contextChain(t).filter(usable);
        if (chain.length || ++tries > 12) {
          const was = side.scrollHeight;
          ctxHost.replaceChildren(...chain.map((p) => renderParentContext(p, onlyWords(t))));
          if (side.scrollTop > 0) side.scrollTop += side.scrollHeight - was;
        } else setTimeout(look, 500);
      };
      setTimeout(look, 500);
    }
    if (parent) side.append(h('button', { className: 'xmc-vback', type: 'button', title: 'Back to the post (Esc)', onclick: (e) => { e.stopPropagation(); openPostView(parent, true); } }, icon('prev'), h('span', { textContent: 'Back to @' + parent.author.handle + '\u2019s post' })));
    side.append(ctxHost);
    const sub = h('div', { className: 'xmc-sub' }, '@' + t.author.handle + ' \u00b7 ', // the time is a real link to the post on X, as on every social site
      h('a', { className: 'xmc-time', href: new URL(t.url, location.origin).href, target: '_blank', rel: 'noopener', title: 'Open this post on X \u00b7 ' + new Date(t.createdAt).toLocaleString(), textContent: relTime(t.createdAt),
        onclick: (e) => { if (settings.openIn === 'sametab' && !(e.ctrlKey || e.metaKey || e.shiftKey)) { e.preventDefault(); openOnX(t); } } }));
    side.append(h('div', { className: 'xmc-head' },
      h('a', { className: 'xmc-avatar xmc-nav', href: '/' + t.author.handle, tabIndex: -1, 'aria-hidden': 'true' }, h('img', { src: t.author.avatar, alt: '' })),
      h('div', { className: 'xmc-who' }, h('a', { className: 'xmc-name xmc-nav', href: '/' + t.author.handle }, t.author.name, badge(t.author)), sub)));
    const wordsEl = h('div', { className: 'xmc-text' + (onlyWords(t) ? ' big' : '') }, renderSegs(t.segs));
    if (t.segs.length) side.append(wordsEl);
    let xlBtn = null;
    if (needsTranslation(t)) { xlBtn = h('button', { className: 'xmc-translate', type: 'button', textContent: 'Translate post', title: 'Translates it here, using X\u2019s own translation' }); side.append(xlBtn); if (t.segs.length) wireTranslate(xlBtn, wordsEl, t, parent || null); }
    if (t.card) side.append(renderLinkCard(t.card));
    if (t.quoted) side.append(renderQuote(t.quoted));
    if (t.thread && t.thread.length) side.append(renderThread(t));
    const actions = h('div', { className: 'xmc-actions' });
    if (parent) actions.append(actionBtn('reply', 'Reply'), actionBtn('like', 'Like'), actionBtn('bookmark', 'Bookmark'));
    else actions.append(actionBtn('reply', 'Comments'), actionBtn('repost', T('repost')), actionBtn('like', 'Like'), actionBtn('bookmark', 'Bookmark'), ...[folderBtn(t)].filter(Boolean));
    actions.append(hasMedia(t) ? actionBtn('download', 'Download media', 'download') : h('span', { className: 'xmc-act xmc-gap', 'aria-hidden': 'true' }, icon('download'))); // (an empty slot keeps the icons where they are on every card)
    actions.append(actionBtn('share', 'Copy link', 'link'));
    if (t.counts.views) actions.append(h('span', { className: 'xmc-views xmc-n', textContent: fmt(t.counts.views) + ' views' }));
    if (settings.panelKeys) for (const b of actions.querySelectorAll('[data-act]')) { const k = keyHint(b.dataset.act, true); if (k) { b.title += ' (' + k + ')'; b.setAttribute('aria-keyshortcuts', k); } }
    side.append(actions);
    const more = parent ? null : moreFrom(t);
    if (more) side.append(more);
    const panel = h('div', { className: 'xmc-replies' }, ...(parent ? [] : [0, 1, 2].map(() => h('div', { className: 'xmc-sk' }, h('i'), h('div', {}, h('b'), h('b'), h('b'))))));
    side.append(panel);
    if (parent) {
      const d = state.details.get(parent.id);
      fillReplies(panel, parent, { data: { replies: d ? repliesTo(d, t.id) : [], more: false } }, t);
      if (focusBox) { const box = side.querySelector('.xmc-cbox'); if (box) box.focus({ preventScroll: true }); }
    } else if (t.counts.reply > 0) {
      Promise.race([loadReplies(t, { wanted: () => panel.isConnected }), sleep(30000).then(() => ({ why: 'This is taking too long.' }))]).then((res) => {
        if (!panel.isConnected) return;
        if (!res || !res.data) { state.commentFails.push(Date.now()); featFail('comments', (res && res.why) || 'no comments came'); } else featOk('comments');
        const chain = contextChain(t).filter(usable);
        if (ctxHost.querySelector('.xmc-vctx-sk') || !ctxHost.children.length) { // the post this answers: in the room kept for it (and the panel scrolled by any difference, so nothing you are reading moves)
          const was = side.scrollHeight;
          ctxHost.replaceChildren(...chain.map((p) => renderParentContext(p, onlyWords(t))));
          if (side.scrollTop > 0) side.scrollTop += side.scrollHeight - was;
        }
        fillReplies(panel, t, res); updateActions(t);
        if (focusBox) { const box = side.querySelector('.xmc-cbox'); if (box) box.focus({ preventScroll: true }); }
      });
    } else { fillReplies(panel, t, { data: { replies: [], more: false } }); if (focusBox) { const box = side.querySelector('.xmc-cbox'); if (box) box.focus({ preventScroll: true }); } }
    return side;
  }
  // The blur behind an open post must never cost smoothness: if the first moments of an opening drop frames, it goes off for the
  // session, and after three such openings it is switched off in the settings.
  const blurGuard = { off: false, strikes: 0 };
  function watchBlur() {
    if (!settings.blurBehind || blurGuard.off) return;
    let last = performance.now(), slow = 0;
    const end = last + 900;
    const step = (now) => {
      if (now - last > 110) slow++;
      last = now;
      if (now < end && postView) { requestAnimationFrame(step); return; }
      if (slow >= 2) {
        blurGuard.off = true; blurGuard.strikes++;
        root.classList.remove('xmc-blur');
        if (blurGuard.strikes >= 3) { settings.blurBehind = false; save(); }
      }
    };
    requestAnimationFrame(step);
  }
  function openPostView(t, still, focusBox, opts) {
    if (t && t.person) { navigate(t.url, t); return; } // (a person has no panel: their profile)
    const parent = opts && opts.parent;
    trace('panel-open', t.id + (parent ? ' (comment)' : '') + (postView ? ' (switch)' : ''));
    const reopen = !!postView;
    const reels = opts && typeof opts.reels === 'boolean' ? opts.reels : reopen ? !!postView.reels : reelsWanted(); // (stepping keeps what it was; a first open is in Reels when it is wanted; the Reels key says which)
    if (!parent && reopen) wantMoreIfNear(t); // (stepping, not a first click: that one is never held back)
    // a video of this post that is playing (or previewing) behind the panel hands over to the panel's own: the one behind stops, the
    // panel's starts where it was; any other video that is playing stops too, so two never play at once
    const live = [...document.querySelectorAll('video')].find((v) => !v.paused && !v.dataset.gif);
    const carry = live && !reopen && t.el && t.el.contains(live) ? { at: live.currentTime, muted: live.muted && live.dataset.preview !== '1' } : null;
    for (const v of document.querySelectorAll('video')) if (!v.paused && !v.dataset.gif) { delete v.dataset.preview; v.controls = true; v.pause(); }
    if (!reopen) panelOpener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    closePostView(reopen, reopen);
    closeMenu();
    // a comment without a picture of its own keeps the post's picture beside it, so the panel does not change shape when you step in and out
    const shown = t.media.length || !parent || !parent.media.length ? t : parent;
    const media = shown.media.length ? h('div', { className: 'xmc-vmediapane' }, ...viewMedia(shown)) : null;
    if (media && shown !== t) media.dataset.owner = 'parent';
    if (media) carousel(media);
    const side = viewSide(t, focusBox, parent);
    const mediaHost = reels && !parent && media ? h('div', { className: 'xmc-vmwrap' }, media) : media; // (in Reels the rail sits on the post, not scrolling with it)
    const closeBtn = h('button', { className: 'xmc-vclose', type: 'button', title: 'Close (Esc)', 'aria-label': 'Close' }, icon('close')); // (in the panel's top right corner: its own, not the page's)
    const panel = h('div', { className: 'xmc-vpanel' + (media ? '' : ' single') }, mediaHost, side, closeBtn);
    sideScrollbar(panel, side);
    if (!reels && !parent) stickyActions(panel, side, t);
    const idx = view.cards.indexOf(t);
    const nav = (d, ic, label) => h('button', { className: 'xmc-vnav ' + (d < 0 ? 'prev' : 'next'), type: 'button', title: label, hidden: idx < 0 || !view.cards[idx + d], onclick: (e) => { e.stopPropagation(); stepPostView(d); } }, icon(ic));
    const el = h('div', { className: 'xmc-view' + (still ? ' xmc-still' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Post by ' + t.author.name }, panel, nav(-1, 'prev', 'Previous post (\u2190)'), nav(1, 'next', 'Next post (\u2192)'),
      h('button', { className: 'xmc-vkeys', type: 'button', title: 'Keyboard shortcuts', 'aria-label': 'Keyboard shortcuts', onclick: (e) => { e.stopPropagation(); keyLegend(el); } }, icon('keyboard')));
    if (reels && !parent) { // double-click a picture or video: like it, with a heart where it was pressed (a post already liked is not unliked)
      el.addEventListener('dblclick', (e) => {
        if (!settings.doubleLike || !e.target.closest('.xmc-vmwrap') || e.target.closest('button, a, .xmc-vrail, .xmc-vfeed, .xmc-reveal, .xmc-vprog')) return;
        e.preventDefault(); e.stopPropagation(); clearTimeout(lbWait);
        const wrap = el.querySelector('.xmc-vmwrap'), r = wrap.getBoundingClientRect(), z = r.width && wrap.offsetWidth ? r.width / wrap.offsetWidth : 1;
        const burst = h('div', { className: 'xmc-burst', 'aria-hidden': 'true' }, icon('like'));
        burst.style.left = Math.round((e.clientX - r.left) / z) + 'px'; burst.style.top = Math.round((e.clientY - r.top) / z) + 'px';
        wrap.append(burst); setTimeout(() => burst.remove(), 240);
        if (!t.state.liked) act(t, 'like', (postView && postView.rail && postView.rail.querySelector('[data-act="like"]')) || null);
      }, true); // (capture: a video's own controls turn a double-click into full screen)
    }
    if (opts && opts.dir) el.classList.add(opts.dir > 0 ? 'xmc-sd' : 'xmc-su'); // (slides in from below going forward, from above going back)
    el.addEventListener('click', (e) => {
      if (e.target.closest('.xmc-vclose') || (e.target === el && !reels)) { closePostView(); return; } // (in Reels the empty page round the post is not a way out: Esc and the cross are)
      const btn = e.target.closest('[data-act]');
      if (btn) {
        e.preventDefault(); e.stopPropagation();
        const kind = btn.dataset.act;
        if (kind === 'reply') { const box = side.querySelector('.xmc-cbox'); if (box) { box.scrollIntoView({ block: 'nearest' }); box.focus(); } }
        else if (kind === 'conversation') window.open(new URL(t.url, location.origin).href, '_blank', 'noopener');
        else if (parent) { // a comment: X's own buttons are only on its post's page, so like goes through that; the rest are ours
          if (kind === 'like') likeComment(parent, t, () => updateActions(t));
          else if (kind === 'bookmark') bookmarkComment(parent, t, () => updateActions(t));
          else if (kind === 'share') copyLink(t);
          else if (kind === 'download') downloadMedia(t);
        } else act(t, kind, btn);
        return;
      }
      const lb = e.target.closest('[data-lb]');
      if (lb) {
        e.preventDefault();
        if (lb.closest('.sensitive')) return;
        const open = () => openLightbox(lb.closest('[data-owner="parent"]') ? parent : t, Number(lb.dataset.lb));
        if (reels && settings.doubleLike && !parent) { if (e.detail > 1) return; clearTimeout(lbWait); lbWait = setTimeout(open, 260); } // (the second press of a double-click likes: the viewer waits to see)
        else open();
        return;
      }
      const near = e.target.closest('.xmc-tpost, .xmc-pctx');
      if (near && !e.target.closest('a[href], video, .xmc-reveal')) { e.preventDefault(); navigate(near.dataset.href, null); return; }
      const quote = e.target.closest('.xmc-quote[data-href]');
      if (quote && !e.target.closest('a[href]')) { openHref(quote.dataset.href, cameFrom()); return; }
      const nl = e.target.closest('a.xmc-nav');
      if (nl) { e.preventDefault(); navigate(nl.getAttribute('href'), t); }
    });
    el.addEventListener('wheel', (e) => { if (e.target === el && !el.classList.contains('xmc-explorable')) e.preventDefault(); }, { passive: false }); // not onto the columns or X's page behind (a view with more to explore scrolls itself, and stops at its end)
    // Shift and the wheel, anywhere on the panel (over the comments too), go through the posts: no reaching over to the arrow keys
    el.addEventListener('wheel', (e) => {
      if (!e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault(); e.stopImmediatePropagation();
      wheelStep(e, wheelPx(e, Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX)); // (a Mac sends Shift and the wheel as a sideways scroll)
    }, { passive: false, capture: true });
    root.append(el);
    // The arrows to the next and previous post sit just outside the panel, level with its middle (on a wide screen they were at the edges of the
    // screen, a thousand pixels from it); with no room outside, over its edges. They follow the panel as it grows with the comments and with the window.
    const prevBtn = el.querySelector(':scope > .xmc-vnav.prev'), nextBtn = el.querySelector(':scope > .xmc-vnav.next');
    const placeNav = () => {
      if (!el.isConnected) return;
      // (Fit to screen zooms the panel, and its own offset sizes are unzoomed: times the zoom, or the next arrow sat on the post's words. Not its drawn box: that
      // is still small while the panel grows open.)
      const z = fitScale(), L = panel.offsetLeft * z, W = panel.offsetWidth * z, mid = Math.round((panel.offsetTop + panel.offsetHeight / 2) * z - 20), roomy = L >= 64;
      for (const b of [prevBtn, nextBtn]) { b.style.top = mid + 'px'; b.style.marginTop = '0'; b.style.right = 'auto'; }
      if (reels && postView && postView.rail) return; // (they are in the rail)
      if (reels) { // up and down, one above the other, at the right of the post
        const left = el.clientWidth - (L + W) >= 64 ? L + W + 16 : el.clientWidth - 56;
        prevBtn.style.left = nextBtn.style.left = left + 'px';
        prevBtn.style.top = (mid - 28) + 'px'; nextBtn.style.top = (mid + 28) + 'px';
        return;
      }
      prevBtn.style.left = (roomy ? L - 56 : 12) + 'px';
      nextBtn.style.left = (roomy ? L + W + 16 : el.clientWidth - 52) + 'px';
    };
    placeNav();
    if (typeof ResizeObserver !== 'undefined') { const ro = new ResizeObserver(placeNav); ro.observe(panel); ro.observe(el); el._ro = ro; }
    // whether there is a post to go to is looked at again as the feed changes (it was looked at once, when the panel opened: an arrow that was off because the next post was not drawn yet stayed off)
    const syncNav = () => {
      if (!el.isConnected || postView == null || postView.el !== el || parent) return;
      const f = viewFeed(), more = !!f && !f.exhausted && !view.caughtUp; // (at the end of what is loaded the arrow stays, and waits for more)
      prevBtn.hidden = !walkTarget(-1);
      nextBtn.hidden = !(walkTarget(1) || more);
    };
    postView = { t, el, panel, side, parent, syncNav, reels, back: (opts && opts.back) || null };
    if (settings.exploreMore && !reels) { // (a reply too: the grid is about the post it answers)
      const ex = exploreGrid(parent || t, el, panel, placeNav, t, opts && opts.restore && opts.restore.ids);
      if (ex) { for (const m of side.querySelectorAll(':scope > .xmc-morefrom')) if (/^More from/.test(m.textContent)) m.remove(); el.classList.add('xmc-explorable'); el.append(ex); ex._lay(); if (opts && opts.restore && opts.restore.y > 0) { ex._fill(opts.restore.shown); el.scrollTop = opts.restore.y; } const ro = new ResizeObserver(() => ex._lay()); ro.observe(ex); ro.observe(panel); ex._ro = ro; }
    }
    root.classList.toggle('xmc-reels', reels);
    if (settings.reelsFocus) { applyPanels(); positionTab(); } // (the menu folds and the right panel slides away as Reels comes up)
    if (reels && !parent) { // one rail on the post: up, the post's own buttons (the row that is under its words in the ordinary panel), down
      const actions = side.querySelector(':scope > .xmc-actions');
      const rail = h('div', { className: 'xmc-vrail' }, prevBtn, ...(actions ? [actions] : []), nextBtn);
      for (const b of [prevBtn, nextBtn]) for (const k of ['top', 'left', 'right', 'marginTop']) b.style[k] = '';
      (mediaHost || panel).append(rail);
      postView.rail = rail;
      const feedSwitch = reelsFeedSwitch();
      if (feedKind() === 'profile') { // (the chip and the switch side by side)
        const top = h('div', { className: 'xmc-vtop' }, reelsWho(t));
        if (feedSwitch) top.append(feedSwitch);
        (mediaHost || panel).append(top);
      } else if (feedSwitch) (mediaHost || panel).append(feedSwitch);
    }
    if (reels && settings.reelsQuiet) quietWatch(el);
    if (reels) {
      prevBtn.title = 'Previous post (\u2191)'; prevBtn.setAttribute('aria-label', 'Previous post'); nextBtn.title = 'Next post (\u2193)'; nextBtn.setAttribute('aria-label', 'Next post');
      if (media) { // the wheel over the post goes to the next or previous post
        media.addEventListener('wheel', (e) => {
          const tall = e.target.closest && e.target.closest('.xmc-vm.xmc-tall');
          if (tall && tall.scrollHeight > tall.clientHeight + 2) { // a very tall picture: the wheel scrolls it, and goes on to the next post only from a fresh flick at its end
            const edge = e.deltaY > 0 ? tall.scrollTop + tall.clientHeight >= tall.scrollHeight - 2 : tall.scrollTop <= 2;
            if (!edge || e.timeStamp - tallWheelAt < 260) { tallWheelAt = e.timeStamp; e.stopPropagation(); return; } // (not on to the carousel's own wheel: the picture scrolls, which is the default)
          }
          e.preventDefault(); e.stopImmediatePropagation(); wheelStep(e, wheelPx(e, e.deltaY), true);
        }, { passive: false, capture: true });
      }
      if (!postView.rail) placeNav();
    }
    syncNav();
    if (!parent) {
      setTimeout(pointOutKeys, 900); // (once: what the keys are, and where to change them)
      if (reopen) followInColumns(t);
      readyAhead(0);
      setTimeout(() => { if (postView && postView.t === t && !document.hidden && trackSeen()) markSeen(t); }, 800); // (looked at in the panel: read, though the card behind may be out of view)
    }
    if (!reopen) {
      // so the Back button closes the panel; never while X's hidden side is on, or on its way to, a post's page (the entry would be that page)
      panelEntry = 0;
      if (!state.peek && !state.posting && !onPostPage() && !isModalRoute()) { try { panelEntry = ++entrySeq; window.history.pushState({ xmcView: panelEntry }, '', location.href); } catch { /* ignore */ } }
      else needEntry = true; // a visit is running: the entry is added the moment it has ended, so Back still closes the panel
      if (!reels) { if (!el.classList.contains('xmc-explorable')) growFrom(t, panel); watchBlur(); } // (in Reels there is no card to grow out of, and no columns to blur; on the More to explore page the columns are hidden: a post flying in from a card there looked like the page jumping)
    }
    updateActions(t);
    if (carry) {
      const pv = el.querySelector('.xmc-vmediapane video:not([data-gif])');
      if (pv) {
        try { pv.currentTime = carry.at; } catch { /* not seekable yet */ }
        pv.muted = carry.muted; if (!carry.muted && !pv.volume) pv.volume = 1;
        pv.play().catch(() => { pv.muted = true; pv.play().catch(() => {}); }); // (if the browser wants a press first, it plays without sound)
      }
    }
    wirePanelVideo(el, t, parent, !!carry);
    if (opts && opts.translate) { const xb = side.querySelector(':scope > .xmc-translate'); if (xb && xb.textContent !== 'Show original') setTimeout(() => xb.click(), 0); } // (already translated, as X had it: nothing to press)
    const first = el.querySelector('.xmc-vclose'); if (first && !focusBox) first.focus({ preventScroll: true });
    if (!settings.hintSeen) dismissHint();
  }
  // Where the walk goes from the open post: forward past posts already read (when asked), so a refresh does not make you go through the same forty again;
  // if every one ahead was read it is the next one anyway, and the way back is always the one before.
  // One step for each flick of a wheel or trackpad (a trackpad goes on sending events for a second or more after the finger has left; a step is not taken
  // from the tail of the one before, and the panel that comes up after a step has no memory of it, so the gate is here)
  let tallWheelAt = -1e9; // Reels: the last wheel event that scrolled a very tall picture (the wheel steps to the next post only after a pause at its end)
  let lbWait = 0; // Reels: a press on a picture waits a moment to see whether it is the first of two
  let wheelStepAt = -1e9, wheelSeenAt = -1e9;
  function wheelStep(e, d, pictures) { // pictures: through the post's own pictures first, as the arrow keys do (the wheel over a post in Reels); not: straight to the next post (Shift and the wheel)
    const quiet = e.timeStamp - wheelSeenAt > 160;
    wheelSeenAt = e.timeStamp;
    if (Math.abs(d) < 4 || e.timeStamp - wheelStepAt < 450 || (!quiet && e.timeStamp - wheelStepAt < 1500)) return;
    wheelStepAt = e.timeStamp;
    if (pictures) walkPanel(d > 0 ? 1 : -1, false); else stepPostView(d > 0 ? 1 : -1);
  }
  const readCard = (t) => seenBefore.has(t.id) || seenNow.has(t.id);
  const openIndex = () => { if (!postView) return -1; const i = view.cards.indexOf(postView.t); return i >= 0 ? i : view.cards.findIndex((c) => c.id === postView.t.id); }; // (the card list is made again when the feed changes: the post is then found by its number)
  function walkAhead(n) {
    const i = openIndex();
    if (i < 0) return [];
    const out = [];
    for (let j = i + 1; view.cards[j] && out.length < n; j++) if (!settings.skipSeen || !readCard(view.cards[j])) out.push(view.cards[j]);
    return out.length ? out : (view.cards[i + 1] ? [view.cards[i + 1]] : []);
  }
  const walkTarget = (d) => (!postView ? null : d > 0 ? walkAhead(1)[0] || null : (openIndex() > 0 ? view.cards[openIndex() - 1] : null));
  function stepPostView(d) {
    const next = walkTarget(d);
    if (next) { openPostView(next, true, false, { dir: d }); return; }
    trace('panel-step', 'nowhere to go ' + d + ' from ' + (postView ? postView.t.id : '-') + ' (card ' + openIndex() + ' of ' + view.cards.length + ')');
    const f = viewFeed();
    if (d > 0 && postView && f && !f.exhausted && !view.caughtUp) waitStep(postView.t, Date.now() + 8000); // (the end of what is loaded: the step is made when more arrives)
  }
  let pendingStep = 0;
  function waitStep(from, until) {
    clearTimeout(pendingStep);
    const f = viewFeed();
    if (f) wantMore(f); // (the feed's turn)
    pendingStep = setTimeout(() => {
      if (!postView || postView.t !== from) return;
      const next = walkTarget(1);
      if (next) openPostView(next, true, false, { dir: 1 }); else if (Date.now() < until) waitStep(from, until);
    }, 350);
  }
  // The columns behind a panel follow it (only as far as keeps the post in view), so closing it leaves you where you got to, and the feed goes on
  // drawing and loading ahead of you as it does when you scroll.
  function followInColumns(t) {
    const el = t.el;
    if (!el || !el.isConnected || root.hidden) return;
    const box = scroller.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (!r.height || (r.top >= box.top && r.bottom <= box.bottom)) return;
    const tall = r.height > box.height - 24;
    scroller.scrollTop += r.top < box.top || tall ? r.top - box.top - 12 : r.bottom - box.bottom + 12;
  }
  // Getting the post after this one ready: its pictures at once, its comments after a second on this post (not while other comments are on their way,
  // and within the small budget that the other lookups done in case you want them share).
  const warmedPics = new Set();
  let aheadTimer = 0;
  function readyAhead(tries) {
    clearTimeout(aheadTimer);
    const pv = postView;
    if (!pv || pv.parent || !settings.prefetchNext) return;
    const ahead = walkAhead(2);
    for (const a of ahead) for (const m of a.media.slice(0, 1)) {
      const url = m.type === 'photo' ? photoUrl(m.thumb, 'large') : m.thumb;
      if (url && !warmedPics.has(url)) { warmedPics.add(url); new Image().src = url; if (warmedPics.size > 300) warmedPics.clear(); }
    }
    aheadTimer = setTimeout(() => {
      if (postView !== pv || document.hidden || lightbox) return;
      const next = ahead[0];
      if (!next || !next.counts.reply || state.details.has(next.id) || prefetching.has(next.id)) return;
      if (state.peek || repliesWaiting || state.posting || moreWanted()) { if ((tries || 0) < 6) readyAhead((tries || 0) + 1); return; } // (the open post's own comments are on their way)
      if (!bgAllowed()) return;
      bgUsed(); prefetching.add(next.id);
      loadReplies(next, { background: true, wanted: () => !!postView }).finally(() => prefetching.delete(next.id));
    }, 1000);
  }
  // A video in the panel: plays at once if asked to (a key that opened the panel counts as a press, so sound is allowed; if the browser still
  // refuses, it plays without), and at its end stops, plays again or goes on to the next post.
  function wirePanelVideo(el, t, parent, carried) {
    const vids = [...el.querySelectorAll('.xmc-vmediapane video[data-video]')];
    if (!vids.length) return;
    const wrap = el.querySelector('.xmc-vmwrap'); // Reels: a thin line along the bottom of the post showing how far the video has played, which stays when the buttons have faded
    if (wrap) {
      const fill = h('i'), line = h('div', { className: 'xmc-vprog', 'aria-hidden': 'true' }, fill);
      wrap.append(line);
      for (const v of vids) v.addEventListener('timeupdate', () => { if (v.closest('.xmc-vm[hidden]')) return; fill.style.width = (v.duration > 0 ? Math.min(100, v.currentTime / v.duration * 100) : 0) + '%'; });
    }
    for (const v of vids) {
      // loops when asked to (Settings: At its end), and while it is muted unless the end is for going on to the next post
      const goRound = () => { v.loop = settings.videoEnd === 'loop' || (settings.videoEnd !== 'next' && v.muted); };
      v.addEventListener('volumechange', goRound); goRound();
      v.addEventListener('ended', () => afterVideo(v));
    }
    const first = el.querySelector('.xmc-vmediapane .xmc-vm:not([hidden]) video[data-video]');
    if (!first || carried || settings.panelVideo === 'off' || parent) return;
    if (first.closest('.xmc-vm.sensitive') && !document.documentElement.classList.contains('xmc-nsfw-show')) return; // (blurred until it is asked for)
    if (settings.panelVideo === 'muted') first.muted = true;
    first.play().catch(() => { first.muted = true; first.play().catch(() => {}); });
  }
  // Reels: after two seconds without the mouse or a key, the buttons over the post (the feed switch, the cross, the keyboard button) fade; any movement or key brings them back
  function quietWatch(el) {
    let timer = 0;
    const busy = () => {
      const a = document.activeElement;
      return !!(a && el.contains(a) && a.closest('textarea, input, select')) || !!el.querySelector('.xmc-keylegend, .xmc-emoji') || !!menuEl || !!el.querySelector('.xmc-vfeed:hover, .xmc-vclose:hover, .xmc-vkeys:hover');
    };
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { if (!el.isConnected) return; if (busy()) arm(); else el.classList.add('xmc-quiet'); }, 2000); };
    const wake = () => { if (!el.isConnected) { window.removeEventListener('keydown', wake, true); return; } el.classList.remove('xmc-quiet'); arm(); };
    for (const ev of ['pointermove', 'pointerdown', 'wheel', 'focusin']) el.addEventListener(ev, wake, { passive: true, capture: true });
    window.addEventListener('keydown', wake, true); // (focus is often on the page itself: the keys are not seen by the panel)
    arm();
  }
  function afterVideo(v) {
    if (settings.videoEnd !== 'next' || !postView || postView.parent || !postView.el.contains(v) || v.loop || lightbox || menuEl || document.hidden) return;
    const box = postView.side.querySelector('textarea.xmc-cbox');
    if (box && (box.value.trim() || document.activeElement === box)) return; // writing a comment: stay
    stepPostView(1);
  }
  // the panel grows out of the picture (or card) you clicked
  function growFrom(t, panel) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !t.el) return;
    const source = t.el.querySelector('.xmc-media') || t.el;
    const from = source.getBoundingClientRect(), to = panel.getBoundingClientRect();
    if (!from.width || !to.width) return;
    const scale = Math.max(0.15, Math.min(1, from.width / to.width, from.height / to.height));
    const dx = from.left + from.width / 2 - (to.left + to.width / 2), dy = from.top + from.height / 2 - (to.top + to.height / 2);
    panel.style.animation = 'none';
    panel.style.transition = 'none';
    panel.style.transform = `translate(${Math.round(dx)}px, ${Math.round(dy)}px) scale(${scale})`;
    panel.style.opacity = '0.4';
    void panel.offsetWidth;
    panel.style.transition = 'transform .15s cubic-bezier(.2, .8, .2, 1), opacity .1s ease-out';
    panel.style.transform = ''; panel.style.opacity = '';
  }
  function closePostView(keepHistory, instant) {
    if (!postView) return;
    trace('panel-close', (instant ? 'switching' : keepHistory ? 'by Back' : 'closed') + ' ' + postView.t.id);
    pagers.clear(); // no panel, no more comments to fetch for it (a visit under way for them stops at its next step)
    const el = postView.el;
    if (el._ro) el._ro.disconnect();
    const ex = el.querySelector(':scope > .xmc-explore'); if (ex && ex._ro) ex._ro.disconnect();
    if (postView.panel && postView.panel._so) postView.panel._so.forEach((o) => o.disconnect());
    if (!instant) { if (postView.reels) { state.reelsOff = feedRoute(); state.reelsAsk = ''; } root.classList.remove('xmc-reels'); if (settings.reelsFocus) setTimeout(() => { applyPanels(); positionTab(); }, 0); } // (left Reels: the columns, until the page is left or the Reels button is pressed; the menu and the right panel come back)
    postView = null;
    if (!instant && panelOpener && panelOpener.isConnected && el.contains(document.activeElement)) panelOpener.focus({ preventScroll: true }); // keyboard user: back to the button they pressed
    if (!instant) panelOpener = null;
    if (!instant && !matchMedia('(prefers-reduced-motion: reduce)').matches) { el.classList.add('xmc-out'); setTimeout(() => el.remove(), 90); } else el.remove(); // switching posts or comments inside the panel: no second backdrop while the first fades
    if (!keepHistory && window.history.state && window.history.state.xmcView) stepBack(); // take our own history entry away again
  }
  window.addEventListener('popstate', () => { // the person pressed Back with the panel open: close it (X's own steps, and ours, don't count)
    if (routerPoke) return;
    while (ownBacks.length && Date.now() - ownBacks[0] > 12000) ownBacks.shift();
    if (ownBacks.length) { ownBacks.shift(); trace('popstate', 'answer to ours'); return; } // the answer to one of ours, however late
    if (lightbox) { trace('popstate', 'you went Back: viewer closed'); closeLightbox(true); return; } // the viewer's entry was what Back took away: the panel and the page behind stay as they are
    if (window.history.state && window.history.state.xmcView) { // landed on the panel's own entry
      if (postView && state.peek && !state.posting) { trace('popstate', 'you went Back during a visit: panel closed'); closePostView(false); return; } // the visit's page was above it: this Back was yours
      if (postView && !state.posting && !needEntry && !ownPanelEntry()) { trace('popstate', 'you went Back past the panel\u2019s entry: panel closed'); closePostView(true); return; } // (onto one an earlier panel left)
      trace('popstate', 'on the panel\u2019s entry'); return;
    }
    if (postView && !state.posting) { trace('popstate', 'you went Back: panel closed'); closePostView(true); } // (our own Backs are counted above, so no guessing by time)
  });
  // ---------- translation ----------
  // Posts and comments in another language get a "Translate post" button. X offers translation only on a post's own page, so the
  // hidden page is taken there, X's own button is pressed, and the translated words are read off its page and shown here (with
  // "Show original"). Nothing is sent anywhere else. If X's page offers nothing we can read, the button opens the post on X instead.
  const TRANSLATE_LABEL = XMCLogic.wordPattern('translate'); // (X has used both "post" and "tweet"; the words are in XMCLogic.WORDS)
  const SHOW_ORIGINAL = XMCLogic.wordPattern('original'), TRANSLATED_FROM = XMCLogic.wordPattern('translatedFrom', false);
  // X's control is found by its English label when X is in English; in any other interface language by where it sits: the one plain
  // button beside the post's words (not one of the post's action buttons, nothing with a test id, nothing in the action row).
  function translateControl(art) {
    const matches = (el) => { const label = (el.textContent || '').trim(); return label.length < 30 && TRANSLATE_LABEL.test(label); };
    for (const el of art.querySelectorAll('[role="button"], button')) if (matches(el)) return el; // an actual button first
    for (const el of art.querySelectorAll('span, div')) if (el.children.length <= 2 && matches(el)) return el.closest('[role="button"], button') || el;
    const words = art.querySelector('[data-testid="tweetText"]');
    if (!words) return null;
    let scope = words.parentElement;
    for (let n = 0; n < 2 && scope && scope.parentElement && art.contains(scope.parentElement); n++) scope = scope.parentElement;
    if (!scope) return null;
    const tagged = (b) => { const x = b.closest('[data-testid]'); return !!x && x !== art && art.contains(x); }; // (a button with a test id of its own is one of X's named controls, not this)
    const cands = [...scope.querySelectorAll('[role="button"], button')].filter((b) => !words.contains(b) && !b.closest('[role="group"]') && !tagged(b) && !b.querySelector('[data-testid]')
      && /\p{L}{3}/u.test(b.textContent || '') && (b.textContent || '').trim().length < 40 && !b.closest('a[href]'));
    const after = cands.filter((b) => words.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING); // (the control sits below the words)
    return after.length === 1 ? after[0] : null; // not sure which: nothing is pressed
  }
  // the language X says a post was translated from ("Translated from Spanish", only when X's interface is in English): read from the small
  // line that says it, not from the page's text as a whole (X's line, its "Show original" and the post's words run together there)
  function translatedFrom(art) {
    for (const el of art.querySelectorAll('span, div')) {
      if (el.children.length > 2 || el.querySelector('[data-testid="tweetText"]')) continue;
      const m = /^translated from\s+(.+)$/i.exec((el.textContent || '').trim());
      if (!m || m[1].length > 60) continue;
      const lang = m[1].replace(/\s*show original.*$/i, '').replace(/\s*·.*$/, '').trim();
      if (lang && lang.length < 30) return lang;
    }
    return '';
  }
  // X translates posts in other languages by itself now, with "Show original": when its (hidden) page has already done it for a post, its
  // words are taken from there, so a press on Translate is answered at once and needs no visit. Only what X has translated is taken.
  // A "translation" that is the post's own words is none: X shows "Show original" a moment before it swaps the translated words in, and the words read in
  // that gap were kept as the translation ("Translated from Japanese" over the Japanese). Turned away, it is read again once X has swapped them.
  const xlWords = (x) => String(x || '').replace(/https?:\/\/\S+/g, '').replace(/[\s\u200b]+/g, '').slice(0, 80);
  function sameAsOwn(id, text) {
    const t = state.byId.get(id);
    if (!t || !t.segs) return false;
    const own = xlWords(t.segs.map((g) => (g.t === 'text' ? g.v : '')).join(''));
    return !!own && own === xlWords(text);
  }
  function harvestTranslations() {
    if (!settings.autoTranslate && !state.autoXlate) return;
    const probe = state.autoXlate = state.autoXlate || { taken: 0, ids: [], foreignOnPage: 0, lastAt: 0 };
    let foreign = 0;
    for (const art of articles()) {
      const id = articleId(art);
      if (!id) continue;
      const t = state.byId.get(id);
      if (t && needsTranslation(t)) foreign++;
      if (translations.has(id)) continue;
      const words = art.querySelector('[data-testid="tweetText"]');
      if (!words) continue;
      const from = translatedFrom(art);
      if (!from && ![...art.querySelectorAll('[role="button"], button')].some((b) => SHOW_ORIGINAL.test((b.textContent || '').trim()))) continue; // (X says it is translated)
      const text = (words.innerText || '').trim();
      if (!text || sameAsOwn(id, text)) continue;
      translations.set(id, { text, from });
      probe.taken++; probe.lastAt = Date.now();
      if (probe.ids.length < 6) probe.ids.push(id);
    }
    probe.foreignOnPage = foreign; // (foreign-language posts X's page has drawn just now: next to "taken", says whether X is translating them)
  }
  // What is done on X's page once it is on the post: find X's Translate control (it is drawn a moment after the page opens, once X has
  // judged the language), press it, and read what X's page then shows. lap is filled with where the time went (milliseconds from T0).
  async function translateHere(t, art, root, lap, T0) {
    const words = () => { namePosts(art.parentElement || document); return art.querySelector('[data-testid="tweetText"]'); }; // (named again: the new X may draw the translated words as a new box)
    const shownText = () => ((words() && words().innerText) || '').trim();
    const before = shownText();
    // translated = X's words changed after we pressed its control (works in any interface language), or X says so in English
    const done = () => { const w = shownText(); return w && (w !== before || TRANSLATED_FROM.test(art.textContent || '')) ? w : ''; };
    if (!TRANSLATED_FROM.test(art.textContent || '')) {
      let ctl = null;
      await waitFor(() => { if (!root) art = findArticle(t.id) || art; ctl = translateControl(art); return ctl; }, 5000);
      if (!ctl) {
        state.translateProbe = { id: t.id, lang: t.lang || '', words: (((art.querySelector('[data-testid="tweetText"]') || {}).innerText) || '').slice(0, 50),
          controls: [...art.querySelectorAll('[role="button"], button, a[href]')].map((b) => ((b.getAttribute('aria-label') || b.textContent || '').trim()).slice(0, 30)).filter(Boolean).slice(0, 16) };
        return { why: 'X offers no translation for this one (or its button isn’t one we can tell).' };
      }
      lap.control = Date.now() - T0;
      fire(ctl);
    }
    const got = await waitFor(done, 7000);
    lap.translated = Date.now() - T0;
    if (!got) return { why: 'X didn’t translate it.' };
    return { ok: true, text: got, from: translatedFrom(art) };
  }
  // On its own: the hidden page is taken to the post (or, for a comment, to its post and then the comment) just for this.
  async function translateVisit(t, root, lap, T0) {
    const attempt = () => inQueue(() => visitPost(root || t, {}, {}, async ({ opened }) => {
      lap.open = Date.now() - T0;
      if (!opened) return { why: 'X didn’t open the post.' };
      const art = root ? await mountComment(t.id) : await waitFor(() => findArticle(t.id), 6000);
      lap.post = Date.now() - T0;
      if (!art) return { why: 'Couldn’t find the post on X’s page.' };
      return translateHere(t, art, root, lap, T0);
    }));
    let res = await attempt();
    // X not opening or not drawing the post is usually a passing thing: one more go before the person is told
    if (res && !res.ok && /didn’t open|find the post/.test(res.why || '')) { trace('translate', 'retry ' + t.id + ' (' + res.why + ')'); res = await attempt(); }
    return res;
  }
  // Translating a post (not a comment) that has not had its comments fetched yet: the visit that fetches them translates it too, on the
  // page that is already open, instead of a second visit afterwards. A post asked about while its comments are on their way is
  // served by that same visit (fetchReplies looks in xlateWaiting once the comments are handed over).
  const translations = new Map(); // post id -> { text, from } once translated
  // A translation X sent with the post (the new X's Grok translation, `t.xlate`) is taken at once: no visit to X's page, no wait
  const langName = (code) => { try { return code ? new Intl.DisplayNames([uiLang()], { type: 'language' }).of(code) || code : ''; } catch { return code || ''; } };
  function xlateOf(t) {
    if (!translations.has(t.id) && t.xlate && t.xlate.text && !sameAsOwn(t.id, t.xlate.text)) translations.set(t.id, { text: t.xlate.text, from: langName(t.xlate.from) });
    return translations.get(t.id);
  }
  // Translations that arrived with a post's own page (a visit for its comments, or one made here for this): kept, and a card in the feed that still
  // shows the plain "Translate post" takes it in place, when doing so moves nothing you are looking at (see feedXlate)
  function takeTranslations(list) {
    for (const x of list) {
      if (!x || !x.id || !x.xlate || !x.xlate.text || translations.has(x.id) || sameAsOwn(x.id, x.xlate.text)) continue;
      translations.set(x.id, { text: x.xlate.text, from: langName(x.xlate.from) });
      const t = state.byId.get(x.id);
      if (t && t.el) feedXlate.paint.add(t);
    }
    if (feedXlate.paint.size) feedXlate.wake();
  }
  // X's timeline sends Grok's translation with most posts in other languages (shown at once, see renderCard); for the rest, X has it only on the
  // post's own page. Those cards are translated a little before you reach them: one at a time, from a card that is within a screen and a half
  // below the bottom of the screen (so the card growing or shrinking moves nothing in sight), through the same quiet visit that fetches comments,
  // and only a few a minute (the budget shared with the other lookups made in case you want them). A card that has come into view meanwhile
  // takes its translation once it is out of sight again, or straight away if you point at it (it is then answered without a visit).
  const feedXlate = {
    want: new Set(), paint: new Set(), timer: 0, used: [],
    io: new IntersectionObserver((es) => {
      for (const e of es) { const t = tweetOf.get(e.target); if (!t) continue; if (e.isIntersecting) feedXlate.want.add(t); else feedXlate.want.delete(t); }
      if (feedXlate.want.size) feedXlate.wake();
    }, { root: scroller, rootMargin: '0px 0px 150% 0px' }),
    watch(t) { if (settings.autoTranslate && t.xlateLater && t.el && needsTranslation(t) && !xlateOf(t)) this.io.observe(t.el); }, // (only where X said it has one on the post's page: the old X had to be asked by pressing its button, which is too much to do unasked)
    wake() { if (!this.timer) this.timer = setTimeout(() => { this.timer = 0; guard('feed-translate', () => this.step()); }, 1200); },
    below(t) { const r = t.el.getBoundingClientRect(), s = scroller.getBoundingClientRect(); return r.top >= s.bottom || r.bottom <= s.top; }, // (out of sight: below the screen, or above it, where the columns hold their place)
    step() {
      for (const t of [...this.paint]) {
        if (!t.el || !t.el.isConnected) { this.paint.delete(t); continue; }
        if (!this.below(t)) continue;
        this.paint.delete(t);
        const b = t.el.querySelector(':scope > .xmc-translate:not(.xmc-xlhere)'), words = t.el.querySelector(':scope > .xmc-text');
        if (b && words && settings.autoTranslate) { b.classList.add('xmc-xlhere'); b.removeAttribute('title'); wireTranslate(b, words, t); }
        this.io.unobserve(t.el);
      }
      const now = Date.now();
      while (this.used.length && now - this.used[0] > 60000) this.used.shift();
      const busy = xlateRuns.size || state.peek || state.posting || document.hidden || root.hidden || now - lastScrollAt < 700 || this.used.length >= 4 || !bgAllowed();
      if (!busy && settings.autoTranslate) {
        const t = [...this.want].find((x) => x.el && x.el.isConnected && !xlateOf(x) && !xlateWarmed.has(x.id) && this.below(x) && x.el.getBoundingClientRect().top >= scroller.getBoundingClientRect().bottom);
        if (t) {
          this.want.delete(t); xlateWarmed.add(t.id); this.used.push(now); bgUsed();
          trace('translate', 'ahead ' + t.id);
          translateOnX(t, null, { warm: true }).then((res) => { if (res && res.ok && t.el) { this.paint.add(t); this.wake(); } }).catch(() => {});
        }
      }
      if (this.paint.size || (this.want.size && settings.autoTranslate)) this.wake();
    },
  };
  const xlateRuns = new Map(); // post id -> the translation being fetched (asked for by a press, or begun when the button was pointed at)
  const xlateWaiting = new Map(); // post id -> { resolve, lap }: asked for while its comments are on their way
  function settleXlate(id, res) { const w = xlateWaiting.get(id); if (w) { xlateWaiting.delete(id); w.resolve(res); } }
  function translateOnX(t, root, opts) {
    if (xlateOf(t)) return Promise.resolve({ ok: true, ...translations.get(t.id) });
    if (xlateRuns.has(t.id)) return xlateRuns.get(t.id); // already on its way (you pointed at the button, or pressed it twice)
    const T0 = Date.now(), lap = {}; // where the time goes: the queue and opening the post, finding it, X's Translate control, X's answer
    const run = (async () => {
      let res = null, via = 'visit';
      if (!root && !state.details.has(t.id)) {
        const waiting = new Promise((resolve) => xlateWaiting.set(t.id, { resolve, lap, T0 }));
        const giveUp = setTimeout(() => settleXlate(t.id, null), 40000);
        loadReplies(t, { translate: true }).then(() => { if (xlateWaiting.has(t.id)) settleXlate(t.id, null); }); // (comments in, or not coming, and the visit did not take it: on its own then)
        res = await waiting;
        clearTimeout(giveUp);
        if (res) via = 'comments';
      }
      if (!res || (!res.ok && /find the post/.test(res.why || ''))) { res = await translateVisit(t, root, lap, T0); via = 'visit'; }
      if (res && res.ok && sameAsOwn(t.id, res.text)) res = { ok: false, why: 'X gave back the same words' };
      if (res && res.ok) { translations.set(t.id, { text: res.text, from: res.from }); featOk('translate'); }
      else if (res && !/find the post/.test(res.why || '')) featFail('translate', res.why || 'no answer');
      (state.translateTimes = state.translateTimes || []).push(Object.assign({ id: t.id, ok: !!(res && res.ok), via, warm: !!(opts && opts.warm), total: Date.now() - T0 }, lap)); // (in the diagnostics: the last few)
      if (state.translateTimes.length > 8) state.translateTimes.shift();
      res = res || { why: 'Something went wrong.' };
      return opts && opts.warm ? Object.assign({}, res, { warm: true }) : res;
    })().finally(() => xlateRuns.delete(t.id));
    xlateRuns.set(t.id, run);
    return run;
  }
  // Pointing at a Translate button for a moment starts the translation before you press it, in the same visit that fetches the post's
  // comments; if you do not press, nothing is shown and nothing is kept but the translation. It shares the small budget of lookups that
  // are done only in case you want them.
  function warmTranslate(t, root) {
    if (!t || !needsTranslation(t) || xlateOf(t) || xlateRuns.has(t.id) || xlateWarmed.has(t.id) || !bgAllowed()) return;
    xlateWarmed.add(t.id); bgUsed();
    translateOnX(t, root || null, { warm: true }).catch(() => {});
  }
  const xlateWarmed = new Set(); // (once per post: a failed try is not repeated just because the pointer passes again; pressing the button always tries)
  // The button under a post's or comment's words: translates in place, then switches between the translation and the original
  function wireTranslate(button, wordsEl, t, root) {
    let shown = null, failed = false, fails = 0; // (the translated copy is only made when there is one)
    const paint = (on) => { shown.hidden = !on; wordsEl.hidden = on; button.textContent = on ? 'Show original' : 'Show translation'; };
    const show = (tr) => {
      if (!shown) { shown = h('div', { className: wordsEl.className + ' xmc-xlate' }); wordsEl.after(shown); }
      shown.replaceChildren(h('div', { className: 'xmc-dim xmc-xlfrom', textContent: 'Translated' + (tr.from ? ' from ' + tr.from : '') }), document.createTextNode(tr.text));
      paint(true);
    };
    if (settings.autoTranslate && xlateOf(t)) show(translations.get(t.id)); // X has already translated it: shown as X shows it, with "Show original"
    let pointed = 0;
    button.addEventListener('pointerenter', () => { // pointing at it for a moment starts the translation (see warmTranslate)
      clearTimeout(pointed);
      pointed = setTimeout(() => { if (button.isConnected && button.matches(':hover') && !shown && !failed && !button.disabled) warmTranslate(t, root); }, 150);
    });
    button.addEventListener('pointerleave', () => clearTimeout(pointed));
    button.addEventListener('click', async (e) => {
      e.preventDefault(); e.stopPropagation();
      if (failed) { openOnX(t); return; }
      if (button.disabled) return;
      if (shown) { paint(shown.hidden); return; } // back and forth between the two, without asking X again
      if (xlateOf(t)) { show(translations.get(t.id)); return; }
      button.disabled = true; button.textContent = 'Translating\u2026';
      let res = await translateOnX(t, root);
      if (!res.ok && res.warm) res = await translateOnX(t, root); // (a try begun by pointing at the button failed quietly: this one is the press's own)
      button.disabled = false;
      if (res.ok) { show(res); return; }
      fails++;
      if (fails < 2) { button.textContent = 'Try translating again'; button.title = res.why || ''; toast((res.why || 'Couldn\u2019t translate here.') + ' Press the button to try again.'); }
      else { failed = true; button.textContent = 'Translate on X'; button.title = res.why + ' This opens the post on X.'; toast(res.why || 'Couldn\u2019t translate here.'); }
      trace('translate', 'FAILED ' + t.id + ' ' + (res.why || ''));
    });
  }
  const uiLang = () => String(document.documentElement.lang || navigator.language || 'en').slice(0, 2).toLowerCase();
  const needsTranslation = (t) => !!t.lang && !/^(und|qme|qht|qam|qst|zxx|art)$/.test(t.lang) && t.lang.slice(0, 2).toLowerCase() !== uiLang();

  // ---------- clicks on cards ----------
  async function copyLink(t) {
    try { await navigator.clipboard.writeText('https://x.com' + t.url); toast('Link copied'); } catch { toast('Couldn\u2019t copy the link'); }
  }
  // Download and Copy-link buttons on X's own posts (a post's own page, or anywhere the columns aren't showing)
  // Download and Copy link on X's own pages: in the row of buttons under a post, and in the row of X's own full-size viewer
  // (over the page at /user/status/ID/photo/N or video/N), where the download is of the one picture or video on show.
  function natButtons(id, item) { // item(post): the one picture or video to save (the viewer's), or nothing: all of the post's
    const stop = (e) => e.stopPropagation(); // pressing it must not also open the post, or move the viewer
    const mk = (cls, title, ico, fn) => {
      const b = h('button', { type: 'button', className: 'xmc-nat-btn ' + cls, title, ariaLabel: title }, icon(ico));
      b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
      for (const ev of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) b.addEventListener(ev, stop);
      return b;
    };
    const live = () => state.byId.get(id);
    return h('div', { className: 'xmc-nat' },
      mk('dl', item ? 'Download this picture or video' : 'Download the media in this post', 'download', () => { const p = live(); if (p) downloadMedia(p, item ? item(p) || undefined : undefined); else toast('Open the post once so the extension can see it'); }),
      mk('lnk', 'Copy link to this post', 'link', () => copyLink(live() || { url: '/i/status/' + id })));
  }
  // X's own player keeps its volume button at the foot of the video, and the bar that comes up when you point at the video lies over that corner, so the button
  // could not be pressed while you were pointing at it. A button of ours at the top of the player, which sets the sound on the video itself, is there whatever the
  // bar does. (X's players are not seen from here: the player is found by its test id, else the video's grandparent; a GIF loops and has no sound, so gets none.)
  function nativeSound(art) {
    for (const v of art.querySelectorAll('video')) {
      if (v.loop || (v.__xmcSnd && v.__xmcSnd.isConnected)) continue;
      const box = v.closest('[data-testid="videoPlayer"]') || (v.parentElement && v.parentElement.parentElement);
      if (!box || box === art) continue;
      const off = icon('mute'), on = icon('sound'); off.classList.add('snd-off'); on.classList.add('snd-on');
      const b = h('button', { type: 'button', className: 'xmc-nat-snd', title: 'Sound on / off', ariaLabel: 'Sound on or off' }, off, on);
      const sync = () => b.classList.toggle('on', !v.muted && v.volume > 0);
      sync();
      b.addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        if (v.muted || !v.volume) { v.muted = false; if (!v.volume) v.volume = 1; if (v.paused) v.play().catch(() => {}); } else v.muted = true;
        sync(); // (the video's own event comes a moment later: the button must not wait for it)
      });
      for (const ev of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick']) b.addEventListener(ev, (e) => e.stopPropagation()); // (X's player takes a press on the video for play or pause, or for opening it)
      if (!v.__xmcSndWired) { v.__xmcSndWired = true; v.addEventListener('volumechange', () => { const cur = v.__xmcSnd; if (cur) cur.classList.toggle('on', !v.muted && v.volume > 0); }); }
      v.__xmcSnd = b;
      if (getComputedStyle(box).position === 'static') box.style.position = 'relative'; // (the button is placed in it)
      box.append(b);
    }
  }
  function decorateNative() {
    if (!settings.nativeTools) return;
    const col = mainCol();
    const layers = document.getElementById('layers');
    namePosts(col); namePosts(layers);
    const arts = [...(col ? col.querySelectorAll('article[data-testid="tweet"]') : []), ...(layers ? layers.querySelectorAll('article[data-testid="tweet"]') : [])]; // (the viewer's own side panel has the post too)
    for (const art of arts) {
      const id = articleId(art);
      if (!id) continue;
      nativeSound(art);
      let wrap = art.querySelector('.xmc-nat');
      const t = state.byId.get(id);
      if (!wrap) {
        const replyBtn = art.querySelector('[data-testid="reply"]');
        const bar = replyBtn && replyBtn.closest('[role="group"]');
        if (!bar) continue;
        wrap = natButtons(id);
        bar.append(wrap);
      }
      const dl = wrap.querySelector('.dl');
      const has = !!(t && t.media && t.media.length);
      if (dl.hidden === has) dl.hidden = !has;
    }
    const vr = XMCLogic.viewerRoute(location.pathname);
    if (vr) { // X's viewer: its own row of buttons (not one inside a post)
      for (const rb of document.querySelectorAll('#layers [data-testid="reply"], [aria-modal="true"] [data-testid="reply"]')) {
        const bar = rb.closest('[role="group"]');
        if (!bar || rb.closest('article') || bar.querySelector('.xmc-nat')) continue;
        bar.append(natButtons(vr.id, (p) => collectMedia(p).map((x) => x.m).filter((m) => (vr.kind === 'photo') === (m.type === 'photo'))[vr.n - 1]));
      }
    }
  }
  async function composeReply(t) {
    const ok = await withReal(t, (art) => { const b = art.querySelector('[data-testid="reply"]'); if (b) fire(b); });
    if (!ok) navigate(t.url, t);
  }
  const bump = (b) => { if (!b) return; b.classList.add('xmc-bump'); setTimeout(() => b.classList.remove('xmc-bump'), 320); }; // the icon gives a small beat when you press it
  async function act(t, kind, button) {
    const offKind = { like: 'like', bookmark: 'bookmark', repost: 'repost' }[kind];
    if (offKind && feat.off(offKind)) { toast(offSentence(offKind), () => reportProblem(), 'Report', 7000); return undefined; }
    switch (kind) {
      case 'like': bump(button); return toggleAction(t, 'liked', XMCLogic.controlSel('like', 0), XMCLogic.controlSel('like', 1), 'like');
      case 'bookmark': {
        bump(button);
        return toggleAction(t, 'bookmarked', XMCLogic.controlSel('bookmark', 0), XMCLogic.controlSel('bookmark', 1), 'bookmark');
      }
      case 'folder': return openFolderPicker(t, button);
      case 'repost':
        return openMenu(button, [[t.state.reposted ? T('undo') : T('repost'), () => repost(t, false)], [T('quote'), () => repost(t, true)]]);
      case 'reply': return settings.commentsIn === 'panel' ? openPostView(t, false, true) : toggleComments(t);
      case 'compose': return composeReply(t);
      case 'conversation': return navigate(t.url, t);
      case 'share': return copyLink(t);
      case 'download': return downloadMedia(t);
      case 'more': return openMore(t, button);
      default: return undefined;
    }
  }
  // The volume you set on a video is kept for the next one (only changes you make with the player's own controls count,
  // not the muting we do for autoplay)
  let adjusting = false, adjustTimer = 0;
  const startAdjust = (e) => { if (e.target && e.target.tagName === 'VIDEO') { adjusting = true; clearTimeout(adjustTimer); adjustTimer = setTimeout(() => { adjusting = false; }, 1500); } };
  colsEl.addEventListener('pointerdown', startAdjust, true);
  colsEl.addEventListener('keydown', startAdjust, true);
  colsEl.addEventListener('pointerup', () => { clearTimeout(adjustTimer); adjustTimer = setTimeout(() => { adjusting = false; }, 400); }, true);
  colsEl.addEventListener('volumechange', (e) => {
    const box = e.target.closest && e.target.closest('.xmc-media'), sb = box && box.querySelector('.xmc-snd');
    if (sb) sb.classList.toggle('on', !e.target.muted && e.target.volume > 0);
    const v = e.target;
    if (!adjusting || !v || v.tagName !== 'VIDEO' || v.dataset.gif) return;
    if (settings.volume === v.volume && settings.videoMuted === v.muted) return;
    settings.volume = v.volume; settings.videoMuted = v.muted;
    for (const other of colsEl.querySelectorAll('video')) if (other !== v && !other.dataset.gif) { other.volume = v.volume; other.muted = v.muted; } // the videos already on screen follow
    save();
  }, true);
  colsEl.addEventListener('click', (e) => {
    const cardEl = e.target.closest('.xmc-card');
    const t = cardEl && tweetOf.get(cardEl);
    if (!t) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return; // let the browser open links in a new tab/window
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) { e.preventDefault(); e.stopPropagation(); act(t, actBtn.dataset.act, actBtn); return; }
    if (e.target.closest('.xmc-thread-toggle')) return;
    const tpost = e.target.closest('.xmc-tpost, .xmc-pctx');
    if (tpost && !e.target.closest('a[href], video, .xmc-reveal')) { e.preventDefault(); navigate(tpost.dataset.href, null); return; }
    if (e.target.closest('.xmc-rclose')) { const p = cardEl.querySelector('.xmc-replies'); if (p) p.remove(); updateActions(t); return; }
    if (e.target.closest('.xmc-replies')) return; // links inside comments open normally (new tab); clicking text doesn't open the post
    if (e.target.closest('.xmc-xlhere')) return; // (translated in place: its own handler)
    if (e.target.closest('.xmc-translate')) { e.preventDefault(); openPostView(t, false, false, { translate: true }); return; } // opens the post's panel and translates it there
    const chip = e.target.closest('.xmc-mediachip');
    if (chip) { t.revealed = true; chip.replaceWith(renderMedia(t)); return; }
    const reveal = e.target.closest('.xmc-reveal');
    if (reveal) { const box = reveal.parentElement; box.classList.remove('sensitive'); reveal.remove(); rewatchVideos(box); return; }
    const more = e.target.closest('.xmc-more');
    if (more) { for (const w of cardEl.querySelectorAll(':scope > .xmc-text')) w.classList.remove('clamp'); more.remove(); return; } // (and its translation, when one is shown)
    const photo = e.target.closest('[data-lb]');
    if (photo) { e.preventDefault(); if (!photo.closest('.sensitive')) openLightbox(t, Number(photo.dataset.lb)); return; }
    if (e.target.closest('video, .xmc-gif')) return; // native player controls
    const nav = e.target.closest('a.xmc-nav');
    if (nav) { e.preventDefault(); navigate(nav.getAttribute('href'), t); return; }
    if (e.target.closest('a[href]')) return; // external link: new tab (target=_blank)
    if (String(getSelection())) return;
    const quote = e.target.closest('.xmc-quote[data-href]');
    if (quote) { if (settings.openIn === 'view') openHref(quote.dataset.href); else if (settings.openIn === 'newtab') window.open(new URL(quote.dataset.href, location.origin).href, '_blank', 'noopener'); else location.assign(quote.dataset.href); return; }
    navigate(t.url, t);
  });
  // Resting on a post for a moment starts fetching its comments, so they are usually there by the time you open it (a pass over it,
  // or the page scrolling under the pointer, doesn't count; and not while other comments are on their way)
  const prefetching = new Set();
  let hoverTimer = 0;
  // Lookups done only in case you want them (comments on a post you are resting on, the post a reply answers) share one small budget,
  // and stop altogether for a while if X says it is limiting them; the ones you ask for are never held back.
  const bgLog = [];
  function bgAllowed() {
    const now = Date.now();
    if (state.detailFail && now - state.detailFail.at < 15 * 60000) return false;
    while (bgLog.length && now - bgLog[0] > 60000) bgLog.shift();
    return bgLog.length < 8;
  }
  const bgUsed = () => bgLog.push(Date.now());
  function nearEnd() { // within three screens of the last post drawn, with more to come: X's page is needed on its list
    const f = activeFeed();
    if (!f || f.exhausted || view.caughtUp || f.items.length - view.upto > 20) return false; // (plenty loaded and waiting to be drawn: X's list is not needed now)
    return state.waitingPage || scroller.scrollTop + scroller.clientHeight > contentBottom() - scroller.clientHeight * 3;
  }
  // Pointing at a video for a moment plays it, muted; moving away stops it. Pressing on it takes over (sound as you last set it).
  let previewTimer = 0;
  colsEl.addEventListener('pointerover', (e) => {
    const v = settings.hoverVideo && e.target.closest && (e.target.closest('video') || idleVideoOf(e.target));
    if (!v || v.dataset.gif) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if (!v.isConnected || !v.parentElement.matches(':hover') || !v.paused || v.ended || Date.now() - lastScrollAt < 400) return;
      wakeVideo(v);
      v.muted = true; v.dataset.preview = '1'; v.controls = true; // (the player's own controls stay: mute, volume and the time bar are always there; a press on them is theirs, see the click below)
      trace('video', 'preview ' + (v.currentSrc || '').slice(-24));
      v.play().catch(() => { delete v.dataset.preview; v.controls = true; });
    }, 350);
  });
  colsEl.addEventListener('pointerout', (e) => { // the preview lasts while the pointer is anywhere on the picture (the buttons over it included)
    const box = e.target.closest && (e.target.closest('.xmc-media') || e.target.closest('video'));
    if (!box || (e.relatedTarget && box.contains && box.contains(e.relatedTarget))) return;
    clearTimeout(previewTimer);
    for (const v of box.tagName === 'VIDEO' ? [box] : box.querySelectorAll('video')) {
      if (v.dataset.preview === '1') { delete v.dataset.preview; v.pause(); v.muted = settings.videoMuted; v.volume = settings.volume; v.controls = true; }
    }
  });
  // Sound: pressing on a video that is only previewing keeps it playing and turns the sound ON (you pressed it to watch it);
  // the speaker button over the picture turns it on or off, and starts the video if it was stopped.
  const soundOn = (v) => { v.muted = false; if (!v.volume) v.volume = 1; };
  // takes a previewing video over: the sound comes on and it carries on from where it is (a restart under your finger is jarring).
  // The player's own controls may also read the press as "pause" (some browsers do, whatever the page cancels), so for a moment after it
  // a pause is undone.
  function takeOver(v) {
    delete v.dataset.preview;
    soundOn(v);
    v.play().catch(() => {});
    const at = Date.now();
    const keep = () => { trace('video', 'pause ' + (Date.now() - at) + 'ms after the press: undone'); if (v.paused) v.play().catch(() => {}); };
    v.addEventListener('pause', keep);
    trace('video', 'press: sound on, carries on at ' + Math.round(v.currentTime) + ' s');
    setTimeout(() => { v.controls = true; }, 150); // the player's own controls come back once the press is over
    setTimeout(() => v.removeEventListener('pause', keep), 1200);
  }
  colsEl.addEventListener('click', (e) => {
    const snd = e.target.closest && e.target.closest('.xmc-snd');
    if (snd) {
      e.preventDefault(); e.stopPropagation();
      const v = snd.closest('.xmc-media').querySelector('video:not([data-gif])');
      if (!v) return;
      wakeVideo(v);
      delete v.dataset.preview; v.controls = true;
      if (v.muted || !v.volume) { soundOn(v); if (v.paused) v.play().catch(() => {}); } else v.muted = true;
      return;
    }
    const still = idleVideoOf(e.target);
    if (still) { e.preventDefault(); e.stopPropagation(); wakeVideo(still); if (still.dataset.gif) return; still.controls = true; still.play().catch(() => {}); return; } // (as a press on the player: it plays, with the sound as you last left it)
    const v = e.target.closest && e.target.closest('video');
    if (v && v.dataset.preview === '1') {
      // a press on the player's control strip (play, the time bar, mute, volume, full screen: its bottom 48px) does what that control does;
      // the preview simply becomes the video playing. Anywhere else on the picture: you want to watch it, so the sound comes on.
      if (e.clientY > v.getBoundingClientRect().bottom - 48) { delete v.dataset.preview; return; }
      e.preventDefault(); e.stopPropagation(); takeOver(v);
    }
  }, true);
  colsEl.addEventListener('keydown', (e) => { // (the still picture is a button: Enter or Space plays the video, as on the player)
    if ((e.key !== 'Enter' && e.key !== ' ') || !e.target.classList || !e.target.classList.contains('xmc-vstill')) return;
    const v = idleVideoOf(e.target);
    if (!v) return;
    e.preventDefault(); e.stopPropagation();
    wakeVideo(v); v.controls = true; v.play().catch(() => {}); v.focus({ preventScroll: true });
  }, true);
  let xlatePoint = 0;
  colsEl.addEventListener('pointerover', (e) => { // the Translate button on a card opens the panel: pointing at it for a moment already starts the translation
    const b = e.target.closest && e.target.closest('.xmc-translate:not(.xmc-xlhere)');
    if (!b) return;
    const card = b.closest('.xmc-card'), t = card && tweetOf.get(card);
    if (!t) return;
    clearTimeout(xlatePoint);
    xlatePoint = setTimeout(() => { if (b.isConnected && b.matches(':hover') && !postView) warmTranslate(t, null); }, 150);
  });
  colsEl.addEventListener('pointerout', (e) => { if (e.target.closest && e.target.closest('.xmc-translate')) clearTimeout(xlatePoint); });
  colsEl.addEventListener('pointerover', (e) => {
    const card = e.target.closest && e.target.closest('.xmc-card, .xmc-ptile'); // (a tile in Pins as well)
    if (!card) return;
    clearTimeout(hoverTimer);
    const onButton = !!e.target.closest('[data-act="reply"]');
    hoverTimer = setTimeout(() => {
      if (Date.now() - lastScrollAt < 600 || !card.isConnected || !card.matches(':hover')) return;
      const t = tweetOf.get(card);
      if (!t || !t.counts.reply || state.details.has(t.id) || prefetching.has(t.id) || state.peek || repliesWaiting || state.posting || postView || nearEnd() || !bgAllowed()) return;
      bgUsed(); prefetching.add(t.id);
      loadReplies(t, { background: true, wanted: () => !postView }).finally(() => prefetching.delete(t.id)); // never ahead of a post you have opened
    }, onButton ? 250 : 400);
  });
  colsEl.addEventListener('pointerout', (e) => { const to = e.relatedTarget; if (!to || !(to.closest && to.closest('.xmc-card, .xmc-ptile'))) clearTimeout(hoverTimer); });
  // only one (non-autoplaying) video plays at a time, and it is watched while it plays so it stops when scrolled away
  colsEl.addEventListener('play', (e) => {
    if (e.target.tagName !== 'VIDEO' || e.target.dataset.gif) return;
    for (const v of colsEl.querySelectorAll('video')) if (v !== e.target && !v.dataset.gif) v.pause();
    playObserver.observe(e.target);
  }, true);
  colsEl.addEventListener('pause', (e) => { if (e.target.tagName === 'VIDEO' && !e.target.dataset.gif) playObserver.unobserve(e.target); }, true);
  colsEl.addEventListener('ended', (e) => { if (e.target.tagName === 'VIDEO' && !e.target.dataset.gif) playObserver.unobserve(e.target); }, true);

  // ---------- tabs (For you / Following, Top / Latest, Posts / Replies...) ----------
  let lastSig = '';
  const realTabs = () => {
    const tl = document.querySelector('[data-testid="primaryColumn"] [role="tablist"]');
    return tl ? [...tl.querySelectorAll('[role="tab"]')] : [];
  };
  // A tab's words as a person sees them. The new X (2026-12) puts each label in twice: the one shown and an
  // aria-hidden copy with the class "invisible" (it holds the bold width), so textContent read "FollowingFollowing".
  function tabText(tab) {
    let out = '';
    const walk = document.createTreeWalker(tab, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      let hidden = false;
      for (let el = n.parentElement; el && el !== tab; el = el.parentElement) {
        if (el.getAttribute('aria-hidden') === 'true' || el.classList.contains('invisible')) { hidden = true; break; }
      }
      if (!hidden) out += n.nodeValue;
    }
    return (out.trim() || tab.textContent.trim());
  }
  function selectedIndex(tabs) {
    const sel = tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
    if (sel >= 0) return sel;
    const weight = (tab) => { // extensions that add tabs don't always set aria-selected
      let n = tab;
      while (n.firstElementChild) n = n.firstElementChild;
      return parseInt(getComputedStyle(n).fontWeight, 10) || 400;
    };
    const bold = tabs.map((tab, i) => [i, weight(tab)]).filter(([, w]) => w >= 700).map(([i]) => i);
    return bold.length === 1 ? bold[0] : -1;
  }
  // user (or a rule below) picks tab i: wait for that feed, never guess
  function switchTab(i, anchor) {
    const live = realTabs()[i];
    if (!live) return;
    const rk = routeKey();
    const again = i === state.sel && live.getAttribute('aria-selected') === 'true'; // pressing the tab you are on may open X's dropdown
    const before = { cur: state.cur, awaiting: state.awaiting };
    const cached = state.feedByTab.has(slotFor(i));
    state.awaiting = { until: Date.now() + 2500, cached };
    state.routeSince = Date.now(); // the "no data for 10s" clock starts again from this switch
    state.cur = { route: rk, key: null };
    state.sel = i;
    state.switchTries = (state.switchTries || 0) + 1;
    if (again) document.documentElement.classList.add('xmc-acting'); // keep X's menu from flashing while we look
    if (state.switchTries % 2 === 1) live.click(); else fire(live); // retries press it the way a mouse would
    lastSig = '';
    if (again) tabMenu(i, anchor, before);
  }

  // Some of X's tabs open a dropdown when pressed again (the profile's Videos tab: Videos / Photos; Following:
  // Popular / Recent). X draws it over the hidden page, in the wrong place, so read it and offer the same choices
  // in a menu of our own, pressing the real item for you.
  const ITEM_SEL = '[role="menuitem"], [role="menuitemradio"], [role="option"]';
  const findXMenu = () => [...document.querySelectorAll('[role="menu"], [role="listbox"], [data-testid="Dropdown"]')].find((m) => m.querySelector(ITEM_SEL));
  const traceTab = (o) => { (state.tabTrace = state.tabTrace || []).push(Object.assign({ at: Math.round((Date.now() - state.loadedAt) / 1000) }, o)); if (state.tabTrace.length > 6) state.tabTrace.shift(); };
  const menuText = (el) => el.textContent.trim().replace(/\s+/g, ' ');
  const releaseLayers = () => setTimeout(() => document.documentElement.classList.remove('xmc-acting'), 600);
  function closeXMenu() {
    const m = findXMenu();
    if (m) {
      for (const t of [m, document.activeElement, document.body]) {
        if (t) t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
      }
      setTimeout(() => { const still = findXMenu(); const mask = still && document.querySelector('#layers [data-testid="mask"]'); if (mask) fire(mask); }, 250);
    }
    releaseLayers();
  }
  async function tabMenu(i, anchor, before) {
    const menu = await waitFor(findXMenu, 1200);
    const tabLabel = realTabs()[i] ? tabText(realTabs()[i]).slice(0, 20) : '';
    traceTab({ pressed: tabLabel, menu: menu ? menu.getAttribute('role') || menu.getAttribute('data-testid') : null,
      items: menu ? [...menu.querySelectorAll(ITEM_SEL)].map(menuText).filter((x) => x.length <= 30).slice(0, 8) : [], popups: document.querySelectorAll('#layers > div > *').length });
    if (!menu) { // no dropdown: an ordinary second press. Keep what is on screen; go back to the top, as X does
      releaseLayers();
      state.awaiting = before.awaiting; state.cur = before.cur; lastSig = '';
      scroller.scrollTop = 0;
      return;
    }
    state.menuTabs.add(routeKey() + '|' + i);
    state.awaiting = before.awaiting; state.cur = before.cur; // pressing it again does not change the feed
    lastSig = '';
    const items = [...menu.querySelectorAll(ITEM_SEL)];
    const svgs = items.map((el) => el.querySelectorAll('svg').length);
    const base = Math.min(...svgs);
    const picked = subFor(i);
    const ticked = svgs.some((n) => n !== base); // X marks the current one with a tick
    const list = items.map((el, k) => {
      const text = menuText(el);
      const checked = ticked ? svgs[k] > base : !!picked && text.toLowerCase() === picked;
      return { text, checked };
    });
    const first = list.find((x) => x.checked);
    if (first && !state.subDefault[routeKey() + '|' + i] && !state.sub[routeKey() + '|' + i]) state.subDefault[routeKey() + '|' + i] = first.text.toLowerCase(); // what X was showing before we touched it
    const at = anchor && anchor.isConnected ? anchor : tabsEl.querySelector('.on') || tabsEl.firstElementChild || root;
    openMenu(at, list.map(({ text, checked }) => [(checked ? '\u2713\u2002' : '\u2003\u2002') + text, () => pickTabItem(i, text, checked)]), closeXMenu);
  }
  const findXItem = (text) => [...(findXMenu() || document).querySelectorAll(ITEM_SEL)].find((m) => menuText(m) === text);
  async function pickTabItem(i, text, alreadyCurrent) {
    const rk = routeKey(), key = rk + '|' + i;
    if (alreadyCurrent) { closeXMenu(); return; }
    document.documentElement.classList.add('xmc-acting');
    let el = findXItem(text);
    if (!el) { // X closed its menu when we took the click: press the tab again to open it, out of sight
      const live = realTabs()[i];
      if (live) { fire(live); await waitFor(findXMenu, 1500); el = findXItem(text); }
    }
    traceTab({ picked: text, found: !!el });
    if (!el) { toast('X\u2019s menu closed \u2014 press the tab again'); releaseLayers(); return; }
    const name = text.toLowerCase();
    state.sub[key] = name === state.subDefault[key] ? '' : name; // back to what X started on: that feed has no suffix
    state.cur = { route: rk, key: null };
    state.late = null;
    state.awaiting = { until: Date.now() + 12000, cached: state.feedByTab.has(slotFor(i)) };
    state.routeSince = Date.now();
    fire(el);
    lastSig = '';
    releaseLayers();
  }
  // X's own Videos / Photos switch (the profile Media tab), without opening anything on screen
  async function pickMediaKind(kind) {
    const tabs = realTabs();
    const i = tabs.findIndex((tb) => /^(media|videos|photos)$/i.test(tabText(tb)));
    if (i < 0 || subFor(i) === kind.toLowerCase()) return;
    document.documentElement.classList.add('xmc-acting');
    const live = tabs[i];
    if (i !== state.sel) { switchTab(i); await sleep(500); }
    fire(live);
    const menu = await waitFor(findXMenu, 1500);
    if (!menu) { toast('X didn\u2019t offer that choice just now \u2014 try again'); releaseLayers(); return; }
    pickTabItem(i, [...menu.querySelectorAll(ITEM_SEL)].map(menuText).find((tx) => tx.toLowerCase() === kind.toLowerCase()) || kind, false);
  }
  function syncTabs() {
    const tabs = realTabs();
    if (tabs.length) { // keep the last known selection if X is momentarily redrawing its tabs
      const sel = selectedIndex(tabs);
      if (sel >= 0) state.sel = sel;
      if (where() === 'home' && tabs.length >= 2) state.homeTabs = tabs.slice(0, 2).map((tb) => tabText(tb).slice(0, 20)); // (For you, Following: the Reels switch names them while the tabs are not there)
    }
    const hideForYou = settings.hideForYou && where() === 'home';
    const sig = tabs.map(tabText).join('|') + '#' + state.sel + '#' + hideForYou + '#' + state.menuTabs.size;
    if (sig === lastSig) return;
    lastSig = sig;
    // The buttons are kept and only their words and ring change: X redraws its tabs several times while a feed switches, and a row built
    // afresh each time took the button from under a press (a click needs the same element under the press and the release), so the press
    // came to nothing and had to be made again (the owner, 2026-12-16: "had to click multiple times").
    const want = [];
    tabs.forEach((tab, i) => {
      if (hideForYou && i === 0) return;
      const label = tabText(tab);
      const dropdown = /^(videos|photos)$/i.test(label) || state.menuTabs.has(routeKey() + '|' + i) || (where() === 'home' && /^following$/i.test(label)); // Following's Popular / Recent
      want.push({ i, text: label + (dropdown ? ' \u25be' : '') });
    });
    const have = [...tabsEl.children];
    want.forEach(({ i, text }, k) => {
      let b = have[k];
      if (!b) { b = btn('', '', () => pressTab(b)); tabsEl.append(b); }
      if (b.textContent !== text) b.textContent = text;
      b.dataset.tab = String(i);
      b.classList.toggle('on', i === state.sel);
    });
    for (const extra of have.slice(want.length)) extra.remove();
    tabsEdges();
    const on = tabsEl.querySelector(':scope > .on');
    if (on && on !== tabsShown) { tabsShown = on; tabsShow(on); } // (once each time the chosen tab changes: a scroll of yours is not undone)
  }
  function pressTab(b) {
    const i = Number(b.dataset.tab);
    if (!(i >= 0)) return;
    if (where() === 'home') state.userForYou = i === 0;
    for (const o of tabsEl.children) o.classList.toggle('on', o === b); // (the ring moves with the press, not when X has caught up)
    switchTab(i, b);
  }
  // "Following by default", "keep me on Following", "Search on Latest"
  function tabRules() {
    const tabs = realTabs();
    if (tabs.length < 2) return;
    const w = where();
    const now = Date.now();
    if (w === 'home') {
      const wantFollowing = settings.homeDefault === 'following' || settings.hideForYou;
      if (!state.homeInit) {
        state.homeInit = true;
        if (wantFollowing && state.sel === 0) { state.homeHold = true; setTimeout(() => { state.homeHold = false; }, 3500); switchTab(1); }
        else if (settings.homeDefault === 'forYou' && !settings.hideForYou && state.sel === 1) switchTab(0);
      } else if (settings.keepFollowing && wantFollowing && state.sel === 0 && !state.userForYou && now - state.lastKeep > 3000 && !state.awaiting) {
        state.lastKeep = now;
        switchTab(1);
      }
      if (state.homeHold && state.sel === 1 && !state.awaiting) state.homeHold = false;
    } else if (w === 'search' && settings.searchLatest && state.searchInit !== location.search) {
      state.searchInit = location.search;
      if (!/[?&]f=/.test(location.search) && state.sel === 0) switchTab(1);
    }
  }

  // ---------- X's sidebars ----------
  // Left: X centers its layout; pin its nav to the left edge so the columns get the room. Right: X's own
  // sidebar (search, trends...) is kept, pinned to the right edge, unless you've turned it off.
  // If pinning ever leaves either unclickable we fall back (for a while) to where X put it.
  const pin = {
    nav: { el: () => document.querySelector(':is(header[role="banner"], [data-xmc-bar="nav"])'), width: 0, fails: 0, fallback: false, retryAt: 0 },
    side: { el: () => document.querySelector('[data-testid="sidebarColumn"]'), width: 0, fails: 0, fallback: false, retryAt: 0 },
  };
  // clamp: folded to icons, a link is as wide as its icon and the padding round it, however wide X's own box for it is (a link can be
  // stretched, or keep room for a name that is hidden): the columns must start by the icons, not by the widest of those boxes
  function navMeasure(nav, clamp) { // bounding box of the nav's links (the <header> itself is wider than what you see)
    const acct = nav.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    let minL = Infinity, maxR = -Infinity;
    for (const n of nav.querySelectorAll('a, button, [role="button"]')) {
      if (acct && acct.contains(n)) continue;
      if (getComputedStyle(n).display === 'none') continue;
      const b = n.getBoundingClientRect();
      if (!b.width || !b.height) continue;
      let right = b.right;
      if (clamp) {
        const svg = n.querySelector('svg'), sb = svg && svg.getBoundingClientRect();
        if (sb && sb.width) right = Math.min(right, sb.right + (parseFloat(getComputedStyle(n.firstElementChild || n).paddingLeft) || 12));
        else right = Math.min(right, b.left + 56); // (the round Post button, our own button: 50 px)
      }
      minL = Math.min(minL, b.left); maxR = Math.max(maxR, right);
    }
    if (minL === Infinity) { const b = nav.getBoundingClientRect(); minL = b.left; maxR = b.right; }
    return { minL, maxR };
  }
  const unpinCount = { nav: {}, side: {} }; // (how often each menu was let go, and why: a menu that is let go and pinned again over and over is what shows as a flicker)
  function unpin(which, why = '') {
    const el = pin[which].el();
    if (!el || el.dataset.xmcStyle === undefined) return;
    const reason = why || (pin[which].fallback ? 'pin check gave up' : 'no reason given');
    unpinCount[which][reason] = (unpinCount[which][reason] || 0) + 1;
    trace('unpin', which + ' (' + reason + ')');
    if (el.dataset.xmcStyle) el.setAttribute('style', el.dataset.xmcStyle); else el.removeAttribute('style');
    delete el.dataset.xmcStyle;
    if (which === 'nav') {
      const acct = el.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
      if (acct) { acct.style.maxWidth = ''; acct.style.overflow = ''; }
    }
  }
  // While X's hidden side visits a post's page (comments, translation, replying), X swaps the contents of its right
  // sidebar for the post page's version ("Relevant people"...) and back, which showed as the sidebar spasming. Show a
  // still copy of it for the duration, and put the real one back once it has settled.
  let sideFreeze = null;
  // While X's hidden page is away on a post, X names the tab after that post ("Someone on X: ...") and back: the title is held as it was for the
  // length of the visit (the same span the still copies of the menus stand in for).
  let heldTitle = null, titleWatch = null;
  function holdTitle(on) {
    if (!on) { heldTitle = null; return; }
    heldTitle = document.title;
    const el = document.querySelector('head > title');
    if (!el || titleWatch) return;
    titleWatch = new MutationObserver(() => { if (heldTitle !== null && document.title !== heldTitle) document.title = heldTitle; });
    titleWatch.observe(el, { childList: true, characterData: true, subtree: true });
  }
  // The copy beside the real one can still be laid out apart from it (on real X, 2026-12-16: 12 px further left, 24 px wider, its Turn Columns Off 48 px
  // higher), and the menu jumped there and back with every visit, which happen as you scroll. So it is put on the real one's box, and then whatever is
  // still off inside it (the Post button, else the logo, measured in both) is taken up by moving it as a whole.
  function alignCopy(clone, el) {
    const er = el.getBoundingClientRect();
    if (!er.width || !er.height) return;
    const put = (k, v) => clone.style.setProperty(k, v, 'important');
    let cr = clone.getBoundingClientRect();
    if (Math.abs(cr.left - er.left) > 0.5 || Math.abs(cr.top - er.top) > 0.5 || Math.abs(cr.width - er.width) > 0.5 || Math.abs(cr.height - er.height) > 0.5) {
      put('position', 'fixed'); put('margin', '0'); put('inset', 'auto');
      put('left', er.left + 'px'); put('top', er.top + 'px'); put('width', er.width + 'px'); put('height', er.height + 'px');
      put('box-sizing', 'border-box'); put('z-index', getComputedStyle(el).zIndex === 'auto' ? '3' : getComputedStyle(el).zIndex);
      clone.scrollTop = el.scrollTop;
      cr = clone.getBoundingClientRect();
    }
    const mark = (root, copy) => root.querySelector(copy ? '[data-xmc-tid="SideNav_NewTweet_Button"]' : '[data-testid="SideNav_NewTweet_Button"]') || root.querySelector('a[href="/home"]:not([data-testid]):not([data-xmc-tid]) svg');
    const a = mark(el, false), b = mark(clone, true);
    if (!a || !b) return;
    const ar = a.getBoundingClientRect(), br = b.getBoundingClientRect();
    if (!ar.width || !br.width) return;
    const dx = Math.round(ar.left - br.left), dy = Math.round(ar.top - br.top);
    if ((dx || dy) && Math.abs(dx) < 200 && Math.abs(dy) < 400) put('translate', dx + 'px ' + dy + 'px');
  }
  function freezeSidebar() {
    if (sideFreeze) return;
    const parts = [];
    for (const [el, id] of [[settings.hideSidebar || rightAway() ? null : pin.side.el(), 'xmc-sidefreeze'], [pin.nav.el(), 'xmc-navfreeze']]) { // the right column and the menu on the left
      if (!el || el.dataset.xmcStyle === undefined || !el.getBoundingClientRect().width) continue;
      const clone = el.cloneNode(true);
      for (const mine of clone.querySelectorAll('#xmc-pill')) mine.classList.add('xmc-pill-copy'); // our own button is in the copy as a picture (it has no id here, the class gives it its looks): the real one is in the hidden menu, which X may have laid out again without our entries, and it then showed among the icons
      for (const x of [clone, ...clone.querySelectorAll('[data-testid], [id]')]) { // (the fold rules need to know the Post button and the account button, so those two are kept under another name)
        const tid = x.getAttribute('data-testid');
        if (tid === 'SideNav_NewTweet_Button' || tid === 'SideNav_AccountSwitcher_Button') x.setAttribute('data-xmc-tid', tid);
        x.removeAttribute('data-testid');
        const own = x.getAttribute('id');
        if (own && x.closest('svg')) x.setAttribute('id', own + '-xmccopy'); else x.removeAttribute('id'); // (a drawing's own parts keep theirs, renamed, see below)
      }
      // X's new logo is two filled squares cut to shape by clip paths it names by id: with the ids gone the copy drew a plain square where the logo
      // is, with every visit (seen on real X, 2026-12-16). Its references follow the new names.
      for (const x of clone.querySelectorAll('svg [clip-path], svg [mask], svg [fill^="url"], svg [filter], svg use')) {
        for (const at of ['clip-path', 'mask', 'fill', 'filter', 'href', 'xlink:href']) {
          const v = x.getAttribute(at);
          if (v && v.includes('#')) x.setAttribute(at, v.replace(/url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g, 'url(#$2-xmccopy)').replace(/^#(.+)$/, '#$1-xmccopy'));
        }
      }
      clone.id = id;
      clone.removeAttribute('role'); // or the page's own menu lookups would find the copy
      clone.removeAttribute('data-xmc-bar');
      clone.setAttribute('aria-hidden', 'true');
      if (id === 'xmc-sidefreeze') { clone.setAttribute('inert', ''); clone.style.setProperty('pointer-events', 'none', 'important'); }
      else { // (the menu: a press on the copy was lost, as Bookmarks pressed during a visit for comments. It is kept and made on the real menu after)
        for (const f of clone.querySelectorAll('a, button, [tabindex]')) f.setAttribute('tabindex', '-1');
        clone.addEventListener('click', (e) => {
          e.preventDefault(); e.stopPropagation();
          const hit = e.target.closest('a, button, [role="button"]');
          if (!hit || !clone.contains(hit) || !sideFreeze) return;
          const path = []; for (let n = hit; n && n !== clone; n = n.parentElement) path.unshift([...n.parentElement.children].indexOf(n));
          sideFreeze.press = { path, href: hit.getAttribute('href') || '', text: (hit.textContent || '').trim() }; trace('freeze', 'press kept for after the visit');
        }, true);
      }
      // beside the real one, in the same boxes: X's new site styles its menu through the boxes around it (a wide window's menu with names is a
      // style of the page frame), and a copy at the end of the page was drawn as X's narrow menu, icons only and a round Post button (seen on real
      // X, 2026-12-16: "freeze-mismatch", the copy's Post button 520 px higher than the real one's)
      if (el.parentNode) el.after(clone); else document.body.append(clone);
      clone.scrollTop = el.scrollTop;
      alignCopy(clone, el);
      el.style.setProperty('visibility', 'hidden', 'important');
      parts.push({ clone, el });
    }
    if (!parts.length) return;
    holdTitle(true);
    document.documentElement.classList.add('xmc-frozen'); // also hides a sidebar or menu X builds from scratch meanwhile
    trace('freeze', parts.length + ' still copies');
    sideFreeze = { parts, hardStop: Date.now() + 15000 };
    setTimeout(() => { // what to read when a menu has clashed: did the real menu and the copy agree a moment after X redrew it? (the Post button's place, the entries each has)
      try {
        const nav = parts.find((x) => x.clone.id === 'xmc-navfreeze');
        if (!sideFreeze || !nav || !nav.el.isConnected) return;
        const at = (e) => { const f = e && e.querySelector('[data-testid="SideNav_NewTweet_Button"], [data-xmc-tid="SideNav_NewTweet_Button"]'); return f ? Math.round(f.getBoundingClientRect().top) : null; };
        const real = pin.nav.el(), r = at(real), c = at(nav.clone);
        if (real && r !== null && c !== null && Math.abs(r - c) > 3) trace('freeze-mismatch', JSON.stringify({ realPost: r, copyPost: c, realEntries: real.querySelectorAll('[data-xmc-nav]').length, copyEntries: nav.clone.querySelectorAll('[data-xmc-nav]').length, realLinks: real.querySelectorAll('nav a[href]').length, copyLinks: nav.clone.querySelectorAll('nav a[href]').length, pinned: real.dataset.xmcStyle !== undefined, sameHeader: real === nav.el }));
      } catch { /* a diagnostic only */ }
    }, 400);
  }
  function thawSidebar() {
    if (!sideFreeze) return;
    const { parts, press } = sideFreeze;
    trace('thaw');
    sideFreeze = null;
    holdTitle(false);
    for (const { el } of parts) el.style.removeProperty('visibility');
    positionSide(); // if X rebuilt the sidebar meanwhile, pin the new one before anyone sees it (the menu is pinned by the next pass, hidden until then)
    document.documentElement.classList.remove('xmc-frozen');
    for (const { clone } of parts) clone.remove();
    const navPart = parts.find((p) => p.clone.id === 'xmc-navfreeze');
    if (press && navPart && navPart.el.isConnected) { // (the press made on the copy: the same place in the real menu, now that it is back)
      let n = navPart.el; for (const i of press.path) n = n && n.children[i];
      const same = (x) => x && (press.href ? x.getAttribute('href') === press.href : (x.textContent || '').trim() === press.text);
      if (!same(n)) n = press.href ? navPart.el.querySelector('a[href="' + CSS.escape(press.href) + '"]') : null; // (X drew its menu again meanwhile: found by where it goes, or not pressed at all)
      if (n && n.click) setTimeout(() => n.click(), 0);
    }
  }
  const navRestore = (why = 'restore') => { thawSidebar(); unpin('nav', why); unpin('side', why); };
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    fitSync();
    resizeTimer = setTimeout(() => { // once you stop: X may have swapped layouts, so re-measure the sidebars
      trace('resize', innerWidth + 'x' + innerHeight); // (a window that keeps changing size, a browser sidebar that slides in and out, makes the menu let go and pin again each time it settles)
      navRestore('window resized');
      if (!root.hidden) { guard('position', position); relayoutIfNeeded(); }
    }, 200);
  });

  // Is something we pinned still what you'd click? A probe that is off screen (or missing) says nothing, so it is not a
  // failure: counting it as one made the sidebar fall back to X's own spot for 10s and jump.
  function probeOk(b, container) {
    if (!b || !b.width || b.top < 0 || b.bottom > innerHeight || b.left < 0 || b.right > innerWidth) return true;
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return !hit || container.contains(hit) || !!hit.closest('#layers, [data-base-ui-portal], [data-slot="xds-dock"], #xmc-root, #xmc-toast, #xmc-lightbox, .xmc-swrap, #xmc-navfreeze, #xmc-sidefreeze'); // (the new X's menus and questions are Base UI portals in <body>, its Grok and Chat a dock) // our own panel, settings, toast and still copies may cover them: that is not a broken pin
  }
  function positionNav() {
    const p = pin.nav, nav = p.el();
    if (!nav) { root.style.left = '0px'; return; }
    if (p.fallback && Date.now() > p.retryAt) { p.fallback = false; p.fails = 0; }
    if (p.fallback) { root.style.left = (navMeasure(nav, railOn()).maxR + 20) + 'px'; return; }
    const acct = nav.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    if (nav.dataset.xmcStyle === undefined) {
      const m = navMeasure(nav, railOn());
      const r = nav.getBoundingClientRect();
      nav.dataset.xmcStyle = nav.getAttribute('style') || '';
      p.width = Math.round(m.maxR - m.minL);
      if (!railOn()) p.fullW = p.width; // (what the menu measures with its names showing, for when it is folded and opened again)
      // (the header keeps its width: X lays its menu out against the header's right edge, so a narrower box moves the icons, off the screen on a wide
      // window. The part that hangs over the columns past the icons is clipped away instead (--xmc-clip, in the stylesheet): it shows nothing and catches no press)
      const hw = r.width, clipR = railOn() ? Math.max(0, Math.round(r.width - (m.maxR - r.left))) : 0;
      nav.style.cssText += `;position:fixed !important;top:0 !important;height:100vh !important;margin:0 !important;` +
        `transform:none !important;z-index:6 !important;width:${Math.round(hw)}px !important;` +
        `left:${Math.round(-(m.minL - r.left))}px !important;--xmc-clip:${clipR}px`;
      if (acct) { acct.style.maxWidth = p.width + 'px'; acct.style.overflow = 'hidden'; }
    } else if (!sideFreeze) { // (while a still copy stands in for it there is nothing to probe)
      const link = nav.querySelector('a[href="/home"], a[href^="/notifications"]');
      const b = link && link.getBoundingClientRect();
      const ok = probeOk(b, nav);
      p.fails = ok ? 0 : p.fails + 1;
      if (p.fails >= 3) { p.fallback = true; p.retryAt = Date.now() + 10000; unpin('nav', 'pin check failed three times'); return; }
    }
    root.style.left = (p.width + 20) + 'px';
  }
  // X's floating Grok and Chat buttons sit bottom right, on top of the sidebar's lower part. Give them their own room under it.
  const sideHeight = () => (settings.hideGrokDrawer && settings.hideDmDrawer ? '100vh' : 'calc(100vh - 84px)');
  // X moves its sidebar's contents as the page scrolls: a wrapper goes sticky or fixed, or gets an offset, so the contents slide
  // away or jump down. The hidden page scrolls all the time, so the wrappers (the first six levels) are made to stay put, and
  // re-checked the moment X touches their style or class.
  const WRAPPERS = Array.from({ length: 6 }, (_, i) => ':scope' + ' > div'.repeat(i + 1)).join(',');
  function holdStill(side) {
    for (const el of side.querySelectorAll(WRAPPERS)) {
      const st = el.style, pos = getComputedStyle(el).position;
      // relative, not static: the new X (2026-12) hangs an absolute ::before (a black fade under its search box) on a sticky
      // wrapper; made static, the fade took the whole pinned sidebar as its box and blacked out everything above Who to follow.
      if ((pos === 'sticky' || pos === 'fixed') && st.position !== 'relative') { st.setProperty('position', 'relative', 'important'); st.setProperty('top', 'auto', 'important'); st.setProperty('bottom', 'auto', 'important'); }
      if (st.top && st.top !== 'auto') st.setProperty('top', 'auto', 'important');
      if (st.bottom && st.bottom !== 'auto') st.setProperty('bottom', 'auto', 'important');
      if (st.marginTop && parseFloat(st.marginTop) > 48) st.setProperty('margin-top', '0', 'important');
      if (st.transform && st.transform !== 'none') st.setProperty('transform', 'none', 'important');
      if (st.translate && st.translate !== 'none') st.setProperty('translate', 'none', 'important');
    }
  }
  const sideWatch = { el: null, obs: null, queued: false };
  function watchSide(side) {
    if (sideWatch.el === side) return;
    if (sideWatch.obs) sideWatch.obs.disconnect();
    sideWatch.el = side;
    sideWatch.obs = new MutationObserver(() => {
      if (sideWatch.queued) return;
      sideWatch.queued = true;
      queueMicrotask(() => { sideWatch.queued = false; if (side.isConnected && side.dataset.xmcStyle !== undefined) holdStill(side); });
    });
    sideWatch.obs.observe(side, { attributes: true, attributeFilter: ['style', 'class'], subtree: true });
  }
  // With X's right-hand sidebar hidden, the floating Grok and Chat buttons would sit on top of the columns: give them a narrow
  // strip of their own down the right edge instead (kept while the chat panel is open, so the columns don't jump)
  let lastStrip = 0;
  function floatStrip() {
    if (!(settings.hideSidebar || rightAway()) || (settings.hideGrokDrawer && settings.hideDmDrawer)) return (lastStrip = 0);
    let w = 0, found = false;
    for (const el of document.querySelectorAll('[data-xmc-grok], [data-xmc-dm]')) {
      if (el.hasAttribute('data-xmc-grok') ? settings.hideGrokDrawer : settings.hideDmDrawer) continue;
      found = true;
      if (getComputedStyle(el).display === 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.width && r.width <= 120 && r.height <= 120) w = Math.max(w, innerWidth - r.left + 8);
    }
    return (lastStrip = w ? Math.min(160, Math.round(w)) : found ? lastStrip : 0);
  }
  function positionSide() {
    const p = pin.side, side = p.el();
    if (sideFreeze && side && side.dataset.xmcStyle !== undefined) return; // a still copy is showing; leave a pinned one alone (a new one still gets pinned, hidden)
    if (!side || settings.hideSidebar) { root.style.right = floatStrip() + 'px'; unpin('side', 'right panel hidden'); return; }
    if (p.fallback && Date.now() > p.retryAt) { p.fallback = false; p.fails = 0; }
    if (side.dataset.xmcStyle === undefined) {
      const r = side.getBoundingClientRect();
      if (!r.width) { root.style.right = '0px'; return; } // X hides it on narrow windows
      if (p.fallback) { root.style.right = Math.max(0, innerWidth - r.left + 12) + 'px'; return; }
      side.dataset.xmcStyle = side.getAttribute('style') || '';
      p.width = Math.round(r.width);
      side.style.cssText += `;position:fixed !important;top:0 !important;right:8px !important;left:auto !important;height:${sideHeight()} !important;` +
        `overflow-y:auto !important;scrollbar-width:none !important;margin:0 !important;transform:translateX(var(--xmc-sx, 0px)) !important;z-index:6 !important;width:${p.width}px !important`;
    } else if (!p.fallback) {
      const hh = sideHeight();
      if (side.style.getPropertyValue('height') !== hh) side.style.setProperty('height', hh, 'important');
      holdStill(side);
      watchSide(side);
      // probe whichever of its links is on screen right now (the sidebar scrolls, so the first one often isn't)
      const probe = [...side.querySelectorAll('input, a[href]')].find((el) => { const r = el.getBoundingClientRect(); return r.width && r.top >= 0 && r.bottom <= innerHeight; });
      const b = probe && probe.getBoundingClientRect();
      const ok = probeOk(b, side);
      p.fails = ok ? 0 : p.fails + 1;
      if (p.fails >= 3) { p.fallback = true; p.retryAt = Date.now() + 10000; unpin('side', 'pin check failed three times'); root.style.right = '0px'; return; }
    }
    root.style.right = rightAway() ? Math.max(floatStrip(), 24) + 'px' : (p.width + 8 + 24) + 'px'; // (away: only the tab's strip, and room for Grok and Chat)
  }

  // ---------- folding the side panels ----------
  // Left: the menu folds to a rail of icons (its names fade out) when X's logo at the top of it is pressed (the logo is otherwise a second
  // link to Home, so it costs no row). Right: the whole panel slides off the edge, and a tab on its edge brings it back.
  // Alt+[ and Alt+] do the same. The choice is kept. Both only while the columns are showing.
  // Reels focus: while the Reels view is up the menu is icons and the right panel is away, whatever was chosen; the edge tab and the logo bring them back for as long as it is up
  const reelsFocus = () => !!settings.reelsFocus && root.classList.contains('xmc-reels');
  const wantRail = () => (reelsFocus() ? !state.focusLeft : settings.leftPanel === 'rail');
  const rightAway = () => (reelsFocus() ? !state.focusRight : settings.rightPanel === 'hidden');
  const navHasNames = () => { const hdr = pin.nav.el(); return !!hdr && [...hdr.querySelectorAll('nav a[href]')].some((a) => a.textContent.trim()); }; // (X's narrow layout already shows icons only)
  function railOn() { return wantRail() && document.documentElement.classList.contains('xmc-on') && navHasNames(); }
  function railWidth() { // where the right edge of the menu is when only the icons are left
    const hdr = pin.nav.el();
    const a = hdr && [...hdr.querySelectorAll('nav a[href]')].find((x) => x.querySelector('svg') && !x.matches('[data-testid="SideNav_NewTweet_Button"]'));
    const svg = a && a.querySelector('svg');
    if (!svg) return 76;
    const pad = parseFloat(getComputedStyle(a.firstElementChild || a).paddingLeft) || 12;
    return Math.round(svg.getBoundingClientRect().right + pad);
  }
  // The names in the menu are found by their words (the biggest piece of text in a link that has no icon in it), not by where X's markup
  // happens to put them, so a different nesting still folds. Marked with data-xmc-label; the stylesheet fades those.
  function markNavLabels() {
    const hdr = pin.nav.el();
    if (!hdr) return;
    markAccount(hdr);
    for (const a of hdr.querySelectorAll('nav a[href], nav [role="button"], nav button')) { // (the new X's More is a <button>)
      if (a.matches('[data-testid="SideNav_NewTweet_Button"]')) continue;
      const cands = a.querySelector('svg') ? [...a.querySelectorAll('*')].filter((x) => !x.closest('svg') && !x.querySelector('svg') && x.textContent.trim()) : [];
      const best = cands.reduce((m, x) => Math.max(m, x.textContent.trim().length), 0);
      const label = cands.find((x) => x.textContent.trim().length === best); // (document order: the outermost box holding those words)
      for (const old of a.querySelectorAll('[data-xmc-label]')) if (old !== label) delete old.dataset.xmcLabel;
      if (label && label.dataset.xmcLabel !== '1') label.dataset.xmcLabel = '1';
    }
  }
  // The new X (2026-12) has no test id on the account button at the foot of the menu: it is the button outside the nav with an avatar
  // and an @handle. Everything beside the avatar (name, handle, the dots) is marked so a folded menu shows the avatar alone.
  function markAccount(hdr) {
    if (hdr.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]')) return;
    const hits = [...hdr.querySelectorAll('button, [role="button"], a')].filter((x) => !x.closest('nav') && x.querySelector('img') && x.textContent.includes('@'));
    const acct = hits.find((x) => !hits.some((y) => y !== x && x.contains(y)));
    if (!acct) return;
    if (acct.dataset.xmcAcct !== '1') acct.dataset.xmcAcct = '1';
    const keep = new Set();
    for (let n = acct.querySelector('img'); n && n !== acct; n = n.parentElement) keep.add(n);
    for (const n of keep) for (const sib of n.parentElement.children) if (!keep.has(sib) && sib.dataset.xmcAcctrest !== '1') sib.dataset.xmcAcctrest = '1';
  }
  // Folded, the menu should be about as wide as its icons. If it is not, say so once (the diagnostics have the details).
  function railCheck() {
    const hdr = pin.nav.el();
    if (!railOn() || !hdr || state.railFail) return;
    const marked = [...hdr.querySelectorAll('[data-xmc-label]')];
    const showing = marked.filter((x) => x.getBoundingClientRect().width > 1 && Number(getComputedStyle(x).opacity) > 0.05).length;
    const raw = navMeasure(hdr), want = railWidth(), wide = raw.maxR - raw.minL > want + 30;
    if (showing === 0 && (marked.length || !wide)) return; // the names are gone: folded (a box of X's that is wider than its icon is not something you see)
    state.railFail = { width: Math.round(raw.maxR - raw.minL), expected: want, namesShowing: showing, namesFound: marked.length };
    trace('rail FAILED', showing + ' names still showing, menu ' + state.railFail.width + 'px wide, icons end at ' + want);
    toast('X’s menu would not fold here. Copy diagnostics shows why.');
  }
  // Is the menu there to be seen and pressed? Looked at twice a second while it is pinned. If its first icon is hidden, clipped away or
  // under something that is not ours for a second, the pin is done again; if that does not bring it back, again without the clip that
  // keeps a folded menu's overhang off the columns. What was found goes in the trace and the diagnostics (menuGone).
  let menuBad = 0, menuHealAt = 0, menuHeals = 0;
  function menuSeen(hdr) {
    const a = [...hdr.querySelectorAll('nav a[href]')].find((x) => x.querySelector('svg') && getComputedStyle(x).display !== 'none');
    if (!a) return null;
    // The new X (2026-12) puts two icons in each menu link, the outline and the filled one, and shows one of them
    // by opacity: judge by the one that is showing, not the first.
    const shown = (el) => { for (; el && el !== a; el = el.parentElement) { const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) return false; } return true; };
    const svgs = [...a.querySelectorAll('svg')];
    const svg = svgs.find(shown) || svgs[0];
    if (!svg) return null;
    const b = svg.getBoundingClientRect();
    const at = [b.left, b.top, b.width, b.height].map(Math.round).join(',');
    if (!b.width || !b.height) return { why: 'the first icon has no size', at };
    for (let el = svg; el && el !== document.documentElement; el = el.parentElement) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) return { why: (el === svg ? 'icon' : el.tagName.toLowerCase()) + ' is ' + (cs.display === 'none' ? 'display:none' : cs.visibility === 'hidden' ? 'visibility:hidden' : 'opacity ' + cs.opacity), at };
    }
    if (b.right <= 0 || b.left >= innerWidth) return { why: 'the first icon is off the screen sideways', at };
    if (b.bottom <= 0 || b.top >= innerHeight) return null; // (a short window: nothing to judge by)
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    if (!hit || hdr.contains(hit) || hit.closest('#layers, [data-base-ui-portal], [data-slot="xds-dock"], #xmc-toast, #xmc-lightbox, .xmc-swrap, #xmc-navfreeze, #xmc-pill') || (postView && hit.closest('#xmc-root'))) return null;
    const cs = getComputedStyle(hdr);
    return { why: 'something else is on top of the first icon: ' + (hit.id ? '#' + hit.id : hit.tagName.toLowerCase() + (typeof hit.className === 'string' && hit.className ? '.' + hit.className.trim().split(/\s+/)[0] : '')), at, clip: cs.clipPath, box: [hdr.getBoundingClientRect().left, hdr.getBoundingClientRect().width].map(Math.round).join(',') };
  }
  function menuWatch() {
    const html = document.documentElement, hdr = pin.nav.el();
    const calm = html.classList.contains('xmc-on') && hdr && hdr.dataset.xmcStyle !== undefined && !pin.nav.fallback && !sideFreeze && !state.peek && !state.posting && !root.hidden && !html.classList.contains('xmc-panelanim') && !html.classList.contains('xmc-boot');
    const bad = calm ? menuSeen(hdr) : null;
    if (!bad) { menuBad = 0; return; }
    state.menuGone = Object.assign({ rail: html.classList.contains('xmc-rail'), pinW: pin.nav.width, heals: menuHeals }, bad);
    if (++menuBad < 2) return;
    menuBad = 0;
    if (Date.now() - menuHealAt > 60000) menuHeals = 0;
    menuHealAt = Date.now();
    if (menuHeals >= 2) { traceOnce('menu gone', 'still not showing after two repairs: ' + JSON.stringify(state.menuGone), 30000); return; }
    menuHeals++;
    if (menuHeals === 2) html.classList.add('xmc-noclip');
    trace('menu gone', JSON.stringify(state.menuGone) + (menuHeals === 2 ? ': pinned again without the clip' : ': pinned again'));
    html.classList.remove('xmc-frozen'); // (it is only ever on while a still copy stands in; with none it would hide the menu for good)
    unpin('nav', 'menu not showing'); positionNav();
  }
  const shape = (el, d = 0) => { // an outline of a link's markup: tags, roles and the words of the name, nothing else
    const tag = el.tagName.toLowerCase();
    if (tag === 'svg') return 'svg';
    const mine = tag + (el.getAttribute('role') ? '[' + el.getAttribute('role') + ']' : '') + (el.dataset && el.dataset.xmcLabel ? '*' : '');
    if (!el.children.length) return mine + '"' + el.textContent.trim().slice(0, 14) + '"';
    return d > 6 ? mine : mine + '(' + [...el.children].map((k) => shape(k, d + 1)).join(' ') + ')';
  };
  function panelProbe() {
    const hdr = pin.nav.el(), side = pin.side.el(), html = document.documentElement;
    const box = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right)]; };
    const links = hdr ? [...hdr.querySelectorAll('nav a[href], nav [role="button"]')] : [];
    const tpl = links.find((a) => a.querySelector('svg') && a.textContent.trim());
    const marked = hdr ? [...hdr.querySelectorAll('[data-xmc-label]')] : [];
    const m = hdr ? navMeasure(hdr) : null, mc = hdr ? navMeasure(hdr, true) : null;
    const widest = links.map((a) => ({ a, w: Math.round(a.getBoundingClientRect().width) })).sort((x, y) => y.w - x.w).slice(0, 4)
      .map((x) => (x.a.getAttribute('data-testid') || x.a.getAttribute('aria-label') || (x.a.getAttribute('href') || '').slice(0, 24) || x.a.tagName.toLowerCase()) + ' ' + x.w);
    return {
      left: settings.leftPanel, right: settings.rightPanel, classes: ['xmc-rail', 'xmc-sidehide', 'xmc-panelanim', 'xmc-noclip', 'xmc-frozen'].filter((c) => html.classList.contains(c)).join(' '),
      navLinks: links.length, namesFound: marked.length, namesStillShowing: html.classList.contains('xmc-rail') ? marked.filter((x) => x.getBoundingClientRect().width > 1).length : null,
      header: box(hdr), icons: m ? [Math.round(m.minL), Math.round(m.maxR)] : null, iconsClamped: mc ? [Math.round(mc.minL), Math.round(mc.maxR)] : null, widestLinks: widest, columnsFrom: root.style.left, columnsTo: root.style.right, side: box(side),
      tab: sideTab.hidden ? 'hidden' : sideTab.style.right, viewport: [innerWidth, innerHeight, window.devicePixelRatio], unpins: unpinCount, failed: state.railFail || null, menuGone: state.menuGone || null, menuHeals, linkShape: tpl ? shape(tpl) : '',
    };
  }
  // The logo (the bird, or the X) at the top of X's menu folds and unfolds it: Home already goes home, so the logo is free for this, and
  // there is no extra button taking a row of the menu. Only while the columns are up and there are names to fold (X's narrow layout is
  // icons already); X's own attributes are put back when it stops.
  // (the new X, seen 2026-12-13: no h1; the logo is a[aria-label="X"][href="/home"] in a plain box above the menu, outside its nav)
  const logoLink = () => { const hdr = pin.nav.el(); return hdr && (hdr.querySelector('h1 a[href="/home"]') || hdr.querySelector('h1 a[href]') || [...hdr.querySelectorAll('a[href="/home"]')].find((a) => !a.closest('nav'))); };
  function syncLogoToggle() {
    const a = logoLink();
    if (!a) return;
    const on = document.documentElement.classList.contains('xmc-on') && (navHasNames() || wantRail());
    if (!on) {
      if (a.dataset.xmcLogo) { // put X's own back
        const was = JSON.parse(a.dataset.xmcWas || '{}');
        for (const k of ['role', 'aria-label', 'title']) { if (was[k] === null || was[k] === undefined) a.removeAttribute(k); else a.setAttribute(k, was[k]); }
        a.removeAttribute('aria-expanded'); delete a.dataset.xmcLogo; delete a.dataset.xmcWas;
      }
      return;
    }
    if (!a.dataset.xmcLogo) { a.dataset.xmcWas = JSON.stringify({ role: a.getAttribute('role'), 'aria-label': a.getAttribute('aria-label'), title: a.getAttribute('title') }); a.dataset.xmcLogo = '1'; a.setAttribute('role', 'button'); }
    const rail = wantRail();
    const name = rail ? 'Show the menu with names' : 'Fold the menu to icons';
    if (a.getAttribute('aria-label') !== name) { a.setAttribute('aria-label', name); a.title = name + ' (Alt+[)'; }
    a.setAttribute('aria-expanded', String(!rail));
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('[data-xmc-logo="1"]');
    if (!a || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return; // (a modified press still opens Home as a link does)
    e.preventDefault(); e.stopPropagation(); setPanel('left');
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === ' ' && e.target.closest && e.target.closest('[data-xmc-logo="1"]')) { e.preventDefault(); e.stopPropagation(); setPanel('left'); } // (Enter is a click already)
  }, true);
  const sideTab = h('button', { id: 'xmc-sidetab', type: 'button', hidden: true, onclick: () => setPanel('right') }, icon('next'));
  document.body.append(sideTab);
  function positionTab() {
    const p = pin.side, side = p.el();
    const show = document.documentElement.classList.contains('xmc-on') && !root.hidden && !settings.hideSidebar && !!side && !p.fallback && side.dataset.xmcStyle !== undefined && p.width > 0 && !!side.getBoundingClientRect().width;
    if (sideTab.hidden === show) sideTab.hidden = !show;
    if (!show) return;
    const away = rightAway();
    sideTab.dataset.away = away ? '1' : '';
    const right = away ? 0 : p.width + 8 - 1; // on the inner edge of the panel, or on the edge of the window
    if (sideTab.style.right !== right + 'px') sideTab.style.right = right + 'px';
    const t = (away ? 'Show the right panel' : 'Slide the right panel away') + ' (Alt+])';
    if (sideTab.title !== t) { sideTab.title = t; sideTab.setAttribute('aria-label', away ? 'Show the right panel' : 'Slide the right panel away'); }
    sideTab.setAttribute('aria-expanded', String(!away));
  }
  let panelsSeen = '', panelTimer = 0;
  function settlePanels() { // the slide has stopped: measure the menu again, and lay the posts out for the room there now is
    const html = document.documentElement;
    html.classList.remove('xmc-panelanim');
    unpin('nav', 'panels settled'); positionNav(); positionSide();
    if (pill.isConnected && !pill.hidden) placePill();
    railCheck();
    if (!root.hidden && colCount() !== columns.length && layoutHeld()) relayoutIfNeeded();
    else if (!root.hidden && colCount() !== columns.length) { // (a different number of columns fits now: a short fade, not a jump)
      colsEl.classList.add('xmc-fade');
      setTimeout(() => { relayout(); requestAnimationFrame(() => colsEl.classList.remove('xmc-fade')); }, 140);
    }
  }
  function applyPanels() {
    const html = document.documentElement;
    if (!html.classList.contains('xmc-on') || !pin.nav.el()) { html.classList.remove('xmc-rail', 'xmc-sidehide'); return; }
    if (!reelsFocus() && (state.focusLeft || state.focusRight)) { state.focusLeft = false; state.focusRight = false; } // (left Reels: what was brought back for it is put away again)
    const rail = railOn(), away = rightAway();
    const sig = (rail ? 'R' : 'F') + (away ? 'A' : 'S');
    if (html.classList.contains('xmc-rail') !== rail) { markNavLabels(); html.classList.toggle('xmc-rail', rail); }
    if (html.classList.contains('xmc-sidehide') !== away) html.classList.toggle('xmc-sidehide', away);
    if (sig === panelsSeen) return;
    const first = panelsSeen === '';
    panelsSeen = sig;
    if (first) { if (rail) setTimeout(railCheck, 600); return; } // as the page was left: no slide on arrival
    html.classList.add('xmc-panelanim');
    clearTimeout(panelTimer);
    panelTimer = setTimeout(settlePanels, 360);
  }
  function setPanel(side) {
    const html = document.documentElement;
    markNavLabels();
    html.classList.add('xmc-panelanim'); void html.offsetWidth; // (the slide is switched on before what slides is changed)
    const focus = reelsFocus(); // (in Reels the press is for as long as it is up, not a choice to keep)
    if (side === 'left') {
      if (focus) state.focusLeft = !state.focusLeft; else settings.leftPanel = settings.leftPanel === 'rail' ? 'full' : 'rail';
      const target = wantRail() ? railWidth() : (pin.nav.fullW || 270);
      pin.nav.width = target; root.style.left = (target + 20) + 'px'; // the columns' edge goes where it will end up, and slides there
    } else if (focus) state.focusRight = !state.focusRight;
    else settings.rightPanel = settings.rightPanel === 'hidden' ? 'shown' : 'hidden';
    if (!focus) save();
    applyPanels();
    html.classList.add('xmc-panelanim'); // (applyPanels has already started the timer when the state changed)
    positionSide(); positionTab();
  }

  // Which sidebar entries exist right now; remembered so the settings page can offer to hide any of them.
  // Extra entries in X's left menu (Bookmarks, Likes, Lists), made from one of X's own menu links so they look like the rest.
  // Pressing one loads that page (a normal page load: X's router is not asked).
  const EXTRA_NAV = [
    { key: 'folderButton', label: 'Library', icon: 'folder', href: () => '/home#library', open: () => openLibrary() }, // (the extension's own page of boards)
    { key: 'navBookmarks', label: 'Bookmarks', icon: 'bookmark', href: () => '/i/bookmarks' },
    { key: 'navLikes', label: 'Likes', icon: 'like', href: (me) => (me ? '/' + me + '/likes' : '') },
    { key: 'navLists', label: 'Lists', icon: 'list', href: (me) => (me ? '/' + me + '/lists' : '') }, // (/i/lists is an empty page: your lists are under your own name)
  ];
  function syncExtraNav() {
    const nav = pin.nav.el();
    if (!nav) return;
    const want = EXTRA_NAV.filter((x) => settings[x.key]);
    // With both Bookmarks and Likes added, X's own History entry (the two in one) is redundant: hidden, and ours take its place
    const history = [...nav.querySelectorAll('nav a[href]')].find((a) => !a.dataset.xmcNav && (/^\/i\/(bookmarks|history)\b/.test(a.getAttribute('href')) || /^history$/i.test((a.textContent || '').trim())));
    const replaceHistory = !!history && settings.navBookmarks && settings.navLikes;
    for (const a of nav.querySelectorAll('[data-xmc-hidden]')) if (a !== history || !replaceHistory) { a.style.removeProperty('display'); delete a.dataset.xmcHidden; }
    if (replaceHistory && !history.dataset.xmcHidden) { history.dataset.xmcHidden = '1'; history.style.setProperty('display', 'none', 'important'); }
    for (const old of nav.querySelectorAll('[data-xmc-nav]')) if (!want.some((x) => x.key === old.dataset.xmcNav)) old.remove();
    if (!want.length) return;
    const links = [...nav.querySelectorAll('nav a[href]')].filter((a) => !a.dataset.xmcNav && !a.matches('[data-testid="SideNav_NewTweet_Button"]'));
    const template = links.find((a) => /^\/explore\b/.test(a.getAttribute('href'))) || links.find((a) => a.querySelector('svg') && a.textContent.trim());
    if (!template) return;
    const profile = nav.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const me = profile ? (profile.getAttribute('href') || '').replace(/^\//, '').split('/')[0] : '';
    const after = links.find((a) => /^\/i\/bookmarks\b/.test(a.getAttribute('href'))) || links.find((a) => /^\/notifications\b/.test(a.getAttribute('href'))) || template;
    // X draws its menu with the names only when it has room (a narrow window, or the first moment before it has measured, shows icons alone).
    // An entry made then has no name for good, so one made from a menu that has since changed is made again.
    const named = template.textContent.trim() ? '1' : '0';
    for (const old of nav.querySelectorAll('[data-xmc-nav]')) if (old.dataset.xmcNamed !== named) old.remove();
    for (const x of want) {
      const href = x.href(me);
      if (!href || nav.querySelector(`[data-xmc-nav="${x.key}"]`)) continue;
      const a = template.cloneNode(true);
      a.dataset.xmcNamed = named;
      for (const el of [a, ...a.querySelectorAll('[data-testid], [id]')]) { el.removeAttribute('data-testid'); el.removeAttribute('id'); }
      a.setAttribute('href', href); a.setAttribute('aria-label', x.label); a.removeAttribute('aria-current'); a.dataset.xmcNav = x.key;
      // (X's new site can draw an entry with two icons, one shown on its own page: the copy keeps one, ours; with the second left, X's
      // magnifier showed on Bookmarks, Likes and Lists, copied from Explore while a search was open: seen on real X, 2026-12)
      const svgs = [...a.querySelectorAll('svg')], svg = svgs[0];
      for (const extra of svgs.slice(1)) extra.remove();
      if (svg) {
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.replaceChildren(...[...icon(x.icon).children]);
        svg.style.cssText = 'fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round';
      }
      const tl = template.textContent.trim();
      const word = [...a.querySelectorAll('span')].reverse().find((sp) => sp.children.length === 0 && sp.textContent.trim() === tl);
      if (word) word.textContent = x.label;
      a.addEventListener('click', (e) => { if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return; e.preventDefault(); e.stopPropagation(); if (x.open && state.shown) x.open(); else location.assign(href); });
      // placed under the last entry we added (or under History / Bookmarks / Notifications)
      const mine = [...nav.querySelectorAll('[data-xmc-nav]')].pop();
      if (mine) mine.after(a); else if (replaceHistory) history.before(a); else after.after(a); // (in History's place, when it is hidden)
    }
  }
  // X draws its menu again now and then (and a moment after the page opens): the extra entries are put back as that happens, in the same frame. On the slow pass
  // alone (every two seconds) they came in late and everything under them, the Post button and the account at the foot, jumped down; the observer is put on
  // the menu each tick (it is a new element when X has rebuilt its header), and what our own change just did is not looked at again.
  const navWatch = { el: null, obs: null, busy: false };
  function watchNav() {
    const hd = pin.nav.el();
    if (!hd || navWatch.el === hd) return;
    if (navWatch.obs) navWatch.obs.disconnect();
    navWatch.el = hd;
    navWatch.obs = new MutationObserver(() => {
      if (navWatch.busy || retired || !hd.isConnected) return;
      navWatch.busy = true;
      try { guard('extra nav', syncExtraNav); guard('menu names', markNavLabels); } finally { navWatch.busy = false; navWatch.obs.takeRecords(); } // (a menu X has just drawn gets its names marked at once too, so a folded menu does not show them for a moment)
    });
    navWatch.obs.observe(hd, { childList: true, subtree: true });
    guard('extra nav', syncExtraNav); guard('menu names', markNavLabels); // (a menu that is already drawn)
  }
  // The theme on X's own pages switches itself off when it leaves the text unreadable (site.js, legibility): say so once
  let xTripSeen = false;
  function xThemeWatch() {
    const r = XMCSite.themeReport(), t = r && r.tripped;
    if (!t) { xTripSeen = false; return; }
    if (xTripSeen) return;
    xTripSeen = true;
    trace('xtheme-off', t.low + ' of ' + t.n + ' text elements unreadable: ' + JSON.stringify((t.samples || []).slice(0, 2)).slice(0, 400));
    toast('The theme made text on X\u2019s own pages unreadable, so it is off there. Copy diagnostics shows why.');
  }
  function scanNavItems() {
    guard('extra nav', syncExtraNav);
    const items = XMCSite.sidebarItems();
    if (!items.length) return;
    const known = new Map(settings.navItems.map((i) => [i.key, i]));
    let changed = false;
    for (const it of items) {
      const k = known.get(it.key);
      if (!k || k.label !== it.label) { known.set(it.key, it); changed = true; }
    }
    if (changed) { settings.navItems = [...known.values()].slice(0, 60); save(); }
  }

  // X's floating buttons (Grok, messages) sit under our columns. They are removed (the sidebar already has both);
  // anything else floating gets a hole cut in the columns so it stays visible and clickable.
  let lastScan = 0;
  const GROK_SEL = '[data-testid*="grok" i], [aria-label*="grok" i], a[href="/i/grok"]';
  const DM_SEL = '[data-testid*="dmdrawer" i], [aria-label*="message" i], [aria-label*="chat" i], a[href="/messages"], a[href="/i/chat"]';
  function wrapperBelow(container, el, other) { // the outermost element holding `el` but not `other`, inside `container`
    let n = el;
    while (n.parentElement && n.parentElement !== container && !(other && n.parentElement.contains(other))) n = n.parentElement;
    return n;
  }
  // The other small button in the same floating stack as `el` (X has renamed its Chat button before, so it can't be found by name
  // once Grok has been: whatever else sits beside or under Grok in that stack is Chat)
  function stackMate(container, el) {
    for (let n = el; n.parentElement;) {
      const p = n.parentElement;
      for (const s of p.children) {
        if (s === n || s.contains(el)) continue;
        const r = s.getBoundingClientRect();
        if (r.width >= 30 && r.width <= 120 && r.height >= 30 && r.height <= 120) return s;
      }
      if (p === container) return null;
      n = p;
    }
    return null;
  }
  const floatEls = new Set(); // X's floating elements we have found (so their size can be watched cheaply between scans)
  // quick: only what is under #layers (small, so cheap), run the moment something is added there or a Grok / Chat button is pressed
  function scanFloaters(quick) {
    quick = quick === true;
    if (document.hidden || (!quick && Date.now() - lastScan < 1500)) return;
    if (!quick) lastScan = Date.now();
    const rr = document.getElementById('react-root');
    const main = mainCol();
    const nav = pin.nav.el();
    const side = pin.side.el();
    // The new X (seen 2026-12-13): Grok and Chat are each a [data-slot="xds-dock-window"] (the button, and its panel when open) inside one fixed
    // [data-slot="xds-dock"] the size of the window, straight in <body>: no #react-root and no #layers to look in
    for (const w of document.querySelectorAll('[data-slot="xds-dock-window"]')) {
      const g = w.querySelector(GROK_SEL), m = !g && w.querySelector(DM_SEL);
      if (g) w.dataset.xmcGrok = '1'; else if (m) w.dataset.xmcDm = '1'; else continue;
      if (!(g ? settings.hideGrokDrawer : settings.hideDmDrawer)) floatEls.add(w);
    }
    if (!rr) return;
    // X mounts some floating things (the chat drawer, popups) under #layers, outside the page's own root
    const layers = document.getElementById('layers');
    for (const d of [...(quick ? [] : rr.querySelectorAll('div')), ...(layers ? layers.querySelectorAll('div') : [])]) {
      if (main && (main.contains(d) || d.contains(main))) continue;
      if ((nav && nav.contains(d)) || (side && (side.contains(d) || d.contains(side)))) continue;
      if (getComputedStyle(d).position !== 'fixed') continue;
      const r = d.getBoundingClientRect();
      if (!r.width || r.bottom < innerHeight * 0.4) continue;
      const g = d.matches(GROK_SEL) ? d : d.querySelector(GROK_SEL);
      let m = d.matches(DM_SEL) ? d : d.querySelector(DM_SEL);
      // the open chat or Grok panel is bigger than any other floating thing (Grok's is nearly the height of the window); everything else big is part of X's layout
      if ((r.width > 450 || r.height > 450) && !((g || m) && r.width <= 720 && r.height <= Math.max(820, innerHeight + 8) && innerWidth - r.right <= 80)) continue;
      // X renames these buttons now and then: a small floating stack in the bottom-right corner is one of them whatever it is called
      // (not a compose button, and not a pop-up)
      if (!g && !m && r.width >= 36 && r.width <= 96 && r.height >= 36 && r.height <= 230 && innerWidth - r.right <= 56 && innerHeight - r.bottom <= 240
          && !d.querySelector('[href="/compose/post"], [data-testid*="FloatingActionButton"]') && !d.closest('[role="dialog"], [role="menu"], [aria-modal="true"]')) m = d;
      if (g && !m && r.width <= 450 && r.height <= 450) m = stackMate(d, g);
      if (g || m) {
        if (g) (g === d ? d : wrapperBelow(d, g, m)).dataset.xmcGrok = '1';
        if (m && m !== g) (m === d ? d : wrapperBelow(d, m, g)).dataset.xmcDm = '1';
        if ((!g || settings.hideGrokDrawer) && (!m || settings.hideDmDrawer)) continue; // all of it is being removed
      }
      floatEls.add(d);
    }
    for (const el of floatEls) if (!el.isConnected) floatEls.delete(el);
    if (!quick && Date.now() - lastScrollAt > 800) guard('corner probe', probeCorner); // (thirty hit tests: not while the columns are moving; the buttons do not)
    updateFloaters();
  }
  // An opened panel should not wait for the next slow pass to come up on top: look at once when #layers gains something, and a moment after a press on the buttons
  const layersWatch = { el: null, obs: null, timer: 0 };
  function scanSoon(ms, quick) {
    if (retired || layersWatch.timer) return;
    layersWatch.timer = setTimeout(() => { layersWatch.timer = 0; if (!retired && state.shown) guard('floaters', () => scanFloaters(quick)); }, ms);
  }
  function watchLayers() {
    const el = document.getElementById('layers');
    if (!el || layersWatch.el === el) return;
    if (layersWatch.obs) layersWatch.obs.disconnect();
    layersWatch.el = el;
    layersWatch.obs = new MutationObserver(() => scanSoon(150, true));
    layersWatch.obs.observe(el, { childList: true, subtree: true });
  }
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest && e.target.closest('[data-xmc-grok], [data-xmc-dm]')) { scanSoon(300, true); setTimeout(() => { if (!retired && state.shown) { lastScan = 0; guard('floaters', scanFloaters); } }, 900); }
  }, true);
  // Finding the buttons by what is on screen in the bottom-right corner, not by how X positions them (X can keep them inside a
  // full-screen container, where no element of its own is "fixed"). Each point is asked what is on top there; the outermost button-sized
  // wrapper around it is Grok (if it holds Grok) or else Chat.
  const CORNER_PTS = [];
  for (const dx of [30, 50, 65, 80, 100]) for (const dy of [30, 57, 90, 124, 160, 200]) CORNER_PTS.push([dx, dy]);
  const OURS = '#xmc-root, #xmc-toast, #xmc-pill, #xmc-fab, #xmc-sidefreeze, #xmc-navfreeze';
  const PAGE = '[data-testid="sidebarColumn"], [data-testid="primaryColumn"], header[role="banner"], [data-xmc-bar="nav"], nav, [role="dialog"], [role="menu"], [role="alertdialog"], [aria-modal="true"]';
  function cornerButton(x, y) {
    for (const e of document.elementsFromPoint(x, y)) {
      if (e === document.documentElement || e === document.body || e.id === 'react-root' || e.id === 'layers') continue;
      if (e.closest(OURS)) continue;
      if (e.closest(PAGE)) return null; // the page itself is under this point: nothing floats here
      let n = e;
      while (n.parentElement) {
        const r = n.parentElement.getBoundingClientRect();
        if (r.width > 100 || r.height > 100 || n.parentElement === document.body) break;
        n = n.parentElement;
      }
      const r = n.getBoundingClientRect();
      if (r.width < 24 || r.height < 24 || r.width > 120 || r.height > 120 || innerWidth - r.right > 140 || innerHeight - r.bottom > 320) return null; // a button, not a page wrapper
      if (n.querySelector(PAGE)) return null;
      for (let a = n.parentElement; a && a !== document.body; a = a.parentElement) { // an open chat panel's insides are not buttons
        const b = a.getBoundingClientRect();
        if (b.width > 200 && b.width <= 760 && b.height > 150 && b.height <= 900 && getComputedStyle(a).position === 'fixed') return null;
      }
      return n;
    }
    return null;
  }
  function probeCorner() {
    if (document.hidden || state.peek) return;
    for (const [dx, dy] of CORNER_PTS) {
      const n = cornerButton(innerWidth - dx, innerHeight - dy);
      if (!n || n.closest('[data-xmc-grok], [data-xmc-dm]') || n.querySelector('[data-xmc-grok], [data-xmc-dm]')) continue;
      if (n.matches(GROK_SEL) || n.querySelector(GROK_SEL)) n.dataset.xmcGrok = '1'; else n.dataset.xmcDm = '1';
      floatEls.add(n);
    }
  }
  function cornerReport() {
    const seen = new Set(), out = [];
    for (const [dx, dy] of CORNER_PTS) {
      for (const e of document.elementsFromPoint(innerWidth - dx, innerHeight - dy).slice(0, 4)) {
        if (seen.has(e) || e.closest(OURS) || out.length >= 16) continue;
        seen.add(e);
        const r = e.getBoundingClientRect();
        out.push({ at: dx + ',' + dy, tag: e.tagName.toLowerCase(), testid: e.dataset.testid || '', label: (e.getAttribute('aria-label') || '').slice(0, 30), id: e.id || '',
          pos: getComputedStyle(e).position, w: Math.round(r.width), h: Math.round(r.height), right: Math.round(innerWidth - r.right), bottom: Math.round(innerHeight - r.bottom),
          in: e.closest('#layers') ? 'layers' : 'root', marked: e.closest('[data-xmc-grok]') ? 'grok' : e.closest('[data-xmc-dm]') ? 'chat' : '' });
      }
    }
    return out;
  }
  // for the diagnostics: small fixed things in the bottom-right corner (what the Chat / Grok buttons are, and whether they were found)
  function floatingReport() {
    const out = [];
    for (const root of [document.getElementById('react-root'), document.getElementById('layers')]) {
      if (!root) continue;
      for (const d of root.querySelectorAll('*')) {
        if (out.length >= 12) return out;
        if (d.closest('#xmc-root')) continue;
        const cs = getComputedStyle(d);
        if (cs.position !== 'fixed') continue;
        const r = d.getBoundingClientRect();
        if (!r.width || r.width > 450 || r.height > 450 || innerWidth - r.right > 120 || innerHeight - r.bottom > 300) continue;
        out.push({ tag: d.tagName.toLowerCase(), testid: d.dataset.testid || '', label: (d.getAttribute('aria-label') || '').slice(0, 30), role: d.getAttribute('role') || '',
          in: d.closest('#layers') ? 'layers' : 'root', w: Math.round(r.width), h: Math.round(r.height), right: Math.round(innerWidth - r.right), bottom: Math.round(innerHeight - r.bottom),
          grok: d.hasAttribute('data-xmc-grok'), chat: d.hasAttribute('data-xmc-dm'), shown: cs.display !== 'none' });
      }
    }
    return out;
  }
  // Every few ticks: cut a hole in the columns where one of X's floating things (the chat panel when it is open) overlaps them,
  // and keep Grok beside Chat.
  function updateFloaters() {
    watchLayers();
    if (root.hidden) { liftDrawers([]); return; }
    const rb = root.getBoundingClientRect();
    if (!rb.width) return;
    const rects = [], open = [];
    for (const el of floatEls) {
      if (!el.isConnected || getComputedStyle(el).display === 'none') continue;
      const r = el.getBoundingClientRect();
      if (!r.width || r.right < rb.left || r.left > rb.right) continue;
      if (r.width > innerWidth * 0.6 && r.height > innerHeight * 0.6) continue; // never cut the whole screen out of the columns
      if (r.width > 120 || r.height > 120) open.push(el); // (a panel, not a button)
      if (rects.some((o) => r.left >= o.left && r.right <= o.right && r.top >= o.top && r.bottom <= o.bottom)) continue;
      rects.push(r);
    }
    state.floaters = rects.length;
    liftDrawers(open);
    const sig = rects.map((r) => [r.left, r.top, r.width, r.height].map(Math.round).join(',')).join(';') + '|' + Math.round(rb.width) + ',' + Math.round(rb.height);
    if (sig !== state.holeSig) {
      state.holeSig = sig;
      if (!rects.length) root.style.clipPath = '';
      else {
        const holes = rects.map((r) => {
          const x = Math.round(r.left - rb.left - 4), y = Math.round(r.top - rb.top - 4);
          return `M${x} ${y}h${Math.round(r.width) + 8}v${Math.round(r.height) + 8}h-${Math.round(r.width) + 8}Z`;
        }).join('');
        root.style.clipPath = `path(evenodd, 'M0 0H${Math.round(rb.width)}V${Math.round(rb.height)}H0Z${holes}')`;
      }
    }
    dockGrok();
  }
  // An open Grok or Chat panel goes on top of the columns, the open post and the pinned menu and sidebar (the hole above only shows what is
  // under the columns; where X keeps the panel decides whether it can be raised). Under #layers: the whole of #layers is raised (it needs a
  // position to have a z-index, and has none of its own on some pages); elsewhere: the panel itself.
  const liftedEls = new Set(); // (what has data-xmc-up: kept here so the page is not searched for it at every pass)
  function liftDrawers(open) {
    const layers = document.getElementById('layers');
    const inLayers = !!layers && open.some((el) => layers.contains(el));
    document.documentElement.classList.toggle('xmc-drawer-up', inLayers);
    if (layers) {
      if (inLayers && !layers.dataset.xmcUp && getComputedStyle(layers).position === 'static') { layers.dataset.xmcUp = '1'; layers.style.setProperty('position', 'relative', 'important'); }
      else if (!inLayers && layers.dataset.xmcUp) { layers.style.removeProperty('position'); delete layers.dataset.xmcUp; }
    }
    for (const el of Array.from(liftedEls)) if (inLayers || !open.includes(el)) { el.removeAttribute('data-xmc-up'); liftedEls.delete(el); }
    if (!inLayers) for (const el of open) { el.setAttribute('data-xmc-up', '1'); liftedEls.add(el); }
  }
  // Grok's button sits above Chat's; put it beside it (to the left) so the pair is one row in the corner. While the chat panel is
  // open Grok steps out of the way.
  const DOCK_PROPS = ['position', 'right', 'bottom', 'top', 'left', 'margin', 'visibility'];
  function undockGrok(grok) {
    if (!grok.dataset.xmcDocked) return;
    for (const p of DOCK_PROPS) grok.style.removeProperty(p);
    delete grok.dataset.xmcDocked;
  }
  // the visible button inside one of X's wrappers (the wrapper can be bigger than the button, with the button off to one side)
  const buttonRect = (el) => { const b = el.querySelector('button, [role="button"], a'); const r = b && b.getBoundingClientRect(); return r && r.width ? r : el.getBoundingClientRect(); };
  function dockGrok() {
    const chat = document.querySelector('[data-xmc-dm]'), grok = document.querySelector('[data-xmc-grok]');
    if (!grok || grok.matches('[data-slot="xds-dock-window"]')) return; // (the new X's dock already has them side by side)
    if (settings.hideGrokDrawer || settings.hideDmDrawer || settings.hideSidebar || rightAway() || !chat || chat === grok || chat.contains(grok) || grok.contains(chat)) { undockGrok(grok); return; }
    const c = chat.getBoundingClientRect();
    if (!c.width || !c.height) return;
    const set = (k, v) => grok.style.setProperty(k, v, 'important');
    grok.dataset.xmcDocked = '1';
    if (c.width > 120 || c.height > 120) { set('visibility', 'hidden'); return; } // the chat panel is open
    set('visibility', 'visible'); set('position', 'fixed'); set('margin', '0'); set('top', 'auto'); set('left', 'auto');
    // Grok's button goes to the left of Chat's, bottoms level, a small gap between: place its wrapper, then look at where the
    // buttons themselves ended up and move it by the difference
    const cb = buttonRect(chat);
    let right = Math.round(innerWidth - cb.right + cb.width + 12), bottom = Math.round(innerHeight - cb.bottom);
    set('right', right + 'px'); set('bottom', bottom + 'px');
    const gb = buttonRect(grok);
    right += Math.round(gb.right - (cb.left - 12));
    bottom += Math.round(gb.bottom - cb.bottom);
    set('right', right + 'px'); set('bottom', bottom + 'px');
  }

  // ---------- failing open ----------
  // When what this extension needs from X has stopped working, X's own page is shown (as "Turn Columns Off" does for this page), with the
  // reason in a line and a Report button: nobody is left with a broken screen. "Turn Columns On" tries again.
  function failOpen(why) {
    const route = routeKey();
    if (state.failed === route) return;
    state.failed = route; state.failedBy = 'error'; state.failWhy = String(why).slice(0, 240);
    trace('FAIL OPEN', state.failWhy);
    toast('Columns stopped working here, so X’s own page is showing. ' + state.failWhy, () => reportProblem(), 'Report', 12000);
  }
  const droppedSummary = () => Object.entries(XMCParse.stats.dropped).filter(([, n]) => n > 0).map(([k, n]) => k + ' ' + n).join(', ') || 'no reason counted';
  // Looks, from X's own (hidden) page, for the things this extension presses or reads, so a change shows before anyone presses anything.
  function probeX() {
    if (state.peek || state.posting || onPostPage()) return;
    const art = articles()[0], nav = pin.nav.el();
    const has = (kind) => !!(art && art.querySelector(XMCLogic.controlSel(kind)));
    state.probe = {
      at: Date.now(), lang: document.documentElement.lang || '', xPosts: articles().length, homeLink: !!(nav && nav.querySelector('a[href="/home"]')), tabs: realTabs().length,
      timeLink: !!(art && art.querySelector('a[href*="/status/"] time, a[data-xmc-time]')), like: has('like'), repost: has('repost'), bookmark: has('bookmark'), reply: has('reply'), text: has('tweetText'),
    };
  }
  // what the settings page shows: counted features, the things placed by measurement, the last probe and the parser's numbers
  function featureReport() {
    const nv = pin.nav.el(), sd = pin.side.el();
    return {
      version: ext && ext.runtime.getManifest ? ext.runtime.getManifest().version : 'dev', features: feat.snapshot(), probe: state.probe || null,
      placed: { menu: pin.nav.fallback ? 'failing' : nv && nv.dataset.xmcStyle !== undefined ? 'working' : 'unseen', sidebar: settings.hideSidebar ? 'unseen' : pin.side.fallback ? 'failing' : sd && sd.dataset.xmcStyle !== undefined ? 'working' : 'unseen', menuGone: state.menuGone ? state.menuGone.why : '' },
      parse: { responses: XMCParse.stats.responses, entries: XMCParse.stats.entries, tweetItems: XMCParse.stats.tweetItems, tweets: XMCParse.stats.tweets, dropped: XMCParse.stats.dropped, entryTypes: XMCParse.stats.itemTypes, ops: XMCParse.stats.ops, ignoredOps: XMCParse.stats.ignoredOps },
      failedOpen: state.failed ? { route: state.failed, why: state.failWhy || '' } : null,
    };
  }
  const FEAT_KEY = 'xmcFeatures';
  let featSent = '', featSentAt = 0;
  function publishFeatures() { // for the settings page (it cannot see this page): when it changed, at most every five seconds
    const rep = featureReport(), s = JSON.stringify(rep);
    if (s === featSent || Date.now() - featSentAt < 5000) return;
    featSent = s; featSentAt = Date.now();
    const out = Object.assign({ at: Date.now() }, rep);
    if (storage) storage.set({ [FEAT_KEY]: out }).catch(() => {});
    else { try { localStorage.setItem('xmc.features', JSON.stringify(out)); } catch { /* storage blocked */ } }
  }

  // ---------- health ----------
  // Notice when something the extension relies on has stopped working (X changed its page), and say so.
  function healthSnapshot() {
    const now = Date.now();
    state.actionFails = state.actionFails.filter((x) => now - x < 120000);
    state.commentFails = state.commentFails.filter((x) => now - x < 300000);
    return {
      active: state.shown, isHome: where() === 'home', sinceRoute: (now - state.routeSince) / 1000, opsSeen: Object.keys(state.seenOps).length, tabCount: realTabs().length,
      waitingSeconds: state.waitingPage && state.waitSince ? (now - state.waitSince) / 1000 : 0,
      actionFails: state.actionFails.length, commentFails: state.commentFails.length, navFallback: pin.nav.fallback, sideFallback: pin.side.fallback,
    };
  }
  function updateHealth() {
    state.health = XMCLogic.healthIssues(healthSnapshot());
    const bad = state.health.length > 0;
    if (healthBtn.hidden === bad) healthBtn.hidden = !bad;
    if (bad) healthBtn.title = state.health.map((i) => i.text).join('\n') + '\nClick to report it (the details are copied for you to paste).';
  }

  // ---------- main loop ----------
  function position() {
    applyPanels();
    positionNav();
    positionSide();
    positionTab();
    const cs = getComputedStyle(document.body);
    // use the sidebar's own label font ("Home"); the sans fallbacks keep it from ever dropping to serif
    const nav = pin.nav.el();
    const label = nav && ([...nav.querySelectorAll('span')].find((s) => s.textContent.trim() === 'Home') || nav.querySelector('span'));
    const stack = settings.systemFont ? 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial'
      : `${getComputedStyle(label || document.body).fontFamily}, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial`;
    root.style.fontFamily = stack + ', ' + CJK_SANS + ', sans-serif'; // (the gothic faces for Japanese, in case a post has no language: see langOf)
    root.style.setProperty('--xmc-stack', stack);
    const clear = (c) => !c || c === 'transparent' || /^rgba\([^)]*,\s*0(\.0+)?\)$/.test(c) || /\/\s*0(\.0+)?\)$/.test(c); // (not plain black, rgb(0, 0, 0): that ends in ", 0)" too)
    let bg = [document.body, document.documentElement].map((el) => getComputedStyle(el).backgroundColor).find((c) => !clear(c));
    if (!bg) { // nothing opaque found: pick black or white from the text colour
      const m = /(\d+)[, ]+(\d+)[, ]+(\d+)/.exec(cs.color || '');
      bg = m && (0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3]) > 140 ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)';
    }
    const tv = XMCSettings.themeVars(settings.theme); // a colour theme of ours: its colours, not X's
    root.classList.toggle('xmc-seethru', !tv && clear(cs.backgroundColor)); // a wallpaper or theme shows through: cards need a stronger tint to be seen
    for (const el of [root, toastEl, document.documentElement]) {
      if (tv) { for (const k in tv) el.style.setProperty(k, tv[k]); continue; }
      for (const k of ['--xmc-muted', '--xmc-border', '--xmc-accent', '--xmc-on-accent', '--xmc-like', '--xmc-repost']) el.style.removeProperty(k); // (a theme just left)
      el.style.setProperty('--xmc-bg', cs.backgroundColor); // exactly what X's page has: may be see-through (a themed or wallpaper background shows through the columns)
      el.style.setProperty('--xmc-solid', bg);              // for things that must stay readable over anything: menus, toast, the loading pill
      el.style.setProperty('--xmc-fg', cs.color);
    }
  }

  // A menu or sidebar that X has just built has no pin: pin it (the menu with its extra entries, names and Columns button too). Run from
  // the tick, and from the animation the stylesheet starts on such an element (`animationstart`: before the next frame is drawn, so it
  // is never seen unpinned, or hidden while it waits for the next tick).
  // `rebuilt` in the trace means X put a different element in the old one's place and this pinned it (not our own pinning again after the
  // columns were turned back on): the elements last seen are kept, whether the columns are up or not.
  const lastBars = { nav: null, side: null };
  function pinNew(by) {
    const sd = pin.side.el(), nv = pin.nav.el();
    const newSide = !!(sd && lastBars.side && sd !== lastBars.side), newNav = !!(nv && lastBars.nav && nv !== lastBars.nav);
    if (sd) lastBars.side = sd;
    if (nv) lastBars.nav = nv;
    if (!state.shown) return;
    if (sd && !settings.hideSidebar && sd.dataset.xmcStyle === undefined && !pin.side.fallback) { // (a right panel let go on purpose stays let go)
      guard('pin side', positionSide);
      if (newSide && sd.dataset.xmcStyle !== undefined) trace('rebuilt', 'sidebar, pinned by ' + by);
    }
    if (nv && nv.dataset.xmcStyle === undefined && !pin.nav.fallback) {
      guard('pin nav', positionNav);
      guard('watch nav', watchNav);
      guard('menu names', markNavLabels);
      if (!pin.nav.el().contains(pill)) guard('pill', placePill);
      if (newNav && nv.dataset.xmcStyle !== undefined) trace('rebuilt', 'menu, pinned by ' + by); // (how often X draws its menu again, and which of the three got there first: the observer on its parent, the animation, or the tick)
    }
  }
  document.addEventListener('animationstart', (e) => {
    if (e.animationName !== 'xmc-newbar' || !ready || retired || document.documentElement.dataset.xmcInstance !== instance) return;
    pinNew('animation');
  }, true);
  // X putting a new menu or sidebar in the place of the old one (the same parent) is heard at once, before any frame: the animation above
  // is the net for the rest (it comes a frame later), and the tick under that
  const barWatch = { parents: [], obs: null };
  function watchBars() {
    const parents = [pin.nav.el(), pin.side.el()].map((el) => el && el.parentElement).filter((el, i, all) => el && all.indexOf(el) === i);
    if (parents.length === barWatch.parents.length && parents.every((el, i) => el === barWatch.parents[i])) return;
    if (barWatch.obs) barWatch.obs.disconnect();
    barWatch.parents = parents;
    barWatch.obs = new MutationObserver(() => { if (!retired && document.documentElement.dataset.xmcInstance === instance) guard('pin new', () => pinNew('observer')); });
    for (const el of parents) barWatch.obs.observe(el, { childList: true });
  }

  const CORE_STEPS = new Set(['tick', 'render', 'pump', 'position', 'tabs', 'tab rules', 'bar']);
  const coreErrors = [];
  const lastErrors = {}; // step -> { msg, at }: the latest error each step stopped with
  const guard = (name, fn) => {
    try { fn(); } catch (err) {
      if (lostExt(err)) { orphaned(); return; } // (the extension was reloaded under this tab: nothing is wrong with the page)
      lastErrors[name] = { msg: String((err && err.message) || err).slice(0, 120), at: Date.now() };
      console.error('[xmc]', name, err); traceOnce('error ' + name, err && err.message, 30000);
      if (CORE_STEPS.has(name) && state.shown) { // thirty in ten seconds, in the steps that draw and place the columns: it is not going to stop
        const now = Date.now(); coreErrors.push(now);
        while (coreErrors.length && now - coreErrors[0] > 10000) coreErrors.shift();
        if (coreErrors.length >= 30) { coreErrors.length = 0; failOpen('The script keeps stopping with an error (' + name + ': ' + String((err && err.message) || err).slice(0, 90) + ').'); }
      }
    }
  };
  // Why the columns are not up here, for the toolbar panel, the diagnostics and the trace ('' when they are)
  let lastWhy = '';
  function whyOff() {
    const te = lastErrors.tick && Date.now() - lastErrors.tick.at < 3000 ? lastErrors.tick.msg : '';
    return XMCLogic.offReason({ columns: !!state.shown && !retired, retired, failed: !!state.failed && state.failed === routeKey(), failedBy: state.failedBy, failWhy: state.failWhy,
      tickError: te, eligible: eligible(), canTry: canTry(), mainCol: !!mainCol(), pillHost: !!pillHost() });
  }
  let veilPath = null;
  let tickN = 0;
  let wasActive = false;
  const tickTimes = []; // how long our own work took recently (to tell our slowness from X's)
  function tick() {
    if (!ready) return;
    if (document.documentElement.dataset.xmcInstance !== instance) { retire(); return; }
    guard('new x', nameNewX);
    guard('pin new', () => pinNew('tick')); // a sidebar X has just rebuilt must be pinned at once, not at the next slow pass
    if (tickN % 10 === 0) guard('off reason', () => { const w = whyOff(); if (w !== lastWhy) { lastWhy = w; if (w) trace('off', w.slice(0, 200)); } });
    guard('watch bars', watchBars);
    guard('watch nav', watchNav);
    if (sideFreeze) for (const { clone } of sideFreeze.parts) if (!clone.isConnected) { document.body.append(clone); trace('freeze', 'X rebuilt the box the copy was in: copy kept at the page\u2019s end'); } // (never nothing where the menu was)
    if (sideFreeze && (Date.now() > sideFreeze.hardStop || (!state.peek && !state.posting && !onPostPage() && !isModalRoute() && Date.now() - (state.lastPeekEnd || 0) > 700))) thawSidebar();
    if (tickN % 20 === 0) { guard('site', () => XMCSite.refresh()); guard('sidebar items', scanNavItems); }
    if (tickN % 4 === 0) { guard('logo toggle', syncLogoToggle); guard('menu names', markNavLabels); }
    if (tickN % 15 === 7) guard('translations', harvestTranslations);
    guard('side panels', applyPanels);
    if (postView && postView.syncNav) guard('panel arrows', postView.syncNav);
    if (tickN % 5 === 2) guard('reels', reelsTick);
    if (tickN % 5 === 4) guard('menu watch', menuWatch);
    if (tickN % 5 === 3) wireSidebars();
    if (tickN % 50 === 25) guard('probe', probeX);
    if (tickN % 20 === 10) guard('publish', publishFeatures);
    if (tickN % 10 === 6) guard('keys room', keepHiddenPageRoom);
    if (tickN % 5 === 3) { guard('reply context', contextTick); guard('hint', updateHint); guard('history', tidyHistory); guard('panel entry', ensurePanelEntry); guard('viewer entry', ensureViewerEntry); }
    if (tickN % 5 === 1) { guard('list title', listTitle); guard('profile header', updateProfile); guard('sensitive notices', revealNative); }
    if (state.fail && tickN % 10 === 7) guard('x retry', pressXRetry);
    if (tickN % 5 === 3) guard('x theme', xThemeWatch);
    guard('recycle', () => { if ((tickN % 10 === 5 && Date.now() - lastScrollAt > 500) || (tickN % 3 === 2 && view.cards.length - recycled > RECYCLE_LIVE)) recycleCards(false); }); // (and while scrolling on and on, once a lot is on the page: far-off posts give their nodes back without waiting for a pause. Inside the guard: whatever this reads may throw, and the tick must go on to fail open)
    if (tickN % 15 === 0) guard('floaters', scanFloaters); else if (tickN % 3 === 0 && state.shown) guard('floaters', updateFloaters);
    const quiet = state.posting && isModalRoute(); // our own reply automation: X's reply box is open, out of sight
    const modal = isModalRoute() && state.shown && !state.posting;
    const peeking = (!!state.peek && onPostPage()) || quiet; // X's hidden page is busy for us; our columns stay
    const okNow = (eligible() || modal || peeking) && !!mainCol();
    if (okNow) state.lastOk = Date.now();
    // X briefly has no main column while it swaps pages (e.g. while we fetch comments); hold on for a moment instead of
    // dropping the overlay, which is what made the page flash
    const ok = okNow || (state.shown && (eligible() || peeking) && Date.now() - (state.lastOk || 0) < 1500);
    const route = routeKey();
    const active = ok && state.failed !== route;
    state.shown = active;
    if (!active) { guard('nav restore', () => navRestore('columns not showing')); wasActive = false; }
    guard('library', () => { // (open from the address, /home#library, as a press in a new tab gives; closed when you go elsewhere)
      if (libUi.el && (!active || !settings.folderButton || libUi.route !== route)) closeLibrary();
      if (active && settings.folderButton && location.hash === '#library' && !libUi.el && libUi.hashFor !== route) { libUi.hashFor = route; openLibrary(); }
    });
    document.documentElement.classList.toggle('xmc-on', active);
    if (document.documentElement.classList.contains('xmc-veil')) { // decided: X's page is either hidden by the columns or meant to be seen
      document.documentElement.classList.remove('xmc-veil');
      if (active) { // (the columns are up: X's menu and sidebar come through with a short fade, not a pop)
        document.documentElement.classList.add('xmc-boot');
        trace('veil-lifted', Math.round(performance.now()) + ' ms after the page began');
        setTimeout(() => document.documentElement.classList.remove('xmc-boot'), 300);
      }
    }
    document.documentElement.classList.toggle('xmc-peeking', !!state.peek || !!state.posting);
    if (active && tickN % 12 === 0 && Date.now() - lastScrollAt > 1500 && !document.documentElement.classList.contains('xmc-viewer')) { // something of X's showing through the columns
      const shows = (el) => { if (!el) return false; const cs = getComputedStyle(el), r = el.getBoundingClientRect(); return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05 && r.width > 40 && r.height > 40 && r.right > 0 && r.left < innerWidth; };
      const pc = mainCol(), nv = pin.nav.el(), sd = pin.side.el();
      if (pc && !state.posting && shows(pc)) traceOnce('LEAK', 'X\u2019s own timeline is visible under the columns');
      if (nv && nv.dataset.xmcStyle === undefined && !pin.nav.fallback && !sideFreeze && shows(nv)) traceOnce('LEAK', 'X\u2019s menu is showing unpinned');
      if (sd && sd.dataset.xmcStyle === undefined && !pin.side.fallback && !sideFreeze && !settings.hideSidebar && shows(sd)) traceOnce('LEAK', 'X\u2019s sidebar is showing unpinned');
    }
    if (!state.peek && !state.posting && !onPostPage() && !isModalRoute()) { const want = active ? location.pathname : ''; if (want !== veilPath) { veilPath = want; try { if (want) window.localStorage.setItem('xmcVeil', want); else window.localStorage.removeItem('xmcVeil'); } catch { /* ignore */ } } }
    root.hidden = !active;
    root.classList.toggle('xmc-under', modal);
    const pillShown = eligible() || canTry() || active; // (while X's hidden page is away on a post for us, the address is the post's and nothing is "eligible", but the columns are up, so the pill stays)
    if (pillShown && (tickN % 10 === 0 || !pill.isConnected)) placePill();
    updatePill(pillShown, active);
    document.documentElement.classList.toggle('xmc-onpost', onPostPage());
    document.documentElement.classList.toggle('xmc-pinside', !pin.side.fallback && !settings.hideSidebar);
    document.documentElement.classList.toggle('xmc-pinnav', !pin.nav.fallback);
    if (document.documentElement.classList.contains('xmc-acting')) { // never leave X's menus invisible for good
      if (!state.actingSince) state.actingSince = Date.now();
      else if (Date.now() - state.actingSince > 20000 && !state.posting && !state.peek) { document.documentElement.classList.remove('xmc-acting'); state.actingSince = 0; }
    } else state.actingSince = 0;
    if (!active) {
      if (tickN % 4 === 0) guard('native tools', decorateNative);
      tickN++; if (!modal) { state.route = ''; state.homeInit = false; } return;
    }
    if (!wasActive) { wasActive = true; setTimeout(focusScroller, 50); setTimeout(() => { if (view.memoTop) scroller.scrollTop = view.memoTop; }, 60); } // back to the exact spot
    if (scroller.scrollTop > 0) view.memoTop = scroller.scrollTop; // belt and braces: scroll events don't fire in every situation
    if (modal || peeking) { if (tickN++ % 5 === 0) guard('position', position); return; }
    // new page: reset per-page bookkeeping BEFORE the rules below can start waiting for a feed
    if (route !== state.route) {
      state.route = route; state.routeSince = Date.now(); state.waitingPage = false; state.waitSince = 0; state.loaderAt = 0;
      state.awaiting = null; state.refreshing = null; lastSig = ''; state.sub = {}; state.showSeen = false; applyBar(); // X resets its dropdowns on a new page
    }
    if (tickN % 5 === 2) guard('hidden videos', stopHiddenVideos);
    if (tickN++ % 5 === 0) {
      guard('position', position);
      guard('tabs', syncTabs);
      guard('tab rules', tabRules);
      guard('bar', applyBar);
      guard('health', updateHealth);
    }
    const f = activeFeed();
    if (document.hidden) state.routeSince = Date.now(); // don't count time spent in a background tab
    // nothing yet after 3 s: the first page may have come inside the page in a way the page hook missed (real X, 2026-12-13): it reads the page's text once
    if (!(f && (f.items.length || f.folder)) && !state.awaiting && Date.now() - state.routeSince > 3000 && state.rereadFor !== routeKey()) { state.rereadFor = routeKey(); window.postMessage({ source: 'xmc-reread' }, location.origin); }
    if (!(f && (f.items.length || f.folder)) && !state.awaiting && Date.now() - state.routeSince > 6000 && state.wokeFor !== routeKey() && articles().length) {
      state.wokeFor = routeKey();
      xNote('wake', 'nothing after 6s while X shows ' + articles().length + ' posts: pressing its tab (as Refresh does), then its end');
      const tab = realTabs().find((x) => x.getAttribute('aria-selected') === 'true'), key = routeKey(); // (X's own selected tab: the one whose list is missing)
      if (tab) fire(tab); // (X fetches the newest again: the first page, not the next)
      setTimeout(() => { const g = activeFeed(); if (routeKey() !== key || (g && g.items.length)) return; window.scrollTo(0, document.documentElement.scrollHeight); setTimeout(() => { window.scrollBy(0, -innerHeight * 0.7); setTimeout(() => window.scrollTo(0, document.documentElement.scrollHeight), 180); }, 400); }, 1500);
    }
    if (!(f && (f.items.length || f.folder)) && !state.awaiting && !(settings.disableHome && where() === 'home') && Date.now() - state.routeSince > 10000) {
      // No timeline data arrived (X changed its format, or the feed really is empty): show the normal feed.
      xNote('fail-open', 'no timeline data after 10s; showing the normal feed. Seen: ' + JSON.stringify(state.seenOps) + ' feeds: ' + [...state.feeds.keys()].join(','));
      const sx = XMCParse.stats;
      const ign = Object.keys(sx.ignoredOps);
      failOpen(sx.tweetItems && !sx.tweets ? 'X sent ' + sx.tweetItems + ' posts and none could be read (' + droppedSummary() + ').' : ign.length ? 'X sent posts under names this version does not read as timelines: ' + ign.slice(0, 4).join(', ') + '.' : 'No timeline data arrived. \u201cTurn Columns On\u201d tries again.');
      return;
    }
    if (state.homeHold && state.sel === 1 && !state.awaiting) state.homeHold = false; // Following is up: draw it now, not at the next slow pass
    guard('render', renderFeed);
    guard('pump', pump);
    if (tickN % 5 === 1) { state.xNewPill = where() === 'home' && !!findNewPostsPill(); guard('park', () => parkAtTop(f)); }
  }

  window.__xmc = { state, settings, view, get postView() { return postView; }, diagnostics, recycle: recycleCards, downloads: () => savedDownloads }; // for debugging from the console

  loadAll().then(() => {
    if (settings.enabled === false) { // switched off while no X tab was open (the note was out of date): the page is let go before anything has been drawn
      switchedOff = true; offNote(true);
      if (ext && ext.runtime && ext.runtime.onMessage) ext.runtime.onMessage.addListener((msg, sender, reply) => { if (msg && msg.type === 'xmc-ping' && sender.id === ext.runtime.id) { reply({ ok: true, off: true }); return true; } return false; });
      document.documentElement.classList.remove('xmc-veil');
      try { localStorage.removeItem('xmcVeil'); } catch { /* storage blocked */ }
      retire();
      return;
    }
    ready = true;
    if (ext && ext.runtime && ext.runtime.onMessage) ext.runtime.onMessage.addListener((msg, sender, reply) => { // the toolbar panel asks whether this tab is running
      if (!msg || msg.type !== 'xmc-ping' || sender.id !== ext.runtime.id) return false;
      let why = ''; try { why = whyOff(); } catch (err) { why = 'could not tell (' + ((err && err.message) || err) + ')'; }
      reply({ ok: true, version: ext.runtime.getManifest().version, columns: !!state.shown && !retired, failed: state.failed ? (state.failWhy || 'an error') : '', why });
      return true;
    });
    settingsChanged();
    tickTimer = setInterval(() => { const t0 = performance.now(); guard('tick', tick); tickTimes.push(performance.now() - t0); if (tickTimes.length > 50) tickTimes.shift(); }, TICK_MS);
  });
})();
