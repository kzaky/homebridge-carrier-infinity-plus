/**
 * GraphQL-based Models for Carrier Infinity API
 *
 * This file implements the same model interfaces as models.ts but uses
 * the GraphQL API instead of the REST API. The public API remains unchanged
 * to maintain backward compatibility with accessory and characteristic code.
 */

import {
  processSetpointDeadband,
  convertSystemHum2CharHum,
  convertCharHum2SystemHum,
  convertSystemDehum2CharDehum,
  convertCharDehum2SystemDehum,
} from '../helpers';
import { MemoizeExpiring } from 'typescript-memoize';
import { Mutex, tryAcquire, E_ALREADY_LOCKED, E_CANCELED, E_TIMEOUT } from 'async-mutex';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Logger } from 'homebridge';
import hash from 'object-hash';
import { PrefixLogger } from '../helper_logging';
import { InfinityGraphQLClient } from './graphql_client';
import Axios, { AxiosError } from 'axios';
import EventEmitter from 'events';

import {
  InfinitySystem,
  InfinitySystemProfile,
  InfinitySystemStatus,
  InfinitySystemConfig,
  InfinityZoneConfig,
  InfinityZoneActivity,
  InfinityZoneStatus,
  GetInfinitySystemsResponse,
  GetUserResponse,
} from './interface_graphql_system';
import {
  InfinityConfigInput,
  InfinityZoneActivityInput,
  InfinityZoneConfigInput,
  UpdateInfinityConfigResponse,
  UpdateInfinityZoneActivityResponse,
  UpdateInfinityZoneConfigResponse,
} from './interface_graphql_mutations';
import {
  GET_INFINITY_SYSTEMS,
  GET_USER,
  UPDATE_INFINITY_CONFIG,
  UPDATE_INFINITY_ZONE_ACTIVITY,
  UPDATE_INFINITY_ZONE_CONFIG,
} from './graphql_operations';
import { ACTIVITY, SYSTEM_MODE, STATUS, SUBSCRIPTION } from './constants';

// Setpoints HomeKit may request, per unit (50-90F). Matches getTempBounds().
const SETPOINT_LIMITS: Record<string, [number, number]> = { F: [50, 90], C: [10, 32.5] };

function requireKnownUnit(unit: unknown): string {
  if (unit !== 'F' && unit !== 'C') {
    throw new Error(`Unknown temperature unit '${unit}' reported by the Carrier API`);
  }
  return unit;
}

/**
 * Base model for GraphQL API interactions
 *
 * Similar to the old BaseModel but works with GraphQL and JSON instead of REST and XML
 */
/** The mode HomeKit is shown for what Carrier reports the system is doing. */
export function systemModeOf(raw_mode: string): string {
  switch(raw_mode) {
    case 'gasheat':
    case 'electric':
    case 'hpheat':
      return SYSTEM_MODE.HEAT;
    case 'dehumidify':
      return SYSTEM_MODE.COOL;
    default:
      return raw_mode;
  }
}

/** Whether a zone is heating, cooling or idle, from what Carrier reports. */
export function zoneConditioningOf(raw_mode: string): string {
  switch(raw_mode) {
    case 'active_heat':
    case 'prep_heat':
    case 'pending_heat':
      return SYSTEM_MODE.HEAT;
    case 'active_cool':
    case 'prep_cool':
    case 'pending_cool':
      return SYSTEM_MODE.COOL;
    case 'idle':
      return SYSTEM_MODE.OFF;
    default:
      return raw_mode;
  }
}

/** What the plugin last got from Carrier, and when. */
export interface SystemSnapshot {
  system: InfinitySystem;
  fetchedAt: number;
}

abstract class BaseModelGraphQL {
  protected data_object!: object;
  protected data_object_hash?: string;
  protected HASH_IGNORE_KEYS = new Set<string>();
  protected write_lock: Mutex;
  protected log: Logger = new PrefixLogger(this.graphql_client.log, 'API');

  // Exponential backoff state for API errors (#397)
  private consecutiveFailures = 0;
  private backoffUntil = 0;
  private static readonly BACKOFF_BASE_MS = 30 * 1000;         // 30 seconds initial backoff
  private static readonly BACKOFF_MAX_MS = 10 * 60 * 1000;     // 10 minutes max backoff

  constructor(
    protected readonly graphql_client: InfinityGraphQLClient,
  ) {
    this.write_lock = new Mutex();
  }

  protected hashDataObject(data?: object): string {
    return hash(
      data || this.data_object,
      {excludeKeys: (key) => {
        return this.HASH_IGNORE_KEYS.has(key);
      }},
    );
  }

  /** Two failures in a row: what we have may be old. */
  get isUnreachable(): boolean {
    return this.consecutiveFailures >= 2;
  }

  /** Whether initial data has been successfully loaded */
  get isDataAvailable(): boolean {
    return this.data_object !== undefined;
  }

  @MemoizeExpiring(10 * 1000)
  async fetch(): Promise<void> {
    // Exponential backoff: skip fetch if still in backoff period (#397)
    if (Date.now() < this.backoffUntil) {
      this.log.debug(`Backing off API calls for ${Math.round((this.backoffUntil - Date.now()) / 1000)}s more`);
      return;
    }

    // If push is ongoing, skip this update fetch. The push will do a fetch.
    try {
      await tryAcquire(this.write_lock).runExclusive(async () => {
        await this.forceFetch();
      });
      // Success: reset backoff
      if (this.consecutiveFailures > 0) {
        this.log.info('API connection restored after backoff.');
      }
      this.consecutiveFailures = 0;
      this.backoffUntil = 0;
    } catch (e) {
      if (e === E_ALREADY_LOCKED) {
        return;
      } else if (e === E_TIMEOUT || e === E_CANCELED) {
        this.log.error(`Deadlock on fetch ${e}. Report bug: https://bit.ly/3igbU7D`);
      } else {
        this.consecutiveFailures++;
        const backoffMs = Math.min(
          BaseModelGraphQL.BACKOFF_BASE_MS * Math.pow(2, this.consecutiveFailures - 1),
          BaseModelGraphQL.BACKOFF_MAX_MS,
        );
        this.backoffUntil = Date.now() + backoffMs;
        const errorMessage = Axios.isAxiosError(e) ? (e as AxiosError).message : String(e);
        this.log.error(
          `Failed to fetch updates (attempt ${this.consecutiveFailures},` +
          ` backing off ${Math.round(backoffMs / 1000)}s): `,
          errorMessage,
        );
      }
    }
  }

