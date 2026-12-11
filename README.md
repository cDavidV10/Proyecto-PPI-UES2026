# Mensajería Interna UES — Grupo 07

Sistema web de mensajería institucional desarrollado para el Proyecto Integrador (PPI 2026). Permite a los usuarios enviar y recibir mensajes, administrar contactos y grupos, consultar notificaciones y utilizar el chat en tiempo real. Incluye autenticación institucional con Campus, persistencia en PostgreSQL, sesiones compartidas mediante Redis y despliegue de varios nodos detrás de Nginx.

> **Importante:** este repositorio contiene configuración y archivos de integración institucional. No publiques `.env`, `secrets/campus/client_secret`, claves de API, contraseñas ni certificados privados. El ZIP de trabajo debe compartirse únicamente por un canal privado autorizado. Si una credencial se expone, solicita su rotación.

## 1. Funcionalidades principales

- Inicio de sesión con validación de credenciales en Campus desde el backend de Mensajería.
- Vinculación de identidad institucional mediante `issuer + sub` y aprovisionamiento JIT sujeto a las reglas de roles y cuentas activas.
- Buzones de entrada y salida, envío y consulta de mensajes.
- Contactos personales y grupos de contactos.
- Chat y eventos en tiempo real mediante Socket.IO.
- Notificaciones internas y notificaciones originadas por sistemas externos.
- Moderación de contenido y listas administrativas de términos y extensiones prohibidas.
- Análisis antivirus de adjuntos mediante el servicio interno de antivirus.
- Auditoría, controles de sesión, protección de rutas y validaciones de datos.
- Despliegue de tres instancias Node.js, Redis y balanceador Nginx.

## 2. Tecnologías

| Área | Tecnología |
|---|---|
| Backend | Node.js 24, Express 5 |
| Frontend | HTML, JavaScript y Tailwind CSS |
| Base de datos | PostgreSQL |
| Sesiones y coordinación | Redis 7 |
| Tiempo real | Socket.IO y adaptador Redis |
| Proxy / balanceo | Nginx con HTTPS |
| Validación | Zod |
| Contraseñas locales | bcryptjs |
| Contenedores | Docker y Docker Compose |
| Identidad institucional | Campus (API de autenticación y flujo OIDC disponible) |

## 3. Organización del repositorio

```text
Proyecto-PPI-UES2026-main/
├── client/                 # Vistas, estilos, PWA y JavaScript del navegador
│   └── js/
├── db/                     # Esquema PostgreSQL, semillas y scripts de migración
├── docs/                   # Documentación de integración
├── nginx/                  # Configuración y Dockerfile del proxy HTTPS
├── routes/                 # Rutas HTTP de la aplicación
├── scripts/                # Utilidades de configuración
├── secrets/campus/         # Secreto OIDC y certificado CA (no publicar)
├── server/                 # Configuración, sesiones, Redis, Campus y servicios
├── tests/                  # Pruebas automatizadas
├── Dockerfile
├── docker-compose.yml
├── package.json
└── README.md
```

## 4. Requisitos

### Para ejecución con Docker (recomendado)

- Docker Engine o Docker Desktop.
- Docker Compose v2 (`docker compose`).
- Acceso de red a una instancia PostgreSQL compatible.
- Acceso de red al proveedor Campus cuando se utilice autenticación institucional.

### Para ejecución local sin Docker

- Node.js 24 (la imagen de producción utiliza `node:24-slim`).
- PostgreSQL accesible desde el equipo.
- Redis accesible desde el equipo.
- Certificados CA necesarios para validar TLS contra Campus, cuando aplique.

## 5. Configuración inicial

1. Clona o extrae el proyecto y entra a la carpeta raíz `Proyecto-PPI-UES2026-main`.
2. Si ya existe `.env` en el paquete, consérvalo como configuración privada y revisa sus valores antes de iniciar. Si no existe, crea el archivo a partir de la plantilla:

   **Windows PowerShell:**
   ```powershell
   Copy-Item .env.example .env
   ```

   **Linux/macOS:**
   ```bash
   cp .env.example .env
   ```

