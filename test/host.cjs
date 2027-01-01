'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

async function open(name, text) {
    const file = path.join(process.env.RMLUI_TEST_WORKSPACE, name);
    fs.writeFileSync(file, text, 'utf8');
    return vscode.workspace.openTextDocument(file);
}

function at(document, token, advance = 0) {
    const start = document.getText().indexOf(token);
    assert.ok(start >= 0, token);
    return document.positionAt(start + advance);
}

function completions(document, token, advance = 0) {
    return vscode.commands.executeCommand('vscode.executeCompletionItemProvider',
        document.uri, at(document, token, advance));
}

function label(item) {
    return typeof item.label === 'string' ? item.label : item.label.label;
}

function warnings(document) {
    return vscode.languages.getDiagnostics(document.uri).filter((entry) => entry.source === 'RmlUi 6.3');
}

async function eventually(predicate, description) {
    for (let attempt = 0; attempt < 100; attempt++) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail(description);
}

async function run() {
    const style = await open('menu.rcss', '.menu { display: flex;\n grid-template-columns: 1fr;\n opacity: var(--fade);\n}\n');
    const markup = await open('menu.rml', [
        '<rml>',
        '    <head>',
        '        <link type="text/rcss" href="menu.rcss"/>',
        '        <style>.menu { display: grid; }</style>',
        '    </head>',
        '    <body data-model="menu">',
        '        <div id="entry" data-event-click="select()" style="display: flex; grid-template-columns: 1fr;">{{ name }}</div>',
        '    </body>',
        '</rml>',
        '',
    ].join('\n'));
    const css = await open('web.css', '.menu { grid-template-columns: 1fr; dec }');
    const html = await open('web.html', '<div data-event-click="select()"></div>');
    assert.deepEqual([markup.languageId, style.languageId, html.languageId, css.languageId],
        ['rml', 'rcss', 'html', 'css']);

    const extension = vscode.extensions.getExtension('nteymory.rmlui');
    assert.ok(extension);
    await extension.activate();
    assert.equal(vscode.workspace.getConfiguration('emmet').get('includeLanguages').rml, 'html');

    const binding = await vscode.commands.executeCommand('vscode.executeHoverProvider',
        markup.uri, at(markup, 'data-event-click', 8));
    assert.ok(binding.some((hover) => hover.contents.some((entry) => /event/i.test(entry.value ?? entry))));
    const links = await vscode.commands.executeCommand('vscode.executeLinkProvider', markup.uri);
    assert.ok(links.some((link) => link.target?.toString() === style.uri.toString()));
    const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', markup.uri);
    assert.ok(symbols.some((symbol) => symbol.name === 'rml'));

    const draft = await open('draft.rml', '<rml><body><div data-cla></div></body></rml>');
    const rmlSuggestions = await completions(draft, 'data-cla', 'data-cla'.length);
    assert.ok(rmlSuggestions.items.some((item) => label(item).startsWith('data-class-')));
    const rcssSuggestions = await completions(style, 'display: flex', 'display: '.length);
    assert.ok(rcssSuggestions.items.some((item) => label(item) === 'flex'));
    assert.ok(!rcssSuggestions.items.some((item) => label(item) === 'grid'));
    const inlineSuggestions = await completions(markup, 'display: flex', 'display: '.length);
    assert.ok(inlineSuggestions.items.some((item) => label(item) === 'flex'));

    const cssSuggestions = await completions(css, 'dec', 3);
    assert.ok(!cssSuggestions.items.some((item) => label(item) === 'decorator'));
    await eventually(() => warnings(style).length === 1 && warnings(markup).length === 2,
        'Expected diagnostics in standalone RCSS, the style block, and style attribute.');
    assert.deepEqual(warnings(style).map((warning) => style.getText(warning.range)), ['grid-template-columns']);
    assert.deepEqual(warnings(markup).map((warning) => markup.getText(warning.range)), ['grid', 'grid-template-columns']);
    assert.equal(warnings(css).length + warnings(html).length, 0);

    const escaped = await open('escaped.rml', '<rml><body style="display: &quot;flex&quot;; width: 10fr; height: 2dp;"></body></rml>');
    await eventually(() => warnings(escaped).length === 1, 'Expected one warning after a valid entity-encoded value.');
    assert.equal(escaped.getText(warnings(escaped)[0].range), '10fr');
    const escapedSuggestions = await completions(escaped, 'height:', 3);
    assert.ok(escapedSuggestions.items.some((item) => label(item) === 'height'));

    const unquoted = await open('unquoted.rml', '<rml><body style=di/></rml>');
    const unquotedSuggestions = await completions(unquoted, 'style=di', 'style=di'.length);
    const display = unquotedSuggestions.items.find((item) => label(item) === 'display');
    assert.equal(display?.insertText, 'display:');

    const typo = await open('typo.rcss', '.menu { display: flez; }');
    await eventually(() => warnings(typo).length === 1, 'Expected one misspelled value.');
    const actions = await vscode.commands.executeCommand('vscode.executeCodeActionProvider',
        typo.uri, warnings(typo)[0].range, 'quickfix');
    const fix = actions.find((action) => action.title === 'Replace with flex');
    assert.ok(fix?.edit);
    assert.equal(await vscode.workspace.applyEdit(fix.edit), true);
    assert.equal(typo.getText(), '.menu { display: flex; }');
    await eventually(() => warnings(typo).length === 0, 'Warnings should clear after applying a quick fix.');

    const edit = new vscode.WorkspaceEdit();
    edit.replace(style.uri, warnings(style)[0].range, 'width');
    edit.replace(style.uri, new vscode.Range(at(style, '1fr'), at(style, '1fr', 3)), '1px');
    assert.equal(await vscode.workspace.applyEdit(edit), true);
    await eventually(() => warnings(style).length === 0, 'Warnings should clear after a correction.');

    const settings = vscode.workspace.getConfiguration('rmlui', markup.uri);
    const target = vscode.ConfigurationTarget.Workspace;
    await settings.update('diagnostics.enabled', false, target);
    await eventually(() => warnings(markup).length === 0, 'Warnings should clear when disabled.');
    await settings.update('diagnostics.enabled', true, target);
    await eventually(() => warnings(markup).length === 2, 'Warnings should return when enabled.');
    await vscode.languages.setTextDocumentLanguage(markup, 'html');
    await eventually(() => warnings(markup).length === 0, 'Warnings should clear after changing language mode.');

    const unformatted = await open('format.rcss', '.menu {\ndisplay: flex;\n}\n');
    const formatting = await vscode.commands.executeCommand('vscode.executeFormatDocumentProvider',
        unformatted.uri, { insertSpaces: true, tabSize: 2 });
    assert.ok(formatting.some((item) => item.newText === '  '));

    console.log(`VS Code ${vscode.version}: language isolation, completion, hover, links, outline, inline and standalone diagnostics, settings, and formatting passed.`);
}

module.exports = { run };
