/*
  ============================================================
  IoT Dashboard Monitoring PPM Air — ESP32 WROOM
  Sensor TDS (analog) + DS18B20 Waterproof -> MQTT HiveMQ Cloud
  ============================================================

  WIRING:
    Modul Sensor TDS (TDS Meter V1.0)
      VCC -> 3V3 ESP32
      GND -> GND ESP32
      AO  -> GPIO34 (ADC1, khusus input)

    DS18B20 Waterproof (probe stainless)
      VCC (merah)  -> 3V3 ESP32
      GND (hitam)  -> GND ESP32
      DATA (kuning)-> GPIO4
      *** WAJIB: resistor pull-up 4,7 kOhm antara DATA (GPIO4) dan 3V3 ***

    Kedua probe dicelupkan ke air pada titik yang sama.
    Modul sensor dan ESP32 tetap kering (di luar wadah air).

  LIBRARY YANG PERLU DIINSTAL (Arduino IDE > Library Manager):
    1. OneWire           (oleh Paul Stoffregen)
    2. DallasTemperature (oleh Miles Burton)
    3. PubSubClient      (oleh Nick O'Leary)
    Board: "ESP32 Dev Module" (paket board esp32 by Espressif)

  KENAPA ADA SENSOR SUHU AIR?
    Sensor TDS sebenarnya mengukur konduktivitas listrik (EC) air.
    Konduktivitas naik sekitar 2% per kenaikan 1 °C, jadi tanpa
    kompensasi, nilai PPM akan berubah hanya karena suhu air berubah,
    padahal kadar zat terlarutnya sama. DS18B20 mengukur suhu air,
    lalu EC dikompensasi ke suhu acuan 25 °C:
        EC25 = EC_T / (1 + 0,02 x (T - 25))
    Setelah itu PPM = EC25 x faktor konversi (0,5 untuk NaCl).

  CATATAN KALIBRASI:
    Faktor konversi dan kurva tegangan->EC di bawah adalah nilai awal
    (contoh modul TDS analog umum). Untuk hasil akurat, kalibrasi
    dengan larutan standar TDS (mis. 342 ppm atau 1000 ppm) dan
    sesuaikan nilai FAKTOR_PPM / kurva EC sampai bacaan cocok.
*/

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <OneWire.h>
#include <DallasTemperature.h>

// Prototipe fungsi (diperlukan di file .cpp; di .ino dibuat otomatis oleh Arduino)
float bacaTeganganTDS();
float teganganKeEC(float tegangan);
void hubungkanWiFi();
void hubungkanMQTT();


// ================== GANTI DENGAN DATA KAMU ==================
const char* WIFI_SSID     = "ISI_SSID_WIFI";
const char* WIFI_PASSWORD = "ISI_PASSWORD_WIFI";

const char* MQTT_HOST     = "ISI_HOST_HIVEMQ"; // host HiveMQ Cloud kamu
const int   MQTT_PORT     = 8883;                              // MQTT over TLS
const char* MQTT_USER     = "ISI_USERNAME_HIVEMQ";
const char* MQTT_PASSWORD = "ISI_PASSWORD_HIVEMQ";
const char* MQTT_TOPIC    = "iot/air/data";
// ============================================================

// ---------------- Pin & konstanta ----------------
const int PIN_TDS  = 34;   // AO sensor TDS -> GPIO34 (ADC1)
const int PIN_SUHU = 4;    // DATA DS18B20  -> GPIO4 (1-Wire)

const float VREF          = 3.3;    // tegangan referensi ADC ESP32
const int   ADC_RESOLUSI  = 4095;   // ADC 12-bit: 0..4095
const float KOEF_SUHU     = 0.02;   // koefisien suhu konduktivitas (~2%/°C)
const float FAKTOR_PPM    = 0.5;    // faktor EC -> PPM (0,5 NaCl; 0,64-0,7 air alami) — sesuaikan hasil kalibrasi
const unsigned long INTERVAL_KIRIM = 5000;  // kirim tiap 5 detik

OneWire oneWire(PIN_SUHU);
DallasTemperature sensorSuhu(&oneWire);

