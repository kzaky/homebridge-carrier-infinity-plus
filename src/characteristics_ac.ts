import { CharacteristicValue } from 'homebridge';
import { ThermostatCharacteristicWrapper, MultiWrapper } from './characteristics_base';
import { convertCharTemp2SystemTemp, convertSystemTemp2CharTemp } from './helpers';
import { FAN_MODE, SYSTEM_MODE } from './api/constants';

class CurrentACStatus extends ThermostatCharacteristicWrapper {
  ctype = this.Characteristic.CurrentHeatingCoolingState;
  get = async () => {
    const current_state = await this.system.status.getZoneConditioning(this.context.zone);
    switch(current_state) {
      case SYSTEM_MODE.OFF:
      case SYSTEM_MODE.FAN_ONLY:
        return this.Characteristic.CurrentHeatingCoolingState.OFF;
      case SYSTEM_MODE.COOL:
        return this.Characteristic.CurrentHeatingCoolingState.COOL;
      case SYSTEM_MODE.HEAT:
        return this.Characteristic.CurrentHeatingCoolingState.HEAT;
      default:
        this.log.error(`Unknown current state '${current_state}'. Report bug: https://bit.ly/3igbU7D`);
        return this.Characteristic.CurrentHeatingCoolingState.OFF;
    }
  };
}

class TargetACState extends ThermostatCharacteristicWrapper {
  ctype = this.Characteristic.TargetHeatingCoolingState;
  get = async () => {
    const target_state = await this.system.config.getMode();
    switch(target_state) {
      case SYSTEM_MODE.OFF:
      case SYSTEM_MODE.FAN_ONLY:
        return this.Characteristic.TargetHeatingCoolingState.OFF;
      case SYSTEM_MODE.COOL:
        return this.Characteristic.TargetHeatingCoolingState.COOL;
      case SYSTEM_MODE.HEAT:
        return this.Characteristic.TargetHeatingCoolingState.HEAT;
      case SYSTEM_MODE.AUTO:
        return this.Characteristic.TargetHeatingCoolingState.AUTO;
      default:
        this.log.error(`Unknown target state '${target_state}'. Report bug: https://bit.ly/3igbU7D`);
        return this.Characteristic.TargetHeatingCoolingState.OFF;
    }
  };

  set = async (value: CharacteristicValue) => {
    switch(value) {
      case this.Characteristic.TargetHeatingCoolingState.OFF: {
        // If manual fan is set, go to fan only mode
        if (await this.system.config.getZoneActivityFan(this.context.zone, await this.getActivity()) !== FAN_MODE.OFF) {
          return await this.system.config.setMode(SYSTEM_MODE.FAN_ONLY);
        // If no manual fan, go to full off
        } else {
          return await this.system.config.setMode(SYSTEM_MODE.OFF);
        }
      }
      case this.Characteristic.TargetHeatingCoolingState.COOL:
        return await this.system.config.setMode(SYSTEM_MODE.COOL);
      case this.Characteristic.TargetHeatingCoolingState.HEAT:
        return await this.system.config.setMode(SYSTEM_MODE.HEAT);
      case this.Characteristic.TargetHeatingCoolingState.AUTO:
        return await this.system.config.setMode(SYSTEM_MODE.AUTO);
      default:
        this.log.error(`Don't know how to set target state '${value}'. Report bug: https://bit.ly/3igbU7D`);
        throw new this.platform.api.hap.HapStatusError(this.platform.api.hap.HAPStatus.INVALID_VALUE_IN_REQUEST);
    }
  };
}

class DisplayUnits extends ThermostatCharacteristicWrapper {
  ctype = this.Characteristic.TemperatureDisplayUnits;
  get = async () => {
    return await this.system.config.getUnits() === 'F' ?
      this.Characteristic.TemperatureDisplayUnits.FAHRENHEIT :
      this.Characteristic.TemperatureDisplayUnits.CELSIUS;
  };
}

class CurrentTemp extends ThermostatCharacteristicWrapper {
  ctype = this.Characteristic.CurrentTemperature;
  get = async () => {
    return convertSystemTemp2CharTemp(
      await this.system.status.getZoneTemp(this.context.zone),
      await this.system.config.getUnits(),
    );
  };
}

// When the heating or cooling temperature of a zone was last set from HomeKit.
const rangeSetAt = new Map<string, number>();
// HomeKit sends the single target temperature together with the range.
const RANGE_COMPANION_WAIT_MS = 300;
const RANGE_COMPANION_WINDOW_MS = 2000;

