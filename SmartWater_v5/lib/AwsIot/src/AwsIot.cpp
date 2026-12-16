#include <cmath>
#include <cstring>
#include "AwsIot.h"

AwsIot::AwsIot(
    const char* endpoint,
    const char* clientId,
    const char* topic,
    int port
)
    : endpoint(endpoint),
      clientId(clientId),
      topic(topic),
      port(port),
      client(secureClient)
{
}

void AwsIot::setCertificates(
    const char* rootCA,
    const char* deviceCert,
    const char* privateKey
) {
    // AWS IoT Core authenticates devices via mutual TLS (X.509),
    // not username/password like Ubidots did.
    secureClient.setCACert(rootCA);
    secureClient.setCertificate(deviceCert);
    secureClient.setPrivateKey(privateKey);
}

bool AwsIot::begin() {

    if (WiFi.status() != WL_CONNECTED) {
        Serial.println("AWS: WiFi desconectado, abortando begin()");
        return false;
    }

    client.setServer(endpoint, port);
    client.setBufferSize(768); // Telemetry and configuration reports, including the topic.

    // No username/token here: identity comes entirely from the
    // certificate presented during the TLS handshake above.
    if (!client.connect(clientId)) {
        Serial.print("AWS IoT connection failed, rc=");
        Serial.println(client.state());
        return false;
    }

    Serial.println("AWS IoT Core connected");
    subscribeLed();
    return true;
}

void AwsIot::reconnect() {
    // Sem WiFi nao adianta tentar MQTT (e client.connect() ficaria travado).
    // O proprio WiFi do ESP32 tenta reconectar na rede salva em segundo plano.
    if (WiFi.status() != WL_CONNECTED) return;

    // Uma tentativa a cada 5 s, sem travar o loop (o SD continua gravando offline).
    static unsigned long lastAttempt = 0;
    if (millis() - lastAttempt < 5000) return;
    lastAttempt = millis();

    Serial.println("Attempting AWS IoT reconnection...");

    if (client.connect(clientId)) {
        Serial.println("AWS IoT reconnected");
        subscribeLed();
    } else {
        Serial.print("failed, rc=");
        Serial.println(client.state());
    }
}

bool AwsIot::connected() {
    return client.connected();
}

void AwsIot::loop() {
    client.loop();
    if (!client.connected()) return;
    const unsigned long now = millis();
    if (ledStateTopic && (ledReportPending || now - ledReportedAt >= 20000)) {
        char state[64];
        snprintf(state, sizeof(state), "{\"id\":\"%s\",\"on\":%s}",
                 lastLedCommand, digitalRead(ledPin) == HIGH ? "true" : "false");
        ledReportPending = !client.publish(ledStateTopic, state, false);
        ledReportedAt = now;
    }
    if (!measurementConfig) return;
    if ((configReportPending && now - configReportedAt >= 1000) || now - configReportedAt >= 60000) {
        char report[400];
        const int size = measurementReport(report, sizeof(report), measurementConfig->values());
        configReportPending = size <= 0 || size >= static_cast<int>(sizeof(report))
            || !client.publish(configStateTopic, report, false);
        configReportedAt = now;
    }
    if ((configRequestPending && now - configRequestedAt >= 1000) || now - configRequestedAt >= 60000) {
        char request[48];
        snprintf(request, sizeof(request), "{\"version\":%lu}",
                 static_cast<unsigned long>(measurementConfig->values().version));
        configRequestPending = !client.publish(configRequestTopic, request, false);
        configRequestedAt = now;
    }
}

void AwsIot::configureLed(int pin, const char* commandTopic, const char* stateTopic) {
    ledPin = pin;
    ledCommandTopic = commandTopic;
    ledStateTopic = stateTopic;
    configureCallback();
}

void AwsIot::configureMeasurements(MeasurementConfig& config, const char* commandTopic,
    const char* requestTopic, const char* stateTopic) {
    measurementConfig = &config;
    configCommandTopic = commandTopic;
    configRequestTopic = requestTopic;
    configStateTopic = stateTopic;
    configureCallback();
}

