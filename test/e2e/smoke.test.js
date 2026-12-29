// Drives the real extension scripts in a real (headless) Chrome against a stand-in x.com. Each test is a thing that broke once.
// Run: npm run test:e2e   (needs Chrome; set XMC_BROWSER to a browser binary otherwise; skipped when none is found)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./harness.js');
const { OURS, auditInPage } = require('./a11y.js');
const Parse = require('../../src/parse.js');
const Logic = require('../../src/logic.js');

let env = null;
test.before(async () => { env = await setup({ pages: 40 }); });
test.after(async () => { if (env) await env.teardown(); });

// wrap a test: skip without a browser, give the page, and fail on any script error the page logged
function browserTest(name, fn, timeout = 60000) {
  test(name, { timeout }, async (t) => {
    if (!env) return t.skip('no Chrome found (set XMC_BROWSER)');
    await fn(env, t);
  });
}
async function checked(h, fn) {
  try { await fn(); } finally { await h.close(); }
  assert.deepEqual(h.errors, [], 'the page logged script errors');
}

browserTest('home: columns draw, and the Columns button says what it does', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    assert.ok((await page.locator('.xmc-col').count()) >= 2, 'several columns at 1700px');
    assert.equal((await page.locator('#xmc-pill').innerText()).trim(), 'Turn Columns Off');
    await page.locator('#xmc-pill').click();
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-on'));
    assert.equal((await page.locator('#xmc-pill').innerText()).trim(), 'Turn Columns On');
    await page.locator('#xmc-pill').click();
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-on'));
  });
});

browserTest('loading keeps ahead of fast scrolling and the feed is never wiped', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    await e.ready(h.page);
    const r = await h.page.evaluate(async () => {
      const sleep = (ms) => new Promise((x) => setTimeout(x, ms));
      const sc = document.querySelector('.xmc-scroller');
      let prev = 0, wiped = false, blank = 0;
      for (let k = 0; k < 40; k++) {
        sc.scrollTop += 900; await sleep(250);
        const n = window.__xmc.view.cards.length;
        if (n < prev || window.__xmc.view.version < 0) wiped = true;
        prev = n;
        const base = sc.getBoundingClientRect().top - sc.scrollTop;
        const shortest = Math.min(...[...document.querySelectorAll('.xmc-col')].map((c) => c.getBoundingClientRect().bottom - base));
        if (shortest < sc.scrollTop + sc.clientHeight) blank++;
      }
      return { cards: prev, wiped, blank };
    });
    assert.ok(r.cards >= 100, `drew ${r.cards} cards`);
    assert.equal(r.wiped, false, 'the columns were wiped while scrolling');
    assert.equal(r.blank, 0, 'blank space showed under a column');
  }, 90000);
}, 90000);

browserTest('comments for several posts load one after another, and scrolling meanwhile does not wipe the columns', async (e) => {
  const h = await e.open('/home/', { settings: { v: 9, commentsIn: 'card' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const r = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((x) => setTimeout(x, ms));
      const cards = [...document.querySelectorAll('.xmc-card')].slice(0, 3);
      cards.forEach((c) => c.querySelector('[data-act="reply"]').click());
      const sc = document.querySelector('.xmc-scroller');
      const before = window.__xmc.view.cards.length; let wiped = false;
      for (let k = 0; k < 14; k++) { sc.scrollTop += 300; await sleep(60); if (window.__xmc.view.cards.length < before) wiped = true; }
      for (let i = 0; i < 160 && !cards.every((c) => c.querySelector('.xmc-ritem')); i++) await sleep(100);
      return { replies: cards.map((c) => c.querySelectorAll('.xmc-ritem').length), path: location.pathname, wiped, copy: !!document.getElementById('xmc-sidefreeze') };
    });
    assert.deepEqual(r.replies, [6, 6, 6]);
    // (the comments are shown the moment X answers; the hidden page steps back a moment later, so the address is waited for, not read at once)
    await page.waitForFunction(() => location.pathname === '/home/', null, { timeout: 5000 }).catch(() => {});
    assert.equal(await page.evaluate(() => location.pathname), '/home/', 'the page went back to the feed (it was at ' + r.path + ' when the last comments arrived)');
    assert.equal(r.wiped, false);
    await h.page.waitForFunction(() => !document.getElementById('xmc-sidefreeze'), null, { timeout: 5000 });
  });
});

browserTest('window resize: columns follow, and a fixed number gives way on a narrow window', async (e) => {
  const auto = await e.open('/home/', { width: 2000 });
  await checked(auto, async () => {
    await e.ready(auto.page);
    const cols = async () => auto.page.locator('.xmc-col').count();
    const wide = await cols();
    await auto.page.setViewportSize({ width: 1100, height: 900 });
    await auto.page.waitForFunction((n) => document.querySelectorAll('.xmc-col').length < n, wide);
    assert.equal(await cols(), 1);
  });
  const fixed = await e.open('/home/', { width: 2600, settings: { v: 8, cols: 5 } });
  await checked(fixed, async () => {
    await e.ready(fixed.page);
    const cols = () => fixed.page.locator('.xmc-col').count();
    const wide = await cols();
    await fixed.page.setViewportSize({ width: 1300, height: 900 });
    await fixed.page.waitForFunction((n) => document.querySelectorAll('.xmc-col').length < n, wide);
    assert.ok((await cols()) < wide, 'a fixed 5 squeezed into a narrow window');
    assert.equal(await fixed.page.evaluate(() => window.__xmc.settings.cols), 5, 'the number you chose is kept');
  });
});

browserTest('the right sidebar holds still when X moves its wrappers', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const r = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((x) => setTimeout(x, ms));
      const side = document.querySelector('[data-testid="sidebarColumn"]');
      const wrap = document.createElement('div'), inner = document.createElement('div'), box = document.createElement('div');
      box.style.height = '100px'; inner.append(box); wrap.append(inner); side.prepend(wrap);
      const top = () => Math.round(box.getBoundingClientRect().top - side.getBoundingClientRect().top);
      const out = {};
      await sleep(700);
      for (const [name, el, css] of [['relative', wrap, 'position:relative;top:300px'], ['margin', wrap, 'margin-top:400px'], ['fixed', inner, 'position:fixed;top:-5000px'], ['transform', inner, 'transform:translateY(-900px)'], ['sticky', inner, 'position:sticky;top:-700px']]) {
        wrap.style.cssText = ''; inner.style.cssText = ''; el.style.cssText = css; await sleep(80); out[name] = top();
      }
      return out;
    });
    for (const [k, v] of Object.entries(r)) assert.equal(v, 0, `${k} moved the sidebar's contents by ${v}px`);
  });
});

browserTest('Following: Popular / Recent switch works even when X closes its menu on the click', async (e) => {
  const h = await e.open('/menu/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const ids = () => page.evaluate(() => window.__xmc.view.cards.slice(0, 2).map((t) => Number(t.id)));
    await page.evaluate(() => { window.__strict = true; });
    await page.locator('.xmc-tabs button', { hasText: 'Following' }).click();
    await page.waitForTimeout(1200);
    await page.locator('.xmc-tabs button', { hasText: 'Following' }).click(); // already there: X opens its menu, ours takes over
    await page.locator('.xmc-menu button', { hasText: 'Popular' }).click();
    await page.waitForFunction(() => window.__xmc.view.cards.length && Number(window.__xmc.view.cards[0].id) >= 94000, null, { timeout: 15000 });
    assert.ok((await ids())[0] >= 94000, 'Popular feed shown');
    assert.ok((await page.evaluate(() => window.__strictClosed)) > 0, 'the test X did close its menu');
    await page.locator('.xmc-tabs button', { hasText: 'Following' }).click();
    await page.locator('.xmc-menu button', { hasText: 'Recent' }).click();
    await page.waitForFunction(() => window.__xmc.view.cards.length && Number(window.__xmc.view.cards[0].id) < 94000, null, { timeout: 5000 });
  });
});

browserTest('profile Videos / Photos buttons drive X\'s own switch', async (e) => {
  const h = await e.open('/user/media/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.locator('.xmc-showbtn').click();
    assert.deepEqual((await page.locator('.xmc-menu button').allInnerTexts()).map((x) => x.replace(/[\u2713\s]+/, '')), ['Videos', 'Photos']);
    await page.locator('.xmc-menu button', { hasText: 'Photos' }).click();
    await page.waitForFunction(() => window.__xmc.view.cards.length && Number(window.__xmc.view.cards[0].id) >= 99000, null, { timeout: 15000 });
    await page.waitForFunction(() => /Photos/.test((document.querySelector('.xmc-tabs .on') || {}).textContent || ''), null, { timeout: 5000 });
  });
});

browserTest('Grok sits beside Chat, and the open chat panel is cut out of the columns', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.querySelector('[data-xmc-grok]') && document.querySelector('[data-xmc-dm]'), null, { timeout: 8000 });
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => {
      const g = document.querySelector('[data-xmc-grok]').getBoundingClientRect(), c = document.querySelector('[data-xmc-dm]').getBoundingClientRect();
      return { left: g.right <= c.left, sameRow: Math.abs(g.bottom - c.bottom) <= 2 };
    });
    assert.deepEqual(r, { left: true, sameRow: true });
    await page.evaluate(() => { const d = document.getElementById('drawer'); d.style.width = '420px'; d.style.height = '520px'; const w = document.querySelector('[data-xmc-dm]'); w.style.width = '420px'; w.style.height = '520px'; });
    await page.waitForFunction(() => document.getElementById('xmc-root').style.clipPath, null, { timeout: 4000 });
  });
});

// X's Grok panel, open, is nearly as tall as the window and sits under #layers: it must be on top of the columns (and of the open post), not under them
browserTest('an open Grok panel is on top of the columns and of an open post', async (e) => {
  const h = await e.open('/home/', { height: 1100 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const drawer = () => page.evaluate(() => {
      const d = document.querySelector('#layers [data-testid="GrokDrawer"]');
      const r = d.getBoundingClientRect(), pts = [[0.5, 0.2], [0.5, 0.5], [0.5, 0.85]].map(([fx, fy]) => document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy));
      return { tall: Math.round(r.height), on: pts.map((el) => !!el && d.contains(el)) };
    });
    // (no hide setting: it is the open panel, with its own Grok label inside, as on X)
    await page.evaluate(() => {
      const w = document.createElement('div');
      w.innerHTML = '<div data-testid="GrokDrawer" style="position:fixed;right:0;top:16px;width:420px;height:calc(100vh - 32px);background:#111;color:#fff;padding:12px"><div aria-label="Grok" role="heading">Grok</div><p>what does this mean</p></div>';
      document.getElementById('layers').append(w.firstChild);
    });
    await page.waitForFunction(() => document.querySelector('#layers [data-testid="GrokDrawer"]').matches('[data-xmc-grok]'), null, { timeout: 1500 }); // (found at once, not at the next slow pass)
    await page.waitForTimeout(900); // (a pass of the columns' own timer)
    let r = await drawer();
    assert.ok(r.tall > 820, 'the panel is taller than the old size cap: ' + r.tall);
    assert.deepEqual(r.on, [true, true, true], 'the columns are not painted over the open panel');
    await page.locator('.xmc-card').first().click(); // the post's panel opens over the columns
    await page.waitForSelector('.xmc-view', { timeout: 8000 });
    await page.waitForTimeout(1500);
    r = await drawer();
    assert.deepEqual(r.on, [true, true, true], 'nor the open post');
    await page.evaluate(() => document.querySelector('#layers [data-testid="GrokDrawer"]').remove());
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('xmc-drawer-up') || getComputedStyle(document.getElementById('layers')).zIndex === '40'), false, 'the lift is gone with the panel');
  });
});

browserTest('an open panel kept in X\'s own page (not under #layers) is on top too', async (e) => {
  const h = await e.open('/home/', { height: 1100 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.querySelector('[data-xmc-grok]') && document.querySelector('[data-xmc-dm]'), null, { timeout: 8000 });
    await page.evaluate(() => { const d = document.getElementById('drawer'); d.style.cssText = 'position:fixed;right:0;top:16px;width:420px;height:calc(100vh - 32px);background:#111;display:block'; d.querySelectorAll('[data-xmc-dm], [data-xmc-grok]').forEach((w) => { w.style.height = '120px'; }); });
    await page.waitForFunction(() => document.getElementById('drawer').hasAttribute('data-xmc-up'), null, { timeout: 4000 });
    const on = await page.evaluate(() => { const r = document.getElementById('drawer').getBoundingClientRect(); return [0.3, 0.6, 0.9].map((fy) => document.elementFromPoint(r.left + 380, r.top + r.height * fy) === document.getElementById('drawer')); });
    assert.deepEqual(on, [true, true, true]);
  });
});

// ---- going through posts without stopping (0.36.0) ----
// (the stand-in's home feed: post 90000 - k, of kind k % 8: text, photo, three photos, video, GIF, repost, quote, long note; this browser can't decode the test videos, so play() is stood in for)
const openPostText = (page) => page.evaluate(() => { const v = document.querySelector('.xmc-view:not(.xmc-out)') || document.querySelector('.xmc-view'); return v ? v.innerText : ''; }); // (the open one, not one still fading out after Esc)
const openPostId = async (page) => { const m = /(?:tweet|number) (\d+)\b/.exec(await openPostText(page)); return m ? m[1] : ''; };
const standInPlay = (page) => page.evaluate(() => { window.__plays = []; HTMLMediaElement.prototype.play = function () { if (this.dataset.video) window.__plays.push({ muted: this.muted, loop: this.loop, video: this.dataset.video }); return Promise.resolve(); }; });
// (the card of that post itself, picked by its id: a card that quotes it has its words too, and is sometimes drawn first)
const openCard = async (page, id) => {
  const mine = await page.evaluate((i) => { for (const c of document.querySelectorAll('[data-xmc-pick]')) c.removeAttribute('data-xmc-pick'); const t = window.__xmc.view.cards.find((x) => String(x.id) === String(i) && x.el && x.el.isConnected); if (t) t.el.setAttribute('data-xmc-pick', '1'); return !!t; }, id);
  await (mine ? page.locator('.xmc-card[data-xmc-pick] .xmc-text').first() : page.locator('.xmc-card', { hasText: 'tweet ' + id + ' kind' }).first().locator('.xmc-text')).click();
  await page.waitForSelector('.xmc-view:not(.xmc-out)', { timeout: 8000 });
};

browserTest('stepping through posts skips the ones already read when asked, and not otherwise', async (e) => {
  for (const skip of [true, false]) {
    const h = await e.open('/home/', { settings: { skipSeen: skip }, seen: ['89999', '89998'] });
    await checked(h, async () => {
      const { page } = h;
      await e.ready(page);
      await openCard(page, '90000');
      await page.keyboard.press('Shift+ArrowRight');
      await page.waitForFunction((want) => { const v = document.querySelector('.xmc-view'); return v && v.innerText.includes('tweet ' + want + ' kind'); }, skip ? '89997' : '89999', { timeout: 4000 });
      await page.keyboard.press('Shift+ArrowLeft');
      await page.waitForFunction((want) => document.querySelector('.xmc-view .xmc-vpanel').innerText.includes('tweet ' + want + ' kind'), skip ? '89998' : '90000', { timeout: 4000 }); // (the way back is the one before, read or not)
    });
    await h.close();
  }
});

browserTest('a read post is counted when it has been in the panel, though its card is out of view', async (e) => {
  const h = await e.open('/home/', { settings: { skipSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await openCard(page, '90000');
    await page.waitForTimeout(1200);
    await page.keyboard.press('Shift+ArrowRight');
    await page.waitForTimeout(1200);
    await page.keyboard.press('Shift+ArrowLeft');
    await page.waitForFunction(() => document.querySelector('.xmc-view .xmc-vpanel').innerText.includes('tweet 90000 kind'), null, { timeout: 4000 });
    await page.keyboard.press('Shift+ArrowLeft'); // (nothing before the first)
    // forward again from 90000: 89999 was read in the panel a moment ago, so the walk passes it
    await page.keyboard.press('Shift+ArrowRight');
    await page.waitForFunction(() => document.querySelector('.xmc-view .xmc-vpanel').innerText.includes('tweet 89998 kind'), null, { timeout: 4000 });
  });
});

browserTest('the post after the open one is made ready: its comments are fetched (when it has any) after a moment, its pictures at once', async (e) => {
  const h = await e.open('/home/', { settings: { skipSeen: true }, seen: ['89999'] }); // (89999 has no replies; the one after it, 89998, has six)
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { window.__imgs = []; const D = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'); Object.defineProperty(HTMLImageElement.prototype, 'src', { configurable: true, get: D.get, set(v) { if (!this.isConnected) window.__imgs.push(String(v)); D.set.call(this, v); } }); });
    await openCard(page, '90000');
    await page.waitForFunction(() => window.__xmc.state.details.has('89998'), null, { timeout: 25000 });
    assert.equal(await page.evaluate(() => window.__xmc.state.details.has('89999')), false, 'not the one it will skip, nor one with nothing to fetch');
    assert.ok(await page.evaluate(() => window.__imgs.some((u) => /name=large/.test(u))), 'a picture of what comes next was asked for');
  });
});

browserTest('with the setting off, nothing is fetched ahead', async (e) => {
  const h = await e.open('/home/', { settings: { prefetchNext: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await openCard(page, '90000');
    await page.waitForFunction(() => window.__xmc.state.details.has('90000'), null, { timeout: 25000 }); // (its own comments)
    await page.waitForTimeout(3500);
    assert.equal(await page.evaluate(() => window.__xmc.state.details.size), 1);
  });
});

browserTest('a video in the panel plays at once when asked (muted, or with the sound as it was left), loops, and goes on to the next post when it ends', async (e) => {
  const run = async (settings, then) => {
    const h = await e.open('/home/', { settings, seen: ['89996'] });
    await checked(h, async () => {
      const { page } = h;
      await e.ready(page);
      await standInPlay(page);
      await openCard(page, '89997');
      await then(page);
    });
    await h.close();
  };
  await run({ panelVideo: 'off' }, async (page) => {
    await page.waitForTimeout(600);
    assert.deepEqual(await page.evaluate(() => window.__plays), [], 'by default it waits to be pressed');
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-view video[data-video]').loop), false);
  });
  await run({ panelVideo: 'muted', videoEnd: 'loop' }, async (page) => {
    await page.waitForFunction(() => window.__plays.length === 1, null, { timeout: 4000 });
    assert.deepEqual(await page.evaluate(() => window.__plays[0]), { muted: true, loop: true, video: '1' });
  });
  await run({ panelVideo: 'sound', videoEnd: 'next', skipSeen: true }, async (page) => {
    await page.waitForFunction(() => window.__plays.length === 1, null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => window.__plays[0].muted), false, 'with the sound as it was left (not muted)');
    assert.equal(await openPostId(page), '89997');
    await page.evaluate(() => document.querySelector('.xmc-view video[data-video]').dispatchEvent(new Event('ended')));
    await page.waitForFunction(() => /tweet 89994 kind/.test(document.querySelector('.xmc-view .xmc-vpanel').innerText), null, { timeout: 4000 }); // (89996 was read; reposts are not shown on Home by default, so the quote after it is next)
  });
  await run({ panelVideo: 'sound', videoEnd: 'stop' }, async (page) => {
    await page.waitForFunction(() => window.__plays.length === 1, null, { timeout: 4000 });
    await page.evaluate(() => document.querySelector('.xmc-view video[data-video]').dispatchEvent(new Event('ended')));
    await page.waitForTimeout(800);
    assert.equal(await openPostId(page), '89997', 'it stops at the end');
  });
  await run({ panelVideo: 'off', videoEnd: 'next' }, async (page) => {
    await page.waitForSelector('textarea.xmc-cbox', { timeout: 8000 });
    await page.locator('textarea.xmc-cbox').fill('half a thought');
    await page.evaluate(() => document.querySelector('.xmc-view video[data-video]').dispatchEvent(new Event('ended')));
    await page.waitForTimeout(800);
    assert.equal(await openPostId(page), '89997', 'what is being typed is not walked away from');
  });
});

browserTest('a muted video goes round again (in the feed and in the panel, unless the end is for going on to the next post), and one with its sound on plays once', async (e) => {
  const h = await e.open('/home/', { settings: { autoplayVideo: 'muted', seen: 'off' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-card video', { timeout: 8000, state: 'attached' }); // (a clip not yet played is not drawn: its still stands in)
    const state = () => page.evaluate(() => { const v = document.querySelector('.xmc-card video[data-video]'); return { muted: v.muted, loop: v.loop }; });
    assert.deepEqual(await state(), { muted: true, loop: true }, 'it autoplays muted, and loops');
    await page.evaluate(() => { document.querySelector('.xmc-card video[data-video]').muted = false; });
    await page.waitForFunction(() => { const v = document.querySelector('.xmc-card video[data-video]'); return !v.muted && !v.loop; }, null, { timeout: 3000 });
    await page.evaluate(() => { document.querySelector('.xmc-card video[data-video]').muted = true; });
    await page.waitForFunction(() => { const v = document.querySelector('.xmc-card video[data-video]'); return v.muted && v.loop; }, null, { timeout: 3000 });
  });
  const run = async (settings, then) => {
    const p = await e.open('/home/', { settings, seen: ['89996'] });
    await checked(p, async () => {
      const { page } = p;
      await standInPlay(page); // (the browser here cannot decode the stand-in's video: a play that is refused would leave it muted)
      await e.ready(page);
      await openCard(page, '89997');
      await page.waitForSelector('.xmc-view video[data-video]', { timeout: 8000 });
      await then(page);
    });
    await p.close();
  };
  const loop = (page) => page.evaluate(() => document.querySelector('.xmc-view video[data-video]').loop);
  await run({ panelVideo: 'muted', videoEnd: 'stop' }, async (page) => { assert.equal(await loop(page), true, 'muted, and the end is to stop: it goes round'); });
  await run({ panelVideo: 'muted', videoEnd: 'next' }, async (page) => { assert.equal(await loop(page), false, 'muted, but the end is for the next post: it does not hold that back'); });
  await run({ panelVideo: 'sound', videoEnd: 'stop' }, async (page) => {
    await page.waitForFunction(() => !document.querySelector('.xmc-view video[data-video]').muted, null, { timeout: 4000 });
    assert.equal(await loop(page), false, 'with its sound on it plays once');
    await page.evaluate(() => { document.querySelector('.xmc-view video[data-video]').muted = true; });
    await page.waitForFunction(() => document.querySelector('.xmc-view video[data-video]').loop, null, { timeout: 3000 });
  });
}, 90000);

browserTest('the columns follow the panel, so the feed goes on drawing and loading ahead of someone stepping through post after post', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await openCard(page, '90000');
    const first = await page.evaluate(() => window.__xmc.view.cards.length);
    for (let k = 0; k < 50; k++) { // (a press at the end of what is loaded waits for more and then steps, without another press)
      const was = await openPostId(page);
      await page.keyboard.press('Shift+ArrowRight');
      await page.waitForFunction((id) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] !== id; }, was, { timeout: 12000 }).catch(() => { throw new Error('held up at step ' + k + ' (' + first + ' were drawn to begin with)'); });
    }
    const r = await page.evaluate(() => {
      const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText), id = m && m[1];
      const i = window.__xmc.view.cards.findIndex((c) => c.id === id);
      const sc = document.querySelector('.xmc-scroller'), el = window.__xmc.view.cards[i].el, b = sc.getBoundingClientRect(), r = el.getBoundingClientRect();
      return { i, n: window.__xmc.view.cards.length, top: sc.scrollTop, inView: r.bottom > b.top && r.top < b.bottom };
    });
    assert.ok(r.i >= 45 && r.n > first, 'it got through ' + r.i + ' posts of ' + r.n + ' drawn (' + first + ' to begin with)');
    assert.ok(r.top > 0 && r.inView, 'the post you are on is in view behind the panel: ' + JSON.stringify(r));
  });
}, 150000);

// ---- the comment box's tools (0.37.0): pictures, emoji, and a GIF through X's own box ----
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const pic = (name, type = 'image/png', buffer = PNG) => ({ name, mimeType: type, buffer });
async function openBox(e, settings) {
  const h = await e.open('/home/', { settings });
  const { page } = h;
  await e.ready(page);
  await openCard(page, '90000');
  await page.waitForSelector('textarea.xmc-cbox', { timeout: 20000 });
  return h;
}
async function chooseFiles(page, files) {
  const chooser = page.waitForEvent('filechooser', { timeout: 10000 });
  chooser.catch(() => {}); // (reported below, with what the page looked like)
  try { await page.locator('.xmc-view .xmc-cimg').click({ timeout: 8000 }); } catch (err) { throw new Error('the picture button could not be pressed: ' + err.message.split('\n')[0] + ' | ' + JSON.stringify(await page.evaluate(() => ({ view: !!document.querySelector('.xmc-view'), viewOut: !!document.querySelector('.xmc-view.xmc-out'), picker: !!document.querySelector('.xmc-emoji'), active: (document.activeElement && (document.activeElement.className || document.activeElement.tagName)) || null })))); }
  try { await (await chooser).setFiles(files); } catch (err) { throw new Error('no file chooser after the press: ' + JSON.stringify(await page.evaluate(() => ({ view: !!document.querySelector('.xmc-view'), picker: !!document.querySelector('.xmc-emoji'), input: !!document.querySelector('.xmc-view .xmc-cfile'), active: (document.activeElement && (document.activeElement.className || document.activeElement.tagName)) || null })))); }
}

browserTest('the comment box has Picture, GIF and Emoji buttons, and nothing under them is made until one is pressed', async (e) => {
  const h = await openBox(e);
  await checked(h, async () => {
    const { page } = h;
    assert.deepEqual(await page.locator('.xmc-view .xmc-ctool').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label'))), ['Add pictures, a GIF or a video', 'GIF: opens X’s own reply box with your words', 'Emoji']);
    assert.equal(await page.locator('.xmc-view .xmc-emoji, .xmc-view .xmc-cfile, .xmc-view .xmc-cstrip:not([hidden])').count(), 0, 'no picker, no file input, no strip yet');
    assert.equal(await page.locator('.xmc-view .xmc-csend').isDisabled(), true, 'nothing to send');
  });
});

browserTest('emoji: the picker puts one where the cursor is, stays open for more, takes the keys itself and closes on Esc without closing the post', async (e) => {
  const h = await openBox(e);
  await checked(h, async () => {
    const { page } = h;
    const box = page.locator('.xmc-view textarea.xmc-cbox');
    await box.fill('hello world');
    await box.evaluate((b) => { b.focus(); b.setSelectionRange(5, 5); });
    await page.locator('.xmc-view .xmc-cemo').click();
    await page.waitForSelector('.xmc-view .xmc-emoji .xmc-emo');
    await page.locator('.xmc-view .xmc-emo').first().click();
    const first = await page.locator('.xmc-view .xmc-emo').first().innerText();
    assert.equal(await box.inputValue(), 'hello' + first + ' world', 'at the cursor');
    assert.equal(await page.locator('.xmc-view .xmc-emoji').count(), 1, 'still open');
    assert.equal(await page.locator('.xmc-view .xmc-csend').isDisabled(), false);
    const at = await openPostId(page);
    await page.keyboard.press('ArrowRight'); // moves over the emoji, not on to the next post
    await page.keyboard.press('a'); // and a letter is not "like"
    assert.equal(await openPostId(page), at);
    assert.equal(await page.evaluate(() => (window.__actions || []).filter((x) => /^liked/.test(x)).length), 0);
    await page.locator('.xmc-view .xmc-etab').nth(1).click(); // another set
    assert.notEqual(await page.locator('.xmc-view .xmc-emo').first().innerText(), first);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.xmc-view .xmc-emoji').count(), 0, 'closed');
    assert.equal(await page.locator('.xmc-view').count(), 1, 'the post is still open');
    assert.equal(await page.evaluate(() => document.activeElement.className), 'xmc-ctool xmc-cemo', 'back on the button');
    await page.locator('.xmc-view .xmc-cemo').click(); // and the one just used comes first next time
    assert.equal(await page.locator('.xmc-view .xmc-etab').first().getAttribute('aria-label'), 'Recent');
  });
});

browserTest('pictures: chosen, shown, removable, kept to four (or one GIF or video), sent through X\'s own file input with the words, and sendable with no words', async (e) => {
  const h = await openBox(e);
  await checked(h, async () => {
    const { page } = h;
    await chooseFiles(page, [pic('a.png'), pic('b.png'), pic('c.jpg', 'image/jpeg')]);
    assert.equal(await page.locator('.xmc-view .xmc-cthumb').count(), 3);
    assert.equal(await page.locator('.xmc-view .xmc-csend').isDisabled(), false, 'pictures alone are enough');
    await chooseFiles(page, [pic('d.png'), pic('e.png')]);
    assert.equal(await page.locator('.xmc-view .xmc-cthumb').count(), 4, 'four at most');
    assert.match(await page.locator('.xmc-view .xmc-cnote').innerText(), /Four pictures at most/);
    await chooseFiles(page, [pic('g.gif', 'image/gif')]);
    assert.match(await page.locator('.xmc-view .xmc-cnote').innerText(), /goes alone/);
    await page.locator('.xmc-view .xmc-cx').nth(3).click();
    await page.locator('.xmc-view .xmc-cx').nth(2).click();
    assert.equal(await page.locator('.xmc-view .xmc-cthumb').count(), 2);
    await page.locator('.xmc-view textarea.xmc-cbox').fill('look at this');
    await page.locator('.xmc-view .xmc-csend').click();
    await page.waitForFunction(() => (window.__replies || []).length === 1, null, { timeout: 30000 });
    const sent = await page.evaluate(() => window.__replies[0]);
    assert.equal(sent.to, '90000'); assert.equal(sent.text, 'look at this');
    assert.deepEqual(sent.files.map((f) => f.split(':')[0]), ['a.png', 'b.png'], 'X\'s box got the two that were left, in order');
    assert.equal(sent.files[0].split(':')[1], String(PNG.length), 'the bytes, not just the name');
    await page.waitForFunction(() => document.querySelectorAll('.xmc-view .xmc-cthumb').length === 0, null, { timeout: 8000 });
    // pictures and no words
    await page.waitForSelector('.xmc-view textarea.xmc-cbox');
    await chooseFiles(page, [pic('only.png')]);
    await page.locator('.xmc-view .xmc-csend').click();
    await page.waitForFunction(() => (window.__replies || []).length === 2, null, { timeout: 30000 });
    assert.deepEqual(await page.evaluate(() => ({ text: window.__replies[1].text, n: window.__replies[1].files.length })), { text: '', n: 1 });
  });
}, 120000);

browserTest('the reply waits for X to have taken the pictures (its Reply button comes on only then)', async (e) => {
  const h = await openBox(e);
  await checked(h, async () => {
    const { page } = h;
    await page.evaluate(() => { window.__uploadMs = 2500; });
    await chooseFiles(page, [pic('slow.png')]);
    await page.locator('.xmc-view .xmc-csend').click();
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => (window.__replies || []).length), 0, 'not sent while "uploading"');
    await page.waitForFunction(() => (window.__replies || []).length === 1, null, { timeout: 30000 });
    assert.equal(await page.evaluate(() => window.__replies[0].files.length), 1);
  });
}, 90000);

browserTest('a picture pasted into the box is attached; a file of another kind is refused with a reason', async (e) => {
  const h = await openBox(e);
  await checked(h, async () => {
    const { page } = h;
    await page.locator('.xmc-view textarea.xmc-cbox').evaluate((b, bytes) => {
      const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array(bytes)], 'pasted.png', { type: 'image/png' }));
      b.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, [...PNG]);
    assert.equal(await page.locator('.xmc-view .xmc-cthumb').count(), 1);
    await chooseFiles(page, [{ name: 'doc.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') }]);
    assert.equal(await page.locator('.xmc-view .xmc-cthumb').count(), 1);
    assert.match(await page.locator('.xmc-view .xmc-cnote').innerText(), /can.t be attached/);
  });
});

browserTest('the GIF button opens X\'s own reply box for this post in a new tab, with the words so far', async (e) => {
  const h = await openBox(e);
  await checked(h, async () => {
    const { page } = h;
    await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    await page.locator('.xmc-view textarea.xmc-cbox').fill('this & that');
    await page.locator('.xmc-view .xmc-cgif').click();
    const u = new URL(await page.evaluate(() => window.__opened[0]));
    assert.equal(u.pathname, '/intent/post');
    assert.equal(u.searchParams.get('in_reply_to'), '90000');
    assert.equal(u.searchParams.get('text'), 'this & that');
    assert.equal(await page.locator('.xmc-view textarea.xmc-cbox').inputValue(), 'this & that', 'what was written is still there');
  });
});

browserTest('the arrows to the next and previous post sit beside the panel, level with its middle, and work from the very first post', async (e) => {
  const h = await e.open('/home/', { width: 2600, height: 1000 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.locator('.xmc-card').first().locator('.xmc-text').click(); // the first post
    await page.waitForSelector('.xmc-view .xmc-vnav.next');
    await page.waitForTimeout(600); // (the panel grows out of the card: measured once it has)
    const geo = () => page.evaluate(() => {
      const r = (q) => { const b = document.querySelector(q); if (!b || b.hidden || getComputedStyle(b).display === 'none') return null; const x = b.getBoundingClientRect(); return { l: x.left, r: x.right, t: x.top, b: x.bottom }; };
      const nx = document.querySelector('.xmc-vnav.next'), at = nx.getBoundingClientRect();
      const top = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
      return { panel: r('.xmc-vpanel'), prev: r('.xmc-vnav.prev'), next: r('.xmc-vnav.next'), nextHit: nx === top || nx.contains(top), vw: innerWidth };
    });
    let g = await geo();
    assert.equal(g.prev, null, 'nothing before the first post');
    assert.ok(g.next.l >= g.panel.r + 8 && g.next.l - g.panel.r <= 40, 'next is just outside the panel: ' + JSON.stringify(g));
    assert.ok(Math.abs((g.next.t + g.next.b) / 2 - (g.panel.t + g.panel.b) / 2) <= 6, 'level with the middle of the panel');
    assert.equal(g.nextHit, true, 'nothing covers it');
    const first = await openPostId(page);
    await page.locator('.xmc-vnav.next').click();
    await page.waitForFunction((id) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] !== id; }, first, { timeout: 5000 });
    g = await geo();
    assert.ok(g.prev && g.panel.l - g.prev.r >= 8 && g.panel.l - g.prev.r <= 40, 'previous is just outside the panel on the other side: ' + JSON.stringify(g));
    await page.locator('.xmc-vnav.prev').click();
    await page.waitForFunction((id) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] === id; }, first, { timeout: 5000 });
    // a window with no room beside the panel: the arrows are over its edges, on screen
    await page.setViewportSize({ width: 900, height: 900 });
    await page.waitForTimeout(400);
    g = await geo();
    assert.ok(g.next && g.next.r <= g.vw && g.next.l >= 0, 'on screen: ' + JSON.stringify(g));
  });
}, 90000);

browserTest('the arrows follow the feed: one that was off because there was nothing after the post comes on when posts are drawn, and a step with nowhere to go says so in the trace', async (e) => {
  const h = await e.open('/home/', { width: 2000, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await openCard(page, '90000');
    await page.waitForTimeout(500);
    // take away everything after the open post and say the feed has no more: no next arrow
    await page.evaluate(() => {
      const x = window.__xmc, f = x.state.feeds.get(x.view.feedKey);
      f.exhausted = true; x.view.upto = f.items.length; window.__kept = x.view.cards.splice(1); window.__f = f; // (all drawn, nothing more to draw or load)
    });
    await page.waitForFunction(() => document.querySelector('.xmc-vnav.next').hidden, null, { timeout: 3000 });
    await page.keyboard.press('Shift+ArrowRight'); // and the key has nowhere to go
    await page.waitForFunction(() => window.__xmc.diagnostics().includes('nowhere to go 1'), null, { timeout: 3000 });
    // the posts are there again (drawn as the feed grew)
    await page.evaluate(() => { const x = window.__xmc; x.view.cards.push(...window.__kept); window.__f.exhausted = false; });
    await page.waitForFunction(() => !document.querySelector('.xmc-vnav.next').hidden, null, { timeout: 3000 });
    const at = await openPostId(page);
    await page.locator('.xmc-vnav.next').click();
    await page.waitForFunction((id) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] !== id; }, at, { timeout: 5000 });
  });
});

browserTest('the arrows step through posts when a video in the panel has the focus (after pressing on it to play)', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await openCard(page, '89997'); // a post with a video
    await page.waitForSelector('.xmc-view video[data-video]');
    await page.evaluate(() => document.querySelector('.xmc-view video[data-video]').focus());
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'VIDEO');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => !/(?:tweet|number) 89997\b/.test(document.querySelector('.xmc-view .xmc-vpanel').innerText), null, { timeout: 4000 });
  });
});

browserTest('Back closes a full-size picture and nothing behind it moves (from the columns, and from the panel); Esc takes its history entry away', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const lbOpen = () => page.evaluate(() => !!document.getElementById('xmc-lightbox'));
    const state = () => page.evaluate(() => JSON.stringify(history.state || null));
    // from the columns
    await page.locator('.xmc-card', { hasText: 'tweet 89991 kind' }).first().locator('[data-lb]').first().click();
    await page.waitForSelector('#xmc-lightbox');
    await page.waitForFunction(() => history.state && history.state.xmcLb, null, { timeout: 15000 }); // (at once, or the moment a background visit that was running has ended)
    await page.goBack();
    await page.waitForFunction(() => !document.getElementById('xmc-lightbox'), null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => location.pathname), '/home/', 'the page behind did not move');
    assert.equal(await page.evaluate(() => !!document.querySelector('.xmc-view:not(.xmc-out)')), false);
    await page.goForward(); // Forward onto the entry that is left: nothing shows, and it is tidied away
    await page.waitForFunction(() => !(history.state && history.state.xmcLb), null, { timeout: 15000 });
    assert.equal(await lbOpen(), false);
    // Esc
    await page.locator('.xmc-card', { hasText: 'tweet 89991 kind' }).first().locator('[data-lb]').first().click();
    await page.waitForSelector('#xmc-lightbox');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('xmc-lightbox') && !(history.state && history.state.xmcLb), null, { timeout: 5000 });
    // from the panel
    await page.locator('.xmc-card', { hasText: 'tweet 89991 kind' }).first().locator('.xmc-text').click();
    await page.waitForSelector('.xmc-view .xmc-vm img[data-lb]');
    await page.waitForFunction(() => history.state && history.state.xmcView, null, { timeout: 15000 });
    await page.locator('.xmc-view img[data-lb]').first().click();
    await page.waitForSelector('#xmc-lightbox');
    await page.waitForFunction(() => history.state && history.state.xmcLb, null, { timeout: 15000 });
    await page.goBack();
    await page.waitForFunction(() => !document.getElementById('xmc-lightbox'), null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => !!document.querySelector('.xmc-view:not(.xmc-out)')), true, 'the panel is still there');
    assert.equal(await page.evaluate(() => location.pathname), '/home/');
    await page.goBack(); // and the next Back is the panel's, as before
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'), null, { timeout: 6000 });
    assert.equal(await page.evaluate(() => location.pathname), '/home/');
  });
}, 90000);

browserTest('X\'s own video players get a sound button at their top (X\'s own is under the bar that comes up when you point at the video); it sets the sound on the video, and a GIF gets none', async (e) => {
  const h = await e.open('/user/status/90001/');
  await checked(h, async () => {
    const { page } = h;
    await page.waitForFunction(() => document.querySelectorAll('.xmc-nat').length === 7, null, { timeout: 15000 });
    await page.evaluate(() => {
      const art = document.querySelector('article[data-testid="tweet"]');
      const mk = (id, loop) => { const d = document.createElement('div'); d.setAttribute('data-testid', 'videoPlayer'); d.id = id; d.style.cssText = 'position:relative;width:300px;height:180px;background:#222'; const v = document.createElement('video'); v.muted = true; v.loop = loop; v.style.cssText = 'width:100%;height:100%'; d.append(v); art.append(d); };
      mk('vp1', false); mk('gif1', true);
    });
    await page.waitForFunction(() => !!document.querySelector('#vp1 > .xmc-nat-snd'), null, { timeout: 8000 });
    assert.equal(await page.locator('#gif1 .xmc-nat-snd').count(), 0, 'a GIF has no sound button');
    const st = () => page.evaluate(() => { const v = document.querySelector('#vp1 video'), b = document.querySelector('#vp1 .xmc-nat-snd'); const r = b.getBoundingClientRect(), p = document.getElementById('vp1').getBoundingClientRect(); return { muted: v.muted, on: b.classList.contains('on'), atTop: r.top - p.top < 20, atRight: p.right - r.right < 20 }; });
    let x = await st();
    assert.deepEqual([x.muted, x.on, x.atTop, x.atRight], [true, false, true, true], 'muted, shown at the top right of the player: ' + JSON.stringify(x));
    await page.locator('#vp1 .xmc-nat-snd').click();
    x = await st();
    assert.deepEqual([x.muted, x.on], [false, true], 'a press turns the sound on');
    await page.evaluate(() => { document.querySelector('#vp1 video').muted = true; }); // (X's own button, or the video's, muting it: the button follows, when the video's event comes)
    await page.waitForFunction(() => !document.querySelector('#vp1 .xmc-nat-snd').classList.contains('on'), null, { timeout: 3000 });
    await page.locator('#vp1 .xmc-nat-snd').click(); // and the press after that unmutes again
    assert.equal((await st()).muted, false, 'pressed again: sound on');
    await page.waitForTimeout(800);
    assert.equal(await page.locator('#vp1 .xmc-nat-snd').count(), 1, 'one button, however often the page is looked at');
  });
}, 60000);

browserTest('X\'s own full-size viewer gets Download and Copy link in its row of buttons, and the download is of the picture on show', async (e) => {
  const h = await e.open('/user/status/90001/');
  await checked(h, async () => {
    const { page } = h;
    await page.waitForFunction(() => document.querySelectorAll('.xmc-nat').length === 7, null, { timeout: 15000 });
    await page.evaluate(() => { // X's viewer: a route over the page, a dialog in #layers with its own row of buttons
      history.pushState({}, '', '/user/status/90001/photo/1');
      document.getElementById('layers').innerHTML = '<div role="dialog" aria-modal="true" id="fakeviewer"><div role="group"><button data-testid="reply">r</button><button data-testid="like">l</button></div></div>';
    });
    await page.waitForFunction(() => document.querySelectorAll('#fakeviewer .xmc-nat').length === 1, null, { timeout: 10000 });
    assert.equal(await page.locator('#fakeviewer .xmc-nat .dl').getAttribute('title'), 'Download this picture or video');
    assert.equal(await page.locator('#fakeviewer .xmc-nat .dl').isVisible(), true);
    await page.locator('#fakeviewer .xmc-nat .dl').click();
    await page.waitForFunction(() => /Downloading/.test((document.getElementById('xmc-toast') || {}).textContent || ''), null, { timeout: 8000 });
    assert.ok(await page.evaluate(() => [...window.__xmc.downloads()].length >= 1), 'recorded as downloaded');
    // not on a viewer's address: nothing is added to a group that is not a post's
    await page.evaluate(() => { history.pushState({}, '', '/user/status/90001/'); document.getElementById('layers').innerHTML = '<div role="dialog" aria-modal="true" id="other"><div role="group"><button data-testid="reply">r</button></div></div>'; });
    await page.waitForTimeout(1200);
    assert.equal(await page.locator('#other .xmc-nat').count(), 0);
  });
});

browserTest('the download key works on a video in the browser\'s own full screen (nothing of ours shows there)', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { const v = document.querySelector('.xmc-card video[data-video]'); Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => v }); });
    await page.keyboard.press('e');
    await page.waitForFunction(() => /Downloading/.test((document.getElementById('xmc-toast') || {}).textContent || ''), null, { timeout: 8000 });
  });
});

// ---- the permission for x.com (0.38.0): a banner while it is missing, and the button that asks for it ----
// (a stand-in for the extension API the settings page uses, in memory: `granted` and `answer` say what the browser has and what it will say to a request)
const fakeExt = (granted, answer, openTabs) => ({ granted, answer, openTabs });
const installFakeExt = (c) => {
  const mem = {}; const w = window; w.__perm = { granted: c.granted, requested: 0, reloaded: [], created: [] };
  w.browser = { runtime: { id: 'test', getManifest: () => ({ version: '9.9.9' }), openOptionsPage: async () => {} },
    storage: { local: { get: async (k) => (typeof k === 'string' ? { [k]: mem[k] } : { ...mem }), set: async (o) => { Object.assign(mem, o); }, remove: async () => {} }, onChanged: { addListener() {} } },
    permissions: { contains: async () => w.__perm.granted, request: async () => { w.__perm.requested++; if (c.answer) w.__perm.granted = true; return c.answer; }, onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
    tabs: { query: async (q) => (q && q.url ? c.openTabs.map((id) => ({ id, url: 'https://x.com/home' })) : []), get: async () => ({ id: 1, url: 'about:blank' }), reload: async (id) => { w.__perm.reloaded.push(id); }, create: async (o) => { w.__perm.created.push(o.url); }, sendMessage: async () => null } };
};
const openWithFake = (e, cfg, path = '/ext/options.html?welcome=1') => e.open(path, { init: `(${installFakeExt.toString()})(${JSON.stringify(cfg)})` });

browserTest('without access to x.com a banner says so at the top of the settings page and its button asks; allowed, it reloads the x.com tabs and says what is next', async (e) => {
  const t = await openWithFake(e, fakeExt(false, true, [11, 12]), '/ext/options.html');
  await checked(t, async () => {
    const { page } = t;
    await page.waitForSelector('#access:not([hidden])', { timeout: 8000 });
    assert.match(await page.locator('#access').innerText(), /Not running yet/);
    assert.match(await page.locator('#access').innerText(), /permission to run on x\.com\.$/m);
    assert.doesNotMatch(await page.locator('#access').innerText(), /separately|Until you allow/, 'one plain sentence');
    assert.equal(await page.locator('#here').isHidden(), true, 'the same words are not said twice');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('access')).position), 'sticky', 'it stays at the top');
    await page.locator('#access button').click();
    await page.waitForFunction(() => /Allowed/.test(document.getElementById('access').innerText), null, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => ({ asked: window.__perm.requested, reloaded: window.__perm.reloaded })), { asked: 1, reloaded: [11, 12] });
    assert.match(await page.locator('#access').innerText(), /tabs were reloaded/);
    assert.equal(await page.locator('#access').evaluate((el) => el.classList.contains('ok')), true);
  });
  const none = await openWithFake(e, fakeExt(false, true, []), '/ext/options.html');
  await checked(none, async () => {
    const { page } = none;
    await page.waitForSelector('#access button');
    await page.locator('#access button').click();
    await page.waitForFunction(() => /Allowed/.test(document.getElementById('access').innerText), null, { timeout: 5000 });
    await page.locator('#access button', { hasText: 'Open x.com' }).click();
    assert.deepEqual(await page.evaluate(() => window.__perm.created), ['https://x.com/home'], 'with no tab open it offers to open one');
  });
  const no = await openWithFake(e, fakeExt(false, false, [11]), '/ext/options.html');
  await checked(no, async () => {
    const { page } = no;
    await page.waitForSelector('#access button');
    await page.locator('#access button').click();
    await page.waitForFunction(() => /Not allowed yet/.test(document.getElementById('access').innerText), null, { timeout: 5000 });
    assert.equal(await page.locator('#access button').count(), 1, 'it can be asked again');
    assert.deepEqual(await page.evaluate(() => window.__perm.reloaded), [], 'nothing reloaded');
  });
  const yes = await openWithFake(e, fakeExt(true, true, []), '/ext/options.html');
  await checked(yes, async () => {
    const { page } = yes;
    await page.waitForSelector('#opt-enabled');
    await page.waitForTimeout(800);
    assert.equal(await page.locator('#access').isHidden(), true, 'nothing to say when it is allowed');
  });
});

browserTest('the page the install opens starts with the starting points as large choices: picking one applies it, in step with Settings below, and it can be put away', async (e) => {
  const h = await e.open('/ext/options.html?welcome=1');
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#welcome:not([hidden]) .wchoice');
    await page.waitForTimeout(600); // (the page has finished building itself: this is how it is first seen)
    assert.equal(await page.locator('#sec-presets').isHidden(), true, 'no second list of the same four choices');
    assert.equal(await page.locator('#nav a[href="#sec-presets"]').isHidden(), true, 'nor a link to it');
    assert.deepEqual(await page.locator('#welcome .wname').allInnerTexts(), ['Just columns', 'Calm', 'Media wall', 'Reels']);
    assert.equal(await page.evaluate(() => document.getElementById('welcome').getBoundingClientRect().top < 400), true, 'at the top, not down with the settings');
    await page.locator('#welcome-reels').check();
    await page.waitForFunction(() => document.getElementById('preset-reels').checked && document.getElementById('welcome-reels').checked, null, { timeout: 5000 });
    assert.equal(await page.locator('#opt-panelVideo').inputValue(), 'sound', 'applied at once');
    assert.equal(await page.locator('#welcome .wchoice.on .wname').innerText(), 'Reels');
    await page.locator('#welcome-calm').check();
    await page.waitForFunction(() => document.getElementById('preset-calm').checked && !document.getElementById('welcome-reels').checked, null, { timeout: 5000 });
    assert.equal(await page.locator('#opt-onlyFollowed').isChecked(), true);
    assert.equal(await page.locator('#sec-presets').isHidden(), true, 'the presets are not drawn twice while the welcome is up');
    assert.equal(await page.locator('#nav a[href="#sec-presets"]').isHidden(), true);
    // X's age check is left alone until it is asked for, in words that say who it is for
    assert.equal(await page.locator('#welcome-age').isChecked(), false, 'off to begin with');
    assert.match(await page.locator('label[for="welcome-age"]').innerText(), /18\+/, 'the label says 18+');
    assert.match(await page.locator('#welcome').innerText(), /under 18/, 'and the line under it says who should leave it off');
    assert.match(await page.locator('#welcome .wcheck + .wnote').innerText(), /^Turn off X\u2019s age-verification prompt\. Leave it off if you are under 18\.$/, 'in the words chosen for it');
    const red = await page.evaluate(() => [...document.querySelectorAll('#welcome .wcheck .warn, #sec-posts .item[data-key="skipAgeCheck"] .warn')].map((el) => { const m = /\d+/g, c = getComputedStyle(el).color.match(m).map(Number); return { text: el.textContent, red: c[0] > 150 && c[1] < 120 && c[2] < 120, bold: Number(getComputedStyle(el).fontWeight) >= 600 }; }));
    assert.deepEqual(red, [{ text: '(18+ only)', red: true, bold: true }, { text: '(18+ only)', red: true, bold: true }], '18+ only is in red, on the welcome page and in Settings');
    await page.locator('#welcome-age').check();
    await page.waitForFunction(() => { try { return JSON.parse(localStorage.getItem('xmc.settings')).skipAgeCheck === true; } catch { return false; } }, null, { timeout: 5000 });
    await page.waitForFunction(() => document.getElementById('opt-skipAgeCheck').checked, null, { timeout: 5000 }); // (in step with Settings below)
    await page.locator('#welcome-age').uncheck();
    await page.waitForFunction(() => { try { return JSON.parse(localStorage.getItem('xmc.settings')).skipAgeCheck === undefined; } catch { return false; } }, null, { timeout: 5000 });
    await page.locator('#welcome button', { hasText: 'Done' }).click();
    assert.equal(await page.locator('#welcome').isHidden(), true);
    assert.equal(await page.locator('#sec-presets').isVisible(), true, 'and they are in Settings once it is put away');
    await page.locator('#preset-media').check(); // and the choices in Settings do not bring it back
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#welcome').isHidden(), true);
  });
  const plain = await e.open('/ext/options.html'); // opened by hand: no banner
  await checked(plain, async () => {
    await plain.page.waitForSelector('#opt-enabled');
    assert.equal(await plain.page.locator('#welcome').isHidden(), true);
  });
});

// ---- Reels (0.39.0): one post at a time over the whole page, scrolled up and down ----
browserTest('Reels: the first post opens at once and fills the page with no columns showing; up and down (keys, the arrows, the wheel) go through the posts', async (e) => {
  const h = await e.open('/home/', { settings: { reels: true, filter: 'media' }, width: 1900, height: 1000 });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view .xmc-vmediapane', { timeout: 20000 });
    await page.waitForTimeout(500);
    const g = () => page.evaluate(() => {
      const r = (q) => { const b = document.querySelector(q); if (!b) return null; const x = b.getBoundingClientRect(); return { l: x.left, r: x.right, t: x.top, b: x.bottom, w: x.width, h: x.height }; };
      return { root: r('#xmc-root'), panel: r('.xmc-vpanel'), prev: r('.xmc-vnav.prev'), next: r('.xmc-vnav.next'), cols: getComputedStyle(document.querySelector('.xmc-scroller')).visibility, bar: getComputedStyle(document.querySelector('.xmc-bar')).visibility,
        turn: getComputedStyle(document.querySelector('.xmc-vnav svg')).transform };
    });
    let x = await g();
    assert.ok(x.panel.h >= x.root.h - 2, 'the post is as tall as the page: ' + JSON.stringify([x.panel.h, x.root.h]));
    assert.equal(x.cols, 'hidden', 'no feed behind it'); assert.equal(x.bar, 'hidden');
    assert.equal(x.prev.w, 0, 'nothing before the first post');
    const first = await openPostId(page);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction((id) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] !== id; }, first, { timeout: 4000 });
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-view').className.includes('xmc-sd')), true, 'it comes up from below');
    await page.waitForFunction(() => !document.querySelector('.xmc-vnav.prev').hidden, null, { timeout: 3000 });
    x = await g();
    assert.ok(x.prev.b <= x.next.t + 1 && Math.abs(x.prev.l - x.next.l) < 2, 'the arrows are one above the other: ' + JSON.stringify([x.prev, x.next]));
    assert.notEqual(x.turn, 'none', 'and point up and down');
    // one rail on the post: up, its buttons, down; and the words' side has no row of buttons of its own
    const rail = await page.evaluate(() => { const r = document.querySelector('.xmc-vrail'); const post = document.querySelector('.xmc-vmwrap').getBoundingClientRect(), rr = r.getBoundingClientRect(); return { acts: [...r.querySelectorAll('[data-act]')].map((b) => b.dataset.act), navs: r.querySelectorAll('.xmc-vnav').length, inside: rr.right <= post.right && rr.left >= post.left, sideRow: document.querySelectorAll('.xmc-vside > .xmc-actions').length }; });
    assert.deepEqual(rail, { acts: ['reply', 'repost', 'like', 'bookmark', 'download', 'share'], navs: 2, inside: true, sideRow: 0 }, JSON.stringify(rail));
    const likeId = await openPostId(page);
    await page.locator('.xmc-vrail [data-act="like"]').click(); // its buttons work from the rail
    await page.waitForFunction((id) => (window.__actions || []).includes('liked:' + id), likeId, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('.xmc-vrail [data-act="like"]').classList.contains('on'), null, { timeout: 5000 });
    await page.keyboard.press('s'); // and the keys find them there
    await page.waitForFunction(() => document.querySelector('.xmc-vrail [data-act="bookmark"]').classList.contains('on'), null, { timeout: 15000 });
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction((id) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] === id; }, first, { timeout: 4000 });
    await page.locator('.xmc-vnav.next').click();
    await page.waitForFunction((id) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] !== id; }, first, { timeout: 4000 });
    const second = await openPostId(page);
    await page.mouse.move(x.panel.l + 200, x.panel.t + 300);
    for (let k = 0; k < 6 && (await openPostId(page)) === second; k++) { await page.mouse.wheel(0, 240); await page.waitForTimeout(700); } // the wheel over the post (through its pictures first, if it has several: the test below)
    assert.notEqual(await openPostId(page), second, 'the wheel reached the next post');
    await page.waitForTimeout(800);
    const third = await openPostId(page);
    await page.mouse.wheel(0, -240);
    await page.waitForFunction((id) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] === id; }, second, { timeout: 4000 });
    assert.notEqual(third, second);
    // the empty page round the post is not a way out
    await page.mouse.click(x.root.l + 20, x.root.t + 400);
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.xmc-view:not(.xmc-out)').count(), 1, 'still there');
  });
}, 90000);

browserTest('Reels: Esc leaves it for the columns, which stay as they are until the Reels button brings it back; the setting off does nothing', async (e) => {
  const h = await e.open('/home/', { settings: { reels: true, filter: 'media' }, width: 1900, height: 1000 });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view', { timeout: 20000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)') && !document.getElementById('xmc-root').classList.contains('xmc-reels'), null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.xmc-scroller')).visibility), 'visible', 'the columns');
    await page.waitForTimeout(2500);
    assert.equal(await page.locator('.xmc-view').count(), 0, 'it does not come back by itself');
    assert.equal(await page.locator('.xmc-reelsbtn').isVisible(), true);
    await page.locator('.xmc-card').first().locator('.xmc-text').click(); // a click on a post now is the ordinary panel over the columns
    await page.waitForSelector('.xmc-view');
    assert.equal(await page.evaluate(() => document.getElementById('xmc-root').classList.contains('xmc-reels')), false);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'));
    await page.locator('.xmc-reelsbtn').click();
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view', { timeout: 6000 });
    assert.equal(await page.locator('.xmc-reelsbtn').isHidden(), true);
  });
  const off = await e.open('/home/', { settings: { reels: false }, width: 1900, height: 1000 });
  await checked(off, async () => {
    await e.ready(off.page);
    await off.page.waitForTimeout(2500);
    assert.equal(await off.page.locator('.xmc-view').count(), 0);
    assert.equal(await off.page.locator('.xmc-reelsbtn').isHidden(), true);
  });
}, 90000);

browserTest('Shift and the wheel, anywhere on the panel, go through the posts (one step for a flick); the wheel alone still scrolls the comments', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await openCard(page, '90000');
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 20000 }); // comments to scroll over
    const at = () => page.evaluate(() => (/(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText) || [])[1]);
    const box = await page.locator('.xmc-vside').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 200); // no Shift: the comments
    await page.waitForTimeout(500);
    assert.equal(await at(), '90000', 'the wheel alone does not change post');
    await page.keyboard.down('Shift');
    await page.evaluate(() => { const side = document.querySelector('.xmc-vside'); for (const dy of [200, 120, 120, 120, 60]) side.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, shiftKey: true, bubbles: true, cancelable: true })); }); // one flick: a burst of events a few milliseconds apart
    await page.waitForFunction(() => !/(?:tweet|number) 90000\b/.test(document.querySelector('.xmc-view .xmc-vpanel').innerText), null, { timeout: 4000 });
    await page.waitForTimeout(900);
    const second = await at();
    assert.equal(second, '89999', 'one step for a flick, not one for each event');
    await page.waitForTimeout(800);
    await page.mouse.wheel(0, -200); // and back
    await page.waitForFunction(() => /(?:tweet|number) 90000\b/.test(document.querySelector('.xmc-view .xmc-vpanel').innerText), null, { timeout: 4000 });
    await page.keyboard.up('Shift');
  });
}, 60000);

browserTest('a post\'s own page: Download and Copy link buttons, and fewer buttons under replies', async (e) => {
  const h = await e.open('/user/status/90001/');
  await checked(h, async () => {
    const { page } = h;
    await page.waitForFunction(() => document.querySelectorAll('.xmc-nat').length === 7, null, { timeout: 15000 });
    const r = await page.evaluate(() => {
      const vis = (el) => !!el && el.getBoundingClientRect().width > 0;
      return [...document.querySelectorAll('article')].map((a) => ({ tab: a.getAttribute('tabindex'), dl: vis(a.querySelector('.xmc-nat .dl')), bookmark: vis(a.querySelector('[data-testid="bookmark"]')), grok: vis(a.querySelector('[aria-label*="Grok"]')) }));
    });
    assert.deepEqual(r[0], { tab: '-1', dl: true, bookmark: true, grok: true }, 'the post itself keeps its buttons and gains Download (it has a photo)');
    r.slice(1).forEach((reply, i) => assert.deepEqual(reply, { tab: '0', dl: i === 0, bookmark: false, grok: false }, 'only the reply with a picture (the first) gets Download'));
  });
});

browserTest('Explore is X\'s own page until you ask for columns', async (e) => {
  const h = await e.open('/explore/');
  await checked(h, async () => {
    const { page } = h;
    await page.waitForFunction(() => document.getElementById('xmc-pill') && !document.getElementById('xmc-pill').hidden, null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('xmc-on')), false);
    assert.equal((await page.locator('#xmc-pill').innerText()).trim(), 'Turn Columns On');
    await page.locator('#xmc-pill').click();
    await e.ready(page);
  });
});

browserTest('a story from Explore\'s Today\'s News is X\'s own page until you ask for columns, and then its posts are drawn whatever X calls the feed', async (e) => {
  const h = await e.open('/i/trending/123');
  await checked(h, async () => {
    const { page } = h;
    await page.waitForFunction(() => document.getElementById('xmc-pill') && !document.getElementById('xmc-pill').hidden, null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('xmc-on')), false);
    assert.equal((await page.locator('#xmc-pill').innerText()).trim(), 'Turn Columns On');
    await page.locator('#xmc-pill').click();
    await e.ready(page);
    assert.ok(await page.evaluate(() => window.__xmc.view.cards.length) >= 6, 'its posts are in columns');
  });
});

browserTest('the pages about lists (suggested lists) are X\'s own: the columns are for a List\'s posts and its people', async (e) => {
  const h = await e.open('/i/lists/suggested');
  await checked(h, async () => {
    const { page } = h;
    await page.waitForFunction(() => window.__xmc, null, { timeout: 8000 });
    await page.waitForTimeout(3500);
    assert.deepEqual(await page.evaluate(() => ({ on: document.documentElement.classList.contains('xmc-on'), cards: document.querySelectorAll('.xmc-card').length, pill: !!document.getElementById('xmc-pill') && !document.getElementById('xmc-pill').hidden })), { on: false, cards: 0, pill: false }, 'no columns, no pill');
  });
  const list = await e.open('/i/lists/123/');
  await checked(list, async () => { await e.ready(list.page); }); // (and a List itself still has them)
});

browserTest('a page with no timeline data falls back to X\'s own page instead of waiting for ever', async (e) => {
  const h = await e.open('/nofeed/');
  await checked(h, async () => {
    const { page } = h;
    await page.waitForFunction(() => document.getElementById('xmc-pill') && document.getElementById('xmc-pill').dataset.text === 'Turn Columns Off', null, { timeout: 8000 });
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-on'), null, { timeout: 20000 });
    assert.equal((await page.locator('#xmc-pill').innerText()).trim(), 'Turn Columns On');
  }, 40000);
}, 60000);

browserTest('Translate post on a card opens that post\'s panel, not a new tab', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    await page.evaluate(() => [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelector('.xmc-translate')).querySelector('.xmc-translate').click());
    await page.waitForSelector('.xmc-view .xmc-vpanel');
    assert.deepEqual(await page.evaluate(() => window.__opened), []);
  });
});

browserTest('the panel and the photo viewer work from the keyboard: Tab stays inside, Enter opens a photo, Esc gives the focus back', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // open a post's panel from a focused button, as a keyboard user would
    await page.evaluate(() => { const b = document.querySelector('.xmc-card .xmc-translate'); b.id = 'xmc-test-opener'; b.focus(); });
    await page.keyboard.press('Enter');
    await page.waitForSelector('.xmc-view .xmc-vpanel');
    const dlg = await page.evaluate(() => { const v = document.querySelector('.xmc-view'); return { role: v.getAttribute('role'), modal: v.getAttribute('aria-modal'), label: v.getAttribute('aria-label') }; });
    assert.equal(dlg.role, 'dialog'); assert.equal(dlg.modal, 'true'); assert.match(dlg.label, /^Post by /);
    // Tab many times: the focus never leaves the panel
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press(i % 7 === 6 ? 'Shift+Tab' : 'Tab');
      assert.ok(await page.evaluate(() => !!document.activeElement.closest('.xmc-view')), 'focus left the panel on press ' + i);
    }
    // a photo can be opened with Enter, and Esc closes only the viewer, giving the focus back to the photo
    const hasPhoto = await page.evaluate(() => { const p = document.querySelector('.xmc-view [data-lb]'); if (p) p.focus(); return !!p; });
    if (hasPhoto) {
      await page.keyboard.press('Enter');
      await page.waitForSelector('#xmc-lightbox');
      assert.equal(await page.evaluate(() => document.getElementById('xmc-lightbox').getAttribute('role')), 'dialog');
      await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(() => !!document.activeElement.closest('#xmc-lightbox')), 'Tab left the viewer');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.getElementById('xmc-lightbox'));
      assert.ok(await page.evaluate(() => !!document.querySelector('.xmc-view')), 'the panel stayed open');
    }
    await page.evaluate(() => document.querySelector('.xmc-vclose').focus());
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'));
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'xmc-test-opener', 'the focus went back to where it was');
  });
});

browserTest('a photo on a card opens from the keyboard and Esc returns the focus to it', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { const p = document.querySelector('.xmc-card [data-lb]'); p.id = 'xmc-test-photo'; p.focus(); });
    await page.keyboard.press('Enter');
    await page.waitForSelector('#xmc-lightbox');
    assert.ok(await page.evaluate(() => !!document.activeElement.closest('#xmc-lightbox')), 'focus moved into the viewer');
    for (let i = 0; i < 8; i++) { await page.keyboard.press('Tab'); assert.ok(await page.evaluate(() => !!document.activeElement.closest('#xmc-lightbox')), 'Tab left the viewer'); }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('xmc-lightbox'));
    assert.equal(await page.evaluate(() => document.activeElement.id), 'xmc-test-photo');
  });
});

browserTest('a post with several pictures shows one at a time in the panel, with arrows and a dot for each', async (e) => {
  const h = await e.open('/home/', { settings: { v: 13, exploreMore: false } }) /* (the dimmed backdrop: the panel without the More to explore page) */;
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // (the stand-in's answer for this post has one picture and replaces the feed's three when it arrives: held back, so that a slow machine
    // is not asked to be quicker than it)
    await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 8000)); await route.continue().catch(() => {}); });
    const open = await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelectorAll('[data-lb]').length === 3); c.querySelector('a.xmc-time').click(); return true; });
    assert.ok(open);
    await page.waitForSelector('.xmc-view .xmc-vmediapane.xmc-car');
    const st = () => page.evaluate(() => { const pane = document.querySelector('.xmc-view .xmc-vmediapane'); return { shown: [...pane.querySelectorAll(':scope > .xmc-vm')].map((x) => !x.hidden), dots: [...pane.querySelectorAll('.xmc-dots i')].map((d) => d.classList.contains('on')), prev: !pane.querySelector('.xmc-cnav.prev').hidden, next: !pane.querySelector('.xmc-cnav.next').hidden }; });
    let a = await st();
    assert.deepEqual(a.shown, [true, false, false]); assert.deepEqual(a.dots, [true, false, false]); assert.equal(a.prev, false); assert.equal(a.next, true);
    await page.locator('.xmc-view .xmc-cnav.next').click();
    a = await st(); assert.deepEqual(a.shown, [false, true, false]); assert.deepEqual(a.dots, [false, true, false]); assert.equal(a.prev, true); assert.equal(a.next, true);
    // the arrow keys step the pictures while the focus is in them, and the posts anywhere else
    await page.evaluate(() => document.querySelector('.xmc-view .xmc-vm img').closest('.xmc-vmediapane').querySelector('.xmc-vm:not([hidden]) img').focus());
    await page.keyboard.press('ArrowRight');
    a = await st(); assert.deepEqual(a.shown, [false, false, true]); assert.equal(a.next, false);
    // (the arrows now go through the pictures and on to the posts: past the last picture is the next post, and back from its first is this one)
    const label = await page.evaluate(() => document.querySelector('.xmc-view').getAttribute('aria-label'));
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction((l) => document.querySelector('.xmc-view') && document.querySelector('.xmc-view').getAttribute('aria-label') !== l, label, { timeout: 5000 });
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction((l) => document.querySelector('.xmc-view') && document.querySelector('.xmc-view').getAttribute('aria-label') === l && document.querySelector('.xmc-view .xmc-vmediapane.xmc-car'), label, { timeout: 5000 });
    await page.locator('.xmc-view .xmc-cnav.next').click(); await page.locator('.xmc-view .xmc-cnav.next').click();
    assert.deepEqual((await st()).shown, [false, false, true]);
    // the wheel flicks between the pictures, and the sides of a picture step too; the middle opens it full size
    await page.locator('.xmc-view .xmc-cnav.prev').click(); await page.locator('.xmc-view .xmc-cnav.prev').click();
    assert.deepEqual((await st()).shown, [true, false, false]);
    const box = await page.locator('.xmc-view .xmc-vm:not([hidden]) img').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 120);
    await page.waitForFunction(() => document.querySelectorAll('.xmc-view .xmc-dots i')[1].classList.contains('on'));
    await page.waitForTimeout(450);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(() => document.querySelectorAll('.xmc-view .xmc-dots i')[0].classList.contains('on'));
    await page.mouse.click(box.x + box.width * 0.9, box.y + box.height / 2); // right side: next
    assert.deepEqual((await st()).shown, [false, true, false]);
    await page.mouse.click(box.x + box.width * 0.1, box.y + box.height / 2); // left side: back
    assert.deepEqual((await st()).shown, [true, false, false]);
    await page.mouse.click(box.x + box.width * 0.1, box.y + box.height / 2); // nowhere to go: opens the picture
    await page.waitForSelector('#xmc-lightbox');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('xmc-lightbox'));
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // the middle: opens it
    await page.waitForSelector('#xmc-lightbox');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('xmc-lightbox'));
    await page.locator('.xmc-view .xmc-cnav.next').click(); await page.locator('.xmc-view .xmc-cnav.next').click();
    await page.evaluate(() => document.querySelector('.xmc-view .xmc-vm:not([hidden]) img').focus());
    // the picture shown is the one the viewer opens
    await page.keyboard.press('Enter');
    await page.waitForSelector('#xmc-lightbox');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('xmc-lightbox'));
    // the backdrop is at Instagram's level
    const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.xmc-view')).backgroundColor);
    assert.match(bg, /rgba\(0, 0, 0, 0\.7\)/);
  });
});

browserTest('the settings page has no leftovers', async (e) => {
  const h = await e.open('/ext/options.html');
  await checked(h, async () => {
    await h.page.waitForSelector('#sec-columns');
    const text = await h.page.locator('body').innerText();
    for (const gone of [/aria2/i, /Outline around/i, /end of every file name/i, /Nothing you do here/i, /Each one is separate/]) assert.doesNotMatch(text, gone);
    assert.equal((await h.page.locator('#support a').first().innerText()).trim(), 'Support');
  });
});

browserTest('scrolling on and on without a pause: far-off posts still give their nodes back, and the way back up is filled', async (e) => {
  const h = await e.open('/home/', { width: 2600, height: 1000 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const r = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((x) => setTimeout(x, ms));
      const sc = document.querySelector('.xmc-scroller');
      const t0 = performance.now();
      while (performance.now() - t0 < 50000 && window.__xmc.view.cards.length < 480) { sc.scrollTop += 70; await sleep(16); } // (no pause longer than a frame)
      const live = () => window.__xmc.view.cards.filter((t) => t.el && t.el.dataset.recycled !== '1').length;
      const cards = window.__xmc.view.cards.length, liveDown = live(), nodes = document.getElementsByTagName('*').length;
      sc.scrollTop = 0; await sleep(1500);
      const topCards = [...document.querySelectorAll('.xmc-card')].slice(0, 6);
      return { cards, liveDown, nodes, topFilled: topCards.every((el) => el.dataset.recycled !== '1' && !!el.querySelector('.xmc-text, .xmc-media, .xmc-qmedia')) };
    });
    assert.ok(r.cards >= 400, `only ${r.cards} posts loaded`);
    assert.ok(r.liveDown < 360, `${r.liveDown} of ${r.cards} posts still held all their nodes (${r.nodes} nodes in all)`);
    assert.equal(r.topFilled, true, 'the first posts came back filled');
  });
}, 150000);

browserTest('after a long session a change of view (the Show menu) does not leave posts blank: the shells that had given their contents back are drawn afresh', async (e) => {
  const h = await e.open('/home/', { height: 800 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(async () => {
      const sleep = (ms) => new Promise((x) => setTimeout(x, ms));
      const sc = document.querySelector('.xmc-scroller');
      for (let k = 0; k < 90 && window.__xmc.view.cards.length < 300; k++) { sc.scrollTop = sc.scrollHeight; await sleep(300); }
      for (let i = 0; i < 12; i++) { window.__xmc.recycle(false); await sleep(30); }
    });
    const gone = await page.evaluate(() => document.querySelectorAll('.xmc-card[data-recycled="1"]').length);
    assert.ok(gone > 20, `${gone} posts recycled: not a long session`);
    // another view, and back to Everything
    await page.locator('.xmc-showbtn').click();
    await page.locator('.xmc-menu button', { hasText: /Posts only|Media/ }).first().click();
    await page.waitForFunction(() => document.querySelectorAll('.xmc-card').length > 3, null, { timeout: 8000 });
    await page.locator('.xmc-showbtn').click();
    await page.locator('.xmc-menu button', { hasText: 'Everything' }).first().click();
    await page.waitForTimeout(600);
    await page.evaluate(() => { document.querySelector('.xmc-scroller').scrollTop = 0; });
    await page.waitForTimeout(900);
    const r = await page.evaluate(() => { const cards = [...document.querySelectorAll('.xmc-card')].filter((c) => { const b = c.getBoundingClientRect(); return b.bottom > 0 && b.top < innerHeight; }); return { n: cards.length, empty: cards.filter((c) => !c.childNodes.length || c.dataset.recycled === '1').length }; });
    assert.ok(r.n >= 2, 'posts in view');
    assert.equal(r.empty, 0, `${r.empty} of ${r.n} posts in view are blank`);
  });
}, 120000);

browserTest('a long session: far-off posts give their nodes back, and nothing moves when they return', async (e) => {
  const h = await e.open('/home/', { height: 800 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // scroll a long way down
    await page.evaluate(async () => {
      const sleep = (ms) => new Promise((x) => setTimeout(x, ms));
      const sc = document.querySelector('.xmc-scroller');
      for (let k = 0; k < 90 && window.__xmc.view.cards.length < 420; k++) { sc.scrollTop = sc.scrollHeight; await sleep(300); }
    });
    await page.waitForTimeout(1500);
    const r = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((x) => setTimeout(x, ms));
      const sc = document.querySelector('.xmc-scroller');
      const far = window.__xmc.view.cards.slice(0, 80).map((t) => t.el);
      const heights0 = far.map((el) => el.getBoundingClientRect().height);
      const nodes0 = document.getElementsByTagName('*').length;
      for (let i = 0; i < 12; i++) { window.__xmc.recycle(false); await sleep(30); }
      const nodes1 = document.getElementsByTagName('*').length;
      const drift = Math.max(...far.map((el, i) => Math.abs(el.getBoundingClientRect().height - heights0[i])));
      const gone = document.querySelectorAll('.xmc-card[data-recycled="1"]').length;
      const first = window.__xmc.view.cards[0].el;
      const firstGone = first.dataset.recycled === '1', firstEmpty = first.childNodes.length === 0;
      // back to the top: the first posts come back with their contents, and the page height is what it was
      sc.scrollTop = 0; await sleep(900);
      for (let i = 0; i < 12; i++) { window.__xmc.recycle(true); await sleep(30); }
      const back = far.slice(0, 10).map((el, i) => Math.abs(el.getBoundingClientRect().height - heights0[i]));
      return { cards: window.__xmc.view.cards.length, nodes0, nodes1, drift, gone, firstGone, firstEmpty,
        firstBack: first.dataset.recycled !== '1' && !!first.querySelector('.xmc-text'), backDrift: Math.max(...back) };
    });
    assert.ok(r.cards >= 300, `only ${r.cards} posts`);
    assert.ok(r.gone > r.cards * 0.2, `only ${r.gone} of ${r.cards} posts were recycled`); // (how many are far enough away depends on how far the loading got)
    assert.ok(r.nodes0 - r.nodes1 > r.gone * 15, `nodes ${r.nodes0} -> ${r.nodes1} with ${r.gone} posts recycled`); // (a card is dozens of nodes; how many of the page's nodes that is depends on how far the loading got, so it is per post recycled, not a share of the page)
    assert.ok(r.drift < 0.05, `a recycled post changed height by ${r.drift}px`);
    assert.ok(r.firstGone && r.firstEmpty, 'the first post, far above, was not recycled');
    assert.ok(r.firstBack, 'the first post did not come back');
    assert.ok(r.backDrift < 30, `a returned post is ${r.backDrift}px off its old height`);
  }, 120000);
}, 150000);

browserTest('the health check shows a warning in the top bar when things keep failing', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    assert.equal(await page.locator('.xmc-health').isVisible(), false, 'nothing to warn about yet');
    await page.evaluate(() => { for (let i = 0; i < 3; i++) window.__xmc.state.actionFails.push(Date.now()); });
    await page.waitForSelector('.xmc-health:not([hidden])', { timeout: 5000 });
    assert.match(await page.locator('.xmc-health').getAttribute('title'), /reach X.s buttons/);
    assert.deepEqual(await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).health), ['actions']);
    await page.evaluate(() => { window.__xmc.state.actionFails.length = 0; });
    await page.waitForSelector('.xmc-health', { state: 'hidden', timeout: 5000 });
  });
});

// ---- reading options ----
// the post numbers the stand-in sends on its first three pages (a repost is known by the post it reposts)
const FIRST_PAGE = Array.from({ length: 60 }, (_, g) => String((g % 20) % 8 === 5 ? 590000 - g : 90000 - g)); // g: place in the feed; every page has reposts at 5 and 13

const POST_SIZE_SHELVED = true; // see DENSITY_SHELVED in src/main.js
browserTest('post size: text only keeps pictures behind a click, compact fits more columns, the top-bar button cycles', async (e, t) => {
  if (POST_SIZE_SHELVED) return t.skip('post size is shelved');
  const normal = await e.open('/home/', { width: 2000 });
  const text = await e.open('/home/', { settings: { v: 8, density: 'text' } });
  const compact = await e.open('/home/', { settings: { v: 8, density: 'compact' }, width: 2000 });
  let normalCols = 0;
  await checked(normal, async () => {
    await e.ready(normal.page);
    normalCols = await normal.page.locator('.xmc-col').count();
    assert.equal(await normal.page.locator('.xmc-density').innerText(), 'Normal');
    await normal.page.locator('.xmc-density').click(); // normal -> compact
    await normal.page.waitForFunction(() => document.getElementById('xmc-root').classList.contains('xmc-compact'));
    assert.equal(await normal.page.evaluate(() => window.__xmc.settings.density), 'compact', 'what the button picked is the saved setting');
    assert.equal(await normal.page.locator('.xmc-density').innerText(), 'Compact');
    await normal.page.locator('.xmc-density').click(); // compact -> text
    await normal.page.waitForFunction(() => document.querySelector('.xmc-mediachip') && !document.querySelector('.xmc-media'));
  });
  await checked(text, async () => {
    await e.ready(text.page);
    assert.equal(await text.page.locator('.xmc-card .xmc-media').count(), 0, 'no picture or video drawn');
    assert.equal(await text.page.locator('.xmc-card video').count(), 0);
    const chips = await text.page.locator('.xmc-mediachip').count();
    assert.ok(chips >= 3, `${chips} cards with pictures show a label instead`);
    assert.match(await text.page.locator('.xmc-mediachip').first().innerText(), /photo|video|GIF/);
    const before = await text.page.locator('.xmc-card').first().evaluate((el) => el.getBoundingClientRect().height);
    const at = await text.page.evaluate(() => [...document.querySelectorAll('.xmc-card')].findIndex((c) => c.querySelector('.xmc-mediachip')));
    const card = text.page.locator('.xmc-card').nth(at); // by place, since it stops matching "has a label" once opened
    await card.locator('.xmc-mediachip').click();
    await text.page.waitForFunction(() => document.querySelector('.xmc-card .xmc-media'));
    assert.equal(await card.locator('.xmc-mediachip').count(), 0, 'the label gave way to the media');
    assert.ok(before > 0);
    assert.equal(await text.page.evaluate(() => location.pathname), '/home/', 'the click did not open the post');
  });
  await checked(compact, async () => {
    await e.ready(compact.page);
    assert.ok((await compact.page.locator('.xmc-col').count()) > normalCols, 'smaller posts, more columns');
    const w = await compact.page.locator('.xmc-card').first().evaluate((el) => el.getBoundingClientRect().width);
    assert.ok(w < 500, `compact cards are narrower (${Math.round(w)}px)`);
  });
});

browserTest('per-page layouts: a page keeps what you picked there, and the others are left alone', async (e) => {
  const cfg = { v: 8, cols: 4, perPageLayout: true, pageLayouts: { home: { cols: 2 } } };
  const wide = { width: 2400 }; // wide enough that a fixed four fits
  const home = await e.open('/home/', { settings: cfg, ...wide });
  const other = await e.open('/menu/', { settings: cfg, ...wide });
  const off = await e.open('/home/', { settings: { v: 8, cols: 4, pageLayouts: { home: { cols: 2 } } }, ...wide });
  await checked(home, async () => {
    await e.ready(home.page);
    assert.equal(await home.page.locator('.xmc-col').count(), 2, 'Home has its own two columns');
    await home.page.locator('.xmc-colbtn').click();
    await home.page.locator('.xmc-menu button', { hasText: '3 columns' }).click();
    await home.page.waitForFunction(() => document.querySelectorAll('.xmc-col').length === 3);
    const s = await home.page.evaluate(() => ({ cols: window.__xmc.settings.cols, own: window.__xmc.settings.pageLayouts.home }));
    assert.equal(s.cols, 4, 'the global setting is untouched');
    assert.equal(s.own.cols, 3, 'the pick is kept for Home');
    const stored = await home.page.evaluate(() => JSON.parse(localStorage.getItem('xmc.settings')));
    assert.equal(stored.pageLayouts.home.cols, 3, 'and saved');
  });
  await checked(other, async () => {
    await e.ready(other.page);
    assert.equal(await other.page.locator('.xmc-col').count(), 4, 'another page follows the global setting');
  });
  await checked(off, async () => {
    await e.ready(off.page);
    assert.equal(await off.page.locator('.xmc-col').count(), 4, 'with the setting off, saved page layouts are ignored');
  });
});

browserTest('repost folding: several people reposting the same post make one card', async (e) => {
  const on = await e.open('/dupes/', { settings: { v: 11 } }); // (folding is the default)
  const off = await e.open('/dupes/', { settings: { v: 11, collapseReposts: false } });
  await checked(off, async () => {
    await e.ready(off.page, 12);
    const dupes = await off.page.evaluate(() => { const ids = window.__xmc.view.cards.map((t) => t.id); return ids.length - new Set(ids).size; });
    assert.ok(dupes >= 1, 'without folding the same post is drawn twice (that is what the stand-in sends)');
  });
  await checked(on, async () => {
    await e.ready(on.page, 8);
    const r = await on.page.evaluate(() => {
      const ids = window.__xmc.view.cards.map((t) => t.id);
      const lines = [...document.querySelectorAll('.xmc-card > .xmc-ctx')].map((c) => c.innerText.trim());
      return { dupes: ids.length - new Set(ids).size, lines, reposts: window.__xmc.view.cards.filter((t) => t.repostedBy).length };
    });
    assert.equal(r.dupes, 0, 'no post is drawn twice');
    assert.ok(r.lines.length && r.lines.every((l) => /^User \d+ and User \d+ (reposted|retweeted)$/.test(l)), 'the card names both: ' + r.lines.join(' | '));
    assert.ok(r.reposts >= 1);
    const one = await on.page.locator('.xmc-card > .xmc-ctx').first().evaluate((el) => ({ h: el.getBoundingClientRect().height, sh: el.scrollWidth <= el.clientWidth + 1 }));
    assert.ok(one.h < 30 && one.sh, 'the line stays on one line');
  });
});

browserTest('read posts: hidden on the next visit (not while you read), counted, shown on request, faded on request', async (e) => {
  const h = await e.open('/home/', { settings: { v: 8, seen: 'hide', hintSeen: true } }); // (the first-run tip is six lines tall and would take room that reading needs)
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const before = await page.evaluate(() => window.__xmc.view.cards.length);
    await page.waitForFunction(() => { try { return JSON.parse(localStorage.getItem('xmc.seen') || '[]').length >= 4; } catch { return false; } }, null, { timeout: 15000 });
    assert.ok((await page.evaluate(() => window.__xmc.view.cards.length)) >= before, 'what you read is not taken away while you are reading');
    const read = await page.evaluate(() => JSON.parse(localStorage.getItem('xmc.seen')));
    assert.ok(read.every((id) => /^\d+$/.test(id)), 'only post numbers are kept');
    await page.reload(); // a new visit
    await e.ready(page, 4);
    const r = await page.evaluate((ids) => ({ shown: window.__xmc.view.cards.map((t) => t.id), hidden: window.__xmc.view.hiddenSeen, btn: document.querySelector('.xmc-seenbtn').hidden ? '' : document.querySelector('.xmc-seenbtn').innerText }), read);
    assert.equal(r.shown.filter((id) => read.includes(id)).length, 0, 'the posts you read last time are gone');
    assert.ok(r.shown.length >= 4, 'the rest of the feed is there');
    assert.ok(r.hidden >= read.length - 1, 'and counted');
    assert.match(r.btn, /^\d+ hidden$/);
    await page.locator('.xmc-seenbtn').click();
    await page.waitForFunction((n) => window.__xmc.view.cards.length >= n && window.__xmc.view.cards.some((t) => t.id === '90000'), 4);
    assert.equal(await page.locator('.xmc-seenbtn').innerText(), 'Hide read');
    await page.locator('.xmc-seenbtn').click();
    await page.waitForFunction(() => !window.__xmc.view.cards.some((t) => t.id === '90000'));
  });
  const dim = await e.open('/home/', { settings: { v: 8, seen: 'dim' }, seen: FIRST_PAGE.slice(0, 10) });
  await checked(dim, async () => {
    await e.ready(dim.page, 12);
    const r = await dim.page.evaluate(() => ({ faded: [...document.querySelectorAll('.xmc-card.xmc-read')].length, kept: window.__xmc.view.cards.filter((t) => t.el.classList.contains('xmc-read')).map((t) => t.id) }));
    assert.ok(r.faded >= 7, `${r.faded} read posts are faded, not removed (the other kinds of post are on their own tab)`);
    assert.ok(r.kept.every((id) => FIRST_PAGE.slice(0, 10).includes(id)), 'and only the ones read');
  });
  const other = await e.open('/menu/', { settings: { v: 8, seen: 'hide' }, seen: FIRST_PAGE });
  await checked(other, async () => {
    await e.ready(other.page, 8);
    assert.ok(await other.page.evaluate(() => window.__xmc.view.cards.some((t) => t.id === '90000')), 'a profile is never filtered by what you have read');
  });
});

browserTest('read posts: when everything recent is read it says so and stops loading older ones; "keep loading" goes on', async (e) => {
  const h = await e.open('/home/', { settings: { v: 8, seen: 'hide' }, seen: FIRST_PAGE });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForFunction(() => window.__xmc && window.__xmc.view.caughtUp, null, { timeout: 20000 });
    await page.waitForSelector('.xmc-scroller > .xmc-end:not([hidden])');
    assert.match(await page.locator('.xmc-scroller > .xmc-end:not([hidden])').innerText(), /caught up/);
    assert.equal(await page.evaluate(() => window.__xmc.view.cards.length), 0);
    await page.waitForTimeout(2500);
    const loaded = await page.evaluate(() => [...window.__xmc.state.feeds.values()].reduce((n, f) => n + f.items.length, 0));
    assert.ok(loaded <= 100, `it stopped asking X for older posts (${loaded} loaded)`);
    await page.locator('.xmc-endbtns button', { hasText: 'Keep loading' }).click();
    await page.waitForFunction(() => window.__xmc.view.cards.length >= 4, null, { timeout: 20000 });
    assert.ok(await page.evaluate(() => window.__xmc.view.cards.every((t) => Number(t.id) < 89941)), 'past the read ones, new posts show');
  });
});

browserTest('comment order is remembered between visits', async (e) => {
  const h = await e.open('/home/', { settings: { v: 9, commentsIn: 'card' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.locator('.xmc-card [data-act="reply"]').first().click();
    await page.waitForSelector('.xmc-rsort', { timeout: 20000 });
    assert.equal(await page.locator('.xmc-rsort').inputValue(), 'relevant');
    await page.locator('.xmc-rsort').selectOption('likes');
    await page.waitForFunction(() => { try { return JSON.parse(localStorage.getItem('xmc.settings')).commentSort === 'likes'; } catch { return false; } });
    await page.reload();
    await e.ready(page);
    await page.locator('.xmc-card [data-act="reply"]').first().click();
    await page.waitForSelector('.xmc-rsort', { timeout: 20000 });
    assert.equal(await page.locator('.xmc-rsort').inputValue(), 'likes', 'the order picked last time is what comments open in');
  });
});

browserTest('the settings page offers the reading and layout options, and can forget what you have read', async (e) => {
  const h = await e.open('/ext/options.html', { seen: ['1', '2', '3'] });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#sec-reading');
    for (const id of ['opt-perPageLayout', 'opt-seen', 'opt-collapseReposts', 'opt-commentSort']) assert.equal(await page.locator('#' + id).count(), 1, id);
    for (const id of ['opt-hideGrokDrawer', 'opt-hideDmDrawer']) assert.equal(await page.locator('#' + id).count(), 1, id);
    assert.equal(await page.locator('#opt-density').count(), 0, 'post size is shelved: not offered');
    assert.equal(await page.locator('#opt-seen').inputValue(), 'off', 'off until asked for');
    assert.match(await page.locator('#read-summary').innerText(), /3 posts remembered/);
    await page.locator('#opt-seen').selectOption('hide');
    await page.locator('#read-clear').click();
    assert.match(await page.locator('#read-summary').innerText(), /No posts remembered/);
    assert.equal(await page.evaluate(() => localStorage.getItem('xmc.seen')), null, 'the list is gone');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('xmc.settings')).seen), 'hide', 'and the choice you made stays');
  });
});

browserTest('a second copy of the script (after an extension update) replaces the first instead of drawing over it', async (e) => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'src', 'main.js'), 'utf8');
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate((code) => { window.__xmcLoaded = false; (0, eval)(code); }, src);
    await page.waitForFunction(() => document.querySelectorAll('#xmc-root').length === 1, null, { timeout: 5000 });
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('#xmc-root').count(), 1, 'two column overlays');
    assert.equal(await page.locator('#xmc-pill').count(), 1, 'two Columns buttons');
    assert.ok((await page.locator('.xmc-col').count()) >= 2, 'the newer copy draws the columns');
  });
});

browserTest('comments: the reply box is at the top, and a single comment can be liked and replied to', async (e) => {
  const h = await e.open('/home/', { settings: { v: 9, commentsIn: 'card' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.locator('.xmc-card [data-act="reply"]').first().click();
    await page.waitForSelector('.xmc-replies .xmc-ritem');
    const order = await page.evaluate(() => {
      const p = document.querySelector('.xmc-replies');
      return [...p.children].findIndex((c) => c.classList.contains('xmc-compose')) < [...p.children].findIndex((c) => c.classList.contains('xmc-ritem'));
    });
    assert.ok(order, 'the reply box comes before the comments');
    const ids = await page.evaluate(() => { const d = [...window.__xmc.state.details.values()][0]; return d.replies.map((r) => r.id); });

    // like
    const firstId = ids[0];
    await page.locator('.xmc-replies .xmc-rlike').first().click();
    await page.waitForFunction((id) => (window.__actions || []).includes('liked:' + id), firstId, { timeout: 15000 });
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-acting') && location.pathname === '/home/', null, { timeout: 8000 });
    assert.ok(await page.locator('.xmc-replies .xmc-rlike').first().evaluate((b) => b.classList.contains('on')), 'the heart is filled');

    // reply to the second comment
    await page.locator('.xmc-replies .xmc-rreply').nth(1).click();
    const box = page.locator('.xmc-replies .xmc-inline textarea');
    await box.fill('hello there');
    await page.locator('.xmc-replies .xmc-inline .xmc-csend').click();
    await page.waitForFunction(() => (window.__replies || []).length === 1, null, { timeout: 20000 });
    const sent = await page.evaluate(() => window.__replies[0]);
    assert.deepEqual(sent, { to: ids[1], text: 'hello there' });
    await page.waitForFunction(() => location.pathname === '/home/', null, { timeout: 8000 });
  });
});

browserTest('the floating Grok and Chat buttons can be hidden', async (e) => {
  const h = await e.open('/home/', { settings: { v: 8, hideGrokDrawer: true, hideDmDrawer: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.querySelector('[data-xmc-grok]') && document.querySelector('[data-xmc-dm]'), null, { timeout: 8000 });
    const shown = await page.evaluate(() => ['grokb', 'dmb'].map((id) => document.getElementById(id).getBoundingClientRect().width > 0));
    assert.deepEqual(shown, [false, false]);
  });
});

browserTest('the floating Chat button is hidden even when X gives it a name we do not know', async (e) => {
  const h = await e.open('/home/', { settings: { v: 8, hideGrokDrawer: true, hideDmDrawer: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => {
      document.getElementById('dmb').setAttribute('aria-label', 'Open');
      for (const el of document.querySelectorAll('[data-xmc-dm]')) delete el.dataset.xmcDm;
    });
    await page.waitForFunction(() => document.getElementById('dmb').getBoundingClientRect().width === 0, null, { timeout: 8000 });
  });
});

browserTest('the floating Chat button is hidden when X keeps it under #layers', async (e) => {
  const h = await e.open('/home/', { settings: { v: 8, hideGrokDrawer: true, hideDmDrawer: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => {
      document.getElementById('dmb').parentElement.remove();
      document.getElementById('layers').insertAdjacentHTML('beforeend', '<div style="position:fixed;right:16px;bottom:90px;width:50px;height:50px"><button id="dmx" aria-label="Open" style="width:50px;height:50px">C</button></div>');
    });
    await page.waitForFunction(() => document.getElementById('dmx').getBoundingClientRect().width === 0, null, { timeout: 8000 });
    assert.ok(JSON.parse(await page.evaluate(() => window.__xmc.diagnostics())).floating, 'diagnostics list the floating things');
  });
});

browserTest('the floating Chat button is found by where it sits, even when nothing around it is position:fixed', async (e) => {
  const h = await e.open('/home/', { settings: { v: 8, hideGrokDrawer: true, hideDmDrawer: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => {
      document.getElementById('drawer').remove();
      // a full-screen click-through overlay holding a button that is only laid out in its corner (not fixed itself)
      document.getElementById('layers').insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0;pointer-events:none;z-index:50;display:flex;align-items:flex-end;justify-content:flex-end"><div style="margin:40px;pointer-events:auto"><button id="dmy" aria-label="Open" style="width:52px;height:52px">C</button></div></div>');
    });
    await page.waitForFunction(() => document.getElementById('dmy').getBoundingClientRect().width === 0, null, { timeout: 8000 });
    assert.ok(JSON.parse(await page.evaluate(() => window.__xmc.diagnostics())).corner, 'diagnostics list what is in the corner');
  });
});

browserTest('with X\'s right sidebar hidden, the floating Grok and Chat buttons get a strip of their own', async (e) => {
  const h = await e.open('/home/', { settings: { v: 8, hideSidebar: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.querySelector('[data-xmc-grok]') && document.querySelector('[data-xmc-dm]'), null, { timeout: 8000 });
    await page.waitForFunction(() => { const r = document.getElementById('xmc-root').getBoundingClientRect(); return innerWidth - r.right > 40; }, null, { timeout: 8000 });
    const r = await page.evaluate(() => {
      const root = document.getElementById('xmc-root').getBoundingClientRect();
      const btn = ['grokb', 'dmb'].map((id) => document.getElementById(id).getBoundingClientRect());
      return { clear: btn.every((b) => b.left >= root.right), stacked: Math.abs(btn[0].left - btn[1].left) < 5 };
    });
    assert.deepEqual(r, { clear: true, stacked: true }, 'the columns stop short of the buttons, which stay stacked');
  });
  const off = await e.open('/home/', { settings: { v: 8, hideSidebar: true, hideGrokDrawer: true, hideDmDrawer: true } });
  await checked(off, async () => {
    await e.ready(off.page);
    await off.page.waitForTimeout(1500);
    assert.equal(await off.page.evaluate(() => innerWidth - document.getElementById('xmc-root').getBoundingClientRect().right), 0, 'no strip when both are hidden');
  });
});

browserTest('a big page wrapper in the corner is never mistaken for a button (the columns stay whole)', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => {
      document.getElementById('drawer').remove();
      document.getElementById('react-root').insertAdjacentHTML('beforeend', '<div id="wrapall" style="position:fixed;inset:0;z-index:1"></div>');
    });
    await page.waitForTimeout(3500);
    assert.equal(await page.evaluate(() => document.getElementById('xmc-root').style.clipPath), '', 'no hole cut in the columns');
    assert.equal(await page.evaluate(() => document.getElementById('wrapall').hasAttribute('data-xmc-dm')), false);
  });
});

browserTest('switching to a tab not seen yet keeps the old posts (dimmed) until the new feed arrives, and never falls back to X\'s page', async (e) => {
  const h = await e.open('/home/', { settings: { v: 8, hideForYou: false, keepFollowing: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(11000); // longer than the "no data" clock, which used to count from the page load
    await page.evaluate(() => { window.__delay = 2500; });
    const before = await page.evaluate(() => window.__xmc.view.feedKey);
    await page.locator('.xmc-bar button', { hasText: 'For you' }).first().click();
    await page.waitForTimeout(800);
    const mid = await page.evaluate(() => ({ cards: window.__xmc.view.cards.length, dim: document.getElementById('xmc-root').classList.contains('xmc-switching'), on: document.documentElement.classList.contains('xmc-on') }));
    assert.ok(mid.cards > 0 && mid.dim, 'the old posts stay on screen, dimmed, while the new feed loads');
    assert.ok(mid.on, 'columns are still showing');
    await page.waitForFunction((k) => window.__xmc.view.feedKey && window.__xmc.view.feedKey !== k && !document.getElementById('xmc-root').classList.contains('xmc-switching'), before, { timeout: 15000 });
    assert.ok(await page.evaluate(() => document.documentElement.classList.contains('xmc-on')), 'still columns, not X\'s page');
  });
}, 90000);

browserTest('on a very slow connection the tab you switched to is still shown when its feed finally arrives (after we had stopped waiting)', async (e) => {
  const h = await e.open('/home/', { settings: { v: 8, hideForYou: false, keepFollowing: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(2500);
    await page.evaluate(() => { window.__delay = 14500; });
    const before = await page.evaluate(() => window.__xmc.view.feedKey);
    await page.locator('.xmc-bar button', { hasText: 'For you' }).first().click();
    await page.waitForFunction((k) => window.__xmc.view.feedKey && window.__xmc.view.feedKey !== k && !document.getElementById('xmc-root').classList.contains('xmc-switching'), before, { timeout: 40000 });
    assert.ok(await page.evaluate(() => document.documentElement.classList.contains('xmc-on')), 'still columns, not X\'s page');
  });
}, 90000);

browserTest('a person\'s thread is one card with the rest folded under it (and ordinary cards when that is off)', async (e) => {
  const h = await e.open('/threads/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const ids = await page.evaluate(() => window.__xmc.view.cards.map((t) => t.id));
    assert.ok(ids.includes('89995'), 'the first post of the thread has a card');
    assert.ok(!ids.includes('89996') && !ids.includes('89997'), 'its replies to themselves do not have cards of their own');
    const toggle = page.locator('.xmc-thread-toggle').first();
    assert.equal((await toggle.innerText()).trim(), '2 more posts in this thread');
    assert.equal(await page.locator('.xmc-thread-list').first().isVisible(), false);
    await toggle.click();
    assert.equal(await page.locator('.xmc-thread-list').first().locator('.xmc-tpost').count(), 2);
    assert.equal(await page.evaluate(() => location.pathname), '/threads/', 'opening the thread does not leave the page');
    await toggle.click();
    assert.equal(await page.locator('.xmc-thread-list').first().isVisible(), false);
  });
  const off = await e.open('/threads/', { settings: { v: 8, foldThreads: false } });
  await checked(off, async () => {
    await e.ready(off.page);
    const ids = await off.page.evaluate(() => window.__xmc.view.cards.map((t) => t.id));
    assert.ok(ids.includes('89996') && ids.includes('89997'), 'ordinary cards');
    assert.equal(await off.page.locator('.xmc-thread-toggle').count(), 0);
  });
});

browserTest('a single picture is trimmed to a sensible shape unless you ask for it in full', async (e) => {
  const cap = await e.open('/home/');
  await checked(cap, async () => {
    await e.ready(cap.page);
    const r = await cap.page.evaluate(() => { const b = document.querySelector('.xmc-media.single:has(> img)'); return b ? { cls: b.classList.contains('xmc-cap'), max: getComputedStyle(b).maxHeight } : null; });
    assert.ok(r && r.cls && r.max !== 'none', 'trimmed by default');
  });
  const full = await e.open('/home/', { settings: { v: 8, tallPhotos: 'full' } });
  await checked(full, async () => {
    await e.ready(full.page);
    assert.equal(await full.page.evaluate(() => !!document.querySelector('.xmc-media.xmc-cap:not(:has(video))')), false); // (a video keeps its 4:5 limit: in full it is in the open post)
  });
});

browserTest('the volume you set on a video is remembered for the next one', async (e) => {
  const h = await e.open('/home/', { settings: { v: 8, volume: 0.4, videoMuted: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const start = await page.evaluate(() => { const v = document.querySelector('.xmc-card video:not([data-gif])'); return v ? { volume: v.volume, muted: v.muted } : null; });
    assert.deepEqual(start, { volume: 0.4, muted: true }, 'starts the way it was left');
    const stored = () => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('xmc.settings')).volume; } catch { return null; } });
    await page.evaluate(() => { const v = document.querySelector('.xmc-card video:not([data-gif])'); v.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); v.volume = 0.7; v.muted = false; });
    await page.waitForFunction(() => { try { return JSON.parse(localStorage.getItem('xmc.settings')).volume === 0.7; } catch { return false; } }, null, { timeout: 5000 });
    await page.waitForTimeout(2200); // the pointer is long gone: changes we make ourselves must not be saved
    await page.evaluate(() => { document.querySelector('.xmc-card video:not([data-gif])').volume = 0.2; });
    await page.waitForTimeout(500);
    assert.equal(await stored(), 0.7);
  });
});

browserTest('the settings page offers starting points as radio buttons (one picked), and one applies', async (e) => {
  const h = await e.open('/ext/options.html');
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#sec-presets #preset-calm');
    assert.equal(await page.locator('#sec-presets input[type=radio]').count(), 5, 'four presets and Custom');
    await page.locator('#preset-calm').check();
    await page.waitForFunction(() => document.getElementById('preset-calm').checked && !document.getElementById('preset-custom').checked);
    assert.equal(await page.locator('#opt-onlyFollowed').isChecked(), true);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('xmc.settings')));
    assert.equal(saved.onlyFollowed, true);
    await page.locator('#preset-plain').check();
    await page.waitForFunction(() => document.getElementById('preset-plain').checked && !document.getElementById('preset-calm').checked);
    assert.equal(await page.locator('#opt-onlyFollowed').isChecked(), false);
    await page.locator('#preset-media').check(); // Media wall is picked and stays picked (it used to fall back to the first preset that still matched)
    await page.waitForFunction(() => document.getElementById('preset-media').checked && !document.getElementById('preset-plain').checked && !document.getElementById('preset-calm').checked);
    assert.equal(await page.locator('#opt-maxAutoCols').inputValue(), '8');
    assert.equal(await page.locator('#opt-autoplayVideo').inputValue(), 'muted');
    await page.locator('#preset-reels').check(); // Reels: the panel plays videos with sound and goes on by itself; and the Show list is set to Media, which is not part of what ticks it
    await page.waitForFunction(() => document.getElementById('preset-reels').checked && !document.getElementById('preset-media').checked);
    assert.equal(await page.locator('#opt-panelVideo').inputValue(), 'sound');
    assert.equal(await page.locator('#opt-reels').isChecked(), true);
    assert.equal(await page.locator('#opt-videoEnd').inputValue(), 'loop', 'videos repeat (many on X are made to loop)');
    assert.equal(await page.locator('#opt-skipSeen').isChecked(), true);
    assert.equal(await page.locator('#opt-keysAdvance').isChecked(), true);
    assert.equal(await page.locator('#opt-autoplayVideo').inputValue(), 'off', 'nothing plays behind the panel');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('xmc.settings')).filter), 'media');
    await page.locator('#preset-calm').check(); // and Calm takes the wall away again
    await page.waitForFunction(() => document.getElementById('preset-calm').checked && !document.getElementById('preset-media').checked);
    assert.equal(await page.locator('#opt-maxAutoCols').inputValue(), '5');
    await page.locator('#preset-custom').check(); // Custom can be chosen by hand, and changes nothing
    await page.waitForFunction(() => document.getElementById('preset-custom').checked && !document.getElementById('preset-calm').checked);
    assert.equal(await page.locator('#opt-onlyFollowed').isChecked(), true, 'the settings are as they were');
    await page.locator('#preset-plain').check();
    await page.waitForFunction(() => document.getElementById('preset-plain').checked && !document.getElementById('preset-custom').checked);
    await page.locator('#opt-hideTrending').check(); // now it matches none of them
    await page.waitForFunction(() => document.getElementById('preset-custom').checked && !document.getElementById('preset-plain').checked);
  });
});

browserTest('the gear opens the settings in a panel over the page (no new tab); a change in it applies at once; Esc, the Close button, the gear and a press outside put it away', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const tabs = () => page.context().pages().length;
    const before = tabs();
    const frameOf = () => page.frames().find((f) => /popup\.html/.test(f.url()));
    await page.locator('.xmc-gear').click();
    await page.waitForSelector('#xmc-settings iframe');
    await page.waitForFunction(() => { const f = document.querySelector('#xmc-settings iframe'); return f && f.contentDocument && f.contentDocument.querySelector('#sections section h2 button.fold'); }, null, { timeout: 8000 });
    assert.equal(tabs(), before, 'no new tab');
    const box = await page.evaluate(() => { const r = document.getElementById('xmc-settings').getBoundingClientRect(); return { right: Math.round(innerWidth - r.right), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; });
    assert.ok(box.w >= 400 && box.h >= 500 && box.top < 80 && box.right < 40, 'a panel at the top right: ' + JSON.stringify(box));
    const f = frameOf();
    assert.ok(f, 'the settings page is in the frame');
    await f.locator('#sections h2 button.fold', { hasText: 'Algorithmic content' }).click();
    await f.locator('#opt-onlyFollowed').check();
    await page.waitForFunction(() => window.__xmc.settings.onlyFollowed === true, null, { timeout: 5000 });
    // Esc with the keyboard in the panel
    await page.keyboard.press('Escape');
    await page.waitForSelector('#xmc-settings', { state: 'detached', timeout: 4000 });
    // the gear again opens it, and again puts it away
    await page.locator('.xmc-gear').click(); await page.waitForSelector('#xmc-settings iframe');
    await page.locator('.xmc-gear').click({ force: true }); // (the gear is under the backdrop now: the press is outside the panel too)
    await page.waitForSelector('#xmc-settings', { state: 'detached', timeout: 4000 });
    // the Close button in the panel
    await page.locator('.xmc-gear').click(); await page.waitForSelector('#xmc-settings iframe');
    await page.waitForFunction(() => { const f = document.querySelector('#xmc-settings iframe'); return f && f.contentDocument && f.contentDocument.querySelector('#close-panel') && !f.contentDocument.querySelector('#close-panel').hidden; }, null, { timeout: 8000 });
    await frameOf().locator('#close-panel').click();
    await page.waitForSelector('#xmc-settings', { state: 'detached', timeout: 4000 });
    // a press on the page outside it
    await page.locator('.xmc-gear').click(); await page.waitForSelector('#xmc-settings iframe');
    await page.mouse.click(300, 600);
    await page.waitForSelector('#xmc-settings', { state: 'detached', timeout: 4000 });
    assert.equal(tabs(), before, 'and still no new tab');
  });
}, 90000);

browserTest('with the settings panel open, the menu, the columns and the right panel stay exactly where they are (it lies over them; the pin check does not take it for a broken pin)', async (e) => {
  const h = await e.open('/home/', { width: 1900, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1500);
    const look = () => page.evaluate(() => {
      const r = document.getElementById('xmc-root'), raw = window.__xmc.diagnostics();
      const d = { navFallback: /"navFallback":true/.test(raw), sideFallback: /"sideFallback":true/.test(raw) };
      return { left: r.style.left, right: r.style.right, cols: document.querySelectorAll('.xmc-col').length, colw: Math.round(document.querySelector('.xmc-col').getBoundingClientRect().width), root: Math.round(r.getBoundingClientRect().width), navFallback: d.navFallback, sideFallback: d.sideFallback, pinnedNav: document.querySelector('header[role="banner"]').dataset.xmcStyle !== undefined, pinnedSide: document.querySelector('[data-testid="sidebarColumn"]').dataset.xmcStyle !== undefined };
    });
    const before = await look();
    assert.equal(before.navFallback, false); assert.equal(before.sideFallback, false);
    await page.locator('.xmc-gear').click();
    await page.waitForSelector('#xmc-settings iframe');
    await page.waitForTimeout(4500); // (the pin check looks every half second and gives up after three misses)
    const during = await look();
    assert.deepEqual(during, before, 'nothing moved or resized while the panel was open');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#xmc-settings', { state: 'detached' });
    await page.waitForTimeout(800);
    assert.deepEqual(await look(), before, 'and nothing after it closed');
  });
}, 90000);

browserTest('if the settings panel does not come up, the settings page opens in a tab as before', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.route('**/ext/popup.html**', (r) => r.abort());
    await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    await page.locator('.xmc-gear').click();
    await page.waitForFunction(() => window.__opened.length === 1, null, { timeout: 8000 });
    assert.match(await page.evaluate(() => window.__opened[0]), /options\.html/);
    assert.equal(await page.locator('#xmc-settings').count(), 0, 'the empty panel is gone');
  });
}, 60000);

browserTest('the panel can be opened at a section (Mute words opens Muting & filtering)', async (e) => {
  const h = await e.open('/ext/popup.html?framed=1&theme=dark#sec-muting', { width: 440, height: 600 });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#sections section.open');
    assert.equal(await page.locator('#sections section.open').getAttribute('id'), 'sec-muting');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark', 'in X\'s colours');
  });
});

browserTest('the toolbar button\'s panel has the settings in sections that fold out, one at a time, and a search that opens the ones with a match', async (e) => {
  const h = await e.open('/ext/popup.html', { width: 440, height: 600 });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#sections section h2 button.fold');
    const folds = await page.locator('#sections h2 button.fold').allInnerTexts();
    assert.ok(folds.length >= 9, 'a heading for each section: ' + folds.join(' | '));
    assert.ok(folds.some((t) => /Presets/.test(t)) && folds.some((t) => /Home timeline/.test(t)) && folds.some((t) => /Posts/.test(t)), 'the sections of the settings page: ' + folds.join(' | '));
    assert.equal(await page.locator('#sections section.open').count(), 0, 'all folded to begin with');
    assert.equal(await page.locator('#opt-onlyFollowed').isVisible(), false, 'and what is inside them is not in the way');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('nav#nav')).display), 'none', 'no side list: the headings are the list');
    await page.locator('#sections h2 button.fold', { hasText: 'Algorithmic content' }).click();
    await page.waitForSelector('#opt-onlyFollowed', { state: 'visible' });
    assert.equal(await page.locator('#sections h2 button.fold[aria-expanded="true"]').count(), 1);
    await page.locator('#opt-onlyFollowed').check();
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('xmc.settings')));
    assert.equal(saved.onlyFollowed, true, 'a change in the panel is saved as on the settings page');
    await page.locator('#sections h2 button.fold', { hasText: 'Home timeline' }).click(); // another one: the first folds
    await page.waitForSelector('#opt-onlyFollowed', { state: 'hidden' });
    assert.equal(await page.locator('#sections section.open').count(), 1, 'one open at a time');
    // the search: every section with a match is open, and folds back when it is cleared
    await page.locator('#opt-search').fill('trending');
    await page.waitForFunction(() => [...document.querySelectorAll('#sections .item[data-key]')].some((i) => !i.hidden && i.offsetHeight > 0 && /trending/i.test(i.textContent)), null, { timeout: 4000 });
    assert.ok((await page.locator('#sections section:not([hidden])').count()) >= 1);
    await page.locator('#opt-search').fill('');
    await page.waitForFunction(() => document.querySelectorAll('#sections section.open').length === 1 && !document.body.classList.contains('finding'));
    // the one left open is open next time
    await page.reload();
    await page.waitForSelector('#sections section.open h2 button.fold');
    assert.match(await page.locator('#sections section.open h2 button.fold').innerText(), /Home timeline/);
    assert.equal(await page.locator('#open-full').count(), 1, 'a way to the whole page');
    // what is pressed in it is big enough and has a name
    const audit = await page.evaluate((fn) => (0, eval)('(' + fn + ')')('body'), auditInPage.toString());
    assert.deepEqual({ small: audit.small, unnamed: audit.unnamed }, { small: [], unnamed: [] }, 'targets in the panel: ' + JSON.stringify(audit));
  });
});

browserTest('a list page: the list\'s name is in the tab title and at the left of the top bar; the columns\u2019 scrollbar is a normal width', async (e) => {
  const h = await e.open('/i/lists/123/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.title === 'Psyop / X', null, { timeout: 8000 });
    assert.equal((await page.locator('.xmc-pagetitle').innerText()).trim(), 'Psyop');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.xmc-scroller')).scrollbarWidth), 'none', 'the browser\u2019s bar is off: the columns draw their own');
    assert.ok((await page.evaluate(() => document.querySelector('.xmc-cscroll').getBoundingClientRect().width || parseFloat(getComputedStyle(document.querySelector('.xmc-cscroll')).width))) >= 10, 'and it is not a thin one');
  });
});

browserTest('sensitive pictures in comments follow the sensitive-media setting', async (e) => {
  const open = async (settings) => {
    const h = await e.open('/home/', { settings: Object.assign({ v: 9, commentsIn: 'card' }, settings || {}) });
    await e.ready(h.page);
    await h.page.locator('.xmc-card [data-act="reply"]').first().click();
    await h.page.waitForSelector('.xmc-replies .xmc-ritem');
    return h;
  };
  const blur = await open();
  await checked(blur, async () => {
    assert.equal(await blur.page.locator('.xmc-rmedias.sensitive').count(), 1, 'blurred by default');
    await blur.page.locator('.xmc-rmedias.sensitive .xmc-reveal').click();
    assert.equal(await blur.page.locator('.xmc-rmedias.sensitive').count(), 0, 'one click shows it');
  });
  const hide = await open({ nsfw: 'hide' });
  await checked(hide, async () => {
    assert.equal(await hide.page.locator('.xmc-rmedias').count(), 0, 'the sensitive comment is left out');
    assert.equal(await hide.page.locator('.xmc-replies .xmc-ritem').count(), 5);
  });
});

browserTest('on X\'s own post page, "Sensitive media: Show" presses X\'s notice for you (and only then)', async (e) => {
  const gate = (h) => h.page.evaluate(() => window.__gate || 0);
  const normal = await e.open('/user/status/90001/');
  await checked(normal, async () => {
    await normal.page.waitForFunction(() => document.querySelectorAll('.xmc-nat').length === 7, null, { timeout: 15000 });
    await normal.page.waitForTimeout(2500);
    assert.equal(await gate(normal), 0);
  });
  const show = await e.open('/user/status/90001/', { settings: { v: 8, nsfw: 'show' } });
  await checked(show, async () => {
    await show.page.waitForFunction(() => window.__gate === 1, null, { timeout: 8000 });
    await show.page.waitForTimeout(2500);
    assert.equal(await gate(show), 1, 'pressed once, not over and over');
  });
});

browserTest('Grok\'s floating button lines up beside Chat\'s even when its wrapper is bigger than the button', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { const w = document.getElementById('grokb').parentElement; w.style.cssText = 'padding:0 0 34px 22px;'; });
    await page.waitForFunction(() => document.querySelector('[data-xmc-docked]'), null, { timeout: 8000 });
    await page.waitForFunction(() => {
      const g = document.getElementById('grokb').getBoundingClientRect(), c = document.getElementById('dmb').getBoundingClientRect();
      return Math.abs(g.bottom - c.bottom) <= 2 && Math.abs(g.right - (c.left - 12)) <= 2;
    }, null, { timeout: 8000 });
  });
});

browserTest('the new X: a profile whose first posts come inside the page (no request) gets columns, and its later pages join the same feed', async (e) => {
  const h = await e.open('/user5?newx=1&stream=1', { width: 1600, height: 850, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    assert.equal(await page.evaluate(() => window.__streamed), true, 'the stand-in took its first page from the page itself');
    await page.waitForFunction(() => window.__xmc.view.cards.length >= 10, null, { timeout: 20000 });
    const st = await page.evaluate(() => ({ failed: window.__xmc.state.failed, key: window.__xmc.view.feedKey }));
    assert.ok(!st.failed, 'no fail-open: ' + st.failed);
    assert.match(st.key, /^UserOriginalsTimeline\|.*@user5$/, st.key);
    await page.waitForSelector('.xmc-profile:not([hidden]) .xmc-pname', { timeout: 10000 });
    const head = await page.locator('.xmc-profile').innerText();
    for (const part of ['Streamed Five', 'A bio that came inside the page', 'Low Orbit', 'Joined June 2008', '4,321', '12 Following']) assert.ok(head.replace(/4\.3K/, '4,321').includes(part), part + ' in the header (the profile came inside the page too): ' + head);
    const before = await page.evaluate(() => window.__xmc.view.cards.length);
    await page.evaluate(() => { const s = document.querySelector('.xmc-scroller'); s.scrollTop = s.scrollHeight; });
    await page.waitForFunction((n) => window.__xmc.view.cards.length > n, before, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__xmc.view.feedKey), st.key, 'the next page went into the same feed');
  });
}, 120000);

browserTest('a profile\'s header (name, bio, counts) is shown above its posts, and its name stays in the top bar', async (e) => {
  const h = await e.open('/user5/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-profile:not([hidden]) .xmc-pname');
    const text = await page.locator('.xmc-profile').innerText();
    for (const part of ['User Five', '@user5', 'Bio of user five', 'Valley Forge', 'Joined June 2008', '97 Following', '1.2K Followers']) assert.ok(text.includes(part), part + ' in: ' + text);
    assert.equal((await page.locator('.xmc-pagetitle').innerText()).trim(), 'User Five');
  });
  const off = await e.open('/user5/', { settings: { v: 8, profileHeader: false } });
  await checked(off, async () => {
    await e.ready(off.page);
    await off.page.waitForTimeout(1500);
    assert.equal(await off.page.locator('.xmc-profile:not([hidden])').count(), 0);
  });
});

browserTest('on a profile\'s Replies tab a reply shows the post it answers, in its own card', async (e) => {
  const h = await e.open('/user6/with_replies/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const ids = await page.evaluate(() => window.__xmc.view.cards.map((t) => t.id));
    assert.ok(ids.includes('89998'), 'the reply has a card');
    assert.ok(!ids.includes('789998'), 'the post it answers has no card of its own here');
    const card = page.locator('.xmc-card', { has: page.locator('.xmc-pctx') }).first();
    assert.equal(await card.locator('.xmc-pctx').count(), 2, 'the whole chain above it, not just one post');
    assert.match(await card.locator('.xmc-pctx').first().innerText(), /tweet 889998/, 'oldest first');
    assert.match(await card.locator('.xmc-pctx').nth(1).innerText(), /tweet 789998/);
    assert.equal(await card.locator('.xmc-reply').count(), 0, 'no separate "Replying to" line');
    assert.equal(await card.locator('.xmc-pctx .xmc-media img').count(), 1, 'its picture is shown too, as on X');
  });
});

browserTest('a profile\'s header is a copy of X\'s own: its links open, and its buttons press the real ones', async (e) => {
  const h = await e.open('/user7/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-profile.xmc-native [data-testid="UserName"]', { timeout: 8000 });
    const text = await page.locator('.xmc-profile').innerText();
    for (const part of ['Seven Name', '@user7', 'Bio seven', 'example.org', 'Somewhere', 'Joined May 2010', '12 Following', '34 Followers', 'Following']) assert.ok(text.includes(part), part + ' in: ' + text);
    assert.equal(await page.locator('.xmc-profile img').count(), 2, 'the banner and the picture came along');
    assert.equal(await page.locator('.xmc-profile [id]').count(), 0, 'no duplicate ids');
    assert.equal((await page.locator('.xmc-pagetitle').innerText()).trim(), 'Seven Name');
    // Followers is underlined while the pointer is on it, as on X
    await page.locator('.xmc-profile a', { hasText: '34 Followers' }).hover();
    assert.match(await page.evaluate(() => getComputedStyle([...document.querySelectorAll('.xmc-profile a')].find((x) => /Followers/.test(x.textContent))).textDecorationLine), /underline/);
    // a link inside X's own pages opens as it does elsewhere here (a new tab)
    const opened = h.page.context().waitForEvent('page');
    await page.locator('.xmc-profile a', { hasText: '34 Followers' }).click();
    assert.match((await opened).url(), /\/user7\/verified_followers$/);
    // pointing at Joined marks it for the underline (whatever :hover does), and pressing it brings X's popup up under it, not where X's hidden header is
    await page.locator('.xmc-profile [role="button"]', { hasText: 'Joined' }).hover();
    assert.equal(await page.evaluate(() => !!document.querySelector('.xmc-profile [data-xmc-hover]')), true, 'marked while pointed at');
    await page.locator('.xmc-profile [role="button"]', { hasText: 'Joined' }).click();
    await page.waitForSelector('[data-testid="aboutpop"]', { timeout: 5000 });
    await page.waitForFunction(() => { const p = document.querySelector('[data-testid="aboutpop"]'), j = [...document.querySelectorAll('.xmc-profile [role="button"]')].find((x) => /Joined/.test(x.textContent)); if (!p || !j) return false; const a = p.getBoundingClientRect(), b = j.getBoundingClientRect(); return Math.abs(a.left - b.left) < 20 && a.top >= b.bottom - 2 && a.top < b.bottom + 40; }, null, { timeout: 4000 });
    await page.evaluate(() => document.querySelectorAll('#layers > *').forEach((x) => x.remove())); // (it used to press the page's top left corner to close it: that is X's logo, which goes Home before the logo's fold toggle is set up)
    // a button presses X's real one (Unfollow is asked on the card first, and then X's own button and question are pressed)
    await page.locator('.xmc-profile [data-testid="user7-unfollow"]').click();
    await page.waitForFunction(() => /Unfollow @user7\?/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 4000 });
    await page.locator('#xmc-toast .xmc-undo').click();
    await page.waitForFunction(() => window.__unfollowPressed === 1 && window.__unfollowed === 1, null, { timeout: 8000 });
  });
});

browserTest('the new X: a profile\'s header (siblings of the tab bar, no test ids) is copied, and Message, Follow, Unfollow and More press X\'s own', async (e) => {
  const h = await e.open('/user7/?newx=1', { width: 1600, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-profile.xmc-native', { timeout: 8000 });
    const text = await page.locator('.xmc-profile').innerText();
    for (const part of ['Seven Name', '@user7', 'Bio seven', 'Joined May 2010', '12 Following', '34 Followers', 'Message', 'Following']) assert.ok(text.includes(part), part + ' in: ' + text);
    assert.equal(await page.locator('.xmc-profile [id]').count(), 0, 'no duplicate ids');
    const acts = () => page.evaluate(() => (window.__actions || []).join(' '));
    await page.locator('.xmc-profile button', { hasText: 'Message' }).click();
    await page.waitForFunction(() => (window.__actions || []).includes('message:user7'), null, { timeout: 4000 });
    // Following (aria-haspopup="dialog", as on the new X): X's own question comes up in front of the columns, and is answered there
    await page.locator('.xmc-profile button', { hasText: 'Following' }).click();
    await page.waitForSelector('#newx-unq [role="dialog"]', { timeout: 4000 });
    await page.waitForTimeout(700); // (past any out-of-sight press, which would hide it)
    const front = await page.evaluate(() => { const q = document.querySelector('#newx-unq [role="dialog"]'), r = q.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { onTop: q.contains(hit), shown: getComputedStyle(q.parentElement).opacity, toast: !document.getElementById('xmc-toast').hidden && /Unfollow/.test(document.getElementById('xmc-toast').textContent) }; });
    assert.deepEqual(front, { onTop: true, shown: '1', toast: false }, 'X\u2019s question is in front, and not asked again on the card');
    assert.equal(await acts(), 'message:user7', 'nothing pressed in it for the person');
    await page.locator('#newx-unyes').click();
    await page.waitForFunction(() => (window.__actions || []).includes('unfollow:user7'), null, { timeout: 8000 }).catch(async () => assert.fail('not unfollowed: ' + await acts()));
    await page.waitForFunction(() => [...document.querySelectorAll('.xmc-profile button')].some((b) => b.textContent.trim() === 'Follow'), null, { timeout: 4000 });
    // Follow presses X's at once
    await page.locator('.xmc-profile button', { hasText: /^Follow$/ }).click();
    await page.waitForFunction(() => (window.__actions || []).includes('follow:user7'), null, { timeout: 4000 });
    await page.waitForFunction(() => [...document.querySelectorAll('.xmc-profile button')].some((b) => b.textContent.trim() === 'Following'), null, { timeout: 4000 });
    // More: X's menu comes up under the card's button, where it can be seen
    await page.locator('.xmc-profile button[aria-label="More"]').click();
    await page.waitForSelector('#newx-hmenu [role="menu"]', { timeout: 4000 });
    const r = await page.waitForFunction(() => { const m = document.querySelector('#newx-hmenu [role="menu"]'), b = document.querySelector('.xmc-profile button[aria-label="More"]'); if (!m || !b) return false; const a = m.getBoundingClientRect(), c = b.getBoundingClientRect(); const top = document.elementFromPoint(a.left + 10, a.top + 10); return Math.abs(a.top - c.bottom) < 30 && m.contains(top); }, null, { timeout: 4000 }).then(() => true, () => false);
    assert.ok(r, 'the menu sits under the card\'s More, on top');
  });
});

browserTest('a profile\'s header is the first card of the first column, with the posts flowing beside it', async (e) => {
  const h = await e.open('/user7/', { width: 1900, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-profile.xmc-native', { timeout: 8000 });
    await page.waitForTimeout(600);
    const r = await page.evaluate(() => {
      const head = document.querySelector('.xmc-profile').getBoundingClientRect();
      const cols = [...document.querySelectorAll('.xmc-col')];
      const first = cols[0].getBoundingClientRect(), second = cols[1].querySelector('.xmc-card').getBoundingClientRect();
      const under = cols[0].querySelector('.xmc-card').getBoundingClientRect();
      return { inFirst: cols[0].contains(document.querySelector('.xmc-profile')), atTopLeft: Math.abs(head.left - first.left) < 2 && Math.abs(head.top - first.top) < 2,
        besideIsLevel: Math.abs(second.top - head.top) < 4, firstPostBelow: under.top >= head.bottom, cols: cols.length };
    });
    assert.ok(r.cols >= 2, 'several columns');
    assert.deepEqual({ inFirst: r.inFirst, atTopLeft: r.atTopLeft, besideIsLevel: r.besideIsLevel, firstPostBelow: r.firstPostBelow }, { inFirst: true, atTopLeft: true, besideIsLevel: true, firstPostBelow: true });
  });
});

browserTest('a profile\'s header stays up while X\'s hidden page is away on a post (comments, translating, liking), instead of going and not coming back', async (e) => {
  const h = await e.open('/user7/', { width: 1900, height: 900, settings: { v: 9, commentsIn: 'card', hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-profile.xmc-native:not([hidden])', { timeout: 8000 });
    await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 1800)); await route.continue().catch(() => {}); }); // (X takes a moment, as it does)
    const seen = await page.evaluate(async () => {
      const log = { samples: 0, onPost: 0, hidden: 0, gone: 0, emptied: 0 };
      const card = [...document.querySelectorAll('.xmc-card')].find((c) => c.querySelector('[data-act="reply"]'));
      card.querySelector('[data-act="reply"]').click(); // X's hidden page goes to the post to fetch its comments
      for (let i = 0; i < 110; i++) {
        await new Promise((r) => setTimeout(r, 25));
        log.samples++;
        if (/\/status\//.test(location.pathname)) log.onPost++;
        const p = document.querySelector('.xmc-profile');
        if (!p || !p.isConnected) log.gone++; else { if (p.hidden) log.hidden++; if (!p.querySelector('[data-testid="UserName"]')) log.emptied++; }
      }
      return log;
    });
    assert.ok(seen.onPost > 20, 'the hidden page really was on the post for a while: ' + seen.onPost + ' of ' + seen.samples);
    assert.deepEqual({ gone: seen.gone, hidden: seen.hidden, emptied: seen.emptied }, { gone: 0, hidden: 0, emptied: 0 }, 'the header was missing or hidden during the visit: ' + JSON.stringify(seen));
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('.xmc-profile.xmc-native:not([hidden]) [data-testid="UserName"]').count(), 1, 'and it is still there once the hidden page is back');
  });
}, 90000);

browserTest('the post a reply answers is set in the same size as the reply', async (e) => {
  const h = await e.open('/user6/with_replies/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const sizes = await page.evaluate(() => { const c = document.querySelector('.xmc-card:has(.xmc-pctx)'); return [getComputedStyle(c.querySelector('.xmc-pctx-text')).fontSize, getComputedStyle(c.querySelector(':scope > .xmc-text')).fontSize]; });
    assert.equal(sizes[0], sizes[1]);
  });
});

browserTest('a new set of posts fades up once, and the motion switches off for people who ask for less', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const started = await page.evaluate(() => { document.querySelector('.xmc-showbtn').click(); document.querySelectorAll('.xmc-menu button')[1].click(); return document.querySelector('.xmc-cols').classList.contains('xmc-enter'); });
    assert.equal(started, true);
    await page.waitForFunction(() => !document.querySelector('.xmc-cols').classList.contains('xmc-enter'), null, { timeout: 3000 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => { document.querySelector('.xmc-showbtn').click(); document.querySelectorAll('.xmc-menu button')[0].click(); });
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.xmc-cols')).animationName), 'none');
  });
});

browserTest('cards sit a little off the page, and "Card background: None" puts them back on it', async (e) => {
  const bg = (page) => page.evaluate(() => getComputedStyle(document.querySelector('.xmc-card')).backgroundColor);
  const raised = await e.open('/home/');
  await checked(raised, async () => {
    await e.ready(raised.page);
    assert.notEqual(await bg(raised.page), 'rgba(0, 0, 0, 0)', 'a tint');
    assert.notEqual(await raised.page.evaluate(() => getComputedStyle(document.querySelector('.xmc-card')).borderTopColor), 'rgba(0, 0, 0, 0)', 'and a hairline edge');
  });
  const flat = await e.open('/home/', { settings: { v: 8, cardStyle: 'flat' } });
  await checked(flat, async () => {
    await e.ready(flat.page);
    assert.equal(await bg(flat.page), 'rgba(0, 0, 0, 0)');
  });
});

browserTest('on X\'s own pages the sensitive-media setting works on X\'s blur itself: blur, show, or leave the picture out', async (e) => {
  const probe = (page) => page.evaluate(() => ({ filter: getComputedStyle(document.getElementById('blurred')).filter, picture: getComputedStyle(document.getElementById('blurred')).display, notice: getComputedStyle(document.getElementById('notice')).display }));
  const blur = await e.open('/user/status/90001/');
  await checked(blur, async () => {
    await blur.page.waitForFunction(() => document.querySelectorAll('.xmc-nat').length === 7, null, { timeout: 15000 });
    await blur.page.waitForTimeout(1500);
    assert.deepEqual(await probe(blur.page), { filter: 'blur(30px)', picture: 'block', notice: 'block' }, 'X\'s own blur stays');
  });
  const show = await e.open('/user/status/90001/', { settings: { v: 8, nsfw: 'show' } });
  await checked(show, async () => {
    await show.page.waitForFunction(() => getComputedStyle(document.getElementById('blurred')).filter === 'none', null, { timeout: 8000 });
    assert.deepEqual(await probe(show.page), { filter: 'none', picture: 'block', notice: 'none' }, 'unblurred, and X\'s notice gone');
  });
  const hide = await e.open('/user/status/90001/', { settings: { v: 8, nsfw: 'hide' } });
  await checked(hide, async () => {
    await hide.page.waitForFunction(() => getComputedStyle(document.getElementById('blurred')).display === 'none', null, { timeout: 8000 });
    assert.deepEqual(await probe(hide.page), { filter: 'blur(30px)', picture: 'none', notice: 'none' }, 'the picture and its notice are gone');
  });
});

browserTest('clicking a post opens it in a panel over the columns: pictures, words, actions and comments; Esc closes it and nothing moved', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    await page.evaluate(() => { document.querySelector('.xmc-scroller').scrollTop = 300; });
    await page.waitForTimeout(200);
    const before = await page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop);
    // a post with a picture: click its words
    const id = await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelector('.xmc-media img') && x.querySelector(':scope > .xmc-text')); const t = window.__xmc.view.cards.find((x) => x.el === c); c.querySelector(':scope > .xmc-text').click(); return t.id; });
    await page.waitForSelector('.xmc-view .xmc-vpanel');
    assert.equal(await page.locator('.xmc-vmediapane img').count() >= 1, true, 'its picture at full size');
    assert.ok((await page.locator('.xmc-vside .xmc-text').first().innerText()).includes(id), 'its words'); // (the first: the comments may already be there on a slow machine)
    assert.equal(await page.locator('.xmc-vside [data-act="like"]').count(), 1, 'its actions');
    await page.waitForSelector('.xmc-vside .xmc-cbox', { timeout: 20000 }); // and its comments box
    assert.deepEqual(await page.evaluate(() => window.__opened), [], 'no new tab');
    // like from the panel presses X's real button and shows on the card too
    await page.locator('.xmc-vside [data-act="like"]').click();
    await page.waitForFunction((i) => (window.__actions || []).includes('liked:' + i), id, { timeout: 15000 });
    assert.equal(await page.evaluate((i) => window.__xmc.view.cards.find((t) => t.id === i).el.querySelector('.xmc-actions [data-act="like"]').classList.contains('on'), id), true, 'the card shows it too');
    // Shift and an arrow key go to the next post (the arrow alone goes through the post's pictures first)
    await page.keyboard.press('Shift+ArrowRight');
    await page.waitForFunction((i) => !document.querySelector('.xmc-vside .xmc-text') || !document.querySelector('.xmc-vside .xmc-text').innerText.includes(i), id);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view'));
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop), before, 'the columns did not move');
    await page.waitForFunction(() => location.pathname === '/home/', null, { timeout: 15000 }); // X's hidden side finishes fetching comments and steps back
  });
}, 90000);

browserTest('pointing at a picture shows like, repost, save and download on it; they work', async (e) => {
  const h = await e.open('/home/', { settings: { v: 13, actionsRow: 'always' } }); // (with the row shown when you point at the post, the picture's own buttons stand aside for it)
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const media = page.locator('.xmc-card .xmc-media:has(img):not(.sensitive)').first();
    const bar = media.locator('.xmc-hover');
    assert.equal(await bar.evaluate((b) => getComputedStyle(b).opacity), '0', 'hidden until you point');
    await media.hover();
    await page.waitForFunction((el) => getComputedStyle(el).opacity === '1', await bar.elementHandle());
    const id = await page.evaluate(() => { const m = document.querySelector('.xmc-card .xmc-media:hover'); return window.__xmc.view.cards.find((t) => t.el === m.closest('.xmc-card')).id; });
    await bar.locator('[data-act="bookmark"]').click();
    await page.waitForFunction((i) => (window.__actions || []).includes('bm:' + i), id, { timeout: 15000 });
    assert.equal(await page.locator('.xmc-viewer, #xmc-lightbox').count(), 0, 'pressing it did not open the picture');
  });
  const off = await e.open('/home/', { settings: { v: 9, hoverActions: false } });
  await checked(off, async () => {
    await e.ready(off.page);
    assert.equal(await off.page.locator('.xmc-hover').count(), 0);
  });
});

browserTest('a reply sent without the post it answers gets it looked up, out of sight, and the card shows it', async (e) => {
  const h = await e.open('/user6/with_replies/', { width: 1700, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const card = () => page.locator('.xmc-card', { hasText: 'tweet 89995' }).first();
    await card().scrollIntoViewIfNeeded();
    assert.equal(await card().locator('.xmc-reply').count(), 1, 'at first only "Replying to"');
    await page.waitForFunction(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.textContent.includes('tweet 89995') && x.querySelector('.xmc-pctx')); return !!c && c.querySelector('.xmc-pctx').textContent.includes('tweet 555555'); }, null, { timeout: 30000 });
    await page.waitForFunction(() => location.pathname === '/user6/with_replies/', null, { timeout: 15000 });
    assert.equal(await card().locator('.xmc-reply').count(), 0);
  });
}, 90000);

browserTest('the post panel shows what a reply answers above it, once looked up with its comments', async (e) => {
  const h = await e.open('/user6/with_replies/', { width: 1700, height: 900, settings: { v: 9, fetchContext: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const card = page.locator('.xmc-card', { hasText: 'tweet 89995' }).first();
    await page.route(/TweetDetail/, async (r) => { await new Promise((x) => setTimeout(x, 1200)); await r.continue(); }); // (X is slow to answer)
    await card.scrollIntoViewIfNeeded();
    await card.locator(':scope > .xmc-text').click();
    await page.waitForSelector('.xmc-vside .xmc-head');
    const place = () => page.evaluate(() => { const s = document.querySelector('.xmc-view:not(.xmc-out) .xmc-vside'); return { top: s.querySelector('.xmc-head').offsetTop - s.offsetTop - s.scrollTop, ctx: s.querySelectorAll('.xmc-vctx .xmc-pctx').length }; });
    const first = await place();
    assert.equal(first.ctx, 0, 'the post it answers has not arrived yet');
    assert.equal(await page.locator('.xmc-vctx-sk').count(), 1, 'room is kept for it');
    await page.waitForSelector('.xmc-vside .xmc-cbox', { timeout: 25000 });
    assert.match(await page.locator('.xmc-vctx .xmc-pctx').first().innerText(), /tweet 555555/);
    assert.ok(Math.abs((await place()).top - first.top) <= 14, 'the post\'s own words hardly moved when what it answers arrived above them: ' + first.top + ' -> ' + (await place()).top);
    assert.equal(await page.locator('.xmc-vctx-sk').count(), 0, 'the placeholder is gone');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => location.pathname === '/user6/with_replies/', null, { timeout: 15000 });
  });
}, 90000);

browserTest('first run: a short tip says what you can do, and "Got it" keeps it away for good', async (e) => {
  const h = await e.open('/home/', { settings: { hintSeen: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-hint:not([hidden])', { timeout: 8000 });
    const tip = await page.locator('.xmc-hint').innerText();
    for (const line of ['Click a post to open it, or press Enter to open the first one.', 'Esc closes posts and the arrow keys move between posts.', 'Point at a picture to like, repost or save it.', 'Move between opened pictures with your mouse scroll wheel.', 'Settings are under the gear in the upper right.', 'Support us here.']) assert.ok(tip.includes(line), line + ' in: ' + tip);
    assert.equal(await page.locator('.xmc-hint li').count(), 6, 'six lines');
    const look = await page.evaluate(() => { const hint = document.querySelector('.xmc-hint'), r = hint.getBoundingClientRect(), u = hint.querySelector('ul').getBoundingClientRect(), a = hint.querySelector('a'); return { align: getComputedStyle(hint).textAlign, off: Math.round(Math.abs((u.left + u.right) / 2 - (r.left + r.right) / 2)), href: a.href, target: a.target, rel: a.rel }; });
    assert.equal(look.align, 'center');
    assert.ok(look.off <= 2, 'the list is in the middle of the bar: ' + look.off);
    assert.deepEqual({ href: look.href, target: look.target, rel: look.rel }, { href: 'https://ko-fi.com/falsehamartia', target: '_blank', rel: 'noopener noreferrer' });
    await page.locator('.xmc-hint button').click();
    await page.waitForFunction(() => { try { return JSON.parse(localStorage.getItem('xmc.settings')).hintSeen === true; } catch { return false; } });
    await page.reload();
    await e.ready(page);
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('.xmc-hint:not([hidden])').count(), 0);
  });
});

browserTest('the comments button opens the post panel with the reply box ready', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.locator('.xmc-card [data-act="reply"]').first().click();
    await page.waitForSelector('.xmc-view .xmc-vside .xmc-cbox', { timeout: 25000 });
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('xmc-cbox')), true, 'the cursor is in the reply box');
    assert.equal(await page.locator('.xmc-card .xmc-replies').count(), 0, 'nothing opened inside the card');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => location.pathname === '/home/', null, { timeout: 15000 });
  });
}, 90000);

browserTest('the Following tab shows its Popular / Recent arrow from the start, the filter says "Posts only", and Report a problem opens the issue page', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    assert.ok((await page.locator('.xmc-bar1 button', { hasText: 'Following' }).first().innerText()).includes('▾'), 'the arrow is there before anyone has pressed the tab twice');
    assert.equal((await page.locator('.xmc-showbtn').innerText()).trim(), 'Show: Everything');
    await page.locator('.xmc-showbtn').click();
    assert.ok((await page.locator('.xmc-menu button').allInnerTexts()).some((x) => x.includes('Posts only')));
    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    await page.evaluate(() => { document.querySelector('.xmc-card [data-act="more"]').click(); });
    await page.locator('.xmc-menu button', { hasText: 'Report a problem' }).click();
    assert.deepEqual(await page.evaluate(() => window.__opened), ['https://github.com/Lynchalot/multi-column-for-x/issues/new/choose']);
  });
});

browserTest('the Back button closes the post panel, and closing it by hand leaves no extra history behind', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const len0 = await page.evaluate(() => history.length);
    const open = () => page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelector(':scope > .xmc-text')); c.querySelector(':scope > .xmc-text').click(); });
    await open();
    await page.waitForSelector('.xmc-view .xmc-vpanel');
    await page.waitForFunction(() => history.state && history.state.xmcView, null, { timeout: 15000 }); // at once, or the moment a background visit that was running has ended
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector('.xmc-view'), null, { timeout: 5000 });
    await page.waitForFunction(() => location.pathname === '/home/' && !window.__xmc.state.peek, null, { timeout: 20000 }); // (a visit that was under way finishes its own way back first)
    await page.waitForTimeout(800);
    await open();
    await page.waitForSelector('.xmc-view .xmc-vpanel');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view'), null, { timeout: 5000 });
    await page.waitForFunction(() => !(history.state && history.state.xmcView), null, { timeout: 15000 });
    await page.waitForFunction(() => location.pathname === '/home/', null, { timeout: 15000 });
    assert.ok((await page.evaluate(() => history.length)) <= len0 + 2, 'no pile of leftover entries');
  });
}, 90000);

browserTest('resting on a post starts loading its comments; pictures fade in from a tint', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const id = await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected); return t.id; });
    const card = page.locator('.xmc-card').filter({ has: page.locator(`a[href$="/status/${id}"]`) }).first();
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    await card.locator(':scope > .xmc-text').hover();
    await page.waitForFunction((i) => window.__xmc.state.details.has(i), id, { timeout: 25000 });
    await page.waitForFunction(() => location.pathname === '/home/', null, { timeout: 15000 });
    await page.waitForFunction(() => !document.querySelector('.xmc-media.xmc-loading'), null, { timeout: 12000 });
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.xmc-media img')).opacity), '1');
  });
}, 90000);

browserTest('going back fast to posts emptied to save memory: what is on screen is there at once, and nothing moves (it stayed blank for seconds)', async (e) => {
  const h = await e.open('/home/', { width: 2600, height: 1200, settings: { v: 13, hintSeen: true, keysHintSeen: true, cols: 5 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(async () => { // down through the feed until a good many are on the page
      const sc = document.querySelector('.xmc-scroller'), end = Date.now() + 40000;
      while (window.__xmc.view.cards.length < 260 && Date.now() < end) { sc.scrollTop += 900; await new Promise((r) => setTimeout(r, 60)); }
    });
    assert.ok(await page.evaluate(() => window.__xmc.view.cards.length) >= 200, 'enough posts');
    const r = await page.evaluate(async () => {
      const sc = document.querySelector('.xmc-scroller'), wait = (ms) => new Promise((q) => setTimeout(q, ms));
      sc.scrollTop = sc.scrollHeight; await wait(700);
      for (let i = 0; i < 30; i++) { window.__xmc.recycle(false); await wait(20); }
      const emptied = document.querySelectorAll('.xmc-card[data-recycled]').length;
      const blank = () => { const b = sc.getBoundingClientRect(); return [...document.querySelectorAll('.xmc-card[data-recycled]')].filter((c) => { const q = c.getBoundingClientRect(); return q.bottom > b.top && q.top < b.bottom; }).length; };
      const want = Math.round(sc.scrollHeight * 0.25);
      sc.scrollTop = want;
      const before = blank(), tops = [];
      for (let i = 0; i < 4; i++) await new Promise((q) => requestAnimationFrame(q));
      const after = blank();
      for (let i = 0; i < 20; i++) { tops.push(sc.scrollTop); await wait(40); }
      return { emptied, before, after, moved: Math.max(...tops) - Math.min(...tops), off: Math.abs(tops[tops.length - 1] - want) };
    });
    assert.ok(r.emptied > 40 && r.before > 0, 'there was something to fill: ' + JSON.stringify(r));
    assert.equal(r.after, 0, 'nothing empty on screen a few frames later: ' + JSON.stringify(r));
    assert.ok(r.off <= 2 && r.moved <= 2, 'the view stays put: ' + JSON.stringify(r));
  });
}, 120000);

browserTest('posts below the screen are painted well before they are reached (Firefox scrolls on while X keeps the page busy: they came past as empty boxes), and X is not asked for more in the middle of a flick', async (e) => {
  const h = await e.open('/home/', { width: 2600, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, cols: 5 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => window.__xmc.view.cards.length >= 40, null, { timeout: 20000 });
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => {
      const sc = document.querySelector('.xmc-scroller'), top = sc.getBoundingClientRect().top, vh = sc.clientHeight;
      const below = [...document.querySelectorAll('.xmc-card')].filter((c) => { const y = c.getBoundingClientRect().top - top; return y > vh && y < vh * 3; });
      return { n: below.length, empty: below.filter((c) => !c.firstElementChild.checkVisibility({ contentVisibilityAuto: true })).length };
    });
    assert.ok(r.n >= 10, 'there are posts below the screen: ' + JSON.stringify(r));
    assert.equal(r.empty, 0, 'all of them ready to be seen: ' + JSON.stringify(r));
    await page.waitForFunction(() => { const v = window.__xmc.view, f = [...window.__xmc.state.feeds.values()].find((x) => x.key === v.feedKey); return f && f.items.length - v.upto > 140; }, null, { timeout: 40000 }); // (read for a while: plenty is waiting)
    const moves = await page.evaluate(async () => {
      const sc = document.querySelector('.xmc-scroller'); let n = 0;
      const f = [...window.__xmc.state.feeds.values()].find((x) => x.key === window.__xmc.view.feedKey);
      const on = () => { if (f.items.length - window.__xmc.view.upto > 100) n++; }; // (five columns: below a hundred waiting it asks, moving or not)
      sc.scrollTop += 60; await new Promise((q) => setTimeout(q, 200));
      addEventListener('scroll', on);
      for (let i = 0; i < 25; i++) { sc.scrollTop += 60; await new Promise((q) => setTimeout(q, 40)); }
      removeEventListener('scroll', on);
      return n;
    });
    assert.equal(moves, 0, 'X\u2019s hidden list was left alone while the page moved');
  });
}, 90000);

browserTest('near the end of what has loaded, resting on a post does not send X\u2019s page away for its comments: loading more comes first (Zen, five columns: the end came, and waited)', async (e) => {
  const h = await e.open('/home/', { width: 2400, height: 900, settings: { v: 13, hintSeen: true, keysHintSeen: true, cols: 5 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(800);
    await page.route('**/HomeTimeline**', async (route) => { await new Promise((r) => setTimeout(r, 6000)); await route.continue().catch(() => {}); }); // (X slow with the next page)
    const id = await page.evaluate(() => {
      const sc = document.querySelector('#xmc-root .xmc-scroll') || document.scrollingElement;
      const cards = window.__xmc.view.cards.filter((x) => x.counts.reply > 0 && x.el && x.el.isConnected);
      const t = cards[cards.length - 1]; t.el.scrollIntoView({ block: 'center' }); return t.id;
    });
    await page.waitForTimeout(900);
    const box = await page.locator('.xmc-card').filter({ has: page.locator(`a[href$="/status/${id}"]`) }).first().boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + Math.min(60, box.height / 2));
    await page.waitForTimeout(2000);
    assert.equal(await page.evaluate((i) => window.__xmc.state.details.has(i) || !!window.__xmc.state.peek, id), false, 'no comment visit near the end');
    assert.equal(await page.evaluate(() => location.pathname), '/home/');
  });
}, 90000);

browserTest('clicking a post while its comments are already being fetched in the background still opens the panel, loads the comments, and leaves X\'s own page hidden', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const id = await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).id);
    const card = page.locator('.xmc-card').filter({ has: page.locator(`a[href$="/status/${id}"]`) }).first();
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    await card.locator(':scope > .xmc-text').hover();
    await page.waitForFunction(() => !!window.__xmc.state.peek && /\/status\//.test(location.pathname), null, { timeout: 8000, polling: 'raf' }); // the background visit is on the post's page
    await page.evaluate((i) => { const c = window.__xmc.view.cards.find((x) => x.id === i).el; c.querySelector(':scope > .xmc-text').click(); }, id);
    await page.waitForSelector('.xmc-view .xmc-vpanel');
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 25000 });
    await page.waitForFunction(() => location.pathname === '/home/' && !window.__xmc.state.peek, null, { timeout: 15000 });
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-on') && !document.documentElement.classList.contains('xmc-onpost'), null, { timeout: 5000 }); // columns showing again, not X's post page
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view'), null, { timeout: 5000 });
    await page.waitForFunction(() => location.pathname === '/home/' && !(history.state && history.state.xmcView), null, { timeout: 15000 });
  });
}, 90000);

browserTest('closing the panel steps Back once even when the browser is slow to go back (it must not tidy up a second time and land on an older page)', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 25000 });
    await page.waitForFunction(() => !window.__xmc.state.peek && location.pathname === '/home/', null, { timeout: 15000 });
    await page.evaluate(() => { const back = history.back.bind(history); window.__backs = 0; history.back = () => { if (location.pathname === '/home/') window.__backs++; setTimeout(back, 2500); }; });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(6000);
    assert.equal(await page.evaluate(() => window.__backs), 1, 'one step back for the panel\'s own entry');
    assert.equal(await page.evaluate(() => location.pathname), '/home/');
  });
}, 90000);

browserTest('pressing a comment opens it in the panel like a post (its words, its replies, Back and Esc return to the post); pressing its picture opens it full size', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    const postText = await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected); t.el.querySelector(':scope > .xmc-text').click(); return t.id; });
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 25000 });
    // a picture in a comment: reveal it, press it, it is full size
    await page.locator('.xmc-vside .xmc-rmedias .xmc-reveal').first().click();
    await page.locator('.xmc-vside .xmc-rmedias img').first().click();
    await page.waitForSelector('#xmc-lightbox');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#xmc-lightbox'));
    assert.equal(await page.locator('.xmc-vback').count(), 0, 'still the post');
    // bookmark a comment from the list: X's own button on it is pressed
    const row = page.locator('.xmc-vside .xmc-ritem', { hasText: 'Reply number 3 to the post' });
    await row.locator('.xmc-rmark').click();
    await page.waitForFunction(() => window.__bm === 1, null, { timeout: 25000 });
    await page.waitForFunction(() => location.pathname === '/home/' && !window.__xmc.state.peek, null, { timeout: 15000 });
    assert.equal(await row.locator('.xmc-rmark.on').count(), 1, 'shown as saved');
    // a comment's words: the comment opens
    await page.locator('.xmc-vside .xmc-ritem', { hasText: 'Reply number 2 to the post' }).locator('.xmc-text').click();
    await page.waitForSelector('.xmc-vback');
    const side = () => page.locator('.xmc-view:not(.xmc-out) .xmc-vside').innerText();
    assert.ok((await side()).includes('Reply number 2 to the post'), 'its words');
    await page.waitForSelector('.xmc-vside .xmc-ritem');
    assert.ok((await side()).includes('The author answers reply 2'), 'the replies to it');
    assert.equal(await page.locator('.xmc-view:not(.xmc-out) .xmc-vside .xmc-cbox').count(), 1, 'a box to reply to it');
    assert.equal(await page.locator('.xmc-view:not(.xmc-out) .xmc-vpanel').count(), 1, 'still one panel');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-vback'));
    assert.ok((await side()).includes('Reply number 3 to the post'), 'back on the post, comments still there');
    await page.locator('.xmc-vside .xmc-ritem', { hasText: 'Reply number 2 to the post' }).locator('.xmc-text').click();
    await page.locator('.xmc-vback').click();
    await page.waitForFunction(() => !document.querySelector('.xmc-vback'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view'));
    assert.ok(postText);
  });
}, 90000);

browserTest('"Skip X\'s age check" turns off only X\'s age-verification flag, and puts it back when switched off', async (e) => {
  const flags = (h) => h.page.evaluate(() => ({ age: window.__fs.isTrue('rweb_age_assurance_flow_enabled'), other: window.__fs.isTrue('something_else') }));
  const off = await e.open('/user/status/90001/', { settings: { v: 9, skipAgeCheck: false } });
  await checked(off, async () => {
    await off.page.waitForTimeout(2500);
    assert.deepEqual(await flags(off), { age: true, other: true }, 'untouched when switched off');
  });
  const dflt = await e.open('/user/status/90001/'); // (nothing chosen: X's check is left alone)
  await checked(dflt, async () => {
    await dflt.page.waitForTimeout(2500);
    assert.deepEqual(await flags(dflt), { age: true, other: true }, 'untouched by default');
    assert.equal(await dflt.page.evaluate(() => localStorage.getItem('xmcSkipAge')), '0');
  });
  const on = await e.open('/user/status/90001/', { settings: { v: 9, skipAgeCheck: true } });
  await checked(on, async () => {
    await on.page.waitForFunction(() => window.__fs.isTrue('rweb_age_assurance_flow_enabled') === false, null, { timeout: 8000 });
    assert.deepEqual(await flags(on), { age: false, other: true }, 'only that flag');
    assert.equal(await on.page.evaluate(() => localStorage.getItem('xmcSkipAge')), '1', 'remembered for the next page load');
    await on.page.reload();
    await on.page.waitForFunction(() => window.__INITIAL_STATE__.featureSwitch.defaultConfig.rweb_age_assurance_flow_enabled.value === false, null, { timeout: 8000 });
    assert.equal(await on.page.evaluate(() => window.__INITIAL_STATE__.featureSwitch.defaultConfig.other_flag.value), true, 'only that flag, in X\'s starting state too');
    await on.page.waitForFunction(() => window.__xmc && window.__xmc.state.ageFlag && window.__xmc.state.ageFlag.lookup, null, { timeout: 8000 });
    await on.page.evaluate(() => { window.__xmc.settings.skipAgeCheck = false; });
    await on.page.evaluate(() => window.postMessage({ source: 'xmc-flags', skipAge: false }, location.origin));
    await on.page.waitForFunction(() => window.__fs.isTrue('rweb_age_assurance_flow_enabled') === true, null, { timeout: 8000 });
  });
});

browserTest('reloading a page that showed columns never shows X\'s own timeline, menu or sidebar first', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => localStorage.getItem('xmcVeil') === '/home/', null, { timeout: 8000 });
    await page.context().addInitScript(() => {
      window.__seen = [];
      const vis = (el) => { if (!el) return false; const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.02 && r.width > 20 && r.height > 20; };
      const frame = () => {
        if (!document.documentElement.classList.contains('xmc-on')) {
          for (const sel of ['[data-testid="primaryColumn"]', '[data-testid="sidebarColumn"]', 'header[role="banner"]']) if (vis(document.querySelector(sel))) window.__seen.push(sel);
        }
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await page.reload();
    await e.ready(page);
    await page.waitForTimeout(500);
    assert.deepEqual(await page.evaluate(() => [...new Set(window.__seen)]), [], 'X\'s own page was drawn before the columns');
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('xmc-veil')), false, 'the cover is lifted');
  });
});

browserTest('the new X: reloading a page that showed columns never shows X\'s own timeline, menu or sidebar first (none of them has a test id yet)', async (e) => {
  const h = await e.open('/home/?newx=1', { settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => localStorage.getItem('xmcVeil') === '/home/', null, { timeout: 8000 });
    await page.context().addInitScript(() => {
      window.__seen = [];
      const vis = (el) => { if (!el) return false; const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.02 && r.width > 20 && r.height > 20; };
      const frame = () => {
        if (!document.documentElement.classList.contains('xmc-on')) {
          for (const sel of ['main', 'aside', 'nav[aria-label="Primary"]']) if (vis(document.querySelector(sel))) window.__seen.push(sel);
        }
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await page.reload();
    await e.ready(page);
    await page.waitForTimeout(500);
    assert.deepEqual(await page.evaluate(() => [...new Set(window.__seen)]), [], 'X\'s own page was drawn before the columns');
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('xmc-veil')), false, 'the cover is lifted');
  });
});

browserTest('a text-only post\'s panel keeps its top and its words where they are while the comments arrive', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1000);
    await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.counts.reply > 0 && !x.media.length && !x.quoted && x.el && x.el.isConnected); t.el.querySelector(':scope > .xmc-text').click(); });
    await page.waitForSelector('.xmc-vpanel.single');
    const box = () => page.evaluate(() => { const r = document.querySelector('.xmc-vpanel').getBoundingClientRect(), w = document.querySelector('.xmc-vside .xmc-text').getBoundingClientRect(); return { top: Math.round(r.top), words: Math.round(w.top) }; });
    await page.waitForTimeout(250);
    const before = await box();
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 25000 });
    await page.waitForTimeout(300);
    assert.deepEqual(await box(), before, 'the panel jumped when the comments arrived');
  });
}, 90000);

browserTest('stepping from a post into a comment and back never has two panels or two backdrops showing', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1000);
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.media.length && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 25000 });
    await page.evaluate(() => { window.__most = 0; window.__w = []; const f = () => { window.__most = Math.max(window.__most, document.querySelectorAll('.xmc-view').length); const p = document.querySelector('.xmc-vpanel'); if (p) window.__w.push(Math.round(p.getBoundingClientRect().width)); requestAnimationFrame(f); }; requestAnimationFrame(f); });
    await page.locator('.xmc-vside .xmc-ritem', { hasText: 'Reply number 2' }).locator('.xmc-text').click();
    await page.waitForSelector('.xmc-vback');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-vback'));
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.__most), 1, 'two panels at once');
    assert.equal(await page.evaluate(() => new Set(window.__w).size), 1, 'the panel changed shape');
  });
}, 90000);

browserTest('a browser that is slow to go Back (seconds, as Zen can be) does not close the panel while its comments load', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.evaluate(() => { const back = history.back.bind(history); history.back = () => { setTimeout(back, 2600); }; });
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 30000 });
    await page.waitForTimeout(6000);
    assert.equal(await page.locator('.xmc-view:not(.xmc-out) .xmc-vpanel').count(), 1, 'the panel was closed by the browser answering our own Back');
    await page.waitForFunction(() => !window.__xmc.state.peek, null, { timeout: 40000 }); // (a short list shows its end at once, so a further page may be on its way)
    await page.waitForTimeout(3500);
    assert.equal(await page.locator('.xmc-view:not(.xmc-out) .xmc-vpanel').count(), 1, 'the panel was closed by the browser answering our own Back');
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('xmc-onpost')), false);
  });
}, 90000);

browserTest('while comments are fetched on X\'s hidden side, the menu and the sidebar stay on screen as they were (a still copy), then the real ones return', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.waitForSelector('header[role="banner"][data-xmc-style]');
    const rect = () => page.evaluate(() => { const r = document.querySelector('header[role="banner"][data-xmc-style], #xmc-navfreeze').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; });
    const before = await rect();
    await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue().catch(() => {}); }); // (X takes a moment, as it does: the visit lasts long enough to be looked at on a busy machine)
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForFunction(() => !!window.__xmc.state.peek && /status/.test(location.pathname), null, { timeout: 15000, polling: 'raf' });
    const during = await page.evaluate(() => { const c = document.getElementById('xmc-navfreeze'); if (!c) return null; const r = c.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), visible: getComputedStyle(c).visibility }; });
    assert.ok(during, 'a still copy of the menu is showing');
    assert.deepEqual([during.left, during.top], before, 'in the same place');
    assert.equal(during.visible, 'visible');
    // our button is in the copy as a picture, under the copy's Post button, and the real one (in the hidden menu) is not seen: one button on screen, in line with the copy
    const pillOf = await page.evaluate(() => { const c = document.getElementById('xmc-navfreeze'), p = c.querySelector('.xmc-pill-copy'), post = c.querySelector('[data-xmc-tid="SideNav_NewTweet_Button"]'); return { copy: !!p, visible: p ? getComputedStyle(p).visibility : '', below: p && post ? p.getBoundingClientRect().top >= post.getBoundingClientRect().bottom - 1 : false, real: getComputedStyle(document.getElementById('xmc-pill')).visibility, id: p ? p.id : '' }; });
    assert.deepEqual(pillOf, { copy: true, visible: 'visible', below: true, real: 'hidden', id: '' }, 'our button is in the still menu, under its Post button: ' + JSON.stringify(pillOf));
    await page.waitForFunction(() => !document.getElementById('xmc-navfreeze') && !document.documentElement.classList.contains('xmc-frozen'), null, { timeout: 25000 });
    await page.waitForSelector('header[role="banner"][data-xmc-style]', { timeout: 5000 });
    assert.deepEqual(await rect(), before, 'the real menu is back where it was');
  });
}, 90000);

browserTest('an open post sits over X\'s menu and sidebar, and they stay pinned, not coming and going, for as long as it is open', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.waitForSelector('[data-testid="sidebarColumn"][data-xmc-style]');
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 25000 });
    const over = () => page.evaluate(() => {
      const top = (sel) => { const el = document.querySelector(sel + '[data-xmc-style]'); if (!el) return 'unpinned'; const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 40); return hit && hit.closest('.xmc-view') ? 'under' : 'ABOVE: ' + (hit && hit.tagName); };
      return { side: top('[data-testid="sidebarColumn"]'), nav: top('header[role="banner"]'), pinned: document.documentElement.classList.contains('xmc-pinside') };
    });
    for (let i = 0; i < 9; i++) { // far longer than the pin check takes to give up
      const o = await over();
      assert.deepEqual(o, { side: 'under', nav: 'under', pinned: true }, 'at ' + i + 's: ' + JSON.stringify(o));
      await page.waitForTimeout(1000);
    }
  });
}, 90000);

browserTest('the open post blurs what is behind it a little; it can be switched off, and switches itself off if frames stall', async (e) => {
  const filter = (page) => page.evaluate(() => getComputedStyle(document.querySelector('.xmc-view')).backdropFilter);
  const open = (page) => page.evaluate(() => window.__xmc.view.cards.find((x) => x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text, :scope .xmc-media').click());
  const on = await e.open('/home/', { width: 1300, height: 800, settings: { v: 13, exploreMore: false } }) /* (the blur is behind the panel without the More to explore page) */;
  await checked(on, async () => {
    await e.ready(on.page); await on.page.waitForTimeout(800);
    await open(on.page); await on.page.waitForSelector('.xmc-view');
    assert.match(await filter(on.page), /blur\(3px\)/);
  });
  const off = await e.open('/home/', { width: 1300, height: 800, settings: { v: 9, blurBehind: false } });
  await checked(off, async () => {
    await e.ready(off.page); await off.page.waitForTimeout(800);
    await open(off.page); await off.page.waitForSelector('.xmc-view');
    assert.equal(await filter(off.page), 'none');
  });
  const slow = await e.open('/home/', { width: 1300, height: 800, settings: { v: 13, exploreMore: false } });
  await checked(slow, async () => {
    await e.ready(slow.page); await slow.page.waitForTimeout(800);
    await slow.page.evaluate(() => { const busy = (ms) => { const t = performance.now(); while (performance.now() - t < ms); }; setTimeout(() => busy(220), 150); setTimeout(() => busy(220), 500); });
    await open(slow.page); await slow.page.waitForSelector('.xmc-view');
    await slow.page.waitForFunction(() => !document.querySelector('#xmc-root').classList.contains('xmc-blur'), null, { timeout: 4000 });
    assert.equal(await filter(slow.page), 'none', 'blur dropped for the session');
  });
});

browserTest('comments show the moment they arrive, not after the hidden page has gone back (which can take seconds)', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1500);
    await page.evaluate(() => { const back = history.back.bind(history); history.back = () => { setTimeout(back, 3000); }; });
    const t0 = Date.now();
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem', { timeout: 30000 });
    const took = Date.now() - t0;
    assert.ok(took < 2200, 'comments took ' + took + 'ms with a Back that takes 3000ms');
    const times = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).commentTimes);
    assert.equal(times.length, 1, 'the diagnostics say where the time went');
    for (const k of ['queueMs', 'findMs', 'openMs', 'answerMs', 'totalMs']) assert.equal(typeof times[0][k], 'number', k);
    assert.equal(await page.evaluate(() => !!window.__xmc.state.peek), true, 'the visit was still finishing behind them');
    await page.waitForFunction(() => !window.__xmc.state.peek && location.pathname === '/home/', null, { timeout: 20000 });
  });
}, 90000);

browserTest('a post\'s ... menu has Copy diagnostics (just the details, no page opened) next to Report a problem', async (e) => {
  const h = await e.open('/home/', { settings: { v: 10, hintSeen: true } }); // (the first-run tip appearing a moment after the first posts would move the card under the press)
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    await page.locator('.xmc-card .xmc-moreBtn').first().click({ force: true });
    await page.waitForSelector('.xmc-menu button'); // (the menu is drawn a moment after the press)
    const items = await page.locator('.xmc-menu button').allInnerTexts();
    assert.ok(items.includes('Copy diagnostics') && items.includes('Report a problem'), items.join(' | '));
    await page.locator('.xmc-menu button', { hasText: 'Copy diagnostics' }).click();
    await page.waitForSelector('#xmc-toast');
    assert.deepEqual(await page.evaluate(() => window.__opened), [], 'no tab opened');
  });
});

browserTest('the diagnostics carry a log of what happened (panels, visits, Backs, pins) and say so when X\'s own page shows through', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 25000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => JSON.parse(window.__xmc.diagnostics()).trace.some((x) => x[1] === 'thaw'), null, { timeout: 20000 });
    const trace = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).trace);
    const got = trace.map((x) => x[1]);
    for (const k of ['panel-open', 'visit', 'freeze', 'thaw', 'back', 'panel-close']) assert.ok(got.includes(k), k + ' in ' + got.join(','));
    const opened = trace.find((x) => x[1] === 'panel-open')[0];
    assert.deepEqual(trace.filter((x) => x[1] === 'LEAK' && x[0] > opened), [], 'nothing showed through once a post was open');
    await page.addStyleTag({ content: 'html.xmc-on [data-testid="primaryColumn"] { opacity: 1 !important; }' });
    await page.waitForFunction(() => JSON.parse(window.__xmc.diagnostics()).trace.some((x) => x[1] === 'LEAK' && /timeline/.test(x[2])), null, { timeout: 5000 });
  });
}, 90000);

browserTest('if X ignores the link press, the comments still load (X\'s router is asked instead), and the page comes back to the timeline', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.evaluate(() => { window.__ignoreLinks = 1000; });
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 30000 });
    assert.ok((await page.evaluate(() => window.__ignored)) >= 2, 'X did ignore the presses');
    await page.waitForFunction(() => !window.__xmc.state.peek && location.pathname === '/home/', null, { timeout: 20000 });
    const times = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).commentTimes);
    assert.equal(times[times.length - 1].how, 'router');
  });
}, 90000);

browserTest('a post X never draws in its hidden list still gets its comments, through X\'s router, in seconds not tens of seconds', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.evaluate(() => { window.__neverMount = true; });
    await page.waitForFunction(() => !document.querySelector('[data-testid="primaryColumn"] article'), null, { timeout: 5000 });
    const t0 = Date.now();
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 30000 });
    assert.ok(Date.now() - t0 < 12000, 'comments took ' + (Date.now() - t0) + 'ms');
    await page.waitForFunction(() => !window.__xmc.state.peek && location.pathname === '/home/', null, { timeout: 20000 });
    const times = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).commentTimes);
    assert.equal(times[times.length - 1].how, 'router');
  });
}, 90000);

browserTest('when X puts a "see all comments" button at the foot of the conversation, the next page is asked for through it', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.evaluate(() => { window.__needButton = true; });
    await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected); t.counts.reply = 500; t.el.querySelector(':scope > .xmc-text').click(); }); // (a post with far more replies than the first page)
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem', { timeout: 25000 });
    const items = () => page.locator('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem').count();
    const first = await items();
    await page.evaluate(() => { const s = document.querySelector('.xmc-view:not(.xmc-out) .xmc-vside'); s.scrollTop = s.scrollHeight; });
    await page.waitForFunction((n) => document.querySelectorAll('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem').length > n, first, { timeout: 30000 });
    assert.ok((await page.evaluate(() => window.__btn)) >= 1, 'X\'s button was pressed');
    assert.match(JSON.stringify(await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).moreProbe)), /See all comments/);
  });
}, 90000);

browserTest('when X sends nothing more, the panel says so and offers the rest on X, instead of a spinner that never ends', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.evaluate(() => { window.__noPages = true; });
    await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected); t.counts.reply = 500; t.el.querySelector(':scope > .xmc-text').click(); }); // (a post with far more replies than the first page)
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem', { timeout: 25000 });
    await page.evaluate(() => { const s = document.querySelector('.xmc-view:not(.xmc-out) .xmc-vside'); s.scrollTop = s.scrollHeight; });
    await page.waitForFunction(() => /See all comments on X/.test(document.querySelector('.xmc-view:not(.xmc-out) .xmc-rmore').innerText), null, { timeout: 40000 });
    assert.equal(await page.locator('.xmc-view .xmc-rmore .xmc-spin, .xmc-view .xmc-rmore svg.spin').count(), 0, 'no spinner left');
  });
}, 90000);

browserTest('opening a post whose video is playing hands the video over to the panel: the one behind stops, the panel\'s plays from the same place', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { // a player stood in for (this browser can't decode the test videos): what matters is who is asked to play and from where
      const st = new WeakMap(), ct = new WeakMap(), proto = HTMLMediaElement.prototype;
      Object.defineProperty(proto, 'paused', { get() { return st.has(this) ? st.get(this) : true; }, configurable: true });
      Object.defineProperty(proto, 'currentTime', { get() { return ct.get(this) || 0; }, set(x) { ct.set(this, x); }, configurable: true });
      proto.play = function () { st.set(this, false); return Promise.resolve(); };
      proto.pause = function () { st.set(this, true); this.dispatchEvent(new Event('pause')); };
    });
    const card = await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelector('video:not([data-gif])')); c.id = 'xmc-test-vcard'; const v = c.querySelector('video'); v.currentTime = 5; v.play(); return true; });
    assert.ok(card);
    await page.evaluate(() => document.querySelector('#xmc-test-vcard a.xmc-time').click());
    await page.waitForSelector('.xmc-view .xmc-vmediapane video');
    const r = await page.evaluate(() => ({ behind: document.querySelector('#xmc-test-vcard video').paused, panel: document.querySelector('.xmc-view .xmc-vmediapane video').paused, at: document.querySelector('.xmc-view .xmc-vmediapane video').currentTime }));
    assert.deepEqual(r, { behind: true, panel: false, at: 5 });
  });
});

browserTest('a quoted post inside a card opens in the panel, not a new tab, and its comments load', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    const id = await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelector('.xmc-quote[data-href]')); const q = c.querySelector('.xmc-quote[data-href]'); q.click(); return q.dataset.href; });
    assert.ok(id);
    await page.waitForSelector('.xmc-view .xmc-vpanel');
    assert.deepEqual(await page.evaluate(() => window.__opened), [], 'no new tab');
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 30000 });
  });
}, 90000);

browserTest('the panel has no "Open conversation" button; its time is a link to the post on X, and so is a comment\'s', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem', { timeout: 25000 });
    assert.equal(await page.locator('.xmc-view:not(.xmc-out) .xmc-vside').getByText('Open conversation').count(), 0);
    const hrefs = await page.evaluate(() => ({ post: document.querySelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-head a.xmc-time').href, target: document.querySelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-head a.xmc-time').target, comment: document.querySelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem a.xmc-rtime').href }));
    assert.match(hrefs.post, /\/status\/\d+$/); assert.equal(hrefs.target, '_blank'); assert.match(hrefs.comment, /\/status\/\d+$/);
  });
}, 90000);

browserTest('when every comment the post has is already shown, there is no "loading more" line at all', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected); t.counts.reply = 1; t.el.querySelector(':scope > .xmc-text').click(); });
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem', { timeout: 25000 });
    assert.equal(await page.locator('.xmc-view:not(.xmc-out) .xmc-rmore').count(), 0);
  });
}, 90000);

browserTest('in the panel a picture is set on a blurred copy of itself, so a smaller picture leaves no dead black', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelectorAll('[data-lb]').length === 3); c.querySelector('a.xmc-time').click(); });
    await page.waitForSelector('.xmc-view .xmc-vmediapane.xmc-car');
    const r = await page.evaluate(() => { const s = document.querySelector('.xmc-view .xmc-vm:not([hidden])'); const b = getComputedStyle(s, '::before'); return { bg: b.backgroundImage, filter: b.filter, content: b.content }; });
    assert.match(r.bg, /url\(/); assert.match(r.filter, /blur/);
  });
});

browserTest('in the panel a picture is scaled to the width of its pane, as it is on the feed, not left at its own smaller size', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    // pictures whose own size is small: 200 x 150
    await page.route(/\/img\/m\d+[0-9]\.svg/, (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="150"><rect width="200" height="150" fill="#369"/></svg>' }));
    await page.reload();
    await e.ready(page);
    await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelectorAll('[data-lb]').length === 1); c.querySelector('a.xmc-time').click(); });
    await page.waitForSelector('.xmc-view .xmc-vmediapane img');
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => { const pane = document.querySelector('.xmc-view .xmc-vmediapane').getBoundingClientRect(), im = document.querySelector('.xmc-view .xmc-vmediapane img'); return { pane: Math.round(pane.width), img: Math.round(im.getBoundingClientRect().width), natural: im.naturalWidth }; });
    assert.ok(r.img >= r.pane * 0.95, 'the picture is ' + r.img + 'px (its own size ' + r.natural + ') in a pane of ' + r.pane + 'px');
  });
});

browserTest('a quoted post\'s picture and a comment\'s picture have their height before they have loaded, so nothing moves when they arrive', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await page.route('**/img/**', () => { /* never answered: no picture arrives */ });
    await page.reload();
    await e.ready(page);
    await page.waitForTimeout(800);
    const q = await page.evaluate(() => [...document.querySelectorAll('.xmc-card .xmc-qmedia')].map((i) => Math.round(i.getBoundingClientRect().height)));
    assert.ok(q.length > 0 && q.every((x) => x >= 60), 'quote pictures are ' + q.join(',') + 'px high before loading');
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem', { timeout: 25000 });
    const r = await page.evaluate(() => [...document.querySelectorAll('.xmc-view:not(.xmc-out) .xmc-vside .xmc-rmedia')].map((i) => Math.round(i.getBoundingClientRect().height)));
    assert.ok(r.length > 0 && r.every((x) => x >= 40), 'comment pictures are ' + r.join(',') + 'px high before loading');
  });
}, 90000);

browserTest('a picture in a comment keeps its shape: never stretched to fill the box it is limited to', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-rmedia', { timeout: 25000 });
    await page.waitForFunction(() => [...document.querySelectorAll('.xmc-vside .xmc-rmedia')].every((i) => i.complete && i.naturalWidth), null, { timeout: 8000 });
    const r = await page.evaluate(() => [...document.querySelectorAll('.xmc-vside .xmc-rmedia')].map((i) => { return { box: i.offsetWidth / i.offsetHeight, own: 800 / 600, h: i.offsetHeight }; })); // (the stand-in says its comment picture is 800 by 600; offset sizes, as a blurred picture is also scaled up)
    assert.ok(r.length > 0);
    for (const x of r) { assert.ok(Math.abs(x.box - x.own) / x.own < 0.04, 'shown at ' + x.box.toFixed(2) + ':1 but the picture is ' + x.own.toFixed(2) + ':1 (X says 800 by 600)'); assert.ok(x.h <= 142, 'no taller than its limit: ' + x.h); }
  });
}, 90000);

browserTest('the button X puts at the foot of a conversation for hidden replies ("Show probable spam") is never pressed, and is named in the diagnostics', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850, settings: { v: 9, fetchContext: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.evaluate(() => { window.__noPages = true; window.__spamCell = true; });
    await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected); t.counts.reply = 500; t.el.querySelector(':scope > .xmc-text').click(); });
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem', { timeout: 25000 });
    await page.evaluate(() => { const s = document.querySelector('.xmc-view:not(.xmc-out) .xmc-vside'); s.scrollTop = s.scrollHeight; });
    await page.waitForFunction(() => /See all comments on X/.test(document.querySelector('.xmc-view:not(.xmc-out) .xmc-rmore').innerText), null, { timeout: 40000 });
    assert.equal(await page.evaluate(() => window.__spam || 0), 0, 'the spam button was pressed');
    assert.match(JSON.stringify(await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).moreProbe)), /Show probable spam/);
  });
}, 90000);

browserTest('a quoted post opened in the panel can be liked: X\'s own button is pressed on that post\'s own page', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    const id = await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelector('.xmc-quote[data-href]')); const q = c.querySelector('.xmc-quote[data-href]'); q.click(); return q.dataset.href.split('/').pop(); });
    await page.waitForSelector('.xmc-view .xmc-vpanel');
    await page.locator('.xmc-view .xmc-vside [data-act="like"]').first().click();
    await page.waitForFunction((i) => (window.__actions || []).includes('liked:' + i), id, { timeout: 30000 });
  });
}, 90000);

browserTest('the rows of icons line up from card to card, and a narrow card never cuts its counts off', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 900, settings: { v: 9, cols: 5 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(800);
    const r = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.xmc-card')].filter((c) => c.getClientRects().length).map((c) => {
        const a = c.querySelector('.xmc-actions'), card = c.getBoundingClientRect(), share = a.querySelector('[data-act="share"]').getBoundingClientRect();
        return { share: Math.round(share.left - card.left), media: !!c.querySelector('[data-act="download"]'), over: a.scrollWidth > a.clientWidth + 1, quote: !!c.querySelector('.xmc-qlink'), w: Math.round(card.width) };
      });
      return rows;
    });
    assert.ok(r.length > 6);
    const withMedia = r.filter((x) => x.media && !x.quote).map((x) => x.share), without = r.filter((x) => !x.media && !x.quote).map((x) => x.share);
    assert.ok(withMedia.length && without.length, 'both kinds of card are on screen');
    assert.ok(Math.max(...withMedia, ...without) - Math.min(...withMedia, ...without) <= 8, 'the link icon is in the same place on every card (to within the width of the digits in the counts): ' + [...withMedia, ...without].join(','));
    assert.equal(r.filter((x) => x.over).length, 0, 'a row is wider than its card');
    assert.ok(r.some((x) => x.quote), 'a card with a quote count is on screen');
  });
}, 90000);

browserTest('in the panel the "More from" heading looks like the "Comments" heading, and the picture keeps a visible ring when the keyboard is on it', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 900, settings: { v: 13, exploreMore: false } }) /* (the "More from" strip is the panel's without the More to explore page) */;
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelectorAll('[data-lb]').length === 1); c.querySelector('a.xmc-time').click(); });
    await page.waitForSelector('.xmc-view .xmc-vpanel');
    await page.waitForTimeout(700);
    const col = await page.evaluate(() => { const m = document.querySelector('.xmc-view .xmc-more-head'), c = document.querySelector('.xmc-view .xmc-rhead b'); return m && c ? [getComputedStyle(m).color, getComputedStyle(c).color] : null; });
    if (col) assert.equal(col[0], col[1], 'the two headings are the same colour');
    for (let i = 0; i < 40; i++) { await page.keyboard.press('Tab'); if (await page.evaluate(() => document.activeElement.tagName === 'IMG')) break; }
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'IMG', 'Tab reached the picture');
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'none', 'the picture shows where the keyboard is');
  });
}, 90000);

browserTest('the logo at the top of the menu folds it to icons (the names fade, the columns take the room) and unfolds it again; no extra button takes a row', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('header[role="banner"] h1 a[data-xmc-logo]', { timeout: 10000 });
    const geo = () => page.evaluate(() => { const r = document.getElementById('xmc-root'); const links = [...document.querySelectorAll('header nav a[href]')].filter((a) => getComputedStyle(a).display !== 'none'); return { left: parseFloat(r.style.left), linksRight: Math.max(...links.map((a) => a.getBoundingClientRect().right)), homeLabel: getComputedStyle(document.querySelector('[data-testid="AppTabBar_Home_Link"] > div > div:nth-child(2)')).opacity, tweetW: Math.round(document.querySelector('[data-testid="SideNav_NewTweet_Button"]').getBoundingClientRect().width), hdrRight: Math.round(document.querySelector('header[role="banner"]').getBoundingClientRect().right) }; });
    const lg = await page.evaluate(() => { const a = document.querySelector('header[role="banner"] h1 a'); return { role: a.getAttribute('role'), expanded: a.getAttribute('aria-expanded'), label: a.getAttribute('aria-label'), title: a.title, extra: !!document.querySelector('[data-xmc-menu]'), navFirst: ([...document.querySelectorAll('header nav a[href]')].map((x) => (x.textContent || '').trim()).find(Boolean) || '') }; });
    assert.deepEqual({ role: lg.role, expanded: lg.expanded, label: lg.label, extra: lg.extra }, { role: 'button', expanded: 'true', label: 'Fold the menu to icons', extra: false });
    assert.match(lg.title, /Alt\+\[/);
    assert.equal(lg.navFirst, 'Home', 'the first row of the menu is Home: nothing was added above it');
    const full = await geo();
    assert.equal(full.homeLabel, '1');
    await page.locator('header[role="banner"] h1 a').click();
    assert.equal(await page.evaluate(() => location.pathname), '/home/', 'pressing the logo did not leave the page');
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail') && !document.documentElement.classList.contains('xmc-panelanim'), null, { timeout: 5000 });
    const rail = await geo();
    assert.equal(rail.homeLabel, '0', 'names are gone');
    assert.ok(rail.left < full.left - 40, 'the columns start further left: ' + full.left + ' -> ' + rail.left);
    assert.ok(Math.abs(rail.left - (rail.linksRight + 20)) <= 10, 'and just clear of the icons: ' + rail.left + ' vs ' + (rail.linksRight + 20));
    assert.ok(rail.tweetW <= 52, 'the Post button is round: ' + rail.tweetW);
    const overhang = await page.evaluate(() => { const hd = document.querySelector('header[role="banner"]'), x = parseFloat(document.getElementById('xmc-root').style.left) + 30, el = document.elementFromPoint(x, 400); return { shownTo: Math.round(hd.getBoundingClientRect().right - parseFloat(hd.style.getPropertyValue('--xmc-clip'))), cols: !!(el && el.closest('#xmc-root')) }; });
    assert.ok(overhang.shownTo <= rail.left, 'the part of the menu that shows ends before the columns: ' + overhang.shownTo + ' vs ' + rail.left);
    assert.equal(overhang.cols, true, 'and a press just inside the columns reaches them, not the menu\'s box');
    assert.equal(await page.evaluate(() => document.querySelector('header[role="banner"] h1 a').getAttribute('aria-expanded')), 'false');
    assert.equal(await page.evaluate(() => window.__xmc.settings.leftPanel), 'rail', 'remembered');
    await page.keyboard.press('Alt+BracketLeft'); // and back, from the keyboard
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-rail') && !document.documentElement.classList.contains('xmc-panelanim'), null, { timeout: 5000 });
    const back = await geo();
    assert.equal(back.homeLabel, '1');
    assert.ok(Math.abs(back.left - full.left) <= 8, 'the columns are back where they were: ' + full.left + ' vs ' + back.left);
  });
}, 90000);

browserTest('the menu folds by the words of its names, whatever the markup round them; and a menu that will not fold says so', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('header[role="banner"] h1 a[data-xmc-logo]', { timeout: 10000 });
    // X may nest its links differently from the stand-in: here every link is spans, with the name one box inside another
    await page.evaluate(() => {
      for (const a of document.querySelectorAll('header nav a[href]:not([data-testid="SideNav_NewTweet_Button"])')) {
        const svg = a.querySelector('svg'), word = a.textContent.trim();
        if (!svg || !word) continue;
        a.replaceChildren();
        const w = document.createElement('span'); w.style.cssText = 'display:inline-flex;align-items:center;padding:12px';
        const ic = document.createElement('span'); ic.append(svg);
        const t = document.createElement('span'); t.style.marginLeft = '20px';
        const b = document.createElement('b'); b.textContent = word; t.append(b); w.append(ic, t); a.append(w);
      }
    });
    await page.waitForFunction(() => document.querySelectorAll('header [data-xmc-label]').length >= 5, null, { timeout: 8000 });
    await page.locator('header[role="banner"] h1 a').click();
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail') && !document.documentElement.classList.contains('xmc-panelanim'), null, { timeout: 5000 });
    const r = await page.evaluate(() => ({ shown: [...document.querySelectorAll('header [data-xmc-label]')].filter((x) => x.getBoundingClientRect().width > 1).length, hdrRight: Math.round(document.querySelector('header[role="banner"]').getBoundingClientRect().right - parseFloat(document.querySelector('header[role="banner"]').style.getPropertyValue('--xmc-clip'))), left: parseFloat(document.getElementById('xmc-root').style.left), probe: JSON.parse(window.__xmc.diagnostics()).panels }));
    assert.equal(r.shown, 0, 'no name is left showing');
    assert.ok(r.hdrRight <= r.left, 'and what shows of the menu ends before the columns: ' + r.hdrRight + ' vs ' + r.left);
    assert.equal(r.probe.failed, null);
    assert.match(r.probe.linkShape, /\*\(b"/, 'the diagnostics outline a link, with the name marked: ' + r.probe.linkShape);
    assert.equal(r.probe.namesStillShowing, 0);
    // a menu whose names stay put (here pinned open by force) is reported, once, rather than left looking broken
    await page.locator('header[role="banner"] h1 a').click();
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-rail') && !document.documentElement.classList.contains('xmc-panelanim'), null, { timeout: 5000 });
    await page.evaluate(() => { for (const x of document.querySelectorAll('header [data-xmc-label]')) { x.style.setProperty('max-width', 'none', 'important'); x.style.setProperty('opacity', '1', 'important'); x.style.setProperty('margin-left', '20px', 'important'); } });
    await page.locator('header[role="banner"] h1 a').click();
    await page.waitForFunction(() => /would not fold/.test((document.getElementById('xmc-toast') || {}).textContent || ''), null, { timeout: 5000 });
    const bad = await page.evaluate(() => { const d = JSON.parse(window.__xmc.diagnostics()); return { failed: d.panels.failed, trace: d.trace.some((x) => /rail FAILED/.test(JSON.stringify(x))) }; });
    assert.ok(bad.failed && bad.failed.width > bad.failed.expected + 30, JSON.stringify(bad));
    assert.equal(bad.trace, true, 'and the trace has it');
  });
}, 90000);

browserTest('the event log survives a reload, is capped, and goes when it is switched off', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const first = await page.evaluate(() => { const d = JSON.parse(window.__xmc.diagnostics()); window.dispatchEvent(new Event('pagehide')); return d.log.thisLoad; }); // (the page going away writes the log)
    await page.reload();
    await e.ready(page);
    const d = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()));
    assert.notEqual(d.log.thisLoad, first);
    assert.ok(d.log.earlier.some((l) => l.includes(' ' + first + ' load home v')), 'the earlier load is there: ' + JSON.stringify(d.log.earlier.slice(-4)));
    assert.ok(d.log.earlier.some((l) => l.includes(' ' + first + ' pagehide')), 'and its end');
    assert.match(d.log.earlier[0], /^\d\d\/\d\d \d\d:\d\d:\d\d /, 'with the time it happened');
    // never more than 300 entries
    await page.evaluate(() => { const v = JSON.stringify(Array.from({ length: 500 }, (_, i) => [Date.now() - 1000 + i, 'zzz', 'filler', String(i)])); localStorage.setItem('xmc.log', v); window.dispatchEvent(new StorageEvent('storage', { key: 'xmc.log', newValue: v })); }); // (as another tab's write would arrive)
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('xmc.log')).length), 300);
  });
  const off = await e.open('/home/', { settings: { keepLog: false } });
  await checked(off, async () => {
    const { page } = off;
    await e.ready(page);
    await page.evaluate(() => { localStorage.setItem('xmc.log', JSON.stringify([[Date.now(), 'old', 'load', '/home/']])); });
    await page.reload(); // (it is read at the start, found switched off, and deleted)
    await e.ready(page);
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    assert.equal(await page.evaluate(() => localStorage.getItem('xmc.log')), null, 'nothing kept, and what was there is deleted');
    const d = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()));
    assert.equal(d.log.kept, false);
    assert.deepEqual(d.log.earlier, []);
  });
}, 90000);

// records, from the very start of a page load, when the start-up classes come and go, and what the browser is animating at that moment
const WATCH_START = () => {
  window.__boot = { first: [], boot: [], inflight: [] };
  let wasFirst = false, wasBoot = false;
  new MutationObserver(() => {
    const cols = document.querySelector('.xmc-cols'), isFirst = !!cols && cols.classList.contains('xmc-first'), isBoot = document.documentElement.classList.contains('xmc-boot');
    if (isFirst && !wasFirst) window.__boot.first.push([...document.querySelectorAll('.xmc-col')].map((c) => getComputedStyle(c).animationName + '@' + getComputedStyle(c).animationDelay));
    if (isBoot && !wasBoot) { const hd = document.querySelector('header[role="banner"]'); window.__boot.boot.push(hd ? getComputedStyle(hd).animationName : 'no header'); }
    wasFirst = isFirst; wasBoot = isBoot;
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['class'] });
};

browserTest('start-up: the columns settle in one after another once per page load, and not at all for reduced motion', async (e) => {
  const h = await e.open('/home/', { width: 1900, height: 850, settings: { v: 9, cols: 4 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.context().addInitScript(WATCH_START);
    await page.reload();
    await e.ready(page);
    await page.waitForFunction(() => !document.querySelector('.xmc-cols').classList.contains('xmc-first'), null, { timeout: 3000 }); // taken off again by itself
    const b = await page.evaluate(() => window.__boot.first);
    assert.equal(b.length, 1, 'once: ' + JSON.stringify(b));
    assert.deepEqual(b[0].slice(0, 4), ['xmc-settle@0s', 'xmc-settle@0.012s', 'xmc-settle@0.024s', 'xmc-settle@0.036s'], 'each column a little after the one before');
    // switching what is shown fades the whole block as before, and does not start it over
    await page.evaluate(() => { document.querySelector('.xmc-showbtn').click(); document.querySelectorAll('.xmc-menu button')[1].click(); });
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.__boot.first.length), 1, 'not again');
    const log = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).trace.filter((x) => x[1] === 'first-draw'));
    assert.equal(log.length, 1, 'the time of the first draw is in the log');
    assert.match(log[0][2], /^\d+ ms after the page began$/);
    // for people who ask for less motion there is none
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await e.ready(page);
    await page.waitForTimeout(600);
    const r = await page.evaluate(() => window.__boot.first);
    assert.ok(r.every((x) => x.every((n) => /^none@/.test(n))), 'no animation: ' + JSON.stringify(r));
  });
}, 90000);

browserTest('start-up: when X\'s page is let through, its menu and sidebar fade in over 0.1 s rather than appear at once', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.context().addInitScript(WATCH_START);
    await page.evaluate(() => localStorage.setItem('xmcVeil', location.pathname)); // as the last visit left it
    await page.reload();
    await e.ready(page);
    await page.waitForTimeout(500);
    const b = await page.evaluate(() => window.__boot.boot);
    assert.deepEqual(b, ['xmc-fade'], 'the menu is fading when the veil lifts: ' + JSON.stringify(b));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('xmc-boot')), false, 'and it is taken off again');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('header[role="banner"]')).visibility), 'visible');
  });
}, 90000);

browserTest('text size: the posts and the panel follow it, live, and the top bar does not', async (e) => {
  const big = await e.open('/home/', { width: 1700, height: 850, settings: { v: 9, textSize: 'large' } });
  await checked(big, async () => {
    const { page } = big;
    await e.ready(page);
    const px = () => page.evaluate(() => ({ card: parseFloat(getComputedStyle(document.querySelector('.xmc-card')).fontSize), text: parseFloat(getComputedStyle(document.querySelector('.xmc-card .xmc-text')).fontSize), chip: parseFloat(getComputedStyle(document.querySelector('.xmc-bar .xmc-chip, .xmc-bar .xmc-showlabel')).fontSize) }));
    const large = await px();
    assert.ok(Math.abs(large.card - 15 * 1.15) < 0.05, 'cards at 115%: ' + large.card);
    const h0 = await page.evaluate(() => Math.round(document.querySelector('.xmc-card').getBoundingClientRect().height));
    // live, as the settings page would change it
    await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'xmc.settings', newValue: JSON.stringify({ v: 9, textSize: 'xlarge' }) })));
    await page.waitForFunction(() => Math.abs(parseFloat(getComputedStyle(document.querySelector('.xmc-card')).fontSize) - 15 * 1.3) < 0.05, null, { timeout: 4000 });
    const xl = await px();
    assert.equal(xl.chip, large.chip, 'the top bar keeps its size');
    await page.waitForTimeout(600);
    const h1 = await page.evaluate(() => Math.round(document.querySelector('.xmc-card').getBoundingClientRect().height));
    assert.ok(h1 > h0 - 2, 'a card is not shorter with bigger text: ' + h0 + ' -> ' + h1);
    // the panel too
    await page.evaluate(() => document.querySelector('.xmc-card .xmc-text').click());
    await page.waitForSelector('.xmc-view .xmc-vside .xmc-text', { timeout: 8000 });
    const panel = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.xmc-vside .xmc-text')).fontSize));
    assert.ok(panel > 22, 'panel text scaled too: ' + panel);
  });
}, 90000);

browserTest('settings page: search narrows the list, a changed setting is marked, and Reset puts it back', async (e) => {
  const o = await e.open('/ext/options.html', { settings: { offButton: false } }); // (the tests turn the menu button on: here, nothing may start changed)
  await checked(o, async () => {
    const { page } = o;
    await page.waitForSelector('#opt-cols');
    const vis = () => page.evaluate(() => [...document.querySelectorAll('.item[data-key]')].filter((x) => !x.hidden).map((x) => x.dataset.key));
    const status = () => page.locator('#find-status').innerText();
    const all = await vis();
    assert.ok(all.length > 30, 'a long list: ' + all.length);
    await page.keyboard.press('/');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'opt-search', '/ goes to the search');
    await page.keyboard.type('download');
    const d = await vis();
    assert.ok(d.includes('dlFolder') && !d.includes('cols') && d.length < all.length / 2, 'only the matching ones: ' + d.length + ' of ' + all.length);
    assert.equal(await page.evaluate(() => document.getElementById('sec-columns').hidden), true, 'a section with none left goes');
    assert.equal(await page.evaluate(() => document.querySelector('#nav a[href="#sec-columns"]').hidden), true, 'and its link');
    assert.match(await status(), /^\d+ settings?$/);
    await page.fill('#opt-search', 'save folder'); // words in any order
    assert.ok((await vis()).includes('dlFolder'));
    await page.fill('#opt-search', 'zzzzqq');
    assert.equal((await vis()).length, 0);
    assert.match(await status(), /No settings match/);
    await page.keyboard.press('Escape');
    assert.equal(await page.inputValue('#opt-search'), '', 'Esc clears it');
    assert.equal((await vis()).length, all.length, 'and the whole list is back');
    // a changed setting is marked, counted, listed on its own, and can be put back
    assert.equal(await page.locator('#changed-count').innerText(), '0');
    await page.locator('#opt-cols').fill('3');
    await page.keyboard.press('Tab');
    await page.waitForSelector('.item[data-key="cols"] .chg:not([hidden])', { timeout: 3000 });
    assert.equal(await page.locator('#changed-count').innerText(), '1');
    await page.check('#only-changed');
    assert.deepEqual(await vis(), ['cols'], 'only the changed one');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('xmc.settings')).cols), 3);
    await page.locator('.item[data-key="cols"] button.reset').click();
    assert.equal(await page.inputValue('#opt-cols'), '0', 'the box shows the default again');
    assert.equal(await page.locator('#changed-count').innerText(), '0');
    assert.equal(await page.evaluate(() => 'cols' in JSON.parse(localStorage.getItem('xmc.settings') || '{}')), false, 'and it is no longer stored');
    assert.deepEqual(await vis(), [], 'nothing changed, so nothing listed');
    await page.uncheck('#only-changed');
    assert.equal((await vis()).length, all.length);
  });
}, 90000);

browserTest('everything that can be pressed is at least 24 px each way and has a name a screen reader can say', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 9, hintSeen: false, navBookmarks: true, navLikes: true, navLists: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // (cards and the tip fade and grow in for a moment: a slower machine measured a 23.6 px link in the middle of it. Wait until nothing that ends is still moving.)
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || (a.effect && a.effect.getComputedTiming().iterations === Infinity)), null, { timeout: 10000 });
    await page.waitForTimeout(600);
    const audit = async (state, scope = OURS) => {
      // (each state is new cards and panels, which fade and grow in: measured mid-way a link is 23.99 px)
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || (a.effect && a.effect.getComputedTiming().iterations === Infinity)), null, { timeout: 10000 });
      await page.waitForTimeout(150);
      const r = await page.evaluate(auditInPage, scope);
      assert.ok(r.checked > 10, state + ': ' + r.checked + ' things looked at');
      assert.deepEqual({ small: r.small, unnamed: r.unnamed }, { small: [], unnamed: [] }, state);
    };
    await audit('the feed');
    // several pictures in the panel. (The stand-in's answer for this post has one picture, so the arrows would be there only until it
    // arrives: it is held back for a few seconds so that they can be looked at.)
    await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 4000)); await route.continue().catch(() => {}); });
    await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelectorAll('[data-lb]').length === 3); c.querySelector('a.xmc-time').click(); });
    await page.waitForSelector('.xmc-view .xmc-vmediapane.xmc-car', { timeout: 10000 });
    await page.waitForTimeout(400);
    await audit('the pictures in the panel');
    await page.unroute('**/TweetDetail**');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)') && !window.__xmc.state.peek && location.pathname === '/home/', null, { timeout: 15000 }); // (the visit for the comments is over, so the next post opens as the first did)
    await page.evaluate(() => document.querySelector('.xmc-showbtn').click());
    await audit('the filter menu');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Alt+BracketLeft'); await page.waitForTimeout(600);
    await audit('folded to icons');
    await page.keyboard.press('Alt+BracketLeft'); await page.waitForTimeout(600);
    // the panel, with its comments
    await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelector('[data-lb]') && x.querySelector(':scope > .xmc-text')); c.querySelector(':scope > .xmc-text').click(); });
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem', { timeout: 25000 });
    await page.waitForTimeout(500);
    await audit('the post panel and its comments');
    await page.locator('.xmc-view .xmc-cemo').click(); // the comment box's tools: the emoji picker open, and a picture with its remove button
    await page.waitForSelector('.xmc-view .xmc-emoji .xmc-emo');
    await audit('the emoji picker');
    await page.keyboard.press('Escape');
    await chooseFiles(page, [pic('a.png')]);
    await page.waitForSelector('.xmc-view .xmc-cthumb');
    await audit('a picture in the comment box');
    await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'));
    // the viewer
    await page.evaluate(() => document.querySelector('.xmc-card [data-lb]').focus());
    await page.keyboard.press('Enter');
    await page.waitForSelector('#xmc-lightbox');
    await audit('the photo viewer');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('xmc-lightbox'), null, { timeout: 5000 }); // (closed, before the next post is opened)
  });
  const prof = await e.open('/user7/', { width: 1700, height: 900 });
  await checked(prof, async () => {
    await e.ready(prof.page);
    await prof.page.waitForSelector('.xmc-profile.xmc-native', { timeout: 8000 });
    await prof.page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || (a.effect && a.effect.getComputedTiming().iterations === Infinity)), null, { timeout: 10000 }); // (a card still growing in measures a hair small)
    const r = await prof.page.evaluate(auditInPage, OURS);
    assert.deepEqual({ small: r.small, unnamed: r.unnamed }, { small: [], unnamed: [] }, 'a profile header');
  });
  const opt = await e.open('/ext/options.html', { width: 1280, height: 900 });
  await checked(opt, async () => {
    await opt.page.waitForSelector('#opt-cols');
    const r = await opt.page.evaluate(auditInPage, null);
    assert.ok(r.checked > 60);
    assert.deepEqual({ small: r.small, unnamed: r.unnamed }, { small: [], unnamed: [] }, 'the settings page');
  });
}, 120000);

// A stand-in for the browser's own extension API (browser.storage.local and friends), kept in the page's localStorage so it survives a reload.
// The other tests run the scripts as plain page scripts; this makes them take the path they take in Firefox, where the settings, the read-posts
// list and the log live in storage.local and every change is announced by storage.onChanged.
const FAKE_EXT = (seed) => {
  const KEY = '__fake_ext_storage';
  if (seed && localStorage.getItem(KEY) === null) localStorage.setItem(KEY, JSON.stringify(seed));
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
  const write = (o) => localStorage.setItem(KEY, JSON.stringify(o));
  const listeners = [];
  const pick = (all, keys) => { if (keys == null) return JSON.parse(JSON.stringify(all)); const ks = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys); const out = {}; for (const k of ks) if (k in all) out[k] = JSON.parse(JSON.stringify(all[k])); return out; };
  const fire = (ch) => setTimeout(() => listeners.forEach((fn) => fn(ch, 'local')), 0);
  window.browser = {
    runtime: { id: 'fake@test', getManifest: () => ({ version: '9.9.9' }), sendMessage: async () => ({ ok: true }) },
    storage: {
      onChanged: { addListener: (fn) => listeners.push(fn) },
      local: {
        get: async (keys) => pick(read(), keys),
        set: async (obj) => { const all = read(), ch = {}; for (const [k, v] of Object.entries(obj)) { ch[k] = { oldValue: all[k], newValue: JSON.parse(JSON.stringify(v)) }; all[k] = JSON.parse(JSON.stringify(v)); } write(all); fire(ch); },
        remove: async (keys) => { const all = read(), ch = {}; for (const k of [].concat(keys)) if (k in all) { ch[k] = { oldValue: all[k] }; delete all[k]; } write(all); fire(ch); },
      },
    },
  };
  window.__stored = () => read();
};

browserTest('the extension reloaded under an open tab: the old copy stops calling it, says once that a reload brings the new version, and puts nothing in Chrome’s error list', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await page.context().addInitScript(FAKE_EXT, { v: 9, hintSeen: true });
    await page.reload();
    await e.ready(page);
    const loud = [];
    page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && /xmc|context invalidated/i.test(m.text())) loud.push(m.type() + ': ' + m.text().slice(0, 120)); });
    page.on('pageerror', (err) => loud.push('uncaught: ' + err.message));
    await page.evaluate(() => { // (what Chrome does to a content script whose extension was reloaded)
      window.__toasts = []; const tb = document.getElementById('xmc-toast');
      new MutationObserver(() => { const x = tb.firstChild ? tb.firstChild.textContent : tb.textContent; if (!tb.hidden && x && window.__toasts[window.__toasts.length - 1] !== x) window.__toasts.push(x); }).observe(tb, { childList: true, subtree: true, characterData: true, attributes: true });
      const gone = () => { throw new Error('Extension context invalidated.'); };
      Object.defineProperty(window.browser.runtime, 'id', { get: () => undefined });
      window.browser.storage.local.set = gone; window.browser.storage.local.get = gone; window.browser.storage.local.remove = gone;
    });
    await page.evaluate(() => document.querySelector('.xmc-density').click()); // (a change that is saved)
    await page.waitForTimeout(600);
    await page.evaluate(() => document.querySelector('.xmc-density').click());
    await page.waitForTimeout(6000); // (the log and the feature report are written every few seconds)
    const toasts = await page.evaluate(() => window.__toasts.filter((x) => /Reload this page/.test(x)));
    assert.equal(toasts.length, 1, 'said once: ' + JSON.stringify(toasts));
    assert.deepEqual(loud, [], 'nothing for Chrome’s error list');
    assert.ok(await page.evaluate(() => document.documentElement.classList.contains('xmc-on') && document.querySelectorAll('.xmc-card').length > 3), 'the columns are still there');
  });
}, 60000);

browserTest('with the browser\'s own storage API: settings load from it, change live, reset when removed, and the log is kept there', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await page.context().addInitScript(FAKE_EXT, { v: 9, hintSeen: true, textSize: 'large' });
    await page.reload();
    await e.ready(page);
    const size = () => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.xmc-card')).fontSize));
    assert.ok(Math.abs(await size() - 17.25) < 0.05, 'read from storage.local: ' + await size());
    // the settings page (another context) writes: it applies at once
    await page.evaluate(() => window.browser.storage.local.set({ textSize: 'xlarge' }));
    await page.waitForFunction(() => Math.abs(parseFloat(getComputedStyle(document.querySelector('.xmc-card')).fontSize) - 19.5) < 0.05, null, { timeout: 4000 });
    // Reset on the settings page removes the key: the default is back
    await page.evaluate(() => window.browser.storage.local.remove('textSize'));
    await page.waitForFunction(() => Math.abs(parseFloat(getComputedStyle(document.querySelector('.xmc-card')).fontSize) - 15) < 0.05, null, { timeout: 4000 });
    // what the page itself changes is saved there, and only what differs from the default
    await page.evaluate(() => document.querySelector('.xmc-nsfw').click());
    await page.waitForFunction(() => 'nsfw' in window.__stored(), null, { timeout: 4000 });
    const kept = await page.evaluate(() => window.__stored());
    assert.ok(!('textSize' in kept), 'the default is not stored');
    assert.ok(!('xmcLog' in kept) || Array.isArray(kept.xmcLog));
    // the log: written when the page goes away, found again after a reload, and never mistaken for a setting
    const first = await page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); return JSON.parse(window.__xmc.diagnostics()).log.thisLoad; });
    await page.waitForFunction(() => Array.isArray(window.__stored().xmcLog) && window.__stored().xmcLog.length > 3, null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => 'xmcLog' in window.__xmc.settings), false, 'the log is not a setting');
    await page.reload();
    await e.ready(page);
    const d = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()));
    assert.ok(d.log.earlier.some((l) => l.includes(' ' + first + ' load home v9.9.9')), 'the earlier load is read back from storage.local: ' + JSON.stringify(d.log.earlier.slice(-3)));
    assert.equal(d.version, '9.9.9');
    // switching the log off removes it from storage
    await page.evaluate(() => window.browser.storage.local.set({ keepLog: false }));
    await page.waitForFunction(() => !('xmcLog' in window.__stored()), null, { timeout: 4000 });
  });
}, 90000);

browserTest('the settings page with the browser\'s own storage API: a change is saved, marked, and Reset takes the key out of storage', async (e) => {
  const o = await e.open('/ext/options.html');
  await checked(o, async () => {
    const { page } = o;
    await page.context().addInitScript(FAKE_EXT, { v: 9, cols: 3, xmcLog: [[Date.now(), 'abc', 'load', 'home']] });
    await page.reload();
    await page.waitForSelector('#opt-cols');
    assert.equal(await page.inputValue('#opt-cols'), '3', 'read from storage.local');
    assert.equal(await page.locator('#changed-count').innerText(), '1');
    await page.locator('#opt-cols').fill('5'); await page.keyboard.press('Tab');
    await page.waitForFunction(() => window.__stored().cols === 5, null, { timeout: 3000 });
    await page.selectOption('#opt-textSize', 'large');
    await page.waitForFunction(() => window.__stored().textSize === 'large', null, { timeout: 3000 });
    const count = (n) => page.waitForFunction((x) => document.getElementById('changed-count').textContent === x, String(n), { timeout: 3000 }); // (marked a moment after it is saved)
    await count(2);
    await page.locator('.item[data-key="cols"] button.reset').click();
    await page.waitForFunction(() => !('cols' in window.__stored()), null, { timeout: 3000 });
    assert.equal(await page.inputValue('#opt-cols'), '0');
    await count(1);
    // a write from a page of x.com (the log) does not upset it
    await page.evaluate(() => window.browser.storage.local.set({ xmcLog: [[Date.now(), 'def', 'load', 'home']] }));
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#changed-count').innerText(), '1');
  });
}, 90000);

browserTest('the Columns pill stays where it is while X\'s hidden page is away on a post (comments, translating, liking), instead of vanishing and coming back', async (e) => {
  const h = await e.open('/home/', { settings: { v: 9, commentsIn: 'card', hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => { const p = document.getElementById('xmc-pill'); return p && !p.hidden; }, null, { timeout: 5000 });
    await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue().catch(() => {}); }); // (X takes a moment, as it does: the hidden page stays on the post)
    const seen = await page.evaluate(async () => {
      const pill = document.getElementById('xmc-pill'), log = { samples: 0, hidden: 0, onPost: 0, texts: new Set(), gone: 0 };
      const card = [...document.querySelectorAll('.xmc-card')].find((c) => c.querySelector('[data-act="reply"]'));
      card.querySelector('[data-act="reply"]').click(); // X's hidden page goes to the post to fetch its comments
      for (let i = 0; i < 90; i++) {
        await new Promise((r) => setTimeout(r, 25));
        log.samples++;
        if (/\/status\//.test(location.pathname)) log.onPost++;
        if (pill.hidden || getComputedStyle(pill).display === 'none') log.hidden++;
        if (!pill.isConnected) log.gone++;
        log.texts.add((pill.textContent || '').trim());
      }
      return Object.assign(log, { texts: [...log.texts] });
    });
    assert.ok(seen.onPost > 20, 'the hidden page really was on the post for a while: ' + seen.onPost + ' of ' + seen.samples);
    assert.deepEqual({ hidden: seen.hidden, gone: seen.gone }, { hidden: 0, gone: 0 }, 'the pill was hidden for ' + seen.hidden + ' of ' + seen.samples + ' looks');
    assert.deepEqual(seen.texts, ['Turn Columns Off']);
  });
  // and on a post's own page, which X shows as itself, there is none
  const post = await e.open('/user/status/90001/');
  await checked(post, async () => {
    await post.page.waitForTimeout(1200);
    assert.equal(await post.page.evaluate(() => { const p = document.getElementById('xmc-pill'); return !p || p.hidden || getComputedStyle(p).display === 'none'; }), true);
  });
}, 90000);

browserTest('a post X has already translated on its own page is shown translated in the panel, with Show original, with no visit to X', async (e) => {
  const h = await e.open('/home/', { settings: { v: 9, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // X's hidden page translates the post (this is what its own markup looks like once it has: the words changed, "Translated from", "Show original").
    // The stand-in redraws its posts as the page scrolls, so the change is made again until it has been taken.
    const id = await page.evaluate(() => {
      const mark = () => {
        for (const x of document.querySelectorAll('article[data-testid="tweet"]')) {
          const l = x.querySelector('a[href*="/status/"]'), c = l && window.__xmc.view.cards.find((k) => k.lang === 'ja' && l.getAttribute('href').endsWith('/status/' + k.id));
          if (!c || x.querySelector('.fake-xl')) continue;
          x.querySelector('[data-testid="tweetText"]').textContent = 'Words that X translated';
          const n = document.createElement('div'); n.className = 'fake-xl'; n.innerHTML = '<span>Translated from Japanese</span> <div role="button">Show original</div>'; x.append(n);
          window.__xlId = c.id;
        }
      };
      mark(); window.__xlTimer = setInterval(mark, 100);
      return window.__xlId;
    });
    await page.waitForFunction(() => { const p = JSON.parse(window.__xmc.diagnostics()).autoTranslate; return p && p.taken >= 1; }, null, { timeout: 6000 });
    await page.evaluate(() => clearInterval(window.__xlTimer));
    const taken = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).autoTranslate.ids);
    assert.ok(taken.length >= 1);
    const pick = await page.evaluate((ids) => ids.find((i) => { const c = window.__xmc.view.cards.find((k) => k.id === i); return c && c.el && c.el.isConnected && c.el.querySelector('.xmc-translate'); }), taken);
    assert.ok(pick, 'one of them has its card on screen: ' + taken.join(','));
    await page.evaluate((i) => { window.__xmc.view.cards.find((c) => c.id === i).el.querySelector('.xmc-translate').click(); }, pick);
    const side = '.xmc-view:not(.xmc-out) .xmc-vside';
    await page.waitForSelector(side + ' .xmc-xlate:not([hidden])', { timeout: 8000 });
    const shown = await page.locator(side + ' .xmc-xlate').first().innerText();
    assert.match(shown, /Translated from Japanese[\s\S]*Words that X translated/);
    assert.equal(await page.locator(side + ' > .xmc-translate').first().innerText(), 'Show original', 'as on X');
    assert.equal(await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).translateTimes.length), 0, 'no visit was made to translate it');
  });
  // switched off, nothing is taken
  const off = await e.open('/home/', { settings: { v: 9, hintSeen: true, autoTranslate: false } });
  await checked(off, async () => {
    await e.ready(off.page);
    await off.page.waitForTimeout(2500);
    assert.equal(await off.page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).autoTranslate), null);
  });
}, 90000);

// the foreign-language post (the stand-in marks every seventh post as Japanese) whose card has a Translate button, and a way to count the visits made for it
const XL = {
  card: () => { const t = window.__xmc.view.cards.find((c) => c.lang === 'ja' && c.el && c.el.isConnected && c.el.querySelector('.xmc-translate')); return t ? t.id : null; },
};

browserTest('pointing at Translate starts it before you press it, in the one visit that fetches the comments; then pressing shows it at once', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 9, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const id = await page.evaluate(XL.card);
    assert.ok(id, 'a foreign-language post with a button');
    const btn = page.locator('.xmc-card:has(a.xmc-time[href$="/status/' + id + '"]) .xmc-translate');
    await btn.scrollIntoViewIfNeeded();
    await btn.hover();
    // nothing has been pressed: no panel, yet X's hidden page goes to the post
    await page.waitForFunction((i) => JSON.parse(window.__xmc.diagnostics()).trace.some((x) => x[1] === 'visit' && x[2].startsWith('start ' + i)), id, { timeout: 5000 });
    assert.equal(await page.evaluate(() => !!document.querySelector('.xmc-view')), false, 'no panel: the button has not been pressed');
    await page.waitForFunction((i) => { const d = JSON.parse(window.__xmc.diagnostics()).translateTimes; return d.some((x) => x.id === i && x.ok); }, id, { timeout: 15000 });
    const z = await page.evaluate((i) => JSON.parse(window.__xmc.diagnostics()).translateTimes.find((x) => x.id === i), id);
    assert.deepEqual({ via: z.via, warm: z.warm }, { via: 'comments', warm: true }, JSON.stringify(z));
    // now the press: the panel opens with it already translated, and its comments are there from the same visit
    await btn.click();
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-xlate:not([hidden])', { timeout: 4000 });
    assert.equal(await page.locator('.xmc-view:not(.xmc-out) .xmc-vside > .xmc-translate').first().innerText(), 'Show original');
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate((i) => JSON.parse(window.__xmc.diagnostics()).trace.filter((x) => x[1] === 'visit' && x[2].startsWith('start ' + i)).length, id), 1, 'one visit in all: the comments and the translation came together');
  });
}, 90000);

browserTest('passing the pointer over Translate without stopping starts nothing', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 9, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const id = await page.evaluate(XL.card);
    const btn = page.locator('.xmc-card:has(a.xmc-time[href$="/status/' + id + '"]) .xmc-translate');
    await btn.scrollIntoViewIfNeeded();
    const b = await btn.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.move(b.x + b.width / 2, b.y - 80); // away again within a moment
    await page.waitForTimeout(900);
    assert.equal(await page.evaluate((i) => JSON.parse(window.__xmc.diagnostics()).trace.filter((x) => x[1] === 'visit' && x[2].startsWith('start ' + i)).length, id), 0, 'no visit');
  });
}, 90000);

browserTest('pressing Translate while the one begun by pointing at it is still on its way waits for that, and makes no second visit', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 9, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue().catch(() => {}); }); // (X takes a moment)
    const id = await page.evaluate(XL.card);
    const btn = page.locator('.xmc-card:has(a.xmc-time[href$="/status/' + id + '"]) .xmc-translate');
    await btn.scrollIntoViewIfNeeded();
    await btn.hover();
    await page.waitForFunction((i) => JSON.parse(window.__xmc.diagnostics()).trace.some((x) => x[1] === 'visit' && x[2].startsWith('start ' + i)), id, { timeout: 5000 });
    await btn.click(); // still on its way
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-xlate:not([hidden])', { timeout: 20000 });
    assert.equal(await page.evaluate((i) => JSON.parse(window.__xmc.diagnostics()).trace.filter((x) => x[1] === 'visit' && x[2].startsWith('start ' + i)).length, id), 1, 'one visit');
  });
}, 90000);

browserTest('over a post the cursor is the ordinary arrow; the hand is for links and buttons only', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 9, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const c = await page.evaluate(() => {
      const card = document.querySelector('.xmc-card'), cur = (el) => getComputedStyle(el).cursor;
      return { card: cur(card), words: cur(card.querySelector('.xmc-text')), head: cur(card.querySelector('.xmc-head')), name: cur(card.querySelector('a.xmc-name')), time: cur(card.querySelector('a.xmc-time')), like: cur(card.querySelector('[data-act="like"]')), reply: cur(card.querySelector('[data-act="reply"]')) };
    });
    assert.deepEqual({ card: c.card, words: c.words, head: c.head }, { card: 'default', words: 'default', head: 'default' }, 'arrow over the post itself');
    assert.deepEqual({ name: c.name, time: c.time, like: c.like, reply: c.reply }, { name: 'pointer', time: 'pointer', like: 'pointer', reply: 'pointer' }, 'hand over links and buttons');
    // and it is still clickable: pressing the words opens the panel
    await page.locator('.xmc-card:has(.xmc-media) .xmc-text').first().click();
    await page.waitForSelector('.xmc-view', { timeout: 8000 });
  });
}, 90000);

browserTest('folded to icons, the columns start by the icons even when the links in X\'s menu stay as wide as they were', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('header[role="banner"] h1 a[data-xmc-logo]', { timeout: 10000 });
    // as seen on X: each link is as wide as the whole menu (stretched, or holding room for a name that is hidden), so its box does not shrink with its icon
    await page.evaluate(() => { for (const a of document.querySelectorAll('header nav a[href]')) a.style.setProperty('min-width', '240px'); });
    await page.waitForTimeout(300);
    const left = () => page.evaluate(() => parseFloat(document.getElementById('xmc-root').style.left));
    const full = await left();
    await page.locator('header[role="banner"] h1 a').click();
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail') && !document.documentElement.classList.contains('xmc-panelanim'), null, { timeout: 5000 });
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => { const hd = document.querySelector('header[role="banner"]').getBoundingClientRect(); const probe = JSON.parse(window.__xmc.diagnostics()).panels; return { left: parseFloat(document.getElementById('xmc-root').style.left), hdrRight: Math.round(hd.right), failed: probe.failed, widest: probe.widestLinks }; });
    assert.ok(r.left < full - 100, 'the columns moved left to take the room: ' + full + ' -> ' + r.left + ' (widest boxes: ' + r.widest + ')');
    assert.ok(r.left < 140, 'and start by the icons, not by the widest box: ' + r.left);
    assert.equal(r.failed, null, 'the names are gone, so it is not reported as unable to fold');
    // pressing the columns' left edge reaches the columns, not an overhanging link
    const hit = await page.evaluate((x) => { const el = document.elementFromPoint(x, 400); return !!(el && el.closest('#xmc-root')); }, Math.round(r.left + 30));
    assert.equal(hit, true, 'a press just inside the columns lands on them');
  });
}, 90000);

browserTest('folded to icons, the icons stay where they are and in view when X\'s menu sits at the right of a wide header (as it does on a wide window), and the empty part of the header catches no presses', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('header[role="banner"] h1 a[data-xmc-logo]', { timeout: 10000 });
    // X's header takes the free room at the left of the page and keeps its menu against its right edge, in a box of its own width
    await page.evaluate(() => {
      const hd = document.querySelector('header[role="banner"]');
      hd.dataset.xmcStyle = 'position:fixed;left:200px;top:0;bottom:0;width:700px;display:flex;flex-direction:column;align-items:flex-end';
      hd.querySelector('nav').style.width = '260px';
      window.dispatchEvent(new Event('resize'));
    });
    await page.waitForTimeout(900);
    const look = () => page.evaluate(() => {
      const hd = document.querySelector('header[role="banner"]');
      const svgs = [...hd.querySelectorAll('nav a[href] svg')].filter((s) => s.getBoundingClientRect().width);
      const b = svgs[0].getBoundingClientRect(), rootLeft = parseFloat(document.getElementById('xmc-root').style.left);
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2), beside = document.elementFromPoint(rootLeft + 30, 500);
      return { iconLeft: Math.round(b.left), iconRight: Math.round(b.right), rootLeft, iconHit: !!(hit && hd.contains(hit)), besideIsColumns: !!(beside && beside.closest('#xmc-root')), seen: JSON.parse(window.__xmc.diagnostics()).panels.menuGone };
    });
    const full = await look();
    assert.ok(full.iconLeft >= 0 && full.iconHit, 'with the names, the icons are in view: ' + JSON.stringify(full));
    await page.locator('header[role="banner"] h1 a').click();
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail') && !document.documentElement.classList.contains('xmc-panelanim'), null, { timeout: 5000 });
    await page.waitForTimeout(700);
    const rail = await look();
    assert.ok(rail.iconLeft >= 0 && rail.iconRight <= rail.rootLeft, 'folded, the icons are in view and before the columns: ' + JSON.stringify(rail));
    assert.equal(rail.iconHit, true, 'and nothing else is on top of them: ' + JSON.stringify(rail));
    assert.equal(rail.besideIsColumns, true, 'a press just inside the columns reaches them, not the empty part of the header: ' + JSON.stringify(rail));
    await page.waitForTimeout(2500);
    const later = await look();
    assert.deepEqual({ iconLeft: later.iconLeft, iconHit: later.iconHit, seen: later.seen }, { iconLeft: rail.iconLeft, iconHit: true, seen: null }, 'and it stays, with nothing to repair: ' + JSON.stringify(later));
  });
}, 90000);

browserTest('Vim keys: right after a like (f), pointing at another post rings it at once; after a key that moves the ring, a move of the mouse during the pause still lands once it is over', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, keyScheme: 'vim' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(500);
    const ring = () => page.evaluate(() => window.__xmc.state.kcard && window.__xmc.state.kcard.id);
    const cards = await page.evaluate(() => [...document.querySelectorAll('.xmc-card')].map((c) => { const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 30, id: (window.__xmc.view.cards.find((t) => t.el === c) || {}).id }; }).filter((c) => c.y > 100 && c.y < 900));
    const A = cards[0], B = cards.find((c) => Math.abs(c.x - A.x) > 200), C = cards.find((c) => c !== A && c !== B && Math.abs(c.x - B.x) > 200);
    await page.mouse.move(A.x, A.y); await page.mouse.move(A.x + 10, A.y + 5, { steps: 2 });
    await page.waitForFunction((id) => window.__xmc.state.kcard && window.__xmc.state.kcard.id === id, A.id, { timeout: 3000 });
    await page.keyboard.press('f');
    await page.waitForTimeout(200);
    await page.mouse.move(B.x, B.y, { steps: 6 }); await page.mouse.move(B.x + 10, B.y + 5, { steps: 2 });
    await page.waitForTimeout(200);
    assert.equal(await ring(), B.id, 'the post pointed at right after the like has the ring');
    await page.keyboard.press('j'); // (moves the page: the mouse waits a moment)
    await page.mouse.move(C.x, C.y, { steps: 6 }); await page.mouse.move(C.x + 10, C.y + 5, { steps: 2 });
    await page.waitForTimeout(1600);
    const under = await page.evaluate(([x, y]) => { const c = document.elementFromPoint(x, y); const el = c && c.closest('.xmc-card'); return el && (window.__xmc.view.cards.find((t) => t.el === el) || {}).id; }, [C.x + 10, C.y + 5]);
    assert.equal(await ring(), under, 'once the pause is over the ring is on the post under the pointer, with no further move');
  });
});

browserTest('with many tabs (a home with pinned lists) the tabs scroll sideways and every button at the right of the bar stays in the window (seen on real X: Settings past the edge at 1300px with eight tabs)', async (e) => {
  const h = await e.open('/home/', { width: 1309, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => {
      const list = document.querySelector('[data-testid="primaryColumn"] [role="tablist"]'), tpl = list.querySelector('[role="tab"]'), host = tpl.closest('[role="presentation"]') || tpl;
      for (const n of ['Incel Talk', 'Fascism', 'Aesthetics', 'Chud', 'Fit Folds', 'Long list name here', 'Another list']) {
        const c = host.cloneNode(true), t = c.matches('[role=tab]') ? c : c.querySelector('[role=tab]'); t.removeAttribute('aria-selected');
        const sp = [...t.querySelectorAll('span')].filter((x) => !x.children.length).pop() || t; sp.textContent = n; host.parentElement.append(c);
      }
    });
    await page.waitForFunction(() => document.querySelectorAll('.xmc-tabs > button').length >= 8, null, { timeout: 8000 });
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const root = document.getElementById('xmc-root').getBoundingClientRect(), t = document.querySelector('.xmc-tabs');
      const out = [...document.querySelectorAll('.xmc-bar1 > button')].filter((b) => b.getBoundingClientRect().width && !b.closest('.xmc-tabs')).filter((b) => b.getBoundingClientRect().right > root.right + 1).map((b) => b.className);
      return { out, over: t.scrollWidth > t.clientWidth, fade: t.classList.contains('xmc-tabs-r') };
    });
    assert.deepEqual(m, { out: [], over: true, fade: true }, 'no button past the edge; the tabs scroll, with a fade');
    const box = await page.locator('.xmc-tabs').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 400);
    await page.waitForFunction(() => document.querySelector('.xmc-tabs').scrollLeft > 0, null, { timeout: 3000 });
  });
});

browserTest('with the Simple keys, a letter they have no use for does not reach X\u2019s own shortcuts while the columns are up (X\u2019s j, k and l acted on its hidden page: a post opened unseen, a like on a post you cannot see); with the columns off, it does', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, keyScheme: 'classic' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { window.__xkeys = []; document.addEventListener('keydown', (ev) => window.__xkeys.push(ev.key)); }); // (as X listens for its shortcuts)
    await page.mouse.move(900, 500);
    for (const k of ['j', 'k', 'l', 'o', 'b']) await page.keyboard.press(k);
    await page.keyboard.press('PageDown'); // (not a letter: still the browser's and the page's)
    assert.deepEqual(await page.evaluate(() => window.__xkeys), ['PageDown'], 'no letter reached X');
    await page.locator('#xmc-pill').click();
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-on'));
    await page.evaluate(() => { window.__xkeys = []; document.body.focus(); });
    await page.keyboard.press('j');
    assert.deepEqual(await page.evaluate(() => window.__xkeys), ['j'], 'with the columns off, X has its keys');
  });
});

browserTest('the Simple keys act on the post you point at in the columns (A like, again to undo, S save), and on nothing when the pointer is on no post', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, keyScheme: 'classic' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const c = await page.evaluate(() => { const el = [...document.querySelectorAll('.xmc-card')].find((x) => { const r = x.getBoundingClientRect(); return r.top > 120 && r.bottom < 900; }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, id: (window.__xmc.view.cards.find((t) => t.el === el) || {}).id }; });
    const st = () => page.evaluate((id) => { const t = window.__xmc.view.cards.find((x) => x.id === id); return { liked: !!t.state.liked, saved: !!t.state.bookmarked }; }, c.id);
    await page.mouse.move(c.x, c.y);
    await page.keyboard.press('a');
    await page.waitForFunction((id) => window.__xmc.view.cards.find((x) => x.id === id).state.liked, c.id, { timeout: 5000 });
    await page.keyboard.press('a');
    await page.waitForFunction((id) => !window.__xmc.view.cards.find((x) => x.id === id).state.liked, c.id, { timeout: 5000 });
    await page.keyboard.press('s');
    await page.waitForFunction((id) => window.__xmc.view.cards.find((x) => x.id === id).state.bookmarked, c.id, { timeout: 5000 });
    await page.keyboard.press('s');
    await page.waitForFunction((id) => !window.__xmc.view.cards.find((x) => x.id === id).state.bookmarked, c.id, { timeout: 5000 });
    // the pointer off the posts (on the bar): a does nothing to any post
    const before = await page.evaluate(() => window.__xmc.view.cards.filter((t) => t.state.liked).length);
    const bar = await page.locator('.xmc-bar1').boundingBox();
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height - 4);
    await page.keyboard.press('a');
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.__xmc.view.cards.filter((t) => t.state.liked).length), before);
    assert.deepEqual(await st(), { liked: false, saved: false });
  });
});

browserTest('the extra menu entries (Bookmarks, Likes, Lists) show their own icon even when X draws the link they are copied from with two (its new site, on a search: the magnifier showed on all three)', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, keysHintSeen: true, navBookmarks: true, navLikes: true, navLists: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('[data-xmc-nav="navBookmarks"]');
    await page.evaluate(() => { // the Explore link as X draws it on a search: a second icon in it
      const ex = document.querySelector('nav a[href^="/explore"]'), svg = ex.querySelector('svg');
      svg.after(svg.cloneNode(true));
      document.querySelectorAll('[data-xmc-nav]').forEach((a) => a.remove()); // (made again from it, as when X draws its menu anew)
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-xmc-nav]').length >= 3, null, { timeout: 8000 });
    const icons = await page.evaluate(() => [...document.querySelectorAll('[data-xmc-nav]')].map((a) => a.querySelectorAll('svg').length));
    assert.ok(icons.every((n) => n === 1), 'one icon each: ' + JSON.stringify(icons));
  });
});

browserTest('a profile\u2019s Media tab leaves your Show choice alone (passing one set Home\u2019s Show: Media back to Everything, for good)', async (e) => {
  const h = await e.open('/user/media/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, keysHintSeen: true, filter: 'media' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('xmc.settings')).filter), 'media');
  });
});

browserTest('with the letter keys switched off, a letter still never reaches X\u2019s hidden page (Vim or Simple), and the first one says how to switch them on', async (e) => {
  for (const keyScheme of ['vim', 'classic']) {
    const h = await e.open('/home/', { width: 1700, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, keyScheme, panelKeys: false } });
    await checked(h, async () => {
      const { page } = h;
      await e.ready(page);
      await page.evaluate(() => { window.__xkeys = []; document.addEventListener('keydown', (ev) => window.__xkeys.push(ev.key)); });
      await page.mouse.move(900, 500);
      for (const k of ['j', 'a', 'f']) await page.keyboard.press(k);
      assert.deepEqual(await page.evaluate(() => window.__xkeys), [], keyScheme + ': no letter reached X');
      await page.waitForFunction(() => /letter keys are off/i.test((document.getElementById('xmc-toast') || {}).textContent || ''), null, { timeout: 3000 });
    });
  }
});

browserTest('with Fit to screen, the previous and next arrows of an open post sit outside it, not over its words (the next one landed on the text)', async (e) => {
  for (const pic of [false, true]) {
    const h = await e.open('/home/', { width: 2000, height: 1100, settings: { v: 13, hintSeen: true, keysHintSeen: true, textSize: 'fit', homePins: true } });
    await checked(h, async () => {
      const { page } = h;
      await e.ready(page);
      await page.evaluate((pic) => { const t = window.__xmc.view.cards.find((c) => c.el && (pic ? c.media.length : !c.media.length && !c.quote)); t.el.querySelector('.xmc-pin-open').click(); }, pic);
      await page.waitForSelector('.xmc-view .xmc-vpanel');
      await page.waitForTimeout(1200);
      const r = await page.evaluate(() => { const p = document.querySelector('.xmc-view .xmc-vpanel').getBoundingClientRect(), n = document.querySelector('.xmc-view > .xmc-vnav.next').getBoundingClientRect(); return { next: n.left >= p.right + 4, mid: n.top > p.top && n.bottom < p.bottom }; });
      assert.ok(r.next && r.mid, (pic ? 'picture' : 'words') + ': ' + JSON.stringify(r));
    });
  }
});

browserTest('while X\u2019s hidden page is away on a post, the still copy of the menu sits exactly where the real one is, even when X lays the copy out apart (on real X the menu jumped 48 px with every visit while scrolling, and the logo showed as a square)', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850, settings: { v: 13, commentsIn: 'card', hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(600);
    // (as X's new site lays out a box beside its menu: further left, wider, and its contents higher)
    await page.addStyleTag({ content: '#xmc-navfreeze { position: relative !important; left: -12px !important; width: 256px !important; } #xmc-navfreeze nav { margin-top: -48px !important; }' });
    await page.evaluate(() => { // (X's new logo: filled squares cut to shape by clip paths named by id)
      const svg = document.querySelector('header[role="banner"] h1 svg, header[role="banner"] a[href="/home"] svg');
      svg.innerHTML = '<defs><clipPath id="_r_t_-slash"><path d="M0 0h120v240H0z"></path></clipPath></defs><g clip-path="url(#_r_t_-slash)"><rect fill="currentColor" x="20" y="20" width="200" height="200"></rect></g>';
    });
    await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.continue().catch(() => {}); });
    await page.evaluate(() => { const card = [...document.querySelectorAll('.xmc-card')].find((c) => c.querySelector('[data-act="reply"]')); card.querySelector('[data-act="reply"]').click(); });
    await page.waitForSelector('#xmc-navfreeze', { timeout: 5000 });
    const r = await page.evaluate(() => {
      const box = (x) => { const b = x.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width)]; };
      const copy = document.getElementById('xmc-navfreeze'), real = document.querySelector('header[role="banner"]');
      return { copyPost: box(copy.querySelector('[data-xmc-tid="SideNav_NewTweet_Button"]')), realPost: box(real.querySelector('[data-testid="SideNav_NewTweet_Button"]')),
        copyLogo: box(copy.querySelector('h1 svg, a[href="/home"] svg')), realLogo: box(real.querySelector('h1 svg, a[href="/home"] svg')),
        refs: [...copy.querySelectorAll('svg [clip-path]')].map((g) => { const m = /#([^)'"]+)/.exec(g.getAttribute('clip-path')); return !!(m && copy.querySelector('[id="' + m[1] + '"]')); }) };
    });
    assert.deepEqual(r.copyPost, r.realPost, 'the Post button does not move: ' + JSON.stringify(r));
    assert.ok(Math.abs(r.copyLogo[0] - r.realLogo[0]) <= 1 && Math.abs(r.copyLogo[1] - r.realLogo[1]) <= 1, 'nor the logo: ' + JSON.stringify(r));
    assert.ok(r.refs.length && r.refs.every(Boolean), 'and the copy\u2019s logo keeps its clip shapes (or it is a plain square): ' + JSON.stringify(r.refs));
  });
}, 90000);

browserTest('X showing Show original a moment before it swaps in the translated words: the post\u2019s own words are not kept as its translation, and the translation is taken once X has swapped them (real X: "Translated from Japanese" over the Japanese)', async (e) => {
  const h = await e.open('/home/', { settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => {
      window.__swap = false;
      const mark = () => {
        for (const x of document.querySelectorAll('article[data-testid="tweet"]')) {
          const l = x.querySelector('a[href*="/status/"]'), c = l && window.__xmc.view.cards.find((k) => k.lang === 'ja' && l.getAttribute('href').endsWith('/status/' + k.id));
          if (!c) continue;
          if (!x.querySelector('.fake-xl')) { const n = document.createElement('div'); n.className = 'fake-xl'; n.innerHTML = '<span>Translated from Japanese</span> <div role="button">Show original</div>'; x.append(n); }
          x.querySelector('[data-testid="tweetText"]').textContent = window.__swap ? 'Words that X translated' : c.segs.map((g) => g.v || '').join(''); // (X draws the post's own words until it swaps)
        }
      };
      mark(); window.__xlTimer = setInterval(mark, 100);
    });
    await page.waitForTimeout(2000);
    const before = await page.evaluate(() => { const p = JSON.parse(window.__xmc.diagnostics()).autoTranslate; return p ? p.taken : 0; });
    assert.equal(before, 0, 'the post\u2019s own words were not taken as its translation');
    await page.evaluate(() => { window.__swap = true; });
    await page.waitForFunction(() => { const p = JSON.parse(window.__xmc.diagnostics()).autoTranslate; return p && p.taken >= 1; }, null, { timeout: 6000 });
    await page.evaluate(() => clearInterval(window.__xlTimer));
  });
}, 90000);

browserTest('Turn Columns Off is not in the menu unless chosen in the settings; Turn Columns On still shows where the columns are off, as the way back', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, keysHintSeen: true, offButton: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const pill = () => page.evaluate(() => { const p = document.getElementById('xmc-pill'); return { hidden: p.hidden, text: p.dataset.text }; });
    await page.waitForFunction(() => { const p = document.getElementById('xmc-pill'); return p && !p.hidden && p.dataset.text === 'Turn Columns Off'; }, null, { timeout: 5000 });
    await page.click('#xmc-pill'); // off for this page
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-on'), null, { timeout: 8000 });
    await page.evaluate(() => { window.__xmc.settings.offButton = false; }); // (as the setting is by default)
    await page.waitForTimeout(800);
    assert.deepEqual(await pill(), { hidden: false, text: 'Turn Columns On' }, 'the way back is always there');
    const box = await page.evaluate(() => { const b = document.getElementById('xmc-pill').getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; });
    assert.ok(box[1] >= 24 && box[1] <= 80, 'a button, not a circle: ' + box);
    await page.click('#xmc-pill');
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-on'), null, { timeout: 8000 });
    await page.waitForTimeout(500);
    assert.equal((await pill()).hidden, true, 'and with the columns on, no Turn Columns Off');
  });
  const off = await e.open('/home/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, keysHintSeen: true, offButton: false } });
  await checked(off, async () => {
    await e.ready(off.page);
    await off.page.waitForTimeout(800);
    assert.equal(await off.page.evaluate(() => document.getElementById('xmc-pill').hidden), true, 'not shown from the start');
  });
}, 90000);

browserTest('the tab\u2019s title holds still while X\u2019s hidden page is away on a post (X named the tab after that post and back)', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850, settings: { v: 13, commentsIn: 'card', hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(600);
    const before = await page.title();
    await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.continue().catch(() => {}); });
    await page.evaluate(() => { const card = [...document.querySelectorAll('.xmc-card')].find((c) => c.querySelector('[data-act="reply"]')); card.querySelector('[data-act="reply"]').click(); });
    await page.waitForSelector('#xmc-navfreeze', { timeout: 5000 });
    await page.evaluate(() => { document.title = 'Someone on X: \u201ca post\u201d / X'; }); // (as X does on the post's page)
    await page.waitForTimeout(100);
    assert.equal(await page.title(), before, 'held');
    await page.waitForFunction(() => !document.getElementById('xmc-navfreeze'), null, { timeout: 25000 });
    await page.evaluate(() => { document.title = 'Home / X'; });
    assert.equal(await page.title(), 'Home / X', 'and let go after');
  });
}, 90000);

browserTest('a press on the menu while X\u2019s hidden page is away on a post is not lost: it is made once the visit is over (Bookmarks pressed then did nothing, on real X)', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850, settings: { v: 13, commentsIn: 'card', hintSeen: true, keysHintSeen: true, navBookmarks: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('header[role="banner"] [data-xmc-nav="navBookmarks"]');
    await page.waitForTimeout(600);
    await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.continue().catch(() => {}); });
    await page.evaluate(() => { const card = [...document.querySelectorAll('.xmc-card')].find((c) => c.querySelector('[data-act="reply"]')); card.querySelector('[data-act="reply"]').click(); });
    await page.waitForSelector('#xmc-navfreeze', { timeout: 5000 });
    const at = await page.evaluate(() => { const b = document.querySelector('#xmc-navfreeze [data-xmc-nav="navBookmarks"]').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
    await page.mouse.click(at.x, at.y); // (on the copy: the real menu is hidden under it)
    assert.notEqual(await page.evaluate(() => location.pathname), '/i/bookmarks', 'not while the visit is on');
    await page.waitForFunction(() => !document.getElementById('xmc-navfreeze'), null, { timeout: 25000 });
    await page.waitForFunction(() => /^\/i\/(bookmarks|history)/.test(location.pathname), null, { timeout: 8000 });
  });
}, 90000);

browserTest('a feed that has had nothing for six seconds while X\u2019s own page shows posts: X is woken once (its tab pressed, as Refresh does) and the columns fill, instead of giving up', async (e) => {
  for (const path of ['/i/bookmarks/', '/home/']) {
    const h = await e.open(path, { width: 1500, height: 850, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
    await checked(h, async () => {
      const { page } = h;
      await e.ready(page);
      await page.waitForTimeout(800);
      const key = await page.evaluate(() => { const x = window.__xmc, st = x.state, k = x.view.feedKey; st.feeds.delete(k); st.awaiting = null; st.routeSince = Date.now() - 7000; st.wokeFor = ''; return k; }); // (as if the first page had gone by unseen)
      await page.waitForFunction((k) => { const x = window.__xmc, f = x.state.feeds.get(k); return x.state.wokeFor && f && f.items.length > 0; }, key, { timeout: 9000 });
      await page.waitForTimeout(4500);
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains('xmc-on')), true, path + ': the columns did not give up');
    });
  }
}, 90000);

browserTest('search X from the columns: on a search page your words are in the bar, to change and search again in columns; elsewhere a magnifier opens the box (not on a profile, which has its own)', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => { const s = document.querySelector('.xmc-xsearch'); return s && !s.hidden && document.querySelector('.xmc-gsq').hidden; }, null, { timeout: 8000 });
    await page.click('.xmc-gsbtn');
    await page.fill('.xmc-gsq', 'sutton hoo');
    await Promise.all([page.waitForURL(/\/search\?/, { timeout: 8000 }), page.press('.xmc-gsq', 'Enter')]);
    assert.equal(new URL(page.url()).searchParams.get('q'), 'sutton hoo');
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-on'), null, { timeout: 10000 }); // (started from the columns: in columns)
    await page.waitForFunction(() => { const i = document.querySelector('.xmc-gsq'); return i && !i.hidden && i.value === 'sutton hoo'; }, null, { timeout: 8000 });
    await page.fill('.xmc-gsq', 'viking helmet');
    await Promise.all([page.waitForURL(/viking/, { timeout: 8000 }), page.press('.xmc-gsq', 'Enter')]);
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-on'), null, { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('.xmc-gsq').value === 'viking helmet', null, { timeout: 8000 });
    // letters typed in the box are the box's: not the keys'
    await page.click('.xmc-gsq'); await page.keyboard.press('End'); await page.keyboard.type(' jk');
    assert.equal(await page.inputValue('.xmc-gsq'), 'viking helmet jk');
    await page.keyboard.press('Escape');
    assert.equal(await page.inputValue('.xmc-gsq'), 'viking helmet', 'Esc puts back the words searched');
  });
  const p = await e.open('/user5', { width: 1600, height: 850, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(p, async () => {
    await e.ready(p.page);
    await p.page.waitForFunction(() => { const s = document.querySelector('.xmc-psearch'); return s && !s.hidden; }, null, { timeout: 8000 });
    assert.equal(await p.page.evaluate(() => document.querySelector('.xmc-xsearch').hidden), true, 'a profile: its own search only');
  });
}, 90000);

browserTest('a Pins tile\u2019s name and picture open that account (they did nothing on Home)', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, homePins: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-ptile a.xmc-pin-who');
    const href = await page.evaluate(() => { const a = document.querySelector('.xmc-ptile a.xmc-pin-who'); a.scrollIntoView({ block: 'center' }); return a.getAttribute('href'); });
    assert.match(href, /^\/[A-Za-z0-9_]+$/);
    await page.waitForTimeout(300);
    const [tab] = await Promise.all([page.context().waitForEvent('page', { timeout: 10000 }), page.click('.xmc-ptile a.xmc-pin-who span')]); // (as a card's name: profiles open in a new tab, by default)
    await tab.waitForLoadState('domcontentloaded').catch(() => {});
    assert.equal(new URL(tab.url()).pathname.replace(/\/$/, ''), href);
    await tab.close();
    assert.equal(new URL(page.url()).pathname, '/home/', 'the columns stay as they were');
  });
}, 60000);

browserTest('pointing at a Pins tile shows the heart with the number of likes beside it (and no number with counts turned off)', async (e) => {
  for (const counts of [true, false]) {
    const h = await e.open('/home/', { width: 1700, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, homePins: true, counts } });
    await checked(h, async () => {
      const { page } = h;
      await e.ready(page);
      await page.waitForSelector('.xmc-ptile .xmc-pin-pic');
      const r = await page.evaluate(() => { const p = [...document.querySelectorAll('.xmc-ptile')].find((x) => x.querySelector('.xmc-pin-pic') && x.querySelector('[data-act=like] .xmc-n').textContent); p.scrollIntoView({ block: 'center' }); const b = p.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 60 }; });
      await page.mouse.move(r.x, r.y);
      await page.waitForTimeout(300);
      const got = await page.evaluate(() => { const b = document.querySelector('.xmc-ptile:hover [data-act=like]'), n = b.querySelector('.xmc-n'); return { shown: getComputedStyle(n).display !== 'none' && n.getBoundingClientRect().width > 0, text: n.textContent, h: Math.round(b.getBoundingClientRect().height), visible: getComputedStyle(b.parentElement).opacity === '1' }; });
      assert.equal(got.visible, true, 'the buttons show on pointing');
      assert.equal(got.shown, counts, 'the number of likes: ' + JSON.stringify(got));
      assert.ok(/\d/.test(got.text) && got.h >= 24, JSON.stringify(got));
    });
  }
});

browserTest('the Twitter look puts the bird in place of X\u2019s logo on its new site too, where the logo is a plain link to Home above the menu (no heading, and its label is the fold button\u2019s while the columns are up)', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, branding: 'twitter' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.querySelectorAll('[data-xmc-bird]').length === 1, null, { timeout: 8000 }).catch(async () => assert.fail('no bird at first: ' + await page.evaluate(() => document.querySelectorAll('[data-xmc-bird]').length + ' ' + document.documentElement.className)));
    assert.match(await page.title(), /Twitter$/);
    await page.evaluate(() => { // as the new site has it
      const h1 = document.querySelector(':is(header[role=banner], [data-xmc-bar=nav]) h1'), a = h1.querySelector('a');
      a.querySelectorAll('[data-xmc-bird]').forEach((b) => b.remove()); a.querySelectorAll('svg > *').forEach((k) => { k.style.display = ''; });
      a.removeAttribute('aria-label'); const nav = h1.closest('nav') || h1; h1.remove(); nav.before(a); // (in a plain box above the menu, outside its <nav>)
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-xmc-bird]').length === 1, null, { timeout: 12000 }).catch(async () => assert.fail('no bird after: ' + await page.evaluate(() => JSON.stringify([...document.querySelectorAll('[data-xmc-bird]')].map((b) => b.closest('a') && b.closest('a').outerHTML.slice(0, 200))))));
  });
});

browserTest('the still copy of the menu stands beside the real one, so a menu X styles through the page around it (its new site: names and a wide Post button only inside its page frame) keeps its look during a visit (seen on real X: the copy showed as icons and a round Post button)', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('header[role="banner"][data-xmc-style]');
    // as X's new site does it: the Post button is wide only inside the page frame around the menu
    await page.evaluate(() => { const hd = document.querySelector('header[role="banner"]'); hd.parentElement.classList.add('xmc-test-frame'); const st = document.createElement('style'); st.textContent = ':is([data-testid="SideNav_NewTweet_Button"], [data-xmc-tid="SideNav_NewTweet_Button"]) { width: 50px !important; min-width: 0 !important; } .xmc-test-frame > * :is([data-testid="SideNav_NewTweet_Button"], [data-xmc-tid="SideNav_NewTweet_Button"]) { width: 200px !important; }'; document.head.append(st); });
    await page.waitForTimeout(300);
    const real = await page.evaluate(() => Math.round(document.querySelector('[data-testid="SideNav_NewTweet_Button"]').getBoundingClientRect().width));
    assert.equal(real, 200, 'wide inside the frame');
    await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue().catch(() => {}); });
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).el.querySelector(':scope > .xmc-text').click());
    await page.waitForFunction(() => !!document.getElementById('xmc-navfreeze'), null, { timeout: 15000, polling: 'raf' });
    const copy = await page.evaluate(() => { const c = document.getElementById('xmc-navfreeze'), b = c.querySelector('[data-xmc-tid="SideNav_NewTweet_Button"]'); return { w: Math.round(b.getBoundingClientRect().width), beside: c.parentElement === document.querySelector('header[role="banner"]').parentElement }; });
    assert.deepEqual(copy, { w: 200, beside: true }, 'the copy looks as the menu does');
    await page.waitForFunction(() => !document.getElementById('xmc-navfreeze'), null, { timeout: 25000 });
  });
}, 90000);

browserTest('while X\'s hidden page is away on a post, the still copy that stands in for a folded menu is folded too (no names showing, no wider than the icons)', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850, settings: { v: 9, commentsIn: 'card', hintSeen: true, leftPanel: 'rail' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail') && !document.documentElement.classList.contains('xmc-panelanim'), null, { timeout: 8000 });
    await page.waitForTimeout(600);
    await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.continue().catch(() => {}); });
    await page.evaluate(() => { const card = [...document.querySelectorAll('.xmc-card')].find((c) => c.querySelector('[data-act="reply"]')); card.querySelector('[data-act="reply"]').click(); });
    await page.waitForSelector('#xmc-navfreeze', { timeout: 5000 });
    const r = await page.evaluate(() => {
      const copy = document.getElementById('xmc-navfreeze'), real = document.querySelector('header[role="banner"]');
      const labels = [...copy.querySelectorAll('[data-xmc-label]')];
      const post = copy.querySelector('[data-xmc-tid="SideNav_NewTweet_Button"]');
      return { labels: labels.length, showing: labels.filter((x) => x.getBoundingClientRect().width > 1 && Number(getComputedStyle(x).opacity) > 0.05).length,
        copyRight: Math.round(copy.getBoundingClientRect().right), realRight: Math.round(real.getBoundingClientRect().right), rootLeft: parseFloat(document.getElementById('xmc-root').style.left),
        clip: getComputedStyle(copy).clipPath, copyClipped: Math.round(copy.getBoundingClientRect().right - parseFloat(copy.style.getPropertyValue('--xmc-clip'))), post: post ? Math.round(post.getBoundingClientRect().width) : null };
    });
    assert.ok(r.labels > 0, 'the copy has the names to fold');
    assert.equal(r.showing, 0, 'no name shows in the copy: ' + JSON.stringify(r));
    assert.equal(r.copyRight, r.realRight, 'and the copy is where the real menu is: ' + JSON.stringify(r));
    assert.notEqual(r.clip, 'none', 'and is clipped to the icons as the real one is: ' + JSON.stringify(r));
    assert.ok(r.copyClipped <= r.rootLeft, 'so it ends before the columns do: ' + JSON.stringify(r));
    if (r.post !== null) assert.ok(r.post <= 52, 'the Post button is round in the copy: ' + r.post);
  });
}, 90000);

browserTest('with Bookmarks, Likes and Lists added, X rebuilding its menu while the still copy stands in: the real menu has the entries again at once, so our Columns button is under its Post button and not in the middle of the entries', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850, settings: { v: 9, commentsIn: 'card', hintSeen: true, leftPanel: 'rail', navBookmarks: true, navLikes: true, navLists: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail') && !document.documentElement.classList.contains('xmc-panelanim') && document.querySelectorAll('[data-xmc-nav]:not([data-xmc-nav=folderButton])').length === 3, null, { timeout: 8000 });
    await page.waitForTimeout(600);
    await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 3500)); await route.continue().catch(() => {}); });
    await page.evaluate(() => { const card = [...document.querySelectorAll('.xmc-card')].find((c) => c.querySelector('[data-act="reply"]')); card.querySelector('[data-act="reply"]').click(); });
    await page.waitForSelector('#xmc-navfreeze', { timeout: 5000 });
    // X draws its menu again while the copy is up: the new one has none of our entries (and no Columns button)
    await page.evaluate(() => { const nav = document.querySelector('header[role="banner"] nav'); nav.replaceChildren(...[...nav.children].filter((x) => !x.dataset.xmcNav && x.id !== 'xmc-pill').map((x) => x.cloneNode(true))); });
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => {
      const top = (el) => (el ? Math.round(el.getBoundingClientRect().top) : null), copy = document.getElementById('xmc-navfreeze'), real = document.querySelector('header[role="banner"]');
      return { entries: real.querySelectorAll('[data-xmc-nav]:not([data-xmc-nav=folderButton])').length, realPost: top(real.querySelector('[data-testid="SideNav_NewTweet_Button"]')), copyPost: top(copy.querySelector('[data-xmc-tid="SideNav_NewTweet_Button"]')), pill: top(document.getElementById('xmc-pill')) };
    });
    assert.equal(r.entries, 3, 'the entries are in the new menu already: ' + JSON.stringify(r));
    assert.equal(r.realPost, r.copyPost, 'the real Post button is where the copy’s is: ' + JSON.stringify(r));
    assert.ok(r.pill !== null && r.pill > r.realPost, 'and the Columns button is below it, not among the entries: ' + JSON.stringify(r));
  });
}, 90000);

for (const [what, settings] of [
  ['Compact spacing, Normal weight and a hidden entry', { navDensity: 'compact', navFont: 'normal', hiddenNav: ['/explore'] }],
  ['Roomy spacing and no Post button', { navDensity: 'comfortable', hideTweetButton: true }],
]) {
  browserTest('the still copy of the menu is laid out as the menu is, with ' + what, async (e) => {
    const h = await e.open('/home/', { width: 1500, height: 850, settings: Object.assign({ v: 10, commentsIn: 'card', hintSeen: true, leftPanel: 'full' }, settings) });
    await checked(h, async () => {
      const { page } = h;
      await e.ready(page);
      await page.waitForTimeout(1200);
      await page.waitForSelector('header[role="banner"][data-xmc-style]');
      await page.evaluate(() => { document.querySelector('header[role="banner"] nav').style.fontWeight = '700'; }); // (X draws its menu bold: the stand-in does not)
      await page.route('**/TweetDetail**', async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.continue().catch(() => {}); });
      await page.evaluate(() => { const card = [...document.querySelectorAll('.xmc-card')].find((c) => c.querySelector('[data-act="reply"]')); card.querySelector('[data-act="reply"]').click(); });
      await page.waitForSelector('#xmc-navfreeze', { timeout: 5000 });
      const r = await page.evaluate(() => {
        const draw = (menu, post) => [...menu.querySelectorAll('nav a[href]'), menu.querySelector(post)].map((a) => { const b = a.getBoundingClientRect(), cs = getComputedStyle(a), span = a.querySelector('span'); return [a.getAttribute('href'), Math.round(b.top), Math.round(b.height), cs.display, span ? getComputedStyle(span).fontWeight : ''].join(' '); });
        const copy = document.getElementById('xmc-navfreeze');
        return copy && { real: draw(document.querySelector('header[role="banner"]'), '[data-testid="SideNav_NewTweet_Button"]'), copy: draw(copy, '[data-xmc-tid="SideNav_NewTweet_Button"]') };
      });
      assert.ok(r, 'the still copy was still up');
      assert.deepEqual(r.copy, r.real);
    });
  }, 90000);
}

browserTest('X building its menu or sidebar again is never drawn unpinned, blank or without our entries: not at all when it takes the old one\'s place, and for three frames at most when it comes with a whole new branch of the page', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 850, settings: { v: 10, hintSeen: true, leftPanel: 'full', navBookmarks: true, navLikes: true, navLists: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.querySelectorAll('header[role="banner"] [data-xmc-nav]:not([data-xmc-nav=folderButton])').length === 3 && document.querySelector('header[role="banner"]').dataset.xmcStyle !== undefined, null, { timeout: 8000 });
    await page.waitForTimeout(800);
    await page.evaluate(() => {
      window.__fr = []; window.__rec = true;
      const snap = () => {
        const hd = document.querySelector('header[role="banner"]'), sd = document.querySelector('[data-testid="sidebarColumn"]');
        const post = hd && hd.querySelector('[data-testid="SideNav_NewTweet_Button"]'), pill = document.getElementById('xmc-pill');
        window.__fr.push({
          nav: !!hd && hd.dataset.xmcStyle !== undefined && getComputedStyle(hd).visibility !== 'hidden',
          side: !!sd && sd.dataset.xmcStyle !== undefined && getComputedStyle(sd).visibility !== 'hidden',
          entries: hd ? hd.querySelectorAll('[data-xmc-nav]:not([data-xmc-nav=folderButton])').length : 0,
          pillBelow: !!(post && pill && pill.getBoundingClientRect().top > post.getBoundingClientRect().top),
        });
        if (window.__rec) requestAnimationFrame(snap);
      };
      requestAnimationFrame(snap);
    });
    // X's menu and sidebar built again, without our entries and without our button
    const rebuild = (how) => page.evaluate((how) => {
      const fresh = (el) => { const n = el.cloneNode(true); n.removeAttribute('data-xmc-style'); n.setAttribute('style', el.dataset.xmcStyle || ''); for (const x of n.querySelectorAll('[data-xmc-nav]:not([data-xmc-nav=folderButton]), #xmc-pill')) x.remove(); return n; };
      const hd = document.querySelector('header[role="banner"]'), sd = document.querySelector('[data-testid="sidebarColumn"]');
      if (how === 'in place') { hd.replaceWith(fresh(hd)); sd.replaceWith(fresh(sd)); return; }
      // a whole branch: X draws a new box under #react-root with a new menu and sidebar in it, and the old parents leave the page too
      // (not <body>: X never builds that again, and a new body takes the columns and the stylesheet's state with it)
      const rr = document.getElementById('react-root');
      const up = (el) => { let n = el; while (n.parentElement !== rr) n = n.parentElement; return n; };
      const box = document.createElement('div');
      box.append(fresh(hd), fresh(sd));
      const olds = [...new Set([up(hd), up(sd)])];
      olds[0].replaceWith(box);
      for (const o of olds.slice(1)) o.remove();
    }, how);
    const frames = async () => { const f = await page.evaluate(() => { const f = window.__fr; window.__fr = []; return f; }); return f; };
    const worst = (fr, k) => { let best = 0, cur = 0; for (const x of fr) { cur = x[k] ? 0 : cur + 1; best = Math.max(best, cur); } return best; };
    const check = (fr, name, most) => {
      assert.ok(fr.length > 60, name + ': the frames were counted: ' + fr.length);
      assert.ok(worst(fr, 'nav') <= most, name + ': the menu was blank or unpinned for ' + worst(fr, 'nav') + ' frames running');
      assert.ok(worst(fr, 'side') <= most, name + ': the sidebar was blank or unpinned for ' + worst(fr, 'side') + ' frames running');
      assert.ok(fr.filter((x) => x.nav && x.entries !== 3).length <= most, name + ': the menu was drawn without our three entries');
      assert.ok(fr.filter((x) => x.nav && x.entries === 3 && !x.pillBelow).length <= most, name + ': and our button was among the icons or missing');
    };
    await frames();
    for (let i = 0; i < 4; i++) { await rebuild('in place'); await page.waitForTimeout(450); }
    check(await frames(), 'in the old one\'s place', 0);
    for (let i = 0; i < 4; i++) { await rebuild('whole branch'); await page.waitForTimeout(450); }
    check(await frames(), 'with a whole branch', 3);
    await page.evaluate(() => { window.__rec = false; });
    const end = await page.evaluate(() => ({ entries: document.querySelectorAll('header[role="banner"] [data-xmc-nav]:not([data-xmc-nav=folderButton])').length, pinned: document.querySelector('header[role="banner"]').dataset.xmcStyle !== undefined, side: document.querySelector('[data-testid="sidebarColumn"]').dataset.xmcStyle !== undefined }));
    assert.deepEqual(end, { entries: 3, pinned: true, side: true });
    const rebuilt = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).trace.filter((x) => x[1] === 'rebuilt').length);
    assert.ok(rebuilt >= 8, 'each menu and sidebar X built again has its rebuilt line: ' + rebuilt);
  });
}, 90000);

const traceOf = (page, kind) => page.evaluate((k) => JSON.parse(window.__xmc.diagnostics()).trace.filter((x) => x[1] === k), kind);

browserTest('a right panel hidden by the setting is left alone by the pass that pins new panels, and no rebuilt line is written for it', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 850, settings: { v: 10, hintSeen: true, hideSidebar: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(2500);
    const tr = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).trace);
    assert.equal(tr.filter((x) => x[1] === 'rebuilt').length, 0, 'no rebuilt lines: ' + JSON.stringify(tr.filter((x) => x[1] === 'rebuilt').slice(0, 3)));
    assert.ok(tr.filter((x) => /right panel hidden/.test(JSON.stringify(x))).length <= 6, 'the right panel is not let go again on every tick');
    assert.equal(await page.evaluate(() => document.querySelector('[data-testid="sidebarColumn"]').dataset.xmcStyle), undefined, 'and it is not pinned');
  });
}, 60000);

browserTest('turning the columns off and on again pins the same menu and sidebar without a rebuilt line (X built nothing again)', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 850, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(800);
    for (let i = 0; i < 2; i++) {
      await page.click('#xmc-pill');
      await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-on'), null, { timeout: 4000 });
      await page.waitForTimeout(400);
      await page.click('#xmc-pill');
      await page.waitForFunction(() => document.documentElement.classList.contains('xmc-on') && document.querySelector('header[role="banner"]').dataset.xmcStyle !== undefined && document.querySelector('[data-testid="sidebarColumn"]').dataset.xmcStyle !== undefined, null, { timeout: 4000 });
      await page.waitForTimeout(600);
    }
    assert.deepEqual(await traceOf(page, 'rebuilt'), [], 'no rebuilt lines');
  });
}, 60000);

browserTest('once a newer copy of the script has claimed the page, the older one no longer pins a menu X builds again', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 850, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(600);
    const pinned = await page.evaluate(async () => {
      document.documentElement.dataset.xmcInstance = 'a-newer-copy';
      const hd = document.querySelector('header[role="banner"]'), n = hd.cloneNode(true);
      n.removeAttribute('data-xmc-style'); n.setAttribute('style', hd.dataset.xmcStyle || '');
      hd.replaceWith(n);
      await Promise.resolve(); await Promise.resolve();
      return n.dataset.xmcStyle !== undefined;
    });
    assert.equal(pinned, false, 'the observer of the older copy stood down');
  });
}, 60000);

browserTest('a step at the start of the tick that throws does not stop the rest of it: the Columns button still turns the columns off', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 850, settings: { v: 10, hintSeen: true } });
  try {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(600);
    // X's menu as an element whose data cannot be read (the first thing the pass that pins new panels reads)
    await page.evaluate(() => { const hd = document.querySelector('header[role="banner"]'); Object.defineProperty(hd, 'dataset', { configurable: true, get() { throw new Error('menu unreadable'); } }); });
    await page.waitForTimeout(300);
    await page.evaluate(() => document.getElementById('xmc-pill').click());
    const off = await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-on'), null, { timeout: 2500 }).then(() => true, () => false);
    await page.evaluate(() => { delete document.querySelector('header[role="banner"]').dataset; });
    assert.equal(off, true, 'the columns went off');
    assert.ok(h.errors.some((x) => /\[xmc\] pin new/.test(x)), 'the error is logged under its step: ' + JSON.stringify(h.errors.slice(0, 3)));
  } finally { await h.close(); }
}, 60000);

browserTest('when the columns cannot come up, the diagnostics and the trace say why (X\'s main column missing, no place for the Columns button)', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 850, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    assert.equal(await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).off), '', 'nothing to say while the columns are up');
    // X's page as it would be if X renamed its main column, its Post button and its menu's landmark
    await page.evaluate(() => {
      document.querySelector('[data-testid="primaryColumn"]').setAttribute('data-testid', 'primaryColumnRenamed');
      document.querySelector('[data-testid="SideNav_NewTweet_Button"]').setAttribute('data-testid', 'postRenamed');
      document.querySelector('header[role="banner"]').setAttribute('role', 'none');
    });
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-on'), null, { timeout: 5000 });
    await page.waitForFunction(() => JSON.parse(window.__xmc.diagnostics()).trace.some((x) => x[1] === 'off'), null, { timeout: 3000 });
    const d = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()));
    assert.match(d.off, /main column \(primaryColumn\) is not on the page/);
    assert.match(d.off, /no Post button or menu found for the Columns button/);
    assert.ok(d.trace.some((x) => x[1] === 'off' && /primaryColumn/.test(x[2])), 'and the trace has it');
  });
}, 60000);

browserTest('if the menu is not showing (hidden, clipped, covered) it is pinned again within a second or two, then again without the clip, and the diagnostics say what was found', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850, settings: { v: 9, hintSeen: true, leftPanel: 'rail' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail') && !document.documentElement.classList.contains('xmc-panelanim'), null, { timeout: 8000 });
    await page.waitForTimeout(1200);
    const seen = () => page.evaluate(() => { const hd = document.querySelector('header[role="banner"]'); const a = [...hd.querySelectorAll('nav a[href]')].find((x) => x.querySelector('svg')); const b = a.querySelector('svg').getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!(hit && hd.contains(hit)); });
    assert.equal(await seen(), true, 'to begin with, the menu is there');
    // 1: something on its inline style hides it (X rewriting it): pinning again puts X's own style back, and ours on top
    await page.evaluate(() => document.querySelector('header[role="banner"]').style.setProperty('visibility', 'hidden', 'important'));
    await page.waitForFunction(() => { const hd = document.querySelector('header[role="banner"]'); return getComputedStyle(hd).visibility !== 'hidden'; }, null, { timeout: 6000 });
    assert.equal(await seen(), true, 'back after one repair');
    // 2: a rule that only the clip-free pin gets round (the clip stands in for the thing that went wrong on X)
    await page.waitForTimeout(1200);
    await page.evaluate(() => { const st = document.createElement('style'); st.id = 'zz-test-rule'; st.textContent = 'html.xmc-rail:not(.xmc-noclip) header[role="banner"][data-xmc-style] { visibility: hidden !important; }'; document.head.append(st); });
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-noclip'), null, { timeout: 8000 });
    await page.waitForTimeout(400);
    assert.equal(await seen(), true, 'back after the second, without the clip');
    const d = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()));
    assert.ok(d.panels.menuGone && /visibility:hidden/.test(d.panels.menuGone.why), 'the diagnostics say what was found: ' + JSON.stringify(d.panels.menuGone));
    assert.ok(JSON.stringify(d.trace).includes('menu gone'), 'and the trace has it');
  });
}, 90000);

browserTest('Bookmarks, Likes and Lists made while X shows its menu as icons alone get their names once X shows them (and the other way about)', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850, settings: { v: 10, hintSeen: true, navBookmarks: true, navLikes: true, navLists: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const words = () => page.evaluate(() => [...document.querySelectorAll('header [data-xmc-nav]:not([data-xmc-nav=folderButton])')].map((a) => a.textContent.trim()));
    await page.waitForFunction(() => document.querySelectorAll('header [data-xmc-nav]:not([data-xmc-nav=folderButton])').length === 3, null, { timeout: 8000 });
    assert.deepEqual(await words(), ['Bookmarks', 'Likes', 'Lists']);
    // X's compact layout: its links lose their names (as they do in a narrow window); the entries of ours are made again, without
    await page.evaluate(() => {
      window.__zzLabels = [];
      for (const a of document.querySelectorAll('header nav a[href]:not([data-xmc-nav])')) for (const l of a.querySelectorAll('div[dir="ltr"]')) { window.__zzLabels.push([l.parentElement, l, l.nextSibling]); l.remove(); }
    });
    await page.waitForFunction(() => { const x = [...document.querySelectorAll('header [data-xmc-nav]:not([data-xmc-nav=folderButton])')]; return x.length === 3 && x.every((a) => !a.textContent.trim()); }, null, { timeout: 8000 });
    // and X comes back with room: its names return, and so must theirs
    await page.evaluate(() => { for (const [parent, l, next] of window.__zzLabels) parent.insertBefore(l, next && next.parentNode === parent ? next : null); });
    await page.waitForFunction(() => { const x = [...document.querySelectorAll('header [data-xmc-nav]:not([data-xmc-nav=folderButton])')].map((a) => a.textContent.trim()); return x.join() === 'Bookmarks,Likes,Lists'; }, null, { timeout: 8000 });
    assert.deepEqual(await words(), ['Bookmarks', 'Likes', 'Lists']);
  });
}, 90000);

browserTest('a video taken full screen stays full screen when the window grows (the columns are laid out again after it, not under it)', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const cols = () => page.evaluate(() => document.querySelectorAll('.xmc-col').length);
    const before = await cols();
    await page.evaluate(() => { const v = document.querySelector('.xmc-card video'); v.scrollIntoView({ block: 'center' }); window.__zzv = v; });
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(async () => { await window.__zzv.requestFullscreen(); return document.fullscreenElement === window.__zzv; }), true, 'in full screen');
    await page.setViewportSize({ width: 2300, height: 900 }); // (the window grows to the whole screen: more room for columns)
    await page.waitForTimeout(1800);
    const during = await page.evaluate(() => ({ fs: document.fullscreenElement === window.__zzv, connected: window.__zzv.isConnected }));
    assert.deepEqual(during, { fs: true, connected: true }, 'still full screen, and the video was not moved');
    assert.equal(await cols(), before, 'the columns are left alone meanwhile');
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForFunction((n) => document.querySelectorAll('.xmc-col').length > n, before, { timeout: 5000 });
  });
}, 90000);

const keysTest = (init) => async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true }, init });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // what Vimium does when what it last clicked is not inside something that scrolls: it scrolls the page itself (here, X's hidden page)
    await page.evaluate(() => {
      let lastG = 0;
      const fr = document.createElement('iframe'); fr.style.display = 'none'; document.body.append(fr); // (the page's own scroll calls: in Firefox the extension's are a separate thing, here they are the same window's)
      const by = (x, y) => fr.contentWindow.scrollBy.call(window, x, y), to = (x, y) => fr.contentWindow.scrollTo.call(window, x, y);
      window.addEventListener('keydown', (ev) => { // (as Vimium listens: on the window, capturing; nothing on the page can keep a key from it)
        const k = ev.key, d = document.documentElement;
        if (k === 'j') by(0, 60); else if (k === 'k') by(0, -60);
        else if (k === 'd') by(0, innerHeight / 2); else if (k === 'u') by(0, -innerHeight / 2);
        else if (k === 'G') to(0, d.scrollHeight);
        else if (k === 'g') { if (Date.now() - lastG < 500) to(0, 0); lastG = Date.now(); }
        else if (k === 'Escape') by(0, 300); // (X putting its own page back where it was: not a key's doing)
      }, true);
      document.activeElement && document.activeElement.blur();
    });
    const top = () => page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop);
    // (X's page is left alone for a while once the posts are in, and keeps some room at its top and bottom: "up" and "down" have somewhere to go)
    const settle = () => page.waitForFunction(() => { const w = window.__zzIdle = window.__zzIdle || { y: -1, at: Date.now() }; if (Math.round(window.scrollY) !== w.y) { w.y = Math.round(window.scrollY); w.at = Date.now(); } const max = document.documentElement.scrollHeight - innerHeight; return Date.now() - w.at > 2800 && window.scrollY >= 60 && window.scrollY <= max - 60 && max > 300; }, null, { timeout: 30000, polling: 200 });
    for (let i = 0; i < 3; i++) {
      await settle();
      const before = await top();
      await page.keyboard.press('j'); await page.waitForTimeout(300);
      assert.ok((await top()) - before >= 50, 'j ' + (i + 1) + ': the columns moved: ' + before + ' -> ' + (await top()));
    }
    await settle();
    const t1 = await top();
    await page.keyboard.press('k'); await page.waitForTimeout(300);
    assert.ok(t1 - (await top()) >= 50, 'k moves them back up');
    await settle();
    const t2 = await top();
    await page.keyboard.press('d'); await page.waitForTimeout(300);
    assert.ok((await top()) - t2 >= 300, 'd moves them half a screen down: ' + t2 + ' -> ' + (await top()));
    await settle();
    await page.keyboard.press('Escape'); await page.waitForTimeout(400); // (Esc is not a scroll key: whatever X does to its page is left to it)
    const t3 = await top();
    await settle();
    await page.keyboard.press('u'); await page.waitForTimeout(300);
    assert.ok(t3 - (await top()) >= 300, 'u moves them half a screen up');
    await settle();
    const tg = await top();
    await page.keyboard.press('G'); await page.waitForTimeout(500);
    assert.ok((await top()) - tg >= 1500, 'G goes to the end (more posts load as it arrives): ' + tg + ' -> ' + (await top()));
    await settle();
    await page.keyboard.press('g'); await page.waitForTimeout(100); await page.keyboard.press('g'); await page.waitForTimeout(500);
    assert.ok((await top()) <= 5, 'gg goes to the top: ' + (await top()));
    // and a key typed into a box is the box's
    const before = await top();
    await page.evaluate(() => { const i = document.createElement('input'); i.id = 'zz-box'; i.style.cssText = 'position:fixed;left:5px;bottom:5px;z-index:99999'; document.body.append(i); i.focus(); });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'zz-box', 'the box has the keyboard');
    await page.keyboard.type('jjjdd'); await page.waitForTimeout(400);
    const after = await top();
    assert.equal(after, before, 'typing in a box moves nothing: ' + before + ' -> ' + after);
  });
};
browserTest('keys that scroll the page behind the columns (Vimium: j k d u gg G) scroll the columns, wherever the last click was', keysTest(null), 120000);
// Gecko moves a page whose root is overflow:hidden (which X's is, under the columns) without firing a scroll event on it, so the extension looks at where the page is, too.
browserTest('the same keys scroll the columns in a browser that fires no scroll event on the page itself', keysTest(() => {
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (t, ...rest) { if (t === 'scroll' && this === window) return undefined; return add.call(this, t, ...rest); };
}), 120000);

browserTest('"Save sample for the developer" writes a file with the shape of what X sent and the markup of the buttons, without the words, and the file passes the checks real samples get', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(3500); // (X's hidden page has posts mounted, and the first probe has run)
    await page.locator('.xmc-card .xmc-moreBtn').first().click({ force: true });
    await page.waitForSelector('.xmc-menu button');
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.locator('.xmc-menu button', { hasText: 'Save sample for the developer' }).click()]);
    const sample = JSON.parse(require('node:fs').readFileSync(await download.path(), 'utf8'));
    assert.equal(sample.kind, 'multi-column-for-x sample');
    assert.match(download.suggestedFilename(), /^multi-column-for-x-sample-\d{4}-\d\d-\d\d\.json$/);
    assert.ok(Object.keys(sample.ops).some((op) => /Timeline/.test(op)), 'a timeline: ' + Object.keys(sample.ops));
    for (const k of ['like', 'repost', 'bookmark', 'reply']) assert.ok(sample.controls[k], k + ' markup');
    const text = JSON.stringify(sample);
    assert.ok(!/\[HomeLatestTimeline\] tweet/.test(text), 'the stand-in\'s post text is not in it');
    // the same checks the samples in test/fixtures/real get
    for (const [op, { url, json }] of Object.entries(sample.ops)) { const r = Parse.parseResponse(json, url + '?variables=%7B%7D'); if (r) assert.ok(r.items.length > 0, op + ' reads'); }
    for (const [kind, html] of Object.entries(sample.controls)) if (Logic.CONTROLS[kind]) assert.ok(Logic.CONTROLS[kind].some((id) => html.includes('data-testid="' + id + '"')), kind + ' is found by its test id in the markup');
    assert.ok(sample.probe && sample.probe.like && sample.probe.homeLink, 'the probe is in it: ' + JSON.stringify(sample.probe));
  });
}, 90000);

browserTest('the markup in a sample keeps the labels of buttons, the menu and the tabs and nothing that names a person (a post\'s author is a link, a test id carries a handle)', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const out = await page.evaluate(() => {
      const d = document.createElement('div');
      d.innerHTML = '<article data-testid="tweet">'
        + '<div data-testid="UserAvatar-Container-zedexample"><a href="/zedexample" role="link"><img alt="" src="https://pbs.twimg.com/profile_images/1/x.jpg"></a></div>'
        + '<div data-testid="User-Name"><div><a href="/zedexample" role="link"><span>Zed Example</span></a></div><div><a href="/zedexample" role="link"><span>@zedexample</span></a><span>·</span><a href="/zedexample/status/123456789" role="link"><time>16h</time></a></div></div>'
        + '<div role="group" aria-label="68 replies, 115 reposts, 1K likes"><button data-testid="reply" aria-label="68 Replies. Reply"><span>68</span></button><button data-testid="like" aria-label="Follow @zedexample"><span>Like</span></button><button aria-label="Share post"></button></div>'
        + '<nav><a href="/home"><span>Home</span></a><a href="/zedexample" aria-label="Profile"><span>Profile</span></a></nav>'
        + '<div role="tablist"><a role="tab" href="/home"><span>For you</span></a></div>'
        + '</article>';
      return XMCSample.sanitizeMarkup(d);
    });
    assert.ok(!/zed|example/i.test(out), 'no name, no handle: ' + out.slice(0, 600));
    assert.ok(!/UserAvatar-Container-\w*zed/i.test(out) && /UserAvatar-Container-user/.test(out), 'the avatar\'s test id keeps its kind, not the handle');
    for (const kept of ['data-testid="reply"', 'aria-label="68 Replies. Reply"', '>68<', '>Like<', 'aria-label="Share post"', '>Home<', '>Profile<', '>For you<']) assert.ok(out.includes(kept), 'kept: ' + kept);
    assert.ok(!/Follow @/.test(out), 'a label with a handle in it is not kept');
  });
}, 60000);

browserTest('the master switch off (the setting and the note kept for the hook): nothing is drawn, changed or recorded, and X\'s page stays X\'s', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, enabled: false }, init: () => { localStorage.setItem('xmcOff', '1'); localStorage.setItem('xmcVeil', '/home'); } });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForTimeout(3500);
    const seen = await page.evaluate(() => {
      const col = document.querySelector('[data-testid="primaryColumn"]'), cs = col && getComputedStyle(col);
      return { root: !!document.getElementById('xmc-root'), pill: !!document.getElementById('xmc-pill'), on: document.documentElement.classList.contains('xmc-on'), veil: document.documentElement.classList.contains('xmc-veil'),
        hook: !!window.__xmcHook, api: !!window.__xmc, xVisible: !!cs && cs.visibility === 'visible' && Number(cs.opacity) > 0, cards: document.querySelectorAll('.xmc-card').length, art: document.querySelectorAll('article').length };
    });
    assert.deepEqual({ ...seen, art: seen.art > 0 }, { root: false, pill: false, on: false, veil: false, hook: false, api: false, xVisible: true, cards: 0, art: true }, JSON.stringify(seen));
  });
}, 60000);

browserTest('the master switch is off but the note kept for the hook says on (switched off while no X tab was open): the page is let go before anything is drawn, and the note is brought up to date', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, enabled: false } });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForFunction(() => localStorage.getItem('xmcOff') === '1', null, { timeout: 8000 });
    await page.waitForTimeout(1500);
    const seen = await page.evaluate(() => ({ root: !!document.getElementById('xmc-root'), on: document.documentElement.classList.contains('xmc-on'), veil: document.documentElement.classList.contains('xmc-veil'), cards: document.querySelectorAll('.xmc-card').length }));
    assert.deepEqual(seen, { root: false, on: false, veil: false, cards: 0 });
  });
}, 60000);

browserTest('turning the master switch off and on from a settings page puts this tab back to X\'s and then back to columns (the tab reloads each time)', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const set = (value) => page.evaluate((v) => { localStorage.setItem('xmc.settings', JSON.stringify(v)); window.dispatchEvent(new StorageEvent('storage', { key: 'xmc.settings', newValue: JSON.stringify(v) })); }, value);
    await Promise.all([page.waitForEvent('load', { timeout: 15000 }), set({ v: 10, hintSeen: true, enabled: false })]);
    await page.waitForTimeout(2500);
    assert.deepEqual(await page.evaluate(() => ({ root: !!document.getElementById('xmc-root'), on: document.documentElement.classList.contains('xmc-on'), note: localStorage.getItem('xmcOff'), hook: !!window.__xmcHook })), { root: false, on: false, note: '1', hook: false }, 'off: X\'s own page');
    await Promise.all([page.waitForEvent('load', { timeout: 15000 }), set({ v: 10, hintSeen: true })]);
    await e.ready(page);
    assert.deepEqual(await page.evaluate(() => ({ on: document.documentElement.classList.contains('xmc-on'), note: localStorage.getItem('xmcOff') })), { on: true, note: null }, 'on again: columns');
  });
}, 90000);

browserTest('a post closed and opened again while its comments are still queued behind another request gets its comments, not "Closed before it loaded"', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, commentsIn: 'panel' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    let n = 0;
    await page.route('**/TweetDetail**', async (route) => { n++; if (n === 1) await new Promise((r) => setTimeout(r, 4000)); await route.continue().catch(() => {}); });
    const open = async (i) => { await page.locator('.xmc-card .xmc-text').nth(i).click(); await page.waitForFunction(() => !!document.querySelector('.xmc-view'), null, { timeout: 5000 }); };
    await open(0); await page.keyboard.press('Escape'); // the first request is under way and slow
    await page.waitForFunction(() => !document.querySelector('.xmc-view'), null, { timeout: 5000 });
    await open(1); await page.keyboard.press('Escape'); // this one waits behind it, and its panel goes
    await page.waitForFunction(() => !document.querySelector('.xmc-view'), null, { timeout: 5000 });
    await open(1); // asked for again: the same request, wanted again
    await page.waitForFunction(() => document.querySelectorAll('.xmc-view .xmc-ritem').length >= 1, null, { timeout: 25000 });
    assert.ok(!/Closed before it loaded/.test(await page.evaluate(() => document.querySelector('.xmc-view .xmc-vpanel').innerText)), 'no failure shown');
  });
}, 90000);

browserTest('in a post\'s panel the arrow keys walk the pictures and then the posts (Shift: the posts only), and A S W E Q C like, bookmark, repost, download, copy the link and comment', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, commentsIn: 'panel' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const openMulti = () => page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelectorAll('[data-lb]').length === 3); c.querySelector('.xmc-text').click(); });
    await openMulti();
    await page.waitForSelector('.xmc-view .xmc-car');
    const where = () => page.evaluate(() => ({ title: document.querySelector('.xmc-view').getAttribute('aria-label'), pic: [...document.querySelectorAll('.xmc-view .xmc-car .xmc-dots i')].findIndex((d) => d.classList.contains('on')) }));
    const first = await where();
    assert.equal(first.pic, 0);
    await page.keyboard.press('ArrowRight'); assert.equal((await where()).pic, 1, 'the next picture');
    await page.keyboard.press('ArrowRight'); assert.equal((await where()).pic, 2, 'and the one after');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction((t) => document.querySelector('.xmc-view') && document.querySelector('.xmc-view').getAttribute('aria-label') !== t, first.title, { timeout: 4000 });
    const second = await where();
    assert.notEqual(second.title, first.title, 'past the last picture: the next post');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.waitForFunction((t) => document.querySelector('.xmc-view') && document.querySelector('.xmc-view').getAttribute('aria-label') === t, first.title, { timeout: 4000 });
    assert.equal((await where()).pic, 0, 'Shift and an arrow: the post, whatever picture it was on');
    // the letters: the stand-in\'s own page records what its buttons were pressed to do
    const acts = () => page.evaluate(() => Array.from(window.__actions || []));
    const before = (await acts()).length;
    await page.keyboard.press('a');
    await page.waitForFunction((n) => Array.from(window.__actions || []).slice(n).some((x) => /^liked:/.test(x)), before, { timeout: 15000 });
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-vside > .xmc-actions [data-act="like"]').classList.contains('on')), true, 'A: liked, and the heart shows it');
    await page.keyboard.press('s');
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-vside > .xmc-actions [data-act="bookmark"]').classList.contains('on')), true, 'S: bookmarked');
    await page.keyboard.press('q');
    await page.waitForFunction(() => /Link copied|Couldn.t copy/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 4000 });
    await page.keyboard.press('e');
    await page.waitForFunction(() => /Downloading|Nothing to download|Download failed/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 4000 });
    await page.keyboard.press('w');
    await page.waitForFunction(() => document.querySelector('.xmc-vside > .xmc-actions [data-act="repost"]').classList.contains('on') || /posted|Repost|Undo/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 8000 });
    // comment: the box has the keyboard; letters typed there are letters; Esc leaves the box and the panel stays
    await page.keyboard.press('c');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.className), 'xmc-cbox', 'C: the comment box');
    const liked = (await acts()).filter((x) => /^liked:/.test(x)).length;
    await page.keyboard.type('asweq');
    assert.equal(await page.evaluate(() => document.activeElement.value), 'asweq', 'typed as letters');
    assert.equal((await acts()).filter((x) => /^liked:/.test(x)).length, liked, 'and not as shortcuts');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => !!document.querySelector('.xmc-view') && document.activeElement.className !== 'xmc-cbox'), true, 'Esc leaves the box, the panel stays');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view'), null, { timeout: 4000 });
  });
}, 120000);

browserTest('the keys can be remapped in Settings, Keyboard (press a row, press a key; no two actions share one), and the panel, its tooltips and its legend follow', async (e) => {
  const o = await e.open('/ext/options.html');
  await checked(o, async () => {
    const page = o.page;
    await page.waitForSelector('#sec-keys .keyrow');
    const row = (label) => page.locator('#sec-keys .keyrow', { hasText: label });
    assert.equal((await row('Like').locator('.kbtn').innerText()).trim(), 'A');
    await row('Like').locator('.kbtn').click();
    await page.keyboard.press('f');
    await page.waitForFunction(() => /like[^a-z]+f/.test(localStorage.getItem('xmc.settings') || ''));
    assert.equal((await row('Like').locator('.kbtn').innerText()).trim(), 'F');
    await row('Bookmark').locator('.kbtn').click();
    await page.keyboard.press('f'); // taken
    assert.match(await page.locator('#sec-keys .keymsg').innerText(), /F is already Like/);
    assert.equal((await row('Bookmark').locator('.kbtn').innerText()).trim(), 'Press a key', 'still waiting for another');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => [...document.querySelectorAll('#sec-keys .keyrow')].find((r) => /Bookmark/.test(r.textContent)).querySelector('.kbtn').textContent.trim() === 'S');
    await row('Like').locator('button.reset').click();
    assert.equal((await row('Like').locator('.kbtn').innerText()).trim(), 'A');
    assert.ok(!/keyMap|"like"/.test(await page.evaluate(() => localStorage.getItem('xmc.settings') || '')), 'the default is not kept as a choice');
  });
}, 60000);

browserTest('in the panel a remapped key does what the old one did, the tooltips and the legend show the keys in use, and the legend\'s button opens it', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, keyMap: JSON.stringify({ like: 'f', bookmark: 'g' }) } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { document.querySelector('.xmc-card .xmc-text').click(); });
    await page.waitForSelector('.xmc-view');
    assert.match(await page.locator('.xmc-vside > .xmc-actions [data-act="like"]').getAttribute('title'), /\(F\)/);
    assert.match(await page.locator('.xmc-vside > .xmc-actions [data-act="bookmark"]').getAttribute('title'), /\(G\)/);
    const n = await page.evaluate(() => Array.from(window.__actions || []).length);
    await page.keyboard.press('a'); await page.waitForTimeout(800); // the old key: nothing
    assert.equal(await page.evaluate(() => Array.from(window.__actions || []).length), n);
    await page.keyboard.press('f');
    await page.waitForFunction((k) => Array.from(window.__actions || []).slice(k).some((x) => /^liked:/.test(x)), n, { timeout: 15000 });
    await page.locator('.xmc-vkeys').click();
    const legend = await page.locator('.xmc-keylegend').innerText();
    assert.match(legend, /F\s+Like/); assert.match(legend, /G\s+Bookmark/); assert.match(legend, /Q\s+Copy link/); assert.match(legend, /Pictures, then posts/); assert.match(legend, /Shift/);
    await page.mouse.click(300, 300); // anywhere else: it goes
    await page.waitForFunction(() => !document.querySelector('.xmc-keylegend'));
  });
}, 90000);

browserTest('the keys are pointed out once, the first time a post\'s panel opens (a toast with a way to change them), and not again', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, keysHintSeen: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { document.querySelector('.xmc-card .xmc-text').click(); });
    await page.waitForFunction(() => /Keys here:.*A like.*S bookmark/.test((document.getElementById('xmc-toast') || {}).textContent || ''), null, { timeout: 6000 });
    assert.equal(await page.locator('#xmc-toast .xmc-undo').innerText(), 'Change');
    assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('xmc.settings'))).keysHintSeen, true);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view'));
    await page.evaluate(() => { document.getElementById('xmc-toast').hidden = true; document.querySelectorAll('.xmc-card .xmc-text')[1].click(); });
    await page.waitForSelector('.xmc-view'); await page.waitForTimeout(1800);
    assert.ok(!(await page.evaluate(() => { const t = document.getElementById('xmc-toast'); return !t.hidden && /Keys here/.test(t.textContent); })), 'not a second time');
  });
}, 60000);

browserTest('from the feed, Enter opens the first post in view (and the arrows carry on from there); on a button or in a box it is theirs; the key can be moved', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { document.activeElement && document.activeElement.blur(); });
    await page.keyboard.press('Enter');
    await page.waitForSelector('.xmc-view');
    const first = await page.evaluate(() => document.querySelector('.xmc-view').getAttribute('aria-label'));
    const wantFirst = await page.evaluate(() => { const w = window.__xmc.view.cards[0]; return 'Post by ' + w.author.name; });
    assert.equal(first, wantFirst, 'the first post on the page');
    await page.keyboard.press('Shift+ArrowRight');
    await page.waitForFunction((t) => document.querySelector('.xmc-view') && document.querySelector('.xmc-view').getAttribute('aria-label') !== t, first, { timeout: 4000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view'));
    // scrolled down: the first one in view, not the first on the page
    await page.evaluate(() => { document.querySelector('.xmc-scroller').scrollTop = 2400; });
    await page.waitForTimeout(800);
    await page.evaluate(() => { document.activeElement && document.activeElement.blur(); });
    await page.keyboard.press('Enter');
    await page.waitForSelector('.xmc-view');
    assert.notEqual(await page.evaluate(() => document.querySelector('.xmc-view').getAttribute('aria-label')), first, 'a post further down');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view'));
    // Enter on a button is the button\'s
    await page.locator('.xmc-gear').focus();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.xmc-view').count(), 0, 'no panel from a focused button');
  });
}, 90000);

browserTest('the feed key can be another key, and then Enter does nothing there', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, keyMap: JSON.stringify({ open: 'o' }) } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { document.activeElement && document.activeElement.blur(); });
    await page.keyboard.press('Enter'); await page.waitForTimeout(700);
    assert.equal(await page.locator('.xmc-view').count(), 0);
    await page.keyboard.press('o');
    await page.waitForSelector('.xmc-view');
  });
}, 60000);

browserTest('the panel\'s keys are off when the setting is off (the arrows still walk, the letters do nothing)', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, panelKeys: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { document.querySelector('.xmc-card .xmc-text').click(); });
    await page.waitForSelector('.xmc-view');
    const n = await page.evaluate(() => Array.from(window.__actions || []).length);
    await page.keyboard.press('a'); await page.keyboard.press('s'); await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => Array.from(window.__actions || []).length), n, 'nothing pressed');
    assert.ok(!(await page.evaluate(() => document.querySelector('.xmc-vside > .xmc-actions [data-act="like"]').title)).includes('(A)'), 'and no key in the tooltips');
  });
}, 60000);

browserTest('in the picture viewer the same letters act on its post: E downloads the picture showing, A likes, Q copies the link, C opens the comment box', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, commentsIn: 'panel' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelectorAll('[data-lb]').length === 3); c.querySelectorAll('[data-lb]')[1].click(); });
    await page.waitForSelector('#xmc-lightbox');
    const before = await page.evaluate(() => Array.from(window.__actions || []).length);
    await page.keyboard.press('a');
    await page.waitForFunction((n) => Array.from(window.__actions || []).slice(n).some((x) => /^liked:/.test(x)), before, { timeout: 15000 });
    await page.keyboard.press('e');
    await page.waitForFunction(() => /Downloading/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 4000 });
    await page.keyboard.press('q');
    await page.waitForFunction(() => /Link copied|Couldn.t copy/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 4000 });
    await page.keyboard.press('c');
    await page.waitForSelector('.xmc-view');
    await page.waitForFunction(() => !document.getElementById('xmc-lightbox'), null, { timeout: 3000 });
    await page.waitForFunction(() => document.activeElement && document.activeElement.className === 'xmc-cbox', null, { timeout: 8000 });
  });
}, 90000);

browserTest('a Like whose button X no longer has fails soft: the heart goes back, the press says what was not found, after three the one button is switched off, and the settings page shows it', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, commentsIn: 'card' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // X renames its Like button (its test id): the stand-in's posts are changed as they are drawn
    await page.evaluate(() => { setInterval(() => document.querySelectorAll('article [data-testid="like"], article [data-testid="unlike"]').forEach((b) => b.setAttribute('data-testid', 'zz-renamed')), 30); });
    await page.waitForTimeout(300);
    const toastText = () => page.evaluate(() => document.getElementById('xmc-toast').textContent);
    const like = () => page.locator('.xmc-card [data-act="like"]').first();
    const liked = () => like().evaluate((b) => b.classList.contains('on') || b.getAttribute('aria-pressed') === 'true');
    const before = await liked();
    for (let i = 0; i < 3; i++) {
      await like().click();
      await page.waitForFunction(() => /couldn.t find X.s Like button/i.test(document.getElementById('xmc-toast').textContent), null, { timeout: 8000 });
      await page.waitForTimeout(250);
      assert.equal(await liked(), before, 'the heart went back (press ' + (i + 1) + ')');
      await page.evaluate(() => { document.getElementById('xmc-toast').hidden = true; });
    }
    await page.waitForFunction(() => document.getElementById('xmc-root').classList.contains('xmc-off-like'), null, { timeout: 3000 });
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.xmc-card [data-act="like"]')).opacity), '0.35', 'the Like button is dimmed');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.xmc-card [data-act="bookmark"]')).opacity), '1', 'the others are not');
    await like().click();
    await page.waitForFunction(() => /switched off for a few minutes/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 4000 });
    assert.match(await toastText(), /zz-renamed|data-testid="like"|not found on X/, 'it says what was looked for: ' + await toastText());
    // and the report is in the diagnostics and, a few seconds on, on the settings page (which reads it from where it was written)
    const diag = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).features.features.like);
    assert.equal(diag.state, 'off'); assert.ok(diag.fail >= 3);
    const opts = await page.context().newPage();
    await page.waitForFunction(() => !!localStorage.getItem('xmc.features'), null, { timeout: 12000 });
    await opts.goto(new URL('/ext/options.html', page.url()).href);
    await opts.waitForSelector('table.status', { timeout: 8000 });
    await opts.waitForFunction(() => { const r = [...document.querySelectorAll('table.status tr')].find((x) => /^Like/.test(x.textContent)); return r && /Switched off/.test(r.textContent); }, null, { timeout: 20000 }); // (written at most every five seconds)
    await opts.close();
  });
}, 90000);

browserTest('a Like that X already shows as liked (the page and the extension had drifted apart) is not a missing button: nothing is counted against Like', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, actionsRow: 'always' } }); // (each post's row showing: the test is about counting, not pointing)
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // X's own copy of every post says "liked" (the unlike button), while the extension thinks none is
    await page.evaluate(() => { setInterval(() => document.querySelectorAll('article [data-testid="like"]').forEach((b) => b.setAttribute('data-testid', 'unlike')), 30); });
    await page.waitForTimeout(300);
    for (let i = 0; i < 4; i++) {
      await page.locator('.xmc-card [data-act="like"]').nth(i).click();
      await page.waitForTimeout(700);
    }
    const f = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).features.features.like);
    assert.equal(f.fail, 0, 'no failure counted: ' + JSON.stringify(f));
    assert.equal(await page.evaluate(() => document.getElementById('xmc-root').classList.contains('xmc-off-like')), false, 'Like is not switched off');
  });
}, 60000);

browserTest('when X sends posts that cannot be read, the columns fail open after ten seconds: X\'s own page, a line saying why, and a Report button', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    // the posts arrive without the part that holds their words and counts (a change in X's shape)
    await page.route('**/i/api/graphql/**', async (route) => {
      const res = await route.fetch();
      let body = await res.text();
      try { const j = JSON.parse(body); const strip = (n) => { if (Array.isArray(n)) n.forEach(strip); else if (n && typeof n === 'object') { if (n.rest_id && n.legacy) delete n.legacy; for (const k of Object.keys(n)) strip(n[k]); } }; strip(j); body = JSON.stringify(j); } catch { /* not JSON */ }
      await route.fulfill({ response: res, body });
    });
    await page.reload();
    await page.waitForFunction(() => /none could be read/.test((document.getElementById('xmc-toast') || {}).textContent || ''), null, { timeout: 30000 });
    assert.match(await page.evaluate(() => document.getElementById('xmc-toast').textContent), /Columns stopped working here, so X.s own page is showing\. X sent \d+ posts and none could be read \(noLegacy/);
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-on'), null, { timeout: 3000 }); // (the columns are off: X's page shows)
    assert.match(await page.locator('#xmc-pill').innerText(), /Turn Columns On/);
    assert.match(await page.locator('#xmc-pill').getAttribute('title'), /none could be read/, 'the pill says why too');
    await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    await page.locator('#xmc-toast .xmc-undo', { hasText: 'Report' }).click();
    await page.waitForFunction(() => window.__opened.length === 1, null, { timeout: 4000 });
    assert.match(await page.evaluate(() => window.__opened[0]), /issues\/new/);
  });
}, 90000);

browserTest('when the script keeps stopping with an error in the steps that draw the columns, they fail open too', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { Object.defineProperty(window.__xmc.view, 'cards', { get() { throw new Error('boom'); }, configurable: true }); });
    await page.waitForFunction(() => /keeps stopping with an error/.test((document.getElementById('xmc-toast') || {}).textContent || ''), null, { timeout: 15000 });
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-on'), null, { timeout: 3000 }); // (X's own page is showing)
    h.errors.length = 0; // (the errors are the point)
  });
}, 60000);

browserTest('the new X: Grok and Chat in its dock (outside the page root, no #layers) are found, and "Hide the floating Grok button" hides Grok and leaves Chat', async (e) => {
  const h = await e.open('/home/?newx=1&dock=1', { width: 1500, height: 850, settings: { v: 10, hintSeen: true, hideGrokDrawer: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.getElementById('newx-grokw').dataset.xmcGrok === '1' && document.getElementById('newx-chatw').dataset.xmcDm === '1', null, { timeout: 10000 });
    assert.equal(await page.locator('#newx-grokw').isVisible(), false, 'Grok is hidden');
    assert.equal(await page.locator('#newx-chatw').isVisible(), true, 'Chat is not');
  });
}, 120000);

browserTest('the new X: its logo (a plain link above the menu, no h1) folds the menu to icons and back', async (e) => {
  const h = await e.open('/home/?newx=1', { width: 1500, height: 850, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    assert.equal(await page.evaluate(() => !document.querySelector('h1')), true, 'the stand-in has no h1');
    await page.waitForSelector('[data-xmc-bar="nav"] a[href="/home"][data-xmc-logo]', { timeout: 10000 });
    await page.locator('[data-xmc-bar="nav"] a[data-xmc-logo]').click();
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail'), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => location.pathname), '/home/', 'pressing the logo did not leave the page');
    await page.locator('[data-xmc-bar="nav"] a[data-xmc-logo]').click();
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-rail'), null, { timeout: 5000 });
  });
}, 120000);

browserTest('the logo folds the menu from the keyboard too, and goes back to being a link to Home when the columns are off', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const logo = 'header[role="banner"] h1 a';
    await page.waitForSelector(logo + '[data-xmc-logo]', { timeout: 10000 });
    await page.focus(logo);
    await page.keyboard.press(' ');
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail'), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => location.pathname), '/home/');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-rail') && !document.documentElement.classList.contains('xmc-panelanim'), null, { timeout: 5000 });
    // columns off: the logo is X's own again (a link home), and presses reach X's page
    await page.locator('#xmc-pill').click();
    await page.waitForFunction((sel) => { const a = document.querySelector(sel); return a && !a.dataset.xmcLogo && !a.hasAttribute('role') && !a.hasAttribute('aria-expanded'); }, logo, { timeout: 5000 });
    assert.equal(await page.evaluate((sel) => document.querySelector(sel).getAttribute('href'), logo), '/home');
  });
}, 90000);

browserTest('in the full-size viewer the wheel steps between the pictures, one step for each flick, and does not scroll the columns', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 9, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelectorAll('[data-lb]').length === 3); c.querySelectorAll('[data-lb]')[0].click(); });
    await page.waitForSelector('#xmc-lightbox');
    const state = () => page.evaluate(() => ({ src: document.querySelector('#xmc-lightbox img').src.split('/').pop().split('?')[0], prevHidden: document.querySelector('#xmc-lightbox .xmc-lb-nav.prev').hidden, nextHidden: document.querySelector('#xmc-lightbox .xmc-lb-nav.next').hidden, top: document.querySelector('.xmc-scroller').scrollTop }));
    const first = await state();
    assert.equal(first.prevHidden, true);
    await page.mouse.move(850, 450);
    const flick = async (dy, test, arg) => { for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, dy); try { await page.waitForFunction(test, arg, { timeout: 900 }); return; } catch { /* not taken yet (a slow machine, a viewer still opening) */ } } throw new Error('the wheel did nothing'); };
    await flick(120, (s) => document.querySelector('#xmc-lightbox img').src.split('/').pop().split('?')[0] !== s, first.src);
    const second = await state();
    assert.equal(second.prevHidden, false, 'one step forward');
    await page.mouse.wheel(0, 120); await page.mouse.wheel(0, 120); // the rest of a burst: no more steps
    await page.waitForTimeout(150);
    assert.equal((await state()).src, second.src, 'a burst is one flick');
    await page.waitForTimeout(450);
    await flick(120, (s) => document.querySelector('#xmc-lightbox img').src.split('/').pop().split('?')[0] !== s, second.src);
    assert.equal((await state()).nextHidden, true, 'the last picture');
    await page.waitForTimeout(450);
    await flick(-120, (s) => document.querySelector('#xmc-lightbox img').src.split('/').pop().split('?')[0] === s, second.src); // and back
    assert.equal((await state()).top, first.top, 'the columns behind did not scroll');
  });
}, 90000);

// Firefox sends a notch of a mouse wheel as lines (deltaMode 1, a deltaY of 3), not as the 100 pixels Chrome does: a step is a step in either.
browserTest('in the full-size viewer a wheel notch counted in lines (as Firefox sends it) steps between the pictures too', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelectorAll('[data-lb]').length === 3); c.querySelectorAll('[data-lb]')[0].click(); });
    await page.waitForSelector('#xmc-lightbox');
    const src = () => page.evaluate(() => document.querySelector('#xmc-lightbox img').src.split('/').pop().split('?')[0]);
    const first = await src();
    await page.waitForTimeout(500);
    await page.evaluate(() => document.getElementById('xmc-lightbox').dispatchEvent(new WheelEvent('wheel', { deltaY: 3, deltaMode: 1, bubbles: true, cancelable: true })));
    await page.waitForFunction((s) => document.querySelector('#xmc-lightbox img').src.split('/').pop().split('?')[0] !== s, first, { timeout: 3000 });
    const second = await src();
    await page.waitForTimeout(500);
    await page.evaluate(() => document.getElementById('xmc-lightbox').dispatchEvent(new WheelEvent('wheel', { deltaY: -3, deltaMode: 1, bubbles: true, cancelable: true })));
    await page.waitForFunction((s) => document.querySelector('#xmc-lightbox img').src.split('/').pop().split('?')[0] === s, first, { timeout: 3000 });
    assert.notEqual(second, first);
  });
}, 90000);

browserTest('the right panel slides away behind a tab on its edge, the columns take its room, and the tab brings it back', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('#xmc-sidetab:not([hidden])', { timeout: 10000 });
    const geo = () => page.evaluate(() => { const r = document.getElementById('xmc-root'), sd = document.querySelector('[data-testid="sidebarColumn"]'), tab = document.getElementById('xmc-sidetab').getBoundingClientRect(); return { right: parseFloat(r.style.right), sideLeft: Math.round(sd.getBoundingClientRect().left), vis: getComputedStyle(sd).visibility, tabRight: Math.round(innerWidth - tab.right), cols: document.querySelectorAll('.xmc-col').length, w: innerWidth }; });
    const shown = await geo();
    assert.ok(shown.sideLeft < shown.w - 100 && shown.vis === 'visible');
    assert.ok(Math.abs(shown.tabRight - (shown.w - shown.sideLeft - 1)) <= 12, 'the tab is on the panel\'s inner edge: ' + shown.tabRight + ' vs ' + (shown.w - shown.sideLeft));
    await page.locator('#xmc-sidetab').click();
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-sidehide') && !document.documentElement.classList.contains('xmc-panelanim'), null, { timeout: 5000 });
    await page.waitForTimeout(500); await page.waitForFunction(() => !document.querySelector('.xmc-cols.xmc-fade'), null, { timeout: 3000 }); // (the posts are laid out again behind a short fade)
    const away = await geo();
    assert.ok(away.sideLeft >= away.w, 'the panel is off the edge: ' + away.sideLeft);
    assert.equal(away.vis, 'hidden');
    assert.ok(away.right <= 110 && away.right < shown.right - 100, 'the columns reach nearly to the edge: ' + shown.right + ' -> ' + away.right);
    assert.ok(away.tabRight <= 2, 'the tab is on the window\'s edge');
    assert.equal(await page.evaluate(() => document.getElementById('xmc-sidetab').dataset.away), '1');
    assert.ok(away.cols >= shown.cols, 'never fewer columns for more room: ' + shown.cols + ' -> ' + away.cols);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.xmc-cols.xmc-fade').length), 0, 'no fade left on');
    await page.keyboard.press('Alt+BracketRight');
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-sidehide') && !document.documentElement.classList.contains('xmc-panelanim'), null, { timeout: 5000 });
    const again = await geo();
    assert.ok(again.sideLeft < again.w - 100 && again.vis === 'visible', 'the panel is back');
    assert.ok(Math.abs(again.right - shown.right) <= 6, 'and the columns are where they were');
  });
}, 90000);

browserTest('what was chosen is there on arrival, with no slide, and the settings page offers both', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850, settings: { v: 9, leftPanel: 'rail', rightPanel: 'hidden' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail') && document.documentElement.classList.contains('xmc-sidehide'), null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('xmc-panelanim')), false, 'no slide on arrival');
    assert.ok((await page.evaluate(() => parseFloat(document.getElementById('xmc-root').style.left))) < 150, 'the columns start by the rail');
  });
  const o = await e.open('/ext/options.html');
  await checked(o, async () => {
    await o.page.waitForSelector('#opt-leftPanel');
    assert.equal(await o.page.locator('#opt-leftPanel option').count(), 2);
    assert.equal(await o.page.locator('#opt-rightPanel option').count(), 2);
  });
}, 90000);

browserTest('a video: pressing on its preview turns the sound on, and the speaker button over it turns it on and off', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { const v = document.querySelector('.xmc-card video:not([data-gif])'); let paused = true, ct = 7; Object.defineProperty(v, 'paused', { get: () => paused }); Object.defineProperty(v, 'currentTime', { get: () => ct, set: (x) => { ct = x; } }); v.play = () => { paused = false; return Promise.resolve(); }; v.pause = () => { paused = true; v.dispatchEvent(new Event('pause')); }; v.muted = true; });
    const vid = page.locator('.xmc-card .xmc-video:has(> video:not([data-gif]))').first(); // (its box: until it has played, its still picture is what is under the pointer)
    await vid.scrollIntoViewIfNeeded();
    await page.waitForTimeout(700);
    await vid.hover();
    await page.waitForFunction(() => { const v = document.querySelector('.xmc-card video:not([data-gif])'); return !v.paused && v.muted; }, null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-card video:not([data-gif])').controls), true, 'the player\u2019s own controls (mute, volume, the time bar) are there while it previews too (seen on real X: a preview with no way to unmute)');
    await vid.click({ position: { x: 20, y: 60 } });
    await page.waitForFunction(() => document.querySelector('.xmc-card video:not([data-gif])').controls === true, null, { timeout: 3000 }); // and they are back after the press
    // the player's own controls may read that press as "pause": it is undone
    await page.evaluate(() => document.querySelector('.xmc-card video:not([data-gif])').pause());
    assert.deepEqual(await page.evaluate(() => { const v = document.querySelector('.xmc-card video:not([data-gif])'); return { playing: !v.paused, muted: v.muted, from: v.currentTime }; }), { playing: true, muted: false, from: 7 }, 'pressing the preview turns the sound on and carries on from where it was (7 s), and keeps it playing');
    // the speaker button: off, then on
    const snd = () => page.evaluate(() => { const v = document.querySelector('.xmc-card video:not([data-gif])'); const b = v.closest('.xmc-media').querySelector('.xmc-snd'); return { muted: v.muted, on: b.classList.contains('on') }; });
    await page.waitForFunction(() => { const v = document.querySelector('.xmc-card video:not([data-gif])'); return v.closest('.xmc-media').querySelector('.xmc-snd').classList.contains('on'); }, null, { timeout: 3000 }).catch(() => {});
    assert.deepEqual(await snd(), { muted: false, on: true });
    await page.evaluate(() => document.querySelector('.xmc-card video:not([data-gif])').closest('.xmc-media').querySelector('.xmc-snd').click());
    assert.deepEqual(await snd(), { muted: true, on: false });
    await page.evaluate(() => document.querySelector('.xmc-card video:not([data-gif])').closest('.xmc-media').querySelector('.xmc-snd').click());
    assert.deepEqual(await snd(), { muted: false, on: true });
  });
});

browserTest('comments in the panel keep coming as you scroll down, added below without moving what you are reading, until X has no more', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850, settings: { v: 9, fetchContext: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1200);
    await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected); t.counts.reply = 500; t.el.querySelector(':scope > .xmc-text').click(); }); // (a post with far more replies than the first page)
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem', { timeout: 25000 });
    const items = () => page.locator('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem').count();
    const first = await items();
    assert.equal(await page.locator('.xmc-rmore').count(), 1, 'a "more" line at the end while X has more');
    const mark = await page.evaluate(() => { const s = document.querySelector('.xmc-view:not(.xmc-out) .xmc-vside'); const it = s.querySelectorAll('.xmc-ritem')[1]; return { it: it.textContent.slice(0, 40), y: Math.round(it.getBoundingClientRect().top - s.querySelector('.xmc-text').getBoundingClientRect().top) }; }); // (its place relative to the post's words: unaffected by scrolling)
    // scroll to the end of the list: the next pages arrive
    for (let i = 0; i < 12 && (await page.locator('.xmc-rmore').count()); i++) {
      await page.evaluate(() => { const s = document.querySelector('.xmc-view:not(.xmc-out) .xmc-vside'); s.scrollTop = s.scrollHeight; });
      await page.waitForTimeout(1500);
    }
    await page.waitForFunction(() => !document.querySelector('.xmc-rmore'), null, { timeout: 30000 });
    const after = await page.evaluate((m) => { const s = document.querySelector('.xmc-view:not(.xmc-out) .xmc-vside'); const it = [...s.querySelectorAll('.xmc-ritem')].find((x) => x.textContent.slice(0, 40) === m.it); return Math.round(it.getBoundingClientRect().top - s.querySelector('.xmc-text').getBoundingClientRect().top); }, mark);
    assert.equal(after, mark.y, 'a comment already on screen did not move');
    assert.equal(first, 6, 'the first page');
    assert.equal(await items(), first + 8, 'two more pages of four');
    const text = await page.locator('.xmc-view:not(.xmc-out) .xmc-vside').innerText();
    assert.ok(text.includes('Page 2 reply 1') && text.includes('Page 3 reply 4'), 'the later pages are there');
    assert.equal(text.split('Page 2 reply 1').length, 2, 'and not twice');
    await page.waitForFunction(() => !window.__xmc.state.peek && location.pathname === '/home/', null, { timeout: 20000 });
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-onpost'), null, { timeout: 5000 }); // (cleared by the next tick)
  });
}, 120000);

browserTest('on a narrow bar the controls fold into one menu button (Show, Columns, Sensitive media, Settings); on a wide one they stay as they are', async (e) => {
  const narrow = await e.open('/home/', { width: 1000, height: 800 });
  await checked(narrow, async () => {
    const { page } = narrow;
    await e.ready(page);
    const vis = (sel) => page.evaluate((q) => { const el = document.querySelector(q); return !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0; }, sel);
    const width = await page.evaluate(() => Math.round(document.querySelector('.xmc-bar1').getBoundingClientRect().width));
    assert.ok(width <= 560, 'the bar is narrow here: ' + width);
    assert.equal(await vis('.xmc-menubtn'), true, 'the menu button shows');
    for (const sel of ['.xmc-colbtn', '.xmc-nsfw', '.xmc-gear']) assert.equal(await vis(sel), false, sel + ' is folded away');
    assert.equal(await vis('.xmc-refresh'), true, 'refresh (with its "N new") stays');
    await page.locator('.xmc-menubtn').click();
    const items = await page.locator('.xmc-menu button').allInnerTexts();
    assert.ok(items.some((x) => /^Columns:/.test(x)) && items.some((x) => /^Sensitive media:/.test(x)) && items.includes('Settings'), items.join(' | '));
    await page.locator('.xmc-menu button', { hasText: 'Columns:' }).click();
    assert.ok((await page.locator('.xmc-menu button').allInnerTexts()).some((x) => /Auto/.test(x)), 'the columns list opens from the menu');
    await page.keyboard.press('Escape');
    await page.locator('.xmc-menubtn').click();
    await page.locator('.xmc-menu button', { hasText: 'Sensitive media:' }).click();
    assert.equal(await page.evaluate(() => window.__xmc.settings.nsfw), 'show', 'cycled from blurred');
  });
  const wide = await e.open('/home/', { width: 1700, height: 800 });
  await checked(wide, async () => {
    await e.ready(wide.page);
    assert.equal(await wide.page.evaluate(() => getComputedStyle(document.querySelector('.xmc-menubtn')).display), 'none');
    assert.equal(await wide.page.evaluate(() => getComputedStyle(document.querySelector('.xmc-gear')).display !== 'none'), true);
  });
});

browserTest('Translate post on a card opens the panel and translates there (X\'s own button, read off its page); Show original brings the words back', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1000);
    await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    const id = await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.lang === 'ja' && x.el && x.el.isConnected && x.el.querySelector('.xmc-translate')); t.el.querySelector('.xmc-translate').click(); return t.id; });
    const side = '.xmc-view:not(.xmc-out) .xmc-vside';
    await page.waitForSelector(side + ' .xmc-xlate:not([hidden])', { timeout: 30000 });
    assert.match(await page.locator(side + ' .xmc-xlate').innerText(), /Translated from Japanese[\s\S]*Translated: Post /);
    const times = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).translateTimes);
    assert.equal(times.length, 1, 'where the time went is in the diagnostics');
    const z = times[0];
    assert.ok(z.ok && z.control <= z.translated && z.translated <= z.total, 'in order: ' + JSON.stringify(z));
    assert.equal(z.via, 'comments', 'done in the visit that loads the comments, not a second one: ' + JSON.stringify(z));
    assert.equal(await page.locator(side + ' > .xmc-text:not(.xmc-xlate)').first().isHidden(), true, 'the original is out of the way');
    assert.equal((await page.locator(side + ' > .xmc-translate').innerText()).trim(), 'Show original');
    await page.locator(side + ' > .xmc-translate').click();
    assert.equal(await page.locator(side + ' > .xmc-text:not(.xmc-xlate)').first().isVisible(), true, 'the original is back');
    await page.locator(side + ' > .xmc-translate').click();
    assert.equal(await page.locator(side + ' .xmc-xlate').isVisible(), true, 'and the translation again, without asking X again');
    assert.equal(await page.evaluate(() => window.__xl), 1, 'X was asked once');
    assert.deepEqual(await page.evaluate(() => window.__opened), [], 'no tab opened');
    await page.waitForFunction(() => !window.__xmc.state.peek && location.pathname === '/home/', null, { timeout: 20000 });
    assert.ok(id);
  });
}, 120000);

browserTest('translation works when X is in another interface language (its button and its "translated from" line are not in English)', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1000);
    await page.evaluate(() => { window.__xlFrench = true; });
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.lang === 'ja' && x.el && x.el.isConnected && x.el.querySelector('.xmc-translate')).el.querySelector('.xmc-translate').click());
    const side = '.xmc-view:not(.xmc-out) .xmc-vside';
    await page.waitForSelector(side + ' .xmc-xlate:not([hidden])', { timeout: 30000 });
    const text = await page.locator(side + ' .xmc-xlate').innerText();
    assert.match(text, /^Translated\s*\n?Traduit : Post /, text);
    assert.equal((await page.locator(side + ' > .xmc-translate').innerText()).trim(), 'Show original');
  });
}, 120000);

browserTest('Translate waits for X to draw its Translate control (it appears a moment after the post opens)', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1000);
    await page.evaluate(() => { window.__xlLate = 2500; });
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.lang === 'ja' && x.el && x.el.isConnected && x.el.querySelector('.xmc-translate')).el.querySelector('.xmc-translate').click());
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-xlate:not([hidden])', { timeout: 30000 });
  });
}, 120000);

browserTest('the new X: Translate finds the post on X\u2019s page and reads the translated words from the new box X draws (no lang on it)', async (e) => {
  const h = await e.open('/home/?newx=1', { width: 1500, height: 850, settings: { v: 10, hintSeen: true, autoTranslate: false } }); // (nothing translated ahead or from the timeline: the press goes to X's page)
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { window.__noGrokPage = true; }); // (the post's page without Grok's translation in its data: X's box is read)
    await page.waitForTimeout(1000);
    await page.evaluate(() => { window.__xlShow = true; }); // (the new X words it "Show translation")
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.lang === 'ja' && !x.xlate && x.el && x.el.isConnected && x.el.querySelector('.xmc-translate')).el.querySelector('.xmc-translate').click());
    const side = '.xmc-view:not(.xmc-out) .xmc-vside';
    await page.waitForSelector(side + ' .xmc-xlate:not([hidden])', { timeout: 30000 });
    assert.match(await page.locator(side + ' .xmc-xlate').innerText(), /Translated: Post /);
  });
}, 120000);

browserTest('Translate also finds X\'s control when it is worded "Show translation"', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1000);
    await page.evaluate(() => { window.__xlShow = true; window.__xlNoise = true; }); // (with other plain buttons about, so position alone cannot pick it)
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.lang === 'ja' && x.el && x.el.isConnected && x.el.querySelector('.xmc-translate')).el.querySelector('.xmc-translate').click());
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-xlate:not([hidden])', { timeout: 30000 });
  });
}, 120000);

browserTest('the translated post says "Translated from Spanish" once, not the post\'s words again, when X\'s line has no separators', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1000);
    await page.evaluate(() => { window.__xlReal = true; });
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.lang === 'ja' && x.el && x.el.isConnected && x.el.querySelector('.xmc-translate')).el.querySelector('.xmc-translate').click());
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-xlate:not([hidden])', { timeout: 30000 });
    assert.equal((await page.locator('.xmc-view:not(.xmc-out) .xmc-vside .xmc-xlfrom').innerText()).trim(), 'Translated from Spanish');
  });
}, 120000);

browserTest('when X offers no translation, the button says so and then opens the post on X', async (e) => {
  const h = await e.open('/home/', { width: 1500, height: 850 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1000);
    await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; window.__noTranslate = true; });
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.lang === 'ja' && x.el && x.el.isConnected && x.el.querySelector('.xmc-translate')).el.querySelector('.xmc-translate').click());
    const btn = '.xmc-view:not(.xmc-out) .xmc-vside > .xmc-translate';
    await page.waitForFunction((b) => document.querySelector(b) && document.querySelector(b).textContent === 'Try translating again', btn, { timeout: 30000 }); // the first failure offers another go
    await page.locator(btn).click();
    await page.waitForFunction((b) => document.querySelector(b) && document.querySelector(b).textContent === 'Translate on X', btn, { timeout: 30000 });
    assert.deepEqual(await page.evaluate(() => window.__opened), [], 'nothing opened by itself');
    await page.locator(btn).click();
    assert.equal((await page.evaluate(() => window.__opened)).length, 1, 'now it opens the post');
  });
}, 120000);

browserTest('Bookmarks, Likes and Lists can be added to X\'s left menu (under History), each a link that loads that page', async (e) => {
  const none = await e.open('/home/');
  await checked(none, async () => {
    await e.ready(none.page);
    await none.page.waitForTimeout(800);
    assert.equal(await none.page.locator('[data-xmc-nav]:not([data-xmc-nav=folderButton])').count(), 0, 'nothing added by default');
    assert.deepEqual(await none.page.evaluate(() => [...document.querySelectorAll('[data-xmc-nav]')].map((a) => a.dataset.xmcNav)), [], 'not even the Library (shelved)');
  });
  const h = await e.open('/home/', { settings: { v: 9, navBookmarks: true, navLikes: true, navLists: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.querySelectorAll('[data-xmc-nav]:not([data-xmc-nav=folderButton])').length === 3, null, { timeout: 8000 });
    const got = await page.evaluate(() => [...document.querySelectorAll('[data-xmc-nav]:not([data-xmc-nav=folderButton])')].map((a) => [a.getAttribute('href'), a.textContent.trim()]));
    assert.deepEqual(got, [['/i/bookmarks', 'Bookmarks'], ['/user1/likes', 'Likes'], ['/user1/lists', 'Lists']]);
    // pointing at one of them draws the same pill as X's own entries (X draws that from script, which a copy does not get)
    await page.locator('[data-xmc-nav="navLikes"]').hover();
    await page.waitForFunction(() => { const d = document.querySelector('[data-xmc-nav="navLikes"] > div') || document.querySelector('[data-xmc-nav="navLikes"]'); return d && getComputedStyle(d).backgroundColor !== 'rgba(0, 0, 0, 0)' && getComputedStyle(d).backgroundColor !== 'transparent'; }, null, { timeout: 3000 });
    const order = await page.evaluate(() => [...document.querySelectorAll('header nav a')].filter((a) => getComputedStyle(a).display !== 'none').map((a) => a.getAttribute('href')));
    assert.ok(order.indexOf('/i/bookmarks') < order.indexOf('/user1/likes') && order.indexOf('/user1/likes') < order.indexOf('/user1/lists'), order.join(' '));
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('header nav a')].filter((a) => !a.dataset.xmcNav && /History/.test(a.textContent) && getComputedStyle(a).display !== 'none').length), 0, 'X\'s History is hidden: Bookmarks and Likes are in its place');
    assert.equal(await page.evaluate(() => { const v = [...document.querySelectorAll('header nav a')].filter((a) => getComputedStyle(a).display !== 'none').map((a) => a.textContent.trim()); const b = v.indexOf('Bookmarks') - (v[v.indexOf('Bookmarks') - 1] === 'Library' ? 1 : 0); return v.indexOf('Explore') + 1 === b || v.indexOf('Grok') + 1 === b; }), true, 'in History\'s old place (after the Library)');
    assert.equal(await page.locator('[data-xmc-nav]:not([data-xmc-nav=folderButton])').count(), 3, 'no duplicates after a few passes');
    await page.evaluate(() => { window.__xmc.settings.navLikes = false; });
    await page.waitForFunction(() => [...document.querySelectorAll('header nav a')].some((a) => !a.dataset.xmcNav && /History/.test(a.textContent) && getComputedStyle(a).display !== 'none'), null, { timeout: 8000 }); // Likes off: History is back
    await page.evaluate(() => { window.__xmc.settings.navLikes = true; });
    await page.waitForFunction(() => document.querySelectorAll('[data-xmc-nav]:not([data-xmc-nav=folderButton])').length === 3 && ![...document.querySelectorAll('header nav a')].some((a) => !a.dataset.xmcNav && /History/.test(a.textContent) && getComputedStyle(a).display !== 'none'), null, { timeout: 8000 });
    const req = page.waitForRequest((r) => /\/user1\/likes$/.test(r.url()), { timeout: 8000 });
    await page.locator('[data-xmc-nav="navLikes"]').click();
    await req;
  });
});

browserTest('with only Bookmarks added (not Likes), X\'s History stays', async (e) => {
  const h = await e.open('/home/', { settings: { v: 9, navBookmarks: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.querySelectorAll('[data-xmc-nav]:not([data-xmc-nav=folderButton])').length === 1, null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('header nav a')].filter((a) => !a.dataset.xmcNav && /History/.test(a.textContent) && getComputedStyle(a).display !== 'none').length), 1);
  });
});

browserTest('over a see-through page (a wallpaper or theme) the cards get a stronger tint so they can still be seen', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const alpha = () => page.evaluate(() => { const c = getComputedStyle(document.querySelector('.xmc-card')).backgroundColor; const m = /\/\s*([\d.]+)\s*\)/.exec(c) || /rgba\([^)]*,\s*([\d.]+)\s*\)/.exec(c); return m ? Number(m[1]) : 1; });
    const solid = await alpha();
    await page.evaluate(() => { document.body.style.background = 'transparent'; document.documentElement.style.background = 'transparent'; });
    await page.waitForFunction(() => document.getElementById('xmc-root').classList.contains('xmc-seethru'), null, { timeout: 5000 });
    await page.waitForTimeout(400); // (the tint fades in over 0.12s)
    assert.ok((await alpha()) > solid + 0.03, 'stronger than on a plain page');
    const info = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).theme);
    assert.equal(info.seeThrough, true);
    assert.ok(info.cardBg && info.fg, 'the diagnostics say what the theme is');
  });
});

browserTest('when X refuses the comments (rate limit), the panel says so, offers Try again, and the post still opens', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    let refuse = true;
    await page.route(/TweetDetail/, (r) => (refuse ? r.fulfill({ status: 429, contentType: 'application/json', body: '{}' }) : r.continue()));
    const id = await page.evaluate(() => window.__xmc.view.cards.find((x) => x.counts.reply > 0 && x.el && x.el.isConnected).id);
    await page.evaluate((i) => window.__xmc.view.cards.find((x) => x.id === i).el.querySelector(':scope > .xmc-text').click(), id);
    await page.waitForSelector('.xmc-view .xmc-vpanel');
    await page.waitForFunction(() => /limiting how fast/.test((document.querySelector('.xmc-vside') || {}).textContent || ''), null, { timeout: 30000 });
    assert.equal(await page.locator('.xmc-vside .xmc-rbtn', { hasText: 'Try again' }).count(), 1);
    assert.equal(await page.evaluate(() => location.pathname), '/home/', 'X\'s own page left behind');
    refuse = false;
    await page.evaluate(() => { window.__xmc.state.detailFail = null; });
    await page.locator('.xmc-vside .xmc-rbtn', { hasText: 'Try again' }).click();
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 25000 });
  });
}, 90000);

browserTest('"Age-restricted adult content" on X\'s own post page: Show leaves it alone, Don\'t show leaves the box out, and the post stays', async (e) => {
  const gate2 = (h) => h.page.evaluate(() => window.__gate2 || 0);
  const normal = await e.open('/user/status/90001/');
  await checked(normal, async () => {
    await normal.page.waitForFunction(() => document.querySelectorAll('.xmc-nat').length === 7, null, { timeout: 15000 });
    await normal.page.waitForTimeout(2000);
    assert.equal(await gate2(normal), 0, 'left alone by default');
  });
  const show = await e.open('/user/status/90001/', { settings: { v: 9, nsfw: 'show' } });
  await checked(show, async () => {
    await show.page.waitForFunction(() => window.__gate === 1, null, { timeout: 8000 }); // the ordinary sensitive notice is pressed
    await show.page.waitForTimeout(2500);
    assert.equal(await gate2(show), 0, 'the age gate is not pressed (it only opens X\'s "confirm your age" dialog)');
  });
  const hide = await e.open('/user/status/90001/', { settings: { v: 9, nsfw: 'hide' } });
  await checked(hide, async () => {
    await hide.page.waitForFunction(() => getComputedStyle(document.getElementById('agebox')).display === 'none', null, { timeout: 8000 });
    assert.equal(await gate2(hide), 0, 'not pressed');
    assert.equal(await hide.page.evaluate(() => !!document.querySelector('[data-testid="tweetText"]') && getComputedStyle(document.querySelector('[data-testid="tweetText"]')).display !== 'none'), true, 'the words are still there');
  });
});

browserTest('one button sets the number of columns: it shows the number, and a short list (Auto first) changes it', async (e) => {
  const h = await e.open('/home/', { width: 2400, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const auto = Number((await page.locator('.xmc-colbtn').innerText()).trim());
    assert.ok(auto >= 2, 'it shows how many there are');
    await page.locator('.xmc-colbtn').click();
    assert.match(await page.locator('.xmc-menu button').first().innerText(), /\u2713\s+Auto \(\d+ columns?\)/, 'Auto first, and ticked');
    await page.locator('.xmc-menu button', { hasText: /^[\s\u2713\u2002\u2003]*3 columns$/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('.xmc-col').length === 3);
    assert.equal((await page.locator('.xmc-colbtn').innerText()).trim(), '3');
    await page.locator('.xmc-colbtn').click();
    assert.match(await page.locator('.xmc-menu button', { hasText: /^[\s\u2713\u2002\u2003]*3 columns$/ }).innerText(), /\u2713/, 'the current one is ticked');
    await page.locator('.xmc-menu button').first().click();
    await page.waitForFunction((n) => document.querySelectorAll('.xmc-col').length === n, auto);
  });
});

browserTest('while posts are on their way and there is blank space, grey placeholder cards show at the foot of each column', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { window.__delay = 4000; });
    await page.evaluate(async () => { const sc = document.querySelector('.xmc-scroller'); for (let i = 0; i < 60; i++) { sc.scrollTop += 2500; await new Promise((x) => setTimeout(x, 40)); } });
    await page.waitForSelector('.xmc-col > .xmc-ghost', { timeout: 15000 });
    assert.equal(await page.locator('.xmc-col > .xmc-ghost').count(), await page.locator('.xmc-col').count(), 'one per column');
    await page.waitForFunction(() => !document.querySelector('.xmc-ghost'), null, { timeout: 30000 });
  });
}, 90000);

browserTest('narrow window: the top bar stays on one row with icons only, and the view count goes', async (e) => {
  const h = await e.open('/home/', { width: 900, height: 800 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const r = await page.evaluate(() => {
      const bar = document.querySelector('.xmc-bar1'), btns = [...bar.children].filter((c) => !c.hidden && c.getBoundingClientRect().width);
      const mids = btns.map((c) => { const b = c.getBoundingClientRect(); return b.top + b.height / 2; });
      return { rows: Math.max(...mids) - Math.min(...mids) < 14 ? 1 : 2, showLabel: getComputedStyle(document.querySelector('.xmc-showlabel')).display, views: getComputedStyle(document.querySelector('.xmc-views')).display };
    });
    assert.deepEqual(r, { rows: 1, showLabel: 'none', views: 'none' });
  });
});

browserTest('short posts that are only words are set larger; posts with a picture are not', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const r = await page.evaluate(() => { const size = (c) => getComputedStyle(c.querySelector(':scope > .xmc-text')).fontSize; const words = [...document.querySelectorAll('.xmc-card')].find((c) => !c.querySelector('.xmc-media') && !c.querySelector('.xmc-quote')); const pic = [...document.querySelectorAll('.xmc-card')].find((c) => c.querySelector('.xmc-media')); return { words: size(words), pic: size(pic) }; });
    assert.equal(r.words, '20px'); assert.equal(r.pic, '15px');
  });
  const off = await e.open('/home/', { settings: { v: 9, bigText: false } });
  await checked(off, async () => {
    await e.ready(off.page);
    assert.equal(await off.page.locator('.xmc-text.big').count(), 0);
  });
});

browserTest('saving a post gives a toast with Undo, and Undo puts it back', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const id = await page.evaluate(() => { const t = window.__xmc.view.cards[0]; t.el.querySelector('[data-act="bookmark"]').click(); return t.id; });
    await page.waitForFunction((i) => (window.__actions || []).includes('bm:' + i), id, { timeout: 15000 });
    await page.waitForSelector('#xmc-toast:not([hidden]) .xmc-undo');
    assert.match(await page.locator('#xmc-toast').innerText(), /Saved to bookmarks/);
    await page.locator('#xmc-toast .xmc-undo').click();
    await page.waitForFunction((i) => (window.__actions || []).filter((a) => a === 'bm:' + i).length === 2, id, { timeout: 15000 });
    assert.equal(await page.evaluate((i) => window.__xmc.view.cards.find((t) => t.id === i).state.bookmarked, id), false);
    await page.waitForTimeout(600);
    assert.equal(await page.locator('#xmc-toast:not([hidden]) .xmc-undo').count(), 0, 'undoing does not offer another undo');
  });
});

browserTest('the post panel shows the rest of each folder the post is in, from the kept copies, and a tile opens that post', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 900, settings: { v: 13, hintSeen: true, folderButton: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const id = await page.evaluate(() => {
      const t = window.__xmc.view.cards.find((x) => !x.repostedBy && !x.person);
      const s = { v: 1, folders: [{ id: 'fa', name: 'Moon', at: 1 }], posts: {} };
      s.posts[t.id] = { f: ['fa'], at: 9, t: { id: t.id, key: t.id, author: t.author, segs: [], media: [], counts: {}, state: {}, url: t.url } };
      for (const k of ['111', '222']) s.posts[k] = { f: ['fa'], at: Number(k), t: { id: k, key: k, author: { handle: 'keeper', name: 'Keeper', avatar: '' }, segs: [{ t: 'text', v: 'kept copy ' + k }], media: [], counts: {}, state: {}, url: '/keeper/status/' + k } };
      localStorage.setItem('xmc.folders', JSON.stringify(s));
      window.dispatchEvent(new StorageEvent('storage', { key: 'xmc.folders', newValue: JSON.stringify(s) }));
      t.el.id = 'in-folder';
      return t.id;
    });
    await page.waitForFunction(() => document.querySelector('#in-folder [data-act="folder"]').classList.contains('on'), null, { timeout: 5000 });
    await page.click('#in-folder .xmc-text');
    await page.waitForFunction(() => [...document.querySelectorAll('.xmc-view .xmc-more-head')].some((x) => x.textContent === 'Also in Moon'), null, { timeout: 8000 });
    const strip = page.locator('.xmc-morefrom', { hasText: 'Also in Moon' });
    assert.deepEqual(await strip.locator('.xmc-more-tile').allInnerTexts(), ['kept copy 222', 'kept copy 111']);
    await strip.locator('.xmc-more-tile').first().click();
    await page.waitForFunction(() => /kept copy 222/.test((document.querySelector('.xmc-vside .xmc-text') || {}).textContent || ''), null, { timeout: 5000 });
    assert.ok(id);
  });
}, 90000);

browserTest('with More to explore off, the post panel offers more from the same account, and a tile opens that post (with it on, the grid has them instead)', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 900, settings: { v: 13, hintSeen: true, exploreMore: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const id = await page.evaluate(() => { const count = {}; for (const x of window.__xmc.state.byId.values()) if (!x.repostedBy && !x.replyToId) count[x.author.handle] = (count[x.author.handle] || 0) + 1; const t = window.__xmc.view.cards.find((c) => count[c.author.handle] >= 3 && c.el); (t.el.querySelector(':scope > .xmc-text') || t.el.querySelector('.xmc-head')).click(); return t.id; });
    await page.waitForSelector('.xmc-view .xmc-morefrom .xmc-more-tile');
    assert.match(await page.locator('.xmc-more-head').innerText(), /More from @user/);
    assert.ok((await page.locator('.xmc-more-tile').count()) >= 2);
    await page.locator('.xmc-more-tile').first().click();
    await page.waitForFunction((i) => !document.querySelector('.xmc-vside .xmc-text') || !document.querySelector('.xmc-vside .xmc-text').innerText.includes('tweet ' + i + ' '), id);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => location.pathname === '/home/', null, { timeout: 15000 });
  });
}, 90000);

browserTest('a card’s video that has not played is not drawn (its still picture stands in, so scrolling past it is cheap); a press or Enter on the still plays it as a press on the player did; a card’s lone picture is X’s medium size in an ordinary column', async (e) => {
  const h = await e.open('/home/', { width: 1600, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, hoverVideo: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { for (const v of document.querySelectorAll('.xmc-card video:not([data-gif])')) { let paused = true; Object.defineProperty(v, 'paused', { get: () => paused, configurable: true }); v.play = () => { paused = false; return Promise.resolve(); }; v.pause = () => { paused = true; }; } });
    const look = (k) => page.evaluate((i) => { const b = document.querySelectorAll('.xmc-card .xmc-video:has(> video:not([data-gif]))')[i]; const v = b.querySelector('video'), st = b.querySelector('.xmc-vstill'); return { idle: b.classList.contains('xmc-idle'), vis: getComputedStyle(v).visibility, still: st ? getComputedStyle(st).display : 'none', mark: getComputedStyle(b, '::after').content !== 'none', playing: !v.paused, controls: v.controls, muted: v.muted }; }, k);
    const a = await look(0);
    assert.deepEqual([a.idle, a.vis, a.still, a.mark, a.playing], [true, 'hidden', 'block', true, false], 'not played yet: the still with a play mark, the player not drawn');
    const box = page.locator('.xmc-card .xmc-video:has(> video:not([data-gif]))').first();
    await box.scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    await box.click();
    const b = await look(0);
    assert.deepEqual([b.idle, b.vis, b.still, b.playing, b.controls, b.muted], [false, 'visible', 'none', true, true, await page.evaluate(() => window.__xmc.settings.videoMuted)], 'a press: the player shows and plays, with its controls and the sound as last set');
    const n = await page.locator('.xmc-card .xmc-video:has(> video:not([data-gif]))').count();
    if (n > 1) {
      await page.locator('.xmc-card .xmc-video:has(> video:not([data-gif]))').nth(1).locator('.xmc-vstill').focus();
      await page.keyboard.press('Enter');
      const c = await look(1);
      assert.deepEqual([c.idle, c.playing], [false, true], 'Enter on the still plays it too');
    }
    const sizes = await page.evaluate(() => [...document.querySelectorAll('.xmc-card .xmc-media.single > img')].map((i) => (/name=(\w+)/.exec(i.getAttribute('src')) || [])[1]));
    assert.ok(sizes.length && sizes.every((x) => x === 'medium'), 'lone pictures in a ' + Math.round(1600 / 3) + '-px column: medium (' + sizes.join(' ') + ')');
  });
}, 60000);

browserTest('pointing at a video plays a muted preview, moving away stops it, pressing on it takes over', async (e) => {
  const h = await e.open('/home/');
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // this test browser can't decode H.264, so the player is stood in for: what matters is when play and pause are asked for
    await page.evaluate(() => { const v = document.querySelector('.xmc-card video:not([data-gif])'); let paused = true; Object.defineProperty(v, 'paused', { get: () => paused }); v.play = () => { paused = false; return Promise.resolve(); }; v.pause = () => { paused = true; }; });
    const vid = page.locator('.xmc-card .xmc-video:has(> video:not([data-gif]))').first(); // (its box: until it has played, its still picture is what is under the pointer)
    await vid.scrollIntoViewIfNeeded();
    await page.waitForTimeout(700);
    await vid.hover();
    await page.waitForFunction(() => { const v = document.querySelector('.xmc-card video:not([data-gif])'); return !v.paused && v.muted; }, null, { timeout: 8000 });
    await page.mouse.move(5, 300);
    await page.waitForFunction(() => document.querySelector('.xmc-card video:not([data-gif])').paused, null, { timeout: 3000 });
    // pressing on a previewing video keeps it playing and gives it the sound you last chose
    await vid.hover();
    await page.waitForFunction(() => !document.querySelector('.xmc-card video:not([data-gif])').paused, null, { timeout: 8000 });
    await vid.click({ position: { x: 20, y: 60 } });
    assert.equal(await page.evaluate(() => { const v = document.querySelector('.xmc-card video:not([data-gif])'); return { playing: !v.paused, preview: v.dataset.preview || '' }; }).then((x) => JSON.stringify(x)), JSON.stringify({ playing: true, preview: '' }));
  });
});

// ---- Reels: For you and Following over the post (0.40.0) ----
browserTest('Reels: For you and Following sit over the post; pressing the other brings that feed\u2019s first post, and the keep-on-Following rule leaves the pick alone', async (e) => {
  const h = await e.open('/home/', { settings: { reels: true, filter: 'media', hideForYou: false, homeDefault: 'following', keepFollowing: true }, width: 1900, height: 1000 });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view .xmc-vfeed', { timeout: 20000 });
    const tabs = () => page.evaluate(() => [...document.querySelectorAll('.xmc-vfeedtab')].map((b) => b.textContent + (b.classList.contains('on') && b.getAttribute('aria-pressed') === 'true' ? '*' : '')));
    assert.deepEqual(await tabs(), ['For you', 'Following*'], 'X\u2019s two tabs, the one on marked');
    const box = await page.evaluate(() => { const f = document.querySelector('.xmc-vfeed').getBoundingClientRect(), m = document.querySelector('.xmc-vmwrap').getBoundingClientRect(); return { inside: f.left >= m.left && f.right <= m.right && f.top >= m.top, mid: Math.abs((f.left + f.right) / 2 - (m.left + m.right) / 2) }; });
    assert.equal(box.inside, true, 'over the post'); assert.ok(box.mid < 2, 'in the middle of it: ' + box.mid);
    const before = await openPostId(page);
    await page.locator('.xmc-vfeedtab', { hasText: 'For you' }).click();
    await page.waitForFunction(() => document.querySelector('.xmc-vfeedtab.on') && /For you/.test(document.querySelector('.xmc-vfeedtab.on').textContent) && !document.querySelector('.xmc-reelswait'), null, { timeout: 25000 });
    assert.equal(await page.evaluate(() => window.__xmc.state.sel), 0, 'X is on For you');
    assert.equal(await page.evaluate(() => document.querySelector('#xmc-root').className.includes('xmc-reels')), true, 'still Reels');
    await page.waitForTimeout(4500); // the keep-on-Following rule looks every three seconds: a pick of the person\u2019s is not undone
    assert.deepEqual(await tabs(), ['For you*', 'Following'], 'it stays on For you');
    const other = await openPostId(page);
    assert.ok(other, 'a post is open');
    await page.locator('.xmc-vfeedtab', { hasText: 'Following' }).click();
    await page.waitForFunction(() => document.querySelector('.xmc-vfeedtab.on') && /Following/.test(document.querySelector('.xmc-vfeedtab.on').textContent) && !document.querySelector('.xmc-reelswait'), null, { timeout: 25000 });
    assert.equal(await page.evaluate(() => window.__xmc.state.sel), 1);
    assert.equal(await openPostId(page), before, 'Following\u2019s first post again');
  });
});

browserTest('Reels: no For you / Following switch when the For you tab is hidden', async (e) => {
  const h = await e.open('/home/', { settings: { reels: true, filter: 'media', hideForYou: true }, width: 1900, height: 1000 });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view .xmc-vmediapane', { timeout: 20000 });
    await page.waitForTimeout(800);
    assert.equal(await page.locator('.xmc-vfeed').count(), 0);
  });
});

// ---- colour themes (0.40.0): Catppuccin and Gruvbox ----
browserTest('a colour theme: the columns, the page behind them and the left menu take its colours, and X’s own come back when it is switched off', async (e) => {
  const mocha = await e.open('/home/', { settings: { theme: 'catppuccin-mocha', cols: 3 } });
  await checked(mocha, async () => {
    const { page } = mocha;
    await e.ready(page);
    const get = () => page.evaluate(() => {
      const root = document.getElementById('xmc-root'), cs = (el) => getComputedStyle(el);
      const link = document.querySelector('header[role="banner"] nav a[href="/explore"]');
      return {
        cls: [...document.documentElement.classList].filter((c) => /^xmc-theme/.test(c)).sort(),
        scheme: cs(document.documentElement).colorScheme,
        rootBg: cs(root).backgroundColor, rootFg: cs(root).color, bodyBg: cs(document.body).backgroundColor,
        accent: root.style.getPropertyValue('--xmc-accent'), like: root.style.getPropertyValue('--xmc-like'),
        card: cs(root.querySelector('.xmc-card')).color, navFg: link && cs(link).color,
      };
    });
    let x = await get();
    assert.deepEqual(x.cls, ['xmc-theme-dark', 'xmc-themed']);
    assert.equal(x.scheme, 'dark');
    assert.equal(x.rootBg, 'rgb(30, 30, 46)', 'Mocha’s base'); assert.equal(x.rootFg, 'rgb(205, 214, 244)', 'its text');
    assert.equal(x.bodyBg, 'rgb(30, 30, 46)', 'the page behind the columns');
    assert.equal(x.card, 'rgb(205, 214, 244)', 'the posts');
    assert.equal(x.accent, '#89b4fa'); assert.equal(x.like, '#f38ba8');
    assert.equal(x.navFg, 'rgb(205, 214, 244)', 'the left menu');
    // and back to X's own: nothing of the theme is left on the page
    await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'xmc.settings', newValue: JSON.stringify({ theme: 'x', cols: 3 }) }))); // (the settings page changing it)
    await page.waitForFunction(() => !document.getElementById('xmc-root').style.getPropertyValue('--xmc-accent') && !document.documentElement.classList.contains('xmc-themed'), null, { timeout: 5000 });
    x = await get();
    assert.notEqual(x.rootBg, 'rgb(30, 30, 46)', 'X’s page colour again'); assert.equal(x.like, '');
  });
  const latte = await e.open('/home/', { settings: { theme: 'catppuccin-latte', cols: 3 } });
  await checked(latte, async () => {
    const { page } = latte;
    await e.ready(page);
    const x = await page.evaluate(() => { const root = document.getElementById('xmc-root'), cs = (el) => getComputedStyle(el); const link = document.querySelector('header[role="banner"] nav a[href="/explore"]'); return { cls: [...document.documentElement.classList].filter((c) => /^xmc-theme/.test(c)).sort(), scheme: cs(document.documentElement).colorScheme, bg: cs(root).backgroundColor, fg: cs(root).color, navFg: cs(link).color, side: root.style.getPropertyValue('--xmc-on-accent') }; });
    assert.deepEqual(x.cls, ['xmc-theme-light', 'xmc-themed']); assert.equal(x.scheme, 'light');
    assert.equal(x.bg, 'rgb(239, 241, 245)', 'Latte’s base'); assert.equal(x.fg, 'rgb(76, 79, 105)');
    assert.equal(x.navFg, 'rgb(76, 79, 105)', 'dark menu text on the light page, not X’s pale text');
    assert.equal(x.side, '#ffffff');
  });
});

browserTest('a colour theme in the settings page: a card for each theme, picking one recolours the page at once, and X\u2019s own colours come back', async (e) => {
  const h = await e.open('/ext/options.html', { settings: { theme: 'gruvbox-dark' } });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#opt-theme .theme', { timeout: 8000 });
    const v = () => page.evaluate(() => ({ bg: document.documentElement.style.getPropertyValue('--bg'), accent: document.documentElement.style.getPropertyValue('--accent'), body: getComputedStyle(document.body).backgroundColor, scheme: document.documentElement.style.colorScheme }));
    assert.deepEqual(await page.locator('#opt-theme .theme .tn').allInnerTexts(), ['X (as it is)', 'Catppuccin Mocha', 'Catppuccin Macchiato', 'Catppuccin Frapp\u00e9', 'Catppuccin Latte', 'Gruvbox Dark', 'Gruvbox Light', 'Ros\u00e9 Pine', 'Ros\u00e9 Pine Dawn', 'Dracula', 'Tokyo Night', 'Nord', 'Everforest', 'Kanagawa Wave', 'Dark Academia']);
    const checked_ = () => page.evaluate(() => [...document.querySelectorAll('#opt-theme .theme[aria-checked="true"]')].map((b) => b.dataset.themeId));
    assert.deepEqual(await checked_(), ['gruvbox-dark'], 'the one in use is ticked');
    assert.deepEqual(await v(), { bg: '#282828', accent: '#83a598', body: 'rgb(40, 40, 40)', scheme: 'dark' });
    const sw = await page.evaluate(() => { const c = document.querySelector('#opt-theme .theme[data-theme-id="catppuccin-mocha"] .sw'); return { bg: getComputedStyle(c).backgroundColor, card: getComputedStyle(c.querySelector('.swcard')).backgroundColor }; });
    assert.deepEqual(sw, { bg: 'rgb(30, 30, 46)', card: 'rgb(49, 50, 68)' }, 'each card is drawn in its own colours');
    await page.locator('#opt-theme .theme', { hasText: 'Catppuccin Latte' }).click();
    assert.deepEqual(await v(), { bg: '#eff1f5', accent: '#1e66f5', body: 'rgb(239, 241, 245)', scheme: 'light' });
    assert.deepEqual(await checked_(), ['catppuccin-latte']);
    await page.locator('#opt-theme .theme[aria-checked="true"]').focus();
    await page.keyboard.press('ArrowRight'); // the arrow keys move the choice
    assert.deepEqual(await checked_(), ['gruvbox-dark']);
    await page.locator('#opt-theme .theme', { hasText: 'X (as it is)' }).click();
    assert.deepEqual(await v(), { bg: '', accent: '', body: (await v()).body, scheme: '' });
    assert.deepEqual(await checked_(), ['x']);
  });
});

// ---- Reels: the wheel goes through a post's pictures before the next post (0.40.1) ----
browserTest('Reels: the wheel over a post goes through its pictures first, then on to the next post; Shift and the wheel skip the pictures', async (e) => {
  const h = await e.open('/home/', { settings: { reels: true, filter: 'media' }, width: 1900, height: 1000 });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view .xmc-vmediapane', { timeout: 20000 });
    for (let k = 0; k < 14 && !(await page.locator('.xmc-vmwrap .xmc-car').count()); k++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(700); }
    assert.equal(await page.locator('.xmc-vmwrap .xmc-car').count(), 1, 'a post with several pictures');
    await page.waitForTimeout(600);
    const pos = () => page.evaluate(() => document.querySelector('.xmc-vmwrap .xmc-car')._pos());
    const [at0, total] = await pos();
    assert.equal(at0, 0); assert.ok(total >= 2);
    const id = await openPostId(page);
    const box = await page.locator('.xmc-vmwrap').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 1; i < total; i++) { // down: each picture in turn, still the same post
      await page.mouse.wheel(0, 240);
      await page.waitForFunction((n) => document.querySelector('.xmc-vmwrap .xmc-car')._pos()[0] === n, i, { timeout: 3000 });
      assert.equal(await openPostId(page), id, 'still the same post at picture ' + (i + 1));
      await page.waitForTimeout(600);
    }
    await page.mouse.wheel(0, 240); // past the last picture: the next post
    await page.waitForFunction((was) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] !== was; }, id, { timeout: 4000 });
    await page.waitForTimeout(900);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -240); // and up from the next post: back to this one (as the ← key does)
    await page.waitForFunction((was) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] === was; }, id, { timeout: 4000 });
    await page.waitForFunction(() => document.querySelector('.xmc-vmwrap .xmc-car'), null, { timeout: 3000 });
    await page.waitForTimeout(900);
    // Shift and the wheel: the pictures are skipped, the next post comes up at once
    assert.equal((await pos())[0], 0);
    await page.evaluate(() => document.querySelector('.xmc-vmediapane').dispatchEvent(new WheelEvent('wheel', { deltaY: 240, shiftKey: true, bubbles: true, cancelable: true })));
    await page.waitForFunction((was) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] !== was; }, id, { timeout: 4000 });
  });
});

// ---- the panel's own close cross and scrollbar (0.40.2) ----
browserTest('a panel has its close cross in its top right corner, in Reels too, and it closes the panel', async (e) => {
  for (const [name, settings] of [['panel', { cols: 3 }], ['reels', { reels: true, filter: 'media' }]]) {
    const h = await e.open('/home/', { settings, width: 1700, height: 900 });
    await checked(h, async () => {
      const { page } = h;
      await e.ready(page);
      if (name === 'panel') await openCard(page, 90000);
      await page.waitForSelector('.xmc-view .xmc-vpanel > .xmc-vclose', { timeout: 20000 });
      await page.waitForTimeout(500);
      const g = await page.evaluate(() => { const p = document.querySelector('.xmc-vpanel').getBoundingClientRect(), c = document.querySelector('.xmc-vclose').getBoundingClientRect(), side = document.querySelector('.xmc-vside').getBoundingClientRect(); return { top: c.top - p.top, right: p.right - c.right, w: c.width, inSide: c.left >= side.left && c.right <= side.right + 1 }; });
      assert.ok(g.top >= 0 && g.top <= 20, name + ': at the top ' + JSON.stringify(g)); assert.ok(g.right >= 0 && g.right <= 20, name + ': at the right ' + JSON.stringify(g));
      assert.ok(g.w >= 24, 'a target you can hit'); assert.equal(g.inSide, true, name + ': over the words, not the picture');
      const head = await page.evaluate(() => { const c = document.querySelector('.xmc-vclose').getBoundingClientRect(), hd = document.querySelector('.xmc-vside .xmc-head'); if (!hd) return null; const w = hd.querySelector('.xmc-who'); const r = (w || hd).getBoundingClientRect(); return { clear: r.right <= c.left + 1 || r.bottom <= c.top || r.top >= c.bottom }; });
      if (head) assert.equal(head.clear, true, name + ': the author’s name is not under it');
      await page.locator('.xmc-vclose').click();
      await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'), null, { timeout: 4000 });
    });
  }
});

browserTest('the panel\u2019s scrollbar is drawn by the extension: it shows while the words scroll and when the mouse is on it, fades after, and can be dragged and pressed on', async (e) => {
  const h = await e.open('/home/', { settings: { cols: 3 }, width: 1700, height: 600 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await openCard(page, 90000);
    await page.waitForSelector('.xmc-vscroll:not([hidden])', { timeout: 15000 });
    await page.waitForTimeout(1500);
    const m = () => page.evaluate(() => { const s = document.querySelector('.xmc-vside'), b = document.querySelector('.xmc-vscroll'), br = b.getBoundingClientRect(), t = document.querySelector('.xmc-vsthumb').getBoundingClientRect(), p = document.querySelector('.xmc-vpanel').getBoundingClientRect(); return { top: s.scrollTop, native: getComputedStyle(s).scrollbarWidth, op: getComputedStyle(b).opacity, thumbTop: t.top - br.top, thumbH: t.height, trackH: br.height, inPanel: br.right <= p.right && br.left >= p.left && br.top >= p.top && br.bottom <= p.bottom, w: br.width }; });
    let x = await m();
    assert.equal(x.op, '0', 'not while nothing scrolls'); assert.equal(x.native, 'none', 'the system\u2019s own bar is not drawn as well'); assert.equal(x.inPanel, true); assert.ok(x.w >= 6, 'wide enough to see when it shows');
    assert.ok(x.thumbH < x.trackH, 'the thumb is a part of the track'); assert.ok(x.thumbTop < 2, 'at the top');
    await page.locator('.xmc-vside').hover();
    await page.mouse.wheel(0, 300);
    await page.waitForFunction(() => document.querySelector('.xmc-vside').scrollTop > 100, null, { timeout: 3000 });
    await page.waitForTimeout(250);
    const y = await m();
    assert.equal(y.op, '1', 'seen while it scrolls'); assert.ok(y.thumbTop > x.thumbTop + 5, 'the thumb moved with it: ' + JSON.stringify([x.thumbTop, y.thumbTop]));
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.xmc-vscroll')).opacity === '0', null, { timeout: 3000 }); // and gone a moment after
    const tr = await page.locator('.xmc-vscroll').boundingBox();
    await page.mouse.move(tr.x + tr.width / 2, tr.y + tr.height / 2);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.xmc-vscroll')).opacity === '1', null, { timeout: 2000 }); // the mouse on it shows it
    const t = await page.locator('.xmc-vsthumb').boundingBox();
    await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2); await page.mouse.down(); await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2 + 60, { steps: 4 }); await page.mouse.up();
    await page.waitForTimeout(150);
    const z = await m();
    assert.ok(z.top > y.top, 'dragging the thumb scrolls the words: ' + JSON.stringify([y.top, z.top]));
    await page.mouse.click(tr.x + tr.width / 2, tr.y + 3); // a press on the track above the thumb: a page back
    await page.waitForTimeout(400);
    assert.ok((await m()).top < z.top, 'a press on the track above the thumb goes back a page');
  });
});

// ---- 0.41.0: Reels focus, fit to screen, double-click to like, quiet controls, actions that stay in view ----
browserTest('Reels focus: the menu folds to icons and the right panel slides away while Reels is up, nothing saved, and both come back when it is left', async (e) => {
  const h = await e.open('/home/', { settings: { reels: true, filter: 'media', leftPanel: 'full', rightPanel: 'shown' }, width: 1700, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view', { timeout: 20000 });
    const cls = () => page.evaluate(() => ({ rail: document.documentElement.classList.contains('xmc-rail'), away: document.documentElement.classList.contains('xmc-sidehide'), left: window.__xmc.settings.leftPanel, right: window.__xmc.settings.rightPanel }));
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail') && document.documentElement.classList.contains('xmc-sidehide'), null, { timeout: 5000 });
    assert.deepEqual(await cls(), { rail: true, away: true, left: 'full', right: 'shown' }, 'folded and away, and the choice kept is as it was');
    await page.locator('#xmc-sidetab').click(); // the tab brings the right panel back for as long as Reels is up
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-sidehide'), null, { timeout: 3000 });
    assert.equal((await cls()).right, 'shown'); assert.equal((await cls()).rail, true);
    await page.keyboard.press('Escape'); // leave Reels: the page is as it was chosen
    await page.waitForFunction(() => !document.getElementById('xmc-root').classList.contains('xmc-reels') && !document.documentElement.classList.contains('xmc-rail'), null, { timeout: 5000 });
    assert.deepEqual(await cls(), { rail: false, away: false, left: 'full', right: 'shown' });
    await page.locator('.xmc-reelsbtn').click(); // and back in: folded again, the brought-back panel put away again
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail') && document.documentElement.classList.contains('xmc-sidehide'), null, { timeout: 5000 });
  });
  const off = await e.open('/home/', { settings: { reels: true, filter: 'media', reelsFocus: false, leftPanel: 'full', rightPanel: 'shown' }, width: 1700, height: 900 });
  await checked(off, async () => {
    const { page } = off;
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view', { timeout: 20000 });
    await page.waitForTimeout(900);
    assert.deepEqual(await page.evaluate(() => [document.documentElement.classList.contains('xmc-rail'), document.documentElement.classList.contains('xmc-sidehide')]), [false, false], 'with the setting off, nothing folds');
  });
});

browserTest('Fit to screen: the post panel and Reels grow with the window, the posts in the columns do not', async (e) => {
  const measure = async (textSize) => {
    const h = await e.open('/home/', { settings: { reels: true, filter: 'media', textSize }, width: 2800, height: 1100 });
    let out;
    await checked(h, async () => {
      const { page } = h;
      await page.waitForSelector('#xmc-root.xmc-reels .xmc-vpanel', { timeout: 20000 });
      await page.waitForTimeout(500);
      out = await page.evaluate(() => { const p = document.querySelector('.xmc-vpanel').getBoundingClientRect(), v = document.querySelector('.xmc-view').getBoundingClientRect(), side = document.querySelector('.xmc-vside').getBoundingClientRect(), c = document.querySelector('.xmc-card') && document.querySelector('.xmc-card').getBoundingClientRect(); return { w: p.width, h: p.height, vw: v.width, side: side.width, fit: document.getElementById('xmc-root').style.getPropertyValue('--xmc-fit'), ts: document.getElementById('xmc-root').style.getPropertyValue('--xmc-ts'), inside: p.left >= v.left - 1 && p.right <= v.right + 1 }; });
    });
    return out;
  };
  const normal = await measure('normal'), fit = await measure('fit');
  assert.equal(normal.fit, '1'); assert.equal(fit.ts, '1', 'posts in the columns stay Normal');
  assert.ok(Number(fit.fit) > 1.3 && Number(fit.fit) <= 1.6, 'the scale for 2800 px: ' + fit.fit);
  assert.ok(fit.w > normal.w * 1.25, 'the post is bigger: ' + normal.w + ' -> ' + fit.w);
  assert.ok(fit.side > normal.side * 1.25, 'and so are its words: ' + normal.side + ' -> ' + fit.side);
  assert.equal(fit.inside, true, 'and still inside the page');
});

browserTest('Reels: a double-click on a picture likes the post with a heart where it was pressed, never unlikes, and a single click still opens the picture', async (e) => {
  const h = await e.open('/home/', { settings: { reels: true, filter: 'media' }, width: 1700, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view .xmc-vmediapane', { timeout: 20000 });
    for (let k = 0; k < 14 && !(await page.locator('.xmc-vmwrap .xmc-vm:not(.sensitive) img[data-lb]').count()); k++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(700); }
    await page.waitForTimeout(500);
    const id = await openPostId(page);
    await page.locator('.xmc-vmwrap .xmc-vm:not(.sensitive) img[data-lb]').first().dblclick({ position: { x: 120, y: 120 } });
    await page.waitForSelector('.xmc-burst', { timeout: 1500 });
    const at = await page.evaluate(() => { const b = document.querySelector('.xmc-burst'), w = document.querySelector('.xmc-vmwrap').getBoundingClientRect(); return { x: parseFloat(b.style.left), inside: parseFloat(b.style.left) > 0 && parseFloat(b.style.left) < w.width }; });
    assert.equal(at.inside, true, 'the heart is on the post');
    await page.waitForFunction((n) => (window.__actions || []).includes('liked:' + n), id, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('.xmc-vrail [data-act="like"]').classList.contains('on'), null, { timeout: 5000 });
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#xmc-lightbox').count(), 0, 'the viewer did not open');
    await page.waitForFunction(() => !document.querySelector('.xmc-burst'), null, { timeout: 2000 });
    await page.locator('.xmc-vmwrap .xmc-vm:not(.sensitive) img[data-lb]').first().dblclick({ position: { x: 150, y: 150 } }); // again: a heart, and no second like (which would be an unlike)
    await page.waitForSelector('.xmc-burst', { timeout: 1500 });
    await page.waitForTimeout(700);
    assert.equal(await page.evaluate((n) => window.__actions.filter((a) => a === 'liked:' + n).length, id), 1, 'liked once, not undone');
    assert.equal(await page.locator('.xmc-vrail [data-act="like"].on').count(), 1);
    await page.locator('.xmc-vmwrap .xmc-vm:not(.sensitive) img[data-lb]').first().click({ position: { x: 60, y: 200 } }); // one press: the picture opens
    await page.waitForSelector('#xmc-lightbox', { timeout: 3000 });
  });
});

browserTest('Reels: the buttons over the post fade when the mouse and keys are still, come back with either, and the setting turns it off', async (e) => {
  const h = await e.open('/home/', { settings: { reels: true, filter: 'media', hideForYou: false }, width: 1700, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view .xmc-vfeed', { timeout: 20000 });
    const op = () => page.evaluate(() => ({ quiet: document.querySelector('.xmc-view').classList.contains('xmc-quiet'), feed: getComputedStyle(document.querySelector('.xmc-vfeed')).opacity, close: getComputedStyle(document.querySelector('.xmc-vclose')).opacity, keys: getComputedStyle(document.querySelector('.xmc-vkeys')).opacity, rail: getComputedStyle(document.querySelector('.xmc-vrail')).opacity }));
    await page.mouse.move(900, 400);
    await page.waitForFunction(() => document.querySelector('.xmc-view').classList.contains('xmc-quiet'), null, { timeout: 5000 });
    await page.waitForTimeout(350);
    assert.deepEqual(await op(), { quiet: true, feed: '0', close: '0', keys: '0', rail: '1' }, 'the three fade, the rail stays');
    await page.mouse.move(920, 420);
    await page.waitForFunction(() => !document.querySelector('.xmc-view').classList.contains('xmc-quiet'), null, { timeout: 2000 });
    await page.waitForTimeout(350);
    const back = await op();
    assert.deepEqual([back.quiet, back.feed, back.close, back.rail, Number(back.keys) > 0.5], [false, '1', '1', '1', true], 'the mouse brings them back: ' + JSON.stringify(back));
    await page.waitForFunction(() => document.querySelector('.xmc-view').classList.contains('xmc-quiet'), null, { timeout: 5000 });
    await page.keyboard.press('Shift'); // a key does too
    await page.waitForFunction(() => !document.querySelector('.xmc-view').classList.contains('xmc-quiet'), null, { timeout: 2000 });
  });
  const off = await e.open('/home/', { settings: { reels: true, filter: 'media', hideForYou: false, reelsQuiet: false }, width: 1700, height: 900 });
  await checked(off, async () => {
    const { page } = off;
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view .xmc-vfeed', { timeout: 20000 });
    await page.waitForTimeout(3200);
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-view').classList.contains('xmc-quiet')), false);
  });
});

browserTest('Reels: a video has a progress line along the bottom of the post', async (e) => {
  const h = await e.open('/home/', { settings: { reels: true, filter: 'media' }, width: 1700, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await standInPlay(page);
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view .xmc-vmediapane', { timeout: 20000 });
    for (let k = 0; k < 16 && !(await page.locator('.xmc-vmwrap video').count()); k++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(700); }
    assert.equal(await page.locator('.xmc-vmwrap video').count() > 0, true, 'a post with a video');
    await page.evaluate(() => { const v = document.querySelector('.xmc-vmwrap video'); Object.defineProperty(v, 'duration', { value: 10, configurable: true }); Object.defineProperty(v, 'currentTime', { value: 4, configurable: true }); v.dispatchEvent(new Event('timeupdate')); });
    const w = await page.evaluate(() => { const i = document.querySelector('.xmc-vprog i'), line = i.parentElement.getBoundingClientRect(), wrap = document.querySelector('.xmc-vmwrap').getBoundingClientRect(); return { pct: i.style.width, atBottom: Math.abs(line.bottom - wrap.bottom) < 2, full: Math.abs(line.width - wrap.width) < 2 }; });
    assert.deepEqual(w, { pct: '40%', atBottom: true, full: true });
  });
});

browserTest('the post panel: a slim row with the author and the post\u2019s buttons stays at the top once the real row has scrolled away, and its buttons work', async (e) => {
  const h = await e.open('/home/', { settings: { cols: 3 }, width: 1700, height: 600 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await openCard(page, 90000);
    await page.waitForSelector('.xmc-vscroll:not([hidden])', { timeout: 15000 });
    await page.waitForTimeout(800);
    const bar = () => page.evaluate(() => { const b = document.querySelector('.xmc-vsticky'), s = document.querySelector('.xmc-vside'), p = document.querySelector('.xmc-vpanel').getBoundingClientRect(); const r = b.getBoundingClientRect(); return { hidden: b.hidden, h: s.scrollHeight, top: r.top - p.top, acts: [...b.querySelectorAll('[data-act]')].map((x) => x.dataset.act), tabs: [...b.querySelectorAll('button')].every((x) => x.tabIndex === -1) }; });
    let x = await bar();
    assert.equal(x.hidden, true, 'not while the real row is in view');
    await page.locator('.xmc-vside').hover();
    await page.mouse.wheel(0, 500);
    await page.waitForFunction(() => !document.querySelector('.xmc-vsticky').hidden, null, { timeout: 4000 });
    const y = await bar();
    assert.ok(Math.abs(y.top) < 2, 'at the top of the panel: ' + y.top); assert.equal(y.h, x.h, 'nothing moved when it came');
    assert.ok(y.acts.includes('like') && y.acts.includes('bookmark') && y.acts.includes('share'), JSON.stringify(y.acts)); assert.equal(y.tabs, true, 'not a second set of tab stops');
    const id = await openPostId(page);
    await page.locator('.xmc-vsticky [data-act="like"]').click();
    await page.waitForFunction((n) => (window.__actions || []).includes('liked:' + n), id, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('.xmc-vsticky [data-act="like"]').classList.contains('on') && document.querySelector('.xmc-vside > .xmc-actions [data-act="like"]').classList.contains('on'), null, { timeout: 5000 });
    await page.evaluate(() => { document.querySelector('.xmc-vside').scrollTop = 0; });
    await page.waitForFunction(() => document.querySelector('.xmc-vsticky').hidden, null, { timeout: 3000 });
  });
  const reels = await e.open('/home/', { settings: { reels: true, filter: 'media' }, width: 1700, height: 900 });
  await checked(reels, async () => {
    await reels.page.waitForSelector('#xmc-root.xmc-reels .xmc-view', { timeout: 20000 });
    assert.equal(await reels.page.locator('.xmc-vsticky').count(), 0, 'Reels has its rail instead');
  });
});

// ---- motion (0.41.0): quick, on a few things that had none; none when the system asks for less ----
browserTest('motion: a press, stepping through posts, and the settings each move quickly and not at all for reduced motion', async (e) => {
  const h = await e.open('/home/', { settings: { cols: 3 }, width: 1700, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const secs = (v) => Math.max(...String(v).split(',').map((x) => parseFloat(x) || 0)) * (/ms/.test(String(v)) ? 0.001 : 1);
    await openCard(page, 90000);
    await page.waitForSelector('.xmc-view .xmc-vpanel', { timeout: 15000 });
    await page.waitForTimeout(600);
    const act = page.locator('.xmc-vside > .xmc-actions [data-act="share"]');
    const b = await act.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down();
    const press = await page.evaluate(() => { const c = getComputedStyle(document.querySelector('.xmc-vside > .xmc-actions [data-act="share"]')); return { name: c.animationName, d: c.animationDuration }; });
    await page.mouse.up();
    assert.equal(press.name, 'xmc-press'); assert.ok(secs(press.d) <= 0.1, 'quick: ' + press.d);
    await page.locator('.xmc-vnav.next').click();
    const step = await page.evaluate(() => { const v = document.querySelector('.xmc-view'), c = getComputedStyle(document.querySelector('.xmc-vpanel')); return { cls: v.classList.contains('xmc-sd'), name: c.animationName, d: c.animationDuration }; });
    assert.deepEqual([step.cls, step.name], [true, 'xmc-step-n']); assert.ok(secs(step.d) <= 0.2, step.d);
    await page.waitForTimeout(300);
    await page.locator('.xmc-vnav.prev').click();
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.xmc-vpanel')).animationName), 'xmc-step-p');
    await page.locator('.xmc-vclose').click();
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'), null, { timeout: 4000 });
    await page.locator('.xmc-gear').click();
    await page.waitForSelector('#xmc-settings', { timeout: 5000 });
    const gear = await page.evaluate(() => { const c = getComputedStyle(document.getElementById('xmc-settings')); return { name: c.animationName, d: c.animationDuration }; });
    assert.equal(gear.name, 'xmc-pop-r'); assert.ok(secs(gear.d) <= 0.2, gear.d);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('xmc-settings')).animationName), 'none');
  });
});

browserTest('motion: pictures of one post slide in from the side the arrow points to', async (e) => {
  const h = await e.open('/home/', { settings: { cols: 3 }, width: 1700, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await openCard(page, 89998); // (three pictures)
    await page.waitForSelector('.xmc-vpanel .xmc-car', { timeout: 15000 });
    await page.waitForTimeout(500);
    await page.locator('.xmc-car .xmc-cnav.next').click();
    const n = await page.evaluate(() => { const c = document.querySelector('.xmc-car'); return { dir: c.dataset.dir, name: getComputedStyle(c.querySelector(':scope > .xmc-vm:not([hidden])')).animationName }; });
    assert.deepEqual(n, { dir: 'n', name: 'xmc-slide-n' });
    await page.waitForTimeout(250);
    await page.locator('.xmc-car .xmc-cnav.prev').click();
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.xmc-car > .xmc-vm:not([hidden])')).animationName), 'xmc-slide-p');
  });
});

// ---- Reels: the whole picture fits the room; a very tall one scrolls (0.41.1) ----
browserTest('Reels: a picture is shown whole in a wide window, and a very tall one at full width, scrolling with the wheel before it goes on to the next post', async (e) => {
  const h = await e.open('/home/', { settings: { reels: true, filter: 'media' }, width: 2800, height: 1000 });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view .xmc-vmediapane', { timeout: 20000 });
    for (let k = 0; k < 14 && !(await page.locator('.xmc-vmwrap .xmc-vm:not(.sensitive) img[data-lb]').count()); k++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(700); }
    await page.waitForFunction(() => { const i = document.querySelector('.xmc-vmwrap .xmc-vm img[data-lb]'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 8000 });
    // a normal picture: all of it, in the room there is
    const fit = await page.evaluate(() => { const i = document.querySelector('.xmc-vmwrap .xmc-vm img[data-lb]'), vm = i.closest('.xmc-vm').getBoundingClientRect(), r = i.getBoundingClientRect(); return { inside: r.left >= vm.left - 1 && r.right <= vm.right + 1 && r.top >= vm.top - 1 && r.bottom <= vm.bottom + 1, ratio: Math.abs(r.width / r.height - i.naturalWidth / i.naturalHeight) }; });
    assert.equal(fit.inside, true, 'the whole picture is inside its pane'); assert.ok(fit.ratio < 0.03, 'and not stretched or cut: ' + fit.ratio);
    // a very tall one (made so for the test): at the pane's width, taller than the pane, and the wheel scrolls it first
    const id = await openPostId(page);
    await page.evaluate(() => { const t = window.__xmc.postView.t; t.media[0].w = 1000; t.media[0].h = 5000; });
    await page.keyboard.press('ArrowDown'); await page.waitForTimeout(900);
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction((n) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] === n && document.querySelector('.xmc-vmwrap .xmc-vm.xmc-tall'); }, id, { timeout: 6000 });
    await page.waitForTimeout(500);
    await page.evaluate(() => { const i = document.querySelector('.xmc-vm.xmc-tall img'); i.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="2000"><rect width="400" height="2000" fill="#335"/></svg>'); });
    await page.waitForFunction(() => { const vm = document.querySelector('.xmc-vm.xmc-tall'); return vm.scrollHeight > vm.clientHeight + 100; }, null, { timeout: 5000 });
    const g = await page.evaluate(() => { const vm = document.querySelector('.xmc-vm.xmc-tall'), i = vm.querySelector('img'); return { w: Math.abs(i.getBoundingClientRect().width - vm.clientWidth), more: vm.scrollHeight - vm.clientHeight }; });
    assert.ok(g.w < 3, 'full width of the pane'); assert.ok(g.more > 200, 'and more of it below');
    const box = await page.locator('.xmc-vmwrap').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 300);
    await page.waitForFunction(() => document.querySelector('.xmc-vm.xmc-tall').scrollTop > 100, null, { timeout: 3000 });
    assert.equal(await openPostId(page), id, 'the wheel scrolled the picture, not on to the next post');
    await page.evaluate(() => { const vm = document.querySelector('.xmc-vm.xmc-tall'); vm.scrollTop = vm.scrollHeight; });
    await page.waitForTimeout(600); // a pause at the end, then a fresh flick goes on
    await page.mouse.wheel(0, 300); // (this post has several pictures: the next one comes, then the next post)
    await page.waitForFunction((n) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return (m && m[1] !== n) || !document.querySelector('.xmc-vm.xmc-tall:not([hidden])'); }, id, { timeout: 4000 });
  });
});

// ---- the M key mutes and unmutes the video in the panel or the browser's full screen (0.41.1) ----
browserTest('M mutes and unmutes the video in the panel (and keeps it for the next), in full screen too, is left alone when there is no video or a box has the focus, and is in the keys card', async (e) => {
  const h = await e.open('/home/', { settings: { cols: 3 }, width: 1700, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await standInPlay(page);
    await e.ready(page);
    await openCard(page, 89997); // (a video)
    await page.waitForSelector('.xmc-vm video[data-video]', { timeout: 15000 });
    await page.waitForTimeout(500);
    const muted = () => page.evaluate(() => ({ v: document.querySelector('.xmc-vm video[data-video]').muted, kept: window.__xmc.settings.videoMuted, toast: document.getElementById('xmc-toast').hidden ? '' : document.getElementById('xmc-toast').textContent }));
    await page.evaluate(() => { document.querySelector('.xmc-vm video[data-video]').muted = false; });
    await page.keyboard.press('m');
    let x = await muted();
    assert.deepEqual([x.v, x.kept, x.toast], [true, true, 'Muted']);
    await page.keyboard.press('m');
    x = await muted();
    assert.deepEqual([x.v, x.kept, x.toast], [false, false, 'Sound on']);
    // a box with the focus: the letter is typed
    await page.locator('.xmc-vside textarea.xmc-cbox').click();
    await page.keyboard.press('m');
    assert.equal(await page.locator('.xmc-vside textarea.xmc-cbox').inputValue(), 'm');
    assert.equal((await muted()).v, false, 'the video is as it was');
    await page.evaluate(() => document.activeElement.blur());
    // the card of keys lists it
    await page.locator('.xmc-vkeys').click();
    assert.match(await page.locator('.xmc-keylegend').innerText(), /M\s+Mute or unmute/);
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'), null, { timeout: 4000 });
    // full screen on a video in the columns (the browser's own: simulated here), with no panel
    await page.evaluate(() => { const v = document.querySelector('.xmc-card video[data-video]'); window.__fsv = v; v.muted = false; Object.defineProperty(document, 'fullscreenElement', { get: () => v, configurable: true }); });
    await page.keyboard.press('m');
    assert.equal(await page.evaluate(() => window.__fsv.muted), true, 'the video in full screen');
    await page.evaluate(() => { delete document.fullscreenElement; });
    // no video: nothing happens (the toast was not asked for)
    await page.waitForTimeout(1000);
    await page.evaluate(() => { document.getElementById('xmc-toast').hidden = true; });
    await openCard(page, 90000); // (words only)
    await page.waitForSelector('.xmc-view', { timeout: 8000 });
    await page.keyboard.press('m');
    assert.equal(await page.evaluate(() => document.getElementById('xmc-toast').hidden), true, 'no video, no toast');
  });
});

// ---- Reels on a profile (0.42.0) ----
browserTest('Reels on a profile: a Reels button in the bar starts at the first post in view, a chip says who and how far, pictures and video / all posts changes the list, Esc comes back, and a post’s menu starts it at that post', async (e) => {
  const h = await e.open('/user7/', { settings: { cols: 3 }, width: 1700, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    assert.equal(await page.evaluate(() => window.__xmc.settings.reels), false, 'the setting for Home is off: this is on demand');
    await page.waitForFunction(() => !document.querySelector('.xmc-reelsbtn').hidden, null, { timeout: 8000 });
    assert.equal(await page.locator('#xmc-root.xmc-reels').count(), 0, 'nothing opened by itself');
    await page.locator('.xmc-reelsbtn').click();
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view .xmc-vtop', { timeout: 8000 });
    await page.waitForTimeout(500);
    const chip = await page.evaluate(() => { const c = document.querySelector('.xmc-vwho'), sw = document.querySelector('.xmc-vtop .xmc-vfeed'); return { text: c.textContent, tabs: [...sw.querySelectorAll('button')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')), reels: document.getElementById('xmc-root').classList.contains('xmc-reels') }; });
    assert.match(chip.text, /1 of \d+/); assert.deepEqual(chip.tabs, ['Pictures and video', 'All posts*'], JSON.stringify(chip));
    const first = await openPostId(page);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction((n) => { const m = /(?:tweet|number) (\d+)\b/.exec(document.querySelector('.xmc-view .xmc-vpanel').innerText); return m && m[1] !== n; }, first, { timeout: 5000 });
    await page.waitForFunction(() => /2 of \d+/.test(document.querySelector('.xmc-vwho').textContent), null, { timeout: 3000 });
    // pictures and video: the list changes, and the switch says so
    await page.locator('.xmc-vtop .xmc-vfeedtab', { hasText: 'Pictures and video' }).click();
    await page.waitForFunction(() => !document.querySelector('.xmc-reelswait') && document.querySelector('.xmc-vtop .xmc-vfeedtab.on') && /Pictures/.test(document.querySelector('.xmc-vtop .xmc-vfeedtab.on').textContent), null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.__xmc.settings.filter), 'media');
    assert.equal(await page.evaluate(() => window.__xmc.view.cards.every((c) => c.media.length > 0)), true, 'only posts with pictures or video');
    // Esc: the profile's columns, and Reels is not opened again by itself
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)') && !document.getElementById('xmc-root').classList.contains('xmc-reels'), null, { timeout: 5000 });
    await page.waitForTimeout(1200);
    assert.equal(await page.locator('#xmc-root.xmc-reels').count(), 0);
    assert.equal(await page.locator('.xmc-reelsbtn:not([hidden])').count(), 1, 'the button is back');
  });
  const menu = await e.open('/user7/', { settings: { cols: 3 }, width: 1700, height: 900 });
  await checked(menu, async () => {
    const { page } = menu;
    await e.ready(page);
    const id = await page.locator('.xmc-card').nth(3).evaluate((c) => { c.dataset.xmcPick = '1'; return String(window.__xmc.view.cards.find((t) => t.el === c).id); }); // (the card's own post; marked, because nth is looked up again at each use and the cards are laid out again as more come)
    const card = page.locator('.xmc-card[data-xmc-pick]');
    await card.hover();
    await card.locator('[data-act="more"]').click();
    await page.locator('.xmc-menu button', { hasText: 'Open in Reels from here' }).click();
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view', { timeout: 8000 });
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => String(window.__xmc.postView.t.id)), id, 'at that post'); // (by the open post itself: a post in a thread shows the one above first, and its number is read first from the words)
  });
  const off = await e.open('/user7/', { settings: { cols: 3, reelsProfiles: false }, width: 1700, height: 900 });
  await checked(off, async () => {
    await e.ready(off.page);
    await off.page.waitForTimeout(1200);
    assert.equal(await off.page.locator('.xmc-reelsbtn:not([hidden])').count(), 0, 'with the setting off, no button');
  });
});

// ---- the Vim keys (0.43.0): Settings, Keyboard, Keys: Vim ----
const vimSettings = (more) => Object.assign({ v: 10, hintSeen: true, keyScheme: 'vim', cols: 3 }, more);
const ringId = (page) => page.evaluate(() => { const c = document.querySelector('.xmc-card.xmc-kcard'); return c ? (/(?:tweet|number) (\d+)\b/.exec(c.innerText) || [])[1] : ''; });
const ringCount = (page) => page.locator('.xmc-card.xmc-kcard').count();

browserTest('Vim keys on the columns: j and k scroll, G and gg go to the end and back, Ctrl+D, Ctrl+U and Shift+Space page, Space opens the card, and X’s own letter keys never see them', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { window.__seen = []; document.addEventListener('keydown', (ev) => window.__seen.push(ev.key)); });
    const top = () => page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop);
    const room = () => page.evaluate(() => document.querySelector('.xmc-scroller').clientHeight);
    assert.equal(await top(), 0);
    await page.keyboard.press('j');
    assert.equal(await top(), 100, 'j: a little down');
    await page.keyboard.press('k');
    assert.equal(await top(), 0, 'k: back up');
    await page.keyboard.press('Control+d');
    assert.ok(Math.abs((await top()) - (await room()) / 2) <= 2, 'Ctrl+D: half a page');
    await page.keyboard.press('Control+u');
    assert.equal(await top(), 0, 'Ctrl+U: half a page back');
    await page.keyboard.press('Control+d'); await page.keyboard.press('Control+d');
    await page.keyboard.press('Shift+Space');
    assert.ok(Math.abs((await top()) - (await room()) * 0.1) <= 3, 'Shift+Space: a page back (a page is Ctrl+D twice, or Space, which is below)');
    await page.keyboard.press('Control+u'); await page.keyboard.press('Control+u'); await page.keyboard.press('Control+u');
    assert.equal(await top(), 0);
    // Space opens the card on the columns, as o does (a page down is j and Ctrl+D there); a held Space opens it once, and does not then pause or play
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', repeat: true, bubbles: true })));
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.xmc-view').count(), 0, 'a held key does not open anything by itself');
    await page.keyboard.press('Space');
    await page.waitForSelector('.xmc-view', { timeout: 8000 });
    assert.equal(await top(), 0, 'and it did not scroll a page');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'));
    await page.keyboard.press('G');
    await page.waitForFunction(() => document.querySelector('.xmc-scroller').scrollTop > 300); // (it goes to the end of what is loaded; the feed then loads more, so the end moves)
    await page.keyboard.press('g'); await page.keyboard.press('g');
    assert.equal(await top(), 0, 'gg: the top');
    // the card of keys on the columns: h and l are cards there
    await page.keyboard.press('?');
    await page.waitForSelector('.xmc-vimlegend', { timeout: 3000 });
    assert.match(await page.locator('.xmc-vimlegend').innerText(), /h\s+Card to the left/);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-vimlegend'));
    // a held key goes on scrolling; the keys that are bound or are plain letters never reach X's page
    await page.keyboard.press('x'); await page.keyboard.press('n'); await page.keyboard.press('j');
    assert.deepEqual((await page.evaluate(() => window.__seen)).filter((k) => !/^(Control|Shift|Escape)$/.test(k)), [], 'X’s page saw none of them (Esc is the usual one, which closed the panel)');
  });
}, 90000);

browserTest('Vim keys: a ring on a card moves with w a s d (and h l), starts on what is in view, opens with o or Enter, goes with Esc, and follows a click', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    assert.equal(await ringCount(page), 0);
    await page.keyboard.press('s');
    assert.equal(await ringCount(page), 1, 'the first press only shows where it is');
    const first = await ringId(page);
    const info = () => page.evaluate(() => { const c = document.querySelector('.xmc-card.xmc-kcard'); const cols = [...document.querySelectorAll('.xmc-col')]; return { col: cols.indexOf(c.parentElement), at: [...c.parentElement.children].indexOf(c) }; });
    const a = await info();
    await page.keyboard.press('s');
    const b = await info();
    assert.deepEqual([b.col, b.at], [a.col, a.at + 1], 's: the card below');
    await page.keyboard.press('w');
    assert.equal(await ringId(page), first, 'w: and back up');
    await page.keyboard.press('d');
    assert.equal((await info()).col, a.col + 1, 'd: the next column over');
    await page.keyboard.press('a');
    assert.equal((await info()).col, a.col, 'a: and back');
    await page.keyboard.press('l');
    assert.equal((await info()).col, a.col + 1, 'l: the same as d');
    await page.keyboard.press('h');
    assert.equal((await info()).col, a.col, 'h: the same as a');
    // moving down far enough scrolls the ring into view
    for (let i = 0; i < 6; i++) await page.keyboard.press('s');
    assert.ok(await page.evaluate(() => { const c = document.querySelector('.xmc-card.xmc-kcard').getBoundingClientRect(), s = document.querySelector('.xmc-scroller').getBoundingClientRect(); return c.top >= s.top - 2 && c.top < s.bottom - 40; }), 'the ringed card is in view');
    const id = await ringId(page);
    await page.keyboard.press('o');
    await page.waitForSelector('.xmc-view', { timeout: 8000 });
    assert.equal(await openPostId(page), id, 'o: opens the ringed card');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'));
    assert.equal(await ringId(page), id, 'the ring is where it was');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.xmc-view:not(.xmc-out)', { timeout: 8000 });
    assert.equal(await openPostId(page), id, 'Enter: the same');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'));
    await page.keyboard.press('Escape');
    assert.equal(await ringCount(page), 0, 'Esc puts the ring away');
    // a click on a card puts the ring there
    const card = page.locator('.xmc-card').nth(2);
    const want = await card.evaluate((c) => (/(?:tweet|number) (\d+)\b/.exec(c.innerText) || [])[1]);
    await card.locator('.xmc-text').click();
    await page.waitForSelector('.xmc-view', { timeout: 8000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'));
    assert.equal(await ringId(page), want, 'the click marked it');
  });
}, 90000);

browserTest('Vim keys for a post: f likes, b bookmarks, q copies the link, t reposts, c opens the comment box, from the ringed card (nothing until there is one) and from the panel', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const acts = () => page.evaluate(() => Array.from(window.__actions || []));
    const n0 = (await acts()).length;
    const first = await page.locator('.xmc-card').first().boundingBox();
    await page.mouse.move(first.x + 40, first.y + 40); // (the ring is on the card the pointer is on: the first one, an ordinary card, and the key is for it)
    await page.waitForFunction(() => document.querySelectorAll('.xmc-card.xmc-kcard').length === 1, null, { timeout: 3000 });
    await page.keyboard.press('f');
    await page.waitForFunction((n) => Array.from(window.__actions || []).slice(n).some((x) => /^liked:/.test(x)), n0, { timeout: 15000 });
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-card.xmc-kcard [data-act="like"]').classList.contains('on')), true, 'the heart on the ringed card');
    await page.keyboard.press('b');
    await page.waitForFunction(() => document.querySelector('.xmc-card.xmc-kcard [data-act="bookmark"]').classList.contains('on'), null, { timeout: 8000 });
    await page.keyboard.press('q');
    await page.waitForFunction(() => /Link copied|Couldn.t copy/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 4000 });
    await page.keyboard.press('c');
    await page.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('xmc-cbox'), null, { timeout: 15000 }); // (the box takes the keyboard once the comments are drawn)
    // the box has the keys now: letters are letters
    await page.keyboard.type('jkfbyt');
    assert.equal(await page.evaluate(() => document.activeElement.value), 'jkfbyt');
    await page.keyboard.press('Escape');
    // in the panel the same keys are for that post, and the arrows and Enter are the old ones
    await page.waitForFunction(() => document.activeElement && document.activeElement.className !== 'xmc-cbox');
    const n1 = (await acts()).length;
    await page.keyboard.press('t');
    await page.waitForFunction((n) => Array.from(window.__actions || []).slice(n).some((x) => /^reposted:/.test(x)) || /posted|Repost|Undo/.test(document.getElementById('xmc-toast').textContent), n1, { timeout: 8000 });
    // a key that was f, remapped
  });
}, 120000);

browserTest('Vim keys in a panel: l and h go through the pictures and then the posts, s and d the posts, j and k the comments, o the picture full size (where l and h go on, Esc closes), Space plays and pauses, m mutes, ? lists the keys', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await standInPlay(page);
    await e.ready(page);
    await openCard(page, 90000);
    const title = () => page.evaluate(() => document.querySelector('.xmc-view').getAttribute('aria-label'));
    const first = await title();
    await page.keyboard.press('l');
    await page.waitForFunction((t) => document.querySelector('.xmc-view') && document.querySelector('.xmc-view').getAttribute('aria-label') !== t, first, { timeout: 4000 });
    const second = await title();
    await page.keyboard.press('h');
    await page.waitForFunction((t) => document.querySelector('.xmc-view').getAttribute('aria-label') === t, first, { timeout: 4000 });
    await page.keyboard.press('d');
    await page.waitForFunction((t) => document.querySelector('.xmc-view').getAttribute('aria-label') === t, second, { timeout: 4000 });
    await page.keyboard.press('a');
    await page.waitForFunction((t) => document.querySelector('.xmc-view').getAttribute('aria-label') === t, first, { timeout: 4000 });
    // the keys card is the Vim one
    await page.keyboard.press('?');
    await page.waitForSelector('.xmc-vimlegend', { timeout: 3000 });
    const legend = await page.locator('.xmc-vimlegend').innerText();
    assert.match(legend, /gg\s+Top of the comments/); assert.match(legend, /f\s+Like/); assert.match(legend, /Ctrl\+D\s+Half a page down/);
    assert.match(legend, /h\s+Previous picture, then post/); assert.match(legend, /l\s+Next picture, then post/); assert.match(legend, /s\s+Next post/, 'in a panel the card keys are the posts');
    await page.keyboard.press('Escape'); // it goes first (the panel stays open behind)
    await page.waitForFunction(() => !document.querySelector('.xmc-vimlegend'));
    assert.equal(await page.locator('.xmc-view:not(.xmc-out)').count(), 1, 'the panel is still open');
    await page.keyboard.press('?');
    await page.waitForSelector('.xmc-vimlegend', { timeout: 3000 });
    await page.mouse.click(40, 450); // anywhere else: it goes too
    await page.waitForFunction(() => !document.querySelector('.xmc-vimlegend'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'));
    // a picture full size
    await openCard(page, 89999);
    const hasPic = await page.evaluate(() => !!document.querySelector('.xmc-view img[data-lb]:not(.sensitive img)'));
    if (hasPic) {
      await page.keyboard.press('o');
      await page.waitForSelector('#xmc-lightbox', { timeout: 4000 });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.getElementById('xmc-lightbox'));
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'));
    // a video: m mutes, Space pauses and plays
    await openCard(page, 89997);
    await page.waitForSelector('.xmc-vm video[data-video]', { timeout: 15000 });
    await page.evaluate(() => { document.querySelector('.xmc-vm video[data-video]').muted = false; });
    await page.keyboard.press('m');
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-vm video[data-video]').muted), true, 'm: muted');
    await page.evaluate(() => { const v = document.querySelector('.xmc-vm video[data-video]'); Object.defineProperty(v, 'paused', { get: () => !!window.__paused, configurable: true }); v.pause = () => { window.__paused = true; }; v.play = () => { window.__paused = false; return Promise.resolve(); }; window.__paused = false; });
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => window.__paused), true, 'Space: paused');
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => window.__paused), false, 'Space again: playing');
  });
}, 120000);

browserTest('Copy diagnostics says what the last key press met: handled, or why not (a box with the focus, no key of ours, the Vim keys off), and how many key presses reached the page', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const keys = () => page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).keys);
    let k = await keys();
    assert.deepEqual([k.scheme, k.vimOn, k.where, k.seen, k.last], ['vim', true, 'columns', 0, null], 'before any key: ' + JSON.stringify(k));
    await page.keyboard.press('s');
    k = await keys();
    assert.equal(k.seen >= 1, true);
    assert.deepEqual([k.last.key, k.last.handled, k.last.why, k.last.trusted], ['s', true, '', true], 'a key of ours: ' + JSON.stringify(k.last));
    await page.keyboard.press('x'); // (no key of ours: kept from X, said so)
    k = await keys();
    assert.match(k.last.why, /no key of ours is x/);
    await page.evaluate(() => { const i = document.createElement('input'); i.id = 'zz-box'; document.body.append(i); i.focus(); });
    await page.keyboard.press('s');
    k = await keys();
    assert.deepEqual([k.last.handled, /typing in input#zz-box/.test(k.last.why), k.active], [false, true, 'input#zz-box'], 'with a box focused: ' + JSON.stringify(k));
    await page.evaluate(() => document.getElementById('zz-box').remove());
  });
  const off = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 } }); // (the Simple keys)
  await checked(off, async () => {
    await e.ready(off.page);
    await off.page.keyboard.press('s');
    const k = await off.page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).keys);
    assert.deepEqual([k.scheme, k.vimOn], ['classic', false]);
    assert.equal(k.last.key, 's');
  });
}, 90000);

browserTest('Vim keys: d then a (and a then d) come back to the same card, however different the cards’ heights are in the neighbouring columns; a press down starts the height again', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // cards of unlike heights, so that the one at the same height in the next column is not the one at the top of the same row
    await page.evaluate(() => { document.querySelectorAll('.xmc-col').forEach((col, ci) => [...col.children].forEach((c, i) => { c.style.minHeight = (190 + ((ci * 71 + i * 53) % 170)) + 'px'; })); });
    await page.waitForTimeout(300);
    const where = () => page.evaluate(() => { const c = document.querySelector('.xmc-card.xmc-kcard'); const cols = [...document.querySelectorAll('.xmc-col')]; return { col: cols.indexOf(c.parentElement), n: cols.length, at: [...c.parentElement.children].indexOf(c) }; });
    await page.keyboard.press('s'); // (shows the ring, nearest the middle of the window)
    for (let i = 0; i < 2; i++) await page.keyboard.press('s');
    let w = await where();
    const start = await ringId(page);
    const [out, back] = w.col < w.n - 1 ? ['d', 'a'] : ['a', 'd'];
    for (let r = 0; r < 4; r++) {
      await page.keyboard.press(out);
      assert.notEqual((await where()).col, w.col, out + ': the next column over');
      await page.keyboard.press(back);
      assert.equal(await ringId(page), start, `${out} then ${back}, round ${r + 1}: the same card, not one higher up`);
    }
    // the other way round too
    const [out2, back2] = out === 'd' ? ['a', 'd'] : ['d', 'a'];
    if ((out2 === 'a' && w.col > 0) || (out2 === 'd' && w.col < w.n - 1)) {
      for (let r = 0; r < 3; r++) { await page.keyboard.press(out2); await page.keyboard.press(back2); assert.equal(await ringId(page), start, `${out2} then ${back2}: the same card`); }
    }
    // a press down starts the height again (the next row's card, not the old height)
    // (it lands on the card across from the new one, not on the card that was at the old height; that may be the first card again
    // when it is tall enough to be the one across from both)
    const box = () => page.evaluate(() => { const r = document.querySelector('.xmc-card.xmc-kcard').getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    await page.keyboard.press(out); const old = await box(); await page.keyboard.press('s'); const now = await box(); await page.keyboard.press(back); const got = await box();
    assert.ok(now.top > old.top, 'the press down moved down');
    assert.ok(got.top <= now.top + 2 && got.bottom >= now.top - 2, 'after a press down the height is the new one: ' + JSON.stringify({ old, now, got }));
  });
}, 90000);

browserTest('the extra menu entries (Bookmarks, Likes, Lists) come back in the same frame when X draws its menu again, not on the next slow pass', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, navBookmarks: true, navLikes: true, navLists: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.querySelectorAll('[data-xmc-nav]:not([data-xmc-nav=folderButton])').length === 3, null, { timeout: 8000 });
    // X draws its menu again: the entries went with the old one. Microtasks only (no timer, no frame) may run before they are looked at.
    const r = await page.evaluate(async () => {
      const nav = document.querySelector('header[role="banner"] nav'), links = [...nav.children].filter((x) => !x.dataset.xmcNav).map((x) => x.cloneNode(true));
      nav.replaceChildren(...links);
      const gone = document.querySelectorAll('[data-xmc-nav]:not([data-xmc-nav=folderButton])').length;
      for (let i = 0; i < 4; i++) await Promise.resolve();
      const mine = [...document.querySelectorAll('[data-xmc-nav]:not([data-xmc-nav=folderButton])')].map((a) => a.dataset.xmcNav);
      return { gone, mine, others: [...nav.querySelectorAll('a[href]')].filter((a) => !a.dataset.xmcNav).length };
    });
    assert.equal(r.gone, 0, 'they went with the old menu');
    assert.deepEqual(r.mine, ['navBookmarks', 'navLikes', 'navLists'], 'and are back before anything is drawn');
    // and not twice, whatever the observer does with its own changes
    await page.waitForTimeout(700);
    assert.equal(await page.locator('[data-xmc-nav]:not([data-xmc-nav=folderButton])').count(), 3);
  });
}, 60000);

browserTest('Vim keys: r turns a panel into Reels and back out; in Reels w and s go from post to post, j k and gg G scroll the comments, h and l the pictures and then the posts; and r from the columns starts at the ringed card', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await openCard(page, 90000);
    assert.equal(await page.locator('#xmc-root.xmc-reels').count(), 0, 'an ordinary panel');
    const id0 = await openPostId(page);
    const idIs = (id, not) => page.waitForFunction(([want, no]) => { const v = document.querySelector('.xmc-view'), m = v && /(?:tweet|number) (\d+)\b/.exec(v.innerText), cur = m ? m[1] : ''; return no ? !!cur && cur !== want : cur === want; }, [id, !!not], { timeout: 5000 });
    await page.keyboard.press('r');
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view', { timeout: 6000 });
    assert.equal(await openPostId(page), id0, 'the same post');
    // j, k, gg and G are the comments': the post stays, the words' side scrolls (a tall spacer makes sure there is room)
    await page.evaluate(() => { const side = document.querySelector('.xmc-view .xmc-vside'); const sp = document.createElement('div'); sp.style.height = '3000px'; sp.className = 'spacer'; side.append(sp); });
    const at = () => page.evaluate(() => document.querySelector('.xmc-view .xmc-vside').scrollTop);
    await page.keyboard.press('j');
    assert.equal(await at(), 100, 'j: the comments a little down');
    assert.equal(await openPostId(page), id0, 'and the post is the same');
    await page.keyboard.press('k');
    assert.equal(await at(), 0, 'k: back up');
    await page.keyboard.press('G');
    assert.ok((await at()) > 1000, 'G: the bottom of the comments');
    await page.keyboard.press('g'); await page.keyboard.press('g');
    assert.equal(await at(), 0, 'gg: the top');
    await page.keyboard.press('Control+d');
    assert.ok((await at()) > 100, 'Ctrl+D: half a page');
    // the posts: s and w, a and d
    await page.keyboard.press('s');
    await idIs(id0, true);
    const id1 = await openPostId(page);
    await page.keyboard.press('w');
    await idIs(id0);
    await page.keyboard.press('d');
    await idIs(id0, true);
    await page.keyboard.press('a');
    await idIs(id0);
    assert.notEqual(id1, id0);
    await page.keyboard.press('r');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)') && !document.getElementById('xmc-root').classList.contains('xmc-reels'), null, { timeout: 5000 });
    // from the columns, r starts Reels at the ringed card (the menu unfolds as Reels goes, and the columns settle: a moment before the keys)
    await page.waitForTimeout(700);
    await page.keyboard.press('s');
    await page.keyboard.press('s');
    const id = await ringId(page);
    await page.keyboard.press('r');
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view', { timeout: 6000 });
    assert.equal(await openPostId(page), id, 'at the ringed card');
  });
}, 120000);

browserTest('Vim keys: a key halfway through two shows at the bottom left and goes after a moment or on Esc, a wrong second key is tried on its own, g h goes Home, / takes X’s search box, Esc and the unbound letters do what they should, and keyEcho shows every key', async (e) => {
  const h = await e.open('/user7/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const hud = () => page.evaluate(() => { const el = document.getElementById('xmc-keyhud'); return el && !el.hidden ? el.textContent : ''; });
    await page.keyboard.press('g');
    assert.equal(await hud(), 'g…');
    await page.waitForFunction(() => { const el = document.getElementById('xmc-keyhud'); return !el || el.hidden; }, null, { timeout: 3000 });
    await page.keyboard.press('g');
    await page.keyboard.press('Escape');
    assert.equal(await hud(), '', 'Esc takes the g away');
    // g, then a key that is not a pair: the g goes and the key is tried alone (j scrolls)
    await page.keyboard.press('g'); await page.keyboard.press('j');
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop), 100);
    // g h: X's own Home link is pressed
    await page.evaluate(() => { window.__went = []; for (const a of document.querySelectorAll('a[data-testid="AppTabBar_Home_Link"], a[data-testid="AppTabBar_Profile_Link"]')) a.addEventListener('click', (ev) => { ev.preventDefault(); window.__went.push(a.getAttribute('href')); }); });
    await page.keyboard.press('g'); await page.keyboard.press('h');
    assert.deepEqual(await page.evaluate(() => window.__went), ['/home']);
    await page.keyboard.press('g'); await page.keyboard.press('p');
    assert.deepEqual(await page.evaluate(() => window.__went), ['/home', '/user1']);
    // / takes X's search box and the slash is not typed into it
    await page.keyboard.press('/');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-testid')), 'SearchBox_Search_Input');
    await page.keyboard.type('jkg');
    assert.equal(await page.evaluate(() => document.activeElement.value), 'jkg', 'in the box, letters are letters');
    await page.evaluate(() => document.activeElement.blur());
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop), 100, 'and they did not scroll');
  });
  const tabs = await e.open('/user/media/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(tabs, async () => {
    const { page } = tabs;
    await e.ready(page);
    const on = (re) => page.waitForFunction((src) => new RegExp(src).test((document.querySelector('.xmc-tabs .on') || {}).textContent || ''), re, { timeout: 8000 });
    await on('Videos');
    await page.keyboard.press('[');
    await on('Reposts');
    await page.keyboard.press(']');
    await on('Videos');
  });
  const echo = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings({ keyEcho: true }) });
  await checked(echo, async () => {
    const { page } = echo;
    await e.ready(page);
    await page.keyboard.press('j');
    assert.equal(await page.evaluate(() => document.getElementById('xmc-keyhud').textContent), 'j');
    await page.keyboard.press('Control+d');
    assert.equal(await page.evaluate(() => document.getElementById('xmc-keyhud').textContent), 'Ctrl+D');
    await page.keyboard.press('z'); // (a key with nothing: shown too)
    assert.equal(await page.evaluate(() => document.getElementById('xmc-keyhud').textContent), 'z');
  });
}, 120000);

browserTest('Classic stays the default: j does nothing on the columns, A likes in a panel; Vim is off with the letter keys off; and with Vim on a person’s own key replaces the default', async (e) => {
  const classic = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 } });
  await checked(classic, async () => {
    const { page } = classic;
    await e.ready(page);
    await page.keyboard.press('j'); await page.keyboard.press('s');
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop), 0, 'j: nothing');
    assert.equal(await ringCount(page), 0);
    assert.equal(await page.evaluate(() => window.__xmc.settings.keyScheme), 'classic');
  });
  const off = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings({ panelKeys: false }) });
  await checked(off, async () => {
    const { page } = off;
    await e.ready(page);
    await page.keyboard.press('j');
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop), 0, 'the letter keys are off');
  });
  const own = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings({ vimKeys: JSON.stringify({ down: 'n', like: 'x' }) }) });
  await checked(own, async () => {
    const { page } = own;
    await e.ready(page);
    await page.keyboard.press('j');
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop), 0, 'j is not down any more');
    await page.keyboard.press('n');
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop), 100, 'n is');
  });
}, 120000);

browserTest('Settings, Keyboard: choosing Vim shows its table (and hides the classic rows), a key or two in a row can be chosen, a taken key is refused, Backspace and Reset put the default back', async (e) => {
  const o = await e.open('/ext/options.html');
  await checked(o, async () => {
    const page = o.page;
    await page.waitForSelector('#sec-keys .classickeys');
    assert.equal(await page.locator('#sec-keys .vimkeys').isVisible(), false, 'Classic: no Vim table');
    await page.selectOption('#opt-keyScheme', 'vim');
    await page.waitForFunction(() => !document.querySelector('#sec-keys .classickeys').offsetParent && document.querySelector('#sec-keys .vimkeys').offsetParent);
    const row = (label) => page.locator('#sec-keys .vimrow', { hasText: new RegExp('^' + label) });
    assert.equal((await row('Scroll down').locator('.kbtn').innerText()).trim(), 'j');
    assert.equal((await row('To the top').locator('.kbtn').innerText()).trim(), 'gg');
    // one key
    await row('Like').locator('.kbtn').click();
    await page.keyboard.press('x');
    await page.waitForFunction(() => /like\W+x\W/.test(localStorage.getItem('xmc.settings') || ''), null, { timeout: 4000 });
    assert.equal((await row('Like').locator('.kbtn').innerText()).trim(), 'x');
    // two in a row
    await row('Bookmark').locator('.kbtn').click();
    await page.keyboard.press('z'); await page.keyboard.press('z');
    await page.waitForFunction(() => /bookmark\W+z z/.test(localStorage.getItem('xmc.settings') || ''), null, { timeout: 4000 });
    assert.equal((await row('Bookmark').locator('.kbtn').innerText()).trim(), 'zz');
    // a taken key, and one that begins another
    await row('Repost').locator('.kbtn').click();
    await page.keyboard.press('j');
    await page.waitForFunction(() => /already/.test([...document.querySelectorAll('#sec-keys .vimmsg')].map((m) => m.textContent).join(' ')), null, { timeout: 4000 });
    await page.keyboard.press('Escape');
    await row('Repost').locator('.kbtn').click();
    await page.keyboard.press('g');
    await page.waitForFunction(() => /begins|already/.test([...document.querySelectorAll('#sec-keys .vimmsg')].map((m) => m.textContent).join(' ')), null, { timeout: 4000 });
    await page.keyboard.press('Escape');
    // back to the default: Reset, and Backspace
    await row('Like').locator('button.reset').click();
    assert.equal((await row('Like').locator('.kbtn').innerText()).trim(), 'f');
    await row('Bookmark').locator('.kbtn').click();
    await page.keyboard.press('Backspace');
    await page.waitForFunction(() => [...document.querySelectorAll('#sec-keys .vimrow')].find((r) => /Bookmark/.test(r.textContent)).querySelector('.kbtn').textContent.trim() === 'b');
    assert.ok(!/vimKeys/.test(await page.evaluate(() => localStorage.getItem('xmc.settings') || '')), 'the defaults are not kept as choices');
  });
}, 90000);

// ---- Likes: search and narrowing; Reels on Bookmarks and Search (0.44.0) ----
const feedItems = (page) => page.evaluate(() => [...window.__xmc.state.feeds.values()].reduce((n, f) => n + f.items.length, 0));

browserTest('Likes: a search box narrows what has loaded as you type, loads nothing more on its own, reads older ones when asked (and stops when told), and Esc clears it', async (e) => {
  const h = await e.open('/user1/likes/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, cols: 3, savedLoadAll: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => !document.querySelector('.xmc-bar3').hidden, null, { timeout: 8000 });
    assert.equal(await page.locator('.xmc-find').isVisible(), true, 'Likes has the box');
    const all = await page.evaluate(() => window.__xmc.view.cards.length);
    await page.fill('.xmc-find', 'tweet 89990 ');
    await page.waitForFunction(() => window.__xmc.view.cards.length === 1, null, { timeout: 5000 });
    assert.match(await page.locator('.xmc-card').first().innerText(), /tweet 89990 /);
    assert.match(await page.locator('.xmc-fstatus').innerText(), /^1 of \d+ likes match/);
    // nothing more is loaded unasked, however empty the columns are
    const n0 = await feedItems(page);
    await page.waitForTimeout(2500);
    assert.equal(await feedItems(page), n0, 'no more posts asked for');
    // Read older: it goes on until stopped (or a thousand more)
    await page.locator('.xmc-fbtn', { hasText: 'Read older likes' }).click();
    await page.waitForFunction((n) => [...window.__xmc.state.feeds.values()].reduce((a, f) => a + f.items.length, 0) > n + 20, n0, { timeout: 15000 });
    assert.match(await page.locator('.xmc-fstatus').innerText(), /reading older/);
    await page.locator('.xmc-fbtn', { hasText: 'Stop' }).click();
    await page.waitForFunction(() => /Read older likes/.test(document.querySelector('.xmc-fstatus').textContent), null, { timeout: 5000 });
    await page.waitForTimeout(1500);
    const n1 = await feedItems(page);
    await page.waitForTimeout(2500);
    assert.equal(await feedItems(page), n1, 'stopped: no more');
    // Esc in the box: the words go, and the posts are back
    await page.locator('.xmc-find').focus();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.xmc-find').inputValue(), '');
    await page.waitForFunction((k) => window.__xmc.view.cards.length >= k, all, { timeout: 5000 });
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.xmc-find')), true, 'the first Esc only clears');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.xmc-find')), false, 'the second lets go');
    // a word that is nowhere
    await page.fill('.xmc-find', 'zzzzqqq');
    await page.waitForFunction(() => /None of the \d+ that have loaded match/.test(document.querySelector('.xmc-status').textContent), null, { timeout: 5000 });
  });
}, 90000);

browserTest('Likes and Bookmarks: a chip for each account (with how many), Pictures, Video and Links narrow the posts, and choosing again undoes it; Bookmarks has the chips and no box', async (e) => {
  const h = await e.open('/user1/likes/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.querySelectorAll('.xmc-bar3 .xmc-fchip:not(.xmc-fkind)').length >= 3, null, { timeout: 8000 });
    const total = await page.evaluate(() => window.__xmc.view.cards.length);
    const chip = page.locator('.xmc-bar3 .xmc-fchip:not(.xmc-fkind)').first();
    const handle = (await chip.getAttribute('title')).replace('@', '').toLowerCase();
    const n = Number(await chip.locator('.xmc-fn').innerText());
    await chip.click();
    await page.waitForFunction((k) => window.__xmc.view.cards.length === k, n, { timeout: 5000 });
    assert.equal(await page.evaluate((hd) => window.__xmc.view.cards.every((t) => t.author.handle.toLowerCase() === hd), handle), true, 'only that account');
    assert.equal(await chip.getAttribute('aria-pressed'), 'true');
    await chip.click();
    await page.waitForFunction((k) => window.__xmc.view.cards.length >= k, total, { timeout: 5000 });
    // kinds
    await page.locator('.xmc-fkind', { hasText: 'Video' }).click();
    await page.waitForFunction(() => window.__xmc.view.cards.length > 0 && window.__xmc.view.cards.every((t) => t.media.some((m) => m.type === 'video' || m.type === 'gif')), null, { timeout: 5000 });
    await page.locator('.xmc-fkind', { hasText: 'Pictures' }).click(); // (video or pictures)
    await page.waitForFunction(() => window.__xmc.view.cards.length > 0 && window.__xmc.view.cards.every((t) => t.media.length > 0), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__xmc.view.cards.some((t) => t.media.some((m) => m.type === 'photo'))), true, 'both: pictures too');
    await page.locator('.xmc-fkind', { hasText: 'Video' }).click();
    await page.locator('.xmc-fkind', { hasText: 'Pictures' }).click();
    await page.waitForFunction((k) => window.__xmc.view.cards.length >= k, total, { timeout: 5000 });
  });
  const bm = await e.open('/i/bookmarks/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 } });
  await checked(bm, async () => {
    const { page } = bm;
    await e.ready(page);
    await page.waitForFunction(() => !document.querySelector('.xmc-bar3').hidden, null, { timeout: 8000 });
    assert.equal(await page.locator('.xmc-find').isVisible(), false, 'X searches Bookmarks itself');
    assert.ok((await page.locator('.xmc-bar3 .xmc-fchip:not(.xmc-fkind)').count()) >= 3, 'but the chips are there');
  });
  const off = await e.open('/user1/likes/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3, findBar: false } });
  await checked(off, async () => {
    await e.ready(off.page);
    await off.page.waitForTimeout(1000);
    assert.equal(await off.page.locator('.xmc-bar3:not([hidden])').count(), 0, 'switched off');
  });
}, 120000);

browserTest('Reels on Bookmarks and Search: the button is in the bar, it opens at the first post in view, and Esc comes back; on Likes it goes through the posts the search left', async (e) => {
  for (const path of ['/i/bookmarks/', '/search/']) {
    const h = await e.open(path, { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 } });
    await checked(h, async () => {
      const { page } = h;
      if (path === '/search/') { // (Search is X's own page until the Columns pill is pressed, as Explore is)
        await page.waitForSelector('#xmc-pill', { state: 'visible', timeout: 8000 });
        await page.waitForTimeout(1500);
        assert.equal(await page.evaluate(() => document.documentElement.classList.contains('xmc-on')), false, 'X\u2019s own search page to begin with');
        await page.click('#xmc-pill');
      }
      await e.ready(page);
      await page.waitForSelector('.xmc-reelsbtn:not([hidden])', { timeout: 8000 });
      await page.locator('.xmc-reelsbtn').click();
      await page.waitForSelector('#xmc-root.xmc-reels .xmc-view', { timeout: 8000 });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)') && !document.getElementById('xmc-root').classList.contains('xmc-reels'), null, { timeout: 5000 });
    });
  }
  const likes = await e.open('/user1/likes/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 } });
  await checked(likes, async () => {
    const { page } = likes;
    await e.ready(page);
    await page.waitForFunction(() => !document.querySelector('.xmc-bar3').hidden, null, { timeout: 8000 });
    await page.locator('.xmc-fkind', { hasText: 'Video' }).click();
    await page.waitForFunction(() => window.__xmc.view.cards.length > 0 && window.__xmc.view.cards.every((t) => t.media.some((m) => m.type === 'video' || m.type === 'gif')));
    await page.waitForSelector('.xmc-reelsbtn:not([hidden])', { timeout: 8000 });
    await page.locator('.xmc-reelsbtn').click();
    await page.waitForSelector('#xmc-root.xmc-reels .xmc-view', { timeout: 8000 });
    const id = await openPostId(page);
    assert.equal(await page.evaluate((i) => window.__xmc.view.cards.some((t) => String(t.id) === i), id), true, 'a post the narrowing left');
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction((i) => { const v = document.querySelector('.xmc-view'), m = v && /(?:tweet|number) (\d+)\b/.exec(v.innerText); return m && m[1] !== i; }, id, { timeout: 5000 });
    const next = await openPostId(page);
    assert.equal(await page.evaluate((i) => window.__xmc.view.cards.some((t) => String(t.id) === i && t.media.some((m) => m.type === 'video' || m.type === 'gif')), next), true, 'the next one is a video too');
  });
}, 120000);

browserTest('Likes with the Vim keys: / puts the cursor in the search box (X has none there), letters typed in it are letters, and Esc clears it and then lets go', async (e) => {
  const h = await e.open('/user1/likes/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => !document.querySelector('.xmc-bar3').hidden, null, { timeout: 8000 });
    await page.keyboard.press('/');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.xmc-find')), true);
    await page.keyboard.type('jkf tweet');
    assert.equal(await page.locator('.xmc-find').inputValue(), 'jkf tweet', 'letters are letters');
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop), 0, 'and did not scroll');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.xmc-find').inputValue(), '');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.xmc-find')), false);
  });
}, 90000);

// ---- the welcome page in steps (0.45.0): allow, how it starts, keybindings, colours ----
browserTest('the welcome page: the first step is the permission (the button asks, a tick takes its place, the banner is not said twice), and the starting points read as short lines', async (e) => {
  const t = await openWithFake(e, fakeExt(false, true, [11]));
  await checked(t, async () => {
    const { page } = t;
    await page.waitForSelector('#welcome:not([hidden]) .wstep');
    assert.deepEqual(await page.locator('#welcome .wstep h2').allInnerTexts(), ['Let it run on x.com', 'How should it start?', 'Keybindings', 'Colours', 'Sensitive media']);
    assert.equal(await page.locator('#access').isHidden(), true, 'the banner is the first step');
    assert.deepEqual(await page.locator('#welcome .wnum').allInnerTexts(), ['1', '2', '3', '4', '5']);
    assert.deepEqual(await page.locator('#welcome .wblurb').allInnerTexts(), ['Your X feed in columns', 'See posts from only people you follow', 'See only media', 'Scroll through posts, one at a time']);
    assert.equal(await page.locator('#welcome .wstep').first().innerText().then((x) => /Firefox asks/.test(x)), false, 'the button says what it does');
    await page.locator('#welcome button', { hasText: 'Allow access to x.com' }).click();
    await page.waitForFunction(() => document.querySelector('#welcome .wstep.done'), null, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => ({ asked: window.__perm.requested, reloaded: window.__perm.reloaded })), { asked: 1, reloaded: [11] });
    assert.match(await page.locator('#welcome .wstep.done').innerText(), /reloaded/);
    assert.deepEqual(await page.locator('#welcome .wnum').allInnerTexts(), ['✓', '2', '3', '4', '5'], 'a tick for the first, the others keep their numbers');
    assert.equal(await page.locator('#access').isHidden(), true);
    // Open x.com: a tab, and the page is put away
    await page.locator('#welcome button', { hasText: 'Open x.com' }).click();
    assert.deepEqual(await page.evaluate(() => window.__perm.created), ['https://x.com/home']);
    assert.equal(await page.locator('#welcome').isHidden(), true);
  });
  const no = await openWithFake(e, fakeExt(false, false, []));
  await checked(no, async () => {
    const { page } = no;
    await page.locator('#welcome button', { hasText: 'Allow access to x.com' }).click();
    await page.waitForFunction(() => /Not allowed yet/.test(document.getElementById('welcome').innerText), null, { timeout: 5000 });
    assert.equal(await page.locator('#welcome .wstep.done').count(), 0);
    assert.equal(await page.locator('#welcome button', { hasText: 'Allow access to x.com' }).count(), 1, 'it can be asked again');
    // put away without it: the banner comes back, with the button
    await page.locator('#welcome button', { hasText: 'All the settings' }).click();
    await page.waitForSelector('#access:not([hidden]) button', { timeout: 5000 });
  });
  const yes = await openWithFake(e, fakeExt(true, true, []));
  await checked(yes, async () => {
    await yes.page.waitForSelector('#welcome .wstep.done');
    assert.match(await yes.page.locator('#welcome .wstep.done').innerText(), /Allowed/);
    assert.deepEqual(await yes.page.locator('#welcome .wnum').allInnerTexts(), ['✓', '2', '3', '4', '5']);
  });
  const none = await e.open('/ext/options.html?welcome=1'); // no way to ask here: three steps
  await checked(none, async () => {
    await none.page.waitForSelector('#welcome .wstep');
    assert.deepEqual(await none.page.locator('#welcome .wstep h2').allInnerTexts(), ['How should it start?', 'Keybindings', 'Colours', 'Sensitive media']);
    assert.deepEqual(await none.page.locator('#welcome .wnum').allInnerTexts(), ['1', '2', '3', '4']);
  });
}, 90000);

browserTest('the welcome page: Media wall also shows only media; Keybindings (Vim, Simple, None) change the setting and show their keys; a theme is applied at once and the Settings cards follow', async (e) => {
  const h = await e.open('/ext/options.html?welcome=1');
  await checked(h, async () => {
    const { page } = h;
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('xmc.settings') || '{}'));
    await page.waitForSelector('#welcome .wstep');
    await page.locator('#welcome-media').check();
    await page.waitForFunction(() => document.getElementById('preset-media').checked, null, { timeout: 5000 });
    assert.equal((await saved()).filter, 'media', 'it shows only media');
    // keys: Simple to start with (a fresh install is given Vim by the background page: test/background.test.js)
    assert.equal(await page.locator('#welcome .wseg button.on').innerText(), 'Simple');
    assert.match(await page.locator('#welcome .wkeys').innerText(), /Like/);
    assert.match(await page.locator('#welcome .wkeys').innerText(), /Pictures, then posts/);
    await page.locator('#welcome .wseg button', { hasText: 'Vim' }).click();
    await page.waitForFunction(() => /Scroll/.test(document.querySelector('#welcome .wkeys').innerText) && document.getElementById('opt-keyScheme').value === 'vim', null, { timeout: 5000 });
    assert.match(await page.locator('#welcome .wkeys').innerText(), /j k\s+Scroll/);
    assert.match(await page.locator('#welcome .wkeys').innerText(), /w a s d\s+Cards/);
    assert.match(await page.locator('#welcome .wkeys').innerText(), /\?\s+All the keys/);
    assert.equal((await saved()).keyScheme, 'vim');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.textContent), 'Vim', 'the focus stays where it was');
    await page.locator('#welcome .wseg button', { hasText: 'None' }).click();
    await page.waitForFunction(() => /letter keys are off/.test(document.getElementById('welcome').innerText), null, { timeout: 5000 });
    assert.equal(await page.locator('#opt-panelKeys').isChecked(), false);
    await page.locator('#welcome .wseg button', { hasText: 'Simple' }).click();
    await page.waitForFunction(() => document.getElementById('opt-panelKeys').checked && document.getElementById('opt-keyScheme').value === 'classic', null, { timeout: 5000 });
    // colours
    assert.equal(await page.locator('#welcome .wtheme').count(), 4);
    await page.locator('#welcome .wtheme', { hasText: 'Catppuccin Mocha' }).click();
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--bg') === '#1e1e2e', null, { timeout: 5000 });
    assert.equal((await saved()).theme, 'catppuccin-mocha');
    await page.waitForFunction(() => (document.querySelector('#welcome .wtheme.on') || {}).innerText === 'Catppuccin Mocha', null, { timeout: 5000 }); // (the step is drawn again a moment after the colours change)
    assert.equal(await page.locator('.theme[data-theme-id="catppuccin-mocha"]').getAttribute('aria-checked'), 'true', 'the cards in Settings follow');
    await page.locator('#welcome .wtheme', { hasText: 'X' }).first().click();
    await page.waitForFunction(() => !document.documentElement.style.getPropertyValue('--bg'), null, { timeout: 5000 });
  });
}, 90000);

// ---- the post a post quotes or answers: u opens it, Esc comes back (0.45.0) ----
browserTest('u opens the post this one quotes, from the open post or the ringed card, and Esc comes back to this one (a press on the quote does the same); on a post with none it says so; Classic has it too', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // (the card of that post itself: a card that quotes it has its words too, and is sometimes drawn first)
    const openMine = async (id) => { await page.evaluate((i) => { for (const c of document.querySelectorAll('[data-xmc-pick]')) c.removeAttribute('data-xmc-pick'); window.__xmc.view.cards.find((x) => String(x.id) === i).el.setAttribute('data-xmc-pick', '1'); }, id); await page.locator('.xmc-card[data-xmc-pick] .xmc-text').first().click(); await page.waitForSelector('.xmc-view', { timeout: 8000 }); }; // (a quote has a text of its own)
    const pair = await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.quoted && !x.quoted.unavailable); return t ? { id: String(t.id), q: String(t.quoted.id) } : null; });
    assert.ok(pair, 'the stand-in has a quote');
    const plain = await page.evaluate(() => String(window.__xmc.view.cards.find((x) => !x.quoted && !x.replyToId && !x.parent).id));
    await openMine(pair.id);
    assert.equal(await openPostId(page), pair.id);
    await page.keyboard.press('u');
    await page.waitForFunction((q) => { const v = document.querySelector('.xmc-view'), m = v && /(?:tweet|number) (\d+)\b/.exec(v.innerText); return m && m[1] === q; }, pair.q, { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction((i) => { const v = document.querySelector('.xmc-view'), m = v && /(?:tweet|number) (\d+)\b/.exec(v.innerText); return m && m[1] === i; }, pair.id, { timeout: 5000 });
    assert.equal(await page.locator('.xmc-view:not(.xmc-out)').count(), 1, 'Esc went back, it did not close');
    // a press on the quote: the same, and the same way back
    await page.locator('.xmc-view .xmc-quote').click();
    await page.waitForFunction((q) => { const v = document.querySelector('.xmc-view'), m = v && /(?:tweet|number) (\d+)\b/.exec(v.innerText); return m && m[1] === q; }, pair.q, { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction((i) => { const v = document.querySelector('.xmc-view'), m = v && /(?:tweet|number) (\d+)\b/.exec(v.innerText); return m && m[1] === i; }, pair.id, { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'), null, { timeout: 5000 });
    // a post with none
    await openCard(page, plain);
    await page.evaluate(() => { document.getElementById('xmc-toast').hidden = true; });
    await page.keyboard.press('u');
    await page.waitForFunction(() => /Not a quote or a reply/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 3000 });
    assert.equal(await openPostId(page), plain, 'the post stays');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'));
    // from the columns: the ringed card
    await page.evaluate((id) => { const el = [...document.querySelectorAll('.xmc-card')].find((c) => new RegExp('tweet ' + id + ' kind').test(c.innerText)); el.scrollIntoView({ block: 'center' }); el.querySelector('.xmc-text').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); }, pair.id);
    await page.waitForFunction(() => document.querySelector('.xmc-card.xmc-kcard'), null, { timeout: 3000 });
    await page.keyboard.press('u');
    await page.waitForFunction((q) => { const v = document.querySelector('.xmc-view'), m = v && /(?:tweet|number) (\d+)\b/.exec(v.innerText); return m && m[1] === q; }, pair.q, { timeout: 5000 });
  });
  const classic = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 } });
  await checked(classic, async () => {
    const { page } = classic;
    await e.ready(page);
    const pair = await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.quoted && !x.quoted.unavailable); return { id: String(t.id), q: String(t.quoted.id) }; });
    await page.locator('.xmc-card', { hasText: 'tweet ' + pair.id + ' kind' }).first().locator('.xmc-text').first().click();
    await page.waitForSelector('.xmc-view', { timeout: 8000 });
    await page.keyboard.press('u');
    await page.waitForFunction((q) => { const v = document.querySelector('.xmc-view'), m = v && /(?:tweet|number) (\d+)\b/.exec(v.innerText); return m && m[1] === q; }, pair.q, { timeout: 5000 });
    await page.locator('.xmc-vkeys').click();
    assert.match(await page.locator('.xmc-keylegend').innerText(), /U\s+Open the post it quotes or answers/);
  });
}, 120000);

// ---- the gallery on a Media tab (0.45.0) ----
const galRows = (page) => page.evaluate(() => [...document.querySelectorAll('.xmc-gal-row')].map((r) => { const rr = r.getBoundingClientRect(); const tiles = [...r.children].map((t) => t.getBoundingClientRect()); return { w: rr.width, h: rr.height, sum: tiles.reduce((a, t) => a + t.width, 0) + 3 * (tiles.length - 1), hs: tiles.map((t) => Math.round(t.height)), n: tiles.length }; }));

browserTest('the ring is let go when it is scrolled mostly out of view, and the next card key starts where you are looking: the card under the pointer, else the one nearest the middle (and does not scroll back)', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const top = () => page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop);
    const onScreen = () => page.evaluate(() => { const c = document.querySelector('.xmc-card.xmc-kcard'); if (!c) return null; const r = c.getBoundingClientRect(), b = document.querySelector('.xmc-scroller').getBoundingClientRect(); return { visible: Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top), height: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; });
    // no pointer over the columns: the first press puts the ring on the card nearest the middle of the screen
    await page.mouse.move(5, 5);
    await page.keyboard.press('s');
    assert.equal(await ringCount(page), 1);
    const mid = await page.evaluate(() => { const b = document.querySelector('.xmc-scroller').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
    const first = await onScreen();
    const dist = (c) => Math.hypot(c.cx - mid.x, Math.max(0, Math.abs(c.cy - mid.y) - c.height / 2));
    const others = await page.evaluate((m) => [...document.querySelectorAll('.xmc-card')].map((c) => { const r = c.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, height: r.height, vis: r.bottom > 0 && r.top < window.innerHeight }; }).filter((c) => c.vis), mid);
    assert.ok(others.every((c) => dist(first) <= dist(c) + 1), 'the ringed card is the nearest to the middle');
    // scroll the ring away with j: the next card key lets it go and starts afresh, without scrolling back
    const id = await ringId(page);
    for (let i = 0; i < 12; i++) await page.keyboard.press('j');
    const at = await top();
    await page.keyboard.press('s');
    assert.equal(await top(), at, 'it did not scroll back to the old one');
    assert.equal(await ringCount(page), 1);
    const now = await onScreen();
    assert.ok(now.visible >= Math.min(now.height, 900) * 0.4, 'the new ring is properly on screen');
    assert.notEqual(await ringId(page), id, 'and it is not the old card');
    // with the pointer over a card, the ring is on it, and the keys go on from there
    await page.keyboard.press('Escape');
    assert.equal(await ringCount(page), 0);
    await page.waitForTimeout(1400); // (for a moment after a key the keys keep the ring: see the hover test)
    const target = await page.evaluate(() => { const cards = [...document.querySelectorAll('.xmc-card')].filter((c) => { const r = c.getBoundingClientRect(); return r.top > 120 && r.bottom < innerHeight - 40 && r.height > 100; }); const c = cards[cards.length - 1]; const r = c.getBoundingClientRect(); return { id: (/(?:tweet|number) (\d+)\b/.exec(c.innerText) || [])[1], x: r.left + 40, y: r.top + 40 }; });
    await page.mouse.move(target.x, target.y);
    await page.waitForFunction((id) => { const c = document.querySelector('.xmc-card.xmc-kcard'); return c && new RegExp('(?:tweet|number) ' + id + '(?!\\d)').test(c.innerText); }, target.id, { timeout: 3000 });
    assert.equal(await ringId(page), target.id, 'the card under the pointer');
    // still properly on screen: the keys go on from it
    await page.keyboard.press('s');
    assert.notEqual(await ringId(page), target.id, 'and moves on from there');
  });
}, 90000);

// ---- 0.48.0: pointing at a post, the columns' own scrollbar, the sidebars' wheel ----
browserTest('Vim keys: the ring follows the mouse, and f and b are for the post pointed at with no ring first; for a moment after a key the keys keep the ring; with the Simple keys the mouse does nothing', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const acts = () => page.evaluate(() => Array.from(window.__actions || []));
    const cards = await page.evaluate(() => [...document.querySelectorAll('.xmc-card')].map((c) => { const r = c.getBoundingClientRect(); return { id: (/(?:tweet|number) (\d+)\b/.exec(c.innerText) || [])[1], x: r.left + r.width / 2, y: r.top + 60, left: r.left, h: r.height, bottom: r.bottom }; }).filter((c) => c.bottom < 800 && c.h > 120));
    // two cards in different columns
    const A = cards[0], B = cards.find((c) => Math.abs(c.left - A.left) > 200);
    assert.ok(A && B, 'two cards in view');
    await page.mouse.move(A.x, A.y);
    await page.waitForFunction((id) => { const c = document.querySelector('.xmc-card.xmc-kcard'); return c && new RegExp('(?:tweet|number) ' + id + '(?!\\d)').test(c.innerText); }, A.id, { timeout: 3000 });
    const n0 = (await acts()).length;
    await page.keyboard.press('f');
    await page.waitForFunction((n) => Array.from(window.__actions || []).slice(n).some((x) => /^liked:/.test(x)), n0, { timeout: 15000 });
    // the mouse goes at once to the other card: a like does not move the ring, so the mouse is free at once (it waited 1.2 s, and the card
    // pointed at in that time had no ring: reported on real X)
    await page.mouse.move(B.x, B.y);
    await page.waitForTimeout(250);
    assert.equal(await ringId(page), B.id, 'the ring goes to the card pointed at right after the like');
    // a moment later the mouse has it again, and a key is for what is pointed at
    await page.waitForTimeout(1300);
    await page.mouse.move(B.x + 20, B.y + 10);
    await page.waitForFunction((id) => { const c = document.querySelector('.xmc-card.xmc-kcard'); return c && new RegExp('(?:tweet|number) ' + id + '(?!\\d)').test(c.innerText); }, B.id, { timeout: 3000 });
    await page.keyboard.press('b');
    await page.waitForFunction((id) => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => new RegExp('(?:tweet|number) ' + id + '(?!\\d)').test(x.innerText)); return c && c.querySelector('[data-act="bookmark"]').classList.contains('on'); }, B.id, { timeout: 8000 });
    // with no ring (Esc), a key is still for the post under the pointer: nothing shows first
    await page.keyboard.press('Escape');
    assert.equal(await ringCount(page), 0);
    const n1 = (await acts()).length;
    await page.keyboard.press('f');
    await page.waitForFunction((n) => Array.from(window.__actions || []).slice(n).some((x) => /^(un)?liked:/.test(x)), n1, { timeout: 15000 });
    assert.equal(await ringId(page), B.id, 'and the ring is on it');
    // the page scrolls under a pointer that does not move: once it stops, the ring is on what is under it
    await page.waitForTimeout(1400);
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(700);
    const under = await page.evaluate(([x, y]) => { const c = document.elementFromPoint(x, y).closest('.xmc-card'); return c ? (/(?:tweet|number) (\d+)\b/.exec(c.innerText) || [])[1] : ''; }, [B.x + 20, B.y + 10]);
    assert.ok(under && under !== B.id, 'another card is under the pointer now');
    assert.equal(await ringId(page), under, 'the ring went with it');
  });
  // the Simple keys: the mouse puts no ring on anything
  const simple = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 } });
  await checked(simple, async () => {
    const { page } = simple;
    await e.ready(page);
    const c = await page.locator('.xmc-card').first().boundingBox();
    await page.mouse.move(c.x + 40, c.y + 40); await page.mouse.move(c.x + 90, c.y + 60);
    await page.waitForTimeout(300);
    assert.equal(await ringCount(page), 0);
  });
}, 120000);

browserTest('the columns have a scrollbar of their own: none of the browser’s, a thin one that shows while they scroll and fades a moment after, that can be dragged, and that is not there while a post is open', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const info = () => page.evaluate(() => { const sc = document.querySelector('.xmc-scroller'), b = document.querySelector('.xmc-cscroll'), t = b.firstElementChild, r = t.getBoundingClientRect(), br = b.getBoundingClientRect(), s = sc.getBoundingClientRect(); return { gutter: sc.offsetWidth - sc.clientWidth, native: getComputedStyle(sc).scrollbarWidth, op: Number(getComputedStyle(b).opacity), on: b.classList.contains('xmc-on'), hidden: b.hidden, display: getComputedStyle(b).display, top: sc.scrollTop, thumbTop: r.top, thumbH: r.height, barTop: br.top, barH: br.height, scTop: s.top, scH: s.height, right: br.right }; });
    await page.waitForFunction(() => { const b = document.querySelector('.xmc-cscroll'); return b && !b.hidden && !b.classList.contains('xmc-on'); }, null, { timeout: 8000 }); // (drawn, and at rest)
    let i = await info();
    assert.equal(i.native, 'none', 'the browser’s own bar is off');
    assert.equal(i.gutter, 0, 'and takes no room');
    assert.equal(i.op, 0, 'ours is not showing while nothing scrolls');
    assert.ok(Math.abs(i.barTop - i.scTop) < 2 && Math.abs(i.barH - i.scH) < 2, 'it runs the height of the columns');
    await page.mouse.move(850, 500);
    await page.mouse.wheel(0, 500);
    await page.waitForFunction(() => document.querySelector('.xmc-cscroll').classList.contains('xmc-on'), null, { timeout: 3000 });
    const moved = await info();
    assert.ok(moved.thumbTop > i.thumbTop + 1, 'the thumb went down with the page');
    await page.waitForFunction(() => !document.querySelector('.xmc-cscroll').classList.contains('xmc-on'), null, { timeout: 4000 });
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.xmc-cscroll')).opacity) === 0, null, { timeout: 2000 });
    // dragging the thumb scrolls
    i = await info();
    const x = i.right - 6;
    await page.mouse.move(x, i.thumbTop + i.thumbH / 2);
    await page.mouse.down(); await page.mouse.move(x, i.thumbTop + i.thumbH / 2 + 120, { steps: 6 }); await page.mouse.up();
    const dragged = await info();
    assert.ok(dragged.top > i.top + 300, 'a drag of 120px moves the page by far more');
    // a press on the track below the thumb is a page down
    await page.mouse.move(x, dragged.barTop + dragged.barH - 10);
    await page.mouse.down(); await page.mouse.up();
    await page.waitForTimeout(400);
    assert.ok((await info()).top > dragged.top + 400, 'a page');
    // the wheel over the bar scrolls the columns too, not X’s page behind
    const before = (await info()).top;
    await page.mouse.move(x, dragged.barTop + 200);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(300);
    assert.ok((await info()).top < before, 'up');
    // a post open: no bar
    await page.evaluate(() => { document.querySelector('.xmc-scroller').scrollTop = 0; });
    await openCard(page, 90000);
    assert.equal((await info()).display, 'none');
  });
}, 90000);

browserTest('the wheel with the pointer over X’s own menu or right panel scrolls the columns, and the document holds no wheel listener that can cancel (Firefox would wait for it on every notch)', async (e) => {
  const h = await e.open('/home/', {
    width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 },
    init: () => { const add = EventTarget.prototype.addEventListener; window.__wheelOn = []; EventTarget.prototype.addEventListener = function (type, fn, opts) { if (type === 'wheel' && (this === document || this === window || this === document.documentElement || this === document.body)) window.__wheelOn.push({ passive: !!(opts && typeof opts === 'object' && opts.passive), capture: !!(opts && (opts === true || opts.capture)) }); return add.call(this, type, fn, opts); }; },
  });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const top = () => page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop);
    const bad = await page.evaluate(() => (window.__wheelOn || []).filter((l) => !l.passive));
    assert.deepEqual(bad, [], 'no wheel listener on the document that may cancel');
    for (const sel of ['header[role="banner"]', '[data-testid="sidebarColumn"]']) {
      const r = await page.evaluate((q) => { const b = document.querySelector(q).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 30 }; }, sel);
      const t0 = await top();
      await page.mouse.move(r.x, r.y);
      await page.mouse.wheel(0, 400);
      await page.waitForFunction((t) => document.querySelector('.xmc-scroller').scrollTop > t + 100, t0, { timeout: 4000 });
    }
  });
}, 60000);

browserTest('Vim keys: the arrow keys go over the cards on the columns (down along a column, right to the next one; the first press only shows the ring), j still scrolls, and an arrow in a text box is left alone', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: vimSettings() });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const at = () => page.evaluate(() => { const c = document.querySelector('.xmc-card.xmc-kcard'); if (!c) return null; const r = c.getBoundingClientRect(); return { id: (/(?:tweet|number) (\d+)\b/.exec(c.innerText) || [])[1], left: Math.round(r.left), top: Math.round(r.top) }; });
    await page.mouse.move(5, 5); // (no pointer over the columns)
    await page.keyboard.press('ArrowDown');
    const first = await at();
    assert.ok(first, 'the ring comes up');
    await page.keyboard.press('ArrowDown');
    const down = await at();
    assert.equal(down.left, first.left, 'down stays in the column');
    assert.notEqual(down.id, first.id);
    await page.keyboard.press('ArrowRight');
    const right = await at();
    assert.ok(right.left > down.left + 100, 'right goes to the next column (' + JSON.stringify([down, right]) + ')');
    await page.keyboard.press('ArrowLeft');
    assert.equal((await at()).left, down.left, 'and left comes back');
    const top0 = await page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop);
    await page.keyboard.press('j');
    await page.waitForFunction((t) => document.querySelector('.xmc-scroller').scrollTop > t, top0, { timeout: 3000 });
    // a text box keeps its arrows
    await page.evaluate(() => { const i = document.createElement('input'); i.id = 'probe'; i.value = 'abc'; document.getElementById('xmc-root').append(i); i.focus(); i.setSelectionRange(3, 3); });
    const idBefore = (await at()).id;
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.evaluate(() => document.getElementById('probe').selectionStart), 2, 'the caret moved');
    assert.equal((await at()).id, idBefore, 'and the ring did not');
  });
}, 60000);

browserTest('a post carries its language, and Japanese (and Korean and Chinese) text gets gothic faces after the page’s own, not whatever the browser would take (a serif on some systems)', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 11, hintSeen: true, cols: 3 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page, 12);
    const r = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.xmc-card')], ja = cards.find((c) => c.lang === 'ja'), en = cards.find((c) => c.lang === 'en');
      const fam = (el) => getComputedStyle(el).fontFamily;
      return { ja: !!ja, en: !!en, jaFam: ja ? fam(ja.querySelector('.xmc-text') || ja) : '', enFam: en ? fam(en.querySelector('.xmc-text') || en) : '', stack: getComputedStyle(document.getElementById('xmc-root')).getPropertyValue('--xmc-stack') };
    });
    assert.ok(r.ja && r.en, 'cards in both languages: ' + JSON.stringify(r));
    assert.match(r.jaFam, /Noto Sans CJK JP.*sans-serif$/, 'a gothic face for Japanese: ' + r.jaFam);
    assert.ok(r.jaFam.startsWith(r.stack.trim().split(',')[0].trim()), 'after the page’s own face for the Latin letters: ' + r.jaFam);
    // Korean and Chinese posts have their own
    const ko = await page.evaluate(() => { const c = document.querySelector('.xmc-card'), was = c.lang; c.lang = 'ko'; const a = getComputedStyle(c).fontFamily; c.lang = 'zh-TW'; const b = getComputedStyle(c).fontFamily; c.lang = was; return [a, b]; });
    assert.match(ko[0], /Malgun Gothic/); assert.match(ko[1], /Microsoft JhengHei/);
  });
}, 60000);

browserTest('under a colour theme the strip behind X’s search box takes the page’s colour instead of being a black box, and the pill and what is inside it are left as X has them (a solid box inside the pill covers its rounded edge)', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 11, hintSeen: true, cols: 3, theme: 'gruvbox-dark' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // two shapes of X's search: the pill inside the form, and the form as the pill
    await page.evaluate(() => {
      const side = document.querySelector('[data-testid="sidebarColumn"]'), strip = document.createElement('div');
      strip.id = 'strip'; strip.style.cssText = 'background:rgb(0,0,0);position:sticky;top:0';
      const pill = 'border:1px solid rgb(83,100,113);border-radius:9999px;background:rgb(32,35,39);padding:4px 14px';
      strip.innerHTML = '<div id="wrap"><form role="search" id="fa"><div id="pa" style="' + pill + '"><div id="pain"><input data-testid="SearchBox_Search_Input" placeholder="Search"></div></div></form></div>'
        + '<div id="wrap2"><form role="search" id="fb" style="' + pill + '"><div id="fbin"><input data-testid="SearchBox_Search_Input" placeholder="Search"></div></form></div>';
      side.prepend(strip);
    });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('strip')).backgroundColor === 'rgb(40, 40, 40)', null, { timeout: 3000 });
    const bg = (id) => page.evaluate((i) => getComputedStyle(document.getElementById(i)).backgroundColor, id);
    assert.equal(await bg('wrap'), 'rgb(40, 40, 40)', 'what holds the form takes the page’s colour');
    assert.equal(await bg('wrap2'), 'rgb(40, 40, 40)');
    assert.equal(await bg('fa'), 'rgba(0, 0, 0, 0)', 'the form is as X has it');
    assert.equal(await bg('pa'), 'rgb(32, 35, 39)', 'the pill is as X has it');
    assert.equal(await bg('pain'), 'rgba(0, 0, 0, 0)', 'nothing inside the pill is filled (it would cover the pill’s rounded edge)');
    assert.equal(await bg('fb'), 'rgb(32, 35, 39)', 'a form that is the pill keeps its fill');
    assert.equal(await bg('fbin'), 'rgba(0, 0, 0, 0)');
  });
}, 60000);

// ---- 0.48.0: the profile card's buttons, and the Reposts tab ----
browserTest('the profile card: ... brings X’s menu up over the columns, under the button; Following asks on the card, unfollows through X’s own button and question, and the card follows; and both work after X has built its header again', async (e) => {
  const h = await e.open('/user7/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-profile.xmc-native [data-testid="userActions"]', { timeout: 8000 });
    // the layer is where a visible thing can be pressed: what is at the centre of the thing is the thing
    const visible = (sel) => page.evaluate((q) => { const m = document.querySelector(q); if (!m) return null; const r = m.getBoundingClientRect(), el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { on: !!(el && m.contains(el)), left: Math.round(r.left), top: Math.round(r.top) }; }, sel);
    const btn = await page.locator('.xmc-profile [data-testid="userActions"]').boundingBox();
    await page.locator('.xmc-profile [data-testid="userActions"]').click();
    await page.waitForSelector('#layers [role="menu"]', { timeout: 4000 });
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-layers-up'), null, { timeout: 2000 });
    let m = await visible('#layers [role="menu"]');
    assert.equal(m.on, true, 'the menu is over the columns');
    assert.ok(Math.abs(m.left - Math.round(btn.x)) < 6 && m.top > btn.y && m.top < btn.y + btn.height + 30, 'and under the button pressed here (' + JSON.stringify(m) + ' for ' + JSON.stringify(btn) + ')');
    await page.evaluate(() => { document.getElementById('layers').innerHTML = ''; }); // (X closes it)
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-layers-up') && !document.getElementById('layers').dataset.xmcMenuUp, null, { timeout: 3000 });
    // Following: the question is asked on the card; on yes X's own button and question are pressed for it, out of sight, and the card says Follow
    await page.locator('.xmc-profile [data-testid="user7-unfollow"]').click();
    await page.waitForFunction(() => /Unfollow @user7\?/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => window.__followAsked || 0), 0, 'X has not been pressed yet');
    await page.locator('#xmc-toast .xmc-undo').click();
    await page.waitForFunction(() => window.__unfollowed === 1, null, { timeout: 8000 });
    await page.waitForFunction(() => /^Follow$/.test((document.querySelector('.xmc-profile [data-testid="user7-follow"]') || {}).textContent || ''), null, { timeout: 5000 });
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-acting') && !document.getElementById('layers').children.length, null, { timeout: 4000 });
    // X builds its header again (the page was walked away from it): ids that are all new; the buttons still go to the right place
    await page.evaluate(() => window.__dropHeader());
    await page.waitForFunction(() => !document.querySelector('#react-root [data-testid="UserName"]'), null, { timeout: 2000 });
    const before = await page.evaluate(() => window.__userMenu || 0);
    await page.locator('.xmc-profile [data-testid="userActions"]').click();
    await page.waitForFunction((n) => (window.__userMenu || 0) > n, before, { timeout: 8000 });
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-layers-up'), null, { timeout: 2000 });
    m = await visible('#layers [role="menu"]');
    assert.equal(m && m.on, true, 'the menu comes up after X built its header again');
    assert.equal(await page.evaluate(() => /Couldn.t reach that button/.test(document.getElementById('xmc-toast').textContent)), false, 'with no complaint');
  });
}, 90000);

browserTest('Unfollow when X does not ask: the card says it could not, X’s layer is not left hidden, and nothing stays pressed', async (e) => {
  const h = await e.open('/user7/', { width: 1700, height: 900, settings: { v: 11, hintSeen: true, cols: 3 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-profile.xmc-native [data-testid="user7-unfollow"]', { timeout: 8000 });
    await page.evaluate(() => { window.__noSheet = true; });
    await page.locator('.xmc-profile [data-testid="user7-unfollow"]').click();
    await page.locator('#xmc-toast .xmc-undo').click();
    await page.waitForFunction(() => /Couldn.t unfollow just now \(X did not ask\)/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 8000 });
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-acting'), null, { timeout: 3000 });
    assert.equal(await page.evaluate(() => window.__unfollowed || 0), 0);
    assert.equal(await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).trace.some((t) => t[1] === 'unfollow')), true, 'the trace says why');
  });
}, 60000);

browserTest('a profile with Subscribe: the icon next to it unfollows once (X asks nothing there, and the button is then Subscribe, which must not be pressed again), through X’s question or a menu when X has them, and Subscribe itself is passed to X and asks nothing', async (e) => {
  const h = await e.open('/user9/', { width: 1700, height: 900, settings: { v: 11, hintSeen: true, cols: 3 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-profile.xmc-native [data-testid="subscribe"]', { timeout: 8000 });
    const toast = () => page.evaluate(() => document.getElementById('xmc-toast').textContent);
    // Subscribe goes to X, and the card does not ask about unfollowing
    await page.locator('.xmc-profile [data-testid="subscribe"]').click();
    await page.waitForFunction(() => window.__subscribed === 1, null, { timeout: 5000 });
    assert.doesNotMatch(await toast(), /Unfollow/);
    // the icon: a question on the card, then X's button, once; X unfollows at once
    await page.locator('.xmc-profile [data-testid="user9-unfollow"]').click();
    await page.waitForFunction(() => /Unfollow @user9\?/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 4000 });
    await page.locator('#xmc-toast .xmc-undo').click();
    await page.waitForFunction(() => window.__unfollowed === 1, null, { timeout: 8000 });
    await page.waitForFunction(() => /Unfollowed @user9/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 4000 });
    await page.waitForFunction(() => !!document.querySelector('.xmc-profile [data-testid="user9-follow"]'), null, { timeout: 5000 });
    await page.waitForTimeout(2500); // (the old second press came 1.5 s after the first)
    assert.equal(await page.evaluate(() => window.__subscribeOpened || 0), 0, 'the button that Unfollow became (Subscribe to) was not pressed');
    assert.equal(await page.evaluate(() => window.__subscribed), 1, 'Subscribe was not pressed again');
    assert.equal(await page.evaluate(() => window.__unfollowed), 1);
  });
  for (const [name, init] of [['question', () => { window.__sheetUnfollow = true; }], ['menu then question', () => { window.__sheetUnfollow = true; window.__menuUnfollow = true; }]]) {
    const m = await e.open('/user9/', { width: 1700, height: 900, settings: { v: 11, hintSeen: true, cols: 3 }, init });
    await checked(m, async () => {
      const { page } = m;
      await e.ready(page);
      await page.waitForSelector('.xmc-profile.xmc-native [data-testid="user9-unfollow"]', { timeout: 8000 });
      await page.locator('.xmc-profile [data-testid="user9-unfollow"]').click();
      await page.locator('#xmc-toast .xmc-undo').click();
      await page.waitForFunction(() => window.__unfollowed === 1, null, { timeout: 10000 });
      await page.waitForFunction(() => /Unfollowed @user9/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 4000 });
      assert.equal(await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).headerButtons.length > 0), true, name + ': the diagnostics list the real header’s buttons');
    });
  }
}, 120000);

browserTest('Subscribe on the card is never taken for Unfollow (not even with a test id that says unfollow), and a question still up from an earlier press goes when another button is pressed', async (e) => {
  const h = await e.open('/user9/', { width: 1700, height: 900, settings: { v: 11, hintSeen: true, cols: 3 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-profile.xmc-native [data-testid="subscribe"]', { timeout: 8000 });
    const toast = () => page.evaluate(() => { const t = document.getElementById('xmc-toast'); return t.hidden ? '' : t.textContent; });
    // the question from the icon is up; pressing Subscribe puts it away
    await page.locator('.xmc-profile [data-testid="user9-unfollow"]').click();
    await page.waitForFunction(() => /Unfollow @user9\?/.test(document.getElementById('xmc-toast').textContent), null, { timeout: 4000 });
    await page.locator('.xmc-profile [data-testid="subscribe"]').click();
    await page.waitForFunction(() => window.__subscribed === 1, null, { timeout: 5000 });
    assert.doesNotMatch(await toast(), /Unfollow @/, 'the old question is gone');
    // X's Subscribe button carries a test id that ends in -unfollow: it is still Subscribe
    await page.evaluate(() => { document.querySelector('#react-root [data-testid="subscribe"]').setAttribute('data-testid', 'user9-unfollow'); });
    await page.waitForFunction(() => [...document.querySelectorAll('.xmc-profile [data-testid="user9-unfollow"]')].length === 2, null, { timeout: 4000 }); // (the card has the new test id)
    const pill = page.locator('.xmc-profile button', { hasText: 'Subscribe' });
    await pill.click();
    await page.waitForTimeout(700);
    assert.doesNotMatch(await toast(), /Unfollow @/, 'Subscribe asked about unfollowing');
  });
}, 60000);

browserTest('a profile’s Reposts tab is a profile page like the others (X’s own tab bar says it is one), and Joined is underlined as it is pointed at with a chevron after it', async (e) => {
  const h = await e.open('/user7/reposts', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('xmc-on') && !document.getElementById('xmc-root').hidden), true, 'the columns are up on it');
  });
  const p = await e.open('/user7/', { width: 1700, height: 900, settings: { v: 10, hintSeen: true, cols: 3 } });
  await checked(p, async () => {
    const { page } = p;
    await e.ready(page);
    await page.waitForSelector('.xmc-profile.xmc-native [data-testid="UserJoinDate"]', { timeout: 8000 });
    assert.equal(await page.evaluate(() => !!document.querySelector('.xmc-profile [data-testid="UserJoinDate"] svg')), true, 'there is a chevron');
    await page.locator('.xmc-profile [data-testid="UserJoinDate"]').hover();
    await page.waitForFunction(() => !!document.querySelector('.xmc-profile [data-xmc-hover]'), null, { timeout: 3000 });
    assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('.xmc-profile [data-xmc-hover]')).textDecorationLine), /underline/);
  });
}, 90000);

// ---- lists of people (0.47.0): Followers, Following, a List's members as cards ----
browserTest('NSFW only: the Show menu has it when the setting adds it, and choosing it shows only the sensitive posts; without the setting there is no such choice', async (e) => {
  const on = await e.open('/home/', { width: 1700, height: 900, settings: { v: 11, hintSeen: true, cols: 3, nsfwView: true, seen: 'off' } });
  await checked(on, async () => {
    const { page } = on;
    await e.ready(page, 12);
    await page.locator('.xmc-showbtn').click();
    await page.locator('.xmc-menu button', { hasText: 'NSFW only' }).first().click();
    await page.waitForFunction(() => window.__xmc.settings.filter === 'nsfw', null, { timeout: 4000 });
    await page.waitForTimeout(600);
    const r = await page.evaluate(() => { const cs = window.__xmc.view.cards; return { n: cs.length, all: cs.every((t) => t.sensitive || (t.quoted && t.quoted.sensitive)), label: document.querySelector('.xmc-showbtn').textContent }; });
    assert.ok(r.n >= 1, 'some sensitive posts');
    assert.equal(r.all, true, 'only sensitive posts');
    assert.match(r.label, /NSFW only/);
  });
  const off = await e.open('/home/', { width: 1700, height: 900, settings: { v: 11, hintSeen: true, cols: 3, seen: 'off' } });
  await checked(off, async () => {
    const { page } = off;
    await e.ready(page, 12);
    await page.locator('.xmc-showbtn').click();
    await page.waitForSelector('.xmc-menu button');
    assert.equal(await page.locator('.xmc-menu button', { hasText: 'NSFW only' }).count(), 0);
  });
}, 90000);

browserTest('NSFW only with few flagged posts: it goes on loading until it finds some, and shows only those', async () => {
  const rare = await setup({ pages: 15, sensEvery: 97 }); // (about one post in a hundred is marked: the first page has none)
  if (!rare) return;
  try {
    const h = await rare.open('/home/', { width: 1700, height: 900, settings: { v: 11, hintSeen: true, cols: 2, nsfwView: true, filter: 'nsfw', seen: 'off' } });
    await checked(h, async () => {
      await h.page.waitForFunction(() => window.__xmc && window.__xmc.view.cards.length >= 2, null, { timeout: 45000 });
      assert.equal(await h.page.evaluate(() => window.__xmc.view.cards.every((t) => t.sensitive || (t.quoted && t.quoted.sensitive))), true);
    });
  } finally { await rare.teardown(); }
}, 120000);

browserTest('a timeline request that fails: after a while X\u2019s own Retry button is pressed and loading goes on (and nothing is pressed when X shows no such button)', async (e) => {
  let n = 0;
  const h = await e.open('/home/', { width: 2000, height: 1000, routes: async (ctx) => {
    await ctx.route(/\/i\/api\/graphql\/[^/]+\/HomeLatestTimeline/, (route) => { n++; return n === 3 ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"errors":[{"message":"boom"}]}' }) : route.continue(); });
  } });
  try {
    const { page } = h;
    await e.ready(page, 8);
    await page.evaluate(() => { window.__xmc.state.retryAfter = 1500; });
    const pushDown = () => page.evaluate(() => { const sc = document.querySelector('.xmc-scroller'); sc.scrollTop = sc.scrollHeight; });
    await page.waitForFunction(() => !!document.getElementById('xerr'), null, { timeout: 30000 }).catch(async () => { for (let i = 0; i < 30 && !(await page.evaluate(() => !!document.getElementById('xerr'))); i++) { await pushDown(); await page.waitForTimeout(500); } });
    assert.equal(await page.evaluate(() => !!document.getElementById('xerr')), true, 'the stand-in showed its error and a Retry button');
    const before = await page.evaluate(() => window.__xmc.view.cards.length);
    for (let i = 0; i < 40 && !(await page.evaluate(() => window.__retries >= 1)); i++) { await pushDown(); await page.waitForTimeout(500); }
    assert.equal(await page.evaluate(() => window.__retries), 1, 'Retry was pressed once');
    await page.waitForFunction((b) => window.__xmc.view.cards.length > b + 6, before, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__retries), 1, 'and only once');
    assert.ok((await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).trace.some((l) => /x-retry/.test(JSON.stringify(l))))), 'the trace says so');
  } finally { await h.close(); }
  assert.deepEqual(h.errors.filter((m) => !/Failed to load resource/.test(m)), []);
  // and when X shows no such button, nothing is pressed
  let m = 0;
  const bare = await e.open('/home/', { width: 2000, height: 1000, init: () => { window.__noErrCell = true; }, routes: async (ctx) => {
    await ctx.route(/\/i\/api\/graphql\/[^/]+\/HomeLatestTimeline/, (route) => { m++; return m === 3 ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : route.continue(); });
  } });
  try {
    const { page } = bare;
    await e.ready(page, 8);
    await page.evaluate(() => { window.__xmc.state.retryAfter = 1500; });
    for (let i = 0; i < 24 && m < 3; i++) { await page.evaluate(() => { const sc = document.querySelector('.xmc-scroller'); sc.scrollTop = sc.scrollHeight; }); await page.waitForTimeout(400); }
    assert.ok(m >= 3, 'the third request was made and refused');
    await page.waitForTimeout(6000);
    assert.equal(await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).trace.some((l) => /x-retry/.test(JSON.stringify(l)))), false, 'nothing to press: nothing pressed');
    assert.equal(await page.evaluate(() => window.__retries || 0), 0);
  } finally { await bare.close(); }
  assert.deepEqual(bare.errors.filter((x) => !/Failed to load resource/.test(x)), []);
}, 150000);

browserTest('this script\u2019s own presses on X\u2019s hidden page do not close what the person has open: the emoji picker while more comments load, and a menu', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900 });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { const c = [...document.querySelectorAll('.xmc-card')].find((x) => x.querySelector('[data-lb]') && x.querySelector(':scope > .xmc-text')); c.querySelector(':scope > .xmc-text').click(); });
    await page.waitForSelector('.xmc-view:not(.xmc-out) .xmc-vside .xmc-ritem', { timeout: 25000 });
    await page.waitForTimeout(500);
    await page.locator('.xmc-view .xmc-cemo').click();
    await page.waitForSelector('.xmc-view .xmc-emoji .xmc-emo');
    await page.waitForTimeout(4000); // (the rest of the comments are fetched by pressing X\u2019s own post link on its hidden page: a synthetic press that goes through the document)
    assert.equal(await page.evaluate(() => !!document.querySelector('.xmc-emoji') && !!document.activeElement.closest('.xmc-emoji')), true, 'the picker is still open, with the focus in it');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => !!document.querySelector('.xmc-emoji')), false, 'Esc closes it');
    assert.equal(await page.evaluate(() => !!document.querySelector('.xmc-view:not(.xmc-out)')), true, 'and not the post');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view:not(.xmc-out)'));
    await page.locator('.xmc-showbtn').click();
    await page.waitForSelector('.xmc-menu button');
    await page.evaluate(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    assert.equal(await page.locator('.xmc-menu').count(), 1, 'a press that is not the person\u2019s leaves the menu open');
    await page.mouse.click(5, 600);
    await page.waitForFunction(() => !document.querySelector('.xmc-menu'), null, { timeout: 3000 });
  });
}, 90000);

browserTest('a colour theme on X’s own pages keeps X’s order among rules that compete (a base colour that X overrides stays overridden), and an inline colour still wins', async (e) => {
  const dark = await e.open('/user/status/90001/', { settings: { v: 11, hintSeen: true, theme: 'catppuccin-mocha' } });
  await checked(dark, async () => {
    const { page } = dark;
    await page.waitForFunction(() => window.__xmc && document.getElementById('react-native-stylesheet'));
    await page.evaluate(() => {
      document.body.style.backgroundColor = 'rgb(0, 0, 0)';
      const sheet = document.getElementById('react-native-stylesheet').sheet;
      for (const r of ['.r-c-base{color:rgba(0,0,0,1.00)}', '.r-c-white{color:rgba(255,255,255,1.00)}', '.r-c-inh{color:inherit}', '.r-c-muted{color:rgba(113,118,123,1.00)}', '.r-c-imp{color:rgba(231,233,234,1.00) !important}',
        '.r-c-fill{background-color:rgba(0,0,0,1.00)}', '.r-c-clear{background-color:rgba(0,0,0,0.00)}']) sheet.insertRule(r, sheet.cssRules.length);
      const mk = (html) => { const d = document.createElement('div'); d.innerHTML = html; document.body.append(d); };
      mk('<span id="c1" class="r-c-base r-c-white">white on a base of black</span>');
      mk('<div class="r-c-muted"><span id="c2" class="r-c-base r-c-inh">inherits</span></div>');
      mk('<span id="c3" class="r-c-imp r-c-base">important</span>');
      mk('<div id="c4" class="r-c-clear r-c-fill" style="background-color: rgb(1, 2, 3)">inline</div>');
      mk('<div id="c5" class="r-c-fill r-c-clear">transparent after black</div>');
    });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('c3')).color === 'rgb(205, 214, 244)', null, { timeout: 5000 });
    const g = await page.evaluate(() => { const c = (id, p) => getComputedStyle(document.getElementById(id))[p]; return { c1: c('c1', 'color'), c2: c('c2', 'color'), c3: c('c3', 'color'), c4: c('c4', 'backgroundColor'), c5: c('c5', 'backgroundColor') }; });
    assert.equal(g.c1, 'rgb(255, 255, 255)', 'X’s white, which came after its black base, is still what shows');
    assert.equal(g.c2, 'rgb(166, 173, 200)', 'text that inherits takes its parent’s colour, in the theme’s');
    assert.equal(g.c3, 'rgb(205, 214, 244)', 'X’s !important is kept');
    assert.equal(g.c4, 'rgb(1, 2, 3)', 'an inline colour beats a rule, as on X');
    assert.equal(g.c5, 'rgba(30, 30, 46, 0)', 'a later transparent still beats an earlier black');
  });
}, 60000);

browserTest('the sidebar items the settings list are named without the unread count X draws inside the link ("1Chat" is "Chat")', async (e) => {
  const h = await e.open('/home/', { settings: { v: 11, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page, 2);
    const items = await page.evaluate(() => {
      const nav = document.querySelector('header[role="banner"] nav');
      const mk = (href, ...parts) => { const a = document.createElement('a'); a.href = href; for (const p of parts) { const sp = document.createElement('span'); sp.textContent = p; a.append(sp); } nav.append(a); };
      mk('/i/chat', '1', 'Chat'); mk('/notifications', '99+', 'Notifications'); mk('/i/premium', 'Premium'); mk('/i/lists', 'Lists', '3');
      return XMCSite.sidebarItems().filter((i) => ['/i/chat', '/notifications', '/i/premium', '/i/lists'].includes(i.key)).map((i) => i.key + '=' + i.label);
    });
    assert.deepEqual(items.sort(), ['/i/chat=Chat', '/i/lists=Lists', '/i/premium=Premium', '/notifications=Notifications']);
  });
}, 60000);

browserTest('the theme on X’s own pages mends what the copy of X’s stylesheet cannot reach: an X colour in an element’s own style, text that cannot be read, a leftover X background in the sidebar', async (e) => {
  const h = await e.open('/user/status/90001/', { settings: { v: 11, hintSeen: true, theme: 'catppuccin-latte' } });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForFunction(() => window.__xmc && document.getElementById('react-native-stylesheet') && document.getElementById('xmc-xtheme-css'));
    await page.evaluate(() => {
      document.body.style.backgroundColor = 'rgb(0, 0, 0)'; // X’s black look, in a light theme
      const header = document.querySelector('header[role="banner"]'), root = document.getElementById('react-root');
      const mk = (parent, id, style, text) => { const d = document.createElement('div'); d.id = id; d.setAttribute('style', style); d.textContent = text || ''; parent.append(d); };
      mk(root, 'i-fg', 'position: fixed; left: 320px; top: 200px; color: rgb(231, 233, 234);', 'X’s text colour, in the element’s own style');
      mk(root, 'i-bg', 'position: fixed; left: 320px; top: 230px; width: 100px; background-color: rgb(0, 0, 0); height: 20px;', '');
      mk(root, 'u-text', 'position: fixed; left: 320px; top: 260px; color: rgb(240, 240, 241); background-color: rgb(239, 241, 245);', 'pale text on a pale page (no colour of X’s table)');
      mk(header, 'u-bg', 'position: fixed; left: 320px; top: 320px; background-color: rgb(1, 1, 1); height: 30px; width: 120px;', 'a leftover'); // (a unit off X’s black, in the menu’s place)
      mk(root, 'u-hidden', 'position: fixed; left: 320px; top: 290px; color: rgb(240, 240, 241); background-color: rgb(239, 241, 245); opacity: 0;', 'pale text nobody can see');
    });
    await page.waitForFunction(() => document.getElementById('u-text').hasAttribute('data-xmc-fix') && document.getElementById('u-bg').hasAttribute('data-xmc-bgfix'), null, { timeout: 12000 });
    const g = await page.evaluate(() => { const c = (id, p) => getComputedStyle(document.getElementById(id))[p]; return { ifg: c('i-fg', 'color'), ibg: c('i-bg', 'backgroundColor'), utext: c('u-text', 'color'), ubg: c('u-bg', 'backgroundColor'), hiddenMarked: document.getElementById('u-hidden').hasAttribute('data-xmc-fix'), hidden: c('u-hidden', 'color') }; });
    assert.deepEqual(g, { ifg: 'rgb(76, 79, 105)', ibg: 'rgb(239, 241, 245)', utext: 'rgb(76, 79, 105)', ubg: 'rgb(239, 241, 245)', hiddenMarked: false, hidden: 'rgb(240, 240, 241)' }, 'the inline X colours are the theme’s, the text that could not be read has the theme’s text colour, the leftover background the theme’s, and what nobody can see is not touched');
    const rep = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).xTheme);
    assert.ok(rep.fixed.text >= 1 && rep.fixed.bg >= 1 && !rep.tripped, 'counted in the diagnostics: ' + JSON.stringify(rep.fixed));
    assert.ok(await page.evaluate(() => document.querySelectorAll('[data-xmc-bgfix]').length) <= 4, 'the theme’s own colours are not taken for X’s and marked over and over');
    // switched off: the marks go with it
    await page.evaluate(() => { window.__xmc.settings.themeNative = false; XMCSite.apply(window.__xmc.settings); });
    await page.waitForFunction(() => !document.querySelector('[data-xmc-fix], [data-xmc-bgfix], [data-xmc-ph]'), null, { timeout: 3000 });
  });
}, 90000);

browserTest('the theme on X’s own search page: the new X’s header (its backing layer and search box, from a stylesheet the page cannot read) takes the theme’s colour', async (e) => {
  const h = await e.open('/user/status/90001/', { settings: { v: 11, hintSeen: true, theme: 'catppuccin-mocha' } });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForFunction(() => window.__xmc && document.getElementById('xmc-xtheme-css'));
    await page.evaluate(() => new Promise((ok) => {
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = location.href.replace(/\/\/127\.0\.0\.1/, '//localhost').replace(/(:\d+).*$/, '$1/xcss/newx.css'); l.onload = ok; l.onerror = ok; document.head.append(l);
      const main = document.querySelector('main') || document.getElementById('react-root').appendChild(document.createElement('main'));
      main.style.cssText = 'position: fixed; top: 0; left: 320px; width: 600px; z-index: 5;'; // (in view: only what is on screen is looked at)
      const hd = document.createElement('header'); hd.id = 'n-head'; hd.className = 'x-page-header-surface'; hd.setAttribute('data-page-header', '');
      hd.innerHTML = '<div id="n-box" class="bg-primary" style="height:40px;width:300px">india</div><div role="tablist"><a role="tab">Top</a><a role="tab">Latest</a></div>';
      main.prepend(hd);
    }));
    const css = await page.evaluate(() => [...document.styleSheets].some((s) => /newx\.css/.test(s.href || '') && (() => { try { return !s.cssRules; } catch { return true; } })()));
    assert.ok(css, 'the stylesheet cannot be read by the page, as X’s own cannot');
    await page.waitForFunction(() => getComputedStyle(document.getElementById('n-box')).backgroundColor !== 'rgb(0, 0, 0)' && getComputedStyle(document.getElementById('n-head'), '::before').backgroundColor !== 'rgb(0, 0, 0)', null, { timeout: 8000 })
      .catch(async () => assert.fail('still X’s black: ' + await page.evaluate(() => getComputedStyle(document.getElementById('n-box')).backgroundColor + ' / ' + getComputedStyle(document.getElementById('n-head'), '::before').backgroundColor + ' ' + JSON.stringify(document.getElementById('n-box').getBoundingClientRect()) + ' ' + document.getElementById('n-head').parentElement.parentElement.id + ' marks=' + document.querySelectorAll('[data-xmc-bgfix],[data-xmc-bgfixb]').length)));
    const g = await page.evaluate(() => [getComputedStyle(document.getElementById('n-box')).backgroundColor, getComputedStyle(document.getElementById('n-head'), '::before').backgroundColor]);
    assert.deepEqual(g, ['rgb(30, 30, 46)', 'rgb(30, 30, 46)'], 'the theme’s page colour');
  });
}, 60000);

browserTest('a colour theme on X’s own pages that leaves its text unreadable switches itself off, says so, and says which rules (and a page that reads fine is left alone)', async (e) => {
  const bad = await e.open('/user/status/90001/', { settings: { v: 11, hintSeen: true, theme: 'catppuccin-mocha' } });
  await checked(bad, async () => {
    const { page } = bad;
    await page.waitForFunction(() => window.__xmc && document.getElementById('react-native-stylesheet') && document.getElementById('xmc-xtheme-css'));
    // a page that reads fine: after a few checks the theme is still there
    await page.waitForTimeout(6500);
    assert.equal(await page.evaluate(() => !!document.getElementById('xmc-xtheme-css') && !JSON.parse(window.__xmc.diagnostics()).xTheme.tripped), true, 'not switched off on a page that can be read');
    const rep = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).xTheme.read);
    assert.ok(rep && rep.n >= 1 && rep.low === 0, 'the sample was read: ' + JSON.stringify(rep));
    // now text in the page’s own colour (what the mistake looked like), with the repair that would mend it switched off
    await page.evaluate(() => {
      XMCSite.setRepair(false);
      document.body.style.backgroundColor = 'rgb(0, 0, 0)';
      const sheet = document.getElementById('react-native-stylesheet').sheet;
      sheet.insertRule('.r-u-text{color:rgba(0,0,0,1.00)}', sheet.cssRules.length); // (X’s black base: the theme’s background colour)
      const box = document.getElementById('react-root');
      for (let i = 0; i < 60; i++) { const d = document.createElement('div'); d.className = 'r-u-text'; d.textContent = 'text ' + i; box.prepend(d); } // (first in the page: the sample takes the first of each part)
    });
    await page.waitForFunction(() => !document.getElementById('xmc-xtheme-css'), null, { timeout: 15000 });
    const t = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).xTheme);
    assert.ok(t.tripped && t.tripped.low >= 5, 'it says it switched off: ' + JSON.stringify(t.tripped && { n: t.tripped.n, low: t.tripped.low }));
    assert.ok(t.tripped.samples.some((s) => /r-u-text/.test(s.cls) && s.rules.some((r) => /r-u-text/.test(r))), 'and which rules were on the element: ' + JSON.stringify(t.tripped.samples.slice(0, 1)));
    await page.waitForFunction(() => /unreadable/.test((document.querySelector('#xmc-toast') || {}).textContent || ''), null, { timeout: 8000 });
    assert.ok(await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).trace.some((r) => r[1] === 'xtheme-off')), 'and the trace has it');
  });
}, 120000);

browserTest('a colour theme on X\u2019s own pages: the rules of X\u2019s stylesheet that have X\u2019s colours are repeated in the theme\u2019s, new ones as X adds them, and it goes away when it is switched off', async (e) => {
  const make = async (page, look) => page.evaluate((lk) => {
    const dark = lk === 'dark';
    document.body.style.backgroundColor = dark ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)';
    const sheet = document.getElementById('react-native-stylesheet').sheet;
    const add = (r) => sheet.insertRule(r, sheet.cssRules.length);
    add(`.r-t-bg{background-color:${dark ? 'rgba(0,0,0,1.00)' : 'rgba(255,255,255,1.00)'}}`);
    add(`.r-t-fg{color:${dark ? 'rgba(231,233,234,1.00)' : 'rgba(15,20,25,1.00)'}}`);
    add(`.r-t-line{border-bottom:1px solid ${dark ? 'rgba(47,51,54,1.00)' : 'rgba(239,243,244,1.00)'}}`);
    add(`@media (min-width: 1px){.r-t-m{color:${dark ? 'rgba(113,118,123,1.00)' : 'rgba(83,100,113,1.00)'}}}`);
    add('.r-t-odd{color:rgba(12,200,40,1.00)}');
    for (const c of ['bg', 'fg', 'line', 'm', 'odd']) { const d = document.createElement('div'); d.className = 'r-t-' + c; d.textContent = c; d.id = 't-' + c; document.body.append(d); }
  }, look);
  const colours = (page) => page.evaluate(() => { const g = (id, p) => getComputedStyle(document.getElementById(id))[p]; return { bg: g('t-bg', 'backgroundColor'), fg: g('t-fg', 'color'), line: g('t-line', 'borderBottomColor'), m: g('t-m', 'color'), odd: g('t-odd', 'color'), body: getComputedStyle(document.body).backgroundColor, scheme: getComputedStyle(document.documentElement).colorScheme }; });
  // X\u2019s black look, in Catppuccin Mocha
  const dark = await e.open('/user/status/90001/', { settings: { v: 11, hintSeen: true, theme: 'catppuccin-mocha' } });
  await checked(dark, async () => {
    const { page } = dark;
    await page.waitForFunction(() => window.__xmc && document.getElementById('react-native-stylesheet'));
    await make(page, 'dark');
    await page.waitForFunction(() => getComputedStyle(document.getElementById('t-bg')).backgroundColor === 'rgb(30, 30, 46)', null, { timeout: 5000 });
    assert.deepEqual(await colours(page), { bg: 'rgb(30, 30, 46)', fg: 'rgb(205, 214, 244)', line: 'rgb(69, 71, 90)', m: 'rgb(166, 173, 200)', odd: 'rgb(12, 200, 40)', body: 'rgb(30, 30, 46)', scheme: 'dark' }, 'X\u2019s colours are the theme\u2019s, a colour that is not X\u2019s is left, the body follows');
    // X draws something new and adds its rule: the repeat follows
    await page.evaluate(() => { const sheet = document.getElementById('react-native-stylesheet').sheet; sheet.insertRule('.r-t-late{color:rgba(231,233,234,1.00)}', 0); const d = document.createElement('div'); d.className = 'r-t-late'; d.id = 't-late'; document.body.append(d); });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('t-late')).color === 'rgb(205, 214, 244)', null, { timeout: 5000 });
    const rep = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).xTheme);
    assert.equal(rep.look, 'dark'); assert.equal(rep.theme, 'catppuccin-mocha'); assert.ok(rep.rules >= 5, 'rules repeated: ' + rep.rules);
    assert.ok(rep.unmapped.some((u) => /^rgb\(12,200,40\)/.test(u)), 'what it left is listed: ' + JSON.stringify(rep.unmapped));
    assert.equal(await page.evaluate(() => localStorage.getItem('xmcThemeBg')), '#1e1e2e dark', 'the page colour is kept for the next load (hook.js paints it from the first moment)');
    // switched off: X\u2019s own colours again
    await page.evaluate(() => { window.__xmc.settings.themeNative = false; XMCSite.apply(window.__xmc.settings); });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('t-bg')).backgroundColor === 'rgb(0, 0, 0)', null, { timeout: 3000 });
    assert.equal(await page.evaluate(() => !!document.getElementById('xmc-xtheme-css')), false);
  });
  // X\u2019s white look, in Catppuccin Latte
  const light = await e.open('/user/status/90001/', { settings: { v: 11, hintSeen: true, theme: 'catppuccin-latte' } });
  await checked(light, async () => {
    const { page } = light;
    await page.waitForFunction(() => window.__xmc && document.getElementById('react-native-stylesheet'));
    await make(page, 'light');
    await page.waitForFunction(() => getComputedStyle(document.getElementById('t-bg')).backgroundColor === 'rgb(239, 241, 245)', null, { timeout: 5000 });
    const c = await colours(page);
    assert.equal(c.fg, 'rgb(76, 79, 105)', 'X\u2019s dark text is the theme\u2019s text'); assert.equal(c.scheme, 'light');
  });
  // a note left by an earlier theme paints the page at once (hook.js), and is taken away when there is no theme now
  const stale = await e.open('/user/status/90001/', { settings: { v: 11, hintSeen: true }, init: () => { try { localStorage.setItem('xmcThemeBg', '#112233 dark'); } catch { /* none */ } window.__earlyAtStart = false; new MutationObserver((recs) => { for (const r of recs) for (const n of r.addedNodes) if (n.id === 'xmc-early-bg') window.__earlyAtStart = true; }).observe(document, { childList: true, subtree: true }); } });
  await checked(stale, async () => {
    const { page } = stale;
    await page.waitForFunction(() => window.__xmc);
    assert.equal(await page.evaluate(() => window.__earlyAtStart), true, 'hook.js painted the page colour');
    await page.waitForFunction(() => !document.getElementById('xmc-early-bg') && localStorage.getItem('xmcThemeBg') === null, null, { timeout: 4000 });
  });
  // no theme: nothing is added
  const none = await e.open('/user/status/90001/', { settings: { v: 11, hintSeen: true } });
  await checked(none, async () => {
    const { page } = none;
    await page.waitForFunction(() => window.__xmc && document.getElementById('react-native-stylesheet'));
    await make(page, 'dark');
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => !!document.getElementById('xmc-xtheme-css')), false, 'X\u2019s own colours: no sheet of ours');
    assert.equal((await colours(page)).bg, 'rgb(0, 0, 0)');
  });
}, 90000);

browserTest('a view that shows some of what has loaded: the spinner says how many match, stays (in half a screen of room) while X may have more, and the end note says how many', async () => {
  const few = await setup({ pages: 6, sensEvery: 9 }); // (a post in nine is marked; a few pages, then X has no more)
  if (!few) return;
  try {
    const h = await few.open('/home/', { width: 2000, height: 1000, settings: { v: 11, hintSeen: true, cols: 3, nsfwView: true, filter: 'nsfw', seen: 'off' }, init: () => { window.__delay = 500; } });
    await checked(h, async () => {
      const { page } = h;
      await page.waitForFunction(() => /Loading more\.\.\. \d+ of \d+ match/.test((document.querySelector('.xmc-loader') || {}).textContent || '') && !document.querySelector('.xmc-loader').hidden, null, { timeout: 30000 });
      // the gap between an answer and the next request: the spinner stays (and goes after a few seconds with nothing asked)
      await page.evaluate(() => { const st = window.__xmc.state; st.proxyUntil = Date.now() + 120000; st.waitingPage = false; st.loaderAt = Date.now(); });
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => document.querySelector('.xmc-loader').hidden), false, 'still there just after the last request');
      await page.waitForTimeout(3500); // (past the gap: nothing is being asked, and X may still have more)
      const kept = await page.evaluate(() => { const l = document.querySelector('.xmc-loader'); return { hidden: l.hidden, h: l.getBoundingClientRect().height, text: l.textContent, half: innerHeight / 2 }; });
      assert.ok(!kept.hidden && kept.h >= kept.half - 2 && /Loading more/.test(kept.text), 'the end keeps half a screen with Loading more in it: ' + JSON.stringify(kept));
      // X has no more (the stand-in takes four unanswered nudges and half a minute to say so; say it now)
      await page.evaluate(() => { const x = window.__xmc, f = x.state.feeds.get(x.view.feedKey); x.state.proxyUntil = 0; f.exhausted = true; x.view.upto = f.items.length; });
      await page.waitForFunction(() => [...document.querySelectorAll('.xmc-end')].some((e) => !e.hidden && /That\u2019s everything X has sent \(\d+ of \d+ match\)\./.test(e.textContent)), null, { timeout: 8000 });
      assert.equal(await page.evaluate(() => document.querySelector('.xmc-loader').hidden), true, 'and the room goes once X has no more');
    });
  } finally { await few.teardown(); }
}, 120000);

browserTest('NSFW only with nothing marked: it says how many posts it looked at, not just that nothing is there', async () => {
  const none = await setup({ pages: 3, sensEvery: 1000000 });
  if (!none) return;
  try {
    const h = await none.open('/home/', { width: 1700, height: 900, settings: { v: 11, hintSeen: true, cols: 2, nsfwView: true, filter: 'nsfw', seen: 'off' } });
    await checked(h, async () => {
      await h.page.waitForFunction(() => /marked none of the \d+ posts loaded so far as sensitive\./.test((document.querySelector('.xmc-status') || {}).textContent || ''), null, { timeout: 40000 });
    });
  } finally { await none.teardown(); }
}, 90000);

browserTest('a sensitive picture is blurred from a small copy of itself (no filter to work out for every frame), a clip under the blur is not played, and showing or revealing undoes both', async () => {
  const sens = await setup({ pages: 6, sensEvery: 1 });
  if (!sens) return;
  try {
    const h = await sens.open('/home/', { width: 1500, height: 1000, settings: { v: 11, hintSeen: true, cols: 3, nsfw: 'blur', seen: 'off' }, init: () => { HTMLMediaElement.prototype.play = function () { this.__plays = (this.__plays || 0) + 1; return Promise.resolve(); }; } });
    await checked(h, async () => {
      const { page } = h;
      await page.waitForFunction(() => document.querySelectorAll('.xmc-media.sensitive.xmc-pre').length >= 4 && !!document.querySelector('.xmc-media.sensitive video[data-gif]'), null, { timeout: 30000 });
      const look = () => page.evaluate(() => {
        const box = document.querySelector('.xmc-media.sensitive.xmc-pre:has(img)'), img = box.querySelector('img'), c = box.querySelector('.xmc-bl');
        return { canvas: getComputedStyle(c).display, w: c.width, h: c.height, imgOpacity: getComputedStyle(img).opacity, filter: getComputedStyle(img).filter, hidden: c.getAttribute('aria-hidden') };
      });
      const blurred = await look();
      assert.equal(blurred.canvas, 'block', 'the small copy is what shows');
      assert.ok(blurred.w >= 8 && blurred.w <= 64 && blurred.h >= 8, 'and it is small: ' + blurred.w + 'x' + blurred.h);
      assert.equal(blurred.imgOpacity, '0', 'the picture itself is not shown');
      assert.equal(blurred.filter, 'none', 'and has no filter to work out');
      assert.equal(blurred.hidden, 'true', 'it says nothing to a screen reader');
      // a GIF under the blur: in view, and not played
      await page.evaluate(() => document.querySelector('.xmc-media.sensitive video[data-gif]').scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(1500);
      assert.equal(await page.evaluate(() => document.querySelector('.xmc-media.sensitive video[data-gif]').__plays || 0), 0, 'a clip under the blur is not played');
      // one click on its notice: the picture is there, the copy is not, and the clip plays
      await page.evaluate(() => document.querySelector('.xmc-media.sensitive:has(video[data-gif])').id = 'xmc-test-gifbox');
      await page.locator('#xmc-test-gifbox .xmc-reveal').click();
      await page.waitForFunction(() => document.querySelector('#xmc-test-gifbox video').__plays >= 1, null, { timeout: 5000 });
      assert.equal(await page.evaluate(() => { const b = document.getElementById('xmc-test-gifbox'); return [getComputedStyle(b.querySelector('.xmc-bl')).display, getComputedStyle(b.querySelector('video')).opacity].join(' '); }), 'none 1', 'revealed: the copy is gone, the clip is shown');
      // the top-bar button to Show: every picture is itself, and clips play
      await page.locator('.xmc-nsfw').click();
      await page.waitForFunction(() => document.documentElement.classList.contains('xmc-nsfw-show'), null, { timeout: 3000 });
      const shown = await look();
      assert.equal(shown.canvas, 'none', 'shown: no copy');
      assert.equal(shown.imgOpacity, '1', 'shown: the picture');
    });
  } finally { await sens.teardown(); }
}, 90000);

browserTest('a timeline recorded from real X (test/fixtures/real) is drawn: posts, a quote, a video, a long note, no script errors of ours', async (e) => {
  const sample = require('../fixtures/real/multi-column-for-x-sample-2026-10-09.json');
  const h = await e.open('/home/', { width: 2000, height: 1000, routes: async (ctx) => {
    await ctx.route(/\/i\/api\/graphql\/[^/]+\/Home(Latest)?Timeline/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(sample.ops.HomeTimeline.json) }));
  } });
  try {
    const { page } = h;
    await e.ready(page, 8);
    await page.waitForTimeout(1500);
    const r = await page.evaluate(() => ({ cards: window.__xmc.view.cards.length, failed: window.__xmc.state.failed, quotes: document.querySelectorAll('.xmc-card .xmc-quote').length, videos: document.querySelectorAll('.xmc-card video').length, nameless: [...document.querySelectorAll('.xmc-card')].filter((c) => !c.querySelector('.xmc-name, .xmc-user, a[href^="/"]')).length }));
    assert.ok(r.cards >= 8, 'cards drawn from the recorded posts: ' + r.cards);
    assert.equal(r.failed, '', 'the columns did not give up');
    assert.ok(r.quotes >= 1 && r.videos >= 1, 'a quote and a video among them: ' + JSON.stringify(r));
    assert.equal(r.nameless, 0, 'every card has its author');
  } finally { await h.close(); }
  assert.deepEqual(h.errors.filter((m) => !/ents is not iterable/.test(m)), [], 'errors of ours (the stand-in page itself cannot read a real response: its own error is left out)');
});

browserTest('Followers you know: they are people you follow already, so there is no "You don’t follow back" choice and no Following mark on each', async (e) => {
  const h = await e.open('/user1/followers_you_follow/', { width: 2000, height: 1000, settings: { v: 11, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page, 6);
    await page.waitForSelector('.xmc-person', { timeout: 8000 });
    await page.waitForFunction(() => !document.querySelector('.xmc-bar3').hidden, null, { timeout: 8000 }); // (the search row is up)
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.xmc-bar3 .xmc-fchip')].some((c) => !c.hidden && /follow back/i.test(c.textContent))), false, 'no follow-back choice');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.xmc-person .xmc-pmark')].some((m) => m.textContent === 'Following')), false, 'no Following mark: all of them are');
  });
  const f = await e.open('/user1/followers/', { width: 2000, height: 1000, settings: { v: 11, hintSeen: true } });
  await checked(f, async () => {
    const { page } = f;
    await e.ready(page, 6);
    await page.waitForFunction(() => [...document.querySelectorAll('.xmc-bar3 .xmc-fchip')].some((c) => !c.hidden && /follow back/i.test(c.textContent)), null, { timeout: 8000 });
  });
}, 90000);

browserTest('Followers: the people are cards in columns (name, handle, what the page says about the follow, the bio), there is no Show menu, a search narrows by name and bio, "You don’t follow back" keeps those you do not follow, a press opens the profile, and the post keys leave a person alone', async (e) => {
  const h = await e.open('/user1/followers/', { width: 2000, height: 1000, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page, 16);
    await page.waitForFunction(() => document.querySelectorAll('.xmc-person').length >= 20 && !document.querySelector('.xmc-bar3').hidden, null, { timeout: 8000 });
    assert.ok((await page.locator('.xmc-col').count()) >= 4, 'a person is a small card: more columns across');
    assert.equal(await page.locator('.xmc-showbtn:not([hidden])').count(), 0, 'no kinds of post to show');
    const first = await page.locator('.xmc-person').first().innerText();
    assert.match(first, /Person 1\b/); assert.match(first, /@person1/); assert.match(first, /Bio of person 1/);
    assert.doesNotMatch(await page.locator('.xmc-col').first().innerText(), /Follows you/, 'on Followers they all do: it is not said');
    assert.match(await page.locator('.xmc-person', { hasText: /@person3(?!\d)/ }).innerText(), /Following/, 'a follow back is marked');
    assert.deepEqual(await page.locator('.xmc-bar3 .xmc-fkind:not([hidden])').allInnerTexts(), ['You don’t follow back'], 'the one choice');
    assert.equal(await page.locator('.xmc-fchips > *').count(), 0, 'no chip for each person');
    // search: the bio and the name
    await page.fill('.xmc-find', 'person7');
    await page.waitForFunction(() => window.__xmc.view.cards.length === 1, null, { timeout: 5000 });
    assert.match(await page.locator('.xmc-person').first().innerText(), /Person 7\n/);
    assert.match(await page.locator('.xmc-fstatus').innerText(), /^1 of \d+ people match/);
    assert.equal(await page.locator('.xmc-fbtn', { hasText: 'Read more people' }).count(), 1);
    await page.fill('.xmc-find', 'herons');
    await page.waitForFunction(() => window.__xmc.view.cards.length >= 2 && window.__xmc.view.cards.every((t) => /herons/.test(t.bio)), null, { timeout: 5000 });
    await page.fill('.xmc-find', '');
    await page.waitForFunction(() => window.__xmc.view.cards.length >= 40, null, { timeout: 5000 });
    // the ones you do not follow back
    await page.locator('.xmc-fkind', { hasText: 'You don’t follow back' }).click();
    await page.waitForFunction(() => window.__xmc.view.cards.length > 0 && window.__xmc.view.cards.every((t) => t.author.following === false), null, { timeout: 5000 });
    assert.equal(await page.locator('.xmc-person', { hasText: /@person3(?!\d)/ }).count(), 0);
    await page.waitForTimeout(300);
    await page.locator('.xmc-fkind', { hasText: 'You don’t follow back' }).click();
    await page.waitForFunction(() => window.__xmc.view.cards.some((t) => t.author.following === true), null, { timeout: 5000 });
    // a press opens the profile (a new tab, as a profile link in a card does)
    const opened = h.page.context().waitForEvent('page', { timeout: 6000 });
    await page.locator('.xmc-person', { hasText: /@person2(?!\d)/ }).locator('.xmc-pbio').click();
    const tab = await opened;
    assert.match(tab.url(), /\/person2$/);
    await tab.close();
  });
}, 90000);

browserTest('Following and a List’s members: "Doesn’t follow you back" on Following, the search only on a List; and with the Vim keys the ring moves over people and a post key does nothing to one', async (e) => {
  const f = await e.open('/user1/following/', { width: 2000, height: 1000, settings: vimSettings({ cols: 0 }) });
  await checked(f, async () => {
    const { page } = f;
    await e.ready(page, 16);
    await page.waitForFunction(() => document.querySelectorAll('.xmc-person').length >= 20 && !document.querySelector('.xmc-bar3').hidden, null, { timeout: 8000 });
    assert.deepEqual(await page.locator('.xmc-bar3 .xmc-fkind:not([hidden])').allInnerTexts(), ['Doesn’t follow you back']);
    assert.doesNotMatch(await page.locator('.xmc-col').first().innerText(), /\bFollowing\b/, 'on Following you follow all of them: it is not said');
    assert.match(await page.locator('.xmc-person', { hasText: /@person2(?!\d)/ }).innerText(), /Follows you/);
    await page.locator('.xmc-fkind', { hasText: 'Doesn’t follow you back' }).click();
    await page.waitForFunction(() => window.__xmc.view.cards.length > 0 && window.__xmc.view.cards.every((t) => t.followedBy === false), null, { timeout: 5000 });
    await page.locator('.xmc-fkind', { hasText: 'Doesn’t follow you back' }).click();
    // the ring moves over people; a post key does nothing and nothing is wrong
    const n0 = await page.evaluate(() => Array.from(window.__actions || []).length);
    await page.mouse.move(60, 400);
    await page.keyboard.press('s');
    assert.equal(await ringCount(page), 1);
    await page.keyboard.press('s');
    await page.keyboard.press('f'); await page.keyboard.press('b'); await page.keyboard.press('t');
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => Array.from(window.__actions || []).length), n0, 'a person is not liked, bookmarked or reposted');
    assert.equal(await page.locator('.xmc-view').count(), 0, 'and has no panel');
  });
  const l = await e.open('/i/lists/123/members/', { width: 2000, height: 1000, settings: { v: 10, hintSeen: true } });
  await checked(l, async () => {
    const { page } = l;
    await e.ready(page, 16);
    await page.waitForFunction(() => document.querySelectorAll('.xmc-person').length >= 20 && !document.querySelector('.xmc-bar3').hidden, null, { timeout: 8000 });
    assert.equal(await page.locator('.xmc-find').isVisible(), true, 'the search is there');
    assert.equal(await page.locator('.xmc-bar3 .xmc-fkind:not([hidden])').count(), 0, 'a List has no “back”');
    assert.match(await page.locator('.xmc-person', { hasText: /@person3(?!\d)/ }).innerText(), /Following/);
  });
}, 90000);

browserTest('the new X, menu folded: the More button\u2019s name and the account\u2019s name and handle fold away with the others', async (e) => {
  const h = await e.open('/home/?newx=1', { width: 1600, height: 850, settings: { v: 10, hintSeen: true, leftPanel: 'rail' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-rail') && document.querySelector('[data-xmc-bar="nav"]') && document.querySelector('[data-xmc-bar="nav"]').dataset.xmcStyle !== undefined, null, { timeout: 8000 });
    await page.waitForTimeout(1500);
    const seen = await page.evaluate(() => ['newx-more', 'newx-acctname', 'newx-acctdots'].map((id) => { const el = document.getElementById(id), r = el.getBoundingClientRect(), cs = getComputedStyle(el); return id + ':' + (r.width > 1 && r.height > 1 && Number(cs.opacity) > 0.05 ? 'showing' : 'gone'); }));
    assert.deepEqual(seen, ['newx-more:gone', 'newx-acctname:gone', 'newx-acctdots:gone']);
    assert.equal(await page.evaluate(() => { const img = document.querySelector('[data-xmc-acct] img'); return !!img && img.getBoundingClientRect().width > 1; }), true, 'the avatar stays');
  });
}, 60000);

browserTest('the new X\u2019s posts (no test ids, buttons named by aria-label and aria-pressed): like, bookmark, repost and a comment\u2019s like press X\u2019s own buttons', async (e) => {
  const h = await e.open('/home/?newx=1', { width: 1600, height: 900, settings: { v: 10, hintSeen: true, commentsIn: 'card' } });
  await checked(h, async () => {
    const { page } = h;
    assert.ok(await page.evaluate(() => !!document.querySelector('div[role="article"][data-href] > article[role="none"]') && !document.querySelector('[data-testid="like"], [data-testid="cellInnerDiv"]')), 'the stand-in\u2019s posts are the new X\u2019s');
    await e.ready(page);
    // what the extension looks for on X's page is all there (diagnostics' probe, every 5 s)
    await page.waitForFunction(() => { const p = JSON.parse(window.__xmc.diagnostics()).features.probe; return p && p.xPosts > 0; }, null, { timeout: 12000 });
    const p = JSON.parse(await page.evaluate(() => window.__xmc.diagnostics())).features.probe;
    assert.deepEqual({ like: p.like, repost: p.repost, bookmark: p.bookmark, reply: p.reply, text: p.text, timeLink: p.timeLink }, { like: true, repost: true, bookmark: true, reply: true, text: true, timeLink: true });
    assert.equal(await page.evaluate(() => document.querySelectorAll('[role="group"][aria-label="Video"] [data-testid]').length), 0, 'a video player\u2019s buttons are not the row\u2019s');
    assert.ok(await page.evaluate(() => document.querySelectorAll('[role="group"][aria-label="Video"]').length > 0), 'the stand-in has video players');
    const id = await page.evaluate(() => window.__xmc.view.cards.find((t) => t.el && t.el.isConnected && !t.isRepost).id);
    const press = (act) => page.evaluate(([i, a]) => window.__xmc.view.cards.find((t) => t.id === i).el.querySelector(`.xmc-actions [data-act="${a}"]`).click(), [id, act]);
    const on = (act) => page.evaluate(([i, a]) => window.__xmc.view.cards.find((t) => t.id === i).el.querySelector(`.xmc-actions [data-act="${a}"]`).classList.contains('on'), [id, act]);
    await press('like');
    await page.waitForFunction((i) => (window.__actions || []).includes('liked:' + i), id, { timeout: 15000 });
    assert.equal(await on('like'), true, 'the heart shows it');
    await page.waitForFunction((i) => { const a = document.querySelector('div[role="article"][data-href$="/' + i + '"] button[aria-pressed][aria-label$="Liked"]'); return !!a; }, id, { timeout: 4000 });
    await press('like'); // and back: X now says "Liked", so the extension must press it as the unlike button
    await page.waitForFunction((i) => (window.__actions || []).filter((x) => x === 'liked:' + i).length === 2, id, { timeout: 15000 });
    assert.equal(await on('like'), false, 'unliked');
    await press('bookmark');
    await page.waitForFunction((i) => (window.__actions || []).includes('bm:' + i), id, { timeout: 15000 });
    await page.evaluate(() => { window.__rtSeen = []; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.id === 'newx-rtmenu') window.__rtSeen.push(getComputedStyle(n).opacity); }).observe(document.body, { childList: true }); });
    await press('repost');
    await page.locator('.xmc-menu button', { hasText: /^Repost$/ }).click();
    await page.waitForFunction((i) => (window.__actions || []).includes('rt:' + i), id, { timeout: 15000 });
    assert.equal(await page.evaluate(() => document.querySelectorAll('#newx-rtmenu').length), 0, 'X\u2019s menu was answered');
    assert.deepEqual(await page.evaluate(() => window.__rtSeen), ['0'], 'X\u2019s menu (a Base UI portal at the end of <body>) did not show while it was pressed for us');
    assert.equal(await on('repost'), true, 'reposted');
    // a comment's like: X's hidden page goes to the post and presses the comment's own button there
    await page.evaluate((i) => window.__xmc.view.cards.find((t) => t.id === i).el.querySelector('.xmc-actions [data-act="reply"]').click(), id);
    await page.waitForSelector('.xmc-replies .xmc-ritem', { timeout: 20000 });
    const cid = await page.evaluate((i) => window.__xmc.state.details.get(i).replies[0].id, id);
    await page.waitForFunction(() => location.pathname === '/home/', null, { timeout: 8000 });
    await page.locator('.xmc-replies .xmc-rlike').first().click();
    await page.waitForFunction((c) => (window.__actions || []).includes('liked:' + c), cid, { timeout: 15000 });
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-acting') && location.pathname === '/home/', null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => (window.__actions || []).filter((x) => /^viewmedia:/.test(x)).length), 0, 'no video was opened instead');
  });
}, 90000);

browserTest('Back closes the post even with an old panel entry under it: Esc then another post at once (seen on real X: the leftover entry was taken for the open post’s, and Back did nothing), and an entry left by an older version', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const open = (k) => page.evaluate((i) => window.__xmc.view.cards.filter((t) => t.el && t.el.isConnected)[i].el.querySelector('.xmc-text').click(), k);
    const isOpen = () => page.evaluate(() => !!window.__xmc.postView);
    await open(0); await page.waitForFunction(() => !!window.__xmc.postView, null, { timeout: 5000 }); await page.waitForTimeout(400);
    await page.keyboard.press('Escape'); await page.waitForFunction(() => !window.__xmc.postView, null, { timeout: 5000 });
    await page.waitForTimeout(150);
    await open(1); await page.waitForFunction(() => !!window.__xmc.postView, null, { timeout: 5000 }); await page.waitForFunction(() => !window.__xmc.state.peek && history.state && history.state.xmcView, null, { timeout: 15000 }); await page.waitForTimeout(1600); // (its comments in, X's side quiet: as on real X, where Back then did nothing)
    await page.goBack(); await page.waitForTimeout(800);
    assert.equal(await isOpen(), false, 'Back closed the second post');
    assert.equal(await page.evaluate(() => location.pathname), '/home/', 'still on Home');
    // an entry an older version left (its mark was just `true`), under a post opened now
    await page.waitForTimeout(4500); // (quiet: leftovers are tidied away)
    await page.evaluate(() => history.pushState({ xmcView: true }, '', location.href));
    await open(2); await page.waitForFunction(() => !!window.__xmc.postView, null, { timeout: 5000 }); await page.waitForFunction(() => !window.__xmc.state.peek && history.state && history.state.xmcView, null, { timeout: 15000 }); await page.waitForTimeout(1600); // (its comments in, X's side quiet: as on real X, where Back then did nothing)
    await page.goBack(); await page.waitForTimeout(800);
    assert.equal(await isOpen(), false, 'Back closed it over the old entry too');
  });
}, 60000);

browserTest('when X folds its menu to icons, the Columns button turns round at once, under the round Post button, and back again when it unfolds', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, keysHintSeen: true, leftPanel: 'full' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const geo = () => page.evaluate(() => { const p = document.getElementById('xmc-pill').getBoundingClientRect(), b = document.querySelector('[data-testid="SideNav_NewTweet_Button"]').getBoundingClientRect(); return { pw: Math.round(p.width), pc: Math.round(p.left + p.width / 2), bw: Math.round(b.width), bc: Math.round(b.left + b.width / 2) }; });
    const wide = await geo();
    assert.equal(wide.pw, wide.bw, 'as wide as Post');
    // X's narrow-window menu: the column shrinks and Post becomes a 50px circle (the stand-in does not do it by itself)
    await page.evaluate(() => { const st = document.createElement('style'); st.id = 'fold'; st.textContent = 'header[role=banner], header[role=banner] nav { width: 68px !important; max-width: 68px !important; overflow: hidden !important; } [data-testid=SideNav_NewTweet_Button] { width: 50px !important; min-width: 0 !important; }'; document.head.append(st); });
    await page.waitForTimeout(120); // (well under a tick's turn)
    const folded = await geo();
    assert.ok(folded.pw <= 52, 'round: ' + folded.pw + 'px wide');
    assert.ok(Math.abs(folded.pc - folded.bc) <= 2, 'under Post: ' + folded.pc + ' vs ' + folded.bc);
    await page.evaluate(() => document.getElementById('fold').remove());
    await page.waitForTimeout(120);
    const back = await geo();
    assert.equal(back.pw, back.bw, 'full width again');
    assert.ok(Math.abs(back.pc - back.bc) <= 2, 'lined up again');
  });
}, 60000);

browserTest('the like, repost and save buttons show in the name line when you point at a post: the card is shorter, nothing moves, they work, the keyboard and open comments show them, and Always puts them back below', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, keysHintSeen: true, commentsIn: 'card' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const id = await page.evaluate(() => window.__xmc.view.cards.find((t) => t.el && !t.media.length && !t.quoted && !t.card && !t.state.liked).id);
    const card = page.locator('.xmc-card').filter({ has: page.locator('a.xmc-time[href$="/' + id + '"]') }).first();
    const row = card.locator(':scope > .xmc-head > .xmc-actions');
    assert.equal(await row.count(), 1, 'the row is in the name line');
    assert.equal(await card.locator(':scope > .xmc-actions').count(), 0, 'not below');
    await page.mouse.move(5, 890);
    await page.waitForTimeout(200);
    const op = () => row.evaluate((r) => Number(getComputedStyle(r).opacity));
    assert.equal(await op(), 0, 'hidden until you point');
    const before = await card.boundingBox();
    await card.hover({ position: { x: 40, y: 60 } });
    await page.waitForTimeout(250);
    assert.equal(await op(), 1, 'shown when you point');
    const after = await card.boundingBox();
    assert.deepEqual([after.y, after.height], [before.y, before.height], 'nothing moved');
    await row.locator('[data-act="like"]').click();
    await page.waitForFunction((i) => window.__xmc.view.cards.find((t) => t.id === i).state.liked, id, { timeout: 8000 });
    // the keyboard's selection shows them too
    await page.mouse.move(5, 890);
    await page.evaluate((i) => { const t = window.__xmc.view.cards.find((x) => x.id === i); t.el.classList.add('xmc-kcard'); }, id);
    await page.waitForTimeout(200);
    assert.equal(await op(), 1, 'shown on the selected post');
    await page.evaluate((i) => window.__xmc.view.cards.find((x) => x.id === i).el.classList.remove('xmc-kcard'), id);
    // the comments open below the post, and keep the row showing
    await card.hover({ position: { x: 40, y: 60 } });
    await row.locator('[data-act="reply"]').click();
    await page.waitForSelector('.xmc-card > .xmc-replies', { timeout: 20000 });
    await page.mouse.move(5, 890); await page.waitForTimeout(200);
    assert.equal(await card.evaluate((c) => c.lastElementChild.classList.contains('xmc-replies') || c.lastElementChild.previousElementSibling.classList.contains('xmc-replies')), true, 'comments at the bottom');
    assert.equal(await op(), 1, 'the row stays while the comments are open');
    // Always: back below the post, and the card is taller by the row
    const tall = await e.open('/home/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, keysHintSeen: true, actionsRow: 'always' } });
    await e.ready(tall.page);
    const sizes = await tall.page.evaluate((i) => { const c = window.__xmc.view.cards.find((t) => t.id === i).el; return { below: !!c.querySelector(':scope > .xmc-actions'), h: c.getBoundingClientRect().height }; }, id);
    assert.equal(sizes.below, true, 'Always: below the post');
    assert.ok(sizes.h > before.height + 20, 'the pointing card is shorter: ' + before.height + ' vs ' + sizes.h);
    await tall.page.close();
  });
}, 90000);

browserTest('Pins on Bookmarks and a Media tab: one button turns the posts into narrow columns of tiles (words too) and back; a tile opens its post; a Media tab opens in pins unless you had it in columns', async (e) => {
  const h = await e.open('/i/bookmarks/', { width: 2400, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    assert.ok(await page.locator('.xmc-col .xmc-card').count() > 5, 'cards first');
    assert.equal(await page.locator('.xmc-pinsbtn').getAttribute('aria-pressed'), 'false');
    await page.locator('.xmc-pinsbtn').click();
    await page.waitForFunction(() => document.querySelectorAll('.xmc-col .xmc-ptile').length > 10, null, { timeout: 10000 });
    const look = await page.evaluate(() => ({ cols: document.querySelectorAll('.xmc-col').length, w: document.querySelector('.xmc-col').getBoundingClientRect().width, cards: document.querySelectorAll('.xmc-col .xmc-card').length, words: document.querySelectorAll('.xmc-ptile .xmc-pin-words.only').length, colBtn: document.querySelector('.xmc-colbtn, [title^="Columns"]') }));
    assert.ok(look.cols >= 6 && look.w >= 236 && look.w < 320, 'narrow columns: ' + JSON.stringify(look));
    assert.equal(look.cards, 0, 'no cards');
    assert.ok(look.words > 0, 'posts of words are tiles too');
    assert.equal(await page.locator('.xmc-pinsbtn').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('xmc.settings')).savedPins), true, 'remembered');
    await page.locator('.xmc-ptile .xmc-pin-pic').first().click();
    await page.waitForFunction(() => !!window.__xmc.postView, null, { timeout: 8000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !window.__xmc.postView, null, { timeout: 8000 });
    await page.locator('.xmc-pinsbtn').click();
    await page.waitForFunction(() => document.querySelectorAll('.xmc-col .xmc-card').length > 5 && !document.querySelector('.xmc-ptile'), null, { timeout: 10000 });
    // a profile's Media tab: pins to begin with (it was a gallery before), its own choice
    const m = await e.open('/user/media/', { width: 2400, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
    await e.ready(m.page);
    await m.page.waitForFunction(() => document.querySelectorAll('.xmc-col .xmc-ptile').length > 5 && document.getElementById('xmc-root').classList.contains('xmc-pinmode'), null, { timeout: 10000 });
    await m.page.locator('.xmc-pinsbtn').click();
    await m.page.waitForFunction(() => document.querySelectorAll('.xmc-col .xmc-card').length > 3 && !document.querySelector('.xmc-ptile'), null, { timeout: 10000 });
    assert.equal(await m.page.evaluate(() => JSON.parse(localStorage.getItem('xmc.settings')).mediaPins), false);
    await m.page.close();
    // set by an older version: a Media tab in columns stays in columns; Bookmarks as a gallery opens in pins; the old keys go at the next save
    const o = await e.open('/user/media/', { width: 2400, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, mediaGallery: false, savedGallery: true } });
    await e.ready(o.page);
    await o.page.waitForTimeout(800);
    assert.equal(await o.page.locator('.xmc-col .xmc-ptile').count(), 0, 'columns, as it was');
    assert.equal(await o.page.evaluate(() => window.__xmc.settings.savedPins), true, 'the gallery on Bookmarks became pins');
    await o.page.locator('.xmc-pinsbtn').click();
    await o.page.waitForFunction(() => !!document.querySelector('.xmc-col .xmc-ptile'), null, { timeout: 10000 });
    assert.deepEqual(await o.page.evaluate(() => { const s = JSON.parse(localStorage.getItem('xmc.settings')); return ['mediaGallery' in s, 'savedGallery' in s, s.savedPins]; }), [false, false, true], 'the old keys are gone, the choice kept');
    await o.page.close();
  });
}, 120000);

browserTest('Home has the Pins button too, remembered apart from the other pages and kept on every feed tab, and a post opened from a tile leaves the view as it is', async (e) => {
  const h = await e.open('/home/', { width: 2400, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, hideForYou: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    assert.equal(await page.locator('.xmc-pinsbtn').isVisible(), true, 'the button is in the bar on Home');
    await page.locator('.xmc-pinsbtn').click();
    await page.waitForFunction(() => document.querySelectorAll('.xmc-col .xmc-ptile').length > 10 && !document.querySelector('.xmc-col .xmc-card'), null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('xmc.settings')); return [s.homePins, !!s.savedPins, s.mediaPins !== false].join(); }), 'true,false,true', 'Home’s own choice');
    // a tile opens its post (X's side goes to the post's page for its comments): the tiles stay
    await page.locator('.xmc-ptile .xmc-pin-open').nth(3).click();
    await page.waitForFunction(() => !!window.__xmc.postView, null, { timeout: 8000 });
    await page.waitForTimeout(1500);
    assert.ok(await page.locator('.xmc-col .xmc-ptile').count() > 10, 'still pins behind the post');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !window.__xmc.postView, null, { timeout: 8000 });
    assert.ok(await page.locator('.xmc-col .xmc-ptile').count() > 10, 'still pins after');
    // the feed tabs keep it
    await page.locator('.xmc-tabs button:not(.on)').first().click();
    await page.waitForTimeout(2500);
    assert.ok(await page.locator('.xmc-col .xmc-ptile').count() > 3, 'pins on the other feed too');
    await page.locator('.xmc-pinsbtn').click();
    await page.waitForFunction(() => document.querySelectorAll('.xmc-col .xmc-card').length > 5 && !document.querySelector('.xmc-ptile'), null, { timeout: 10000 });
    // a profile's posts have no button
    const p = await e.open('/user7/', { width: 2400, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, homePins: true } });
    await e.ready(p.page);
    assert.equal(await p.page.locator('.xmc-pinsbtn').isVisible(), false, 'no button on a profile’s posts');
    assert.ok(await p.page.locator('.xmc-col .xmc-card').count() > 3, 'cards there');
    await p.page.close();
  });
}, 90000);

browserTest('pressing Pins (or back to columns) keeps the post you were looking at at the top of the screen, not back at the start of the feed', async (e) => {
  const h = await e.open('/home/', { width: 2400, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => window.__xmc.view.cards.length > 30, null, { timeout: 20000 });
    await page.mouse.move(1200, 500);
    for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 500); await page.waitForTimeout(80); }
    await page.waitForTimeout(800);
    const firstSeen = () => page.evaluate(() => { const sc = document.querySelector('.xmc-scroller'), box = sc.getBoundingClientRect(); const t = window.__xmc.view.cards.find((c) => c.el && c.el.isConnected && c.el.getBoundingClientRect().bottom > box.top + 40); return { id: t.id, top: Math.round(t.el.getBoundingClientRect().top - box.top), st: Math.round(sc.scrollTop) }; });
    const before = await firstSeen();
    assert.ok(before.st > 1500, 'scrolled down: ' + before.st);
    await page.locator('.xmc-pinsbtn').click();
    await page.waitForFunction(() => !!document.querySelector('.xmc-col .xmc-ptile'), null, { timeout: 10000 });
    await page.waitForTimeout(300);
    const where = (id) => page.evaluate((i) => { const sc = document.querySelector('.xmc-scroller'), box = sc.getBoundingClientRect(); const t = window.__xmc.view.cards.find((c) => c.id === i); return t && t.el && t.el.isConnected ? Math.round(t.el.getBoundingClientRect().top - box.top) : null; }, id);
    const inPins = await where(before.id);
    assert.ok(inPins !== null && inPins >= 0 && inPins < 200, 'the same post near the top in Pins: ' + inPins);
    const inPinsFirst = await firstSeen(); // (the post at the top now, in Pins)
    await page.locator('.xmc-pinsbtn').click();
    await page.waitForFunction(() => !document.querySelector('.xmc-ptile'), null, { timeout: 10000 });
    await page.waitForTimeout(300);
    const back = await where(inPinsFirst.id);
    assert.ok(back !== null && back >= 0 && back < 200, 'and near the top again in columns: ' + back);
  });
}, 90000);

browserTest('at the end of the feed, the posts that arrive take the placeholders’ place without pulling the view up (seen on real X: 12 to 24 px each time)', async (e) => {
  const h = await e.open('/home/', { width: 2400, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => window.__xmc.view.cards.length > 20, null, { timeout: 20000 });
    await page.route('**/*Timeline*', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue().catch(() => {}); }); // (X takes a moment: the placeholders are up meanwhile)
    await page.evaluate(() => { const sc = document.querySelector('.xmc-scroller'); window.__ups = []; let last = sc.scrollTop; const f = () => { const now = sc.scrollTop; if (now < last - 1 && !window.__wheeling) window.__ups.push([Math.round(last), Math.round(now)]); last = now; if (!window.__stop) requestAnimationFrame(f); }; requestAnimationFrame(f); });
    await page.mouse.move(1200, 500);
    let ghosts = 0;
    for (let round = 0; round < 6; round++) {
      await page.evaluate(() => { const sc = document.querySelector('.xmc-scroller'); sc.scrollTop = sc.scrollHeight; });
      for (let i = 0; i < 25; i++) { await page.waitForTimeout(100); ghosts = Math.max(ghosts, await page.locator('.xmc-ghost').count()); await page.evaluate(() => { const sc = document.querySelector('.xmc-scroller'); sc.scrollTop = sc.scrollHeight; }); }
    }
    await page.evaluate(() => { window.__stop = true; });
    assert.ok(ghosts > 0, 'placeholders came up while posts were on their way');
    assert.deepEqual(await page.evaluate(() => window.__ups), [], 'never pulled up');
  });
}, 120000);

browserTest('a press on a tab in the bar is not lost when X redraws its tabs during it (the buttons are kept, not built again), and the ring moves with the press', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, keysHintSeen: true, hideForYou: false, keepFollowing: false, homeDefault: 'forYou' } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    const xTabs = () => page.evaluate(() => [...document.querySelectorAll('[role="tablist"] [role="tab"]')].filter((x) => !x.closest('#xmc-root')).map((x) => x.getAttribute('aria-selected')));
    await page.waitForFunction(() => document.querySelectorAll('#xmc-root .xmc-tabs button').length === 2, null, { timeout: 8000 });
    assert.deepEqual(await xTabs(), ['true', 'false'], 'For you to begin with');
    const before = await page.evaluateHandle(() => document.querySelectorAll('#xmc-root .xmc-tabs button')[1]);
    const box = await page.locator('#xmc-root .xmc-tabs button').nth(1).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.evaluate(() => { const t = [...document.querySelectorAll('[role="tablist"] [role="tab"]')].filter((x) => !x.closest('#xmc-root'))[0]; const leaf = [...t.querySelectorAll('*')].reverse().find((n) => n.childElementCount === 0 && n.textContent.trim()) || t; leaf.textContent = 'For you!'; }); // (X redrawing its tabs mid-press)
    await page.waitForFunction(() => [...document.querySelectorAll('#xmc-root .xmc-tabs button')].some((b) => b.textContent === 'For you!'), null, { timeout: 5000 });
    await page.mouse.up();
    assert.equal(await page.evaluate((b) => b.isConnected && b.classList.contains('on'), before), true, 'the same button, ringed at once');
    await page.waitForFunction(() => { const x = [...document.querySelectorAll('[role="tablist"] [role="tab"]')].filter((t) => !t.closest('#xmc-root')); return x[1] && x[1].getAttribute('aria-selected') === 'true'; }, null, { timeout: 5000 });
  });
}, 60000);

browserTest('a profile has its own search in the top bar: the words, from that account, on X\u2019s search page', async (e) => {
  const h = await e.open('/user5', { width: 1600, height: 850, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => { const s = document.querySelector('.xmc-psearch'); return s && !s.hidden; }, null, { timeout: 8000 });
    await page.click('.xmc-psbtn');
    await page.fill('.xmc-psq', 'cats and dogs');
    await Promise.all([page.waitForURL(/\/search\?/, { timeout: 8000 }), page.press('.xmc-psq', 'Enter')]);
    const u = new URL(page.url());
    assert.equal(u.searchParams.get('q'), 'from:user5 cats and dogs');
    assert.equal(u.searchParams.get('f'), 'live');
    await page.waitForFunction(() => document.documentElement.classList.contains('xmc-on'), null, { timeout: 10000 }); // (started from the columns: it opens in columns)
    assert.equal(await page.evaluate(() => sessionStorage.getItem('xmc.searchCols')), null, 'the wish is used once');
    await page.goto(page.url().replace('cats', 'birds')); // (a search of X's own, not from our box: X's page with the pill, as before)
    await page.waitForSelector('#xmc-pill', { state: 'visible', timeout: 8000 });
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('xmc-on')), false, 'another search: X’s own page');
  });
}, 60000);

browserTest('the new X (no header, almost no test ids, data from /graphql/ID/Op): the columns, the Columns button and the pinned menu and sidebar come up', async (e) => {
  const h = await e.open('/home/?newx=1', { width: 1600, height: 850, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    assert.equal(await page.evaluate(() => !!document.querySelector('header[role="banner"]') || !!document.querySelector('[data-testid="SideNav_NewTweet_Button"]:not(#sidebar-compose-post)')), false, 'the stand-in is the new X');
    await e.ready(page);
    await page.waitForFunction(() => {
      const nav = document.querySelector('[data-xmc-bar="nav"]'), sd = document.querySelector('[data-testid="sidebarColumn"]'), pill = document.getElementById('xmc-pill');
      return document.documentElement.classList.contains('xmc-on') && nav && nav.contains(document.querySelector('nav[aria-label="Primary"]')) && nav.dataset.xmcStyle !== undefined && sd && (sd.matches('aside') || sd.querySelector('aside')) && sd.dataset.xmcStyle !== undefined
        && pill && pill.isConnected && pill.previousElementSibling && pill.previousElementSibling.id === 'sidebar-compose-post';
    }, null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()).off), '');
    // X's tab labels are in twice (the shown one and an aria-hidden "invisible" copy): the top bar must say each once
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.xmc-tabs button')].map((b) => b.textContent.replace(/\s*\u25be$/, ''))).then((l) => l.slice(-1)), ['Following']);
    // each menu link has two icons, one at opacity 0: the menu check must not take that for the menu being gone
    await page.waitForTimeout(2500);
    const d = await page.evaluate(() => JSON.parse(window.__xmc.diagnostics()));
    assert.equal(d.panels.menuGone, null, 'menu check: ' + JSON.stringify(d.panels.menuGone));
    // a sticky wrapper in the sidebar that carries an absolute fade (X's search box backdrop) keeps it to its own size
    const fade = await page.evaluate(() => { const f = document.getElementById('newx-fade'), w = f.parentElement; return { h: Math.round(f.getBoundingClientRect().height), pos: getComputedStyle(w).position, side: document.querySelector('[data-testid="sidebarColumn"]').tagName }; });
    assert.equal(fade.side, 'ASIDE', 'the aside is the sidebar, as on real X');
    assert.ok(fade.h < 100, 'the fade stays the height of its box: ' + JSON.stringify(fade));
    await page.click('#xmc-pill'); // and the button still turns them off
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-on'), null, { timeout: 4000 });
  });
}, 60000);

browserTest('the new X: one of its menus (a Base UI portal at the end of <body>) over the pinned menu is not taken for a broken pin', async (e) => {
  const h = await e.open('/home/?newx=1', { width: 1500, height: 850, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(1500);
    await page.evaluate(() => { const p = document.createElement('div'); p.setAttribute('data-base-ui-portal', ''); p.innerHTML = '<div role="presentation" data-base-ui-inert="" style="position:fixed;inset:0;z-index:50"></div>'; document.body.append(p); });
    await page.waitForTimeout(4000);
    const r = await page.evaluate(() => ({ pinned: document.documentElement.classList.contains('xmc-pinnav'), unpins: JSON.parse(window.__xmc.diagnostics()).panels.unpins.nav }));
    assert.deepEqual(r, { pinned: true, unpins: {} }, 'the menu stayed pinned');
  });
});

browserTest('the new X (no #react-root): a colour theme that leaves its text unreadable still switches itself off', async (e) => {
  const bad = await e.open('/user/status/90001/?newx=1', { settings: { v: 11, hintSeen: true, theme: 'catppuccin-mocha' } });
  await checked(bad, async () => {
    const { page } = bad;
    await page.waitForFunction(() => window.__xmc && document.getElementById('xmc-xtheme-css'));
    assert.equal(await page.evaluate(() => !!document.getElementById('react-root')), false, 'the stand-in has no #react-root, as the new X');
    await page.evaluate(() => {
      XMCSite.setRepair(false);
      document.body.style.backgroundColor = 'rgb(0, 0, 0)';
      const sheet = document.getElementById('react-native-stylesheet').sheet;
      sheet.insertRule('.r-u-text{color:rgba(0,0,0,1.00)}', sheet.cssRules.length);
      const box = document.querySelector('main');
      for (let i = 0; i < 60; i++) { const d = document.createElement('div'); d.className = 'r-u-text'; d.textContent = 'text ' + i; box.prepend(d); }
    });
    await page.waitForFunction(() => !document.getElementById('xmc-xtheme-css'), null, { timeout: 15000 });
  });
}, 60000);

browserTest('the new X: a post that came with Grok’s translation is translated at once, with no visit to X’s page; one without still goes the old way', async (e) => {
  const h = await e.open('/home/?newx=1', { width: 1500, height: 850, settings: { v: 10, hintSeen: true, autoTranslate: false } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => window.__xmc.view.cards.some((x) => x.xlate && x.el && x.el.isConnected && x.el.querySelector('.xmc-translate')), null, { timeout: 15000 });
    const id = await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.xlate && x.el && x.el.isConnected && x.el.querySelector('.xmc-translate')); t.el.dataset.xmcPick = '1'; return t.id; });
    const t0 = Date.now();
    await page.evaluate(() => { window.__xl = 0; document.querySelector('.xmc-card[data-xmc-pick] .xmc-translate').click(); });
    await page.waitForSelector('.xmc-xlate:not([hidden])', { timeout: 5000 });
    const ms = Date.now() - t0;
    const r = await page.evaluate(() => ({ text: document.querySelector('.xmc-card[data-xmc-pick] .xmc-xlate:not([hidden]), .xmc-xlate:not([hidden])').textContent, xl: window.__xl, onPost: /\/status\//.test(location.pathname) }));
    assert.match(r.text, new RegExp('Translated from Japanese.*Grok: post ' + id + ' in English'), r.text);
    assert.equal(r.xl, 0, 'X’s own Translate was not pressed');
    assert.equal(r.onPost, false, 'X’s page did not go to the post');
    assert.ok(ms < 2500, 'at once: ' + ms + ' ms');
  });
}, 60000);

browserTest('the new X: a reply (with a picture) goes through its reply box (a dialog with a plain textarea and a Reply button with no test ids), and so does a reply to a comment', async (e) => {
  const h = await e.open('/home/?newx=1', { width: 1500, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await openCard(page, '90000');
    await page.waitForSelector('textarea.xmc-cbox', { timeout: 20000 });
    await chooseFiles(page, [pic('a.png')]);
    await page.locator('.xmc-view textarea.xmc-cbox').fill('hello new x');
    await page.locator('.xmc-view .xmc-csend').click();
    await page.waitForFunction(() => (window.__replies || []).length === 1, null, { timeout: 30000 }).catch(async () => assert.fail('not sent: ' + await page.evaluate(() => (document.getElementById('xmc-toast') || {}).textContent)));
    const sent = await page.evaluate(() => window.__replies[0]);
    assert.equal(sent.to, '90000'); assert.equal(sent.text, 'hello new x');
    assert.deepEqual(sent.files.map((f) => f.split(':')[0]), ['a.png']);
    await page.waitForFunction(() => !document.querySelector('#newx-compose [role="dialog"]'), null, { timeout: 8000 });
    // a comment's own reply
    await page.waitForFunction(() => document.querySelector('.xmc-view .xmc-ritem .xmc-rreply') && [...window.__xmc.state.details.values()].some((d) => d.replies && d.replies.length), null, { timeout: 20000 });
    const to = await page.evaluate(() => [...window.__xmc.state.details.values()].find((d) => d.replies && d.replies.length).replies[0].id);
    await page.locator('.xmc-view .xmc-ritem .xmc-rreply').first().click();
    await page.locator('.xmc-view .xmc-inline textarea').fill('to a comment');
    await page.locator('.xmc-view .xmc-inline .xmc-csend').click();
    await page.waitForFunction(() => (window.__replies || []).length === 2, null, { timeout: 30000 }).catch(async () => assert.fail('comment reply not sent: ' + await page.evaluate(() => (document.getElementById('xmc-toast') || {}).textContent)));
    assert.deepEqual(await page.evaluate(() => window.__replies[1]), { to, text: 'to a comment' });
  });
}, 120000);

browserTest('the new X: bookmark and then straight away un-bookmark, while X’s button still shows the first press, presses it twice and leaves it un-bookmarked (as like does)', async (e) => {
  const h = await e.open('/home/?newx=1', { width: 1600, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { window.__toggleLag = 1500; }); // (X's button shows the change a second and a half late)
    const id = await page.evaluate(() => window.__xmc.view.cards.find((t) => t.el && t.el.isConnected && !t.isRepost && !t.state.bookmarked && !t.state.liked).id);
    const press = (act) => page.evaluate(([i, a]) => window.__xmc.view.cards.find((t) => t.id === i).el.querySelector(`.xmc-actions [data-act="${a}"]`).click(), [id, act]);
    const count = (k) => page.evaluate(([i, kk]) => (window.__actions || []).filter((x) => x === kk + ':' + i).length, [id, k]);
    for (const [act, k] of [['bookmark', 'bm'], ['like', 'liked']]) {
      await press(act);
      await page.waitForFunction(([i, kk]) => (window.__actions || []).includes(kk + ':' + i), [id, k], { timeout: 15000 });
      await page.waitForTimeout(300);
      await press(act); // (X's button still says it is not pressed)
      await page.waitForFunction(([i, kk]) => (window.__actions || []).filter((x) => x === kk + ':' + i).length === 2, [id, k], { timeout: 15000 }).catch(async () => assert.fail(act + ': pressed ' + await count(k) + ' time(s), not twice'));
    }
  });
}, 90000);

browserTest('the new X: a card whose post came with Grok’s translation shows the translation in the feed at once ("Show X’s own translations"), and its button switches to the original and back in place', async (e) => {
  const h = await e.open('/home/?newx=1', { width: 1500, height: 850, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => window.__xmc.view.cards.some((x) => x.xlate && x.el && x.el.isConnected), null, { timeout: 15000 });
    const r = await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.xlate && x.el && x.el.isConnected); t.el.dataset.xmcPick = '1'; const c = t.el, tr = c.querySelector(':scope > .xmc-xlate'); return { id: t.id, shown: !!tr && !tr.hidden, text: tr ? tr.textContent : '', orig: c.querySelector(':scope > .xmc-text:not(.xmc-xlate)').hidden, btn: c.querySelector('.xmc-xlhere').textContent }; });
    assert.deepEqual({ shown: r.shown, orig: r.orig, btn: r.btn }, { shown: true, orig: true, btn: 'Show original' }, JSON.stringify(r));
    assert.match(r.text, new RegExp('Translated from Japanese.*Grok: post ' + r.id + ' in English'));
    await page.click('.xmc-card[data-xmc-pick] .xmc-xlhere');
    assert.deepEqual(await page.evaluate(() => { const c = document.querySelector('.xmc-card[data-xmc-pick]'); return { orig: c.querySelector(':scope > .xmc-text:not(.xmc-xlate)').hidden, tr: c.querySelector(':scope > .xmc-xlate').hidden, btn: c.querySelector('.xmc-xlhere').textContent, panel: !!document.querySelector('.xmc-view:not(.xmc-out)') }; }), { orig: false, tr: true, btn: 'Show translation', panel: false }, 'the original, in place, no panel');
    await page.click('.xmc-card[data-xmc-pick] .xmc-xlhere');
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-card[data-xmc-pick] > .xmc-xlate').hidden), false, 'and the translation again');
  });
}, 60000);

browserTest('the new X: a post in another language that came without a translation is translated quietly a little before you reach it (X has it on the post’s page), and nothing on screen moves', async (e) => {
  const h = await e.open('/home/?newx=1', { width: 1500, height: 850, settings: { v: 10, hintSeen: true, cols: 2 } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    // a Japanese card with no translation yet, a little below the screen
    const pick = () => page.evaluate(() => { const s = document.querySelector('.xmc-scroller').getBoundingClientRect(); const t = window.__xmc.view.cards.find((x) => x.el && x.el.isConnected && !x.xlate && x.el.querySelector(':scope > .xmc-translate:not(.xmc-xlhere)') && x.el.getBoundingClientRect().top > s.bottom + 40 && x.el.getBoundingClientRect().top < s.bottom + s.height); if (!t) return null; t.el.dataset.xmcPick = '1'; return t.id; });
    let id = await pick();
    for (let i = 0; !id && i < 10; i++) { await page.evaluate(() => { document.querySelector('.xmc-scroller').scrollTop += 600; }); await page.waitForTimeout(1500); id = await pick(); }
    assert.ok(id, 'a Japanese card without a translation just below the screen');
    // what is on screen, to see that nothing moves
    const onScreen = () => page.evaluate(() => { const s = document.querySelector('.xmc-scroller').getBoundingClientRect(); return [...document.querySelectorAll('.xmc-card')].filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > s.top && r.top < s.bottom; }).map((c) => Math.round(c.getBoundingClientRect().top)).join(','); });
    const before = await onScreen();
    await page.waitForFunction(() => { const c = document.querySelector('.xmc-card[data-xmc-pick]'); const tr = c && c.querySelector(':scope > .xmc-xlate'); return tr && !tr.hidden; }, null, { timeout: 30000 });
    assert.equal(await onScreen(), before, 'the cards in sight did not move');
    const r = await page.evaluate(() => { const c = document.querySelector('.xmc-card[data-xmc-pick]'); return { text: c.querySelector(':scope > .xmc-xlate').textContent, btn: c.querySelector('.xmc-translate').textContent, panel: !!document.querySelector('.xmc-view:not(.xmc-out)'), path: location.pathname }; });
    assert.match(r.text, new RegExp('Translated from Japanese.*Grok: post ' + id + ' in English'));
    assert.equal(r.btn, 'Show original');
    assert.equal(r.panel, false, 'no panel opened');
    assert.ok(!/\/status\//.test(r.path), 'X’s page went back');
  });
}, 90000);

browserTest('the new X: Following and Followers that come inside the page (no request for the first page) are shown, and more come as you scroll', async (e) => {
  for (const sub of ['following', 'followers']) {
    const h = await e.open('/user1/' + sub + '?newx=1&stream=1', { width: 2000, height: 1000, settings: { v: 11, hintSeen: true } });
    await checked(h, async () => {
      const { page } = h;
      await page.waitForFunction(() => document.querySelectorAll('.xmc-person').length >= 20, null, { timeout: 15000 }).catch(async () => assert.fail(sub + ': ' + await page.evaluate(() => document.querySelectorAll('.xmc-person').length + ' people; ' + ((document.querySelector('.xmc-status') || {}).textContent || ''))));
      await page.evaluate(() => { document.querySelector('.xmc-scroller').scrollTop = 1e6; });
      await page.waitForFunction(() => document.querySelectorAll('.xmc-person').length > 20, null, { timeout: 15000 });
    });
  }
}, 90000);

browserTest('the new X: Following, Followers and Likes under X’s new names (followingQuery, followersQuery, likesQuery) are shown, asked for or inside the page', async (e) => {
  for (const url of ['/user1/following?newx=1&names=new', '/user1/followers?newx=1&names=new', '/user1/followers?newx=1&names=new&stream=1&keep=1', '/user1/likes?newx=1&names=new']) {
    const h = await e.open(url, { width: 2000, height: 1000, settings: { v: 11, hintSeen: true } });
    await checked(h, async () => {
      const { page } = h;
      const sel = url.includes('likes') ? '.xmc-card' : '.xmc-person';
      await page.waitForFunction((s) => document.querySelectorAll(s).length >= 10, sel, { timeout: 15000 }).catch(async () => assert.fail(url + ': ' + await page.evaluate((s) => document.querySelectorAll(s).length + ' shown; on=' + document.documentElement.classList.contains('xmc-on'), sel)));
    });
  }
}, 120000);

browserTest('the new X: a list whose first page is in the page’s text but never seen as a script (Verified Followers on real X) is still read', async (e) => {
  const h = await e.open('/user1/following?newx=1&stream=1&keep=1&hidden=1', { width: 2000, height: 1000, settings: { v: 11, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await page.waitForFunction(() => document.querySelectorAll('.xmc-person').length >= 20, null, { timeout: 15000 }).catch(async () => assert.fail(await page.evaluate(() => document.querySelectorAll('.xmc-person').length + ' people; on=' + document.documentElement.classList.contains('xmc-on'))));
  });
}, 60000);

// the Library: the id of the nth card with a Save pill (from its link), and a press on that pill
const cardPostId = (page, n) => page.evaluate((i) => { const c = [...document.querySelectorAll('.xmc-card')].filter((x) => x.querySelector('.xmc-savepin'))[i]; const a = c && c.querySelector('a.xmc-time'); return a ? a.getAttribute('href').split('/').pop() : ''; }, n);
const pressSave = (page, n) => page.evaluate((i) => [...document.querySelectorAll('.xmc-card')].filter((x) => x.querySelector('.xmc-savepin'))[i].querySelector('.xmc-savepin').click(), n);
const savedData = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('xmc.folders') || 'null'));
const boardsInit = (boards) => '(' + ((boards) => { if (localStorage.getItem('xmc.folders')) return; const s = { v: 1, folders: [], posts: {} };
  for (const [fid, name, posts] of boards) { s.folders.push({ id: fid, name, at: 1 }); for (const [id, pic] of posts) { const p = s.posts[id] || (s.posts[id] = { f: [], at: Number(id), t: { id, key: id, author: { handle: 'keeper', name: 'Keeper', avatar: '' }, segs: [{ t: 'text', v: 'kept copy ' + id }], media: pic ? [{ type: 'photo', thumb: location.origin + '/media/p' + id + '.png', w: 400, h: 300 + (Number(id) % 5) * 60 }] : [], counts: {}, state: {}, url: '/keeper/status/' + id } }); p.f.push(fid); } }
  localStorage.setItem('xmc.folders', JSON.stringify(s)); }).toString() + ')(' + JSON.stringify(boards) + ')'; // (a script as text: the page gets the boards with it)

browserTest('Library: Save on a post makes a board from a name and puts the post on it, without touching X’s bookmark; a second post goes on from the list', async (e) => {
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, folderButton: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => document.querySelectorAll('.xmc-card .xmc-savepin').length >= 2, null, { timeout: 8000 });
    const id0 = await cardPostId(page, 0), id1 = await cardPostId(page, 1);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.xmc-card .xmc-savepin')).opacity), '0', 'hidden until you point at the post');
    await pressSave(page, 0);
    await page.waitForSelector('.xmc-fpick .xmc-fpq', { timeout: 3000 });
    assert.equal(await page.locator('.xmc-fpick .xmc-fphead').innerText(), 'Save to a board');
    await page.keyboard.type('Moon');
    await page.keyboard.press('Enter');
    await page.waitForFunction((i) => { const d = JSON.parse(localStorage.getItem('xmc.folders') || 'null'); return d && d.folders.length === 1 && d.posts[i]; }, id0, { timeout: 3000 });
    await page.keyboard.press('Escape');
    await pressSave(page, 1);
    await page.waitForSelector('.xmc-fpick .xmc-fprow', { timeout: 3000 });
    await page.click('.xmc-fpick .xmc-fprow');
    const d = await savedData(page);
    assert.equal(d.folders[0].name, 'Moon');
    assert.deepEqual(Object.keys(d.posts).sort(), [id0, id1].sort());
    await page.waitForFunction((i) => [...document.querySelectorAll('.xmc-card')].some((c) => c.querySelector('a.xmc-time') && c.querySelector('a.xmc-time').getAttribute('href').endsWith('/' + i) && /Saved/.test(c.querySelector('.xmc-savepin').textContent)), id0, { timeout: 3000 });
    assert.equal((await page.evaluate(() => window.__actions || [])).filter((a) => /^bm:/.test(a)).length, 0, 'X’s bookmark was not pressed');
  });
}, 90000);

browserTest('Library: its entry in X’s left menu opens the boards (covers from their pictures); a board shows its pins in columns; search, rename, delete and undo; Esc closes it', async (e) => {
  const init = boardsInit([['fa', 'Moon', [['111', true], ['222', true], ['333', false]]], ['fb', 'Recipes', [['444', true]]]]);
  const h = await e.open('/home/', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, folderButton: true }, init });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('nav [data-xmc-nav="folderButton"]', { timeout: 8000 });
    await page.click('nav [data-xmc-nav="folderButton"]');
    await page.waitForSelector('.xmc-lib .xmc-board', { timeout: 3000 });
    assert.equal(new URL(page.url()).pathname, '/home/', 'X’s page stays where it is');
    assert.deepEqual(await page.locator('.xmc-lib .xmc-bname').allInnerTexts(), ['All saves', 'Moon', 'Recipes']);
    assert.equal(await page.locator('.xmc-board', { hasText: 'Moon' }).locator('.xmc-bcover img').count(), 2, 'its two pictures as the cover');
    await page.locator('.xmc-board', { hasText: 'Moon' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.xmc-lib .xmc-pin').length === 3 && document.querySelectorAll('.xmc-lib .xmc-pincol').length >= 2, null, { timeout: 3000 });
    assert.match(await page.locator('.xmc-libcount').innerText(), /3 pins/);
    await page.fill('.xmc-libq', 'copy 222');
    await page.waitForFunction(() => document.querySelectorAll('.xmc-lib .xmc-pin').length === 1, null, { timeout: 3000 });
    await page.fill('.xmc-libq', '');
    await page.click('.xmc-libhead button:text-is("Rename")');
    await page.waitForSelector('.xmc-libname-in', { timeout: 3000 });
    await page.keyboard.press('Control+a'); await page.keyboard.type('The Moon'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => /The Moon/.test(document.querySelector('.xmc-libtitle').textContent), null, { timeout: 3000 });
    await page.click('.xmc-libhead button:text-is("Delete board")');
    await page.waitForFunction(() => !document.querySelector('.xmc-lib .xmc-pin') && document.querySelectorAll('.xmc-lib .xmc-board').length === 2, null, { timeout: 3000 });
    await page.click('#xmc-toast .xmc-undo');
    await page.waitForFunction(() => document.querySelectorAll('.xmc-lib .xmc-pin').length === 3, null, { timeout: 3000 });
    await page.locator('.xmc-lib .xmc-pin-open').first().click();
    await page.waitForFunction(() => /kept copy 333/.test((document.querySelector('.xmc-vside .xmc-text') || {}).textContent || ''), null, { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view') && document.querySelector('.xmc-lib'), null, { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-lib') && getComputedStyle(document.querySelector('.xmc-scroller')).visibility === 'visible', null, { timeout: 3000 });
  });
}, 90000);

browserTest('Library: bookmarks seen on Bookmarks are kept as a board of their own, still there after a reload; /home#library opens the Library', async (e) => {
  const h = await e.open('/i/bookmarks', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, folderButton: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForTimeout(2200); // (written to the database a moment after it comes)
    await page.goto(e.server.origin + '/home/#library');
    await page.waitForFunction(() => [...document.querySelectorAll('.xmc-lib .xmc-bname')].map((b) => b.textContent).join('|') === 'All saves|Your bookmarks', null, { timeout: 10000 })
      .catch(async () => assert.fail(await page.evaluate(() => [...document.querySelectorAll('.xmc-lib .xmc-bname')].map((b) => b.textContent).join('|'))));
    await page.locator('.xmc-board', { hasText: 'Your bookmarks' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.xmc-lib .xmc-pin').length > 5, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => document.querySelectorAll('.xmc-lib .xmc-pin-x').length), 0, 'kept posts are not taken off from here');
  });
}, 90000);

browserTest('Library: a backup downloads the boards and the kept posts, and restoring it into an empty browser brings them back', async (e) => {
  const init = boardsInit([['fa', 'Moon', [['7', true]]]]);
  const h = await e.open('/home/#library', { width: 1700, height: 900, settings: { v: 13, hintSeen: true, folderButton: true }, init });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-lib .xmc-libmore', { timeout: 8000 });
    await page.click('.xmc-lib .xmc-libmore');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.xmc-menu button:text-is("Download a backup")')]);
    const file = await dl.path();
    const data = JSON.parse(require('fs').readFileSync(file, 'utf8'));
    assert.equal(data.folders.folders[0].name, 'Moon');
    await page.evaluate(() => localStorage.setItem('xmc.folders', JSON.stringify({ v: 1, folders: [], posts: {} })));
    await page.reload();
    await e.ready(page);
    await page.waitForSelector('.xmc-lib .xmc-libmore', { timeout: 8000 });
    assert.deepEqual(await page.locator('.xmc-lib .xmc-bname').allInnerTexts(), ['All saves']);
    await page.click('.xmc-lib .xmc-libmore');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.xmc-menu button:text-is("Restore from a backup")')]);
    await chooser.setFiles(file);
    await page.waitForFunction(() => /Restored: 1 new boards, 1 new pins/.test((document.getElementById('xmc-toast') || {}).textContent || ''), null, { timeout: 5000 });
    await page.waitForFunction(() => [...document.querySelectorAll('.xmc-lib .xmc-bname')].some((b) => b.textContent === 'Moon'), null, { timeout: 5000 });
  });
}, 90000);

browserTest('Bookmarks has the Pins button (its own choice, not the Media tab’s), and X’s History address (/i/history) is Bookmarks', async (e) => {
  const h = await e.open('/i/history', { width: 1700, height: 900, settings: { v: 12, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForSelector('.xmc-pinsbtn:not([hidden])', { timeout: 8000 });
    await page.click('.xmc-pinsbtn');
    await page.waitForFunction(() => document.querySelectorAll('.xmc-col .xmc-ptile').length > 0 && document.getElementById('xmc-root').classList.contains('xmc-pinmode'), null, { timeout: 8000 });
    assert.deepEqual(await page.evaluate(() => [window.__xmc.settings.savedPins, window.__xmc.settings.mediaPins, window.__xmc.settings.homePins]), [true, true, false]);
  });
}, 90000);

browserTest('Search: once the Columns pill is pressed, a change of tab (Top / Latest) or a new search stays in columns; pressing it again goes back to X’s page for every search', async (e) => {
  const h = await e.open('/search?q=moon&src=typed_query', { width: 1700, height: 900, settings: { v: 10, hintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    const on = () => page.evaluate(() => document.documentElement.classList.contains('xmc-on'));
    const go = (url) => page.evaluate((u) => { history.pushState(null, '', u); dispatchEvent(new PopStateEvent('popstate')); }, url); // (as X's own router changes the address)
    await page.waitForSelector('#xmc-pill', { state: 'visible', timeout: 8000 });
    await page.waitForTimeout(1200);
    assert.equal(await on(), false, 'X’s own search page to begin with');
    await page.click('#xmc-pill');
    await e.ready(page);
    await go('/search?q=moon&src=typed_query&f=live');
    await page.waitForTimeout(1500);
    assert.equal(await on(), true, 'Latest: still columns');
    await go('/search?q=stars&src=typed_query');
    await page.waitForTimeout(1500);
    assert.equal(await on(), true, 'a new search: still columns');
    await page.click('#xmc-pill');
    await page.waitForFunction(() => !document.documentElement.classList.contains('xmc-on'), null, { timeout: 5000 });
    await go('/search?q=stars&src=typed_query&f=live');
    await page.waitForTimeout(1500);
    assert.equal(await on(), false, 'off for search as a whole');
  });
}, 60000);

browserTest('More to explore: an open post scrolls down into a grid of more posts (pictures first); a tile opens its post there and Esc comes back; the wheel at the end stays in it; the grid grows as more loads; none with the setting off', async (e) => {
  const h = await e.open('/home/', { width: 2000, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => window.__xmc.view.cards.length > 12, null, { timeout: 15000 });
    const first = await page.evaluate(() => window.__xmc.view.cards.find((t) => t.media.length && !t.sensitive).id);
    await page.evaluate((i) => { const t = window.__xmc.view.cards.find((x) => x.id === i); t.el.querySelector('.xmc-text').click(); }, first);
    await page.waitForSelector('.xmc-view.xmc-explorable .xmc-explore .xmc-pin', { timeout: 5000 });
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.xmc-vpanel .xmc-actions')].some((r) => /null/.test(r.textContent))), false, 'no stray word in the button row');
    const pics = await page.evaluate(() => [...document.querySelectorAll('.xmc-explore .xmc-pin')].map((p) => (p.querySelector('.xmc-pin-pic') ? 1 : 0)));
    assert.ok(pics.length >= 8, 'tiles: ' + pics.length);
    // the grid's columns run under the post: the post, its comments and the arrows must still be what is pressed and scrolled
    assert.equal(await page.evaluate(() => { const sd = document.querySelector('.xmc-vside'), r = sd.getBoundingClientRect(); return sd.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), true, 'the post’s words are on top');
    await page.evaluate(() => { const sd = document.querySelector('.xmc-vside'); sd.append(Object.assign(document.createElement('div'), { style: 'height: 3000px' })); });
    const sb = await page.locator('.xmc-vside').boundingBox();
    await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
    await page.mouse.wheel(0, 400); await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(() => [document.querySelector('.xmc-vside').scrollTop > 0, document.querySelector('.xmc-view').scrollTop]), [true, 0], 'the wheel over the post scrolls its comments, not the page');
    await page.locator('.xmc-view > .xmc-vnav.next').click();
    await page.waitForFunction((i) => window.__xmc.postView && window.__xmc.postView.t.id !== i, first, { timeout: 5000 });
    await page.locator('.xmc-view > .xmc-vnav.prev').click();
    await page.waitForFunction((i) => window.__xmc.postView && window.__xmc.postView.t.id === i && document.querySelector('.xmc-view .xmc-explore .xmc-pin'), first, { timeout: 5000 });
    const y0 = await page.evaluate(() => scrollY);
    await page.mouse.move(1900, 500); // (over the tiles to the right of the post)
    for (let r = 0; r < 12 && await page.evaluate(() => document.querySelector('.xmc-view').scrollTop) < 1500; r++) { for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 600); await page.waitForTimeout(700); } // (the grid takes in more as the feed loads)
    const after = await page.evaluate(() => { const v = document.querySelector('.xmc-view'); return { top: v.scrollTop, end: v.scrollHeight - v.clientHeight, y: scrollY }; });
    assert.ok(after.top >= 1500, 'the view scrolled down, the grid growing as the feed loads: ' + after.top);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.xmc-view')).overscrollBehaviorY), 'contain', 'the wheel at the end stays in the page (X’s hidden page moves only to load more)'); void y0;
    const next = await page.evaluate(() => document.querySelector('.xmc-explore .xmc-pin').dataset.id);
    await page.locator('.xmc-explore .xmc-pin-open').first().click();
    await page.waitForFunction((i) => window.__xmc.postView && window.__xmc.postView.t.id === i && document.querySelector('.xmc-view').scrollTop === 0, next, { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction((i) => window.__xmc.postView && window.__xmc.postView.t.id === i, first, { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.xmc-view'), null, { timeout: 5000 });
    await page.evaluate(() => { window.__xmc.settings.exploreMore = false; });
    await page.evaluate((i) => window.__xmc.view.cards.find((x) => x.id === i).el.querySelector('.xmc-text').click(), first);
    await page.waitForSelector('.xmc-view .xmc-vpanel', { timeout: 5000 });
    assert.equal(await page.locator('.xmc-explore').count(), 0, 'off: no grid');
  });
}, 90000);

browserTest('the close-up page works for a text-only post (narrower, the grid beside it) and for a reply opened from it (the grid is about its post, without the reply); tiles show X’s translation', async (e) => {
  const h = await e.open('/home/?newx=1', { width: 2200, height: 1100, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => window.__xmc.view.cards.length > 20, null, { timeout: 15000 });
    const id = await page.evaluate(() => window.__xmc.view.cards.find((t) => !t.media.length && !t.quoted && !t.xlate).id);
    await page.evaluate((i) => window.__xmc.view.cards.find((t) => t.id === i).el.querySelector('.xmc-text').click(), id);
    await page.waitForSelector('.xmc-view.xmc-explorable .xmc-explore .xmc-pin', { timeout: 8000 });
    await page.waitForTimeout(400);
    const box = await page.evaluate(() => { const p = document.querySelector('.xmc-view > .xmc-vpanel'), g = document.querySelector('.xmc-explore .xmc-pin'); return { w: p.offsetWidth, right: p.getBoundingClientRect().right, tileLeft: g.getBoundingClientRect().left, tileTop: g.getBoundingClientRect().top, top: p.getBoundingClientRect().top }; });
    assert.ok(box.w < 900, 'words alone: a narrower post (' + box.w + ')');
    assert.ok(box.w >= 600, 'but not squeezed (' + box.w + ')');
    // tiles show X's translation of a post, as its card does
    const xl = await page.evaluate(() => [...document.querySelectorAll('.xmc-explore .xmc-pin')].map((p) => [window.__xmc.view.cards.find((t) => t.id === p.dataset.id), p]).filter(([t]) => t && t.xlate && t.xlate.text).map(([t, p]) => [t.xlate.text, (p.querySelector('.xmc-pin-words') || {}).textContent || '']));
    assert.ok(xl.length >= 1, 'a translated post is among the tiles');
    for (const [want, got] of xl) assert.ok(got.includes(want.trim().slice(0, 20)), 'a tile shows X’s translation: ' + got);
    // a reply opened from the post gets the page as well
    await page.waitForSelector('.xmc-vside .xmc-ritem', { timeout: 10000 });
    const rid = await page.evaluate(() => { const c = document.querySelector('.xmc-vside .xmc-ritem'); (c.querySelector('.xmc-rbody, .xmc-text, p') || c).click(); return c.dataset.id || ''; });
    await page.waitForFunction(() => window.__xmc.postView && window.__xmc.postView.parent, null, { timeout: 8000 });
    await page.waitForSelector('.xmc-view.xmc-explorable .xmc-explore .xmc-pin', { timeout: 8000 });
    const ids = await page.evaluate(() => [window.__xmc.postView.t.id, [...document.querySelectorAll('.xmc-explore .xmc-pin')].map((p) => p.dataset.id)]);
    assert.ok(!ids[1].includes(ids[0]), 'the reply itself is not a tile');
    assert.ok(rid === '' || rid === ids[0]);
    await page.keyboard.press('Escape');
    await page.waitForFunction((i) => window.__xmc.postView && window.__xmc.postView.t.id === i, id, { timeout: 5000 });
  });
}, 90000);

browserTest('on the More to explore page the post does not fly in from its card in the columns behind (on a solid page that looks like the page jumping), on opening or on a step: it stays at the top', async (e) => {
  const h = await e.open('/home/', { width: 2400, height: 1100, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => window.__xmc.view.cards.length > 20, null, { timeout: 15000 });
    // the columns scrolled so the posts after the open one sit far below where the post is shown
    await page.evaluate(() => { window.__tops = []; const look = () => { const p = document.querySelector('.xmc-view > .xmc-vpanel'); if (p) window.__tops.push(Math.round(p.getBoundingClientRect().top)); if (window.__tops.length < 30) requestAnimationFrame(look); }; requestAnimationFrame(look); });
    const low = await page.evaluate(() => { const c = window.__xmc.view.cards.slice(0, 40).filter((t) => t.el && t.el.isConnected).map((t) => [t, t.el.getBoundingClientRect().top]).filter(([, y]) => y > 700 && y < 1040); c[0][0].el.querySelector('.xmc-text').click(); return Math.round(c[0][1]); });
    assert.ok(low > 700, 'opened from a card low on the screen');
    await page.waitForSelector('.xmc-view.xmc-explorable .xmc-explore .xmc-pin', { timeout: 8000 });
    await page.waitForTimeout(500);
    let worst = Math.max(...(await page.evaluate(() => window.__tops)).map((y) => Math.abs(y - 16)));
    for (let i = 0; i < 6; i++) {
      await page.evaluate(() => {
        window.__tops = [];
        const look = () => { const p = document.querySelector('.xmc-view:not(.xmc-out) > .xmc-vpanel'); if (p) window.__tops.push(Math.round(p.getBoundingClientRect().top)); if (window.__tops.length < 30) requestAnimationFrame(look); };
        requestAnimationFrame(look);
      });
      await page.keyboard.press(i < 4 ? 'Shift+ArrowRight' : 'Shift+ArrowLeft');
      await page.waitForTimeout(700);
      const tops = await page.evaluate(() => window.__tops);
      worst = Math.max(worst, ...tops.map((y) => Math.abs(y - 16)));
    }
    assert.ok(worst <= 30, 'the post never left the top by more than a nudge (it went ' + worst + ' px)');
  });
  // the panel without the page still grows out of its card
  const off = await e.open('/home/', { width: 2400, height: 1100, settings: { v: 13, hintSeen: true, keysHintSeen: true, exploreMore: false } });
  await checked(off, async () => {
    const { page } = off;
    await e.ready(page);
    await page.waitForFunction(() => window.__xmc.view.cards.length > 20, null, { timeout: 15000 });
    await page.evaluate(() => { const c = window.__xmc.view.cards.slice(0, 40).find((t) => t.el && t.el.isConnected && t.el.getBoundingClientRect().top > 700); c.el.querySelector('.xmc-text').click(); });
    await page.waitForSelector('.xmc-view .xmc-vpanel');
    assert.match(await page.evaluate(() => document.querySelector('.xmc-view > .xmc-vpanel').style.transition), /transform/);
  });
}, 90000);

browserTest('More to explore puts the most alike posts first (the same account, then shared accounts, hashtags and words), and a tile shows Like and Bookmark when pointed at, which act on that tile’s post, not the open one', async (e) => {
  const h = await e.open('/home/', { width: 2400, height: 1100, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => window.__xmc.view.cards.length > 20, null, { timeout: 15000 });
    const open = await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.media.length && !x.sensitive); t.el.querySelector('.xmc-text').click(); return t.id; });
    await page.waitForSelector('.xmc-view.xmc-explorable .xmc-explore .xmc-pin', { timeout: 8000 });
    await page.waitForTimeout(300);
    // the order: by likeness to the open post, highest first (tiles are placed into the shortest column in that order)
    const scores = await page.evaluate((i) => { const all = new Map(window.__xmc.view.cards.map((c) => [c.id, c])); const t = all.get(i); return [...document.querySelectorAll('.xmc-explore .xmc-pin')].sort((a, b) => a.dataset.n - b.dataset.n).map((p) => (all.get(p.dataset.id) ? XMCLogic.likeness(t, all.get(p.dataset.id)) : -1)); }, open);
    const known = scores.filter((n) => n >= 0);
    assert.ok(known.length >= 8, 'tiles of loaded posts');
    for (let k = 1; k < Math.min(known.length, 40); k++) assert.ok(known[k] <= known[k - 1], 'most alike first: ' + known.slice(0, 20).join(' '));
    assert.ok(known[0] >= 6, 'the same person’s post leads: ' + known[0]);
    // pointing at a tile shows its two buttons
    const tile = page.locator('.xmc-explore .xmc-pin:has(.xmc-pin-pic)').nth(2);
    const tid = await tile.getAttribute('data-id');
    assert.equal(await tile.locator('.xmc-pin-acts').evaluate((b) => getComputedStyle(b).opacity), '0', 'hidden until pointed at');
    await tile.hover(); await page.waitForTimeout(250);
    assert.equal(await tile.locator('.xmc-pin-acts').evaluate((b) => getComputedStyle(b).opacity), '1');
    const n = await page.evaluate(() => (window.__actions || []).length);
    await tile.locator('[data-act="like"]').click();
    assert.equal(await tile.locator('[data-act="like"]').evaluate((b) => b.classList.contains('on')), true, 'the heart shows at once, as on a card');
    await page.waitForFunction((k) => (window.__actions || []).slice(k).some((x) => /^liked:/.test(x)), n, { timeout: 15000 });
    const done = await page.evaluate((k) => window.__actions.slice(k), n);
    assert.ok(done.some((x) => x === 'liked:' + tid), 'the tile’s post was liked: ' + done.join(' '));
    assert.ok(!done.some((x) => x === 'liked:' + open), 'not the open post');
    await page.waitForFunction((i) => document.querySelector('.xmc-explore .xmc-pin[data-id="' + i + '"] [data-act="like"]').classList.contains('on'), tid, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__xmc.postView.t.id), open, 'the open post stays open');
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-vside > .xmc-actions [data-act="like"]').classList.contains('on')), false, 'and is not marked liked');
  });
}, 90000);

browserTest('on the More to explore page a video tile plays a muted, looping preview while pointed at (the smallest file X gives), and stops and goes when the pointer leaves; a quick sweep over it starts nothing', async (e) => {
  const h = await e.open('/home/', { width: 2400, height: 1100, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => { window.__prev = []; const orig = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { if (this.dataset.preview) { window.__prev.push({ muted: this.muted, loop: this.loop, src: this.getAttribute('src') }); this.dispatchEvent(new Event('playing')); return Promise.resolve(); } return orig.call(this); }; });
    await page.waitForFunction(() => window.__xmc.view.cards.length > 20, null, { timeout: 15000 });
    await page.evaluate(() => window.__xmc.view.cards.find((x) => x.media.length && !x.sensitive).el.querySelector('.xmc-text').click());
    await page.waitForSelector('.xmc-view.xmc-explorable .xmc-explore .xmc-pin', { timeout: 8000 });
    await page.waitForTimeout(300);
    const id = await page.evaluate(() => { const p = [...document.querySelectorAll('.xmc-explore .xmc-pin')].find((x) => x.querySelector('.xmc-tile-play') && !x.querySelector('.sensitive') && x.getBoundingClientRect().top > 0 && x.getBoundingClientRect().bottom < innerHeight); return p && p.dataset.id; });
    assert.ok(id, 'a video tile in view');
    const tile = page.locator('.xmc-explore .xmc-pin[data-id="' + id + '"]');
    const smallest = await page.evaluate((i) => { const all = new Map(window.__xmc.view.cards.map((c) => [c.id, c])); const f = window.__xmc.state.feeds; let t = all.get(i); if (!t) for (const k in f) { t = (f[k].items || []).find((x) => x.id === i); if (t) break; } const m = t.media.find((x) => x.type !== 'photo'); return m.mp4[m.mp4.length - 1].url; }, id);
    // a sweep across it: nothing
    await tile.hover(); await page.waitForTimeout(80); await page.mouse.move(5, 5); await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => window.__prev.length), 0, 'a quick pass starts no preview');
    await tile.hover(); await page.waitForTimeout(500);
    const prev = await page.evaluate(() => window.__prev);
    assert.equal(prev.length, 1, 'one preview');
    assert.deepEqual([prev[0].muted, prev[0].loop], [true, true], 'muted and looping');
    assert.equal(prev[0].src, smallest, 'from the smallest file');
    assert.equal(await tile.locator('video.xmc-pin-vid.on').count(), 1, 'shown over the picture');
    await page.mouse.move(5, 5); await page.waitForTimeout(200);
    assert.equal(await page.locator('.xmc-explore video').count(), 0, 'gone when the pointer leaves');
  });
}, 90000);

browserTest('on the More to explore page, a tile opened from far down the grid and then Esc brings you back to the same place in the grid (as on Pinterest), not to its top', async (e) => {
  const h = await e.open('/home/', { width: 2000, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => window.__xmc.view.cards.length > 8, null, { timeout: 15000 });
    await page.mouse.move(1000, 600); // (more posts first, so the grid is long)
    for (let k = 0; k < 40 && (await page.evaluate(() => window.__xmc.view.cards.length)) < 60; k++) { await page.mouse.wheel(0, 900); await page.waitForTimeout(150); }
    const first = await page.evaluate(() => { const t = window.__xmc.view.cards.find((x) => x.el && x.el.isConnected && x.el.querySelector('.xmc-text') && x.el.getBoundingClientRect().top > 0 && x.el.getBoundingClientRect().top < innerHeight - 200); t.el.querySelector('.xmc-text').click(); return t.id; });
    await page.waitForSelector('.xmc-view.xmc-explorable .xmc-explore .xmc-pin', { timeout: 8000 });
    await page.mouse.move(1500, 600);
    for (let i = 0; i < 30 && (await page.evaluate(() => document.querySelector('.xmc-view').scrollTop)) < 2200; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(80); }
    await page.waitForTimeout(400);
    const y = await page.evaluate(() => document.querySelector('.xmc-view').scrollTop);
    assert.ok(y >= 1800, 'scrolled well down the grid (' + y + ')');
    const tid = await page.evaluate(() => { const p = [...document.querySelectorAll('.xmc-explore .xmc-pin')].find((x) => { const r = x.getBoundingClientRect(); return r.top > 100 && r.bottom < innerHeight - 50; }); p.querySelector('.xmc-pin-open').click(); return p.dataset.id; });
    await page.waitForFunction((i) => window.__xmc.postView && window.__xmc.postView.t.id === i, tid, { timeout: 5000 });
    await page.waitForTimeout(300);
    assert.ok(await page.evaluate(() => document.querySelector('.xmc-view').scrollTop) < 50, 'the tile’s post opens at the top');
    await page.keyboard.press('Escape');
    await page.waitForFunction((i) => window.__xmc.postView && window.__xmc.postView.t.id === i, first, { timeout: 5000 });
    await page.waitForTimeout(300);
    const back = await page.evaluate(() => document.querySelector('.xmc-view').scrollTop);
    assert.ok(Math.abs(back - y) < 60, 'back where you were in the grid: ' + back + ' (was ' + y + ')');
    assert.ok(await page.evaluate((i) => { const p = document.querySelector('.xmc-explore .xmc-pin[data-id="' + i + '"]'); if (!p) return false; const r = p.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }, tid), 'the tile you opened is in view again');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !window.__xmc.postView, null, { timeout: 5000 });
  });
}, 90000);

browserTest('scrolling into posts still on their way: taking the grey placeholders away never pulls the view up (it pulled Firefox’s view up a card’s height)', async (e) => {
  const h = await e.open('/home/', { width: 1800, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true }, init: 'window.__delay = 1500' });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.evaluate(() => {
      window.__early = []; window.__ghostsGone = 0;
      const s = document.querySelector('.xmc-scroller');
      const real = Element.prototype.remove;
      Element.prototype.remove = function () {
        if (this.classList && this.classList.contains('xmc-ghost') && this.isConnected) {
          window.__ghostsGone++;
          const viewBottom = s.getBoundingClientRect().top + s.clientHeight;
          const lowest = Math.max(...[...document.querySelectorAll('.xmc-col')].map((c) => { const cards = [...c.children].filter((x) => !x.classList.contains('xmc-ghost')); const last = cards[cards.length - 1]; return last ? last.getBoundingClientRect().bottom : -Infinity; }));
          const top = s.scrollTop, onScreen = this.getBoundingClientRect().top < viewBottom;
          const out = real.call(this);
          if (onScreen && s.scrollTop < top - 1) window.__early.push({ pulledUp: Math.round(top - s.scrollTop), lowestAboveFoot: Math.round(viewBottom - lowest) }); // (read straight after: the view clamped to a shorter page)
          return out;
        }
        return real.call(this);
      };
    });
    await page.mouse.move(900, 500);
    for (let i = 0; i < 120; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(50); }
    await page.waitForTimeout(2500);
    const r = await page.evaluate(() => ({ early: window.__early, gone: window.__ghostsGone, cards: window.__xmc.view.cards.length }));
    assert.ok(r.gone > 0 && r.cards > 40, 'placeholders came and went: ' + JSON.stringify(r));
    assert.deepEqual(r.early, [], 'taking a placeholder away never pulled the view up');
  });
}, 90000);

browserTest('Bookmarks and Likes load to the end in the background without scrolling (so the chips and search cover all of them), the view does not move, Stop ends it, and the setting turns it off', async (e) => {
  const feedLen = (page) => page.evaluate(() => Math.max(0, ...[...window.__xmc.state.feeds.values()].map((x) => x.items.length)));
  const h = await e.open('/i/bookmarks', { width: 1800, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true } });
  await checked(h, async () => {
    const { page } = h;
    await e.ready(page);
    await page.waitForFunction(() => Math.max(0, ...[...window.__xmc.state.feeds.values()].map((x) => x.items.length)) >= 200, null, { timeout: 30000 });
    assert.equal(await page.evaluate(() => document.querySelector('.xmc-scroller').scrollTop), 0, 'nothing scrolled');
    assert.match(await page.locator('.xmc-fstatus').innerText(), /Loading all your bookmarks: [\d,]+ so far/);
    await page.click('.xmc-fstatus button:text-is("Stop")');
    await page.waitForTimeout(1500);
    const at = await feedLen(page);
    await page.waitForTimeout(3000);
    assert.ok(await feedLen(page) <= at + 20, 'stopped');
    assert.equal(await page.locator('.xmc-fstatus').innerText(), '');
  });
  const off = await e.open('/i/bookmarks', { width: 1800, height: 1000, settings: { v: 13, hintSeen: true, keysHintSeen: true, savedLoadAll: false } });
  await checked(off, async () => {
    await e.ready(off.page);
    await off.page.waitForTimeout(5000);
    assert.ok(await feedLen(off.page) <= 160, 'off: only what the screen needs: ' + await feedLen(off.page));
  });
}, 120000);
