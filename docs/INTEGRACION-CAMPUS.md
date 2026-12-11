# Integracion de autenticacion con Campus

## Flujo solicitado

El formulario de Mensajeria envia correo y contrasena por HTTPS a su propio backend. El backend reenvia la verificacion al endpoint de Campus /api/v1/auth/login usando TLS y el certificado CA configurado. Campus devuelve el perfil institucional y Mensajeria crea una sesion local solo si la identidad esta vinculada a una cuenta local activa.

Mensajeria no guarda ni registra la contrasena. La respuesta del proveedor se interpreta asi: 200 credenciales aceptadas y cuenta vinculada; 401 correo o contrasena incorrectos; 403 cuenta inactiva o identidad no vinculada; 503 proveedor o configuracion no disponible.

## Configuracion

El archivo .env debe incluir AUTH_MODE=IDP, OIDC_ISSUER=https://10.77.1.10:8444 e IDP_CA_CERT_PATH=/app/secrets/campus/catalogos-ca.crt. Si IDP_BASE_URL queda vacio, la aplicacion deriva https://10.77.1.10:8444/api/v1 desde OIDC_ISSUER. Mantener IDP_DIRECTORY_SYNC=false porque no se entrego una API key ni permisos para sincronizar el directorio.

OIDC_ISSUER tambien identifica el emisor usado para vincular la identidad Campus por issuer + sub. OIDC_JIT_ENABLED=false mantiene una lista de acceso explicita: una cuenta local activa debe tener su identidad vinculada antes de iniciar sesion. OIDC_JIT_TRUST_VERIFIED_EMAIL=false.

El cliente OIDC y el archivo client_secret permanecen configurados para el callback OIDC disponible en el backend, pero el formulario de inicio usa el endpoint de verificacion de credenciales. El secreto se mantiene en secrets/campus/client_secret y no se registra en Git.

## Vinculacion de cuentas

La migracion agrega idp_id a usuarios y crea la tabla identidades_campus. Ejecuta npm run campus:migrar una sola vez con una cuenta de migracion autorizada y despues de respaldar la base.

Vincula individualmente cada cuenta autorizada con npm run campus:vincular -- --correo <correo> --carnet <carnet> --sub <uuid>. El comando comprueba que exista una cuenta local activa y rechaza colisiones. Confirma cualquier discrepancia solamente despues de verificar la identidad. No vincules cuentas pendientes de activacion ni concedas administracion por un rol generico; el rol administrativo requiere G07_ADMIN_MENSAJERIA.

## Dependencia del proveedor

La carpeta api recibida documenta la configuracion OIDC, pero no incluye el contrato del endpoint de contrasena. El codigo espera que Campus exponga POST /api/v1/auth/login con JSON {"correo":"...","password":"..."} y devuelva el perfil en usuario, incluyendo id/sub, correo, nombre y roles. Antes de produccion, confirma este contrato con el equipo de Campus. Si Campus solo permite el flujo OIDC del cliente registrado, el formulario debe redirigir al portal en vez de usar este endpoint.

## Activacion

Una vez confirmados el contrato de API y los vinculos, reconstruye los contenedores con docker compose up -d --build. Revisa los logs de app1, app2, app3 y nginx. No ejecutes la migracion ni los vinculos contra una base compartida sin respaldo y credenciales autorizadas.