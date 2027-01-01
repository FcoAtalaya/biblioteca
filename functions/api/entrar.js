/* POST /api/entrar { credential }: comprueba la identidad firmada por Google y abre una sesión de 30 días */
import { no, autorizados, huella, galleta, DIAS } from './_middleware.js';
const CLIENTE = '871914354431-oi35nl5sn8juh64pi2o4ng18bro7ao9a.apps.googleusercontent.com';
let claves = null, hasta = 0, ultima = 0;
const b64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const json64 = s => JSON.parse(new TextDecoder().decode(b64(s)));

async function clave(kid, url) {
  const ahora = Date.now();
  if (!claves || ahora > hasta || (!claves.has(kid) && ahora - ultima > 60000)) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('claves de Google: ' + r.status);
    const m = new Map();
    for (const k of (await r.json()).keys) if (k.kty === 'RSA')
      m.set(k.kid, await crypto.subtle.importKey('jwk', { kty: 'RSA', n: k.n, e: k.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
    claves = m; ultima = ahora; hasta = ahora + 3600e3;
  }
  return claves.get(kid);
}

export async function onRequestPost({ request, env }) {
  const txt = await request.text();
  let cab, d, partes;
  try {
    partes = txt.length < 8000 ? JSON.parse(txt).credential.split('.') : [];
    cab = json64(partes[0]); d = json64(partes[1]);
    if (partes.length !== 3 || cab.alg !== 'RS256') throw 0;
  } catch (e) { return no(400, 'Respuesta de Google no válida.'); }
  const k = await clave(cab.kid, env.GOOGLE_CLAVES || 'https://www.googleapis.com/oauth2/v3/certs');
  let firma = false;
  try { firma = !!k && await crypto.subtle.verify('RSASSA-PKCS1-v1_5', k, b64(partes[2]), new TextEncoder().encode(partes[0] + '.' + partes[1])); } catch (e) { /* */ }
  const s = Date.now() / 1000;
  const vale = firma && d.exp > s && d.iat > s - 600 && d.iat < s + 120 && d.aud === CLIENTE
    && ['accounts.google.com', 'https://accounts.google.com'].includes(d.iss) && d.email_verified === true && typeof d.email === 'string';
  if (!vale) return no(401, 'Google no ha podido confirmar tu identidad. Vuelve a intentarlo.');
  const correo = d.email.toLowerCase();
  if (!autorizados(env).includes(correo)) return no(403, 'Esta cuenta no tiene acceso a la biblioteca.');
  const t = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const ahora = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sesiones WHERE caduca < ?1').bind(ahora),
    env.DB.prepare('INSERT INTO sesiones (huella, correo, creada, caduca, equipo) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(await huella(t), correo, ahora, ahora + DIAS * 864e5, (request.headers.get('User-Agent') || '').slice(0, 200)),
  ]);
  return new Response(JSON.stringify({ correo }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Set-Cookie': galleta(t, DIAS * 86400) } });
}
