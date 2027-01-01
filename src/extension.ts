import * as vscode from 'vscode';
import * as rml from './rml';
import * as rcss from './rcss';
import { format } from './format';
import { decodeRmlEntities } from './rml-entities';

const selector = [{ language: 'rml' }, { language: 'rcss' }];
const maxDocumentLength = 500_000;
const source = 'RmlUi 6.3';

interface Help {
    description?: string;
    references?: readonly { name: string; url: string }[];
}

interface Completion extends Help {
    label: string;
    kind: keyof typeof completionKinds;
    start: number;
    end: number;
    snippet?: string;
    insertText?: string;
    filterText?: string;
}

type OutlineEntry = ReturnType<typeof rml.getRmlSymbols>[number];

function accepts(document: vscode.TextDocument): boolean {
    return selector.some(({ language }) => language === document.languageId)
        && document.offsetAt(document.lineAt(document.lineCount - 1).range.end) <= maxDocumentLength;
}

function range(document: vscode.TextDocument, start: number, end: number): vscode.Range {
    return new vscode.Range(document.positionAt(start), document.positionAt(end));
}

function documentation(item: Help): vscode.MarkdownString {
    const markdown = new vscode.MarkdownString();
    if (item.description) {
        markdown.appendMarkdown(item.description);
    }
    for (const reference of item.references ?? []) {
        markdown.appendMarkdown(`\n\n[${reference.name}](${reference.url})`);
    }
    return markdown;
}

function configuration(document: vscode.TextDocument): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration('rmlui', document);
}

function rcssOptions(document: vscode.TextDocument, inline: boolean) {
    const names = configuration(document).get<unknown>('rcss.customProperties');
    return {
        inline,
        customProperties: Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : [],
    };
}

function styleSource(text: string, base: number, options: ReturnType<typeof rcssOptions>, unquoted = false) {
    const decoded = options.inline ? decodeRmlEntities(text) : undefined;
    return {
        text: decoded?.text ?? text,
        unquoted,
        options,
        fromDocument: (offset: number) => decoded?.fromSource(offset - base) ?? offset - base,
        toDocument: (offset: number) => base + (decoded?.toSource(offset) ?? offset),
    };
}

function styleAt(document: vscode.TextDocument, text: string, offset: number) {
    if (document.languageId === 'rcss') return styleSource(text, 0, rcssOptions(document, false));
    const region = rml.getInlineRcss(text, offset);
    if (region) {
        const inline = region.kind === 'style-attribute';
        return styleSource(text.slice(region.start, region.end), region.start,
            rcssOptions(document, inline), inline && !region.quoted);
    }
}

function editorContext(document: vscode.TextDocument, position: vscode.Position) {
    if (!accepts(document)) return;
    const text = document.getText();
    const offset = document.offsetAt(position);
    return { text, offset, style: styleAt(document, text, offset) };
}

function itemRange(document: vscode.TextDocument, item: { start: number; end: number },
    style: ReturnType<typeof styleAt>): vscode.Range {
    return style
        ? range(document, style.toDocument(item.start), style.toDocument(item.end))
        : range(document, item.start, item.end);
}

const completionKinds = {
    tag: vscode.CompletionItemKind.Class,
    attribute: vscode.CompletionItemKind.Field,
    value: vscode.CompletionItemKind.Value,
    property: vscode.CompletionItemKind.Property,
    atRule: vscode.CompletionItemKind.Keyword,
    selector: vscode.CompletionItemKind.Keyword,
};

function plainCompletionText(item: Completion, unquoted: boolean | undefined): string | undefined {
    if (item.kind !== 'property' || !unquoted) return item.insertText;
    return item.insertText?.trimEnd();
}

function provideCompletionItems(document: vscode.TextDocument, position: vscode.Position) {
    const context = editorContext(document, position);
    if (!context) return;
    const { text, offset, style } = context;
    const items: readonly Completion[] = style
        ? rcss.complete(style.text, style.fromDocument(offset), style.options)
        : rml.getRmlCompletions(text, offset);
    const unquoted = style?.unquoted;

    return items.flatMap((item) => {
        const target = itemRange(document, item, style);
        if (!target.isSingleLine || !target.contains(position)) return [];

        const completion = new vscode.CompletionItem(item.label, completionKinds[item.kind]);
        completion.range = target;
        completion.filterText = item.filterText;
        completion.insertText = item.snippet ? new vscode.SnippetString(item.snippet) : plainCompletionText(item, unquoted);
        completion.documentation = documentation(item);
        return [completion];
    });
}

