ALTER TABLE public.usuarios
  ADD COLUMN IF NOT EXISTS idp_id UUID UNIQUE;

CREATE TABLE IF NOT EXISTS public.identidades_campus (
 issuer TEXT NOT NULL, sub TEXT NOT NULL,
 id_usuario BIGINT NOT NULL REFERENCES public.usuarios(id_usuario) ON DELETE CASCADE,
 fecha_vinculacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY (issuer, sub), UNIQUE (issuer, id_usuario)
);
