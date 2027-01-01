interface DecodedText {
    text: string;
    toSource(offset: number): number;
    fromSource(offset: number): number;
}

const named = { lt: '<', gt: '>', amp: '&', quot: '"' };
const entity = /&(lt|gt|amp|quot|#([0-9]{1,8})|#x([0-9a-fA-F]{1,8}));/g;
const identity = (offset: number) => offset;

function replacementFor([, name, decimal, hex]: RegExpMatchArray): string | undefined {
    if (!decimal && !hex) return named[name as keyof typeof named];
    const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return;
    return String.fromCodePoint(code);
}

export function decodeRmlEntities(source: string): DecodedText {
    // Both maps describe UTF-16 boundaries. An escaped code point is a single
    // source span even when it occupies a surrogate pair after decoding.
    let fromSource: Int32Array | undefined;
    let toSource: Int32Array | undefined;
    const chunks: string[] = [];
    let copied = 0;
    let decoded = 0;

    function copyThrough(end: number): void {
        chunks.push(source.slice(copied, end));
        while (copied < end) {
            fromSource![copied] = decoded;
            toSource![decoded] = copied;
            copied++;
            decoded++;
        }
    }

    for (const match of source.matchAll(entity)) {
        const raw = match[0];
        const replacement = replacementFor(match);
        if (!replacement) continue;

        fromSource ??= new Int32Array(source.length + 1);
        toSource ??= new Int32Array(source.length + 1);
        copyThrough(match.index);
        chunks.push(replacement);
        fromSource.fill(decoded, copied, copied + raw.length);
        toSource.fill(copied, decoded, decoded + replacement.length);
        copied += raw.length;
        decoded += replacement.length;
    }

    if (!fromSource || !toSource) return { text: source, fromSource: identity, toSource: identity };
    copyThrough(source.length);
    fromSource[copied] = decoded;
    toSource[decoded] = copied;
    const sourceOffsets = fromSource;
    const decodedOffsets = toSource;
    return {
        text: chunks.join(''),
        fromSource: (offset) => sourceOffsets[offset],
        toSource: (offset) => decodedOffsets[offset],
    };
}
