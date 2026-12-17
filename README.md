# Dashboard Monitoring PPM Air — Fasilkom Narotama

Project tugas Mata Kuliah Internet of Things (IoT), Fakultas Ilmu Komputer Universitas Narotama.

Tim Penyusun:
- Muhammad Ilham Jawahir
- Kevin Snikov Rezus Sidupa

Dashboard realtime kadar TDS/PPM dan suhu air dari ESP32 WROOM (sensor TDS + DS18B20 waterproof)
via MQTT HiveMQ Cloud, topic `iot/air/data`, payload JSON `{"ppm":245.0,"suhu":28.4,"ec":490}`.

## Environment variables (Vercel)
- `NEXT_PUBLIC_MQTT_HOST`
- `NEXT_PUBLIC_MQTT_USERNAME`
- `NEXT_PUBLIC_MQTT_PASSWORD`
- `NEXT_PUBLIC_MQTT_TOPIC` (default `iot/air/data`)

Browser terhubung ke HiveMQ lewat MQTT over secure WebSocket `wss://<host>:8884/mqtt`.
Ada tombol **Mode Demo** (atau `?demo=1`) untuk data simulasi tanpa alat fisik.
