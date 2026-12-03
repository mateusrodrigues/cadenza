import { createHash } from 'node:crypto';
import type { CheckSettings } from '@cadenza/shared';
import { describe, expect, it } from 'vitest';
import { buildPrompt } from './prompt';

const base: CheckSettings = {
  languages: ['en-GB'],
  categories: ['correctness', 'clarity', 'style', 'tone'],
  explanations: true,
};
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

describe('prompt v6', () => {
  // Hashes of the v3 system prompts, taken before v4. v3's eval results hold for every user
  // who sets no goals only while these match.
  it('is exactly v3 when no goals are set', () => {
    const v3 = {
      'true json_schema': 'ec878fa268226169280101930831077e853a6b311eead916a2ee5065d257c977',
      'true prompted': '22c06eb68e3a063cedd9ce674426ce0cf636bd432bddd356ab9bc1277ff5c079',
      'false json_schema': '4beedff8f7e7667faef243ebdd07b298e7518c1b803c676aa53cec8348f69b1c',
      'false prompted': 'c030a63cb4a086e4a908d89f04a3059dd64a2ce4d5068eb6a9379dc1383f731a',
    };
    for (const explanations of [true, false]) {
      for (const tier of ['json_schema', 'prompted'] as const) {
        const expected = v3[`${explanations} ${tier}`];
        const settings = { ...base, explanations };
        expect(sha(buildPrompt([], settings, tier).system)).toBe(expected);
        const anyGoals = { ...settings, goals: { formality: 'any', audience: 'any' } as const };
        expect(sha(buildPrompt([], anyGoals, tier).system)).toBe(expected);
      }
    }
  });

  it('is exactly v3 for any single English variant', () => {
    const v3GB = buildPrompt([], base, 'json_schema').system;
    for (const lang of ['en-US', 'en-CA', 'en-AU'] as const) {
      const system = buildPrompt([], { ...base, languages: [lang] }, 'json_schema').system;
      expect(system.replace(/^You are a careful copy editor for [A-Za-z]+ English\./, '')).toBe(
        v3GB.replace(/^You are a careful copy editor for British English\./, ''),
      );
    }
  });

  it('checks each paragraph in its own language when several are selected', () => {
    const system = buildPrompt(
      [],
      { ...base, languages: ['en-GB', 'pt-BR', 'de'] },
      'json_schema',
    ).system;
    expect(system).toContain(
      'You are a careful copy editor for British English, Brazilian Portuguese and German.',
    );
    expect(system).toContain(
      'Use British English for English and Brazilian Portuguese for Portuguese.',
    );
    expect(system).toContain('in the language it is written in');
    expect(system).toContain('return no suggestions for it');
    expect(system).toContain('Never translate.');
    expect(system).toContain('subtype: a short label in English');
    expect(system).toContain("written in the paragraph's language");
  });

  it('names no variant for languages offered without one', () => {
    const system = buildPrompt([], { ...base, languages: ['es', 'fr'] }, 'prompted').system;
    expect(system).toContain('copy editor for Spanish and French.');
    expect(system).not.toMatch(/Use [A-Z]/);
  });

  it('treats a single non-English language with the language rules', () => {
    const system = buildPrompt([], { ...base, languages: ['it'] }, 'json_schema').system;
    expect(system).toContain('copy editor for Italian.');
    expect(system).toContain('If a paragraph is written in any other language');
  });

  it('falls back to American English for an unusable selection', () => {
    const system = buildPrompt([], { ...base, languages: [] }, 'json_schema').system;
    expect(system).toMatch(/^You are a careful copy editor for American English\./);
  });

  it('adds goal lines only for the categories they affect', () => {
    const goals = { formality: 'formal', audience: 'general' } as const;
    const all = buildPrompt([], { ...base, goals }, 'json_schema').system;
    expect(all).toContain('formal, professional tone');
    expect(all).toContain('general readers');
    expect(all).toContain('Goals never justify rewording');

    const correctnessOnly = buildPrompt(
      [],
      { ...base, categories: ['correctness'], goals },
      'json_schema',
    ).system;
    expect(correctnessOnly).not.toContain('The writer wants');
    expect(correctnessOnly).not.toContain('The readers are');
  });
});
