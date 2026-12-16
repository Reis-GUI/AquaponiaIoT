#include <Arduino.h>
#include <WiFi.h>
#include "SensorsDriver.h"
#include "SDDriver.h"
#include "WiFiDriver.h"
#include "TimeService.h"
#include "AwsIot.h"
#include "AwsCerts.h"
#include "MeasurementConfig.h"
#include <Wire.h>
#include "RTClib.h"

#include <SPI.h>
#include <SD.h>

#define PIN_LED_V 13
// ===== INSTÂNCIAS =====

SensorsDriver sensors;
SDDriver sd;
RTC_DS3231 rtc;
MeasurementConfig measurementConfig;

// ===== CONFIG =====
#define MAX_CHART_POINTS 50

// ===== WiFi (configurado em tempo de execucao via portal AP) =====
// Ao ligar sem rede salva (ou se a rede salva nao responder), o ESP cria o AP
// abaixo. Conecte nele pelo celular/PC e escolha a rede em http://192.168.4.1
#define WIFI_AP_NAME      "SmartWater-Config"
#include "WiFiPortal.h"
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
#define AWS_CONFIG_ROOT "smartwater/v2/aquaponia-utfpr/esp32-smartwater/config"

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

String serialBuffer = "";

void handleCalibrationCommand(String cmd) {
  cmd.trim();
  cmd.toUpperCase();

  if (cmd.length() == 0) return;

   if (cmd.startsWith("SETTIME")) {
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

  } else if (cmd == "WIFIRESET") {
    Serial.println("Apagando rede WiFi salva e reiniciando. O portal de configuracao vai abrir.");
    wifi.resetCredentials();
    delay(500);
    ESP.restart();
  } else {
    Serial.println("Comando desconhecido. Use:  SETTIME ou WIFIRESET");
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

  if (!measurementConfig.begin()) Serial.println("Falha ao abrir NVS de configuracao; alteracoes remotas nao serao confirmadas.");
  sensors.configureCalibration(measurementConfig.values());
  sensors.begin();

  // WiFi: usa a rede salva ou abre o portal AP para configurar
  if (!wifi.begin(WIFI_AP_NAME, WIFI_AP_PASSWORD, WIFI_PORTAL_TIMEOUT_S)) {
    Serial.println("Sem WiFi. Reiniciando para tentar de novo...");
    delay(1000);
    ESP.restart();
  }

  awsIot.setCertificates(AWS_ROOT_CA, AWS_DEVICE_CERT, AWS_PRIVATE_KEY);
  awsIot.configureLed(PIN_LED_V, AWS_LED_ROOT "/set", AWS_LED_ROOT "/state");
  awsIot.configureMeasurements(measurementConfig, AWS_CONFIG_ROOT "/set", AWS_CONFIG_ROOT "/get", AWS_CONFIG_ROOT "/state");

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
unsigned long lastPublish = 0;
unsigned long activePublishInterval = 0;

void loop() {

  handleSerialInput();
  sensors.updateDissolvedOxygenFilter();  // mantém o filtro do sensor de OD rodando (100 Hz, sem bloquear)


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
  const unsigned long interval = measurementConfig.values().publish_interval_ms;
  if (activePublishInterval != interval) {
    // A changed interval starts a fresh cycle; MQTT and the OD filter keep running.
    if (activePublishInterval != 0) lastPublish = nowMs;
    activePublishInterval = interval;
  }
  if (nowMs - lastPublish < interval) {
    return; // ainda não é hora de ler/publicar os sensores
  }
  lastPublish = nowMs;
  
  float hum = sensors.getAirHumidity();
  float airTemp = sensors.getAirTemperature();
  float turb = NAN; // Sonda desativada: indisponivel, sem falsa normalizacao.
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
