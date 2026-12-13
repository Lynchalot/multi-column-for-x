// Runs inside the page (manifest "world": "MAIN") at document_start.
// It only *observes*: when X's own code downloads timeline data, a copy is handed to the extension via
// window.postMessage. It never changes a request or a response, and sends nothing anywhere itself.
// The one thing it changes, and only when the setting "Skip X's age check" is on, is X's own client-side feature flag for its
// age-verification flow (the same flag Control Panel for Twitter turns off); nothing is requested from X differently.
(() => {
  'use strict';
  if (window.__xmcHook) return;
  // The master switch ("Enabled" in the settings) is off: nothing is watched, hidden or changed. main.js keeps this note in the site's storage, since this
  // script runs before the extension's own storage can be asked.
  try { if (window.localStorage.getItem('xmcOff') === '1') return; } catch { /* storage blocked: on */ }
  window.__xmcHook = true;

  // On a page where the columns were showing last time, keep X's own timeline, menu and sidebar out of sight until the extension
  // has decided (it removes the class at once; the timer is only a safety net in case it never runs). Nothing is drawn over
  // anything: the page is simply not shown until the columns are.
  try {
    if (window.localStorage.getItem('xmcVeil') === window.location.pathname) {
      const st = document.createElement('style');
      // (the new X, seen 2026-12-13, has none of those ids until main.js names them: its timeline is <main>, its right panel an <aside>, its menu bar [data-app-frame-nav])
      st.textContent = 'html.xmc-veil [data-testid="primaryColumn"], html.xmc-veil [data-testid="sidebarColumn"], html.xmc-veil :is(header[role="banner"], [data-xmc-bar="nav"]), html.xmc-veil :is(main, aside, [data-app-frame-nav], nav[aria-label="Primary"]):not(#xmc-root *) { visibility: hidden !important; }';
      document.documentElement.append(st);
      document.documentElement.classList.add('xmc-veil');
      setTimeout(() => document.documentElement.classList.remove('xmc-veil'), 6000);
    }
  } catch { /* storage blocked: no veil */ }

  // With a colour theme on X's own pages, the page's own colour from the first moment (the rest of the theme comes when the extension's script has read X's
  // stylesheet): a note main.js keeps, '#rrggbb dark|light'. Without it the page shows X's black for a second before it changes.
  try {
    const m = /^(#[0-9a-f]{6}) (dark|light)$/i.exec(window.localStorage.getItem('xmcThemeBg') || '');
    if (m) {
      const st = document.createElement('style');
      st.id = 'xmc-early-bg';
      st.textContent = ':root { color-scheme: ' + m[2].toLowerCase() + ' !important; } html, body { background-color: ' + m[1] + ' !important; }';
      document.documentElement.append(st);
    }
  } catch { /* storage blocked: no early colour */ }

  const GRAPHQL = /\/graphql\/[^/?]+\/[A-Za-z0-9_]+/; // (x.com/i/api/graphql/ID/Op on the old X; api.x.com/graphql/ID/Op on the new one, seen 2026-12)
  const KEEP = 6; // the extension script loads a little later; remember recent responses so it can catch up
  const recent = [];

  // reqBody: the request's own body. X sends some timelines (Home) as POST with the paging cursor in the body,
  // not in the address, so the extension needs it to tell "next page" from "fresh first page".
  // keep: a timeline that came inside the page itself (see readStreamed). It comes first, long before the extension script is running (at "document idle"),
  // and X makes many other requests in between, so it is kept apart from the last few, where it would be pushed out.
  const kept = [];
  let seq = 0;
  function emit(url, body, reqBody, keep) {
    const msg = { source: 'xmc', url, body, reqBody: typeof reqBody === 'string' ? reqBody.slice(0, 30000) : '', seq: ++seq };
    recent.push(msg);
    if (recent.length > KEEP) recent.shift();
    if (keep) { kept.push(msg); if (kept.length > 3) kept.shift(); }
    try { window.postMessage(msg, window.location.origin); } catch { /* structured clone failure: ignore */ }
  }

  window.addEventListener('message', (e) => {
    if (e.source === window && e.data && e.data.source === 'xmc-ready') {
      const all = kept.filter((m) => !recent.includes(m)).concat(recent).sort((a, b) => a.seq - b.seq); // (in the order they came)
      for (const msg of all) window.postMessage(msg, window.location.origin);
    }
  });

  // "Skip X's age check": X's page decides whether to ask for age verification from a feature flag. It is switched off in two
  // places: X's starting state (before its app reads it) and the flag lookup itself (in case it is asked again later).
  // The extension keeps its setting in localStorage ('xmcSkipAge') so this script knows it at once, before X has drawn anything.
  const AGE_FLAG = 'rweb_age_assurance_flow_enabled';
  let skipAge = false, ageTimer = 0, ageTries = 0;
  try { skipAge = window.localStorage.getItem('xmcSkipAge') === '1'; } catch { skipAge = false; } // off unless the person turned it on (the extension keeps their choice here)
  const age = { setting: skipAge, startState: false, lookup: false, asked: 0 };
  function sayAge() { try { window.postMessage({ source: 'xmc-age', age }, window.location.origin); } catch { /* ignore */ } }
  function patchStartState() {
    try {
      const fsw = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.featureSwitch;
      if (!fsw) return false;
      let hit = false;
      for (const bag of [fsw.defaultConfig, fsw.user && fsw.user.config]) {
        const f = bag && bag[AGE_FLAG];
        if (!f || typeof f !== 'object' || !('value' in f)) continue;
        hit = true;
        if (skipAge) { if (f.__xmcWas === undefined) f.__xmcWas = f.value; f.value = false; }
        else if (f.__xmcWas !== undefined) { f.value = f.__xmcWas; delete f.__xmcWas; }
      }
      if (hit) age.startState = skipAge;
      return true;
    } catch { return false; }
  }
  function featureSwitches() {
    try {
      const first = document.querySelector('#react-root') && document.querySelector('#react-root').firstElementChild;
      const key = first && Object.keys(first).find((k) => k.startsWith('__reactProps'));
      const props = key && first[key].children && first[key].children.props && first[key].children.props.children && first[key].children.props.children.props;
      return props && props.contextProviderProps && props.contextProviderProps.featureSwitches;
    } catch { return null; }
  }
  function syncAge() {
    const fs = featureSwitches();
    if (!fs || typeof fs.isTrue !== 'function') return false;
    if (skipAge && !fs.__xmcIsTrue) {
      const orig = fs.isTrue;
      fs.__xmcIsTrue = orig;
      fs.isTrue = function (flag) { if (flag === AGE_FLAG) { age.asked++; return false; } return orig.apply(this, arguments); };
      age.lookup = true; sayAge();
    } else if (!skipAge && fs.__xmcIsTrue) { fs.isTrue = fs.__xmcIsTrue; delete fs.__xmcIsTrue; age.lookup = false; sayAge(); }
    return true;
  }
  function keepAge() {
    clearInterval(ageTimer);
    ageTries = 0;
    // X builds its page a moment after this script runs: keep trying for a while, then check now and then (X may rebuild it)
    ageTimer = setInterval(() => {
      ageTries++;
      if (skipAge && !age.startState) patchStartState();
      if (syncAge() && ageTries > 40) { clearInterval(ageTimer); ageTimer = setInterval(syncAge, 5000); }
    }, 100);
  }
  if (skipAge) { patchStartState(); keepAge(); }
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data) return;
    if (e.data.source === 'xmc-flags') { skipAge = !!e.data.skipAge; age.setting = skipAge; keepAge(); sayAge(); }
    else if (e.data.source === 'xmc-ready') sayAge();
  });

  // While the columns cover X's page, X's own (hidden) timeline must not start videos: they'd stream and decode for nothing.
  // Videos anywhere else (our own cards, X's media viewer, a post's own page) play normally.
  const nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    try {
      if (document.documentElement.classList.contains('xmc-on') && this.closest && this.closest('[data-testid="primaryColumn"]')) {
        this.pause();
        return Promise.resolve();
      }
    } catch { /* fall through to the real thing */ }
    return nativePlay.apply(this, arguments);
  };

  // While the extension's image viewer is open, take Escape and the arrow keys *before* X's own
  // handlers see them (X swallows them), and pass them on to the extension.
  window.addEventListener('keydown', (e) => {
    if (!document.documentElement.classList.contains('xmc-viewer')) return;
    if (e.key === 'Escape' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.stopImmediatePropagation();
      e.preventDefault();
      window.postMessage({ source: 'xmc-key', key: e.key }, window.location.origin);
    }
  }, true);

  // a failed timeline request (rate limit, server error) is told to the extension so it can say so
  function fail(url, res) {
    try {
      window.postMessage({ source: 'xmc-fail', url, status: res.status, reset: Number(res.headers && res.headers.get('x-rate-limit-reset')) || 0 }, window.location.origin);
    } catch { /* ignore */ }
  }

  // The new X (seen 2026-12-13) sends the first page of a profile (and of other pages loaded from the address bar) inside the page itself, not by a request:
  // X's server runs the query and streams its answer in a script that removes itself once run,
  //   ($R=>$R[36].next($R[37]={kind:1,requestId:4,key:"<query id>{<variables>}",result:$R[38]={kind:0,value:"<the response, as JSON text>"}}))($R["tsr"])
  // The script's text is read as it is added (nothing is changed) and handed on like a response. Its name is not in it: it is remembered from X's own
  // requests (query id -> name, kept in localStorage 'xmcOps'), else guessed from the page for the two seen on real X (Posts, Replies) and the usual others.
  const OPS_KEY = 'xmcOps';
  let opNames = {};
  try { opNames = JSON.parse(window.localStorage.getItem(OPS_KEY) || '{}') || {}; } catch { opNames = {}; }
  function learnOp(url) {
    const m = /\/graphql\/([^/?]+)\/([A-Za-z0-9_]+)/.exec(url);
    if (!m || opNames[m[1]] === m[2]) return;
    opNames[m[1]] = m[2];
    const keys = Object.keys(opNames);
    if (keys.length > 120) delete opNames[keys[0]];
    try { window.localStorage.setItem(OPS_KEY, JSON.stringify(opNames)); } catch { /* storage full or blocked */ }
  }
  function guessOp(vars) {
    const seg = window.location.pathname.split('/').filter(Boolean);
    if (vars.rawQuery !== undefined) return 'SearchByRawQuery'; // (the new X's name for it, seen 2026-12-13)
    if (vars.listId !== undefined) return ({ members: 'ListMembers', followers: 'ListSubscribers' })[seg[3] || ''] || 'ListLatestTimeline';
    // (Following and Followers come inside the page on the new X too, seen 2026-12-13: without these names they were never read, and the page said Loading)
    if (vars.screenName !== undefined || vars.userId !== undefined) return ({ '': 'UserOriginalsTimeline', with_replies: 'UserRepliesTimeline', media: 'UserMedia', likes: 'Likes', following: 'Following', followers: 'Followers', verified_followers: 'BlueVerifiedFollowers', followers_you_follow: 'FollowersYouKnow' })[seg[1] || ''] || null;
    if (seg[0] === 'explore') return 'ExplorePage';
    return null; // (a post's own page streams its conversation too: left alone, the columns are not on there)
  }
  function stringAt(src, i) { // the JS string literal that starts at src[i] ('"'): [its text, the index after it]
    let j = i + 1;
    while (j < src.length && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
    if (j >= src.length) return null;
    try { return [JSON.parse(src.slice(i, j + 1)), j + 1]; } catch { return null; }
  }
  function readStreamed(text) { // -> how many answers were handed on
    let n = 0;
    if (text.length < 200 || text.indexOf('$R') < 0 || (text.indexOf('instructions') < 0 && text.indexOf('user_result_by_screen_name') < 0)) return n; // (a timeline's answer has instructions; a profile's is the other)
    let at = 0;
    for (;;) {
      const k = text.indexOf('key:"', at);
      if (k < 0) return n;
      const key = stringAt(text, k + 4);
      if (!key) return n;
      at = key[1];
      const v = text.indexOf('value:"', at), next = text.indexOf('key:"', at);
      if (v < 0) return n;
      if (next >= 0 && next < v) continue; // (a key with no answer: the request's start)
      const val = stringAt(text, v + 6);
      if (!val) return n; // (not all of it has come yet)
      at = val[1];
      const b = key[0].indexOf('{');
      const profile = val[0].indexOf('instructions') < 0; // (a profile's details: only the whole one, with its counts; X also streams a short one)
      if (b <= 0 || (profile && (val[0].indexOf('user_result_by_screen_name') < 0 || val[0].indexOf('relationship_counts') < 0))) continue;
      let vars, body;
      try { vars = JSON.parse(key[0].slice(b)) || {}; body = JSON.parse(val[0]); } catch { continue; }
      const qid = key[0].slice(0, b), op = profile ? 'UserByScreenName' : opNames[qid] || guessOp(vars);
      if (!op || !body || !body.data) continue;
      emit('/graphql/' + qid + '/' + op + '?variables=' + encodeURIComponent(JSON.stringify(vars)), body, '', true);
      n++;
    }
  }
  // A big script comes over the network in pieces: when it is added only part of its text may be there (seen on real X, where the answer is ~120 kB;
  // the stand-in's came whole). It is read again as more text arrives, and when it removes itself once run (complete by then), until it has given something.
  const streamedDone = new WeakSet();
  function tryScript(n) {
    if (!n || n.nodeName !== 'SCRIPT' || n.src || streamedDone.has(n)) return;
    try { if (readStreamed(n.textContent || '') > 0) streamedDone.add(n); } catch { /* not one of those */ }
  }
  try {
    const onRecords = (records) => {
      for (const r of records) {
        const t = r.target && (r.target.nodeType === 3 ? r.target.parentNode : r.target);
        if (t && t.nodeName === 'SCRIPT') tryScript(t); // (more of its text)
        for (const list of [r.addedNodes, r.removedNodes]) for (const n of list) { tryScript(n); if (n.nodeType === 1 && n.nodeName !== 'SCRIPT' && n.firstElementChild) for (const sc of n.getElementsByTagName('script')) tryScript(sc); } // (and ones inside a block put in whole)
      }
    };
    const streamWatch = new MutationObserver(onRecords);
    streamWatch.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    // only the page as it loads is streamed (moving about inside X asks by request): let go a few seconds after it has loaded, so X's own redrawing costs nothing
    window.addEventListener('load', () => setTimeout(() => { onRecords(streamWatch.takeRecords()); streamWatch.disconnect(); }, 5000), { once: true });
  } catch { /* never interfere with the page */ }

  // The answers X's server put inside the page, read from the page's own text: the extension asks for this when a page that should have had one
  // shows nothing after a few seconds (seen on real X, 2026-12-13: Verified Followers came inside the page but never as a script this watch saw).
  // One plain request for the page you are on, as reloading it would make; once per address.
  const reread = new Set();
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'xmc-reread') return;
    const where = window.location.pathname + window.location.search;
    if (reread.has(where) || reread.size > 50) return;
    reread.add(where);
    try {
      origFetch.call(window, where, { credentials: 'same-origin' }).then((r) => (r.ok ? r.text() : '')).then((text) => {
        if (window.location.pathname + window.location.search === where && text) readStreamed(text);
      }).catch(() => { /* offline: X's own page shows */ });
    } catch { /* never interfere with the page */ }
  });

  const origFetch = window.fetch;
  window.fetch = function (...args) {
    let bodyText = Promise.resolve('');
    try {
      const req = args[0], init = args[1];
      if (init && typeof init.body === 'string') bodyText = Promise.resolve(init.body);
      else if (req && typeof req === 'object' && typeof req.clone === 'function' && req.method && req.method !== 'GET') bodyText = req.clone().text().catch(() => '');
    } catch { /* ignore */ }
    const p = origFetch.apply(this, args);
    try {
      const req = args[0];
      const url = typeof req === 'string' ? req : (req && req.url) || String(req);
      if (GRAPHQL.test(url)) {
        learnOp(url);
        p.then((res) => {
          if (!res) return;
          if (res.ok) Promise.all([res.clone().json(), bodyText]).then(([j, b]) => emit(url, j, b)).catch(() => {});
          else fail(url, res);
        }).catch(() => {});
      }
    } catch { /* never interfere with the page */ }
    return p;
  };

  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    try { this.__xmcBody = typeof body === 'string' ? body : ''; } catch { /* ignore */ }
    return origSend.call(this, body);
  };
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try {
      const u = String(url);
      if (GRAPHQL.test(u)) {
        learnOp(u);
        this.addEventListener('load', () => {
          try {
            if (this.status === 200 && (this.responseType === '' || this.responseType === 'text')) emit(u, JSON.parse(this.responseText), this.__xmcBody);
            else if (this.status === 200 && this.responseType === 'json' && this.response) emit(u, this.response, this.__xmcBody);
            else if (this.status >= 400) fail(u, { status: this.status, headers: { get: (h) => this.getResponseHeader(h) } });
          } catch { /* not JSON */ }
        });
      }
    } catch { /* ignore */ }
    return origOpen.call(this, method, url, ...rest);
  };
})();
