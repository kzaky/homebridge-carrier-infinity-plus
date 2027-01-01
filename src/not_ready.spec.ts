/* eslint-disable @typescript-eslint/no-explicit-any */
/** Restored tiles, on the real HAP library with a simulated Carrier API. */
jest.mock('typescript-memoize', () => ({
  MemoizeExpiring: () => (_t: any, _k: string, d: PropertyDescriptor) => d,
}));

import * as hap from 'hap-nodejs';
import { mockGetInfinitySystemsResponse, deepClone } from './__mocks__/graphql_fixtures';
import { mockLogger } from './__mocks__/homebridge';
import { SystemModelGraphQL } from './api/models_graphql';
import { ThermostatAccessory } from './accessory_thermostat';
import { ComfortActivityAccessory } from './accessory_comfort_activity';
import { EnvSensorAccessory } from './accessory_envsensor';
import { OutdoorTemperatureAccessory } from './accessory_oat';
import { markNotReady } from './not_ready';

const SERIAL = 'ABC123DEF456';
const NO_RESPONSE = hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE;

class Tile extends hap.Accessory {
  context: any = {};
}

function platform(restored: Record<string, Tile> = {}): any {
  const client: any = {
    username: 'u', allowChanges: true, log: mockLogger(),
    query: jest.fn(async () => deepClone(mockGetInfinitySystemsResponse())),
    mutate: jest.fn(async () => ({ ok: true })),
  };
  return {
    api: { hap, platformAccessory: Tile, registerPlatformAccessories: jest.fn(), updatePlatformAccessories: jest.fn() },
    Service: hap.Service, Characteristic: hap.Characteristic, log: mockLogger(),
    config: { showFanControl: true, showHumidifierDehumidifier: true },
    systems: { [SERIAL]: new SystemModelGraphQL(client, SERIAL) }, restored_accessories: restored, accessories: {},
  };
}

const characteristics = (tile: any): any[] => tile.services
  .flatMap((s: hap.Service) => s.characteristics.map(c => ({ name: `${s.displayName}: ${c.displayName}`, c: c as any })));
const names = (tile: any, handler: string) => characteristics(tile).filter(({ c }) => c[handler]).map(({ name }) => name);

describe.each([
  ['thermostat', ThermostatAccessory],
  ['comfort activity', ComfortActivityAccessory],
  ['humidity sensor', EnvSensorAccessory],
  ['outdoor temperature', OutdoorTemperatureAccessory],
])('a restored %s tile', (_name, Type: any) => {
  const context = { serialNumber: SERIAL, zone: '1', name: 'Tile', holdBehavior: 'forever', holdArgument: '' };
  let used: any;
  let restored: any;

  beforeEach(async () => {
    jest.useFakeTimers();
    used = new Type(platform(), context).accessory;
    await jest.advanceTimersByTimeAsync(100);
    restored = hap.Accessory.deserialize(hap.Accessory.serialize(used));
    Object.setPrototypeOf(restored, Tile.prototype);
    markNotReady(restored, hap as any);
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('covers exactly what gets a real handler later', () => {
    expect(names(used, 'getHandler').length).toBeGreaterThan(0);
    expect(names(restored, 'getHandler').sort()).toEqual(names(used, 'getHandler').sort());
    expect(names(restored, 'setHandler').sort()).toEqual(names(used, 'setHandler').sort());
  });

  test('says No Response to every read and change', async () => {
    for (const { c } of characteristics(restored)) {
      if (c.getHandler) {
        await expect(c.handleGetRequest()).rejects.toBe(NO_RESPONSE);
      }
      if (c.setHandler) {
        await expect(c.handleSetRequest(c.value)).rejects.toBe(NO_RESPONSE);
      }
    }
  });

  test('works normally once it is connected', async () => {
    const connected = new Type(platform({ [used.UUID]: restored }), context).accessory;
    expect(connected).toBe(restored);
    await jest.advanceTimersByTimeAsync(100);
    for (const { c } of characteristics(connected)) {
      if (c.getHandler) {
        await expect(c.handleGetRequest()).resolves.toBeDefined();
      }
      if (c.setHandler) {
        // A change waits for Carrier, so let the time for that pass.
        const result = c.handleSetRequest(c.value).catch((e: unknown) => e);
        await jest.advanceTimersByTimeAsync(20_000);
        expect(await result).not.toBe(NO_RESPONSE);
      }
    }
  });
});
