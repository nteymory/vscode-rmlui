import { decodeRmlEntities } from './rml-entities';

const rawRmlEnd = new Map([
    ['script', /<\s*\/\s*script\s*>/gi],
    ['style', /<\s*\/\s*style\s*>/gi],
]);
const whitespaceRmlElements = new Set(['p', 'pre', 'span', 'textarea']);
const whitespaceRmlAttributes = new Set(['xml:space', 'data-for', 'data-style-white-space']);
const rmlMarkup = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<\s*(\/?)\s*([\w][\w:.-]*)(?=[\s/>])((?:[^<>"']|"[^"]*"|'[^']*')*)>/y;
const rmlExpression = /(?:'[^']*'|[^'{}]|\{(?!\{))*\}\}/y;

interface FormattingOptions {
    tabSize?: number;
    insertSpaces?: boolean;
}

export interface FormattingEdit {
    start: number;
    end: number;
    newText: string;
}

interface RmlNode {
    tag: string;
    depth: number;
    parent: RmlNode | null;
    preserve: boolean;
}

interface RmlIndentation {
    offset: number;
    depth: number;
    context: RmlNode;
}

type RmlToken =
    | {kind: 'content'}
    | {kind: 'invalid'}
    | {kind: 'tag'; offset: number; tag: string; attributes: string; closing: boolean; standalone: boolean};

interface RmlRegion {
    end: number;
    token?: RmlToken;
}

interface RcssState {
    groups: (')' | ']' | '}')[];
    blockDepth: number;
    inComment: boolean;
    quote: string;
    continued: boolean;
    statementOpen: boolean;
}

function indentLine(text: string, offset: number, depth: number, unit: string): FormattingEdit | undefined {
    if (depth > 64) {
        return undefined;
    }
    let start = offset;
    while (text[start - 1] === ' ' || text[start - 1] === '\t') {
        start--;
    }
    if (start > 0 && text[start - 1] !== '\r' && text[start - 1] !== '\n') {
        return undefined;
    }

    const newText = unit.repeat(depth);
    if (newText !== text.slice(start, offset)) {
        return {start, end: offset, newText};
    }
    return undefined;
}

function preservesRmlWhitespace(attributes: string): boolean {
    const attribute = /([^\s='"<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s<>]+)))?/g;
    for (const [, name, doubleQuoted, singleQuoted, unquoted] of attributes.matchAll(attribute)) {
        const key = name.toLowerCase();
        if (whitespaceRmlAttributes.has(key)) {
            return true;
        }
        if (key === 'style') {
            const style = decodeRmlEntities(doubleQuoted ?? singleQuoted ?? unquoted ?? '').text;
            // The RCSS character reader drops comments and LF before parsing property names.
            const normalized = style.replace(/\/\*[\s\S]*?(?:\*\/|$)|\n/g, '');
            if (/\bwhite-space[ \t\r]*:/i.test(normalized)) {
                return true;
            }
        }
    }
    return false;
}

function readRmlRegion(text: string, offset: number, opener: string): RmlRegion | undefined {
    if (opener === '{{') {
        rmlExpression.lastIndex = offset + opener.length;
        if (rmlExpression.test(text)) {
            return {end: rmlExpression.lastIndex, token: {kind: 'content'}};
        }
        return undefined;
    }

    rmlMarkup.lastIndex = offset;
    const markup = rmlMarkup.exec(text);
    if (!markup) {
        return undefined;
    }

    const [fullTag, closing, name, attributes = ''] = markup;
    if (!name) {
        // CDATA can contribute text directly to the containing element.
        const token = fullTag.startsWith('<![CDATA[') ? {kind: 'content'} as const : undefined;
        return {end: rmlMarkup.lastIndex, token};
    }

    const tag = name.toLowerCase();
    const selfClosing = /\/\s*$/.test(attributes);
    const rawClose = !closing && !selfClosing ? rawRmlEnd.get(tag) : undefined;
    let end = rmlMarkup.lastIndex;
    if (rawClose) {
        rawClose.lastIndex = end;
        if (!rawClose.test(text)) {
            return undefined;
        }
        end = rawClose.lastIndex;
    }

    return {
        end,
        token: {kind: 'tag', offset, tag, attributes, closing: Boolean(closing), standalone: selfClosing || Boolean(rawClose)},
    };
}

function* scanRmlTokens(text: string): Generator<RmlToken> {
    const markupStart = /<|\{\{/g;
    let cursor = text.startsWith('\ufeff') ? 1 : 0;
    while (cursor < text.length) {
        markupStart.lastIndex = cursor;
        const start = markupStart.exec(text);
        const offset = start?.index ?? text.length;
        if (/[^ \t\r\n]/.test(text.slice(cursor, offset))) {
            yield {kind: 'content'};
        }
        if (!start) {
            return;
        }
        const region = readRmlRegion(text, offset, start[0]);
        if (!region) {
            yield {kind: 'invalid'};
            return;
        }
        if (region.token) {
            yield region.token;
        }
        cursor = region.end;
    }
}

function formatRml(text: string, unit: string): FormattingEdit[] {
    const root: RmlNode = {tag: '', depth: 0, parent: null, preserve: false};
    const nodes = [root];
    const candidates: RmlIndentation[] = [];
    let current = root;

    for (const token of scanRmlTokens(text)) {
        if (token.kind === 'invalid') {
            return [];
        }
        if (token.kind === 'content') {
            current.preserve = true;
            continue;
        }

        const {tag, attributes, offset} = token;
        if (token.closing) {
            if (!current.parent || tag !== current.tag || attributes.trim()) {
                return [];
            }
            candidates.push({offset, depth: current.depth - 1, context: current});
            current = current.parent;
            continue;
        }

        candidates.push({offset, depth: current.depth, context: current});
        if (token.standalone) {
            continue;
        }

        const preserve = whitespaceRmlElements.has(tag) || preservesRmlWhitespace(attributes);
        current = {tag, depth: current.depth + 1, parent: current, preserve};
        nodes.push(current);
    }

    if (current !== root) {
        return [];
    }

    // Text may appear after nested tags. Decide which subtrees are safe only after scanning.
    for (const node of nodes) {
        node.preserve ||= node.parent?.preserve ?? false;
    }
    return candidates.flatMap(({offset, depth, context}) => {
        const edit = context.preserve ? undefined : indentLine(text, offset, depth, unit);
        return edit ? [edit] : [];
    });
}

// Yield only characters that can affect structural indentation. Lexical state
// survives the line so a continued string or comment cannot introduce braces.
function* scanRcssLine(line: string, cursor: number, state: RcssState): Generator<string> {
    state.continued = false;
    for (; cursor < line.length; cursor++) {
        const character = line.charAt(cursor);
        const next = line[cursor + 1];
        if (state.inComment) {
            const end = line.indexOf('*/', cursor);
            if (end === -1) {
                return;
            }
            state.inComment = false;
            cursor = end + 1;
            continue;
        }
        if (character === '\\') {
            state.continued = next === '\r' || next === '\n';
            yield character;
            cursor++;
            continue;
        }
        if (state.quote === character) {
            state.quote = '';
            continue;
        }
        if (state.quote) {
            continue;
        }
        if (character === '/' && next === '*') {
            state.inComment = true;
            cursor++;
            continue;
        }
        if (character === '"' || character === "'") {
            state.quote = character;
        }
        yield character;
    }
}

function trackRcssGroup(character: string, groups: RcssState['groups']): boolean {
    switch (character) {
        case '(':
            groups.push(')');
            break;
        case '[':
            groups.push(']');
            break;
        case ')':
        case ']':
            return groups.pop() === character;
    }
    return true;
}

function trackRcssStructure(character: string, state: RcssState): boolean {
    const {groups} = state;
    if (!trackRcssGroup(character, groups)) {
        return false;
    }
    if (groups.length === state.blockDepth) {
        switch (character) {
            case '{':
                groups.push('}');
                state.blockDepth++;
                state.statementOpen = false;
                return true;
            case '}':
                if (groups.pop() !== character) {
                    return false;
                }
                state.blockDepth--;
                state.statementOpen = false;
                return true;
            case ';':
                state.statementOpen = false;
                return true;
        }
    }
    state.statementOpen ||= /\S/.test(character);
    return true;
}

function rcssIndentationDepth(first: string | undefined, state: RcssState): number | undefined {
    const {inComment, quote, continued, groups, blockDepth, statementOpen} = state;
    if (!first || inComment || quote || continued || groups.length > blockDepth) {
        return undefined;
    }
    if (first === '}') {
        return Math.max(0, blockDepth - 1);
    }
    if (first === '{' || !statementOpen) {
        return blockDepth;
    }
}

function formatRcss(text: string, unit: string): FormattingEdit[] {
    const edits: FormattingEdit[] = [];
    const state: RcssState = {
        groups: [], blockDepth: 0, inComment: false, quote: '', continued: false, statementOpen: false,
    };

    for (const {0: line, index} of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
        const content = line.search(/[^ \t\r\n]/);
        const depth = rcssIndentationDepth(line[content], state);
        if (depth !== undefined) {
            const edit = indentLine(text, index + content, depth, unit);
            if (edit) {
                edits.push(edit);
            }
        }
        for (const character of scanRcssLine(line, Math.max(0, content), state)) {
            if (!trackRcssStructure(character, state)) {
                return [];
            }
        }
    }

    return state.groups.length || state.quote || state.inComment ? [] : edits;
}

export function format(
    text: string,
    languageId: string,
    {tabSize = 4, insertSpaces = true}: FormattingOptions = {},
): FormattingEdit[] {
    const width = Number.isInteger(tabSize) && tabSize >= 1 && tabSize <= 32 ? tabSize : 4;
    const unit = insertSpaces ? ' '.repeat(width) : '\t';
    if (languageId === 'rml') {
        return formatRml(text, unit);
    }
    if (languageId === 'rcss') {
        return formatRcss(text, unit);
    }
    return [];
}
