# GoldyGoals

Plataforma API-first de metas, cuestionarios y recompensas con economía **GoldyCoin** para **parejas** (modo por defecto, 2 cuentas vinculadas y simétricas) e **instituciones educativas** (cursos, talleres, materias, eventos, docentes y estudiantes).

## Arquitectura

- `apps/api`: Backend REST (`/api/v1`) en Node.js + TypeScript + Fastify + Zod + `node:sqlite` + OpenAPI/Swagger (`/docs`) preparado para futuras apps cliente (móvil/desktop), endurecido con `@fastify/helmet` y `@fastify/rate-limit`.
- `apps/web`: Web MVP en React + Vite consumiendo `/api/v1` (servido por Nginx en Docker).

## Desarrollo local

```bash
# Instalar dependencias
npm install

# Ejecutar pruebas automatizadas de la API
npm test

# Verificar tipos TypeScript en API y Web
npm run typecheck

# Compilar producción
npm run build

# Desarrollo (ambos servicios juntos, Ctrl+C apaga ambos)
npm start

# O por separado en dos terminales
npm run dev:api   # http://localhost:3000 (OpenAPI en /docs)
npm run dev:web   # http://localhost:5173
```

## Despliegue con Docker

1. Crea tu archivo de variables de entorno a partir de `.env.example` y cambia `JWT_SECRET` y las credenciales iniciales:

```bash
cp .env.example .env
```

2. Levanta los contenedores (`api` + `web` con volumen persistente `goldygoals_data` para SQLite):

```bash
docker compose up -d --build
```

3. Accesos por defecto:
   - **Web MVP**: `http://localhost:8080`
   - **API REST (`/api/v1`)**: `http://localhost:3000` (y proxiada también en `http://localhost:8080/api/v1`)
   - **OpenAPI / Swagger (`/docs`)**: `http://localhost:3000/docs` (y `http://localhost:8080/docs`)
   - **Healthcheck**: `http://localhost:3000/health`

## Credenciales iniciales (Seed automático)

- **SuperAdmin de Plataforma**: `admin@goldygoals.local` / `Admin1234!` (configurable con `ADMIN_EMAIL` y `ADMIN_PASSWORD`).
- Desde el panel **Admin Plataforma**, el SuperAdmin crea instituciones y asigna su primer `INSTITUTION_ADMIN`.
- Los usuarios estándar que se registran sin código crean automáticamente un espacio en **pareja** (`PENDING_PAIRING`) y reciben un código de invitación para vincular la segunda cuenta.
