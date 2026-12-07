#include <Arduino.h>
#include <WiFi.h>
#include "SensorsDriver.h"
#include "SDDriver.h"
#include "WiFiDriver.h"
#include "TimeService.h"
#include "AwsIot.h"
#include "AwsCerts.h"
#include "Calibration.h"
#include <Wire.h>
#include "RTClib.h"

#include <SPI.h>
#include <SD.h>

#define PIN_LED_V 13
// ===== INSTÂNCIAS =====

SensorsDriver sensors;
SDDriver sd;
RTC_DS3231 rtc;
Calibration calibration;

// ===== CONFIG =====
#define MAX_CHART_POINTS 50

// ===== WiFi (configurado em tempo de execucao via portal AP) =====
// Ao ligar sem rede salva (ou se a rede salva nao responder), o ESP cria o AP
// abaixo. Conecte nele pelo celular/PC e escolha a rede em http://192.168.4.1
#define WIFI_AP_NAME      "SmartWater-Config"
#define WIFI_AP_PASSWORD  "smartwater"      // minimo 8 caracteres (nullptr = AP aberto)
#define WIFI_PORTAL_TIMEOUT_S 180           // portal fecha e o ESP reinicia apos esse tempo
#define WIFI_LOST_RESTART_MS  300000UL      // 5 min sem WiFi -> reinicia (reabre o portal se a rede mudou)

WiFiDriver wifi;

// ====== Declarações AWS IoT Core ======

// Endpoint específico da SUA conta AWS. Pegue em:
// Console AWS -> IoT Core -> Settings -> "Endpoint"
#define AWS_ENDPOINT "a3cm62i6pubgv9-ats.iot.sa-east-1.amazonaws.com"

// Precisa ser igual ao "Thing name" cadastrado / permitido na Policy
#define AWS_CLIENT_ID "esp32-smartwater"

#define AWS_TOPIC "smartwater/telemetry"
#define AWS_LED_ROOT "smartwater/v2/aquaponia-utfpr/esp32-smartwater/led"

AwsIot awsIot(
    AWS_ENDPOINT,
    AWS_CLIENT_ID,
    AWS_TOPIC
);

// ===== CSV UTILS =====

void cleanLine(String &line) {
  line.replace("\r", "");
  line.replace("\n", "");
  line.trim();
}

String getCSVField(String data, int index) {
  int found = 0;
  int start = 0;
  int end = -1;

  for (int i = 0; i <= data.length(); i++) {
    if (data.charAt(i) == ';' || i == data.length()) {
      found++;
      if (found - 1 == index) {
        return data.substring(start, i);
      }
      start = i + 1;
    }
  }
  return "";
}

// ===== STRUCT =====
struct ChunkState {
  int section;
  File csvFile;
  int lineCount;
  int skipLines;
  int totalLines;
  bool headerSkipped;
  bool lastReadingLoaded;

  String lastDateTime;
  String lastTurbidity;
  String lastHumidity;
  String lastTempAir;
  String lastTempWater;
  String lastTDS;
};

// ===== CALIBRAÇÃO VIA SERIAL =====
// Abra o Monitor Serial (115200 baud) e envie um dos comandos abaixo
// (Enter no final). A calibração fica salva na memória (NVS) do ESP32,
// então sobrevive a reinicializações.
//
//   CALPH7   -> sonda de pH mergulhada na solução tampão pH 7.0
//   CALPH4   -> sonda de pH mergulhada na solução tampão pH 4.0
//              (envie CALPH7 primeiro, depois troque a solução e envie CALPH4)
//   CALSHOW  -> mostra a calibração atualmente salva
//   CALRESET -> volta pros valores de fábrica
bool watchPhVoltage = false;
unsigned long lastWatchPrint = 0;
float phPoint7Voltage = NAN;
String serialBuffer = "";

void printCalibration() {
  PhCalibration phCal = calibration.getPh();
  Serial.println("---- Calibracao atual ----");
  Serial.printf("pH: slope=%.4f offset=%.4f\n", phCal.slope, phCal.offset);
  Serial.println("---------------------------");
}

