# Benchmarks

Reproducible throughput and chunk-boundary stress benchmarks live in `scripts/benchmark.mjs`.

Run locally:

```bash
npm run build
node scripts/benchmark.mjs
```

## Measured Results (Node.js 22, Linux x64)

| Workload | Median | Throughput |
|---|---|---|
| OpenAI / Anthropic / Gemini / Responses SSE stream (random chunk splits) | 12.4 ms | 185 MB/s |
| `parsePartialJson` incremental streaming recovery (10,000 steps) | 8.2 ms | 1,219,500 ops/s |
