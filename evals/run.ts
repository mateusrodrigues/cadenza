/**
 * Runs the labeled corpus through the real checking pipeline and scores the results.
 *
 *   npm run eval -- --preset llamacpp --base-url http://127.0.0.1:8360/v1 --model phi4-14b
 *   CADENZA_EVAL_API_KEY=… npm run eval -- --preset openai --model <id from the provider>
 *   npm run eval -- --rescore evals/results/<file>.json     (after editing labels)
 *   … --formality formal --audience general                 (writing goals, prompt v4+)
 *   … --reasoning-effort none            (OpenAI-compatible only, e.g. Ollama thinking off)
 *   … --max-tokens 8192                  (OpenAI-compatible only, overrides the output limit)
 *   … --temperature 1                    (OpenAI-compatible only, overrides local temperature 0)
 *   … --thinking on|off                  (what the extension sends with the thinking switch)
 *   … --lang pt-BR,es                    (only these language sets; "en" is the English corpus)
 *   … --languages en-US,pt-BR            (selection for samples that don't set their own)
 *
 * The API key is read only from CADENZA_EVAL_API_KEY, never from the command line.
 * Results are saved after every sample; --resume <file> continues an interrupted run.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  anchorSuggestions,
  checkParagraphs,
  PROMPT_VERSION,
  splitParagraphs,
} from '@cadenza/engine';
import {
  createProvider,
  getPreset,
  OpenAICompatibleProvider,
  ProviderError,
  type ThinkingMode,
} from '@cadenza/providers';
import {
  CATEGORY_IDS,
  type CheckSettings,
  type Goals,
  isValidLanguageSelection,
  normalizeLanguages,
  type WritingLanguage,
} from '@cadenza/shared';
import { loadCorpus, type Sample, sampleLang } from './corpus.js';
import { type SampleResult, type Summary, summarize } from './score.js';

interface RunFile {
  meta: {
    preset: string;
    model: string;
    endpoint: string;
    promptVersion: number;
    explanations: boolean;
    startedAt: string;
    filter: string | null;
    every: number | null;
    /** Writing goals sent with every sample (prompt v4+); absent in older runs. */
    goals?: Goals;
    /** Sent as reasoning_effort on every request (eval only; the extension never sends it). */
    reasoningEffort?: string;
    /** Sent as max_tokens on every request instead of the engine's budget (eval only). */
    maxTokens?: number;
    /** Sent as temperature on every request instead of the provider's choice (eval only). */
    temperature?: number;
    /** The extension's thinking switch for a model seen thinking (absent: not seen thinking). */
    thinking?: ThinkingMode;
    /** Language sets run (--lang); absent: all. */
    lang?: string[];
    /** Selection for samples without their own (--languages); absent: the sample's dialect. */
    languages?: WritingLanguage[];
  };
  results: SampleResult[];
  summary?: Summary;
  /** The same, for each language set ("en" is the English corpus). */
  byLanguage?: Record<string, Summary>;
}

const { values: args } = parseArgs({
  options: {
    preset: { type: 'string', default: 'custom' },
    'base-url': { type: 'string' },
    model: { type: 'string' },
    explanations: { type: 'boolean', default: false },
    filter: { type: 'string' },
    limit: { type: 'string' },
    /** Every Nth sample of each group (spell-, clean-, …): a quicker, still balanced run. */
    every: { type: 'string' },
    concurrency: { type: 'string', default: '1' },
    out: { type: 'string' },
    resume: { type: 'string' },
    rescore: { type: 'string' },
    /** With --rescore: re-anchor the saved raw model items with the current engine first. */
    reanchor: { type: 'boolean', default: false },
    /** Writing goals (prompt v4+): any | informal | neutral | formal, any | general | expert. */
    formality: { type: 'string', default: 'any' },
    audience: { type: 'string', default: 'any' },
    /** OpenAI-compatible only: reasoning_effort to send, e.g. none to turn Ollama thinking off. */
    'reasoning-effort': { type: 'string' },
    /** OpenAI-compatible only: max_tokens to send instead of the engine's budget. */
    'max-tokens': { type: 'string' },
    /** OpenAI-compatible only: temperature to send instead of the provider's choice. */
    temperature: { type: 'string' },
    /** The extension's thinking switch: on or off. Absent: as for a model not seen thinking. */
    thinking: { type: 'string' },
    /** Only these language sets, comma-separated: en (the English corpus), pt-BR, es, … */
    lang: { type: 'string' },
    /** Languages selected for samples that don't set their own, e.g. en-US,pt-BR. */
    languages: { type: 'string' },
  },
});