3. Edita `.env` y configura como mínimo:
   - `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` y `DB_PASS`.
   - `DB_MIGRATION_USER` y `DB_MIGRATION_PASS` para tareas administrativas de base de datos.
   - `AUTH_SESSION_SECRET` con al menos 32 bytes aleatorios.
   - `REDIS_PASSWORD` con una contraseña robusta.
   - `EXTERNAL_API_KEY` con una clave aleatoria para integraciones de otros sistemas.
   - Variables OIDC/Campus descritas en [docs/INTEGRACION-CAMPUS.md](docs/INTEGRACION-CAMPUS.md).

   **Atención con PostgreSQL en Docker:** `DB_HOST=127.0.0.1` apunta al contenedor de Mensajería, no al equipo anfitrión. Si PostgreSQL está instalado en el mismo equipo que Docker Desktop, normalmente se utiliza `host.docker.internal`; si está en otro servidor, utiliza su IP o nombre DNS accesible desde los contenedores. No expongas PostgreSQL a Internet.

4. Comprueba que `secrets/campus/client_secret` contenga el secreto de cliente vigente y que `secrets/campus/catalogos-ca.crt` sea el certificado CA vigente entregado por el equipo Campus. No reemplaces ni publiques estos archivos sin autorización.
5. Configura `OIDC_REDIRECT_URI` con la URL HTTPS que esté registrada para el cliente de Mensajería en Campus. El host debe coincidir exactamente con el usado por los usuarios.

## 6. Preparación de PostgreSQL

La base de datos es externa a Docker Compose; el proyecto no crea un servidor PostgreSQL automáticamente.

1. Crea la base de datos indicada por `DB_NAME`.
2. Ejecuta el esquema desde la raíz del proyecto con un usuario que tenga permisos DDL:

   ```bash
   psql -h <HOST_DB> -p 5432 -U <USUARIO_MIGRACIONES> -d <NOMBRE_DB> -f db/schema.sql
   ```

3. Configura el rol de aplicación con privilegios mínimos:

   ```bash
   npm ci
   npm run db:setup-app-user
   ```

   El usuario de aplicación debe ser distinto del usuario de migraciones. El script concede permisos funcionales y mantiene inmutable la tabla de auditoría para el rol de aplicación.

4. Para una base de datos de desarrollo aislada, puedes cargar los datos de prueba:

   ```bash
   npm run db:seed
   ```

   La semilla reinicia datos; por seguridad solo permite bases cuyo nombre termine en `_test` o `_dev`, salvo autorización explícita. **No ejecutes la semilla en una base de datos productiva.** Las cuentas y contraseñas incluidas en la semilla son únicamente de prueba.

5. Para habilitar la tabla de vinculación de identidades Campus, ejecuta la migración correspondiente con el usuario de migraciones:

   ```bash
   npm run campus:migrar
   ```

## 7. Ejecución con Docker Compose

Desde la raíz del proyecto, después de completar `.env` y preparar PostgreSQL:

```bash
docker compose config
docker compose up -d --build
docker compose ps
```

Para consultar los registros:

```bash
docker compose logs -f --tail=100 app1 app2 app3 nginx antivirus redis
```

Para detener los servicios:

```bash
docker compose down
```

Para detenerlos y eliminar también los datos persistidos de Redis (operación destructiva):

```bash
docker compose down -v
```

Nginx publica HTTP para redirigir a HTTPS y HTTPS en el puerto configurado por `NGINX_HTTPS_PORT` (por defecto `9443`). Redis y el servicio antivirus se comunican dentro de la red Docker; no publiques sus puertos en redes no confiables. La base de datos PostgreSQL se configura por separado.

