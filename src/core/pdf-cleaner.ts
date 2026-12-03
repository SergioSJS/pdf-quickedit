import * as pako from 'pako';
import {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFDict,
  PDFStream,
  PDFRawStream,
  PDFRef,
  decodePDFRawStream,
} from '@cantoo/pdf-lib';
import { parseToUnicodeCMap } from './cmap-parser.ts';
import {
  tokenizeContentStream,
  parseInstructions,
  decodeTextToken,
  escapePdfLiteral,
  latin1ToBytes,
  type StreamInstruction,
} from './stream-lexer.ts';
import { ensurePdfJsWorker } from './pdfjs-setup.ts';
import { matchesAnyTarget } from './pdf-inspector.ts';
import type { CleanOptions, CleanResult, PageCleanDetail } from './types.ts';

interface TextOpEntry {
  inst: StreamInstruction;
  text: string;
}

function decodeStreamBytes(stream: PDFStream): Uint8Array {
  if (stream instanceof PDFRawStream) {
    return decodePDFRawStream(stream).decode();
  }
  return stream.getContents();
}

function getFontCMapsForPage(pageNode: PDFDict): Map<string, Map<string, string>> {
  const cmaps = new Map<string, Map<string, string>>();
  const resources = pageNode.lookup(PDFName.of('Resources'));
  if (!(resources instanceof PDFDict)) return cmaps;
  const fonts = resources.lookup(PDFName.of('Font'));
  if (!(fonts instanceof PDFDict)) return cmaps;

  for (const fk of fonts.keys()) {
    const fdict = fonts.lookup(fk);
    if (fdict instanceof PDFDict && fdict.has(PDFName.of('ToUnicode'))) {
      const tuStream = fdict.lookup(PDFName.of('ToUnicode'));
      if (tuStream instanceof PDFStream) {
        const bytes = decodeStreamBytes(tuStream);
        let tuText = '';
        for (let i = 0; i < bytes.length; i++) tuText += String.fromCharCode(bytes[i]);
        cmaps.set(fk.asString(), parseToUnicodeCMap(tuText));
      }
    }
  }
  return cmaps;
}

