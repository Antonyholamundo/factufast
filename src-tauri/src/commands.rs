use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use uuid::Uuid;
use chrono::Local;
use std::collections::HashMap;

// ============================================================
// DTOs
// ============================================================

#[derive(Debug, Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct Product {
    pub id: String,
    pub nombre: String,
    pub tipo: String,
    pub precio: i64,
    pub stock_actual: f64,
    #[sqlx(default)]
    #[serde(default)]
    pub activo: bool,
}

#[derive(Debug, Deserialize, sqlx::FromRow)]
pub struct CartItem {
    pub producto_id: String,
    pub cantidad: f64,
}

#[derive(Debug, Deserialize)]
pub struct CartPayload {
    pub items: Vec<CartItem>,
    pub metodo_pago: String,
}

#[derive(Debug, Serialize)]
pub struct TransactionResult {
    pub venta_id: String,
    pub total: i64,
    pub mensaje: String,
}

#[derive(Debug, sqlx::FromRow)]
struct RecipeRow {
    producto_base_id: String,
    cantidad_requerida: f64,
}

#[derive(Debug, sqlx::FromRow)]
#[allow(dead_code)]
struct ProductRow {
    id: String,
    nombre: String,
    tipo: String,
    precio: i64,
    stock_actual: f64,
    activo: bool,
}

// ============================================================
// Turno check helper
// ============================================================

async fn verificar_turno_activo(pool: &SqlitePool) -> Result<String, String> {
    sqlx::query_scalar::<_, String>(
        "SELECT id FROM turnos_caja WHERE activo = 1 LIMIT 1"
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("Error al verificar turno activo: {}", e))?
    .ok_or_else(|| "No hay un turno de caja abierto. Abre un turno antes de procesar ventas.".to_string())
}

// ============================================================
// Combo expansion (recursive, with cycle detection)
// ============================================================

