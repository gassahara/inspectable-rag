/**
 * inspectable-rag - lexical document retrieval
 *
 * Inverted index + TF-IDF + n-gram matching + thesaurus expansion.
 * No embeddings, no vector database.
 *
 * Endpoints:
 * - POST /rag/index  - Index documents
 * - POST /rag/search - Ranked search
 * - POST /rag/query  - Search + context assembly
 * - GET  /rag/stats  - Index statistics
 * - GET  /rag/health - Health
 * - POST /rag/expand - Expand query terms
 *
 * Share code, not a deployment: the deployer provides the database
 * schema (document_chunks + inverted_index, columns as used below),
 * authentication, JWT verification, and rate limiting.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// ============================================================================
// CORS & CONFIG
// ============================================================================

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Request-ID",
  "Access-Control-Max-Age": "86400"
};

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by',
  'from', 'as', 'is', 'was', 'are', 'were', 'be', 'been', 'being', 'have', 'has', 'had',
  'do', 'does', 'did', 'will', 'would', 'could', 'should', 'may', 'might', 'must',
  'this', 'that', 'these', 'those', 'i', 'you', 'he', 'she', 'it', 'we', 'they',
  'my', 'your', 'his', 'her', 'its', 'our', 'their', 'what', 'which', 'who', 'when',
  'where', 'why', 'how', 'all', 'each', 'few', 'more', 'most', 'other', 'some', 'such',
  'no', 'nor', 'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very', 'can', 'just',
  '的', '了', '在', '是', '我', '有', '和', '就', '不', '人', '都', '一', '一个', '上', '也',
  '很', '到', '说', '要', '去', '你', '会', '着', '没有', '看', '好', '自己', '这', '那'
]);

// Synonym expansion: supply your own thesaurus for your corpus.
// Example: { "car": ["automobile", "vehicle"] }
const DOMAIN_THESAURUS: Record<string, string[]> = {};

// ============================================================================
// ERROR HANDLING
// ============================================================================

class AppError extends Error {
  constructor(
    message: string,
    public statusCode: number = 500,
    public errorCode: string = "INTERNAL_ERROR",
    public details?: any
  ) {
    super(message);
    this.name = this.constructor.name;
  }
}

class ValidationError extends AppError {
  constructor(message: string, details?: any) {
    super(message, 400, "VALIDATION_ERROR", details);
  }
}

// ============================================================================
// LOGGING
// ============================================================================

function log(level: number, message: string, meta?: any) {
  const levels = ["ERROR", "WARN", "INFO", "DEBUG", "TRACE"];
  console.log(JSON.stringify({
    timestamp: new Date().toISOString(),
    level: levels[level] || "UNKNOWN",
    message,
    ...meta
  }));
}

function generateRequestId(): string {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 15)}`;
}

// ============================================================================
// RESPONSE HELPERS
// ============================================================================

function createSuccessResponse(data: any, requestId: string, startTime: number, meta?: any) {
  return {
    success: true,
    data,
    meta: {
      requestId,
      duration: Date.now() - startTime,
      timestamp: new Date().toISOString(),
      ...meta
    }
  };
}

function createErrorResponse(error: AppError | Error, requestId: string) {
  const statusCode = error instanceof AppError ? error.statusCode : 500;
  return {
    success: false,
    error: error instanceof AppError
      ? { message: error.message, code: error.errorCode, details: error.details }
      : { message: error.message || "Unexpected error", code: "INTERNAL_ERROR" },
    meta: { requestId, timestamp: new Date().toISOString() }
  };
}

// ============================================================================
// SUPABASE CLIENT
// ============================================================================

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("PLACEHOLDER_SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("PLACEHOLDER_APP_SUPABASE_SERVICE_ROLE_KEY") || "";

if (!SUPABASE_SERVICE_KEY) {
  console.error("[ERROR] PLACEHOLDER_SUPABASE_SERVICE_ROLE_KEY not set. Please set it via: supabase secrets set PLACEHOLDER_SUPABASE_SERVICE_ROLE_KEY=your_key");
}

let supabaseClient: any = null;
function getSupabase() {
  if (!supabaseClient) {
    supabaseClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
  }
  return supabaseClient;
}

// ============================================================================
// TEXT PROCESSING UTILITIES
// ============================================================================

/**
 * Tokenize text into words
 */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\w\s\u4e00-\u9fa5]/g, ' ')  // Keep Chinese chars
    .split(/\s+/)
    .filter(w => w.length > 1 && !STOP_WORDS.has(w));
}