La URL de acceso depende del host configurado en el certificado y en `OIDC_REDIRECT_URI`. En el entorno institucional utilizado por el Grupo 07 se ha configurado el balanceador en `https://10.77.7.70:9443`; úsalo únicamente si estás conectado a la red/VPN correspondiente y esa dirección continúa vigente.

## 8. Ejecución local sin Docker

1. Configura `.env` para que PostgreSQL y Redis sean accesibles desde el equipo local.
2. Instala dependencias y genera CSS:

   ```bash
   npm ci
   npm run build:css
   ```

3. Inicia el backend en modo desarrollo:

   ```bash
   npm run dev
   ```

   Para iniciar en modo normal:

   ```bash
   npm start
   ```

En ejecución local, configura `APP_PORT`, `REDIS_HOST`/`REDIS_PORT`, credenciales de PostgreSQL, `CLAMAV_HOST`/`CLAMAV_PORT` si se utiliza el escáner ClamAV directo y las variables de Campus. La ejecución local no reproduce por sí sola el balanceo de tres nodos de Docker Compose.

## 9. Integración con Colecturía y otros sistemas

Mensajería expone una API de integración para que sistemas institucionales como Colecturía registren notificaciones en los buzones de los usuarios. **La llamada debe realizarse desde el backend del sistema consumidor**, no desde el navegador, para proteger la clave de API.

### Endpoint de notificaciones

```http
POST /api/v1/integracion/notificaciones
Content-Type: application/json
X-API-Key: <EXTERNAL_API_KEY>
```

Cuerpo JSON:

```json
{
  "origen": "Colecturia",
  "asunto": "Confirmación de pago",
  "cuerpo": "Tu pago ha sido registrado correctamente.",
  "destinatario": "estudiante@ues.edu.sv",
  "clave_idempotencia": "colecturia-pago-12345"
}
```

Campos admitidos:

| Campo | Obligatorio | Descripción |
|---|---|---|
| `origen` | Sí | Nombre del sistema que envía la notificación (máximo 100 caracteres). |
| `asunto` | Sí | Asunto (máximo 150 caracteres). |
| `cuerpo` | Sí | Contenido (máximo 10,000 caracteres). |
| `destinatario` | Uno de los dos | Un correo institucional, identificador externo, ID local o UUID de identidad Campus. |
| `destinatarios` | Uno de los dos | Arreglo de hasta 50 destinatarios. |
| `clave_idempotencia` | No | Identificador único de la operación para evitar duplicar notificaciones al reintentar (máximo 120 caracteres). |

Se debe enviar `destinatario` o `destinatarios`. Los destinatarios deben corresponder a usuarios activos de Mensajería; si no existen, la API puede intentar sincronizarlos desde Campus únicamente cuando la sincronización de directorio esté configurada y habilitada. Si no se pueden resolver, responde `422`.

Ejemplo con `curl`:

```bash
curl --request POST "https://<HOST_MENSAJERIA>:9443/api/v1/integracion/notificaciones" \
  --header "Content-Type: application/json" \
  --header "X-API-Key: <EXTERNAL_API_KEY>" \
  --data '{
    "origen": "Colecturia",
    "asunto": "Confirmación de pago",
    "cuerpo": "Tu pago ha sido registrado correctamente.",
    "destinatario": "estudiante@ues.edu.sv",
    "clave_idempotencia": "colecturia-pago-12345"
  }'
```

Respuestas habituales:

- `201`: notificación creada y entregada a los buzones.
- `200` con `deduplicated: true`: la misma operación ya se había procesado con la misma clave y contenido.
- `401`: falta o no coincide la clave de API.
- `415`: el cuerpo no se envió como JSON.
- `422`: datos inválidos o destinatario inexistente/inactivo.
- `409`: se reutilizó una clave de idempotencia con contenido o destinatarios distintos.
- `503`: servicio o dependencia no disponible.

