/* Puerta de la API: nada pasa sin una sesión válida, salvo /api/entrar, que es donde se crea.
   Variable del proyecto: CORREOS (cuentas autorizadas, separadas por comas). Si falta algo, no se entra. */
export const COOKIE = '__Host-sesion';
export const DIAS = 30;
export const no = (status, error) => new Response(JSON.stringify({ error }), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
export const autorizados = env => (env.CORREOS || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
export const galleta = (valor, segundos) => `${COOKIE}=${valor}; Path=/; Max-Age=${segundos}; HttpOnly; Secure; SameSite=Strict`;
/* En la base solo se guarda la huella: quien la leyera no podría usar las sesiones */
export async function huella(t) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequest({ request, env, data, next }) {
  try {
    const correos = autorizados(env), url = new URL(request.url);
    if (!correos.length || !env.DB) return no(503, 'El servidor no está configurado.');
    if (request.method !== 'GET') {   // solo la propia web puede escribir
      if (request.headers.get('Origin') !== url.origin) return no(403, 'Origen no permitido.');
      if (!/^application\/json\b/.test(request.headers.get('Content-Type') || '')) return no(415, 'Se esperaba JSON.');
    }
    if (url.pathname === '/api/entrar') return await next();
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{43})(?:;|$)`).exec(request.headers.get('Cookie') || '');
    if (!m) return no(401, 'Hay que iniciar sesión.');
    const h = await huella(m[1]), ahora = Date.now();
    const s = await env.DB.prepare('SELECT correo, caduca FROM sesiones WHERE huella = ?1 AND caduca > ?2').bind(h, ahora).first();
    if (!s || !correos.includes(s.correo)) return no(401, 'Sesión caducada.');
    data.correo = s.correo; data.huella = h;
    const r = await next();
    if (s.caduca - ahora > (DIAS - 1) * 864e5 || url.pathname === '/api/salir') return r;
    // Mientras se use, la sesión se alarga (como mucho una escritura al día)
    await env.DB.prepare('UPDATE sesiones SET caduca = ?2 WHERE huella = ?1').bind(h, ahora + DIAS * 864e5).run();
    const r2 = new Response(r.body, r);
    r2.headers.append('Set-Cookie', galleta(m[1], DIAS * 86400));
    return r2;
  } catch (e) { console.error(e); return no(500, 'Error del servidor.'); }
}
