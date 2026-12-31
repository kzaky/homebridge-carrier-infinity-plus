# Homebridge Carrier Infinity Plus

Homebridge plugin for Carrier Infinity, Bryant Evolution and ICP Brands Ion thermostats (Airquest, Arcoaire, Comfortmaker, Day & Night, Heil, Keeprite, Tempstar). It talks directly to the manufacturer's cloud, so it doesn't need Infinitude or Infinitive.

This is a community-maintained fork of [homebridge-carrier-infinity](https://github.com/grivkees/homebridge-carrier-infinity). It isn't affiliated with or endorsed by Carrier.

> **Beta.** Tested with a simulated Carrier service, not yet on a real thermostat.

## What's different from 1.11.4

- **View-only until you allow changes.** Check that the readings are right, then turn on "Allow changes from HomeKit" in the settings.
- **Celsius systems show the right setpoint.** The limits were sent to HomeKit as 50-90 °C, so a 19 °C setpoint could show as 50 °C.
- **No guessing the temperature unit.** If the unit isn't clearly °F or °C, readings aren't updated and changes are refused.
- **Setpoints outside 50-90 °F (10-32.5 °C) are refused.**
- **A change that fails is dropped**, not sent later along with a different one.
- **Your sign-in token is no longer written to the log** when a token refresh fails.
- **Token refresh** goes through Carrier's own service.
- **Holds "until the next activity"** skip schedule periods that are switched off.
- **Requests time out after 30 seconds** instead of blocking later ones.

## Switching from homebridge-carrier-infinity

Don't run both plugins at once.

1. Note your thermostat's mode, setpoints and hold.
2. Back up Homebridge.
3. Uninstall `homebridge-carrier-infinity`. If you're asked whether to delete its settings, keep them.
4. Install `homebridge-carrier-infinity-plus` and restart Homebridge. It uses the same settings and the same accessories.
5. Compare HomeKit with the thermostat before you turn on "Allow changes from HomeKit".

## Contributing

Issues and pull requests are welcome. `npm ci`, `npm run lint` and `npm test` should pass, and tests must use the simulated client, never Carrier's servers. Remove passwords, tokens and serial numbers from logs before posting them.

If a change affects what is sent to a thermostat, say how you tested it and on what system.

## Credits

Created by [Glenn Rivkees](https://github.com/grivkees). This fork also includes work by [Klaus Fechner](https://github.com/kfechner) ([#640](https://github.com/grivkees/homebridge-carrier-infinity/pull/640), [#643](https://github.com/grivkees/homebridge-carrier-infinity/pull/643)), [epaul6](https://github.com/epaul6) ([#644](https://github.com/grivkees/homebridge-carrier-infinity/pull/644)) and [Zack Katz](https://github.com/zackkatz) (token refresh and schedule fixes). Their commits are kept in the history.

[MIT licensed](LICENSE).
