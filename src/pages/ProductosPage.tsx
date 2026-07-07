import { useState, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Package, Plus, Pencil, Trash2, X, Save, RefreshCw,
  TrendingUp, TrendingDown, Search
} from "lucide-react";
import { formatMoney } from "../format";
import { isTauri, MOCK_PRODUCTOS, mockId } from "../mock";
import type { Product, LogEntry } from "../types";

interface ProductosPageProps {
  onLog: (entry: LogEntry) => void;
}

export default function ProductosPage({ onLog }: ProductosPageProps) {
  const [productos, setProductos] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [showStockModal, setShowStockModal] = useState(false);
  const [editProduct, setEditProduct] = useState<Product | null>(null);
  const [stockProduct, setStockProduct] = useState<Product | null>(null);
  const [formNombre, setFormNombre] = useState("");
  const [formTipo, setFormTipo] = useState("FISICO");
  const [formPrecio, setFormPrecio] = useState("");
  const [formStock, setFormStock] = useState("");
  const [formError, setFormError] = useState("");
  const [stockCantidad, setStockCantidad] = useState("");
  const [stockMotivo, setStockMotivo] = useState("");
  const [stockTipo, setStockTipo] = useState<"ENTRADA" | "SALIDA">("ENTRADA");

  const fetchProductos = useCallback(async () => {
    setLoading(true);
    try {
      let data: Product[];
      if (isTauri) {
        data = await invoke<Product[]>("get_productos");
      } else {
        data = MOCK_PRODUCTOS;
      }
      setProductos(data);
    } catch (err: any) {
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "error", mensaje: `Error al cargar productos: ${err}` });
    } finally { setLoading(false); }
  }, [onLog]);

  useEffect(() => { fetchProductos(); }, [fetchProductos]);

  const openCreate = () => {
    setEditProduct(null);
    setFormNombre(""); setFormTipo("FISICO"); setFormPrecio(""); setFormStock(""); setFormError("");
    setShowModal(true);
  };

  const openEdit = (p: Product) => {
    setEditProduct(p);
    setFormNombre(p.nombre);
    setFormTipo(p.tipo);
    setFormPrecio(String(p.precio));
    setFormStock("");
    setFormError("");
    setShowModal(true);
  };

  const handleSave = async () => {
    setFormError("");
    if (!formNombre.trim()) { setFormError("El nombre es obligatorio."); return; }
    const precio = parseInt(formPrecio, 10);
    if (isNaN(precio) || precio <= 0) { setFormError("El precio debe ser un número entero mayor a 0 (en centavos, ej: 200 = $2.00)."); return; }

    try {
      if (editProduct) {
        if (isTauri) {
          await invoke("actualizar_producto", { payload: { id: editProduct.id, nombre: formNombre.trim(), precio } });
        } else {
          setProductos(prev => prev.map(p => p.id === editProduct.id ? { ...p, nombre: formNombre.trim(), precio } : p));
        }
        onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "success", mensaje: `Producto '${formNombre.trim()}' actualizado.` });
      } else {
        const tipo = formTipo;
        const stockInicial = tipo === "FISICO" ? parseFloat(formStock) || 0 : 0;
        if (tipo === "FISICO" && stockInicial < 0) { setFormError("El stock inicial no puede ser negativo."); return; }

        if (isTauri) {
          await invoke("crear_producto", { payload: { nombre: formNombre.trim(), tipo, precio, stock_inicial: stockInicial } });
        } else {
          const newProd: Product = { id: mockId("prod"), nombre: formNombre.trim(), tipo: tipo as any, precio, stock_actual: stockInicial, activo: true };
          setProductos(prev => [...prev, newProd]);
        }
        onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "success", mensaje: `Producto '${formNombre.trim()}' creado.` });
      }
      setShowModal(false);
      await fetchProductos();
    } catch (err: any) {
      setFormError(typeof err === "string" ? err : err.message || "Error al guardar producto.");
    }
  };

  const handleDelete = async (product: Product) => {
    if (!confirm(`¿Desactivar/eliminar '${product.nombre}'?`)) return;
    try {
      if (isTauri) {
        await invoke("eliminar_producto", { id: product.id });
      } else {
        setProductos(prev => prev.filter(p => p.id !== product.id));
      }
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "success", mensaje: `Producto '${product.nombre}' desactivado.` });
      await fetchProductos();
    } catch (err: any) {
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "error", mensaje: `Error al eliminar: ${err}` });
    }
  };

  const openStockAdjust = (p: Product) => {
    setStockProduct(p); setStockCantidad(""); setStockMotivo(""); setStockTipo("ENTRADA");
    setShowStockModal(true);
  };

  const handleStockAdjust = async () => {
    if (!stockProduct) return;
    const cantidad = parseFloat(stockCantidad);
    if (isNaN(cantidad) || cantidad <= 0) { alert("La cantidad debe ser mayor a 0."); return; }
    if (!stockMotivo.trim()) { alert("Debe proporcionar un motivo."); return; }

    try {
      if (isTauri) {
        await invoke("ajustar_stock", { payload: { producto_id: stockProduct.id, cantidad, motivo: stockMotivo.trim(), tipo_movimiento: stockTipo } });
      } else {
        setProductos(prev => prev.map(p => p.id === stockProduct.id
          ? { ...p, stock_actual: p.stock_actual + (stockTipo === "ENTRADA" ? cantidad : -cantidad) } : p));
      }
      onLog({ id: mockId(), timestamp: new Date().toLocaleTimeString(), tipo: "success", mensaje: `Stock de '${stockProduct.nombre}' ajustado: ${stockTipo} ${cantidad}. Motivo: ${stockMotivo}` });
      setShowStockModal(false);
      await fetchProductos();
    } catch (err: any) {
      alert(typeof err === "string" ? err : "Error al ajustar stock.");
    }
  };

  const filtered = productos.filter(p => p.nombre.toLowerCase().includes(searchTerm.toLowerCase()));

  return (
    <div className="page-container">
      <div className="page-header">
        <div className="page-title"><Package className="page-icon" /><h2>Gestión de Productos</h2></div>
        <div className="page-header-actions">
          <div className="search-bar" style={{ maxWidth: 260 }}>
            <Search className="search-icon" />
            <input type="text" placeholder="Buscar producto..." value={searchTerm} onChange={e => setSearchTerm(e.target.value)} aria-label="Buscar producto" />
          </div>
          <button onClick={openCreate} className="btn-primary" aria-label="Crear nuevo producto"><Plus className="icon-btn" /> Nuevo Producto</button>
          <button onClick={fetchProductos} className="btn-refresh" disabled={loading} aria-label="Refrescar productos"><RefreshCw className={`icon ${loading ? "spinning" : ""}`} /></button>
        </div>
      </div>

      {loading ? (
        <div className="loading-state"><RefreshCw className="spinning-large text-indigo" /><p>Cargando productos...</p></div>
      ) : (
        <div className="data-table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>Nombre</th><th>Tipo</th><th>Precio</th><th>Stock</th><th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(p => (
                <tr key={p.id}>
                  <td className="cell-name">{p.nombre}</td>
                  <td><span className={`badge-tipo ${p.tipo.toLowerCase()}`}>{p.tipo}</span></td>
                  <td className="cell-money">{formatMoney(p.precio)}</td>
                  <td>{p.tipo === "FISICO" ? `${p.stock_actual} unds.` : "—"}</td>
                  <td className="cell-actions">
                    <button onClick={() => openEdit(p)} className="btn-icon" title="Editar" aria-label={`Editar ${p.nombre}`}><Pencil className="icon-small" /></button>
                    {p.tipo === "FISICO" && <button onClick={() => openStockAdjust(p)} className="btn-icon" title="Ajustar stock" aria-label={`Ajustar stock de ${p.nombre}`}><TrendingUp className="icon-small" /></button>}
                    <button onClick={() => handleDelete(p)} className="btn-icon btn-icon-danger" title="Eliminar" aria-label={`Eliminar ${p.nombre}`}><Trash2 className="icon-small" /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Create/Edit Modal */}
      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{editProduct ? "Editar Producto" : "Nuevo Producto"}</h3>
              <button onClick={() => setShowModal(false)} className="btn-icon" aria-label="Cerrar modal"><X className="icon-small" /></button>
            </div>
            <div className="modal-body">
              {formError && <div className="form-error">{formError}</div>}
              <label>Nombre *</label>
              <input type="text" value={formNombre} onChange={e => setFormNombre(e.target.value)} placeholder="Ej: Whisky Johnnie Walker" aria-label="Nombre del producto" />

              <label>Tipo</label>
              <select value={formTipo} onChange={e => setFormTipo(e.target.value)} disabled={!!editProduct} aria-label="Tipo de producto">
                <option value="FISICO">Físico</option>
                <option value="SERVICIO">Servicio</option>
                <option value="COMBO">Combo</option>
              </select>

              <label>Precio (en centavos) *</label>
              <input type="number" value={formPrecio} onChange={e => setFormPrecio(e.target.value)} placeholder="Ej: 2000 para $20.00" min="1" aria-label="Precio en centavos" />
              <span className="form-hint">Ingresa el precio en centavos: 200 = $2.00, 2000 = $20.00</span>

              {!editProduct && formTipo === "FISICO" && (
                <>
                  <label>Stock Inicial</label>
                  <input type="number" value={formStock} onChange={e => setFormStock(e.target.value)} placeholder="Ej: 50" min="0" aria-label="Stock inicial" />
                </>
              )}
            </div>
            <div className="modal-footer">
              <button onClick={() => setShowModal(false)} className="btn-secondary" aria-label="Cancelar">Cancelar</button>
              <button onClick={handleSave} className="btn-primary" aria-label="Guardar producto"><Save className="icon-btn" /> Guardar</button>
            </div>
          </div>
        </div>
      )}

      {/* Stock Adjustment Modal */}
      {showStockModal && stockProduct && (
        <div className="modal-overlay" onClick={() => setShowStockModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Ajustar Stock: {stockProduct.nombre}</h3>
              <button onClick={() => setShowStockModal(false)} className="btn-icon" aria-label="Cerrar modal"><X className="icon-small" /></button>
            </div>
            <div className="modal-body">
              <p className="stock-current">Stock actual: <strong>{stockProduct.stock_actual} unds.</strong></p>
              <label>Tipo de movimiento</label>
              <div className="radio-group">
                <label className="radio-label">
                  <input type="radio" name="stockTipo" checked={stockTipo === "ENTRADA"} onChange={() => setStockTipo("ENTRADA")} />
                  <TrendingUp className="icon-small text-emerald" /> Entrada
                </label>
                <label className="radio-label">
                  <input type="radio" name="stockTipo" checked={stockTipo === "SALIDA"} onChange={() => setStockTipo("SALIDA")} />
                  <TrendingDown className="icon-small text-red" /> Salida
                </label>
              </div>
              <label>Cantidad</label>
              <input type="number" value={stockCantidad} onChange={e => setStockCantidad(e.target.value)} placeholder="Ej: 10" min="0.1" step="0.1" aria-label="Cantidad" />
              <label>Motivo</label>
              <input type="text" value={stockMotivo} onChange={e => setStockMotivo(e.target.value)} placeholder="Ej: Compra a proveedor, Merma, Ajuste" aria-label="Motivo del ajuste" />
            </div>
            <div className="modal-footer">
              <button onClick={() => setShowStockModal(false)} className="btn-secondary" aria-label="Cancelar">Cancelar</button>
              <button onClick={handleStockAdjust} className="btn-primary" aria-label="Confirmar ajuste"><Save className="icon-btn" /> Ajustar Stock</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
