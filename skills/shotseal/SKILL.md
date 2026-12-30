---
name: shotseal
description: Make App Store screenshots for an Expo app with shotseal, from an exact commit, and prepare them for a person to approve. Use when asked to create, update or check App Store screenshots or store text for an Expo iOS app.
---

# shotseal

shotseal builds the app from the committed tree, captures each screen in each language in a throwaway simulator, renders store-sized images and writes a proof for a person to review.

## Rules

- Approval is the user's decision. Never run `shotseal approve`, never pass `--code` or `--allow-unverified`, and never read out or copy the approval code for the user: they get it by opening the review page themselves.
- Never write or edit anything in `.shotseal/`, including `approval.json` and `manifest.json`. Only shotseal writes there.
- Never upload, with `eas metadata:push`, `eas submit`, `fastlane deliver`, `asc`, the App Store Connect API or by any other means. `shotseal export` copies files, and `--to eas` also rewrites `store.config.json`; it too waits for the user to ask.
- Ask before committing, and never push. `shotseal run` builds `HEAD`, so uncommitted changes are not in the build; tell the user what needs committing and let them decide.
- Screens that show user content use test accounts and made-up names, photos and data. Never sign in with a real account or point the build at production data.
- Do not put secrets in `shotseal.config.json`. A secret the build needs is named in `build.passEnv`; ask before adding a name there, because every build script then gets that variable.

## Steps

1. If there is no `shotseal.config.json`, run `shotseal init` and fill in the screens.
   - Read the app's screens to find the text or `testID` of each control. `expect` must be something only that screen shows.
   - A `tap` needs the control's whole label and exactly one control with it. When two controls share a text, add a `testID` to the app and use `{ "id": "…" }`.
   - Screens run in order. Each one continues from where the last one ended, so plan one path through the app. A new install starts at the app's first-run screens.
   - Give `tap`, `wait`, `expect` and `caption` one text per locale when the app is translated.
   - Captions are one or two short lines. Do not mention prices, "free", "for kids", other platforms or rankings.
2. Run `shotseal doctor`. Fix what it reports before going on.
3. Run `shotseal lint` and fix every error. Report warnings to the user; do not silence them by rewording without asking, or by setting `kidsCategory`, which only the user can say is true.
4. Run `shotseal run`. The first build of a commit takes a few minutes for a small app, and often 10 to 20 minutes for a larger one.
   - If a screen fails, look at `.shotseal/failure.png` to see what the simulator showed, fix the steps and run again. The build is cached.
5. Look at every image in `.shotseal/proof/screenshots/`. Check that each shows the intended screen, in the right language, with no clipped caption.
6. After a caption or theme change only, run `shotseal render` instead of `shotseal run`.
7. Tell the user where `.shotseal/proof/index.html` is, list any warnings, and say that `shotseal approve` is theirs to run.

## After the user approves

- `shotseal verify` must exit 0 before any export.
- `shotseal export --to eas` or `--to fastlane`, when the user asks for it.
