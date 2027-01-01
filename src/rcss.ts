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
    conditions?: readonly TextRange[];
}

type DeclarationSpan = Pick<Statement, 'start' | 'end' | 'colon' | 'container'>;

interface Group {
    first: '(' | '[';
    index: number;
    functionName?: string;
}

interface ProtectedToken {
    end: number;
    comments?: readonly TextRange[];
    startsWithComment?: boolean;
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
const closingDelimiter = { '(': ')', '[': ']' } as const;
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
    let commentIndex = 0;
    while (cursor < end) {
        const comment = comments[commentIndex];
        if (comment && comment.start <= cursor) {
            if (comment.start === cursor) cursor = comment.end;
            commentIndex++;
        } else if (text[cursor] === '\n') {
            cursor++;
        } else if (nameChar(text, cursor)) {
            nameEnd = ++cursor;
        } else {
            break;
        }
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

function commentEnd(text: string, start: number): number | undefined {
    if (text[start] !== '/' || text[start + 1] !== '*') return;
    const closing = text.indexOf('*/', start + 2);
    return closing === -1 ? -1 : closing + 2;
}

function quotedToken(text: string, start: number): ProtectedToken {
    let comments: TextRange[] | undefined;
    let escaped = false;
    for (let index = start + 1; index < text.length; index++) {
        const character = text[index];
        if (character === '\n') continue;

        const end = commentEnd(text, index);
        if (end !== undefined) {
            (comments ??= []).push({ start: index, end: end === -1 ? text.length : end });
            if (end === -1) return { end, comments };
            index = end - 1;
            continue;
        }
        if (escaped) {
            escaped = false;
        } else if (character === text[start]) {
            return { end: index + 1, comments };
        } else {
            escaped = character === '\\';
        }
    }
    return { end: -1, comments };
}

function recordDefinition(
    text: string, statement: Statement, definitions: Map<string, Set<string>>
): void {
    const { header, comments, end } = statement;
    if (header?.name !== '@keyframes' && header?.name !== '@decorator') {
        return;
    }
    const argument = diagnosticText(text, { start: header.end, end }, comments);
    const name = /^[\w-]+/.exec(argument.trimStart())?.[0];
    if (name) {
        const names = definitions.get(header.name) ?? new Set<string>();
        names.add(name);
        definitions.set(header.name, names);
    }
}

function protectedToken(text: string, index: number): ProtectedToken | undefined {
    switch (text[index]) {
        case '/': {
            const end = commentEnd(text, index);
            if (end === undefined) return;
            return { end, startsWithComment: true, comments: [{ start: index, end: end === -1 ? text.length : end }] };
        }
        case '"':
        case "'":
            return quotedToken(text, index);
        case '\\':
            return { end: Math.min(index + 2, text.length) };
    }
}

function scanGroup(
    text: string, index: number, start: number, groups: Group[],
    closeParenthesis: (start: number, end: number) => void
): boolean {
    const first = text[index];
    if (first === '(' || first === '[') {
        const functionName = first === '(' ? text.slice(nameStart(text, index, start), index) : undefined;
        groups.push({ first, index, functionName });
        return true;
    }
    const current = groups.at(-1);
    if (current && first === closingDelimiter[current.first]) {
        groups.pop();
        if (first === ')' && !groups.length) closeParenthesis(current.index + 1, index);
        return true;
    }
    return false;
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
    let conditions: TextRange[] | undefined;
    let cursor: ScanResult['cursor'] | undefined;

    function finish(end: number, boundary: Boundary): Statement {
        const container = blocks[blocks.length - 1];
        const header = container === 'rules' && text[firstContent] === '@'
            ? atRule(text, firstContent, end, comments) : undefined;
        const statement = { container, start, end, colon, boundary, comments, header, conditions };
        spans.push(statement);
        start = end + 1;
        colon = -1;
        firstContent = -1;
        comments = undefined;
        conditions = undefined;
        return statement;
    }

    function recordCondition(start: number, end: number): void {
        if (blocks.at(-1) === 'rules' && text[firstContent] === '@') {
            (conditions ??= []).push({ start, end });
        }
    }

    function skipProtected(index: number, { comments: enclosedComments, end }: ProtectedToken): number {
        const next = end === -1 ? text.length : end;
        for (const comment of enclosedComments ?? []) {
            (comments ??= []).push(comment);
            chunks.push(text.slice(previousComment, comment.start), ' '.repeat(comment.end - comment.start));
            previousComment = comment.end;
        }
        if (offset > index && (end === -1 || offset < end)) {
            cursor = { blocked: true };
        }
        return next - 1;
    }

    function consumeBoundary(index: number): void {
        switch (text[index]) {
            case ':':
                if (colon === -1) colon = index;
                break;
            case '{': {
                const statement = finish(index, '{');
                recordDefinition(text, statement, atNames);
                blocks.push(bodyType(statement.container, statement.header));
                break;
            }
            case '}':
                finish(index, '}');
                if (blocks.length > 1) blocks.pop();
                break;
            case ';':
                finish(index, ';');
                break;
        }
    }

    function observeToken(index: number, protectedSpan: ProtectedToken | undefined): void {
        if (offset === index) cursor = { group: groups.at(-1) };
        if (!protectedSpan?.startsWithComment && firstContent === -1 && text[index].trim()) {
            firstContent = index;
        }
    }

    for (let index = 0; index < text.length; index++) {
        const protectedSpan = protectedToken(text, index);
        observeToken(index, protectedSpan);
        if (protectedSpan) {
            index = skipProtected(index, protectedSpan);
            continue;
        }
        if (!scanGroup(text, index, start, groups, recordCondition) && !groups.length) {
            consumeBoundary(index);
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

const namedValueRules = new Map([['decorator', '@decorator'], ['animation', '@keyframes']]);

function namedValues(property: Entry | undefined, parsed: ScanResult): Entry[] {
    const rule = namedValueRules.get(property?.name ?? '');
    if (!rule) return [];
    return Array.from(parsed.atNames.get(rule) ?? [], name => ({
        name, description: 'Named RCSS definition in this stylesheet.', caseSensitive: true
    }));
}

function valueCompletion(value: Entry, property: Entry | undefined, functionCall: boolean): Entry {
    const completion: Entry = {
        ...value,
        description: value.description ?? property?.description,
        references: value.references || property?.references,
        insertText: value.name,
        snippet: undefined,
    };
    if (!value.name.endsWith('()')) return completion;

    const name = value.name.slice(0, -2);
    if (functionCall) completion.insertText = name;
    else completion.snippet = name + '($1)$0';
    return completion;
}

function valueEntries(property: Entry | undefined, parsed: ScanResult, functionCall: boolean, includeVariables: boolean): readonly Entry[] {
    const entries = [...(property?.values ?? []), ...namedValues(property, parsed)];
    if (includeVariables && !entries.some(entry => entry.name === 'var()')) {
        entries.push(variables);
    }
    return entries.map(value => valueCompletion(value, property, functionCall));
}

function word(text: string, offset: number, span: TextRange): Token {
    const start = nameStart(text, offset, span.start);
    let end = offset;
    while (end < span.end && nameChar(text, end)) {
        end++;
    }
    return { prefix: text.slice(start, offset), value: text.slice(start, end), start, end };
}

function skipLineFeeds(text: string, boundary: number, direction: 1 | -1): number {
    while (text[direction === 1 ? boundary : boundary - 1] === '\n') {
        boundary += direction;
    }
    return boundary;
}

function wordTouchesJoinedFragment(text: string, token: Token, comments: readonly TextRange[] = []): boolean {
    let after = skipLineFeeds(text, token.end, 1);
    for (const comment of comments) {
        if (comment.start === after) {
            after = skipLineFeeds(text, comment.end, 1);
        }
    }
    if (after > token.end && nameChar(text, after)) {
        return true;
    }
    let before = skipLineFeeds(text, token.start, -1);
    for (let index = comments.length - 1; index >= 0; index--) {
        if (comments[index].end === before) {
            before = skipLineFeeds(text, comments[index].start, -1);
        }
    }
    return before < token.start && nameChar(text, before - 1);
}

function selectorContext(text: string, offset: number, span: Statement): CompletionContext | undefined {
    const token = word(text, offset, span);
    const colonPrefix = /:{1,2}$/.exec(text.slice(span.start, token.start))?.[0];
    if (!colonPrefix || text[token.start - colonPrefix.length - 1] === '\\') {
        return;
    }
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

function ruleContext(
    parsed: ScanResult, span: Statement, offset: number, options: RcssOptions, forCompletion: boolean
): CompletionContext | undefined {
    const { text, cursor: { group } } = parsed;
    const header = span.header;
    if (!header) {
        return !group || group.functionName === 'not' ? selectorContext(text, offset, span) : undefined;
    }
    if (offset >= header.start && offset <= header.end) {
        return directiveContext(text, offset, header, forCompletion);
    }
    if (header.name !== '@media') return;
    const feature = mediaFeatureSpan(text, group, span.end, header.end);
    if (feature) return declarationContext(parsed, offset, feature, options);
}

function directiveContext(text: string, offset: number, header: AtRuleHeader, forCompletion: boolean): CompletionContext | undefined {
    const { start, end, name } = header;
    if (forCompletion && name.length !== end - start) {
        return;
    }
    return { kind: 'atRule', token: { prefix: text.slice(start, offset), value: name, start, end }, entries: data.atDirectives };
}

function mediaFeatureSpan(
    text: string, group: Group | undefined, statementEnd: number, headerEnd: number
): DeclarationSpan | undefined {
    if (group?.first !== '(' || group.index < headerEnd) return;
    const start = group.index + 1;
    const closing = text.indexOf(')', start);
    const end = closing === -1 ? statementEnd : Math.min(closing, statementEnd);
    const colon = text.indexOf(':', start);
    return { start, end, colon: colon < end ? colon : -1, container: '@media' };
}

function valueContext(
    parsed: ScanResult, span: Statement, offset: number, options: RcssOptions
): CompletionContext | undefined {
    const group = parsed.cursor.group;
    if (!group) {
        return declarationContext(parsed, offset, span, options);
    }
    if (group.functionName !== 'var') {
        return;
    }
    const start = group.index + 1;
    if (span.colon >= 0 && !parsed.text.slice(start, offset).includes(',')) {
        return { kind: 'value', token: word(parsed.text, offset, { ...span, start }), entries: declaredVariables(parsed) };
    }
    return declarationContext(parsed, offset, span, options);
}

function activeStatement(text: string, parsed: ScanResult, offset: number, forCompletion: boolean): Statement | undefined {
    const { blocked, group } = parsed.cursor;
    if (blocked || group?.first === '[') return;
    const span = parsed.spans.find(statement => statement.start <= offset && offset <= statement.end);
    if (!span) return;
    if (forCompletion && wordTouchesJoinedFragment(text, word(parsed.text, offset, span), span.comments)) return;
    return span;
}

function context(text: string, offset: number, options: RcssOptions, forCompletion = false): CompletionContext | undefined {
    if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return;
    const parsed = scan(text, options.inline, offset);
    const span = activeStatement(text, parsed, offset, forCompletion);
    if (!span) return;
    return span.container === 'rules'
        ? ruleContext(parsed, span, offset, options, forCompletion)
        : valueContext(parsed, span, offset, options);
}

function normalizePropertyName(container: string, name: string): string {
    return container === '@media' ? name.toLowerCase() : name;
}

function isVariableName(container: string, name: string): boolean {
    return container === 'declarations' && /^--[\w-]+$/.test(name);
}

function propertyNameContext(
    text: string, offset: number, span: DeclarationSpan, entries: readonly Entry[]
): CompletionContext | undefined {
    const end = span.colon === -1 ? span.end : span.colon;
    const token = word(text, offset, { start: span.start, end });
    if (text.slice(span.start, token.start).trim() || text.slice(token.end, end).trim()) {
        return;
    }
    const properties = isVariableName(span.container, token.value)
        ? entries.concat(customVariable(token.value))
        : entries;
    const suffix = span.colon === -1 ? ': ' : '';
    return {
        kind: 'property',
        token: { ...token, value: normalizePropertyName(span.container, token.value) },
        entries: properties.map(entry => ({ ...entry, insertText: entry.name + suffix })),
    };
}

function declarationContext(
    parsed: ScanResult,
    offset: number,
    span: DeclarationSpan,
    options: RcssOptions
): CompletionContext | undefined {
    const text = parsed.text;
    const entries = propertyEntries(span.container, options);
    if (span.colon === -1 || offset <= span.colon) {
        return propertyNameContext(text, offset, span, entries);
    }
    const name = normalizePropertyName(span.container, text.slice(span.start, span.colon).trim());
    const property = entries.find(entry => entry.name === name);
    if (!property && !isVariableName(span.container, name)) {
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

function checkableValue(raw: string): { value: string; quoted: boolean } | undefined {
    // RmlUi handles variable expressions at compute time and accepts quoted single values.
    const quoted = /^(["'])([^"'\\]*)\1$/.exec(raw);
    if (!quoted && (/["'\\]/.test(raw) || /(^|[^\w-])var\(/.test(raw))) {
        return;
    }
    return { value: (quoted?.[2] ?? raw).toLowerCase(), quoted: Boolean(quoted) };
}

function rejectsNumericValue(value: string, type: string, units: readonly string[]): boolean {
    const numeric = numberWithUnit.exec(value);
    if (!numeric) {
        // Leave unusual numeric forms to the native parser.
        return /^[a-z-]+$|^calc\(/.test(value);
    }
    const [, number, unit] = numeric;
    return !units.includes(unit) && !(!unit && allowsBareZero.has(type) && Number(number) === 0);
}

function expectedNumericValues(units: readonly string[]): string[] {
    const descriptions = units.includes('') ? ['a unitless number'] : [];
    const namedUnits = units.filter(Boolean);
    if (namedUnits.length) descriptions.push(`a number with ${namedUnits.join(', ')}`);
    return descriptions;
}

interface InvalidValue {
    expected: string[];
    suggestion?: string;
}

function invalidValue(
    candidate: { value: string; quoted: boolean }, keywords: string[], units?: readonly string[]
): InvalidValue | undefined {
    const expected = units ? keywords.concat(expectedNumericValues(units)) : keywords;
    if (!expected.length) return;
    return { expected, suggestion: candidate.quoted ? undefined : similarName(candidate.value, keywords) };
}

function validateValue(property: Entry, raw: string): InvalidValue | undefined {
    const type = property.valueType;
    if (!type) return;

    const units = numericUnits[type];
    if (type !== 'keyword' && !units) {
        return;
    }
    const candidate = checkableValue(raw);
    if (!candidate) return;

    const keywords = (property.values ?? []).map(entry => entry.name);
    if (keywords.includes(candidate.value)) return;
    if (units && !rejectsNumericValue(candidate.value, type, units)) return;
    return invalidValue(candidate, keywords, units);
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
    // RmlUi's stylesheet character reader skips LF but passes through CR.
    return (result + text.slice(cursor, range.end)).replaceAll('\n', '');
}

function warning(code: RcssDiagnostic['code'], range: TextRange, message: string, suggestion?: string): RcssDiagnostic {
    return { code, message, start: range.start, end: range.end, severity: 'warning', suggestion };
}

function suggestionFor(name: string, range: TextRange, candidates: readonly string[]): string | undefined {
    // Comment-separated spellings may be diagnosed, but their ranges are not safe fixes.
    return name.length === range.end - range.start ? similarName(name, candidates) : undefined;
}

function unknownNameWarning(
    code: 'unknown-property' | 'unknown-at-rule', name: string, range: TextRange, message: string, candidates: readonly string[]
): RcssDiagnostic {
    const suggestion = suggestionFor(name, range, candidates);
    return warning(code, range, suggestion ? `${message} Did you mean ${suggestion}?` : message, suggestion);
}

function ruleWarning(span: Statement): RcssDiagnostic | undefined {
    const { header, boundary } = span;
    if (!header || header.name.length <= 1 || directives.has(header.name)) {
        return;
    }
    if (boundary === '{' || boundary === ';') {
        return unknownNameWarning('unknown-at-rule', header.name, header,
            `RmlUi 6.3 does not support ${header.name}.`, [...directives.keys()]);
    }
}

function valueWarning(property: Entry, value: string, range: TextRange): RcssDiagnostic | undefined {
    const invalid = validateValue(property, value);
    if (invalid) {
        const suggestion = value.length === range.end - range.start ? invalid.suggestion : undefined;
        return warning('invalid-value', range,
            `'${property.name}' expects ${invalid.expected.join(', ')} in RmlUi 6.3.`, suggestion);
    }
}

function mediaConditionWarning(
    source: string, masked: string, { start, end }: TextRange, comments: readonly TextRange[]
): RcssDiagnostic | undefined {
    const relativeColon = masked.slice(start, end).indexOf(':');
    if (relativeColon < 0) return;

    const colon = start + relativeColon;
    const nameRange = trimmed(masked, start, colon);
    const name = diagnosticText(source, nameRange, comments).toLowerCase();
    const property = mediaFeatures.find(feature => feature.name === name);
    if (!property) return;

    const valueRange = trimmed(masked, colon + 1, end);
    const value = diagnosticText(source, valueRange, comments);
    if (value) return valueWarning(property, value, valueRange);
}

function collectMediaWarnings(source: string, masked: string, span: Statement, diagnostics: RcssDiagnostic[]): void {
    if (span.boundary !== '{' || !span.conditions) return;

    const comments = span.comments ?? [];
    let commentIndex = 0;
    for (const condition of span.conditions) {
        const firstComment = commentIndex;
        while (commentIndex < comments.length && comments[commentIndex].end <= condition.end) commentIndex++;
        const item = mediaConditionWarning(source, masked, condition, comments.slice(firstComment, commentIndex));
        if (item) diagnostics.push(item);
    }
}

function declarationProperty(container: string, name: string): Entry | undefined {
    return container === 'declarations'
        ? propertyNames.get(name)
        : descriptors[container]?.find(entry => entry.name === name);
}

function unknownDeclarationWarning(
    container: string, name: string, range: TextRange, configured: ReadonlySet<string>
): RcssDiagnostic | undefined {
    if (container === 'declarations' && !configured.has(name)) {
        return unknownNameWarning('unknown-property', name, range, `Unknown RCSS property '${name}'.`, [...propertyNames.keys()]);
    }
    if (container === '@font-face') {
        return unknownNameWarning('unknown-property', name, range, `Unknown @font-face descriptor '${name}'.`,
            descriptors[container]?.map(entry => entry.name) ?? []);
    }
}

function declarationWarning(
    source: string, masked: string, span: Statement, configured: ReadonlySet<string>
): RcssDiagnostic | undefined {
    const { container, colon, comments } = span;
    if (colon < 0 || container !== 'declarations' && !descriptors[container]) return;

    const range = trimmed(masked, span.start, colon);
    const name = diagnosticText(source, range, comments);
    if (!/^[\w-]+$/.test(name) || name.startsWith('--')) {
        return;
    }
    const valueRange = trimmed(masked, colon + 1, span.end);
    const value = diagnosticText(source, valueRange, comments);
    if (!value) return;

    const property = declarationProperty(container, name);
    return property ? valueWarning(property, value, valueRange) : unknownDeclarationWarning(container, name, range, configured);
}

export function diagnose(text: string, options: RcssOptions = {}): RcssDiagnostic[] {
    const parsed = scan(text, options.inline);
    const configured = new Set(configuredProperties(options).map(entry => entry.name));
    const diagnostics: RcssDiagnostic[] = [];
    for (const span of parsed.spans) {
        const item = span.container === 'rules' ? ruleWarning(span) : declarationWarning(text, parsed.text, span, configured);
        if (item) diagnostics.push(item);
        if (span.header?.name === '@media') collectMediaWarnings(text, parsed.text, span, diagnostics);
    }
    return diagnostics;
}

export function getRcssFolds(text: string): TextRange[] {
    const parsed = scan(text);
    const ranges: TextRange[] = [];
    const open: TextRange[] = [];

    for (const span of parsed.spans) {
        if (span.boundary === '{') {
            const range = { start: trimmed(parsed.text, span.start, span.end).start, end: -1 };
            ranges.push(range);
            open.push(range);
        } else if (span.boundary === '}') {
            const range = open.pop();
            if (range) range.end = span.end;
        }
    }

    return ranges.filter(range => range.end >= 0);
}
