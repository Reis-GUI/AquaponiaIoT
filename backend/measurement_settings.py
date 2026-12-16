"""Shared configuration contract for the API, MQTT synchronization and alerts."""
import copy
import json
import math


DEFAULT_SETTINGS = {
    "publish_interval_ms": 30000, "poll_interval_ms": 10000, "stale_after_ms": 3600000,
    "od_warning": 5.0, "od_critical": 3.0,
    "ph_warning_low": 6.5, "ph_warning_high": 8.5,
    "ph_critical_low": 5.5, "ph_critical_high": 9.5,
    "tds_warning": 500.0, "turbidity_warning": 15.0, "turbidity_critical": 30.0,
    "ph_reference_1": 7.0, "ph_voltage_1_mv": 2211.2,
    "ph_reference_2": 4.0, "ph_voltage_2_mv": 2353.0,
    "od_reference_mv": 193.7, "od_reference_c": 23.94,
}
HARDWARE_FIELDS = ("publish_interval_ms", "ph_reference_1", "ph_voltage_1_mv",
                   "ph_reference_2", "ph_voltage_2_mv", "od_reference_mv", "od_reference_c")


def validate_settings(values):
    if not isinstance(values, dict) or set(values) != set(DEFAULT_SETTINGS):
        raise ValueError("Informe todos os parâmetros de medição, sem campos adicionais.")
    if any(type(value) not in (int, float) or not math.isfinite(value) for value in values.values()):
        raise ValueError("Todos os parâmetros devem ser números finitos.")
    for key, minimum, maximum in (("publish_interval_ms", 5000, 86400000),
                                  ("poll_interval_ms", 1000, 3600000),
                                  ("stale_after_ms", 1000, 604800000)):
        if int(values[key]) != values[key] or not minimum <= values[key] <= maximum:
            raise ValueError("Intervalo inválido: " + key)
    if not 0 <= values["od_critical"] < values["od_warning"] <= 30:
        raise ValueError("OD: o limite crítico deve ser menor que o de atenção (0 a 30 mg/L).")
    if not 0 <= values["ph_critical_low"] < values["ph_warning_low"] < values["ph_warning_high"] < values["ph_critical_high"] <= 14:
        raise ValueError("pH: ordene os limites crítico inferior, atenção inferior, atenção superior e crítico superior.")
    if not 0 < values["tds_warning"] <= 100000:
        raise ValueError("TDS: informe um limite maior que zero, até 100.000 ppm.")
    if not 0 <= values["turbidity_warning"] < values["turbidity_critical"] <= 10000:
        raise ValueError("Turbidez: o limite de atenção deve ser menor que o crítico.")
    if not all(0 <= values[key] <= 14 for key in ("ph_reference_1", "ph_reference_2")) or abs(values["ph_reference_1"] - values["ph_reference_2"]) < .01:
        raise ValueError("Use duas referências distintas de pH, entre 0 e 14.")
    if not all(0 <= values[key] <= 3300 for key in ("ph_voltage_1_mv", "ph_voltage_2_mv")) or abs(values["ph_voltage_1_mv"] - values["ph_voltage_2_mv"]) < 1:
        raise ValueError("As tensões de pH devem ficar entre 0 e 3.300 mV e diferir em pelo menos 1 mV.")
    if not 0 < values["od_reference_mv"] <= 3300 or not 0 <= values["od_reference_c"] <= 40:
        raise ValueError("OD: use uma tensão entre 0 e 3.300 mV e temperatura entre 0 e 40 °C.")
    return dict(values)


def read_settings(db, table, tenant, device):
    row = db.get_item(TableName=table, Key={"pk": {"S": "CONFIG#" + tenant}, "sk": {"S": device}},
                      ConsistentRead=True).get("Item")
    if not row:
        return {"version": 0, "settings": copy.deepcopy(DEFAULT_SETTINGS)}
    return {"version": int(row["version"]["N"]), "settings": validate_settings(json.loads(row["settings"]["S"]))}


def hardware_settings(settings):
    return {key: settings[key] for key in HARDWARE_FIELDS}


def hardware_matches(desired, reported):
    if not isinstance(reported, dict) or set(reported) != set(HARDWARE_FIELDS):
        return False
    return all(type(reported[key]) in (int, float) and math.isfinite(reported[key])
               and math.isclose(desired[key], reported[key], rel_tol=1e-6, abs_tol=.001)
               for key in HARDWARE_FIELDS)


def config_command(version, settings):
    # Small, versioned wire format, parsed atomically by the ESP32 without a new library.
    return ("SW1," + str(version) + "," + ",".join(format(settings[key], ".9g") for key in HARDWARE_FIELDS)).encode("ascii")


def sensor_level(key, value, settings):
    if type(value) not in (int, float) or not math.isfinite(value):
        return None
    if key == "dissolved_oxygen":
        return "danger" if value < settings["od_critical"] else "warn" if value < settings["od_warning"] else "good"
    if key == "ph":
        return "danger" if value < settings["ph_critical_low"] or value > settings["ph_critical_high"] else "warn" if value < settings["ph_warning_low"] or value > settings["ph_warning_high"] else "good"
    if key == "tds":
        return "warn" if value >= settings["tds_warning"] else "good"
    if key == "turbidity":
        return "danger" if value >= settings["turbidity_critical"] else "warn" if value >= settings["turbidity_warning"] else "good"
    return None
