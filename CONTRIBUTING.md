# Contributing

Bug reports, fixes and ideas are welcome, and so are maintainers.

- **No thermostat needed for most work.** The tests use a simulated Carrier service. They must never contact the real one.
- **A passing test isn't proof that a real thermostat obeys.** In your pull request, say what you tried on a real system (brand, °F or °C, number of zones) and what was only simulated.
- **Safety comes first.** Anything that changes a thermostat must respect **Allow changes from HomeKit**, the unit check and the setpoint limits.
- **Never post raw logs or data from a real account.** Remove emails, tokens, addresses and serial numbers.
- **Changed what users see?** Update `CHANGELOG.md` and the docs.

## Development

```bash
npm ci
npm run lint
npm test
npm run test:release  # the rules behind publishing (Node 22 or newer)
npm run test:boot     # start the packed plugin in real Homebridge 1 and 2
```

## Releasing

1. In a pull request, set the version (`npm version 1.2.3 --no-git-tag-version`) and add a `## [1.2.3] - YYYY-MM-DD` section to `CHANGELOG.md`.
2. Merge it once the checks pass.
3. `git fetch origin && git tag v1.2.3 origin/main && git push origin v1.2.3`

The publish workflow checks the tag, tests, publishes to npm with provenance and creates the GitHub release. Versions with a `-`, such as `1.3.0-beta.1`, go to npm's `beta` tag. If it fails, run it again with the same tag.
