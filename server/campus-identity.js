import { createHash } from 'node:crypto';

export function campusIdentityFromApiUser(user, issuer, adminRole = 'G07_ADMIN_MENSAJERIA') {
  const roles = Array.isArray(user?.roles) ? user.roles : (user?.role ? [user.role] : []);
  const normalizedRoles = roles.map(value => String(value).trim()).filter(Boolean);
  if (!issuer || !user?.idpId || !user?.email) throw Error('Perfil de Campus incompleto');
  return {
    issuer,
    sub: user.idpId,
    email: user.email,
    name: user.name,
    carnet: user.carnet || user.externalId || null,
    roles: normalizedRoles,
    admin: normalizedRoles.includes(adminRole),
    // La API de autenticación no declara email_verified. No afirmamos que esté verificado.
    emailVerificationDenied: false,
  };
}

export function localRoleForCampus(identity) {
  const roles = new Set((identity.roles || []).map(x => String(x).trim().toUpperCase()).filter(Boolean));
  if (roles.has('DOCENTE')) return 'DOCENTE';
  if (roles.has('ESTUDIANTE') || roles.has('EGRESADO')) return 'ESTUDIANTE';
  if (roles.has('EMPLEADO') || roles.has('ADMIN') || roles.has('VICEDECANO')
      || roles.has('DIRECTOR_ESCUELA') || roles.has('JEFE_DEPARTAMENTO')) return 'EMPLEADO';
  // Los roles de otros grupos autorizan una identidad institucional, pero nunca
  // conceden privilegios administrativos dentro de Mensajería.
  if ([...roles].some(role => /^G\d{2}_/.test(role))) return 'EMPLEADO';
  return null;
}
const fields = 'id_usuario, nombre_completo, correo_institucional, rol, activo, idp_id, identificador_externo';
function session(u, identity) {
  if (!u.activo) throw Error('Cuenta local inactiva');
  return {id:String(u.id_usuario),name:u.nombre_completo,email:u.correo_institucional,active:u.activo,
    role:identity.admin ? 'ADMINISTRADOR' : u.rol === 'ADMINISTRADOR' ? 'EMPLEADO' : u.rol};
}
export async function resolveCampusIdentity(pool, identity) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    // Serialize JIT across the three nodes, including different subjects sharing an email.
    await c.query("SELECT pg_advisory_xact_lock(704701)");
    const linked = await c.query(`SELECT u.* FROM public.identidades_campus i JOIN public.usuarios u ON u.id_usuario=i.id_usuario WHERE i.issuer=$1 AND i.sub=$2 FOR UPDATE OF u`, [identity.issuer,identity.sub]);
    let u = linked.rows[0];
    if (!u) {
      if (process.env.OIDC_JIT_ENABLED !== 'true') throw Error('Identidad Campus sin vincular: ejecutar campus:vincular');
      const email = typeof identity.email === 'string' ? identity.email.trim().toLowerCase() : '';
      if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@ues\.edu\.sv$/i.test(email) || email.length>180) throw Error('JIT requiere correo institucional válido de Campus');
      const found = await c.query(`SELECT ${fields} FROM public.usuarios WHERE lower(btrim(correo_institucional))=$1 FOR UPDATE`,[email]);
      if (found.rowCount>1) throw Error('JIT: correo local ambiguo');
      u = found.rows[0];
      const other = await c.query('SELECT id_usuario FROM public.usuarios WHERE idp_id::text=$1 OR ($2::text IS NOT NULL AND upper(btrim(identificador_externo))=$2)',[identity.sub,typeof identity.carnet==='string' ? identity.carnet.trim().toUpperCase() : null]);
      if (other.rows.some(x=>!u || String(x.id_usuario)!==String(u.id_usuario))) throw Error('JIT: identidad pertenece a otra cuenta');
      if (u) {
        const sameProviderSubject = String(u.idp_id || '') === identity.sub;
        const campusCarnet = typeof identity.carnet === 'string' ? identity.carnet.trim().toUpperCase() : '';
        const localCarnet = String(u.identificador_externo || '').trim().toUpperCase();
        // Una cuenta preexistente se puede vincular automáticamente solo si coinciden
        // el correo institucional (consulta única) y el carnet exacto autenticado por Campus.
        // Si falta cualquiera de esas coincidencias, se conserva la revisión administrativa.
        const sameInstitutionalAccount = Boolean(campusCarnet && localCarnet && campusCarnet === localCarnet);
        // Opt-in (OIDC_JIT_LINK_BY_EMAIL=true): Campus ya autenticó al usuario y su correo
        // institucional coincide con una única cuenta local activa sin idp_id ni vínculo previo.
        // Útil para migrar buzones históricos cuando el carnet local no coincide con el de Campus.
        const linkByEmail = process.env.OIDC_JIT_LINK_BY_EMAIL === 'true';
        if (!sameProviderSubject && !sameInstitutionalAccount && !linkByEmail && identity.emailVerified !== true) {
          throw Error('JIT: vinculación de buzón existente requiere correo verificado');
        }
        if (!u.activo || (u.idp_id && !sameProviderSubject)) throw Error('JIT: cuenta inactiva o identidad en conflicto');
        const prior = await c.query('SELECT 1 FROM public.identidades_campus WHERE id_usuario=$1',[u.id_usuario]);
        if (prior.rowCount) throw Error('JIT: cuenta ya vinculada a otra identidad');
        // No se permite vincular por correo solamente. La coincidencia exacta del carnet
        // institucional o un email verificado con confianza explícita son los únicos caminos.
        if (!sameProviderSubject && !sameInstitutionalAccount && !linkByEmail && process.env.OIDC_JIT_TRUST_VERIFIED_EMAIL !== 'true') {
          throw Error('JIT: vinculación existente requiere revisión administrativa');
        }
      } else {
        // Campus autentica el sub; una alta nueva nunca reutiliza un buzón existente.
        if (identity.emailVerificationDenied === true) throw Error('JIT: correo expresamente no verificado');
        const role = localRoleForCampus(identity);
        if (!role) throw Error('JIT: Campus no proporcionó ningún rol institucional o de aplicación reconocible');
        const external = 'campus:'+createHash('sha256').update(JSON.stringify([identity.issuer,identity.sub])).digest('hex');
        const name = typeof identity.name==='string' && identity.name.trim() ? identity.name.trim().slice(0,200) : email;
        const inserted = await c.query(`INSERT INTO public.usuarios (identificador_externo,nombre_completo,correo_institucional,rol,password,activo) VALUES ($1,$2,$3,$4,NULL,true) RETURNING ${fields}`,[external,name,email,role]);
        u = inserted.rows[0];
      }
      await c.query('INSERT INTO public.identidades_campus(issuer,sub,id_usuario) VALUES($1,$2,$3)',[identity.issuer,identity.sub,u.id_usuario]);
      await c.query("INSERT INTO public.buzones(id_usuario,tipo_buzon) VALUES ($1,'ENTRADA'),($1,'SALIDA') ON CONFLICT (id_usuario,tipo_buzon) DO NOTHING",[u.id_usuario]);
      console.info('Campus JIT: vinculación preparada para usuario local',String(u.id_usuario));
    }
    const result = session(u,identity);
    await c.query('COMMIT');
    return result;
  } catch(e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
