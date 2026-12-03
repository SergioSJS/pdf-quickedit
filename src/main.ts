import './style.css';
import { inspectPdf } from './core/pdf-inspector.ts';
import { renderPdfPageToCanvas } from './ui/preview.ts';
import type { CleanMode, CleanResult, InspectResult } from './core/types.ts';

const dropzone = document.getElementById('dropzone') as HTMLDivElement;
const fileInput = document.getElementById('fileInput') as HTMLInputElement;
const resetBtn = document.getElementById('resetBtn') as HTMLButtonElement;
const fileLabel = document.getElementById('fileLabel') as HTMLParagraphElement;
const fileMeta = document.getElementById('fileMeta') as HTMLSpanElement;
const targetsInput = document.getElementById('targetsInput') as HTMLTextAreaElement;
const suggestionsRow = document.getElementById('suggestionsRow') as HTMLDivElement;
const suggestionChips = document.getElementById('suggestionChips') as HTMLDivElement;
const replacementInput = document.getElementById('replacementInput') as HTMLInputElement;
const analyzeBtn = document.getElementById('analyzeBtn') as HTMLButtonElement;
const cleanBtn = document.getElementById('cleanBtn') as HTMLButtonElement;
const downloadBtn = document.getElementById('downloadBtn') as HTMLButtonElement;
const statusBanner = document.getElementById('statusBanner') as HTMLDivElement;
const statsCard = document.getElementById('statsCard') as HTMLElement;
const statsGrid = document.getElementById('statsGrid') as HTMLDivElement;
const previewCard = document.getElementById('previewCard') as HTMLElement;
const affectedSelect = document.getElementById('affectedSelect') as HTMLSelectElement;
const prevPageBtn = document.getElementById('prevPageBtn') as HTMLButtonElement;
const nextPageBtn = document.getElementById('nextPageBtn') as HTMLButtonElement;
const pageIndicator = document.getElementById('pageIndicator') as HTMLSpanElement;
const canvasBefore = document.getElementById('canvasBefore') as HTMLCanvasElement;
const canvasAfter = document.getElementById('canvasAfter') as HTMLCanvasElement;
const logsCard = document.getElementById('logsCard') as HTMLDetailsElement;
const logsOutput = document.getElementById('logsOutput') as HTMLPreElement;

let originalFile: File | null = null;
let originalFileName = 'documento.pdf';
let lastInspect: InspectResult | null = null;
let lastClean: CleanResult | null = null;
let currentPage = 1;

function getSelectedMode(): CleanMode {
  const checked = document.querySelector<HTMLInputElement>('input[name="mode"]:checked');
  return checked?.value === 'replace' ? 'replace' : 'remove';
}

function getTargets(): string[] {
  return targetsInput.value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function showBanner(message: string, warn = false) {
  statusBanner.textContent = message;
  statusBanner.classList.toggle('warn', warn);
  statusBanner.classList.remove('hidden');
}

function renderStats(items: Array<{ label: string; value: string }>) {
  statsCard.classList.remove('hidden');
  statsGrid.innerHTML = items
    .map(
      (it) =>
        `<div class="stat"><div class="label">${it.label}</div><div class="value">${it.value}</div></div>`
    )
    .join('');
}

function appendLogs(lines: string[]) {
  logsCard.classList.remove('hidden');
  logsOutput.textContent = lines.join('\n');
}

function refreshChipStates() {
  const activeSet = new Set(getTargets());
  suggestionChips.querySelectorAll<HTMLButtonElement>('.chip').forEach((btn) => {
    const val = btn.dataset.value ?? '';
    const isActive = activeSet.has(val);
    btn.classList.toggle('active', isActive);
    btn.textContent = isActive ? `✓ ${val}` : `+ ${val}`;
  });
}

async function updatePreview() {
  if (!originalFile || !lastClean) return;
  const totalPages = lastInspect?.numPages ?? 1;
  pageIndicator.textContent = `Página ${currentPage} / ${totalPages}`;
  prevPageBtn.disabled = currentPage <= 1;
  nextPageBtn.disabled = currentPage >= totalPages;

  if (!affectedSelect.classList.contains('hidden')) {
    affectedSelect.value = String(currentPage);
  }

  const beforeBytes = new Uint8Array(await originalFile.arrayBuffer());
  await renderPdfPageToCanvas(beforeBytes, currentPage, canvasBefore, 1.35);
  await renderPdfPageToCanvas(lastClean.cleanedBytes, currentPage, canvasAfter, 1.35);
}

function resetApp() {
  originalFile = null;
  lastInspect = null;
  lastClean = null;
  currentPage = 1;
  fileInput.value = '';
  fileLabel.innerHTML = 'Arraste um PDF aqui ou <strong>clique para selecionar</strong>';
  fileMeta.textContent = 'Processamento local em memória. Nenhum arquivo é enviado para servidores.';
  analyzeBtn.disabled = true;
  cleanBtn.disabled = true;
  resetBtn.classList.add('hidden');
  downloadBtn.classList.add('hidden');
  statusBanner.classList.add('hidden');
  previewCard.classList.add('hidden');
  statsCard.classList.add('hidden');
  suggestionsRow.classList.add('hidden');
  logsCard.classList.add('hidden');
}

async function handleFile(file: File) {
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    showBanner('Selecione um arquivo PDF válido.', true);
    return;
  }

  originalFile = file;
  originalFileName = file.name;
  lastClean = null;
  lastInspect = null;
  currentPage = 1;

  const sizeMb = (file.size / 1024 / 1024).toFixed(2);
  fileLabel.innerHTML = `<strong>${file.name}</strong> pronto para processamento local`;
  fileMeta.textContent = file.size > 1024 * 1024 ? `${sizeMb} MB` : `${(file.size / 1024).toFixed(1)} KB`;
  resetBtn.classList.remove('hidden');
  analyzeBtn.disabled = false;
  cleanBtn.disabled = false;
  downloadBtn.classList.add('hidden');
  statusBanner.classList.add('hidden');
  previewCard.classList.add('hidden');
  statsCard.classList.add('hidden');
  suggestionsRow.classList.add('hidden');

  await runAnalysis();
}

