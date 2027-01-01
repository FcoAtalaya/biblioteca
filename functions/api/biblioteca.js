/* GET  /api/biblioteca?desde=N  → lo que ha cambiado después de la revisión N (0 = todo)
   POST /api/biblioteca          → { records, deleted, aliases }: gana la versión más reciente de cada libro
   El JSON lo trocea la propia base de datos: el servidor no lo interpreta. */
import { quizaCopiar } from './copia.js';
const MAX = 1500000;
const cab = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const err = (status, error) => new Response(JSON.stringify({ error }), { status, headers: cab });

/* La copia en Drive va aparte: ni retrasa la respuesta ni la estropea si falla */
const copia = (env, waitUntil) => waitUntil(quizaCopiar(env).catch(e => console.error(e)));

export async function onRequestGet({ request, env, data, waitUntil }) {
  copia(env, waitUntil);
  const desde = Number(new URL(request.url).searchParams.get('desde') || 0);
  if (!Number.isSafeInteger(desde) || desde < 0) return err(400, 'Revisión no válida.');
  const actual = await env.DB.prepare('SELECT rev FROM estado').first('rev');
  if (actual === desde) return new Response(`{"rev":${actual},"igual":true,"correo":${JSON.stringify(data.correo)}}`, { headers: cab });
  // Si el dispositivo va por delante (base restaurada a una copia anterior), se le manda todo
  const d = desde > actual ? 0 : desde;
  const [rev, libros, borrados, alias] = await env.DB.batch([
    env.DB.prepare('SELECT rev FROM estado'),
    env.DB.prepare('SELECT datos FROM libros WHERE rev > ?1').bind(d),
    env.DB.prepare('SELECT json_group_object(id, fecha) AS j FROM borrados WHERE rev > ?1').bind(d),
    env.DB.prepare("SELECT valor FROM ajustes WHERE clave = 'alias'"),
  ]);
  return new Response(`{"rev":${rev.results[0].rev},"completo":${d === 0},"correo":${JSON.stringify(data.correo)},` +
    `"records":[${libros.results.map(x => x.datos).join(',')}],"deleted":${borrados.results[0].j || '{}'},` +
    `"aliases":${alias.results[0] ? alias.results[0].valor : '{}'}}`, { headers: cab });
}

export async function onRequestPost({ request, env, waitUntil }) {
  const t = await request.text();
  if (t.length > MAX) return err(413, 'Demasiados datos en un solo envío.');
  const ok = await env.DB.prepare(`SELECT CASE WHEN json_valid(?1) THEN
      coalesce(json_type(?1, '$.records'), 'array') = 'array' AND coalesce(json_type(?1, '$.deleted'), 'object') = 'object'
      AND coalesce(json_type(?1, '$.aliases'), 'object') = 'object'
      AND NOT EXISTS (SELECT 1 FROM json_each(?1, '$.records') WHERE type <> 'object' OR coalesce(json_type(value, '$.id'), '') <> 'text'
        OR length(value ->> '$.id') NOT BETWEEN 1 AND 100)
      AND NOT EXISTS (SELECT 1 FROM json_each(?1, '$.deleted') WHERE type <> 'integer')
    ELSE 0 END AS ok`).bind(t).first('ok');
  if (!ok) return err(400, 'Datos no válidos.');
  const FECHA = "CAST(coalesce(nullif(j.value ->> '$.updatedAt', 0), j.value ->> '$.addedAt', 0) AS INTEGER)";
  const r = await env.DB.batch([   // todo o nada
    env.DB.prepare('UPDATE estado SET rev = rev + 1'),
    env.DB.prepare(`INSERT INTO borrados (id, fecha, rev) SELECT j.key, j.value, (SELECT rev FROM estado) FROM json_each(?1, '$.deleted') j WHERE true
      ON CONFLICT (id) DO UPDATE SET fecha = excluded.fecha, rev = excluded.rev WHERE excluded.fecha > borrados.fecha`).bind(t),
    env.DB.prepare(`DELETE FROM libros WHERE id IN (SELECT key FROM json_each(?1, '$.deleted'))
      AND actualizado <= (SELECT fecha FROM borrados b WHERE b.id = libros.id)`).bind(t),
    env.DB.prepare(`INSERT INTO libros (id, datos, actualizado, rev) SELECT j.value ->> '$.id', j.value, ${FECHA}, (SELECT rev FROM estado)
      FROM json_each(?1, '$.records') j
      WHERE NOT EXISTS (SELECT 1 FROM borrados b WHERE b.id = j.value ->> '$.id' AND b.fecha >= ${FECHA})
      ON CONFLICT (id) DO UPDATE SET datos = excluded.datos, actualizado = excluded.actualizado, rev = excluded.rev
      WHERE excluded.actualizado > libros.actualizado`).bind(t),
    env.DB.prepare(`INSERT INTO ajustes (clave, valor, rev) SELECT 'alias', json_extract(?1, '$.aliases'), rev FROM estado WHERE json_type(?1, '$.aliases') = 'object'
      ON CONFLICT (clave) DO UPDATE SET valor = json_patch(ajustes.valor, excluded.valor), rev = excluded.rev`).bind(t),
    env.DB.prepare('SELECT rev FROM estado'),
  ]);
  copia(env, waitUntil);
  return new Response(`{"rev":${r[5].results[0].rev}}`, { headers: cab });
}
