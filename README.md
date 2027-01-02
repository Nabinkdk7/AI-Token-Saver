# AI Token Saver

**Write Less. Save Tokens. Keep Meaning.**

AI Token Saver is a Manifest V3 browser extension for **Google Chrome** and **Microsoft Edge** that helps you reduce unnecessary tokens in AI prompts **locally in your browser** while preserving meaning, code, URLs, numbers, names, and structure.

- **Latest version:** `1.1.0`
- **Official GitHub repository:** `https://github.com/Nabinkdk7/AI-Token-Saver`
- **Official releases:** `https://github.com/Nabinkdk7/AI-Token-Saver/releases`

> The update checker is preconfigured for `Nabinkdk7/AI-Token-Saver` in `src/core/updateManager.js` (`GITHUB_OWNER`, `GITHUB_REPO`). Update checks query GitHub Releases for that repository and need a published GitHub Release containing `AI-Token-Saver.zip` (and ideally `AI-Token-Saver.zip.sha256`); until a release exists there, checks will honestly report that no release was found.

## What AI Token Saver does

- Optimizes prompts locally (no backend, no account, no API keys, no remote JavaScript, no `eval`).
- Supports **Automatic**, **Manual**, and **Both** optimization modes, plus a persistent master ON/OFF switch and truthful toolbar icon/badge states.
- **Content-aware safety:** classifies prose, fenced and indented code, inline code, JSON, technical configs, stack traces, error logs, URLs, and quoted strings. Protected technical spans are kept **verbatim by default**.
- **Transparent rules** (`AI.PromptOptimizer.RULES`):
  - collapses runs of spaces/tabs in plain prose (never inside protected segments);
  - removes redundant sentence openers (e.g. "Note that", "In my opinion", "Please note");
  - removes discourse filler words (`just`, `actually`, `basically`, `really`, `very`, etc.) and speaker-framing hedges (`I think that`, `in my opinion`) outside protected spans;
  - removes exact duplicate instructions (ignoring case/punctuation) while always keeping one copy.
  - Never removes negations (`not`, `never`, `no`), modal verbs (`can`, `should`, `must`), `important`, or uncertainty words like `maybe`/`perhaps`.
- **Semantic and constraint validation:** `ValidationEngine` checks preserved constraint/negation markers, format keywords and numeric limits, code/inline code/URLs/quotes/numbers, JSON/config/stack-trace blocks, Devanagari (Nepali) characters, and content words.
- **Safe fallback:** if validation fails, the candidate is empty, or the offline token estimate shows no token saving (`savedTokens <= 0`), the exact original prompt is kept (`validation-failed`, `no-change`, or `no-token-savings`).
- **Explanation panel** everywhere optimization is offered (in-page suggestion widget, manual comparison overlay, post-apply bar, popup manual box, Comparison page): shows what was removed, what was preserved, why (which rules ran), estimated token reduction, and safety validation status.
- **User controls:** Accept / Approve, Reject, Restore original, Copy original, and Copy optimized. Nothing is auto-sent or silently overwritten; copy actions never record events. Aggregate stats are recorded only on Apply/Approve, explicit Record click, or popup Copy result (once per changed result). Prompt text is stored only if `Store prompt text in history` is explicitly enabled.
- **Honest offline token measurement:** original, optimized, saved tokens, and reduction % come from a local heuristic estimator with provider-specific adjustments (`TokenEstimator` / `localTokenizer`). Results are labeled **Offline estimate** / approximate offline estimates — they are **not** official model tokenizer counts or billing figures, and savings of `0` (or negative) are reported truthfully.
- **Before / after behavior testing** (Comparison page):
  1. Local checks for preserved constraints/requirements, output format instructions, technical terms/URLs/numbers, code, and error-log fields.
  2. A controlled **same-model / same-settings** manual protocol (identical model snapshot, temperature, top_p, system prompt, seed where supported, fresh sessions, repeated runs).
  3. Optional pasted-response comparison (vocabulary overlap, length, structure/format differences, numbers). Processed locally on the page; never uploaded.