const corpus = loadCorpus();

if (args.rescore) {
  const run = JSON.parse(readFileSync(args.rescore, 'utf8')) as RunFile;
  if (args.reanchor) {
    const texts = new Map(corpus.map((s) => [s.id, s.text]));
    for (const r of run.results) {
      if (!r.items) throw new Error(`${r.id}: no raw items saved (run predates --reanchor)`);
      const stats = { dropped: 0 };
      r.suggestions = anchorSuggestions(r.items, splitParagraphs(texts.get(r.id) ?? ''), stats);
      r.dropped = stats.dropped;
    }
  }
  summarizeRun(run);
  writeFileSync(args.rescore, `${JSON.stringify(run, null, 1)}\n`);
  printSummary(run);
  process.exit(0);
}

const run: RunFile = args.resume
  ? (JSON.parse(readFileSync(args.resume, 'utf8')) as RunFile)
  : newRun();
const outPath = args.resume ?? args.out ?? defaultOutPath(run.meta);
const preset = getPreset(run.meta.preset);
if (!preset) throw new Error(`Unknown preset ${run.meta.preset}`);
const providerConfig = {
  presetId: preset.id,
  kind: preset.kind,
  baseURL: run.meta.endpoint,
  apiKey: process.env.CADENZA_EVAL_API_KEY ?? null,
  model: run.meta.model,
  ...(preset.extraHeaders ? { extraHeaders: preset.extraHeaders } : {}),
};
const bodyPatch: Record<string, unknown> = {
  ...(run.meta.reasoningEffort ? { reasoning_effort: run.meta.reasoningEffort } : {}),
  ...(run.meta.maxTokens ? { max_tokens: run.meta.maxTokens } : {}),
  ...(run.meta.temperature !== undefined ? { temperature: run.meta.temperature } : {}),
};
if (Object.keys(bodyPatch).length > 0 && preset.kind !== 'openai-compatible') {
  throw new Error(
    '--reasoning-effort, --max-tokens and --temperature work only with OpenAI-compatible presets',
  );
}
const provider =
  Object.keys(bodyPatch).length > 0
    ? new OpenAICompatibleProvider(providerConfig, withBodyPatch(bodyPatch))
    : createProvider(providerConfig);

const done = new Set(run.results.map((r) => r.id));
let todo = corpus.filter((s) => !done.has(s.id));
if (run.meta.filter) todo = todo.filter((s) => s.id.startsWith(run.meta.filter ?? ''));
if (run.meta.lang) todo = todo.filter((s) => run.meta.lang?.includes(sampleLang(s)));
if (run.meta.every) todo = todo.filter((s) => inSlice(s, run.meta.every ?? 1));
if (args.limit) todo = todo.slice(0, Number(args.limit));
mkdirSync(dirname(outPath), { recursive: true });
console.log(`${todo.length} samples to run → ${outPath}`);

let tier: string | undefined;
let next = 0;
async function worker() {
  while (next < todo.length) {
    const sample = todo[next++] as Sample;
    const result = await runSample(sample);
    run.results.push(result);
    save();
    const status = result.error
      ? `error ${result.error.kind}`
      : `${result.suggestions.length} suggestions`;
    console.log(
      `[${run.results.length}/${corpus.length}] ${sample.id}: ${status} (${((result.ms ?? 0) / 1000).toFixed(1)} s)`,
    );
  }
}
await Promise.all(Array.from({ length: Number(args.concurrency) }, worker));
summarizeRun(run);
save();
printSummary(run);

// ---------------------------------------------------------------------------------------

