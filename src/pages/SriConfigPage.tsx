import React, { useState, useEffect } from "react";
import { RefreshCw, Key, ShieldAlert, CheckCircle, Wifi, AlertTriangle } from "lucide-react";
import { SriApi } from "../sriApi";
import type { LogEntry } from "../types";
import { mockId } from "../mock";

interface SriConfigPageProps {
  onLog: (entry: LogEntry) => void;
}

export default function SriConfigPage({ onLog }: SriConfigPageProps) {
  const [apiUrl, setApiUrl] = useState("http://localhost:3000");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [ruc, setRuc] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [savedEmail, setSavedEmail] = useState<string | null>(null);
  const [savedRuc, setSavedRuc] = useState<string | null>(null);

  const [connectionStatus, setConnectionStatus] = useState<"unchecked" | "success" | "error">("unchecked");
  const [connectionMsg, setConnectionMsg] = useState("");
  const [loading, setLoading] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);

  useEffect(() => {
    setApiUrl(localStorage.getItem("SRI_API_URL") || "http://localhost:3000");
    setToken(localStorage.getItem("SRI_TOKEN"));
    setSavedEmail(localStorage.getItem("SRI_EMAIL"));
    setSavedRuc(localStorage.getItem("SRI_EMPRESA_RUC"));
    if (localStorage.getItem("SRI_EMPRESA_RUC")) {
      setRuc(localStorage.getItem("SRI_EMPRESA_RUC") || "");
    }
  }, []);

  const handleTestConnection = async () => {
    setLoading(true);
    setConnectionStatus("unchecked");
    // Save API URL locally first
    localStorage.setItem("SRI_API_URL", apiUrl);
    const result = await SriApi.testConnection();
    setLoading(false);
    if (result.success) {
      setConnectionStatus("success");
      setConnectionMsg(result.message);
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "success", mensaje: `Conexión SRI exitosa a ${apiUrl}` });
    } else {
      setConnectionStatus("error");
      setConnectionMsg(result.message);
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "error", mensaje: `Fallo de conexión SRI: ${result.message}` });
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) return;
    setAuthLoading(true);
    // Save API URL locally first
    localStorage.setItem("SRI_API_URL", apiUrl);
    const result = await SriApi.login(email, password);
    setAuthLoading(false);

    if (result.success) {
      setToken(localStorage.getItem("SRI_TOKEN"));
      setSavedEmail(localStorage.getItem("SRI_EMAIL"));
      setSavedRuc(localStorage.getItem("SRI_EMPRESA_RUC"));
      if (localStorage.getItem("SRI_EMPRESA_RUC")) {
        setRuc(localStorage.getItem("SRI_EMPRESA_RUC") || "");
      }
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "success", mensaje: "Sesión SRI iniciada correctamente." });
    } else {
      alert(result.message);
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "error", mensaje: `Error de login SRI: ${result.message}` });
    }
  };

  const handleLogout = () => {
    localStorage.removeItem("SRI_TOKEN");
    localStorage.removeItem("SRI_EMAIL");
    setToken(null);
    setSavedEmail(null);
    onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "success", mensaje: "Sesión SRI cerrada." });
  };

  const handleSaveRuc = () => {
    if (!ruc.trim()) return;
    localStorage.setItem("SRI_EMPRESA_RUC", ruc.trim());
    setSavedRuc(ruc.trim());
    onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "success", mensaje: `RUC emisor configurado: ${ruc.trim()}` });
    alert("RUC de emisor guardado correctamente.");
  };

  return (
    <div className="page-container" style={{ maxWidth: "800px", margin: "0 auto", padding: "1.5rem" }}>
      <div className="page-header" style={{ marginBottom: "1.5rem" }}>
        <div className="page-title">
          <Wifi className="page-icon" />
          <h2>Configuración de Facturación SRI</h2>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
        {/* ── CONNECTION TEST CARD ── */}
        <section className="caja-card" style={{ padding: "1.5rem", borderRadius: "var(--radius-md)", backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border-color)" }}>
          <h3 style={{ marginBottom: "1rem", color: "var(--text-primary)", display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <Wifi style={{ width: "1.2rem", height: "1.2rem", color: "var(--color-indigo)" }} />
            1. Conexión con el Servidor API
          </h3>
          <p style={{ color: "var(--text-secondary)", fontSize: "0.9rem", marginBottom: "1rem" }}>
            Especifica la URL donde corre tu servicio de facturación <code>f-sri</code> (generalmente en localhost puerto 3000).
          </p>

          <div style={{ display: "flex", gap: "0.75rem", alignItems: "center" }}>
            <input
              type="text"
              value={apiUrl}
              onChange={(e) => setApiUrl(e.target.value)}
              placeholder="http://localhost:3000"
              style={{
                flex: 1,
                padding: "0.6rem 0.8rem",
                borderRadius: "var(--radius-sm)",
                backgroundColor: "var(--bg-primary)",
                border: "1px solid var(--border-color)",
                color: "var(--text-primary)",
                fontFamily: "monospace"
              }}
              aria-label="URL de la API"
            />
            <button
              onClick={handleTestConnection}
              disabled={loading}
              className="btn-primary"
              style={{
                padding: "0.6rem 1.2rem",
                display: "flex",
                alignItems: "center",
                gap: "0.5rem"
              }}
            >
              {loading ? (
                <>
                  <RefreshCw className="spinning" style={{ width: "1rem", height: "1rem" }} />
                  Probando...
                </>
              ) : (
                "Probar Conexión"
              )}
            </button>
          </div>

          {connectionStatus === "success" && (
            <div style={{ marginTop: "1rem", display: "flex", alignItems: "center", gap: "0.5rem", color: "var(--color-emerald)", fontSize: "0.9rem", padding: "0.5rem", borderRadius: "var(--radius-sm)", backgroundColor: "var(--color-emerald-glow)" }}>
              <CheckCircle style={{ width: "1.1rem", height: "1.1rem" }} />
              <span>{connectionMsg}</span>
            </div>
          )}

          {connectionStatus === "error" && (
            <div style={{ marginTop: "1rem", display: "flex", alignItems: "center", gap: "0.5rem", color: "var(--color-red)", fontSize: "0.9rem", padding: "0.5rem", borderRadius: "var(--radius-sm)", backgroundColor: "var(--color-red-glow)" }}>
              <ShieldAlert style={{ width: "1.1rem", height: "1.1rem" }} />
              <span>{connectionMsg}</span>
            </div>
          )}
        </section>

        {/* ── AUTHENTICATION CARD ── */}
        <section className="caja-card" style={{ padding: "1.5rem", borderRadius: "var(--radius-md)", backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border-color)" }}>
          <h3 style={{ marginBottom: "1rem", color: "var(--text-primary)", display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <Key style={{ width: "1.2rem", height: "1.2rem", color: "var(--color-indigo)" }} />
            2. Autenticación de Usuario (f-sri)
          </h3>

          {token ? (
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", color: "var(--color-emerald)", marginBottom: "1rem", fontWeight: 600 }}>
                <CheckCircle style={{ width: "1.2rem", height: "1.2rem" }} />
                <span>Sesión iniciada como: {savedEmail}</span>
              </div>
              <p style={{ color: "var(--text-secondary)", fontSize: "0.85rem", wordBreak: "break-all", fontFamily: "monospace", padding: "0.5rem", backgroundColor: "var(--bg-primary)", borderRadius: "var(--radius-sm)", border: "1px solid var(--border-color)", marginBottom: "1.5rem" }}>
                Token JWT: {token.substring(0, 30)}...
              </p>
              <button onClick={handleLogout} className="btn-secondary" style={{ padding: "0.5rem 1rem" }}>
                Cerrar Sesión SRI
              </button>
            </div>
          ) : (
            <form onSubmit={handleLogin} style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <p style={{ color: "var(--text-secondary)", fontSize: "0.9rem" }}>
                Inicia sesión con las credenciales registradas en tu API <code>f-sri</code> para obtener el token de autorización JWT.
              </p>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
                <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                  Correo electrónico
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@empresa.com"
                    required
                    style={{
                      padding: "0.5rem",
                      borderRadius: "var(--radius-sm)",
                      backgroundColor: "var(--bg-primary)",
                      border: "1px solid var(--border-color)",
                      color: "var(--text-primary)"
                    }}
                  />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                  Contraseña
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    required
                    style={{
                      padding: "0.5rem",
                      borderRadius: "var(--radius-sm)",
                      backgroundColor: "var(--bg-primary)",
                      border: "1px solid var(--border-color)",
                      color: "var(--text-primary)"
                    }}
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={authLoading || !email || !password}
                className="btn-primary"
                style={{ alignSelf: "flex-start", padding: "0.6rem 1.5rem" }}
              >
                {authLoading ? (
                  <>
                    <RefreshCw className="spinning" style={{ width: "1rem", height: "1rem", marginRight: "0.5rem" }} />
                    Iniciando sesión...
                  </>
                ) : (
                  "Iniciar Sesión en SRI"
                )}
              </button>
            </form>
          )}
        </section>

        {/* ── COMPANY RUC CONFIG CARD ── */}
        <section className="caja-card" style={{ padding: "1.5rem", borderRadius: "var(--radius-md)", backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border-color)" }}>
          <h3 style={{ marginBottom: "1rem", color: "var(--text-primary)", display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <AlertTriangle style={{ width: "1.2rem", height: "1.2rem", color: "var(--color-indigo)" }} />
            3. RUC de Empresa Emisora
          </h3>
          <p style={{ color: "var(--text-secondary)", fontSize: "0.9rem", marginBottom: "1rem" }}>
            Digita el RUC de la empresa emisora que firmará los comprobantes (debe estar registrada en el validador con su certificado digital <code>.p12</code>).
          </p>

          <div style={{ display: "flex", gap: "0.75rem", alignItems: "center" }}>
            <input
              type="text"
              value={ruc}
              onChange={(e) => setRuc(e.target.value)}
              placeholder="e.g. 0923456789001"
              maxLength={13}
              style={{
                flex: 1,
                padding: "0.6rem 0.8rem",
                borderRadius: "var(--radius-sm)",
                backgroundColor: "var(--bg-primary)",
                border: "1px solid var(--border-color)",
                color: "var(--text-primary)",
                fontFamily: "monospace"
              }}
              aria-label="RUC de emisor"
            />
            <button
              onClick={handleSaveRuc}
              disabled={!ruc.trim()}
              className="btn-primary"
              style={{ padding: "0.6rem 1.2rem" }}
            >
              Guardar RUC
            </button>
          </div>

          {savedRuc && (
            <div style={{ marginTop: "1rem", display: "flex", alignItems: "center", gap: "0.5rem", color: "var(--color-emerald)", fontSize: "0.9rem" }}>
              <CheckCircle style={{ width: "1.1rem", height: "1.1rem" }} />
              <span>RUC Emisor Activo: <strong>{savedRuc}</strong></span>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
