import { decodeRmlEntities } from './rml-entities';

const rawRmlEnd = new Map([
    ['script', /<\s*\/\s*script\s*>/gi],
    ['style', /<\s*\/\s*style\s*>/gi],
]);
const whitespaceRmlElements = new Set(['p', 'pre', 'span', 'textarea']);
const whitespaceRmlAttributes = new Set(['xml:space', 'data-for', 'data-style-white-space']);

export interface FormattingOptions {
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

function formatRml(text: string, unit: string): FormattingEdit[] {
    const root: RmlNode = {tag: '', depth: 0, parent: null, preserve: false};
    const nodes = [root];
    const candidates: RmlIndentation[] = [];
    const markup = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<\s*(\/?)\s*([\w][\w:.-]*)(?=[\s/>])((?:[^<>"']|"[^"]*"|'[^']*')*)>/y;
    const markupStart = /<|\{\{/g;
    const expression = /(?:'[^']*'|[^'{}]|\{(?!\{))*\}\}/y;
    let current = root;
    let cursor = text.startsWith('\ufeff') ? 1 : 0;

    while (cursor < text.length) {
        markupStart.lastIndex = cursor;
        const start = markupStart.exec(text);
        const opening = start?.index ?? text.length;
        if (/[^ \t\r\n]/.test(text.slice(cursor, opening))) {
            current.preserve = true;
        }
        if (!start) {
            break;
        }
        if (start[0] === '{{') {
            expression.lastIndex = markupStart.lastIndex;
            if (!expression.test(text)) {
                return [];
            }
            current.preserve = true;
            cursor = expression.lastIndex;
            continue;
        }

        markup.lastIndex = opening;
        const token = markup.exec(text);
        if (!token) {
            return [];
        }
        cursor = markup.lastIndex;

        const [fullTag, closing, name, attributes = ''] = token;
        if (!name) {
            // CDATA can contribute text directly to the containing element.
            current.preserve ||= fullTag.startsWith('<![CDATA[');
            continue;
        }

        const tag = name.toLowerCase();
        if (closing) {
            if (!current.parent || tag !== current.tag || attributes.trim()) {
                return [];
            }
            candidates.push({offset: opening, depth: current.depth - 1, context: current});
            current = current.parent;
            continue;
        }

        candidates.push({offset: opening, depth: current.depth, context: current});
        if (/\/\s*$/.test(attributes)) {
            continue;
        }
        const rawClose = rawRmlEnd.get(tag);
        if (rawClose) {
            rawClose.lastIndex = cursor;
            if (!rawClose.test(text)) {
                return [];
            }
            cursor = rawClose.lastIndex;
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

function formatRcss(text: string, unit: string): FormattingEdit[] {
    const edits: FormattingEdit[] = [];
    const groups: (')' | ']' | '}')[] = [];
    let blockDepth = 0;
    let inComment = false;
    let quote = '';
    let continued = false;
    let statementOpen = false;

    for (const {0: line, index} of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
        const content = line.search(/[^ \t\r\n]/);
        const closingBlock = line[content] === '}';
        const blockStart = line[content] === '{';
        const inValue = groups.length > blockDepth;
        if (content !== -1 && !inComment && !quote && !continued && !inValue
            && (!statementOpen || closingBlock || blockStart)) {
            const depth = Math.max(0, blockDepth - Number(closingBlock));
            const edit = indentLine(text, index + content, depth, unit);
            if (edit) {
                edits.push(edit);
            }
        }
        continued = false;

        for (let cursor = Math.max(0, content); cursor < line.length; cursor++) {
            const character = line.charAt(cursor);
            const next = line[cursor + 1];
            if (inComment) {
                if (character === '*' && next === '/') {
                    inComment = false;
                    cursor++;
                }
                continue;
            }
            if (character === '\\') {
                continued = next === '\r' || next === '\n';
                statementOpen = true;
                cursor++;
                continue;
            }
            if (quote) {
                if (character === quote) {
                    quote = '';
                }
                continue;
            }
            if (character === '/' && next === '*') {
                inComment = true;
                cursor++;
                continue;
            }
            if (character === '"' || character === "'") {
                quote = character;
            }

            if (character === '(' || character === '[') {
                groups.push(character === '(' ? ')' : ']');
            } else if (character === ')' || character === ']') {
                if (groups.pop() !== character) {
                    return [];
                }
            }

            if (groups.length === blockDepth && character === '{') {
                groups.push('}');
                blockDepth++;
                statementOpen = false;
            } else if (groups.length === blockDepth && character === '}') {
                if (groups.pop() !== character) {
                    return [];
                }
                blockDepth--;
                statementOpen = false;
            } else if (groups.length === blockDepth && character === ';') {
                statementOpen = false;
            } else if (/\S/.test(character)) {
                statementOpen = true;
            }
        }
    }

    return groups.length || quote || inComment ? [] : edits;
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
