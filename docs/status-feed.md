# Status feed

The status feed gives other programs on the Homebridge computer the thermostat's readings as JSON. It is meant for a dashboard or a script. It is off by default.

## Turn it on

In the plugin's settings, turn on **Status feed for other programs on this computer**, or add this to the `CarrierInfinity` platform in `config.json`:

```json
"statusFeed": true,
"statusFeedPort": 8589
```

Restart Homebridge. The log shows the address:

```
Status feed: http://127.0.0.1:8589/state (read-only, this computer only).
```

Try it on the Homebridge computer:

```sh
curl http://127.0.0.1:8589/state
```

## What it does and doesn't do

- It is read-only. It answers `GET /state` and nothing else, and it has no way to change the thermostat.
- It listens on `127.0.0.1`, so only programs on the Homebridge computer can read it. A phone, a tablet or another computer can't. It also refuses requests that arrive through a proxy or under another host name.
- It shows what the plugin already has. Reading it, however often, sends nothing to Carrier.
- It holds readings only. Your email, password and sign-in token are not in it. It does include the system's serial number and your zone names.
- If the port is in use, the log says so and the rest of the plugin works as usual.

To show the readings on another device, run a program on the Homebridge computer that reads the feed and serves its own page. Don't put the feed itself behind a proxy.

## The reply

```json
{
  "version": 1,
  "now": 1798761600000,
  "allowChanges": false,
  "systems": [
    {
      "serial": "1234W123456",
      "status": "live",
      "seenAt": 1798761540000,
      "reportedAt": 1798761480000,
      "thermostatOnline": true,
      "name": "My Home",
      "units": "C",
      "mode": "heat",
      "outdoorTemp": -4,
      "filterUsed": 25,
      "zones": [
        {
          "id": "1",
          "name": "ZONE 1",
          "temp": 20.5,
          "humidity": 38,
          "conditioning": "heat",
          "fan": "off",
          "activity": "home",
          "heatSetpoint": 21,
          "coolSetpoint": 25,
          "hold": false
        }
      ]
    }
  ]
}
```

Times are milliseconds since 1970 (UTC).

| Field | Meaning |
| --- | --- |
| `allowChanges` | `false` means the plugin is view-only |
| `status` | `starting`: Carrier has not answered yet, so there are no readings. `live`: the readings are current. `old`: the readings are as they were, not as they are |
| `seenAt` | When the plugin last got an answer from Carrier |
| `reportedAt` | The time Carrier put on the readings |
| `thermostatOnline` | Whether Carrier says the thermostat is connected to it. Left out when Carrier doesn't say |
| `units` | The unit of every temperature in that system: `F` or `C` |
| `mode` | `off`, `heat`, `cool`, `auto` or `fanonly` |
| `filterUsed` | Percent of the filter's life used |
| `conditioning` | What the zone is doing now: `heat`, `cool` or `off` (idle) |
| `hold`, `holdUntil` | Whether a hold is on, and Carrier's own value for when it ends. A hold with no end has no `holdUntil` |

A reading is `old` when Carrier can't be reached, when Carrier says the thermostat is disconnected, or when the last answer is more than 45 minutes old. The plugin asks Carrier at least every 30 minutes.

A reading the plugin doesn't have is left out. It is never sent as 0 or `null`. Zones that are turned off are left out.

`version` changes only if a field is removed or changes meaning. New fields can appear without a new version.
