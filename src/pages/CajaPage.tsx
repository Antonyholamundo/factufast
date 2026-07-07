import { useState, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  DollarSign, Play, Square, RefreshCw, History
} from "lucide-react";
import { formatMoney } from "../format";
import { isTauri, mockId } from "../mock";
import type { TurnoCaja, LogEntry } from "../types";

interface CajaPageProps {
  onLog: (entry: LogEntry) => void;
}

export default function CajaPage({ onLog }: CajaPageProps) {
  const [turnoActivo, setTurnoActivo] = useState<TurnoCaja | null>(null);
  const [historial, setHistorial] = useState<TurnoCaja[]>([]);
  const [loading, setLoading] = useState(true);
  const [montoInicial, setMontoInicial] = useState("");
  const [montoFinal, setMontoFinal] = useState("");
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState("");

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      if (isTauri) {
        const [activo, hist] = await Promise.all([
          invoke<TurnoCaja | null>("get_turno_activo"),
          invoke<TurnoCaja[]>("get_historial_turnos"),
        ]);
        setTurnoActivo(activo);
        setHistorial(hist);
      } else {
        setTurnoActivo(null);
        setHistorial([]);
      }
    } catch (err: any) {
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "error", mensaje: `Error al cargar datos de caja: ${err}` });
    } finally { setLoading(false); }
  }, [onLog]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const handleAbrirTurno = async () => {
    setError("");
    const monto = parseInt(montoInicial, 10);
    if (isNaN(monto) || monto < 0) { setError("El monto inicial debe ser un número válido >= 0 (centavos)."); return; }
    setProcessing(true);
    try {
      if (isTauri) {
        const turno = await invoke<TurnoCaja>("abrir_turno", { montoInicial: monto });
        setTurnoActivo(turno);
      } else {
        const mockTurno: TurnoCaja = { id: mockId("turno"), fecha_apertura: new Date().toISOString(), fecha_cierre: null, monto_inicial: monto, monto_final_declarado: null, total_ventas_sistema: null, diferencia: null, activo: true };
        setTurnoActivo(mockTurno);
      }
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "success", mensaje: `Turno abierto con $${(monto / 100).toFixed(2)} inicial.` });
      setMontoInicial("");
    } catch (err: any) {
      setError(typeof err === "string" ? err : "Error al abrir turno.");
    } finally { setProcessing(false); }
  };

  const handleCerrarTurno = async () => {
    setError("");
    const monto = parseInt(montoFinal, 10);
    if (isNaN(monto) || monto < 0) { setError("El monto final declarado debe ser un número válido >= 0 (centavos)."); return; }
    setProcessing(true);
    try {
      if (isTauri) {
        const turno = await invoke<TurnoCaja>("cerrar_turno", { montoFinalDeclarado: monto });
        setTurnoActivo(null);
        setHistorial(prev => [turno, ...prev]);
      } else {
        const mockTurno: TurnoCaja = { id: turnoActivo?.id || mockId("turno"), fecha_apertura: turnoActivo?.fecha_apertura || "", fecha_cierre: new Date().toISOString(), monto_inicial: turnoActivo?.monto_inicial || 0, monto_final_declarado: monto, total_ventas_sistema: 0, diferencia: monto - (turnoActivo?.monto_inicial || 0), activo: false };
        setTurnoActivo(null);
        setHistorial(prev => [mockTurno, ...prev]);
      }
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "success", mensaje: "Turno cerrado exitosamente." });
      setMontoFinal("");
    } catch (err: any) {
      setError(typeof err === "string" ? err : "Error al cerrar turno.");
    } finally { setProcessing(false); }
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div className="page-title"><DollarSign className="page-icon" /><h2>Caja / Turnos</h2></div>
        <button onClick={fetchData} className="btn-refresh" disabled={loading} aria-label="Refrescar"><RefreshCw className={`icon ${loading ? "spinning" : ""}`} /></button>
      </div>

      {loading ? (
        <div className="loading-state"><RefreshCw className="spinning-large text-indigo" /><p>Cargando...</p></div>
      ) : (
        <div className="caja-layout">
          {/* Turno Activo Section */}
          <div className="caja-card">
            <h3><Play className="icon-small text-emerald" /> Turno Actual</h3>
            {turnoActivo ? (
              <div className="turno-info">
                <div className="turno-detail-row">
                  <span>Apertura:</span>
                  <span>{new Date(turnoActivo.fecha_apertura).toLocaleString()}</span>
                </div>
                <div className="turno-detail-row">
                  <span>Monto Inicial:</span>
                  <span>{formatMoney(turnoActivo.monto_inicial)}</span>
                </div>
                <div className="turno-detail-row">
                  <span>Ventas del turno (sistema):</span>
                  <span className="text-emerald">{turnoActivo.total_ventas_sistema != null ? formatMoney(turnoActivo.total_ventas_sistema) : "—"}</span>
                </div>
                <div className="turno-detail-row">
                  <span>Esperado (inicial + ventas):</span>
                  <span>{turnoActivo.total_ventas_sistema != null ? formatMoney(turnoActivo.monto_inicial + turnoActivo.total_ventas_sistema) : "—"}</span>
                </div>

                <hr />
                {error && <div className="form-error">{error}</div>}
                <label>Monto Final Declarado (centavos)</label>
                <input type="number" value={montoFinal} onChange={e => setMontoFinal(e.target.value)} placeholder="Ej: 50000 = $500.00" aria-label="Monto final declarado en centavos" />
                <span className="form-hint">Ingresa en centavos: 50000 = $500.00</span>
                <button onClick={handleCerrarTurno} disabled={processing} className="btn-danger" style={{ marginTop: "1rem", width: "100%" }} aria-label="Cerrar turno">
                  <Square className="icon-btn" /> {processing ? "Cerrando..." : "Cerrar Turno"}
                </button>
              </div>
            ) : (
              <div className="turno-empty">
                <p>No hay un turno abierto. Abre uno para comenzar a operar.</p>
                {error && <div className="form-error">{error}</div>}
                <label>Monto Inicial (centavos)</label>
                <input type="number" value={montoInicial} onChange={e => setMontoInicial(e.target.value)} placeholder="Ej: 50000 = $500.00" aria-label="Monto inicial en centavos" />
                <span className="form-hint">Ingresa en centavos: 50000 = $500.00</span>
                <button onClick={handleAbrirTurno} disabled={processing} className="btn-primary" style={{ marginTop: "1rem", width: "100%" }} aria-label="Abrir turno">
                  <Play className="icon-btn" /> {processing ? "Abriendo..." : "Abrir Turno"}
                </button>
              </div>
            )}
          </div>

          {/* Historial Section */}
          <div className="caja-card">
            <h3><History className="icon-small" /> Historial de Turnos</h3>
            <div className="data-table-wrapper">
              <table className="data-table">
                <thead>
                  <tr><th>Apertura</th><th>Cierre</th><th>Inicial</th><th>Ventas</th><th>Declarado</th><th>Dif.</th></tr>
                </thead>
                <tbody>
                  {historial.map(t => (
                    <tr key={t.id}>
                      <td>{new Date(t.fecha_apertura).toLocaleDateString()}</td>
                      <td>{t.fecha_cierre ? new Date(t.fecha_cierre).toLocaleDateString() : "—"}</td>
                      <td>{formatMoney(t.monto_inicial)}</td>
                      <td>{t.total_ventas_sistema != null ? formatMoney(t.total_ventas_sistema) : "—"}</td>
                      <td>{t.monto_final_declarado != null ? formatMoney(t.monto_final_declarado) : "—"}</td>
                      <td className={t.diferencia != null ? (t.diferencia !== 0 ? "text-red" : "text-emerald") : ""}>
                        {t.diferencia != null ? formatMoney(t.diferencia) : "—"}
                      </td>
                    </tr>
                  ))}
                  {historial.length === 0 && <tr><td colSpan={6} className="empty-cell">Sin turnos registrados.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
