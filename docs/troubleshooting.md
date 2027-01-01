# Troubleshooting

**I change the temperature and nothing happens.** The plugin is view-only at first. Check that the readings match your thermostat, then turn on **Allow changes from HomeKit** in the plugin's settings and restart Homebridge.

**The temperature or setpoint looks wrong.** Leave **Allow changes from HomeKit** off and [open an issue](https://github.com/kzaky/homebridge-carrier-infinity-plus/issues/new/choose) with what HomeKit shows, what the thermostat shows, and whether it is set to °F or °C.

**Tiles say No Response.** Carrier's service has stopped answering, or your internet is down. Check whether the Carrier, Bryant or Ion app works. The plugin recovers by itself, which can take up to 10 minutes.

**No tile appears.** Look in the Homebridge log:

| The log says | What to do |
| --- | --- |
| `assistedLogin failed` | Carrier refused the sign-in. Check your email and password in the manufacturer's app, correct them in the settings, then restart Homebridge. |
| `Carrier listed no systems` | Check that the app shows your thermostat with the same login. |
| `Could not discover devices` | Carrier couldn't be reached. The plugin tries again by itself. |

**A change takes a while to reach the thermostat.** A few seconds is usual. A minute or two can happen when Carrier's service is slow. If a change hasn't arrived after that, check that the manufacturer's app can still change the thermostat.

**The log warns about an illegal value right after switching from the original plugin.** Lines such as `number 32.2 exceeded minimum of 50` can appear once, on the first start, because the saved tile still has the old plugin's limits. They don't come back after the next restart. If they do, [open an issue](https://github.com/kzaky/homebridge-carrier-infinity-plus/issues/new/choose).

**Going back to the original plugin.** Uninstall this one, keep its settings, and install `homebridge-carrier-infinity` again.
