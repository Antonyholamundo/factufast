import { useState, useCallback } from "react";
import {
  Beer, Database, AlertTriangle, Receipt, CheckCircle2,
  ShoppingBag, Package, History, DollarSign
} from "lucide-react";
import "./App.css";
import { isTauri } from "./mock";
import type { LogEntry } from "./types";
import POSPage from "./pages/POSPage";
import ProductosPage from "./pages/ProductosPage";
import HistorialPage from "./pages/HistorialPage";
import CajaPage from "./pages/CajaPage";
import SriConfigPage from "./pages/SriConfigPage";

type Tab = "pos" | "productos" | "historial" | "caja" | "sri";

const TAB_CONFIG: { id: Tab; label: string; icon: React.ElementType }[] = [
  { id: "pos", label: "POS", icon: ShoppingBag },
  { id: "productos", label: "Productos", icon: Package },
  { id: "historial", label: "Historial", icon: History },
  { id: "caja", label: "Caja", icon: DollarSign },
  { id: "sri", label: "SRI Settings", icon: Receipt },
];

function App() {
  const [activeTab, setActiveTab] = useState<Tab>("pos");
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const addLog = useCallback(
    (entry: LogEntry) => {
      setLogs((prev) => [entry, ...prev].slice(0, 200));
    },
    []
  );

  return (
    <div className="app-container">
      {/* Header */}
      <header className="app-header">
        <div className="logo-section">
          <Beer className="header-icon text-indigo" />
          <div>
            <h1>Factufast POS</h1>
            <p className="subtitle">Gestor de Inventario y Caja Transaccional</p>
          </div>
        </div>
        <div className="header-actions">
          <div className="db-badge">
            <Database className="icon" />
            <span>SQLite Local</span>
          </div>
        </div>
      </header>

      {/* Browser Warning */}
      {!isTauri && (
        <div className="browser-warning-banner">
          <AlertTriangle className="icon-warning" />
          <span>
            <strong>Modo Simulación Navegador:</strong> La base de datos SQLite local está desactivada. 
            Ejecuta <code>npm run tauri dev</code> para abrir la ventana nativa.
          </span>
        </div>
      )}

      {/* Navigation Tabs */}
      <nav className="nav-tabs" role="tablist">
        {TAB_CONFIG.map((tab) => (
          <button
            key={tab.id}
            className={`nav-tab ${activeTab === tab.id ? "active" : ""}`}
            onClick={() => setActiveTab(tab.id)}
            role="tab"
            aria-selected={activeTab === tab.id}
            aria-label={tab.label}
          >
            <tab.icon className="nav-icon" />
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>

      {/* Page Content */}
      <div className="page-content">
        {activeTab === "pos" && <POSPage onLog={addLog} logs={logs} />}
        {activeTab === "productos" && <ProductosPage onLog={addLog} />}
        {activeTab === "historial" && <HistorialPage onLog={addLog} />}
        {activeTab === "caja" && <CajaPage onLog={addLog} />}
        {activeTab === "sri" && <SriConfigPage onLog={addLog} />}
      </div>

      {/* Log Panel Footer */}
      <footer className="logs-panel">
        <div className="logs-header">
          <div className="title">
            <Receipt className="icon-grey" />
            <h3>Terminal de Transacciones (Logs)</h3>
          </div>
          <span className="log-count">{logs.length} eventos</span>
        </div>
        <div className="logs-feed">
          {logs.length === 0 ? (
            <div className="log-empty"><p>Esperando interacciones...</p></div>
          ) : (
            logs.map((log) => (
              <div key={log.id} className={`log-entry ${log.tipo}`}>
                <span className="log-time">[{log.timestamp}]</span>
                <div className="log-content">
                  <div className="log-msg">
                    {log.tipo === "success" ? (
                      <CheckCircle2 className="log-icon text-emerald" />
                    ) : (
                      <AlertTriangle className="log-icon text-red" />
                    )}
                    <span>{log.mensaje}</span>
                  </div>
                  {log.venta_id && (
                    <div className="log-metadata">
                      <span className="meta-badge">ID: <code>{log.venta_id.slice(0, 12)}</code></span>
                      <span className="meta-badge">Total: <code>${((log.total || 0) / 100).toFixed(2)}</code></span>
                      {log.isTransaction && <span className="meta-badge status">Transacción: Atómica</span>}
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </footer>
    </div>
  );
}

export default App;
