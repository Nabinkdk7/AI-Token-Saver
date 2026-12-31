# AI Token Saver

**Write Less. Save Tokens. Keep Meaning.**

AI Token Saver is a Manifest V3 browser extension for **Google Chrome** and **Microsoft Edge** that helps you reduce unnecessary tokens in AI prompts **locally in your browser** while preserving meaning, code, URLs, numbers, names, and structure.

- **Latest version:** `1.1.0`
- **Official GitHub repository:** `https://github.com/YOUR_GITHUB_USERNAME/AI-Token-Saver`
- **Official releases:** `https://github.com/YOUR_GITHUB_USERNAME/AI-Token-Saver/releases`

> Replace `YOUR_GITHUB_USERNAME` with the real GitHub owner before publishing. The extension's update checker uses the same configurable owner/repo values in `src/core/updateManager.js`.

## What AI Token Saver does

- Optimizes prompts locally (no backend, no account, no API keys).
- Preserves meaning and protects code blocks, inline code, URLs, numbers, quoted strings, names, and important structure.
- Supports **Automatic**, **Manual**, and **Both** optimization modes.
- Shows a before/after comparison and approximate offline token savings estimate.
- Lets you apply, reject, or restore the original prompt.
- Includes a Dashboard, Settings page, Comparison page, and Update Center.
- Uses a persistent master ON/OFF switch and truthful toolbar icon/badge states.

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

AI Token Saver includes a built-in **Update Center** (popup) and checks the official GitHub Releases API for the configured repository.

### How update checks work

- Checks on browser startup.
- Checks periodically (rate-limited; default every 6 hours via alarm).
- Checks when the popup opens (rate-limited).
- Uses the official GitHub API endpoint: `https://api.github.com/repos/<OWNER>/<REPO>/releases/latest`
- Compares versions using semantic versioning.
- Caches the last successful check and does not repeatedly notify for the same release.

### If a new version is available

The extension can:
- Show a browser notification.
- Show an `UPD` badge when there is room (core ON/OFF/! tab-state badges keep priority).
- Show Update Center details: installed version, latest version, status, release notes, last checked time.

### Store-installed extensions (Chrome Web Store / Edge Add-ons)

- Use the browser's official extension update mechanism.
- The **Update Now** button runs a browser update check (`chrome.runtime.requestUpdateCheck`) when supported.
- The extension will **not** claim an update is installed until the browser confirms the installed version.
- You can also open the official GitHub release page for release notes.

### Manual/unpacked installs

- Click **Download Latest ZIP** in the Update Center.
- The extension downloads the official release ZIP from the configured GitHub repository and verifies its SHA-256 checksum.
- After verification, the ZIP is saved to your computer.
- Manual install is still required (browser security prevents silent self-replacement):
  1. Extract the downloaded ZIP.
  2. Replace the old extension folder with the extracted folder.
  3. Open `chrome://extensions` / `edge://extensions`.
  4. Click **Reload** for AI Token Saver.
  5. Reload open AI tabs.
- The version is considered updated only after the browser loads the new version.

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

1. Set `GITHUB_OWNER` in `src/core/updateManager.js`.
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