function extractTextFromInstruction(
  inst: StreamInstruction,
  fontCMaps: Map<string, Map<string, string>>,
  currentFont: string | null
): string {
  const cmap = currentFont ? fontCMaps.get(currentFont) : null;
  if (inst.op === 'Tj' || inst.op === "'" || inst.op === '"') {
    const strTok = inst.operands[inst.operands.length - 1];
    if (strTok && strTok.type !== 'array') {
      return decodeTextToken(strTok, cmap);
    }
  }
  if (inst.op === 'TJ') {
    const arrTok = inst.operands[0];
    if (arrTok && arrTok.type === 'array') {
      return arrTok.items
        .filter((it) => it.type === 'literal' || it.type === 'hex')
        .map((it) => decodeTextToken(it, cmap))
        .join('');
    }
  }
  return '';
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Cirurgia em um Content Stream:
 * - Remove blocos BT..ET (e q..Q envolvente quando exclusivo) ou
 * - Substitui o texto alvo quando mode === 'replace'
 */
function cleanStreamBytes(
  rawBytes: Uint8Array,
  fontCMaps: Map<string, Map<string, string>>,
  targets: string[],
  options: CleanOptions
): { modified: boolean; bytes: Uint8Array; removedCount: number; onlyWatermark: boolean } {
  const tokens = tokenizeContentStream(rawBytes);
  const instructions = parseInstructions(tokens);

  let currentFont: string | null = null;
  let totalTextOps = 0;
  let matchedTextOps = 0;

  const btBlocks: Array<{ startIdx: number; endIdx: number }> = [];
  let btStartIdx = -1;

  for (let idx = 0; idx < instructions.length; idx++) {
    const inst = instructions[idx];
    if (inst.op === 'Tf' && inst.operands[0]?.type === 'name') {
      currentFont = inst.operands[0].value;
    }
    if (inst.op === 'BT') btStartIdx = idx;
    else if (inst.op === 'ET' && btStartIdx !== -1) {
      btBlocks.push({ startIdx: btStartIdx, endIdx: idx });
      btStartIdx = -1;
    }
  }

  const edits: Array<{ start: number; end: number; replacement: Uint8Array }> = [];
  let removedCount = 0;

  for (const block of btBlocks) {
    let blockFont = currentFont;
    const textOps: TextOpEntry[] = [];

    for (let idx = block.startIdx; idx <= block.endIdx; idx++) {
      const inst = instructions[idx];
      if (inst.op === 'Tf' && inst.operands[0]?.type === 'name') {
        blockFont = inst.operands[0].value;
      }
      if (inst.op === 'Tj' || inst.op === 'TJ' || inst.op === "'" || inst.op === '"') {
        const text = extractTextFromInstruction(inst, fontCMaps, blockFont);
        textOps.push({ inst, text });
        totalTextOps++;
      }
    }

    if (textOps.length === 0) continue;

    const fullBlockText = textOps.map((t) => t.text).join('');
    const blockAllMatch =
      textOps.every((t) => matchesAnyTarget(t.text, targets)) ||
      matchesAnyTarget(fullBlockText, targets);

    if (blockAllMatch) {
      matchedTextOps += textOps.length;
      removedCount++;

      if (options.mode === 'replace' && textOps.length === 1) {
        const op = textOps[0].inst;
        const rep = escapePdfLiteral(options.replacementText ?? '');
        const repInst =
          op.op === 'TJ'
            ? concatBytes([latin1ToBytes('['), rep, latin1ToBytes('] TJ')])
            : concatBytes([rep, latin1ToBytes(` ${op.op}`)]);
        edits.push({ start: op.start, end: op.end, replacement: repInst });
      } else {
        let rmStart = instructions[block.startIdx].start;
        let rmEnd = instructions[block.endIdx].end;

        const nextInst = instructions[block.endIdx + 1];
        if (nextInst && nextInst.op === 'Q') {
          for (let back = block.startIdx - 1; back >= Math.max(0, block.startIdx - 8); back--) {
            const op = instructions[back].op;
            if (op === 'q') {
              rmStart = instructions[back].start;
              rmEnd = nextInst.end;
              break;
            }
            if (
              !['rg', 'RG', 'g', 'G', 'k', 'K', 'w', 'J', 'j', 'd', 'gs', 'Tr', 'BT', 'ET'].includes(
                op
              )
            ) {
              break;
            }
          }
        }
        edits.push({ start: rmStart, end: rmEnd, replacement: new Uint8Array(0) });
      }
      continue;
    }

    // Caso o bloco BT..ET seja misto (conteúdo útil + carimbo no mesmo bloco)
    for (const opEntry of textOps) {
      if (matchesAnyTarget(opEntry.text, targets)) {
        matchedTextOps++;
        removedCount++;
        const op = opEntry.inst;
        const rep =
          options.mode === 'replace'
            ? escapePdfLiteral(options.replacementText ?? '')
            : latin1ToBytes('()');
        const repInst =
          op.op === 'TJ'
            ? concatBytes([latin1ToBytes('['), rep, latin1ToBytes('] TJ')])
            : concatBytes([rep, latin1ToBytes(` ${op.op}`)]);
        edits.push({ start: op.start, end: op.end, replacement: repInst });
      }
    }
  }

  if (edits.length === 0) {
    return { modified: false, bytes: rawBytes, removedCount: 0, onlyWatermark: false };
  }

  edits.sort((a, b) => a.start - b.start);
  const merged: typeof edits = [];
  for (const e of edits) {
    if (merged.length > 0 && e.start <= merged[merged.length - 1].end) {
      merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, e.end);
      merged[merged.length - 1].replacement = e.replacement;
    } else {
      merged.push({ ...e });
    }
  }

  const chunks: Uint8Array[] = [];
  let cursor = 0;
  for (const e of merged) {
    if (e.start > cursor) chunks.push(rawBytes.slice(cursor, e.start));
    if (e.replacement.length > 0) chunks.push(e.replacement);
    cursor = e.end;
  }
  if (cursor < rawBytes.length) chunks.push(rawBytes.slice(cursor));

  return {
    modified: true,
    bytes: concatBytes(chunks),
    removedCount,
    onlyWatermark: totalTextOps > 0 && matchedTextOps === totalTextOps,
  };
}

function makeCompressedStream(
  originalDict: PDFDict,
  uncompressedBytes: Uint8Array,
  pdfDoc: PDFDocument
): PDFRawStream {
  const compressed = pako.deflate(uncompressedBytes);
  const newStream = PDFRawStream.of(originalDict, compressed);
  newStream.dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
  newStream.dict.set(PDFName.of('Length'), pdfDoc.context.obj(compressed.length));
  return newStream;
}

const yieldToMain = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

