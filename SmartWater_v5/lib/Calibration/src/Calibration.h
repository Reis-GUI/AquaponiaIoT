#ifndef CALIBRATION_H
#define CALIBRATION_H

#include <Preferences.h>

struct PhCalibration {
    float slope;
    float offset;
};

// Guarda a calibração de pH na memória não-volátil (NVS) do ESP32,
// pra sobreviver a reinicializações e quedas de energia.
class Calibration {
public:
    void begin();

    PhCalibration getPh();

    void savePh(float slope, float offset);

    void resetToDefaults();

private:
    Preferences prefs;

    static constexpr float DEFAULT_PH_SLOPE  = -5.70f;
    static constexpr float DEFAULT_PH_OFFSET = 21.34f;
};

#endif