- Includes a Dashboard, Settings page, Comparison page, and Update Center, with dark and light themes.

## Limitations (please read)

- **Semantic preservation is heuristic, not a proof.** Local checks reduce accidental loss of constraints, numbers, formats, and technical content, but no automated rule can guarantee perfect semantic equivalence for every phrasing. That is why the original is kept on any failed check and why you always review before applying.
- **Different prompts can yield different responses** from an AI model — and the same prompt can yield different responses on different runs. Similar wording or structure between two responses never proves identical model behavior. Use the controlled protocol and repeated runs, and judge task outcomes yourself.
- **Token counts are offline estimates.** Provider-specific local heuristics adjust for features like code fences, URLs, or quotes, but they are not OpenAI/Anthropic/Google/DeepSeek tokenizer runs. Real provider tokenization can differ from these estimates.
- **Logs, code, JSON and configs are never rewritten by default.** Optional log compression (below) is off by default.

## Optional log compression (opt-in, off by default)

- Setting: `compressLogs` (Settings page > Behavior, or the popup toggle "Compress plain log spacing").
- Default is **OFF**: log lines and stack traces are protected verbatim like code.
- Even when **ON**, it only collapses runs of spaces/tabs **outside quotes on plain non-stack log lines** (leading indentation is preserved).
- It **never** removes or alters timestamps, error codes, file paths, line numbers, stack frames, exception/trace headers, or quoted strings. `ValidationEngine` verifies log fields and non-whitespace content are preserved; otherwise the original prompt is kept.

## Supported browsers

- Google Chrome (Manifest V3)
- Microsoft Edge (Manifest V3)

## Supported AI platforms (dedicated adapters)

Auto-integrated on these exact HTTPS hosts:

- ChatGPT: `https://chatgpt.com/*`
- Claude: `https://claude.ai/*`
- Google Gemini: `https://gemini.google.com/*`
- Google AI Studio: `https://aistudio.google.com/*`
- DeepSeek chat: `https://chat.deepseek.com/*` (`www.deepseek.com` is labeled/manual-only, not auto-injected)
- Microsoft Copilot: `https://copilot.microsoft.com/*`
- Perplexity: `https://perplexity.ai/*` and `https://www.perplexity.ai/*`

On other websites, the extension does not auto-inject prompt optimization. The popup still offers manual paste -> optimize -> copy, and an explicit-click read-only page scan.

## Installation instructions

### Install from the GitHub release ZIP (manual/unpacked)

1. Download `AI-Token-Saver.zip` from the latest GitHub Release.
2. Verify the SHA-256 checksum (published as `AI-Token-Saver.zip.sha256` / in release notes).
3. Extract the ZIP to a permanent folder.
4. Confirm the extracted folder contains `manifest.json` at its top level.
5. Open the extensions page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
6. Enable **Developer mode**.
7. Click **Load unpacked**.
8. Select the extracted folder that contains `manifest.json`.
9. Reload any already-open AI tabs after install/update.

### Install from source (development)

```bash
cd ai-token-saver
npm test
npm run build
```

Then load `ai-token-saver/dist/ai-token-saver/` (or the extracted ZIP) as an unpacked extension.

## Update instructions

AI Token Saver includes a built-in **Update Center** (popup + Settings page status) and checks the official GitHub Releases API for the configured repository.

### How update checks work

- Checks on browser startup.
- Checks periodically (rate-limited; default every 6 hours via alarm).
- Checks when the popup opens (rate-limited). You can also force a check from the popup or Settings page.
- Uses the official GitHub API endpoint: https://api.github.com/repos/<OWNER>/<REPO>/releases/latest
- Compares versions using semantic versioning.
- Caches the last successful check and does not repeatedly notify for the same release.
- If no GitHub Release is published yet, the extension reports that clearly (it does not fake an update).

### If a new version is available

The extension can:
- Show a browser notification (clicking it opens the official release page).
- Show an UPD badge when there is room (core ON/OFF/! tab-state badges keep priority).
- Show Update Center details: installed version, latest version, install type, status, release notes, last checked time.
- Show step-by-step update instructions based on install type (store vs unpacked/manual).

