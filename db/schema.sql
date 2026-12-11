-- Esquema físico oficial de Mensajería Interna UES (PostgreSQL)
-- Alineado con Etapa 2 (integridad referencial, restricciones CHECK y unicidad)
-- y compatible con la ejecución multi-nodo (sesiones en Redis y anexos en adjuntos_datos).
--
-- Recomendación operativa de mínimo privilegio (Etapa 2 y Criterio 2 de Etapa 3):
--   CREATE ROLE app_user WITH LOGIN PASSWORD '...' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
--   REVOKE CREATE ON SCHEMA public FROM PUBLIC;
--   REVOKE ALL ON SCHEMA public FROM app_user;
--   GRANT USAGE ON SCHEMA public TO app_user;
--   GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO app_user;
--   GRANT DELETE ON public.contactos_personales, public.grupos_contactos,
--     public.miembros_grupo, public.extensiones_prohibidas,
--     public.terminos_prohibidos, public.borradores_mensaje TO app_user;
--   REVOKE UPDATE, DELETE, TRUNCATE ON public.registros_auditoria FROM app_user;
--   GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_user;
--   (Automatizable con: npm run db:setup-app-user)

BEGIN;

CREATE TABLE IF NOT EXISTS public.usuarios (
  id_usuario BIGSERIAL PRIMARY KEY,
  identificador_externo VARCHAR(150) NOT NULL UNIQUE,
<<<<<<< HEAD
  idp_id UUID UNIQUE,
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
  nombre_completo VARCHAR(200) NOT NULL,
  correo_institucional VARCHAR(180) NOT NULL UNIQUE,
  rol VARCHAR(30) NOT NULL
    CHECK (rol IN ('ESTUDIANTE', 'DOCENTE', 'EMPLEADO', 'ADMINISTRADOR')),
  password VARCHAR(100),
  activo BOOLEAN NOT NULL DEFAULT TRUE
);

<<<<<<< HEAD
ALTER TABLE public.usuarios
  ADD COLUMN IF NOT EXISTS idp_id UUID UNIQUE;

=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
CREATE TABLE IF NOT EXISTS public.buzones (
  id_buzon BIGSERIAL PRIMARY KEY,
  id_usuario BIGINT NOT NULL REFERENCES public.usuarios(id_usuario) ON DELETE CASCADE,
  tipo_buzon VARCHAR(10) NOT NULL CHECK (tipo_buzon IN ('ENTRADA', 'SALIDA')),
  fecha_creacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id_usuario, tipo_buzon)
);

CREATE TABLE IF NOT EXISTS public.mensajes (
  id_mensaje BIGSERIAL PRIMARY KEY,
  id_remitente_usuario BIGINT REFERENCES public.usuarios(id_usuario) ON DELETE RESTRICT,
  origen_sistema_externo VARCHAR(100),
  asunto VARCHAR(150) NOT NULL
    CHECK (char_length(btrim(asunto)) BETWEEN 1 AND 150),
  cuerpo TEXT NOT NULL
    CHECK (char_length(cuerpo) BETWEEN 1 AND 10000 AND length(btrim(cuerpo)) > 0),
  es_notificacion_externa BOOLEAN NOT NULL DEFAULT FALSE,
  clave_idempotencia VARCHAR(150) UNIQUE,
  fecha_envio TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (
      es_notificacion_externa = FALSE
      AND id_remitente_usuario IS NOT NULL
      AND origen_sistema_externo IS NULL
    )
    OR (
      es_notificacion_externa = TRUE
      AND id_remitente_usuario IS NULL
      AND origen_sistema_externo IS NOT NULL
      AND length(btrim(origen_sistema_externo)) > 0
    )
  )
);

