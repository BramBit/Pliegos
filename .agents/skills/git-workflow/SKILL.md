---
name: git-workflow
description: >-
  Gestiona de forma segura el ciclo Git de una tarea de Pliegos: inspección del working tree, creación de ramas, staging selectivo, commits atómicos con Conventional Commits, trazabilidad y preparación para PR. Úsala al iniciar una feature, fix, refactor o tarea de ingeniería, o cuando se soliciten ramas, commits o revisión del estado de Git. No sustituye a pull-request ni autoriza operaciones remotas.
---

# Git workflow — Pliegos

## Objetivo y autoridad

Aplicar un procedimiento Git reproducible que proteja el trabajo local y mantenga trazabilidad entre `AUD-001` (si aplica), tarea Notion, rama, commits, pruebas y PR.

- Esta skill no concede permisos. Toda creación de rama, commit, push, apertura/cierre de PR, merge, rebase, reset, stash, clean o acción que altere el estado del repositorio requiere autorización conforme a las instrucciones del proyecto. **Leer e inspeccionar no equivale a autorización para modificar.**
- No ejecutar comandos destructivos automáticamente. No usar `git reset --hard`, `git clean -fd`, `git checkout -- .`, `git restore .`, `git push --force` ni reescribir historia compartida como alternativa rápida.
- No modificar GitHub o Notion sin autorización expresa; no declarar una tarea `Done` por haber creado un commit o PR.
- Respetar todos los `AGENTS.md` aplicables, la fuente de verdad del repositorio y el protocolo de evidencia. Si hay contradicciones, detenerse y reportarlas.
- Evitar introducir credenciales, `.env`, volcados de base de datos, artefactos, ficheros ajenos o configuraciones locales en los commits.

## Cuándo usar y cuándo no

Usar al **preparar** o ejecutar (si está autorizado) el ciclo Git de cualquier tarea aprobada: feature, fix, security fix, refactor, tests, docs, chore o CI.

No usar para decidir la arquitectura, aprobar criterios de aceptación, diseñar pruebas, preparar el texto completo de un PR o autorizar merges. Esas responsabilidades pertenecen a `AGENTS.md`, las skills especializadas, `pull-request`, Code Reviews y Headquarters.

## Convenciones

**Ramas**: `type/task-id-short-slug`, minúsculas ASCII, palabras separadas por guiones. Sin espacios, `:` ni caracteres ambiguos. Una tarea/hallazgo aprobado por rama, salvo decisión expresa.

Tipos:

- `feat/`: funcionalidad
- `fix/`: corrección de defecto
- `security/`: trabajo centrado en seguridad (opcional frente a `fix/`, con elección consistente para el proyecto)
- `refactor/`: reorganización interna sin cambio de comportamiento deseado
- `test/`: pruebas
- `docs/`: documentación
- `ci/`: pipelines
- `chore/`: mantenimiento y tooling

Ejemplos: `fix/sec-01-profile-ownership`, `feat/fe-03-user-profiles`, `refactor/eng-04-hexagonal-boundaries`, `ci/eng-06-quality-gates`.

**Commits**: Conventional Commits, formato `type(scope): imperative summary` (sin imponer inglés si el repositorio ya sigue otra convención; verificar antes). Tipos habituales: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `ci`, `build`, `perf`. Usar `!` y `BREAKING CHANGE:` solo para rupturas de contrato intencionales y documentadas. Asociar el ID en cuerpo o footer cuando no sea evidente en la rama.

Ejemplo:
`fix(profile): enforce ownership on profile writes`

```
Prevents client-supplied identifiers from changing profile ownership.
Adds HTTP and persistence regression coverage.

Refs: BE-01, SEC-01
```

**Unidad de commit**: cambio lógico cohesivo y revisable, no un commit obligatorio por criterio de aceptación. Cada commit debe poder explicarse y ser verificable cuando resulte razonable. Mantener pruebas y código coherentes; no crear commits artificiales o reescribir historia simplemente para repartir una tarea entre criterios. Un commit único con implementación, pruebas y OpenAPI de una corrección ya terminada es válido.

## Procedimiento

### 1. Inspección de solo lectura

En la raíz real del repositorio, verificar y registrar:

- `git rev-parse --show-toplevel`
- `git status --short --branch`
- `git branch --show-current`
- `git rev-parse HEAD`
- `git diff --stat` y `git diff --check`
- `git diff --cached --stat`
- `git ls-files --others --exclude-standard` para identificar untracked.

Revisar el ID, alcance y base aprobados. Comparar con `main` y, si procede, `git log -n 5 --oneline`. No asumir un working tree limpio ni que `main` local coincide con remoto. No ejecutar `git fetch` sin tener claro si las operaciones de red están autorizadas.

**Si hay cambios ajenos, staged o untracked no relacionados**: documentar rutas, no incluirlos, no descartarlos ni esconderlos por defecto. Detenerse si resulta imposible separarlos de forma segura.

### 2. Rama de trabajo

Para una tarea nueva, obtener autorización y crear la rama **antes de implementar**, desde el commit base aprobado, con el árbol limpio o cambios preexistentes identificados.

Proponer nombre, base y riesgos; solicitar autorización antes de `git switch -c <nombre>`.

