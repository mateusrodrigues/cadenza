import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  defaultLanguages,
  MOCK_PROVIDER,
  migrate,
  thinkingFor,
} from './settings';

describe('settings defaults', () => {
  it('starts with no provider outside test builds (onboarding sets one up)', () => {
    expect(DEFAULT_SETTINGS.providers).toEqual([]);
    expect(DEFAULT_SETTINGS.activeProviderId).toBeNull();
  });

  it('fills fields added later into settings saved by older versions', () => {
    const s = migrate({ version: 2, enabled: false, providers: [], activeProviderId: null });
    expect(s.enabled).toBe(false);
    expect(s.goals).toEqual({ formality: 'any', audience: 'any' });
    expect(s.dailyLimit).toBeNull();
    expect(s.disabledSites).toEqual([]);
    expect(s.fieldKinds).toEqual({ input: true, textarea: true, rich: true });
  });

  it('keeps one provider for each id (onboarding could save the same one twice)', () => {
    const p = (model: string) => ({
      id: 'dup',
      name: 'Ollama',
      presetId: 'ollama',
      kind: 'openai-compatible' as const,
      baseURL: 'http://localhost:11434/v1',
      apiKey: null,
      model,
      explanations: false,
      slowMode: true,
    });
    const other = { ...p('other-model'), id: 'other' };
    const s = migrate({
      version: 2,
      providers: [p('first'), other, p('second')],
      activeProviderId: 'dup',
    });
    expect(s.providers.map((x) => [x.id, x.model])).toEqual([
      ['dup', 'first'],
      ['other', 'other-model'],
    ]);
    expect(s.activeProviderId).toBe('dup');
  });
});

describe('thinkingFor', () => {
  const p = { ...MOCK_PROVIDER, model: 'm' };

  it('asks nothing until the model has been seen thinking', () => {
    expect(thinkingFor(p)).toBeUndefined();
    expect(thinkingFor({ ...p, thinking: true })).toBeUndefined();
    expect(thinkingFor({ ...p, thinkingModel: 'other' })).toBeUndefined();
  });

  it("then follows the user's choice, off by default", () => {
    expect(thinkingFor({ ...p, thinkingModel: 'm' })).toBe('off');
    expect(thinkingFor({ ...p, thinkingModel: 'm', thinking: true })).toBe('on');
  });
});

describe('writing languages', () => {
  it('turns the old English dialect into a one-language selection', () => {
    const s = migrate({ version: 2, providers: [], activeProviderId: null, dialect: 'en-GB' });
    expect(s.languages).toEqual(['en-GB']);
    expect(s).not.toHaveProperty('dialect');
  });

  it('migrates the dialect of v1 settings too', () => {
    const s = migrate({ check: { dialect: 'en-AU', categories: ['correctness'] } });
    expect(s.languages).toEqual(['en-AU']);
  });

  it('keeps a saved selection, cleaned of unknown ids and a second variant', () => {
    const s = migrate({
      version: 2,
      providers: [],
      activeProviderId: null,
      languages: ['pt-PT', 'xx', 'en-GB', 'pt-BR', 'de'],
    });
    expect(s.languages).toEqual(['en-GB', 'pt-PT', 'de']);
  });

  it('falls back to American English when nothing usable is stored', () => {
    for (const languages of [[], ['xx'], 'en-GB', undefined]) {
      const s = migrate({ version: 2, providers: [], activeProviderId: null, languages });
      expect(s.languages).toEqual(['en-US']);
    }
  });

  it('starts new installs with the browser languages plus English', () => {
    expect(migrate(undefined, ['pt-BR', 'pt', 'en']).languages).toEqual(['en-US', 'pt-BR']);
    expect(migrate(undefined, ['de-DE']).languages).toEqual(['en-US', 'de']);
  });

  it('matches browser languages to the supported ones', () => {
    expect(defaultLanguages([])).toEqual(['en-US']);
    expect(defaultLanguages(['en-GB', 'fr-CA'])).toEqual(['en-GB', 'fr']);
    expect(defaultLanguages(['es-MX', 'en-NZ'])).toEqual(['en-US', 'es']);
    expect(defaultLanguages(['pt-AO'])).toEqual(['en-US', 'pt-PT']);
    expect(defaultLanguages(['pt'])).toEqual(['en-US', 'pt-BR']);
    expect(defaultLanguages(['pt_PT', 'it-IT', 'ja'])).toEqual(['en-US', 'pt-PT', 'it']);
    expect(defaultLanguages(['en-CA', 'en-US'])).toEqual(['en-CA']);
  });
});
