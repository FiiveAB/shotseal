# Security

## Reporting a problem

Use ["Report a vulnerability"](https://github.com/FiiveAB/shotseal/security/advisories/new) under the Security tab of the repository. Please do not open a public issue for it. You get an answer within a week.

Worth reporting: a way to get an image, a caption or store text through `shotseal approve`, `verify` or `export` that the reviewer did not see; a way for shotseal to delete or overwrite files outside its own output, export and cache directories; a secret that ends up in the proof.

## What shotseal does not protect against

- The approval code guards against mistakes. Anyone who can read the review page can read the code and approve.
- `shotseal run` runs your app's own build steps and its dependencies' install scripts, with your home directory within reach. It is as safe as building the app any other way.
- The exported copies are checked as they are written, not afterwards.
