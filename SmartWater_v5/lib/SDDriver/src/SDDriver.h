#ifndef SD_DRIVER_H
#define SD_DRIVER_H

#include <FS.h>
#include <SD.h>
#include <SPI.h>

class SDDriver {
public:
    void begin();
    void writeFile(const char *path, const char *message);
    void appendFile(const char *path, const char *message);
};

#endif