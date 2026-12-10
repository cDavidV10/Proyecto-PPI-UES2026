# Tarea Grupal PPI - 2026

---

## Descripción General

---

### Descripción del Proyecto

---

### Tecnologías Utilizadas

---

#### Desarolladores

- Br. Carlos Gabriel Barrera Aguilar -> BA23004
- Br. Genesis Nicoll Cañas Escobar -> CE24001
- Br. Tito Betuel Portillo Acosta -> PA240015
- Br. Carlos David Vasquez Rivas -> VR24001

### Análisis antivirus de adjuntos

Los adjuntos se analizan con ClamAV antes de guardarse y enviarse. En Docker Compose, el servicio `clamav` vive dentro de la red interna y no publica el puerto 3310 al host. Si ClamAV detecta malware o no está disponible, el mensaje no se envía.

Levanta el sistema con `docker compose up -d --build`. ClamAV actualiza sus firmas con FreshClam. El escáner necesita memoria adicional; consulta los [requisitos oficiales para ClamAV en Docker](https://docs.clamav.net/manual/Installing/Docker.html#memory-ram-requirements).

Para ejecutar Node fuera de Docker, configura `CLAMAV_HOST` y `CLAMAV_PORT` para apuntar a una instancia ClamAV accesible. En `NODE_ENV=test`, el análisis se omite para que las pruebas de integración que no inician ClamAV sigan funcionando.
