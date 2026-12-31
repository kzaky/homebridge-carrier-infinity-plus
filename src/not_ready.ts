import { HAP, PlatformAccessory } from 'homebridge';

/**
 * Makes a restored tile say "No Response" until discovery connects it.
 * Without this, HomeKit shows old values and reports changes as done while
 * nothing is sent, such as when Carrier is down after a power cut.
 *
 * List only what gets a real handler later, or it stays on "No Response".
 */
export function markNotReady(accessory: PlatformAccessory, hap: HAP): void {
  const { Service: S, Characteristic: C, HapStatusError, HAPStatus } = hap;
  const handled = [
    {
      service: S.Thermostat,
      read: [
        C.CurrentHeatingCoolingState, C.TemperatureDisplayUnits, C.CurrentTemperature,
        C.FilterLifeLevel, C.FilterChangeIndication, C.CurrentRelativeHumidity,
      ],
      change: [
        C.TargetHeatingCoolingState, C.TargetTemperature,
        C.CoolingThresholdTemperature, C.HeatingThresholdTemperature,
      ],
    },
    { service: S.Fanv2, read: [C.CurrentFanState], change: [C.Active, C.RotationSpeed, C.TargetFanState] },
    {
      service: S.HumidifierDehumidifier,
      read: [C.CurrentRelativeHumidity, C.CurrentHumidifierDehumidifierState],
      change: [
        C.Active, C.TargetHumidifierDehumidifierState,
        C.RelativeHumidityHumidifierThreshold, C.RelativeHumidityDehumidifierThreshold,
      ],
    },
    { service: S.Switch, read: [], change: [C.On] },
    { service: S.HumiditySensor, read: [C.CurrentRelativeHumidity], change: [] },
    { service: S.TemperatureSensor, read: [C.CurrentTemperature], change: [] },
  ];
  const notReady = () => {
    throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  };

  for (const service of accessory.services) {
    const entry = handled.find(h => h.service.UUID === service.UUID);
    for (const type of [...entry?.read ?? [], ...entry?.change ?? []]) {
      if (service.testCharacteristic(type)) {
        service.getCharacteristic(type).onGet(notReady);
      }
    }
    for (const type of entry?.change ?? []) {
      if (service.testCharacteristic(type)) {
        service.getCharacteristic(type).onSet(notReady);
      }
    }
  }
}