**Recomendaciones para Colecturía:** generar una `clave_idempotencia` estable por pago/operación; guardar el resultado de envío; no volver a registrar el pago si falla Mensajería; implementar reintentos controlados para errores temporales; y nunca guardar `EXTERNAL_API_KEY` en React ni en el repositorio. El pago debe confirmarse en Colecturía independientemente de que Mensajería esté temporalmente disponible.

La API también incluye `GET /api/v1/integracion/usuarios/buscar?q=<correo-o-identificador>` y `POST /api/v1/integracion/correo-institucional`. Ambos requieren la misma cabecera `X-API-Key`; consulta `routes/integracion.js` para el contrato exacto de correo institucional. Para el equipo consumidor, se incluye una guía enfocada en Colecturía: [docs/INTEGRACION-COLECTURIA.md](docs/INTEGRACION-COLECTURIA.md).

## 10. Autenticación e integración Campus

La configuración principal está documentada en [docs/INTEGRACION-CAMPUS.md](docs/INTEGRACION-CAMPUS.md). En resumen:

- `AUTH_MODE=IDP` utiliza el proveedor Campus para validar credenciales.
- El formulario de Mensajería envía credenciales al backend; el backend se comunica con Campus mediante HTTPS.
- Cuando está habilitado OIDC, se puede utilizar el flujo Authorization Code con PKCE.
- La identidad institucional se relaciona por `issuer + sub`, no solamente por correo.
- Los roles de Campus se traducen a roles locales; un rol de otra aplicación no concede privilegios de administrador de Mensajería.
- Las cuentas inactivas o perfiles sin rol reconocido no deben obtener acceso.
- `IDP_DIRECTORY_SYNC` debe permanecer desactivado hasta disponer de URL, API key y permisos oficiales para sincronizar el directorio.

No desactives la validación TLS para solucionar errores de certificados. Solicita el certificado CA vigente al equipo responsable de Campus.

## 11. Pruebas y verificaciones

### Pruebas automatizadas

```bash
npm test
```

La suite de integración necesita acceso a PostgreSQL con permisos para crear la base `mensajeriabd_test` (o el nombre configurado en `TEST_DB_NAME`) y ejecutar el esquema. Las pruebas levantan los procesos de aplicación y un servidor Redis de prueba; no utilizan una base productiva.

### Pruebas no funcionales en Docker (PNF)

Las PNF usan autenticación local temporal para que el login de un usuario sintético no dependa de Campus. Esto **no cambia el modo institucional del entorno normal**: al terminar, el ejecutor restaura los contenedores usando `docker-compose.yml` y `.env`.

Por seguridad, las PNF se ejecutan exclusivamente contra una base PostgreSQL aislada cuyo nombre termine en `_test` o `_dev`. El ejecutor rechaza otras bases antes de crear o eliminar registros. No utilices la base productiva ni la base institucional compartida.

1. Asegúrate de tener Docker Desktop iniciado y de que `.env` esté configurado. Ejecuta directamente:

   ```powershell
   npm run test:pnf
   ```

   Si `.env.pnf` no existe, el ejecutor la crea automáticamente copiando `.env`, cambia `DB_NAME` a un nombre terminado en `_test` y establece autenticación local solo para las PNF. **No modifica `.env` ni desactiva Campus en el entorno normal.**

2. La primera vez debes crear en PostgreSQL la base aislada indicada por el ejecutor. Por ejemplo, si tu base normal es `mensajeriabd`, se utilizará `mensajeriabd_test`. En PowerShell, con `psql` instalado:

   ```powershell
   psql -h <HOST_DB> -p 5432 -U <USUARIO_MIGRACIONES> -d postgres -c "CREATE DATABASE mensajeriabd_test;"
   psql -h <HOST_DB> -p 5432 -U <USUARIO_MIGRACIONES> -d mensajeriabd_test -f .\db\schema.sql
   node --env-file-if-exists=.env.pnf .\db\seed.js
   ```

   Sustituye `mensajeriabd_test` por el nombre que haya generado el ejecutor si tu `DB_NAME` normal es distinto. La cuenta de migraciones necesita permisos para crear la base y ejecutar el esquema. Si la base ya existe y contiene datos, no ejecutes `seed.js` sin confirmar que sea una base desechable: la semilla reinicia los datos.

