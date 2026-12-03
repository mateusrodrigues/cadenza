import { describe, expect, it } from 'vitest';
import { checkManifest, checkTag, type Manifest, summary } from './release';

const manifest: Manifest = {
  version: '1.1.0',
  permissions: ['storage'],
  optional_host_permissions: ['https://*/*'],
  content_scripts: [{ matches: ['<all_urls>'] }],
};

describe('release tags', () => {
  it('accepts a higher version that matches the package', () => {
    expect(() => checkTag('v1.1.0', '1.1.0', 'v1.0.0')).not.toThrow();
    expect(() => checkTag('v1.10.0', '1.10.0', 'v1.9.9')).not.toThrow();
    expect(() => checkTag('v2.0.0', '2.0.0', 'v1.9.9')).not.toThrow();
    expect(() => checkTag('v1.0.0', '1.0.0')).not.toThrow();
  });

  it.each([
    ['v1.1.0', '1.0.0', 'v1.0.0', /package\.json says 1\.0\.0/],
    ['v1.0.0', '1.0.0', 'v1.0.0', /already released/],
    ['v1.9.0', '1.9.0', 'v1.10.0', /lower than/],
    ['v1.1.0-beta.1', '1.1.0-beta.1', 'v1.0.0', /not a release tag/],
    ['v1.1', '1.1', 'v1.0.0', /not a release tag/],
    ['v1.01.0', '1.01.0', 'v1.0.0', /not a release tag/],
    ['v1.0.70000', '1.0.70000', 'v1.0.0', /not a release tag/],
  ])('refuses %s with package %s after %s', (tag, version, last, message) => {
    expect(() => checkTag(tag, version, last)).toThrow(message);
  });
});

describe('the built manifest', () => {
  it('must be this version and not a test build', () => {
    expect(() => checkManifest(manifest, 'v1.1.0')).not.toThrow();
    expect(() => checkManifest(manifest, 'v1.2.0')).toThrow(/holds version 1\.1\.0/);
    const e2e = { ...manifest, host_permissions: ['http://127.0.0.1:4600/*'] };
    expect(() => checkManifest(e2e, 'v1.1.0')).toThrow(/test build/);
  });
});

describe('the approval summary', () => {
  const release = (last: Manifest, changedStoreFiles: string[] = []) =>
    summary({
      tag: 'v1.1.0',
      sha256: 'abc123',
      manifest,
      last: { tag: 'v1.0.0', manifest: last, changedStoreFiles },
    });

  it('says when nothing needs the dashboard', () => {
    const text = release(manifest);
    expect(text.match(/No changes\./g)).toHaveLength(2);
    expect(text).toContain('abc123');
    expect(text).not.toContain('Chrome may turn Cadenza off');
  });

  it('warns that new required access can disable the extension', () => {
    const text = release({ ...manifest, permissions: ['tabs'] });
    expect(text).toContain('Permission **added**: `storage`');
    expect(text).toContain('Permission removed: `tabs`');
    expect(text).toContain('Chrome may turn Cadenza off');
  });

  it('lists new optional access without that warning', () => {
    const text = release({ ...manifest, optional_host_permissions: [] });
    expect(text).toContain('Optional host permission **added**: `https://*/*`');
    expect(text).not.toContain('Chrome may turn Cadenza off');
  });

  it('lists changed store files', () => {
    expect(release(manifest, ['store/listing.md'])).toContain('- `store/listing.md`');
  });

  it('works without an earlier release', () => {
    expect(summary({ tag: 'v1.1.0', sha256: 'abc123', manifest })).toContain('no earlier release');
  });
});