  protected abstract forceFetch(): Promise<void>;
}

/**
 * Locations Model - GraphQL Version
 *
 * Fetches user information and discovers available systems
 */
export class LocationsModelGraphQL extends BaseModelGraphQL {
  protected data_object!: GetUserResponse;

  protected async forceFetch(): Promise<void> {
    const response = await this.graphql_client.query<GetUserResponse>(
      GET_USER,
      { userName: this.graphql_client.username },
    );
    this.data_object = response;
    this.data_object_hash = this.hashDataObject(response);
  }

  async getSystems(): Promise<string[]> {
    await this.fetch();
    if (!this.isDataAvailable) {
      throw new Error('Could not retrieve systems (API has not responded successfully)');
    }
    const systems: string[] = [];

    // Extract serial numbers from user locations
    for (const location of this.data_object.user.locations) {
      for (const system of location.systems) {
        systems.push(system.profile.serial);
      }
    }

    return systems;
  }
}

/**
 * Unified System Model - GraphQL Version
 *
 * This model fetches all system data (profile + status + config) in a single GraphQL query.
 * The old REST API required 3 separate calls. This unified approach is more efficient.
 */
class UnifiedSystemModelGraphQL extends BaseModelGraphQL {
  protected data_object!: InfinitySystem;
  protected HASH_IGNORE_KEYS = new Set<string>(['timestamp', 'localTime', 'etag']);
  private last_updated = 0;
  private fetched_at = 0;

  constructor(
    protected readonly graphql_client: InfinityGraphQLClient,
    public readonly serialNumber: string,
    protected readonly log: Logger,
    protected readonly events: EventEmitter,
  ) {
    super(graphql_client);
  }

  protected async forceFetch(): Promise<void> {
    const old_hash = this.data_object_hash;

    // Single GraphQL query fetches profile, status, AND config
    const response = await this.graphql_client.query<GetInfinitySystemsResponse>(
      GET_INFINITY_SYSTEMS,
      { userName: this.graphql_client.username },
    );

    // Find our system in the response
    const system = response.infinitySystems.find(s => s.profile.serial === this.serialNumber);
    if (!system) {
      throw new Error(`System ${this.serialNumber} not found in GraphQL response`);
    }

    this.data_object = system;
    this.fetched_at = Date.now();
    const new_hash = this.hashDataObject(system);
    this.data_object_hash = new_hash;

    // Update timestamp
    if (system.status.localTime) {
      this.last_updated = Date.parse(system.status.localTime);
      this.log.debug(`TIMESTAMP reports ${system.status.localTime} (${this.last_updated})`);
    }

    // Emit events if data changed (for backward compatibility with old model)
    if (old_hash !== new_hash) {
      // Emit granular events for each section
      // Accessories subscribe to these specific events
      this.events.emit('updated_system_profile');
      this.events.emit('updated_status');
      this.events.emit('updated_config');
    }
  }

  // Direct accessors for internal use by facade models
  getProfile(): InfinitySystemProfile {
    if (!this.isDataAvailable) {
      throw new Error('System data not yet available (API has not responded successfully)');
    }
    return this.data_object.profile;
  }

  getStatus(): InfinitySystemStatus {
    if (!this.isDataAvailable) {
      throw new Error('System data not yet available (API has not responded successfully)');
    }
    return this.data_object.status;
  }

  getConfig(): InfinitySystemConfig {
    if (!this.isDataAvailable) {
      throw new Error('System data not yet available (API has not responded successfully)');
    }
    return this.data_object.config;
  }

  /**
   * Put a change Carrier has accepted into the cached copy. The hash follows,
   * so if Carrier later reports something else, HomeKit is told.
   */
  applyAcceptedChange(apply: (config: InfinitySystemConfig) => void): void {
    if (!this.isDataAvailable) {
      return;
    }
    apply(this.data_object.config);
    this.data_object_hash = this.hashDataObject(this.data_object);
  }

  /** The cached copy as it is. Never asks Carrier. */
  peek(): SystemSnapshot | undefined {
    return this.isDataAvailable ? { system: this.data_object, fetchedAt: this.fetched_at } : undefined;
  }

  // Public method to force a fresh fetch, bypassing memoization
  // Used for propagation checking where we need actual current values
  async forceFreshFetch(): Promise<void> {
    await this.forceFetch();
  }
}

/**
 * System Profile Model - GraphQL Facade
 *
 * Maintains the same public API as the old SystemProfileModel but delegates
 * to the UnifiedSystemModelGraphQL internally. No changes needed in accessory code.
 */
export class SystemProfileModelGraphQL {
  constructor(
    private readonly unified: UnifiedSystemModelGraphQL,
  ) {}

  async fetch(): Promise<void> {
    await this.unified.fetch();
  }

  async getName(): Promise<string> {
    await this.fetch();
    return this.unified.getProfile().name;
  }

  async getBrand(): Promise<string> {
    await this.fetch();
    return this.unified.getProfile().brand;
  }

  async getModel(): Promise<string> {
    await this.fetch();
    return this.unified.getProfile().model;
  }

  async getFirmware(): Promise<string> {
    await this.fetch();
    return this.unified.getProfile().firmware;
  }

