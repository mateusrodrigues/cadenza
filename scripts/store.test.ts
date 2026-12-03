import { describe, expect, it } from 'vitest';
import { compareVersions, Store, type StoreStatus, versionFromRef } from './store';

const revision = (crxVersion: string, state: string) => ({
  state,
  distributionChannels: [{ crxVersion }],
});

/** A store that behaves like the API v2 docs describe, and records the calls made to it. */
function fakeStore(
  status: StoreStatus,
  behavior: {
    uploadStates?: string[];
    uploadedVersion?: string;
    uploadError?: string;
    publishHasNoEffect?: boolean;
    warnings?: { reason: string; description: string }[];
  } = {},
) {
  const calls: string[] = [];
  const requests: { url: string; init: RequestInit }[] = [];
  const uploadStates = [...(behavior.uploadStates ?? ['SUCCEEDED'])];
  let draft = '';
  const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code });

  const fakeFetch = async (url: string | URL | Request, init: RequestInit = {}) => {
    requests.push({ url: String(url), init });
    const action = String(url).split(':').at(-1) ?? '';
    if (action !== 'fetchStatus') calls.push(action);
    switch (action) {
      case 'fetchStatus':
        if (uploadStates.length && draft) status.lastAsyncUploadState = uploadStates.shift();
        return json(status);
      case 'cancelSubmission':
        status.submittedItemRevisionStatus = revision('1.1.0', 'CANCELLED');
        return json({});
      case 'upload':
        if (behavior.uploadError) return json({ error: { message: behavior.uploadError } }, 400);
        draft = '1.2.0';
        return json({
          uploadState: uploadStates.shift(),
          crxVersion: behavior.uploadedVersion,
        });
      case 'publish':
        if (!behavior.publishHasNoEffect) {
          status.submittedItemRevisionStatus = revision(draft, 'PENDING_REVIEW');
        }
        return json({ state: 'PENDING_REVIEW', warningInfo: { warnings: behavior.warnings } });
      default:
        return json({}, 404);
    }
  };

  const store = new Store({
    token: 'secret-token',
    publisherId: 'pub',
    itemId: 'item',
    fetch: fakeFetch as typeof fetch,
    sleep: async () => {},
    log: () => {},
  });
  return { store, calls, requests };
}

const zip = new Uint8Array([1, 2, 3]);
const live = { publishedItemRevisionStatus: revision('1.0.0', 'PUBLISHED') };

