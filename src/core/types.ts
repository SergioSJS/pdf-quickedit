export type CleanMode = 'remove' | 'replace';

export interface MatchOccurrence {
  pageNumber: number; // 1-based
  text: string;
  x: number;
  y: number;
  fontSize: number;
  fontName: string;
}

export interface InspectResult {
  numPages: number;
  hasOutlines: boolean;
  outlineCount: number;
  totalAnnots: number;
  occurrences: MatchOccurrence[];
  affectedPages: number[];
  suggestedWatermarks: string[];
  diagnostics: string[];
}

export interface PageCleanDetail {
  pageNumber: number;
  strategy: 'isolated-stream' | 'form-xobject' | 'ocg-layer' | 'bt-et-surgery' | 'none';
  removedBlocks: number;
  notes: string;
}

export interface CleanOptions {
  /** Lista de linhas ou trechos a remover/substituir (case-insensitive substring match). */
  targets: string[];
  mode: CleanMode;
  replacementText?: string;
  onProgress?: (current: number, total: number, phase: string) => void;
}

export interface CleanResult {
  cleanedBytes: Uint8Array;
  originalSize: number;
  cleanedSize: number;
  pagesModified: number;
  totalRemovedBlocks: number;
  remainingMatches: number;
  hasOutlinesAfter: boolean;
  totalAnnotsAfter: number;
  pageDetails: PageCleanDetail[];
  logs: string[];
}