function provideHover(document: vscode.TextDocument, position: vscode.Position) {
    const context = editorContext(document, position);
    if (!context) return;
    const { text, offset, style } = context;
    const item = style
        ? rcss.hover(style.text, style.fromDocument(offset), style.options)
        : rml.getRmlHover(text, offset);
    if (!item) return;
    const title = new vscode.MarkdownString().appendText(item.label);
    return new vscode.Hover([title, documentation(item)], itemRange(document, item, style));
}

function analyze(document: vscode.TextDocument) {
    if (!accepts(document) || !configuration(document).get('diagnostics.enabled', true)) return [];
    const text = document.getText();
    const options = rcssOptions(document, false);
    if (document.languageId === 'rcss') return rcss.diagnose(text, options);
    return rml.getInlineRcssRegions(text).flatMap(({ start, end, kind }) => {
        const style = styleSource(text.slice(start, end), start, { ...options, inline: kind === 'style-attribute' });
        return rcss.diagnose(style.text, style.options).map((item) => ({
            ...item, start: style.toDocument(item.start), end: style.toDocument(item.end),
        }));
    });
}

function provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext) {
    const ownWarnings = context.diagnostics.filter((warning) => warning.source === source);
    if (!ownWarnings.length) return [];
    return analyze(document).flatMap((item) => {
        if (!item.suggestion) return [];
        const target = range(document, item.start, item.end);
        const warning = ownWarnings.find((diagnostic) =>
            diagnostic.code === item.code && diagnostic.range.isEqual(target)
            && diagnostic.message === item.message);
        if (!warning) return [];

        const replacement = item.suggestion;
        const action = new vscode.CodeAction(`Replace with ${replacement}`, vscode.CodeActionKind.QuickFix);
        action.diagnostics = [warning];
        action.edit = new vscode.WorkspaceEdit();
        action.edit.replace(document.uri, target, replacement);
        return [action];
    });
}

function provideDocumentSymbols(document: vscode.TextDocument) {
    if (!accepts(document)) return;
    function toSymbol(item: OutlineEntry, depth: number): vscode.DocumentSymbol {
        const symbol = new vscode.DocumentSymbol(
            item.name, item.detail ?? '', vscode.SymbolKind.Object,
            range(document, item.start, item.end),
            range(document, item.selectionStart, item.selectionEnd),
        );
        // Bound recursion here and in VS Code's outline serialization for generated markup.
        if (depth < 128) symbol.children = item.children.map((child) => toSymbol(child, depth + 1));
        return symbol;
    }
    return rml.getRmlSymbols(document.getText()).map((item) => toSymbol(item, 0));
}

function provideDocumentLinks(document: vscode.TextDocument) {
    if (!accepts(document)) return;
    return rml.getRmlLinks(document.getText()).flatMap(({ start, end, target }) => {
        if (/^https?:\/\//i.test(target)) {
            return [new vscode.DocumentLink(range(document, start, end), vscode.Uri.parse(target))];
        }
        if (/^[\w+.-]+:|^[\\/]/.test(target) || !['file', 'vscode-remote'].includes(document.uri.scheme)) {
            return [];
        }
        const relative = target.replace(/\\/g, '/');
        return [new vscode.DocumentLink(range(document, start, end),
            vscode.Uri.joinPath(document.uri, '..', relative))];
    });
}

const rmlRegionMarkers = /^[ \t]*<!--[ \t]*#(region|endregion)\b[^\r\n]*-->/gm;
const rcssRegionMarkers = /^[ \t]*\/\*[ \t]*#(region|endregion)\b[^\r\n]*\*\//gm;

function foldingRegions(document: vscode.TextDocument, text: string, markers: RegExp): vscode.FoldingRange[] {
    const folds: vscode.FoldingRange[] = [];
    const regionStarts: number[] = [];
    for (const match of text.matchAll(markers)) {
        const line = document.positionAt(match.index).line;
        if (match[1] === 'region') {
            regionStarts.push(line);
        } else {
            const start = regionStarts.pop();
            if (start !== undefined) folds.push(new vscode.FoldingRange(start, line, vscode.FoldingRangeKind.Region));
        }
    }
    return folds;
}

