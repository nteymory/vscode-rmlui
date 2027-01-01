import data from '../data/rcss.css-data.json';

interface TextRange {
    start: number;
    end: number;
}

interface Reference {
    name: string;
    url: string;
}

interface Entry {
    name: string;
    description?: string;
    references?: readonly Reference[];
    values?: readonly Entry[];
    valueType?: string;
    insertText?: string;
    snippet?: string;
    caseSensitive?: boolean;
}

interface RcssOptions {
    inline?: boolean;
    customProperties?: readonly string[];
}

type ItemKind = 'property' | 'value' | 'atRule' | 'selector';

interface RcssItem extends TextRange {
    label: string;
    kind: ItemKind;
    description?: string;
    references?: readonly Reference[];
    insertText?: string;
    snippet?: string;
}

interface RcssDiagnostic extends TextRange {
    code: 'unknown-property' | 'unknown-at-rule' | 'invalid-value';
    message: string;
    severity: 'warning';
    suggestion?: string;
}

type Boundary = '{' | '}' | ';' | '';

interface AtRuleHeader extends TextRange {
    name: string;
}

interface Statement extends TextRange {
    container: string;
    colon: number;
    boundary: Boundary;
    comments?: readonly TextRange[];
    header?: AtRuleHeader;
}

interface Group {
    first: '(' | '[';
    index: number;
    functionName?: string;
}

interface ScanResult {
    text: string;
    spans: Statement[];
    atNames: Map<string, Set<string>>;
    cursor: { blocked?: boolean; group?: Group };
}

interface Token extends TextRange {
    prefix: string;
    value: string;
}

interface CompletionContext {
    kind: ItemKind;
    token: Token;
    entries: readonly Entry[];
    functionCall?: boolean;
}