  async getZones(): Promise<Array<string>> {
    await this.fetch();
    const status = this.unified.getStatus();
    // Return zones that are enabled
    return status.zones
      .filter(zone => zone.enabled === STATUS.ON)
      .map(zone => zone.id);
  }
}

/**
 * System Status Model - GraphQL Facade
 *
 * Maintains the same public API as the old SystemStatusModel
 */
export class SystemStatusModelGraphQL {
  constructor(
    private readonly unified: UnifiedSystemModelGraphQL,
  ) {}

  async fetch(): Promise<void> {
    await this.unified.fetch();
  }

  async getUnits(): Promise<string> {
    await this.fetch();
    return this.unified.getStatus().cfgem;
  }

  async getOutdoorTemp(): Promise<number> {
    await this.fetch();
    return Number(this.unified.getStatus().oat);
  }

  async getFilterUsed(): Promise<number> {
    await this.fetch();
    return Number(this.unified.getStatus().filtrlvl);
  }

  async getMode(): Promise<string> {
    await this.fetch();
    return systemModeOf(this.unified.getStatus().mode);
  }

  private getZone(zone: string): InfinityZoneStatus {
    const zones = this.unified.getStatus().zones;
    const found = zones.find(z => z.id === zone.toString());
    if (!found) {
      throw new Error(`Zone ${zone} not found in status`);
    }
    return found;
  }

  async getZoneConditioning(zone: string): Promise<string> {
    await this.fetch();
    return zoneConditioningOf(this.getZone(zone).zoneconditioning);
  }

  async getZoneFan(zone: string): Promise<string> {
    await this.fetch();
    const zone_obj = this.getZone(zone);
    // Note: In GraphQL API, damperposition is not in status, check fan directly
    return zone_obj.fan;
  }

  async getZoneOpen(zone: string): Promise<boolean> {
    await this.fetch();
    const zone_obj = this.getZone(zone);
    // Zone is open if enabled
    return zone_obj.enabled === STATUS.ON;
  }

  async getZoneTemp(zone: string): Promise<number> {
    await this.fetch();
    return Number(this.getZone(zone).rt);
  }

  async getZoneHumidity(zone: string): Promise<number> {
    await this.fetch();
    return Number(this.getZone(zone).rh);
  }

  async getZoneActivity(zone: string): Promise<string> {
    await this.fetch();
    return this.getZone(zone).currentActivity;
  }

  async getZoneCoolSetpoint(zone: string): Promise<number> {
    await this.fetch();
    return Number(this.getZone(zone).clsp);
  }

  async getZoneHeatSetpoint(zone: string): Promise<number> {
    await this.fetch();
    return Number(this.getZone(zone).htsp);
  }

  async getHumidifier(): Promise<string> {
    await this.fetch();
    // Check if humidifier is actively running based on status mode
    // The 'humid' field indicates humidifier status
    const status = this.unified.getStatus();
    return status.humid || STATUS.OFF;
  }

  async getDehumidifier(): Promise<string> {
    await this.fetch();
    // Check if dehumidifier is actively running
    // Dehumidify mode uses the AC to remove humidity
    const status = this.unified.getStatus();
    return status.mode === 'dehumidify' ? STATUS.ON : STATUS.OFF;
  }
}

/**
 * System Config Model (Read-Only) - GraphQL Facade
 *
 * Maintains the same public API as the old SystemConfigModelReadOnly
 */
export class SystemConfigModelReadOnlyGraphQL {
  constructor(
    protected readonly unified: UnifiedSystemModelGraphQL,
    protected readonly log: Logger,
  ) {}

  async fetch(): Promise<void> {
    await this.unified.fetch();
  }

  /**
   * Temperature unit, 'F' or 'C'. Throws on anything else: guessing the unit
   * would show wrong temperatures and could send e.g. 20C as 20F.
   */
  async getUnits(): Promise<string> {
    await this.fetch();
    return requireKnownUnit(this.unified.getStatus().cfgem);
  }

  async getTempBounds(): Promise<[number, number]> {
    await this.fetch();
    // GraphQL API may not have utilityEvent, use sensible defaults
    // TODO: Find where temperature bounds are in GraphQL schema
    return [50, 90];  // Default bounds in Fahrenheit
  }

  async getMode(): Promise<string> {
    await this.fetch();
    return this.unified.getConfig().mode;
  }

  protected getZone(zone: string): InfinityZoneConfig {
    const zones = this.unified.getConfig().zones;
    const found = zones.find(z => z.id === zone.toString());
    if (!found) {
      throw new Error(`Zone ${zone} not found in config`);
    }
    return found;
  }

  async getZoneName(zone: string): Promise<string> {
    await this.fetch();
    return this.getZone(zone).name;
  }

  async getZoneHoldStatus(zone: string): Promise<[string, string]> {
    await this.fetch();
    const zone_obj = this.getZone(zone);
    return [zone_obj.hold, zone_obj.otmr || ''];
  }

  protected getZoneActivityInternal(zone: string): string {
    const zone_obj = this.getZone(zone);
    if (zone_obj.hold === STATUS.ON) {
      return zone_obj.holdActivity || ACTIVITY.HOME;
    } else {
      const now = new Date();
      const program_obj = zone_obj.program;
      const today_schedule = program_obj.day[now.getDay()].period
        .filter(period => period.enabled === STATUS.ON)
        .reverse();

      for (const period of today_schedule) {
        const time = period.time;
        const [hours, minutes] = time.split(':').map(Number);
        if (
          hours < now.getHours() ||
          (hours === now.getHours() && minutes < now.getMinutes())
        ) {
          return period.activity;
        }
      }

      // If we got to the end, activity is the last from yesterday
      const yesterday_schedule = program_obj.day[(now.getDay() + 6) % 7].period
        .filter(period => period.enabled === STATUS.ON)
        .reverse();
      return yesterday_schedule[0].activity;
    }
  }