WiFiClientSecure wifiClient;
PubSubClient mqtt(wifiClient);

unsigned long terakhirKirim = 0;

// Baca tegangan sensor TDS: rata-rata banyak sampel ADC agar stabil
float bacaTeganganTDS() {
  const int JUMLAH_SAMPEL = 30;
  long total = 0;
  for (int i = 0; i < JUMLAH_SAMPEL; i++) {
    total += analogRead(PIN_TDS);
    delay(10);
  }
  float rataRataADC = (float)total / JUMLAH_SAMPEL;
  return rataRataADC * VREF / ADC_RESOLUSI;
}

// Konversi tegangan -> EC (µS/cm), kurva contoh modul TDS analog umum.
// WAJIB dikalibrasi ulang dengan larutan standar untuk alatmu.
float teganganKeEC(float tegangan) {
  float ec = (133.42 * tegangan * tegangan * tegangan
            - 255.86 * tegangan * tegangan
            + 857.39 * tegangan);
  if (ec < 0) ec = 0;
  return ec;
}

void hubungkanWiFi() {
  Serial.print("Menghubungkan WiFi");
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  Serial.println();
  Serial.print("WiFi terhubung, IP: ");
  Serial.println(WiFi.localIP());
}

void hubungkanMQTT() {
  while (!mqtt.connected()) {
    Serial.print("Menghubungkan MQTT HiveMQ...");
    String clientId = "esp32-ppm-air-" + String((uint32_t)ESP.getEfuseMac(), HEX);
    if (mqtt.connect(clientId.c_str(), MQTT_USER, MQTT_PASSWORD)) {
      Serial.println(" terhubung!");
    } else {
      Serial.print(" gagal, kode=");
      Serial.print(mqtt.state());
      Serial.println(" — coba lagi 3 detik");
      delay(3000);
    }
  }
}

void setup() {
  Serial.begin(115200);
  analogReadResolution(12);          // ADC 12-bit
  sensorSuhu.begin();                // mulai DS18B20 (1-Wire)

  hubungkanWiFi();

  // TLS ke HiveMQ Cloud.
  // Catatan: setInsecure() melewati verifikasi sertifikat (praktis untuk
  // prototype). Untuk produksi, gunakan sertifikat CA HiveMQ/Let's Encrypt
  // dengan wifiClient.setCACert(...).
  wifiClient.setInsecure();
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) hubungkanWiFi();
  if (!mqtt.connected()) hubungkanMQTT();
  mqtt.loop();

  if (millis() - terakhirKirim >= INTERVAL_KIRIM) {
    terakhirKirim = millis();

    // 1) Baca suhu air dari DS18B20
    sensorSuhu.requestTemperatures();
    float suhu = sensorSuhu.getTempCByIndex(0);
    if (suhu == DEVICE_DISCONNECTED_C) {
      Serial.println("DS18B20 tidak terbaca! Cek wiring & resistor pull-up 4,7 kOhm.");
      suhu = 25.0;  // fallback: anggap 25 °C agar kompensasi netral
    }

    // 2) Baca sensor TDS (analog) -> tegangan -> EC pada suhu air saat ini
    float tegangan = bacaTeganganTDS();
    float ecSuhuAktual = teganganKeEC(tegangan);

    // 3) Kompensasi suhu ke acuan 25 °C
    float ec25 = ecSuhuAktual / (1.0 + KOEF_SUHU * (suhu - 25.0));

    // 4) Konversi EC -> PPM
    float ppm = ec25 * FAKTOR_PPM;

    // 5) Susun payload JSON dan publish ke HiveMQ
    char payload[128];
    snprintf(payload, sizeof(payload),
             "{\"ppm\":%.1f,\"suhu\":%.1f,\"ec\":%.0f}",
             ppm, suhu, ec25);

    bool terkirim = mqtt.publish(MQTT_TOPIC, payload);
    Serial.printf("Tegangan=%.3f V | Suhu=%.1f C | EC25=%.0f uS/cm | PPM=%.1f | Publish %s: %s\n",
                  tegangan, suhu, ec25, ppm,
                  terkirim ? "OK" : "GAGAL", payload);
  }
}
