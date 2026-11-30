import { apiRequest } from '../services/apiService';

// Saudi pack API (/api/sa; backend/src/saudi). Every call 404s while the pack is off for the school.
export type SaFeature = 'pack' | 'import' | 'analysis' | 'spec';
export type PlanKind = 'remedial' | 'reinforcement' | 'enrichment';
export interface SaStatus { school: { id: string; name: string; logoDataUrl: string | null }; features: Record<SaFeature, boolean>; role: string }
export interface SaComponent { key: string; label: string; weight: number }
export interface SaDistribution { category: 'math_science' | 'arabic_languages' | 'formative'; label: string; components: SaComponent[] }
export interface SaLevel { key: string; label: string; min: number; plan: PlanKind }
export interface SaMasteryLevel { key: string; label: string; min: number; mastered: boolean }
export interface SaConfig {
  country: 'SA'; academicYear: string; semesters: { key: string; name: string }[]; passMark: number; markDistribution: SaDistribution[];
  subjects: { name: string; category: SaDistribution['category'] }[]; earlyGrades: { grades: number[]; masteredLabel: string; notMasteredLabel: string };
  primaryMasteryLevels: SaMasteryLevel[]; classificationLevels: SaLevel[]; logoDataUrl?: string; updatedAt?: string; updatedBy?: string;
}
export interface SaConfigResponse {
  config: SaConfig; saved: boolean; canEdit: boolean; defaults: SaConfig; planLabels: Record<PlanKind, string>;
  sources: { semesters: { verified: boolean; note: string }; markDistribution: { verified: boolean; note: string }; primaryMasteryLevels: { verified: boolean; note: string }; classificationLevels: { verified: boolean; note: string }; editable: string };
}

export const saStatus = () => apiRequest<SaStatus>('GET', '/api/sa/status');
export const saConfig = () => apiRequest<SaConfigResponse>('GET', '/api/sa/config');
export const saSaveConfig = (config: SaConfig) => apiRequest<{ config: SaConfig }>('PUT', '/api/sa/config', { config });

// PR 1: Noor / Madrasati import.
export type ImportSource = 'noor' | 'madrasati';
export interface ImportRequest { source: ImportSource; subject: string; semester: string; file: string; fileName: string; sheet?: string; mapping?: Record<number, string> }
export interface ImportPreviewRow { row: number; status: 'imported' | 'unmatched' | 'skipped' | 'unchanged'; reason: string | null; fileName: string | null; studentId: string | null; studentName: string | null; className: string | null; matchedBy: string | null; values: Record<string, number> }
export interface ImportPreview {
  source: ImportSource; subject: string; semester: string; sheet: string; sheets: string[]; headerRows: string[][];
  columns: { index: number; header: string; field: string; auto: string }[]; fields: { key: string; label: string; transient: boolean }[];
  mappingProblems: string[]; counts: { rows: number; matched: number; unmatched: number; skipped: number }; ledgerOn: boolean; rows: ImportPreviewRow[];
}
export interface ImportSummary { id: string; source: ImportSource; subject: string; semester: string; fileName: string; counts: { rows: number; matched: number; unmatched: number; ledgerEntries: number; unchanged: number }; createdAt: string }
export const saImportPreview = (r: ImportRequest) => apiRequest<ImportPreview>('POST', '/api/sa/import/preview', r);
export const saImportConfirm = (r: ImportRequest) => apiRequest<{ importId: string; counts: ImportSummary['counts'] }>('POST', '/api/sa/import/confirm', r);
export const saImports = () => apiRequest<{ imports: ImportSummary[] }>('GET', '/api/sa/import');

/** The message of a failed call (the server's Arabic validation message when there is one). */
export function errorText(e: unknown): string {
  const m = (e as { message?: string })?.message;
  return m && m.length < 300 ? m : 'تعذّر إكمال الطلب. حاول مرة أخرى.';
}
