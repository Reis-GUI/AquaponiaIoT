#include "MeasurementValues.h"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cerrno>

bool validMeasurementValues(const MeasurementValues& v) {
    return v.version <= 2147483647UL && v.publish_interval_ms >= 5000 && v.publish_interval_ms <= 86400000UL
        && std::isfinite(v.ph_reference_1) && std::isfinite(v.ph_reference_2)
        && v.ph_reference_1 >= 0 && v.ph_reference_1 <= 14 && v.ph_reference_2 >= 0 && v.ph_reference_2 <= 14
        && std::fabs(v.ph_reference_1 - v.ph_reference_2) >= .01f
        && std::isfinite(v.ph_voltage_1_mv) && std::isfinite(v.ph_voltage_2_mv)
        && v.ph_voltage_1_mv >= 0 && v.ph_voltage_1_mv <= 3300 && v.ph_voltage_2_mv >= 0 && v.ph_voltage_2_mv <= 3300
        && std::fabs(v.ph_voltage_1_mv - v.ph_voltage_2_mv) >= 1.0f
        && std::isfinite(v.od_reference_mv) && v.od_reference_mv > 0 && v.od_reference_mv <= 3300
        && std::isfinite(v.od_reference_c) && v.od_reference_c >= 0 && v.od_reference_c <= 40;
}

bool sameMeasurementValues(const MeasurementValues& a, const MeasurementValues& b) {
    return a.version == b.version && a.publish_interval_ms == b.publish_interval_ms
        && a.ph_reference_1 == b.ph_reference_1 && a.ph_reference_2 == b.ph_reference_2
        && a.ph_voltage_1_mv == b.ph_voltage_1_mv && a.ph_voltage_2_mv == b.ph_voltage_2_mv
        && a.od_reference_mv == b.od_reference_mv && a.od_reference_c == b.od_reference_c;
}

bool parseMeasurementCommand(const uint8_t* payload, size_t size, MeasurementValues& result) {
    if (size < 5 || size >= 256 || std::memcmp(payload, "SW1,", 4) != 0
        || std::memchr(payload, '\0', size)) return false;
    char buffer[256];
    std::memcpy(buffer, payload + 4, size - 4);
    buffer[size - 4] = '\0';
    char* tokens[8];
    char* next = buffer;
    for (unsigned int i = 0; i < 8; ++i) {
        tokens[i] = next;
        char* comma = std::strchr(next, ',');
        if ((i < 7 && !comma) || (i == 7 && comma)) return false;
        if (comma) { *comma = '\0'; next = comma + 1; }
        if (!*tokens[i]) return false;
    }
    MeasurementValues candidate;
    uint32_t* integers[] = {&candidate.version, &candidate.publish_interval_ms};
    for (unsigned int i = 0; i < 2; ++i) {
        for (const char* digit = tokens[i]; *digit; ++digit) if (*digit < '0' || *digit > '9') return false;
        char* end;
        errno = 0;
        unsigned long number = std::strtoul(tokens[i], &end, 10);
        if (errno || *end || number > 2147483647UL) return false;
        *integers[i] = static_cast<uint32_t>(number);
    }
    float* points[] = {&candidate.ph_reference_1, &candidate.ph_voltage_1_mv, &candidate.ph_reference_2,
        &candidate.ph_voltage_2_mv, &candidate.od_reference_mv, &candidate.od_reference_c};
    for (unsigned int i = 0; i < 6; ++i) {
        char* end;
        errno = 0;
        *points[i] = std::strtof(tokens[i + 2], &end);
        if (errno || end == tokens[i + 2] || *end) return false;
    }
    if (candidate.version == 0 || !validMeasurementValues(candidate)) return false;
    result = candidate;
    return true;
}

int measurementReport(char* buffer, size_t size, const MeasurementValues& v) {
    return std::snprintf(buffer, size,
        "{\"version\":%lu,\"settings\":{\"publish_interval_ms\":%lu,"
        "\"ph_reference_1\":%.9g,\"ph_voltage_1_mv\":%.9g,\"ph_reference_2\":%.9g,"
        "\"ph_voltage_2_mv\":%.9g,\"od_reference_mv\":%.9g,\"od_reference_c\":%.9g}}",
        static_cast<unsigned long>(v.version), static_cast<unsigned long>(v.publish_interval_ms),
        v.ph_reference_1, v.ph_voltage_1_mv, v.ph_reference_2, v.ph_voltage_2_mv,
        v.od_reference_mv, v.od_reference_c);
}
