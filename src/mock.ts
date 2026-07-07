import type { Product } from "./types";

export const isTauri = typeof window !== "undefined" && (window as any).__TAURI_INTERNALS__ !== undefined;

export const MOCK_PRODUCTOS: Product[] = [
  { id: "prod_pilsener", nombre: "Cerveza Pilsener 330ml (Mock)", tipo: "FISICO", precio: 200, stock_actual: 100, activo: true },
  { id: "prod_club", nombre: "Cerveza Club 330ml (Mock)", tipo: "FISICO", precio: 250, stock_actual: 80, activo: true },
  { id: "prod_cover", nombre: "Cover de Entrada (Mock)", tipo: "SERVICIO", precio: 500, stock_actual: 0, activo: true },
];

export function mockId(prefix: string = "mock"): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}
