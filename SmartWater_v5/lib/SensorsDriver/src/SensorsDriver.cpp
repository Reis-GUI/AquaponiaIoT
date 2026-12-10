#include "SensorsDriver.h"
#include <Arduino.h>

#define DHTPIN 15
#define DHTTYPE DHT11
#define DS18PIN 14
#define TDSPIN 34
#define turbPin 32
#define flowPin 35
#define doPin 33
#define phPin 36

// ===== Oxigênio dissolvido (sensor analógico galvânico, tipo DFRobot SEN0237) =====
// Calibração de 1 ponto, FIXA no firmware. Valores obtidos com a sonda no ar
// (saturada), lidos com analogReadMilliVolts() e o filtro abaixo.
// Se trocar a membrana/solução da sonda, refaça a medição e atualize aqui.
#define DO_CAL_V_MV 193.7f //mV
#define DO_CAL_T_C  23.94f // temperatura (°C) em que essa tensão foi medida
#define DO_TEMP_COMP_MV_PER_C 35.0f   // variação da tensão de saturação por °C (padrão DFRobot)

// Filtro digital: amostragem a 100 Hz, mediana de 5 e dois passa-baixas
// de 1a ordem em cascata com corte de 0,05 Hz.
#define DO_SAMPLE_PERIOD_US  10000UL
#define DO_OVERSAMPLE        4
#define DO_FILTER_FC_HZ      0.05f

// Tabela padrão de saturação de O2 dissolvido (µg/L) de 0 a 40°C,
// referência amplamente usada em kits de sensores de OD analógicos.
static const uint16_t DO_TABLE[41] = {
    14460, 14220, 13820, 13440, 13090, 12740, 12420, 12110, 11810, 11530,
    11260, 11010, 10770, 10530, 10300, 10080, 9860,  9660,  9460,  9270,
    9080,  8900,  8730,  8570,  8410,  8250,  8110,  7960,  7820,  7690,
    7560,  7430,  7300,  7180,  7070,  6950,  6840,  6730,  6630,  6530,
    6410
};

SensorsDriver::SensorsDriver() 
: dht(DHTPIN, DHTTYPE),
  oneWire(DS18PIN),
  ds18(&oneWire) {}

void SensorsDriver::begin() {
    dht.begin();
    ds18.begin();
    analogSetPinAttenuation(doPin, ADC_11db);  // faixa ~0 a 3,1 V para o sensor de OD
    analogSetPinAttenuation(phPin, ADC_11db);  // faixa ~0 a 3,1 V para o sensor de pH
    warmUpDoFilter();
}

float SensorsDriver::getAirTemperature(){
  sensors_event_t event;
  dht.temperature().getEvent(&event);
  return isnan(event.temperature) ? NAN : event.temperature;
}

float SensorsDriver::getAirHumidity(){
  sensors_event_t event;
  dht.humidity().getEvent(&event);
  return isnan(event.relative_humidity) ? NAN : event.relative_humidity;
}

float SensorsDriver::getWaterTemperature(){
  ds18.requestTemperatures();
  float tempW = ds18.getTempCByIndex(0);
  return (tempW == DEVICE_DISCONNECTED_C) ? NAN : tempW;
}

float SensorsDriver::getTDS() {
  int adcValue = analogRead(TDSPIN);
  float voltage = adcValue * (VREF / 4095.0); 
  float temperature = getWaterTemperature();

  if (isnan(temperature)) return NAN;

  float compensationCoefficient = 1.0 + 0.02 * (temperature - 25.0);
  float compensationVoltage = voltage / compensationCoefficient;

  return (133.42 * pow(compensationVoltage,3)
        - 255.86 * pow(compensationVoltage,2)
        + 857.39 * compensationVoltage) * 0.5;
}

float SensorsDriver::getTurbidity() {
  /*int adcSum = 0;

  for (int i = 0; i < 20; i++) {
    adcSum += analogRead(turbPin);
    delay(5);
  }

  float voltage = (adcSum / 20.0) * (3.3 / 4095.0);

  float ntu;
  if (voltage < 0.35) ntu = 0;
  else if (voltage > 2.2) ntu = 3000;
  else ntu = 1400 * voltage * voltage - 4200 * voltage + 3200;

  ntu = constrain(ntu, 0, 3000);
  return ntu / 10;*/
  return 0;
}

float SensorsDriver::getFlow() {
  float analogValue = analogRead(flowPin);

  return (analogValue / 4095.0) * 100.0;
  
}

static constexpr float PH7_MV = 2211.2f; // Exemplo. Use o valor medido em pH 7.
static constexpr float PH4_MV = 2353.0f; // Exemplo. Use o valor medido em pH 4.

float SensorsDriver::getPhRawVoltage() {
  constexpr int amostras = 32;
  uint32_t somaMv = 0;

  for (int i = 0; i < amostras; i++) {
    somaMv += analogReadMilliVolts(phPin);
    delay(10);
  }

  return static_cast<float>(somaMv) / amostras / 1000.0f;
}

