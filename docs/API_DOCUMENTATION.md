# API Documentation

Contracts are defined in code in `packages/api-contracts` (Zod schemas), and
this document must agree with them.

Base URL (dev): `http://127.0.0.1:7410`

## Conventions

- JSON bodies, UTF-8. Max request body 1 MiB (raised for upload routes later).
- Every response carries an `x-request-id` header. A client-supplied
  `x-request-id` is accepted if it matches `^[A-Za-z0-9_-]{8,64}$`;
  otherwise the server generates one.
- Errors use one envelope:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "Human-readable, safe to show",
    "requestId": "req_01J...",
    "details": {}
  }
}
```

### Error codes

| HTTP | `code` | Retry? |
|---|---|---|
| 400 | `validation_failed` | no |
| 401 | `unauthenticated` | no |
| 403 | `forbidden` | no |
| 404 | `not_found` | no |
| 409 | `conflict` | no |
| 413 | `payload_too_large` | no |
| 429 | `rate_limited` | yes, after `retry-after` |
| 500 | `internal_error` | maybe |
| 502 | `upstream_error` | yes |
| 503 | `unavailable` | yes |
| 504 | `upstream_timeout` | yes |

## Implemented endpoints (M0)

### `GET /health`
Liveness and readiness. It does not require auth and never returns secrets.

```json
{
  "status": "ok",
  "service": "pexveth-backend",
  "version": "0.1.0",
  "uptimeSeconds": 12.3,
  "database": { "status": "ok", "driver": "pglite", "latencyMs": 1.2 }
}
```

`status` is `"degraded"` (HTTP 503) when the database check fails.

## Planned

| Endpoint | Milestone |
|---|---|
| `POST /app/auth/*` (desktop account flows) | M1 |
| `GET /app/providers`, `GET /app/models` | M2 |
| `/app/conversations/*` | M3 |
| `POST /v1/chat/completions` (OpenAI-compatible subset, SSE streaming) | M4 |
| `GET /v1/models` | M4 |
| `/app/api-keys/*`, `/app/usage/*`, `/app/virtual-models/*` | M4 |

Compatibility claims for `/v1` will list exactly which request fields are
honoured, ignored or rejected.
