# Releasing `@sijecorp/commenter`

Only `packages/sdk` is published, as the public npm package `@sijecorp/commenter`. Every other workspace package is private and
changesets never versions it (`.changeset/config.json`). Versions stay `0.x` until the pilot is over.

## Flow

1. A PR that changes the SDK adds a changeset: `pnpm changeset`, pick `@sijecorp/commenter`, choose the bump (before 1.0 a
   breaking change is a `minor`), write one line. Commit the `.changeset/*.md` file with the PR.
2. Merging to `main` runs `.github/workflows/release.yml`, which opens or updates the PR "chore: release @sijecorp/commenter"
   (version bump + `packages/sdk/CHANGELOG.md`).
3. Merging that PR runs `release.yml` again. The version in `packages/sdk/package.json` is not on npm yet, so it:
   - builds with the repo variable `COMMENTER_API_URL` baked in as the default `apiUrl` and checks the URL is in the bundle;
   - packs, then `npm publish --provenance` through npm trusted publishing (GitHub OIDC; no npm token exists anywhere). The
     publish job installs no dependencies;
   - purges jsDelivr for `@sijecorp/commenter@<major>/dist/commenter.js` and the exact version;
   - creates the GitHub release `v<version>` with the production `<script>` snippet (exact version, `sha384` SRI, `crossorigin`).
4. Production hosts: paste the snippet from the release into the client's `index.html` (set `project`). dev/test/demo hosts on
   the `@<major>` alias get the new version without a change (the alias cache can lag a week).

The first release (0.1.0) needs no changeset: that version is already in `package.json`, so the first push to `main` after the
one-time setup publishes it.

## One-time setup (a human)

1. npm organization `sijecorp`: require 2FA for every member; at most two members can publish.
2. Package + trusted publisher. npm accepts a trusted publisher only for a package that already exists, so an org owner
   publishes an empty placeholder once (interactive login with 2FA; log out afterwards, create no token):

   ```sh
   mkdir /tmp/commenter-placeholder && cd /tmp/commenter-placeholder
   echo '{ "name": "@sijecorp/commenter", "version": "0.0.0", "description": "placeholder" }' > package.json
   npm publish --access public
   npm deprecate @sijecorp/commenter@0.0.0 "placeholder, use 0.1.0 or later"
   ```

   Then add the trusted publisher: npmjs.com → package settings → Trusted publishing → GitHub Actions, this repository,
   workflow `release.yml`, no environment (or `npm trust github @sijecorp/commenter --repo <owner>/<repo> --file release.yml`,
   npm 11.10+). In the same settings choose "Require two-factor authentication and disallow tokens".
3. GitHub repository:
   - Settings → Variables → Actions: `COMMENTER_API_URL` = the production API origin. The release build fails without it.
   - Settings → Actions → General: allow GitHub Actions to create pull requests (changesets opens the version PR with
     `GITHUB_TOKEN`). PRs opened that way do not trigger CI; CI runs again on `main` after the merge.
   - Branch protection on `main` requiring the `CI` check: `release.yml` does not run the tests again.
   - npm accepts `--provenance` only from a public repository, and `repository.url` in `packages/sdk/package.json` must be this
     repository. While the repository is private, either make it public before the first release or drop `--provenance` in
     `release.yml` and `provenance` in `publishConfig` (trusted publishing itself works from a private repository).

## Incident response

1. `npm deprecate @sijecorp/commenter@<bad> "<reason>"`.
2. Republish the last good code as a new patch: revert on `main` with a `patch` changeset, merge, merge the release PR. CI
   publishes it and purges jsDelivr. A manual purge if needed:
   `curl https://purge.jsdelivr.net/npm/@sijecorp/commenter@<major>/dist/commenter.js`.
3. The `@<major>` alias can keep serving the bad version on dev/test/demo hosts for a week or more after the purge. When it is
   urgent, removing the script tag from the client's `index.html` is the fastest block. Production hosts are pinned to an exact
   version with SRI and are not affected.
4. If the publishing path itself is suspect: `npm trust list @sijecorp/commenter`, `npm trust revoke --id <id>`, and review the
   npm org members.
