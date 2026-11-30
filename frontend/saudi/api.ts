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

/** The message of a failed call (the server's Arabic validation message when there is one). */
export function errorText(e: unknown): string {
  const m = (e as { message?: string })?.message;
  return m && m.length < 300 ? m : 'تعذّر إكمال الطلب. حاول مرة أخرى.';
}
