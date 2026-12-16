#ifndef SENSORS_DRIVER_H
#define SENSORS_DRIVER_H

#include <DHT.h>
#include <DHT_U.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include "MeasurementValues.h"

class SensorsDriver {
public:
    SensorsDriver();

    void begin();
    void configureCalibration(const MeasurementValues& values) { calibration = &values; }

    float getAirTemperature();
    float getAirHumidity();
    float getWaterTemperature();
    float getTDS();
    float getTurbidity();
    float getFlow();
    float getPH();
    float getDissolvedOxygen();                   // mg/L, usa a temperatura da agua (DS18B20)
    float getDissolvedOxygen(float waterTempC);   // mg/L, usa a temperatura ja lida (evita nova leitura)
    void  updateDissolvedOxygenFilter();          // chamar com frequencia no loop() (nao bloqueia)

    // Leituras cruas para afericao das referencias de calibracao.
    float getPhRawVoltage();
    float getDoRawVoltageMv();   // tensao instantanea do sensor de OD (mV), sem filtro

private:
    const MeasurementValues* calibration = nullptr;
    DHT_Unified dht;
    OneWire oneWire;
    DallasTemperature ds18;

    const float VREF = 3.3;

    float phSlope = -5.70f;
    float phOffset = 21.34f;

    // ---- Filtro do sensor de OD (mediana de 5 + 2 passa-baixas IIR em cascata) ----
    float readDoMv();
    void  warmUpDoFilter();
    float doWindow[5];
    uint8_t doWinIdx = 0;
    uint8_t doWinCount = 0;
    float doStage1 = 0.0f;
    float doStage2 = 0.0f;
    bool  doFilterReady = false;
    unsigned long doLastUpdateUs = 0;
};

#endif
