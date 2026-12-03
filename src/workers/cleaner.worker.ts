import { cleanPdf } from '../core/pdf-cleaner.ts';
import type { CleanMode } from '../core/types.ts';

interface WorkerRequest {
  pdfBuffer: ArrayBuffer;
  targets: string[];
  mode: CleanMode;
  replacementText?: string;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { pdfBuffer, targets, mode, replacementText } = event.data;
  try {
    const result = await cleanPdf(new Uint8Array(pdfBuffer), {
      targets,
      mode,
      replacementText,
      onProgress: (current, total, phase) => {
        self.postMessage({ type: 'progress', current, total, phase });
      },
    });
    const outBuffer = result.cleanedBytes.buffer.slice(
      result.cleanedBytes.byteOffset,
      result.cleanedBytes.byteOffset + result.cleanedBytes.byteLength
    );
    self.postMessage(
      {
        type: 'done',
        result: {
          ...result,
          cleanedBytes: outBuffer,
        },
      },
      { transfer: [outBuffer] }
    );
  } catch (err) {
    self.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