3. Vuelve a ejecutar:

   ```powershell
   npm run test:pnf
   ```

   El comando levanta Docker con `docker-compose.pnf.yml`, comprueba que `/api/v1/auth/config` informe `AUTH_MODE=LOCAL` y `oidcEnabled=false`, ejecuta los escenarios PNF y restaura el stack normal con Campus. Si falla, revisa la salida de la terminal.

   El proceso detiene temporalmente el contenedor `ues-mensajeria-node-1` para medir tolerancia a fallos y crea/elimina datos reservados para PNF. Úsalo únicamente con `.env.pnf` y la base aislada. No compartas ni publiques `.env.pnf`.

### Comprobación de salud

```bash
curl -k https://<HOST_MENSAJERIA>:9443/api/v1/health
```

El endpoint reporta el estado de PostgreSQL, Redis y el antivirus. Un `200` indica que las dependencias requeridas por el health check están disponibles; el estado del antivirus se informa por separado.

### Alcance de la verificación de esta entrega

En la preparación de este paquete se realizó:

- comprobación sintáctica con `node --check` sobre los archivos JavaScript de servidor, rutas, base de datos y pruebas;
- revisión del contrato de la API de integración y de los scripts de configuración;
- verificación de integridad del ZIP generado.

No se pudo completar la suite de integración en este entorno porque la instalación de dependencias (`npm ci`) no terminó correctamente y no había Docker ni una instancia PostgreSQL de pruebas disponible. Tampoco se realizó una autenticación real contra Campus ni una prueba de extremo a extremo desde Colecturía. Por tanto, estas comprobaciones deben ejecutarse en el entorno institucional antes de declarar el despliegue como validado.

## 12. Comandos útiles

| Acción | Comando |
|---|---|
| Instalar dependencias | `npm ci` |
| Generar CSS | `npm run build:css` |
| Desarrollo | `npm run dev` |
| Inicio normal | `npm start` |
| Pruebas | `npm test` |
| Pruebas no funcionales Docker | `npm run test:pnf` (requiere `.env.pnf`) |
| Esquema Campus | `npm run campus:migrar` |
| Vincular cuenta Campus existente | `npm run campus:vincular -- --correo <correo> --carnet <carnet> --sub <uuid>` |
| Configurar usuario mínimo de BD | `npm run db:setup-app-user` |
| Semilla de desarrollo | `npm run db:seed` |
| Estado Docker | `docker compose ps` |
| Logs | `docker compose logs -f --tail=100` |

## 13. Equipo desarrollador

- Br. Carlos Gabriel Barrera Aguilar — BA23004
- Br. Genesis Nicoll Cañas Escobar — CE24001
- Br. Tito Betuel Portillo Acosta — PA240015
- Br. Carlos David Vásquez Rivas — VR24001

---

**Grupo 07 — Proyecto Integrador PPI 2026**
=======

### Análisis antivirus de adjuntos

Los adjuntos se analizan con ClamAV antes de guardarse y enviarse. En Docker Compose, el servicio `clamav` vive dentro de la red interna y no publica el puerto 3310 al host. Si ClamAV detecta malware o no está disponible, el mensaje no se envía.

Levanta el sistema con `docker compose up -d --build`. ClamAV actualiza sus firmas con FreshClam. El escáner necesita memoria adicional; consulta los [requisitos oficiales para ClamAV en Docker](https://docs.clamav.net/manual/Installing/Docker.html#memory-ram-requirements).

Para ejecutar Node fuera de Docker, configura `CLAMAV_HOST` y `CLAMAV_PORT` para apuntar a una instancia ClamAV accesible. En `NODE_ENV=test`, el análisis se omite para que las pruebas de integración que no inician ClamAV sigan funcionando.
