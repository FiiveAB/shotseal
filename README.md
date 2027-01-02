# shotseal

[![test](https://github.com/FiiveAB/shotseal/actions/workflows/test.yml/badge.svg)](https://github.com/FiiveAB/shotseal/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/shotseal)](https://www.npmjs.com/package/shotseal)

**Automated, localized App Store screenshots for Expo apps.** shotseal is a command-line tool that builds your Expo (React Native) app from an exact commit, takes every screenshot in a new iOS simulator for each language, renders the images at App Store sizes for the 6.9" and 6.3" iPhone and the 13" iPad, and exports nothing until exactly those files have been approved with the code from their review page.

```
shotseal run       build the commit, capture every screen in every language, render, write the proof
shotseal approve   sign off on exactly those files, with the code shown on the review page
shotseal verify    exits 0 only while the approved files, captions and store text are unchanged
shotseal export    copies the approved images to where fastlane or EAS uploads from
```

A *proof* is the folder a run writes: the images, a record of what they were made from, and one page to review them on.

It needs macOS with Xcode and Node 22.13 or later. It has no npm dependencies. shotseal itself uploads nothing and holds no App Store Connect credentials; what your app's own build steps do is under [Limits](#limits).

![The shotseal review page for a demo app: App Store screenshots with captions, the store text, the commit they were built from and the approval code](https://raw.githubusercontent.com/FiiveAB/shotseal/main/docs/review-page.png)

*The top of the review page from a run on a demo app. The Swedish set follows below it on the page.*

Made by [Fiive](https://www.fiive.se).

## Why

Screenshot tools take pictures of whatever app happens to be installed in whatever simulator happens to be running. That leaves questions nobody can answer a week later:

- Which commit are these images of?
- Was that a debug build with a warning banner cropped out?
- Did someone change a caption after the images were reviewed?
- Does the Swedish set really show the Swedish app?

shotseal answers them by construction. The app is built from the committed tree. Every image is recorded with its hash next to the commit, the lockfile hash, the hashes of the JavaScript bundle and the binary, and the Xcode and iOS versions. An approval names that record by hash, so it stops being valid the moment an image, a caption or the store text changes. The language of a set is checked when `expect` has one text per language.

## What a run does

1. **Lint.** The store text in `store.config.json` and the captions are checked before any time is spent building, and every caption is test-rendered to see that it fits. The simulator driver is checked here too.
2. **Build.** `git archive` of `HEAD` into a temporary directory, a frozen lockfile install, `expo prebuild`, `pod install`, and a Release simulator build. Uncommitted files are not in it. The build tools get a small fixed environment instead of your shell's. `expo-updates` is switched off in this build, so the app runs the committed JavaScript. The result is cached per commit, toolchain and build settings.
3. **Capture.** For each display and language a new simulator is created, set to that language and region before its first boot, used and deleted. Nothing carries over between languages, and the system's own text, such as the date in the iPad status bar, is in the right language too. The status bar shows 9:41 with full signal and battery. The app is installed, its bundle and binary hashes are compared with the build, and it is walked through your steps. Before each picture shotseal waits for the screen to stop moving and checks that the expected text is on screen, that no system dialog or other app is in front, that the app has not restarted, and that no React Native developer UI is visible. Two identical pictures in one set fail the run.
4. **Render.** Each capture is composed with its caption into an image of the exact store size, RGB without alpha.
5. **Proof.** `.shotseal/proof/` gets the images, `manifest.json` and `index.html`, a single page to review everything per language. The previous proof is kept as `proof.previous`.

## Quick start

Before you start you need an Expo app in a Git repository with a committed lockfile, Xcode with an iOS simulator runtime, and CocoaPods. The full list is under [Requirements](#requirements).

Install shotseal and the simulator driver, once:

```sh
npm install --global shotseal agent-device
```

Then, in your app's directory, the one with `app.json`:

```sh
shotseal init      # writes shotseal.config.json and adds .shotseal/ to .gitignore
```

Open `shotseal.config.json` and describe your screens; see [Writing your first screen](#writing-your-first-screen). Until you do, `doctor`, `lint` and `run` say the file still holds the placeholder. Commit it and `.gitignore`. Then:

```sh
shotseal doctor    # checks Xcode, simulators, the driver, the configuration, Git and the lockfile
shotseal lint      # checks store text and captions, in seconds
shotseal run       # the first run builds the app, which takes a while
open .shotseal/proof/index.html
shotseal approve   # asks for the approval code shown on that page
shotseal export --to fastlane   # or --to eas, which needs store text in store.config.json
shotseal verify --to fastlane   # check those copies before upload, or --to eas for EAS
```

The run builds what is committed. A change to the app that is not committed is not in the pictures. The configuration itself is read from disk, so you can edit it and run again without a commit.

There is a full configuration in [`examples/shotseal.config.json`](examples/shotseal.config.json), and [`skills/shotseal/SKILL.md`](skills/shotseal/SKILL.md) tells a coding agent how to use shotseal and where to stop: approving stays with a person.

## Writing your first screen

A screen is a place in the app, how to get there, and how to know you arrived.

```json
{
  "id": "recipe",
  "steps": [{ "tap": "Browse" }, { "tap": "Pancakes" }],
  "expect": "Ingredients",
  "caption": "Every recipe\nstep by step"
}
```

- **`id`** names the image file: `02-recipe.png` for the second screen.
- **`steps`** are what a person would do to get there from the previous screen. The first screen starts where the app opens, so it usually has none. `tap` presses the control with that text, `wait` only waits for a text. `tap` and `wait` look for up to 30 seconds. `scroll` moves about a third of a screen `up` or `down`. `link` opens a URL in the app.
- **`expect`** is a text that is on this screen and not on the one before. The picture is taken only when it is there and the screen has stopped moving.
- **`caption`** is the headline drawn above the picture: one or two lines, split with `\n`.

To find the right texts, open the app in a simulator and read them off the screen. A control with an icon and no text has an accessibility label, which is what VoiceOver reads; if it has neither, give it a `testID` in the code and use `{ "id": "that-testID" }`.

With more than one language, give `tap`, `wait`, `expect` and `caption` one text per language: `{ "en-US": "Today", "sv": "Idag" }`. That is what shows the Swedish set really is the Swedish app. An `expect` that is the same in every language, or a `testID`, only shows that the screen is the right one.

Start with one screen, one language and one display: set `"locales": ["en-US"]` and `"devices": ["iphone-6.9"]` while you write the steps, run, and add the next screen when the first one works. A run with a cached build takes a few minutes.

## When a run fails

A failure during the capture names the screen and the language, and the step when a step failed. `.shotseal/failure.png` is then a picture of what the simulator showed at that moment; open it first.

| Message | Usual cause |
| --- | --- |
| `the expected screen never appeared` | The text in `expect` is not on screen. Compare it with `failure.png`: spelling, capital letters (matching is case-sensitive: if the app shows a text in upper case, even only through styling, write it that way), another language, or a step before it went somewhere else. |
| `step {"tap": …} did not work` with `Nothing on screen is named …` | No control has that text as its whole label within 30 seconds. The message lists texts that are on screen. |
| `2 controls are named …` | Two controls share the text, for example a button and a tab called "Explore". Give the one you mean a `testID` and use `{ "id": … }`. |
| `the screen never stopped moving` | An animation that loops forever. Take the picture somewhere else, or stop the animation with a launch argument. On a very busy machine the driver can also fail to read the screen in time; run again. |
| `A system dialog covers the app.` | A permission question or an alert. Keep screens that ask for permissions out of the flow. |
| `looks identical to …` | A step did nothing, so two screens gave the same picture. |
| `The driver could not tell whether something covers the app` | The driver fell back to a slower way of reading the screen, which happens with the keyboard up and on a very busy machine. Close the keyboard in the steps, or run again when the machine is less busy. |
| `the caption … does not fit` | Shorten the caption, or split it into two lines. |
| A build step fails | The end of the tool's output is shown, and the full log is in the cache under `logs/`. The build uses only committed files and a small fixed environment; see `build.env` and `build.passEnv`. |

After a fix to the configuration, run again. The build is reused as long as `HEAD` has not moved and nothing under `build` changed, so only the capture is redone. A new commit, such as an added `testID`, builds again.

The lines shown after a failed build step, and the log file, are what your build tools printed. They can contain the values in `build.env`. The value of a variable named in `build.passEnv` is replaced with `***` in what is shown, when it has six characters or more and is printed unchanged; the log file is left as it is. Read both before you share them.

## Configuration

`shotseal.config.json`, next to `app.json`:

```json
{
  "locales": ["en-US", "sv"],
  "devices": ["iphone-6.9", "ipad-13"],
  "theme": { "background": "1F2A44", "text": "FFFFFF", "accent": "F2C14E", "layout": "caption-top" },
  "screens": [
    {
      "id": "home",
      "expect": { "en-US": "Today", "sv": "Idag" },
      "caption": { "en-US": "Plan your day\nin a minute", "sv": "Planera dagen\npå en minut" }
    },
    {
      "id": "details",
      "steps": [{ "tap": { "en-US": "Add task", "sv": "Ny uppgift" } }, { "scroll": "down" }],
      "expect": { "id": "task-form" },
      "caption": { "en-US": "Everything\nin one place", "sv": "Allt på\nett ställe" }
    }
  ]
}
```

| Key | Meaning | Default |
| --- | --- | --- |
| `locales` | App Store Connect locale codes | the locales in `store.config.json`, else `en-US` |
| `devices` | `iphone-6.9` (1320 × 2868), `iphone-6.3` (1206 × 2622), `ipad-13` (2064 × 2752) | `iphone-6.9`, plus `ipad-13` when `ios.supportsTablet` is on |
| `appearance` | `light` or `dark` | `light` |
| `theme.layout` | `caption-top`, `caption-bottom`, or `none` for the bare screenshot | `caption-top` |
| `theme.background`, `text`, `accent` | six hex digits | a dark blue set |
| `theme.font` | `default`, `rounded` or `serif` (the system font) | `default` |
| `theme.frame` | outline colour around the screenshot, or `null` | `101014` |
| `theme.brand` | draw the app name above the caption | `true` |
| `screens[].id` | lowercase letters, digits and dashes; at most 10 screens | required |
| `screens[].steps` | in order, each one of `tap`, `wait`, `scroll` (`up`, `down`), `link` (a URL, for deep links) | none |
| `screens[].expect` | what must be on screen when the picture is taken | required |
| `screens[].caption` | one or two lines | required unless layout is `none` |
| `launchArgs` | extra launch arguments for the app | none |
| `kidsCategory` | the app is in the Kids Category, so "for kids" wording is allowed | `false` |
| `build.env` | environment variables for the build | none |
| `build.passEnv` | names of variables to pass through from your shell, such as a registry token | none |
| `build.scheme`, `build.configuration` | Xcode scheme and configuration | the workspace name, `Release` |
| `metadata` | path to the store text, relative to the app directory, or `false` | `store.config.json` |
| `app`, `out` | the app directory and the output directory, relative to this file | this directory, `.shotseal` |

A key that is not in this table is an error, also inside `theme`, `build` and a screen.

A `tap`, `wait` or `expect` is a visible text or accessibility label, a map from locale to text, or `{ "id": "testID" }`. A `tap` needs the whole label, or a whole comma-separated part of it, and exactly one control on screen that has it; with two, such as a button "Explore" and a tab "Explore, tab, 2 of 3", the run stops and asks for a `testID`. Spaces of any kind and invisible formatting marks are ignored when texts are compared. A comma inside a number does not separate: `5` is not a part of `1,5`, and `500` is not a part of `1 500`. `wait` and `expect` also accept the text as whole words inside a longer label; in languages written without spaces between words, any occurrence counts. Screens run in order and each one continues from where the last one ended.

A `link` to your app's own URL scheme makes iOS ask "Open in …?" the first time on a new simulator. shotseal answers that question and no other. A permission question stays on screen and fails the run; see [Limits](#limits) for the app's own dialogs.

The configuration is committed, so it is no place for secrets. Name a secret variable in `build.passEnv` and keep its value in your shell or CI.

Use `--config`, `--app` and `--out` to keep the configuration or the output outside the app directory. The output directory must be empty or made by shotseal.

### Which sizes Apple requires

Apple's [screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/), read on 30 December 2026, list the 6.3" iPhone and the 13" iPad as required sizes. The same page says that when the app looks the same across device sizes and localizations, only the highest required resolution has to be supplied, and the other sizes are scaled from it. Whether App Store Connect accepts a 6.9" set alone has not been tested by this project. If it asks for 6.3", add `iphone-6.3` to `devices`.

iPhone Duo sizes are not supported. Apple's page says Duo screenshots are required from April 2027 for apps built with the iOS 27.1 SDK or later, so such an app needs another tool for that set.

## The proof

`manifest.json` has no timestamps. Abridged:

```json
{
  "app": { "name": "Example", "bundleId": "com.example.app", "version": "1.2.0", "build": "7" },
  "source": { "commit": "9c1e…", "verified": true, "dirty": false, "lockfile": { "file": "package-lock.json", "sha256": "…" } },
  "build": { "js": "…", "executable": "…", "xcode": "Xcode 16.2 Build version 16C5032a", "cocoapods": "1.16.2", "node": "v22.13.0", "arch": "arm64", "installer": "npm 10.9.2" },
  "capture": { "appearance": "light", "simulators": { "iphone-6.9": { "model": "iPhone 16 Pro Max", "runtime": "18.2" } } },
  "metadata": { "sv": { "title": "…", "subtitle": "…" } },
  "findings": { "errors": [], "warnings": [] },
  "screenshots": [{ "locale": "sv", "device": "iphone-6.9", "screen": "home", "file": "screenshots/sv/iphone-6.9/01-home.png", "sha256": "…" }]
}
```

`dirty` says that the repository had uncommitted changes when the build was made. They are not in the build.

### Approving

The review page shows every image, the store text per language and, under "Other store settings", the rest of the store file, such as URLs and categories. Two things in that file are not shown: the values under `apple.review` (the review contact and the demo account appear only as "set, not shown", so no password ends up in the proof; the manifest does hold a hash that covers them, so do not publish a proof if the demo password is easy to guess), and the screenshot lists the EAS export writes. At the top is an approval code, the first eight characters of the manifest's hash. `shotseal approve` asks for it, or takes it as `--code`. A proof made after you opened the page has another code, so you cannot approve images you have not seen by accident. The approval is written to `.shotseal/approval.json` with the manifest hash, a name (`--by`, else `git config user.name`) and the time.

This guards against mistakes, not against a determined person or script: anyone who can read the page can read the code.

`shotseal verify` fails if

- an image was edited, added or removed, or the review page is not the one the manifest gives,
- a caption, the theme, the build settings or anything in `store.config.json` changed, including the values under `apple.review`. The screenshot lists the EAS export writes there do not count: the sets for the configured devices and languages, and any path shaped like an export's file name (`…/<locale>/<device>/NN-id-<hash>.png`), wherever it is listed. Any other screenshot path added by hand does count,
- `app.json` has another version than the proof,
- a new proof replaced the approved one,
- with `--commit`: `HEAD` is not the commit the proof was built from.

`shotseal export` refuses to copy anything unless `verify` passes.

After changing only a caption or the theme, `shotseal render` redoes the images from the last capture in seconds. The proof gets a new code and has to be reviewed again. After a change to the steps, the `expect` texts, screen ids, locales, devices, appearance, launch arguments, build settings, version or app name, `render` refuses and asks for a new run.

`--app-path <.app>` makes a run use a simulator build you made yourself, which is quicker while you are writing the steps. shotseal cannot tell what such a build was made from, so the proof says `"verified": false` and approving it needs `--allow-unverified`. Make the images you upload with a normal run.

## Text checks

`shotseal lint` needs no simulator and runs on any platform, so it fits in a pull request check. On macOS it also test-renders every caption to see that it fits. For every locale in `store.config.json` it checks

- length of name (2 to 30), subtitle (30), promotional text (170), description (4000) and release notes (4000) in characters, and keywords (100) in bytes, which is what App Store Connect counts,
- that the locale code exists in App Store Connect,
- stray whitespace, control characters, line breaks in single-line fields, malformed keywords,
- that there is a description, and store text for every language screenshots are made for.

It warns, without failing, about wording that App Review commonly questions: prices, "free" and ranking claims in names, subtitles, keywords and captions; "for kids" outside the Kids Category and other platforms' names anywhere. `--strict` turns warnings into errors. These are a few patterns in a few languages, not a review. The limits are in `src/apple.mjs` with the date they were last checked against Apple's pages.

## Exporting

- `shotseal export --to fastlane` writes `fastlane/screenshots/<locale>/…png`, the layout `fastlane deliver` reads. `--dir` gives another directory, relative to the app directory. It warns about other images anywhere in that directory, because `deliver` would upload them too, and refuses to overwrite a file it did not write.
- `shotseal export --to eas` writes `store/screenshots/…` and lists the files under `apple.info.<locale>.screenshots` in `store.config.json`, which `eas metadata:push` uploads (use eas-cli 18.6 or later: its changelog, read on 30 December 2026, adds screenshots in 18.5.0 and fixes uploads that got stuck in 18.6.0, while Expo's Metadata overview still listed screenshot upload as unsupported that day). This rewrites `store.config.json`. It needs store text for each exported locale in that file. If `eas.json` sets `metadataPath`, give the same path as `metadata`. File names carry the content hash, because EAS skips a file whose name and size are unchanged. Screenshot sets for other display types are left as they are, and the export warns about them: EAS uploads those images too, and nobody has looked at them here. One exception: a path with an export's file name (`…/<locale>/<device>/NN-id-<hash>.png`) that this export did not write is taken off the lists, wherever it stands, because the approval does not cover it. So use one configuration per store file: two configurations that export to the same file take each other's images off.

An export removes only the files a previous export wrote. It keeps their names in `.shotseal-export.json` in the export directory. Commit that file with the images or leave both out. Each copy is compared with the approved hash as it is written.

### Check the exported images before upload

Run `shotseal verify --to fastlane` or `shotseal verify --to eas` just before the upload step. If you exported with `--dir`, give the same directory here. Plain `shotseal verify` checks the proof alone.

With `--to`, verification also compares every exported copy with the approved image. It exits with code 1 if a copy is missing or changed. For fastlane it rejects extra PNG and JPEG files anywhere in the target directory. For EAS it checks the exact paths and order in every locale and display list, including any extra sets that export warned about. Unlisted files do not affect EAS verification. The check leaves the images and store file untouched.

## What is in `.shotseal/`

Screenshots of an unreleased version, the raw captures, a picture of the simulator from the last failed run (`failure.png`), the previous proof, the store text and settings as listed on the review page, and `approval.json` with the approver's name. Keep it out of Git; `shotseal init` adds it to `.gitignore`.

The cache is `~/Library/Caches/shotseal`. `SHOTSEAL_CACHE` moves it; give an absolute path to an empty directory. It holds the five most recently used builds (`builds/`), the ten most recent build logs (`logs/`, whatever the build tools printed), the compiled image renderer (`bin/`), and during a build a copy of the committed source with its installed packages (`work/`). An interrupted build leaves that copy behind until a later build, at least a day after, removes it. Deleting the whole directory is safe.

## How it compares to fastlane snapshot, goldie and asc

Compared by reading each tool's README and source in December 2026, except fastlane, which is from its documentation. Check their current state before you choose.

| | shotseal | [fastlane](https://docs.fastlane.tools) snapshot, frameit, deliver | [goldie](https://github.com/software-mansion-labs/goldie) | [asc](https://github.com/rorkai/App-Store-Connect-CLI) (App Store Connect CLI) |
| --- | --- | --- | --- | --- |
| Builds from the committed tree, not the working directory | yes | no | no, takes a built app | no, captures an installed app |
| Records commit, bundle hash and binary hash with each image | yes | no | no | no |
| Creates and deletes its own simulators | yes | no | no | no |
| Needs a UI test target in the app | no | yes | no | no |
| Each language captured in that language | yes | yes | optional | yes |
| Review before upload | one page and one approval for images, captions and the store file, tied to hashes | an HTML preview to confirm, no hashes | a preview studio | a review page with approval per image, tied to hashes |
| Uploads to App Store Connect | no, exports for others | yes | no | yes |
| Device artwork frames | no, a plain outline | yes | yes | yes |
| Preview videos | no | no | yes | uploads them |
| Android | no | a separate tool | yes | no |
| Apps that are not Expo | no | yes | yes | yes |

Use those tools when you need uploads, real device frames, videos, Android or a native app. shotseal does one narrower thing: it makes the images traceable to a commit and keeps an approval attached to exactly what was reviewed. Its fastlane export is the layout `deliver` reads.

## Common questions

### How do I automate App Store screenshots for an Expo app?

Describe each screen in `shotseal.config.json`: how to get there and which text shows you arrived. `shotseal run` then makes a Release simulator build of the committed code, walks through the screens and writes the images. [Quick start](#quick-start) has the commands.

### Do I need fastlane or a UI test target?

Not to make the images. There is no Xcode UI test target to add and no Fastfile to write; the simulator is driven by [agent-device](https://github.com/callstack/agent-device). fastlane or EAS comes in only when you upload.

### Does it make localized screenshots?

Yes. Each language gets its own new simulator, set to that language and region, and can have its own captions. Give each screen an `expect` text that differs between languages, and the run fails if the Swedish one is not on screen in the Swedish set. It does not check the rest of the text.

### Which screenshot sizes does it make?

iPhone 6.9" (1320 × 2868), iPhone 6.3" (1206 × 2622) and iPad 13" (2064 × 2752), portrait, RGB without alpha. See [Which sizes Apple requires](#which-sizes-apple-requires).

### Does it upload to App Store Connect?

No. `shotseal export` writes the approved images in the layout `fastlane deliver` or `eas metadata:push` reads; see [Exporting](#exporting). Neither layout has been tested against a live upload by this project.

### Does it work with Android, or with a React Native app that does not use Expo?

No. It makes iOS screenshots of Expo apps with a static `app.json`. The table above lists tools that cover the rest.

### Can it run in CI?

`shotseal lint` runs on any platform and fits in a pull request check. `shotseal run` needs macOS with Xcode. This project has not tested it on a hosted CI runner. Use `shotseal verify --commit --to fastlane` or `shotseal verify --commit --to eas` to check the proof against `HEAD` and the exported files before upload. This needs the approved `.shotseal/` directory, which is kept out of Git, so a fresh CI runner does not have it.

### Can a coding agent run it?

Yes. [`skills/shotseal/SKILL.md`](skills/shotseal/SKILL.md) tells an agent how to configure and run shotseal, and to leave approving to you.

### How long does a run take?

The first run of a commit builds the app, like any clean Release build. After that the build is cached, and each display and language costs one to two minutes for its simulator to start, plus the steps.

### Is it free?

Yes. shotseal is MIT licensed.

## Limits

- macOS and iOS only. Expo apps with a static `app.json` only; `app.config.js` is not read.
- Portrait only. Displays: iPhone 6.9", iPhone 6.3" and iPad 13".
- Steps find controls by visible text, accessibility label or `testID`. A control with none of these cannot be tapped.
- A screen that never stops moving, such as an endless animation, fails the run.
- The build is repeatable, not bit-for-bit hermetic: it downloads packages, and its tools can reach the network. Two builds of one commit do not get the same bundle and binary hashes; the hashes tie the images to one build, and the cache keeps that build. It does not see files that are not committed, such as a local `.env`. Put what the build needs in `build.env` or `build.passEnv`. Variables set in EAS are not applied. From your shell the build steps get only `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `LANG`, `LC_ALL`, `LC_CTYPE`, `DEVELOPER_DIR`, `GEM_HOME` and `GEM_PATH`, plus what `build.passEnv` names.
- The build runs your app's own build steps, with your home directory and the committed files within reach. Sentry's upload is switched off. Another tool's upload step, for example for debug symbols, runs if it finds its credentials there.
- Only `expo-updates` is switched off. Other over-the-air update tools, such as CodePush, are not.
- Repositories with Git submodules, Git LFS, or `export-ignore` and `export-subst` attributes are refused, because an archive of the commit would differ from a checkout.
- The configuration, `app.json` and `store.config.json` are read from the working directory, not from the commit. Their content is covered by the approval, and the build fails if the committed app has another version or bundle identifier.
- The app runs as it would for a user. If it sends analytics or crash reports, a screenshot run sends them too. Use test accounts and made-up data in the screens you capture.
- The app is started with the system language set. An app with its own language switch needs a launch argument or deep link in `launchArgs` or `steps`.
- A system permission dialog fails the run. There is no setting to grant permissions in advance, so keep such screens out of the flow.
- Anything the driver reports as presented over the app fails the run too. That may include the app's own alerts and modal screens; this has not been tested.
- When agent-device falls back to its slower way of reading the screen it cannot tell what is in front, and shotseal fails the screen rather than guess. This was seen with the keyboard up, and on a machine under very heavy load.
- Captures are not pixel-identical between machines or iOS versions.
- The simulator's own chrome is in the picture as it is. On the iOS 27 simulator an iPad capture has the app's name in the status bar and a resize handle in one corner. The iPad status bar also shows the date of the day the picture was taken; the simulator does not let a tool fix it, so iPad captures differ from day to day.
- The EAS and fastlane exports follow the documented layouts. They have not been tested against a live upload by this project.
- Each display and language costs one to two minutes for the new simulator and the driver to start. The first build of a commit takes as long as any clean Release build: a few minutes for a small app, and often 10 to 20 minutes for a larger one.
- An interrupted run leaves its simulator to a small watchdog process, which deletes it within half a minute. `shotseal doctor` lists any that are left. The agent-device session of that run stays open.

## Requirements

- macOS, Xcode with an iOS simulator runtime, CocoaPods
- Node 22.13 or later
- [agent-device](https://github.com/callstack/agent-device) 0.22 or later on `PATH`, or its path in `SHOTSEAL_DRIVER` (tested with 0.22.4)
- a Git repository with a committed lockfile

## Development

```sh
npm test
```

The tests use synthetic images and fake build tools. No simulator is started. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to report a bug or send a change, and [SECURITY.md](SECURITY.md) for security problems.

## License

MIT, © [Fiive AB](https://www.fiive.se). shotseal is not affiliated with Apple, Expo, fastlane or the other tools named here. App Store is a service mark of Apple Inc.; iPhone, iPad and Xcode are trademarks of Apple Inc.