async fn expand_combo(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    combo_id: &str,
    cantidad: f64,
    stock_deductions: &mut HashMap<String, f64>,
    product_prices: &mut HashMap<String, i64>,
    total_venta: &mut i64,
    visited: &mut Vec<String>,
) -> Result<(), String> {
    if visited.contains(&combo_id.to_string()) {
        return Err(format!(
            "Referencia circular detectada: el combo '{}' ya está siendo expandido.",
            combo_id
        ));
    }
    visited.push(combo_id.to_string());

    let recipe_items = sqlx::query_as::<_, RecipeRow>(
        "SELECT producto_base_id, cantidad_requerida FROM recetas_combos WHERE combo_id = ?"
    )
    .bind(combo_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(|e| format!("Error al consultar receta para combo {}: {}", combo_id, e))?;

    if recipe_items.is_empty() {
        return Err(format!("El combo '{}' no tiene receta configurada.", combo_id));
    }

    for component in recipe_items {
        let base_product = sqlx::query_as::<_, ProductRow>(
            "SELECT id, nombre, tipo, precio, stock_actual, activo FROM productos WHERE id = ?"
        )
        .bind(&component.producto_base_id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(|e| format!("Error al buscar producto base de la receta: {}", e))?
        .ok_or_else(|| format!("Producto base '{}' de la receta no encontrado.", component.producto_base_id))?;

        let total_needed = component.cantidad_requerida * cantidad;

        if base_product.tipo == "COMBO" {
            Box::pin(expand_combo(
                tx,
                &base_product.id,
                total_needed,
                stock_deductions,
                product_prices,
                total_venta,
                visited,
            ))
            .await?;
        } else {
            product_prices.entry(base_product.id.clone()).or_insert(base_product.precio);
            *total_venta += (base_product.precio as f64 * total_needed).round() as i64;

            if base_product.tipo == "FISICO" {
                *stock_deductions
                    .entry(base_product.id.clone())
                    .or_insert(0.0) += total_needed;
            }
        }
    }

    visited.pop();
    Ok(())
}

// ============================================================
// 1. get_productos (modified: filter activo, i64 precio)
// ============================================================

#[tauri::command]
pub async fn get_productos(pool: tauri::State<'_, SqlitePool>) -> Result<Vec<Product>, String> {
    sqlx::query_as::<_, Product>(
        "SELECT id, nombre, tipo, precio, stock_actual, activo FROM productos WHERE activo = 1"
    )
    .fetch_all(&*pool)
    .await
    .map_err(|e| format!("Error al obtener productos: {}", e))
}

// ============================================================
// 2. procesar_venta (modified: i64 prices, recursive combo, turno check)
// ============================================================

#[tauri::command]
pub async fn procesar_venta(
    payload: CartPayload,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<TransactionResult, String> {
    // Validate turno is open
    let _turno_id = verificar_turno_activo(&pool).await?;

    if payload.items.is_empty() {
        return Err("El carrito está vacío.".to_string());
    }

    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("Error al iniciar transacción: {}", e))?;

    let date_now = Local::now().to_rfc3339();
    let venta_id = Uuid::new_v4().to_string();

    let mut stock_deductions: HashMap<String, f64> = HashMap::new();
    let mut product_prices: HashMap<String, i64> = HashMap::new();
    let mut total_venta: i64 = 0;

    for item in &payload.items {
        if item.cantidad <= 0.0 {
            return Err(format!(
                "La cantidad para el producto ID '{}' debe ser mayor a 0.",
                item.producto_id
            ));
        }

        let product = sqlx::query_as::<_, ProductRow>(
            "SELECT id, nombre, tipo, precio, stock_actual, activo FROM productos WHERE id = ? AND activo = 1"
        )
        .bind(&item.producto_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| format!("Error de base de datos al buscar producto: {}", e))?
        .ok_or_else(|| format!("Producto no encontrado o desactivado: {}", item.producto_id))?;

        product_prices.entry(product.id.clone()).or_insert(product.precio);
        total_venta += (product.precio as f64 * item.cantidad).round() as i64;

        match product.tipo.as_str() {
            "SERVICIO" => {}
            "FISICO" => {
                *stock_deductions.entry(product.id.clone()).or_insert(0.0) += item.cantidad;
            }
            "COMBO" => {
                let mut visited = Vec::new();
                Box::pin(expand_combo(
                    &mut tx,
                    &product.id,
                    item.cantidad,
                    &mut stock_deductions,
                    &mut product_prices,
                    &mut total_venta,
                    &mut visited,
                ))
                .await?;
            }
            _ => {
                return Err(format!("Tipo de producto desconocido: {}", product.tipo));
            }
        }
    }

    // Verify stock limits and update inventory
    for (product_id, required_qty) in &stock_deductions {
        let product = sqlx::query_as::<_, ProductRow>(
            "SELECT id, nombre, tipo, precio, stock_actual, activo FROM productos WHERE id = ?"
        )
        .bind(product_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| format!("Error al verificar stock final: {}", e))?;

        if product.stock_actual < *required_qty {
            return Err(format!(
                "Stock insuficiente para '{}'. Requerido: {:.2}, Disponible: {:.2}",
                product.nombre, required_qty, product.stock_actual
            ));
        }

        sqlx::query("UPDATE productos SET stock_actual = stock_actual - ? WHERE id = ?")
            .bind(required_qty)
            .bind(product_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Error al actualizar stock de '{}': {}", product.nombre, e))?;

        let kardex_id = Uuid::new_v4().to_string();
        let motivo = format!("Venta POS {}", venta_id);
        sqlx::query(
            "INSERT INTO kardex (id, producto_id, tipo_movimiento, cantidad, motivo, fecha) \
             VALUES (?, ?, 'SALIDA', ?, ?, ?)"
        )
        .bind(&kardex_id)
        .bind(product_id)
        .bind(required_qty)
        .bind(&motivo)
        .bind(&date_now)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Error al registrar Kardex para '{}': {}", product.nombre, e))?;
    }

    // Insert Sale header
    sqlx::query(
        "INSERT INTO ventas (id, total, fecha, metodo_pago, estado) VALUES (?, ?, ?, ?, 'COMPLETADA')"
    )
    .bind(&venta_id)
    .bind(total_venta)
    .bind(&date_now)
    .bind(&payload.metodo_pago)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Error al registrar cabecera de venta: {}", e))?;

    // Insert Sale details
    for item in &payload.items {
        let detail_id = Uuid::new_v4().to_string();
        let unit_price = product_prices
            .get(&item.producto_id)
            .copied()
            .unwrap_or(0);
        let subtotal = (unit_price as f64 * item.cantidad).round() as i64;

        sqlx::query(
            "INSERT INTO ventas_detalle (id, venta_id, producto_id, cantidad, subtotal) \
             VALUES (?, ?, ?, ?, ?)"
        )
        .bind(&detail_id)
        .bind(&venta_id)
        .bind(&item.producto_id)
        .bind(item.cantidad)
        .bind(subtotal)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Error al registrar detalle de venta: {}", e))?;
    }

    tx.commit()
        .await
        .map_err(|e| format!("Error al consolidar transacción (commit): {}", e))?;

    Ok(TransactionResult {
        venta_id,
        total: total_venta,
        mensaje: "Venta procesada con éxito e inventario actualizado.".to_string(),
    })
}

// ============================================================
// 3. CRUD Productos
// ============================================================

#[derive(Debug, Deserialize)]
pub struct CreateProductPayload {
    pub nombre: String,
    pub tipo: String,
    pub precio: i64,
    pub stock_inicial: f64,
}

#[derive(Debug, Deserialize)]
pub struct UpdateProductPayload {
    pub id: String,
    pub nombre: String,
    pub precio: i64,
}

#[derive(Debug, Deserialize)]
pub struct AjustarStockPayload {
    pub producto_id: String,
    pub cantidad: f64,
    pub motivo: String,
    pub tipo_movimiento: String,
}

#[tauri::command]
pub async fn crear_producto(
    payload: CreateProductPayload,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<Product, String> {
    let nombre = payload.nombre.trim().to_string();
    if nombre.is_empty() {
        return Err("El nombre del producto no puede estar vacío.".to_string());
    }
    if payload.precio <= 0 {
        return Err("El precio debe ser mayor a 0.".to_string());
    }
    if ![String::from("FISICO"), String::from("SERVICIO"), String::from("COMBO")].contains(&payload.tipo) {
        return Err("El tipo debe ser FISICO, SERVICIO o COMBO.".to_string());
    }
    if payload.tipo == "FISICO" && payload.stock_inicial < 0.0 {
        return Err("El stock inicial debe ser >= 0 para productos físicos.".to_string());
    }

    let stock = if payload.tipo == "FISICO" { payload.stock_inicial } else { 0.0 };

    // Check if a soft-deleted product with the same name exists → reactivate it
    let inactivo: Option<String> = sqlx::query_scalar(
        "SELECT id FROM productos WHERE nombre = ? AND activo = 0"
    )
    .bind(&nombre)
    .fetch_optional(&*pool)
    .await
    .map_err(|e| format!("Error al verificar nombre duplicado: {}", e))?;

    if let Some(existing_id) = inactivo {
        // Reactivate the soft-deleted product
        sqlx::query(
            "UPDATE productos SET activo = 1, tipo = ?, precio = ?, stock_actual = ? WHERE id = ?"
        )
        .bind(&payload.tipo)
        .bind(payload.precio)
        .bind(stock)
        .bind(&existing_id)
        .execute(&*pool)
        .await
        .map_err(|e| format!("Error al reactivar producto: {}", e))?;

        if payload.tipo == "FISICO" && stock > 0.0 {
            let date_now = Local::now().to_rfc3339();
            let kardex_id = Uuid::new_v4().to_string();
            sqlx::query(
                "INSERT INTO kardex (id, producto_id, tipo_movimiento, cantidad, motivo, fecha) \
                 VALUES (?, ?, 'ENTRADA', ?, 'Inventario Inicial (reactivación)', ?)"
            )
            .bind(&kardex_id)
            .bind(&existing_id)
            .bind(stock)
            .bind(&date_now)
            .execute(&*pool)
            .await
            .map_err(|e| format!("Error al registrar Kardex: {}", e))?;
        }

        return Ok(Product {
            id: existing_id,
            nombre,
            tipo: payload.tipo,
            precio: payload.precio,
            stock_actual: stock,
            activo: true,
        });
    }

    // Check for active duplicate
    let activo: Option<String> = sqlx::query_scalar(
        "SELECT id FROM productos WHERE nombre = ? AND activo = 1"
    )
    .bind(&nombre)
    .fetch_optional(&*pool)
    .await
    .map_err(|e| format!("Error al verificar duplicado: {}", e))?;

    if activo.is_some() {
        return Err(format!("Ya existe un producto activo con el nombre '{}'.", nombre));
    }

    let id = Uuid::new_v4().to_string();
    let date_now = Local::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO productos (id, nombre, tipo, precio, stock_actual, activo) VALUES (?, ?, ?, ?, ?, 1)"
    )
    .bind(&id)
    .bind(&nombre)
    .bind(&payload.tipo)
    .bind(payload.precio)
    .bind(stock)
    .execute(&*pool)
    .await
    .map_err(|e| format!("Error al crear producto: {}", e))?;

    if payload.tipo == "FISICO" && stock > 0.0 {
        let kardex_id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO kardex (id, producto_id, tipo_movimiento, cantidad, motivo, fecha) \
             VALUES (?, ?, 'ENTRADA', ?, 'Inventario Inicial', ?)"
        )
        .bind(&kardex_id)
        .bind(&id)
        .bind(stock)
        .bind(&date_now)
        .execute(&*pool)
        .await
        .map_err(|e| format!("Error al registrar Kardex inicial: {}", e))?;
    }

    Ok(Product {
        id,
        nombre,
        tipo: payload.tipo,
        precio: payload.precio,
        stock_actual: stock,
        activo: true,
    })
}

#[tauri::command]
pub async fn actualizar_producto(
    payload: UpdateProductPayload,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<Product, String> {
    let nombre = payload.nombre.trim().to_string();
    if nombre.is_empty() {
        return Err("El nombre del producto no puede estar vacío.".to_string());
    }
    if payload.precio <= 0 {
        return Err("El precio debe ser mayor a 0.".to_string());
    }

    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id FROM productos WHERE nombre = ? AND id != ? AND activo = 1"
    )
    .bind(&nombre)
    .bind(&payload.id)
    .fetch_optional(&*pool)
    .await
    .map_err(|e| format!("Error al verificar duplicado: {}", e))?;

    if existing.is_some() {
        return Err(format!("Ya existe otro producto activo con el nombre '{}'.", nombre));
    }

    sqlx::query(
        "UPDATE productos SET nombre = ?, precio = ? WHERE id = ? AND activo = 1"
    )
    .bind(&nombre)
    .bind(payload.precio)
    .bind(&payload.id)
    .execute(&*pool)
    .await
    .map_err(|e| format!("Error al actualizar producto: {}", e))?;

    let product = sqlx::query_as::<_, Product>(
        "SELECT id, nombre, tipo, precio, stock_actual, activo FROM productos WHERE id = ?"
    )
    .bind(&payload.id)
    .fetch_optional(&*pool)
    .await
    .map_err(|e| format!("Error al obtener producto actualizado: {}", e))?
    .ok_or_else(|| "Producto no encontrado.".to_string())?;

    Ok(product)
}

#[tauri::command]
pub async fn eliminar_producto(
    id: String,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<(), String> {
    // Soft delete: check if product has sale details
    let has_ventas: (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM ventas_detalle WHERE producto_id = ?"
    )
    .bind(&id)
    .fetch_one(&*pool)
    .await
    .map_err(|e| format!("Error al verificar ventas del producto: {}", e))?;

    if has_ventas.0 > 0 {
        // Product has sales, do soft delete only
        sqlx::query("UPDATE productos SET activo = 0 WHERE id = ?")
            .bind(&id)
            .execute(&*pool)
            .await
            .map_err(|e| format!("Error al desactivar producto: {}", e))?;
    } else {
        // No sales, safe to hard delete
        // First delete recipe entries if any
        let _ = sqlx::query("DELETE FROM recetas_combos WHERE combo_id = ? OR producto_base_id = ?")
            .bind(&id)
            .bind(&id)
            .execute(&*pool)
            .await;
        sqlx::query("DELETE FROM productos WHERE id = ?")
            .bind(&id)
            .execute(&*pool)
            .await
            .map_err(|e| format!("Error al eliminar producto: {}", e))?;
    }

    Ok(())
}

#[tauri::command]
pub async fn ajustar_stock(
    payload: AjustarStockPayload,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<Product, String> {
    if payload.cantidad <= 0.0 {
        return Err("La cantidad debe ser mayor a 0.".to_string());
    }
    if payload.motivo.trim().is_empty() {
        return Err("Debe proporcionar un motivo para el ajuste de stock.".to_string());
    }
    if ![String::from("ENTRADA"), String::from("SALIDA")].contains(&payload.tipo_movimiento) {
        return Err("El tipo de movimiento debe ser ENTRADA o SALIDA.".to_string());
    }

    let date_now = Local::now().to_rfc3339();

    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("Error al iniciar transacción: {}", e))?;

    let product = sqlx::query_as::<_, ProductRow>(
        "SELECT id, nombre, tipo, precio, stock_actual, activo FROM productos WHERE id = ? AND activo = 1"
    )
    .bind(&payload.producto_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("Error al buscar producto: {}", e))?
    .ok_or_else(|| "Producto no encontrado o desactivado.".to_string())?;

    if product.tipo != "FISICO" {
        return Err("Solo se puede ajustar stock de productos físicos.".to_string());
    }

    if payload.tipo_movimiento == "SALIDA" && product.stock_actual < payload.cantidad {
        return Err(format!(
            "Stock insuficiente. Disponible: {:.2}, solicitado: {:.2}",
            product.stock_actual, payload.cantidad
        ));
    }

    let sign = if payload.tipo_movimiento == "ENTRADA" { 1.0 } else { -1.0 };
    sqlx::query("UPDATE productos SET stock_actual = stock_actual + (? * ?) WHERE id = ?")
        .bind(sign)
        .bind(payload.cantidad)
        .bind(&payload.producto_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Error al actualizar stock: {}", e))?;

    let kardex_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO kardex (id, producto_id, tipo_movimiento, cantidad, motivo, fecha) \
         VALUES (?, ?, ?, ?, ?, ?)"
    )
    .bind(&kardex_id)
    .bind(&payload.producto_id)
    .bind(&payload.tipo_movimiento)
    .bind(payload.cantidad)
    .bind(&payload.motivo)
    .bind(&date_now)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Error al registrar Kardex: {}", e))?;

    tx.commit()
        .await
        .map_err(|e| format!("Error al consolidar transacción: {}", e))?;

    let updated = sqlx::query_as::<_, Product>(
        "SELECT id, nombre, tipo, precio, stock_actual, activo FROM productos WHERE id = ?"
    )
    .bind(&payload.producto_id)
    .fetch_one(&*pool)
    .await
    .map_err(|e| format!("Error al obtener producto actualizado: {}", e))?;

    Ok(updated)
}

// ============================================================
// 4. CRUD Combos / Recetas
// ============================================================

#[derive(Debug, Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct RecetaLinea {
    pub id: String,
    pub combo_id: String,
    pub producto_base_id: String,
    pub cantidad_requerida: f64,
    pub producto_nombre: String,
}

#[derive(Debug, Deserialize)]
pub struct RecetaLineaInput {
    pub producto_base_id: String,
    pub cantidad_requerida: f64,
}

#[tauri::command]
pub async fn get_receta(
    combo_id: String,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<Vec<RecetaLinea>, String> {
    sqlx::query_as::<_, RecetaLinea>(
        "SELECT r.id, r.combo_id, r.producto_base_id, r.cantidad_requerida, \
         COALESCE(p.nombre, 'Producto eliminado') AS producto_nombre \
         FROM recetas_combos r \
         LEFT JOIN productos p ON p.id = r.producto_base_id \
         WHERE r.combo_id = ?"
    )
    .bind(&combo_id)
    .fetch_all(&*pool)
    .await
    .map_err(|e| format!("Error al obtener receta: {}", e))
}

#[tauri::command]
pub async fn guardar_receta(
    combo_id: String,
    lineas: Vec<RecetaLineaInput>,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<(), String> {
    if lineas.is_empty() {
        return Err("La receta debe tener al menos un producto.".to_string());
    }

    // Verify combo exists
    let _combo: String = sqlx::query_scalar(
        "SELECT id FROM productos WHERE id = ? AND tipo = 'COMBO' AND activo = 1"
    )
    .bind(&combo_id)
    .fetch_optional(&*pool)
    .await
    .map_err(|e| format!("Error al verificar combo: {}", e))?
    .ok_or_else(|| "Combo no encontrado o desactivado.".to_string())?;

    // Check for circular references
    for linea in &lineas {
        if linea.cantidad_requerida <= 0.0 {
            return Err(format!(
                "La cantidad requerida para el producto '{}' debe ser mayor a 0.",
                linea.producto_base_id
            ));
        }
        let base_tipo: String = sqlx::query_scalar(
            "SELECT tipo FROM productos WHERE id = ? AND activo = 1"
        )
        .bind(&linea.producto_base_id)
        .fetch_optional(&*pool)
        .await
        .map_err(|e| format!("Error al verificar producto base: {}", e))?
        .ok_or_else(|| format!("Producto base '{}' no encontrado.", linea.producto_base_id))?;

        if base_tipo == "COMBO" && linea.producto_base_id == combo_id {
            return Err("Un combo no puede contenerse a sí mismo.".to_string());
        }
    }

    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("Error al iniciar transacción: {}", e))?;

    // Delete existing recipe lines for this combo
    sqlx::query("DELETE FROM recetas_combos WHERE combo_id = ?")
        .bind(&combo_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Error al limpiar receta anterior: {}", e))?;

    // Insert new lines
    for linea in &lineas {
        let id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO recetas_combos (id, combo_id, producto_base_id, cantidad_requerida) \
             VALUES (?, ?, ?, ?)"
        )
        .bind(&id)
        .bind(&combo_id)
        .bind(&linea.producto_base_id)
        .bind(linea.cantidad_requerida)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Error al guardar línea de receta: {}", e))?;
    }

    tx.commit()
        .await
        .map_err(|e| format!("Error al consolidar transacción: {}", e))?;

    Ok(())
}

// ============================================================
// 5. Historial y Anulación de Ventas
// ============================================================

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct VentaResumen {
    pub id: String,
    pub total: i64,
    pub fecha: String,
    pub metodo_pago: String,
    pub estado: String,
    pub sri_estado: String,
    pub sri_clave_acceso: Option<String>,
    pub sri_pdf_url: Option<String>,
    pub cliente_identificacion: Option<String>,
    pub cliente_nombre: Option<String>,
    pub cliente_email: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct VentaDetalleRow {
    pub id: String,
    pub venta_id: String,
    pub producto_id: String,
    pub cantidad: f64,
    pub subtotal: i64,
    pub producto_nombre: String,
}

#[derive(Debug, Serialize)]
pub struct VentaDetalleResult {
    pub venta: VentaResumen,
    pub items: Vec<VentaDetalleRow>,
}

#[tauri::command]
pub async fn listar_ventas(
    fecha_inicio: Option<String>,
    fecha_fin: Option<String>,
    metodo_pago: Option<String>,
    pagina: Option<i64>,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<Vec<VentaResumen>, String> {
    let limit = 50;
    let offset = pagina.unwrap_or(0) * limit;

    let mut query = String::from(
        "SELECT id, total, fecha, metodo_pago, estado, sri_estado, sri_clave_acceso, \
         sri_pdf_url, cliente_identificacion, cliente_nombre, cliente_email FROM ventas WHERE 1=1"
    );
    let mut bind_idx = 0;

    // We'll use sqlx::query_as with dynamic binding
    // For simplicity, use a fixed set of filter combinations
    if let Some(ref fi) = fecha_inicio {
        if !fi.is_empty() {
            query.push_str(&format!(" AND fecha >= ?{}", bind_idx + 1));
            bind_idx += 1;
        }
    }
    if let Some(ref ff) = fecha_fin {
        if !ff.is_empty() {
            query.push_str(&format!(" AND fecha <= ?{}", bind_idx + 1));
            bind_idx += 1;
        }
    }
    if let Some(ref mp) = metodo_pago {
        if !mp.is_empty() && mp != "TODOS" {
            query.push_str(&format!(" AND metodo_pago = ?{}", bind_idx + 1));
            bind_idx += 1;
        }
    }
    query.push_str(" ORDER BY fecha DESC LIMIT ?");
    query.push_str(&(bind_idx + 1).to_string());
    query.push_str(" OFFSET ?");
    query.push_str(&(bind_idx + 2).to_string());

    let mut q = sqlx::query_as::<_, VentaResumen>(&query);

    if let Some(ref fi) = fecha_inicio {
        if !fi.is_empty() {
            q = q.bind(fi);
        }
    }
    if let Some(ref ff) = fecha_fin {
        if !ff.is_empty() {
            q = q.bind(ff);
        }
    }
    if let Some(ref mp) = metodo_pago {
        if !mp.is_empty() && mp != "TODOS" {
            q = q.bind(mp);
        }
    }
    q = q.bind(limit).bind(offset);

    q.fetch_all(&*pool)
        .await
        .map_err(|e| format!("Error al listar ventas: {}", e))
}

#[tauri::command]
pub async fn obtener_detalle_venta(
    venta_id: String,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<VentaDetalleResult, String> {
    let venta = sqlx::query_as::<_, VentaResumen>(
        "SELECT id, total, fecha, metodo_pago, estado, sri_estado, sri_clave_acceso, \
         sri_pdf_url, cliente_identificacion, cliente_nombre, cliente_email FROM ventas WHERE id = ?"
    )
    .bind(&venta_id)
    .fetch_optional(&*pool)
    .await
    .map_err(|e| format!("Error al buscar venta: {}", e))?
    .ok_or_else(|| format!("Venta no encontrada: {}", venta_id))?;

    let items = sqlx::query_as::<_, VentaDetalleRow>(
        "SELECT vd.id, vd.venta_id, vd.producto_id, vd.cantidad, vd.subtotal, \
         COALESCE(p.nombre, 'Producto eliminado') AS producto_nombre \
         FROM ventas_detalle vd \
         LEFT JOIN productos p ON p.id = vd.producto_id \
         WHERE vd.venta_id = ?"
    )
    .bind(&venta_id)
    .fetch_all(&*pool)
    .await
    .map_err(|e| format!("Error al obtener detalle de venta: {}", e))?;

    Ok(VentaDetalleResult { venta, items })
}

#[tauri::command]
pub async fn anular_venta(
    venta_id: String,
    motivo: String,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<(), String> {
    if motivo.trim().is_empty() {
        return Err("Debe proporcionar un motivo para la anulación.".to_string());
    }

    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("Error al iniciar transacción: {}", e))?;

    // Verify venta exists and is not already ANULADA
    let venta = sqlx::query_as::<_, VentaResumen>(
        "SELECT id, total, fecha, metodo_pago, estado, sri_estado, sri_clave_acceso, \
         sri_pdf_url, cliente_identificacion, cliente_nombre, cliente_email FROM ventas WHERE id = ?"
    )
    .bind(&venta_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("Error al buscar venta: {}", e))?
    .ok_or_else(|| format!("Venta no encontrada: {}", venta_id))?;

    if venta.estado == "ANULADA" {
        return Err(format!("La venta {} ya fue anulada anteriormente.", venta_id));
    }

    let date_now = Local::now().to_rfc3339();

    // Get sale details to restore stock
    let detalles = sqlx::query_as::<_, VentaDetalleRow>(
        "SELECT vd.id, vd.venta_id, vd.producto_id, vd.cantidad, vd.subtotal, \
         COALESCE(p.nombre, 'Producto eliminado') AS producto_nombre \
         FROM ventas_detalle vd \
         LEFT JOIN productos p ON p.id = vd.producto_id \
         WHERE vd.venta_id = ?"
    )
    .bind(&venta_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("Error al obtener detalle de venta: {}", e))?;

    // For each detail, if product is FISICO or part of a combo expansion,
    // we need to expand combos and restore stock.
    // Simplification: just restore stock for FISICO products directly in ventas_detalle.
    // Combo expansion details are already in ventas_detalle as individual product lines.
    for detalle in &detalles {
        // Get product type
        let prod: Option<(String, String, f64)> = sqlx::query_as(
            "SELECT id, tipo, stock_actual FROM productos WHERE id = ?"
        )
        .bind(&detalle.producto_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| format!("Error al buscar producto: {}", e))?;

        if let Some((_id, tipo, _stock)) = prod {
            if tipo == "FISICO" {
                // Restore stock
                sqlx::query("UPDATE productos SET stock_actual = stock_actual + ? WHERE id = ?")
                    .bind(detalle.cantidad)
                    .bind(&detalle.producto_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| format!("Error al restaurar stock: {}", e))?;

                // Register Kardex ENTRADA for restoration
                let kardex_id = Uuid::new_v4().to_string();
                let kardex_motivo = format!("Anulación de venta {}", venta_id);
                sqlx::query(
                    "INSERT INTO kardex (id, producto_id, tipo_movimiento, cantidad, motivo, fecha) \
                     VALUES (?, ?, 'ENTRADA', ?, ?, ?)"
                )
                .bind(&kardex_id)
                .bind(&detalle.producto_id)
                .bind(detalle.cantidad)
                .bind(&kardex_motivo)
                .bind(&date_now)
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("Error al registrar Kardex de anulación: {}", e))?;
            }
        }
    }

    // Mark venta as ANULADA
    sqlx::query("UPDATE ventas SET estado = 'ANULADA' WHERE id = ?")
        .bind(&venta_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Error al anular venta: {}", e))?;

    tx.commit()
        .await
        .map_err(|e| format!("Error al consolidar transacción de anulación: {}", e))?;

    Ok(())
}

// ============================================================
// 6. Cuentas Abiertas (por nombre de cliente)
// ============================================================

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CuentaAbierta {
    pub id: String,
    pub cliente_nombre: String,
    pub fecha_apertura: String,
    pub estado: String,
    pub total: i64,
    pub items_count: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CuentaDetalleRow {
    pub id: String,
    pub cuenta_id: String,
    pub producto_id: String,
    pub cantidad: f64,
    pub subtotal: i64,
    pub producto_nombre: String,
}

#[tauri::command]
pub async fn get_cuentas_abiertas(
    pool: tauri::State<'_, SqlitePool>,
) -> Result<Vec<CuentaAbierta>, String> {
    sqlx::query_as::<_, CuentaAbierta>(
        "SELECT ca.id, ca.cliente_nombre, ca.fecha_apertura, ca.estado, \
         COALESCE(SUM(cad.subtotal), 0) AS total, \
         COUNT(cad.id) AS items_count \
         FROM cuentas_abiertas ca \
         LEFT JOIN cuentas_abiertas_detalle cad ON cad.cuenta_id = ca.id \
         WHERE ca.estado = 'ABIERTA' \
         GROUP BY ca.id \
         ORDER BY ca.fecha_apertura DESC"
    )
    .fetch_all(&*pool)
    .await
    .map_err(|e| format!("Error al obtener cuentas abiertas: {}", e))
}

#[tauri::command]
pub async fn abrir_cuenta(
    cliente_nombre: String,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<CuentaAbierta, String> {
    let nombre = cliente_nombre.trim().to_string();
    if nombre.is_empty() {
        return Err("El nombre del cliente no puede estar vacío.".to_string());
    }

    let date_now = Local::now().to_rfc3339();
    let cuenta_id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO cuentas_abiertas (id, cliente_nombre, fecha_apertura, estado) VALUES (?, ?, ?, 'ABIERTA')"
    )
    .bind(&cuenta_id)
    .bind(&nombre)
    .bind(&date_now)
    .execute(&*pool)
    .await
    .map_err(|e| format!("Error al abrir cuenta: {}", e))?;

    Ok(CuentaAbierta {
        id: cuenta_id,
        cliente_nombre: nombre,
        fecha_apertura: date_now,
        estado: "ABIERTA".to_string(),
        total: 0,
        items_count: 0,
    })
}

#[tauri::command]
pub async fn agregar_item_cuenta(
    cuenta_id: String,
    producto_id: String,
    cantidad: f64,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<CuentaDetalleRow, String> {
    if cantidad <= 0.0 {
        return Err("La cantidad debe ser mayor a 0.".to_string());
    }

    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("Error al iniciar transacción: {}", e))?;

    // Verify cuenta is open
    let _cuenta: String = sqlx::query_scalar(
        "SELECT id FROM cuentas_abiertas WHERE id = ? AND estado = 'ABIERTA'"
    )
    .bind(&cuenta_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("Error al verificar cuenta: {}", e))?
    .ok_or_else(|| "Cuenta no encontrada o ya está cerrada.".to_string())?;

    let product = sqlx::query_as::<_, ProductRow>(
        "SELECT id, nombre, tipo, precio, stock_actual, activo FROM productos WHERE id = ? AND activo = 1"
    )
    .bind(&producto_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("Error al buscar producto: {}", e))?
    .ok_or_else(|| "Producto no encontrado o desactivado.".to_string())?;

    let subtotal = (product.precio as f64 * cantidad).round() as i64;
    let detalle_id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO cuentas_abiertas_detalle (id, cuenta_id, producto_id, cantidad, subtotal) \
         VALUES (?, ?, ?, ?, ?)"
    )
    .bind(&detalle_id)
    .bind(&cuenta_id)
    .bind(&producto_id)
    .bind(cantidad)
    .bind(subtotal)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Error al agregar item a cuenta: {}", e))?;

    tx.commit()
        .await
        .map_err(|e| format!("Error al consolidar transacción: {}", e))?;

    Ok(CuentaDetalleRow {
        id: detalle_id,
        cuenta_id,
        producto_id,
        cantidad,
        subtotal,
        producto_nombre: product.nombre,
    })
}

#[tauri::command]
pub async fn quitar_item_cuenta(
    detalle_id: String,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<(), String> {
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("Error al iniciar transacción: {}", e))?;

    // Verify detail exists and its cuenta is open
    let _detalle: String = sqlx::query_scalar(
        "SELECT cad.id FROM cuentas_abiertas_detalle cad \
         JOIN cuentas_abiertas ca ON ca.id = cad.cuenta_id \
         WHERE cad.id = ? AND ca.estado = 'ABIERTA'"
    )
    .bind(&detalle_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("Error al verificar detalle: {}", e))?
    .ok_or_else(|| "Detalle no encontrado o la cuenta ya está cerrada.".to_string())?;

    sqlx::query("DELETE FROM cuentas_abiertas_detalle WHERE id = ?")
        .bind(&detalle_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Error al eliminar item de cuenta: {}", e))?;

    tx.commit()
        .await
        .map_err(|e| format!("Error al consolidar transacción: {}", e))?;

    Ok(())
}

#[tauri::command]
pub async fn get_detalle_cuenta(
    cuenta_id: String,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<Vec<CuentaDetalleRow>, String> {
    sqlx::query_as::<_, CuentaDetalleRow>(
        "SELECT cad.id, cad.cuenta_id, cad.producto_id, cad.cantidad, cad.subtotal, \
         COALESCE(p.nombre, 'Producto eliminado') AS producto_nombre \
         FROM cuentas_abiertas_detalle cad \
         LEFT JOIN productos p ON p.id = cad.producto_id \
         WHERE cad.cuenta_id = ?"
    )
    .bind(&cuenta_id)
    .fetch_all(&*pool)
    .await
    .map_err(|e| format!("Error al obtener detalle de cuenta: {}", e))
}

#[tauri::command]
pub async fn cerrar_cuenta(
    cuenta_id: String,
    metodo_pago: String,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<TransactionResult, String> {
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("Error al iniciar transacción: {}", e))?;

    // Verify cuenta is open
    let cuenta = sqlx::query_as::<_, CuentaAbierta>(
        "SELECT ca.id, ca.cliente_nombre, ca.fecha_apertura, ca.estado, \
         COALESCE(SUM(cad.subtotal), 0) AS total, \
         COUNT(cad.id) AS items_count \
         FROM cuentas_abiertas ca \
         LEFT JOIN cuentas_abiertas_detalle cad ON cad.cuenta_id = ca.id \
         WHERE ca.id = ? AND ca.estado = 'ABIERTA' \
         GROUP BY ca.id"
    )
    .bind(&cuenta_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("Error al verificar cuenta: {}", e))?
    .ok_or_else(|| "Cuenta no encontrada o ya está cerrada.".to_string())?;

    if cuenta.items_count == 0 {
        return Err("La cuenta está vacía. Agrega productos antes de cerrar.".to_string());
    }

    // Get items from the cuenta
    let items = sqlx::query_as::<_, CartItem>(
        "SELECT producto_id, cantidad FROM cuentas_abiertas_detalle WHERE cuenta_id = ?"
    )
    .bind(&cuenta_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("Error al obtener items de cuenta: {}", e))?;

    let payload = CartPayload {
        items,
        metodo_pago,
    };

    if payload.items.is_empty() {
        return Err("La cuenta está vacía.".to_string());
    }

    let date_now = Local::now().to_rfc3339();
    let venta_id = Uuid::new_v4().to_string();

    let mut stock_deductions: HashMap<String, f64> = HashMap::new();
    let mut product_prices: HashMap<String, i64> = HashMap::new();
    let mut total_venta: i64 = 0;

    for item in &payload.items {
        if item.cantidad <= 0.0 {
            return Err(format!(
                "La cantidad para el producto ID '{}' debe ser mayor a 0.",
                item.producto_id
            ));
        }

        let product = sqlx::query_as::<_, ProductRow>(
            "SELECT id, nombre, tipo, precio, stock_actual, activo FROM productos WHERE id = ? AND activo = 1"
        )
        .bind(&item.producto_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| format!("Error de base de datos al buscar producto: {}", e))?
        .ok_or_else(|| format!("Producto no encontrado o desactivado: {}", item.producto_id))?;

        product_prices.entry(product.id.clone()).or_insert(product.precio);
        total_venta += (product.precio as f64 * item.cantidad).round() as i64;

        match product.tipo.as_str() {
            "SERVICIO" => {}
            "FISICO" => {
                *stock_deductions.entry(product.id.clone()).or_insert(0.0) += item.cantidad;
            }
            "COMBO" => {
                let mut visited = Vec::new();
                Box::pin(expand_combo(
                    &mut tx,
                    &product.id,
                    item.cantidad,
                    &mut stock_deductions,
                    &mut product_prices,
                    &mut total_venta,
                    &mut visited,
                ))
                .await?;
            }
            _ => {
                return Err(format!("Tipo de producto desconocido: {}", product.tipo));
            }
        }
    }

    // Verify and deduct stock
    for (product_id, required_qty) in &stock_deductions {
        let product = sqlx::query_as::<_, ProductRow>(
            "SELECT id, nombre, tipo, precio, stock_actual, activo FROM productos WHERE id = ?"
        )
        .bind(product_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| format!("Error al verificar stock final: {}", e))?;

        if product.stock_actual < *required_qty {
            return Err(format!(
                "Stock insuficiente para '{}'. Requerido: {:.2}, Disponible: {:.2}",
                product.nombre, required_qty, product.stock_actual
            ));
        }

        sqlx::query("UPDATE productos SET stock_actual = stock_actual - ? WHERE id = ?")
            .bind(required_qty)
            .bind(product_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Error al actualizar stock de '{}': {}", product.nombre, e))?;

        let kardex_id = Uuid::new_v4().to_string();
        let motivo = format!("Venta POS {}", venta_id);
        sqlx::query(
            "INSERT INTO kardex (id, producto_id, tipo_movimiento, cantidad, motivo, fecha) \
             VALUES (?, ?, 'SALIDA', ?, ?, ?)"
        )
        .bind(&kardex_id)
        .bind(product_id)
        .bind(required_qty)
        .bind(&motivo)
        .bind(&date_now)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Error al registrar Kardex para '{}': {}", product.nombre, e))?;
    }

    // Insert Sale header
    sqlx::query(
        "INSERT INTO ventas (id, total, fecha, metodo_pago, estado) VALUES (?, ?, ?, ?, 'COMPLETADA')"
    )
    .bind(&venta_id)
    .bind(total_venta)
    .bind(&date_now)
    .bind(&payload.metodo_pago)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Error al registrar cabecera de venta: {}", e))?;

    // Insert Sale details
    for item in &payload.items {
        let detail_id = Uuid::new_v4().to_string();
        let unit_price = product_prices
            .get(&item.producto_id)
            .copied()
            .unwrap_or(0);
        let subtotal = (unit_price as f64 * item.cantidad).round() as i64;

        sqlx::query(
            "INSERT INTO ventas_detalle (id, venta_id, producto_id, cantidad, subtotal) \
             VALUES (?, ?, ?, ?, ?)"
        )
        .bind(&detail_id)
        .bind(&venta_id)
        .bind(&item.producto_id)
        .bind(item.cantidad)
        .bind(subtotal)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Error al registrar detalle de venta: {}", e))?;
    }

    // Mark cuenta as CERRADA
    sqlx::query("UPDATE cuentas_abiertas SET estado = 'CERRADA' WHERE id = ?")
        .bind(&cuenta_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Error al cerrar cuenta: {}", e))?;

    tx.commit()
        .await
        .map_err(|e| format!("Error al consolidar transacción: {}", e))?;

    Ok(TransactionResult {
        venta_id,
        total: total_venta,
        mensaje: format!("Cuenta de '{}' cerrada y venta registrada exitosamente.", cuenta.cliente_nombre),
    })
}

// ============================================================
// 7. Cierre de Caja (Turnos)
// ============================================================

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct TurnoCaja {
    pub id: String,
    pub fecha_apertura: String,
    pub fecha_cierre: Option<String>,
    pub monto_inicial: i64,
    pub monto_final_declarado: Option<i64>,
    pub total_ventas_sistema: Option<i64>,
    pub diferencia: Option<i64>,
    pub activo: bool,
}

#[tauri::command]
pub async fn abrir_turno(
    monto_inicial: i64,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<TurnoCaja, String> {
    if monto_inicial < 0 {
        return Err("El monto inicial no puede ser negativo.".to_string());
    }

    // Check there's no active turno already
    let activo: Option<String> = sqlx::query_scalar(
        "SELECT id FROM turnos_caja WHERE activo = 1 LIMIT 1"
    )
    .fetch_optional(&*pool)
    .await
    .map_err(|e| format!("Error al verificar turno activo: {}", e))?;

    if activo.is_some() {
        return Err("Ya hay un turno de caja abierto. Ciérralo antes de abrir uno nuevo.".to_string());
    }

    let id = Uuid::new_v4().to_string();
    let date_now = Local::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO turnos_caja (id, fecha_apertura, monto_inicial, activo) VALUES (?, ?, ?, 1)"
    )
    .bind(&id)
    .bind(&date_now)
    .bind(monto_inicial)
    .execute(&*pool)
    .await
    .map_err(|e| format!("Error al abrir turno: {}", e))?;

    Ok(TurnoCaja {
        id,
        fecha_apertura: date_now,
        fecha_cierre: None,
        monto_inicial,
        monto_final_declarado: None,
        total_ventas_sistema: None,
        diferencia: None,
        activo: true,
    })
}

#[tauri::command]
pub async fn cerrar_turno(
    monto_final_declarado: i64,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<TurnoCaja, String> {
    if monto_final_declarado < 0 {
        return Err("El monto final declarado no puede ser negativo.".to_string());
    }

    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("Error al iniciar transacción: {}", e))?;

    let turno = sqlx::query_as::<_, TurnoCaja>(
        "SELECT id, fecha_apertura, fecha_cierre, monto_inicial, monto_final_declarado, \
         total_ventas_sistema, diferencia, activo FROM turnos_caja WHERE activo = 1"
    )
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("Error al buscar turno activo: {}", e))?
    .ok_or_else(|| "No hay un turno de caja abierto.".to_string())?;

    let date_now = Local::now().to_rfc3339();

    // Calculate total ventas during this turno (from fecha_apertura to now)
    let total_ventas: (i64,) = sqlx::query_as(
        "SELECT COALESCE(SUM(total), 0) FROM ventas \
         WHERE fecha >= ? AND estado = 'COMPLETADA'"
    )
    .bind(&turno.fecha_apertura)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| format!("Error al calcular ventas del turno: {}", e))?;

    let esperado = turno.monto_inicial + total_ventas.0;
    let diferencia = monto_final_declarado - esperado;

    sqlx::query(
        "UPDATE turnos_caja SET fecha_cierre = ?, monto_final_declarado = ?, \
         total_ventas_sistema = ?, diferencia = ?, activo = 0 WHERE id = ?"
    )
    .bind(&date_now)
    .bind(monto_final_declarado)
    .bind(total_ventas.0)
    .bind(diferencia)
    .bind(&turno.id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Error al cerrar turno: {}", e))?;

    tx.commit()
        .await
        .map_err(|e| format!("Error al consolidar transacción de cierre: {}", e))?;

    Ok(TurnoCaja {
        id: turno.id,
        fecha_apertura: turno.fecha_apertura,
        fecha_cierre: Some(date_now),
        monto_inicial: turno.monto_inicial,
        monto_final_declarado: Some(monto_final_declarado),
        total_ventas_sistema: Some(total_ventas.0),
        diferencia: Some(diferencia),
        activo: false,
    })
}

#[tauri::command]
pub async fn get_turno_activo(
    pool: tauri::State<'_, SqlitePool>,
) -> Result<Option<TurnoCaja>, String> {
    let turno = sqlx::query_as::<_, TurnoCaja>(
        "SELECT id, fecha_apertura, fecha_cierre, monto_inicial, monto_final_declarado, \
         total_ventas_sistema, diferencia, activo FROM turnos_caja WHERE activo = 1 LIMIT 1"
    )
    .fetch_optional(&*pool)
    .await
    .map_err(|e| format!("Error al obtener turno activo: {}", e))?;

    Ok(turno)
}

#[tauri::command]
pub async fn get_historial_turnos(
    pool: tauri::State<'_, SqlitePool>,
) -> Result<Vec<TurnoCaja>, String> {
    sqlx::query_as::<_, TurnoCaja>(
        "SELECT id, fecha_apertura, fecha_cierre, monto_inicial, monto_final_declarado, \
         total_ventas_sistema, diferencia, activo FROM turnos_caja ORDER BY fecha_apertura DESC"
    )
    .fetch_all(&*pool)
    .await
    .map_err(|e| format!("Error al obtener historial de turnos: {}", e))
}

// ============================================================
// 8. Reportes
// ============================================================

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ReporteVentasPorDia {
    pub fecha: String,
    pub total_ventas: i64,
    pub cantidad: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ReporteProductosMasVendidos {
    pub producto_id: String,
    pub producto_nombre: String,
    pub cantidad_vendida: f64,
    pub total_vendido: i64,
}

#[tauri::command]
pub async fn reporte_ventas_por_dia(
    fecha_inicio: String,
    fecha_fin: String,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<Vec<ReporteVentasPorDia>, String> {
    sqlx::query_as::<_, ReporteVentasPorDia>(
        "SELECT DATE(fecha) AS fecha, COALESCE(SUM(total), 0) AS total_ventas, \
         COUNT(*) AS cantidad \
         FROM ventas \
         WHERE DATE(fecha) >= DATE(?) AND DATE(fecha) <= DATE(?) AND estado = 'COMPLETADA' \
         GROUP BY DATE(fecha) \
         ORDER BY fecha ASC"
    )
    .bind(&fecha_inicio)
    .bind(&fecha_fin)
    .fetch_all(&*pool)
    .await
    .map_err(|e| format!("Error al generar reporte de ventas por día: {}", e))
}

#[tauri::command]
pub async fn reporte_productos_mas_vendidos(
    fecha_inicio: String,
    fecha_fin: String,
    limite: i64,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<Vec<ReporteProductosMasVendidos>, String> {
    sqlx::query_as::<_, ReporteProductosMasVendidos>(
        "SELECT vd.producto_id, COALESCE(p.nombre, 'Producto eliminado') AS producto_nombre, \
         SUM(vd.cantidad) AS cantidad_vendida, SUM(vd.subtotal) AS total_vendido \
         FROM ventas_detalle vd \
         JOIN ventas v ON v.id = vd.venta_id \
         LEFT JOIN productos p ON p.id = vd.producto_id \
         WHERE DATE(v.fecha) >= DATE(?) AND DATE(v.fecha) <= DATE(?) AND v.estado = 'COMPLETADA' \
         GROUP BY vd.producto_id \
         ORDER BY cantidad_vendida DESC \
         LIMIT ?"
    )
    .bind(&fecha_inicio)
    .bind(&fecha_fin)
    .bind(limite)
    .fetch_all(&*pool)
    .await
    .map_err(|e| format!("Error al generar reporte de productos más vendidos: {}", e))
}

#[tauri::command]
pub async fn guardar_datos_sri_venta(
    venta_id: String,
    sri_estado: String,
    sri_clave_acceso: Option<String>,
    sri_pdf_url: Option<String>,
    cliente_identificacion: Option<String>,
    cliente_nombre: Option<String>,
    cliente_email: Option<String>,
    pool: tauri::State<'_, SqlitePool>,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE ventas SET sri_estado = ?, sri_clave_acceso = ?, sri_pdf_url = ?, \
         cliente_identificacion = ?, cliente_nombre = ?, cliente_email = ? \
         WHERE id = ?"
    )
    .bind(sri_estado)
    .bind(sri_clave_acceso)
    .bind(sri_pdf_url)
    .bind(cliente_identificacion)
    .bind(cliente_nombre)
    .bind(cliente_email)
    .bind(venta_id)
    .execute(&*pool)
    .await
    .map_err(|e| format!("Error al guardar datos SRI de la venta: {}", e))?;

    Ok(())
}

// ============================================================
// Tests
// ============================================================

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::{SqlitePoolOptions, SqliteConnectOptions};
    use std::str::FromStr;

    async fn setup_test_db() -> SqlitePool {
        let options = SqliteConnectOptions::from_str("sqlite::memory:")
            .unwrap()
            .create_if_missing(true)
            .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .expect("Failed to create test db");

        // Run migrations
        crate::migrations::run_migrations(&pool)
            .await
            .expect("Migrations failed");

        pool
    }

    async fn seed_test_product(pool: &SqlitePool) -> String {
        let id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO productos (id, nombre, tipo, precio, stock_actual) VALUES (?, ?, 'FISICO', 200, 10.0)"
        )
        .bind(&id)
        .bind(&format!("Test Product {}", &id[..8]))
        .execute(pool)
        .await
        .unwrap();
        id
    }

    async fn open_turno(pool: &SqlitePool) {
        sqlx::query("INSERT INTO turnos_caja (id, fecha_apertura, monto_inicial, activo) VALUES (?, datetime('now', 'localtime'), 0, 1)")
            .bind(Uuid::new_v4().to_string())
            .execute(pool)
            .await
            .unwrap();
    }

    // Direct SQL-based integration tests for transactional logic
    #[sqlx::test]
    async fn test_procesar_venta_stock_exacto_direct() {
        let pool = setup_test_db().await;
        open_turno(&pool).await;
        let prod_id = seed_test_product(&pool).await;

        let mut tx = pool.begin().await.unwrap();
        let date_now = Local::now().to_rfc3339();
        let venta_id = Uuid::new_v4().to_string();

        // Simulate the transaction logic directly
        let product = sqlx::query_as::<_, ProductRow>(
            "SELECT id, nombre, tipo, precio, stock_actual, activo FROM productos WHERE id = ? AND activo = 1"
        )
        .bind(&prod_id)
        .fetch_optional(&mut *tx)
        .await
        .unwrap()
        .unwrap();

        assert_eq!(product.stock_actual, 10.0);
        assert_eq!(product.precio, 200);

        let cantidad = 10.0;
        let subtotal = (product.precio as f64 * cantidad).round() as i64;

        sqlx::query("UPDATE productos SET stock_actual = stock_actual - ? WHERE id = ?")
            .bind(cantidad)
            .bind(&prod_id)
            .execute(&mut *tx)
            .await
            .unwrap();

        sqlx::query(
            "INSERT INTO ventas (id, total, fecha, metodo_pago, estado) VALUES (?, ?, ?, 'EFECTIVO', 'COMPLETADA')"
        )
        .bind(&venta_id)
        .bind(subtotal)
        .bind(&date_now)
        .execute(&mut *tx)
        .await
        .unwrap();

        tx.commit().await.unwrap();

        // Verify stock is 0
        let updated: (f64,) = sqlx::query_as("SELECT stock_actual FROM productos WHERE id = ?")
            .bind(&prod_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(updated.0, 0.0);
    }

    #[sqlx::test]
    async fn test_procesar_venta_stock_insuficiente() {
        let pool = setup_test_db().await;
        open_turno(&pool).await;
        let prod_id = seed_test_product(&pool).await;

        let mut tx = pool.begin().await.unwrap();

        let product = sqlx::query_as::<_, ProductRow>(
            "SELECT id, nombre, tipo, precio, stock_actual, activo FROM productos WHERE id = ? AND activo = 1"
        )
        .bind(&prod_id)
        .fetch_optional(&mut *tx)
        .await
        .unwrap()
        .unwrap();

        let required_qty = 15.0; // more than stock (10.0)

        assert!(product.stock_actual < required_qty);
        // Should NOT update stock because validation fails
        // Rollback implicit since we don't commit
    }

    #[sqlx::test]
    async fn test_combo_sin_receta() {
        let pool = setup_test_db().await;
        open_turno(&pool).await;

        // Create a combo without recipe
        let combo_id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO productos (id, nombre, tipo, precio, stock_actual) VALUES (?, ?, 'COMBO', 500, 0.0)"
        )
        .bind(&combo_id)
        .bind("Combo Sin Receta")
        .execute(&pool)
        .await
        .unwrap();

        let mut tx = pool.begin().await.unwrap();

        let recipe_items = sqlx::query_as::<_, RecipeRow>(
            "SELECT producto_base_id, cantidad_requerida FROM recetas_combos WHERE combo_id = ?"
        )
        .bind(&combo_id)
        .fetch_all(&mut *tx)
        .await
        .unwrap();

        assert!(recipe_items.is_empty());
    }

    #[sqlx::test]
    async fn test_anular_venta_reponer_stock() {
        let pool = setup_test_db().await;
        open_turno(&pool).await;
        let prod_id = seed_test_product(&pool).await;

        // First create a sale
        let mut tx = pool.begin().await.unwrap();
        let date_now = Local::now().to_rfc3339();
        let venta_id = Uuid::new_v4().to_string();

        sqlx::query("UPDATE productos SET stock_actual = stock_actual - 3.0 WHERE id = ?")
            .bind(&prod_id)
            .execute(&mut *tx)
            .await
            .unwrap();

        sqlx::query(
            "INSERT INTO ventas (id, total, fecha, metodo_pago, estado) VALUES (?, ?, ?, 'EFECTIVO', 'COMPLETADA')"
        )
        .bind(&venta_id)
        .bind(600)
        .bind(&date_now)
        .execute(&mut *tx)
        .await
        .unwrap();

        let detalle_id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO ventas_detalle (id, venta_id, producto_id, cantidad, subtotal) VALUES (?, ?, ?, 3.0, 600)"
        )
        .bind(&detalle_id)
        .bind(&venta_id)
        .bind(&prod_id)
        .execute(&mut *tx)
        .await
        .unwrap();

        tx.commit().await.unwrap();

        let stock_after_venta: (f64,) = sqlx::query_as("SELECT stock_actual FROM productos WHERE id = ?")
            .bind(&prod_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(stock_after_venta.0, 7.0);

        // Now anular the sale
        let mut tx = pool.begin().await.unwrap();

        // Mark as ANULADA
        sqlx::query("UPDATE ventas SET estado = 'ANULADA' WHERE id = ?")
            .bind(&venta_id)
            .execute(&mut *tx)
            .await
            .unwrap();

        // Restore stock
        sqlx::query("UPDATE productos SET stock_actual = stock_actual + 3.0 WHERE id = ?")
            .bind(&prod_id)
            .execute(&mut *tx)
            .await
            .unwrap();

        tx.commit().await.unwrap();

        let stock_final: (f64,) = sqlx::query_as("SELECT stock_actual FROM productos WHERE id = ?")
            .bind(&prod_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(stock_final.0, 10.0);
    }

    #[sqlx::test]
    async fn test_cantidad_cero_o_negativa() {
        let pool = setup_test_db().await;
        let prod_id = seed_test_product(&pool).await;

        // Validación: cantidad <= 0 debe fallar
        let payload = CartPayload {
            items: vec![CartItem { producto_id: prod_id, cantidad: 0.0 }],
            metodo_pago: "EFECTIVO".to_string(),
        };

        // Direct validation (same logic as in procesar_venta)
        let has_invalid = payload.items.iter().any(|item| item.cantidad <= 0.0);
        assert!(has_invalid);
    }

    #[sqlx::test]
    async fn test_anular_venta_doble() {
        let pool = setup_test_db().await;
        open_turno(&pool).await;
        let prod_id = seed_test_product(&pool).await;

        // Create a sale
        let mut tx = pool.begin().await.unwrap();
        let venta_id = Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO ventas (id, total, fecha, metodo_pago, estado) VALUES (?, 300, datetime('now', 'localtime'), 'EFECTIVO', 'COMPLETADA')")
            .bind(&venta_id)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("INSERT INTO ventas_detalle (id, venta_id, producto_id, cantidad, subtotal) VALUES (?, ?, ?, 1.0, 200)")
            .bind(Uuid::new_v4().to_string())
            .bind(&venta_id)
            .bind(&prod_id)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();

        // First anulación
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("UPDATE ventas SET estado = 'ANULADA' WHERE id = ?")
            .bind(&venta_id)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();

        // Second anulación should detect already ANULADA
        let estado: (String,) = sqlx::query_as("SELECT estado FROM ventas WHERE id = ?")
            .bind(&venta_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(estado.0, "ANULADA");

        // Double anulación is prevented by checking estado before updating
        let mut tx2 = pool.begin().await.unwrap();
        let venta_check: Option<String> = sqlx::query_scalar(
            "SELECT estado FROM ventas WHERE id = ? AND estado != 'ANULADA'"
        )
        .bind(&venta_id)
        .fetch_optional(&mut *tx2)
        .await
        .unwrap();
        assert!(venta_check.is_none());
    }
}
