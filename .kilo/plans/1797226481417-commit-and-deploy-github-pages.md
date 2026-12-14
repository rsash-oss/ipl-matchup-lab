# Commit Changes and Deploy to GitHub Pages

## Goal
Commit all current working-tree changes to `main`, push to `origin`, and publish the site to GitHub Pages from the `docs/` folder.

## Context
- Static site: `public/` is source of truth; `docs/` is a generated recursive copy for GitHub Pages (`npm run sync:docs`).
- No Pages workflow exists yet; `.github/workflows/refresh-data.yml` only refreshes data.
- Branch `main` is up to date with `origin/main`; there are many staged/unstaged changes plus untracked files.

## Preconditions
- `gh` CLI auth available (or use git push with credentials).
- Node ≥ 20 installed.

## Steps

1. **Verify before committing**
   - Run `npm test`.
   - Run `bash scripts/verify.sh` (syntax + tests + secret scan + docs/public parity).
   - If parity fails, run `npm run sync:docs`.

2. **Stage and commit**
   - `git add -A`
   - Review `git status` and `git diff --cached --stat`.
   - Commit with a concise message, e.g. `feat: rebuild static site (v2.0.0)`.
   - Do not commit secrets; verify `.gitignore` excludes `.cache/`, `node_modules/`.

3. **Push**
   - `git push origin main`.

4. **Enable GitHub Pages**
   - Option A (manual): Repo Settings → Pages → Source: "Deploy from a branch" → Branch `main` / folder `/docs`.
   - Option B (workflow): add `.github/workflows/pages.yml` using `actions/upload-pages-artifact` + `actions/deploy-pages` with `path: docs`, triggered on push to `main`. Requires Pages source set to "GitHub Actions".
   - Ensure `docs/` is committed and contains `index.html`.

5. **Validate deployment**
   - Wait for Pages build; open the published URL.
   - Smoke-check: tabs load, manifest fetches, default Kohli vs Bumrah view renders, service worker registers.

## Risks
- Large `docs/data/` shards increase repo size; ensure within GitHub Pages 1 GB limit.
- If Pages source set to `/docs` on `main`, the `refresh-data.yml` workflow's commits to `public/data docs` keep Pages in sync.
- Service worker cache version bump may require hard refresh for returning visitors.

## Validation
- `npm test` passes.
- `scripts/verify.sh` passes.
- GitHub Pages build succeeds; site loads without console errors.