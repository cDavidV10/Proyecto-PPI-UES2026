# Integración de identidad con Campus

Esta guía histórica se conserva por compatibilidad con entregas anteriores. Para la configuración vigente, sigue exclusivamente:

- [docs/INTEGRACION-CAMPUS.md](docs/INTEGRACION-CAMPUS.md): autenticación con Campus, OIDC, JIT, certificados y vinculación de cuentas.
- [README.md](README.md): instalación, variables de entorno, ejecución, pruebas y operaciones.

No utilices instrucciones antiguas que indiquen configurar el secreto OIDC directamente en `OIDC_CLIENT_SECRET` si el proyecto ya está configurado para leerlo desde `OIDC_CLIENT_SECRET_FILE`. No desactives la validación TLS.
