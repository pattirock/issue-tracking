# issue-tracking

CLI sin dependencias para mantener al día cualquier proyecto de Jira (y páginas de Confluence)
desde la terminal, sin el MCP de Atlassian. Usa la API REST de Atlassian Cloud (Jira v3 y
Confluence v2) con un API token guardado en el Llavero de macOS.

## Instalación (una vez)

1. **Crea un API token** en https://id.atlassian.com/manage-profile/security/api-tokens →
   _Create API token_ (el normal, no el de _scopes_), con un nombre como `issue-tracking` y una
   caducidad.
2. **Guárdalo en el Llavero**, asociado a tu correo de Atlassian. Cópialo y ejecuta (lo lee del
   portapapeles, no queda en el historial, y después vacía el portapapeles):

   ```bash
   security add-generic-password -s issue-tracking -a TU_CORREO -w "$(pbpaste)" && pbcopy < /dev/null
   ```

   No uses `-w` sin valor: el aviso interactivo de `security` corta lo que pegas a 128 caracteres
   y los tokens de Atlassian tienen unos 190. `issue-tracking whoami` muestra la longitud guardada.

3. **Configura el sitio** en `~/.config/issue-tracking/config.json`:

   ```json
   {
     "site": "tu-sitio.atlassian.net",
     "email": "TU_CORREO",
     "defaultProject": "ABC",
     "doneStatus": "Done",
     "resultHeading": "Result"
   }
   ```

   | Clave            | Obligatoria | Para qué                                                                 |
   | ---------------- | ----------- | ------------------------------------------------------------------------ |
   | `site`, `email`  | Sí          | Sitio de Atlassian y cuenta del token                                    |
   | `defaultProject` | No          | Permite escribir `12` en lugar de `ABC-12` y `list` sin proyecto         |
   | `doneStatus`     | No          | Estado al que lleva `close` (por defecto `Done`; p. ej. `Hecho`)         |
   | `resultHeading`  | No          | Título de la sección que escriben `result` y `close` (por defecto `Result`) |
   | `defaultSpace`   | No          | Clave del espacio de Confluence donde `page-create` crea páginas         |
   | `defaultIssueType` | No        | Tipo que usa `create` sin `--type` (por defecto `Task`; p. ej. `Tarea`) |
   | `timeoutSeconds` | No          | Segundos máximos de espera por petición (por defecto 30)                 |

   Las variables `ATLASSIAN_SITE`, `ATLASSIAN_EMAIL`, `ISSUE_TRACKING_PROJECT` y
   `ATLASSIAN_API_TOKEN` tienen prioridad sobre el fichero.

4. **Instala el comando** desde esta carpeta:

   ```bash
   npm link
   ```

5. **Pruébalo**: `issue-tracking list` (o `issue-tracking list ABC`).

Para renovar el token: `security delete-generic-password -s issue-tracking -a TU_CORREO` y repite
el paso 2. Para comprobar sitio, cuenta y token: `issue-tracking whoami`.

## Como plugin de Claude

El repositorio es también un plugin y un marketplace de Claude Code: Claude usa este CLI (con la
skill `issue-tracking`) en lugar del MCP de Atlassian cuando le pides listar, crear, comentar,
mover o cerrar tareas, o editar páginas de Confluence.

```text
/plugin marketplace add pattirock/issue-tracking
/plugin install issue-tracking@pattirock
```

Necesita la misma configuración de arriba (token en el Llavero y `config.json`), así que solo
funciona en la máquina que los tiene: Claude Code en el terminal o una sesión local de la app de
escritorio, no una sesión en la nube. El plugin ejecuta el `cli.mjs` del propio repositorio: no hay
copia que mantener, y `/plugin marketplace update` trae los cambios. Si lo cambias, sube la
`version` de `.claude-plugin/plugin.json` y de su entrada en `.claude-plugin/marketplace.json` para que los
equipos que lo tienen instalado lo actualicen.

El marketplace `pattirock` incluye un segundo plugin, [`model-agents`](plugins/model-agents):
cuatro subagentes con el modelo fijado según el tipo de trabajo (`/plugin install model-agents@pattirock`).

Para cargarlo solo en un proyecto, actívalo en el `.claude/settings.json` de ese repositorio
(`enabledPlugins`). Las convenciones del proyecto (prefijo de las claves, dónde van las notas)
van en su `CLAUDE.md`.

