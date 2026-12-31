# ADR-0034: The public home page is the page with the train, its build is in the repo

- Status: accepted
- Date: 2026-12-30
- Machine/author: naezo (lead), “move the landing page over”, naezo 30.12
- Task: deputy-kiu.34

## Context

naezo made the landing page as a separate project: a night train in WebGL rides on scroll and stops where Deputy
decides. It is TypeScript on `three`, 20 MB of images and a Vite build. We have a server without a build and exactly
three dependencies (ADR-0003), and the pages are functions “data → HTML”.

## Options

1. Build on the Sprite at deploy. This adds a build step and a second `npm ci` where nothing is built today.
2. Separate static hosting. A second address, while live data and `/try` need our server.
3. Build at the developer's and keep the finished files in the repo next to the page code.

## Decision

Option 3.

- `landing/` is the page source: its own `package.json`, `npm run build`. We take only what the home page needs; we do
  not move the other pages of that project, ours are the real ones.
- `src/deputy/pages/landing/` is the build and the images. We do not edit it by hand. `provision.sh` carries the folder
  together with `src`.
- `landing/index.html` after the build is a template with marks like `<!-- @nights -->`. `homePage` replaces them with
  live data: the link to a public night, the five `/try` calls, the list of nights, the comparison tables, the video.
- `GET /landing/<path>`: only on the public port and only files from this folder, the list is read at start, the rest is
  `404`. Scripts, styles and JSON are served compressed.
- The invented bakery night on the page is labeled as invented. Everything else the page claims about Deputy is true:
  the five calls are the same as in `/try`, the numbers come from `results.json`.
- Without WebGL and with `prefers-reduced-motion` the page shows images and the same text.

## Consequences

- Dependencies of `landing/` only, not installed on the Sprite: `vite`, `three`, `@types/three`, `@jsquash/webp`. The
  app still has three.
- The repo is 21 MB larger, the first deploy is longer.
- The build may lag behind the source. A test checks that all files the template refers to are there; rebuilding is up
  to whoever edits `landing/`.
- The linter and the duplicate and dead code search do not check the build and the ride source; its `npm run build`
  checks the types of `landing/`.
- Affected: `contracts/web.md`, `deps.allow`, `.longhaul/verify.toml`. Code: deputy-kiu.35 and deputy-kiu.36.
