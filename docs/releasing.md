# Releasing to the Chrome Web Store

Status: **set up** (December 5, 2026). A check-only run signed in and read 1.0.0 as published. 1.1.0
will be the first release through it.

Pushing a tag such as `v1.1.0` tests and builds that commit, waits for one approval, then submits
the zip to the Chrome Web Store. Once the store approves it, it goes live without another step.

## Decisions

| Question                       | Decision                                                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Go-live                        | Automatic when the store approves (`DEFAULT_PUBLISH`), to everyone. Percentage rollouts need over 10,000 weekly users. |
| Sign-in                        | Keyless: Workload Identity Federation from GitHub to a Google service account. No stored secret.                       |
| Approval                       | The store job pauses for one click from the maintainer.                                                                |
| Version                        | `packages/extension/package.json` is the source. The tag must match it.                                                |
| Trigger                        | Pushing a `vX.Y.Z` tag. CI drafts the GitHub release; the maintainer edits the notes.                                  |
| Another version in review      | Stop. Replacing it takes a manual run with **Replace pending** ticked.                                                 |
| Listing and permission changes | Shown in the run summary, to check before approving.                                                                   |

## Making a release

1. Set the version in `packages/extension/package.json`, run `npm install` to update the lockfile,
   and merge to `main`.
2. Tag that commit and push the tag: `git tag -a v1.1.0 -m "Cadenza 1.1.0"`, then
   `git push origin v1.1.0`.
3. When the run pauses, read its summary. Make any dashboard changes it lists, and try the zip
   from the draft release (at least "Updates" in `docs/testing.md`).
4. Edit the draft release notes. They are outward-facing, so the naming rule applies (PLAN §6).
5. Approve the run. GitHub drops a run that waits more than 30 days.
6. The store emails the publisher account when the review ends. It usually takes a few days, and
   can take a few weeks. CI doesn't wait for it.

## The workflow

`.github/workflows/release.yml`, started by a `v*` tag or by hand from a tag (Actions → Release →
Run workflow → pick the tag). Runs for the same tag wait for each other.

| Job             | What it does                                                                                                                                              | Access                                            |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `verify`        | The tag is exactly `vX.Y.Z`, matches the package version, is higher than the last release, and its commit is on `main`.                                   | Read                                              |
| `test`          | All of `ci.yml`, including e2e.                                                                                                                           | Read                                              |
| `build`         | Builds the zip without an npm cache, and checks its size, version and that it isn't a test build. Writes the approval summary.                            | Read                                              |
| `draft`         | Creates the draft GitHub release: zip, SHA-256, generated notes. On a re-run it replaces the zip and keeps edited notes. Stops if it's already published. | `contents: write`                                 |
| `store`         | **Waits for approval.** Checks the zip's SHA-256, signs in, and submits that same zip.                                                                    | `id-token: write`, environment `chrome-web-store` |
| `announce`      | Publishes the GitHub release once the store has accepted the submission.                                                                                  | `contents: write`                                 |
| `check-sign-in` | Only with **Check only** ticked, and then the only job: signs in with a read-only token and prints the store status.                                      | `id-token: write`, environment `chrome-web-store` |

The summary (`scripts/release.ts`) compares the built manifest with the one in the last release's
zip, and lists files in `store/` changed since that tag.

### The store step

`scripts/store.ts` uses Node's built-in `fetch` and store API v2. The store's docs gave v1 an end
date of October 15, 2026. WXT's bundled publisher also supports v2, but it would put the npm
dependency tree in the one job that can ship code to every user. This job never runs `npm ci`.

1. Read the status. Stop if the item is taken down, a higher version is live, or this version was
   rejected. If this version is already submitted or live, succeed and do nothing.
2. If another version is in review: stop, or cancel it when **Replace pending** is ticked.
3. Upload the zip, and wait while the store processes it.
4. Submit it to go live on approval. Store warnings go in the run summary.
5. Read the status again, and fail unless this version shows as submitted.

It refuses to submit from anything but a `vX.Y.Z` tag.

## Guarding the store access

- **Environment `chrome-web-store`:** the maintainer as required reviewer (self-review allowed),
  `v*` tags only, and no admin bypass.
- **Google trust condition:** this repository's numeric ID _and_ this environment. Pull requests,
  forks and other workflows can't get a token.
- **Tag rule:** only the maintainer can create, move or delete `v*` tags.
- **Actions** in `release.yml` are pinned to commit SHAs.

## One-time setup (maintainer)

