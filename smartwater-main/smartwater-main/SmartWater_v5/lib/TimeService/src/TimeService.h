#ifndef TIME_SERVICE_H
#define TIME_SERVICE_H

#include <Arduino.h>

class TimeService {
public:
    void begin();
    String getDateTime();
};

#endif