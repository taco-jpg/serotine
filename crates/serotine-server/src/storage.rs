//! SQLite and private filesystem adapters for the native server.
use async_trait::async_trait;
use rusqlite::{
    Connection, TransactionBehavior, params_from_iter,
    types::{Value as SqlValue, ValueRef},
};
use serde_json::{Map, Value};
use serotine_core::{
    Error, Result,
    storage::{Database, DbResult, ObjectPage, ObjectStore, Query},
};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Component, Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

fn database_error(_: rusqlite::Error) -> Error {
    Error::unavailable("Relay storage is temporarily unavailable.")
}
fn object_error(_: std::io::Error) -> Error {
    Error::unavailable("Encrypted object storage is temporarily unavailable.")
}
pub struct SqliteDatabase {
    connection: Mutex<Connection>,
}
impl SqliteDatabase {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent).map_err(object_error)?;
        }
        let connection = Connection::open(path).map_err(database_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // SQLite inherits this mode when it creates the WAL and SHM files.
            // Apply it before changing journal mode or initializing tables.
            fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(object_error)?;
        }
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(database_error)?;
        connection
            .execute_batch(
                "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;",
            )
            .map_err(database_error)?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }
    pub fn memory() -> Result<Self> {
        let connection = Connection::open_in_memory().map_err(database_error)?;
        connection
            .execute_batch("PRAGMA foreign_keys=ON;")
            .map_err(database_error)?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }
}
fn params(values: Vec<Value>) -> Result<Vec<SqlValue>> {
    values
        .into_iter()
        .map(|v| match v {
            Value::Null => Ok(SqlValue::Null),
            Value::Bool(v) => Ok(SqlValue::Integer(i64::from(v))),
            Value::String(s) => Ok(SqlValue::Text(s)),
            Value::Number(n) => {
                if let Some(n) = n.as_i64() {
                    Ok(SqlValue::Integer(n))
                } else {
                    n.as_f64()
                        .filter(|n| n.is_finite())
                        .map(SqlValue::Real)
                        .ok_or_else(|| Error::unavailable("Invalid storage number."))
                }
            }
            _ => Err(Error::unavailable("Invalid storage value.")),
        })
        .collect()
}
fn query(connection: &Connection, sql: &str, values: Vec<Value>) -> Result<DbResult> {
    let values = params(values)?;
    let mut statement = connection.prepare(sql).map_err(database_error)?;
    let readonly = statement.readonly();
    let columns: Vec<String> = statement
        .column_names()
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
    if columns.is_empty() {
        let changed = statement
            .execute(params_from_iter(values))
            .map_err(database_error)?;
        return Ok(DbResult {
            rows: vec![],
            changes: changed as u64,
        });
    }
    let mut result = Vec::new();
    let mut rows = statement
        .query(params_from_iter(values))
        .map_err(database_error)?;
    while let Some(row) = rows.next().map_err(database_error)? {
        let mut object = Map::new();
        for (index, column) in columns.iter().enumerate() {
            let value = match row.get_ref(index).map_err(database_error)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(n) => Value::from(n),
                ValueRef::Real(n) => serde_json::Number::from_f64(n)
                    .map(Value::Number)
                    .ok_or_else(|| Error::unavailable("Invalid stored number."))?,
                ValueRef::Text(s) => Value::String(
                    std::str::from_utf8(s)
                        .map_err(|_| Error::unavailable("Invalid stored text."))?
                        .to_owned(),
                ),
                ValueRef::Blob(_) => {
                    return Err(Error::unavailable("Unexpected binary database value."));
                }
            };
            object.insert(column.clone(), value);
        }
        result.push(Value::Object(object));
    }
    drop(rows);
    drop(statement);
    Ok(DbResult {
        rows: result,
        changes: if readonly { 0 } else { connection.changes() },
    })
}
#[async_trait(?Send)]
impl Database for SqliteDatabase {
    async fn query(&self, sql: &str, params: Vec<Value>) -> Result<DbResult> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| Error::unavailable("Relay storage is temporarily unavailable."))?;
        query(&connection, sql, params)
    }
    async fn batch(&self, queries: Vec<Query>) -> Result<Vec<DbResult>> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| Error::unavailable("Relay storage is temporarily unavailable."))?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database_error)?;
        let mut results = Vec::with_capacity(queries.len());
        for q in queries {
            results.push(query(&transaction, &q.sql, q.params)?);
        }
        transaction.commit().map_err(database_error)?;
        Ok(results)
    }
}

