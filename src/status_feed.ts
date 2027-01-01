import { IncomingMessage, Server, ServerResponse, createServer } from 'http';
import type { Logger } from 'homebridge';
import { STATUS } from './api/constants';
import { SystemSnapshot, systemModeOf, zoneConditioningOf } from './api/models_graphql';

/** The plugin asks Carrier at least every 30 minutes. Past this, an answer was missed. */
export const OLD_AFTER_MS = 45 * 60 * 1000;
export const DEFAULT_FEED_PORT = 8589;
const THIS_COMPUTER = '127.0.0.1';

export interface FeedZone {
  id: string;
  name?: string;
  temp?: number;
  humidity?: number;
  /** "heat", "cool" or "off" (idle). */
  conditioning?: string;
  fan?: string;
  activity?: string;
  heatSetpoint?: number;
  coolSetpoint?: number;
  hold?: boolean;
  /** Carrier's own value for when the hold ends. Absent for a hold with no end. */
  holdUntil?: string;
}

export interface FeedSystem {
  serial: string;
  /** "old" readings are as they were, not as they are. */
  status: 'starting' | 'live' | 'old';
  /** When the plugin last got an answer from Carrier. */
  seenAt?: number;
  /** The time Carrier put on the readings. */
  reportedAt?: number;
  /** Whether Carrier says the thermostat is connected to it. Absent when Carrier doesn't say. */
  thermostatOnline?: boolean;
  name?: string;
  /** The unit of every temperature here: "F" or "C". */
  units?: string;
  mode?: string;
  outdoorTemp?: number;
  /** Percent of the filter's life used. */
  filterUsed?: number;
  zones: FeedZone[];
}

export interface FeedState {
  version: 1;
  now: number;
  /** Off means the plugin is view-only. */
  allowChanges: boolean;
  systems: FeedSystem[];
}

export interface FeedSource {
  serialNumber: string;
  isUnreachable: boolean;
  peek(): SystemSnapshot | undefined;
}

const numberOf = (value: unknown): number | undefined => {
  const n = value === undefined || value === null || value === '' ? NaN : Number(value);
  return Number.isFinite(n) ? n : undefined;
};

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

function isOnline(raw: unknown): boolean | undefined {
  if (raw === 'off' || raw === 'false' || raw === false) {
    return true;
  }
  if (raw === 'on' || raw === 'true' || raw === true) {
    return false;
  }
  return undefined;
}

/** One system as the plugin has it now. Reads the cached copy and never asks Carrier. */
export function systemState(source: FeedSource, now: number): FeedSystem {
  const snap = source.peek();
  if (!snap) {
    return { serial: source.serialNumber, status: 'starting', zones: [] };
  }
  const { status, config, profile } = snap.system;
  const online = isOnline(status?.isDisconnected);
  const isOld = source.isUnreachable || online === false || now - snap.fetchedAt > OLD_AFTER_MS;
  const config_zones = config?.zones ?? [];
  const zones = (status?.zones ?? [])
    .filter(zone => zone.enabled === STATUS.ON)
    .map((zone): FeedZone => {
      const zone_config = config_zones.find(z => z.id === zone.id);
      const hold = zone_config ? zone_config.hold === STATUS.ON : undefined;
      const conditioning = text(zone.zoneconditioning);
      return {
        id: zone.id,
        name: text(zone_config?.name),
        temp: numberOf(zone.rt),
        humidity: numberOf(zone.rh),
        conditioning: conditioning && zoneConditioningOf(conditioning),
        fan: text(zone.fan),
        activity: text(zone.currentActivity),
        heatSetpoint: numberOf(zone.htsp),
        coolSetpoint: numberOf(zone.clsp),
        hold,
        holdUntil: hold ? text(zone_config?.otmr) : undefined,
      };
    });
  const mode = text(status?.mode);
  return {
    serial: source.serialNumber,
    status: isOld ? 'old' : 'live',
    seenAt: snap.fetchedAt,
    reportedAt: numberOf(Date.parse(status?.utcTime || status?.localTime)),
    thermostatOnline: online,
    name: text(profile?.name),
    units: text(status?.cfgem),
    mode: mode && systemModeOf(mode),
    outdoorTemp: numberOf(status?.oat),
    filterUsed: numberOf(status?.filtrlvl),
    zones,
  };
}

export function feedState(sources: FeedSource[], allowChanges: boolean, now = Date.now()): FeedState {
  return { version: 1, now, allowChanges, systems: sources.map(source => systemState(source, now)) };
}

/**
 * Only this computer's own names. Otherwise a website could point its name at
 * this computer and read the feed through a browser running here.
 */
export function isThisComputer(host: string | undefined): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host ?? '');
}

const PROXY_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'via'];

export interface FeedOptions {
  port: number;
  log: Logger;
  state(): FeedState;
}

/**
 * The thermostat's readings as JSON for other programs on this computer, such
 * as a dashboard. It only shows. It has no way to change the thermostat, it
 * never asks Carrier for anything, and it can't be reached from another device.
 */
export class StatusFeed {
  private server?: Server;

  constructor(private readonly options: FeedOptions) {}

  /** The port in use, or 0 when the feed could not start. The plugin carries on either way. */
  async start(): Promise<number> {
    const limits = { requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 };
    const server = createServer(limits, (request, res) => {
      try {
        this.answer(request, res);
      } catch (error) {
        this.options.log.debug('Status feed: a request failed.', error instanceof Error ? error.message : String(error));
        if (!res.headersSent) {
          this.send(res, 500, { error: 'problem' });
        } else {
          res.destroy();
        }
      }
    });
    server.maxConnections = 16;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.options.port, THIS_COMPUTER, () => {
          server.off('error', reject);
          resolve();
        });
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      this.options.log.warn(
        `Status feed: not started, because port ${this.options.port} ` +
        `${code === 'EADDRINUSE' ? 'is in use by another program' : `could not be opened (${code})`}. ` +
        'Choose another port in the plugin settings. Everything else works as usual.',
      );
      return 0;
    }
    server.on('error', error => this.options.log.debug('Status feed:', error.message));
    this.server = server;
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    this.options.log.info(`Status feed: http://${THIS_COMPUTER}:${port}/state (read-only, this computer only).`);
    return port;
  }

  stop(): void {
    this.server?.close();
    this.server?.closeAllConnections?.();
    this.server = undefined;
  }

  private answer(request: IncomingMessage, res: ServerResponse): void {
    if (!isThisComputer(request.headers.host) || PROXY_HEADERS.some(header => header in request.headers)) {
      return this.send(res, 403, { error: 'this computer only' });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return this.send(res, 405, { error: 'read-only' });
    }
    if ((request.url ?? '').split('?')[0] !== '/state') {
      return this.send(res, 404, { error: 'not found' });
    }
    this.send(res, 200, this.options.state(), request.method === 'HEAD');
  }

  private send(res: ServerResponse, code: number, body: object, headOnly = false): void {
    const json = JSON.stringify(body);
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(json),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(headOnly ? undefined : json);
  }
}
