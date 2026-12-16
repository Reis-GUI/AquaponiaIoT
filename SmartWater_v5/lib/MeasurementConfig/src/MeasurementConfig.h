#ifndef MEASUREMENT_CONFIG_H
#define MEASUREMENT_CONFIG_H

#include <Preferences.h>
#include "MeasurementValues.h"

class MeasurementConfig {
public:
    bool begin();
    bool accept(const uint8_t* payload, size_t size);
    const MeasurementValues& values() const { return current; }
private:
    Preferences preferences;
    MeasurementValues current;
    bool ready = false;
};

#endif
