// Decision logic with no DOM in it, so it can be unit-tested: which posts a view shows, how many
// columns fit, how a download is named.
var XMCLogic = (function () {
  'use strict';

  const kindOf = (t) => (t.repostedBy ? 'repost' : t.quoted ? 'quote' : t.replyTo ? 'reply' : 'post');
  const isSensitive = (t) => !!(t.sensitive || (t.quoted && t.quoted.sensitive)); // (the post, or the one it quotes: as the Hide setting counts it)

  // Followers, Following, the verified ones and the ones you know, of a profile; a List's members and followers
  const isPeoplePage = (pathname) => /^\/(?!i\/)[^/]+\/(followers|following|verified_followers|followers_you_follow)\/?$/.test(pathname || '') || /^\/i\/lists\/\d+\/(members|followers)\/?$/.test(pathname || '');
  // A List's own page (its posts), not the pages about lists (suggested ones, creating one): those are cards of lists, not a timeline
  const isListPage = (pathname) => /^\/i\/lists\/\d+\/?$/.test(pathname || '');
  // A story or topic page (what a press on a headline in Explore opens): X's own page, as Explore is, with the Columns pill to try them
  const isStoryPage = (pathname) => /^\/i\/(trending|news|events|topics)\/[\w-]+\/?$/.test(pathname || '');
  const isBookmarksPage = (pathname) => /^\/i\/(bookmarks|history)\/?$/.test(pathname || ''); // (the new X moved Bookmarks to History, 2026-12)
  function routeKind(pathname) {
    const p = (pathname || '').replace(/\/+$/, '') || '/';
    if (p === '/home') return 'home';
    if (p === '/search') return 'search';
    if (p === '/explore' || p.startsWith('/explore/') || isStoryPage(p)) return 'explore';
    if (isBookmarksPage(p) || p === '/i/history/likes') return 'bookmarks'; // (the new X's History page: Bookmarks, and your Likes as its second tab)
    if (isPeoplePage(p)) return 'people';
    if (p.startsWith('/i/lists/')) return 'list';
    return 'profile';
  }

  // show | tab | hide for a kind of post in a given place
  function modeFor(kind, where, s) {
    if (kind === 'post') return 'show';
    if (kind === 'repost') return where === 'home' ? s.repostsHome : where === 'profile' ? s.repostsProfile : where === 'list' ? s.repostsLists : 'show';
    if (kind === 'quote') return where === 'home' ? s.quotesHome : 'show';
    if (kind === 'reply') return where === 'home' ? s.repliesHome : 'show';
    return 'show';
  }

  // which view buttons exist here
  function viewsFor(where, s) {
    const out = ['all', 'posts'];
    if (modeFor('repost', where, s) !== 'hide') out.push('reposts');
    if (modeFor('quote', where, s) !== 'hide') out.push('quotes');
    if (modeFor('reply', where, s) === 'tab') out.push('replies'); // shelved otherwise: a timeline holds a handful of replies and finding them is slow
    out.push('media');
    if (s.nsfwView && s.nsfw !== 'hide') out.push('nsfw'); // (a choice for the sensitive ones only: the setting adds it, and a person who hides them has no use for it)
    return out;
  }

  // A profile's Media tab (/name/media), where the views are by kind of media instead of kind of post.
  const isMediaTab = (pathname) => /^\/(?!i\/)[^/]+\/media\/?$/.test(pathname || '');
  const isVideo = (m) => m.type === 'video' || m.type === 'gif'; // a GIF is a short silent video

  // Which view buttons are worth showing: one for a kind of post only appears once the feed actually has some
  // (a Replies button on a timeline that never contains replies just shows an empty page). On the Media tab:
  // All / Photos / Videos, as in X's app.
  function availableViews(where, s, items, current, opts) {
    const have = new Set();
    for (const t of items) {
      have.add(kindOf(t));
      if (t.media && t.media.length) have.add('media');
      for (const m of t.media || []) have.add(isVideo(m) ? 'video' : 'photo');
    }
    if (opts && opts.mediaTab) {
      const kinds = { photos: 'photo', videos: 'video' };
      return ['all', 'photos', 'videos'].filter((v) => v === 'all' || v === current || have.has(kinds[v]));
    }
    const kindOfView = { posts: 'post', reposts: 'repost', quotes: 'quote', replies: 'reply', media: 'media' };
    return viewsFor(where, s).filter((v) => v === 'all' || v === 'nsfw' || v === current || have.has(kindOfView[v])); // (NSFW only is there whenever the setting adds it: a person who turned it on should not have to wait for X to send a flagged post)
  }

  const textOf = (t) => t.segs.map((x) => x.v || x.label || x.handle || x.tag || '').join(' ');

  // ---- search and narrowing on Likes (X has no search there) and Bookmarks ----
  // find = { q: 'some words', accounts: ['handle'], kinds: ['pictures' | 'video' | 'links'] }. Every word of q must be in the post (its words, the names and
  // handles, the quoted post, a picture's description, a link card's title); an account chosen is any of them, a kind chosen is any of them, and the three
  // groups are all asked of a post.
  const isLikesPage = (pathname) => /^\/(?!i\/)[^/]+\/likes\/?$/.test(pathname || '') || /^\/i\/history\/likes\/?$/.test(pathname || '');
  const findWords = (q) => String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const findOn = (f) => !!f && (findWords(f.q).length > 0 || !!(f.accounts && f.accounts.length) || !!(f.kinds && f.kinds.length));
  const FIND_KINDS = {
    pictures: (t) => t.media.some((m) => !isVideo(m)),
    video: (t) => t.media.some(isVideo),
    links: (t) => !!(t.card && !t.card.poll) || t.segs.some((x) => x.t === 'url'),
    noback: () => true, // (people: asked in findMatch, which knows which page)
  };
  function findHay(t) {
    const part = (x) => textOf(x) + ' ' + x.author.name + ' ' + x.author.handle + ' ' + (x.media || []).map((m) => m.alt || '').join(' ') + ' ' + (x.card && x.card.title ? x.card.title + ' ' + (x.card.desc || '') : '');
    return (part(t) + (t.quoted && !t.quoted.unavailable ? ' ' + part(t.quoted) : '')).toLowerCase();
  }
  // skip: 'accounts' or 'kinds' leaves that group out (the chips for accounts are counted among what the other two let through)
  function findMatch(t, f, skip) {
    if (!findOn(f)) return true;
    const words = findWords(f.q);
    if (words.length) { const hay = findHay(t); if (!words.every((w) => hay.includes(w))) return false; }
    if (skip !== 'accounts' && f.accounts && f.accounts.length && !f.accounts.includes(t.author.handle.toLowerCase())) return false;
    if (skip !== 'kinds' && f.kinds && f.kinds.length && !f.kinds.some((k) => FIND_KINDS[k] && FIND_KINDS[k](t))) return false;
    if ((f.people === 'followers' || f.people === 'following') && f.kinds && f.kinds.includes('noback') && !(f.people === 'following' ? t.followedBy === false : t.author.following === false)) return false; // (people: the ones who do not follow you back, or that you do not)
    return true;
  }
  // The accounts among the posts, most posts first: [{ handle, name, avatar, n }]; ok(t) says which posts count at all (the ones the rest of the settings let through)
  function findAccounts(items, f, limit, ok) {
    const by = new Map();
    for (const t of items) {
      if ((ok && !ok(t)) || !findMatch(t, f, 'accounts')) continue;
      const h = t.author.handle.toLowerCase(), e = by.get(h) || { handle: t.author.handle, name: t.author.name, avatar: t.author.avatar, n: 0 };
      e.n++; by.set(h, e);
    }
    return [...by.values()].sort((a, b) => b.n - a.n || a.handle.localeCompare(b.handle)).slice(0, limit || 8);
  }

  // c = { s: settings, view, where, words:[], accounts:Set, quoteIds:Set }
  function passes(t, c) {
    const s = c.s;
    if (t.person) return !c.accounts.has(t.author.handle.toLowerCase()) && (!c.find || findMatch(t, c.find)); // (a person: only a muted account and the search can hide one)
    const handle = t.author.handle.toLowerCase();
    if (c.accounts.has(handle)) return false;
    if (t.repostedBy && c.accounts.has(t.repostedBy.handle.toLowerCase())) return false;
    const q = t.quoted && !t.quoted.unavailable ? t.quoted : null;
    if (q) {
      if (c.accounts.has(q.author.handle.toLowerCase())) return false;
      if (c.quoteIds.has(q.id)) return false;
      if (s.hideMutedQuotes && (q.author.muting || q.author.blocking)) return false;
    }
    if (s.nsfw === 'hide' && (t.sensitive || (q && q.sensitive))) return false;
    if (s.onlyFollowed && !t.repostedBy && t.author.following === false) return false;
    if (s.hideBlueReplies && t.replyTo && t.author.blue && !t.author.verified) return false;
    if (c.words.length) {
      const hay = (textOf(t) + ' ' + t.author.name + ' ' + t.author.handle).toLowerCase();
      if (c.words.some((w) => hay.includes(w))) return false;
    }
    if (c.find && !findMatch(t, c.find)) return false;

    const kind = kindOf(t);
    const mode = modeFor(kind, c.where, s);
    if (mode === 'hide') return false;
    switch (c.view) {
      case 'posts': return kind === 'post';
      case 'reposts': return kind === 'repost';
      case 'quotes': return kind === 'quote';
      case 'replies': return kind === 'reply';
      case 'media': return t.media.length > 0;
      case 'nsfw': return isSensitive(t);
      case 'photos': return t.media.some((m) => !isVideo(m));
      case 'videos': return t.media.some(isVideo);
      default: return mode !== 'tab'; // "all" leaves out anything that lives on its own tab
    }
  }

  // ---- layout ----
  // Columns and post size can be remembered per page (Home, Search, Lists...). `s.pageLayouts` holds what was picked on each.
  const DENSITIES = ['normal', 'compact', 'text'];
  function pageLayout(s, where) {
    const own = s.perPageLayout && s.pageLayouts ? s.pageLayouts[where] : null;
    return { cols: own && own.cols !== undefined ? own.cols : s.cols, density: own && own.density ? own.density : s.density };
  }
  // smaller posts fit in narrower columns, so "automatic" gives them more of them
  const DENSITY_WIDTH = { normal: 1, compact: 0.8, text: 0.7 };
  const minColFor = (s, density) => Math.max(240, Math.round(s.minColWidth * (DENSITY_WIDTH[density] || 1)));

  function autoCols(width, s, gap) {
    const g = gap === undefined ? 12 : gap;
    return Math.max(1, Math.min(s.maxAutoCols, Math.floor((width + g) / (s.minColWidth + g))));
  }

  // ---- download names ----
  const BAD = /[\\/:*?"<>|\u0000-\u001f]/g;
  const cleanSegment = (s) => String(s).replace(BAD, '_').replace(/\s+/g, ' ').replace(/^\.+/, '').replace(/[. ]+$/, '').slice(0, 80);
  const pad = (n) => String(n).padStart(2, '0');

  // info = { account, name, tweetId, serial, hash, createdAt, ext }
  function formatFilename(pattern, info) {
    const d = new Date(info.createdAt || 0);
    const date = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
    const time = `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
    // values come from other people's profiles: a "/" in a display name must not make a folder
    const safe = (v) => String(v === undefined ? '' : v).replace(BAD, '_');
    const tokens = {
      account: safe(info.account), name: safe(info.name), tweetId: safe(info.tweetId), serial: safe(info.serial), hash: safe(info.hash),
      date, time, datetime: date + '-' + time,
    };
    const filled = String(pattern || '{account}-{tweetId}-{serial}').replace(/\{(\w+)\}/g, (m, k) => (k in tokens ? tokens[k] : m));
    const parts = filled.split('/').map(cleanSegment).filter((p) => p && p !== '..');
    if (!parts.length) parts.push(`${info.account}-${info.tweetId}-${info.serial}`);
    const tag = String(info.suffix || '').replace(/[^\w.\-]/g, '').slice(0, 30); // e.g. "twitter"
    parts[parts.length - 1] += (tag ? '-' + tag : '') + '.' + (info.ext || 'bin');
    return parts.join('/');
  }

  const isAbsolutePath = (p) => /^(?:[a-zA-Z]:[\\/]|\/|\\\\|~)/.test(String(p || '').trim());

  // The path to save a media file at, inside the Downloads folder: the optional folder, the optional
  // per-account folder, then the file name (pattern + source tag + extension).
  function buildDownloadPath(s, info) {
    const folders = [];
    const raw = String(s.dlFolder || '').replace(/\\/g, '/').trim();
    const parts = raw.split('/').filter(Boolean);
    const list = isAbsolutePath(raw) ? parts.slice(-1) : parts; // a full path: the browser can't use it, keep just the last folder's name
    for (const seg of list) { const c = cleanSegment(seg); if (c && c !== '..') folders.push(c); }
    if (s.dlByAccount && info.account) { const c = cleanSegment(info.account); if (c) folders.push(c); }
    return folders.concat(formatFilename(s.dlPattern, Object.assign({}, info, { suffix: s.dlSuffix }))).join('/');
  }

  // ---- comments ----
  // X sends a post's replies as threads: a direct reply (depth 0) followed by what continues it (depth 1).
  function groupThreads(replies) {
    const threads = [];
    for (const r of replies) {
      if ((r.depth || 0) === 0 || !threads.length) threads.push([r]); else threads[threads.length - 1].push(r);
    }
    return threads;
  }
  // mode: 'relevant' (the order X sent) | 'recent' (newest thread first) | 'likes' (most liked thread first).
  // Each thread keeps its continuation directly under it.
  function sortReplies(replies, mode) {
    const threads = groupThreads(replies);
    const pos = new Map(threads.map((t, i) => [t, i]));
    const key = {
      recent: (t) => -(t[0].createdAt || 0),
      likes: (t) => -((t[0].counts && t[0].counts.like) || 0),
    }[mode];
    if (!key) return replies.slice();
    return threads.slice().sort((a, b) => (key(a) - key(b)) || (pos.get(a) - pos.get(b))).flat();
  }

  // ---- reposts ----
  // "A reposted", "A and B reposted", "A, B and 2 others reposted"
  function repostLine(names, word) {
    const n = names.length;
    if (n <= 1) return (names[0] || '') + ' ' + word;
    if (n === 2) return names[0] + ' and ' + names[1] + ' ' + word;
    return names[0] + ', ' + names[1] + ' and ' + (n - 2) + (n === 3 ? ' other ' : ' others ') + word;
  }
  // Folds several reposts of the same post into one card. offer(t) returns null when t should get a card of its own,
  // or the card it was folded into. who(id) lists everyone who reposted a post that has a card.
  function collapser() {
    const hosts = new Map(); // post id -> { t, by: [{name, handle}] }
    return {
      offer(t) {
        const host = hosts.get(t.id);
        if (!host) { hosts.set(t.id, { t, by: t.repostedBy ? [t.repostedBy] : [] }); return null; }
        // an original that arrives after (or before) its reposts adds nothing; a repost by someone new does
        if (t.repostedBy && host.t.repostedBy && !host.by.some((b) => b.handle === t.repostedBy.handle)) host.by.push(t.repostedBy);
        return host.t;
      },
      who: (id) => (hosts.get(id) ? hosts.get(id).by : []),
    };
  }

  // A person's thread: replies to themselves that sit in the same feed as the post they answer. Returns
  //   kids:   root id -> the thread's other posts, oldest first
  //   rootOf: child id -> the root post (a tweet object)
  // Only posts that are not reposts are folded; the root may be anything. A reply whose parent is not in the feed stays on its own.
  function threadPlan(items) {
    const byId = new Map();
    for (const t of items) if (!byId.has(t.id)) byId.set(t.id, t);
    const selfReply = (t) => !t.repostedBy && t.replyToId && t.replyTo && t.author && t.replyTo.toLowerCase() === String(t.author.handle).toLowerCase() && byId.has(t.replyToId) && t.replyToId !== t.id;
    const kids = new Map(), rootOf = new Map();
    for (const t of items) {
      if (!selfReply(t) || rootOf.has(t.id)) continue;
      let root = byId.get(t.replyToId), hops = 0;
      while (selfReply(root) && hops++ < 50) root = byId.get(root.replyToId);
      if (selfReply(root)) continue; // a loop: leave it alone
      rootOf.set(t.id, root);
      if (!kids.has(root.id)) kids.set(root.id, []);
      if (!kids.get(root.id).some((k) => k.id === t.id)) kids.get(root.id).push(t);
    }
    const order = (a, b) => (a.createdAt - b.createdAt) || (a.id.length - b.id.length) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    for (const list of kids.values()) list.sort(order);
    return { kids, rootOf };
  }

  // new first-page posts go in front of what's already loaded, without duplicates
  function mergeNew(items, fresh) {
    const have = new Set(items.map((t) => t.key));
    const add = fresh.filter((t) => !have.has(t.key));
    return { items: add.concat(items), added: add.length };
  }

  // What to do with a timeline response that arrived for a feed.
  //   c = { hasItems: the feed already has posts, known: we could read the request's variables,
  //         first: it was a first-page request, topRefresh: it asked for newer posts from the top cursor,
  //         asked: we asked X for more a moment ago, refreshing: the person pressed refresh on this feed }
  // 'establish' first data for this feed | 'refresh' replace what's shown | 'pending' new posts wait behind
  // the button | 'append' the next page, added at the bottom.
  // When the request's variables can't be read we must NOT assume "first page" (that was how every later page
  // used to end up parked behind the button); a response right after we asked for more is the next page.
  function classifyResponse(c) {
    if (!c.hasItems) return 'establish';
    if (c.refreshing && (c.known ? c.first : true)) return 'refresh';
    const paging = c.known ? (!c.first && !c.topRefresh) : !!c.asked;
    return paging ? 'append' : 'pending';
  }

  // Has X run out of posts? Decided after each "load more" answer. Two empty pages in a row used to count as "the end",
  // but X sometimes sends a page of only ads/suggestions with a perfectly good "next" marker, which showed
  // "That's everything" while more was on its way. Now: no next marker, or a marker we already followed (a loop),
  // or a long run of empty pages. Posts arriving later always cancel it.
  function nextPaging(prev, c) {
    const empty = c.added > 0 ? 0 : (prev.empty || 0) + 1;
    return { empty, exhausted: !c.bottomCursor || (c.added === 0 && !!c.repeated) || empty >= 5 };
  }

  // What to do with a video given how much of it is on screen (0..1): GIFs/autoplay clips play while at least half
  // visible; a video you started yourself pauses as soon as it is more than half scrolled away.
  function videoAction(v) {
    const seen = v.ratio >= 0.5;
    if (v.gif) return seen ? 'play' : 'pause';
    return !seen && !v.paused ? 'pause' : null;
  }

  // Is something the extension relies on missing? h is a snapshot of what it can see (see healthSnapshot in main.js).
  // Each issue is a plain sentence for the person plus a key for diagnostics. Nothing here guesses: every rule is a thing that was seen failing.
  function healthIssues(h) {
    const out = [];
    const add = (key, text) => out.push({ key, text });
    if (h.active && h.sinceRoute > 12 && !h.opsSeen) add('no-data', 'The extension can\u2019t see the data X sends on this page.');
    if (h.active && h.isHome && h.sinceRoute > 12 && !h.tabCount) add('no-tabs', 'The extension can\u2019t find X\u2019s tab bar.');
    if (h.active && h.waitingSeconds > 45) add('stalled', 'X isn\u2019t sending more posts.');
    if (h.actionFails >= 3) add('actions', 'Likes, reposts and bookmarks can\u2019t reach X\u2019s buttons.');
    if (h.commentFails >= 3) add('comments', 'Comments aren\u2019t loading.');
    if (h.active && h.sinceRoute > 12 && h.navFallback && h.sideFallback) add('pinning', 'X\u2019s menus can\u2019t be placed beside the columns.');
    return out;
  }

  // What has worked and what has not, by feature (like, comments, translate, ...). A run of failures switches that one feature off for a
  // while: pressing it says so instead of doing nothing, and it is tried again once the wait is over. A success puts it back at once.
  // Nothing in it knows what a feature is; main.js names them.
  function featureTracker({ limit = 3, cooldownMs = 300000, now = Date.now } = {}) {
    const f = new Map();
    const get = (k) => { let e = f.get(k); if (!e) { e = { ok: 0, fail: 0, streak: 0, last: 0, lastOk: 0, why: '', offAt: 0 }; f.set(k, e); } return e; };
    const off = (k) => { const e = f.get(k); return !!(e && e.offAt && now() - e.offAt < cooldownMs); };
    return {
      ok(k) { const e = get(k); e.ok++; e.streak = 0; e.lastOk = e.last = now(); e.offAt = 0; },
      fail(k, why) {
        const e = get(k); e.fail++; e.streak++; e.last = now(); if (why) e.why = String(why).slice(0, 200);
        if (e.streak >= limit && (!e.offAt || now() - e.offAt >= cooldownMs)) e.offAt = now(); // (a failure after the wait starts the wait again)
      },
      off,
      state(k) { const e = f.get(k); return !e ? 'unseen' : off(k) ? 'off' : e.streak > 0 ? 'failing' : e.ok > 0 ? 'working' : 'unseen'; },
      snapshot() { const out = {}; for (const [k, e] of f) out[k] = { state: this.state(k), ok: e.ok, fail: e.fail, streak: e.streak, lastOk: e.lastOk, last: e.last, why: e.why }; return out; },
    };
  }

  // The words on X's own translation controls, by the language X's interface is in. Only English is here: a language is added by adding a row,
  // from a sample taken on that language's X ("Save sample", test/fixtures/real/README.md), not from a guess. The patterns of all the rows are
  // tried together, so a person whose X is in a language not listed gets what English gives, which is the structural find in translateControl.
  const WORDS = {
    en: { translate: ['translate (post|tweet|reply|comment)', 'show translation'], original: ['show original'], translatedFrom: ['translated from'] },
  };
  const wordPattern = (field, anchored = true) => { const alts = Object.values(WORDS).flatMap((w) => w[field] || []); return new RegExp((anchored ? '^(' : '(') + alts.join('|') + (anchored ? ')$' : ')'), 'i'); };

  // The test ids of X's own buttons that this extension presses, by what they do (an "un" form while it is on). One list: main.js presses them, the
  // probes look for them, and the tests check them against markup captured from X.
  const CONTROLS = {
    like: ['like', 'unlike'], repost: ['retweet', 'unretweet'], repostConfirm: ['retweetConfirm', 'unretweetConfirm'], bookmark: ['bookmark', 'removeBookmark'],
    reply: ['reply'], tweetText: ['tweetText'], userName: ['User-Name'],
  };
  const controlSel = (kind, which) => (which === undefined ? CONTROLS[kind] : [CONTROLS[kind][which]]).map((id) => `[data-testid="${id}"]`).join(',');

  // The new X (seen 2026-12) has no test ids in a post's action row. Its buttons, in order: Reply ("3187 Replies. Reply"), Repost (opens a menu;
  // aria-pressed; "… Repost" / "… Reposted"), Like (aria-pressed; "… Like" / "… Liked"), Bookmark (aria-pressed; "Bookmark" or "N Bookmarks. Bookmark"
  // / "Remove bookmark"), Share (opens a menu; data-engagement-action). rowNames takes them as [{ label, pressed: 'true'|'false'|null, popup, share }]
  // and gives each the old test id (or null). Whether one is on is read from aria-pressed, which does not depend on X's language; which one is which
  // from the English label when it says, else from the order.
  function rowNames(btns) {
    const names = btns.map(() => null);
    const end = (b) => String(b.label || '').trim().replace(/^.*\.\s*/, '').toLowerCase(); // "3187 Replies. Reply" -> "reply"
    const on = (b) => b.pressed === 'true';
    const toggles = [];
    btns.forEach((b, i) => {
      if (b.share) return;
      if (end(b) === 'repost' || end(b) === 'reposted') { names[i] = on(b) ? 'unretweet' : 'retweet'; return; } // (a protected account's: disabled, no aria-pressed)
      if (b.pressed === null || b.pressed === undefined) { if (end(b) === 'reply' || (i === 0 && !b.popup)) names[i] = 'reply'; return; } // (by place only the first)
      if (b.popup) { names[i] = on(b) ? 'unretweet' : 'retweet'; return; }
      toggles.push(i);
    });
    const left = [];
    for (const i of toggles) {
      const w = end(btns[i]);
      if (w === 'like' || w === 'liked') names[i] = on(btns[i]) ? 'unlike' : 'like';
      else if (w === 'bookmark' || w === 'remove bookmark') names[i] = on(btns[i]) ? 'removeBookmark' : 'bookmark';
      else left.push(i);
    }
    const kinds = [['like', 'unlike'], ['bookmark', 'removeBookmark']].filter(([a, b]) => !names.includes(a) && !names.includes(b));
    left.forEach((i, k) => { if (kinds[k]) names[i] = kinds[k][on(btns[i]) ? 1 : 0]; });
    return names;
  }

  // What can go with a reply: up to four pictures (JPEG, PNG, WebP), or one GIF or one video (MP4, QuickTime), never a mix (X's own rule).
  // have and adding are lists of { type }; the answer is which of `adding` are taken (by position) and a line for each that was not.
  const PHOTO_TYPES = /^image\/(jpeg|png|webp)$/, SINGLE_TYPES = /^(image\/gif|video\/(mp4|quicktime))$/;
  function attachPlan(have, adding) {
    const taken = [], notes = [];
    let photos = have.filter((f) => PHOTO_TYPES.test(f.type)).length, single = have.some((f) => SINGLE_TYPES.test(f.type));
    adding.forEach((f, i) => {
      if (PHOTO_TYPES.test(f.type)) {
        if (single) notes.push('A GIF or a video goes alone.');
        else if (photos >= 4) notes.push('Four pictures at most.');
        else { photos++; taken.push(i); }
      } else if (SINGLE_TYPES.test(f.type)) {
        if (single || photos) notes.push(single ? 'One GIF or video at most.' : 'A GIF or a video goes alone, without pictures.');
        else { single = true; taken.push(i); }
      } else notes.push('That kind of file can\u2019t be attached (pictures, a GIF or an MP4).');
    });
    return { taken, notes: [...new Set(notes)] };
  }

  // X's own full-size viewer is a route over the page: /user/status/ID/photo/N (or video/N), N counting from 1 among that post's pictures (or videos)
  function viewerRoute(pathname) {
    const m = /\/status\/(\d+)\/(photo|video)\/(\d+)\/?$/.exec(String(pathname || ''));
    return m ? { id: m[1], kind: m[2], n: Number(m[3]) } : null;
  }

  // ---- X's own colours, repeated in a colour theme's (for X's own pages: a post's page, a profile, notifications) ----
  // X's stylesheet is atomic rules (one rule, one declaration: `.r-abc { background-color: rgba(0,0,0,1.00) }`), so a colour can be found by its value. The
  // tables are X's two looks (black, and white), by role, written from X's own pages as they were; a value that is not in the table is left as X has it.
  // Not seen on real X for a page this version has not met: `unmapped` in the diagnostics lists the colours it left.
  const X_LOOKS = {
    dark: { bg: [0, 0, 0], card: [22, 24, 28], card2: [32, 35, 39], line: [47, 51, 54], fg: [231, 233, 234], muted: [113, 118, 123], pill: [239, 243, 244], pillHover: [215, 219, 220], pillText: [15, 20, 25],
      accent: [29, 155, 240], accentHover: [26, 140, 216], like: [249, 24, 128], repost: [0, 186, 124] },
    light: { bg: [255, 255, 255], card: [247, 249, 249], line: [239, 243, 244], fg: [15, 20, 25], muted: [83, 100, 113], pillHover: [39, 44, 48],
      accent: [29, 155, 240], accentHover: [26, 140, 216], like: [249, 24, 128], repost: [0, 186, 124] },
  };
  const NAMED = { white: [255, 255, 255], black: [0, 0, 0] };
  function parseColour(s) {
    s = String(s || '').trim().toLowerCase();
    if (!s) return null;
    if (NAMED[s]) return { r: NAMED[s][0], g: NAMED[s][1], b: NAMED[s][2], a: 1 };
    let m = /^#([0-9a-f]{3,8})$/.exec(s);
    if (m) {
      let h = m[1];
      if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
      if (h.length !== 6 && h.length !== 8) return null;
      return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? Math.round(parseInt(h.slice(6, 8), 16) / 2.55) / 100 : 1 };
    }
    m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(s);
    if (!m) return null;
    let a = 1;
    if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: Math.round(Number(m[1])), g: Math.round(Number(m[2])), b: Math.round(Number(m[3])), a: Number.isFinite(a) ? a : 1 };
  }
  const hex3 = (h) => { const c = parseColour(h); return c ? [c.r, c.g, c.b] : [0, 0, 0]; };
  const mixRgb = (a, b, t) => a.map((v, i) => Math.round(v * (1 - t) + b[i] * t)); // t of the way from a to b
  // the theme's colour for an X role (null: left alone)
  function themeRole(slot, th) {
    const bg = hex3(th.bg), fg = hex3(th.fg), card = hex3(th.card || th.bg);
    switch (slot) {
      case 'bg': case 'pillText': return bg;
      case 'card': return card;
      case 'card2': return mixRgb(card, fg, 0.08);
      case 'line': return hex3(th.line);
      case 'fg': case 'pill': return fg;
      case 'pillHover': return mixRgb(fg, bg, 0.14);
      case 'muted': return hex3(th.muted);
      case 'accent': return hex3(th.accent);
      case 'accentHover': return mixRgb(hex3(th.accent), bg, 0.14);
      case 'like': return hex3(th.like);
      case 'repost': return hex3(th.repost);
      default: return null;
    }
  }
  function xSlot(look, c) {
    const table = X_LOOKS[look];
    if (!table || !c) return null;
    for (const [slot, v] of Object.entries(table)) if (Math.abs(v[0] - c.r) <= 3 && Math.abs(v[1] - c.g) <= 3 && Math.abs(v[2] - c.b) <= 3) return slot;
    return null;
  }
  const COLOUR_TOKEN = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|(?<![\w/.\-])(?:black|white)(?![\w/.\-(])/gi; // (X's base rules say `border: 0 solid black`: a browser lists that as the word)
  // a declaration's value with every colour of X's that has a role replaced by the theme's, the alpha kept; `seen` (optional) counts the colours left as they are
  function recolourValue(value, look, th, seen) {
    return String(value).replace(COLOUR_TOKEN, (tok) => {
      const c = parseColour(tok);
      const slot = xSlot(look, c), to = slot && themeRole(slot, th);
      if (!to) { if (seen && c && c.a >= 0.5) { const k = c.r + ',' + c.g + ',' + c.b; if (seen[k] || Object.keys(seen).length < 40) seen[k] = (seen[k] || 0) + 1; } return tok; }
      return c.a < 1 ? 'rgba(' + to.join(', ') + ', ' + c.a + ')' : 'rgb(' + to.join(', ') + ')';
    });
  }
  // how readable one colour is on another (WCAG's ratio of relative luminance, 1 to 21); colours are {r, g, b}
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  function contrast(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  const xTheme = { LOOKS: X_LOOKS, parseColour, xSlot, themeRole, recolourValue, contrast };

  // How alike two posts are, for "More to explore" (Pinterest's "more like this"): the same account counts most, then accounts they
  // name or quote, hashtags, and longer words they share. 0 when nothing is shared. Posts are the parser's items (segs, author, quoted).
  const LIKE_STOP = new Set('about after again also always another because been before being between could does doing during every first from have having here into just like looking made make many more most much never only other over really right same should since some still such than that their them then there these they thing think this those through today very want were what when where which while will with would your yours'.split(' '));
  function likeBits(t) {
    if (!t) return null;
    if (t.__like) return t.__like;
    const acc = new Set(), tags = new Set(), words = new Set();
    const hand = (x) => x && String(x).toLowerCase();
    for (const s of t.segs || []) {
      if (s.t === 'mention' && s.handle) acc.add(hand(s.handle));
      else if (s.t === 'tag' && s.tag) tags.add(hand(s.tag));
      else if (s.t === 'text' && s.v) for (const w of String(s.v).toLowerCase().match(/[\p{L}\p{N}]{5,}/gu) || []) if (!LIKE_STOP.has(w)) words.add(w);
    }
    if (t.quoted && t.quoted.author && t.quoted.author.handle) acc.add(hand(t.quoted.author.handle));
    if (t.replyTo) acc.add(hand(String(t.replyTo).replace(/^@/, '')));
    const bits = { me: hand(t.author && t.author.handle) || '', acc, tags, words };
    try { Object.defineProperty(t, '__like', { value: bits, enumerable: false, configurable: true }); } catch { /* frozen: not kept */ }
    return bits;
  }
  function likeness(a, b) {
    const x = likeBits(a), y = likeBits(b);
    if (!x || !y) return 0;
    let n = 0;
    if (x.me && x.me === y.me) n += 6;
    if (x.me && y.acc.has(x.me)) n += 3; // (one names or quotes the other)
    if (y.me && x.acc.has(y.me)) n += 3;
    for (const k of x.acc) if (y.acc.has(k)) n += 2;
    for (const k of x.tags) if (y.tags.has(k)) n += 3;
    let w = 0; for (const k of x.words) if (y.words.has(k) && ++w >= 4) break;
    return n + w;
  }

  // Why the columns are not up on this tab, in a few words, for the toolbar panel and the diagnostics ('' when they are up).
  // s: { columns, retired, failed, failedBy, failWhy, tickError, eligible, canTry, mainCol, pillHost }
  function offReason(s) {
    if (s.columns) return '';
    const why = [];
    if (s.retired) why.push('a newer copy of the script took this tab over');
    else if (s.failed) why.push(s.failedBy === 'user' ? 'turned off with the Columns button' : 'gave up: ' + (s.failWhy || 'an error'));
    else if (s.tickError) why.push('the script stops with an error: ' + s.tickError);
    else if (!s.eligible) why.push(s.canTry ? 'X\u2019s own page until the Columns button is pressed' : 'this page is left to X');
    else if (!s.mainCol) why.push('X\u2019s main column (primaryColumn) is not on the page');
    if (!s.retired && !s.pillHost) why.push('no Post button or menu found for the Columns button');
    return why.join('; ');
  }

  const api = { likeness, isBookmarksPage, xTheme, viewerRoute, attachPlan, featureTracker, CONTROLS, controlSel, rowNames, WORDS, wordPattern, threadPlan, DENSITIES, pageLayout, minColFor, repostLine, collapser, healthIssues, isMediaTab, videoAction, nextPaging, availableViews, isAbsolutePath, classifyResponse, buildDownloadPath, groupThreads, sortReplies, kindOf, routeKind, isPeoplePage, isListPage, isStoryPage, isLikesPage, findWords, findOn, findMatch, findAccounts, modeFor, viewsFor, passes, autoCols, formatFilename, mergeNew, cleanSegment, offReason };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  return api;
})();