### Store-installed extensions (Chrome Web Store / Edge Add-ons)

- Use the browser's official extension update mechanism.
- The **Update Now** button runs a browser update check (chrome.runtime.requestUpdateCheck) when supported.
- The extension will **not** claim an update is installed until the browser confirms the installed version.
- If the GitHub release is newer than the store listing, the extension explains that store installs must wait for the browser/store rollout.

### Manual/unpacked installs

- Click **Download Latest ZIP** in the Update Center.
- The extension downloads the official release ZIP from the configured GitHub repository and verifies its SHA-256 checksum.
- After verification, the ZIP is saved to your computer.
- Manual install is still required (browser security prevents silent self-replacement):
  1. Extract the downloaded ZIP.
  2. Replace the old extension folder with the extracted folder (the folder containing manifest.json).
  3. Open chrome://extensions / edge://extensions (the popup has an **Open Extensions Page** button).
  4. Click **Reload** for AI Token Saver.
  5. Reload open AI tabs.
- The version is considered updated only after the browser loads the new version (confirm in the Update Center).

## Privacy information

- **Local-only processing:** prompt optimization/token estimation runs locally in the extension.
- **No account, no backend, no prompt upload:** the extension does not send your prompts to a developer server.
- **No prompt logging:** prompt text is not logged to the console.
- **Storage:** settings and aggregate optimization events are stored in `chrome.storage.local`.
- **Prompt text in history:** off by default. If enabled by the user (`Store prompt text in history`), prompt text is stored locally only.
- **Update checks:** the extension contacts the configured official GitHub Releases API to check version metadata. No prompt content is sent.
- **Downloads:** release ZIP downloads are user-initiated and verified by SHA-256 before being marked download-ready.

## Permissions (why they are needed)

- `storage`: save settings, stats, and update-check cache locally.
- `activeTab`: read active tab URL/status and run explicit user-click page scan actions.
- `scripting`: inject the explicit-click read-only page scan function only when requested by the user.
- `notifications`: show update-available notifications.
- `alarms`: schedule periodic update checks.
- `downloads`: save a verified release ZIP when the user clicks Download Latest ZIP.
- Host permissions:
  - Supported AI sites (content scripts / integration only on those sites).
  - `https://api.github.com/*`, `https://github.com/*`, `https://objects.githubusercontent.com/*`, `https://release-assets.githubusercontent.com/*` for official GitHub release checks/download verification only.

## Release / GitHub publishing

### Public repository structure (as requested)

The public GitHub repository should contain only:

```text
AI-Token-Saver/
├── AI-Token-Saver.zip
└── README.md
```

`dist/github-repo/` is generated in this shape by the build.

### Build release artifacts

```bash
npm test
npm run build
```

Build outputs:
- `dist/ai-token-saver/` (unpacked extension)
- `dist/ai-token-saver-<version>.zip` (versioned archive)
- `dist/AI-Token-Saver.zip` (stable GitHub release asset name)
- `dist/AI-Token-Saver.zip.sha256` (SHA-256 checksum)
- `dist/RELEASE-NOTES.md` (release notes template with checksum)
- `dist/github-repo/AI-Token-Saver.zip` + `dist/github-repo/README.md` (public repo shape)

### Publish a GitHub release

1. Confirm `GITHUB_OWNER` (`Nabinkdk7`) in `src/core/updateManager.js` and fallback in `src/background/background.js`.
2. Update `manifest.json` and `package.json` versions.
3. Run tests and build.
4. Create a GitHub Release tag like `v1.1.0`.
5. Upload `dist/AI-Token-Saver.zip` and `dist/AI-Token-Saver.zip.sha256`.
6. Paste checksum/release notes.
7. Update the repository root `AI-Token-Saver.zip` and `README.md` to match the latest release.

## Development

```bash
npm test
npm run build
```

## License

See [LICENSE](LICENSE).

