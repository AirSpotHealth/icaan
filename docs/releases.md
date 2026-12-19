# Publishing iCAAN

Each release identifies a tested commit on the public repository. A GitHub Release does not deploy a service. The hosted map has a separate rollout and backup process.

1. Pick a version. Use a patch for compatible fixes, a minor version for new features and a major version for breaking changes. Before 1.0, call out any breaking change in the minor release notes. The API version can evolve separately.
2. Add a dated entry at the top of [CHANGELOG.md](../CHANGELOG.md) using the existing format. Include user-visible changes, any required migrations, configuration changes, upgrade or rollback advice and known limitations. Link to files at the release tag.
3. Merge reviewed changes into main. Wait for **Foundation checks** to pass on that exact commit. Review the [test record](wp1-verification.md) and repeat any manual checks affected by this release.
4. In a clean checkout with GitHub CLI access to AirSpotHealth/icaan, preview the notes and checksum with `python3 scripts/release.py vX.Y.Z`. Review the target commit. Run the same command with `--publish` to create the tag and the [GitHub Release](https://github.com/AirSpotHealth/icaan/releases).
5. Verify the public release, tag and source commit match. Download both assets to an empty directory and run `shasum -a 256 -c SHA256SUMS` there. Test the setup instructions using the tag. If publishing was interrupted, inspect the tag and any draft before retrying. Never move a public tag. Publish a patch for corrections.

For example, to install the first release, run `git clone --branch v0.1.0 --depth 1 https://github.com/AirSpotHealth/icaan.git` and follow the [local setup guide](../README.md#local-setup).