Si el trabajo ya se hizo en `main` sin commits (caso inicial SEC-01), evitar reconstruir el historial: documentar el estado, comprobar conflictos de nombre y crear una rama desde el HEAD actual con permiso explícito. `git switch -c fix/sec-01-profile-ownership` no crea un commit, pero cambia el contexto de trabajo; verificar `git status` antes y después y que el diff y los untracked se preserven. Si no se puede garantizar, detenerse.

### 3. Staging selectivo

Antes de añadir cambios, inspeccionar `git diff -- <paths>`, `git diff --cached` y los ficheros nuevos.

- Preferir `git add -- <rutas explícitas>` para archivos completamente pertenecientes a la tarea; usar `git add -p` cuando un archivo mezcle cambios propios y ajenos.
- Evitar `git add .`, `git add -A` o globs amplios si existe cualquier contenido fuera de alcance.
- Inspeccionar `git diff --cached --stat`, `git diff --cached --check` y `git diff --cached` antes del commit.
- Confirmar expresamente que `AGENTS.md`, `.agents/`, `.codex/`, secretos y cambios de otras tareas no entran en el staging salvo que sean objeto de una tarea aprobada.
- Si los nuevos tests son untracked, agregarlos únicamente por sus rutas concretas.
- No usar `git stash` como forma automática de separar archivos de otra persona.

### 4. Verificaciones y commits

Consultar la especificación aprobada y las skills de testing/CI para los comandos reales. No inventar tests. Nunca ejecutar `pnpm verify` en Pliegos sin revisión de su efecto destructivo y autorización para un entorno seguro.

El mensaje describe únicamente los cambios técnicos. Antes de crear un commit autorizado, revisar el mensaje completo y sus trailers. No añadir firmas de IA, marcas de agua, promociones ni atribución de herramientas. No añadir automáticamente `Co-authored-by`, `Generated-by`, `Assisted-by` ni equivalentes. Toda atribución adicional requiere autorización expresa del propietario del repositorio.

Conservar la identidad de autor y committer y la configuración de firma existentes. Si un hook o herramienta externa añade una atribución inesperada, informarla sin reescribir el commit ni deshabilitar el hook.

Registrar comandos, resultados y limitaciones. Si se autoriza un commit, usar Conventional Commits y añadir únicamente el contenido staged revisado. Verificar después `git show --stat --oneline HEAD` y `git status --short`.

No se requiere una cantidad fija de commits. Preferir commits lógicos durante la implementación; para cambios locales acumulados ya validados, uno solo puede ser más fiel y auditable. No dividir de forma artificial ni hacer `amend`/rebase sin autorización.

### 5. Publicación y revisión

El commit local, el push y crear un PR requieren **autorización específica para cada acción**. Preparar con `pull-request` la descripción, riesgo, tests, contratos y checklist; no publicar sin permiso. Nunca hacer push directo a `main` como mecanismo de entrega.

En Code Reviews, identificar base SHA, rama, commits, archivos, pruebas y diferencias. No equivaler dictamen técnico a merge. Tras un merge autorizado, comprobar el SHA integrado y CI; solo entonces proponer el cierre y sincronización con Notion.

## Excepciones y fallos

- Si se detectan divergencias entre HEAD, base auditada o remoto, detenerse e informar; no rebase ni reset automático.
- Si una rama ya existe, no sobrescribirla ni reutilizarla sin comprobar sus commits y estado.
- Si hay conflicto con un archivo ajeno, no modificarlo ni hacer stash por iniciativa propia.
- Si la modificación contiene varias tareas, proponer separación por alcance antes de staging.
- Si faltan pruebas o permisos, comunicar `Unverified`/`Blocked`; no inventar éxito.
- No asumir que `git apply --reverse --check` certifica revisión funcional; solo respalda que el parche corresponde al árbol.

## Entrega obligatoria

Informar como mínimo:

1. Tarea/hallazgo, rama y SHA base.
2. Estado Git inicial y final, incluidos staged/untracked relevantes.
3. Operaciones Git efectivamente ejecutadas, con autorización y exit code cuando corresponda.
4. Archivos incluidos y excluidos del staging, con explicación.
5. Propuesta o detalle de commits y mensaje(s), si están autorizados.
6. Comprobaciones/pruebas, resultados reales y pendientes.
7. Riesgos, desviaciones y próximo punto de aprobación (commit, push, PR o merge).

## Criterios de aceptación de la skill

- Ramas nuevas siguen convención y parten de base comprobada.
- Nunca se arrastran cambios ajenos o secretos.
- No hay operaciones destructivas ni remotas sin autorización.
- Cada commit autorizado es explicable y trazable.
- El historial y la evidencia son revisables sin inventar pruebas.
- `pull-request` y `git-workflow` se complementan, no se duplican.

## Referencias

- Conventional Commits: https://www.conventionalcommits.org/en/v1.0.0/
- Git documentation: https://git-scm.com/docs
- OpenAI Agent Skills: https://developers.openai.com/api/docs/guides/tools-skills

Este documento codifica convenciones **aprobadas para Pliegos**, no exige que Git o Conventional Commits impongan estos nombres de ramas.
