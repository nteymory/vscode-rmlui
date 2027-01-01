import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
    getInlineRcss,
    getInlineRcssRegions,
    getRmlCompletions,
    getRmlFolds,
    getRmlHover,
    getRmlLinks,
    getRmlSymbols
} from '../src/rml';

function atCursor<T>(marked: string, provider: (text: string, offset: number) => T): T {
    const offset = marked.indexOf('¦');
    assert.ok(offset >= 0);
    return provider(marked.slice(0, offset) + marked.slice(offset + 1), offset);
}

function completions(marked: string) {
    return atCursor(marked, getRmlCompletions);
}

test('RML tag completion replaces the whole partial name and closes the current element', () => {
    const item = completions('<rml><body><prog¦ger/></body></rml>').find(entry => entry.label === 'progress');
    assert.ok(item);
    assert.deepEqual([item.start, item.end], [12, 19]);
    assert.equal(completions('<rml><handle/><body></¦')[0].insertText, 'body>');
    assert.equal(completions('<rml><body></bo¦dy></rml>')[0].insertText, 'body');
    assert.deepEqual(completions('<rml><body><¦/body>'), []);
});

test('RML completion handles quoted, unquoted, and multiline attribute positions', () => {
    const items = completions('<progress\n direction="c¦" />');
    assert.deepEqual(items.map(item => item.insertText), ['clockwise', 'counter-clockwise']);
    assert.deepEqual(completions('<progress direction=l¦/>').map(item => item.insertText), ['"left"']);
    assert.ok(completions('<progress\n ¦/>').some(item => item.label === 'direction'));
    assert.deepEqual(completions('<progress direction="¦\nleft"/>'), []);
    assert.equal(completions('<progress direction="top" ¦/>').some(item => item.label === 'direction'), false);
    assert.deepEqual(completions('<progress title="a <r¦" />'), []);
});

test('binding completion snippets preserve existing suffixes and assignments', () => {
    const classes = completions('<p class="danger selected"/><span data-class-da¦/>');
    const pattern = classes.find(item => item.label === 'data-class-*');
    assert.equal(pattern?.snippet, 'data-class-${1:da}="$0"');
    assert.equal(pattern?.filterText, 'data-class-da');
    const assigned = completions('<p data-alias-na¦me="source"/>').find(item => item.label === 'data-alias-*');
    assert.equal(assigned?.snippet, 'data-alias-${1:name}$0');
    const insidePrefix = completions('<p data-cl¦ass-modifier="enabled"/>').find(item => item.label === 'data-class-*');
    assert.equal(insidePrefix?.snippet, 'data-class-${1:modifier}$0');
    assert.equal(insidePrefix?.filterText, 'data-class-modifier');
});

test('binding completions offer concrete suffixes and skip duplicate attributes', () => {
    assert.ok(completions('<p class="danger selected"/><span data-class-da¦/>')
        .some(item => item.label === 'data-class-danger'));
    const duplicate = completions('<div data-event-click="foo" data-event-cli¦ck/>');
    assert.ok(duplicate.every(item => !['data-event-click', 'data-event-*'].includes(item.label)));
    assert.ok(completions('<img data-attr-sp¦/>').some(item => item.label === 'data-attr-sprite'));
    assert.ok(completions('<p data-style-image-col¦/>').some(item => item.label === 'data-style-image-color'));
    assert.ok(completions('<button data-event-ch¦/>').some(item => item.label === 'data-event-change'));
});

test.each([
    'data-attr-custom', 'data-attrif-custom', 'data-class-custom',
    'data-alias-custom', 'data-style-custom', 'data-event-custom-signal'
])('binding hover documents %s', (name) => {
    const hover = atCursor(`<widget ${name.slice(0, 7)}¦${name.slice(7)}='value' />`, getRmlHover);
    assert.equal(hover?.label, name);
    assert.ok(hover?.references?.length);
});

