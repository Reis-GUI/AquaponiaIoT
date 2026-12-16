#include "MeasurementConfig.h"

namespace {
constexpr uint32_t MAGIC = 0x53573101;
struct StoredMeasurement { uint32_t magic; MeasurementValues values; };
}

bool MeasurementConfig::begin() {
    ready = preferences.begin("sw-measure", false);
    if (!ready) return false;
    StoredMeasurement stored{};
    if (preferences.getBytesLength("settings") == sizeof(stored)
        && preferences.getBytes("settings", &stored, sizeof(stored)) == sizeof(stored)
        && stored.magic == MAGIC && validMeasurementValues(stored.values)) current = stored.values;
    return true;
}

bool MeasurementConfig::accept(const uint8_t* payload, size_t size) {
    MeasurementValues candidate;
    if (!ready || !parseMeasurementCommand(payload, size, candidate) || candidate.version < current.version) return false;
    if (candidate.version == current.version) return sameMeasurementValues(candidate, current);
    const StoredMeasurement stored{MAGIC, candidate};
    // One NVS value makes persistence atomic; only confirm after the write succeeds.
    if (preferences.putBytes("settings", &stored, sizeof(stored)) != sizeof(stored)) return false;
    current = candidate;
    return true;
}
