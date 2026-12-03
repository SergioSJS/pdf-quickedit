import * as pdfjsLib from 'pdfjs-dist';

let configured = false;

export function ensurePdfJsWorker(): typeof pdfjsLib {
  if (!configured && typeof window !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url
    ).toString();
    configured = true;
  }
  return pdfjsLib;
}
