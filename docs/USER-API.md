# User API reference — inspectable-rag

Base URL for a Supabase deployment:

```
$BASE = https://<project-ref>.supabase.co/functions/v1
```

Deploy the function under the name `rag`; it routes under `/rag`.

All responses are JSON. Success envelope: `{ "success": true, "data": {}, "meta": { "requestId": "...", "duration": 12, "timestamp": "..." } }`. Error envelope: `{ "success": false, "error": { "message": "...", "code": "...", "details": null }, "meta": {...} }`. `OPTIONS` preflight is handled.

Authentication: No caller authentication in code — whatever your deployment puts in front (JWT verification, gateway, rate limit) is the auth. Examples show an `Authorization` header where a typical Supabase deployment requires it to invoke a function.

---

## rag

Retrieval over `document_chunks` + `inverted_index`. No embeddings.

### POST `/rag/index` — index documents

Body:

| Name | Type | Default | Meaning |
|---|---|---|---|
| `documents` | array, required, non-empty | — | Documents to chunk and store |
| `chunk_size` | integer | `1000` | Max chars per chunk |
| `overlap` | integer | `100` | Overlap chars between chunks |

Each document: `source_type` (required, free-form string, e.g. `manual`, `technical`, `reference`), `source_id` (required, unique; multi-chunk docs get `#0`, `#1`, … suffixes), `project` (required), `title` (required), `content` (required), optional `category`, `collection`, `language` (default `en`), `reference`, `group_name`, `section`, `item_number`, `metadata`.
Re-indexing the same `source_id` upserts.

Response `data`: `{processed, chunks_created, errors[]}` — per-document
failures are collected in `errors`, not fatal. `400` if no documents.

```bash
curl -X POST "$BASE/rag/index" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" -d '{
  "documents": [{
    "source_type": "technical", "source_id": "doc-1", "project": "demo",
    "title": "Example", "content": "Text to make searchable..."
  }],
  "chunk_size": 1000, "overlap": 100
}'
```

### POST `/rag/search` — ranked search

Body: `query` (required, non-empty). Optional filters: `project`
(`"all"` = no filter), `source_types[]`, `collection`, `group_name`, `section`,
`item_number`; `limit` (default 10), `threshold` (default 0.1, minimum
normalised score 0–1), `expand_query` (default true; thesaurus expansion).

Response `data`: array of results, score descending, each
`{id, score, title, content (≤500 chars), full_content, source_type,
source_id, category, collection, reference, metadata, matched_terms}`.
`meta` also carries `query` and `expanded_terms` (when expansion on).

```bash
curl -X POST "$BASE/rag/search" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"query":"inspectable ranking","project":"demo","limit":5}'
```

### POST `/rag/query` — search + context assembly

Same body as search, plus `max_context_length` (default 4000 chars) and
`include_sources` (accepted, currently unused — sources are always
returned).

Response `data`: `{context, results, sources, total_results, query_expansion}`.
`context` is the assembled `[source_type] title:\ncontent` blocks that fit
the length budget, ready to paste into a prompt; `results` are the search
results actually used; `sources` are de-duplicated
`{source_id, source_type, title, reference, collection}`. No matches →
`context:""`, empty arrays, `total_results:0` (and no `query_expansion`).

```bash
curl -X POST "$BASE/rag/query" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"query":"inspectable ranking","max_context_length":2000}'
```

### POST `/rag/expand` — thesaurus expansion

Body: `{terms: string[]}` (required; missing `terms` throws → 500).
Response `data`: object mapping each term to its expanded term array
(includes the term itself; with the default empty thesaurus, each term maps
to `[term]`).

```bash
curl -X POST "$BASE/rag/expand" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" -d '{"terms":["car"]}'
```

### GET `/rag/stats`

`data: {total_chunks, total_indexed_terms, by_source_type[], by_project[],
timestamp}`.

### GET `/rag/health`

`data: {status:"healthy"|"degraded", version:"1.0.0",
database:"connected"|"error", features:["inverted_index","ngram_matching",
"tfidf","thesaurus_expansion"], timestamp}`.

Non-POST on index/search/query/expand → `400 VALIDATION_ERROR "Use POST"`.
Unknown path → `400 VALIDATION_ERROR "Unknown endpoint: …"`.

---
