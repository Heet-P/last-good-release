# Last Good Release

Last Good Release is a Night Shift project for npm maintainers. It rehearses an installation before release and records evidence a maintainer can use to review a repair.

## First case

FINOS GitProxy 2.1.0 shipped without its built web UI. GitProxy 1.19.2 and 2.1.1 provide published comparison artifacts. The 2.1.1 release already contains the upstream fix, so it serves as a positive control for this historical replay. [Upstream incident](https://github.com/finos/git-proxy/issues/1704) · [Fixed release](https://github.com/finos/git-proxy/releases/tag/v2.1.1)

| npm release | Built HTML entry point | Built CSS | Installed web UI |
| --- | --- | --- | --- |
| `1.19.2` | `package/build/index.html` | Present | HTTP 200 |
| `2.1.0` | Missing | Missing | HTTP 404 |
| `2.1.1` | `package/dist/build/index.html` | Present | HTTP 200 |

These observations come from the published tarballs. The artifact check confirms the contents and compares each tarball with its npm registry checksum. The customer rehearsal separately installs and starts the package before checking the UI over HTTP.

## Development

With Node.js 24 and `tar` on your PATH, run `npm test` for the offline tests and `npm run replay` for the live registry check. The replay lists archive members without extracting them and prints the evidence as JSON. It exits with a failure if the three artifacts differ from the expected results.

Run the installed-package check in Docker. The image build downloads the packages with install scripts disabled. The HTTP check runs with networking disabled and checks the UI over container loopback.

```sh
docker build -t last-good-release-rehearsal rehearsal
docker run --rm --network none --read-only --tmpfs /tmp:rw,nosuid,noexec,size=64m --cap-drop ALL --security-opt no-new-privileges --pids-limit 100 --memory 512m last-good-release-rehearsal
```

## Tirion repair experiment

Tirion patched the source of GitProxy 2.1.0 in an isolated checkout. We built and packed that checkout, installed the resulting tarball, and ran the same HTTP check with the repaired package in place of the upstream control. The published 2.1.0 returned HTTP 404 and the locally repaired 2.1.0 returned HTTP 200 with the dashboard HTML. The evidence records the upstream commit, Tirion session, package checksum, and observed responses. The patch applies to [GitProxy v2.1.0](https://github.com/finos/git-proxy/tree/v2.1.0) under GitProxy’s Apache-2.0 license. [Patch](rehearsal/gitproxy-2.1.0-tirion.patch) · [Verification evidence](rehearsal/repair-evidence.json)

## Omega workflow

The workflow runs the three artifact checks in order: prior release, broken release, and upstream positive control. **Release Investigator** explains the evidence; **Verification Reviewer** checks that explanation against the same evidence. Neither agent has tools, and their notes cannot change the machine verdict. This workflow checks tarball contents and integrity in live mode, not the installed UI over HTTP. It does not produce a repair; 2.1.1 is always the upstream positive control.

Run the deterministic offline test provider with synthetic archive listings. This needs neither Ollama nor network access and does not verify published artifacts:

```sh
npm run omega -- start --offline --run-id gitproxy-offline
```

For a live run, have Ollama serving an already-installed model on `127.0.0.1:11434` and pass its name. The advisory calls use the SDK's local Ollama provider; the three evidence checks separately require access to the public npm registry and `tar` on PATH. No credentials are needed.

```sh
npm run omega -- start --model qwen2.5-coder:7b --run-id gitproxy-live
```

Runs are stored under `runs/<run-id>` in this repository, regardless of your working directory. A run ID is 1–64 ASCII letters, digits, hyphens or underscores, starts with a letter or digit, and cannot be a reserved device name. Paths are not accepted. The `runs` directory, run directories, and evidence files must not be links. Keep `runs` writable only by trusted users and do not run two processes for the same ID at once.

Use a fresh ID for `start`. To continue an interrupted run after it has written a checkpoint, pass the same ID to `resume`. Resume uses the saved mode and model, not new CLI settings:

```sh
npm run omega -- resume --run-id gitproxy-offline
```

- `checkpoint.json` holds the latest real Omega snapshot, atomically replaced at each persisted boundary. Resume skips committed stages and may repeat an interrupted read-only check.
- `audit.json` records stage starts and outcomes by Omega invocation ID. A recorded start (or even finish) is not proof of a checkpoint commit; use the snapshot's completed stages to distinguish committed work from work repeated on resume.
- `result.json` separates machine evidence and verdict from advisory notes. An unexpected or incomplete machine result exits nonzero; unavailable advisory notes alone do not.

`npm test` includes an offline crash/resume test that kills a child process inside an artifact check, then verifies a separate process resumes the saved checkpoint without rerunning committed checks. Sonar integration and scheduling are not part of this workflow.