function rmlFoldingSpans(text: string): { start: number; end: number }[] {
    const spans = rml.getRmlFolds(text);
    for (const style of rml.getInlineRcssRegions(text)) {
        if (style.kind !== 'style-element') continue;
        for (const fold of rcss.getRcssFolds(text.slice(style.start, style.end))) {
            spans.push({ start: style.start + fold.start, end: style.start + fold.end });
        }
    }
    return spans;
}

function toLineFolds(document: vscode.TextDocument, spans: readonly { start: number; end: number }[]) {
    const folds = new Map<number, vscode.FoldingRange>();
    for (const span of spans) {
        const start = document.positionAt(span.start).line;
        const end = document.positionAt(span.end).line;
        if (end <= start) continue;
        const existing = folds.get(start);
        if (existing) {
            existing.end = Math.max(existing.end, end);
        } else {
            folds.set(start, new vscode.FoldingRange(start, end));
        }
    }
    return folds;
}

function provideFoldingRanges(document: vscode.TextDocument): vscode.FoldingRange[] | undefined {
    if (!accepts(document)) return;
    const text = document.getText();
    const mode = document.languageId === 'rml'
        ? { spans: rmlFoldingSpans, markers: rmlRegionMarkers }
        : { spans: rcss.getRcssFolds, markers: rcssRegionMarkers };
    const folds = toLineFolds(document, mode.spans(text));
    for (const region of foldingRegions(document, text, mode.markers)) {
        folds.set(region.start, region);
    }
    return [...folds.values()].sort((first, second) => first.start - second.start);
}

function provideDocumentFormattingEdits(document: vscode.TextDocument, options: vscode.FormattingOptions) {
    if (!accepts(document)) return [];
    return format(document.getText(), document.languageId, options).map(({ start, end, newText }) =>
        vscode.TextEdit.replace(range(document, start, end), newText));
}

export function activate(context: vscode.ExtensionContext): void {
    const diagnostics = vscode.languages.createDiagnosticCollection('rmlui');
    const pending = new Map<string, ReturnType<typeof setTimeout>>();

    function clearPending(key: string) {
        clearTimeout(pending.get(key));
        pending.delete(key);
    }

    function refresh(document: vscode.TextDocument) {
        const key = document.uri.toString();
        clearPending(key);
        if (!accepts(document) || !configuration(document).get('diagnostics.enabled', true)) {
            diagnostics.delete(document.uri);
            return;
        }
        pending.set(key, setTimeout(() => {
            pending.delete(key);
            if (document.isClosed) return;
            diagnostics.set(document.uri, analyze(document).map((item) => {
                const warning = new vscode.Diagnostic(
                    range(document, item.start, item.end), item.message, vscode.DiagnosticSeverity.Warning);
                warning.code = item.code;
                warning.source = source;
                return warning;
            }));
        }, 150));
    }

    context.subscriptions.push(
        diagnostics,
        { dispose() { for (const timer of pending.values()) clearTimeout(timer); pending.clear(); } },
        vscode.languages.registerCompletionItemProvider(selector, { provideCompletionItems }, '<', '/', ' ', '-', ':', '@', '"', "'", '('),
        vscode.languages.registerHoverProvider(selector, { provideHover }),
        vscode.languages.registerCodeActionsProvider(selector, { provideCodeActions }, {
            providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
        }),
        vscode.languages.registerDocumentSymbolProvider('rml', { provideDocumentSymbols }),
        vscode.languages.registerDocumentLinkProvider('rml', { provideDocumentLinks }),
        vscode.languages.registerFoldingRangeProvider(selector, { provideFoldingRanges }),
        vscode.languages.registerDocumentFormattingEditProvider(selector, { provideDocumentFormattingEdits }),
        vscode.workspace.onDidOpenTextDocument(refresh),
        vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
            if (contentChanges.length) refresh(document);
        }),
        vscode.workspace.onDidCloseTextDocument((document) => {
            clearPending(document.uri.toString());
            diagnostics.delete(document.uri);
        }),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('rmlui')) vscode.workspace.textDocuments.forEach(refresh);
        }),
    );
    vscode.workspace.textDocuments.forEach(refresh);
}
