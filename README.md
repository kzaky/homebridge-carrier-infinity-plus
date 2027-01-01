<p align="center"><img src="https://raw.githubusercontent.com/kzaky/homebridge-carrier-infinity-plus/main/assets/logo.svg" width="120" alt="A house with a thermostat dial inside, blue on the cool side and orange on the warm side"></p>

# Carrier Infinity Plus for Homebridge

**Your Carrier Infinity, Bryant Evolution or Ion thermostat in Apple Home, with safety checks before anything is changed.**

If the manufacturer's app works for you, you have what you need: the plugin uses the same login. It works through their cloud, so it needs the internet.

[![npm](https://img.shields.io/npm/v/homebridge-carrier-infinity-plus?style=flat-square&logo=npm)](https://www.npmjs.com/package/homebridge-carrier-infinity-plus)
[![ci](https://img.shields.io/github/actions/workflow/status/kzaky/homebridge-carrier-infinity-plus/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/kzaky/homebridge-carrier-infinity-plus/actions/workflows/ci.yml)
[![licence](https://img.shields.io/github/license/kzaky/homebridge-carrier-infinity-plus?style=flat-square)](https://github.com/kzaky/homebridge-carrier-infinity-plus/blob/main/LICENSE)
[![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/homebridge-carrier-infinity-plus.json&style=flat-square&logo=homebridge&logoColor=white&label=)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)
[![sponsor](https://img.shields.io/github/sponsors/kzaky?style=flat-square&logo=githubsponsors&label=sponsor)](https://github.com/sponsors/kzaky)

[Troubleshooting](https://github.com/kzaky/homebridge-carrier-infinity-plus/blob/main/docs/troubleshooting.md) ·
[What's new](https://github.com/kzaky/homebridge-carrier-infinity-plus/blob/main/CHANGELOG.md) ·
[Settings](#settings) ·
[Contribute](https://github.com/kzaky/homebridge-carrier-infinity-plus/blob/main/CONTRIBUTING.md)

## Set it up

You need [Homebridge](https://homebridge.io) 1.8 or newer, or 2, on Node.js 20, 22, 24 or 26.

1. In Homebridge, open **Plugins** and search for `homebridge-carrier-infinity-plus`.
2. Install it, enter the email and password from the manufacturer's app, and save.
3. Restart Homebridge.
4. Compare Apple Home with your thermostat. The plugin is **view-only** at first.
5. If the readings match, turn on **Allow changes from HomeKit** in the settings and restart again.

### Switching from homebridge-carrier-infinity

Don't run both at once. It uses the same settings and the same tiles, so rooms and automations should stay.

1. Back up Homebridge, and turn off automations that change the thermostat.
2. Uninstall the old plugin **but keep its settings**. **Don't restart Homebridge yet:** without a Carrier plugin, it can delete your tiles.
3. Install this plugin and restart Homebridge.
4. Compare the temperatures with the manufacturer's app before you turn on **Allow changes from HomeKit**.

<p align="center"><img src="https://raw.githubusercontent.com/kzaky/homebridge-carrier-infinity-plus/main/assets/uninstall-keep-settings.jpg" width="360" alt="The Homebridge uninstall dialog for the original plugin, with the Remove plugin config box unticked"></p>

<p align="center"><em>Step 2: Homebridge ticks <strong>Remove plugin config?</strong> for you. Untick it before you press Uninstall.</em></p>

To go back, do the same the other way round. The old plugin has no view-only mode.

## What you get

| In Apple Home | What you can do |
| --- | --- |
| Thermostat for each zone | See the temperature and humidity; set the mode and temperature |
| Fan, if you choose | Auto, low, medium or high |
| Comfort activity switches, if you choose | Switch between activities such as Home, Away and Sleep |
| Humidifier and dehumidifier, if you choose | See and set humidity targets |
| Outdoor temperature and indoor humidity, if you choose | Use them in automations |

It's for systems that use the Carrier Infinity, Bryant Evolution or Ion app, including Airquest, Arcoaire, Comfortmaker, Day & Night, Heil, Keeprite and Tempstar.

## What's different from the original

This is a community-maintained fork of [homebridge-carrier-infinity](https://github.com/grivkees/homebridge-carrier-infinity) 1.11.4.

- **Celsius systems show the right setpoint.** A 19 °C setpoint could show as 50 °C.
- **View-only until you allow changes,** no guessing between °F and °C, and setpoints outside 50-90 °F (10-32.5 °C) are refused.
- **It copes with outages.** It keeps trying if Carrier is down when Homebridge starts, keeps your tiles, and shows **No Response** instead of an old temperature.
- **Your sign-in token stays out of the log.**

[Everything that changed](https://github.com/kzaky/homebridge-carrier-infinity-plus/blob/main/CHANGELOG.md)

## Know before you rely on it

- **Don't use it as your only freeze protection.** Set that on the thermostat itself, so it works without the internet.
- **A change usually arrives in a few seconds.** On the system below it took 2 to 3 seconds each way. Apple Home shows a change as done once Carrier has accepted it, and as failed if Carrier rejects it or doesn't answer within 8 seconds. The thermostat itself can take longer to follow when Carrier's service is slow.
- **Readings refresh when you open Apple Home,** and otherwise every 30 minutes, so an automation based on temperature can start late.

## Tested on a real system

<p align="center"><img src="https://raw.githubusercontent.com/kzaky/homebridge-carrier-infinity-plus/main/assets/apple-home-and-carrier-app.png" width="620" alt="The Carrier Thermostat tile in Apple Home showing Heat to 21.0 degrees, beside the Carrier app showing a 21.0 degree setpoint and heating"></p>

<p align="center"><em>Apple Home on the left and the Carrier app on the right, on the system below.</em></p>

Checked on 31 December 2026 on a Carrier Infinity system with one zone, set to °C, in heating mode, on Homebridge 2.6.0:

- **Switching from the original plugin** kept the tile, its room and its name. The settings and the child bridge carried over.
- **Readings matched the manufacturer's app:** temperature, humidity, heat setpoint and mode.
- **Changes went both ways.** Setpoints of 20, 21 and 22 °C set in Apple Home showed on the wall thermostat and in the app within 2 to 3 seconds. Changes made at the thermostat showed in Apple Home.
- **Version 1.12.3 was checked the same day.** Carrier accepted a setpoint change from Apple Home about a second after it was sent, and Apple Home showed it as done only then. The change took 2 to 3 seconds end to end, with no warnings in the log.

Not yet tried on a real system: °F systems, more than one zone, cooling, auto mode, heat pumps, and the fan, activity and humidifier options. The same goes for what happens when Carrier rejects a change or can't be reached, and for several quick changes being sent as one. The tests cover them with a simulated Carrier service. If you run one of these, [tell us how it goes](https://github.com/kzaky/homebridge-carrier-infinity-plus/issues/new/choose).

## Settings

Only the email and password are needed. Everything is in the plugin's settings in Homebridge, or in `config.json` under the platform `CarrierInfinity`.

| Option | Default | What it does |
| --- | --- | --- |
| `username` | none | The email from the manufacturer's app |
| `password` | none | The password from the manufacturer's app |
| `allowChanges` | `false` | Let Apple Home change the thermostat. While it's off, the plugin is view-only |
| `holdBehavior` | `forever` | How long a change from Apple Home holds: `forever`, `activity` (until the next scheduled activity), `for_x` (for a number of hours) or `until_x` (until a time of day) |
| `holdArgument` | none | The hours or the time, as `HH:MM`, for `for_x` and `until_x` |
| `showOutdoorTemperatureSensor` | `false` | Add the outdoor temperature |
| `showFanControl` | `false` | Add the fan |
| `showIndoorHumiditySensors` | `false` | Add each thermostat's humidity as its own sensor |
| `showZoneComfortActivityControls` | `false` | Add a switch for each comfort activity in each zone. Beta |
| `showHumidifierDehumidifier` | `false` | Add the humidifier and dehumidifier |
| `systems` | all | Serial numbers of the systems to show. Leave it empty to show them all. A number that isn't on your account removes no tiles, and the log says which one to check |
| `statusFeed` | `false` | Give other programs on the Homebridge computer the readings as JSON. Read-only. See [Status feed](docs/status-feed.md) |
| `statusFeedPort` | `8589` | The port for the status feed |

## Privacy

- Homebridge stores your password in plain text in `config.json`, as it does for every plugin. Keep that file private.
- The plugin talks only to Carrier's own sign-in and data services, over HTTPS. It collects nothing.
- Your sign-in token stays out of the log. The log does include your system's serial number and zone names, so read a log before you post it.
- The status feed is off unless you turn it on. When on, only programs on the Homebridge computer can read it, and it holds readings, zone names and the serial number. It never holds your email, password or sign-in token.

## Support this plugin

I maintain this on evenings and weekends. If it's useful to you, [sponsoring it](https://github.com/sponsors/kzaky) pays for equipment I don't own, so I can reproduce bugs on systems like yours instead of guessing. One-time amounts are welcome. Prefer a one-time tip without GitHub? [Ko-fi works too](https://ko-fi.com/kzaky).

## Help and contributing

- [Report a problem or suggest something](https://github.com/kzaky/homebridge-carrier-infinity-plus/issues/new/choose)
- [Troubleshooting](https://github.com/kzaky/homebridge-carrier-infinity-plus/blob/main/docs/troubleshooting.md)
- [Contribute code](https://github.com/kzaky/homebridge-carrier-infinity-plus/blob/main/CONTRIBUTING.md)
- [Report a security problem](https://github.com/kzaky/homebridge-carrier-infinity-plus/blob/main/SECURITY.md)

## Credits

Created by [Glenn Rivkees](https://github.com/grivkees). This fork includes work by [Klaus Fechner](https://github.com/kfechner), [epaul6](https://github.com/epaul6) and [Zack Katz](https://github.com/zackkatz), credited in the changelog.

[MIT licensed](https://github.com/kzaky/homebridge-carrier-infinity-plus/blob/main/LICENSE). Not affiliated with or endorsed by Carrier.
