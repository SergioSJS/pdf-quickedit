import { ensurePdfJsWorker } from './pdfjs-setup.ts';
import type { InspectResult, MatchOccurrence } from './types.ts';

function normalizeTargets(targets: string[]): string[] {
  return targets
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

export function matchesAnyTarget(text: string, targets: string[]): boolean {
  const lower = text.toLowerCase();
  return targets.some((t) => lower.includes(t.toLowerCase()));
}

/**
 * Analisa o PDF em memória via pdf.js:
 * - localiza todas as ocorrências do texto-alvo com coordenadas (x, y)
 * - verifica Bookmarks (/Outlines) e Hyperlinks (/Annots)
 * - detecta textos repetidos no rodapé/topo para sugerir marcas d'água automaticamente
 */
export async function inspectPdf(
  pdfBytes: Uint8Array,
  rawTargets: string[],
  onProgress?: (current: number, total: number) => void
): Promise<InspectResult> {
  const pdfjsLib = ensurePdfJsWorker();
  const targets = normalizeTargets(rawTargets);

  const loadingTask = pdfjsLib.getDocument({
    data: pdfBytes.slice(),
    verbosity: 0,
  });
  const doc = await loadingTask.promise;

  const outline = await doc.getOutline();
  const outlineCount = outline ? outline.length : 0;

  let totalAnnots = 0;
  const occurrences: MatchOccurrence[] = [];
  const affectedSet = new Set<number>();
  const lineFreq = new Map<string, number>();

  for (let p = 1; p <= doc.numPages; p++) {
    if (onProgress && (p === 1 || p % 10 === 0 || p === doc.numPages)) {
      onProgress(p, doc.numPages);
    }
    const page = await doc.getPage(p);
    const annots = await page.getAnnotations();
    totalAnnots += annots.filter((a: { subtype?: string }) => a.subtype === 'Link').length;

    const textContent = await page.getTextContent();
    const seenOnPage = new Set<string>();

    for (const item of textContent.items as Array<{
      str?: string;
      transform?: number[];
      fontName?: string;
    }>) {
      const str = (item.str ?? '').trim();
      if (!str) continue;

      if (doc.numPages > 1 && str.length >= 6 && str.length <= 120 && !seenOnPage.has(str)) {
        seenOnPage.add(str);
        lineFreq.set(str, (lineFreq.get(str) ?? 0) + 1);
      }

      if (targets.length > 0 && matchesAnyTarget(str, targets)) {
        const tr = item.transform ?? [10, 0, 0, 10, 0, 0];
        const fontSize = Math.hypot(tr[0], tr[1]);
        occurrences.push({
          pageNumber: p,
          text: str,
          x: Number(tr[4].toFixed(2)),
          y: Number(tr[5].toFixed(2)),
          fontSize: Number(fontSize.toFixed(1)),
          fontName: item.fontName ?? 'unknown',
        });
        affectedSet.add(p);
      }
    }

    page.cleanup();
  }

  // Sugere textos que aparecem em >= 50% das páginas (típico de carimbo)
  const suggestedWatermarks: string[] = [];
  if (doc.numPages >= 2) {
    const minCount = Math.max(2, Math.floor(doc.numPages * 0.5));
    for (const [line, count] of lineFreq.entries()) {
      if (count >= minCount) {
        suggestedWatermarks.push(line);
      }
    }
  }

  const diagnostics: string[] = [
    `Páginas totais: ${doc.numPages}`,
    `Bookmarks (/Outlines): ${outlineCount > 0 ? `${outlineCount} itens raiz` : 'nenhum'}`,
    `Hyperlinks (/Annots Link): ${totalAnnots}`,
    `Ocorrências encontradas: ${occurrences.length} em ${affectedSet.size} página(s)`,
  ];

  await doc.destroy();

  return {
    numPages: doc.numPages,
    hasOutlines: outlineCount > 0,
    outlineCount,
    totalAnnots,
    occurrences,
    affectedPages: Array.from(affectedSet).sort((a, b) => a - b),
    suggestedWatermarks: suggestedWatermarks.slice(0, 6),
    diagnostics,
  };
}
