"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import mqtt, { type MqttClient } from "mqtt";

type Reading = { ppm: number; suhu: number; ec: number; t: number };
type Conn = "wait" | "ok" | "off";
type Threshold = { id: string; label: string; maxPpm: number | null; color: string };

const TOPIC = process.env.NEXT_PUBLIC_MQTT_TOPIC || "iot/air/data";
const HOST = process.env.NEXT_PUBLIC_MQTT_HOST || "";
const USERNAME = process.env.NEXT_PUBLIC_MQTT_USERNAME || "";
const PASSWORD = process.env.NEXT_PUBLIC_MQTT_PASSWORD || "";
const MAX_POINTS = 1000;
const MAX_CHART_POINTS = 240;
const LS_KEY = "ppm-thresholds-v1";

const DEFAULT_THRESHOLDS: Threshold[] = [
  { id: "baik", label: "Baik", maxPpm: 300, color: "#1faa59" },
  { id: "cukup", label: "Cukup", maxPpm: 600, color: "#f5a623" },
  { id: "perhatian", label: "Perlu Perhatian", maxPpm: null, color: "#d92d20" },
];

const PALETTE = ["#1faa59", "#f5a623", "#d92d20", "#29b6f6", "#ab47bc", "#26a69a", "#ef6c00", "#5c6bc0"];

function sortThresholds(list: Threshold[]): Threshold[] {
  const finite = list.filter((t) => t.maxPpm !== null).sort((a, b) => (a.maxPpm ?? 0) - (b.maxPpm ?? 0));
  const unbounded = list.filter((t) => t.maxPpm === null);
  return [...finite, ...unbounded];
}

function normalize(list: Threshold[]): Threshold[] {
  let out = sortThresholds(list.filter((t) => t && typeof t.label === "string" && t.color));
  if (out.length === 0) out = [...DEFAULT_THRESHOLDS];
  // exactly one unbounded threshold, always last
  out = out.map((t, i) => (i === out.length - 1 ? { ...t, maxPpm: null } : { ...t, maxPpm: t.maxPpm ?? 100 }));
  // fix invalid / duplicate / non-increasing bounds
  let prev = 0;
  out = out.map((t) => {
    if (t.maxPpm === null) return t;
    let v = Math.round(t.maxPpm);
    if (!isFinite(v) || v <= prev) v = prev + 50;
    prev = v;
    return { ...t, maxPpm: v };
  });
  return out;
}

function statusOf(ppm: number | null, thresholds: Threshold[]) {
  if (ppm === null) return null;
  for (const t of thresholds) {
    if (t.maxPpm === null || ppm <= t.maxPpm) return t;
  }
  return thresholds[thresholds.length - 1];
}

function rangeText(list: Threshold[], i: number) {
  const t = list[i];
  const prev = i > 0 ? list[i - 1].maxPpm : null;
  if (t.maxPpm === null) return prev !== null ? `> ${prev} ppm` : "semua nilai";
  if (prev === null) return `≤ ${t.maxPpm} ppm`;
  return `${prev}–${t.maxPpm} ppm`;
}

