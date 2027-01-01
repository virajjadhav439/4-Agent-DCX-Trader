import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { io } from "socket.io-client";
import "./styles.css";

const socket = io();

function App() {
  const [st, setSt] = useState(null);
  const [logs, setLogs] = useState([]);

  useEffect(() => {
    fetch("/api/state").then((r) => r.json()).then((d) => {
      setSt(d);
      setLogs(d.recentLogs?.items || []);
    });
    socket.on("state", (d) => setSt(d));
    socket.on("log", (entry) => setLogs((prev) => [entry, ...prev].slice(0, 40)));
    return () => { socket.off("state"); socket.off("log"); };
  }, []);

  if (!st) return <div className="shell mono">Loading Ai Bot by Ritish Labs...</div>;

  const active = st.view === "sim" ? st.sim : st.real;
  const brief = active.brief;
  const post = (url, body = {}) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const stages = [
    { key: "news", n: "01", title: "News analyst", sub: "FF · FRED · HEADLINES" },
    { key: "technical", n: "02", title: "Technical analyst", sub: "XAUUSD · M15 + D1" },
    { key: "risk", n: "03", title: "Risk manager", sub: "5% RISK · R:R >= 1.5" },
    { key: "execution", n: "04", title: "CoinDCX execution", sub: "B-XAU_USDT · 70/30" }
  ];

  return (
    <div className="shell">
      <div className="topbar">
        <div>
          <div className="eyebrow">— Ritish Labs · AI Trading Workspace</div>
          <h1>Ai Bot</h1>
          <div className="sub">XAUUSD Only · CoinDCX Futures (B-XAU_USDT · INR-M) · Port 4200</div>
        </div>
        <div className="pill mono">
          <span className="dot" />
          {st.killSwitch ? "KILL SWITCH" : st.schedulerRunning ? "BOT ACTIVE" : `${st.mode.toUpperCase()} READY`}
        </div>
      </div>

      <div className="controls">
        <button className={`btn ${st.view === "real" ? "primary" : ""}`} onClick={() => post("/api/control/view", { view: "real" })}>Real</button>
        <button className={`btn ${st.view === "sim" ? "primary" : ""}`} onClick={() => post("/api/control/view", { view: "sim" })}>Sim</button>
        {st.view === "sim" ? (
          <button className="btn primary" onClick={() => post("/api/sim/run")}>Run simulation</button>
        ) : (
          <>
            <button className="btn primary" onClick={() => post("/api/control/scheduler", { action: st.schedulerRunning ? "pause" : "start" })}>
              {st.schedulerRunning ? "Pause scheduler" : "Start scheduler"}
            </button>
            <button className="btn" onClick={() => post("/api/control/scan")}>Run scan</button>
            <button className="btn" onClick={() => post("/api/control/close", { mode: "50" })}>Close 50%</button>
            <button className="btn danger" onClick={() => post("/api/control/close", { mode: "full" })}>Close Full</button>
            <button className="btn danger" onClick={() => post("/api/control/kill-switch", { enabled: !st.killSwitch })}>
              {st.killSwitch ? "Disengage Kill Switch" : "Kill Switch"}
            </button>
          </>
        )}
      </div>

      <div className="cards">
        <div className="card active">
          <div className="label">Account Balance</div>
          <div className="metric mono">₹{active.balance.toFixed(2)}</div>
          <div className="sub">Equity ₹{active.equity.toFixed(2)}</div>
        </div>
        <div className="card">
          <div className="label">Floating P&amp;L · {active.positions.length} open</div>
          <div className="metric mono">{active.floatingPnl >= 0 ? "+" : ""}₹{active.floatingPnl.toFixed(2)}</div>
          <div className="sub">Unrealized across active trades</div>
        </div>
        <div className="card">
          <div className="label">Realized P&amp;L · Today</div>
          <div className="metric mono">₹{active.realizedPnlToday.toFixed(2)}</div>
          <div className="sub">{st.view.toUpperCase()} view · {st.mode} mode</div>
        </div>
        <div className="card">
          <div className="label">Decisions This Session</div>
          <div className="metric white mono">{String(st.decisionsThisSession).padStart(3, "0")}</div>
          <div className="sub">Interval {st.intervalMinutes}m · Risk {st.riskPerTradePct}%</div>
        </div>
      </div>

      <div className="card">
        <div className="label">Workflow · Agent Pipeline</div>
        <div className="pipeline">
          {stages.map((s) => (
            <div key={s.key} className={`stage ${st.activeStage === s.key ? "on" : ""}`}>
              <div className="mono sub">{s.n}</div>
              <div style={{ fontWeight: 700, margin: "8px 0 4px" }}>{s.title}</div>
              <div className="mono sub">{s.sub}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="grid2">
        <div className="card">
          <div className="label" style={{ marginBottom: 12 }}>Watchlist (1 Instrument · XAUUSD Only)</div>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }} className="mono">
            <thead>
              <tr style={{ color: "var(--muted)", textAlign: "left" }}>
                <th>Instrument</th><th>Bid</th><th>News</th><th>Setup</th><th>Decision</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>XAUUSD<div className="sub">B-XAU_USDT</div></td>
                <td>{brief ? brief.bid : "—"}</td>
                <td><span className="badge">{brief?.newsBias || "—"}</span></td>
                <td><span className="badge lime">{brief?.setup || "WAIT"}</span></td>
                <td>{brief?.decision || "—"}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="card">
          <div className="label" style={{ marginBottom: 8 }}>Trade Brief · XAUUSD</div>
          {brief ? (
            <div className="mono" style={{ fontSize: 13, lineHeight: 1.7 }}>
              <div>Setup: <strong style={{ color: "var(--lime)" }}>{brief.setup}</strong> @ {brief.entry} | SL: {brief.sl ?? "—"} | TP: {brief.tp ?? "—"}</div>
              <div>RSI14: {brief.rsi14 ?? "—"} | EMA20: {brief.ema20 ?? "—"} | EMA50: {brief.ema50 ?? "—"}</div>
              <div>Confidence: {brief.confidence ?? "—"}% ({brief.confidenceLabel})</div>
              <div className="sub">News: {brief.newsReason}</div>
              <div className="sub">Outcome: {brief.outcome}</div>
            </div>
          ) : <div className="sub">No brief yet. Click Run simulation or Run scan.</div>}
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="label" style={{ marginBottom: 10 }}>Activity &amp; Audit Log (Bounded)</div>
        <div className="logbox mono">
          {logs.map((l) => (
            <div key={l.id}>
              <span className="sub">{l.ts.slice(11, 19)}</span>{" "}
              <span style={{ color: l.level === "error" ? "var(--red)" : l.level === "warn" ? "#f5c451" : "var(--lime)" }}>
                [{l.level}]
              </span>{" "}
              {l.message}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