pub struct FilesystemObjects {
    root: PathBuf,
}
impl FilesystemObjects {
    pub fn new(root: &Path) -> Result<Self> {
        fs::create_dir_all(root).map_err(object_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(root, fs::Permissions::from_mode(0o700)).map_err(object_error)?;
        }
        let root = fs::canonicalize(root).map_err(object_error)?;
        Ok(Self { root })
    }
    fn path(&self, key: &str) -> Result<PathBuf> {
        if key.is_empty()
            || key.len() > 512
            || !key
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"/_-.".contains(&c))
        {
            return Err(Error::bad("Invalid object key."));
        }
        let relative = Path::new(key);
        if relative
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
        {
            return Err(Error::bad("Invalid object key."));
        }
        let mut path = self.root.clone();
        for part in relative.components() {
            path.push(part.as_os_str());
            match fs::symlink_metadata(&path) {
                Ok(meta) if meta.file_type().is_symlink() => {
                    return Err(Error::bad("Invalid object path."));
                }
                Ok(_) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(object_error(e)),
            }
        }
        Ok(path)
    }
    fn write(&self, key: &str, bytes: &[u8], exclusive: bool) -> Result<bool> {
        let path = self.path(key)?;
        let parent = path
            .parent()
            .ok_or_else(|| Error::bad("Invalid object key."))?;
        fs::create_dir_all(parent).map_err(object_error)?;
        let temporary = parent.join(format!(".pending-{}", uuid::Uuid::new_v4()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let result = (|| {
            let mut file = options.open(&temporary).map_err(object_error)?;
            file.write_all(bytes).map_err(object_error)?;
            file.sync_all().map_err(object_error)?;
            drop(file);
            if exclusive {
                match fs::hard_link(&temporary, &path) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Ok(false),
                    Err(e) => return Err(object_error(e)),
                }
            } else {
                fs::rename(&temporary, &path).map_err(object_error)?;
            }
            #[cfg(unix)]
            {
                fs::File::open(parent)
                    .and_then(|f| f.sync_all())
                    .map_err(object_error)?;
            }
            Ok(true)
        })();
        let _ = fs::remove_file(&temporary);
        result
    }
}
#[async_trait(?Send)]
impl ObjectStore for FilesystemObjects {
    async fn put(&self, key: &str, bytes: Vec<u8>) -> Result<()> {
        self.write(key, &bytes, false).map(|_| ())
    }
    async fn put_if_absent(&self, key: &str, bytes: Vec<u8>) -> Result<bool> {
        self.write(key, &bytes, true)
    }
    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>> {
        match fs::read(self.path(key)?) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(object_error(e)),
        }
    }
    async fn delete(&self, keys: Vec<String>) -> Result<()> {
        for key in keys {
            match fs::remove_file(self.path(&key)?) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(object_error(e)),
            }
        }
        Ok(())
    }
    async fn list(&self, prefix: &str, cursor: Option<String>, limit: u32) -> Result<ObjectPage> {
        // This is an internal maintenance operation. No user-controlled HTTP
        // route exposes object enumeration or lets a request select a root.
        if !prefix.is_empty() {
            self.path(prefix.trim_end_matches('/'))?;
        }
        fn walk(root: &Path, path: &Path, keys: &mut Vec<String>) -> Result<()> {
            for entry in fs::read_dir(path).map_err(object_error)? {
                let entry = entry.map_err(object_error)?;
                let kind = entry.file_type().map_err(object_error)?;
                if kind.is_symlink() {
                    continue;
                }
                if kind.is_dir() {
                    walk(root, &entry.path(), keys)?;
                } else if kind.is_file()
                    && !entry.file_name().to_string_lossy().starts_with(".pending-")
                    && let Ok(relative) = entry.path().strip_prefix(root)
                {
                    keys.push(relative.to_string_lossy().replace('\\', "/"));
                }
            }
            Ok(())
        }
        let mut keys = Vec::new();
        walk(&self.root, &self.root, &mut keys)?;
        keys.sort();
        let mut matching = keys
            .into_iter()
            .filter(|k| k.starts_with(prefix) && cursor.as_ref().is_none_or(|c| k > c));
        let mut page: Vec<_> = matching
            .by_ref()
            .take(limit.clamp(1, 1000) as usize)
            .collect();
        let more = matching.next().is_some();
        let cursor = if more { page.last().cloned() } else { None };
        Ok(ObjectPage {
            keys: std::mem::take(&mut page),
            cursor,
        })
    }
}
