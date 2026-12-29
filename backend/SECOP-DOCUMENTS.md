# Expedientes SECOP II en el MVP

Decisión de [BE-04](https://app.notion.com/p/416bbec2b39081929f21d87129fa16b6) y evidencia de [BE-03](https://app.notion.com/p/416bbec2b3908120ac3aebe6197f579e). La investigación empírica se realizó el 3 de diciembre de 2026. El contrato implementado se inspeccionó en `main` remoto, commit `79da2dd97be88b3c65c790ef22efb3e1b5dffa12`.

## Fuentes y asociaciones

| Fuente | Identificador y uso |
| --- | --- |
| [Procesos de contratación](https://www.datos.gov.co/api/views/p6dx-8zbt.json) | `p6dx-8zbt`. `id_del_proceso` identifica el proceso o fase (`CO1.REQ.*`). `referencia_del_proceso` es la referencia de la entidad. `id_del_portafolio` (`CO1.BDOS.*`) agrupa el expediente. `urlproceso` enlaza al aviso público (`CO1.NTC.*`). |
| [Contratos electrónicos](https://www.datos.gov.co/api/views/jbjy-vk9h.json) | `jbjy-vk9h`. `id_contrato` (`CO1.PCCNTR.*`) y `proceso_de_compra` sirven para contrastar contratos del portafolio. |
| [Archivos SECOP II](https://www.colombiacompra.gov.co/archivos/app-datos-abiertos/secop-ii) | [Hasta 2021](https://www.datos.gov.co/api/views/f8va-cf4m.json), [2022](https://www.datos.gov.co/api/views/kgcd-kt7i.json), [2023](https://www.datos.gov.co/api/views/3skv-9na7.json), [2024](https://www.datos.gov.co/api/views/nbae-kzan.json), [2025](https://www.datos.gov.co/api/views/h4m3-b4e2.json), [2026](https://www.datos.gov.co/api/views/dmgg-8hin.json). Campos principales `proceso`, `id_documento`, `n_mero_de_contrato`, `nit_entidad`, `nombre_archivo`, `descripci_n`, `fecha_carga` y `url_descarga_documento`. |

El cruce exacto `p6dx-8zbt.id_del_portafolio = archivos.proceso` devolvió 768 filas de asociación en 10/10 portafolios, con concordancia de entidad y NIT. Los cruces por `id_del_proceso` y `referencia_del_proceso` devolvieron 0/10. Una fase, contrato o nombre de archivo puede tener un significado distinto al del expediente. Las filas de Gachancipá incluían una referencia contractual cuya consulta independiente devolvió cero filas. En Sogamoso se observaron títulos con una referencia de otro portafolio de la misma entidad.

| Proceso | Portafolio | Filas sin / con contrato en la muestra histórica |
| --- | --- | --- |
| CO1.REQ.10316148 | CO1.BDOS.10098919 | 21 / 91 |
| CO1.REQ.10316694 | CO1.BDOS.10083362 | 35 / 209 |
| CO1.REQ.10954533 | CO1.BDOS.10769957 | 21 / 12 |
| CO1.REQ.10950606 | CO1.BDOS.10766076 | 76 / 5 |
| CO1.REQ.8199262 | CO1.BDOS.8015841 | 61 / 75 |
| CO1.REQ.8200928 | CO1.BDOS.7918145 | 56 / 64 |
| CO1.REQ.10552389 | CO1.BDOS.10371352 | 8 / 0 |
| CO1.REQ.10577414 | CO1.BDOS.10396115 | 9 / 0 |
| CO1.REQ.11133392 | CO1.BDOS.10946848 | 15 / 0 |
| CO1.REQ.11136565 | CO1.BDOS.10893576 | 10 / 0 |

Para reproducir la consulta, filtrar [Procesos por ID exacto](https://www.datos.gov.co/resource/p6dx-8zbt.json?id_del_proceso=CO1.REQ.10316694&%24select=id_del_proceso,id_del_portafolio,nit_entidad,urlproceso) y buscar el portafolio en las seis particiones de Archivos. Agrupar por `proceso,n_mero_de_contrato,entidad,nit_entidad` y sumar `count(*)`. Contrastar asociaciones con [Contratos por portafolio](https://www.datos.gov.co/resource/jbjy-vk9h.json?proceso_de_compra=CO1.BDOS.10083362&%24limit=5). Los conteos corresponden a una muestra histórica de conjuntos que cambian.

Se identificaron metadatos de [un proyecto de pliego](https://www.datos.gov.co/resource/dmgg-8hin.json?id_documento=763330275&%24limit=2), [una adenda](https://www.datos.gov.co/resource/dmgg-8hin.json?id_documento=862710264&%24limit=2) y [una minuta contractual](https://www.datos.gov.co/resource/h4m3-b4e2.json?id_documento=631738909&%24limit=2). La clasificación por título es inferida. La fecha de carga y el orden de las filas son insuficientes para establecer sustitución, versión vigente o cobertura de anexos y cuestionarios.

En la primera ronda documental, ocho de nueve GET devolvieron HTTP 403 y uno agotó el tiempo de conexión. Una prueba posterior mediante NestJS obtuvo HTTP 200 de Socrata y HTTP 403 para los tres binarios seleccionados en esa ronda. El acceso manual está descrito en la [guía pública de SECOP II](https://www.colombiacompra.gov.co/secop/secop-ii/busqueda-publica) y fue reportado por el usuario. La causa de los rechazos y la autorización para automatizar descargas siguen abiertas. Las consultas a Socrata están sujetas a [sus límites de acceso](https://dev.socrata.com/docs/app-tokens.html).

## Alcance aprobado

- **Go para el índice oficial.** Resolver proceso y portafolio, consultar las particiones y preservar IDs y asociaciones. El contrato de BE-07 distingue cobertura parcial, fallos de fuente y resultados vacíos, con paginación.
- **Go para acceso manual y carga privada de PDF.** BE-07 incluye validación de formato y límites, aislamiento por propietario, SHA-256, persistencia compartida entre API y worker, extracción trazable por página y OCR acotado con estados de error. Evidencia de integración y ejecución anterior en el [PR #8](https://github.com/BramBit/Pliegos/pull/8) y su [CI de main](https://github.com/BramBit/Pliegos/actions/runs/47551647815).
- **Go para evaluación progresiva de liquidez.** BE-08 separa declaraciones, soporte documental y verificación oficial. La aplicabilidad de adendas, la integridad de las citas y la vigencia del RUP condicionan los resultados acreditados. Los documentos faltantes permiten conservar recomendaciones y mostrar incertidumbre. [Draft BE-08](https://github.com/BramBit/Pliegos/pull/9).
- **No-Go temporal para descarga automática.** Reabrir la decisión con un mecanismo oficial, autorización para el uso previsto y muestras reproducibles desde el backend. La cobertura de binarios, la estabilidad de URLs y las condiciones de acceso forman parte de esa verificación.

## Operación y privacidad

Los PDF y sus extracciones pueden contener datos personales y financieros. La puesta en operación requiere validar permisos de almacenamiento y copias, capacidad y costes, y el tratamiento de registros de evaluación cuando se elimina la cuenta o el archivo. La política de retención, eliminación y respaldo sigue pendiente de decisión. Los extractos privados permanecen dentro del perímetro autorizado. Cualquier envío externo requiere autorización específica.
