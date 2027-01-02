# AI Token Saver v1.1.1 Release Notes

## What's improved

### Easier, clearer updates for existing users
- **Update Center now detects install type** (Chrome/Edge store install vs unpacked/Developer mode) and shows the right instructions.
- **Step-by-step update guidance** is shown directly in the popup.
- **Open Extensions Page** button added for unpacked/manual updates.
- **Settings page now shows update status** (installed version, latest release, last checked, install type).
- **Update notifications are clearer** and explain the next action honestly.
- **No-release state is explicit** when the configured GitHub repository has no published release yet.

### Update safety (no fake auto-updates)
- Checks only the official configured GitHub Releases API: Nabinkdk7/AI-Token-Saver.
- Release ZIP downloads are verified with SHA-256 before being marked ready.
- Unpacked/manual installs are **never** silently replaced by extension code.
- Store installs update only through Chrome/Edge's official extension update flow.

## How to update

### If you installed from Chrome Web Store / Microsoft Edge Add-ons
1. Open the extension popup and click **Check for Updates**.
2. Click **Update Now** to ask the browser to check for the official store update.
3. Complete the browser update flow if an update is available.
4. Confirm the installed version in the popup after the browser finishes.

### If you installed manually (unpacked / Developer mode)
1. Open the extension popup and click **Check for Updates**.
2. Click **Download Latest ZIP** (official GitHub release ZIP, SHA-256 verified).
3. Extract the ZIP to a folder containing manifest.json.
4. Open chrome://extensions or edge://extensions (or click **Open Extensions Page**).
5. Replace the old AI Token Saver folder with the new extracted folder.
6. Click **Reload** for AI Token Saver and reload open AI tabs.
7. Confirm the installed version changed in the popup.

## Verification / quality
- Automated tests: 
pm test (172 passing).
- Build: 
pm run build (produces unpacked folder, ZIP, checksum, and GitHub repo assets).

## Notes
- No new permissions.
- No remote code execution, no backend, no accounts, no API keys.
- Prompt optimization remains local.
