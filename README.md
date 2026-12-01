# Animator

A CS 61A drawing app written in [Gleam](https://gleam.run) and [Lustre](https://lustre.build). You write (or sketch) a small `draw` program; the app animates line art on a canvas, then lets you paint closed regions, erase strokes, and keep a library of drawings in the browser.

**Live site:** [https://Noahguu.github.io/CS61A-Art-Drawing-App/](https://Noahguu.github.io/CS61A-Art-Drawing-App/)

## Features

- Shape / speed controls for animated path reveal (forward and reverse)
- Drawing language with points, lines, paths, plus **Circle** and **Bezier** shapes
- Drag-to-draw **Line / Circle / Curve** tools that insert `Path(...)` into source after the reveal finishes
- **Erase stroke** tool to remove a nearby `Path(...)` from the code
- Colour **palette** and flood-fill painting (including background), unlock after the animation completes
- Library of named drawings persisted in `localStorage` (source + fills), with staggered fill replay on load

Phase 3 extension notes live in [`extension.txt`](extension.txt).

## Requirements

- [Gleam](https://gleam.run/getting-started/) `>= 1.14` (see `gleam.toml`)
- Node.js (used by `gleam dev` / `gleam dev publish` for the local server and esbuild bundle)

## Develop locally

```bash
gleam deps download   # first time / after dependency changes
gleam build           # optional; gleam dev also rebuilds on save
gleam dev             # http://localhost:8000 — rebuilds when src/ changes
```

Use another port if 8000 is taken: `gleam dev 8001`.

Editable source is under `src/` (especially `app.gleam`). The root `index.html` loads the unbundled build from `build/dev/javascript/animator/app.mjs` during development.

## Tests

```bash
gleam test -- q1      # one question’s tests (keep this compiling)
gleam test            # everything in test/
gleam test -- score   # points summary
```

Do not edit files under `test/`; Gradescope uses its own copy.

## Publish a deployable build

```bash
gleam dev publish
```

This writes a minified single-file bundle to **`public/`**:

| File | Role |
|------|------|
| `public/index.html` | Loads `./app.mjs` |
| `public/animator.css` | Styles |
| `public/app.mjs` | Bundled + minified app (not meant to be hand-edited) |

`public/` is gitignored. For this repo’s GitHub Pages setup, copy those three files into **`docs/`** (which *is* committed) after publishing:

```bash
gleam dev publish
cp public/index.html public/animator.css public/app.mjs docs/
```

## Deploy (GitHub Pages)

1. Push the updated `docs/` folder to the default branch.
2. In the repo **Settings → Pages**, serve from the branch that holds `docs/` with the **/docs** folder selected.
3. Set `public_url` in `src/app.gleam` to the exact Pages URL (trailing slash, no typos), then rebuild/publish if you need that constant in a new bundle.

Current `public_url`:

```text
https://Noahguu.github.io/CS61A-Art-Drawing-App/
```

Pages can take a few minutes after the first enable or a bad URL fix. The deployment autograder fetches that URL and checks that the live page includes the app controls.

## Project layout (short)

| Path | Purpose |
|------|---------|
| `src/` | App, parser, render, canvas FFI, persistence |
| `dev/` | Local server and `gleam dev publish` |
| `docs/` | Files served by GitHub Pages |
| `public/` | Local publish output (gitignored) |
| `test/` | Course tests / autograders (do not modify) |
| `animator.css` / `index.html` | Dev entry assets |

## License / course context

Built as a UC Berkeley CS 61A Animator project submission. Core evaluator work in `evaluator.gleam` is intended as student-owned course work.
