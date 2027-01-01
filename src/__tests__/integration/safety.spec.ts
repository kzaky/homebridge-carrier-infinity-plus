/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Runs the thermostat accessory on the real HAP library with a simulated
 * Carrier API. Readings come from a one-zone Celsius system in heat mode
 * (room 20.5, away setpoint 19.0) that HomeKit showed as "Heat to 50.0".
 */
jest.mock('typescript-memoize', () => ({
  MemoizeExpiring: () => (_t: any, _k: string, d: PropertyDescriptor) => d,
}));

import * as hap from 'hap-nodejs';
import { mockGetInfinitySystemsResponse, deepClone } from '../../__mocks__/graphql_fixtures';
import { mockLogger } from '../../__mocks__/homebridge';
import { SystemModelGraphQL } from '../../api/models_graphql';
import { ThermostatAccessory } from '../../accessory_thermostat';

const SERIAL = 'ABC123DEF456';
const {
  TargetTemperature, CurrentTemperature, TargetHeatingCoolingState,
  HeatingThresholdTemperature, CoolingThresholdTemperature,
} = hap.Characteristic;

async function setup({ unit = 'C', configUnit = unit, setpoint = '19.0', room = '20.5', allowChanges = true, mode = 'heat' }: any = {}) {
  const cloud: any = mockGetInfinitySystemsResponse();
  const { status, config } = cloud.infinitySystems[0];
  status.cfgem = unit;
  config.cfgem = configUnit;
  config.mode = mode;
  status.zones = [{ ...status.zones[0], rt: room, currentActivity: 'away' }];
  config.zones = [config.zones[0]];
  Object.assign(config.zones[0], { hold: 'on', holdActivity: 'away' });
  const celsius = unit === 'C';
  for (const a of config.zones[0].activities) {
    a.htsp = a.type === 'away' ? setpoint : (celsius ? '20.0' : '68');
    a.clsp = celsius ? '25.0' : '77';
  }
  const client: any = {
    username: 'u', allowChanges, log: mockLogger(),
    query: jest.fn(async () => deepClone(cloud)),
    mutate: jest.fn(async () => ({ ok: true })),
  };
  const system: any = new SystemModelGraphQL(client, SERIAL);
  class PlatformAccessory extends hap.Accessory {
    context: any = {};
  }
  const platform: any = {
    api: { hap, platformAccessory: PlatformAccessory, registerPlatformAccessories: jest.fn(), updatePlatformAccessories: jest.fn() },
    Service: hap.Service, Characteristic: hap.Characteristic, config: {}, log: mockLogger(),
    systems: { [SERIAL]: system }, restored_accessories: {}, accessories: {},
  };
  const accessory: any = new ThermostatAccessory(platform, {
    serialNumber: SERIAL, zone: '1', name: 'Thermostat', holdBehavior: 'forever', holdArgument: '',
  });
  await jest.advanceTimersByTimeAsync(100);
  const service = accessory.service as hap.Service;
  const read = async (type: any) => {
    await service.getCharacteristic(type).handleGetRequest();
    await jest.advanceTimersByTimeAsync(100);
    return service.getCharacteristic(type).value;
  };
  // What HomeKit is told about a change: 'ok', 'refused' by a safety check,
  // or 'not delivered' to Carrier.
  const outcome = (request: Promise<unknown>) => request.then(() => 'ok', (status: unknown) => (
    status === hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE ? 'not delivered' : 'refused'
  ));
  const begin = (type: any, value: any) => outcome(service.getCharacteristic(type).handleSetRequest(value));
  const write = async (type: any, value: any) => {
    const result = begin(type, value);
    await jest.advanceTimersByTimeAsync(20_000);
    return result;
  };
  // Carrier's copy follows the changes it accepts, as the real service does.
  const carrierApplies = () => client.mutate.mockImplementation(async (_m: string, { input }: any) => {
    const target = input.activityType
      ? config.zones[0].activities.find((a: any) => a.type === input.activityType)
      : input.zoneId ? config.zones[0] : config;
    for (const [key, value] of Object.entries(input)) {
      if (!['serial', 'zoneId', 'activityType'].includes(key)) {
        target[key] = value;
      }
    }
    return { ok: true };
  });
  const sent = () => client.mutate.mock.calls.map((c: any[]) => c[1].input);
  return { cloud, client, system, service, read, write, begin, sent, carrierApplies };
}

