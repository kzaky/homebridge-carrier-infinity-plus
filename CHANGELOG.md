# Changelog

## [1.13.1] - 2027-01-01

The plugin works the same as in 1.13.0, so there is nothing to change after you update.

- The support links in the Homebridge UI, on npm and on GitHub now include Ko-fi for one-time tips, next to GitHub Sponsors.

## [1.13.0] - 2027-01-01

Nothing changes after you update unless you turn the new setting on.

- New, and off by default: a status feed. It gives other programs on the Homebridge computer, such as a dashboard, the thermostat's readings as JSON at `http://127.0.0.1:8589/state`. It says how old the readings are, whether Carrier can reach the thermostat and whether changes are allowed. It is read-only, can't be opened from another device and sends nothing to Carrier. See [Status feed](docs/status-feed.md). Tested with a simulated Carrier service.

## [1.12.4] - 2026-12-31

Documentation only. The plugin itself works the same as in 1.12.3, so there is nothing to change after you update.

- The README now says what was checked on a real Carrier Infinity system with 1.12.3: Carrier accepted a setpoint change from Apple Home about a second after it was sent, Apple Home showed it as done only then, and it took 2 to 3 seconds end to end.
- It also lists what is still only tested with a simulated service: a change Carrier rejects or can't receive, several quick changes sent as one, and auto mode.

## [1.12.3] - 2026-12-31

HomeKit is told a change is done only after Carrier has accepted it. Tested with a simulated Carrier service.

- A change that Carrier rejects, or that can't be sent, now shows as an error in Apple Home. Before, Apple Home showed it as done and the tile went back to the old value a few seconds later, with the reason only in the log.
- A change that Carrier has not confirmed within 8 seconds is an error in Apple Home. If it had not been sent yet, it is not sent later.
- Several quick changes to the same setting are sent as one. Setting 20, then 21, then 22 sends 22 only. Before, the thermostat received all three.
- After a change, Apple Home keeps showing the new value. Before, a read in the first seconds could show the old one.
- Changes are sent half a second after you make them, not two seconds.
- In auto mode, a single target temperature sent without the heating and cooling temperatures is refused. Before, it was accepted and did nothing.
- A temperature sent together with a mode change, as a scene does, is applied to the new mode. Before, it was applied to the old one, or dropped when the old mode was auto.
- One change that fails a safety check no longer stops other changes made at the same moment.

## [1.12.2] - 2026-12-31

Now tested on a real Carrier Infinity system. The plugin itself works the same as in 1.12.1, so there is nothing to change after you update.

- The README now says what was checked on a real Carrier Infinity system (one zone, °C, heating): the switch from the original plugin, the readings, and changes in both directions. It also lists what has only been tested with a simulated service.
- Changes usually arrive in 2 to 3 seconds, not a minute or two. The README and troubleshooting page say so.
- Troubleshooting explains the one-time `illegal value` warnings on the first start after switching from the original plugin.
- Updated the tools used to build and test the plugin, clearing all 29 `npm audit` reports (1 critical, 6 high, 21 moderate, 1 low). All were in development tools. What gets installed with the plugin had none before or after.
- The README shows the Homebridge uninstall dialog in the switching steps, with **Remove plugin config?** unticked.
- The development tools moved to ESLint 10.

## [1.12.1] - 2026-12-31

Found by the Homebridge team while reviewing the plugin. Thank you!

- After a restart, tiles say **No Response** until the plugin has connected to Carrier. Before, HomeKit could show a change as done while nothing was sent, such as turning the heating off while Carrier was down.
- A wrong serial number under **Systems** no longer removes your tiles, with their rooms and automations. The log says which number to check.

## [1.12.0] - 2026-12-31

The first stable release of this fork. [1.12.0-beta.1](#1120-beta1---2026-12-31) lists everything that changed from the original plugin: right setpoints on Celsius systems, clear **No Response** when Carrier is down, and view-only until you allow changes.

New since the beta:

- The settings screen now has a **Name**, and marks which settings are required the way Homebridge expects.
- Every change is now checked with Homebridge's own plugin checks.

## [1.12.0-beta.2] - 2026-12-31

The plugin works the same as in 1.12.0-beta.1.

- First release published automatically from GitHub, with npm provenance.
- Updated the package that retries sign-ins.

## [1.12.0-beta.1] - 2026-12-31

First release of this fork, based on homebridge-carrier-infinity 1.11.4.

### Safer

- The plugin is view-only until you turn on **Allow changes from HomeKit**.
- It never guesses the temperature unit. If Carrier doesn't clearly say °F or °C, readings aren't updated and changes are refused.
- Setpoints outside 50-90 °F (10-32.5 °C) are refused, also when the gap kept between heating and cooling would cause one.
- A change that fails is dropped, not sent later along with a different one.
- A failed token refresh no longer writes your sign-in token to the log. (Klaus Fechner, [#643](https://github.com/grivkees/homebridge-carrier-infinity/pull/643))
- A refused sign-in is not repeated within minutes, which could lock your account.

### Fixed

- Celsius systems no longer show setpoints as 50 °C or higher. (Klaus Fechner, [#640](https://github.com/grivkees/homebridge-carrier-infinity/pull/640))
- The temperature unit comes from the thermostat's status. (epaul6, [#644](https://github.com/grivkees/homebridge-carrier-infinity/pull/644))
- Token refresh goes through Carrier's own service. (Zack Katz)
- Holds "until the next activity" skip schedule periods that are switched off. (Zack Katz)
- If Carrier or your internet is down when Homebridge starts, the plugin keeps trying and your tiles stay.
- New tiles show real values right away.
- An empty answer from Carrier no longer deletes your tiles.
- Tiles show **No Response** when Carrier has stopped answering, instead of an old temperature.
- Requests time out after 30 seconds instead of blocking later ones.
