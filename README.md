# Last Good Release

Last Good Release is a Night Shift project for npm maintainers. It rehearses an installation before release and records evidence a maintainer can use to review a repair.

I built the workflows with Tirion using ChatGPT. The two Omega agents use Qwen2.5-Coder 7B through Ollama. I also used Codex for verification, recording tools, the interactive report and submission preparation. I used local Whisper transcription to align my narration with the demo. An earlier draft used Kokoro narration.

## Night Shift evidence

The unattended run lasted **6 h 31 min 07 s** on December 22, 2026. All 14 checks finished on time. Each check watched the npm latest tag and replayed three historical packages. A separate installed-package workflow reproduced and repaired the GitProxy dashboard failure.

[Morning handover](runs/gitproxy-overnight-04/README.md) | [Timestamped log](runs/gitproxy-overnight-04/shift-log.json) | [Generated report](runs/gitproxy-overnight-04/morning-report.md) | [Crash recovery](runs/demo-live-recorded-02/events.json) | [SonarQube Cloud](https://sonarcloud.io/project/overview?id=Heet-P_last-good-release)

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

## SonarQube Cloud gate

Run `npm run sonar:gate -- <full-sha>` to check a 40-character hexadecimal commit SHA for the public `Heet-P_last-good-release` project on SonarQube Cloud EU. The standalone reader checks the latest 50 analyses on `main` and looks up the gate by the ID of the exact revision match. It never substitutes another commit's gate result.

The reader prints JSON with `sha`, `analysisId` (`null` if none was found), and `status`. Only `passed` exits 0. A rejected gate is `failed`; no matching analysis or no gate (`NONE`) is `pending`; invalid input or an upstream error sets `status` to `error` and includes an `error` message. Import `readSonarGate` from `src/sonar-gate.mjs` to get the same result in code. It accepts an optional `{ fetch }` for offline testing.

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

## Overnight Night Shift

Keep the machine awake, and have Ollama serving the installed model on `127.0.0.1:11434`. The shift also needs `tar` and access to the public npm registry. It does not use Docker, credentials, or the repair workflow. Use a fresh run ID each time:

```sh
npm run omega:shift -- --run-id gitproxy-rehearsal-01 --model qwen2.5-coder:7b --duration-minutes 2 --interval-minutes 1
npm run omega:shift -- --run-id gitproxy-overnight-01 --model qwen2.5-coder:7b
```

The defaults are 390 minutes (6h30m) and a 30-minute interval: an immediate check, 12 regular checks, and one final check starting at or after 390 real elapsed minutes. Use `--duration-minutes 360` for six hours. The two-minute rehearsal schedules three checks; if a live check takes too long, the rehearsal will report a miss instead of compressing the schedule. Finish time can be later than the deadline because the final check performs real work.

Each check first does a fresh `GET` of the fixed `@finos/git-proxy` npm `latest` metadata endpoint with a 10-second timeout. It compares the version to the preceding **successful** observation, even if a request failed in between. A version change is a finding, not a failure. Separately, each check calls the live Omega workflow with both Ollama agents and checksum evidence for the three **historical** releases. Repeated historical results are not new repair work, and a latest-version observation does not verify that version's artifact or installed UI.

The schedule is anchored to the start on a monotonic clock, not to when the previous check finishes. Jobs never overlap. The start window is the smaller of five seconds and 10% of the interval. Expired regular slots are logged as missed, never replayed; the final check still runs if late. Wall-clock timestamps and monotonic elapsed times are both recorded, and divergence over five seconds is flagged. The command exits nonzero for missed or late checks, timing divergence, or incomplete work (registry errors, missing or unexpected historical evidence, or unavailable Ollama advisory results). No parent shift resume is supported: an interrupted shift leaves evidence but cannot be counted as complete.

All output is under `runs/<run-id>/`. Open `morning-report.md` first for the latest version, changes, check counts, errors, and oldest/newest observations. `summary.json` holds the same outcome in machine-readable form. `shift-log.json` is an atomically updated chronological log; if the process stops early, inspect it for the last recorded action. Each attempted child uses its own `tick-NNNN/` directory for Omega's checkpoint, audit, and result; the parent log and summary record the storage ID and the Omega workflow run ID when reported.

## Run the GitProxy repair

Install dependencies with `npm ci`, start Docker, and make sure Git, npm, and an authenticated Tirion CLI are available. A live repair uses the public GitProxy and npm repositories and the model configured in Tirion. The package starts inside a read-only, unprivileged container with networking disabled.

```sh
npm run omega:repair -- start --run-id gitproxy-repair-01
npm run omega:repair -- resume --run-id gitproxy-repair-01
```

Omega first checks the published installations. It gives the observed failure to Tirion in an isolated checkout of GitProxy 2.1.0, saves the resulting patch, then applies it to a fresh checkout to rebuild and pack the candidate. Because validation permits only the `files` allowlist in `package.json` to change, the candidate image copies the exact installed 2.1.0 dependency tree and replaces only the GitProxy package with the candidate tarball. The replacement runs without network access, dependency installation, or lifecycle scripts. Omega repeats the HTTP probe before writing `result.json` and `morning-report.md` under `runs/gitproxy-repair-01`. The run directory also holds the audit log, patch, candidate tarball, and checkpoints. If the process stops before Tirion's result is saved, start a new run ID for a fresh checkout. Once the result is saved, resume reuses the patch.

Add `--orchestrator-sha <full-sha>` to `start` to record the SonarQube verdict for an exact commit on Last Good Release's `main`. The GitProxy candidate's gate remains pending until the patched source gets its own SonarQube analysis. The report records both results and keeps merge readiness false while that analysis is pending.
