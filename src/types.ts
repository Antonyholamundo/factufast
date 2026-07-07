export interface Product {
  id: string;
  nombre: string;
  tipo: "FISICO" | "SERVICIO" | "COMBO";
  precio: number;
  stock_actual: number;
  activo: boolean;
}

export interface CartItem {
  producto: Product;
  cantidad: number;
}

export interface CartPayloadItem {
  producto_id: string;
  cantidad: number;
}

export interface CartPayload {
  items: CartPayloadItem[];
  metodo_pago: string;
}

export interface TransactionResult {
  venta_id: string;
  total: number;
  mensaje: string;
}

export interface LogEntry {
  id: string;
  timestamp: string;
  tipo: "success" | "error";
  mensaje: string;
  venta_id?: string;
  total?: number;
  isTransaction?: boolean;
}

export interface CuentaAbierta {
  id: string;
  cliente_nombre: string;
  fecha_apertura: string;
  estado: string;
  total: number;
  items_count: number;
}

export interface CuentaDetalleRow {
  id: string;
  cuenta_id: string;
  producto_id: string;
  cantidad: number;
  subtotal: number;
  producto_nombre: string;
}

export interface VentaResumen {
  id: string;
  total: number;
  fecha: string;
  metodo_pago: string;
  estado: string;
  sri_estado?: string;
  sri_clave_acceso?: string;
  sri_pdf_url?: string;
  cliente_identificacion?: string;
  cliente_nombre?: string;
  cliente_email?: string;
}

export interface VentaDetalleRow {
  id: string;
  venta_id: string;
  producto_id: string;
  cantidad: number;
  subtotal: number;
  producto_nombre: string;
}

export interface VentaDetalleResult {
  venta: VentaResumen;
  items: VentaDetalleRow[];
}

export interface TurnoCaja {
  id: string;
  fecha_apertura: string;
  fecha_cierre: string | null;
  monto_inicial: number;
  monto_final_declarado: number | null;
  total_ventas_sistema: number | null;
  diferencia: number | null;
  activo: boolean;
}

export interface RecetaLinea {
  id: string;
  combo_id: string;
  producto_base_id: string;
  cantidad_requerida: number;
  producto_nombre: string;
}

export interface ReporteVentasPorDia {
  fecha: string;
  total_ventas: number;
  cantidad: number;
}

export interface ReporteProducto {
  producto_id: string;
  producto_nombre: string;
  cantidad_vendida: number;
  total_vendido: number;
}
