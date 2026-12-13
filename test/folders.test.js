const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../src/folders.js');

const post = (id, extra) => Object.assign({ id: String(id), author: { handle: 'nasa', name: 'NASA' }, segs: [{ t: 'text', v: 'Hello ' + id }], media: [], counts: { like: 1 }, state: { liked: false } }, extra || {});

test('folders: make, find by name in any case, rename, and no two of the same name', () => {
  const d = F.empty();
  const a = F.addFolder(d, '  Space   pictures ', 1);
  assert.equal(a.name, 'Space pictures');
  assert.equal(F.addFolder(d, 'space PICTURES'), a, 'the same name gives the folder there is');
  assert.equal(F.addFolder(d, '   '), null);
  const b = F.addFolder(d, 'Recipes', 2);
  assert.equal(F.renameFolder(d, b.id, 'Space pictures'), false, 'not to a name another folder has');
  assert.equal(F.renameFolder(d, b.id, 'Food'), true);
  assert.deepEqual(d.folders.map((f) => f.name), ['Space pictures', 'Food']);
});

test('folders: a post goes in and out of folders, keeps a copy of itself without what belongs to the page, and is forgotten when in none', () => {
  const d = F.empty();
  const a = F.addFolder(d, 'A'), b = F.addFolder(d, 'B');
  const fakeEl = { nodeType: 1, nodeName: 'DIV' };
  const t = post(5, { el: fakeEl, parent: post(4), parents: [post(4)], quoted: post(3) });
  assert.equal(F.toggle(d, a.id, t, 10), true);
  assert.equal(F.toggle(d, b.id, t, 20), true);
  assert.deepEqual(F.foldersOf(d, '5').sort(), [a.id, b.id].sort());
  const snap = d.posts['5'].t;
  assert.equal(snap.el, undefined); assert.equal(snap.parent, undefined); assert.equal(snap.parents, undefined);
  assert.equal(snap.quoted.id, '3', 'a quoted post is kept');
  assert.equal(F.count(d, a.id), 1);
  assert.equal(F.toggle(d, a.id, t), false, 'pressed again: out of A');
  assert.equal(F.inFolder(d, '5', b.id), true);
  F.removeFolder(d, b.id);
  assert.equal(d.posts['5'], undefined, 'in no folder: forgotten');
  assert.equal(F.toggle(d, 'nope', t), false, 'not into a folder that is not there');
});

test('folders: a folder lists the last saved first; the picker lists the folder used last first', () => {
  const d = F.empty();
  const a = F.addFolder(d, 'A', 1), b = F.addFolder(d, 'B', 2);
  F.toggle(d, a.id, post(1), 100); F.toggle(d, a.id, post(2), 300); F.toggle(d, b.id, post(3), 200);
  assert.deepEqual(F.postsIn(d, a.id).map((p) => p.id), ['2', '1']);
  assert.deepEqual(F.recent(d).map((f) => f.name), ['A', 'B']);
  F.toggle(d, b.id, post(4), 400);
  assert.deepEqual(F.recent(d).map((f) => f.name), ['B', 'A']);
});

test('folders: what comes out of storage is checked: odd entries are dropped, never thrown', () => {
  assert.deepEqual(F.normalize(null), F.empty());
  assert.deepEqual(F.normalize('x'), F.empty());
  const d = F.normalize({ folders: [{ id: 'a', name: 'A' }, { id: 'a', name: 'Again' }, { id: 'b', name: '' }, null, { id: 7, name: 'n' }],
    posts: { 12: { f: ['a', 'zzz'], at: 5, t: post(12) }, 13: { f: ['zzz'], t: post(13) }, abc: { f: ['a'], t: {} }, 14: { f: ['a'] }, 15: 'x' } });
  assert.deepEqual(d.folders.map((f) => f.id), ['a']);
  assert.deepEqual(Object.keys(d.posts), ['12']);
  assert.deepEqual(d.posts['12'].f, ['a']);
});

test('folders: a backup read back joins what is here: a folder of the same name is the same folder, and posts join their folders', () => {
  const here = F.empty(), there = F.empty();
  const a = F.addFolder(here, 'Moon'); F.toggle(here, a.id, post(1));
  const b = F.addFolder(there, 'moon'), c = F.addFolder(there, 'Mars');
  F.toggle(there, b.id, post(1)); F.toggle(there, b.id, post(2)); F.toggle(there, c.id, post(3));
  assert.deepEqual(F.merge(here, JSON.parse(JSON.stringify(there))), { folders: 1, posts: 2 });
  assert.deepEqual(here.folders.map((f) => f.name), ['Moon', 'Mars']);
  assert.equal(F.count(here, a.id), 2);
  assert.deepEqual(F.merge(here, 'nonsense'), { folders: 0, posts: 0 });
});
