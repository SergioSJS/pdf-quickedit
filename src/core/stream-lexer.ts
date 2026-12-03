export type StreamToken =
  | { type: 'literal'; valueBytes: Uint8Array; start: number; end: number }
  | { type: 'hex'; hex: string; start: number; end: number }
  | { type: 'dict'; start: number; end: number }
  | { type: 'array_start'; start: number; end: number }
  | { type: 'array_end'; start: number; end: number }
  | { type: 'name'; value: string; start: number; end: number }
  | { type: 'number'; value: string; start: number; end: number }
  | { type: 'operator'; value: string; start: number; end: number };

export type InstructionOperand =
  | Exclude<StreamToken, { type: 'array_start' | 'array_end' }>
  | { type: 'array'; items: StreamToken[]; start: number; end: number };

export interface StreamInstruction {
  op: string;
  operands: InstructionOperand[];
  start: number;
  end: number;
}

const isWhitespace = (c: number): boolean =>
  c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c || c === 0x00;

const isDelimiter = (c: number): boolean =>
  c === 0x28 ||
  c === 0x29 ||
  c === 0x3c ||
  c === 0x3e ||
  c === 0x5b ||
  c === 0x5d ||
  c === 0x7b ||
  c === 0x7d ||
  c === 0x2f ||
  c === 0x25;

function bytesToLatin1Range(bytes: Uint8Array, start: number, end: number): string {
  let s = '';
  for (let i = start; i < end; i++) {
    s += String.fromCharCode(bytes[i]);
  }
  return s;
}

function bytesToLatin1(bytes: Uint8Array): string {
  return bytesToLatin1Range(bytes, 0, bytes.length);
}

export function latin1ToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

/**
 * Escapa uma string para literal PDF `( ... )` em WinAnsi/Latin1.
 */
export function escapePdfLiteral(str: string): Uint8Array {
  const escaped = str
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
  return latin1ToBytes(`(${escaped})`);
}

/**
 * Avança o índice além de uma string literal `(...)`, respeitando escapes e parênteses aninhados.
 */
function skipLiteralString(bytes: Uint8Array, pos: number): number {
  const len = bytes.length;
  let depth = 1;
  let i = pos + 1;
  while (i < len && depth > 0) {
    const c = bytes[i];
    if (c === 0x5c /* \ */) {
      i += 2;
    } else if (c === 0x28 /* ( */) {
      depth++;
      i++;
    } else if (c === 0x29 /* ) */) {
      depth--;
      i++;
    } else {
      i++;
    }
  }
  return Math.min(i, len);
}

/**
 * Avança o índice além de uma imagem inline `BI ... ID <dados binários> EI`.
 */
function skipInlineImage(bytes: Uint8Array, pos: number): number {
  const len = bytes.length;
  let i = pos;
  // Procura operador ID seguido de 1 whitespace
  while (i + 2 < len) {
    if (
      bytes[i] === 0x49 /* I */ &&
      bytes[i + 1] === 0x44 /* D */ &&
      (i === pos || isWhitespace(bytes[i - 1]) || isDelimiter(bytes[i - 1])) &&
      isWhitespace(bytes[i + 2])
    ) {
      i += 3;
      break;
    }
    i++;
  }
  // Procura delimitador \sEI(\s|$)
  while (i + 2 < len) {
    if (
      isWhitespace(bytes[i]) &&
      bytes[i + 1] === 0x45 /* E */ &&
      bytes[i + 2] === 0x49 /* I */ &&
      (i + 3 >= len || isWhitespace(bytes[i + 3]) || isDelimiter(bytes[i + 3]))
    ) {
      return i + 3;
    }
    i++;
  }
  return len;
}

/**
 * Tokenizer seguro de Content Streams PDF (lida com strings literais,
 * escapes, octais, hex, arrays, dicionários aninhados e imagens inline).
 */
