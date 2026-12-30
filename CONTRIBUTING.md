# Contributing

Bug reports and pull requests are welcome.

## Reporting a bug

Open an issue with

- the command you ran and its full output,
- the output of `shotseal doctor`,
- your `shotseal.config.json`, if you can share it.

Read what you paste first. Build output can contain tokens, paths and the values in `build.env`; take them out. `.shotseal/failure.png` often shows the cause, and it is a picture of your app, so look at it before you attach it.

Report a security problem privately; see [SECURITY.md](SECURITY.md).

## Changing the code

```sh
git clone https://github.com/FiiveAB/shotseal.git
cd shotseal
npm test
```

There is nothing to install: shotseal has no npm dependencies, and that should stay so. The tests use synthetic images and fake build tools, start no simulator and take under a minute. The tests that need Xcode or Swift skip themselves on Linux.

- A change in behaviour comes with a test.
- A check that can fail says what the user should do next.
- Anything the README states about Apple's rules has a date and a link.
- A change to the build recipe raises `RECIPE` in `src/build.mjs`, so old cached builds are not reused.

Before a change to the capture or build steps is merged, run it once against a real Expo app: the tests do not start a simulator.

## Releasing

1. Update `CHANGELOG.md` and the version in `package.json` in a pull request.
2. `npm test`, then one real `shotseal run` on an Expo app.
3. `npm pack --dry-run` and read the file list.
4. Merge the pull request once the checks are green.
5. Tag the merged commit on `main` `vX.Y.Z`, push the tag, and `npm publish` from that commit.

A pushed `v` tag cannot be moved or deleted. If a release is wrong, release a new patch version.
