// Cliente de API para conectar Factufast con el validador f-sri

export interface SriClientData {
  tipoIdentificacion: string; // "04" (RUC), "05" (Cédula), "06" (Pasaporte), "07" (Consumidor Final)
  identificacion: string;
  razonSocial: string;
  email: string;
  direccion?: string;
  telefono?: string;
}

export class SriApi {
  static getBaseUrl(): string {
    return localStorage.getItem("SRI_API_URL") || "http://localhost:3000";
  }

  static getToken(): string | null {
    return localStorage.getItem("SRI_TOKEN");
  }

  static getRuc(): string {
    return localStorage.getItem("SRI_EMPRESA_RUC") || "";
  }

  static async testConnection(): Promise<{ success: boolean; message: string }> {
    try {
      const res = await fetch(`${this.getBaseUrl()}/status`, {
        method: "GET",
        headers: { "Content-Type": "application/json" }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return { success: true, message: `Conectado. MasterKeyRequired: ${data.masterKeyRequired}` };
    } catch (err: any) {
      return { success: false, message: `Error de conexión: ${err.message || err}` };
    }
  }

  static async login(email: string, password: string): Promise<{ success: boolean; message: string }> {
    try {
      const res = await fetch(`${this.getBaseUrl()}/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password })
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.message || `HTTP ${res.status}`);
      }
      const data = await res.json();
      if (data.token) {
        localStorage.setItem("SRI_TOKEN", data.token);
        localStorage.setItem("SRI_EMAIL", email);
        if (data.company && data.company.ruc) {
          localStorage.setItem("SRI_EMPRESA_RUC", data.company.ruc);
        }
        return { success: true, message: "Sesión iniciada exitosamente" };
      }
      throw new Error("Token no recibido");
    } catch (err: any) {
      return { success: false, message: `Error de autenticación: ${err.message || err}` };
    }
  }

  static async emitirFactura(
    _ventaId: string,
    fechaVenta: string,
    items: { producto_nombre: string; cantidad: number; subtotal: number; producto_id: string }[],
    cliente: SriClientData
  ): Promise<{ success: boolean; message: string; claveAcceso?: string; pdfUrl?: string; error?: string }> {
    const token = this.getToken();
    if (!token) {
      return { success: false, message: "No autenticado. Por favor inicia sesión en la pestaña SRI." };
    }

    const rucEmisor = this.getRuc();
    if (!rucEmisor) {
      return { success: false, message: "RUC de la empresa emisora no configurado. Regístrala o inicia sesión." };
    }

    // Formatear fecha: yyyy-mm-dd hh:mm:ss -> dd/mm/yyyy
    let fechaEmision = "";
    try {
      const d = new Date(fechaVenta);
      const dia = String(d.getDate()).padStart(2, "0");
      const mes = String(d.getMonth() + 1).padStart(2, "0");
      const anio = d.getFullYear();
      fechaEmision = `${dia}/${mes}/${anio}`;
    } catch {
      const d = new Date();
      fechaEmision = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
    }

    // Calcular montos de cada detalle (asumiendo 15% de IVA incluido en los precios del POS)
    // subtotal es un entero en centavos (ej. 200 = $2.00)
    let totalSinImpuestosAcumulado = 0;
    let totalIvaAcumulado = 0;
    let importeTotalAcumulado = 0;

    const detallesFormatted = items.map(item => {
      const totalItemDolares = item.subtotal / 100;
      const baseImponible = totalItemDolares / 1.15;
      const valorIva = totalItemDolares - baseImponible;

      totalSinImpuestosAcumulado += baseImponible;
      totalIvaAcumulado += valorIva;
      importeTotalAcumulado += totalItemDolares;

      const precioUnitario = baseImponible / item.cantidad;

      return {
        detalle: {
          codigoPrincipal: item.producto_id.substring(0, 20),
          descripcion: item.producto_nombre,
          cantidad: item.cantidad.toFixed(2),
          precioUnitario: precioUnitario.toFixed(4),
          precioTotalSinImpuesto: baseImponible.toFixed(2),
          impuestos: [
            {
              impuesto: {
                codigo: "2", // IVA
                codigoPorcentaje: "4", // 15% IVA
                tarifa: "15.00",
                baseImponible: baseImponible.toFixed(2),
                valor: valorIva.toFixed(2)
              }
            }
          ]
        }
      };
    });

    const facturaPayload = {
      factura: {
        infoTributaria: {
          ruc: rucEmisor
        },
        infoFactura: {
          fechaEmision,
          tipoIdentificacionComprador: cliente.tipoIdentificacion,
          identificacionComprador: cliente.identificacion,
          razonSocialComprador: cliente.razonSocial,
          totalSinImpuestos: totalSinImpuestosAcumulado.toFixed(2),
          importeTotal: importeTotalAcumulado.toFixed(2)
        },
        detalles: detallesFormatted
      }
    };

    try {
      const res = await fetch(`${this.getBaseUrl()}/api/v1/invoice/complete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify(facturaPayload)
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || `HTTP ${res.status}`);
      }

      if (data.success && data.data && data.data.factura) {
        const fact = data.data.factura;
        
        // La API devuelve un estado asíncrono SRI (sri_estado). 
        // Si el estado es RECIBIDA, el PDF se genera automáticamente.
        // Si es PENDIENTE, se procesará en segundos.
        const sriEstado = fact.sri_estado || "PENDIENTE";
        const claveAcceso = fact.clave_acceso;
        
        // Si el proveedor de PDF es local, la ruta del PDF devuelta es algo como: "/uploads/pdfs/factura_...pdf"
        // Construimos la URL completa para el cliente.
        let pdfUrl = "";
        if (fact.sri_estado === "RECIBIDA") {
          pdfUrl = `${this.getBaseUrl()}/api/v1/invoice-pdf/clave/${claveAcceso}`;
        }

        return {
          success: true,
          message: `Factura enviada. Estado SRI: ${sriEstado}`,
          claveAcceso,
          pdfUrl: pdfUrl || undefined
        };
      }

      throw new Error("Respuesta inválida del servidor de facturación");
    } catch (err: any) {
      return { success: false, message: `Error al emitir factura: ${err.message || err}`, error: err.message };
    }
  }
}
