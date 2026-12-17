# Stage "build": every dependency (dev ones too), the source, and the compiled dist/.
# docker compose's "tools" service runs this stage to run the tests and the load script.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
CMD ["npm", "test"]

# Stage "runtime": only production dependencies, the compiled code and the SQL migrations.
# The API instances, the migrate job (and later the workers) run this stage.
FROM node:24-alpine AS runtime
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
CMD ["node", "dist/main.js"]
