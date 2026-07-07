import { useState, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Users, Plus, Trash2, X, RefreshCw, Receipt, Search,
  UserPlus, ShoppingBag, CreditCard, Banknote, Smartphone
} from "lucide-react";
import { formatMoney } from "../format";
import { isTauri, MOCK_PRODUCTOS, mockId } from "../mock";
import type { Product, CuentaAbierta, CuentaDetalleRow, LogEntry } from "../types";

interface POSPageProps {
  onLog: (entry: LogEntry) => void;
  logs?: LogEntry[];
}

export default function POSPage({ onLog }: POSPageProps) {
  const [cuentas, setCuentas] = useState<CuentaAbierta[]>([]);
  const [productos, setProductos] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);

  // Selected cuenta state
  const [selectedCuentaId, setSelectedCuentaId] = useState<string | null>(null);
  const [detalle, setDetalle] = useState<CuentaDetalleRow[]>([]);

  // New cuenta form
  const [showNewCuenta, setShowNewCuenta] = useState(false);
  const [newClienteName, setNewClienteName] = useState("");

  // Add product form
  const [searchTerm, setSearchTerm] = useState("");
  const [addCantidad, setAddCantidad] = useState("1");
  const [metodoPago, setMetodoPago] = useState("EFECTIVO");
  const [processing, setProcessing] = useState(false);

  // ─── Data Loading ───────────────────────────────────
  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      if (isTauri) {
        const [c, p] = await Promise.all([
          invoke<CuentaAbierta[]>("get_cuentas_abiertas"),
          invoke<Product[]>("get_productos"),
        ]);
        setCuentas(c);
        setProductos(p);
      } else {
        setCuentas([]);
        setProductos(MOCK_PRODUCTOS);
      }
    } catch (err: any) {
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "error", mensaje: `Error al cargar datos: ${err}` });
    } finally { setLoading(false); }
  }, [onLog]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const fetchDetalle = useCallback(async (cuentaId: string) => {
    try {
      if (isTauri) {
        const d = await invoke<CuentaDetalleRow[]>("get_detalle_cuenta", { cuentaId });
        setDetalle(d);
      } else {
        setDetalle([]);
      }
    } catch { setDetalle([]); }
  }, []);

  // ─── Select Cuenta ──────────────────────────────────
  const selectCuenta = (cuentaId: string) => {
    setSelectedCuentaId(cuentaId);
    fetchDetalle(cuentaId);
  };

  // ─── New Cuenta ─────────────────────────────────────
  const handleCrearCuenta = async () => {
    const nombre = newClienteName.trim();
    if (!nombre) return;
    setProcessing(true);
    try {
      if (isTauri) {
        const cuenta = await invoke<CuentaAbierta>("abrir_cuenta", { clienteNombre: nombre });
        setCuentas(prev => [cuenta, ...prev]);
        setSelectedCuentaId(cuenta.id);
        setDetalle([]);
      } else {
        const mockCuenta: CuentaAbierta = {
          id: mockId("cuenta"), cliente_nombre: nombre,
          fecha_apertura: new Date().toISOString(), estado: "ABIERTA",
          total: 0, items_count: 0
        };
        setCuentas(prev => [mockCuenta, ...prev]);
        setSelectedCuentaId(mockCuenta.id);
        setDetalle([]);
      }
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "success", mensaje: `Cuenta abierta para "${nombre}".` });
      setNewClienteName("");
      setShowNewCuenta(false);
    } catch (err: any) {
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "error", mensaje: `Error: ${err}` });
    } finally { setProcessing(false); }
  };

  // ─── Add Item ───────────────────────────────────────
  const addItem = async (productoId: string) => {
    if (!selectedCuentaId) return;
    const cant = parseFloat(addCantidad);
    if (isNaN(cant) || cant <= 0) return;
    setProcessing(true);
    try {
      if (isTauri) {
        const item = await invoke<CuentaDetalleRow>("agregar_item_cuenta", {
          cuentaId: selectedCuentaId, productoId, cantidad: cant
        });
        setDetalle(prev => [...prev, item]);
        // Update cuenta total in sidebar
        setCuentas(prev => prev.map(c =>
          c.id === selectedCuentaId
            ? { ...c, total: c.total + item.subtotal, items_count: c.items_count + 1 }
            : c
        ));
      } else {
        const prod = MOCK_PRODUCTOS.find(p => p.id === productoId);
        const mockItem: CuentaDetalleRow = {
          id: mockId("det"), cuenta_id: selectedCuentaId,
          producto_id: productoId, cantidad: cant,
          subtotal: (prod?.precio || 0) * cant,
          producto_nombre: prod?.nombre || "Producto"
        };
        setDetalle(prev => [...prev, mockItem]);
      }
      setAddCantidad("1");
    } catch (err: any) {
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "error", mensaje: typeof err === "string" ? err : "Error al agregar item." });
    } finally { setProcessing(false); }
  };

  // ─── Remove Item ────────────────────────────────────
  const removeItem = async (detalleId: string) => {
    try {
      const removedItem = detalle.find(d => d.id === detalleId);
      if (isTauri) {
        await invoke("quitar_item_cuenta", { detalleId });
      }
      setDetalle(prev => prev.filter(d => d.id !== detalleId));
      // Update cuenta total in sidebar
      if (removedItem) {
        setCuentas(prev => prev.map(c =>
          c.id === selectedCuentaId
            ? { ...c, total: c.total - removedItem.subtotal, items_count: c.items_count - 1 }
            : c
        ));
      }
    } catch (err: any) {
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "error", mensaje: typeof err === "string" ? err : "Error al eliminar item." });
    }
  };

  // ─── Close Cuenta (Cobrar) ──────────────────────────
  const cerrarCuenta = async () => {
    if (!selectedCuentaId || detalle.length === 0) return;
    setProcessing(true);
    try {
      if (isTauri) {
        const result = await invoke<{ venta_id: string; total: number; mensaje: string }>(
          "cerrar_cuenta", { cuentaId: selectedCuentaId, metodoPago }
        );
        onLog({
          id: mockId(), timestamp: new Date().toLocaleTimeString(),
          tipo: "success", mensaje: result.mensaje,
          venta_id: result.venta_id, total: result.total, isTransaction: true
        });
      } else {
        const total = detalle.reduce((s, d) => s + d.subtotal, 0);
        onLog({
          id: mockId(), timestamp: new Date().toLocaleTimeString(),
          tipo: "success", mensaje: "Cuenta cerrada (Mock).",
          venta_id: mockId("venta"), total, isTransaction: true
        });
      }
      setSelectedCuentaId(null);
      setDetalle([]);
      await fetchData();
    } catch (err: any) {
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "error", mensaje: `Error al cerrar cuenta: ${err}` });
    } finally { setProcessing(false); }
  };

  const getCuentaTotal = () => detalle.reduce((s, d) => s + d.subtotal, 0);
  const selectedCuenta = cuentas.find(c => c.id === selectedCuentaId);
  const filteredProducts = productos.filter(p =>
    p.nombre.toLowerCase().includes(searchTerm.toLowerCase())
  );

  // ─── Render ─────────────────────────────────────────
  return (
    <div className="pos-client-layout">
      {/* ── LEFT: Client Accounts Panel ── */}
      <aside className="cuentas-sidebar">
        <div className="sidebar-header">
          <div className="sidebar-title">
            <Users className="icon-indigo" />
            <h3>Cuentas Abiertas</h3>
          </div>
          <button
            onClick={() => { setShowNewCuenta(true); setNewClienteName(""); }}
            className="btn-new-cuenta"
            title="Nueva Cuenta"
            aria-label="Nueva cuenta"
          >
            <UserPlus className="icon-small" />
          </button>
        </div>

        {/* New Cuenta Form */}
        {showNewCuenta && (
          <div className="new-cuenta-form">
            <input
              type="text"
              placeholder="Nombre del cliente..."
              value={newClienteName}
              onChange={e => setNewClienteName(e.target.value)}
              onKeyDown={e => e.key === "Enter" && handleCrearCuenta()}
              autoFocus
              aria-label="Nombre del cliente"
            />
            <div className="form-actions">
              <button onClick={handleCrearCuenta} disabled={!newClienteName.trim() || processing} className="btn-primary btn-sm" aria-label="Crear cuenta">
                <Plus className="icon-small" /> Crear
              </button>
              <button onClick={() => setShowNewCuenta(false)} className="btn-ghost btn-sm" aria-label="Cancelar">
                <X className="icon-small" />
              </button>
            </div>
          </div>
        )}

        {/* Cuentas List */}
        <div className="cuentas-list">
          {loading ? (
            <div className="sidebar-loading"><RefreshCw className="spinning icon-small" /></div>
          ) : cuentas.length === 0 ? (
            <div className="sidebar-empty">
              <p>Sin cuentas abiertas</p>
              <span className="hint">Crea una nueva cuenta para empezar</span>
            </div>
          ) : (
            cuentas.map(cuenta => (
              <button
                key={cuenta.id}
                className={`cuenta-card-btn ${selectedCuentaId === cuenta.id ? "selected" : ""}`}
                onClick={() => selectCuenta(cuenta.id)}
                aria-label={`Seleccionar cuenta de ${cuenta.cliente_nombre}`}
              >
                <div className="cuenta-card-top">
                  <span className="cuenta-client-name">{cuenta.cliente_nombre}</span>
                  <span className="cuenta-badge">{cuenta.items_count} items</span>
                </div>
                <div className="cuenta-card-bottom">
                  <span className="cuenta-total">{formatMoney(cuenta.total)}</span>
                  <span className="cuenta-time">
                    {new Date(cuenta.fecha_apertura).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>

        <button onClick={fetchData} className="btn-refresh-sidebar" disabled={loading} aria-label="Refrescar cuentas">
          <RefreshCw className={`icon-small ${loading ? "spinning" : ""}`} /> Refrescar
        </button>
      </aside>

      {/* ── RIGHT: Active Cuenta Detail ── */}
      <main className="cuenta-detail-panel">
        {selectedCuentaId && selectedCuenta ? (
          <>
            {/* Cuenta Header */}
            <div className="detail-header-bar">
              <div className="detail-client-info">
                <h2>{selectedCuenta.cliente_nombre}</h2>
                <span className="detail-time">
                  Abierta: {new Date(selectedCuenta.fecha_apertura).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
              </div>
              <button
                onClick={() => { setSelectedCuentaId(null); setDetalle([]); }}
                className="btn-ghost"
                aria-label="Cerrar panel"
              >
                <X className="icon-small" />
              </button>
            </div>

            {/* Add Product Section */}
            <div className="add-product-section">
              <div className="search-bar">
                <Search className="search-icon" />
                <input
                  type="text"
                  placeholder="Buscar producto para agregar..."
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  aria-label="Buscar producto"
                />
              </div>
              <div className="products-quick-grid">
                {filteredProducts.map(p => (
                  <button
                    key={p.id}
                    className={`quick-product-btn ${p.tipo.toLowerCase()}`}
                    onClick={() => addItem(p.id)}
                    disabled={processing || (p.tipo === "FISICO" && p.stock_actual <= 0)}
                    aria-label={`Agregar ${p.nombre}`}
                  >
                    <span className="qp-name">{p.nombre}</span>
                    <span className="qp-price">{formatMoney(p.precio)}</span>
                    {p.tipo === "FISICO" && (
                      <span className={`qp-stock ${p.stock_actual < 10 ? "low" : ""}`}>
                        {p.stock_actual <= 0 ? "Agotado" : `${p.stock_actual} uds`}
                      </span>
                    )}
                  </button>
                ))}
                {filteredProducts.length === 0 && (
                  <p className="no-products-msg">No se encontraron productos.</p>
                )}
              </div>
            </div>

            {/* Items List */}
            <div className="cuenta-items-list">
              <h4><ShoppingBag className="icon-small" /> Consumo ({detalle.length} items)</h4>
              {detalle.length === 0 ? (
                <p className="empty-items-msg">Agrega productos tocando los botones de arriba.</p>
              ) : (
                <div className="items-scroll">
                  {detalle.map(d => (
                    <div key={d.id} className="cuenta-item-row">
                      <div className="item-info">
                        <span className="item-name">{d.producto_nombre}</span>
                        <span className="item-qty">x{d.cantidad}</span>
                      </div>
                      <span className="item-subtotal">{formatMoney(d.subtotal)}</span>
                      <button
                        onClick={() => removeItem(d.id)}
                        className="btn-icon btn-icon-danger"
                        aria-label={`Eliminar ${d.producto_nombre}`}
                      >
                        <Trash2 className="icon-small" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Checkout Section */}
            <div className="checkout-bar">
              <div className="checkout-total">
                <span>Total:</span>
                <span className="total-amount">{formatMoney(getCuentaTotal())}</span>
              </div>
              <div className="payment-method">
                <button
                  className={`pay-method-btn ${metodoPago === "EFECTIVO" ? "active" : ""}`}
                  onClick={() => setMetodoPago("EFECTIVO")}
                  aria-label="Efectivo"
                >
                  <Banknote className="icon-small" /> Efectivo
                </button>
                <button
                  className={`pay-method-btn ${metodoPago === "TRANSFERENCIA" ? "active" : ""}`}
                  onClick={() => setMetodoPago("TRANSFERENCIA")}
                  aria-label="Transferencia"
                >
                  <Smartphone className="icon-small" /> Transfer.
                </button>
                <button
                  className={`pay-method-btn ${metodoPago === "TARJETA" ? "active" : ""}`}
                  onClick={() => setMetodoPago("TARJETA")}
                  aria-label="Tarjeta"
                >
                  <CreditCard className="icon-small" /> Tarjeta
                </button>
              </div>
              <button
                onClick={cerrarCuenta}
                disabled={detalle.length === 0 || processing}
                className={`btn-cobrar ${processing ? "processing" : ""}`}
                aria-label="Cobrar y cerrar cuenta"
              >
                {processing ? (
                  <><RefreshCw className="spinning icon-btn" /> Procesando...</>
                ) : (
                  <><Receipt className="icon-btn" /> Cobrar</>
                )}
              </button>
            </div>
          </>
        ) : (
          <div className="empty-detail-state">
            <Users className="empty-icon" />
            <h3>Selecciona o crea una cuenta</h3>
            <p>Haz clic en una cuenta abierta del panel izquierdo, o crea una nueva para empezar a registrar el consumo del cliente.</p>
          </div>
        )}
      </main>
    </div>
  );
}
