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
const { TargetTemperature, CurrentTemperature, TargetHeatingCoolingState } = hap.Characteristic;

async function setup({ unit = 'C', configUnit = unit, setpoint = '19.0', room = '20.5', allowChanges = true }: any = {}) {
  const cloud: any = mockGetInfinitySystemsResponse();
  const { status, config } = cloud.infinitySystems[0];
  status.cfgem = unit;
  config.cfgem = configUnit;
  config.mode = 'heat';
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
  const write = async (type: any, value: any) => {
    const result = await service.getCharacteristic(type).handleSetRequest(value).then(() => 'ok', () => 'refused');
    await jest.advanceTimersByTimeAsync(20_000);
    return result;
  };
  const sent = () => client.mutate.mock.calls.map((c: any[]) => c[1].input);
  return { cloud, client, system, service, read, write, sent };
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
    await t.system.config.setZoneActivityManualHold('1', null, 32, '');
    await jest.advanceTimersByTimeAsync(20_000);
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
    await t.system.config.setZoneActivityManualHold('1', null, 20, '');
    t.cloud.infinitySystems[0].status.cfgem = 'F';
    await jest.advanceTimersByTimeAsync(20_000);
    expect(t.sent()).toEqual([]);
    expect(t.system.config.mutations).toEqual([]);
  });

  test('a failed change is dropped, not sent later with another one', async () => {
    const t = await setup();
    const online = t.client.query.getMockImplementation();
    t.client.query.mockImplementation(async () => {
      throw new Error('ECONNREFUSED');
    });
    t.system.config.setMode('off');
    await jest.advanceTimersByTimeAsync(20_000);
    t.client.query.mockImplementation(online);
    await t.system.config.setMode('heat');
    await jest.advanceTimersByTimeAsync(20_000);
    expect(t.sent().map((i: any) => i.mode)).toEqual(['heat']);
  });

  test('a failed change does not drop one queued while it was being sent', async () => {
    const t = await setup();
    t.client.mutate.mockImplementationOnce(async () => {
      await new Promise(r => setTimeout(r, 4000));
      throw new Error('ETIMEDOUT');
    });
    t.system.config.setMode('cool');
    await jest.advanceTimersByTimeAsync(3000);
    t.system.config.setMode('heat');
    await jest.advanceTimersByTimeAsync(20_000);
    expect(t.sent().map((i: any) => i.mode)).toEqual(['cool', 'heat']);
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
