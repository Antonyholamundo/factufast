use sqlx::sqlite::SqlitePool;

pub async fn run_migrations(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    // 1. Iniciar la transacción para la estructura base
    let mut tx = pool.begin().await?;

    // TABLES (CREATE IF NOT EXISTS)
    // Nota: Agregamos 'activo' directamente aquí. Si la BD es nueva, nace perfecta.
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS productos (
            id TEXT PRIMARY KEY,
            nombre TEXT NOT NULL,
            tipo TEXT NOT NULL,
            precio INTEGER NOT NULL,
            stock_actual REAL NOT NULL,
            activo INTEGER NOT NULL DEFAULT 1
        );
        "#,
    )
    .execute(&mut *tx)
    .await?;

    // MIGRATION ALTER: Solo para bases de datos heredadas que no tenían 'activo'
    let has_activo: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('productos') WHERE name = 'activo'",
    )
    .fetch_one(&mut *tx)
    .await?;

    if has_activo == 0 {
        sqlx::query("ALTER TABLE productos ADD COLUMN activo INTEGER NOT NULL DEFAULT 1")
            .execute(&mut *tx)
            .await?;
    }

    // Asegurar otras tablas heredadas
    let has_estado: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('ventas') WHERE name = 'estado'",
    )
    .fetch_one(&mut *tx)
    .await?;

    if has_estado == 0 {
        sqlx::query("ALTER TABLE ventas ADD COLUMN estado TEXT NOT NULL DEFAULT 'COMPLETADA'")
            .execute(&mut *tx)
            .await?;
    }

    // SRI integrations columns migration
    let has_sri_estado: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('ventas') WHERE name = 'sri_estado'",
    )
    .fetch_one(&mut *tx)
    .await?;
    if has_sri_estado == 0 {
        sqlx::query("ALTER TABLE ventas ADD COLUMN sri_estado TEXT NOT NULL DEFAULT 'NO_ENVIADO'")
            .execute(&mut *tx)
            .await?;
    }

    let has_sri_clave_acceso: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('ventas') WHERE name = 'sri_clave_acceso'",
    )
    .fetch_one(&mut *tx)
    .await?;
    if has_sri_clave_acceso == 0 {
        sqlx::query("ALTER TABLE ventas ADD COLUMN sri_clave_acceso TEXT")
            .execute(&mut *tx)
            .await?;
    }

    let has_sri_pdf_url: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('ventas') WHERE name = 'sri_pdf_url'",
    )
    .fetch_one(&mut *tx)
    .await?;
    if has_sri_pdf_url == 0 {
        sqlx::query("ALTER TABLE ventas ADD COLUMN sri_pdf_url TEXT")
            .execute(&mut *tx)
            .await?;
    }

    let has_cliente_identificacion: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('ventas') WHERE name = 'cliente_identificacion'",
    )
    .fetch_one(&mut *tx)
    .await?;
    if has_cliente_identificacion == 0 {
        sqlx::query("ALTER TABLE ventas ADD COLUMN cliente_identificacion TEXT")
            .execute(&mut *tx)
            .await?;
    }

    let has_cliente_nombre: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('ventas') WHERE name = 'cliente_nombre'",
    )
    .fetch_one(&mut *tx)
    .await?;
    if has_cliente_nombre == 0 {
        sqlx::query("ALTER TABLE ventas ADD COLUMN cliente_nombre TEXT")
            .execute(&mut *tx)
            .await?;
    }

    let has_cliente_email: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('ventas') WHERE name = 'cliente_email'",
    )
    .fetch_one(&mut *tx)
    .await?;
    if has_cliente_email == 0 {
        sqlx::query("ALTER TABLE ventas ADD COLUMN cliente_email TEXT")
            .execute(&mut *tx)
            .await?;
    }

    // Resto de tablas base
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS recetas_combos (
            id TEXT PRIMARY KEY,
            combo_id TEXT NOT NULL,
            producto_base_id TEXT NOT NULL,
            cantidad_requerida REAL NOT NULL,
            FOREIGN KEY(combo_id) REFERENCES productos(id),
            FOREIGN KEY(producto_base_id) REFERENCES productos(id)
        );
        CREATE TABLE IF NOT EXISTS ventas (
            id TEXT PRIMARY KEY,
            total INTEGER NOT NULL,
            fecha TEXT NOT NULL,
            metodo_pago TEXT NOT NULL,
            estado TEXT NOT NULL DEFAULT 'COMPLETADA',
            sri_estado TEXT NOT NULL DEFAULT 'NO_ENVIADO',
            sri_clave_acceso TEXT,
            sri_pdf_url TEXT,
            cliente_identificacion TEXT,
            cliente_nombre TEXT,
            cliente_email TEXT
        );
        CREATE TABLE IF NOT EXISTS ventas_detalle (
            id TEXT PRIMARY KEY,
            venta_id TEXT NOT NULL,
            producto_id TEXT NOT NULL,
            cantidad REAL NOT NULL,
            subtotal INTEGER NOT NULL,
            FOREIGN KEY(venta_id) REFERENCES ventas(id),
            FOREIGN KEY(producto_id) REFERENCES productos(id)
        );
        CREATE TABLE IF NOT EXISTS kardex (
            id TEXT PRIMARY KEY,
            producto_id TEXT NOT NULL,
            tipo_movimiento TEXT NOT NULL,
            cantidad REAL NOT NULL,
            motivo TEXT NOT NULL,
            fecha TEXT NOT NULL,
            FOREIGN KEY(producto_id) REFERENCES productos(id)
        );
        CREATE TABLE IF NOT EXISTS cuentas_abiertas (
            id TEXT PRIMARY KEY,
            cliente_nombre TEXT NOT NULL,
            fecha_apertura TEXT NOT NULL,
            estado TEXT NOT NULL DEFAULT 'ABIERTA'
        );
        CREATE TABLE IF NOT EXISTS cuentas_abiertas_detalle (
            id TEXT PRIMARY KEY,
            cuenta_id TEXT NOT NULL,
            producto_id TEXT NOT NULL,
            cantidad REAL NOT NULL,
            subtotal INTEGER NOT NULL,
            FOREIGN KEY(cuenta_id) REFERENCES cuentas_abiertas(id),
            FOREIGN KEY(producto_id) REFERENCES productos(id)
        );
        CREATE TABLE IF NOT EXISTS turnos_caja (
            id TEXT PRIMARY KEY,
            fecha_apertura TEXT NOT NULL,
            fecha_cierre TEXT,
            monto_inicial INTEGER NOT NULL,
            monto_final_declarado INTEGER,
            total_ventas_sistema INTEGER,
            diferencia INTEGER,
            activo INTEGER NOT NULL DEFAULT 1
        );
        "#,
    )
    .execute(&mut *tx)
    .await?;

    // Terminar primera transacción (requerido por SQLite antes de indexar columnas nuevas)
    tx.commit().await?;

    // 2. Segunda fase: Índices y Datos semilla
    let mut tx2 = pool.begin().await?;

    // Partial unique index
    sqlx::query(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_productos_nombre_activo ON productos(nombre) WHERE activo = 1"
    ).execute(&mut *tx2).await?;

    let indices = [
        "CREATE INDEX IF NOT EXISTS idx_kardex_producto_id ON kardex(producto_id)",
        "CREATE INDEX IF NOT EXISTS idx_ventas_detalle_venta_id ON ventas_detalle(venta_id)",
        "CREATE INDEX IF NOT EXISTS idx_ventas_detalle_producto_id ON ventas_detalle(producto_id)",
        "CREATE INDEX IF NOT EXISTS idx_cuentas_abiertas_detalle_cuenta_id ON cuentas_abiertas_detalle(cuenta_id)",
        "CREATE INDEX IF NOT EXISTS idx_ventas_fecha ON ventas(fecha)",
        "CREATE INDEX IF NOT EXISTS idx_kardex_fecha ON kardex(fecha)",
    ];
    for idx in indices {
        sqlx::query(idx).execute(&mut *tx2).await?;
    }

    // MIGRACIÓN LEGACY DE DINERO (¡Peligro de bucle!)
    // RECOMENDACIÓN: Solo ejecutar si existe una tabla de control de versiones o si estás 100% seguro.
    // Para mitigar, puedes verificar si los precios actuales contienen decimales reales antes de multiplicar.
    sqlx::query(
        "UPDATE productos SET precio = CAST(ROUND(precio * 100) AS INTEGER) WHERE precio > 0 AND precio < 100 AND TYPEOF(precio) = 'real'"
    ).execute(&mut *tx2).await?;

    // SEED DATA (Corregido con query_scalar)
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM productos")
        .fetch_one(&mut *tx2)
        .await?;

    if count == 0 {
        sqlx::query(
            "INSERT INTO productos (id, nombre, tipo, precio, stock_actual) VALUES \
            ('prod_pilsener', 'Cerveza Pilsener 330ml', 'FISICO', 200, 100.0), \
            ('prod_club', 'Cerveza Club 330ml', 'FISICO', 250, 80.0), \
            ('prod_cover', 'Cover de Entrada', 'SERVICIO', 500, 0.0)",
        )
        .execute(&mut *tx2)
        .await?;

        sqlx::query(
            "INSERT INTO kardex (id, producto_id, tipo_movimiento, cantidad, motivo, fecha) VALUES \
            ('kardex_init_1', 'prod_pilsener', 'ENTRADA', 100.0, 'Inventario Inicial', datetime('now', 'localtime')), \
            ('kardex_init_2', 'prod_club', 'ENTRADA', 80.0, 'Inventario Inicial', datetime('now', 'localtime'))"
        ).execute(&mut *tx2).await?;
    }

    tx2.commit().await?;

    Ok(())
}