Do these in order. GitHub creates a missing environment **without** protection the first time a
workflow names it, so the environment has to exist before Google trusts it.

### 1. GitHub

- **Settings → Environments → New environment**, named `chrome-web-store`:
  - Required reviewers: yourself. Leave "Prevent self-review" off.
  - Turn off "Allow administrators to bypass configured protection rules".
  - Deployment branches and tags: "Selected branches and tags", with the **tag** rule `v*`.
- **Settings → Rules → Rulesets → New tag ruleset**: active, target `v*`, with "Restrict
  creations", "Restrict updates" and "Restrict deletions" on. Put only the repository admin role in
  the bypass list.

### 2. Google Cloud

In [Cloud Shell](https://shell.cloud.google.com), with your own project ID on the first line. The
number in the condition is this repository's GitHub ID, which stays the same if it is renamed.

```bash
PROJECT_ID=your-project-id
gcloud config set project "$PROJECT_ID"
NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')
SA="store-release@$PROJECT_ID.iam.gserviceaccount.com"

gcloud services enable chromewebstore.googleapis.com iamcredentials.googleapis.com sts.googleapis.com
gcloud iam service-accounts create store-release --display-name="Store release"
gcloud iam workload-identity-pools create github --location=global
gcloud iam workload-identity-pools providers create-oidc cadenza \
  --location=global --workload-identity-pool=github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id' \
  --attribute-condition="assertion.repository_id == '1471813086' && assertion.environment == 'chrome-web-store'"
gcloud iam service-accounts add-iam-policy-binding "$SA" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/github/attribute.repository_id/1471813086"

echo "GCP_SERVICE_ACCOUNT=$SA"
echo "GCP_WORKLOAD_IDENTITY_PROVIDER=projects/$NUMBER/locations/global/workloadIdentityPools/github/providers/cadenza"
```

### 3. Chrome Web Store

In the Developer Dashboard, under **Account**, add the service account's email. A publisher can
have only one. Note the publisher ID on the same page, and the item ID of Cadenza.

### 4. Variables

In the `chrome-web-store` environment, add these as **variables**, not secrets. None is secret.

| Name                             | Value                         |
| -------------------------------- | ----------------------------- |
| `STORE_PUBLISHER_ID`             | From the dashboard            |
| `STORE_ITEM_ID`                  | From the dashboard            |
| `GCP_SERVICE_ACCOUNT`            | Printed by the commands above |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | Printed by the commands above |

### 5. Prove the sign-in

Google documents GitHub sign-in and store service accounts separately, not together, so check it
before any real release. Once `release.yml` is on `main`:

1. In the environment, add the **branch** rule `main`.
2. Actions → Release → Run workflow on `main`, with **Check only** ticked. Approve it.
3. The summary should say "Signed in to the store" and show the live version.
4. Remove the `main` rule again.

## Before 1.1.0

- The listing text for writing languages is in draft PR #12. Merge it only once 1.1.0 is live,
  because the website deploys as soon as it reaches `main`.
- Paste #12's listing description into the dashboard before you approve. Listing edits are part of
  the store's draft, so they should go out with the new version. Check that the dashboard shows
  them in the pending submission.
- In `docs/testing.md`, run "Updates" from 1.0.0 with English (UK) set: 1.1.0 moves that setting
  to the language picker.

## When something goes wrong

- **Bad version live:** use **Roll back** in the dashboard. It needs a new, higher version number
  but no review, and takes about a minute. It discards any version in review. The next release
  must be higher than the rollback's number.
- **Rejected by the store:** fix the listing and resubmit in the dashboard, or fix the code and
  release a new patch version. Don't reuse a tag.
- **Uploaded but not submitted:** submit the draft from the dashboard, then publish the GitHub
  release by hand. The store may refuse the same version a second time.
- **Visibility changed in the dashboard:** publish once by hand, or the API refuses to publish.

## Not included

Beta tags and a tester channel, releases from branches other than `main`, percentage rollouts,
signed (verified) uploads, other browser stores, and tracking the review after submission.

## Sources

- [Use the Chrome Web Store API](https://developer.chrome.com/docs/webstore/using-api)
- [Service accounts](https://developer.chrome.com/docs/webstore/service-accounts)
- [API v1 end date](https://developer.chrome.com/docs/webstore/api/v1.md.txt)
- [Review process](https://developer.chrome.com/docs/webstore/review-process)
- [Rollback](https://developer.chrome.com/docs/webstore/rollback)
- [Google sign-in action](https://github.com/google-github-actions/auth)
