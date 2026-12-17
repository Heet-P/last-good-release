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

The project uses Tirion as the coding agent. Codex assists with orchestration design, independent verification, repo setup, and documentation. Omega will run the overnight workflow, and SonarQube Cloud will provide code quality results.