test('attribute behavior preserves key and binding modifier case while matching tag and completion prefixes', () => {
    const text = '<WiDgEt ID="HUD" STYLE="display:grid" data-class-Active="ready"/>';
    assert.equal(getRmlSymbols(text)[0].name, 'widget');
    assert.deepEqual(getInlineRcssRegions(text), []);
    assert.deepEqual(getRmlLinks('<LINK HREF="sheet.rcss"/><SCRIPT SRC="script.lua"/>'), []);
    assert.equal(atCursor('<PROG¦RESS/>', getRmlHover)?.label, 'progress');
    assert.equal(atCursor('<widget STYLE¦="display:grid"/>', getRmlHover), null);
    assert.equal(atCursor('<widget DATA-CLA¦SS-Active="ready"/>', getRmlHover), null);
    assert.equal(atCursor('<widget data-class-Act¦ive="ready"/>', getRmlHover)?.label, 'data-class-Active');

    const candidates = completions('<div class="active Active"/><div data-class-Active="ready" data-class-ACT¦/>');
    assert.ok(candidates.some(item => item.label === 'data-class-active'));
    assert.ok(candidates.every(item => item.label !== 'data-class-Active'));

    const corrected = completions('<div DATA-CLA¦SS-Active="ready"/>').find(item => item.label === 'data-class-*');
    assert.equal(corrected?.snippet, 'data-class-${1:Active}$0');
});

test('RML value hovers use decoded values and the runtime casing rules', () => {
    for (const markup of [
        '<input type="PASS¦WORD"/>',
        '<input type="range" orientation="VERT¦ICAL"/>',
        '<textarea wrap="NO¦WRAP"/>',
        '<div dir="R¦TL"/>',
        '<handle edge_margin="NO¦NE"/>'
    ]) {
        assert.equal(atCursor(markup, getRmlHover), null);
    }
    assert.equal(atCursor('<input type="pass&#x77;¦ord"/>', getRmlHover)?.label, 'password');
    assert.equal(atCursor('<input type="range" orientation="ver¦tical"/>', getRmlHover)?.label, 'vertical');
    assert.equal(atCursor('<textarea wrap="no¦wrap"/>', getRmlHover)?.label, 'nowrap');
    assert.equal(atCursor('<LINK type="TEXT&#47;¦RCSS"/>', getRmlHover)?.label, 'text/rcss');
    assert.equal(atCursor('<progress direction="LE¦FT"/>', getRmlHover)?.label, 'left');
    assert.equal(atCursor('<progressbar start-edge="TO¦P"/>', getRmlHover)?.label, 'top');
    assert.ok(completions('<input type="PASS¦"/>').some(item => item.insertText === 'password'));
});

test('markup suggestions stay out of comments, raw text, and interpolations', () => {
    for (const marked of [
        '<!-- <tab¦ -->',
        '<![CDATA[<tab¦]]>',
        '<script>local a = "<tab¦"</script>',
        '<style>p { decorator: "<tab¦"; }</style>',
        `<p>{{ heading ? '<tab¦' : 'Fallback' }}</p>`
    ]) {
        assert.deepEqual(completions(marked), []);
        assert.equal(atCursor(marked, getRmlHover), null);
    }
    assert.equal(atCursor('<div>less {{ n < 3 }} <pro¦gress/></div>', getRmlHover)?.label, 'progress');
});

test('only actual style content is passed to the RCSS editor', () => {
    const text = '<!-- <style>bad</style> --><script>"<style>bad</style>"</script>' +
        '<STYLE media="x">p{}\n</STYLE ><p title="style=bad" style=\'color: red\' />';
    const regions = getInlineRcssRegions(text);
    assert.deepEqual(regions.map(({ kind, start, end }) => [kind, text.slice(start, end)]), [
        ['style-element', 'p{}\n'],
        ['style-attribute', 'color: red']
    ]);
    assert.deepEqual(atCursor('<style>¦</style>', getInlineRcss), { start: 7, end: 7, kind: 'style-element' });
    assert.equal(atCursor('<style>p{}</sty¦le>', getInlineRcss), null);
    assert.equal(atCursor('<p title="style=¦bad"/>', getInlineRcss), null);
    const quoted = atCursor('<p style="color:¦', getInlineRcss);
    assert.ok(quoted?.kind === 'style-attribute');
    assert.equal(quoted.quoted, true);
    const unquoted = atCursor('<p style=di¦/>', getInlineRcss);
    assert.ok(unquoted?.kind === 'style-attribute');
    assert.equal(unquoted.quoted, false);
    assert.equal(atCursor('<STYLE>p{¦}', getInlineRcss)?.kind, 'style-element');
});

