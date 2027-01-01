'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const snippets = require('../snippets/rcss.json');

test('RCSS snippets use the registered source descriptor for each at-rule', () => {
    const defaultText = (snippet) => snippets[snippet].body.join('\n')
        .replace(/\$\{\d+:([^}]+)\}/g, '$1');
    assert.match(defaultText('RCSS decorator'), /@decorator icon : image \{\s+image-src: icon\.png;/);
    assert.match(defaultText('RCSS sprite sheet'), /@spritesheet icons \{\s+src: icons\.png;/);
});
