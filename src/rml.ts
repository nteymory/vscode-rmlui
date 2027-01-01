import rmlData from '../data/rml.html-data.json';
import rcssData from '../data/rcss.css-data.json';
import { decodeRmlEntities } from './rml-entities';

interface OffsetRange {
    start: number;
    end: number;
}

interface Documentation {
    description?: string;
    references?: { name: string; url: string }[];
}

interface DocumentedEntry extends Documentation {
    name: string;
}

interface AttributeEntry extends DocumentedEntry {
    values?: DocumentedEntry[];
}

interface TagEntry extends DocumentedEntry {
    attributes: AttributeEntry[];
}

type CompletionKind = 'tag' | 'attribute' | 'value';

interface RmlHover extends OffsetRange, Documentation {
    label: string;
    kind: CompletionKind;
}

interface RmlCompletion extends RmlHover {
    filterText?: string;
    insertText?: string;
    snippet?: string;
}

type InlineRcssRegion = OffsetRange & (
    { kind: 'style-element' } | { kind: 'style-attribute'; quoted: boolean }
);

interface RmlLink extends OffsetRange {
    target: string;
}

interface RmlSymbol extends OffsetRange {
    name: string;
    detail: string;
    selectionStart: number;
    selectionEnd: number;
    children: RmlSymbol[];
}

interface AttributeValue extends OffsetRange {
    equals: number;
    quoted: boolean;
    complete: boolean;
}

interface AttributeToken extends OffsetRange {
    name: string;
    value?: AttributeValue;
}

interface TagToken extends OffsetRange {
    kind: 'tag';
    name: string;
    nameStart: number;
    nameEnd: number;
    attributes: AttributeToken[];
    closing: boolean;
    selfClosing: boolean;
    terminated: boolean;
}

interface RawToken extends OffsetRange {
    kind: 'style' | 'script';
}

const data: { tags: TagEntry[]; globalAttributes: AttributeEntry[]; attributePatterns: DocumentedEntry[] } = rmlData;

const tags = new Map(data.tags.map(tag => [tag.name, tag]));
const attributePatterns = data.attributePatterns.filter(entry => entry.name.endsWith('*'));
const placeholderNames = new Map([
    ['data-alias-*', 'alias'],
    ['data-attr-*', 'attribute'],
    ['data-attrif-*', 'attribute'],
    ['data-class-*', 'class'],
    ['data-event-*', 'event'],
    ['data-style-*', 'property']
]);
const bindingPatterns = attributePatterns.flatMap(entry => {
    const placeholder = placeholderNames.get(entry.name);
    return placeholder ? [{ entry, base: entry.name.slice(0, -1), placeholder }] : [];
});

const namePattern = /[-\p{L}\p{N}_.:]+/uy;

function readName(text: string, start: number): string {
    namePattern.lastIndex = start;
    return namePattern.exec(text)?.[0] ?? '';
}

function skipWhitespace(text: string, start: number): number {
    while (start < text.length && /\s/.test(text[start])) {
        start++;
    }
    return start;
}

function skipDelimited(text: string, start: number, delimiter: string): number {
    const end = text.indexOf(delimiter, start);
    return end === -1 ? text.length : end + delimiter.length;
}

function readAttributeValue(text: string, equals: number): { value: AttributeValue; next: number } {
    const position = skipWhitespace(text, equals + 1);
    const delimiter = text[position];
    if (delimiter === '"' || delimiter === "'") {
        const start = position + 1;
        const quoteEnd = text.indexOf(delimiter, start);
        const complete = quoteEnd !== -1;
        const end = complete ? quoteEnd : text.length;
        return { value: { start, end, equals, quoted: true, complete }, next: end + Number(complete) };
    }

    let end = position;
    while (end < text.length && !/[\s<>]/.test(text[end]) && !text.startsWith('/>', end)) {
        end++;
    }
    return { value: { start: position, end, equals, quoted: false, complete: end > position }, next: end };
}

// Zero means the current tag is incomplete. An undefined boundary is still inside it.
function tagBoundary(text: string, position: number): 0 | 1 | 2 | undefined {
    if (text.startsWith('/>', position)) return 2;
    if (text[position] === '>') return 1;
    if (position === text.length || text[position] === '<') return 0;
}

