/**
 * Parser leve de streams /ToUnicode (CMap) para decodificar glifos
 * de fontes CID / Identity-H em streams PDF.
 */
export function parseToUnicodeCMap(cmapText: string): Map<string, string> {
  const map = new Map<string, string>();

  const bfcharRegex = /beginbfchar\s*([\s\S]*?)\s*endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = bfcharRegex.exec(cmapText)) !== null) {
    const pairRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let p: RegExpExecArray | null;
    while ((p = pairRegex.exec(m[1])) !== null) {
      map.set(p[1].toUpperCase(), hexToUtf16(p[2]));
    }
  }

  const bfrangeRegex = /beginbfrange\s*([\s\S]*?)\s*endbfrange/g;
  while ((m = bfrangeRegex.exec(cmapText)) !== null) {
    const lines = m[1].split(/\r?\n/);
    for (const line of lines) {
      const rangeMatch = line.match(
        /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/
      );
      if (rangeMatch) {
        const start = parseInt(rangeMatch[1], 16);
        const end = parseInt(rangeMatch[2], 16);
        let dstStart = parseInt(rangeMatch[3], 16);
        const hexLen = rangeMatch[1].length;
        for (let code = start; code <= end; code++) {
          const src = code.toString(16).toUpperCase().padStart(hexLen, '0');
          map.set(src, String.fromCodePoint(dstStart++));
        }
      }
    }
  }

  return map;
}

function hexToUtf16(hex: string): string {
  let out = '';
  for (let i = 0; i + 3 < hex.length; i += 4) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  }
  if (out === '' && hex.length === 2) {
    out = String.fromCharCode(parseInt(hex, 16));
  }
  return out;
}
