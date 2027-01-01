/* eslint-disable @typescript-eslint/no-explicit-any */

import { createServer, request } from 'http';
import { AddressInfo } from 'net';
import { mockLogger } from './__mocks__/homebridge';
import { mockGetInfinitySystemsResponse, mockInfinitySystem } from './__mocks__/graphql_fixtures';
import { SystemModelGraphQL } from './api/models_graphql';
import { FeedSource, OLD_AFTER_MS, StatusFeed, feedState, isThisComputer, systemState } from './status_feed';

const NOW = Date.parse('2026-12-31T20:00:00Z');

function source(overrides: Partial<FeedSource> & { system?: any; fetchedAt?: number } = {}): FeedSource {
  const system = overrides.system ?? mockInfinitySystem();
  const fetchedAt = overrides.fetchedAt ?? NOW - 60 * 1000;
  return {
    serialNumber: 'ABC123DEF456',
    isUnreachable: false,
    peek: () => ({ system, fetchedAt }),
    ...overrides,
  };
}

interface Reply {
  code: number;
  headers: Record<string, any>;
  body: string;
}

function ask(port: number, options: { path?: string; method?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const sent = request(
      { host: '127.0.0.1', port, path: options.path ?? '/state', method: options.method ?? 'GET', headers: options.headers },
      res => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => resolve({ code: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    sent.on('error', reject);
    sent.end();
  });
}

describe('systemState', () => {
  test('before the first answer from Carrier it is starting, with no readings', () => {
    expect(systemState(source({ peek: () => undefined }), NOW)).toEqual({
      serial: 'ABC123DEF456',
      status: 'starting',
      zones: [],
    });
  });

  test('shows the readings the plugin has, in the thermostat\'s own unit', () => {
    const state = systemState(source(), NOW);
    expect(state).toMatchObject({
      serial: 'ABC123DEF456',
      status: 'live',
      seenAt: NOW - 60 * 1000,
      reportedAt: Date.parse('2025-01-15T19:30:00Z'),
      thermostatOnline: true,
      name: 'My Home',
      units: 'F',
      mode: 'auto',
      outdoorTemp: 31,
      filterUsed: 25,
    });
    expect(state.zones[0]).toEqual({
      id: '1',
      name: expect.any(String),
      temp: 72,
      humidity: 38,
      conditioning: 'off',
      fan: 'off',
      activity: 'home',
      heatSetpoint: 68,
      coolSetpoint: 74,
      hold: false,
      holdUntil: undefined,
    });
  });

  test('reports the mode and conditioning the way HomeKit is shown them', () => {
    const system = mockInfinitySystem();
    system.status.mode = 'gasheat';
    system.status.zones[0].zoneconditioning = 'active_heat';
    const state = systemState(source({ system }), NOW);
    expect(state.mode).toBe('heat');
    expect(state.zones[0].conditioning).toBe('heat');
  });

  test('is old once an answer from Carrier is overdue', () => {
    expect(systemState(source({ fetchedAt: NOW - OLD_AFTER_MS }), NOW).status).toBe('live');
    expect(systemState(source({ fetchedAt: NOW - OLD_AFTER_MS - 1 }), NOW).status).toBe('old');
  });

  test('is old when Carrier can\'t be reached, and keeps the time of the last answer', () => {
    const state = systemState(source({ isUnreachable: true }), NOW);
    expect(state.status).toBe('old');
    expect(state.seenAt).toBe(NOW - 60 * 1000);
  });

  test('is old when Carrier says the thermostat is disconnected', () => {
    const system = mockInfinitySystem();
    system.status.isDisconnected = 'on';
    expect(systemState(source({ system }), NOW)).toMatchObject({ status: 'old', thermostatOnline: false });
  });

  test('does not guess whether the thermostat is online from a value it does not know', () => {
    const system = mockInfinitySystem();
    system.status.isDisconnected = 'maybe';
    const state = systemState(source({ system }), NOW);
    expect(state.thermostatOnline).toBeUndefined();
    expect(state.status).toBe('live');
  });

  test.each(['', 'NaN', 'abc', null, undefined, 'Infinity'])('a reading of %p is left out, never shown as a number', (bad) => {
    const system = mockInfinitySystem();
    system.status.oat = bad as any;
    system.status.filtrlvl = bad as any;
    system.status.zones[0].rt = bad as any;
    system.status.zones[0].rh = bad as any;
    system.status.zones[0].htsp = bad as any;
    system.status.zones[0].clsp = bad as any;
    const state = systemState(source({ system }), NOW);
    expect(state.outdoorTemp).toBeUndefined();
    expect(state.filterUsed).toBeUndefined();
    expect(state.zones[0]).toMatchObject({ temp: undefined, humidity: undefined, heatSetpoint: undefined, coolSetpoint: undefined });
    expect(JSON.stringify(state)).not.toMatch(/null|NaN/);
  });

  test('a time Carrier sends that can\'t be read is left out', () => {
    const system = mockInfinitySystem();
    system.status.utcTime = 'soon';
    system.status.localTime = '';
    expect(systemState(source({ system }), NOW).reportedAt).toBeUndefined();
  });

  test('leaves out a zone that is turned off', () => {
    const system = mockInfinitySystem();
    system.status.zones[1].enabled = 'off';
    expect(systemState(source({ system }), NOW).zones.map(zone => zone.id)).toEqual(['1']);
  });

  test('shows a hold and when it ends', () => {
    const system = mockInfinitySystem();
    system.config.zones[0].hold = 'on';
    system.config.zones[0].otmr = '2026-12-31T22:00:00';
    expect(systemState(source({ system }), NOW).zones[0]).toMatchObject({ hold: true, holdUntil: '2026-12-31T22:00:00' });
    system.config.zones[0].otmr = null;
    expect(systemState(source({ system }), NOW).zones[0]).toMatchObject({ hold: true, holdUntil: undefined });
  });

  test('a reply with parts missing gives what it can and does not throw', () => {
    const state = systemState(source({ system: { profile: {}, status: {}, config: {} } }), NOW);
    expect(state).toMatchObject({ status: 'live', zones: [] });
  });

  test('holds nothing but the listed readings', () => {
    const state = feedState([source()], false, NOW);
    expect(Object.keys(state).sort()).toEqual(['allowChanges', 'now', 'systems', 'version']);
    expect(Object.keys(state.systems[0]).sort()).toEqual([
      'filterUsed', 'mode', 'name', 'outdoorTemp', 'reportedAt', 'seenAt', 'serial', 'status', 'thermostatOnline', 'units', 'zones',
    ]);
    expect(Object.keys(state.systems[0].zones[0]).sort()).toEqual([
      'activity', 'conditioning', 'coolSetpoint', 'fan', 'heatSetpoint', 'hold', 'holdUntil', 'humidity', 'id', 'name', 'temp',
    ]);
  });
});

describe('feedState', () => {
  test('says whether the plugin is view-only', () => {
    expect(feedState([], false, NOW)).toEqual({ version: 1, now: NOW, allowChanges: false, systems: [] });
    expect(feedState([], true, NOW).allowChanges).toBe(true);
  });
});

describe('reading the cached copy of a system', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function client() {
    return {
      username: 'testuser',
      allowChanges: false,
      log: mockLogger(),
      query: jest.fn().mockResolvedValue(mockGetInfinitySystemsResponse()),
      mutate: jest.fn(),
    } as any;
  }

  test('never asks Carrier, however often the feed is read', async () => {
    const carrier = client();
    const model = new SystemModelGraphQL(carrier, 'ABC123DEF456');
    expect(model.peek()).toBeUndefined();
    for (let i = 0; i < 100; i++) {
      feedState([model], false);
    }
    expect(carrier.query).not.toHaveBeenCalled();
    expect(carrier.mutate).not.toHaveBeenCalled();

    await model.status.fetch();
    expect(carrier.query).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 100; i++) {
      feedState([model], false);
    }
    expect(carrier.query).toHaveBeenCalledTimes(1);
    expect(carrier.mutate).not.toHaveBeenCalled();
  });

  test('gives the readings and the time of the answer once Carrier has answered', async () => {
    jest.setSystemTime(NOW);
    const model = new SystemModelGraphQL(client(), 'ABC123DEF456');
    await model.status.fetch();
    expect(model.peek()?.fetchedAt).toBe(NOW);
    expect(systemState(model, NOW + 1000)).toMatchObject({ status: 'live', seenAt: NOW, outdoorTemp: 31 });
  });
});

