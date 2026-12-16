#ifndef AWS_IOT_H
#define AWS_IOT_H

#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include "MeasurementConfig.h"

class AwsIot {
private:
    const char* endpoint;   // AWS IoT Core endpoint, e.g. xxxxxxxxxxxxx-ats.iot.us-east-1.amazonaws.com
    const char* clientId;   // must match the "Thing name" / policy resource
    const char* topic;      // e.g. "smartwater/telemetry"
    int port;

    WiFiClientSecure secureClient;
    PubSubClient client;
    const char* ledCommandTopic = nullptr;
    const char* ledStateTopic = nullptr;
    int ledPin = -1;
    char lastLedCommand[33] = {};
    unsigned long ledReportedAt = 0;
    bool ledReportPending = false;
    MeasurementConfig* measurementConfig = nullptr;
    const char* configCommandTopic = nullptr;
    const char* configRequestTopic = nullptr;
    const char* configStateTopic = nullptr;
    unsigned long configReportedAt = 0;
    unsigned long configRequestedAt = 0;
    bool configReportPending = false;
    bool configRequestPending = false;
    void configureCallback();
    void subscribeLed();
    void receiveLed(const char* incomingTopic, const uint8_t* payload, unsigned int size);

public:
    AwsIot(
        const char* endpoint,
        const char* clientId,
        const char* topic,
        int port = 8883
    );

    // Loads the AmazonRootCA1, device certificate and private key
    // (defined in AwsCerts.h) into the TLS client. Must be called
    // once before begin().
    void setCertificates(
        const char* rootCA,
        const char* deviceCert,
        const char* privateKey
    );

    // Requer WiFi ja conectado (feito pelo WiFiDriver antes).
    bool begin();
    void reconnect();
    bool connected();
    void loop();
    void configureLed(int pin, const char* commandTopic, const char* stateTopic);
    void configureMeasurements(MeasurementConfig& config, const char* commandTopic,
        const char* requestTopic, const char* stateTopic);

    bool sendValues(
        float airTemp,
        float humidity,
        float waterTemp,
        float turbidity,
        float tds,
        float flow,
        float ph,
        float dissolvedOxygen
    );
};

#endif
