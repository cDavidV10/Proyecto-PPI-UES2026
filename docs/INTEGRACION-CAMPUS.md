# Integración Campus — Grupo 07
Guía local adaptada al esquema de Mensajería; no es la guía oficial ausente del paquete recibido.

1. Conservar el .env de trabajo (BD, Redis, antivirus, sesiones). Añadir OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_REDIRECT_URI y OIDC_ADMIN_ROLE según Campus, IDP_CA_CERT_PATH=/app/secrets/campus/catalogos-ca.crt y OIDC_CLIENT_SECRET_FILE=/app/secrets/campus/client_secret. Eliminar el valor de OIDC_CLIENT_SECRET. AUTH_MODE=IDP, IDP_DIRECTORY_SYNC=false.
2. Copiar el archivo privado grupo-07-app-secret.txt a secrets/campus/client_secret (sin extensión). No subirlo a Git. El certificado público ya está incluido.
3. Hacer respaldo de la BD antes de ejecutar desde la raíz con Node 24:
   npm ci
   npm run campus:migrar
   npm run db:setup-app-user
   npm run campus:vincular -- --correo ce24001@ues.edu.sv --carnet CE24001 --sub 01a26134-1562-7ed9-8094-9358f5225170
   El comando busca una cuenta activa única por correo normalizado. Si el identificador local difiere del carnet y no existe un idp_id coincidente, muestra la cuenta y solicita confirmar su ID local en la terminal. Confirma únicamente tras verificar que ambas identidades pertenecen a la misma persona. Rechaza conflictos con otras cuentas o idp_id distintos. No modifica el usuario ni crea duplicados.
4. docker compose up -d --build
5. Desde VPN abrir https://10.77.7.70:9443 y seleccionar Iniciar sesión con Campus. Si falla, docker compose logs --tail=100 app1 app2 app3. Si el portal rechaza las credenciales antes de volver a Mensajería, contactar al Grupo 01.

El callback exige firma RS256, issuer, audiencia, nonce, expiración, state de un solo uso guardado en Redis, PKCE y TLS válido. No requiere una cookie OIDC auxiliar: evita fallos cuando el inicio y el callback pasan por hosts distintos. El rol administrativo exige exactamente G07_ADMIN_MENSAJERIA en claims roles/rol/role. No se probó contra la VPN ni se ejecutó la migración remota.

## Aprovisionamiento automático JIT

`OIDC_JIT_ENABLED=true` habilita el alta automática durante el primer inicio de sesión de una identidad Campus que todavía no existe en Mensajería. El usuario no necesita una cuenta ni contraseña local. El callback valida OIDC y, dentro de una transacción, Mensajería:

1. Busca el par exacto `issuer` + `sub` en `identidades_campus`.
2. Si no existe y el correo es institucional `@ues.edu.sv`, comprueba que no haya conflictos con otra identidad local.
3. Crea el registro local con contraseña nula, asigna un rol local permitido y registra el vínculo `issuer` + `sub`.
4. Crea los buzones `ENTRADA` y `SALIDA`.
5. Inicia la sesión local. En accesos posteriores reutiliza la misma cuenta y los mismos buzones.

Mapeo de roles: `DOCENTE` → `DOCENTE`; `ESTUDIANTE`/`EGRESADO` → `ESTUDIANTE`; `EMPLEADO` y roles institucionales de gestión → `EMPLEADO`. Los roles de otros grupos con prefijo `Gnn_` se mapean como `EMPLEADO`; nunca conceden administración. Solo el rol exacto `G07_ADMIN_MENSAJERIA` concede `ADMINISTRADOR`. Los perfiles sin rol reconocido, correos fuera del dominio institucional, cuentas inactivas y conflictos de identidad se rechazan.

**Preparación obligatoria de la base de datos:** ejecutar una sola vez `npm run campus:migrar` con las credenciales del usuario de migraciones para crear `public.identidades_campus`. Esta tabla sí es necesaria para conservar el vínculo estable entre Campus y la cuenta local. Hacer respaldo antes de migrar.

**Cuentas locales que ya existían:** JIT puede vincular automáticamente una cuenta preexistente únicamente cuando coincide el correo institucional consultado de forma única y también coincide exactamente el carnet autenticado por Campus con `identificador_externo` local. No se vincula por correo solamente. Si el carnet no coincide, falta o hay conflictos de identidad, se debe revisar y vincular con `npm run campus:vincular` después de verificar la correspondencia. Mantener `OIDC_JIT_TRUST_VERIFIED_EMAIL=false`; Campus actualmente no emite `email_verified`, por lo que no se debe activar la confianza automática por correo.

La configuración del paquete deja `OIDC_JIT_ENABLED=true` y `OIDC_JIT_TRUST_VERIFIED_EMAIL=false`. Después de actualizar `.env`, reconstruir los nodos con `docker compose up -d --build`. No se debe publicar `.env` ni `secrets/campus/client_secret`. La prueba unitaria local cubre creación inicial, reutilización de cuenta, rechazo de correo no institucional y rechazo de roles desconocidos; no sustituye una prueba real contra Campus y PostgreSQL institucional.


## Cambio de usuario

Cada solicitud de autorizacion incluye `prompt=login` para solicitar una nueva autenticacion en Campus. El cierre de sesion local revoca la sesion en Redis; no cierra globalmente la sesion de Campus. El proveedor debe respetar `prompt=login`.

Alta nueva: se acepta la ausencia de email_verified porque el proveedor del Grupo 01 no emite ese claim. Un false explícito se rechaza. No se permite asociar automáticamente por correo una cuenta local existente no vinculada; ese caso requiere verificación administrativa/manual para proteger buzones históricos. La identidad OIDC se vincula por issuer + sub. La aplicación solo concede Administración si roles contiene exactamente G07_ADMIN_MENSAJERIA.
