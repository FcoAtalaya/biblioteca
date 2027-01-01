-- Noesis-lib: esquema de la base D1. Cada libro se guarda entero (JSON) para no perder ningún campo;
-- las vistas lo presentan en columnas para consultarlo.
CREATE TABLE IF NOT EXISTS estado (uno INTEGER PRIMARY KEY CHECK (uno = 1), rev INTEGER NOT NULL);
INSERT OR IGNORE INTO estado (uno, rev) VALUES (1, 0);
CREATE TABLE IF NOT EXISTS libros (
  id TEXT PRIMARY KEY, datos TEXT NOT NULL CHECK (json_valid(datos)),
  actualizado INTEGER NOT NULL, rev INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS libros_rev ON libros (rev);
CREATE TABLE IF NOT EXISTS borrados (id TEXT PRIMARY KEY, fecha INTEGER NOT NULL, rev INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS borrados_rev ON borrados (rev);
CREATE TABLE IF NOT EXISTS ajustes (clave TEXT PRIMARY KEY, valor TEXT NOT NULL, rev INTEGER NOT NULL) WITHOUT ROWID;
CREATE VIEW IF NOT EXISTS v_libros AS SELECT id,
  datos ->> '$.title' AS titulo,
  (SELECT group_concat(value, ', ') FROM json_each(datos, '$.authors')) AS autores,
  datos ->> '$.year' AS anio_obra, datos ->> '$.editionYear' AS anio_edicion, datos ->> '$.publisher' AS editorial,
  datos ->> '$.isbn13' AS isbn, datos ->> '$.shelf' AS estanteria,
  (SELECT group_concat(value, ', ') FROM json_each(datos, '$.tags')) AS etiquetas,
  datos ->> '$.readStatus' AS lectura, datos ->> '$.notes' AS notas, datos ->> '$.status' AS estado, actualizado
  FROM libros;
CREATE VIEW IF NOT EXISTS v_autores AS SELECT a.value AS autor, l.id AS libro_id, l.datos ->> '$.title' AS titulo
  FROM libros l, json_each(l.datos, '$.authors') a;
CREATE TABLE IF NOT EXISTS sesiones (huella TEXT PRIMARY KEY, correo TEXT NOT NULL, creada INTEGER NOT NULL, caduca INTEGER NOT NULL, equipo TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS copia (uno INTEGER PRIMARY KEY CHECK (uno = 1), permiso TEXT, correo TEXT, rev INTEGER NOT NULL DEFAULT -1, hecha INTEGER, intento INTEGER NOT NULL DEFAULT 0, error TEXT);
INSERT OR IGNORE INTO copia (uno) VALUES (1);
