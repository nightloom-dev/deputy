# Landing page

Source of the public home page (ADR-0034): a night train on WebGL that stops where the deputy decides.

```bash
npm ci
npm run build   # writes index.html and assets/ into src/deputy/pages/landing/
```

- `<!-- @name -->` in `index.html` is filled by the build (`src/ui/partials.ts`), `<!-- @live:name -->` by the server (`src/deputy/pages/home.ts`).
- The pictures of the ride live only in `src/deputy/pages/landing/ride/`. The server gives that folder out as `/landing/`.
- The night in `src/data/sample.ts` is made up, and the page says so.
