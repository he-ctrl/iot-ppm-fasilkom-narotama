import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const KEY = "ppm:history";
const MAX_HISTORY = 1000;

type Reading = { ppm: number; suhu: number; ec: number; t: number };

function redisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return { url: url.replace(/\/$/, ""), token };
}

function notConfigured() {
  return NextResponse.json(
    { ok: false, error: "storage-not-configured", data: [] },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

async function redisPipeline(commands: (string | number)[][]) {
  const cfg = redisConfig();
  if (!cfg) return null;

  const response = await fetch(`${cfg.url}/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(commands),
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`Redis REST request failed (${response.status})`);
  }

  const payload = (await response.json()) as Array<{
    result?: unknown;
    error?: string;
  }>;
  const failed = payload.find((item) => item.error);
  if (failed?.error) throw new Error(failed.error);
  return payload;
}

function validReading(value: unknown): Reading | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  const ppm = Number(input.ppm);
  const suhu = Number(input.suhu);
  const ec = Number(input.ec);
  const t = Number(input.t ?? Date.now());

  if (![ppm, suhu, ec, t].every(Number.isFinite)) return null;
  if (ppm < 0 || ppm > 100000 || suhu < -50 || suhu > 150 || ec < 0 || ec > 200000) {
    return null;
  }
  return { ppm, suhu, ec, t: Math.round(t) };
}

export async function GET() {
  if (!redisConfig()) return notConfigured();

  try {
    const payload = await redisPipeline([["LRANGE", KEY, 0, MAX_HISTORY - 1]]);
    const rows = payload?.[0]?.result;
    const data: Reading[] = [];

    if (Array.isArray(rows)) {
      // Redis stores newest first; the chart consumes oldest -> newest.
      for (const row of [...rows].reverse()) {
        try {
          const parsed = typeof row === "string" ? JSON.parse(row) : row;
          const reading = validReading(parsed);
          if (reading) data.push(reading);
        } catch {
          // Ignore malformed historical entries rather than breaking the dashboard.
        }
      }
    }

    return NextResponse.json(
      { ok: true, data },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "storage-unavailable", data: [] },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(request: Request) {
  if (!redisConfig()) return notConfigured();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid-json" }, { status: 400 });
  }

  const reading = validReading(body);
  if (!reading) {
    return NextResponse.json({ ok: false, error: "invalid-reading" }, { status: 400 });
  }

  try {
    // LPUSH makes the newest reading first; LTRIM keeps exactly the latest 1000,
    // automatically evicting the oldest entries as new data arrives.
    await redisPipeline([
      ["LPUSH", KEY, JSON.stringify(reading)],
      ["LTRIM", KEY, 0, MAX_HISTORY - 1],
    ]);
    return NextResponse.json(
      { ok: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "storage-unavailable" },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function DELETE() {
  if (!redisConfig()) return notConfigured();

  try {
    await redisPipeline([["DEL", KEY]]);
    return NextResponse.json(
      { ok: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "storage-unavailable" },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