  async getZoneActivity(zone: string): Promise<string> {
    await this.fetch();
    return this.getZoneActivityInternal(zone);
  }

  protected getZoneActivityConfig(zone: string, activity_name: string): InfinityZoneActivity {
    const config = this.unified.getConfig();

    // Vacation is stored at system level
    if (activity_name === ACTIVITY.VACATION) {
      return {
        id: ACTIVITY.VACATION,
        zoneId: zone,
        type: ACTIVITY.VACATION,
        clsp: config.vacmaxt,
        htsp: config.vacmint,
        fan: config.vacfan,
      };
    }

    const zone_obj = this.getZone(zone);
    const activity = zone_obj.activities.find(a => a.type === activity_name);
    if (!activity) {
      throw new Error(`Activity ${activity_name} not found for zone ${zone}`);
    }
    return activity;
  }

  async getZoneActivityFan(zone: string, activity: string): Promise<string> {
    await this.fetch();
    return this.getZoneActivityConfig(zone, activity).fan;
  }

  async getZoneActivityCoolSetpoint(zone: string, activity: string): Promise<number> {
    await this.fetch();
    return Number(this.getZoneActivityConfig(zone, activity).clsp);
  }

  async getZoneActivityHeatSetpoint(zone: string, activity: string): Promise<number> {
    await this.fetch();
    return Number(this.getZoneActivityConfig(zone, activity).htsp);
  }

  async getZoneNextActivityTime(zone: string): Promise<string> {
    await this.fetch();
    const now = new Date();
    const program_obj = this.getZone(zone).program;
    // Periods switched off in the schedule don't start an activity, so a hold
    // must not end at their time (Bryant keeps unused ones at 00:00, off).
    const enabled = (day: number) => program_obj.day[day % 7].period.filter(p => p.enabled === STATUS.ON);

    for (const period of enabled(now.getDay())) {
      const time = period.time;
      const [hours, minutes] = time.split(':').map(Number);
      if (
        hours > now.getHours() ||
        (hours === now.getHours() && minutes > now.getMinutes())
      ) {
        return time;
      }
    }

    // Next activity is the first one on a following day
    for (let d = 1; d <= 7; d++) {
      const periods = enabled(now.getDay() + d);
      if (periods.length > 0) {
        return periods[0].time;
      }
    }
    // No scheduled periods at all: hold until the schedule's next midnight
    return '00:00';
  }

  protected getHumidityConfig(activity: string) {
    const config = this.unified.getConfig();
    switch (activity) {
      case ACTIVITY.HOME:
      case ACTIVITY.WAKE:
      case ACTIVITY.SLEEP:
      case ACTIVITY.MANUAL:
        return config.humidityHome;
      case ACTIVITY.AWAY:
        return config.humidityAway;
      case ACTIVITY.VACATION:
        return config.humidityVacation;
      default:
        return config.humidityHome;
    }
  }

  async getActivityHumidifierState(activity: string): Promise<string> {
    await this.fetch();
    const humidityConfig = this.getHumidityConfig(activity);
    return humidityConfig?.humidifier || STATUS.OFF;
  }

  async getActivityDehumidifierState(activity: string): Promise<string> {
    await this.fetch();
    const humidityConfig = this.getHumidityConfig(activity);
    // Dehumidification is enabled when humid is "on" or rclgovercool is "on"
    return humidityConfig?.humid || humidityConfig?.rclgovercool || STATUS.OFF;
  }

  async getActivityHumidifierTarget(activity: string): Promise<number> {
    await this.fetch();
    const humidityConfig = this.getHumidityConfig(activity);
    const rhtg = humidityConfig?.rhtg;

    // Log if we get unexpected values
    if (humidityConfig === undefined) {
      this.log.debug(`No humidity config found for activity "${activity}"`);
    } else if (rhtg === undefined || rhtg === null) {
      this.log.debug(`No rhtg (humidifier target) in humidity config for activity "${activity}"`);
    } else if (!Number.isFinite(rhtg) || rhtg < 0) {
      this.log.warn(`Unexpected rhtg value "${rhtg}" for activity "${activity}", using default`);
    }

    // rhtg is stored as value/5 (e.g., 40% = 8), convert to actual percentage
    return convertSystemHum2CharHum(rhtg || 0);
  }

  async getActivityDehumidifierTarget(activity: string): Promise<number> {
    await this.fetch();
    const humidityConfig = this.getHumidityConfig(activity);
    const rclg = humidityConfig?.rclg;

    // Log if we get unexpected values
    if (humidityConfig === undefined) {
      this.log.debug(`No humidity config found for activity "${activity}"`);
    } else if (rclg === undefined || rclg === null) {
      this.log.debug(`No rclg (dehumidifier target) in humidity config for activity "${activity}"`);
    } else if (!Number.isFinite(rclg) || rclg < 0) {
      this.log.warn(`Unexpected rclg value "${rclg}" for activity "${activity}", using default`);
    }

    // rclg is stored as value/5 (e.g., 50% = 10), convert to actual percentage
    return convertSystemDehum2CharDehum(rclg || 0);
  }
}

// Changes made within this time of each other are sent together.
const BATCH_WINDOW_MS = 500;
// HomeKit gives up on a change after 10 seconds. Answer before that.
const SEND_DEADLINE_MS = 8 * 1000;
// Carrier needs a moment before a change shows up when read back.
const PROPAGATION_WAIT_MS = 5 * 1000;

/** A change was allowed, but it could not be delivered to Carrier. */
export class ChangeNotSentError extends Error {}

/**
 * When HomeKit asked for the change being handled, in ms. HomeKit's wait
 * starts then, and reading from Carrier before queueing uses part of it.
 */
