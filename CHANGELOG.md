# Changelog

All notable user-facing changes to AI Token Saver are documented here.

## 1.1.1 - 2026-03-14

### Update experience (clearer and easier for existing users)
- Added install-type detection (Chrome/Edge store install vs unpacked/Developer mode) in the Update Center.
- Added step-by-step update instructions in the popup based on install type.
- Added an **Open Extensions Page** button for unpacked/manual updates.
- Added update status visibility in Settings (installed version, latest release, last checked, install type, status message).
- Improved update notifications to clearly explain what to do next (store update flow vs manual unpacked flow).
- Clarified "No GitHub release published" status so users are not shown a fake error when no release exists yet.
- Kept update checks honest: GitHub Releases are checked only for the configured official repository, downloads are SHA-256 verified, and unpacked installs are never auto-replaced.

### Safety / trust
- No new permissions. No remote code. No prompt data is sent during update checks.
- Existing optimization, validation, and privacy behavior unchanged.

## 1.1.0

- Initial public release with local prompt optimization, validation, dashboard/compare/settings pages, and GitHub release update checks.
