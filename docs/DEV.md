# Developer reference — inspectable-rag

## Structure

```
README.md                  why/how, security model
LICENSE                    MIT
.env.example               environment variable names only
openapi.json               OpenAPI 3.1 API description
docs/USER-API.md           endpoints, parameters, examples
docs/DEV.md                this file
supabase/functions/
  rag/index.ts
```

Self-contained Deno TypeScript (`std@0.168.0` serve, `@supabase/supabase-js@2` via esm.sh). No `deno.json`. No migrations are shipped: the deployer provides the database schema and auth (share code, not a deployment).

Routing: the function strips `/rag` from the path. Deploy under that name: `supabase functions deploy rag`.

## Environment

Names only — set values as Supabase secrets, never in the repo:

| `SUPABASE_URL` | Project URL |
| `PLACEHOLDER_SUPABASE_SERVICE_ROLE_KEY` | Server-side only; never ship to clients |
| `PLACEHOLDER_APP_SUPABASE_SERVICE_ROLE_KEY` | Fallback name if the above is unset |

## Tables (deployer-provided schema)

No migrations or SQL are shipped. The deployer creates, in their own
database, tables with the columns the code uses:

- `document_chunks`: `id`, `source_type` (free-form text), `source_id`
  (unique), `project`, `title`, `content`, `keywords`/`bigrams`/`trigrams`
  (text arrays), `category`, `collection`, `language`, `reference`,
  `group_name`, `section`, `item_number`, `weight`, `metadata` (JSONB).
- `inverted_index`: `id`, `term`, `chunk_id` (FK to document_chunks,
  cascade delete), `term_type` (`keyword|bigram|trigram`), `frequency`;
  unique (`term`, `chunk_id`).

Indexes, constraints, access policies, and auth are the deployer's
choice for their deployment.

## Deploy

```bash
supabase link --project-ref <ref>
# deployer: provide schema + auth, set secrets first (see Tables)
supabase functions deploy rag
supabase functions serve rag   # local run
```

Before exposing: enable JWT verification or a gateway/signed-request check where applicable, add rate limiting, restrict the `*` CORS origin in code to your domains.

## Extending / notes

- **Thesaurus**: `DOMAIN_THESAURUS` in `index.ts` is empty by design. Add your corpus vocabulary, e.g. `{ "car": ["automobile", "vehicle"] }`. Expansion is symmetric.
- **Scoring**: keyword ×1, bigram ×2, combined `base*0.3 + tfidf*0.7`, metadata boosts collection ×1.2 / group_name ×1.3 / section ×1.4 / item_number ×1.5, normalised `min(1, score/10)`, threshold default 0.1. Change weights with a fixture corpus and before/after rankings, not by feel.