export const changeRequestedAt = new AsyncLocalStorage<number>();

type ConfigMutationInput = InfinityConfigInput | InfinityZoneActivityInput | InfinityZoneConfigInput;

/** One change from HomeKit: one or more requests, and whoever is waiting for the result. */
interface PendingChange {
  mutations: ConfigMutationGraphQL[];
  settled: boolean;
  expired: boolean;
  resolve: () => void;
  reject: (reason: Error) => void;
}

/** One request to Carrier, and the changes it carries. */
interface PlannedRequest {
  key: string;
  input: ConfigMutationInput;
  changes: Set<PendingChange>;
}

/**
 * Config Mutation Interface
 */
interface ConfigMutationGraphQL {
  (config: InfinitySystemConfig, status: InfinitySystemStatus): InfinityConfigInput | InfinityZoneActivityInput | InfinityZoneConfigInput;
}

/**
 * System Config Model (Writable) - GraphQL Version
 *
 * Handles mutations to system configuration via GraphQL mutations
 */
export class SystemConfigModelGraphQL extends SystemConfigModelReadOnlyGraphQL {
  mutations: ConfigMutationGraphQL[] = [];

  constructor(
    protected readonly unified: UnifiedSystemModelGraphQL,
    protected readonly graphql_client: InfinityGraphQLClient,
    protected readonly log: Logger,
    private readonly events: EventEmitter,
  ) {
    super(unified, log);
  }

  // Skip fetching new data when we have a dirty local state
  async fetch(): Promise<void> {
    if (this.mutations.length > 0) {
      return;
    }
    await super.fetch();
  }

  // Who is waiting for each queued mutation.
  private pending = new Map<ConfigMutationGraphQL, PendingChange>();
  // Ends the wait after a push early, when another change is queued.
  private wakePropagationWait?: () => void;
  // A mode change that is queued or being sent.
  private requestedMode?: string;
  private modeRequests = 0;

  /**
   * The mode HomeKit has asked for, while that change is still on its way.
   * A temperature sent together with a mode change belongs to the new mode.
   */
  getRequestedMode(): string | undefined {
    return this.requestedMode;
  }

