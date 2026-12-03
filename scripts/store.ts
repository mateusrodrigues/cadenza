// Submits a release zip to the Chrome Web Store (API v2). Run by .github/workflows/release.yml;
// see docs/releasing.md. It uses only Node built-ins, so the one CI job that can ship code to
// users never installs npm packages.
//   node scripts/store.ts check                              read the status, change nothing
//   node scripts/store.ts submit <zip> [--replace-pending]   from a release tag only
// Environment: STORE_ACCESS_TOKEN, STORE_PUBLISHER_ID, STORE_ITEM_ID.
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const API = 'https://chromewebstore.googleapis.com';
const POLL_MS = 5_000;

interface Revision {
  state?: string;
  distributionChannels?: { crxVersion?: string }[];
}

export interface StoreStatus {
  publishedItemRevisionStatus?: Revision;
  submittedItemRevisionStatus?: Revision;
  lastAsyncUploadState?: string;
  takenDown?: boolean;
  warned?: boolean;
}

export interface StoreOptions {
  token: string;
  publisherId: string;
  itemId: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export type Submission = { result: 'submitted' | 'already-submitted'; warnings: string[] };

/** Negative when a is lower than b, positive when higher, 0 when equal. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

const versionOf = (r?: Revision) => r?.distributionChannels?.[0]?.crxVersion;
/** States in which a submission is still on its way to users. */
const isActive = (r?: Revision) => r?.state === 'PENDING_REVIEW' || r?.state === 'STAGED';

export function describeStatus(status: StoreStatus): string {
  const one = (r?: Revision) =>
    r ? `${versionOf(r) ?? 'unknown version'} (${r.state ?? 'unknown state'})` : 'none';
  const flags = [status.takenDown && 'TAKEN DOWN', status.warned && 'policy warning'].filter(
    Boolean,
  );
  return [
    `Published: ${one(status.publishedItemRevisionStatus)}`,
    `Submitted: ${one(status.submittedItemRevisionStatus)}`,
    ...flags,
  ].join('; ');
}

export class Store {
  private readonly name: string;
  private readonly token: string;
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (line: string) => void;

  constructor(options: StoreOptions) {
    this.name = `publishers/${options.publisherId}/items/${options.itemId}`;
    this.token = options.token;
    this.fetch = options.fetch ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
    this.log = options.log ?? console.log;
  }

  status(): Promise<StoreStatus> {
    return this.call('GET', `/v2/${this.name}:fetchStatus`);
  }

  async submit(
    zip: Uint8Array<ArrayBuffer>,
    version: string,
    { replacePending = false } = {},
  ): Promise<Submission> {
    const before = await this.status();
    this.log(describeStatus(before));
    if (before.takenDown) {
      throw new Error('The store has taken this item down. Resolve that in the dashboard first.');
    }

    const live = versionOf(before.publishedItemRevisionStatus);
    const submitted = before.submittedItemRevisionStatus;
    if (live === version || (versionOf(submitted) === version && isActive(submitted))) {
      return { result: 'already-submitted', warnings: [] };
    }
    if (live && compareVersions(version, live) < 0) {
      throw new Error(`${version} is lower than ${live}, which is live in the store.`);
    }
    if (versionOf(submitted) === version && submitted?.state === 'REJECTED') {
      throw new Error(
        `The store rejected ${version}. Resubmit it from the dashboard, or release a new version.`,
      );
    }
    if (isActive(submitted)) {
      const other = `${versionOf(submitted) ?? 'Another version'} (${submitted?.state})`;
      if (!replacePending) {
        throw new Error(
          `${other} is already submitted. Wait for it, or run this workflow by hand from the tag with "Replace pending" ticked.`,
        );
      }
      this.log(`Cancelling ${other}.`);
      await this.call('POST', `/v2/${this.name}:cancelSubmission`, '{}');
      await this.poll('the cancellation', 60_000, (s) => !isActive(s.submittedItemRevisionStatus));
    }

    this.log(`Uploading ${version}.`);
    await this.upload(zip, version);

    this.log('Submitting for review.');
    const published = await this.call<{
      warningInfo?: { warnings?: { reason?: string; description?: string }[] };
    }>(
      'POST',
      `/v2/${this.name}:publish`,
      // Goes live by itself once approved. The rollout percentage stays as set in the dashboard.
      JSON.stringify({ publishType: 'DEFAULT_PUBLISH' }),
    );

    const after = await this.poll(`${version} to show as submitted`, 60_000, (s) =>
      [s.submittedItemRevisionStatus, s.publishedItemRevisionStatus].some(
        (r) => versionOf(r) === version,
      ),
    );
    this.log(describeStatus(after));
    const warnings = (published.warningInfo?.warnings ?? []).map((w) =>
      [w.reason, w.description].filter(Boolean).join(': '),
    );
    return { result: 'submitted', warnings };
  }