async function processWithPdfLib(
  pdfBytes: Uint8Array,
  targets: string[],
  options: CleanOptions
): Promise<{
  cleanedBytes: Uint8Array;
  totalPages: number;
  pagesModified: number;
  totalRemovedBlocks: number;
  pageDetails: PageCleanDetail[];
}> {
  options.onProgress?.(0, 1, 'Carregando estrutura do PDF...');
  await yieldToMain();

  const pdfDoc = await PDFDocument.load(pdfBytes, { password: '' });
  const pages = pdfDoc.getPages();
  const pageDetails: PageCleanDetail[] = [];
  const xobjectCache = new Map<string, { modified: boolean; removedCount: number }>();

  let pagesModified = 0;
  let totalRemovedBlocks = 0;

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    if (pIdx % 15 === 0) {
      options.onProgress?.(pIdx + 1, pages.length, `Limpando página ${pIdx + 1} de ${pages.length}...`);
      await yieldToMain();
    }

    const page = pages[pIdx];
    const pageNum = pIdx + 1;
    const fontCMaps = getFontCMapsForPage(page.node);
    const contents = page.node.lookup(PDFName.of('Contents'));

    let pageStrategy: PageCleanDetail['strategy'] = 'none';
    let pageRemoved = 0;
    const notes: string[] = [];

    if (contents instanceof PDFStream) {
      const decoded = decodeStreamBytes(contents);
      const res = cleanStreamBytes(decoded, fontCMaps, targets, options);
      if (res.modified) {
        const newStream = makeCompressedStream(contents.dict, res.bytes, pdfDoc);
        const ref = page.node.get(PDFName.of('Contents'));
        if (ref instanceof PDFRef) {
          pdfDoc.context.assign(ref, newStream);
        } else {
          page.node.set(PDFName.of('Contents'), pdfDoc.context.register(newStream));
        }
        pageStrategy = 'bt-et-surgery';
        pageRemoved += res.removedCount;
        notes.push(`Stream único editado (${res.removedCount} bloco(s))`);
      }
    } else if (contents instanceof PDFArray) {
      const keepRefs: PDFRef[] = [];
      let arrayModified = false;

      for (let i = 0; i < contents.size(); i++) {
        const ref = contents.get(i);
        const streamObj = pdfDoc.context.lookup(ref);
        if (!(streamObj instanceof PDFStream)) {
          if (ref instanceof PDFRef) keepRefs.push(ref);
          continue;
        }

        const decoded = decodeStreamBytes(streamObj);
        const res = cleanStreamBytes(decoded, fontCMaps, targets, options);

        if (res.modified && res.onlyWatermark && options.mode === 'remove') {
          arrayModified = true;
          pageStrategy = 'isolated-stream';
          pageRemoved += res.removedCount;
          notes.push(`Stream[${i}] isolado removido do /Contents`);
        } else if (res.modified) {
          const newStream = makeCompressedStream(streamObj.dict, res.bytes, pdfDoc);
          if (ref instanceof PDFRef) {
            pdfDoc.context.assign(ref, newStream);
            keepRefs.push(ref);
          }
          arrayModified = true;
          if (pageStrategy === 'none') pageStrategy = 'bt-et-surgery';
          pageRemoved += res.removedCount;
          notes.push(`Stream[${i}] editado (${res.removedCount} bloco(s))`);
        } else {
          if (ref instanceof PDFRef) keepRefs.push(ref);
        }
      }

      if (arrayModified && pageStrategy === 'isolated-stream') {
        const newArray = PDFArray.withContext(pdfDoc.context);
        for (const r of keepRefs) newArray.push(r);
        page.node.set(PDFName.of('Contents'), newArray);
      }
    }

    // Nível 2: Verifica Form XObjects da página (com cache para evitar reprocessamento)
    const resources = page.node.lookup(PDFName.of('Resources'));
    if (resources instanceof PDFDict) {
      const xobjects = resources.lookup(PDFName.of('XObject'));
      if (xobjects instanceof PDFDict) {
        for (const key of xobjects.keys()) {
          const xoRef = xobjects.get(key);
          const refKey = xoRef instanceof PDFRef ? xoRef.toString() : null;

          if (refKey && xobjectCache.has(refKey)) {
            const cached = xobjectCache.get(refKey)!;
            if (cached.modified) {
              if (pageStrategy === 'none') pageStrategy = 'form-xobject';
              pageRemoved += cached.removedCount;
              notes.push(`Form XObject ${key.asString()} (compartilhado) já limpo`);
            }
            continue;
          }

          const xo = xobjects.lookup(key);
          if (xo instanceof PDFStream) {
            const subtype = xo.dict.lookup(PDFName.of('Subtype'))?.toString();
            if (subtype === '/Form') {
              try {
                const decoded = decodeStreamBytes(xo);
                const xoCMaps = getFontCMapsForPage(xo.dict);
                const mergedCMaps = new Map([...fontCMaps, ...xoCMaps]);
                const res = cleanStreamBytes(decoded, mergedCMaps, targets, options);
                if (refKey) {
                  xobjectCache.set(refKey, { modified: res.modified, removedCount: res.removedCount });
                }
                if (res.modified) {
                  const newXo = makeCompressedStream(xo.dict, res.bytes, pdfDoc);
                  if (xoRef instanceof PDFRef) {
                    pdfDoc.context.assign(xoRef, newXo);
                  }
                  if (pageStrategy === 'none') pageStrategy = 'form-xobject';
                  pageRemoved += res.removedCount;
                  notes.push(`Form XObject ${key.asString()} limpo (${res.removedCount})`);
                }
              } catch {
                if (refKey) xobjectCache.set(refKey, { modified: false, removedCount: 0 });
              }
            }
          }
        }
      }
    }

    if (pageRemoved > 0) {
      pagesModified++;
      totalRemovedBlocks += pageRemoved;
    }

    pageDetails.push({
      pageNumber: pageNum,
      strategy: pageStrategy,
      removedBlocks: pageRemoved,
      notes: notes.join('; ') || 'Sem ocorrências',
    });
  }

  options.onProgress?.(pages.length, pages.length, 'Gerando arquivo PDF final...');
  await yieldToMain();

  const cleanedBytes = await pdfDoc.save({ useObjectStreams: false });

  return {
    cleanedBytes,
    totalPages: pages.length,
    pagesModified,
    totalRemovedBlocks,
    pageDetails,
  };
}

