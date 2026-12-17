import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Dashboard PPM Air — Fasilkom Narotama",
  description:
    "Monitoring kadar TDS/PPM dan suhu air realtime dari ESP32 via MQTT HiveMQ Cloud.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}
