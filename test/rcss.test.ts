import assert from 'node:assert/strict';
import { test } from 'vitest';
import { complete, hover, diagnose, getRcssFolds } from '../src/rcss';

function cursor(input: string): [string, number] {
    const offset = input.indexOf('|');
    return [input.slice(0, offset) + input.slice(offset + 1), offset];
}

function labels(input: string, options?: Parameters<typeof complete>[2]): string[] {
    return complete(...cursor(input), options).map(item => item.label);
}

test('completes functional selectors with the cursor inside new arguments', () => {
    assert.equal(complete(...cursor('a:no| {}'))[0]?.snippet, ':not($1)$0');
    const nth = complete(...cursor('a:nth-| {}'));
    assert.equal(nth.length, 4);
    assert.ok(nth.every(item => item.snippet === item.label + '($1)$0'));
    const existing = complete(...cursor('a:no| (.disabled) {}'))[0];
    assert.equal(existing?.insertText, ':not');
    assert.equal(existing?.snippet, undefined);
});

test('completes whole property and value tokens at the cursor with exact ranges', () => {
    const [text, offset] = cursor('button { nav-d|wn: auto; }');
    const [property] = complete(text, offset);
    assert.equal(property.label, 'nav-down');
    assert.equal(property.insertText, 'nav-down');
    assert.equal(text.slice(property.start, property.end), 'nav-dwn');
    assert.deepEqual(labels('button { nav-down: tree-|; }'), ['tree-order']);
    assert.equal(complete(...cursor('button { dec| }'))[0].insertText, 'decorator: ');
    assert.equal(complete(...cursor('button { decorator: im|age(sprite); }'))[0].insertText, 'image');
});

test('gives hover docs for RCSS properties, keywords, functions and directives', () => {
    assert.match(hover(...cursor('button { deco|rator: none; }'))?.description ?? '', /decorator/i);
    assert.match(hover(...cursor('button { nav-up: AU|TO; }'))?.description ?? '', /nearest/i);
    assert.match(hover(...cursor('button { decorator: im|age(sprite); }'))?.description ?? '', /image/i);
    assert.match(hover(...cursor('@spr|itesheet icons { src: icons.png; }'))?.description ?? '', /sprite/i);
});

test('preserves the case of native functions and user-defined names in hover', () => {
    assert.equal(hover(...cursor('button { transform: translate|X(10px); }'))?.label, 'translateX()');
    assert.equal(hover(...cursor('button { transform: rotate|Y (0deg); }'))?.label, 'rotateY()');
    assert.equal(hover(...cursor('button { transform: translate|x(10px); }')), undefined);
    const sheet = '@decorator GoldIcon : image { image-src: item.png; } @keyframes Fade { to { opacity: 0; } } ';
    assert.equal(hover(...cursor(sheet + 'button { decorator: Gold|Icon; }'))?.label, 'GoldIcon');
    assert.equal(hover(...cursor(sheet + 'button { animation: 1s Fa|de; }'))?.label, 'Fade');
    assert.equal(hover(...cursor(sheet + 'button { decorator: gold|icon; }')), undefined);
    assert.equal(hover(...cursor('body { --Big: 1; } button { opacity: var(--B|ig); }'))?.label, '--Big');
});

test('respects scopes even around quoted delimiters and comments', () => {
    assert.deepEqual(labels('button[title="x:y;{}"] { /* ; } */ de| }'), ['decorator']);
    assert.deepEqual(labels('button { decorator: text("x; } de|c"); }'), []);
    assert.deepEqual(labels('button { /* nav-up: auto; de|c */ }'), []);
    assert.deepEqual(labels('button { /* nav-up: auto; de|c'), []);
    assert.deepEqual(labels('button[title=foo:de|c] {}'), []);
    assert.deepEqual(labels('de|c {}'), []);
    assert.deepEqual(labels('button { @| }'), []);
    assert.deepEqual(labels('/* header */ @spri| {}'), ['@spritesheet']);
    assert.deepEqual(labels('@supports (display: grid) { a { dec| } }'), []);
});

