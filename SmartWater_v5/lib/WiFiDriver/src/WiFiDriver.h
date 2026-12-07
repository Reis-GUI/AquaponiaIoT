#ifndef WIFI_DRIVER_H
#define WIFI_DRIVER_H

#include <Arduino.h>
#include <WiFi.h>

class WiFiDriver {
public:
    // Tenta conectar na rede salva na memoria (NVS). Se nao houver rede salva
    // ou a conexao falhar, abre um Access Point com portal de configuracao
    // (http://192.168.4.1) onde o usuario escolhe a rede e digita a senha.
    // Retorna true se terminou conectado.
    bool begin(const char* apName,
               const char* apPassword = nullptr,
               uint16_t portalTimeoutSec = 180);

    // Apaga a rede salva. No proximo boot o portal abre de novo.
    void resetCredentials();

    bool connected();
};

#endif
