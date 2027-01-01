/* Copia de seguridad en Google Drive. La hace el servidor: como mucho una por hora y solo si algo ha cambiado.
   Un archivo por día (se va actualizando) en la carpeta «Noesis-lib copias»; se conservan los 30 últimos.
   Permiso drive.file: solo se ven los archivos creados por esta app. El permiso se guarda cifrado.
   Secreto del proyecto: GOOGLE_SECRETO (secreto del cliente de Google). */
import { no, autorizados } from './_middleware.js';
const CLIENTE = '871914354431-oi35nl5sn8juh64pi2o4ng18bro7ao9a.apps.googleusercontent.com';
const CARPETA = 'Noesis-lib copias', DIAS = 30, HORA = 3600e3;
const ok = o => new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const gt = env => env.GOOGLE_PRUEBA || 'https://oauth2.googleapis.com', ga = env => env.GOOGLE_PRUEBA || 'https://www.googleapis.com';
class Aviso extends Error {}   // mensajes que se pueden enseñar

const llave = async env => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', new TextEncoder().encode('copias|' + env.GOOGLE_SECRETO)), 'AES-GCM', false, ['encrypt', 'decrypt']);
const aB64 = u => btoa(String.fromCharCode(...u)), deB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function cifrar(env, t) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return aB64(iv) + '.' + aB64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await llave(env), new TextEncoder().encode(t))));
}
async function descifrar(env, s) {
  const [iv, d] = s.split('.').map(deB64);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await llave(env), d));
}
async function token(env, campos) {
  const r = await fetch(gt(env) + '/token', { method: 'POST', body: new URLSearchParams({ client_id: CLIENTE, client_secret: env.GOOGLE_SECRETO, ...campos }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (j.error === 'invalid_grant') throw new Aviso('Google ha retirado el permiso. Vuelve a activar las copias.');
    if (j.error === 'invalid_client') throw new Aviso('El secreto de Google guardado en Cloudflare no es correcto.');
    throw new Aviso('Google no ha respondido bien (' + r.status + ').');
  }
  return j;
}
async function drive(env, t, metodo, ruta, body, tipo) {
  const r = await fetch(ga(env) + ruta, { method: metodo, body, headers: { Authorization: 'Bearer ' + t, ...(tipo ? { 'Content-Type': tipo } : {}) } });
  if (!r.ok) throw new Aviso(r.status === 403 ? 'Drive no deja guardar la copia (¿sin espacio?).' : 'Drive ha respondido ' + r.status + '.');
  return r.status === 204 ? null : r.json();
}
const buscar = async (env, t, q) => (await drive(env, t, 'GET', `/drive/v3/files?q=${encodeURIComponent(q + ' and trashed=false')}&spaces=drive&pageSize=100&orderBy=name desc&fields=files(id,name)`)).files || [];

async function subir(env) {
  const c = await env.DB.prepare('SELECT permiso FROM copia').first();
  let permiso; try { permiso = await descifrar(env, c.permiso); } catch (e) { throw new Aviso('El secreto de Google ha cambiado. Vuelve a activar las copias.'); }
  const t = (await token(env, { grant_type: 'refresh_token', refresh_token: permiso })).access_token;
  const [rev, libros, borrados, alias] = await env.DB.batch([
    env.DB.prepare('SELECT rev FROM estado'), env.DB.prepare('SELECT datos FROM libros'),
    env.DB.prepare('SELECT json_group_object(id, fecha) AS j FROM borrados'), env.DB.prepare("SELECT valor FROM ajustes WHERE clave = 'alias'")]);
  // El mismo formato que lee «Cargar biblioteca.json»
  const json = `{"app":"biblioteca","format":1,"savedAt":${Date.now()},"records":[${libros.results.map(x => x.datos).join(',')}],"deleted":${borrados.results[0].j || '{}'},"aliases":${alias.results[0] ? alias.results[0].valor : '{}'}}`;
  const MIME = 'application/vnd.google-apps.folder';
  const carpeta = (await buscar(env, t, `mimeType='${MIME}' and name='${CARPETA}'`))[0]
    || await drive(env, t, 'POST', '/drive/v3/files?fields=id', JSON.stringify({ name: CARPETA, mimeType: MIME }), 'application/json');
  const nombre = `noesis-lib-${new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' })}.json`;
  const hay = (await buscar(env, t, `'${carpeta.id}' in parents`)).filter(f => /^noesis-lib-\d{4}-\d\d-\d\d\.json$/.test(f.name));
  const hoy = hay.find(f => f.name === nombre);
  // Una biblioteca vacía nunca sustituye a una copia
  if (!libros.results.length) return rev.results[0].rev;
  if (hoy) await drive(env, t, 'PATCH', `/upload/drive/v3/files/${hoy.id}?uploadType=media&fields=id`, json, 'application/json');
  else {
    const b = 'x' + crypto.randomUUID();
    await drive(env, t, 'POST', '/upload/drive/v3/files?uploadType=multipart&fields=id', `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: nombre, parents: [carpeta.id] })}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${json}\r\n--${b}--`, 'multipart/related; boundary=' + b);
    const viejas = hay.map(f => f.name).sort().reverse().slice(DIAS - 1);
    for (const f of hay.filter(x => viejas.includes(x.name)).slice(0, 5)) await drive(env, t, 'DELETE', '/drive/v3/files/' + f.id);
  }
  return rev.results[0].rev;
}
/* Solo una petición se lleva el turno, aunque lleguen varias a la vez */
export async function quizaCopiar(env, ya = false) {
  if (!env.GOOGLE_SECRETO) return;
  const ahora = Date.now();
  const turno = await env.DB.prepare(`UPDATE copia SET intento = ?1 WHERE permiso IS NOT NULL AND intento < ?2 AND (?3 OR rev <> (SELECT rev FROM estado))`)
    .bind(ahora, ahora - (ya ? 10e3 : HORA), ya ? 1 : 0).run();
  if (!turno.meta.changes) return;
  try { const rev = await subir(env); await env.DB.prepare('UPDATE copia SET rev = ?1, hecha = ?2, error = NULL').bind(rev, Date.now()).run(); }
  catch (e) {
    console.error(e);
    await env.DB.prepare('UPDATE copia SET error = ?1').bind(e instanceof Aviso ? e.message : 'No se pudo hacer la copia.').run();
  }
}
async function estado(env) {
  const c = await env.DB.prepare('SELECT permiso IS NOT NULL AS activa, correo, hecha, error FROM copia').first();
  return ok({ lista: !!env.GOOGLE_SECRETO, activa: !!(c && c.activa), correo: c && c.correo, hecha: c && c.hecha, error: c && c.error });
}
export const onRequestGet = ({ env }) => estado(env);
export async function onRequestPost({ request, env }) {
  if (!env.GOOGLE_SECRETO) return no(503, 'Falta guardar el secreto de Google en Cloudflare.');
  let j; try { j = await request.json(); } catch (e) { return no(400, 'Datos no válidos.'); }
  if (j.accion === 'quitar') await env.DB.prepare('UPDATE copia SET permiso = NULL, correo = NULL, error = NULL').run();
  else if (j.accion === 'ahora') await quizaCopiar(env, true);
  else if (j.accion === 'activar' && typeof j.code === 'string' && j.code.length < 2000) {
    try {
      const t = await token(env, { grant_type: 'authorization_code', code: j.code, redirect_uri: 'postmessage' });
      if (!(t.scope || '').split(' ').includes('https://www.googleapis.com/auth/drive.file')) throw new Aviso('Hace falta marcar la casilla de Google Drive en la ventana de permisos.');
      const correo = ((await drive(env, t.access_token, 'GET', '/drive/v3/about?fields=user(emailAddress)')).user || {}).emailAddress || '';
      if (!autorizados(env).includes(correo.toLowerCase())) throw new Aviso('Usa la misma cuenta de Google con la que entras.');
      if (!t.refresh_token) throw new Aviso('Google no ha dado un permiso permanente. Quita el acceso de la app en myaccount.google.com/connections y vuelve a activarlo.');
      await env.DB.prepare('UPDATE copia SET permiso = ?1, correo = ?2, error = NULL, rev = -1, intento = 0').bind(await cifrar(env, t.refresh_token), correo).run();
    } catch (e) { if (e instanceof Aviso) return no(400, e.message); throw e; }
    await quizaCopiar(env, true);
  } else return no(400, 'Acción no válida.');
  return estado(env);
}
