# Integracion Campus - Grupo 07

La carpeta local api contiene la configuracion entregada para el cliente OIDC de Mensajeria. Las credenciales institucionales se escriben en el portal Campus; el navegador no debe enviarlas al endpoint local de login.

## Configuracion

Usa estos valores en el archivo local .env:

- AUTH_MODE=IDP
- OIDC_ISSUER=https://10.77.1.10:8444
- OIDC_CLIENT_ID=grupo-07-app
- OIDC_REDIRECT_URI=https://10.77.7.70:9443/api/v1/auth/callback
- OIDC_ADMIN_ROLE=G07_ADMIN_MENSAJERIA
- OIDC_TOKEN_AUTH_METHOD=client_secret_basic
- OIDC_CLIENT_SECRET_FILE=/app/secrets/campus/client_secret
- IDP_CA_CERT_PATH=/app/secrets/campus/catalogos-ca.crt
- IDP_DIRECTORY_SYNC=false
- OIDC_JIT_ENABLED=false
- OIDC_JIT_TRUST_VERIFIED_EMAIL=false

El secreto privado se conserva en secrets/campus/client_secret y el certificado publico en secrets/campus/catalogos-ca.crt. No copies los archivos privados de api al repositorio ni publiques la lista de identidades.

## Flujo de acceso

1. La pagina ofrece el boton Iniciar sesion con Campus y redirige a /api/v1/auth/oidc.
2. El usuario ingresa sus credenciales unicamente en el portal Campus.
3. Campus devuelve el navegador al callback registrado.
4. Mensajeria valida firma, issuer, audience, nonce, state, PKCE y TLS.
5. Mensajeria exige una identidad issuer + sub previamente vinculada a una cuenta local activa y crea la sesion local.

La cuenta local y su buzon se conservan. El endpoint local de login por correo y contrasena no forma parte del flujo OIDC.

## Vinculacion de cuentas

La migracion agrega idp_id a usuarios y crea la tabla identidades_campus. Ejecuta npm run campus:migrar una sola vez con un usuario de migracion autorizado y despues de respaldar la base de datos.

Vincula cada cuenta aprobada de forma individual con npm run campus:vincular -- --correo <correo> --carnet <carnet> --sub <uuid>. El comando verifica la cuenta local activa y rechaza colisiones. Confirma la identidad en la terminal solamente despues de verificar que el par issuer + sub pertenece a esa cuenta.

El aprovisionamiento automatico queda desactivado para que Campus no cree acceso local a cualquier cuenta institucional activa. No vincules cuentas marcadas como pendientes hasta que su titular complete la activacion desde su propio correo. El rol administrativo requiere exactamente G07_ADMIN_MENSAJERIA; otros roles de Campus no conceden administracion.

La sincronizacion del directorio permanece desactivada porque esta carpeta no contiene una API key ni permisos oficiales para consultar el directorio. No agregues usuarios ni UUID de identidad a archivos versionados.

## Despliegue y comprobacion

Usa la VPN y el host incluido en el callback. Tras preparar el .env y la base de datos autorizada, reconstruye los nodos con docker compose up -d --build. Revisa docker compose logs --tail=100 app1 app2 app3 nginx. No ejecutes migraciones ni vinculaciones contra una base compartida sin respaldo y credenciales de migracion autorizadas.
