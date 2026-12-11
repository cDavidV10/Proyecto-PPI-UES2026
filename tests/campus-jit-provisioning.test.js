import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveCampusIdentity } from '../server/campus-identity.js';

function makePool(initialUser = null) {
  const state = { user: initialUser, identity: null, mailboxes: [], commits: 0, rollbacks: 0, nextId: 41 };
  return {
    state,
    async connect() {
      return {
        async query(sql, params = []) {
          const q = String(sql).replace(/\s+/g, ' ').trim();
          if (q === 'BEGIN' || q.startsWith('SELECT pg_advisory_xact_lock')) return { rows: [], rowCount: 0 };
          if (q === 'COMMIT') { state.commits++; return { rows: [], rowCount: 0 }; }
          if (q === 'ROLLBACK') { state.rollbacks++; return { rows: [], rowCount: 0 }; }
          if (q.includes('FROM public.identidades_campus i JOIN public.usuarios')) {
            return { rows: state.identity && state.identity.issuer === params[0] && state.identity.sub === params[1] ? [state.user] : [], rowCount: state.identity && state.identity.issuer === params[0] && state.identity.sub === params[1] ? 1 : 0 };
          }
          if (q.includes('FROM public.usuarios WHERE lower(btrim(correo_institucional))')) return { rows: state.user ? [state.user] : [], rowCount: state.user ? 1 : 0 };
          if (q.startsWith('SELECT 1 FROM public.identidades_campus WHERE id_usuario=')) return { rows: [], rowCount: 0 };
          if (q.includes('FROM public.usuarios WHERE idp_id::text=$1')) return { rows: [], rowCount: 0 };
          if (q.startsWith('INSERT INTO public.usuarios')) {
            state.user = { id_usuario: state.nextId++, identificador_externo: params[0], nombre_completo: params[1], correo_institucional: params[2], rol: params[3], activo: true, idp_id: null };
            return { rows: [state.user], rowCount: 1 };
          }
          if (q.startsWith('INSERT INTO public.identidades_campus')) {
            state.identity = { issuer: params[0], sub: params[1], id_usuario: params[2] };
            return { rows: [], rowCount: 1 };
          }
          if (q.startsWith('INSERT INTO public.buzones')) {
            state.mailboxes.push(`${params[0]}:ENTRADA`, `${params[0]}:SALIDA`);
            return { rows: [], rowCount: 2 };
          }
          throw new Error(`Consulta no contemplada en fake DB: ${q}`);
        },
        release() {},
      };
    },
  };
}

