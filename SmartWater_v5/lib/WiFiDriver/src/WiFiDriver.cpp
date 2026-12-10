#include "WiFiDriver.h"

#include <DNSServer.h>
#include <Preferences.h>
#include <WebServer.h>
#include <esp_wifi.h>
#include <esp_wpa2.h>

namespace {
constexpr char NVS_NAMESPACE[] = "sw-wifi";
constexpr char NVS_KEY[] = "network-v1";
constexpr unsigned long CONNECT_TIMEOUT_MS = 20000UL;

struct Network {
  char ssid[33];
  char user[65];
  char password[65];
};

bool waitForConnection() {
  const unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < CONNECT_TIMEOUT_MS) {
    delay(100);
  }
  if (WiFi.status() != WL_CONNECTED) return false;

  Serial.print("Wi-Fi conectado: ");
  Serial.print(WiFi.SSID());
  Serial.print(" | IP: ");
  Serial.println(WiFi.localIP());
  return true;
}

void clearEnterprise() {
  esp_wifi_sta_wpa2_ent_disable();
  esp_wifi_sta_wpa2_ent_clear_password();
  esp_wifi_sta_wpa2_ent_clear_username();
  esp_wifi_sta_wpa2_ent_clear_identity();
  esp_wifi_sta_wpa2_ent_clear_ca_cert();
}

bool connectNetwork(const Network& network) {
  WiFi.disconnect();
  clearEnterprise();
  if (network.user[0] != '\0') {
    // PEAP com as credenciais do portal e sem validação do servidor por CA.
    const auto* user = reinterpret_cast<const unsigned char*>(network.user);
    const auto* password = reinterpret_cast<const unsigned char*>(network.password);
    if (esp_wifi_sta_wpa2_ent_set_identity(user, strlen(network.user)) != ESP_OK ||
        esp_wifi_sta_wpa2_ent_set_username(user, strlen(network.user)) != ESP_OK ||
        esp_wifi_sta_wpa2_ent_set_password(password, strlen(network.password)) != ESP_OK ||
        esp_wifi_sta_wpa2_ent_enable() != ESP_OK) {
      clearEnterprise();
      return false;
    }
  }

  WiFi.begin(network.ssid, network.password[0] && !network.user[0] ? network.password : nullptr);
  if (waitForConnection()) return true;

  WiFi.disconnect();
  clearEnterprise();
  return false;
}

String escapeHtml(const String& value) {
  String escaped = value;
  escaped.replace("&", "&amp;");
  escaped.replace("<", "&lt;");
  escaped.replace(">", "&gt;");
  escaped.replace("\"", "&quot;");
  escaped.replace("'", "&#39;");
  return escaped;
}

String institutionalUser(const String& ssid, String user) {
  user.trim();
  if (ssid == "eduroam" || ssid == "UTFPR-ALUNO") {
    bool digitsOnly = user.length() > 0;
    for (unsigned int i = 0; i < user.length(); ++i) {
      if (user[i] < '0' || user[i] > '9') digitsOnly = false;
    }
    if (digitsOnly) user = "a" + user;
    if (ssid == "eduroam" && user.length() && user.indexOf('@') == -1) user += "@utfpr.edu.br";
  }
  return user;
}