describe('thermostat safety, on real HAP characteristics', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('a Celsius system shows its real setpoint, not 50', async () => {
    const t = await setup();
    expect(await t.read(CurrentTemperature)).toBe(20.5);
    expect(await t.read(TargetTemperature)).toBe(19);
    expect(t.service.getCharacteristic(TargetTemperature).props).toMatchObject({ minValue: 10, maxValue: 32.2 });
  });

  test('a new tile has its real values without being asked', async () => {
    const t = await setup();
    expect(t.service.getCharacteristic(CurrentTemperature).value).toBe(20.5);
    expect(t.service.getCharacteristic(TargetTemperature).value).toBe(19);
  });

  test('a Fahrenheit system shows converted values even if config reports C', async () => {
    const t = await setup({ unit: 'F', configUnit: 'C', setpoint: '66', room: '68' });
    expect(await t.read(CurrentTemperature)).toBe(20);
    expect(await t.read(TargetTemperature)).toBe(18.9);
  });

  test('view-only: no setpoint or mode change is sent', async () => {
    const t = await setup({ allowChanges: false });
    expect(await t.write(TargetTemperature, 21)).toBe('refused');
    expect(await t.write(TargetHeatingCoolingState, TargetHeatingCoolingState.OFF)).toBe('refused');
    expect(t.sent()).toEqual([]);
    expect(await t.read(TargetTemperature)).toBe(19);
  });

  test('an allowed change is sent in the unit of the thermostat', async () => {
    const c = await setup();
    expect(await c.write(TargetTemperature, 20)).toBe('ok');
    expect(c.sent()[0]).toMatchObject({ zoneId: '1', activityType: 'manual', htsp: '20.0' });
    const f = await setup({ unit: 'F', setpoint: '66', room: '68' });
    expect(await f.write(TargetTemperature, 20)).toBe('ok');
    expect(f.sent()[0]).toMatchObject({ htsp: '68.0' });
  });

  test.each([[50], [9], [33], [NaN]])('a setpoint of %d C is refused', async (value) => {
    const t = await setup();
    await expect(t.system.config.setZoneActivityManualHold('1', null, value, '')).rejects.toThrow('outside');
    await jest.advanceTimersByTimeAsync(20_000);
    expect(t.sent()).toEqual([]);
  });

  test('the gap kept between heating and cooling cannot leave the limits', async () => {
    const t = await setup();
    const change = t.system.config.setZoneActivityManualHold('1', null, 32, '');
    const refused = expect(change).rejects.toThrow('outside');
    await jest.advanceTimersByTimeAsync(20_000);
    await refused;
    expect(t.sent()).toEqual([]);
    expect(t.system.config.mutations).toEqual([]);
  });

  test.each([[undefined], [''], ['X']])('unit %p: nothing is shown wrongly or sent', async (unit) => {
    const t = await setup();
    await t.read(TargetTemperature);
    t.cloud.infinitySystems[0].status.cfgem = unit;
    expect(await t.read(TargetTemperature)).toBe(19);
    expect(await t.write(TargetTemperature, 21)).toBe('refused');
    expect(t.sent()).toEqual([]);
  });

  test('nothing is sent, not even the hold, if the unit changes before sending', async () => {
    const t = await setup();
    const change = t.system.config.setZoneActivityManualHold('1', null, 20, '');
    const refused = expect(change).rejects.toThrow('unit changed');
    await jest.advanceTimersByTimeAsync(10);
    t.cloud.infinitySystems[0].status.cfgem = 'F';
    await jest.advanceTimersByTimeAsync(20_000);
    await refused;
    expect(t.sent()).toEqual([]);
    expect(t.system.config.mutations).toEqual([]);
  });

  test('a failed change is dropped, not sent later with another one', async () => {
    const t = await setup();
    const online = t.client.query.getMockImplementation();
    t.client.query.mockImplementation(async () => {
      throw new Error('ECONNREFUSED');
    });
    expect(await t.write(TargetHeatingCoolingState, TargetHeatingCoolingState.OFF)).toBe('not delivered');
    t.client.query.mockImplementation(online);
    expect(await t.write(TargetHeatingCoolingState, TargetHeatingCoolingState.HEAT)).toBe('ok');
    expect(t.sent().map((i: any) => i.mode)).toEqual(['heat']);
  });

  test('a failed change does not drop one queued while it was being sent', async () => {
    const t = await setup();
    t.client.mutate.mockImplementationOnce(async () => {
      await new Promise(r => setTimeout(r, 4000));
      throw new Error('ETIMEDOUT');
    });
    const cool = t.begin(TargetHeatingCoolingState, TargetHeatingCoolingState.COOL);
    await jest.advanceTimersByTimeAsync(3000);
    const heat = t.begin(TargetHeatingCoolingState, TargetHeatingCoolingState.HEAT);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await cool).toBe('not delivered');
    expect(await heat).toBe('ok');
    expect(t.sent().map((i: any) => i.mode)).toEqual(['cool', 'heat']);
  });

  // HomeKit must not show a change as done before Carrier has accepted it.

  test('a change is not reported as done until Carrier has accepted it', async () => {
    const t = await setup();
    let done = false;
    const result = t.begin(TargetTemperature, 21).then((r: string) => {
      done = true;
      return r;
    });
    await jest.advanceTimersByTimeAsync(400);
    expect(done).toBe(false);
    expect(t.sent()).toEqual([]);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await result).toBe('ok');
    expect(t.sent()).toEqual([
      expect.objectContaining({ activityType: 'manual', htsp: '21.0' }),
      expect.objectContaining({ hold: 'on', holdActivity: 'manual' }),
    ]);
  });

  test('a change Carrier rejects is an error in HomeKit, and the real value stays', async () => {
    const t = await setup();
    t.client.mutate.mockRejectedValue(new Error('Request failed with status code 500'));
    expect(await t.write(TargetTemperature, 21)).toBe('not delivered');
    expect(await t.read(TargetTemperature)).toBe(19);
    expect(t.system.config.mutations).toEqual([]);
  });

  test('if the setpoints are accepted and the hold is not, the change is an error', async () => {
    const t = await setup();
    t.client.mutate.mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new Error('ETIMEDOUT'));
    expect(await t.write(TargetTemperature, 21)).toBe('not delivered');
  });

  test('a change Carrier is too slow to confirm is an error before HomeKit gives up', async () => {
    const t = await setup();
    t.client.mutate.mockImplementation(() => new Promise(r => setTimeout(() => r({ ok: true }), 25_000)));
    let told: string | undefined;
    t.begin(TargetTemperature, 21).then((r: string) => {
      told = r;
    });
    await jest.advanceTimersByTimeAsync(7900);
    expect(told).toBeUndefined();
    await jest.advanceTimersByTimeAsync(200);
    expect(told).toBe('not delivered');
    await jest.advanceTimersByTimeAsync(60_000);
  });

  test('a change that timed out before it was sent is never sent late', async () => {
    const t = await setup();
    const online = t.client.query.getMockImplementation();
    t.client.query.mockImplementationOnce(async () => {
      await new Promise(r => setTimeout(r, 12_000));
      return online();
    });
    expect(await t.write(TargetTemperature, 21)).toBe('not delivered');
    await jest.advanceTimersByTimeAsync(60_000);
    expect(t.sent()).toEqual([]);
    expect(t.system.config.mutations).toEqual([]);
  });

  test('of several quick changes, only the last setpoint reaches the thermostat', async () => {
    const t = await setup();
    const results = [t.begin(TargetTemperature, 20)];
    await jest.advanceTimersByTimeAsync(150);
    results.push(t.begin(TargetTemperature, 21));
    await jest.advanceTimersByTimeAsync(150);
    results.push(t.begin(TargetTemperature, 22));
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await Promise.all(results)).toEqual(['ok', 'ok', 'ok']);
    expect(t.sent()).toEqual([
      expect.objectContaining({ activityType: 'manual', htsp: '22.0' }),
      expect.objectContaining({ hold: 'on', holdActivity: 'manual' }),
    ]);
  });

  test('the setpoints are sent before the hold that uses them', async () => {
    const t = await setup({ mode: 'auto' });
    const results = [t.begin(HeatingThresholdTemperature, 20), t.begin(CoolingThresholdTemperature, 24)];
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await Promise.all(results)).toEqual(['ok', 'ok']);
    expect(t.sent()).toEqual([
      expect.objectContaining({ activityType: 'manual', htsp: '20.0', clsp: '24.0' }),
      expect.objectContaining({ hold: 'on', holdActivity: 'manual' }),
    ]);
  });

  test('one unsafe change in a batch is refused without stopping a safe one', async () => {
    const t = await setup();
    const mode = t.begin(TargetHeatingCoolingState, TargetHeatingCoolingState.OFF);
    const unsafe = t.system.config.setZoneActivityManualHold('1', null, 32, '').then(() => 'ok', () => 'refused');
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await mode).toBe('ok');
    expect(await unsafe).toBe('refused');
    expect(t.sent()).toEqual([expect.objectContaining({ mode: 'off' })]);
  });

  test('right after a change, HomeKit reads the new value, not the old one', async () => {
    const t = await setup();
    t.carrierApplies();
    const result = t.begin(TargetTemperature, 21);
    await jest.advanceTimersByTimeAsync(1000);
    expect(await result).toBe('ok');
    expect(t.service.getCharacteristic(TargetTemperature).value).toBe(21);
    expect(await t.read(TargetTemperature)).toBe(21);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await t.read(TargetTemperature)).toBe(21);
  });

  test('if Carrier accepts a change and then reports the old value, HomeKit shows the old value', async () => {
    const t = await setup();
    expect(await t.write(TargetTemperature, 21)).toBe('ok');
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await t.read(TargetTemperature)).toBe(19);
  });

  test('a second change made while the first is being checked is sent without waiting', async () => {
    const t = await setup();
    t.carrierApplies();
    const first = t.begin(TargetTemperature, 20);
    await jest.advanceTimersByTimeAsync(1500);
    expect(await first).toBe('ok');
    // The first change is now in its 5-second check.
    const second = t.begin(TargetTemperature, 22);
    await jest.advanceTimersByTimeAsync(1500);
    expect(await second).toBe('ok');
    expect(t.sent().filter((i: any) => i.htsp).map((i: any) => i.htsp)).toEqual(['20.0', '22.0']);
  });

  // Auto mode: the heating and cooling temperatures carry the change.

  test('auto mode: a target temperature sent alone is refused, not silently ignored', async () => {
    const t = await setup({ mode: 'auto' });
    // Long enough since any range change made by an earlier test.
    await jest.advanceTimersByTimeAsync(60_000);
    expect(await t.write(TargetTemperature, 22)).toBe('refused');
    expect(t.sent()).toEqual([]);
  });

  test('auto mode: a target temperature sent with the range does not fail the change', async () => {
    const t = await setup({ mode: 'auto' });
    const results = [
      t.begin(TargetTemperature, 22),
      t.begin(HeatingThresholdTemperature, 20),
      t.begin(CoolingThresholdTemperature, 24),
    ];
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await Promise.all(results)).toEqual(['ok', 'ok', 'ok']);
    expect(t.sent()[0]).toMatchObject({ htsp: '20.0', clsp: '24.0' });
  });

  test('a temperature sent with a change from auto to heat is applied as the heating setpoint', async () => {
    const t = await setup({ mode: 'auto' });
    const results = [
      t.begin(TargetHeatingCoolingState, TargetHeatingCoolingState.HEAT),
      t.begin(TargetTemperature, 21),
    ];
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await Promise.all(results)).toEqual(['ok', 'ok']);
    expect(t.sent()).toEqual([
      expect.objectContaining({ mode: 'heat' }),
      expect.objectContaining({ activityType: 'manual', htsp: '21.0' }),
      expect.objectContaining({ hold: 'on', holdActivity: 'manual' }),
    ]);
  });

  test('shows No Response while Carrier is unreachable, then recovers', async () => {
    const t = await setup();
    await t.read(TargetTemperature);
    const online = t.client.query.getMockImplementation();
    t.client.query.mockImplementation(async () => {
      throw new Error('ETIMEDOUT');
    });
    const target = t.service.getCharacteristic(TargetTemperature);
    await jest.advanceTimersByTimeAsync(60_000);
    await t.read(TargetTemperature); // first failure: still shows the last value
    await jest.advanceTimersByTimeAsync(60_000);
    await t.read(TargetTemperature);
    await expect(target.handleGetRequest()).rejects.toBe(hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    t.client.query.mockImplementation(online);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    await target.handleGetRequest().catch(() => undefined);
    await jest.advanceTimersByTimeAsync(100);
    expect(await t.read(TargetTemperature)).toBe(19);
  });
});
