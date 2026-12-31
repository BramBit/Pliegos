# Validación y preparación de releases del backend

El workflow [CI](../.github/workflows/ci.yml) se ejecuta una vez por revisión de PR
y en cada cambio integrado en `main`. Usa el resultado provisional de la
integración del PR con su base. GitHub cancela ejecuciones anteriores de la misma
referencia. Los jobs de calidad y contenedor son los checks propuestos para
protección de ramas.

| Check                     | Controles bloqueantes                                                                                                                                                                                      | Evidencia                                                                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend quality gates     | Instalación congelada de workspace con pnpm, formato, lint y pruebas de compatibilidad de Biome, TypeScript, build, arquitectura sin supresiones, migraciones, Jest, cobertura y auditoría de dependencias | Grafo de arquitectura, historial y esquemas PostgreSQL, resultado Jest, OpenAPI de la ejecución, resumen y LCOV de cobertura, informe de dependencias |
| Backend container and OCR | Build de la imagen, ejecución con usuario `node`, roles `api`, `worker` y `all`, OCR en español, deduplicación, reinicio, recuperación de un lease abandonado y timeout parcial                            | ID de la imagen y logs de build y OCR                                                                                                                 |

El job de calidad ejecuta una sola vez el descubrimiento completo de Jest con
cobertura. Jest exige al menos 90 % de líneas globales, un mínimo basado en la
medición de 91,71 % del CI original de ENG-06. El resumen conserva además ramas,
funciones y sentencias. Usa PostgreSQL con pgvector y Redis efímeros. Las pruebas E2E de API
usan dobles para SECOP, envío de notificaciones y proveedores IA. El recorrido de
OCR levanta su propia red interna con imágenes de servicios fijadas por digest.
Comprueba la salud y las conexiones de `api` y `all`, y el procesamiento de
cola de `worker`. La prueba del rol `all` comprueba el aislamiento de
elegibilidad y usa una configuración Gemini sintética sin acceso a servicios
externos. Los artefactos se conservan durante 14 días.

El build fija la imagen base por digest, usa el lockfile congelado en ambas
instalaciones de pnpm y fija las versiones de las herramientas PDF/OCR.
El job conserva el ID y el log de la imagen construida. Los repositorios de
Alpine usados por `apk` pueden cambiar entre builds, por lo que estos controles
no acreditan igualdad de imagen bit a bit en fechas distintas.

El control de migraciones compara los archivos de la revisión con el commit de
base, exige conservar el orden y reproduce la actualización en una segunda base.
Cuando la revisión conserva el esquema, parte de la penúltima migración para
ejercitar el último upgrade. Comprueba una ejecución idempotente y compara
los esquemas producidos por ambos caminos. El test HTTP de `/api-json` compara el
contrato completo con `backend/openapi.json`. Cuando cambien los controladores,
exporta la especificación desde una API local con la configuración de prueba,
revisa el diff e inclúyelo con el cambio de contrato.

Los jobs cuentan con credenciales de servicio efímeras, permisos de lectura y
acciones fijadas por SHA. El caché almacena el repositorio de paquetes de pnpm y
se invalida con el lockfile. Se publican los informes completos de dependencias de producción y del workspace.
El audit bloquea hallazgos moderados o superiores en producción, y altos o
críticos en el workspace. Un informe inválido o un error del registro también
falla el job. Los avisos moderados de `glob` y `minimatch` quedan visibles en
el informe del workspace. Afectan herramientas de pruebas y cobertura y las
versiones corregidas requieren nuevas versiones mayores fuera de sus rangos.
Las anulaciones acotadas se pueden retirar cuando sus paquetes ascendentes
incorporen las versiones corregidas.

## Propuesta de CD en AWS

Tras aprobar la infraestructura, un workflow aparte podría publicar una imagen
inmutable en ECR, registrar su digest junto con el SHA y conservar la evidencia
de CI. El rol de publicación debería usar OIDC, con permisos sobre un repositorio
ECR definido y confianza restringida a la referencia de release aprobada. El
pipeline de entrega debería seleccionar una imagen por digest y promover la misma
imagen entre ambientes, con aprobación explícita para producción.

Para una topología en ECS, ejecutar las migraciones como tarea previa usando la
misma imagen. Mantener salud y señales de latencia o fallos de API, colas y OCR
como criterios de promoción. Configurar un rol separado para cada ambiente y
resolver secretos desde AWS Secrets Manager. La reversión de aplicación usaría
el digest anterior compatible. El manejo de una migración incompatible requeriría
un plan independiente de respaldo y recuperación.
