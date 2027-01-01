import rmlData from '../data/rml.html-data.json';
import rcssData from '../data/rcss.css-data.json';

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

export interface RmlHover extends OffsetRange, Documentation {
    label: string;
    kind: CompletionKind;
}

export interface RmlCompletion extends RmlHover {
    filterText?: string;
    insertText?: string;
    snippet?: string;
}

export interface InlineRcssRegion extends OffsetRange {
    kind: 'style-element' | 'style-attribute';
}

export interface RmlLink extends OffsetRange {
    target: string;
}

export interface RmlSymbol extends OffsetRange {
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

function readTag(text: string, start: number): TagToken {
    const closing = text[start + 1] === '/';
    const nameStart = start + (closing ? 2 : 1);
    const name = readName(text, nameStart);
    const nameEnd = nameStart + name.length;
    const attributes: AttributeToken[] = [];
    let position = nameEnd;

    while (position < text.length && text[position] !== '>' && text[position] !== '<') {
        if (text.startsWith('/>', position)) break;
        const attributeName = readName(text, position);
        if (!attributeName) {
            position++;
            continue;
        }

        const attribute: AttributeToken = {
            name: attributeName.toLowerCase(),
            start: position,
            end: position + attributeName.length
        };
        attributes.push(attribute);
        position = skipWhitespace(text, attribute.end);
        if (text[position] !== '=') continue;

        const equals = position;
        position = skipWhitespace(text, position + 1);
        const delimiter = text[position];
        if (delimiter === '"' || delimiter === "'") {
            const valueStart = position + 1;
            const quoteEnd = text.indexOf(delimiter, valueStart);
            const complete = quoteEnd !== -1;
            attribute.value = { start: valueStart, end: complete ? quoteEnd : text.length, equals, quoted: true, complete };
            position = complete ? quoteEnd + 1 : text.length;
        } else {
            const valueStart = position;
            while (position < text.length && !/[\s<>]/.test(text[position]) &&
                !text.startsWith('/>', position)) {
                position++;
            }
            attribute.value = { start: valueStart, end: position, equals, quoted: false, complete: position > valueStart };
        }
    }

    const selfClosing = text.startsWith('/>', position);
    const terminated = selfClosing || text[position] === '>';
    return {
        kind: 'tag',
        name: name.toLowerCase(),
        start,
        end: position + (selfClosing ? 2 : Number(terminated)),
        nameStart,
        nameEnd,
        attributes,
        closing,
        selfClosing,
        terminated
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
        if (text.startsWith('<!--', start)) {
            markup.lastIndex = skipDelimited(text, start + 4, '-->');
            continue;
        }
        if (text.startsWith('<![CDATA[', start)) {
            markup.lastIndex = skipDelimited(text, start + 9, ']]>');
            continue;
        }
        if (text.startsWith('<?', start)) {
            markup.lastIndex = skipDelimited(text, start + 2, '?>');
            continue;
        }
        if (text.startsWith('<!', start)) {
            markup.lastIndex = skipDelimited(text, start + 2, '>');
            continue;
        }

        const tag = readTag(text, start);
        yield tag;
        markup.lastIndex = tag.end;
        if (tag.closing || tag.selfClosing || !tag.terminated) continue;

        if (tag.name !== 'style' && tag.name !== 'script') continue;
        const rawClose = tag.name === 'style' ? /<\/style\s*>/gi : /<\/script\s*>/gi;
        rawClose.lastIndex = tag.end;
        const body: RawToken = { kind: tag.name, start: tag.end, end: rawClose.exec(text)?.index ?? text.length };
        yield body;
        markup.lastIndex = body.end;
    }
}

// Track the nearest entry for each name, so repeated unmatched end tags never rescan the stack.
class OpenElements {
    private entries: { name: string; symbol?: RmlSymbol; previousIndex?: number }[] = [];
    private latest = new Map<string, number>();

    get current() {
        return this.entries[this.entries.length - 1];
    }