test('recognizes RCSS 6.3 declarations in media and keyframes blocks', () => {
    assert.ok(labels('@media (min-width: 800px) { button { nav-| } }').includes('nav-down'));
    assert.ok(labels('@keyframes fade { from { opac| } }').includes('opacity'));
    assert.ok(labels('@media (min-wi|) {}').includes('min-width'));
    assert.ok(labels('@font-face { font-f| }').includes('font-family'));
    assert.ok(labels('@spritesheet icons { re| }').includes('resolution'));
    assert.ok(labels('button:ho| {}').includes(':hover'));
});

test('resolves case-insensitive @media feature names without changing the source range', () => {
    const marked = '@media (ORIENT|ATION: portrait) {}';
    const [text, offset] = cursor(marked);
    const feature = hover(text, offset);
    assert.equal(feature?.label, 'orientation');
    assert.equal(text.slice(feature.start, feature.end), 'ORIENTATION');
    assert.deepEqual(labels('@media (ORIENTATION: por|) {}'), ['portrait']);
    assert.equal(hover(...cursor('@media (ORIENTATION: port|rait) {}'))?.label, 'portrait');
    assert.equal(hover(...cursor('a { WID|TH: 1dp; }')), undefined);
});

test('diagnoses invalid values of known media features at their original range', () => {
    assert.deepEqual(diagnose('@media (ORIENTATION: portrait) and (min-width: 20dp) {}'), []);
    assert.deepEqual(diagnose('@media (theme: "(orientation: sideways)") {}'), []);
    assert.deepEqual(diagnose('@media (unknown-feature: sideways) {}'), []);

    const text = '@media (ORIENTATION: sideways) and (min-width: 20fr) {}';
    const diagnostics = diagnose(text);
    assert.deepEqual(diagnostics.map(({ code, start, end }) => [code, text.slice(start, end)]),
        [['invalid-value', 'sideways'], ['invalid-value', '20fr']]);

    const escaped = '@media (ORI/**/ENTATION: portr/**/aitt) {}';
    const [diagnostic] = diagnose(escaped);
    assert.equal(escaped.slice(diagnostic.start, diagnostic.end), 'portr/**/aitt');
    assert.equal(diagnostic.suggestion, undefined);
});

test('joins comments and LF like the native reader without replacing intervening source', () => {
    assert.deepEqual(diagnose('a { display: "fl/* \" } */ex"; display: fl\nex; }'), []);
    assert.deepEqual(diagnose('display: "fl/**/ex";', { inline: true }), []);
    assert.equal(diagnose('a { display: fl\r\nex; }')[0]?.code, 'invalid-value');

    const invalid = 'a { display: fl\neex; }';
    const [diagnostic] = diagnose(invalid);
    assert.equal(invalid.slice(diagnostic.start, diagnostic.end), 'fl\neex');
    assert.equal(diagnostic.suggestion, undefined);
    assert.deepEqual(complete(...cursor('a { display: fl|\nex; }')), []);
});

test('finds matched RCSS brace blocks without folding braces inside strings or comments', () => {
    const text = [
        '/* unrelated { */',
        '  @media (orientation: portrait) {',
        '    .portrait[title="}"] {',
        '        color: red; /* } */',
        '    }',
        '  }',
        '  .incomplete {'
    ].join('\n');

    assert.deepEqual(getRcssFolds(text), [
        { start: text.indexOf('@media'), end: text.indexOf('  }\n  .incomplete') + 2 },
        { start: text.indexOf('.portrait'), end: text.indexOf('    }\n') + 4 },
    ]);
});