async function runAnalysis() {
  if (!originalFile) return;
  analyzeBtn.disabled = true;
  analyzeBtn.textContent = 'Analisando...';

  try {
    const bytes = new Uint8Array(await originalFile.arrayBuffer());
    const res = await inspectPdf(bytes, getTargets(), (cur, total) => {
      analyzeBtn.textContent = `Analisando (${cur}/${total})...`;
    });
    lastInspect = res;

    renderStats([
      { label: 'Páginas', value: String(res.numPages) },
      { label: 'Ocorrências', value: String(res.occurrences.length) },
      { label: 'Páginas afetadas', value: String(res.affectedPages.length) },
      { label: 'Bookmarks', value: res.hasOutlines ? String(res.outlineCount) : '0' },
      { label: 'Hyperlinks', value: String(res.totalAnnots) },
    ]);

    if (res.suggestedWatermarks.length > 0) {
      suggestionsRow.classList.remove('hidden');
      suggestionChips.innerHTML = '';
      for (const s of res.suggestedWatermarks) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip';
        btn.dataset.value = s;
        btn.onclick = () => {
          const existing = getTargets();
          if (existing.includes(s)) {
            targetsInput.value = existing.filter((x) => x !== s).join('\n');
          } else {
            targetsInput.value = [...existing, s].join('\n');
          }
          refreshChipStates();
        };
        suggestionChips.appendChild(btn);
      }
      refreshChipStates();
    }

    if (getTargets().length > 0) {
      showBanner(
        res.occurrences.length > 0
          ? `Encontradas ${res.occurrences.length} ocorrência(s) em ${res.affectedPages.length} página(s). Clique em "Aplicar no PDF" para editar.`
          : 'Nenhuma ocorrência encontrada para o texto informado.',
        res.occurrences.length === 0
      );
    }

    const sampleCoords = res.occurrences
      .slice(0, 6)
      .map((o) => `  p.${o.pageNumber} (${o.x}, ${o.y}) [${o.fontSize}pt]: "${o.text}"`);
    appendLogs([...res.diagnostics, ...(sampleCoords.length ? ['Amostras:', ...sampleCoords] : [])]);
  } catch (err) {
    showBanner(`Erro ao analisar PDF: ${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    analyzeBtn.disabled = false;
    analyzeBtn.textContent = 'Analisar ocorrências';
  }
}

function runCleanInWorker(
  pdfBuffer: ArrayBuffer,
  targets: string[],
  mode: CleanMode,
  replacementText: string,
  onProgress: (phase: string) => void
): Promise<CleanResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./workers/cleaner.worker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event: MessageEvent) => {
      const data = event.data;
      if (data.type === 'progress') {
        onProgress(data.phase);
      } else if (data.type === 'done') {
        const res = data.result;
        const cleanedBytes = new Uint8Array(res.cleanedBytes as ArrayBuffer);
        worker.terminate();
        resolve({ ...res, cleanedBytes });
      } else if (data.type === 'error') {
        worker.terminate();
        reject(new Error(data.message));
      }
    };

    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error(err.message || 'Erro interno no Web Worker ao processar PDF.'));
    };

    worker.postMessage(
      { pdfBuffer, targets, mode, replacementText },
      [pdfBuffer]
    );
  });
}

async function runClean() {
  if (!originalFile) return;
  const targets = getTargets();
  if (targets.length === 0) {
    showBanner('Informe ou selecione pelo menos um texto alvo antes de aplicar.', true);
    return;
  }

  cleanBtn.disabled = true;
  cleanBtn.textContent = 'Preparando arquivo...';
  lastClean = null;

  try {
    const mode = getSelectedMode();
    const pdfBuffer = await originalFile.arrayBuffer();
    const res = await runCleanInWorker(
      pdfBuffer,
      targets,
      mode,
      replacementInput.value,
      (phase) => {
        cleanBtn.textContent = phase;
      }
    );
    lastClean = res;

    renderStats([
      { label: 'Páginas editadas', value: `${res.pagesModified} / ${lastInspect?.numPages ?? '?'}` },
      { label: 'Blocos editados', value: String(res.totalRemovedBlocks) },
      { label: 'Bookmarks após', value: res.hasOutlinesAfter ? 'Preservados' : '0' },
      { label: 'Links após', value: String(res.totalAnnotsAfter) },
    ]);

    const affectedPages = res.pageDetails
      .filter((d) => d.removedBlocks > 0)
      .map((d) => d.pageNumber);

    if (affectedPages.length > 0) {
      affectedSelect.innerHTML = affectedPages
        .map((p) => `<option value="${p}">Pág. afetada ${p}</option>`)
        .join('');
      affectedSelect.classList.remove('hidden');
      currentPage = affectedPages[0];
    } else {
      affectedSelect.classList.add('hidden');
      currentPage = 1;
    }

    previewCard.classList.remove('hidden');
    downloadBtn.classList.remove('hidden');
    await updatePreview();

    showBanner(
      res.totalRemovedBlocks > 0
        ? `Pronto! ${res.totalRemovedBlocks} bloco(s) processado(s) em ${res.pagesModified} página(s).`
        : 'Nenhum bloco correspondente foi encontrado nos streams do PDF.',
      res.totalRemovedBlocks === 0
    );

    const detailLines = res.pageDetails
      .filter((d) => d.removedBlocks > 0)
      .slice(0, 30)
      .map((d) => `  p.${d.pageNumber} [${d.strategy}]: ${d.notes}`);
    appendLogs([...res.logs, 'Detalhes por página (até 30):', ...detailLines]);
  } catch (err) {
    showBanner(`Erro ao processar PDF: ${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    cleanBtn.disabled = false;
    cleanBtn.textContent = 'Aplicar no PDF';
  }
}

dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') fileInput.click();
});
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (file) void handleFile(file);
});
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void handleFile(file);
});
resetBtn.addEventListener('click', resetApp);
targetsInput.addEventListener('input', refreshChipStates);

document.querySelectorAll<HTMLInputElement>('input[name="mode"]').forEach((el) => {
  el.addEventListener('change', () => {
    replacementInput.classList.toggle('hidden', getSelectedMode() !== 'replace');
  });
});

analyzeBtn.addEventListener('click', () => void runAnalysis());
cleanBtn.addEventListener('click', () => void runClean());

affectedSelect.addEventListener('change', () => {
  currentPage = Number(affectedSelect.value) || 1;
  void updatePreview();
});

prevPageBtn.addEventListener('click', () => {
  if (currentPage > 1) {
    currentPage--;
    void updatePreview();
  }
});

nextPageBtn.addEventListener('click', () => {
  const total = lastInspect?.numPages ?? 1;
  if (currentPage < total) {
    currentPage++;
    void updatePreview();
  }
});

downloadBtn.addEventListener('click', () => {
  if (!lastClean) return;
  const blobBytes = new Uint8Array(lastClean.cleanedBytes);
  const blob = new Blob([blobBytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = originalFileName.replace(/\.pdf$/i, '') + '_editado.pdf';
  a.click();
  URL.revokeObjectURL(url);
});