    push(name: string, symbol?: RmlSymbol) {
        const previousIndex = this.latest.get(name);
        this.latest.set(name, this.entries.length);
        this.entries.push({ name, symbol, previousIndex });
    }

    close(tag: TagToken) {
        const index = this.latest.get(tag.name);
        if (index === undefined) return;
        while (this.entries.length > index) {
            const entry = this.entries[this.entries.length - 1];
            this.entries.pop();
            if (entry.previousIndex === undefined) this.latest.delete(entry.name);
            else this.latest.set(entry.name, entry.previousIndex);
            if (entry.symbol) {
                entry.symbol.end = this.entries.length === index ? tag.end : tag.start;
            }
        }
    }
}

function tagAt(text: string, offset: number, stack?: OpenElements): TagToken | null {
    for (const tag of scanMarkup(text, offset)) {
        if (tag.start >= offset) break;
        if (tag.kind !== 'tag') continue;
        if (offset < tag.end || (offset === tag.end && !tag.terminated)) return tag;
        if (!stack || !tag.terminated || !tag.name || tag.selfClosing) continue;
        if (!tag.closing) {
            stack.push(tag.name);
        } else {
            stack.close(tag);
        }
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

function classNames(text: string, prefix: string): Set<string> {
    const names = new Set<string>();
    for (const tag of scanMarkup(text)) {
        if (tag.kind !== 'tag' || tag.closing) continue;
        for (const attribute of tag.attributes) {
            const value = attribute.value;
            if (attribute.name !== 'class' || !value?.complete) continue;
            for (const [name] of text.slice(value.start, value.end).matchAll(/\S+/g)) {
                if (!name.toLowerCase().startsWith(prefix) || !/^[-\p{L}\p{N}_.:]+$/u.test(name)) continue;
                names.add(name);
                if (names.size >= 128) return names;
            }
        }
    }
    return names;
}

function familyCandidates(text: string, prefix: string, attributes: AttributeEntry[]): DocumentedEntry[] {
    const pattern = attributePatterns.find(entry =>
        placeholderNames.has(entry.name) && prefix.startsWith(entry.name.slice(0, -1))
    );
    if (!pattern) return [];

    let names: string[] = [];
    switch (pattern.name) {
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
    return names.map(name => ({ ...pattern, name: pattern.name.slice(0, -1) + name }));
}

function attributeSuggestions(
    text: string, tag: TagToken, offset: number, start: number, end: number, active?: AttributeToken
): RmlCompletion[] {
    const prefix = text.slice(start, offset).toLowerCase();
    const existing = new Set(tag.attributes.filter(attribute => attribute !== active).map(attribute => attribute.name));
    const attributes = attributesFor(tag.name);
    const candidates = new Map([...familyCandidates(text, prefix, attributes), ...attributes]
        .map(attribute => [attribute.name, attribute]));
    const suggestions = [...candidates.values()]
        .filter(attribute => attribute.name.toLowerCase().startsWith(prefix) && !existing.has(attribute.name.toLowerCase()))
        .map(attribute => asItem(attribute, 'attribute', start, end));

    for (const pattern of attributePatterns) {
        const placeholder = placeholderNames.get(pattern.name);
        const base = pattern.name.slice(0, -1);
        if (!placeholder || (!base.startsWith(prefix) && !prefix.startsWith(base))) continue;
        const typedSuffix = prefix.startsWith(base) ? text.slice(start + base.length, end) : '';
        const suffix = typedSuffix || placeholder;
        const snippet = base + '${1:' + suffix + '}' + (active?.value ? '$0' : '="$0"');
        suggestions.push(asItem(pattern, 'attribute', start, end, { snippet, filterText: base + suffix }));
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

export function getRmlCompletions(text: string, offset: number): RmlCompletion[] {
    const stack = new OpenElements();
    const tag = tagAt(text, offset, stack);
    if (!tag || offset < tag.nameStart) return [];
    if (offset <= tag.nameEnd) {
        const prefix = text.slice(tag.nameStart, offset).toLowerCase();
        if (tag.closing) {
            const open = stack.current;
            if (!open || !open.name.startsWith(prefix)) return [];
            const entry = tags.get(open.name) ?? { name: open.name };
            const close = tag.terminated ? '' : '>';
            return [asItem(entry, 'tag', tag.nameStart, tag.nameEnd, { insertText: open.name + close })];
        }
        return data.tags.filter(entry => entry.name.startsWith(prefix))
            .map(entry => asItem(entry, 'tag', tag.nameStart, tag.nameEnd));
    }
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

export function getRmlHover(text: string, offset: number): RmlHover | null {
    const tag = tagAt(text, offset);
    if (!tag) return null;
    if (offset >= tag.nameStart && offset < tag.nameEnd) {
        const entry = tags.get(tag.name);
        return entry ? asItem(entry, 'tag', tag.nameStart, tag.nameEnd) : null;
    }
    if (tag.closing) return null;
    for (const attribute of tag.attributes) {
        if (offset >= attribute.start && offset < attribute.end) {
            const entry = documentedAttribute(attributesFor(tag.name), attribute.name);
            return entry ? asItem(entry, 'attribute', attribute.start, attribute.end, { label: attribute.name }) : null;
        }
        const value = attribute.value;
        if (value && offset >= value.start && offset < value.end) {
            const entry = documentedAttribute(attributesFor(tag.name), attribute.name);
            const valueText = text.slice(value.start, value.end).toLowerCase();
            const option = entry?.values?.find(item => item.name.toLowerCase() === valueText);
            return option ? asItem(option, 'value', value.start, value.end, {
                description: option.description ?? entry?.description,
                references: option.references ?? entry?.references
            }) : null;
        }
    }
    return null;
}

function* inlineRcssRegions(text: string, lastStart?: number): Generator<InlineRcssRegion> {
    for (const token of scanMarkup(text, lastStart)) {
        if (token.kind === 'style') {
            yield { start: token.start, end: token.end, kind: 'style-element' };
        }
        if (token.kind !== 'tag' || token.closing) continue;
        for (const attribute of token.attributes) {
            if (attribute.name === 'style' && attribute.value) {
                yield { start: attribute.value.start, end: attribute.value.end, kind: 'style-attribute' };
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

function decodeEntities(value: string): string {
    const named = new Map([['lt', '<'], ['gt', '>'], ['quot', '"'], ['amp', '&'], ['nbsp', '\u00a0']]);
    return value.replace(/&(lt|gt|quot|amp|nbsp|#[0-9]+|#x[\da-fA-F]+);/g, (entity, name: string) => {
        const replacement = named.get(name);
        if (replacement !== undefined) return replacement;
        const code = name.startsWith('#x') ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
        return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : entity;
    });
}

const linkAttributes = new Map([['link', 'href'], ['script', 'src'], ['img', 'src']]);

export function getRmlLinks(text: string): RmlLink[] {
    const links: RmlLink[] = [];
    for (const tag of scanMarkup(text)) {
        if (tag.kind !== 'tag' || tag.closing) continue;
        const name = linkAttributes.get(tag.name);
        const value = tag.attributes.find(entry => entry.name === name)?.value;
        if (!value?.complete) continue;
        if (tag.name === 'img' && tag.attributes.some(entry => entry.name === 'sprite')) continue;

        const rawPath = text.slice(value.start, value.end);
        const trimmed = rawPath.trim();
        if (!trimmed) continue;
        const start = value.start + rawPath.indexOf(trimmed);
        links.push({ start, end: start + trimmed.length, target: decodeEntities(trimmed) });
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
        const idValue = id?.complete && decodeEntities(text.slice(id.start, id.end));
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
        if (!tag.selfClosing) stack.push(tag.name, symbol);
    }
    return roots;
}
