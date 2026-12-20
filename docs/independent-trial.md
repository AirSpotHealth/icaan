# Try iCAAN without a maintainer

Start in a [fresh clone](../README.md#local-setup). Record the tag and `git rev-parse HEAD`. No AirSpot account, private repository or hosted credential is needed. Open the repository root as a trusted project only after reviewing its instructions. Keep the code diff and test output to check the assistant's work.

## Find the skills

In Codex select a skill with `$`. In Claude Code use the corresponding slash command, e.g. `/icaan-local-setup`. Restart the project session after checkout. Both discovery directories link to the same three folders in `skills/`. Verify them with `python3 -m unittest discover -s tests/contracts -p test_skills.py`.

The demo needs a Git clone. If the client cannot read directory symlinks or you use another assistant, paste “Read AGENTS.md and skills/NAME/SKILL.md from the repository root, then follow that workflow for this task.” Substitute the name below. Resolve any relative file references from the canonical `skills/NAME/` folder. No global installation or account connection is required.

## Three independent checks

**[icaan-local-setup](../skills/icaan-local-setup/SKILL.md)**

> Check my prerequisites. Use an empty, disposable local environment. Install the locked packages and Chromium, run python3 scripts/demo.py --check and report what worked and what failed. Do not configure cloud accounts or touch my existing database.

Expect the verification line for the map, two roles, issued key, simulated upload, chart and CSV, followed by removal of that demo's database. To use the browser yourself follow the [walkthrough](airgradient.md).

**[icaan-api-integration](../skills/icaan-api-integration/SKILL.md)**

> In a scratch branch, add an opt-in --include-revision flag to examples/viewport_csv.py. Use each point's revision, keep the default CSV unchanged, preserve zero, omit missing readings and exclude notes. Add a failing test first. Use no external services. Run the example tests and show the diff.

Try a snapshot with revision 12 and a humidity point with revision 7, value 0 and a private note. Add a second point with no humidity. The default header must stay `venue_id,observed_at,humidity_percent`. With the flag, append `revision` and emit only the first point, ending in `,0,7`. Check the failing test, then `python3 -m unittest discover -s tests/examples -v`. Review the actual diff for new dependencies or private fields.

**[icaan-map-performance](../skills/icaan-map-performance/SKILL.md)**

> Run the isolated measurement and label browser checks on a stable test build. Use no paid mapping services. Explain how missing values differ from zero and what these tests cannot measure.

Expect passing desktop and mobile cases with the offline configuration. They do not measure physical phone speed or provider latency. The optional [database test](wp1-verification.md#what-a-contributor-can-run) needs a separate empty test database.

## First contributions

1. Try the CSV exercise above. Include the failing test, a passing run and the default and opt-in headers in your pull request.
2. Check the [AirGradient walkthrough](airgradient.md) with a real monitor. Start with a local dry run and the disposable demo. Confirm the venue, timestamp, units and second reading after a move. Retain the original history. If your firmware differs, propose a small parsing test using only anonymous fields and explain its units. Keep support for missing CO₂ explicit.

[Report a trial](https://github.com/AirSpotHealth/icaan/issues/new/choose) or send a focused pull request. Remove secrets, serials, real coordinates, emails, private observations and browser traces. Use the [private channel](../SECURITY.md) for vulnerabilities. For project reporting record the date, release, public link, whether a maintainer helped, real hardware or simulation, and the result. Distinguish attempts, reproduced integrations and merged contributions. Count external work only when someone outside the project actually reports it.
