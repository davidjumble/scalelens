# Scalelens

[![CI](https://github.com/davidjumble/scalelens/actions/workflows/ci.yml/badge.svg)](https://github.com/davidjumble/scalelens/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/davidjumble/scalelens)](https://github.com/davidjumble/scalelens/releases/latest)

See how your backend code behaves from 10 to 10,000 messages, while you write it.

> **⬇️ Try it now, no build needed:** download the `.vsix` file from the [latest release](https://github.com/davidjumble/scalelens/releases/latest), then in VS Code go to **Extensions → `…` menu → Install from VSIX…** and pick it.
> Scalelens isn't on the VS Code Marketplace yet, so this is how to install it. Version 0.1.0 includes the first three rules; the rest are [coming soon](#rules).

Scalelens is a VS Code extension that tints lines of TypeScript/JavaScript by how close they are to breaking under load: 🔵 great · 🟢 good · 🟡 worse · 🟠 really worse · 🔴 very bad. Change the load in the status bar and watch the file re-colour.

<!-- TODO: record a GIF (media/demo.gif) -->

It currently understands AWS Lambda + SQS handlers making HTTP calls with `axios`, `fetch` or `got`, including clients wrapped in a class (`this.http.get(...)`).

## Try it

### Option 1: install the .vsix (no build needed)
1. Go to the [latest release](https://github.com/davidjumble/scalelens/releases/latest) and download `scalelens-x.y.z.vsix` from its **Assets**.
2. In VS Code: **Extensions** view → `…` menu → **Install from VSIX…** → pick the file.
   Or from a terminal: `code --install-extension scalelens-0.1.0.vsix`
3. Reload the window if VS Code asks, then open any Lambda handler, or `examples/order-sync-handler.ts` from this repo: an SQS handler with a client class (its own axios instance, no timeout), `fetch` without a signal, `Promise.all` over `.map` and over an array pushed in a loop, a `forEach(async ...)` fire-and-forget, and no `batchItemFailures`.

### Option 2: run from source
Requirements: Node 22+, VS Code 1.90+.
```bash
npm install
npm run build
code .
```
Press **F5**. A second VS Code window (the Extension Development Host) opens with Scalelens loaded. Open `examples/order-sync-handler.ts` in that window.

### Updating and uninstalling
Extensions installed from a `.vsix` don't update automatically. To update, download the newer `.vsix` from [Releases](https://github.com/davidjumble/scalelens/releases) and install it the same way; it replaces the old version. To remove Scalelens, uninstall it from the **Extensions** view like any other extension.

## Using it
- **Change the load:** click `Scalelens: 100 msgs` in the status bar and pick 10 / 100 / 1,000 / 10,000.
- **See why a line is hot:** hover over it.
- **Toggle the heat map:** Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`) → `Scalelens: Toggle heat map`.
- **Set your real limits:** `Scalelens: Open config` creates `scalelens.config.json`.

Only lines with a finding are tinted. Each level also has its own gutter shape (circle, half circle, triangle, diamond, cross), so meaning doesn't rely on colour alone.

## Rules
| Rule | Catches |
|---|---|
| `unbounded-fanout` | `Promise.all` over `.map` of HTTP calls (or over an array `push`ed in a loop), and `forEach(async ...)` fire-and-forget, with no concurrency limit |
| `http-no-timeout` | HTTP calls without a timeout |
| `sqs-no-partial-batch` | SQS handlers that don't return `batchItemFailures` |
| `swallowed-throttle` | `catch` blocks that hide 429s/5xx as normal values *(coming soon)* |
| `unreachable-status-check` | Checking `response.status >= 400` after axios, which throws first *(coming soon)* |
| `in-handler-retry` | Retry loops inside a queue consumer, especially without backoff *(coming soon)* |

Code that does the right thing (a concurrency limiter, a timeout, `batchItemFailures`) is tinted blue, so you can see what good looks like.

## Configuration

`scalelens.config.json` in the workspace root. All fields are optional; these are the defaults:

```json
{
  "loadLevels": [10, 100, 1000, 10000],
  "defaultLoad": 100,
  "downstream": { "rateLimitRps": 100, "p99LatencyMs": 300 },
  "lambda": { "timeoutMs": 30000 },
  "defaultHttpTimeoutMs": 5000
}
```

| Field | Meaning |
|---|---|
| `loadLevels` | Loads offered in the status bar picker (messages per Lambda invocation, i.e. SQS batch size) |
| `defaultLoad` | Load used until you pick one |
| `downstream.rateLimitRps` | Requests per second the service you call allows |
| `downstream.p99LatencyMs` | Its p99 latency |
| `lambda.timeoutMs` | Your Lambda timeout |
| `defaultHttpTimeoutMs` | Timeout suggested by quick fixes |

If the file is invalid you get one warning and the defaults are used.

VS Code settings override the file:

| Setting | Default | |
|---|---|---|
| `scalelens.enabled` | `true` | Turn analysis on/off |
| `scalelens.heatMap` | `true` | Line tints (diagnostics stay on) |
| `scalelens.palette` | `"default"` | `"colorblind"` uses the Okabe-Ito palette |
| `scalelens.load` | unset | Force a load, overriding the status bar picker |
| `scalelens.loadLevels`, `scalelens.downstream.rateLimitRps`, `scalelens.downstream.p99LatencyMs`, `scalelens.lambda.timeoutMs`, `scalelens.defaultHttpTimeoutMs` | unset | Override the matching config field |

Diagnostics: 🔴 very bad → error, 🟠 really worse → warning, 🟡 worse → info. Great/good lines only get a tint.

## Testing
```bash
npm test           # unit tests for src/core
npm run test:watch
npm run test:e2e   # extension tests in a real VS Code (downloads it on first run)
```

Logs go to **Output → Scalelens**.

## Packaging and releases
```bash
npm run package   # produces scalelens-x.y.z.vsix locally
```
To publish a release: bump `version` in `package.json`, commit, then tag and push:
```bash
git tag v0.1.0 && git push origin v0.1.0
```
GitHub Actions runs the tests, builds the `.vsix` and attaches it to a GitHub Release. The tag must match the `package.json` version.

CI also runs typecheck, build, unit tests and the VS Code e2e tests on every push and pull request (Ubuntu under `xvfb-run -a`, and macOS).

## How it works
`src/core` parses each file with the TypeScript compiler API (syntax only), finds functions that make network calls, runs the rules, and scores each finding as `demand / limit` at the selected load. `src/editor` turns findings into diagnostics, line tints and hovers. `core` has no VS Code dependency.

## Limitations
Heuristic, single-file analysis. It flags patterns, not proven bugs. The numbers are estimates based on your config, not measurements. Use k6/Gatling and real observability to confirm.

## Licence
MIT
