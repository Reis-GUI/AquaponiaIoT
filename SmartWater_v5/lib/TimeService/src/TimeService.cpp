#include "TimeService.h"
#include <time.h>

const char* ntpServer = "a.ntp.br";
const long gmtOffset_sec = -3 * 3600;

void TimeService::begin() {
    configTime(gmtOffset_sec, 0, ntpServer);
}

String TimeService::getDateTime() {
  struct tm timeinfo;

  if(!getLocalTime(&timeinfo)) return "N/A";

  char buffer[30];
  strftime(buffer, sizeof(buffer), "%d/%m/%Y %H:%M:%S", &timeinfo);

  return String(buffer);
}