describe('Aprovisionamiento automático JIT de Campus', () => {
  it('crea una cuenta local, la vincula y crea buzones al primer acceso', async () => {
    const previous = process.env.OIDC_JIT_ENABLED;
    process.env.OIDC_JIT_ENABLED = 'true';
    const pool = makePool();
    const identity = { issuer: 'https://campus.example.edu', sub: '01a26281-0762-7a0c-aa01-100504ace88d', email: 'docente@ues.edu.sv', name: 'Docente Prueba', roles: ['DOCENTE'], admin: false, emailVerificationDenied: false };
    try {
      const first = await resolveCampusIdentity(pool, identity);
      assert.deepEqual(first, { id: '41', name: 'Docente Prueba', email: 'docente@ues.edu.sv', active: true, role: 'DOCENTE' });
      assert.equal(pool.state.user.rol, 'DOCENTE');
      assert.equal(pool.state.identity.sub, identity.sub);
      assert.equal(pool.state.mailboxes.length, 2);
      assert.equal(pool.state.commits, 1);

      const second = await resolveCampusIdentity(pool, identity);
      assert.equal(second.id, first.id);
      assert.equal(pool.state.nextId, 42, 'no debe crear otra cuenta al iniciar sesión de nuevo');
      assert.equal(pool.state.mailboxes.length, 2, 'no debe duplicar buzones');
      assert.equal(pool.state.commits, 2);
    } finally {
      if (previous === undefined) delete process.env.OIDC_JIT_ENABLED;
      else process.env.OIDC_JIT_ENABLED = previous;
    }
  });

  it('rechaza correo no institucional sin crear una cuenta', async () => {
    const previous = process.env.OIDC_JIT_ENABLED;
    process.env.OIDC_JIT_ENABLED = 'true';
    const pool = makePool();
    try {
      await assert.rejects(() => resolveCampusIdentity(pool, { issuer: 'https://campus.example.edu', sub: 'sub-2', email: 'persona@gmail.com', name: 'Persona', roles: ['ESTUDIANTE'], emailVerificationDenied: false }), /correo institucional válido/);
      assert.equal(pool.state.user, null);
      assert.equal(pool.state.rollbacks, 1);
    } finally {
      if (previous === undefined) delete process.env.OIDC_JIT_ENABLED;
      else process.env.OIDC_JIT_ENABLED = previous;
    }
  });

  it('vincula una cuenta preexistente cuando coinciden correo institucional y carnet exacto', async () => {
    const previous = process.env.OIDC_JIT_ENABLED;
    process.env.OIDC_JIT_ENABLED = 'true';
    const pool = makePool({
      id_usuario: 77,
      identificador_externo: 'CE24001',
      nombre_completo: 'Estudiante Existente',
      correo_institucional: 'estudiante@ues.edu.sv',
      rol: 'ESTUDIANTE',
      activo: true,
      idp_id: null,
    });
    const identity = {
      issuer: 'https://campus.example.edu',
      sub: '01a26281-0762-7a0c-aa01-100504ace88d',
      email: 'estudiante@ues.edu.sv',
      carnet: 'CE24001',
      name: 'Estudiante Existente',
      roles: ['ESTUDIANTE'],
      emailVerificationDenied: false,
    };
    try {
      const user = await resolveCampusIdentity(pool, identity);
      assert.equal(user.id, '77');
      assert.equal(pool.state.identity.id_usuario, 77);
      assert.equal(pool.state.mailboxes.length, 2);
      assert.equal(pool.state.commits, 1);
    } finally {
      if (previous === undefined) delete process.env.OIDC_JIT_ENABLED;
      else process.env.OIDC_JIT_ENABLED = previous;
    }
  });

  it('no vincula una cuenta preexistente si el carnet no coincide', async () => {
    const previous = process.env.OIDC_JIT_ENABLED;
    process.env.OIDC_JIT_ENABLED = 'true';
    const pool = makePool({
      id_usuario: 78,
      identificador_externo: 'CE99999',
      nombre_completo: 'Otra Persona',
      correo_institucional: 'estudiante@ues.edu.sv',
      rol: 'ESTUDIANTE',
      activo: true,
      idp_id: null,
    });
    try {
      await assert.rejects(() => resolveCampusIdentity(pool, {
        issuer: 'https://campus.example.edu',
        sub: '01a26281-0762-7a0c-aa01-100504ace88d',
        email: 'estudiante@ues.edu.sv',
        carnet: 'CE24001',
        roles: ['ESTUDIANTE'],
        emailVerificationDenied: false,
      }), /requiere correo verificado/);
      assert.equal(pool.state.identity, null);
      assert.equal(pool.state.rollbacks, 1);
    } finally {
      if (previous === undefined) delete process.env.OIDC_JIT_ENABLED;
      else process.env.OIDC_JIT_ENABLED = previous;
    }
  });

  it('con OIDC_JIT_LINK_BY_EMAIL=true vincula una cuenta preexistente aunque el carnet no coincida', async () => {
    const prevJit = process.env.OIDC_JIT_ENABLED, prevLink = process.env.OIDC_JIT_LINK_BY_EMAIL;
    process.env.OIDC_JIT_ENABLED = 'true';
    process.env.OIDC_JIT_LINK_BY_EMAIL = 'true';
    const pool = makePool({ id_usuario: 79, identificador_externo: 'PA24015', nombre_completo: 'Pedro', correo_institucional: 'pa24015@ues.edu.sv', rol: 'ESTUDIANTE', activo: true, idp_id: null });
    try {
      const user = await resolveCampusIdentity(pool, { issuer: 'https://campus.example.edu', sub: '01a26281-0762-7a0c-aa01-100504ace88d', email: 'pa24015@ues.edu.sv', carnet: null, roles: ['ESTUDIANTE'], emailVerificationDenied: false });
      assert.equal(user.id, '79');
      assert.equal(pool.state.identity.id_usuario, 79);
      assert.equal(pool.state.mailboxes.length, 2);
    } finally {
      if (prevJit === undefined) delete process.env.OIDC_JIT_ENABLED; else process.env.OIDC_JIT_ENABLED = prevJit;
      if (prevLink === undefined) delete process.env.OIDC_JIT_LINK_BY_EMAIL; else process.env.OIDC_JIT_LINK_BY_EMAIL = prevLink;
    }
  });

  it('rechaza perfiles sin rol reconocido y nunca crea un administrador por rol institucional genérico', async () => {
    const previous = process.env.OIDC_JIT_ENABLED;
    process.env.OIDC_JIT_ENABLED = 'true';
    const pool = makePool();
    try {
      await assert.rejects(() => resolveCampusIdentity(pool, { issuer: 'https://campus.example.edu', sub: 'sub-3', email: 'persona@ues.edu.sv', name: 'Persona', roles: ['ROL_DESCONOCIDO'], emailVerificationDenied: false }), /rol institucional/);
      assert.equal(pool.state.user, null);
      assert.equal(pool.state.rollbacks, 1);
    } finally {
      if (previous === undefined) delete process.env.OIDC_JIT_ENABLED;
      else process.env.OIDC_JIT_ENABLED = previous;
    }
  });
});
