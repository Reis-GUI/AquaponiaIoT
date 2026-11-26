#include "Calibration.h"

void Calibration::begin() {
    prefs.begin("smartwater", false); // namespace "smartwater", modo leitura/escrita

    // A calibração do OD agora é fixa no firmware (SensorsDriver.cpp): limpa as
    // chaves antigas que ficaram salvas na NVS.
    prefs.remove("do_cal_v");
    prefs.remove("do_cal_t");
}

PhCalibration Calibration::getPh() {
    PhCalibration cal;
    cal.slope  = prefs.getFloat("ph_slope", DEFAULT_PH_SLOPE);
    cal.offset = prefs.getFloat("ph_offset", DEFAULT_PH_OFFSET);
    return cal;
}

void Calibration::savePh(float slope, float offset) {
    prefs.putFloat("ph_slope", slope);
    prefs.putFloat("ph_offset", offset);
}

void Calibration::resetToDefaults() {
    prefs.putFloat("ph_slope", DEFAULT_PH_SLOPE);
    prefs.putFloat("ph_offset", DEFAULT_PH_OFFSET);
}
