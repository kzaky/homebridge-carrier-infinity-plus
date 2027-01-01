import { API, DynamicPlatformPlugin, Logger, PlatformAccessory, PlatformConfig, Service, Characteristic } from 'homebridge';

import { PLATFORM_NAME, PLUGIN_NAME } from './settings';
import { ThermostatAccessory } from './accessory_thermostat';
import { OutdoorTemperatureAccessory } from './accessory_oat';
import {
  LocationsModelGraphQL,
  SystemModelGraphQL,
} from './api/models_graphql';
import { EnvSensorAccessory } from './accessory_envsensor';
import { BaseAccessory } from './accessory_base';
import { ComfortActivityAccessory } from './accessory_comfort_activity';
import { InfinityGraphQLClient, LoginRefusedError } from './api/graphql_client';
import { getZoneDisplayName } from './helpers';
import { markNotReady } from './not_ready';
import { DEFAULT_FEED_PORT, StatusFeed, feedState } from './status_feed';

export class CarrierInfinityHomebridgePlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service = this.api.hap.Service;
  public readonly Characteristic: typeof Characteristic = this.api.hap.Characteristic;

  // this is used to track restored cached accessories
  public readonly restored_accessories: Record<string, PlatformAccessory> = {};
  // this is used to track plugin accessories objects
  public readonly accessories: Record<string, BaseAccessory> = {};

  // carrier/bryant api
  public infinity_client: InfinityGraphQLClient;
  public systems: Record<string, SystemModelGraphQL> = {};
  private retry_timer?: NodeJS.Timeout;
  private status_feed?: StatusFeed;

  constructor(
    public readonly log: Logger,
    public readonly config: PlatformConfig,
    public readonly api: API,
  ) {
    if (!config.username || !config.password) {
      this.log.error('Username and password do not appear to be set in config. This is not going to work.');
    }

    this.infinity_client = new InfinityGraphQLClient(config['username'], config['password'], this.log);
    this.infinity_client.allowChanges = config['allowChanges'] === true;
    if (!this.infinity_client.allowChanges) {
      this.log.info('View-only: changes made in HomeKit will not be sent to the thermostat.');
    }

    this.api.on('didFinishLaunching', () => {
      if (config['username'] && config['password']) {
        this.discoverWithRetry();
      }
      this.startStatusFeed();
    });
    this.api.on('shutdown', () => {
      clearTimeout(this.retry_timer);
      this.status_feed?.stop();
    });

    // Note: GraphQL API does not require periodic activate() calls
    // Data is kept fresh via periodic fetch() calls in SystemModel
  }

  // Off unless the owner turns it on. It shows what the plugin already has.
  private startStatusFeed(): void {
    if (this.config['statusFeed'] !== true) {
      return;
    }
    const wanted = Number(this.config['statusFeedPort'] ?? DEFAULT_FEED_PORT);
    const port = Number.isInteger(wanted) && wanted >= 1024 && wanted <= 65535 ? wanted : DEFAULT_FEED_PORT;
    if (port !== wanted) {
      this.log.warn(`Status feed: port ${this.config['statusFeedPort']} is not between 1024 and 65535. Using ${port}.`);
    }
    this.status_feed = new StatusFeed({
      port,
      log: this.log,
      state: () => feedState(Object.values(this.systems), this.infinity_client.allowChanges),
    });
    this.status_feed.start().catch(error => {
      this.log.warn(`Status feed: not started (${error instanceof Error ? error.message : String(error)}).`);
    });
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.restored_accessories[accessory.UUID] = accessory;
    markNotReady(accessory, this.api.hap);
  }

  // Carrier or the internet may be down when Homebridge starts, such as after
  // a power cut. Cached tiles stay in place while we keep trying.
  private async discoverWithRetry(attempt = 1): Promise<void> {
    try {
      await this.discoverSystems();
    } catch (error) {
      // Try a refused sign-in rarely, so it doesn't lock the account.
      const minutes = error instanceof LoginRefusedError ? 60 : Math.min(5 * attempt, 30);
      this.log.error(
        `Could not discover devices: ${error instanceof Error ? error.message : String(error)}. Trying again in ${minutes} minutes.`,
      );
      this.retry_timer = setTimeout(() => this.discoverWithRetry(attempt + 1), minutes * 60 * 1000);
    }
  }

  async discoverSystems(): Promise<void> {
    // A try that failed halfway may have added some already. Reuse them.
    for (const id in this.accessories) {
      this.restored_accessories[id] = this.accessories[id].accessory;
    }

    // Login / wait for login token to appear
    await this.infinity_client.refreshToken();

    // Query for systems, start adding accessories
    let systems = await new LocationsModelGraphQL(this.infinity_client).getSystems();

    // Removing tiles also removes their rooms and automations, so don't do it
    // because of an empty answer.
    if (systems.length === 0) {
      throw new Error('Carrier listed no systems for this account');
    }

    // Filter systems by serial number if configured (#212)
    const allowedSystems: string[] = this.config['systems'] || [];
    const unknownSystems = allowedSystems.filter(s => !systems.includes(s));
    if (unknownSystems.length > 0) {
      this.log.warn(
        `Not on this account: ${unknownSystems.join(', ')}. Check the serial numbers in the plugin settings. ` +
        'No tiles are removed until this is fixed.',
      );
    }
    if (allowedSystems.length > 0) {
      const filtered = systems.filter(s => allowedSystems.includes(s));
      const skipped = systems.filter(s => !allowedSystems.includes(s));
      for (const s of skipped) {
        this.log.info(`[${s}] Skipping system (not in configured systems list)`);
      }
      systems = filtered;
    }

    const systemCount = systems.length;
    for (const serialNumber of systems) {
      // Create system api object, and save for later reference
      const system = this.systems[serialNumber] ?? new SystemModelGraphQL(this.infinity_client, serialNumber);
      this.systems[serialNumber] = system;

      // Add system based accessories
      const context_system = {serialNumber: system.serialNumber};
      const systemName = await system.profile.getName();
      system.log.info('Discovered system');
      // -> System Accessory: Outdoor Temp Sensor
      if (this.config['showOutdoorTemperatureSensor']) {
        const oatName = systemCount > 1
          ? `${systemName} Outdoor Temperature`
          : 'Outdoor Temperature';
        new OutdoorTemperatureAccessory(
          this,
          {...context_system, name: oatName},
        );
      }

      // Add system+zone based accessories
      const zones = await system.profile.getZones();
      for (const zone of zones) {  // 'of' makes sure we go through zone ids, not index
        const context_zone = {...context_system, zone: zone};
        system.log.debug(`Discovered zone ${context_zone.zone}`);
        const zoneName = await system.config.getZoneName(zone);
        const displayName = getZoneDisplayName(zoneName, systemName, zones.length, systemCount);
        // -> Zone Accessory: Thermostat
        new ThermostatAccessory(
          this,
          {
            ...context_zone,
            name: `${displayName} Thermostat`,
            holdBehavior: this.config['holdBehavior'],
            holdArgument: this.config['holdArgument'],
          },
        );
        // -> Zone Accessory: Env Sensor
        if (this.config['showIndoorHumiditySensors']) {
          new EnvSensorAccessory(
            this,
            {
              ...context_zone,
              name: `${displayName} Environmental Sensor`,
            },
          );
        }
        // -> Zone Accessory: Activity Select Switches
        if (this.config['showZoneComfortActivityControls']) {
          new ComfortActivityAccessory(
            this,
            {
              ...context_zone,
              name: `${displayName} Comfort Activity`,
              holdBehavior: this.config['holdBehavior'],
              holdArgument: this.config['holdArgument'],
            },
          );
        }
      }
    }

    // A typo in a serial number must not remove that system's tiles.
    if (unknownSystems.length > 0) {
      return;
    }

    // Clean up cached accessories that were not discovered from the api
    for (const id in this.restored_accessories) {
      if (!this.accessories[id]) {
        const accessory = this.restored_accessories[id];
        // TODO Use different logger
        this.log.info(`[${accessory.context.serialNumber}] [${accessory.context.name}] Removed (stale)`);
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        delete this.restored_accessories[id];
      }
    }
  }
}