describe('isThisComputer', () => {
  test.each(['127.0.0.1', '127.0.0.1:8589', 'localhost', 'LOCALHOST:8589', '[::1]:8589'])('%s is this computer', (host) => {
    expect(isThisComputer(host)).toBe(true);
  });

  test.each([undefined, '', 'evil.example', 'evil.example:8589', '192.168.4.27:8589', 'homebridge.local', 'localhost.evil.example',
    '127.0.0.1.evil.example', '127.0.0.1:8589@evil.example'])('%p is not', (host) => {
    expect(isThisComputer(host)).toBe(false);
  });
});

describe('StatusFeed', () => {
  let feed: StatusFeed;
  let port: number;
  let log: ReturnType<typeof mockLogger>;
  const state = jest.fn(() => feedState([source()], false, NOW));

  beforeEach(async () => {
    state.mockClear();
    log = mockLogger();
    feed = new StatusFeed({ port: 0, log: log as any, state });
    port = await feed.start();
  });

  afterEach(() => feed.stop());

  test('answers GET /state with the readings as JSON', async () => {
    const reply = await ask(port);
    expect(reply.code).toBe(200);
    expect(reply.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(reply.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(reply.body)).toMatchObject({
      version: 1,
      allowChanges: false,
      systems: [{ serial: 'ABC123DEF456', status: 'live' }],
    });
  });

  test('lets no website read it', async () => {
    const reply = await ask(port, { headers: { Origin: 'https://evil.example' } });
    expect(reply.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('listens on this computer only', () => {
    expect(((feed as any).server.address() as AddressInfo).address).toBe('127.0.0.1');
  });

  test('says where it is, once', () => {
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith(`Status feed: http://127.0.0.1:${port}/state (read-only, this computer only).`);
  });

  test('HEAD gets the headers without the readings', async () => {
    const reply = await ask(port, { method: 'HEAD' });
    expect(reply.code).toBe(200);
    expect(reply.body).toBe('');
  });

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s is refused and reads nothing', async (method) => {
    const reply = await ask(port, { method });
    expect(reply.code).toBe(405);
    expect(reply.headers.allow).toBe('GET, HEAD');
    expect(state).not.toHaveBeenCalled();
  });

  test.each(['/', '/state/', '/config', '/state/../config', '/STATE'])('%s is not found', async (path) => {
    expect((await ask(port, { path })).code).toBe(404);
    expect(state).not.toHaveBeenCalled();
  });

  test('a query string is ignored', async () => {
    expect((await ask(port, { path: '/state?x=1' })).code).toBe(200);
  });

  test('refuses a request made under a website\'s name', async () => {
    const reply = await ask(port, { headers: { Host: `evil.example:${port}` } });
    expect(reply.code).toBe(403);
    expect(state).not.toHaveBeenCalled();
  });

  const proxy_headers = ['X-Forwarded-For', 'Forwarded', 'X-Real-IP', 'CF-Connecting-IP', 'Via'];
  test.each(proxy_headers)('refuses a request passed on by a proxy (%s)', async (header) => {
    const reply = await ask(port, { headers: { [header]: '203.0.113.9' } });
    expect(reply.code).toBe(403);
    expect(state).not.toHaveBeenCalled();
  });

  test('a failure while reading gives an error and keeps the feed up', async () => {
    state.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    expect((await ask(port)).code).toBe(500);
    expect((await ask(port)).code).toBe(200);
  });

  test('stops answering after stop', async () => {
    feed.stop();
    await expect(ask(port)).rejects.toThrow();
  });
});

describe('StatusFeed when the port is taken', () => {
  test('warns, returns 0 and does not throw', async () => {
    const other = createServer();
    await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve));
    const taken = (other.address() as AddressInfo).port;
    const log = mockLogger();
    const feed = new StatusFeed({ port: taken, log: log as any, state: () => feedState([], false) });
    try {
      await expect(feed.start()).resolves.toBe(0);
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining(`port ${taken} is in use by another program`));
      expect(log.info).not.toHaveBeenCalled();
    } finally {
      feed.stop();
      await new Promise(resolve => other.close(resolve));
    }
  });
});
