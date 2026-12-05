// Checks and the approval summary for a release. Run by .github/workflows/release.yml; see
// docs/releasing.md.
//   node scripts/release.ts check-tag <tag> [last release's tag]
//   node scripts/release.ts check-manifest <manifest.json> <tag>
//   node scripts/release.ts summary <tag> <sha256> <manifest.json> [last tag] [last manifest.json] [changed store files]
// The last argument of summary is a file with one path per line.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Manifest {
  version?: string;
  permissions?: string[];
  optional_permissions?: string[];
  host_permissions?: string[];
  optional_host_permissions?: string[];
  content_scripts?: { matches?: string[] }[];
}

const TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parseTag(tag: string): number[] {
  const parts = TAG.exec(tag)?.slice(1).map(Number);
  if (!parts || parts.some((n) => n > 65535)) {
    throw new Error(`"${tag}" is not a release tag. Use vX.Y.Z, such as v1.1.0.`);
  }
  return parts;
}

export function checkTag(tag: string, packageVersion: string, lastTag?: string): void {
  const next = parseTag(tag);
  if (tag !== `v${packageVersion}`) {
    throw new Error(
      `The tag is ${tag}, but packages/extension/package.json says ${packageVersion}. Set the version there, merge it, and tag that commit.`,
    );
  }
  if (!lastTag) return;
  const last = parseTag(lastTag);
  const i = next.findIndex((n, at) => n !== last[at]);
  if (i === -1) throw new Error(`${tag} is already released.`);
  if ((next[i] ?? 0) < (last[i] ?? 0)) {
    throw new Error(`${tag} is lower than the last release, ${lastTag}.`);
  }
}

/** Fails for a zip that isn't this release, or that came from an end-to-end test build. */
export function checkManifest(manifest: Manifest, tag: string): void {
  if (`v${manifest.version}` !== tag) {
    throw new Error(`The zip holds version ${manifest.version}, not ${tag}.`);
  }
  // Normal builds ask for site access at runtime; only test builds have it built in.
  if (manifest.host_permissions?.length) {
    throw new Error(
      `The zip has built-in host permissions (${manifest.host_permissions.join(', ')}). Is it a test build?`,
    );
  }
}

const ACCESS: { label: string; get: (m: Manifest) => string[]; required: boolean }[] = [
  { label: 'Permission', get: (m) => m.permissions ?? [], required: true },
  { label: 'Host permission', get: (m) => m.host_permissions ?? [], required: true },
  {
    label: 'Content script site',
    get: (m) => (m.content_scripts ?? []).flatMap((c) => c.matches ?? []),
    required: true,
  },
  { label: 'Optional permission', get: (m) => m.optional_permissions ?? [], required: false },
  {
    label: 'Optional host permission',
    get: (m) => m.optional_host_permissions ?? [],
    required: false,
  },
];

export function summary(release: {
  tag: string;
  sha256: string;
  manifest: Manifest;
  last?: { tag: string; manifest: Manifest; changedStoreFiles: string[] };
}): string {
  const { tag, sha256, manifest, last } = release;
  const lines = [`## Cadenza ${tag.slice(1)}`, '', `SHA-256 of the zip: \`${sha256}\``, ''];

  if (last) {
    const changes: string[] = [];
    let mayDisable = false;
    for (const { label, get, required } of ACCESS) {
      const [before, after] = [new Set(get(last.manifest)), new Set(get(manifest))];
      for (const item of after) {
        if (before.has(item)) continue;
        changes.push(`- ${label} **added**: \`${item}\``);
        mayDisable ||= required;
      }
      for (const item of before) {
        if (!after.has(item)) changes.push(`- ${label} removed: \`${item}\``);
      }
    }
    lines.push(`### Permissions since ${last.tag}`, '');
    lines.push(...(changes.length ? changes : ['No changes.']), '');
    if (changes.length) {
      lines.push('Update the justifications in the dashboard, from `store/review.md`.', '');
    }
    if (mayDisable) {
      lines.push(
        '**Chrome may turn Cadenza off for everyone who has it until they accept the new access.**',
        '',
      );
    }

    const files = last.changedStoreFiles;
    lines.push(`### Store files changed since ${last.tag}`, '');
    lines.push(...(files.length ? files.map((f) => `- \`${f}\``) : ['No changes.']), '');
    if (files.length) lines.push('CI cannot edit the listing. Copy these to the dashboard.', '');
  } else {
    lines.push('There is no earlier release to compare with.', '');
  }

  lines.push(
    '### Before you approve',
    '',
    '- The dashboard matches the changes above',
    '- The zip from the draft release updates an existing install ("Updates" in `docs/testing.md`)',
    '- The draft release notes are edited',
    '',
    'Approving submits this zip. It goes live to everyone when the store approves it.',
  );
  return lines.join('\n');
}

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

function main([command, ...args]: string[]): void {
  const [a, b, c, lastTag, lastManifest, changed] = args;
  if (command === 'check-tag' && a) {
    const pkg = readJson(
      fileURLToPath(new URL('../packages/extension/package.json', import.meta.url)),
    );
    checkTag(a, pkg.version, b || undefined);
    console.log(`${a} is ready to release.`);
  } else if (command === 'check-manifest' && a && b) {
    checkManifest(readJson(a), b);
    console.log(`The zip holds ${b}.`);
  } else if (command === 'summary' && a && b && c) {
    const last =
      lastTag && lastManifest && changed
        ? {
            tag: lastTag,
            manifest: readJson(lastManifest),
            changedStoreFiles: readFileSync(changed, 'utf8').split('\n').filter(Boolean),
          }
        : undefined;
    console.log(summary({ tag: a, sha256: b, manifest: readJson(c), last }));
  } else {
    throw new Error('Usage: release.ts check-tag | check-manifest | summary (see the file header)');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`::error::${(error as Error).message}`);
    process.exitCode = 1;
  }
}