## Uso

| Comando                                     | Qué hace                                                            |
| ------------------------------------------- | ------------------------------------------------------------------- |
| `issue-tracking list [ABC]`                 | Tareas abiertas del proyecto (`--all` incluye las cerradas, `--status "X"` filtra, `--limit N` corta) |
| `issue-tracking list --jql "CONSULTA"`      | Tareas que cumplen cualquier consulta JQL, p. ej. `assignee = currentUser()` |
| `issue-tracking show ABC-12`                | Estado y checklist numerada                                         |
| `issue-tracking create "Resumen" [fichero]` | Crea una tarea (`--type`, `--parent ABC-8`, `--project`); la descripción en Markdown es opcional |
| `issue-tracking check ABC-12 1 3`           | Marca las casillas 1 y 3 (`all` para todas, `--undo` para desmarcar) |
| `issue-tracking comment ABC-12 [fichero o "texto"]` | Añade un comentario en Markdown                                     |
| `issue-tracking result ABC-12 [fichero]`    | Crea o sustituye la sección de resultado de la descripción          |
| `issue-tracking move ABC-12 "In Progress"`  | Cambia el estado (por el nombre del estado destino o de la transición) |
| `issue-tracking close ABC-12 [fichero]`     | Marca todas las casillas, escribe el resultado y pasa a `doneStatus` |
| `issue-tracking page-find [texto] [--space CLAVE]` | Busca páginas por título o contenido, las más recientes primero (`--cql`, `--limit N`, 25 por defecto) |
| `issue-tracking page-show ID`               | Muestra la página en Markdown (`--body`: solo el texto; `--raw`: el XHTML de Confluence; `--outline`: solo los títulos; `--section "T"`: una sección) |
| `issue-tracking page-section ID "Título" [fichero]` | Sustituye el contenido de una sección (`--append` / `--prepend` para añadir al final o al principio, `--delete` para quitarla) |
| `issue-tracking page-section ID "Nuevo" [fichero] --create [--after "T"]` | Añade una sección nueva (al final, o tras la sección `T` al mismo nivel) |
| `issue-tracking page-replace ID "viejo" "nuevo"` | Cambia un trozo de texto (`--all` si aparece varias veces, `--section "T"` para limitarlo a una sección) |
| `issue-tracking page-create --title "T" [--space CLAVE] [--parent ID] [fichero]` | Crea una página de Confluence a partir de Markdown |
| `issue-tracking page-edit ID [fichero] [--title "T"]` | Sustituye el contenido de la página (y/o le cambia el título) |
| `issue-tracking page-append ID [fichero]`   | Añade Markdown al final de una página de Confluence                 |
| `issue-tracking page-delete ID --yes`       | Mueve la página a la papelera del espacio (se puede restaurar)      |

- Donde se acepta `[fichero]` vale también el texto entre comillas
  (`issue-tracking comment 12 "PR #20 fusionado"`), o stdin con `<<'EOF' … EOF` para Markdown
  largo. Si el argumento parece un nombre de fichero (`.md`, `.txt`, una ruta) y no existe, es un
  error: así una errata no acaba publicada como comentario.

- Con `defaultProject`, basta el número: `issue-tracking show 12`. Para otro proyecto puntual,
  usa la clave completa o `--project XYZ`.
- Sin fichero, el texto se lee de la entrada estándar:

  ```bash
  issue-tracking close ABC-12 <<'EOF'
  - PR #15 fusionado el 16/12/2026.
  - Tests en verde.
  EOF
  ```

- `--dry-run` muestra lo que se enviaría sin cambiar nada.
- Una opción que el comando no conoce (`--dryrun`, `--udno`…) es un error y no se envía nada; el
  mensaje lista las opciones válidas. Si un valor empieza por `--`, escríbelo como `--title=--x`.
- `ID` de página es el número de su URL (`…/pages/123456/…`); también vale pegar la URL entera.
- `page-create` necesita un espacio: `--space CLAVE`, `defaultSpace` en la configuración
  (o `CONFLUENCE_SPACE`), o el espacio de la página `--parent`.
