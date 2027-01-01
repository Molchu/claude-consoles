# Consolas de Claude

[English](README.en.md)

Organiza tus sesiones de [Claude Code](https://code.claude.com/docs) por **grupo** (empresa o proyecto) y **consola**, en una sola ventana. Cada consola guarda su contexto en un archivo `.md` que Claude mantiene al día, para que puedas abrir una sesión nueva sin volver a explicar todo.

![Consolas de Claude con datos de ejemplo](docs/captura.png)

> Proyecto independiente de la comunidad. No está afiliado a Anthropic ni respaldado por ella.

## Qué hace

- **Terminales reales:** cada consola es un `claude` completo que sigue corriendo aunque cierres la ventana.
- **Contexto en un archivo:** Claude lee el `.md` al empezar y un hook le pide actualizarlo al terminar cada turno (se puede desactivar por consola).
- **Renovar sesión:** cuando el contexto se llena, Claude escribe el traspaso en el `.md` y se abre una sesión limpia que retoma desde ahí. Puede ser automático.
- **Uso de contexto y modelo** a la vista, con avisos al 70 % y al 85 % (ajustable).
- **Avisos** cuando una consola termina, te pide permiso o te hace una pregunta.
- **Nada se pierde al compactar:** antes de que Claude Code compacte la conversación, se le pide conservar lo que falte en el `.md`, y justo después, pasarlo al archivo.
- **Reglas generales** que se aplican a todas las consolas.

La interfaz está en español e inglés: toma el idioma de tu navegador y se cambia en Ajustes.

## Requisitos

- macOS. En Linux debería funcionar desde el navegador, pero no está probado. Windows no es compatible.
- [Node.js](https://nodejs.org) 20 o superior.
- [Claude Code](https://code.claude.com/docs) instalado y con la sesión iniciada (`claude` debe funcionar en tu terminal).
- En macOS, las herramientas de Apple: `xcode-select --install`.

## Instalación

```bash
git clone https://github.com/Molchu/consolas-de-claude.git
cd consolas-de-claude
npm install
npm start
```

Abre http://127.0.0.1:4600, crea un grupo, crea una consola y pulsa **Iniciar**. La primera vez en cada carpeta, Claude pregunta si confías en ella: baja con la flecha a **Yes, I trust this folder** y pulsa Enter.

### App para Mac (opcional)

```bash
npm run app
```

Compila **Consolas de Claude** en `~/Applications` y deja un acceso en el Escritorio. Abre su propia ventana y arranca el servidor sola. Si mueves la carpeta del proyecto, vuelve a ejecutar el comando.

Cerrar la ventana no detiene las consolas. Para apagar todo: Ajustes → **Apagar plataforma**.

### Actualizar

```bash
git pull && npm install
```

Después apaga y vuelve a abrir la plataforma.

## Permisos y seguridad

- **Por defecto Claude te pide permiso**, como siempre. En Ajustes puedes activar **Trabajar sin pedir permisos**, que usa `--dangerously-skip-permissions`: Claude ejecutará comandos y editará archivos sin preguntar. Actívalo solo si confías en el contenido de esas carpetas.
- La única excepción es el `.md` de contexto de cada consola: Claude puede leerlo y actualizarlo sin preguntar.
- El servidor solo escucha en `127.0.0.1` y rechaza peticiones de otros sitios web. No lo expongas a internet ni a tu red: quien entre puede ejecutar comandos en tu equipo.
- No hay telemetría. Tus datos quedan en `data/` y en las carpetas de tus grupos.
- No guardes contraseñas ni claves en los `.md` de contexto.

¿Encontraste un fallo de seguridad? Repórtalo en privado desde la pestaña **Security** del repositorio.

## Atajos

| Atajo | Acción |
|---|---|
| `⌘1` … `⌘9` | Ir a la consola N |
| `⌘⇧]` / `⌘⇧[` | Consola siguiente / anterior |
| `⌘J` | Siguiente consola que te espera |
| `⌘K` | Buscar |

## Configuración

Casi todo está en Ajustes. También puedes usar variables de entorno:

| Variable | Para qué sirve | Por defecto |
|---|---|---|
| `PORT` | Puerto del servidor | `4600` |
| `CLAUDE_BIN` | Ruta de `claude`, si no se encuentra sola | se detecta |
| `CONSOLAS_DATA` | Carpeta de datos | `data/` |

Los grupos se crean en `~/Documents/empresas/<grupo>` (`~/Documents/projects` si empiezas en inglés); puedes cambiar esa raíz en Ajustes.

## Cómo está hecho

| Archivo | Contenido |
|---|---|
| `server.mjs` | Servidor HTTP y WebSocket; abre las terminales con `node-pty` |
| `hook.mjs` | Hooks de Claude Code; solo actúan en sesiones abiertas desde aquí |
| `public/` | Interfaz, sin frameworks ni compilación. Las traducciones están en `i18n.js` |
| `mac/` | App nativa de macOS |

Las ideas, errores y mejoras son bienvenidos en [Issues](https://github.com/Molchu/consolas-de-claude/issues).

## Licencia

[MIT](LICENSE)
