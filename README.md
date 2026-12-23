# Eximio (demo)

Eximio es una app web de finanzas personales. Sirve para:

- Cargar gastos y ver el mes en curso: cuánto gastaste, en qué categorías y con qué medio de pago.
- Organizar la plata en fondos (por ejemplo, "Casa" o "Viaje") y compartirlos.
- Registrar ingresos y repartirlos entre fondos.
- Llevar gastos recurrentes.
- Conciliar el resumen de una tarjeta (PDF o foto) contra lo cargado. La lectura del resumen usa IA.
- Revisar lo cargado en "Despioje": aprobar lo dudoso y aceptar sugerencias de categoría.

Esta copia es una demo para ver cómo funciona la app. No tiene login: corre siempre con un
único usuario de demo y arranca con la base vacía.

## Cómo correrla

Necesitas Node.js 22.15 o superior.

```bash
npm ci
npm start
```

Después abre <http://localhost:3001> en el navegador.

La primera vez se crea la base SQLite en `data/budget.db`, con el usuario de demo, las
categorías por defecto y el medio de pago "Efectivo". Para empezar de cero, borra la carpeta `data/`.

## Configuración (opcional)

Copia `.env.example` a `.env` y completa lo que necesites:

| Variable | Para qué sirve |
|---|---|
| `ANTHROPIC_API_KEY` | Activa la lectura de resúmenes y las sugerencias con IA. Sin ella, el resto de la app funciona igual. |
| `PORT` | Puerto del servidor. Por defecto, `3001`. |
| `HOST` | Dirección donde escucha. Por defecto, `127.0.0.1` (solo tu máquina). |
| `DB_PATH` | Ruta del archivo SQLite. Por defecto, `./data/budget.db`. |

**Seguridad:** la demo no tiene login. No cambies `HOST` a `0.0.0.0`: eso la publica en tu red
y cualquiera que llegue a tu máquina podría usarla (y gastar tu `ANTHROPIC_API_KEY`). Además, el
servidor solo responde a pedidos dirigidos a `localhost`, `127.0.0.1` o `[::1]`, así que desde otra
máquina igual va a contestar 403.

La app consulta APIs públicas de cotización del dólar para convertir montos en USD.

## Stack

Node.js (ESM) + Express + SQLite (`better-sqlite3`) en el servidor. El frontend es HTML, CSS y
JavaScript sin build, en `public/`.
