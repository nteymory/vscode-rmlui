import assert from 'node:assert/strict';
import { test } from 'node:test';
import { format, type FormattingEdit } from '../src/format';

const spaces = {tabSize: 2, insertSpaces: true};

function apply(text: string, edits: readonly FormattingEdit[]): string {
    let position = 0;
    let result = '';
    for (const {start, end, newText} of edits) {
        assert.ok(position <= start && start <= end && end <= text.length);
        assert.match(text.slice(start, end), /^[ \t]*$/);
        assert.match(newText, /^[ \t]*$/);
        assert.ok(start === 0 || /[\r\n]/.test(text[start - 1]));
        result += text.slice(position, start) + newText;
        position = end;
    }
    return result + text.slice(position);
}

test('RML formatting aligns structural tags and preserves CRLF and attributes', () => {
    const text = '\ufeff<rml>\r\n\t<head>\r\n<link href="a>b.rcss"/>\r\n</head>\r\n\t<body/>\r\n  </rml>\r\n';
    const expected = '\ufeff<rml>\r\n  <head>\r\n    <link href="a>b.rcss"/>\r\n  </head>\r\n  <body/>\r\n</rml>\r\n';
    assert.equal(apply(text, format(text, 'rml', spaces)), expected);
    assert.deepEqual(format(expected, 'rml', spaces), []);
});

test('RML formatting preserves mixed content, multiline attributes, raw blocks and CDATA', () => {
    const mixed = `<div data-value="one\n    two">\n<b>bold</b>\n plain {{ current < limit ? 'ok' : 'stop' }}\n</div>`;
    const raw = `<script>\nif a < b then print('</style>') end\n</script>`;
    const cdata = `<div>\n<strong/>\n<![CDATA[ x < y ]]>\n</div>`;
    const comment = '<!--\n   <not-a-tag>\n-->';
    const preserve = '<div style="white-space: pre">\n<span/>\n</div>';
    const text = `<rml>\n<body>\n${mixed}\n${raw}\n${cdata}\n${comment}\n${preserve}\n</body>\n</rml>`;
    const expected = `<rml>\n  <body>\n    ${mixed}\n    ${raw}\n    ${cdata}\n${comment}\n    ${preserve}\n  </body>\n</rml>`;
    assert.equal(apply(text, format(text, 'rml', spaces)), expected);
    assert.deepEqual(format(expected, 'rml', spaces), []);
});

test('RML formatting preserves inline white-space declarations as RmlUi reads them', () => {
    for (const style of [
        'style="white-/**/space: pre"',
        "style='white-sp&#97;ce: pre-wrap'",
        'style="font-family: &quot;Example&quot;; white-&#47;**&#47;space&#58; pre"',
        'style="white-\nspace: pre"',
        'style=white-space:pre',
    ]) {
        const subtree = `<div ${style}>\n  <span/>\n </div>`;
        const text = `<rml>\n${subtree}\n</rml>`;
        assert.equal(apply(text, format(text, 'rml', spaces)), `<rml>\n  ${subtree}\n</rml>`);
    }
    const text = '<rml>\n<div title="white-space: pre" style="display: block">\n<span/>\n</div>\n</rml>';
    const expected = '<rml>\n  <div title="white-space: pre" style="display: block">\n    <span/>\n  </div>\n</rml>';
    assert.equal(apply(text, format(text, 'rml', spaces)), expected);
});

test('RML formatting preserves nonbreaking spaces as significant element text', () => {
    for (const attributes of ['', ' style="white-space&#58;pre"']) {
        const subtree = `<div${attributes}>\n<span/>\n\u00a0\n   <span/>\n </div>`;
        const text = `<rml>\n${subtree}\n</rml>`;
        assert.equal(apply(text, format(text, 'rml', spaces)), `<rml>\n  ${subtree}\n</rml>`);
    }
});

test('RCSS formatting handles nested at-rules and leaves comments and continued values intact', () => {
    const text = [
        '@media (min-width: 800px) {',
        'a[data-value="}"] {',
        '--main: 2px;',
        '/* An opening brace { in a comment',
        '  a closing brace } too */',
        'decorator: image(',
        '   url(example{a}.png)',
        ');',
        'font-family: "hello\\',
        '   world";',
        'width: var(--main)',
        '   /* continuation */;',
        '}',
        '}',
        '',
    ].join('\n');
    const expected = [
        '@media (min-width: 800px) {',
        '\ta[data-value="}"] {',
        '\t\t--main: 2px;',
        '\t\t/* An opening brace { in a comment',
        '  a closing brace } too */',
        '\t\tdecorator: image(',
        '   url(example{a}.png)',
        ');',
        '\t\tfont-family: "hello\\',
        '   world";',
        '\t\twidth: var(--main)',
        '   /* continuation */;',
        '\t}',
        '}',
        '',
    ].join('\n');
    const tabs = {tabSize: 4, insertSpaces: false};
    assert.equal(apply(text, format(text, 'rcss', tabs)), expected);
    assert.deepEqual(format(expected, 'rcss', tabs), []);
});

test('formatting leaves structurally incomplete or unsupported inputs unchanged', () => {
    for (const text of ['<rml>\n<body>\n</rml>', '<rml>\n<div/>\n<!--', '<rml>\n<script>\n</rml>']) {
        assert.deepEqual(format(text, 'rml', spaces), []);
    }
    for (const text of ['a {\ncolor: red;', 'a {\ncolor: red; /*', 'a {\ncontent: "}', 'a {\nq: var([x);\n}']) {
        assert.deepEqual(format(text, 'rcss', spaces), []);
    }
    assert.deepEqual(format('<html>\n<body/>\n</html>', 'html', spaces), []);
});

test('formatting selects a bounded fallback when the requested tab size is invalid', () => {
    const text = '<rml>\n<body/>\n</rml>';
    for (const tabSize of [0, -1, 0.5, 33, NaN, Infinity]) {
        const options = {tabSize, insertSpaces: true};
        assert.equal(apply(text, format(text, 'rml', options)), '<rml>\n    <body/>\n</rml>');
    }
});