/**
 * Generate n-grams (2 and 3 word phrases)
 */
function generateNgrams(words: string[]): string[] {
  const ngrams: string[] = [];
  
  // Bigrams
  for (let i = 0; i < words.length - 1; i++) {
    ngrams.push(`${words[i]} ${words[i + 1]}`);
  }
  
  // Trigrams
  for (let i = 0; i < words.length - 2; i++) {
    ngrams.push(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  }
  
  return ngrams;
}

/**
 * Expand query with domain-specific synonyms
 */
function expandQuery(terms: string[]): string[] {
  const expanded = new Set(terms);
  
  for (const term of terms) {
    // Check direct matches
    if (DOMAIN_THESAURUS[term]) {
      DOMAIN_THESAURUS[term].forEach(syn => expanded.add(syn));
    }
    
    // Check if term is in any synonym list
    for (const [key, synonyms] of Object.entries(DOMAIN_THESAURUS)) {
      if (synonyms.includes(term) || key === term) {
        expanded.add(key);
        synonyms.forEach(syn => expanded.add(syn));
      }
    }
  }
  
  return Array.from(expanded);
}

/**
 * Calculate TF-IDF score for a term in a document
 * Simplified version without document frequency (use inverse chunk count)
 */
function calculateTfIdf(term: string, chunkText: string, totalChunks: number, termDocFreq: number): number {
  // Term frequency (simple count)
  const regex = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
  const tf = (chunkText.match(regex) || []).length;
  
  if (tf === 0) return 0;
  
  // Inverse document frequency
  const idf = Math.log(totalChunks / (termDocFreq + 1)) + 1;
  
  // TF-IDF
  return tf * idf;
}

/**
 * Calculate Jaccard similarity between two sets
 */
function jaccardSimilarity(set1: Set<string>, set2: Set<string>): number {
  const intersection = new Set([...set1].filter(x => set2.has(x)));
  const union = new Set([...set1, ...set2]);
  return intersection.size / union.size;
}

// ============================================================================
// DOCUMENT CHUNK PROCESSING
// ============================================================================

interface DocumentChunk {
  id?: string;
  source_type: string; // free-form, e.g. manual | technical | reference
  source_id: string;
  project: string;
  title: string;
  content: string;
  content_vector?: number[];  // Placeholder for future real vectors
  keywords: string[];
  bigrams: string[];
  trigrams: string[];
  category?: string;
  collection?: string;
  language: string;
  reference?: string; // external reference / citation id
  group_name?: string;
  section?: string;
  item_number?: number;
  weight: number;      // Importance score
  metadata?: any;
}

interface IndexRequest {
  documents: Array<{
    source_type: string;
    source_id: string;
    project: string;
    title: string;
    content: string;
    category?: string;
    collection?: string;
    language?: string;
    reference?: string;
    group_name?: string;
    section?: string;
    item_number?: number;
    metadata?: any;
  }>;
  chunk_size?: number;  // Max chars per chunk (default: 1000)
  overlap?: number;     // Overlap between chunks (default: 100)
}

/**
 * Split document into overlapping chunks
 */
function createChunks(doc: any, chunkSize: number = 1000, overlap: number = 100): DocumentChunk[] {
  const chunks: DocumentChunk[] = [];
  const content = doc.content || '';
  
  if (content.length <= chunkSize) {
    // Single chunk
    const tokens = tokenize(content);
    chunks.push({
      source_type: doc.source_type,
      source_id: doc.source_id,
      project: doc.project,
      title: doc.title,
      content: content,
      keywords: tokens,
      bigrams: generateNgrams(tokens).filter((_, i) => i % 2 === 0), // Sample bigrams
      trigrams: generateNgrams(tokens).filter((_, i) => i % 3 === 0), // Sample trigrams
      category: doc.category,
      collection: doc.collection,
      language: doc.language || 'en',
      reference: doc.reference,
      group_name: doc.group_name,
      section: doc.section,
      item_number: doc.item_number,
      weight: 1.0,
      metadata: doc.metadata
    });
  } else {
    // Multiple chunks with overlap
    let start = 0;
    let chunkIndex = 0;
    
    while (start < content.length) {
      const end = Math.min(start + chunkSize, content.length);
      const chunkContent = content.substring(start, end);
      const tokens = tokenize(chunkContent);
      
      chunks.push({
        source_type: doc.source_type,
        source_id: `${doc.source_id}#${chunkIndex}`,
        project: doc.project,
        title: `${doc.title} (Part ${chunkIndex + 1})`,
        content: chunkContent,
        keywords: tokens,
        bigrams: generateNgrams(tokens).filter((_, i) => i % 2 === 0),
        trigrams: generateNgrams(tokens).filter((_, i) => i % 3 === 0),
        category: doc.category,
        collection: doc.collection,
        language: doc.language || 'en',
        reference: doc.reference,
        group_name: doc.group_name,
        section: doc.section,
        item_number: doc.item_number,
        weight: 1.0,
        metadata: { ...doc.metadata, chunk_index: chunkIndex, total_chunks: Math.ceil(content.length / (chunkSize - overlap)) }
      });
      
      start += chunkSize - overlap;
      chunkIndex++;
    }
  }
  
  return chunks;
}

// ============================================================================
// DATABASE OPERATIONS
// ============================================================================

async function storeDocumentChunk(chunk: DocumentChunk): Promise<string> {
  const { data, error } = await getSupabase()
    .from('document_chunks')
    .upsert({
      source_type: chunk.source_type,
      source_id: chunk.source_id,
      project: chunk.project,
      title: chunk.title,
      content: chunk.content,
      keywords: chunk.keywords,
      bigrams: chunk.bigrams,
      trigrams: chunk.trigrams,
      category: chunk.category,
      collection: chunk.collection,
      language: chunk.language,
      reference: chunk.reference,
      group_name: chunk.group_name,
      section: chunk.section,
      item_number: chunk.item_number,
      weight: chunk.weight,
      metadata: chunk.metadata
    }, { onConflict: 'source_id' })
    .select('id')
    .single();
  
  if (error) {
    throw new AppError(`Failed to store chunk: ${error.message}`, 500, "DB_ERROR");
  }
  
  // Store keywords in inverted index
  await updateInvertedIndex(data.id, chunk.keywords, 'keyword');
  await updateInvertedIndex(data.id, chunk.bigrams, 'bigram');
  await updateInvertedIndex(data.id, chunk.trigrams, 'trigram');
  
  return data.id;
}

async function updateInvertedIndex(chunkId: string, terms: string[], type: string): Promise<void> {
  // Batch insert terms
  const inserts = terms.map(term => ({
    term: term.toLowerCase(),
    chunk_id: chunkId,
    term_type: type,
    frequency: 1  // Could be actual frequency
  }));
  
  if (inserts.length === 0) return;
  
  // Use upsert to handle duplicates
  const { error } = await getSupabase()
    .from('inverted_index')
    .upsert(inserts, { 
      onConflict: 'term,chunk_id',
      ignoreDuplicates: true 
    });
  
  if (error) {
    log(1, `Inverted index error: ${error.message}`);
  }
}

// ============================================================================
// SEARCH OPERATIONS
// ============================================================================

interface SearchRequest {
  query: string;
  project?: string;
  source_types?: string[];
  collection?: string;
  group_name?: string;
  section?: string;
  item_number?: number;
  limit?: number;
  threshold?: number;  // Minimum score (0-1)
  expand_query?: boolean;  // Use thesaurus expansion
}

async function searchDocuments(req: SearchRequest): Promise<any[]> {
  const startTime = Date.now();
  const limit = req.limit || 10;
  const threshold = req.threshold || 0.1;
  
  // 1. Parse and expand query
  const queryTerms = tokenize(req.query);
  const searchTerms = req.expand_query !== false 
    ? expandQuery(queryTerms)
    : queryTerms;
  
  log(4, `[RAG] Search terms: ${searchTerms.join(', ')}`);
  
  // 2. Search by keywords (inverted index)
  const keywordMatches = await searchByTerms(searchTerms, 'keyword', req);
  
  // 3. Search by bigrams for phrase matching
  const queryBigrams = generateNgrams(queryTerms);
  const bigramMatches = queryBigrams.length > 0 
    ? await searchByTerms(queryBigrams.slice(0, 5), 'bigram', req)  // Top 5 bigrams
    : [];
  
  // 4. Combine and score results
  const scores = new Map<string, number>();
  const chunks = new Map<string, any>();
  
  // Score keyword matches (base score)
  keywordMatches.forEach(match => {
    const current = scores.get(match.chunk_id) || 0;
    scores.set(match.chunk_id, current + match.frequency * 1.0);
    chunks.set(match.chunk_id, match.document_chunks);
  });
  
  // Score bigram matches (boost for phrase matches)
  bigramMatches.forEach(match => {
    const current = scores.get(match.chunk_id) || 0;
    scores.set(match.chunk_id, current + match.frequency * 2.0);  // Bigrams weighted 2x
    if (!chunks.has(match.chunk_id)) {
      chunks.set(match.chunk_id, match.document_chunks);
    }
  });
  
  // 5. Calculate TF-IDF scores and filter
  const results: any[] = [];
  const totalChunks = await getTotalChunkCount();
  
  for (const [chunkId, baseScore] of scores) {
    const chunk = chunks.get(chunkId);
    if (!chunk) continue;
    
    // Calculate TF-IDF for all query terms
    let tfidfScore = 0;
    for (const term of searchTerms) {
      const termFreq = await getTermDocFrequency(term, 'keyword');
      const score = calculateTfIdf(term, chunk.content, totalChunks, termFreq);
      tfidfScore += score;
    }
    
    // Combined score: base + TF-IDF + metadata boosts
    let finalScore = (baseScore * 0.3) + (tfidfScore * 0.7);
    
    // Metadata boosts
    if (req.collection && chunk.collection === req.collection) finalScore *= 1.2;
    if (req.group_name && chunk.group_name === req.group_name) finalScore *= 1.3;
    if (req.section && chunk.section === req.section) finalScore *= 1.4;
    if (req.item_number && chunk.item_number === req.item_number) finalScore *= 1.5;
    
    // Normalize score (0-1)
    finalScore = Math.min(1, finalScore / 10);
    
    if (finalScore >= threshold) {
      results.push({
        id: chunkId,
        score: finalScore,
        title: chunk.title,
        content: chunk.content.substring(0, 500) + (chunk.content.length > 500 ? '...' : ''),
        full_content: chunk.content,
        source_type: chunk.source_type,
        source_id: chunk.source_id,
        category: chunk.category,
        collection: chunk.collection,
        reference: chunk.reference,
        metadata: chunk.metadata,
        matched_terms: searchTerms.filter(t => 
          chunk.keywords.includes(t) || 
          chunk.content.toLowerCase().includes(t)
        )
      });
    }
  }
  
  // Sort by score descending
  results.sort((a, b) => b.score - a.score);
  
  log(2, `[RAG] Search completed in ${Date.now() - startTime}ms, found ${results.length} results`);
  
  return results.slice(0, limit);
}

async function searchByTerms(terms: string[], type: string, filters: SearchRequest): Promise<any[]> {
  if (terms.length === 0) return [];
  
  let query = getSupabase()
    .from('inverted_index')
    .select(`
      chunk_id,
      term_type,
      frequency,
      document_chunks!inner(*)
    `)
    .in('term', terms)
    .eq('term_type', type);
  
  // Apply filters
  if (filters.project && filters.project !== 'all') {
    query = query.eq('document_chunks.project', filters.project);
  }
  if (filters.source_types && filters.source_types.length > 0) {
    query = query.in('document_chunks.source_type', filters.source_types);
  }
  if (filters.collection) {
    query = query.eq('document_chunks.collection', filters.collection);
  }
  if (filters.group_name) {
    query = query.eq('document_chunks.group_name', filters.group_name);
  }
  if (filters.section) {
    query = query.eq('document_chunks.section', filters.section);
  }
  if (filters.item_number) {
    query = query.eq('document_chunks.item_number', filters.item_number);
  }
  
  const { data, error } = await query.limit(100);
  
  if (error) {
    log(1, `Search error: ${error.message}`);
    return [];
  }
  
  return data || [];
}

async function getTotalChunkCount(): Promise<number> {
  const { count, error } = await getSupabase()
    .from('document_chunks')
    .select('*', { count: 'exact', head: true });
  
  return count || 1000;  // Default to avoid division by zero
}

async function getTermDocFrequency(term: string, type: string): Promise<number> {
  const { count, error } = await getSupabase()
    .from('inverted_index')
    .select('*', { count: 'exact', head: true })
    .eq('term', term.toLowerCase())
    .eq('term_type', type);
  
  return count || 0;
}

// ============================================================================
// RAG QUERY ASSEMBLY
// ============================================================================

interface RAGQueryRequest extends SearchRequest {
  max_context_length?: number;  // Max chars for context (default: 4000)
  include_sources?: boolean;    // Include source citations
}

async function assembleRAGContext(req: RAGQueryRequest): Promise<any> {
  // Search for relevant documents
  const results = await searchDocuments(req);
  
  if (results.length === 0) {
    return {
      context: "",
      results: [],
      sources: [],
      total_results: 0
    };
  }
  
  // Assemble context from results
  const maxLength = req.max_context_length || 4000;
  let context = "";
  const sources: any[] = [];
  const usedResults: any[] = [];
  
  for (const result of results) {
    const resultText = `[${result.source_type}] ${result.title}:\n${result.full_content}\n\n`;
    
    if (context.length + resultText.length > maxLength) {
      break;
    }
    
    context += resultText;
    usedResults.push(result);
    
    // Track unique sources
    if (!sources.find(s => s.source_id === result.source_id)) {
      sources.push({
        source_id: result.source_id,
        source_type: result.source_type,
        title: result.title,
        reference: result.reference,
        collection: result.collection
      });
    }
  }
  
  return {
    context: context.trim(),
    results: usedResults,
    sources,
    total_results: results.length,
    query_expansion: req.expand_query !== false 
      ? expandQuery(tokenize(req.query))
      : tokenize(req.query)
  };
}

// ============================================================================
// HANDLERS
// ============================================================================

async function handleIndex(req: IndexRequest, requestId: string, startTime: number): Promise<Response> {
  log(2, `[RAG] Indexing ${req.documents.length} documents`);
  
  if (!req.documents || req.documents.length === 0) {
    throw new ValidationError("No documents provided");
  }
  
  const results = {
    processed: 0,
    chunks_created: 0,
    errors: [] as string[]
  };
  
  for (const doc of req.documents) {
    try {
      const chunks = createChunks(doc, req.chunk_size, req.overlap);
      
      for (const chunk of chunks) {
        await storeDocumentChunk(chunk);
        results.chunks_created++;
      }
      
      results.processed++;
    } catch (e: any) {
      results.errors.push(`Failed to index ${doc.source_id}: ${e.message}`);
      log(1, `Index error for ${doc.source_id}: ${e.message}`);
    }
  }
  
  return new Response(
    JSON.stringify(createSuccessResponse(results, requestId, startTime)),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
}

async function handleSearch(req: SearchRequest, requestId: string, startTime: number): Promise<Response> {
  if (!req.query || req.query.trim().length === 0) {
    throw new ValidationError("Query is required");
  }
  
  const results = await searchDocuments(req);
  
  return new Response(
    JSON.stringify(createSuccessResponse(results, requestId, startTime, {
      query: req.query,
      expanded_terms: req.expand_query !== false ? expandQuery(tokenize(req.query)) : undefined
    })),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
}

async function handleQuery(req: RAGQueryRequest, requestId: string, startTime: number): Promise<Response> {
  if (!req.query || req.query.trim().length === 0) {
    throw new ValidationError("Query is required");
  }
  
  const ragContext = await assembleRAGContext(req);
  
  return new Response(
    JSON.stringify(createSuccessResponse(ragContext, requestId, startTime, {
      query: req.query
    })),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
}

async function handleExpand(req: { terms: string[] }, requestId: string, startTime: number): Promise<Response> {
  const expanded: Record<string, string[]> = {};
  
  for (const term of req.terms) {
    expanded[term] = expandQuery([term]);
  }
  
  return new Response(
    JSON.stringify(createSuccessResponse(expanded, requestId, startTime)),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
}

async function handleStats(requestId: string): Promise<Response> {
  const { count: totalChunks } = await getSupabase()
    .from('document_chunks')
    .select('*', { count: 'exact', head: true });
  
  const { count: totalTerms } = await getSupabase()
    .from('inverted_index')
    .select('*', { count: 'exact', head: true });
  
  // Get counts by source type
  const { data: typeCounts } = await getSupabase()
    .from('document_chunks')
    .select('source_type, count')
    .group('source_type');
  
  // Get counts by project
  const { data: projectCounts } = await getSupabase()
    .from('document_chunks')
    .select('project, count')
    .group('project');
  
  const stats = {
    total_chunks: totalChunks || 0,
    total_indexed_terms: totalTerms || 0,
    by_source_type: typeCounts || [],
    by_project: projectCounts || [],
    timestamp: new Date().toISOString()
  };
  
  return new Response(
    JSON.stringify(createSuccessResponse(stats, requestId, Date.now())),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
}

async function handleHealth(requestId: string): Promise<Response> {
  // Test DB connectivity
  let dbStatus = "unknown";
  try {
    const { error } = await getSupabase()
      .from('document_chunks')
      .select('id', { count: 'exact', head: true });
    dbStatus = error ? "error" : "connected";
  } catch (e) {
    dbStatus = "error";
  }
  
  return new Response(
    JSON.stringify(createSuccessResponse({
      status: dbStatus === "connected" ? "healthy" : "degraded",
      version: "1.0.0",
      database: dbStatus,
      features: ["inverted_index", "ngram_matching", "tfidf", "thesaurus_expansion"],
      timestamp: new Date().toISOString()
    }, requestId, Date.now())),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
}

// ============================================================================
// MAIN SERVER
// ============================================================================

serve(async (req: Request) => {
  const startTime = Date.now();
  const requestId = req.headers.get("X-Request-ID") || generateRequestId();
  
  log(2, `[BOOT] rag invoked: ${req.method} ${req.url}`, { requestId });
  
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  
  try {
    const url = new URL(req.url);
    const path = url.pathname.replace("/rag", "").replace(/^\//, "");
    
    switch (path) {
      case "health":
        return await handleHealth(requestId);
      
      case "stats":
        return await handleStats(requestId);
      
      case "index": {
        if (req.method !== "POST") throw new ValidationError("Use POST");
        const body = await req.json();
        return await handleIndex(body, requestId, startTime);
      }
      
      case "search": {
        if (req.method !== "POST") throw new ValidationError("Use POST");
        const body = await req.json();
        return await handleSearch(body, requestId, startTime);
      }
      
      case "query": {
        if (req.method !== "POST") throw new ValidationError("Use POST");
        const body = await req.json();
        return await handleQuery(body, requestId, startTime);
      }
      
      case "expand": {
        if (req.method !== "POST") throw new ValidationError("Use POST");
        const body = await req.json();
        return await handleExpand(body, requestId, startTime);
      }
      
      default:
        throw new ValidationError(`Unknown endpoint: ${path}`);
    }
    
  } catch (error: any) {
    log(0, `[ERROR] ${error.message}`, { requestId, stack: error.stack });
    const statusCode = error instanceof AppError ? error.statusCode : 500;
    
    return new Response(
      JSON.stringify(createErrorResponse(error, requestId)),
      { status: statusCode, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});

log(2, "[BOOT] rag function loaded and ready");