test('completes names defined in this stylesheet and variable fallbacks', () => {
    const sheet = '@decorator gold : image { image-src: item.png; } @keyframes fade { to { opacity: 0; } }';
    assert.deepEqual(labels(sheet + ' button { decorator: go|; }'), ['gold']);
    assert.deepEqual(labels(sheet + ' button { animation: 1s fa|; }'), ['fade']);
    assert.deepEqual(labels('body { --menu: AUTO; } button { nav-down: var(--me|, none); }'), ['--menu']);
    assert.ok(labels('button { nav-down: var(--dir, tr|); }').includes('tree-order'));
    assert.deepEqual(diagnose('button { --menu: auto; nav-down: var(--menu); }'), []);
});

test('only diagnoses unsupported declarations in their own context', () => {
    const text = [
        '/* a { made-up: nope } */',
        '@spritesheet icons { src: icons.png; arbitrary-name: 0px 0px 32px 32px; }',
        '@decorator custom : app-defined { extra: a-value; }',
        '@supports (display: grid) { a { css-only: yes; } }',
        'button { display: grid; nav-dwon: auto; drag: CLONE; }'
    ].join('\n');
    const diagnostics = diagnose(text);
    assert.deepEqual(diagnostics.map(item => [item.code, text.slice(item.start, item.end), item.suggestion]), [
        ['unknown-at-rule', '@supports', undefined],
        ['invalid-value', 'grid', undefined],
        ['unknown-property', 'nav-dwon', 'nav-down']
    ]);
});

test('validates comment-split tokens without offering to delete their comments', () => {
    const text = 'a { dis/* property */play: fl/* value */ex; position: abso/* typo */lue; }';
    const diagnostics = diagnose(text);
    assert.deepEqual(diagnostics.map(item => [item.code, text.slice(item.start, item.end), item.suggestion]), [
        ['invalid-value', 'abso/* typo */lue', undefined]
    ]);
});

test('does not replace one fragment of a word split by a comment', () => {
    assert.deepEqual(labels('a { display: fl|/*keep*/ex; }'), []);
    assert.deepEqual(labels('a { display: fl/*keep*/|ex; }'), []);
    assert.deepEqual(labels('a { display: fl/*keep*//*also keep*/|ex; }'), []);
    assert.deepEqual(labels('a { dis|/*keep*/play: flex; }'), []);
    assert.deepEqual(labels('a { dis/*keep*/|play: flex; }'), []);
    assert.deepEqual(labels('@medi|/**/a (min-width: 20px) {}'), []);
    assert.deepEqual(labels('a { display: fl|/*keep*/; }'), ['flow-root', 'flex']);
    assert.deepEqual(labels('a { display: /*keep*/fl|; }'), ['flow-root', 'flex']);
});

test('reads joined at-rule names and leaves interior comments out of quick fixes', () => {
    const splitDirective = '@med\nia (orientation: portrait) { a { display: grid; } }';
    const splitWarnings = diagnose(splitDirective);
    assert.deepEqual(splitWarnings.map(({ start, end }) => splitDirective.slice(start, end)), ['grid']);
    const invalidSplit = '@supp\norts (display: flex) {}';
    const [unknownRule] = diagnose(invalidSplit);
    assert.equal(invalidSplit.slice(unknownRule.start, unknownRule.end), '@supp\norts');
    assert.equal(unknownRule.suggestion, undefined);
    const sheet = '@medi/**/a (min-width: 20px) { a { display: grid; } } @med/**/is (min-width: 20px) {}';
    const diagnostics = diagnose(sheet);
    assert.deepEqual(diagnostics.map(item => [item.code, sheet.slice(item.start, item.end), item.suggestion]), [
        ['invalid-value', 'grid', undefined],
        ['unknown-at-rule', '@med/**/is', undefined]
    ]);
    assert.ok(labels('@medi/**/a (min-width: 20px) { a { dis| } }').includes('display'));
});