const properties: readonly Entry[] = data.properties;
const propertyNames = new Map(properties.map(entry => [entry.name, entry]));
const directives = new Map(data.atDirectives.map(entry => [entry.name, entry]));
const pseudos: readonly Entry[] = [...data.pseudoClasses, ...data.pseudoElements];
const functionalPseudos = new Set([':not', ':nth-child', ':nth-last-child', ':nth-of-type', ':nth-last-of-type']);
const descriptors: Readonly<Record<string, readonly Entry[] | undefined>> = data.atRuleDescriptors;
const mediaFeatures: readonly Entry[] = data.mediaFeatures;
const lengthUnits = ['px', 'dp', 'vw', 'vh', 'em', 'rem', 'in', 'cm', 'mm', 'pt', 'pc'];
const numericUnits: Readonly<Record<string, readonly string[] | undefined>> = {
    number: [''],
    length: lengthUnits,
    length_percent: [...lengthUnits, '%'],
    number_percent: ['', '%'],
    number_length_percent: ['', ...lengthUnits, '%'],
    angle: ['deg', 'rad'],
    resolution: ['x']
};
const allowsBareZero = new Set(['length', 'length_percent', 'angle']);
const numberWithUnit = /^([+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?)\s*([a-z%]*)$/i;
const DOCS = 'https://mikke89.github.io/RmlUiDoc/pages/rcss/';
const variables = {
    name: 'var()',
    description: 'Substitutes a custom property. Supply a fallback after a comma, for example `var(--accent, white)`.',
    references: [{ name: 'RmlUi docs', url: DOCS + 'custom_properties.html' }]
};
const customVariable = (name: string): Entry => ({
    name,
    description: 'Custom RCSS property declared in this stylesheet.',
    references: variables.references,
    caseSensitive: true
});

function trimmed(text: string, start: number, end: number): TextRange {
    const raw = text.slice(start, end);
    start += raw.length - raw.trimStart().length;
    return { start, end: start + raw.trim().length };
}

function atRule(text: string, start: number, end: number, comments: readonly TextRange[] = []): AtRuleHeader {
    let cursor = start + 1;
    let nameEnd = cursor;
    for (const comment of comments) {
        if (comment.start < cursor) {
            continue;
        }
        while (cursor < comment.start && nameChar(text, cursor)) {
            nameEnd = ++cursor;
        }
        if (cursor !== comment.start) {
            break;
        }
        cursor = comment.end;
    }
    while (cursor < end && nameChar(text, cursor)) {
        nameEnd = ++cursor;
    }
    const range = { start, end: nameEnd };
    return { ...range, name: diagnosticText(text, range, comments) };
}

function bodyType(container: string, header?: { name: string }): string {
    if (container === '@keyframes' || container === 'rules' && !header) {
        return 'declarations';
    }
    if (container !== 'rules' || !header) {
        return 'skip';
    }
    if (header.name === '@media') {
        return 'rules';
    }
    return directives.has(header.name) ? header.name : 'skip';
}

function nameChar(text: string, index: number): boolean {
    const code = text.charCodeAt(index);
    return code === 45 || code === 95 || code >= 48 && code <= 57
        || code >= 65 && code <= 90 || code >= 97 && code <= 122;
}

function nameStart(text: string, index: number, lowerBound: number): number {
    while (index > lowerBound && nameChar(text, index - 1)) {
        index--;
    }
    return index;
}

function quoteEnd(text: string, start: number): number {
    for (let index = start + 1; index < text.length; index++) {
        if (text[index] === text[start]) {
            return index + 1;
        }
        if (text[index] === '\\') {
            index++;
        }
    }
    return -1;
}

// Keep offsets in the original document by masking comments with spaces. Delimiters in
// strings, parenthesized values, and attribute selectors must not end a statement.
function scan(text: string, inline = false, offset = -1): ScanResult {
    const spans: Statement[] = [];
    const chunks: string[] = [];
    const blocks = [inline ? 'declarations' : 'rules'];
    const groups: Group[] = [];
    const atNames = new Map<string, Set<string>>();
    let start = 0;
    let colon = -1;
    let firstContent = -1;
    let previousComment = 0;
    let comments: TextRange[] | undefined;
    let cursor: ScanResult['cursor'] | undefined;

    function finish(end: number, boundary: Boundary): Statement {
        const container = blocks[blocks.length - 1];
        const header = container === 'rules' && text[firstContent] === '@'
            ? atRule(text, firstContent, end, comments) : undefined;
        const statement = { container, start, end, colon, boundary, comments, header };
        spans.push(statement);
        start = end + 1;
        colon = -1;
        firstContent = -1;
        comments = undefined;
        return statement;
    }

    for (let index = 0; index < text.length; index++) {
        const first = text[index];
        if (offset === index) {
            cursor = { group: groups.at(-1) };
        }
        const comment = first === '/' && text[index + 1] === '*';
        if (!comment && firstContent === -1 && first.trim()) {
            firstContent = index;
        }
        if (comment || first === '"' || first === "'" || first === '\\') {
            let end;
            if (comment) {
                const closing = text.indexOf('*/', index + 2);
                end = closing === -1 ? -1 : closing + 2;
                const commentEnd = end === -1 ? text.length : end;
                (comments ??= []).push({ start: index, end: commentEnd });
                chunks.push(text.slice(previousComment, index), ' '.repeat(commentEnd - index));
                previousComment = commentEnd;
            } else {
                end = first === '\\' ? Math.min(index + 2, text.length) : quoteEnd(text, index);
            }
            if (offset > index && (end === -1 || offset < end)) {
                cursor = { blocked: true };
            }
            index = (end === -1 ? text.length : end) - 1;
            continue;
        }

        if (first === '(' || first === '[') {
            const functionName = first === '(' ? text.slice(nameStart(text, index, start), index) : undefined;
            groups.push({ first, index, functionName });
        } else if ((first === ')' && groups.at(-1)?.first === '(') || (first === ']' && groups.at(-1)?.first === '[')) {
            groups.pop();
        } else if (!groups.length) {
            if (first === ':' && colon === -1) {
                colon = index;
            } else if (first === '{') {
                const { container, header, comments } = finish(index, '{');
                if (header?.name === '@keyframes' || header?.name === '@decorator') {
                    const argument = diagnosticText(text, { start: header.end, end: index }, comments);
                    const name = /^[\w-]+/.exec(argument.trimStart())?.[0];
                    if (name) {
                        const names = atNames.get(header.name) || new Set();
                        names.add(name);
                        atNames.set(header.name, names);
                    }
                }
                blocks.push(bodyType(container, header));
            } else if (first === '}') {
                finish(index, '}');
                if (blocks.length > 1) {
                    blocks.pop();
                }
            } else if (first === ';') {
                finish(index, ';');
            }
        }
    }
    finish(text.length, '');
    chunks.push(text.slice(previousComment));
    return { text: chunks.join(''), spans, atNames, cursor: cursor || { group: groups.at(-1) } };
}

function configuredProperties(options: RcssOptions): Entry[] {
    return (options.customProperties || [])
        .filter(name => typeof name === 'string' && /^[\w-]+$/.test(name) && !propertyNames.has(name))
        .map(name => ({ name, description: 'Project-defined RCSS property.' }));
}

function propertyEntries(container: string, options: RcssOptions): readonly Entry[] {
    return container === 'declarations' ? properties.concat(configuredProperties(options))
        : container === '@media' ? mediaFeatures
        : descriptors[container] || [];
}

function declaredVariables(parsed: ScanResult): Entry[] {
    const names = new Set<string>();
    for (const span of parsed.spans) {
        if (span.container === 'declarations' && span.colon >= 0) {
            const name = parsed.text.slice(span.start, span.colon).trim();
            if (/^--[\w-]+$/.test(name)) {
                names.add(name);
            }
        }
    }
    return [...names].map(customVariable);
}

function valueEntries(property: Entry | undefined, parsed: ScanResult, functionCall: boolean, includeVariables: boolean): readonly Entry[] {
    let entries = property?.values || [];
    const names = parsed.atNames.get(property?.name === 'decorator' ? '@decorator' : '@keyframes');
    if (names && property && ['decorator', 'animation'].includes(property.name)) {
        entries = entries.concat([...names].map(name => ({
            name, description: 'Named RCSS definition in this stylesheet.', caseSensitive: true
        })));
    }
    if (includeVariables && !entries.some(entry => entry.name === 'var()')) {
        entries = entries.concat(variables);
    }
    return entries.map(value => ({
        ...value,
        description: value.description ?? property?.description,
        references: value.references || property?.references,
        insertText: value.name.endsWith('()') && functionCall ? value.name.slice(0, -2) : value.name,
        snippet: value.name.endsWith('()') && !functionCall ? value.name.slice(0, -2) + '($1)$0' : undefined,
    }));
}

function word(text: string, offset: number, span: TextRange): Token {
    const start = nameStart(text, offset, span.start);
    let end = offset;
    while (end < span.end && nameChar(text, end)) {
        end++;
    }
    return { prefix: text.slice(start, offset), value: text.slice(start, end), start, end };
}

function wordTouchesCommentFragment(text: string, token: Token, comments: readonly TextRange[]): boolean {
    let after = token.end;
    for (const comment of comments) {
        if (comment.start === after) {
            after = comment.end;
        }
    }
    if (after > token.end && nameChar(text, after)) {
        return true;
    }
    let before = token.start;
    for (let index = comments.length - 1; index >= 0; index--) {
        if (comments[index].end === before) {
            before = comments[index].start;
        }
    }
    return before < token.start && nameChar(text, before - 1);
}

function context(text: string, offset: number, options: RcssOptions, forCompletion = false): CompletionContext | undefined {
    if (!Number.isInteger(offset) || offset < 0 || offset > text.length) {
        return;
    }
    const parsed = scan(text, options.inline, offset);
    const span = parsed.spans.find(statement => statement.start <= offset && offset <= statement.end);
    const { blocked, group } = parsed.cursor;
    if (!span || blocked || group?.first === '[') {
        return;
    }
    if (forCompletion && span.comments
        && wordTouchesCommentFragment(text, word(parsed.text, offset, span), span.comments)) {
        return;
    }
    text = parsed.text;
    if (span.container === 'rules') {
        const header = span.header;
        if (header && offset >= header.start && offset <= header.end) {
            if (forCompletion && header.name.length !== header.end - header.start) {
                return;
            }
            const token = { prefix: text.slice(header.start, offset), value: header.name, start: header.start, end: header.end };
            return { kind: 'atRule', token, entries: data.atDirectives };
        }
        if (header?.name === '@media' && group?.first === '(' && group.index >= header.end) {
            const start = group.index + 1;
            const closing = text.indexOf(')', start);
            const end = closing === -1 ? span.end : Math.min(closing, span.end);
            const colon = text.indexOf(':', start);
            return declarationContext(parsed, offset, { start, end, colon: colon < end ? colon : -1, container: '@media' }, options);
        }
        if (header || group && group.functionName !== 'not') {
            return;
        }
        const token = word(text, offset, span);
        const colonPrefix = /:{1,2}$/.exec(text.slice(span.start, token.start))?.[0];
        if (colonPrefix && text[token.start - colonPrefix.length - 1] !== '\\') {
            token.start -= colonPrefix.length;
            token.prefix = colonPrefix + token.prefix;
            token.value = colonPrefix + token.value;
            const hasArguments = text.slice(token.end, span.end).trimStart().startsWith('(');
            const entries = pseudos.map(entry => ({
                ...entry,
                insertText: entry.name,
                snippet: !hasArguments && functionalPseudos.has(entry.name) ? entry.name + '($1)$0' : undefined,
            }));
            return { kind: 'selector', token, entries };
        }
        return;
    }
    if (group?.functionName === 'var' && text.slice(group.index + 1, offset).indexOf(',') === -1 && span.colon >= 0) {
        return { kind: 'value', token: word(text, offset, { ...span, start: group.index + 1 }), entries: declaredVariables(parsed) };
    }
    if (!group || group.functionName === 'var') {
        return declarationContext(parsed, offset, span, options);
    }
}

function declarationContext(
    parsed: ScanResult,
    offset: number,
    span: Pick<Statement, 'start' | 'end' | 'colon' | 'container'>,
    options: RcssOptions
): CompletionContext | undefined {
    const text = parsed.text;
    const entries = propertyEntries(span.container, options);
    if (span.colon === -1 || offset <= span.colon) {
        const token = word(text, offset, { ...span, end: span.colon === -1 ? span.end : span.colon });
        if (text.slice(span.start, token.start).trim() || text.slice(token.end, span.colon === -1 ? span.end : span.colon).trim()) {
            return;
        }
        const variable = span.container === 'declarations' && /^--[\w-]+$/.test(token.value);
        const properties = variable ? entries.concat(customVariable(token.value)) : entries;
        return {
            kind: 'property',
            token,
            entries: properties.map(entry => ({ ...entry, insertText: span.colon === -1 ? entry.name + ': ' : entry.name }))
        };
    }
    const name = text.slice(span.start, span.colon).trim();
    const property = entries.find(entry => entry.name === name);
    if (!property && !(span.container === 'declarations' && /^--[\w-]+$/.test(name))) {
        return;
    }
    const token = word(text, offset, { ...span, start: span.colon + 1 });
    const includeVariables = span.container === 'declarations';
    const functionCall = text.slice(token.end, span.end).trimStart().startsWith('(');
    return { kind: 'value', token, entries: valueEntries(property, parsed, functionCall, includeVariables), functionCall };
}

function result(entry: Entry, token: Token, kind: ItemKind): RcssItem {
    return {
        label: entry.name, kind, description: entry.description, references: entry.references,
        start: token.start, end: token.end, insertText: entry.insertText, snippet: entry.snippet
    };
}

export function complete(text: string, offset: number, options: RcssOptions = {}): RcssItem[] {
    const selection = context(text, offset, options, true);
    if (!selection) {
        return [];
    }
    const { kind, token, entries } = selection;
    const prefix = token.prefix.toLowerCase();
    return entries.filter(entry => entry.name.toLowerCase().startsWith(prefix)).map(entry => result(entry, token, kind));
}

export function hover(text: string, offset: number, options: RcssOptions = {}): RcssItem | undefined {
    const selection = context(text, offset, options);
    if (!selection || !selection.token.value) {
        return;
    }
    const { kind, token, entries, functionCall } = selection;
    const spelling = functionCall ? token.value + '()' : token.value;
    const entry = entries.find(entry => entry.name === spelling)
        ?? (kind === 'value' && !functionCall
            ? entries.find(entry => !entry.caseSensitive && entry.name === spelling.toLowerCase()) : undefined);
    return entry && result(entry, token, kind);
}

function similarName(name: string, candidates: readonly string[]): string | undefined {
    const lower = name.toLowerCase();
    if (lower !== name && candidates.includes(lower)) {
        return lower;
    }
    if (name.length < 4 || name.length > 64) {
        return;
    }
    const matches = candidates.filter(candidate => {
        let index = 0;
        while (index < name.length && name[index] === candidate[index]) {
            index++;
        }
        const left = name.slice(index);
        const right = candidate.slice(index);
        if (left.length === right.length) {
            return left.slice(1) === right.slice(1)
                || left[0] === right[1] && left[1] === right[0] && left.slice(2) === right.slice(2);
        }
        return left.slice(1) === right || left === right.slice(1);
    });
    return matches.length === 1 ? matches[0] : undefined;
}

function validateValue(property: Entry | undefined, raw: string): { expected: string[]; suggestion?: string } | undefined {
    const type = property?.valueType;
    if (!property || !type) {
        return;
    }
    const units = numericUnits[type];
    if (type !== 'keyword' && !units) {
        return;
    }

    // RmlUi handles variable expressions at compute time and accepts quoted single values.
    const quoted = /^(["'])([^"'\\]*)\1$/.exec(raw);
    if (!quoted && /["'\\]/.test(raw)) {
        return;
    }
    if (!quoted && /(^|[^\w-])var\(/.test(raw)) {
        return;
    }
    const value = (quoted?.[2] ?? raw).toLowerCase();
    const keywords = (property.values || []).map(entry => entry.name);
    if (keywords.includes(value)) {
        return;
    }
    if (units) {
        const numeric = numberWithUnit.exec(value);
        if (numeric) {
            const [, number, unit] = numeric;
            if (units.includes(unit) || !unit && allowsBareZero.has(type) && Number(number) === 0) {
                return;
            }
        } else if (!/^[a-z-]+$|^calc\(/.test(value)) {
            // Leave unusual numeric forms to the native parser.
            return;
        }
    }
    const expected = units
        ? keywords.concat(units.includes('') ? ['a unitless number'] : [], units.filter(Boolean).length
            ? [`a number with ${units.filter(Boolean).join(', ')}`] : [])
        : keywords;
    if (expected.length) {
        return { expected, suggestion: quoted ? undefined : similarName(value, keywords) };
    }
}

function diagnosticText(text: string, range: TextRange, comments: readonly TextRange[] = []): string {
    let result = '';
    let cursor = range.start;
    for (const comment of comments) {
        if (comment.start >= cursor && comment.end <= range.end) {
            result += text.slice(cursor, comment.start);
            cursor = comment.end;
        }
    }
    return result + text.slice(cursor, range.end);
}

export function diagnose(text: string, options: RcssOptions = {}): RcssDiagnostic[] {
    const parsed = scan(text, options.inline);
    const diagnostics: RcssDiagnostic[] = [];
    const configured = configuredProperties(options);

    function warn(code: RcssDiagnostic['code'], range: TextRange, message: string, suggestion?: string): void {
        diagnostics.push({ code, message, start: range.start, end: range.end, severity: 'warning', suggestion });
    }

    for (const span of parsed.spans) {
        if (span.container === 'rules' && (span.boundary === '{' || span.boundary === ';')) {
            const header = span.header;
            if (header && header.name.length > 1 && !directives.has(header.name)) {
                const suggestion = header.name.length === header.end - header.start
                    ? similarName(header.name, [...directives.keys()]) : undefined;
                warn('unknown-at-rule', header, `RmlUi 6.3 does not support ${header.name}.${suggestion ? ' Did you mean ' + suggestion + '?' : ''}`, suggestion);
            }
        } else if (span.colon >= 0) {
            const isDeclaration = span.container === 'declarations';
            const blockDescriptors = descriptors[span.container];
            if (!isDeclaration && !blockDescriptors) {
                continue;
            }
            const range = trimmed(parsed.text, span.start, span.colon);
            const name = diagnosticText(text, range, span.comments);
            if (!/^[\w-]+$/.test(name) || name.startsWith('--')) {
                continue;
            }
            const valueRange = trimmed(parsed.text, span.colon + 1, span.end);
            const value = diagnosticText(text, valueRange, span.comments);
            if (!value) {
                continue;
            }
            const property = isDeclaration ? propertyNames.get(name) : blockDescriptors?.find(entry => entry.name === name);
            const reportUnknown = isDeclaration ? !configured.some(entry => entry.name === name) : span.container === '@font-face';
            if (!property && reportUnknown) {
                const names = isDeclaration ? [...propertyNames.keys()] : blockDescriptors?.map(entry => entry.name) ?? [];
                const suggestion = name.length === range.end - range.start ? similarName(name, names) : undefined;
                const subject = isDeclaration ? 'RCSS property' : '@font-face descriptor';
                warn('unknown-property', range, `Unknown ${subject} '${name}'.${suggestion ? ' Did you mean ' + suggestion + '?' : ''}`, suggestion);
                continue;
            }
            const invalid = validateValue(property, value);
            if (invalid) {
                const suggestion = value.length === valueRange.end - valueRange.start ? invalid.suggestion : undefined;
                warn('invalid-value', valueRange, `'${name}' expects ${invalid.expected.join(', ')} in RmlUi 6.3.`, suggestion);
            }
        }
    }
    return diagnostics;
}