void handleCalibrationCommand(String cmd) {
  cmd.trim();
  cmd.toUpperCase();

  if (cmd.length() == 0) return;

  if (cmd == "CALPH7") {
    phPoint7Voltage = sensors.getPhRawVoltage();
    Serial.printf("Ponto pH 7.0 capturado: %.4f V. Troque para a solucao pH 4.0 e envie CALPH4\n", phPoint7Voltage);

  } else if (cmd == "CALPH4") {
    if (isnan(phPoint7Voltage)) {
      Serial.println("Erro: capture o ponto CALPH7 primeiro.");
      return;
    }

    float phPoint4Voltage = sensors.getPhRawVoltage();

    float slope = (4.0f - 7.0f) / (phPoint4Voltage - phPoint7Voltage);
    float offset = 7.0f - slope * phPoint7Voltage;

    sensors.setPhCalibration(slope, offset);
    calibration.savePh(slope, offset);

    Serial.printf("Calibracao de pH concluida! slope=%.4f offset=%.4f\n", slope, offset);
    phPoint7Voltage = NAN;

  } else if (cmd == "CALSHOW") {
    printCalibration();

  } else if (cmd.startsWith("SETTIME")) {
    // Uso: SETTIME AAAA MM DD HH MM SS  (ex: SETTIME 2026 07 30 14 32 00)
    int year, month, day, hour, minute, second;
    int parsed = sscanf(cmd.c_str(), "SETTIME %d %d %d %d %d %d",
                         &year, &month, &day, &hour, &minute, &second);

    if (parsed != 6) {
      Serial.println("Uso: SETTIME AAAA MM DD HH MM SS (ex: SETTIME 2026 07 30 14 32 00)");
      return;
    }

    rtc.adjust(DateTime(year, month, day, hour, minute, second));
    Serial.printf("RTC ajustado manualmente para %04d-%02d-%02d %02d:%02d:%02d\n",
                  year, month, day, hour, minute, second);

   } else if (cmd == "PHWATCH") {
    watchPhVoltage = !watchPhVoltage;
    Serial.println(watchPhVoltage
      ? "Monitorando tensao do pH a cada 2s. Envie PHWATCH de novo para parar."
      : "Parou de monitorar.");

  } else if (cmd == "WIFIRESET") {
    Serial.println("Apagando rede WiFi salva e reiniciando. O portal de configuracao vai abrir.");
    wifi.resetCredentials();
    delay(500);
    ESP.restart();

  } else if (cmd == "CALRESET") {
    calibration.resetToDefaults();
    PhCalibration phCal = calibration.getPh();
    sensors.setPhCalibration(phCal.slope, phCal.offset);
    Serial.println("Calibracao resetada para os valores de fabrica.");

  } else {
    Serial.println("Comando desconhecido. Use: CALPH7, CALPH4, CALSHOW, CALRESET, SETTIME, PHWATCH ou WIFIRESET");
  }
}

// Lê o Serial sem travar o loop principal (non-blocking)
void handleSerialInput() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n') {
      handleCalibrationCommand(serialBuffer);
      serialBuffer = "";
    } else if (c != '\r') {
      serialBuffer += c;
    }
  }
}

