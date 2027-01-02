# Changelog

## 0.2.0

- Check the files that will be uploaded with `shotseal verify --to fastlane` or `shotseal verify --to eas`. Previously, the CLI accepted `--to` but only checked the proof.
- Detect missing or changed images, extra PNG or JPEG files in the fastlane directory, and EAS screenshot lists that differ in locale, display type or order.
- Use `--dir` with `--to` for custom export paths. Verification leaves the files untouched. Plain `shotseal verify` keeps checking the approved proof alone.

## 0.1.1

- README: says up front what shotseal is, shows the review page, answers common questions, names the compared tools in the heading, gives the sources for the eas-cli version, and adds upper-case text as a cause of failure. An npm badge. Build time now covers small apps, and the licence line names the other tools shotseal is not affiliated with.
- The skill gives the same build time as the README.
- New description and more keywords in `package.json`.
- CONTRIBUTING.md says a release goes through a pull request and that a pushed version tag cannot be moved. SECURITY.md links to the report form.

## 0.1.0

First version.

- `run` builds the committed tree, captures every screen per display and language in a new simulator, renders store-sized images and writes a proof.
- `approve`, `verify` and `export` tie an approval to the exact images, captions and store text, and copy only approved images to the fastlane or EAS layout.
- `lint` checks store text and captions without a simulator.
- `render` redoes the images after a caption or theme change.
- `init`, `doctor` and `devices` help with setup.
