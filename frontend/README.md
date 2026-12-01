# CinemaGo frontend

React, TypeScript and Vite, served by nginx. Slovenian interface. All data comes from the real API through the gateway with same-origin `/api` requests.

## Run

Run `.\dev.ps1` on Windows or `./dev.sh` on Mac/Linux and choose `1`. Open http://localhost:8080/.

For development with hot reload run `npm install` and `npm run dev` in this folder. Vite proxies `/api` to http://localhost:8080, so the stack must be running.

## Use

Sign in as an admin to add, edit or delete movies. The list is empty until a movie is added. Create screenings in the screenings Swagger at http://localhost:8080/api/screenings/docs/ with a real movie ID.

The app shows screenings and free seats, books seats with reservations, simulates the payment (no real card data) and shows reviews and notifications.
