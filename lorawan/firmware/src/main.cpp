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
unsigned long interval = 10000; // 10 s: egen ChirpStack, ingen fair use. 46 ms airtime = 0,5 % (loven: 1 %)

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
  if (port == 1 && size == 1) {         // alarm: 0x01 = tænd LED, 0x00 = sluk
    if (data[0] == 0x01) {
      digitalWrite(LED_BUILTIN, HIGH);
      debugSerial.println("Alarm-LED: TAENDT");
    } else if (data[0] == 0x00) {
      digitalWrite(LED_BUILTIN, LOW);
      debugSerial.println("Alarm-LED: SLUKKET");
    }
  } else if (port == 2 && size == 2) {  // nyt interval i sekunder [hi, lo]
    uint16_t s = (data[0] << 8) | data[1];
    if (s >= 10) {                      // under 10 s ignoreres (beskytter mod for tæt sending)
      interval = s * 1000UL;
      debugSerial.print("Nyt interval: ");
      debugSerial.print(s);
      debugSerial.println(" s");
    }
  }
}
