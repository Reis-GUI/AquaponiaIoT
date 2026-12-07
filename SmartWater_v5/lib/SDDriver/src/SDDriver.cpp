#include <SPI.h>
#include "SDDriver.h"

#define SD_CS 5
SPIClass spiSD(VSPI);

void SDDriver::begin() {
  spiSD.begin(18, 21, 19, SD_CS);

  if (!SD.begin(SD_CS, spiSD)) {
    Serial.println("Falha SD!");
    while (true);
  }
}

void SDDriver::writeFile(const char *path, const char *message) {
  File file = SD.open(path, FILE_WRITE);
  if (!file) return;
  file.print(message);
  file.close();
}

void SDDriver::appendFile(const char *path, const char *message) {
  File file = SD.open(path, FILE_APPEND);
  if (!file) return;
  file.println(message);
  file.close();
}