function readTag(text: string, start: number): TagToken {
    const closing = text[start + 1] === '/';
    const nameStart = start + (closing ? 2 : 1);
    const name = readName(text, nameStart);
    const nameEnd = nameStart + name.length;
    const attributes: AttributeToken[] = [];
    let position = nameEnd;
    let boundary: 0 | 1 | 2 | undefined;

    while ((boundary = tagBoundary(text, position)) === undefined) {
        const attributeName = readName(text, position);
        if (!attributeName) {
            position++;
            continue;
        }

        const attribute: AttributeToken = {
            name: attributeName,
            start: position,
            end: position + attributeName.length
        };
        attributes.push(attribute);
        position = skipWhitespace(text, attribute.end);
        if (text[position] !== '=') continue;

        const { value, next } = readAttributeValue(text, position);
        attribute.value = value;
        position = next;
    }

    return {
        kind: 'tag',
        name: name.toLowerCase(),
        start,
        end: position + boundary,
        nameStart,
        nameEnd,
        attributes,
        closing,
        selfClosing: boundary === 2,
        terminated: boundary !== 0
    };
}

function skipInterpolation(text: string, start: number): number {
    let quote: string | undefined;
    for (let position = start; position < text.length; position++) {
        const char = text[position];
        if (quote) {
            if (char === '\\') position++;
            else if (char === quote) quote = undefined;
        } else if (char === '"' || char === "'") {
            quote = char;
        } else if (text.startsWith('}}', position)) {
            return position + 2;
        }
    }
    return text.length;
}

const skippedMarkup = [
    ['<!--', '-->'],
    ['<![CDATA[', ']]>'],
    ['<?', '?>'],
    ['<!', '>'],
];

function rawBody(text: string, tag: TagToken): RawToken | undefined {
    if (tag.closing || tag.selfClosing || !tag.terminated) return;
    if (tag.name !== 'style' && tag.name !== 'script') return;

    const rawClose = tag.name === 'style' ? /<\/style\s*>/gi : /<\/script\s*>/gi;
    rawClose.lastIndex = tag.end;
    return { kind: tag.name, start: tag.end, end: rawClose.exec(text)?.index ?? text.length };
}

