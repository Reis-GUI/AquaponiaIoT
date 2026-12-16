#ifndef MEASUREMENT_VALUES_H
#define MEASUREMENT_VALUES_H

#include <cstddef>
#include <cstdint>

struct MeasurementValues {
    uint32_t version = 0;
    uint32_t publish_interval_ms = 30000;
    float ph_reference_1 = 7.0f;
    float ph_voltage_1_mv = 2211.2f;
    float ph_reference_2 = 4.0f;
    float ph_voltage_2_mv = 2353.0f;
    float od_reference_mv = 193.7f;
    float od_reference_c = 23.94f;
};

bool validMeasurementValues(const MeasurementValues& values);
bool sameMeasurementValues(const MeasurementValues& a, const MeasurementValues& b);
bool parseMeasurementCommand(const uint8_t* payload, size_t size, MeasurementValues& result);
int measurementReport(char* buffer, size_t size, const MeasurementValues& values);

#endif
