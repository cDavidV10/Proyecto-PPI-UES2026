import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { createMigrationPool } from './migration-pool.js';
const { values: v } = parseArgs({ options: { correo: {type:'string'}, carnet: {type:'string'}, sub: {type:'string'} } });
const issuer = process.env.OIDC_ISSUER?.trim();
const correo = v.correo?.trim().toLowerCase(), carnet = v.carnet?.trim().toUpperCase(), sub = v.sub?.trim();
if (!issuer || !correo || !carnet || !sub) throw Error('Uso: --correo CORREO --carnet CARNET --sub SUB');
const pool = createMigrationPool();
const c = await pool.connect();
try {
  await c.query('BEGIN');
  const r = await c.query(`SELECT id_usuario, correo_institucional, identificador_externo, idp_id, activo
    FROM public.usuarios WHERE lower(btrim(correo_institucional))=$1 FOR UPDATE`, [correo]);
  if (r.rowCount !== 1) throw Error('No se encontró una única cuenta local con ese correo. Comprueba la BD y el correo registrado.');
  const u = r.rows[0];
  if (!u.activo) throw Error('Cuenta local inactiva; solicita revisión al administrador.');
  const conflicts = await c.query(`SELECT id_usuario FROM public.usuarios WHERE id_usuario<>$1 AND
    (upper(btrim(identificador_externo))=$2 OR idp_id::text=$3)`, [u.id_usuario,carnet,sub]);
  if (conflicts.rowCount) throw Error('El carnet o sub pertenece a otra cuenta local; no se realizó la vinculación.');
  if (u.idp_id && String(u.idp_id).toLowerCase() !== sub.toLowerCase()) throw Error('La cuenta ya tiene otro idp_id; requiere revisión administrativa.');
  if (String(u.identificador_externo).trim().toUpperCase() !== carnet && String(u.idp_id || '').toLowerCase() !== sub.toLowerCase()) {
    if (!process.stdin.isTTY) throw Error('Identificador diferente: ejecuta desde una terminal interactiva para confirmar la cuenta.');
    console.log(`Cuenta local: ID ${u.id_usuario}, correo ${u.correo_institucional}, identificador ${u.identificador_externo}`);
    console.log(`Campus: carnet ${carnet}, sub ${sub}. Verifica que ambas cuentas pertenecen a la misma persona.`);
    const rl = createInterface({input:process.stdin,output:process.stdout});
    let answer; try { answer = await rl.question(`Para autorizar la vinculación escribe el ID local ${u.id_usuario}: `); } finally { rl.close(); }
    if (answer.trim() !== String(u.id_usuario)) throw Error('Vinculación cancelada.');
  }
  await c.query('INSERT INTO public.identidades_campus(issuer,sub,id_usuario) VALUES($1,$2,$3) ON CONFLICT (issuer,sub) DO NOTHING',[issuer,sub,u.id_usuario]);
  const linked = await c.query('SELECT id_usuario FROM public.identidades_campus WHERE issuer=$1 AND sub=$2',[issuer,sub]);
  if (String(linked.rows[0]?.id_usuario)!==String(u.id_usuario)) throw Error('Identidad ya vinculada a otra cuenta');
  await c.query('COMMIT'); console.log('Identidad vinculada; usuario y buzón conservados');
} catch(e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); await pool.end(); }
