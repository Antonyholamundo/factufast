mod db;
mod migrations;
mod commands;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_handle = app.handle().clone();

            let pool = tauri::async_runtime::block_on(async {
                db::init_db(&app_handle).await
            }).expect("No se pudo inicializar la base de datos SQLite");

            app.manage(pool);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Productos
            commands::get_productos,
            commands::crear_producto,
            commands::actualizar_producto,
            commands::eliminar_producto,
            commands::ajustar_stock,
            // Combos / Recetas (backend se mantiene)
            commands::get_receta,
            commands::guardar_receta,
            // POS: Venta directa
            commands::procesar_venta,
            // Cuentas abiertas (por cliente)
            commands::get_cuentas_abiertas,
            commands::abrir_cuenta,
            commands::agregar_item_cuenta,
            commands::quitar_item_cuenta,
            commands::get_detalle_cuenta,
            commands::cerrar_cuenta,
            // Historial / Anulación
            commands::listar_ventas,
            commands::obtener_detalle_venta,
            commands::anular_venta,
            // Caja / Turnos
            commands::abrir_turno,
            commands::cerrar_turno,
            commands::get_turno_activo,
            commands::get_historial_turnos,
            // Reportes (backend se mantiene)
            commands::reporte_ventas_por_dia,
            commands::reporte_productos_mas_vendidos,
            // SRI Integración
            commands::guardar_datos_sri_venta,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
