use std::fs;
use tauri::Manager;
use sqlx::sqlite::{SqlitePool, SqliteConnectOptions};
use std::str::FromStr;
use std::path::PathBuf;

pub async fn init_db(app_handle: &tauri::AppHandle) -> Result<SqlitePool, Box<dyn std::error::Error>> {
    // Try to get the standard app data directory. If it fails, fallback to standard local path.
    let app_dir = app_handle
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    
    // Ensure the folder exists
    if !app_dir.exists() {
        fs::create_dir_all(&app_dir)?;
    }
    
    let db_path = app_dir.join("factufast.db");
    println!("Initializing SQLite database at: {:?}", db_path);
    
    let db_url = format!("sqlite://{}", db_path.to_string_lossy());
    
    // Configure SQLite options:
    // - create_if_missing(true) to create the db file automatically
    // - WAL (Write-Ahead Logging) journal mode for concurrency and performance
    let options = SqliteConnectOptions::from_str(&db_url)?
        .create_if_missing(true)
        .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
        .synchronous(sqlx::sqlite::SqliteSynchronous::Normal);

    let pool = SqlitePool::connect_with(options).await?;
    
    // Run the migrations to prepare the tables and seed data
    crate::migrations::run_migrations(&pool).await?;

    Ok(pool)
}