class CoolSetpoint extends ThermostatCharacteristicWrapper {
  ctype = this.Characteristic.CoolingThresholdTemperature;
  get = async () => {
    return convertSystemTemp2CharTemp(
      await this.system.config.getZoneActivityCoolSetpoint(this.context.zone, await this.getActivity()),
      await this.system.config.getUnits(),
    );
  };

  set = async (value: CharacteristicValue) => {
    rangeSetAt.set(`${this.context.serialNumber}:${this.context.zone}`, Date.now());
    return await this.system.config.setZoneActivityManualHold(
      this.context.zone,
      convertCharTemp2SystemTemp(value, await this.system.config.getUnits()),
      null,
      await this.getHoldTime(),
    );
  };
}

class HeatSetpoint extends ThermostatCharacteristicWrapper {
  ctype = this.Characteristic.HeatingThresholdTemperature;
  default_value = 10;

  get = async () => {
    return convertSystemTemp2CharTemp(
      await this.system.config.getZoneActivityHeatSetpoint(this.context.zone, await this.getActivity()),
      await this.system.config.getUnits(),
    );
  };

  set = async (value: CharacteristicValue) => {
    rangeSetAt.set(`${this.context.serialNumber}:${this.context.zone}`, Date.now());
    return await this.system.config.setZoneActivityManualHold(
      this.context.zone,
      null,
      convertCharTemp2SystemTemp(value, await this.system.config.getUnits()),
      await this.getHoldTime(),
    );
  };
}

class GeneralSetpoint extends ThermostatCharacteristicWrapper {
  /*
   * HomeKit always sends this action. But we only use it when in a non-range
   * system mode (i.e. heat or cool, not auto).
   */
  ctype = this.Characteristic.TargetTemperature;
  get = async () => {
    const mode = await this.system.config.getMode();
    const activity = await this.getActivity();
    switch (mode) {
      case SYSTEM_MODE.COOL:
        return convertSystemTemp2CharTemp(
          await this.system.config.getZoneActivityCoolSetpoint(this.context.zone, activity),
          await this.system.config.getUnits(),
        );
      case SYSTEM_MODE.HEAT:
        return convertSystemTemp2CharTemp(
          await this.system.config.getZoneActivityHeatSetpoint(this.context.zone, activity),
          await this.system.config.getUnits(),
        );
      default:
        return convertSystemTemp2CharTemp(
          (
            await this.system.config.getZoneActivityCoolSetpoint(this.context.zone, activity) +
            await this.system.config.getZoneActivityHeatSetpoint(this.context.zone, activity)
          ) / 2,
          await this.system.config.getUnits(),
        );
    }
  };

  set = async (value: CharacteristicValue) => {
    const svalue = convertCharTemp2SystemTemp(value, await this.system.config.getUnits());
    // A mode change sent with this temperature decides what it applies to.
    let mode = this.system.config.getRequestedMode() ?? await this.system.config.getMode();
    if (mode === SYSTEM_MODE.AUTO) {
      await new Promise(r => setTimeout(r, RANGE_COMPANION_WAIT_MS));
      mode = this.system.config.getRequestedMode() ?? mode;
    }
    switch (mode) {
      case SYSTEM_MODE.COOL:
        return await this.system.config.setZoneActivityManualHold(
          this.context.zone,
          svalue,
          null,
          await this.getHoldTime(),
        );
      case SYSTEM_MODE.HEAT:
        return await this.system.config.setZoneActivityManualHold(
          this.context.zone,
          null,
          svalue,
          await this.getHoldTime(),
        );
      case SYSTEM_MODE.AUTO: {
        // In auto mode the heating and cooling temperatures carry the change.
        // HomeKit sends this one along with them, and then there is nothing
        // more to do. Sent alone, it would change nothing, so say so.
        const since_range_set = Date.now() - (rangeSetAt.get(`${this.context.serialNumber}:${this.context.zone}`) ?? -Infinity);
        if (since_range_set >= 0 && since_range_set <= RANGE_COMPANION_WINDOW_MS) {
          return;
        }
        throw new Error('in auto mode, set the heating and cooling temperatures. A single target temperature changes nothing');
      }
      default:
        this.log.error(`Don't know how to set target temp for mode '${mode}'. Report bug: https://bit.ly/3igbU7D`);
        throw new this.platform.api.hap.HapStatusError(this.platform.api.hap.HAPStatus.INVALID_VALUE_IN_REQUEST);
    }
  };
}

export class ACService extends MultiWrapper {
  WRAPPERS = [
    CurrentACStatus,
    TargetACState,
    DisplayUnits,
    CurrentTemp,
    GeneralSetpoint,
    CoolSetpoint,
    HeatSetpoint,
  ];
}
