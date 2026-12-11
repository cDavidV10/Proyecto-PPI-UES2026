# Inspección de JWT OIDC y pruebas Postman

## Inspección de claims del id_token

Después de iniciar sesión mediante Campus con el flujo OIDC, consultar:

`GET /api/v1/auth/oidc/claims`

La solicitud requiere la cookie de sesión emitida al completar el login OIDC. La respuesta muestra los claims verificados `sub`, `iss`, `exp` y `roles`, además de `exp_iso` para facilitar la lectura de la fecha de expiración.

El endpoint no devuelve el JWT original ni acepta tokens enviados por el usuario. Los claims se extraen después de validar la firma, issuer, audiencia, nonce y vigencia del `id_token`; se conservan en la sesión firmada de la aplicación. Si la sesión no se originó en OIDC, responde `404`. Si no hay sesión válida, responde `401`.

## Colección Postman

Importar `Postman-Mensajeria-UES-Etapa2.postman_collection.json` en Postman y configurar las variables de colección:

- `baseUrl`: URL pública o local del balanceador, por ejemplo `https://localhost:9443`.
- `email` y `password`: credenciales de prueba válidas.
- `apiKey`: valor configurado en `EXTERNAL_API_KEY`.
- `destinatario`: correo institucional de un usuario activo.
- `idempotencyKey`: clave nueva para la demostración del conflicto `409`.

La solicitud **Login** prueba el endpoint de autenticación por correo y contraseña; no garantiza que se haya ejecutado el flujo OIDC. Para inspeccionar el `id_token`, primero inicia sesión desde la aplicación web usando el acceso OIDC de Campus y, en esa misma sesión del navegador, abre `https://TU_HOST/api/v1/auth/oidc/claims`. También puedes enviar esa solicitud desde Postman si copias la cookie de sesión del navegador al administrador de cookies de Postman para el mismo host. Postman conserva automáticamente la cookie para las solicitudes posteriores que se ejecuten dentro de su propio cliente.

Para demostrar `409`, ejecutar en orden **Preparar clave de idempotencia** y luego **Reutilizar clave con contenido diferente**. La primera solicitud crea la notificación; la segunda usa la misma clave con contenido distinto y debe responder `409`.

Las pruebas `415` y `422` requieren una `X-API-Key` válida para llegar a la validación del contenido. La prueba `401` omite deliberadamente esa cabecera. La prueba `403` del intercambio de token se demuestra cuando `AUTH_MODE=LOCAL` o el flujo OIDC está habilitado.

`/health` puede responder `503` si alguna dependencia requerida no está disponible; ese resultado indica el estado real del entorno y no un fallo de formato de la solicitud.
