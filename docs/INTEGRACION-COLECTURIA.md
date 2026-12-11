# Integración de Colecturía (Grupo 05) con Mensajería (Grupo 07)

## Objetivo

Permitir que el backend de Colecturía envíe una notificación al buzón interno de un usuario cuando se registre un pago u ocurra otra operación relevante. Colecturía conserva su propia base de datos y consume la API REST de Mensajería. No se establece conexión directa entre las bases de datos.

## Responsabilidades

### Grupo 05 — Colecturía

- Implementar el consumo HTTP desde Spring Boot.
- Enviar la notificación después de confirmar la operación en la base de datos de Colecturía.
- Identificar al destinatario con el correo institucional, identificador externo o UUID de Campus que corresponda.
- Guardar el resultado del intento y manejar errores/reintentos.
- Mantener la clave API únicamente en configuración del backend.

### Grupo 07 — Mensajería

- Mantener disponible la API de integración.
- Proporcionar por un canal privado la URL base, la clave API y el certificado HTTPS necesario para validar el servidor.
- Confirmar que el usuario destinatario está activo y puede recibir mensajes.
- Apoyar la prueba conjunta desde la red autorizada.

## Endpoint

```http
POST https://<HOST_MENSAJERIA>:9443/api/v1/integracion/notificaciones
Content-Type: application/json
X-API-Key: <EXTERNAL_API_KEY>
```

La autenticación acepta `X-API-Key` y también `Authorization: Bearer <EXTERNAL_API_KEY>`. Se recomienda utilizar `X-API-Key` para mantener el ejemplo uniforme.

## Contrato JSON

```json
{
  "origen": "Colecturia",
  "asunto": "Confirmación de pago",
  "cuerpo": "Tu pago ha sido registrado correctamente.",
  "destinatario": "estudiante@ues.edu.sv",
  "clave_idempotencia": "colecturia-pago-12345"
}
```

Reglas:

- `origen`: requerido, texto de 1 a 100 caracteres.
- `asunto`: requerido, texto de 1 a 150 caracteres.
- `cuerpo`: requerido, texto de 1 a 10,000 caracteres.
- `destinatario`: correo institucional, identificador externo, ID local o UUID de Campus; puede sustituirse por `destinatarios`, un arreglo de hasta 50 valores.
- `clave_idempotencia`: opcional, máximo 120 caracteres. Debe ser estable para la misma operación y diferente entre operaciones distintas.
- Enviar `Content-Type: application/json`.
- El objeto es estricto: no agregar propiedades no documentadas.

## Ejemplo de notificación de pago

```bash
curl --request POST "https://<HOST_MENSAJERIA>:9443/api/v1/integracion/notificaciones" \
  --header "Content-Type: application/json" \
  --header "X-API-Key: <EXTERNAL_API_KEY>" \
  --data '{
    "origen": "Colecturia",
    "asunto": "Pago registrado",
    "cuerpo": "Se registró el pago de referencia P-12345.",
    "destinatario": "estudiante@ues.edu.sv",
    "clave_idempotencia": "colecturia-pago-P-12345"
  }'
```

## Respuestas

| HTTP | Significado | Acción recomendada para Colecturía |
|---|---|---|
| `201` | Notificación creada. | Registrar como enviada y guardar `id_mensaje`. |
| `200` | Solicitud repetida con misma clave y mismo contenido (`deduplicated: true`). | Registrar como procesada; no reenviar. |
| `401` | Clave API ausente o incorrecta. | No reintentar automáticamente; solicitar revisión de configuración. |
| `415` | El cuerpo no es JSON. | Corregir el `Content-Type` y el cuerpo. |
| `422` | Datos inválidos o destinatario no encontrado/activo. | Corregir datos o verificar la cuenta del usuario. |
| `409` | Misma clave de idempotencia usada con otro contenido o destinatario. | Generar una clave nueva para una operación distinta; investigar si hubo reutilización incorrecta. |
| `503` | Dependencia o servicio no disponible. | Mantener la operación confirmada en Colecturía y programar reintento controlado. |

## Recomendación de flujo transaccional

1. Colecturía valida y registra el pago en su propia base de datos.
2. Una vez confirmado el registro, prepara la notificación.
3. Colecturía llama al endpoint de Mensajería desde Spring Boot.
4. Si recibe `201` o `200` deduplicado, marca la notificación como procesada.
5. Si recibe `503` o ocurre un timeout, conserva la notificación pendiente y reintenta con la misma `clave_idempotencia`.
6. Si recibe `401`, `409`, `415` o `422`, registra el error para revisión; no crea un pago duplicado ni modifica el estado financiero por el fallo de notificación.

Es preferible implementar una tabla/outbox de notificaciones pendientes en Colecturía para no perder notificaciones si Mensajería no está disponible inmediatamente después de registrar el pago.

## Seguridad y TLS

- La clave `EXTERNAL_API_KEY` se configura en el `.env` del servidor Mensajería y se entrega al equipo consumidor por un canal privado.
- Grupo 05 debe guardar la clave como variable de entorno o secreto del backend Spring Boot. Nunca debe incluirla en React, código del navegador, repositorios ni logs.
- El backend Java debe validar el certificado TLS de Mensajería. Si el entorno utiliza un certificado autofirmado, Grupo 07 debe facilitar el certificado público y Grupo 05 debe incorporarlo a un truststore controlado. No desactivar la validación TLS ni usar un `TrustAll`.
- La llamada es de servidor a servidor; no necesita habilitar CORS para el backend de Colecturía.
- No compartir públicamente `.env`, `client_secret` ni la clave API.

## Prueba conjunta

Antes de dar por terminada la integración, ambos equipos deben comprobar:

1. Un usuario activo recibe una notificación de prueba en su bandeja de entrada.
2. Un usuario inexistente o inactivo produce `422`.
3. Una clave API incorrecta produce `401`.
4. Repetir la misma solicitud con la misma clave de idempotencia no crea un segundo mensaje.
5. Reutilizar esa clave con otro cuerpo o destinatario produce `409`.
6. Un fallo temporal de Mensajería no revierte ni duplica el pago registrado en Colecturía.

La documentación describe el contrato implementado en Mensajería; la conexión real con Colecturía queda pendiente hasta ejecutar estas pruebas desde ambos entornos institucionales.
