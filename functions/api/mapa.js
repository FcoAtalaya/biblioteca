/* GET /api/mapa → los datos del mapa de conocimiento (ajustes, clave 'mapa').
   Carga de datos nuevos: /mapa.enc es público pero va cifrado (AES-GCM; 12 bytes de iv y el texto), y su clave se
   pone en ajustes ('mapa_clave', base64). En la primera visita se descifra, se guarda en la base y la clave se borra. */
const cab = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

async function cargar(env, url, clave) {
  const r = await env.ASSETS.fetch(new URL('/mapa.enc', url));
  if (!r.ok) throw new Error('mapa.enc: ' + r.status);
  const b = new Uint8Array(await r.arrayBuffer());
  const k = await crypto.subtle.importKey('raw', Uint8Array.from(atob(clave), c => c.charCodeAt(0)), 'AES-GCM', false, ['decrypt']);
  const t = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, k, b.slice(12)));
  JSON.parse(t);
  await env.DB.batch([   // todo o nada
    env.DB.prepare(`INSERT INTO ajustes (clave, valor, rev) SELECT 'mapa', ?1, rev FROM estado WHERE true
      ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor, rev = excluded.rev`).bind(t),
    env.DB.prepare("DELETE FROM ajustes WHERE clave = 'mapa_clave'"),
  ]);
  return t;
}

export async function onRequestGet({ request, env }) {
  const { results } = await env.DB.prepare("SELECT clave, valor FROM ajustes WHERE clave IN ('mapa', 'mapa_clave')").all();
  const v = Object.fromEntries(results.map(x => [x.clave, x.valor]));
  let t = v.mapa;
  if (v.mapa_clave) try { t = await cargar(env, request.url, v.mapa_clave); } catch (e) { console.error(e); }
  return t ? new Response(t, { headers: cab }) : new Response('{"error":"El mapa todavía no tiene datos."}', { status: 404, headers: cab });
}
