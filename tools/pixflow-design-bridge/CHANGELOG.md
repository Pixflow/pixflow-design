# Pixflow Design Bridge changelog

## [Unreleased]

## [2.4.0]

### Changed

- Approve a new site once in the Pixflow Chrome extension. Previously paired sites can reconnect after a reload or Bridge restart. A changed domain needs its own approval.
- An active site checks for withdrawn WordPress access between licence renewals. Choose Reconnect to pair it again.
- Assistants can send related changes together through the Bricks tools while the canvas follows the build. Large style catalogues load separately from the initial request.
- Local provider skills and hooks are opt-in. Assistants get more focused instructions for file writes and discovering Bricks elements.

### Fixed

- Saved-page checks use the exact Bricks 2.5 draft revision, verify native tabs and wait for visible images to decode before measuring layout.
- Windows builds now refresh the bundled Chrome native host when its files or configuration change.

### Security

- Updated checks for site-specific Bridge requests and pairing credentials.
