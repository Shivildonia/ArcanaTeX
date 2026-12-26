export type NavSection = 'files' | 'outline' | 'images' | 'references' | 'search' | 'telemetry' | 'history' | 'snippets' | 'settings';
export type SampleFile = { name: string; kind: 'tex' | 'bib' | 'config' | 'image'; text?: string; size?: string };
export type Problem = { severity: 'warning' | 'error'; file: string; line: number; message: string };
export type Layout = { explorer: boolean; editor: boolean; preview: boolean; pdf: boolean; telemetry: boolean; diagnostics: boolean; explorerWidth: number; rightShare: number; pdfShare: number; logHeight: number };
export const DEFAULT_LAYOUT: Layout = { explorer: true, editor: true, preview: true, pdf: true, telemetry: true, diagnostics: true, explorerWidth: 258, rightShare: 0.50, pdfShare: 0.64, logHeight: 96 };
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