  /**
   * Queue a change and wait until Carrier has accepted it.
   *
   * Rejects if the change is refused, fails, or takes longer than HomeKit
   * waits, so HomeKit never shows a change as done when it was not sent.
   */
  private enqueue(...mutations: ConfigMutationGraphQL[]): Promise<void> {
    const time_left = SEND_DEADLINE_MS - (Date.now() - (changeRequestedAt.getStore() ?? Date.now()));
    const too_late = `Carrier did not confirm the change within ${SEND_DEADLINE_MS / 1000} seconds.`;
    if (time_left <= 0) {
      // HomeKit has stopped waiting and shows an error. Sending now would be a surprise.
      return Promise.reject(new ChangeNotSentError(`${too_late} It was not sent.`));
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        // Not sent yet: it is skipped. Already on its way: it can't be recalled.
        change.expired = true;
        change.reject(new ChangeNotSentError(`${too_late} If it was already on its way, it may still arrive.`));
      }, time_left);
      const change: PendingChange = {
        mutations,
        settled: false,
        expired: false,
        resolve: () => {
          if (!change.settled) {
            change.settled = true;
            clearTimeout(timer);
            resolve();
          }
        },
        reject: (reason: Error) => {
          if (!change.settled) {
            change.settled = true;
            clearTimeout(timer);
            reject(reason);
          }
        },
      };
      for (const mutation of mutations) {
        this.pending.set(mutation, change);
        this.mutations.push(mutation);
      }
      this.wakePropagationWait?.();
      this.push();
    });
  }

  private changeFor(mutation: ConfigMutationGraphQL): PendingChange {
    let change = this.pending.get(mutation);
    if (!change) {
      // Queued directly, with nobody waiting for the result.
      const direct: PendingChange = {
        mutations: [mutation],
        settled: false,
        expired: false,
        resolve: () => {
          direct.settled = true;
        },
        reject: () => {
          direct.settled = true;
        },
      };
      change = direct;
      this.pending.set(mutation, change);
    }
    return change;
  }

  private static requestKey(input: ConfigMutationInput): string {
    if ('activityType' in input && 'zoneId' in input) {
      return `activity:${input.zoneId}:${input.activityType}`;
    } else if ('zoneId' in input) {
      return `zone:${input.zoneId}`;
    }
    return 'system';
  }

  /**
   * Work out the requests for a batch of changes.
   *
   * Each change is worked out on top of the ones before it. A change that
   * can't be made safely is refused by itself, with all of its requests. A
   * request that repeats an earlier one for the same target and fields
   * replaces it, so of several quick setpoint changes only the last is sent.
   */
  private planRequests(
    batch: ConfigMutationGraphQL[],
    config: InfinitySystemConfig,
    status: InfinitySystemStatus,
  ): PlannedRequest[] {
    let requests: PlannedRequest[] = [];
    const changes = new Set(batch.map(m => this.changeFor(m)));
    for (const change of changes) {
      if (change.settled) {
        continue;
      }
      const scratch: InfinitySystemConfig = JSON.parse(JSON.stringify(config));
      const inputs: ConfigMutationInput[] = [];
      try {
        for (const mutation of change.mutations) {
          const input = mutation(scratch, status);
          this.applyMutationToLocalConfig(input, scratch);
          inputs.push(input);
        }
      } catch (e) {
        change.reject(e instanceof Error ? e : new Error(String(e)));
        continue;
      }
      for (const input of inputs) {
        this.applyMutationToLocalConfig(input, config);
        const key = SystemConfigModelGraphQL.requestKey(input);
        const fields = Object.keys(input).sort().join();
        const last = [...requests].reverse().find(r => r.key === key);
        const merged = new Set([change]);
        if (last && Object.keys(last.input).sort().join() === fields) {
          last.changes.forEach(c => merged.add(c));
          requests = requests.filter(r => r !== last);
        }
        requests.push({ key, input, changes: merged });
      }
    }
    return requests;
  }

  private async push(): Promise<void> {
    // Wait a bit to batch mutations
    await new Promise(r => setTimeout(r, BATCH_WINDOW_MS));

    // Cancel any pending pushes
    const write_lock = (this.unified as unknown as { write_lock: Mutex }).write_lock;
    write_lock.cancel();

    try {
      await write_lock.runExclusive(async () => {
        // Changes this push is responsible for. Later ones have their own push.
        const batch = [...this.mutations];
        if (batch.length === 0) {
          return;
        }
        const changes = new Set(batch.map(m => this.changeFor(m)));
        const sentInputs: ConfigMutationInput[] = [];
        let failure: unknown;

        try {
          // Fetch fresh config to ensure we don't overwrite other data
          await this.unified.forceFreshFetch();
          const localConfig = JSON.parse(JSON.stringify(this.unified.getConfig()));
          const status = this.unified.getStatus();

          const requests = this.planRequests(batch, localConfig, status);
          for (const request of requests) {
            const waiting = [...request.changes].filter(c => !c.expired);
            if (waiting.length === 0) {
              // HomeKit was already told this change failed. Don't send it late.
              continue;
            }
            await this.executeMutation(request.input);
            sentInputs.push(request.input);
            // Carrier accepted it. Show it now, not the value from before.
            this.unified.applyAcceptedChange(config => this.applyMutationToLocalConfig(request.input, config));
            const later = requests.slice(requests.indexOf(request) + 1);
            for (const change of request.changes) {
              if (!later.some(r => r.changes.has(change))) {
                change.resolve();
              }
            }
          }
        } catch (e) {
          failure = e;
        } finally {
          // On failure, drop what was not sent. Left queued, it would block
          // fetch() and be sent later along with an unrelated change. Done
          // before the lock is released, so a waiting push can't send it.
          this.mutations = this.mutations.filter(m => !batch.includes(m));
          batch.forEach(m => this.pending.delete(m));
        }

        if (failure !== undefined) {
          const errorMessage = Axios.isAxiosError(failure) ? (failure as AxiosError).message : String(failure);
          this.log.error('Failed to push updates: ', errorMessage);
          for (const change of changes) {
            change.reject(new ChangeNotSentError(`Carrier did not accept the change (${errorMessage})`));
          }
          // Show HomeKit the thermostat's real values again.
          this.events.emit(SUBSCRIPTION.CONFIG_MUTATE);
          return;
        }
        // Anything left was refused or skipped above.
        changes.forEach(change => change.reject(new ChangeNotSentError('The change was not sent')));

        if (sentInputs.length === 0) {
          return;
        }
        this.log.info('... pushing changes complete.');
        this.events.emit(SUBSCRIPTION.CONFIG_MUTATE);

        // Wait before checking propagation (like the old REST API code).
        // A new change ends the wait: its own push does the checking.
        await new Promise<void>(r => {
          const timer = setTimeout(r, PROPAGATION_WAIT_MS);
          this.wakePropagationWait = () => {
            clearTimeout(timer);
            r();
          };
        });
        this.wakePropagationWait = undefined;

        // If new mutations came in during push, skip the confirmation check
        // The next push will handle refreshing from remote API state
        if (this.mutations.length > 0) {
          return;
        }

        // Fetch fresh data and verify each mutation's fields landed
        try {
          await this.unified.forceFreshFetch();
        } catch (e) {
          const errorMessage = Axios.isAxiosError(e) ? (e as AxiosError).message : String(e);
          this.log.warn('Carrier accepted the change, but reading it back failed: ', errorMessage);
          return;
        }
        const actualConfig = this.unified.getConfig();

        if (sentInputs.every(input => this.verifyMutationLanded(input, actualConfig))) {
          this.log.debug('Successful propagation to carrier api is confirmed.');
        } else {
          this.log.warn('Changes do not (yet?) appear to have propagated to the carrier api.');
        }
      });
    } catch (e) {
      if (e === E_CANCELED) {
        return;
      } else if (e === E_TIMEOUT || e === E_ALREADY_LOCKED) {
        this.log.error(`Deadlock on push ${e}. Report bug: https://bit.ly/3igbU7D`);
      } else {
        const errorMessage = Axios.isAxiosError(e) ? (e as AxiosError).message : String(e);
        this.log.error('Failed to push updates: ', errorMessage);
      }
      // Show HomeKit the thermostat's real values again.
      this.events.emit(SUBSCRIPTION.CONFIG_MUTATE);
    }
  }

  // Refuse changes unless the user has allowed them in the plugin settings.
  private requireChangesAllowed(): void {
    if (!this.graphql_client.allowChanges) {
      throw new Error('the plugin is view-only. To change that, turn on "Allow changes from HomeKit" in its settings.');
    }
  }

  // Refuse setpoints outside the limits for the thermostat's unit.
  private async requireSafeSetpoints(setpoints: (number | null)[]): Promise<string | null> {
    const requested = setpoints.filter((v): v is number => v !== null);
    if (requested.length === 0) {
      return null;
    }
    const unit = await this.getUnits();
    const [min, max] = SETPOINT_LIMITS[unit];
    for (const value of requested) {
      if (!Number.isFinite(value) || value < min || value > max) {
        throw new Error(`Setpoint ${value}${unit} is outside ${min}-${max}${unit}`);
      }
    }
    return unit;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async executeMutation(input: any): Promise<void> {
    // Determine mutation type based on input properties
    const isSystemConfig = 'mode' in input ||
      'humidityHome' in input ||
      'humidityAway' in input ||
      'humidityVacation' in input;

    if (isSystemConfig && !('zoneId' in input)) {
      // System config mutation (mode, humidity settings, etc.)
      await this.graphql_client.mutate<UpdateInfinityConfigResponse>(
        UPDATE_INFINITY_CONFIG,
        { input },
      );
      this.log.info('Executed updateInfinityConfig mutation');
    } else if ('activityType' in input) {
      // Zone activity mutation
      await this.graphql_client.mutate<UpdateInfinityZoneActivityResponse>(
        UPDATE_INFINITY_ZONE_ACTIVITY,
        { input },
      );
      this.log.info('Executed updateInfinityZoneActivity mutation');
    } else if ('zoneId' in input) {
      // Zone config mutation
      await this.graphql_client.mutate<UpdateInfinityZoneConfigResponse>(
        UPDATE_INFINITY_ZONE_CONFIG,
        { input },
      );
      this.log.info('Executed updateInfinityZoneConfig mutation');
    } else {
      this.log.error('Unknown mutation type:', input);
    }
  }

  private static readonly MUTATION_META_KEYS = new Set(['serial', 'zoneId', 'activityType']);

  /**
   * Resolve the target object in config that a mutation input applies to.
   */
  private resolveMutationTarget(
    input: InfinityConfigInput | InfinityZoneActivityInput | InfinityZoneConfigInput,
    config: InfinitySystemConfig,
  ): Record<string, unknown> | undefined {
    if ('activityType' in input && 'zoneId' in input) {
      const zone = config.zones.find(z => z.id === input.zoneId);
      return zone?.activities.find(a => a.type === input.activityType) as unknown as Record<string, unknown>;
    } else if ('zoneId' in input) {
      return config.zones.find(z => z.id === input.zoneId) as unknown as Record<string, unknown>;
    }
    return config as unknown as Record<string, unknown>;
  }

  /**
   * Apply mutation input fields back to localConfig so subsequent batched
   * mutations see the pending changes instead of stale values.
   */
  private applyMutationToLocalConfig(
    input: InfinityConfigInput | InfinityZoneActivityInput | InfinityZoneConfigInput,
    config: InfinitySystemConfig,
  ): void {
    const target = this.resolveMutationTarget(input, config);
    if (!target) return;
    for (const [key, value] of Object.entries(input)) {
      if (!SystemConfigModelGraphQL.MUTATION_META_KEYS.has(key) && value !== undefined) {
        target[key] = value;
      }
    }
  }

  /**
   * Verify that a mutation's fields are reflected in the actual config,
   * using numeric comparison for values like "68.0" vs "68".
   */
  private verifyMutationLanded(
    input: InfinityConfigInput | InfinityZoneActivityInput | InfinityZoneConfigInput,
    config: InfinitySystemConfig,
  ): boolean {
    const target = this.resolveMutationTarget(input, config);
    if (!target) return false;
    for (const [key, expected] of Object.entries(input)) {
      if (SystemConfigModelGraphQL.MUTATION_META_KEYS.has(key) || expected === undefined) continue;
      const actual = target[key];
      if (typeof expected === 'object' && expected !== null) {
        // Nested objects (e.g. humidityHome): check each sub-field
        const actualObj = (actual || {}) as Record<string, unknown>;
        for (const [subKey, subExpected] of Object.entries(expected as Record<string, unknown>)) {
          if (subExpected !== undefined && !this.valuesMatch(subExpected, actualObj[subKey])) return false;
        }
      } else if (!this.valuesMatch(expected, actual)) {
        return false;
      }
    }
    return true;
  }

  private valuesMatch(expected: unknown, actual: unknown): boolean {
    if (expected === actual) return true;
    // Numeric comparison handles format differences like "68.0" vs "68"
    const numExpected = Number(expected);
    const numActual = Number(actual);
    return !isNaN(numExpected) && !isNaN(numActual) && numExpected === numActual;
  }

  async setMode(mode: string): Promise<void> {
    this.requireChangesAllowed();
    this.log.debug('Setting mode to ' + mode);

    const m: ConfigMutationGraphQL = (_config, _status) => {
      return {
        serial: this.unified.serialNumber,
        mode,
      } as InfinityConfigInput;
    };

    const request = ++this.modeRequests;
    this.requestedMode = mode;
    try {
      await this.enqueue(m);
    } finally {
      if (request === this.modeRequests) {
        this.requestedMode = undefined;
      }
    }
  }

  async setZoneActivityHold(
    zone: string,
    activity: string,
    hold_until: string | null,
  ): Promise<void> {
    this.requireChangesAllowed();
    this.log.debug(`Setting zone ${zone} activity to ${activity} until ${hold_until}`);

    const m: ConfigMutationGraphQL = (_config, _status) => {
      return {
        serial: this.unified.serialNumber,
        zoneId: zone,
        hold: activity ? STATUS.ON : STATUS.OFF,
        holdActivity: activity || null,
        otmr: activity ? hold_until : null,
      } as InfinityZoneConfigInput;
    };

    await this.enqueue(m);
  }

  async setZoneActivityManualHold(
    zone: string,
    clsp: number | null,
    htsp: number | null,
    hold_until: string | null,
    fan: string | null = null,
  ): Promise<void> {
    this.requireChangesAllowed();
    const requested_unit = await this.requireSafeSetpoints([clsp, htsp]);
    this.log.debug(
      `Setting zone ${zone} to`,
      clsp ? `clsp=${clsp}` : '',
      htsp ? `htsp=${htsp}` : '',
      fan ? `fan=${fan}` : '',
      '.',
    );

    // First, update the MANUAL activity setpoints
    const m1: ConfigMutationGraphQL = (config, status) => {
      if (requested_unit !== null && status.cfgem !== requested_unit) {
        throw new Error(`Temperature unit changed from ${requested_unit} to ${status.cfgem} before the change was sent`);
      }
      const zone_obj = config.zones.find(z => z.id === zone);
      const manual_activity = zone_obj?.activities.find(a => a.type === ACTIVITY.MANUAL);

      if (!manual_activity) {
        throw new Error(`MANUAL activity not found for zone ${zone}`);
      }

      // Get current setpoints as defaults
      let current_htsp = Number(manual_activity.htsp);
      let current_clsp = Number(manual_activity.clsp);
      const current_fan = manual_activity.fan;

      // Apply deadband processing
      [current_htsp, current_clsp] = processSetpointDeadband(
        htsp !== null ? htsp : current_htsp,
        clsp !== null ? clsp : current_clsp,
        status.cfgem,
        htsp === null,  // make clsp sticky if no htsp change
      );

      // The gap may have moved the other setpoint past the limits.
      if (requested_unit !== null) {
        const [min, max] = SETPOINT_LIMITS[requested_unit];
        if (current_htsp < min || current_clsp > max) {
          throw new Error(
            `Heating ${current_htsp} and cooling ${current_clsp} would be outside ${min}-${max}${requested_unit}, so nothing was sent`,
          );
        }
      }

      return {
        serial: this.unified.serialNumber,
        zoneId: zone,
        activityType: ACTIVITY.MANUAL,
        htsp: current_htsp.toFixed(1),
        clsp: current_clsp.toFixed(1),
        fan: fan || current_fan,
      } as InfinityZoneActivityInput;
    };

    // Then, set hold to MANUAL activity
    const m2: ConfigMutationGraphQL = (_config, _status) => {
      return {
        serial: this.unified.serialNumber,
        zoneId: zone,
        hold: STATUS.ON,
        holdActivity: ACTIVITY.MANUAL,
        otmr: hold_until,
      } as InfinityZoneConfigInput;
    };

    await this.enqueue(m1, m2);
  }

  async setHumidityConfig(
    activity: string,
    humidifier?: string,
    dehumidifier?: string,
    humidifierTarget?: number,
    dehumidifierTarget?: number,
  ): Promise<void> {
    this.requireChangesAllowed();
    this.log.debug(
      `Setting humidity for ${activity}:`,
      humidifier !== undefined ? `humidifier=${humidifier}` : '',
      dehumidifier !== undefined ? `dehumidifier=${dehumidifier}` : '',
      humidifierTarget !== undefined ? `humidifierTarget=${humidifierTarget}` : '',
      dehumidifierTarget !== undefined ? `dehumidifierTarget=${dehumidifierTarget}` : '',
    );

    const m: ConfigMutationGraphQL = (config, _status) => {
      // Get current humidity config for the activity
      const activityKey = activity === ACTIVITY.AWAY ? 'humidityAway'
        : activity === ACTIVITY.VACATION ? 'humidityVacation'
          : 'humidityHome';
      const currentHumidityConfig = config?.[activityKey] || {};

      // Start with a complete copy of current config, then apply changes
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const humidityInput: any = { ...currentHumidityConfig };

      // Apply explicit changes
      if (humidifier !== undefined) {
        humidityInput.humidifier = humidifier;
      }
      if (dehumidifier !== undefined) {
        humidityInput.humid = dehumidifier;
        humidityInput.rclgovercool = dehumidifier;
      }
      if (humidifierTarget !== undefined) {
        humidityInput.rhtg = convertCharHum2SystemHum(humidifierTarget);
      }
      if (dehumidifierTarget !== undefined) {
        humidityInput.rclg = convertCharDehum2SystemDehum(dehumidifierTarget);
      }

      const input: InfinityConfigInput = {
        serial: this.unified.serialNumber,
      };

      // Apply to appropriate activity config
      switch (activity) {
        case ACTIVITY.HOME:
        case ACTIVITY.WAKE:
        case ACTIVITY.SLEEP:
        case ACTIVITY.MANUAL:
          input.humidityHome = humidityInput;
          break;
        case ACTIVITY.AWAY:
          input.humidityAway = humidityInput;
          break;
        case ACTIVITY.VACATION:
          input.humidityVacation = humidityInput;
          break;
        default:
          input.humidityHome = humidityInput;
      }

      return input;
    };

    await this.enqueue(m);
  }
}