function newRun(): RunFile {
  const preset = getPreset(args.preset ?? 'custom');
  if (!preset) throw new Error(`Unknown preset ${args.preset}`);
  const endpoint = args['base-url'] ?? preset.baseURL;
  if (!args.model) throw new Error('--model is required (use an id the provider lists)');
  if (!endpoint && preset.kind !== 'mock') throw new Error('--base-url is required');
  return {
    meta: {
      preset: preset.id,
      model: args.model,
      endpoint,
      promptVersion: PROMPT_VERSION,
      explanations: args.explanations ?? false,
      startedAt: new Date().toISOString(),
      filter: args.filter ?? null,
      every: args.every ? Number(args.every) : null,
      goals: parseGoals(),
      ...(args['reasoning-effort'] ? { reasoningEffort: args['reasoning-effort'] } : {}),
      ...(args['max-tokens'] ? { maxTokens: Number(args['max-tokens']) } : {}),
      ...(args.temperature !== undefined ? { temperature: Number(args.temperature) } : {}),
      ...(args.thinking ? { thinking: parseThinking(args.thinking) } : {}),
      ...(args.lang ? { lang: args.lang.split(',').map((l) => l.trim()) } : {}),
      ...(args.languages ? { languages: parseLanguages(args.languages) } : {}),
    },
    results: [],
  };
}

function parseLanguages(value: string): WritingLanguage[] {
  const langs = value.split(',').map((l) => l.trim());
  if (!isValidLanguageSelection(langs)) {
    throw new Error('--languages: known ids, at most one variant per language, e.g. en-US,pt-BR');
  }
  return langs;
}

/** What a sample is checked with: its own selection, else --languages, else its dialect. */
function languagesFor(sample: Sample): WritingLanguage[] {
  if (sample.languages) return sample.languages;
  const dialect = sample.dialect ?? 'en-US';
  // The sample's English variant wins over the one in --languages.
  return run.meta.languages ? normalizeLanguages([dialect, ...run.meta.languages]) : [dialect];
}

function summarizeRun(r: RunFile): void {
  r.summary = summarize(corpus, r.results);
  const langOf = new Map(corpus.map((s) => [s.id, sampleLang(s)]));
  const langs = [...new Set(r.results.map((x) => langOf.get(x.id) ?? 'en'))];
  r.byLanguage = Object.fromEntries(
    langs.map((l) => [
      l,
      summarize(
        corpus,
        r.results.filter((x) => langOf.get(x.id) === l),
      ),
    ]),
  );
}

function parseThinking(value: string): ThinkingMode {
  if (value !== 'on' && value !== 'off') throw new Error('--thinking must be on or off');
  return value;
}

function parseGoals(): Goals {
  const formality = args.formality as Goals['formality'];
  const audience = args.audience as Goals['audience'];
  if (!['any', 'informal', 'neutral', 'formal'].includes(formality)) {
    throw new Error('--formality must be any, informal, neutral or formal');
  }
  if (!['any', 'general', 'expert'].includes(audience)) {
    throw new Error('--audience must be any, general or expert');
  }
  return { formality, audience };
}

/** A fetch that sets the given fields on every chat completion request body. */
function withBodyPatch(patch: Record<string, unknown>): typeof fetch {
  return (input, init) => {
    if (typeof init?.body === 'string' && String(input).endsWith('/chat/completions')) {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      return fetch(input, { ...init, body: JSON.stringify({ ...body, ...patch }) });
    }
    return fetch(input, init);
  };
}

/** Keeps every Nth sample within each id group, so each category stays represented. */
function inSlice(sample: Sample, every: number): boolean {
  const n = Number(sample.id.match(/(\d+)$/)?.[1] ?? 0);
  return n % every === 1 % every;
}

function defaultOutPath(meta: RunFile['meta']): string {
  const dir = join(import.meta.dirname, 'results');
  mkdirSync(dir, { recursive: true });
  const g = meta.goals;
  const goals = g && (g.formality !== 'any' || g.audience !== 'any');
  const slug =
    `${meta.preset}-${meta.model}${goals ? `-${g.formality}-${g.audience}` : ''}${meta.reasoningEffort ? `-reasoning-${meta.reasoningEffort}` : ''}${meta.maxTokens ? `-max${meta.maxTokens}` : ''}${meta.temperature !== undefined ? `-t${meta.temperature}` : ''}${meta.thinking ? `-thinking-${meta.thinking}` : ''}`.replace(
      /[^a-zA-Z0-9.-]+/g,
      '_',
    );
  const stamp = meta.startedAt.replace(/[:.]/g, '-').slice(0, 19);
  return join(dir, `${slug}-p${meta.promptVersion}-${stamp}.json`);
}

