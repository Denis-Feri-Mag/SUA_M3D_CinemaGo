# Mila: defense guide

## Naloga 5: using cloud providers

### What is PaaS?

PaaS means "Platform as a Service". I give the provider my code (here: my repo with a Dockerfile) and it builds it, runs it, gives it a public HTTPS address and shows the logs. I do not manage a server or an operating system.

- **Render** is the PaaS that runs my heartbeat service.
- **Neon** gives me a PostgreSQL database that it manages (database as a service).

### What is a heartbeat?

A small message a service sends again and again to say "I am alive". Mine looks like this:

```json
{ "imeStoritve": "reviews-service", "status": "UP", "odzivniCasMs": 3 }
```

- `imeStoritve`: the name of the service
- `status`: `UP`, or `DOWN` if the service cannot reach its database
- `odzivniCasMs`: how long `SELECT 1` on its database took

### Why is the database in the cloud?

The monitor runs in the cloud, so its database must be reachable from there. A database on my laptop is off when my laptop is off. Also the disk of a free Render service is not permanent, so data saved inside the container would be lost on the next deploy.

### How do my services report to all 4 monitors?

`reviews` and `notifications` each have `src/heartbeat.js`. It reads `HEARTBEAT_URL_DENIS`, `HEARTBEAT_URL_MATEA`, `HEARTBEAT_URL_MILA` and `HEARTBEAT_URL_MARIJA`. Empty ones are skipped. On start and then 30 seconds after each round it sends `POST <url>/heartbeat` to every one, one after the other. The addresses come from `.env`, `docker-compose.yml` passes them to the containers. A monitor only gets heartbeats after its URL is in `.env`.

### How is UP or DOWN calculated?

The monitor takes the newest heartbeat of a service.

- **UP**: it said `UP` and it is at most **60 seconds** old
- **DOWN**: it is older than 60 seconds, or it said `DOWN`

It is calculated at the moment somebody asks, nothing is stored as "down". The database counts the age with its own clock.

### What happens if my cloud service is down?

My services log a `WARN` and continue to work, users do not notice. The other monitors still get the heartbeats. My monitor has a gap in its history for that time and shows current data again after the next heartbeat.

One weak point: the monitors are called one after another with a timeout of 60 seconds. If one does not answer at all (it hangs), the ones after it get the heartbeat late and can show DOWN for a short time.

### Likely questions

1. **What is the difference between IaaS, PaaS and SaaS?** IaaS: I rent a virtual machine and set up everything. PaaS: I bring code, the platform runs it. SaaS: I just use a finished app.
2. **Why push and not pull (why does the monitor not call the services)?** My services run on my laptop in Docker. The cloud cannot reach them, but they can reach the cloud.
3. **Why 30 and 60 seconds?** So one lost heartbeat does not mean DOWN. Two missed ones do.
4. **How do you protect the database password?** It is only in an environment variable (Render dashboard or `.env`, which git ignores). `.env.example` has placeholders.
5. **How do you prevent SQL injection?** All queries are parameterized (`$1`, `$2`).
6. **What is the index for?** `(service_name, received_at)` makes finding the newest heartbeats of one service fast.
7. **Why a connection pool?** Opening a connection to a cloud database is slow. The pool keeps at most 5 and uses them again.
8. **Why is the first request slow?** Free Render and Neon go to sleep when unused and need time to wake up.
9. **Why does the cloud monitor not send logs to RabbitMQ?** RabbitMQ runs only in our local Docker. Without `RABBITMQ_URL` the logger writes to stdout and Render shows it.
10. **What if two teammates run the system at the same time?** Both send the same service names, so the monitor shows UP if any copy is running. It cannot tell them apart.
11. **Is your monitor checked by somebody?** It has `/health`, which Render calls. It does not send heartbeats about itself.