describe('submitting to the store', () => {
  it('uploads the zip, then submits it to go live on approval', async () => {
    const { store, calls, requests } = fakeStore({ ...live });
    expect(await store.submit(zip, '1.2.0')).toEqual({ result: 'submitted', warnings: [] });
    expect(calls).toEqual(['upload', 'publish']);

    const upload = requests.find((r) => r.url.endsWith(':upload'));
    expect(upload?.url).toBe(
      'https://chromewebstore.googleapis.com/upload/v2/publishers/pub/items/item:upload',
    );
    expect(upload?.init.body).toBe(zip);
    const publish = requests.find((r) => r.url.endsWith(':publish'));
    expect(JSON.parse(String(publish?.init.body))).toEqual({ publishType: 'DEFAULT_PUBLISH' });
  });

  it.each([
    ['in review', { ...live, submittedItemRevisionStatus: revision('1.2.0', 'PENDING_REVIEW') }],
    ['live', { publishedItemRevisionStatus: revision('1.2.0', 'PUBLISHED') }],
  ])('does nothing when this version is already %s', async (_, status) => {
    const { store, calls } = fakeStore(status);
    expect((await store.submit(zip, '1.2.0')).result).toBe('already-submitted');
    expect(calls).toEqual([]);
  });

  it('stops when another version is in review', async () => {
    const { store, calls } = fakeStore({
      ...live,
      submittedItemRevisionStatus: revision('1.1.0', 'PENDING_REVIEW'),
    });
    await expect(store.submit(zip, '1.2.0')).rejects.toThrow(/1\.1\.0.*already submitted/);
    expect(calls).toEqual([]);
  });

  it('replaces the version in review when told to', async () => {
    const { store, calls } = fakeStore({
      ...live,
      submittedItemRevisionStatus: revision('1.1.0', 'PENDING_REVIEW'),
    });
    await store.submit(zip, '1.2.0', { replacePending: true });
    expect(calls).toEqual(['cancelSubmission', 'upload', 'publish']);
  });

  it('carries on after an older version was rejected', async () => {
    const { store, calls } = fakeStore({
      ...live,
      submittedItemRevisionStatus: revision('1.1.0', 'REJECTED'),
    });
    await store.submit(zip, '1.2.0');
    expect(calls).toEqual(['upload', 'publish']);
  });

  it.each([
    ['this version was rejected', { submittedItemRevisionStatus: revision('1.2.0', 'REJECTED') }],
    ['a higher version is live', { publishedItemRevisionStatus: revision('1.10.0', 'PUBLISHED') }],
    ['the item is taken down', { ...live, takenDown: true }],
  ])('changes nothing when %s', async (_, status) => {
    const { store, calls } = fakeStore(status);
    await expect(store.submit(zip, '1.2.0', { replacePending: true })).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it.each(['IN_PROGRESS', 'UPLOAD_IN_PROGRESS'])('waits for a slow upload (%s)', async (state) => {
    const { store, calls } = fakeStore(
      { ...live },
      { uploadStates: [state, 'IN_PROGRESS', 'IN_PROGRESS', 'SUCCEEDED'] },
    );
    await store.submit(zip, '1.2.0');
    expect(calls).toEqual(['upload', 'publish']);
  });

  it.each([
    ['fails at once', { uploadStates: ['FAILED'] }],
    ['fails while processing', { uploadStates: ['IN_PROGRESS', 'FAILED'] }],
    ['never finishes', { uploadStates: ['IN_PROGRESS', ...Array(100).fill('IN_PROGRESS')] }],
    ['holds another version', { uploadedVersion: '1.0.0' }],
    ['is refused', { uploadError: 'Invalid version number' }],
  ])('never submits when the upload %s', async (_, behavior) => {
    const { store, calls } = fakeStore({ ...live }, behavior);
    await expect(store.submit(zip, '1.2.0')).rejects.toThrow();
    expect(calls).toEqual(['upload']);
  });

  it('fails when the store does not show this version as submitted', async () => {
    const { store } = fakeStore({ ...live }, { publishHasNoEffect: true });
    await expect(store.submit(zip, '1.2.0')).rejects.toThrow(/Timed out.*1\.2\.0/);
  });

  it('reports store warnings', async () => {
    const warnings = [{ reason: 'BROAD_HOSTS', description: 'Review may take longer' }];
    const { store } = fakeStore({ ...live }, { warnings });
    expect((await store.submit(zip, '1.2.0')).warnings).toEqual([
      'BROAD_HOSTS: Review may take longer',
    ]);
  });

  it("repeats the store's reason in errors, without the token", async () => {
    const { store } = fakeStore({ ...live }, { uploadError: 'Invalid version number' });
    const error = await store.submit(zip, '1.2.0').catch((e: Error) => e);
    expect(String(error)).toContain('Invalid version number');
    expect(String(error)).not.toContain('secret-token');
  });
});

describe('versions', () => {
  it('compares numbers, not text', () => {
    expect(compareVersions('1.10.0', '1.9.0')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.1')).toBeLessThan(0);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
  });

  it('only submits from a release tag', () => {
    expect(versionFromRef('tag', 'v1.2.0')).toBe('1.2.0');
    expect(() => versionFromRef('branch', 'v1.2.0')).toThrow();
    expect(() => versionFromRef('tag', 'v1.2.0-beta.1')).toThrow();
    expect(() => versionFromRef()).toThrow();
  });
});
