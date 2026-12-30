# Changelog

## Unreleased

- README: a picture of the review page, common questions, and a note on which eas-cli version uploads screenshots. More keywords in `package.json`.

## 0.1.0

First version.

- `run` builds the committed tree, captures every screen per display and language in a new simulator, renders store-sized images and writes a proof.
- `approve`, `verify` and `export` tie an approval to the exact images, captions and store text, and copy only approved images to the fastlane or EAS layout.
- `lint` checks store text and captions without a simulator.
- `render` redoes the images after a caption or theme change.
- `init`, `doctor` and `devices` help with setup.
