'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { decodeRmlEntities } = require('../out/src/rml-entities');

test('decodes supported 6.3 entities with original UTF-16 boundaries', () => {
    const source = '&lt;&gt;&amp;&quot;&#x1f680;&#102;lex &nbsp; &apos; &#0;';
    const decoded = decodeRmlEntities(source);
    assert.equal(decoded.text, '<>&"🚀flex &nbsp; &apos; &#0;');
    const start = decoded.text.indexOf('flex');
    assert.equal(decoded.toSource(start), source.indexOf('&#102;'));
    assert.equal(source.slice(decoded.toSource(start), decoded.toSource(start + 4)), '&#102;lex');
    assert.equal(decoded.fromSource(source.indexOf('&#102;') + 2), start);
    assert.equal(decoded.toSource(decoded.text.length), source.length);
});