- Para editar una página existente:

  ```bash
  issue-tracking page-show 123456 --body > pagina.md   # editar pagina.md
  issue-tracking page-edit 123456 pagina.md --dry-run
  issue-tracking page-edit 123456 pagina.md
  ```

  `page-show` avisa de lo que no tiene equivalente en Markdown (macros, menciones, enlaces a otras
  páginas, diseño en columnas, celdas combinadas o con listas dentro, anchos y colores de tabla):
  eso se perdería al escribir el texto de vuelta. Si no avisa, la página sobrevive intacta. Con `--body` el aviso sale por la salida de error y el fichero queda
  limpio.
- Para cambiar solo una parte de una página usa `page-section` o `page-replace`: tocan únicamente
  esa sección o ese texto y el resto de la página queda exactamente igual (macros, columnas,
  menciones…), aunque `page-show` avise de que algo no tiene equivalente en Markdown.

  ```bash
  issue-tracking page-show 123456 --outline                  # ver los títulos
  issue-tracking page-section 123456 "Database" --dry-run <<'EOF'
  - Host: db2
  EOF
  issue-tracking page-replace 123456 "db1" "db2" --section "Setup > Database"
  ```

  - Una sección va de su título al siguiente título del mismo nivel o superior, así que incluye
    sus subsecciones. Si un título aparece dos veces, usa la ruta: `"Setup > Database"`.
  - `page-replace` solo cambia texto visible, nunca etiquetas, atributos, bloques de código ni la
    configuración de las macros. El texto debe estar dentro de un mismo tramo: en
    `Paso **uno**` no puedes cambiar `Paso uno` de una vez, pero sí `Paso` o `uno`.
  - Con varias coincidencias no cambia nada y las lista con su contexto: añade `--all`,
    `--section` o un texto más largo.
- `page-find` sin texto lista las páginas de `--space` (o de `defaultSpace`); con texto busca en
  todo el sitio salvo que pases `--space`.
- `create` comprueba antes el tipo de tarea; si no existe en el proyecto, lista los disponibles.
- `page-edit` con `--title` y sin texto (ni fichero ni entrada estándar con contenido) renombra
  la página sin tocar el contenido. Ojo: sustituir el contenido borra lo que hubiera (macros incluidas); si solo quieres
  añadir, usa `page-append`.

Markdown admitido: títulos `##`, párrafos, listas `-` y `1.` (anidadas con sangría), casillas
`- [ ]` / `- [x]`, citas `>`, tablas `| a | b |` (la primera fila es la cabecera; `\|` para una
barra dentro de una celda), separadores `---`, bloques de código, **negrita**, *cursiva* (con
asteriscos, no con guiones bajos), ~~tachado~~, `código`, enlaces y URLs sueltas. Funciona igual
en Jira y en Confluence; en Jira, lo que una cita o un elemento de lista no admite (títulos,
tablas, casillas) se convierte en un párrafo con el mismo texto.

## Notas

- `list` trae todas las páginas de resultados (de 100 en 100); con `--limit N` se queda en N y
  avisa si había más. `--jql` sustituye a proyecto, `--status` y `--all`; con `--dry-run` muestra
  la consulta sin lanzarla.
- Si Atlassian responde 429 (demasiadas peticiones), se reintenta hasta 3 veces respetando
  `Retry-After`; un 503 solo se reintenta en lecturas. Si una escritura agota el tiempo, el aviso
  recuerda que puede haberse aplicado: compruébalo antes de repetirla.
- `close` comprueba primero que existe la transición a `doneStatus`; si no, no toca la tarea.
- `check`, `result` y `close` releen la descripción justo antes de escribirla: si alguien la ha
  editado entretanto, no escriben nada y piden repetir el comando (Jira no tiene control de
  versiones en las tareas, así que queda un margen de milisegundos, no de minutos). Si el
  resultado sería idéntico, tampoco escriben.
- El token nunca se imprime ni se escribe en disco, y solo se envía a un sitio
  `*.atlassian.net`: cualquier otro `site` o `ATLASSIAN_SITE` se rechaza. `ISSUE_TRACKING_BASE_URL`
  es solo para los tests y únicamente acepta `http://127.0.0.1:PUERTO` (o `localhost`).
- Un solo sitio de Atlassian por configuración; los proyectos de ese sitio, todos.
- `page-append` usa la API v2 de páginas. Las _live docs_ de Confluence pueden no admitir esa
  edición: pruébalo antes con `--dry-run`.
- `npm test`: conversión de Markdown y todos los comandos contra un servidor falso de la API.
