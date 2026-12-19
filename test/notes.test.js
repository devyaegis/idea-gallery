// Tests for the sidecar-note format shared by the plugin and the standalone app.
// Run with `npm test` (uses Node's built-in test runner, no dependencies).
const test = require('node:test');
const assert = require('node:assert/strict');
const notes = require('../standalone/notes');

const NOTE = `---
image: "[[fog-street.jpg]]"
source: "https://example.com/fog"
description: "The way the light dies into the fog"
tags:
  - moody
  - film
rating: 5
---
![[fog-street.jpg]]

Pairs with [[rust-door.png]].
`;

test('parse reads managed keys and the body', () => {
  const { fm, body } = notes.parse(NOTE);
  assert.equal(fm.image, '[[fog-street.jpg]]');
  assert.equal(fm.source, 'https://example.com/fog');
  assert.equal(fm.description, 'The way the light dies into the fog');
  assert.deepEqual(fm.tags, ['moody', 'film']);
  assert.match(body, /Pairs with \[\[rust-door\.png\]\]/);
});

test('parse accepts inline lists and single quotes', () => {
  const { fm } = notes.parse("---\nimage: '[[a.png]]'\ntags: [warm, 'it''s']\n---\n");
  assert.equal(fm.image, '[[a.png]]');
  assert.deepEqual(fm.tags, ['warm', "it's"]);
});

test('update rewrites only the given keys and keeps the rest verbatim', () => {
  const out = notes.update(NOTE, { description: 'New caption', tags: ['warm'] });
  const { fm, body } = notes.parse(out);
  assert.equal(fm.description, 'New caption');
  assert.deepEqual(fm.tags, ['warm']);
  assert.equal(fm.source, 'https://example.com/fog');
  assert.match(out, /^rating: 5$/m);
  assert.equal(body, notes.parse(NOTE).body);
});

test('update removes keys set to empty values', () => {
  const { fm } = notes.parse(notes.update(NOTE, { source: '', tags: [] }));
  assert.equal(fm.source, undefined);
  assert.equal(fm.tags, undefined);
});

test('update escapes values so the YAML stays valid', () => {
  const tricky = 'He said: "hi" #not-a-comment';
  const { fm } = notes.parse(notes.update(NOTE, { description: tricky }));
  assert.equal(fm.description, tricky);
});

test('linkTarget resolves wikilinks and markdown links to a file name', () => {
  assert.equal(notes.linkTarget('[[folder/photo.jpg|alias]]'), 'photo.jpg');
  assert.equal(notes.linkTarget('![[photo.jpg]]'), 'photo.jpg');
  assert.equal(notes.linkTarget('![](my%20photo.jpg)'), 'my photo.jpg');
  assert.equal(notes.linkTarget(['[[first.png]]']), 'first.png');
  assert.equal(notes.linkTarget(''), null);
  assert.equal(notes.linkTarget(42), null);
});
