# Security Policy

## Reporting a vulnerability

Please **do not** open public issues for security problems. Report privately to the project's security
contact (to be designated by the operating institution before any public release) with steps to reproduce.
We aim to acknowledge within 3 working days.

## Supported versions

Pre-release (0.x). Only the `main` branch receives fixes.

## Security & privacy principles

Trafik Gözü processes personal data (citizen identity, location, images of vehicles and people) and must
comply with **KVKK (Law No. 6698)**. Design principles:

- **Data minimisation** – collect only what a report needs; precise location is shared with explicit consent.
- **On-premise processing** – no evidence or personal data is sent to third-party clouds or AI APIs.
- **Human decision** – AI is advisory; every enforcement decision is made and recorded by an authorised person.
- **Evidence integrity** – media are hashed (SHA-256) on ingestion; chain of custody is audit-logged.
- **Least privilege** – services run as non-root, on internal networks, with no unnecessary published ports.
- **Secrets** – never committed; supplied via environment / secret store. `npm run check:secrets` enforces basic hygiene.
- **Mobile** – tokens will be stored only in the OS keystore (`expo-secure-store`), never in AsyncStorage.

Implemented and planned controls are in [docs/security/README.md](docs/security/README.md).