/**
 * Executa a remoção cirúrgica 100% em memória preservando /Outlines e /Annots.
 */
export async function cleanPdf(
  pdfBytes: Uint8Array,
  options: CleanOptions
): Promise<CleanResult> {
  const targets = options.targets.map((t) => t.trim()).filter((t) => t.length > 0);
  if (targets.length === 0) {
    throw new Error('Informe ao menos um texto alvo para editar.');
  }

  const { cleanedBytes, totalPages, pagesModified, totalRemovedBlocks, pageDetails } =
    await processWithPdfLib(pdfBytes, targets, options);

  // Dá chance ao GC de liberar a AST do pdf-lib antes da revalidação no pdf.js
  await yieldToMain();
  options.onProgress?.(0, totalPages, 'Validando resultado e links...');

  const pdfjsLib = ensurePdfJsWorker();
  const checkDoc = await pdfjsLib.getDocument({
    data: cleanedBytes.slice(),
    verbosity: 0,
  }).promise;

  let remainingMatches = 0;
  let totalAnnotsAfter = 0;
  const outlineAfter = await checkDoc.getOutline();

  for (let p = 1; p <= checkDoc.numPages; p++) {
    if (p % 20 === 0) {
      options.onProgress?.(p, checkDoc.numPages, `Validando página ${p} de ${checkDoc.numPages}...`);
    }
    const pg = await checkDoc.getPage(p);
    const annots = await pg.getAnnotations();
    totalAnnotsAfter += annots.filter((a: { subtype?: string }) => a.subtype === 'Link').length;

    if (options.mode === 'remove') {
      const tc = await pg.getTextContent();
      for (const it of tc.items as Array<{ str?: string }>) {
        if (it.str && matchesAnyTarget(it.str, targets)) {
          remainingMatches++;
        }
      }
    }
    pg.cleanup();
  }

  await checkDoc.destroy();

  const logs = [
    `Limpeza concluída: ${pagesModified}/${totalPages} página(s) modificada(s), ${totalRemovedBlocks} bloco(s) processado(s).`,
    `Revalidação pdf.js: ${remainingMatches} ocorrência(s) restante(s).`,
    `Estrutura preservada: Bookmarks=${outlineAfter?.length ?? 0}, Links=${totalAnnotsAfter}.`,
  ];

  return {
    cleanedBytes,
    originalSize: pdfBytes.length,
    cleanedSize: cleanedBytes.length,
    pagesModified,
    totalRemovedBlocks,
    remainingMatches,
    hasOutlinesAfter: (outlineAfter?.length ?? 0) > 0,
    totalAnnotsAfter,
    pageDetails,
    logs,
  };
}