// ===== SETUP =====
void setup() {
  Serial.begin(115200);

  pinMode(PIN_LED_V, OUTPUT);
  digitalWrite(PIN_LED_V, HIGH);
  
  Wire.begin(16, 17);

  if (!rtc.begin()) {

  Serial.println("Erro no DS3231");

  while (1);
  }

  if (rtc.lostPower()) {
  Serial.println("RTC sem hora valida (bateria acabou ou primeira vez) - ajustando para a hora de compilacao do firmware.");
  rtc.adjust(DateTime(F(__DATE__), F(__TIME__)));
  } else {
  Serial.println("RTC ja mantem uma hora valida - nao vou sobrescrever.");
  }

  analogSetAttenuation(ADC_11db);
  analogReadResolution(12);

  sensors.begin();

  calibration.begin();
  PhCalibration phCal = calibration.getPh();
  sensors.setPhCalibration(phCal.slope, phCal.offset);
  printCalibration();

  // WiFi: usa a rede salva ou abre o portal AP para configurar
  if (!wifi.begin(WIFI_AP_NAME, WIFI_AP_PASSWORD, WIFI_PORTAL_TIMEOUT_S)) {
    Serial.println("Sem WiFi. Reiniciando para tentar de novo...");
    delay(1000);
    ESP.restart();
  }

  awsIot.setCertificates(AWS_ROOT_CA, AWS_DEVICE_CERT, AWS_PRIVATE_KEY);
  awsIot.configureLed(PIN_LED_V, AWS_LED_ROOT "/set", AWS_LED_ROOT "/state");

  if (awsIot.begin()) {

    Serial.println("MQTT Connected");
    
  }else{

    Serial.println("Failed to connect MQTT");
    ESP.restart();
  
  }

  sd.begin();

  if (!SD.exists("/data.csv")) {
    sd.writeFile("/data.csv",
      "Data_Hora;Turbidez;Umidade;Temp_ar;Temp_agua;TDS;PH;DO\n");
  }

  Serial.println("Servidor iniciado!");
}

// ===== LOOP =====
const unsigned long PUBLISH_INTERVAL_MS = 300000;
unsigned long lastPublish = 0;

void loop() {

  handleSerialInput();
  sensors.updateDissolvedOxygenFilter();  // mantém o filtro do sensor de OD rodando (100 Hz, sem bloquear)

  if (watchPhVoltage) {
    unsigned long nowWatch = millis();
    if (nowWatch - lastWatchPrint >= 2000) {
      lastWatchPrint = nowWatch;
      Serial.printf("pH tensao crua: %.4f V\n", sensors.getPhRawVoltage());
    }
  }

  // Se ficar muito tempo sem WiFi (ex.: a rede mudou ou a senha foi trocada),
  // reinicia: no boot a conexao falha e o portal AP abre para reconfigurar.
  static unsigned long wifiLostSince = 0;
  if (WiFi.status() != WL_CONNECTED) {
    if (wifiLostSince == 0) {
      wifiLostSince = millis();
    } else if (millis() - wifiLostSince > WIFI_LOST_RESTART_MS) {
      Serial.println("WiFi perdido por muito tempo. Reiniciando...");
      delay(100);
      ESP.restart();
    }
  } else {
    wifiLostSince = 0;
  }

  if (!awsIot.connected()) {
    awsIot.reconnect();
  }
  
  awsIot.loop();

  unsigned long nowMs = millis();
  if (nowMs - lastPublish < PUBLISH_INTERVAL_MS) {
    return; // ainda não é hora de ler/publicar os sensores
  }
  lastPublish = nowMs;
  
  float hum = sensors.getAirHumidity();
  float airTemp = sensors.getAirTemperature();
  float turb = 0; //sensors.getTurbidity();
  float waterTemp = sensors.getWaterTemperature();
  float tds = sensors.getTDS();
  float flow = sensors.getFlow();
  float ph = sensors.getPH();
  float dissolvedOxygen = sensors.getDissolvedOxygen(waterTemp);  // mg/L

  DateTime now = rtc.now();

  char dateTime[30];

  snprintf(dateTime, sizeof(dateTime),
         "%02d/%02d/%04d %02d:%02d:%02d",
         now.day(),
         now.month(),
         now.year(),
         now.hour(),
         now.minute(),
         now.second());

  char buffer[150];

  snprintf(buffer, sizeof(buffer),
    "%s;%.2f;%.2f;%.2f;%.2f;%.2f;%.2f;%.2f",
    dateTime, turb, hum, airTemp, waterTemp, tds, ph, dissolvedOxygen);

  Serial.println(buffer);

  sd.appendFile("/data.csv", buffer);

    if (awsIot.sendValues(
        airTemp,
        hum,
        waterTemp,
        turb,
        tds,
        flow,
        ph,
        dissolvedOxygen
      )) {

    Serial.println("MQTT OK");

  } else {

    Serial.println("MQTT FAIL");
  }
}
