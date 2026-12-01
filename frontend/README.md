# CinemaGo frontend

React, TypeScript, Vite, CSS. Slovenian interface. All data is read from the real API; there is no demo mode or connect-backend button. The browser uses same-origin `/api` requests routed by Traefik. For local development `npm install` and `npm run dev` proxy `/api` to localhost:8080.

From the repository root, with Docker Desktop running:

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
docker compose -f docker-compose.yml -f docker-compose.dev.yml -f docker-compose.marija.yml config --quiet
docker compose -f docker-compose.yml -f docker-compose.dev.yml -f docker-compose.marija.yml up -d --build
```

Open http://localhost:8080/. Sign in as an admin to add movies, edit or delete them. The list is empty until a movie is added. Create screenings with the existing screenings Swagger at http://localhost:8080/api/screenings/docs/ using a real movie ID. The frontend shows screenings, seat availability, reservations, simulated payments, reviews and notifications. It uses Reservations for booking and reads both reservation and screening seat availability. Payments are simulated through the payments service and then the reservation is marked paid; a repeated attempt can finish the status update if payment already succeeded. These separate services need team-level coordination for atomicity, authorization and cross-service seat consistency. Do not enter real payment details.

The overlay is intentionally separate to avoid overwriting colleagues' changes to the common compose files. For permanent integration, the team can merge the overlay definitions into the base compose and update the dev menu/info table. Use the three `-f` files above until then.
