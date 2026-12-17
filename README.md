# Last Good Release

Last Good Release is a Night Shift project for npm maintainers. It rehearses an installation before release and records evidence a maintainer can use to review a repair.

## First case

FINOS GitProxy 2.1.0 shipped without its built web UI. GitProxy 1.19.2 and 2.1.1 provide published comparison artifacts. The 2.1.1 release already contains the upstream fix, so it serves as a positive control for this historical replay. [Upstream incident](https://github.com/finos/git-proxy/issues/1704) · [Fixed release](https://github.com/finos/git-proxy/releases/tag/v2.1.1)

| npm release | Built HTML entry point | Built CSS |
| --- | --- | --- |
| `1.19.2` | `package/build/index.html` | Present |
| `2.1.0` | Missing | Missing |
| `2.1.1` | `package/dist/build/index.html` | Present |

These observations come from the published tarballs. The artifact check confirms the contents and compares each tarball with its npm registry checksum. The customer rehearsal separately installs and starts the package before checking the UI over HTTP.

## Development

With Node.js 24 and `tar` on your PATH, run `npm test` for the classifier tests and `npm run replay` for the live registry check. The replay lists archive members without extracting them and prints the evidence as JSON. It exits with a failure if the three artifacts differ from the expected results.

Tirion was used to plan the first slice. Codex implemented and verified the baseline artifact check after the first local-model session returned a draft without file edits. The planned overnight workflow will run on Omega and use SonarQube Cloud for code quality results.
