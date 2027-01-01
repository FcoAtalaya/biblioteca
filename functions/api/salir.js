/* POST /api/salir { todas: true? }: cierra esta sesión o las de todos los dispositivos */
import { galleta } from './_middleware.js';
export async function onRequestPost({ request, env, data }) {
  let todas = false; try { todas = (await request.json()).todas === true; } catch (e) { /* */ }
  await (todas ? env.DB.prepare('DELETE FROM sesiones WHERE correo = ?1').bind(data.correo)
    : env.DB.prepare('DELETE FROM sesiones WHERE huella = ?1').bind(data.huella)).run();
  return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Set-Cookie': galleta('', 0) } });
}