float SensorsDriver::getPH() {
  const float mv = getPhRawVoltage() * 1000.0f;

  Serial.printf("pH: %.1f mV | ponto pH 4: %.1f mV\n", mv, PH4_MV);
  
  return 7.0f + (mv - PH7_MV) * (4.0f - 7.0f) / (PH4_MV - PH7_MV);
}


// ---------- Oxigênio dissolvido ----------

// Uma leitura de tensão (mV), média de DO_OVERSAMPLE conversões.
// analogReadMilliVolts() usa a calibração de fábrica do ADC do ESP32.
float SensorsDriver::readDoMv() {
  float sum = 0;
  for (int i = 0; i < DO_OVERSAMPLE; i++) sum += analogReadMilliVolts(doPin);
  return sum / DO_OVERSAMPLE;
}

float SensorsDriver::getDoRawVoltageMv() {
  return readDoMv();
}

// Deixa o filtro já "assentado" no valor atual (evita transitório na partida):
// 40 leituras, ordena e faz a média do miolo (descarta 20% de cada ponta).
void SensorsDriver::warmUpDoFilter() {
  const int N = 40;
  float v[N];
  for (int i = 0; i < N; i++) {
    v[i] = readDoMv();
    delay(5);
  }
  for (int i = 1; i < N; i++) {
    float k = v[i];
    int j = i - 1;
    while (j >= 0 && v[j] > k) { v[j + 1] = v[j]; j--; }
    v[j + 1] = k;
  }
  float sum = 0;
  int cut = N / 5;
  for (int i = cut; i < N - cut; i++) sum += v[i];
  float mean = sum / (N - 2 * cut);

  for (int i = 0; i < 5; i++) doWindow[i] = mean;
  doWinCount = 5;
  doWinIdx = 0;
  doStage1 = doStage2 = mean;
  doLastUpdateUs = micros();
  doFilterReady = true;
}

// Chamar no loop(). Roda no máximo a 100 Hz e nunca bloqueia.
// O coeficiente do IIR usa o tempo real decorrido, então continua correto
// mesmo que o loop fique parado (ex.: leitura do DS18B20 ou reconexão MQTT).
void SensorsDriver::updateDissolvedOxygenFilter() {
  if (!doFilterReady) {
    warmUpDoFilter();
    return;
  }

  unsigned long nowUs = micros();
  unsigned long elapsedUs = nowUs - doLastUpdateUs;
  if (elapsedUs < DO_SAMPLE_PERIOD_US) return;
  doLastUpdateUs = nowUs;

  // mediana de 5: elimina picos isolados
  doWindow[doWinIdx] = readDoMv();
  doWinIdx = (doWinIdx + 1) % 5;
  float t[5];
  for (int i = 0; i < 5; i++) t[i] = doWindow[i];
  for (int i = 1; i < 5; i++) {
    float k = t[i];
    int j = i - 1;
    while (j >= 0 && t[j] > k) { t[j + 1] = t[j]; j--; }
    t[j + 1] = k;
  }
  float median = t[2];

  // dois passa-baixas de 1a ordem em cascata
  float dt = elapsedUs / 1000000.0f;
  float rc = 1.0f / (2.0f * PI * DO_FILTER_FC_HZ);
  float alpha = dt / (rc + dt);
  doStage1 += alpha * (median - doStage1);
  doStage2 += alpha * (doStage1 - doStage2);
}

// DO saturado (µg/L) na temperatura dada, com interpolação linear entre os graus da tabela.
static float doSaturationUgL(float tempC) {
  tempC = constrain(tempC, 0.0f, 40.0f);
  int i = (int)floorf(tempC);
  if (i >= 40) return DO_TABLE[40];
  float frac = tempC - i;
  return DO_TABLE[i] + frac * ((float)DO_TABLE[i + 1] - (float)DO_TABLE[i]);
}

// Retorna o oxigênio dissolvido em mg/L (NAN se a temperatura for inválida).
//   1) tensão filtrada do sensor (mV)
//   2) tensão de saturação na temperatura atual (calibração de 1 ponto + compensação)
//   3) DO = V_medida * DO_saturado(T) / V_saturação
float SensorsDriver::getDissolvedOxygen(float waterTempC) {
  if (isnan(waterTempC)) return NAN;

  updateDissolvedOxygenFilter();   // garante que o filtro está inicializado/atualizado
  float voltageMv = doStage2;

  float vSaturation = DO_CAL_V_MV + DO_TEMP_COMP_MV_PER_C * (waterTempC - DO_CAL_T_C);
  if (vSaturation <= 0.0f) return NAN;

  float doMicrogramsPerL = voltageMv * doSaturationUgL(waterTempC) / vSaturation;
  if (doMicrogramsPerL < 0.0f) doMicrogramsPerL = 0.0f;

  return doMicrogramsPerL / 1000.0f;   // µg/L -> mg/L
}

float SensorsDriver::getDissolvedOxygen() {
  return getDissolvedOxygen(getWaterTemperature());
}