CREATE TABLE IF NOT EXISTS public.entregas_mensaje (
  id_entrega BIGSERIAL PRIMARY KEY,
  id_mensaje BIGINT NOT NULL REFERENCES public.mensajes(id_mensaje) ON DELETE CASCADE,
  id_buzon BIGINT NOT NULL REFERENCES public.buzones(id_buzon) ON DELETE CASCADE,
  rol_participante VARCHAR(15) NOT NULL CHECK (rol_participante IN ('REMITENTE', 'PARA', 'CC')),
  estado_lectura VARCHAR(10) NOT NULL DEFAULT 'NO_LEIDO'
    CHECK (estado_lectura IN ('LEIDO', 'NO_LEIDO')),
  visible BOOLEAN NOT NULL DEFAULT TRUE,
  fecha_lectura TIMESTAMPTZ,
  UNIQUE (id_mensaje, id_buzon),
  CHECK (
    (estado_lectura = 'NO_LEIDO' AND fecha_lectura IS NULL)
    OR (estado_lectura = 'LEIDO' AND fecha_lectura IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.adjuntos (
  id_adjunto BIGSERIAL PRIMARY KEY,
  id_mensaje BIGINT NOT NULL REFERENCES public.mensajes(id_mensaje) ON DELETE CASCADE,
  nombre_original VARCHAR(255) NOT NULL,
  extension VARCHAR(25) NOT NULL,
  tamano_bytes BIGINT NOT NULL CHECK (tamano_bytes >= 1 AND tamano_bytes <= 10485760),
  ruta_almacenamiento VARCHAR(500) NOT NULL,
  estado_seguridad VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE'
    CHECK (estado_seguridad IN ('PENDIENTE', 'APROBADO', 'RECHAZADO')),
  fecha_registro TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.adjuntos_datos (
  id_adjunto BIGINT PRIMARY KEY REFERENCES public.adjuntos(id_adjunto) ON DELETE CASCADE,
  contenido BYTEA NOT NULL,
  fecha_registro TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.contactos_personales (
  id_contacto BIGSERIAL PRIMARY KEY,
  id_propietario BIGINT NOT NULL REFERENCES public.usuarios(id_usuario) ON DELETE CASCADE,
  id_usuario_contacto BIGINT NOT NULL REFERENCES public.usuarios(id_usuario) ON DELETE CASCADE,
  alias VARCHAR(100),
  fecha_creacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (id_propietario <> id_usuario_contacto),
  UNIQUE (id_contacto, id_propietario),
  UNIQUE (id_propietario, id_usuario_contacto)
);

CREATE TABLE IF NOT EXISTS public.grupos_contactos (
  id_grupo BIGSERIAL PRIMARY KEY,
  id_propietario BIGINT NOT NULL REFERENCES public.usuarios(id_usuario) ON DELETE CASCADE,
  nombre_grupo VARCHAR(100) NOT NULL,
  fecha_creacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id_grupo, id_propietario),
  UNIQUE (id_propietario, nombre_grupo)
);

CREATE TABLE IF NOT EXISTS public.miembros_grupo (
  id_miembro_grupo BIGSERIAL PRIMARY KEY,
  id_grupo BIGINT NOT NULL,
  id_contacto BIGINT NOT NULL,
  id_propietario BIGINT NOT NULL,
  fecha_agregado TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id_grupo, id_contacto),
  FOREIGN KEY (id_grupo, id_propietario)
    REFERENCES public.grupos_contactos(id_grupo, id_propietario) ON DELETE CASCADE,
  FOREIGN KEY (id_contacto, id_propietario)
    REFERENCES public.contactos_personales(id_contacto, id_propietario) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.borradores_mensaje (
  id_borrador BIGSERIAL PRIMARY KEY,
  id_usuario BIGINT NOT NULL REFERENCES public.usuarios(id_usuario) ON DELETE CASCADE,
  asunto VARCHAR(150),
  cuerpo TEXT,
  destinatarios_borrador JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(destinatarios_borrador) = 'array'),
  fecha_actualizacion TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.extensiones_prohibidas (
  id_extension BIGSERIAL PRIMARY KEY,
  extension VARCHAR(25) NOT NULL UNIQUE,
  motivo VARCHAR(250),
  activa BOOLEAN NOT NULL DEFAULT TRUE,
  fecha_creacion TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.terminos_prohibidos (
  id_termino BIGSERIAL PRIMARY KEY,
  termino VARCHAR(100) NOT NULL UNIQUE,
  mascara VARCHAR(100) NOT NULL DEFAULT '****',
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  fecha_creacion TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.registros_auditoria (
  id_registro BIGSERIAL PRIMARY KEY,
  id_usuario BIGINT REFERENCES public.usuarios(id_usuario) ON DELETE SET NULL,
  tipo_evento VARCHAR(100) NOT NULL,
  resultado VARCHAR(20) NOT NULL CHECK (resultado IN ('EXITO', 'DENEGADO', 'ERROR')),
  detalle TEXT,
  fecha_evento TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.conversaciones_chat (
  id_conversacion BIGSERIAL PRIMARY KEY,
  tipo VARCHAR(10) NOT NULL CHECK (tipo IN ('DIRECTA', 'GRUPO')),
  usuario_a BIGINT REFERENCES public.usuarios(id_usuario) ON DELETE CASCADE,
  usuario_b BIGINT REFERENCES public.usuarios(id_usuario) ON DELETE CASCADE,
  id_grupo_origen BIGINT REFERENCES public.grupos_contactos(id_grupo) ON DELETE SET NULL,
  titulo_grupo VARCHAR(100),
  fecha_creacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  fecha_actividad TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (usuario_a, usuario_b),
  CHECK (
    (
      tipo = 'DIRECTA'
      AND usuario_a IS NOT NULL
      AND usuario_b IS NOT NULL
      AND usuario_a < usuario_b
      AND id_grupo_origen IS NULL
      AND titulo_grupo IS NULL
    )
    OR (
      tipo = 'GRUPO'
      AND usuario_a IS NULL
      AND usuario_b IS NULL
      AND titulo_grupo IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_conversaciones_chat_grupo
  ON public.conversaciones_chat (id_grupo_origen)
  WHERE tipo = 'GRUPO' AND id_grupo_origen IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.participantes_chat (
  id_conversacion BIGINT NOT NULL REFERENCES public.conversaciones_chat(id_conversacion) ON DELETE CASCADE,
  id_usuario BIGINT NOT NULL REFERENCES public.usuarios(id_usuario) ON DELETE CASCADE,
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  fecha_ingreso TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ultimo_visto_mensaje BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (id_conversacion, id_usuario)
);

CREATE INDEX IF NOT EXISTS ix_participantes_chat_usuario
  ON public.participantes_chat (id_usuario, activo, id_conversacion);

CREATE TABLE IF NOT EXISTS public.mensajes_chat (
  id_mensaje_chat BIGSERIAL PRIMARY KEY,
  id_conversacion BIGINT NOT NULL REFERENCES public.conversaciones_chat(id_conversacion) ON DELETE CASCADE,
  id_remitente BIGINT NOT NULL REFERENCES public.usuarios(id_usuario) ON DELETE RESTRICT,
  contenido TEXT NOT NULL CHECK (char_length(btrim(contenido)) BETWEEN 1 AND 10000),
  fecha_envio TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_mensajes_chat_conversacion
  ON public.mensajes_chat (id_conversacion, id_mensaje_chat DESC);

CREATE INDEX IF NOT EXISTS idx_entregas_buzon_estado
  ON public.entregas_mensaje (id_buzon, visible, estado_lectura, id_mensaje DESC);

CREATE INDEX IF NOT EXISTS idx_mensajes_fecha
  ON public.mensajes (fecha_envio DESC);

CREATE INDEX IF NOT EXISTS idx_adjuntos_mensaje
  ON public.adjuntos (id_mensaje);

CREATE INDEX IF NOT EXISTS idx_contactos_propietario_usuario
  ON public.contactos_personales (id_propietario, id_usuario_contacto);

CREATE INDEX IF NOT EXISTS idx_grupos_propietario_nombre
  ON public.grupos_contactos (id_propietario, nombre_grupo);

CREATE INDEX IF NOT EXISTS idx_miembros_grupo_contacto
  ON public.miembros_grupo (id_grupo, id_contacto);

CREATE INDEX IF NOT EXISTS idx_borradores_usuario_fecha
  ON public.borradores_mensaje (id_usuario, fecha_actualizacion DESC);

CREATE INDEX IF NOT EXISTS idx_auditoria_fecha_tipo
  ON public.registros_auditoria (fecha_evento DESC, tipo_evento);

COMMIT;