bool runPortal(const char* apName, const char* apPassword, uint16_t timeoutSec) {
  if (!WiFi.mode(WIFI_AP_STA) || !WiFi.softAP(apName, apPassword)) return false;

  Serial.print("Portal Wi-Fi: http://");
  Serial.println(WiFi.softAPIP());
  DNSServer dns;
  dns.start(53, "*", WiFi.softAPIP());

  WebServer server(80);
  String options;
  // O navegador envia o indice. O ESP usa o resultado do scan para decidir a autenticacao.
  auto scan = [&]() {
    WiFi.scanDelete();
    const int count = WiFi.scanNetworks();
    options = "";
    for (int i = 0; i < count; ++i) {
      const String ssid = WiFi.SSID(i);
      if (ssid.isEmpty()) continue;
      const auto auth = WiFi.encryptionType(i);
      const char* type = auth == WIFI_AUTH_WPA2_ENTERPRISE ? "enterprise" :
                         auth == WIFI_AUTH_OPEN ? "open" : "personal";
      options += "<label class='network'><input type='radio' name='network' required value='" +
                 String(i) + "' data-type='" + type + "'> " +
                 escapeHtml(ssid) + (auth == WIFI_AUTH_WPA2_ENTERPRISE ? " (institucional)" : "") +
                 "</label>";
    }
  };
  scan();

  String message;
  Network pending{};
  bool submitted = false;
  auto pageHeader = [&]() -> String {
    String html = F(R"HTML(<!doctype html><html lang="pt-BR"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Wi-Fi SmartWater</title><style>
body{font-family:Verdana,sans-serif;text-align:center}
main{display:inline-block;text-align:left;width:min(100%,500px)}
h1{text-align:center;overflow-wrap:anywhere}
label{display:block;margin:.65rem 0}label[hidden]{display:none}
input,button{box-sizing:border-box;font:inherit;border-radius:.3rem}
input:not([type=radio]){padding:5px;margin:5px 0;width:100%}
button{width:100%;border:0;background:#1fa3ec;color:#fff;cursor:pointer;line-height:2.4rem;font-size:1.2rem}
.network{cursor:pointer;font-weight:bold;padding:5px;overflow-wrap:anywhere}
.network:hover,a:hover{color:#1fa3ec}
.status{padding:12px;border:1px solid #eee;border-left:5px solid #dc3630}
a{color:#000;font-weight:bold}
</style><main><h1>)HTML");
    html += escapeHtml(String(apName));
    html += F("</h1>");
    return html;
  };
  auto showForm = [&]() {
    String html = pageHeader();
    if (message.length()) html += "<p class='status' role='status'>" + escapeHtml(message) + "</p>";
    html += F("<form id='wifi-form' method='post' action='/connect'><fieldset><legend>Redes Wi-Fi</legend>");
    if (options.isEmpty()) html += F("<p>Nenhuma rede encontrada.</p>");
    else html += options;
    html += F(R"HTML(</fieldset><hr>
<label id="user-label" hidden>RA ou usuário institucional<br><input name="user" maxlength="64" autocomplete="username"><br>
<small>O ESP32 não valida o certificado do servidor desta rede.</small></label>
<label id="password-label" hidden>Senha<br><input name="password" type="password" maxlength="64" autocomplete="current-password"></label>
<button id="save" disabled>Salvar</button></form><p><a href="/scan">Atualizar</a> · <a href="/">Voltar</a></p>
<script>
const form = document.querySelector('#wifi-form');
function update() {
  const network = form.querySelector('input[name=network]:checked');
  const type = network?.dataset.type;
  document.querySelector('#save').disabled = !network;
  for (const [id, show] of [['user-label', type === 'enterprise'],
                            ['password-label', type && type !== 'open']]) {
    const label = document.getElementById(id);
    const input = label.querySelector('input');
    label.hidden = !show;
    input.disabled = !show;
    input.required = !!show;
  }
}
form.addEventListener('change', update);
update();
</script></main></html>)HTML");
    server.sendHeader("Cache-Control", "no-store");
    server.send(200, "text/html; charset=utf-8", html);
  };

  server.on("/", HTTP_GET, [&]() {
    String html = pageHeader();
    html += F("<form action='/wifi'><button>Configurar Wi-Fi</button></form></main></html>");
    server.sendHeader("Cache-Control", "no-store");
    server.send(200, "text/html; charset=utf-8", html);
  });
  server.on("/wifi", HTTP_GET, showForm);
  server.on("/scan", HTTP_GET, [&]() {
    scan();
    showForm();
  });
  server.onNotFound([&]() {
    server.sendHeader("Location", "http://" + WiFi.softAPIP().toString() + "/");
    server.send(302);
  });
  server.on("/connect", HTTP_POST, [&]() {
    const String selected = server.arg("network");
    const int index = selected.toInt();
    if (selected != String(index) || index < 0 || index >= WiFi.scanComplete()) {
      message = "Selecione uma rede da lista.";
      showForm();
      return;
    }

    const String ssid = WiFi.SSID(index);
    const auto auth = WiFi.encryptionType(index);
    const bool enterprise = auth == WIFI_AUTH_WPA2_ENTERPRISE;
    const String user = enterprise ? institutionalUser(ssid, server.arg("user")) : String();
    const String password = auth == WIFI_AUTH_OPEN ? String() : server.arg("password");

    if (ssid.isEmpty() || ssid.length() > 32 || user.length() > 64 ||
        password.length() > 64 || (enterprise && user.isEmpty()) ||
        (auth != WIFI_AUTH_OPEN && password.isEmpty())) {
      message = "Confira os dados da rede e tente novamente.";
      showForm();
      return;
    }

    ssid.toCharArray(pending.ssid, sizeof(pending.ssid));
    user.toCharArray(pending.user, sizeof(pending.user));
    password.toCharArray(pending.password, sizeof(pending.password));
    submitted = true;
    server.sendHeader("Cache-Control", "no-store");
    server.send(200, "text/html; charset=utf-8",
                "<meta charset='utf-8'><meta http-equiv='refresh' content='25;url=/wifi'>"
                "<p>Conectando. Se a conexão funcionar, este portal será fechado. "
                "Se continuar conectado ao SmartWater-Config, volte para tentar novamente.</p>");
  });
  server.begin();

  bool connected = false;
  unsigned long lastAttempt = millis();
  while (!timeoutSec || millis() - lastAttempt < timeoutSec * 1000UL) {
    dns.processNextRequest();
    server.handleClient();
    if (submitted) {
      submitted = false;
      if (connectNetwork(pending)) {
        Preferences prefs;
        if (prefs.begin(NVS_NAMESPACE, false)) {
          connected = prefs.putBytes(NVS_KEY, &pending, sizeof(pending)) == sizeof(pending);
        }
        if (connected) break;
        WiFi.disconnect();
        clearEnterprise();
        message = "Conectou, mas não foi possível salvar a rede.";
      } else {
        message = "Falha na conexão. Confira o login, a senha e o alcance da rede.";
      }
      pending = {};
      lastAttempt = millis();
    }
    delay(5);
  }

  server.stop();
  dns.stop();
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);
  return connected;
}
}

bool WiFiDriver::begin(const char* apName, const char* apPassword, uint16_t portalTimeoutSec) {
  if (!WiFi.mode(WIFI_STA)) return false;

  Network network{};
  bool hasSavedNetwork = false;
  {
    Preferences prefs;
    if (prefs.begin(NVS_NAMESPACE, true)) {
      hasSavedNetwork = prefs.getBytesLength(NVS_KEY) == sizeof(network) &&
                        prefs.getBytes(NVS_KEY, &network, sizeof(network)) == sizeof(network);
    }
  }

  if (!hasSavedNetwork) {
    wifi_config_t legacy{};
    if (esp_wifi_get_config(WIFI_IF_STA, &legacy) == ESP_OK && legacy.sta.ssid[0]) {
      WiFi.begin();
      if (waitForConnection()) return true;
      WiFi.disconnect();
    }
  }
  // Só persiste uma nova rede no NVS depois de verificar a conexão.
  if (esp_wifi_set_storage(WIFI_STORAGE_RAM) != ESP_OK) return false;
  if (hasSavedNetwork && connectNetwork(network)) return true;
  return runPortal(apName, apPassword, portalTimeoutSec);
}

void WiFiDriver::resetCredentials() {
  Preferences prefs;
  if (prefs.begin(NVS_NAMESPACE, false)) prefs.clear();
  if (esp_wifi_set_storage(WIFI_STORAGE_FLASH) == ESP_OK) WiFi.disconnect(false, true);
  clearEnterprise();
}

bool WiFiDriver::connected() {
  return WiFi.status() == WL_CONNECTED;
}
