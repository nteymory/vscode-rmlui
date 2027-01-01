import assert from 'node:assert/strict';
import { test } from 'vitest';
import snippets from '../snippets/rcss.json';

test('RCSS snippets use the registered source descriptor for each at-rule', () => {
    const defaultText = (snippet: keyof typeof snippets) => snippets[snippet].body.join('\n')
        .replace(/\$\{\d+:([^}]+)\}/g, '$1');
    assert.match(defaultText('RCSS decorator'), /@decorator icon : image \{\s+image-src: icon\.png;/);
    assert.match(defaultText('RCSS sprite sheet'), /@spritesheet icons \{\s+src: icons\.png;/);
});
