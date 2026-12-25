# inspectable-rag

Retrieval without a vector database: chunking, tokenisation, n-grams, an inverted index in Postgres, TF-IDF + Jaccard-style scoring, thesaurus expansion you supply. No embeddings, no pgvector — ranking you can read.

**Share code, not a deployment.** Source to study, fork, and deploy yourself. No hosted demo. Authentication, JWT verification, rate limiting, and CORS restriction are the deployer's responsibility unless stated otherwise below.

## Why

Embeddings need a model, a vector store, and faith that cosine similarity means relevance for your corpus. When someone asks *why this document?*, a vector cannot answer.

For small, terminology-heavy corpora — manuals, technical references — lexical retrieval is **inspectable**: every score decomposes into matched terms, frequencies, and named metadata boosts. It runs on free-tier Postgres and fails in ways you can debug by reading the index. Proof by re-execution: same corpus, same query, same ranking, every term accounted for.

## How

Deno edge function over Postgres: documents are chunked, tokenised, n-grammed, and stored in `document_chunks` + `inverted_index`. Search scores with keyword/bigram matches, TF-IDF, Jaccard-style normalisation, metadata boosts, and synonym expansion through a thesaurus **you** supply (empty by default). Honest status: **no embeddings, no pgvector**.

Trade-offs: no semantic matching beyond your thesaurus, ranking quality depends on corpus vocabulary, and scoring is a hand-tuned combination (base match + TF-IDF + metadata boosts, normalised 0–1), not a learned model. If you need paraphrase-level recall over a large corpus, use embeddings; this is for when inspectability beats recall.

## Security model

Uses a service-role key server-side and performs **no caller authentication** in code. Deployed as-is with JWT verification off, anyone who finds the endpoint can index and search/pollute the corpus. Add JWT verification, a gateway, or signed requests, plus rate limiting, before exposing it. Never ship the service-role key to clients. CORS is `*` in code — restrict it.

Secrets come from environment variables only (names in `.env.example`). No keys, project URLs, or tokens are in this repository.

## Documentation

- [docs/USER-API.md](docs/USER-API.md) — endpoints, parameters, responses, curl examples.
- [docs/DEV.md](docs/DEV.md) — structure, environment, tables, deploy, extending.
- [openapi.json](openapi.json) — OpenAPI 3.1 description of the HTTP API.

## Quickstart (deployer)

You provide the database schema and auth — no migrations are shipped
(share code, not a deployment). Create `document_chunks` and
`inverted_index` with the columns listed in [docs/DEV.md](docs/DEV.md),
set the secrets named in `.env.example`, then:

```bash
supabase functions deploy rag
curl -X POST "$BASE/rag/index" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" -d '{"documents":[{"source_type":"manual","source_id":"doc-1","project":"demo","title":"Example","content":"Text to make searchable..."}]}'
curl -X POST "$BASE/rag/search" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" -d '{"query":"searchable","project":"demo"}'
```

Authentication, JWT verification, rate limiting, and CORS restriction
are the deployer's responsibility.

## Fork / contact

Want to fork? You're welcome to. Questions or ideas about the project: drop a line through GitHub.

- Project: https://github.com/gassahara/inspectable-rag
- https://www.stykalabria.site/
