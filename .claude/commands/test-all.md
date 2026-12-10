---
description: Run the project's tests, and the harness tests when harness files changed, then report failures. Use after a change, or when asked to run the tests.
allowed-tools: Read, Grep, Bash(npm --prefix web test *), Bash(bash scripts/tests/check-identifiers.test.sh *), Bash(bash scripts/tests/cleanup.test.sh *), Bash(bash scripts/tests/create-user.test.sh *), Bash(bash scripts/tests/deploy.test.sh *), Bash(bash skills/tests/test_scripts.sh *), Bash(bash tests/run-all.sh *), Bash(git status *)
argument-hint: "[test file or pattern]"
effort: low
---

Run `npm --prefix web test` (pass $ARGUMENTS to it after `--` if given).

When $ARGUMENTS is empty, also run the script and Skill suites, one command each: `bash scripts/tests/check-identifiers.test.sh`, `bash scripts/tests/cleanup.test.sh`, `bash scripts/tests/create-user.test.sh`, `bash scripts/tests/deploy.test.sh`, and `bash skills/tests/test_scripts.sh`. The script suites run against stand-in CLIs and change nothing in AWS. The browser suite (`npm run test:browser` in `web/`) needs `CMA_UI_PLAYWRIGHT` and is not part of this command; report it as not run.

Then run the harness tests, `bash tests/run-all.sh`, when $ARGUMENTS is empty and `git status --short -- .claude tests scripts CLAUDE.md .mcp.json` lists a change, or when the directory is not a git repository. Otherwise report them as `skipped (harness files unchanged)`, because the harness tests exercise those files and `/project-init:health-check` runs them in full.

Report the totals for each suite first (passed, failed, skipped), then each failure with `file:line` and the assertion message. When a suite's command could not start, for example because a tool or the project's dependencies are missing, report it as not run, with the error, never as passed. If the cause is evident from the output, name it in one line. Do not change code unless asked, because the user decides whether a red test is a bug or a stale test.