export function tokenizeContentStream(bytes: Uint8Array): StreamToken[] {
  const len = bytes.length;
  const tokens: StreamToken[] = [];
  let i = 0;

  while (i < len) {
    if (isWhitespace(bytes[i])) {
      i++;
      continue;
    }
    if (bytes[i] === 0x25 /* % */) {
      while (i < len && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++;
      continue;
    }

    const start = i;
    const ch = bytes[i];

    // Literal string (...)
    if (ch === 0x28 /* ( */) {
      let depth = 1;
      i++;
      const chars: number[] = [];
      while (i < len && depth > 0) {
        const c = bytes[i];
        if (c === 0x5c /* \ */) {
          i++;
          if (i >= len) break;
          const esc = bytes[i];
          if (esc === 0x6e) { chars.push(0x0a); i++; }
          else if (esc === 0x72) { chars.push(0x0d); i++; }
          else if (esc === 0x74) { chars.push(0x09); i++; }
          else if (esc === 0x62) { chars.push(0x08); i++; }
          else if (esc === 0x66) { chars.push(0x0c); i++; }
          else if (esc === 0x0d) { i++; if (i < len && bytes[i] === 0x0a) i++; }
          else if (esc === 0x0a) { i++; }
          else if (esc >= 0x30 && esc <= 0x37) {
            let oct = String.fromCharCode(esc);
            i++;
            for (let k = 0; k < 2 && i < len && bytes[i] >= 0x30 && bytes[i] <= 0x37; k++) {
              oct += String.fromCharCode(bytes[i++]);
            }
            chars.push(parseInt(oct, 8) & 0xff);
          } else {
            chars.push(esc);
            i++;
          }
        } else if (c === 0x28) {
          depth++;
          chars.push(c);
          i++;
        } else if (c === 0x29) {
          depth--;
          if (depth > 0) chars.push(c);
          i++;
        } else {
          chars.push(c);
          i++;
        }
      }
      tokens.push({
        type: 'literal',
        valueBytes: Uint8Array.from(chars),
        start,
        end: i,
      });
      continue;
    }

    // Dict <<...>> or Hex <...>
    if (ch === 0x3c /* < */) {
      if (i + 1 < len && bytes[i + 1] === 0x3c) {
        let depth = 1;
        i += 2;
        while (i < len && depth > 0) {
          const c = bytes[i];
          if (c === 0x28 /* ( */) {
            i = skipLiteralString(bytes, i);
          } else if (c === 0x3c && i + 1 < len && bytes[i + 1] === 0x3c) {
            depth++;
            i += 2;
          } else if (c === 0x3c /* < */) {
            i++;
            while (i < len && bytes[i] !== 0x3e) i++;
            if (i < len && bytes[i] === 0x3e) i++;
          } else if (c === 0x3e && i + 1 < len && bytes[i + 1] === 0x3e) {
            depth--;
            i += 2;
          } else {
            i++;
          }
        }
        tokens.push({ type: 'dict', start, end: i });
      } else {
        i++;
        let hex = '';
        while (i < len && bytes[i] !== 0x3e) {
          const c = bytes[i++];
          if (!isWhitespace(c)) hex += String.fromCharCode(c);
        }
        if (i < len && bytes[i] === 0x3e) i++;
        tokens.push({ type: 'hex', hex, start, end: i });
      }
      continue;
    }

    if (ch === 0x5b /* [ */) {
      tokens.push({ type: 'array_start', start, end: i + 1 });
      i++;
      continue;
    }
    if (ch === 0x5d /* ] */) {
      tokens.push({ type: 'array_end', start, end: i + 1 });
      i++;
      continue;
    }

    if (ch === 0x2f /* / */) {
      i++;
      while (i < len && !isWhitespace(bytes[i]) && !isDelimiter(bytes[i])) i++;
      const name = bytesToLatin1Range(bytes, start, i);
      tokens.push({ type: 'name', value: name, start, end: i });
      continue;
    }

    while (i < len && !isWhitespace(bytes[i]) && !isDelimiter(bytes[i])) i++;
    if (i === start) {
      // Garantia anti-loop-infinito para delimitadores inesperados (ex.: '>', ')', '{', '}')
      i++;
      continue;
    }

    const word = bytesToLatin1Range(bytes, start, i);
    if (word === 'BI') {
      i = skipInlineImage(bytes, i);
      continue;
    }

    const isNum = /^[+-]?(\d+\.?\d*|\.\d+)$/.test(word);
    tokens.push({
      type: isNum ? 'number' : 'operator',
      value: word,
      start,
      end: i,
    });
  }

  return tokens;
}

export function parseInstructions(tokens: StreamToken[]): StreamInstruction[] {
  const instructions: StreamInstruction[] = [];
  let operands: InstructionOperand[] = [];
  let inArray = false;
  let arrayItems: StreamToken[] = [];
  let arrayStart = 0;

  for (const tok of tokens) {
    if (tok.type === 'array_start') {
      inArray = true;
      arrayItems = [];
      arrayStart = tok.start;
      continue;
    }
    if (tok.type === 'array_end') {
      inArray = false;
      operands.push({ type: 'array', items: arrayItems, start: arrayStart, end: tok.end });
      continue;
    }
    if (inArray) {
      arrayItems.push(tok);
      continue;
    }
    if (tok.type === 'operator') {
      const start = operands.length > 0 ? operands[0].start : tok.start;
      instructions.push({ op: tok.value, operands, start, end: tok.end });
      operands = [];
    } else {
      operands.push(tok);
    }
  }

  return instructions;
}

export function decodeTextToken(tok: StreamToken, cmap?: Map<string, string> | null): string {
  if (tok.type === 'literal') {
    return bytesToLatin1(tok.valueBytes);
  }
  if (tok.type === 'hex') {
    const hex = tok.hex.toUpperCase();
    if (cmap && cmap.size > 0) {
      let out = '';
      for (let i = 0; i < hex.length; ) {
        const k4 = hex.slice(i, i + 4);
        if (k4.length === 4 && cmap.has(k4)) {
          out += cmap.get(k4)!;
          i += 4;
          continue;
        }
        const k2 = hex.slice(i, i + 2);
        if (k2.length === 2 && cmap.has(k2)) {
          out += cmap.get(k2)!;
          i += 2;
          continue;
        }
        out += String.fromCharCode(parseInt(k2 || '20', 16));
        i += 2;
      }
      return out;
    }
    let out = '';
    for (let i = 0; i + 1 < hex.length; i += 2) {
      out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
    }
    return out;
  }
  return '';
}