// Keep offsets in UTF-16 to match VS Code and recover at the next '<' in an incomplete tag.
function* scanMarkup(text: string, lastStart = text.length): Generator<TagToken | RawToken> {
    const markup = /<|\{\{/g;
    for (let match; (match = markup.exec(text));) {
        const start = match.index;
        if (start > lastStart) break;
        if (match[0] === '{{') {
            markup.lastIndex = skipInterpolation(text, start + 2);
            continue;
        }
        const delimiters = skippedMarkup.find(([begin]) => text.startsWith(begin, start));
        if (delimiters) {
            const [begin, end] = delimiters;
            markup.lastIndex = skipDelimited(text, start + begin.length, end);
            continue;
        }

        const tag = readTag(text, start);
        yield tag;
        markup.lastIndex = tag.end;
        const body = rawBody(text, tag);
        if (body) {
            yield body;
            markup.lastIndex = body.end;
        }
    }
}

// Track the nearest entry for each name, so repeated unmatched end tags never rescan the stack.
class OpenElements {
    private entries: { name: string; start: number; symbol?: RmlSymbol; previousIndex?: number }[] = [];
    private latest = new Map<string, number>();

    get current() {
        return this.entries[this.entries.length - 1];
    }

    push({ name, start }: TagToken, symbol?: RmlSymbol) {
        const previousIndex = this.latest.get(name);
        this.latest.set(name, this.entries.length);
        this.entries.push({ name, start, symbol, previousIndex });
    }

    visit(tag: TagToken) {
        if (!tag.terminated || !tag.name || tag.selfClosing) return;
        if (tag.closing) this.close(tag);
        else this.push(tag);
    }

    close(tag: TagToken) {
        const index = this.latest.get(tag.name);
        if (index === undefined) return;
        const { start } = this.entries[index];
        while (this.entries.length > index) {
            const entry = this.entries[this.entries.length - 1];
            this.entries.pop();
            if (entry.previousIndex === undefined) this.latest.delete(entry.name);
            else this.latest.set(entry.name, entry.previousIndex);
            if (entry.symbol) {
                entry.symbol.end = this.entries.length === index ? tag.end : tag.start;
            }
        }
        return start;
    }
}

function tagAt(text: string, offset: number, stack?: OpenElements): TagToken | null {
    for (const tag of scanMarkup(text, offset)) {
        if (tag.start >= offset) break;
        if (tag.kind !== 'tag') continue;
        if (offset < tag.end || (offset === tag.end && !tag.terminated)) return tag;
        stack?.visit(tag);
    }
    return null;
}

function attributesFor(tagName: string): AttributeEntry[] {
    const tag = tags.get(tagName);
    const local = (tag?.attributes ?? []).map(attribute => ({
        ...attribute,
        references: attribute.references ?? tag?.references
    }));
    return [...new Map([...data.globalAttributes, ...local].map(attribute => [attribute.name, attribute])).values()];
}

function documentedAttribute(attributes: AttributeEntry[], name: string): AttributeEntry | undefined {
    return attributes.find(attribute => attribute.name === name) ??
        attributePatterns.find(pattern => name.length >= pattern.name.length &&
            name.startsWith(pattern.name.slice(0, -1)));
}

function asItem(
    entry: DocumentedEntry,
    kind: CompletionKind,
    start: number,
    end: number,
    extra?: Partial<Omit<RmlCompletion, keyof OffsetRange | 'kind'>>
): RmlCompletion {
    return {
        label: entry.name,
        kind,
        start,
        end,
        description: entry.description,
        references: entry.references,
        ...extra
    };
}

function* openingTags(text: string): Generator<TagToken> {
    for (const tag of scanMarkup(text)) {
        if (tag.kind === 'tag' && !tag.closing) yield tag;
    }
}

function* attributeClasses(text: string, attributes: AttributeToken[]): Generator<string> {
    for (const { name, value } of attributes) {
        if (name === 'class' && value?.complete) {
            for (const [className] of text.slice(value.start, value.end).matchAll(/\S+/g)) {
                yield className;
            }
        }
    }
}

function classNames(text: string, prefix: string): Set<string> {
    const names = new Set<string>();
    for (const tag of openingTags(text)) {
        for (const name of attributeClasses(text, tag.attributes)) {
            if (!name.toLowerCase().startsWith(prefix) || !/^[-\p{L}\p{N}_.:]+$/u.test(name)) continue;
            names.add(name);
            if (names.size >= 128) return names;
        }
    }
    return names;
}

function familyCandidates(text: string, prefix: string, attributes: AttributeEntry[]): DocumentedEntry[] {
    const pattern = bindingPatterns.find(({ base }) => prefix.startsWith(base));
    if (!pattern) return [];

    let names: string[] = [];
    switch (pattern.entry.name) {
        case 'data-class-*':
            names = [...classNames(text, prefix.slice('data-class-'.length))];
            break;
        case 'data-attr-*':
        case 'data-attrif-*':
            names = attributes.map(attribute => attribute.name).filter(name => !name.startsWith('data-'));
            break;
        case 'data-style-*':
            names = rcssData.properties.map(property => property.name);
            break;
    }
    return names.map(name => ({ ...pattern.entry, name: pattern.base + name }));
}

function attributeSuggestions(
    text: string, tag: TagToken, offset: number, start: number, end: number, active?: AttributeToken
): RmlCompletion[] {
    const prefix = text.slice(start, offset).toLowerCase();
    const existing = new Set(tag.attributes.filter(attribute => attribute !== active).map(attribute => attribute.name));
    const attributes = attributesFor(tag.name);
    const candidates = new Map([...familyCandidates(text, prefix, attributes), ...attributes]
        .map(attribute => [attribute.name, attribute]));
    const literalItems = [...candidates.values()]
        .filter(attribute => attribute.name.toLowerCase().startsWith(prefix) && !existing.has(attribute.name))
        .map(attribute => asItem(attribute, 'attribute', start, end));
    return literalItems.concat(bindingSuggestions({ start, end }, prefix, existing, active));
}

function bindingSuggestions(
    { start, end }: OffsetRange, prefix: string, existing: Set<string>, active?: AttributeToken
): RmlCompletion[] {
    const suggestions: RmlCompletion[] = [];
    const activeName = active?.name ?? '';
    const matchingPatterns = bindingPatterns.filter(({ base }) => base.startsWith(prefix) || prefix.startsWith(base));
    const valueSuffix = active?.value ? '$0' : '="$0"';
    for (const { entry, base, placeholder } of matchingPatterns) {
        const matchesFamily = activeName.slice(0, base.length).toLowerCase() === base;
        const typedSuffix = matchesFamily ? activeName.slice(base.length) : '';
        const suffix = typedSuffix || placeholder;
        const filterText = base + suffix;
        if (existing.has(filterText)) continue;
        const snippet = base + '${1:' + suffix + '}' + valueSuffix;
        suggestions.push(asItem(entry, 'attribute', start, end, { snippet, filterText }));
    }
    return suggestions;
}

function valueSuggestions(text: string, entry: AttributeEntry | undefined, value: AttributeValue, offset: number): RmlCompletion[] {
    if (offset < value.start || !entry?.values || /[\r\n]/.test(text.slice(value.start, value.end))) return [];
    const prefix = text.slice(value.start, offset).toLowerCase();
    return entry.values
        .filter(option => option.name.toLowerCase().startsWith(prefix))
        .map(option => asItem(option, 'value', value.start, value.end, {
            description: option.description ?? entry.description,
            references: option.references ?? entry.references,
            insertText: value.quoted ? option.name : `"${option.name}"`
        }));
}

function tagSuggestions(text: string, tag: TagToken, offset: number, stack: OpenElements): RmlCompletion[] {
    const prefix = text.slice(tag.nameStart, offset).toLowerCase();
    if (!tag.closing) {
        return data.tags.filter(entry => entry.name.startsWith(prefix))
            .map(entry => asItem(entry, 'tag', tag.nameStart, tag.nameEnd));
    }

    const open = stack.current;
    if (!open || !open.name.startsWith(prefix)) return [];
    const entry = tags.get(open.name) ?? { name: open.name };
    const close = tag.terminated ? '' : '>';
    return [asItem(entry, 'tag', tag.nameStart, tag.nameEnd, { insertText: open.name + close })];
}

export function getRmlCompletions(text: string, offset: number): RmlCompletion[] {
    const stack = new OpenElements();
    const tag = tagAt(text, offset, stack);
    if (!tag || offset < tag.nameStart) return [];
    if (offset <= tag.nameEnd) return tagSuggestions(text, tag, offset, stack);
    if (!tag.name || tag.closing) return [];

    for (const attribute of tag.attributes) {
        if (offset >= attribute.start && offset <= attribute.end) {
            return attributeSuggestions(text, tag, offset, attribute.start, attribute.end, attribute);
        }
        const value = attribute.value;
        if (value && offset > value.equals && offset <= value.end) {
            const entry = documentedAttribute(attributesFor(tag.name), attribute.name);
            return valueSuggestions(text, entry, value, offset);
        }
    }
    if (!/\s/.test(text[offset - 1])) return [];
    return attributeSuggestions(text, tag, offset, offset, offset);
}

function containsOffset(range: OffsetRange, offset: number): boolean {
    return range.start <= offset && offset < range.end;
}

// Only the link and progress handlers lowercase these attribute values in RmlUi 6.3.
function valueIgnoresCase(tag: string, attribute: string): boolean {
    if (tag === 'link') return attribute === 'type';
    if (tag === 'progress' || tag === 'progressbar') return attribute === 'direction' || attribute === 'start-edge';
    return false;
}

function attributeHover(text: string, tag: TagToken, attribute: AttributeToken, offset: number): RmlHover | null {
    const entry = documentedAttribute(attributesFor(tag.name), attribute.name);
    if (!entry) return null;
    if (containsOffset(attribute, offset)) {
        return asItem(entry, 'attribute', attribute.start, attribute.end, { label: attribute.name });
    }

    const value = attribute.value;
    if (!value || !entry.values) return null;
    const decoded = decodeRmlEntities(text.slice(value.start, value.end)).text;
    const valueText = valueIgnoresCase(tag.name, attribute.name) ? decoded.toLowerCase() : decoded;
    const option = entry.values.find(item => item.name === valueText);
    return option ? asItem(option, 'value', value.start, value.end, {
        description: option.description ?? entry.description,
        references: option.references ?? entry.references
    }) : null;
}

export function getRmlHover(text: string, offset: number): RmlHover | null {
    const tag = tagAt(text, offset);
    if (!tag) return null;
    if (offset >= tag.nameStart && offset < tag.nameEnd) {
        const entry = tags.get(tag.name);
        return entry ? asItem(entry, 'tag', tag.nameStart, tag.nameEnd) : null;
    }
    if (tag.closing) return null;
    const attribute = tag.attributes.find(item => containsOffset(item, offset) ||
        (item.value && containsOffset(item.value, offset)));
    return attribute ? attributeHover(text, tag, attribute, offset) : null;
}

function* inlineRcssRegions(text: string, lastStart?: number): Generator<InlineRcssRegion> {
    for (const token of scanMarkup(text, lastStart)) {
        if (token.kind === 'style') {
            yield { start: token.start, end: token.end, kind: 'style-element' };
        }
        if (token.kind !== 'tag' || token.closing) continue;
        for (const attribute of token.attributes) {
            if (attribute.name === 'style' && attribute.value) {
                const { start, end, quoted } = attribute.value;
                yield { start, end, kind: 'style-attribute', quoted };
            }
        }
    }
}

export function getInlineRcss(text: string, offset: number): InlineRcssRegion | null {
    for (const region of inlineRcssRegions(text, offset)) {
        if (region.start > offset) break;
        if (offset <= region.end) return region;
    }
    return null;
}

export function getInlineRcssRegions(text: string): InlineRcssRegion[] {
    return [...inlineRcssRegions(text)];
}

const linkAttributes = new Map([['link', 'href'], ['script', 'src'], ['img', 'src']]);

export function getRmlLinks(text: string): RmlLink[] {
    const links: RmlLink[] = [];
    for (const tag of openingTags(text)) {
        const name = linkAttributes.get(tag.name);
        const value = tag.attributes.find(entry => entry.name === name)?.value;
        if (!value?.complete) continue;
        if (tag.name === 'img' && tag.attributes.some(entry => entry.name === 'sprite')) continue;

        const rawPath = text.slice(value.start, value.end);
        const trimmed = rawPath.trim();
        if (!trimmed) continue;
        const start = value.start + rawPath.indexOf(trimmed);
        links.push({ start, end: start + trimmed.length, target: decodeRmlEntities(trimmed).text });
    }
    return links;
}

export function getRmlSymbols(text: string): RmlSymbol[] {
    const roots: RmlSymbol[] = [];
    const stack = new OpenElements();
    for (const tag of scanMarkup(text)) {
        if (tag.kind !== 'tag' || !tag.terminated || !tag.name) continue;
        if (tag.closing) {
            stack.close(tag);
            continue;
        }

        const id = tag.attributes.find(attribute => attribute.name === 'id')?.value;
        const idValue = id?.complete && decodeRmlEntities(text.slice(id.start, id.end)).text;
        const symbol: RmlSymbol = {
            name: idValue ? `${tag.name}#${idValue}` : tag.name,
            detail: '',
            start: tag.start,
            end: tag.selfClosing ? tag.end : text.length,
            selectionStart: tag.nameStart,
            selectionEnd: tag.nameEnd,
            children: []
        };
        const parent = stack.current?.symbol;
        (parent?.children ?? roots).push(symbol);
        if (!tag.selfClosing) stack.push(tag, symbol);
    }
    return roots;
}

export function getRmlFolds(text: string): OffsetRange[] {
    const folds: OffsetRange[] = [];
    const stack = new OpenElements();
    for (const tag of scanMarkup(text)) {
        if (tag.kind !== 'tag' || !tag.terminated || !tag.name || tag.selfClosing) continue;
        if (!tag.closing) {
            stack.push(tag);
            continue;
        }
        const start = stack.close(tag);
        if (start !== undefined) folds.push({ start, end: tag.end });
    }
    return folds;
}