function fmt(n: number | null, digits = 0) {
  if (n === null || !isFinite(n)) return "—";
  return n.toLocaleString("id-ID", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function Gauge({ ppm, thresholds }: { ppm: number | null; thresholds: Threshold[] }) {
  const finite = thresholds.map((t) => t.maxPpm).filter((v): v is number => v !== null);
  const max = Math.max(1000, ...finite.map((v) => v * 1.4));
  const frac = ppm === null ? 0 : Math.min(Math.max(ppm / max, 0), 1);
  const angle = Math.PI * (1 - frac);
  const cx = 130, cy = 118, r = 96;
  const nx = cx + (r - 18) * Math.cos(angle);
  const ny = cy - (r - 18) * Math.sin(angle);
  const arc = (from: number, to: number, color: string, key: string) => {
    const a1 = Math.PI * (1 - from), a2 = Math.PI * (1 - to);
    const x1 = cx + r * Math.cos(a1), y1 = cy - r * Math.sin(a1);
    const x2 = cx + r * Math.cos(a2), y2 = cy - r * Math.sin(a2);
    const large = to - from > 0.5 ? 1 : 0;
    return (
      <path key={key} d={`M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}`}
        fill="none" stroke={color} strokeWidth="26" strokeLinecap="butt" />
    );
  };
  let start = 0;
  const zones = thresholds.map((t) => {
    const end = t.maxPpm === null ? 1 : Math.min(t.maxPpm / max, 1);
    const z = arc(start, Math.max(end, start + 0.004), t.color, t.id);
    start = end;
    return z;
  });
  return (
    <svg viewBox="0 0 260 140" style={{ width: "100%", maxWidth: 300, marginTop: 8 }} role="img" aria-label="Gauge PPM">
      {zones}
      <line x1={cx} y1={cy} x2={nx} y2={ny} stroke="#fff" strokeWidth="5" strokeLinecap="round" />
      <circle cx={cx} cy={cy} r="11" fill="#fff" />
      <text x="14" y="138" fill="#a8d4ee" fontSize="14">0</text>
      <text x="196" y="138" fill="#a8d4ee" fontSize="14">{Math.round(max)}+</text>
    </svg>
  );
}

function Chart({ data: allData, thresholds }: { data: Reading[]; thresholds: Threshold[] }) {
  // Tooltip: index (into the sampled `data`) of the point being inspected,
  // via hover (desktop) or tap/click (phone). Tapping the same point again
  // or moving the mouse away dismisses it.
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const W = 720, H = 240, padL = 44, padR = 14, padT = 16, padB = 26;
  const iw = W - padL - padR, ih = H - padT - padB;
  // Render at most 240 evenly sampled points so a full 1000-entry history stays smooth.
  const data =
    allData.length <= MAX_CHART_POINTS
      ? allData
      : Array.from({ length: MAX_CHART_POINTS }, (_, i) =>
          allData[Math.round((i * (allData.length - 1)) / (MAX_CHART_POINTS - 1))],
        );
  const finite = thresholds.map((t) => t.maxPpm).filter((v): v is number => v !== null);
  const ppmMax = Math.max(400, ...allData.map((d) => d.ppm), ...finite.map((v) => v * 1.08)) * 1.12;
  const x = (i: number) => padL + (data.length <= 1 ? iw / 2 : (i / (data.length - 1)) * iw);
  // Clamp every plotted point to the plot area so a line can never render
  // below the 0 line or above the top of the chart.
  const clampY = (y: number) => Math.min(padT + ih, Math.max(padT, y));
  const yPpm = (v: number) => clampY(padT + ih - (v / ppmMax) * ih);
  // Temperature uses a fixed 0–40 °C scale mapped onto the chart height,
  // so cold water (e.g. 16 °C) stays inside the plot instead of dipping
  // below zero like the old 20–40 scale did.
  const ySuhu = (v: number) => clampY(padT + ih - (v / 40) * ih);
  const ppmPts = data.map((d, i) => `${x(i)},${yPpm(d.ppm)}`);
  const suhuPts = data.map((d, i) => `${x(i)},${ySuhu(d.suhu)}`);
  const area =
    data.length > 1
      ? `M ${ppmPts.join(" L ")} L ${x(data.length - 1)},${padT + ih} L ${x(0)},${padT + ih} Z`
      : "";
  const nearestIdx = (clientX: number, target: SVGSVGElement) => {
    if (data.length === 0) return null;
    const rect = target.getBoundingClientRect();
    const vx = ((clientX - rect.left) / rect.width) * W;
    const frac = data.length <= 1 ? 0 : (vx - padL) / iw;
    return Math.min(data.length - 1, Math.max(0, Math.round(frac * (data.length - 1))));
  };
  const active = activeIdx !== null && activeIdx < data.length ? data[activeIdx] : null;
  const activeX = active ? x(activeIdx as number) : 0;
  const tipW = 236, tipH = 92;
  const tipX = Math.min(W - padR - tipW, Math.max(padL, activeX > W / 2 ? activeX - tipW - 14 : activeX + 14));
  const tipY = padT + 4;
  const fmtWaktu = (t: number) =>
    new Date(t).toLocaleString("id-ID", {
      timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    }) + " WIB";
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", touchAction: "pan-y", cursor: "crosshair" }}
      role="img" aria-label="Grafik realtime PPM"
      onMouseMove={(e) => setActiveIdx(nearestIdx(e.clientX, e.currentTarget))}
      onMouseLeave={() => setActiveIdx(null)}
      onClick={(e) => {
        const idx = nearestIdx(e.clientX, e.currentTarget);
        setActiveIdx((prev) => (prev === idx ? null : idx));
      }}
      onTouchStart={(e) => {
        const idx = nearestIdx(e.touches[0].clientX, e.currentTarget);
        setActiveIdx((prev) => (prev === idx ? null : idx));
      }}
      onTouchMove={(e) => setActiveIdx(nearestIdx(e.touches[0].clientX, e.currentTarget))}>
      {[0, 0.25, 0.5, 0.75, 1].map((f) => (
        <g key={f}>
          <line x1={padL} x2={W - padR} y1={padT + ih * f} y2={padT + ih * f} stroke="rgba(127,216,247,0.14)" />
          <text x={padL - 8} y={padT + ih * f + 4} fill="#8fc3e2" fontSize="12" textAnchor="end">
            {Math.round(ppmMax * (1 - f))}
          </text>
        </g>
      ))}
      {thresholds.filter((t) => t.maxPpm !== null).map((t) => (
        <g key={t.id}>
          <line x1={padL} x2={W - padR} y1={yPpm(t.maxPpm as number)} y2={yPpm(t.maxPpm as number)}
            stroke={t.color} strokeWidth="2" strokeDasharray="7 6" opacity="0.95" />
          <text x={W - padR} y={yPpm(t.maxPpm as number) - 6} fill={t.color} fontSize="13" fontWeight="700" textAnchor="end">
            {t.label} {t.maxPpm}
          </text>
        </g>
      ))}
      {area && <path d={area} fill="rgba(41,182,246,0.22)" />}
      {data.length > 1 && (
        <>
          <polyline points={ppmPts.join(" ")} fill="none" stroke="#29b6f6" strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round" />
          <polyline points={suhuPts.join(" ")} fill="none" stroke="#ffb74d" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        </>
      )}
      {data.length > 0 && (
        <circle cx={x(data.length - 1)} cy={yPpm(data[data.length - 1].ppm)} r="5" fill="#29b6f6" stroke="#fff" strokeWidth="2" />
      )}
      {active && (
        <g pointerEvents="none">
          <line x1={activeX} x2={activeX} y1={padT} y2={padT + ih} stroke="rgba(255,255,255,0.55)" strokeWidth="1.5" strokeDasharray="4 4" />
          <circle cx={activeX} cy={yPpm(active.ppm)} r="6" fill="#29b6f6" stroke="#fff" strokeWidth="2.5" />
          <circle cx={activeX} cy={ySuhu(active.suhu)} r="6" fill="#ffb74d" stroke="#fff" strokeWidth="2.5" />
          <rect x={tipX} y={tipY} width={tipW} height={tipH} rx="10"
            fill="rgba(4,32,54,0.94)" stroke="rgba(94,200,240,0.65)" strokeWidth="1.5" />
          <text x={tipX + 12} y={tipY + 22} fill="#cfeeff" fontSize="14.5" fontWeight="700">{fmtWaktu(active.t)}</text>
          <text x={tipX + 12} y={tipY + 44} fill="#29b6f6" fontSize="14.5">PPM: {active.ppm.toFixed(1)}</text>
          <text x={tipX + 12} y={tipY + 64} fill="#ffb74d" fontSize="14.5">Suhu air: {active.suhu.toFixed(1)} °C</text>
          <text x={tipX + 12} y={tipY + 84} fill="#8fc3e2" fontSize="14.5">EC: {Math.round(active.ec)} µS/cm</text>
        </g>
      )}
      {data.length === 0 && (
        <text x={W / 2} y={H / 2} fill="#8fc3e2" fontSize="16" textAnchor="middle">
          Menunggu data dari alat…
        </text>
      )}
      <text x={padL} y={H - 6} fill="#8fc3e2" fontSize="12.5">data terakhir</text>
      <text x={W - padR} y={H - 6} fill="#8fc3e2" fontSize="12.5" textAnchor="end">sekarang</text>
    </svg>
  );
}

export default function Page() {
  const [conn, setConn] = useState<Conn>("wait");
  const [demo, setDemo] = useState(false);
  const [history, setHistory] = useState<Reading[]>([]);
  const [lastAt, setLastAt] = useState<Date | null>(null);
  const [thresholds, setThresholds] = useState<Threshold[]>(DEFAULT_THRESHOLDS);
  const [historyMsg, setHistoryMsg] = useState("");
  const [deletingHistory, setDeletingHistory] = useState(false);
  const demoRef = useRef(false);
  demoRef.current = demo;

  // load saved thresholds
  useEffect(() => {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) setThresholds(normalize(JSON.parse(raw)));
    } catch { /* keep defaults */ }
  }, []);

  const saveThresholds = (list: Threshold[]) => {
    const norm = normalize(list);
    setThresholds(norm);
    try { localStorage.setItem(LS_KEY, JSON.stringify(norm)); } catch { /* ignore */ }
  };

  const updateThreshold = (id: string, patch: Partial<Threshold>) =>
    saveThresholds(thresholds.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  const addThreshold = () => {
    const finite = thresholds.map((t) => t.maxPpm).filter((v): v is number => v !== null);
    const next = (finite.length ? Math.max(...finite) : 0) + 100;
    const color = PALETTE[thresholds.length % PALETTE.length];
    saveThresholds([
      ...thresholds.slice(0, -1),
      { id: `t-${Date.now()}`, label: "Ambang Baru", maxPpm: next, color },
      thresholds[thresholds.length - 1],
    ]);
  };

  const removeThreshold = (id: string) => {
    if (thresholds.length <= 1) return;
    saveThresholds(thresholds.filter((t) => t.id !== id));
  };

  const push = (r: Reading) => {
    setHistory((h) => [...h.slice(-(MAX_POINTS - 1)), r]);
    setLastAt(new Date(r.t));
  };

  const loadHistory = async () => {
    try {
      const response = await fetch("/api/data", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok || !payload?.ok || !Array.isArray(payload.data)) return;
      const rows = payload.data
        .filter(
          (r: Reading) =>
            r && [r.ppm, r.suhu, r.ec, r.t].every((v) => Number.isFinite(Number(v))),
        )
        .slice(-MAX_POINTS);
      if (rows.length > 0 && !demoRef.current) {
        setHistory(rows);
        setLastAt(new Date(rows[rows.length - 1].t));
      }
    } catch {
      // Storage is optional for realtime use; keep the dashboard working without it.
    }
  };

  const deleteHistory = async () => {
    const confirmed = window.confirm(
      "Yakin mau menghapus semua data history? Data yang sudah terhapus tidak bisa dikembalikan.",
    );
    if (!confirmed) return;

    setDeletingHistory(true);
    setHistoryMsg("");
    try {
      const response = await fetch("/api/data", { method: "DELETE" });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) throw new Error("delete failed");
      setHistory([]);
      setLastAt(null);
      setHistoryMsg("Semua history berhasil dihapus.");
    } catch {
      setHistoryMsg("History gagal dihapus. Coba lagi nanti.");
    } finally {
      setDeletingHistory(false);
    }
  };

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("demo") === "1") {
      setDemo(true);
    } else {
      void loadHistory();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!HOST) { setConn("off"); return; }
    const client: MqttClient = mqtt.connect(`wss://${HOST}:8884/mqtt`, {
      username: USERNAME,
      password: PASSWORD,
      clientId: `dashboard-ppm-${Math.random().toString(16).slice(2, 10)}`,
      reconnectPeriod: 4000,
      connectTimeout: 15000,
      clean: true,
    });
    client.on("connect", () => {
      setConn("ok");
      client.subscribe(TOPIC, { qos: 0 });
    });
    client.on("reconnect", () => setConn("wait"));
    client.on("close", () => setConn("off"));
    client.on("offline", () => setConn("off"));
    client.on("error", () => setConn("off"));
    client.on("message", (_topic, payload) => {
      if (demoRef.current) return;
      try {
        const j = JSON.parse(payload.toString());
        const ppm = Number(j.ppm ?? j.tds);
        const suhu = Number(j.suhu ?? j.temperature ?? j.temp);
        let ec = Number(j.ec);
        if (!isFinite(ppm)) return;
        if (!isFinite(ec)) ec = ppm * 2;
        const reading: Reading = {
          ppm,
          suhu: isFinite(suhu) ? suhu : 0,
          ec,
          t: Date.now(),
        };
        push(reading);
        // Fire-and-forget: Redis keeps the newest 1000 readings as a queue.
        void fetch("/api/data", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(reading),
          keepalive: true,
        }).catch(() => {
          // Realtime display should continue even if history storage is unavailable.
        });
      } catch { /* ignore malformed */ }
    });
    return () => { client.end(true); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!demo) return;
    let ppm = 245, suhu = 28.4;
    const seed: Reading[] = [];
    for (let i = 0; i < 40; i++) {
      ppm += (Math.random() - 0.5) * 14 + (250 - ppm) * 0.04;
      ppm = Math.min(285, Math.max(215, ppm));
      suhu += (Math.random() - 0.5) * 0.5 + (28.5 - suhu) * 0.05;
      suhu = Math.min(30, Math.max(27, suhu));
      seed.push({ ppm, suhu, ec: ppm * 2, t: Date.now() - (40 - i) * 5000 });
    }
    setHistory(seed);
    setLastAt(new Date());
    const id = setInterval(() => {
      ppm += (Math.random() - 0.5) * 12 + (250 - ppm) * 0.05;
      ppm = Math.min(285, Math.max(215, ppm));
      suhu += (Math.random() - 0.5) * 0.4 + (28.5 - suhu) * 0.05;
      suhu = Math.min(30, Math.max(27, suhu));
      push({ ppm, suhu, ec: ppm * 2, t: Date.now() });
    }, 3000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo]);

  const last = history.length ? history[history.length - 1] : null;
  const st = statusOf(last ? last.ppm : null, thresholds);
  const stIndex = st ? thresholds.findIndex((t) => t.id === st.id) : -1;
  const stIcon = !st ? "…" : stIndex === 0 ? "✓" : stIndex === thresholds.length - 1 ? "✕" : "!";
  const connText = demo ? "Mode Demo aktif" : conn === "ok" ? "Terhubung MQTT" : conn === "wait" ? "Menghubungkan…" : "Terputus";
  const lastText = lastAt
    ? lastAt.toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour12: false }) + " WIB"
    : "—";

  return (
    <main className="wrap">
      <div className="panel">
        <header>
          <div>
            <h1>Dashboard Monitoring PPM Air</h1>
            <p className="sub" style={{ fontWeight: 700, color: "#7fd8f7" }}>
              Fakultas Ilmu Komputer Universitas Narotama
            </p>
            <p className="sub">Mata Kuliah: Internet of Things (IoT)</p>
            <p className="sub">
              HiveMQ Cloud &nbsp;•&nbsp; topic: <b>{TOPIC}</b> &nbsp;•&nbsp; update tiap 5 detik
            </p>
          </div>
          <div className="head-right">
            <div className={`conn ${demo ? "wait" : conn}`}>
              <span className="dot" /> {connText}
            </div>
            <button
              className={`demo-btn ${demo ? "on" : ""}`}
              onClick={() => {
                const nextDemo = !demo;
                setDemo(nextDemo);
                if (!nextDemo) {
                  setHistory([]);
                  setLastAt(null);
                  window.setTimeout(() => void loadHistory(), 0);
                }
              }}
              aria-pressed={demo}
            >
              {demo ? "Matikan Mode Demo" : "Mode Demo"}
            </button>
          </div>
        </header>

        {demo && (
          <div className="demo-banner">
            Mode Demo aktif — data yang tampil adalah simulasi, bukan dari alat ESP32.
          </div>
        )}

        <section className="grid">
          <div className="card">
            <h2>Kadar TDS / PPM</h2>
            <div className="big">{fmt(last?.ppm ?? null)} <small>ppm</small></div>
            <Gauge ppm={last?.ppm ?? null} thresholds={thresholds} />
          </div>
          <div className="card">
            <h2>Suhu Air</h2>
            <div className="deg">°C</div>
            <div className="big">{fmt(last?.suhu ?? null, 1)} <small>°C</small></div>
            <p className="note">DS18B20 waterproof<br />kompensasi ke 25 °C</p>
          </div>
          <div
            className="card status-card"
            style={st ? { background: `${st.color}33`, borderColor: st.color } : undefined}
          >
            <h2 style={st ? { color: st.color } : undefined}>Status Air</h2>
            <div className="status-icon" style={st ? { color: st.color } : undefined}>{stIcon}</div>
            <div className="big" style={{ fontSize: (st?.label.length ?? 0) > 6 ? 34 : undefined }}>
              {st ? st.label.toUpperCase() : "—"}
            </div>
            <p className="note" style={{ whiteSpace: "pre-line" }}>
              {st ? `${rangeText(thresholds, stIndex)}\n(ambang dapat diedit)` : "menunggu data"}
            </p>
          </div>
          <div className="card">
            <h2>EC (25 °C)</h2>
            <div className="big" style={{ marginTop: 26 }}>{fmt(last?.ec ?? null)}</div>
            <div className="unit">µS/cm</div>
            <p className="note" style={{ marginTop: 30 }}>PPM = EC × 0,5</p>
          </div>
        </section>

        <section className="bottom">
          <div className="card chart-card">
            <h2>Grafik Realtime — PPM &amp; Suhu</h2>
            <div className="legend">
              <span>PPM</span>
              <span className="lg-suhu">Suhu air (°C, skala 0–40)</span>
              {thresholds.filter((t) => t.maxPpm !== null).map((t) => (
                <span key={t.id} className="lg-ambang" style={{ ["--lg" as string]: t.color }}>
                  Ambang {t.label} {t.maxPpm}
                </span>
              ))}
            </div>
            <Chart data={history} thresholds={thresholds} />
            <div className="history-actions">
              <span className="history-count">
                {history.length.toLocaleString("id-ID")} / 1.000 data tersimpan
              </span>
              <button
                className="delete-history-btn"
                onClick={deleteHistory}
                disabled={deletingHistory}
              >
                {deletingHistory ? "Menghapus…" : "Hapus History"}
              </button>
            </div>
            {historyMsg && <p className="history-msg" role="status">{historyMsg}</p>}
          </div>
          <div className="card">
            <h2>Ambang Status</h2>
            <ul className="threshold-list">
              {thresholds.map((t, i) => (
                <li key={t.id}>
                  <span className="tdot" style={{ background: t.color }} />
                  {rangeText(thresholds, i)} — {t.label}
                </li>
              ))}
            </ul>
            <p className="note">Ambang dapat diedit<br />di pengaturan di bawah</p>
          </div>
        </section>

        <section className="card settings-card">
          <h2>Pengaturan Ambang Status</h2>
          <p className="note" style={{ marginTop: 0, marginBottom: 14 }}>
            Edit nama, batas maksimum (ppm), dan warna tiap ambang, atau tambah ambang baru.
            Setiap ambang tampil sebagai garis putus-putus di grafik. Pengaturan tersimpan di browser ini.
          </p>
          <div className="th-rows">
            {thresholds.map((t, i) => (
              <div className="th-row" key={t.id}>
                <input
                  type="color"
                  className="th-color"
                  value={t.color}
                  onChange={(e) => updateThreshold(t.id, { color: e.target.value })}
                  aria-label={`Warna ambang ${t.label}`}
                />
                <input
                  type="text"
                  className="th-label"
                  value={t.label}
                  maxLength={30}
                  onChange={(e) => updateThreshold(t.id, { label: e.target.value })}
                  aria-label="Nama ambang"
                  placeholder="Nama ambang"
                />
                {t.maxPpm === null ? (
                  <span className="th-max th-inf" title="Ambang teratas, tanpa batas maksimum">
                    {i > 0 ? `> ${thresholds[i - 1].maxPpm}` : "∞"} ppm
                  </span>
                ) : (
                  <span className="th-max-wrap">
                    <input
                      type="number"
                      className="th-max"
                      value={t.maxPpm}
                      min={1}
                      step={10}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (isFinite(v) && v > 0) updateThreshold(t.id, { maxPpm: v });
                      }}
                      aria-label={`Batas maksimum ${t.label} (ppm)`}
                    />
                    <span className="th-unit">ppm</span>
                  </span>
                )}
                <button
                  className="th-del"
                  onClick={() => removeThreshold(t.id)}
                  disabled={thresholds.length <= 1}
                  aria-label={`Hapus ambang ${t.label}`}
                  title="Hapus ambang"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
          <div className="th-actions">
            <button className="demo-btn" onClick={addThreshold}>＋ Tambah Ambang</button>
            <button className="demo-btn" onClick={() => saveThresholds(DEFAULT_THRESHOLDS)}>
              Reset ke Default
            </button>
          </div>
        </section>

        <section className="card" style={{ marginTop: 22 }}>
          <h2>Tim Penyusun</h2>
          <p style={{ fontSize: 17, lineHeight: 1.7 }}>
            Muhammad Ilham Jawahir
            <br />
            Kevin Snikov Rezus Sidupa
          </p>
          <p className="note">
            Project tugas Mata Kuliah Internet of Things (IoT) — Fakultas Ilmu
            Komputer Universitas Narotama
          </p>
        </section>

        <footer>
          <span>ESP32 WROOM • Sensor TDS • DS18B20 waterproof • MQTT HiveMQ Cloud</span>
          <span>Update terakhir: <b>{lastText}</b></span>
        </footer>
      </div>
    </main>
  );
}
