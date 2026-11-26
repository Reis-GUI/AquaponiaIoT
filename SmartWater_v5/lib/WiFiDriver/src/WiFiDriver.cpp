#include "WiFiDriver.h"
#include <WiFiManager.h>

bool WiFiDriver::begin(const char* apName, const char* apPassword, uint16_t portalTimeoutSec) {
  WiFi.mode(WIFI_STA);

  WiFiManager wm;
  wm.setConnectTimeout(20);                  // tempo para tentar a rede salva
  wm.setConfigPortalTimeout(portalTimeoutSec); // depois disso o portal fecha e autoConnect retorna false
  wm.setAPCallback([](WiFiManager*) {
    Serial.println("Sem rede WiFi valida. Portal de configuracao aberto.");
    Serial.println("Conecte no AP do ESP e acesse http://192.168.4.1");
  });

  // Bloqueia ate conectar (rede salva ou configurada pelo portal) ou estourar o timeout.
  bool ok = wm.autoConnect(apName, apPassword);

  if (ok) {
    Serial.print("WiFi conectado: ");
    Serial.print(WiFi.SSID());
    Serial.print("  IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("WiFi nao configurado (timeout do portal).");
  }
  return ok;
}

void WiFiDriver::resetCredentials() {
  WiFiManager wm;
  wm.resetSettings();
}

bool WiFiDriver::connected() {
  return WiFi.status() == WL_CONNECTED;
}