void AwsIot::configureCallback() {
    client.setCallback([this](char* incomingTopic, uint8_t* payload, unsigned int size) {
        if (ledCommandTopic) receiveLed(incomingTopic, payload, size);
        if (measurementConfig && strcmp(incomingTopic, configCommandTopic) == 0
            && measurementConfig->accept(payload, size)) {
            configReportPending = true;
            Serial.printf("Configuracao aplicada: versao %lu, intervalo %lu ms\n",
                static_cast<unsigned long>(measurementConfig->values().version),
                static_cast<unsigned long>(measurementConfig->values().publish_interval_ms));
        }
    });
}

void AwsIot::subscribeLed() {
    if (ledCommandTopic) {
        client.subscribe(ledCommandTopic, 0);
        ledReportPending = true;
    }
    if (configCommandTopic) {
        client.subscribe(configCommandTopic, 1);
        configReportPending = true;
        configRequestPending = true;
    }
}

void AwsIot::receiveLed(const char* incomingTopic, const uint8_t* payload, unsigned int size) {
    if (strcmp(incomingTopic, ledCommandTopic) != 0 || size != 34 ||
        payload[32] != ':' || (payload[33] != '0' && payload[33] != '1')) return;
    for (unsigned int i = 0; i < 32; ++i) {
        const uint8_t c = payload[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return;
    }
    memcpy(lastLedCommand, payload, 32);
    lastLedCommand[32] = '\0';
    digitalWrite(ledPin, payload[33] == '1' ? HIGH : LOW);
    ledReportPending = true;
}

// Acrescenta  "chave":valor  ao JSON. Se o valor for NAN/infinito (sensor
// desconectado ou leitura invalida), grava null: "nan" NAO e JSON valido e
// faria a AWS IoT Rule falhar ao interpretar a mensagem inteira.
static bool appendJsonField(char* buf, size_t size, size_t& len,
                            const char* key, float value, bool last = false) {
    int n;
    if (std::isfinite(value)) {
        n = snprintf(buf + len, size - len, "\"%s\":%.2f%s", key, value, last ? "" : ",");
    } else {
        n = snprintf(buf + len, size - len, "\"%s\":null%s", key, last ? "" : ",");
    }
    if (n < 0 || (size_t)n >= size - len) return false;   // estouro do buffer
    len += n;
    return true;
}

bool AwsIot::sendValues(
    float airTemp,
    float humidity,
    float waterTemp,
    float turbidity,
    float tds,
    float flow,
    float ph,
    float dissolvedOxygen
) {
    char json[400];
    size_t len = 0;

    json[len++] = '{';
    json[len] = '\0';

    // Single publish with every reading. An AWS IoT Rule on this
    // topic can route the whole message straight into DynamoDB,
    // so there is no need for the 3 separate publishes Ubidots used.
    bool ok =
        appendJsonField(json, sizeof(json), len, "air_temp",         airTemp) &&
        appendJsonField(json, sizeof(json), len, "humidity",         humidity) &&
        appendJsonField(json, sizeof(json), len, "water_temp",       waterTemp) &&
        appendJsonField(json, sizeof(json), len, "turbidity",        turbidity) &&
        appendJsonField(json, sizeof(json), len, "tds",              tds) &&
        appendJsonField(json, sizeof(json), len, "flow",             flow) &&
        appendJsonField(json, sizeof(json), len, "ph",               ph) &&
        appendJsonField(json, sizeof(json), len, "dissolved_oxygen", dissolvedOxygen, true);

    if (!ok || len + 2 > sizeof(json)) {
        Serial.println("AWS: payload grande demais para o buffer, nada foi enviado");
        return false;
    }
    json[len++] = '}';
    json[len] = '\0';

    // Mostra exatamente o que sera publicado, para comparar com o MQTT test client da AWS.
    Serial.print("AWS payload: ");
    Serial.println(json);

    if (!client.connected()) {
        Serial.print("AWS: sem conexao MQTT, state=");
        Serial.println(client.state());
        return false;
    }

    bool published = client.publish(topic, json);
    if (!published) {
        Serial.print("AWS: publish falhou, state=");
        Serial.println(client.state());
    }
    return published;
}
