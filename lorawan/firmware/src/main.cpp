#include <Arduino.h>
#include <TheThingsNetwork.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include "secrets.h"            // appEui + appKey (ikke i Git)

#define loraSerial Serial1
#define debugSerial Serial
TheThingsNetwork ttn(loraSerial, debugSerial, TTN_FP_EU868);

OneWire oneWire(2);             // DS1820 data på D2 + 4,7k pull-up til 5V
DallasTemperature sensors(&oneWire);
unsigned long interval = 60000; // 60 s i undervisningen

void onDownlink(const uint8_t *data, size_t size, port_t port);

void setup() {
  loraSerial.begin(57600);
  debugSerial.begin(9600);
  while (!debugSerial && millis() < 10000);
  //delay(10000);
  debugSerial.println("TheThingsUno loader...");
  pinMode(LED_BUILTIN, OUTPUT);
  sensors.begin();
  ttn.onMessage(onDownlink);
  ttn.showStatus();             // udskriver bl.a. DevEUI (hweui)
  ttn.join(appEui, appKey);
}

void loop() {
  sensors.requestTemperatures();
  float c = sensors.getTempCByIndex(0);
  if (c == DEVICE_DISCONNECTED_C) {     // -127: sensor ikke fundet (fx sat i efter opstart)
    sensors.begin();                    // søg efter sensoren igen
    sensors.requestTemperatures();
    c = sensors.getTempCByIndex(0);
  }
  debugSerial.print("Temperatur: ");
  debugSerial.println(c);
  int16_t t = round(c * 100);   // 23.50 °C -> 2350
  byte payload[2] = { highByte(t), lowByte(t) };
  ttn.sendBytes(payload, sizeof(payload), 1);
  delay(interval);
}

void onDownlink(const uint8_t *data, size_t size, port_t port) {
  // Kaldes når noden modtager en downlink (lige efter en uplink).
  // data = de modtagne bytes, size = antal bytes, port = FPort
  //
  // TODO (trin 5): Port 1 med 1 byte: 0x01 = tænd alarm-LED (LED_BUILTIN), 0x00 = sluk
  // TODO (ekstra): Port 2 med 2 bytes [hi, lo] = nyt måleinterval i sekunder
}
