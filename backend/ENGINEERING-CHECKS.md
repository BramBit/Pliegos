# Pruebas, arquitectura y contratos del backend

Referencia de las decisiones [ENG-03](https://app.notion.com/p/41dbbec2b3908160ae73f52061d44c0e), [ENG-04](https://app.notion.com/p/41dbbec2b39081c282b8eee3fb15f52b) y [ENG-05](https://app.notion.com/p/41dbbec2b39081969529f76d9977f701). Baseline `79da2dd97be88b3c65c790ef22efb3e1b5dffa12`.

## Organización de las pruebas

Jest descubrió 67 archivos `*.spec.ts` en el baseline y 68 con la nueva prueba de claims JWT mediante `pnpm --dir backend exec jest --listTests --runInBand`. Quince archivos requieren una instancia de PostgreSQL. Los adaptadores conservan pruebas de integración cerca del código, incluidas las suites mixtas de pgvector y análisis asíncrono. `backend/src/test` contiene flujos HTTP, E2E y fixtures compartidos. La prueba de escaneo de plazos se trasladó allí porque combina el caso de uso con dos adaptadores PostgreSQL.

Se mantiene la raíz Jest en `backend/src`, con `ts-jest`, fixtures y cobertura en `backend/coverage`. La configuración se puede inspeccionar con `pnpm --dir backend exec jest --showConfig`. Una migración masiva agregaría cambios de paths y fixtures sin resolver la mezcla de casos dentro de algunas suites. La regresión general ejecuta el inventario completo, incluso para los casos que quedan fuera del selector histórico `test:integration`.

## Excepciones y correcciones

| Baseline            | Dependencia                                                              | Cambio                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5 de producción     | Login, registro, logout y refresh hacia hash y limitador                 | Puertos de aplicación para credenciales y límites, con los adaptadores existentes como proveedores. Rotación y formato de credenciales preservados. |
| 1 de producción     | Acceso a perfiles hacia el filtro HTTP                                   | Excepción de dominio independiente. El filtro conserva el mapeo HTTP.                                                                               |
| 1 de producción     | Escaneo de plazos hacia el pool y SQL                                    | Puerto de candidatos y adaptador PostgreSQL. El lock se mantiene durante la lectura y creación de alertas.                                          |
| 2 de pruebas        | Prueba de perfiles hacia el filtro y prueba de plazos hacia persistencia | La primera usa la excepción de dominio. La segunda se mueve a las pruebas de integración.                                                           |
| 4 entradas de ciclo | Dos entre módulos NestJS y dos de tipos/exportaciones de oportunidad     | Módulo de persistencia unidireccional y eliminación de la reexportación circular de filtros.                                                        |

`pnpm check:arch:all` ejecuta dependency-cruiser sin excepciones. Los ciclos son errores y el baseline queda vacío.

## Integridad de tipado

Para inventariar los escapes restantes, usar `pnpm exec biome lint --only=lint/suspicious/noExplicitAny --max-diagnostics=none backend` y `rg -n 'as unknown as|as any|: any' backend/src backend/scripts`. TypeScript estricto se verifica con `pnpm typecheck`. Los cambios se concentran en claims JWT, payloads de la cola de análisis, JSONB de análisis e historial de oportunidades y tipos de los puertos modificados. Se preserva la forma pública de los resultados y se validan destinos sensibles antes de usar sus datos.

El inventario todavía incluye casts y dobles en pruebas, el TTL de JWT tipado por la biblioteca, logging genérico y scripts de operación. Las advertencias de Biome se mantienen visibles para revisión posterior.
