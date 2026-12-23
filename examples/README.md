# Examples

These examples import the built package from `../dist/index.js`, so they run from a checkout without installing anything else. They are not part of the npm package.

```sh
npm ci
npm run build
node examples/parse-stream.mjs
```

- [`parse-stream.mjs`](parse-stream.mjs) parses an OpenAI-compatible stream delivered in 7-byte chunks, rebuilds a tool call whose arguments arrive in two pieces, and reads those arguments with `parsePartialJson` while they are still incomplete.
