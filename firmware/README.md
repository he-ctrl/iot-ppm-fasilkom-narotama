# Firmware ESP32 — Monitoring PPM Air

Firmware untuk ESP32 WROOM yang membaca sensor TDS (analog) dan sensor suhu
air DS18B20 waterproof, lalu mengirim data PPM, suhu, dan EC ke HiveMQ Cloud
lewat MQTT. Data tersebut ditampilkan oleh dashboard di repo ini
(https://iot-ppm-fasilkom-narotama.vercel.app).

Project tugas Mata Kuliah Internet of Things (IoT), Fakultas Ilmu Komputer
Universitas Narotama. Tim penyusun: Muhammad Ilham Jawahir dan
Kevin Snikov Rezus Sidupa.

## Wiring

| Sensor | Pin sensor | Pin ESP32 |
|---|---|---|
| TDS analog (modul TDS Meter V1.0) | AO | GPIO34 (ADC1) |
| TDS analog | VCC | 3V3 |
| TDS analog | GND | GND |
| DS18B20 waterproof | DATA (kabel kuning) | GPIO4 (1-Wire) |
| DS18B20 waterproof | VCC (kabel merah) | 3V3 |
| DS18B20 waterproof | GND (kabel hitam) | GND |

- Pasang resistor **pull-up 4,7 kΩ** antara DATA DS18B20 (GPIO4) dan 3V3.
  Tanpa resistor ini, bacaan suhu tidak akan terbaca.
- Kedua sensor diberi daya **3,3 V** dari pin 3V3 ESP32.

## Isi kredensial

Buka `src/main.cpp`, lalu ganti placeholder di bagian
"GANTI DENGAN DATA KAMU" dengan data kamu sendiri:

```cpp
const char* WIFI_SSID     = "ISI_SSID_WIFI";
const char* WIFI_PASSWORD = "ISI_PASSWORD_WIFI";

const char* MQTT_HOST     = "ISI_HOST_HIVEMQ";  // host HiveMQ Cloud kamu
const int   MQTT_PORT     = 8883;               // MQTT over TLS
const char* MQTT_USER     = "ISI_USERNAME_HIVEMQ";
const char* MQTT_PASSWORD = "ISI_PASSWORD_HIVEMQ";
const char* MQTT_TOPIC    = "iot/air/data";
```

> **Peringatan:** jangan pernah commit kredensial asli (password WiFi,
> password HiveMQ) ke GitHub. File di repo ini hanya berisi placeholder.
> Isi kredensial hanya di salinan lokal kamu sebelum upload ke ESP32.

## Build dan upload (PlatformIO)

Dari folder `firmware/`:

```bash
pio run                 # compile saja
pio run -t upload       # compile + upload ke ESP32
pio device monitor      # lihat Serial Monitor (115200 baud)
```

Library yang dibutuhkan (OneWire, DallasTemperature, PubSubClient) sudah
terdaftar di `platformio.ini` dan akan diunduh otomatis oleh PlatformIO.

## Cara kerja perhitungan

Sensor TDS sebenarnya mengukur konduktivitas listrik (EC) air. EC naik
sekitar 2% per °C, jadi tanpa kompensasi nilai PPM berubah hanya karena
suhu air berubah, padahal kadar zat terlarutnya sama. Karena itu suhu air
dari DS18B20 (dalam °C) dipakai untuk mengompensasi EC ke suhu acuan 25 °C:

```
EC25 = EC_T / (1 + 0,02 × (T − 25))
PPM  = EC25 × 0,5
```

- `EC_T` adalah EC (µS/cm) dari kurva tegangan sensor TDS pada suhu air
  saat pengukuran.
- Faktor 0,5 adalah faktor konversi EC → PPM untuk NaCl (air alami
  biasanya 0,64–0,7). Faktor ini hanya diterapkan satu kali, saat
  konversi EC25 ke PPM.
- Data dikirim tiap 5 detik sebagai JSON ke topic `iot/air/data`:
  `{"ppm":245.0,"suhu":28.4,"ec":490}` — nilai EC yang dikirim adalah
  EC25 (sudah terkompensasi suhu).

## Kalibrasi

Kurva tegangan → EC dan faktor PPM di kode adalah nilai awal dari contoh
modul TDS analog umum. Untuk hasil yang akurat, kalibrasi dengan larutan
standar TDS (misalnya 342 ppm atau 1000 ppm), lalu sesuaikan `FAKTOR_PPM`
dan/atau kurva EC di `src/main.cpp` sampai bacaan cocok dengan nilai
larutan standar.