async function runSample(sample: Sample): Promise<SampleResult> {
  const settings: CheckSettings = {
    languages: languagesFor(sample),
    categories: [...CATEGORY_IDS],
    explanations: run.meta.explanations,
    ...(run.meta.goals ? { goals: run.meta.goals } : {}),
  };
  const t0 = performance.now();
  try {
    const outcome = await checkParagraphs({
      provider,
      model: run.meta.model,
      paragraphs: splitParagraphs(sample.text),
      settings,
      ...(tier ? { tier: tier as never } : {}),
      ...(run.meta.thinking ? { thinking: run.meta.thinking } : {}),
    });
    tier = outcome.tier;
    return {
      id: sample.id,
      ms: Math.round(performance.now() - t0),
      tier: outcome.tier,
      dropped: outcome.dropped,
      ...(outcome.thinkingFellBack ? { thinkingFellBack: true } : {}),
      outputTokens: outcome.usage?.outputTokens ?? null,
      suggestions: outcome.suggestions,
      items: outcome.items,
    };
  } catch (err) {
    const e =
      err instanceof ProviderError
        ? { kind: err.kind, message: err.message }
        : { kind: 'unknown', message: String(err) };
    return { id: sample.id, ms: Math.round(performance.now() - t0), error: e, suggestions: [] };
  }
}

function save() {
  writeFileSync(outPath, `${JSON.stringify(run, null, 1)}\n`);
}

function printSummary({ meta, summary, byLanguage }: RunFile) {
  if (!summary) return;
  const langs = Object.entries(byLanguage ?? {});
  if (langs.length > 1) {
    const p = (v: number | null) => (v === null ? '–' : `${(v * 100).toFixed(0)}%`);
    console.log('\nby language set:');
    for (const [l, x] of langs) {
      const r = x.recall.correctness;
      console.log(
        `  ${l.padEnd(6)} samples ${x.samples}, errors ${x.errors}, precision ${p(x.precision)} ` +
          `(correctness ${p(x.correctnessPrecision)}), correctness found ${p(r.issues ? r.found / r.issues : null)} ` +
          `/ fixed ${p(r.issues ? r.fixed / r.issues : null)} of ${r.issues}, clean fps ${x.cleanFps} in ${x.cleanWords} words`,
      );
    }
  }
  const pct = (v: number | null) => (v === null ? '–' : `${(v * 100).toFixed(0)}%`);
  console.log(
    `\n${meta.preset} / ${meta.model} — prompt v${meta.promptVersion}, explanations ${meta.explanations ? 'on' : 'off'}` +
      (meta.goals ? `, goals ${meta.goals.formality}/${meta.goals.audience}` : '') +
      (meta.reasoningEffort ? `, reasoning_effort ${meta.reasoningEffort}` : '') +
      (meta.maxTokens ? `, max_tokens ${meta.maxTokens}` : '') +
      (meta.temperature !== undefined ? `, temperature ${meta.temperature}` : '') +
      (meta.thinking ? `, thinking ${meta.thinking}` : '') +
      (meta.languages ? `, languages ${meta.languages.join(',')}` : ''),
  );
  console.log(
    `samples ${summary.samples}, errors ${summary.errors}, dropped items ${summary.dropped}`,
  );
  console.log(
    `precision ${pct(summary.precision)} (correctness ${pct(summary.correctnessPrecision)})  ` +
      `tp ${summary.counts.tp}, wrong fix ${summary.counts.wrong_fix}, fp ${summary.counts.fp}, neutral ${summary.counts.neutral}`,
  );
  console.log(
    `clean text: ${summary.cleanFps} false positives in ${summary.cleanWords} words = ` +
      `${summary.cleanFpPer500Words?.toFixed(1) ?? '–'} per 500 words`,
  );
  for (const [c, r] of Object.entries(summary.recall)) {
    const fixed = c === 'correctness' ? `, fixed ${pct(r.issues ? r.fixed / r.issues : null)}` : '';
    console.log(
      `recall ${c}: found ${pct(r.issues ? r.found / r.issues : null)} of ${r.issues}${fixed}`,
    );
  }
  const s = (ms: number | null) => (ms === null ? '–' : `${(ms / 1000).toFixed(1)} s`);
  console.log(
    `latency p50 ${s(summary.latencyMs.p50)}, p95 ${s(summary.latencyMs.p95)}; output tokens ${summary.outputTokens}`,
  );
}
