import type { Category } from './categories.js';

/** A paragraph of field text. `pid` is stable for identical text, so results can be cached. */
export interface Paragraph {
  pid: string;
  text: string;
  /** Offset of the paragraph's first character within the whole field text. */
  start: number;
}

/** An English variant. */
export type Dialect = 'en-US' | 'en-GB' | 'en-CA' | 'en-AU';

/** A language the writer works in. English and Portuguese come in regional variants. */
export type WritingLanguage =
  | 'en-US'
  | 'en-GB'
  | 'en-CA'
  | 'en-AU'
  | 'pt-BR'
  | 'pt-PT'
  | 'es'
  | 'fr'
  | 'de'
  | 'it';

export type BaseLanguage = 'en' | 'pt' | 'es' | 'fr' | 'de' | 'it';

export interface WritingLanguageInfo {
  id: WritingLanguage;
  base: BaseLanguage;
  /** English name of the language, e.g. "Portuguese". */
  name: string;
  /** Regional variant, e.g. "Brazil"; null for languages offered without variants. */
  variant: string | null;
  /** Lower-case ISO 3166-1 country code of the flag shown beside it in the UI. */
  flag: string;
}

/** Every supported writing language, in display order. */
export const WRITING_LANGUAGES: readonly WritingLanguageInfo[] = [
  { id: 'en-US', base: 'en', name: 'English', variant: 'United States', flag: 'us' },
  { id: 'en-GB', base: 'en', name: 'English', variant: 'United Kingdom', flag: 'gb' },
  { id: 'en-CA', base: 'en', name: 'English', variant: 'Canada', flag: 'ca' },
  { id: 'en-AU', base: 'en', name: 'English', variant: 'Australia', flag: 'au' },
  { id: 'pt-BR', base: 'pt', name: 'Portuguese', variant: 'Brazil', flag: 'br' },
  { id: 'pt-PT', base: 'pt', name: 'Portuguese', variant: 'Portugal', flag: 'pt' },
  { id: 'es', base: 'es', name: 'Spanish', variant: null, flag: 'es' },
  { id: 'fr', base: 'fr', name: 'French', variant: null, flag: 'fr' },
  { id: 'de', base: 'de', name: 'German', variant: null, flag: 'de' },
  { id: 'it', base: 'it', name: 'Italian', variant: null, flag: 'it' },
];

export const WRITING_LANGUAGE_IDS: readonly WritingLanguage[] = WRITING_LANGUAGES.map((l) => l.id);

export function isWritingLanguage(value: unknown): value is WritingLanguage {
  return typeof value === 'string' && (WRITING_LANGUAGE_IDS as readonly string[]).includes(value);
}

export function writingLanguageInfo(id: WritingLanguage): WritingLanguageInfo {
  return WRITING_LANGUAGES.find((l) => l.id === id) as WritingLanguageInfo;
}

/**
 * Cleans a language selection: drops unknown ids and duplicates, keeps the first variant of
 * each base language, and sorts into display order. May return an empty array; callers decide
 * the fallback. Stable order keeps cache keys stable.
 */
export function normalizeLanguages(values: readonly unknown[]): WritingLanguage[] {
  const bases = new Set<BaseLanguage>();
  const picked = new Set<WritingLanguage>();
  for (const v of values) {
    if (!isWritingLanguage(v)) continue;
    const { base } = writingLanguageInfo(v);
    if (bases.has(base)) continue;
    bases.add(base);
    picked.add(v);
  }
  return WRITING_LANGUAGE_IDS.filter((id) => picked.has(id));
}

/** True when the selection is non-empty, known, and has at most one variant per base language. */
export function isValidLanguageSelection(values: readonly unknown[]): values is WritingLanguage[] {
  return values.length > 0 && normalizeLanguages(values).length === values.length;
}

/** What the writer is aiming for. 'any' leaves it to the model's reading of the text. */
export interface Goals {
  formality: 'any' | 'informal' | 'neutral' | 'formal';
  audience: 'any' | 'general' | 'expert';
}

export const DEFAULT_GOALS: Goals = { formality: 'any', audience: 'any' };

export interface CheckSettings {
  /** Non-empty, at most one variant per base language (see `isValidLanguageSelection`). */
  languages: WritingLanguage[];
  categories: Category[];
  /** Ask the model for one-sentence explanations. Off for slow local models. */
  explanations: boolean;
  /** Absent means DEFAULT_GOALS. */
  goals?: Goals;
}

export const DEFAULT_CHECK_SETTINGS: CheckSettings = {
  languages: ['en-US'],
  categories: ['correctness', 'clarity', 'style', 'tone'],
  explanations: true,
};

/** A suggestion anchored to exact offsets in the field text. Produced only by the engine. */
export interface Suggestion {
  id: string;
  pid: string;
  /** Absolute offsets into the field text, end exclusive. */
  start: number;
  end: number;
  original: string;
  replacement: string;
  category: Category;
  subtype: string | null;
  explanation: string | null;
}