test('resource links preserve source ranges and decode supported entities', () => {
    const text = '<p>😀</p><link href="theme&amp;contrast.rcss"/><script src="logic.lua"/>' +
        '<img src="tiles.png"/><img src="fallback.png" sprite="tile"/>' +
        '<template src="component"/><!-- <link href="ignored.rcss"/> -->';
    const links = getRmlLinks(text);
    assert.deepEqual(links.map(link => link.target), ['theme&contrast.rcss', 'logic.lua', 'tiles.png']);
    assert.deepEqual(links.map(link => text.slice(link.start, link.end)), [
        'theme&amp;contrast.rcss', 'logic.lua', 'tiles.png'
    ]);
});

test('RML symbols nest correctly with self-closing tags and raw content', () => {
    const text = '<rml><head><style>.x { content: "<p>"; }</style></head>' +
        '<body><progress id="loading"/><widget id="a&amp;b"><div/></widget></body></rml>';
    const [root] = getRmlSymbols(text);
    const [head, body] = root.children;
    assert.equal(root.end, text.length);
    assert.deepEqual(head.children.map(symbol => symbol.name), ['style']);
    assert.deepEqual(body.children.map(symbol => symbol.name), ['progress#loading', 'widget#a&b']);
    assert.equal(text.slice(body.children[1].start, body.children[1].end), '<widget id="a&amp;b"><div/></widget>');
    assert.equal(text.slice(body.children[1].selectionStart, body.children[1].selectionEnd), 'widget');
});

test('RML folds use matched tag ranges and skip fake tags in raw text and comments', () => {
    const style = '<style>\n.x { content: "<panel>"; }\n</style>';
    const script = '<script>\nlocal x = "<panel>"\n</script>';
    const panel = '<panel>\n<progress/>\n</panel>';
    const root = ['<rml>', '<!-- <other></other> -->', style, script, panel, '<unclosed>', '</rml>'].join('\r\n');
    const text = '😀\r\n' + root + '\n<notClosed>\n';
    assert.deepEqual(getRmlFolds(text).map(({ start, end }) => text.slice(start, end)), [style, script, panel, root]);
});

test('malformed closings preserve the nearest open element at large nesting depths', () => {
    const text = '<widget>'.repeat(25000) + '</unknown>'.repeat(25000) + '<panel></¦';
    const [item] = completions(text);
    assert.equal(item.insertText, 'panel>');
    assert.equal(completions('<rml><panel><middle><panel><inner></panel></¦')[0].insertText, 'middle>');
    assert.equal(completions('<rml><panel><middle><panel><inner></panel></middle></¦')[0].insertText, 'panel>');
});

test('every suggestion range contains the UTF-16 cursor in an incomplete document', () => {
    const documents = [
        '<rml><panel><progress direction="clo"></progre',
        '<p>😀</p><widget data-style-image-col data-if="a > b"><</',
        '<style>.x { content: "<rml>" }</style >\n<widget style="color: red',
        '<div data-class-a="some < n"><unknown/>{{ x + "<img" }}<img/>'
    ];
    for (const text of documents) {
        for (let offset = 0; offset <= text.length; offset++) {
            for (const { start, end } of getRmlCompletions(text, offset)) {
                assert.ok(0 <= start && start <= offset && offset <= end && end <= text.length);
                assert.doesNotMatch(text.slice(start, end), /[\r\n]/);
            }
        }
    }
});
