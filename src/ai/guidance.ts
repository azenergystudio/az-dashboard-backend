/**
 * Guidance library: what to check and how to fix each kind of finding.
 *
 * Keyed by finding category, then by the kind of value the parameter holds
 * (power, temperature, flow, efficiency, other). The text is written for a
 * facilities engineer. When alert rules are stored in the database later,
 * this file seeds the guidance table.
 */

export type FindingCategory =
  | 'NO_LIVE_DATA'
  | 'STALE_DATA'
  | 'FLATLINE'
  | 'NEGATIVE_VALUE'
  | 'OUT_OF_RANGE'
  | 'LOW_EFFICIENCY'
  | 'ABOVE_PREDICTED'
  | 'BELOW_PREDICTED'
  | 'DATA_QUALITY'
  | 'NOT_MAPPED'
  | 'HIGH_CONSUMER'
  | 'PEAK_DEMAND';

export type ValueKind =
  | 'power'
  | 'energy'
  | 'temperature'
  | 'flow'
  | 'efficiency'
  | 'humidity'
  | 'other';

export function valueKind(name: string, unit: string | null): ValueKind {
  const u = (unit ?? '').toLowerCase().replace(/\s/g, '');
  const n = name.toLowerCase();
  if (n.includes('cop') || n.includes('eer') || u === 'kw/kw')
    return 'efficiency';
  if (u === 'kwh' || u === 'mwh' || u === 'wh') return 'energy';
  if (u === 'kw' || u === 'w' || u === 'mw') return 'power';
  if (
    u.includes('°c') ||
    u === 'c' ||
    u === 'degc' ||
    n.includes('temperature')
  )
    return 'temperature';
  if (
    u.includes('l/s') ||
    u.includes('m3/h') ||
    u.includes('m³/h') ||
    u.includes('cfm') ||
    n.includes('flow')
  )
    return 'flow';
  if (u === '%' && (n.includes('humid') || n.includes('rh'))) return 'humidity';
  return 'other';
}

const generic: Record<FindingCategory, string[]> = {
  NO_LIVE_DATA: [
    'Confirm the point is included in the BMS point list sent to the gateway.',
    'Check the point name / tag in Live Data → point map matches what the gateway sends.',
    'Until live data arrives, only predicted (model) values can be shown.',
  ],
  STALE_DATA: [
    'Check the on-site gateway is powered and online, and that its buffer is forwarding.',
    'Check the BMS controller for this point is online (communication fault on the trunk).',
    'If the gateway was offline, trend-log backfill will fill the gap once it reconnects.',
  ],
  FLATLINE: [
    'A value that never changes usually means a failed sensor, a point in manual override or an out-of-service point.',
    'Check the point in the BMS for an override or "out of service" flag.',
    'Compare with a neighbouring sensor; replace or recalibrate the sensor if it is stuck.',
  ],
  NEGATIVE_VALUE: [
    'Negative power or flow usually means a reversed CT, wrong scaling or a wrong sign in the point configuration.',
    'Check meter wiring and the scaling factor configured in the BMS / gateway.',
  ],
  OUT_OF_RANGE: [
    'The value is outside the physically plausible range — check the sensor and its scaling.',
    'Check the unit configured for the point (°F vs °C, W vs kW).',
  ],
  LOW_EFFICIENCY: [
    'Check condenser / outdoor coil cleanliness and airflow around the outdoor unit.',
    'Check refrigerant charge and compressor staging with the maintenance contractor.',
    'Review chilled-water / supply-air setpoints — very low setpoints reduce efficiency.',
  ],
  ABOVE_PREDICTED: [
    'Compare the operating schedule in the BMS with the design schedule (out-of-hours running is the most common cause).',
    'Check setpoints have not been changed from design values.',
  ],
  BELOW_PREDICTED: [
    'Lower than predicted can be good (savings) or a sign the equipment is off, tripped or under-performing.',
    'Confirm the equipment is enabled and not in fault, and that comfort conditions are being met.',
  ],
  DATA_QUALITY: [
    'Readings are flagged by the source as not good (fault, override or uncertain).',
    'Check the point status flags in the BMS and clear overrides that are no longer needed.',
  ],
  NOT_MAPPED: [
    'No parameters are mapped to this item, so it cannot be monitored.',
    'Add its parameters under Management → Assets → ⋮ → Parameters, or import predicted data for it.',
  ],
  HIGH_CONSUMER: [
    'Review the operating schedule and setpoints of the largest consumers first — they give the biggest savings.',
  ],
  PEAK_DEMAND: [
    'Stagger start-up of large loads after the peak hour to reduce maximum demand.',
  ],
};

const byKind: Partial<
  Record<FindingCategory, Partial<Record<ValueKind, string[]>>>
> = {
  ABOVE_PREDICTED: {
    power: [
      'Check filters, coils and fan belts — fouling raises fan and compressor power.',
      'Check for simultaneous heating and cooling or valves stuck open.',
    ],
    energy: ['Check for equipment running outside occupied hours.'],
    temperature: [
      'A space or supply temperature above prediction points to insufficient cooling: check the valve / damper actuator and the setpoint.',
    ],
    flow: [
      'Higher airflow than design can mean a damper or VAV box stuck open, or a wrong fan speed setpoint.',
    ],
  },
  BELOW_PREDICTED: {
    power: ['Check the unit is running (trip, isolator or BMS disable).'],
    temperature: [
      'Temperature below prediction may mean over-cooling: raise the setpoint or check the control valve.',
    ],
    flow: [
      'Low airflow often comes from a dirty filter, a closed damper or a slipping belt.',
    ],
  },
};

export function guidanceFor(
  category: FindingCategory,
  kind: ValueKind = 'other',
): string[] {
  return [...(byKind[category]?.[kind] ?? []), ...generic[category]];
}