/**
 * System Model - GraphQL Version
 *
 * Top-level facade that combines profile, status, and config models
 * Maintains the same public API as the old SystemModel
 */
export class SystemModelGraphQL {
  public status: SystemStatusModelGraphQL;
  public config: SystemConfigModelGraphQL;
  public profile: SystemProfileModelGraphQL;
  public log: Logger = new PrefixLogger(this.graphql_client.log, this.serialNumber);
  public events: EventEmitter = new EventEmitter().setMaxListeners(100);

  private unified: UnifiedSystemModelGraphQL;

  get isUnreachable(): boolean {
    return this.unified.isUnreachable;
  }

  /** What we have now, without asking Carrier. Nothing before the first answer. */
  peek(): SystemSnapshot | undefined {
    return this.unified.peek();
  }

  constructor(
    protected readonly graphql_client: InfinityGraphQLClient,
    public readonly serialNumber: string,
  ) {
    const api_logger = new PrefixLogger(this.log, 'API');

    // Create unified model that fetches all data
    this.unified = new UnifiedSystemModelGraphQL(
      graphql_client,
      serialNumber,
      api_logger,
      this.events,
    );

    // Create facade models that delegate to unified model
    this.status = new SystemStatusModelGraphQL(this.unified);
    this.profile = new SystemProfileModelGraphQL(this.unified);
    this.config = new SystemConfigModelGraphQL(
      this.unified,
      graphql_client,
      api_logger,
      this.events,
    );

    // Periodically fetch to keep data fresh
    // Note: No activate() call needed with GraphQL API
    setInterval(() => {
      this.status.fetch();
    }, 30 * 60 * 1000); // every 30 min
  }
}
