import { ensurePdfJsWorker } from '../core/pdfjs-setup.ts';

export async function renderPdfPageToCanvas(
  pdfBytes: Uint8Array,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale = 1.35
): Promise<void> {
  const pdfjsLib = ensurePdfJsWorker();
  const loadingTask = pdfjsLib.getDocument({
    data: pdfBytes.slice(),
    verbosity: 0,
  });
  const doc = await loadingTask.promise;

  const clampedPage = Math.max(1, Math.min(pageNumber, doc.numPages));
  const page = await doc.getPage(clampedPage);
  const viewport = page.getViewport({ scale });

  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;

  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  }

  page.cleanup();
  await doc.destroy();
}