  private async upload(zip: Uint8Array<ArrayBuffer>, version: string): Promise<void> {
    const upload = await this.call<{ uploadState?: string; crxVersion?: string }>(
      'POST',
      `/upload/v2/${this.name}:upload`,
      zip,
    );
    // The reference says IN_PROGRESS and the guide says UPLOAD_IN_PROGRESS.
    if (upload.uploadState?.endsWith('IN_PROGRESS')) {
      await this.poll('the upload', 300_000, (s) => {
        if (s.lastAsyncUploadState === 'FAILED') {
          throw new Error('The store could not process the upload. The dashboard may say why.');
        }
        return s.lastAsyncUploadState === 'SUCCEEDED';
      });
    } else if (upload.uploadState !== 'SUCCEEDED') {
      throw new Error(`The upload ended as ${upload.uploadState ?? 'an unknown state'}.`);
    }
    if (upload.crxVersion && upload.crxVersion !== version) {
      throw new Error(`The store read version ${upload.crxVersion} from the zip, not ${version}.`);
    }
  }

  private async poll(
    what: string,
    timeoutMs: number,
    done: (status: StoreStatus) => boolean,
  ): Promise<StoreStatus> {
    for (let waited = 0; ; waited += POLL_MS) {
      const status = await this.status();
      if (done(status)) return status;
      if (waited >= timeoutMs) {
        throw new Error(`Timed out waiting for ${what}. ${describeStatus(status)}`);
      }
      await this.sleep(POLL_MS);
    }
  }

  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: string | Uint8Array<ArrayBuffer>,
  ): Promise<T> {
    const response = await this.fetch(API + path, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}),
        ...(body instanceof Uint8Array ? { 'content-type': 'application/zip' } : {}),
      },
      body,
      signal: AbortSignal.timeout(120_000),
    });
    const text = await response.text();
    if (!response.ok) {
      const action = path.slice(path.lastIndexOf(':') + 1);
      throw new Error(`The store refused ${action} (HTTP ${response.status}): ${text}`);
    }
    return JSON.parse(text || '{}') as T;
  }
}

/** The version to submit, from the tag the workflow runs on. Anything else is refused. */
export function versionFromRef(refType = '', refName = ''): string {
  const version = /^v(\d+\.\d+\.\d+)$/.exec(refName)?.[1];
  if (refType !== 'tag' || !version) {
    throw new Error(`Submitting only works from a vX.Y.Z tag, not ${refType} "${refName}".`);
  }
  return version;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. See "One-time setup" in docs/releasing.md.`);
  return value;
}

async function main([command, zipPath, ...flags]: string[]): Promise<void> {
  const report = (line: string) => {
    console.log(line);
    const file = process.env.GITHUB_STEP_SUMMARY;
    if (file) appendFileSync(file, `${line}\n\n`);
  };
  const store = new Store({
    token: required('STORE_ACCESS_TOKEN'),
    publisherId: required('STORE_PUBLISHER_ID'),
    itemId: required('STORE_ITEM_ID'),
  });

  if (command === 'check') {
    report(`Signed in to the store. ${describeStatus(await store.status())}`);
  } else if (command === 'submit' && zipPath) {
    const version = versionFromRef(process.env.GITHUB_REF_TYPE, process.env.GITHUB_REF_NAME);
    const { result, warnings } = await store.submit(
      new Uint8Array(readFileSync(zipPath)),
      version,
      {
        replacePending: flags.includes('--replace-pending'),
      },
    );
    report(
      result === 'submitted'
        ? `Submitted ${version}. It goes live when the store approves it.`
        : `${version} was already submitted or live. Nothing to do.`,
    );
    for (const warning of warnings) report(`Store warning: ${warning}`);
  } else {
    throw new Error('Usage: store.ts check | store.ts submit <zip> [--replace-pending]');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: Error) => {
    console.error(`::error::${error.message.replaceAll('\n', '%0A')}`);
    process.exitCode = 1;
  });
}
