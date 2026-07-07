import { useState, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  History, RefreshCw, Eye, Ban, X, Send, FileText
} from "lucide-react";
import { formatMoney } from "../format";
import { isTauri, mockId } from "../mock";
import type { VentaResumen, VentaDetalleResult, LogEntry } from "../types";
import { SriApi, type SriClientData } from "../sriApi";

interface HistorialPageProps {
  onLog: (entry: LogEntry) => void;
}

export default function HistorialPage({ onLog }: HistorialPageProps) {
  const [ventas, setVentas] = useState<VentaResumen[]>([]);
  const [loading, setLoading] = useState(true);
  const [fechaInicio, setFechaInicio] = useState("");
  const [fechaFin, setFechaFin] = useState("");
  const [metodoPago, setMetodoPago] = useState("TODOS");
  const [pagina, setPagina] = useState(0);
  const [selectedVenta, setSelectedVenta] = useState<VentaDetalleResult | null>(null);
  const [showAnular, setShowAnular] = useState(false);
  const [anularVentaId, setAnularVentaId] = useState("");
  const [anularMotivo, setAnularMotivo] = useState("");

  // SRI local states
  const [showSriModal, setShowSriModal] = useState(false);
  const [sriVenta, setSriVenta] = useState<VentaDetalleResult | null>(null);
  const [tipoIdentificacion, setTipoIdentificacion] = useState("07");
  const [identificacion, setIdentificacion] = useState("9999999999999");
  const [razonSocial, setRazonSocial] = useState("CONSUMIDOR FINAL");
  const [email, setEmail] = useState("sinfactura@cliente.com");
  const [direccion, setDireccion] = useState("Quito");
  const [telefono, setTelefono] = useState("0999999999");
  const [sriEmitting, setSriEmitting] = useState(false);

  const handleTipoIdentificacionChange = (val: string) => {
    setTipoIdentificacion(val);
    if (val === "07") {
      setIdentificacion("9999999999999");
      setRazonSocial("CONSUMIDOR FINAL");
      setEmail("sinfactura@cliente.com");
    } else {
      setIdentificacion("");
      setRazonSocial("");
      setEmail("");
    }
  };

  const handleAbrirFacturarSRI = (ventaDetalle: VentaDetalleResult) => {
    setSriVenta(ventaDetalle);
    setTipoIdentificacion("07");
    setIdentificacion("9999999999999");
    setRazonSocial("CONSUMIDOR FINAL");
    setEmail("sinfactura@cliente.com");
    setDireccion("Quito");
    setTelefono("0999999999");
    setShowSriModal(true);
  };

  const handleEnviarSRI = async () => {
    if (!sriVenta) return;
    if (!identificacion.trim() || !razonSocial.trim() || !email.trim()) {
      alert("Por favor llena los campos obligatorios (*).");
      return;
    }

    setSriEmitting(true);
    try {
      const clientData: SriClientData = {
        tipoIdentificacion,
        identificacion: identificacion.trim(),
        razonSocial: razonSocial.trim(),
        email: email.trim(),
        direccion: direccion.trim() || undefined,
        telefono: telefono.trim() || undefined,
      };

      const itemsFormatted = sriVenta.items.map(item => ({
        producto_nombre: item.producto_nombre,
        cantidad: item.cantidad,
        subtotal: item.subtotal,
        producto_id: item.producto_id
      }));

      const res = await SriApi.emitirFactura(
        sriVenta.venta.id,
        sriVenta.venta.fecha,
        itemsFormatted,
        clientData
      );

      if (res.success) {
        if (isTauri) {
          await invoke("guardar_datos_sri_venta", {
            ventaId: sriVenta.venta.id,
            sriEstado: "RECIBIDA",
            sriClaveAcceso: res.claveAcceso || null,
            sriPdfUrl: res.pdfUrl || null,
            clienteIdentificacion: clientData.identificacion,
            clienteNombre: clientData.razonSocial,
            clienteEmail: clientData.email,
          });
        }
        
        onLog({
          id: mockId(),
          timestamp: new Date().toLocaleTimeString(),
          tipo: "success",
          mensaje: `Factura firmada y enviada al SRI. Clave: ${res.claveAcceso || "N/A"}`
        });

        alert("¡Factura emitida exitosamente!");
        setShowSriModal(false);
        setSelectedVenta(null);
        await fetchVentas();
      } else {
        if (isTauri) {
          await invoke("guardar_datos_sri_venta", {
            ventaId: sriVenta.venta.id,
            sriEstado: "ERROR_PROCESO",
            sriClaveAcceso: res.claveAcceso || null,
            sriPdfUrl: null,
            clienteIdentificacion: clientData.identificacion,
            clienteNombre: clientData.razonSocial,
            clienteEmail: clientData.email,
          });
        }

        onLog({
          id: mockId(),
          timestamp: new Date().toLocaleTimeString(),
          tipo: "error",
          mensaje: `Error al emitir factura SRI: ${res.message}`
        });
        alert(`Error al emitir factura: ${res.message}`);
      }
    } catch (err: any) {
      alert(`Fallo en el proceso de facturación: ${err.message || err}`);
    } finally {
      setSriEmitting(false);
    }
  };

  const fetchVentas = useCallback(async () => {
    setLoading(true);
    try {
      if (isTauri) {
        const fe = fechaInicio || undefined;
        const ff = fechaFin || undefined;
        const mp = metodoPago === "TODOS" ? undefined : metodoPago;
        const data = await invoke<VentaResumen[]>("listar_ventas", {
          fechaInicio: fe, fechaFin: ff, metodoPago: mp, pagina
        });
        setVentas(data);
      } else {
        setVentas([]);
      }
    } catch (err: any) {
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "error", mensaje: `Error al cargar ventas: ${err}` });
    } finally { setLoading(false); }
  }, [fechaInicio, fechaFin, metodoPago, pagina, onLog]);

  useEffect(() => { fetchVentas(); }, [fetchVentas]);

  const verDetalle = async (ventaId: string) => {
    try {
      if (isTauri) {
        const detalle = await invoke<VentaDetalleResult>("obtener_detalle_venta", { ventaId });
        setSelectedVenta(detalle);
      } else {
        setSelectedVenta(null);
      }
    } catch (err: any) {
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "error", mensaje: `Error al obtener detalle: ${err}` });
    }
  };

  const confirmAnular = (ventaId: string) => {
    setAnularVentaId(ventaId);
    setAnularMotivo("");
    setShowAnular(true);
  };

  const handleAnular = async () => {
    if (!anularMotivo.trim()) { alert("Debe proporcionar un motivo."); return; }
    try {
      if (isTauri) {
        await invoke("anular_venta", { ventaId: anularVentaId, motivo: anularMotivo.trim() });
      }
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "success", mensaje: `Venta ${anularVentaId.slice(0, 8)} anulada. Motivo: ${anularMotivo.trim()}`, isTransaction: true });
      setShowAnular(false);
      setSelectedVenta(null);
      await fetchVentas();
    } catch (err: any) {
      alert(typeof err === "string" ? err : "Error al anular venta.");
    }
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div className="page-title"><History className="page-icon" /><h2>Historial de Ventas</h2></div>
        <button onClick={fetchVentas} className="btn-refresh" disabled={loading} aria-label="Refrescar"><RefreshCw className={`icon ${loading ? "spinning" : ""}`} /></button>
      </div>

      <div className="filters-row">
        <label>Desde: <input type="date" value={fechaInicio} onChange={e => { setFechaInicio(e.target.value); setPagina(0); }} aria-label="Fecha inicio" /></label>
        <label>Hasta: <input type="date" value={fechaFin} onChange={e => { setFechaFin(e.target.value); setPagina(0); }} aria-label="Fecha fin" /></label>
        <select value={metodoPago} onChange={e => { setMetodoPago(e.target.value); setPagina(0); }} aria-label="Método de pago">
          <option value="TODOS">Todos los métodos</option>
          <option value="EFECTIVO">Efectivo</option>
          <option value="TRANSFERENCIA">Transferencia</option>
          <option value="TARJETA">Tarjeta</option>
        </select>
      </div>

      {loading ? (
        <div className="loading-state"><RefreshCw className="spinning-large text-indigo" /><p>Cargando ventas...</p></div>
      ) : (
        <div className="historial-layout">
          <div className="data-table-wrapper">
            <table className="data-table">
              <thead>
                <tr><th>ID</th><th>Fecha</th><th>Método</th><th>Total</th><th>Estado</th><th>SRI</th><th>Acciones</th></tr>
              </thead>
              <tbody>
                {ventas.map(v => (
                  <tr key={v.id} className={v.estado === "ANULADA" ? "row-anulada" : ""}>
                    <td className="cell-id">{v.id.slice(0, 8)}…</td>
                    <td>{new Date(v.fecha).toLocaleString()}</td>
                    <td>{v.metodo_pago}</td>
                    <td className="cell-money">{formatMoney(v.total)}</td>
                    <td><span className={`badge-estado ${v.estado.toLowerCase()}`}>{v.estado}</span></td>
                    <td>
                      <span className={`badge-estado ${(v.sri_estado || "NO_ENVIADO").toLowerCase()}`} style={{ fontSize: "0.85rem" }}>
                        {v.sri_estado || "NO_ENVIADO"}
                      </span>
                    </td>
                    <td className="cell-actions">
                      <button onClick={() => verDetalle(v.id)} className="btn-icon" title="Ver detalle" aria-label={`Ver detalle de venta ${v.id}`}><Eye className="icon-small" /></button>
                      {v.estado !== "ANULADA" && (
                        <button onClick={() => confirmAnular(v.id)} className="btn-icon btn-icon-danger" title="Anular" aria-label={`Anular venta ${v.id}`}><Ban className="icon-small" /></button>
                      )}
                    </td>
                  </tr>
                ))}
                {ventas.length === 0 && (
                  <tr><td colSpan={7} className="empty-cell">No se encontraron ventas.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="pagination">
            <button onClick={() => setPagina(p => Math.max(0, p - 1))} disabled={pagina === 0} aria-label="Página anterior">← Anterior</button>
            <span>Pág. {pagina + 1}</span>
            <button onClick={() => setPagina(p => p + 1)} disabled={ventas.length < 50} aria-label="Página siguiente">Siguiente →</button>
          </div>
        </div>
      )}

      {/* Detail Modal */}
      {selectedVenta && (
        <div className="modal-overlay" onClick={() => setSelectedVenta(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Detalle de Venta</h3>
              <button onClick={() => setSelectedVenta(null)} className="btn-icon" aria-label="Cerrar"><X className="icon-small" /></button>
            </div>
            <div className="modal-body">
              <div className="detail-header">
                <p><strong>ID:</strong> {selectedVenta.venta.id}</p>
                <p><strong>Fecha:</strong> {new Date(selectedVenta.venta.fecha).toLocaleString()}</p>
                <p><strong>Método:</strong> {selectedVenta.venta.metodo_pago}</p>
                <p><strong>Estado:</strong> {selectedVenta.venta.estado}</p>
                <p><strong>Total:</strong> {formatMoney(selectedVenta.venta.total)}</p>
              </div>

              <div style={{ marginTop: "1rem", borderTop: "1px solid var(--border-color)", paddingTop: "1rem", paddingBottom: "0.5rem" }}>
                <h4 style={{ marginBottom: "0.5rem" }}>Facturación Electrónica SRI</h4>
                <p><strong>Estado SRI:</strong> {selectedVenta.venta.sri_estado || "NO_ENVIADO"}</p>
                {selectedVenta.venta.sri_clave_acceso && (
                  <p><strong>Clave de Acceso:</strong> <code style={{ fontSize: "0.85rem", wordBreak: "break-all" }}>{selectedVenta.venta.sri_clave_acceso}</code></p>
                )}
                {selectedVenta.venta.sri_pdf_url && (
                  <p>
                    <strong>Comprobante PDF:</strong>{" "}
                    <a
                      href={selectedVenta.venta.sri_pdf_url}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: "var(--color-indigo)", textDecoration: "underline", fontWeight: "bold" }}
                    >
                      Ver Factura PDF
                    </a>
                  </p>
                )}

                {selectedVenta.venta.estado !== "ANULADA" &&
                  (!selectedVenta.venta.sri_estado ||
                    selectedVenta.venta.sri_estado === "NO_ENVIADO" ||
                    selectedVenta.venta.sri_estado.startsWith("ERROR")) && (
                    <button
                      onClick={() => handleAbrirFacturarSRI(selectedVenta)}
                      className="btn-primary"
                      style={{ marginTop: "0.5rem", padding: "0.4rem 1rem", fontSize: "0.9rem", display: "flex", alignItems: "center", gap: "0.3rem" }}
                    >
                      <Send style={{ width: "0.9rem", height: "0.9rem" }} />
                      Emitir Factura SRI
                    </button>
                  )}
              </div>

              <h4 style={{ marginTop: "1rem", marginBottom: "0.5rem" }}>Detalle de Productos</h4>
              <table className="data-table">
                <thead><tr><th>Producto</th><th>Cant</th><th>Subtotal</th></tr></thead>
                <tbody>
                  {selectedVenta.items.map(i => (
                    <tr key={i.id}><td>{i.producto_nombre}</td><td>{i.cantidad}</td><td>{formatMoney(i.subtotal)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Anular Modal */}
      {showAnular && (
        <div className="modal-overlay" onClick={() => setShowAnular(false)}>
          <div className="modal modal-sm" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Anular Venta</h3>
              <button onClick={() => setShowAnular(false)} className="btn-icon" aria-label="Cerrar"><X className="icon-small" /></button>
            </div>
            <div className="modal-body">
              <p>¿Estás seguro de anular la venta <strong>{anularVentaId.slice(0, 8)}</strong>?</p>
              <label>Motivo *</label>
              <input type="text" value={anularMotivo} onChange={e => setAnularMotivo(e.target.value)} placeholder="Ej: Error del cajero, Producto devuelto" aria-label="Motivo de anulación" />
            </div>
            <div className="modal-footer">
              <button onClick={() => setShowAnular(false)} className="btn-secondary" aria-label="Cancelar">Cancelar</button>
              <button onClick={handleAnular} className="btn-danger" aria-label="Confirmar anulación"><Ban className="icon-btn" /> Anular Venta</button>
            </div>
          </div>
        </div>
      )}

      {/* SRI Client Info Modal */}
      {showSriModal && sriVenta && (
        <div className="modal-overlay" onClick={() => setShowSriModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: "500px" }}>
            <div className="modal-header">
              <h3>Generar Factura SRI</h3>
              <button onClick={() => setShowSriModal(false)} className="btn-icon" aria-label="Cerrar"><X className="icon-small" /></button>
            </div>
            <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <p style={{ fontSize: "0.9rem", color: "var(--text-secondary)" }}>
                Venta ID: <code>{sriVenta.venta.id.slice(0, 12)}...</code> | Total: <strong>{formatMoney(sriVenta.venta.total)}</strong>
              </p>
              
              <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                Tipo de Identificación Comprador *
                <select
                  value={tipoIdentificacion}
                  onChange={(e) => handleTipoIdentificacionChange(e.target.value)}
                  style={{ padding: "0.5rem", borderRadius: "var(--radius-sm)", backgroundColor: "var(--bg-primary)", border: "1px solid var(--border-color)", color: "var(--text-primary)" }}
                >
                  <option value="07">Consumidor Final</option>
                  <option value="05">Cédula</option>
                  <option value="04">RUC</option>
                  <option value="06">Pasaporte</option>
                </select>
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                Identificación (Cédula/RUC) *
                <input
                  type="text"
                  value={identificacion}
                  onChange={(e) => setIdentificacion(e.target.value)}
                  disabled={tipoIdentificacion === "07"}
                  required
                  style={{ padding: "0.5rem", borderRadius: "var(--radius-sm)", backgroundColor: "var(--bg-primary)", border: "1px solid var(--border-color)", color: "var(--text-primary)" }}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                Nombre o Razón Social *
                <input
                  type="text"
                  value={razonSocial}
                  onChange={(e) => setRazonSocial(e.target.value)}
                  disabled={tipoIdentificacion === "07"}
                  required
                  style={{ padding: "0.5rem", borderRadius: "var(--radius-sm)", backgroundColor: "var(--bg-primary)", border: "1px solid var(--border-color)", color: "var(--text-primary)" }}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                Correo Electrónico (Notificaciones) *
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  style={{ padding: "0.5rem", borderRadius: "var(--radius-sm)", backgroundColor: "var(--bg-primary)", border: "1px solid var(--border-color)", color: "var(--text-primary)" }}
                />
              </label>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
                <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                  Dirección
                  <input
                    type="text"
                    value={direccion}
                    onChange={(e) => setDireccion(e.target.value)}
                    style={{ padding: "0.5rem", borderRadius: "var(--radius-sm)", backgroundColor: "var(--bg-primary)", border: "1px solid var(--border-color)", color: "var(--text-primary)" }}
                  />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                  Teléfono
                  <input
                    type="text"
                    value={telefono}
                    onChange={(e) => setTelefono(e.target.value)}
                    style={{ padding: "0.5rem", borderRadius: "var(--radius-sm)", backgroundColor: "var(--bg-primary)", border: "1px solid var(--border-color)", color: "var(--text-primary)" }}
                  />
                </label>
              </div>
            </div>
            <div className="modal-footer">
              <button onClick={() => setShowSriModal(false)} className="btn-secondary" disabled={sriEmitting}>Cancelar</button>
              <button onClick={handleEnviarSRI} className="btn-primary" disabled={sriEmitting || !identificacion || !razonSocial || !email} style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                {sriEmitting ? (
                  <>
                    <RefreshCw className="spinning" style={{ width: "1rem", height: "1rem" }} />
                    Facturando...
                  </>
                ) : (
                  <>
                    <FileText style={{ width: "1rem", height: "1rem" }} />
                    Firmar y Enviar SRI
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