test('checks font-face descriptors and reserved spritesheet names in their own catalog', () => {
    const sheet = [
        '@font-face { src: font.ttf; font-styl: bogus; font-style: oblique; }',
        '@spritesheet icons { src: icons.png; resolution: 3fr; alert-icon: 0px 0px 2px 2px; }',
        '@decorator external : project-defined { project-name: true; }'
    ].join('\n');
    assert.deepEqual(diagnose(sheet).map(item => [item.code, sheet.slice(item.start, item.end), item.suggestion]), [
        ['unknown-property', 'font-styl', 'font-style'],
        ['invalid-value', 'oblique', undefined],
        ['invalid-value', '3fr', undefined]
    ]);
    assert.deepEqual(diagnose('@font-face { src: font.ttf; font-style: italic; } @spritesheet icons { src: icons.png; resolution: 2x; }'), []);
});

test('handles inline style mode and project-defined native properties', () => {
    const options = { inline: true, customProperties: ['glow-strength'] };
    assert.deepEqual(labels('glow-st|', options), ['glow-strength']);
    assert.equal(hover(...cursor('glow-str|ength: 1;'), options)?.label, 'glow-strength');
    assert.deepEqual(diagnose('glow-strength: 1; nav-up: auto', options), []);
    assert.deepEqual(diagnose('glow-strength: 1; nav-up: auto', { inline: true }).map(item => item.code), ['unknown-property']);
    assert.deepEqual(diagnose('glow-strength: 1; nav-up: auto'), []);
});

test('returns no suggestions or hover for out-of-range offsets', () => {
    for (const offset of [-1, 0.5, 400, Number.NaN]) {
        assert.deepEqual(complete('a {}', offset), []);
        assert.equal(hover('a {}', offset), undefined);
    }
});

test('validates native numeric and keyword values with CSS units kept distinct', () => {
    const text = 'a { display: calc(3 + 2); position: "relative"; width: 10fr; height: 0; margin-top: 2 dp; opacity: 50%; }';
    const warnings = diagnose(text);
    assert.deepEqual(warnings.map(warning => text.slice(warning.start, warning.end)), ['calc(3 + 2)', '10fr', '50%']);
});

test('scans generated identifiers and quoted values without expensive backtracking', () => {
    const identifier = 'x'.repeat(250_000);
    const quoted = '*/'.repeat(100_000);
    const text = `div.${identifier} (x) { decorator: text("${quoted}"); nav-down: auto; }`;
    assert.deepEqual(complete(text, text.indexOf(' (x)') + 1), []);
    assert.deepEqual(diagnose(text), []);
    assert.equal(hover(text, text.indexOf('nav-down') + 3)?.label, 'nav-down');
});

test('bounds media validation to each balanced condition', () => {
    const empty = '() '.repeat(40_000);
    const valid = '(orientation: por/**/trait) and '.repeat(10_000);
    const text = `@media ${empty}${valid}(orientation: sideways) {}`;
    const diagnostics = diagnose(text);
    assert.deepEqual(diagnostics.map(({ start, end }) => text.slice(start, end)), ['sideways']);
});
test('supplies offline value help and an argument tab stop for new function calls', () => {
    const visibility = 'a { visibility: hidden; }';
    const withinValue = visibility.indexOf('hidden') + 1;
    assert.match(hover(visibility, withinValue)?.description ?? '', /visib/i);
    assert.match(complete(visibility, withinValue).find(item => item.label === 'hidden')?.description ?? '', /visib/i);

    const withoutArguments = 'a { color: va; }';
    const completion = complete(withoutArguments, withoutArguments.indexOf('va') + 2).find(item => item.label === 'var()');
    assert.equal(completion?.snippet, 'var($1)$0');
    const withArguments = 'a { color: va(--accent); }';
    const existing = complete(withArguments, withArguments.indexOf('va') + 2).find(item => item.label === 'var()');
    assert.equal(existing?.insertText, 'var');
    assert.equal(existing?.snippet, undefined);
});
