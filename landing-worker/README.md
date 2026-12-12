# ArtGod Landing Worker

Landing site served directly by a Cloudflare Worker, plus build-time staged
static assets for the interactive 3D development timeline at `/timeline/`.

## Files

- `src/index.ts` Worker handler returning the landing HTML, redirecting
  `/timeline` to `/timeline/`, and delegating static assets to `ASSETS`.
- `public/intro.jpg` 1024x1024 splash image shown at page top.
- `public/timeline/` gitignored build-time output staged from
  `architecture-viz/web/dist/` before local preview or deploy.
- `wrangler.toml` Worker + static assets config.

## Stage timeline assets

Before running `wrangler dev` or `wrangler deploy`, install the isolated
visualization dependencies once (`npm --prefix architecture-viz/web install`),
then extract and stage the static `/timeline/` bundle:

```sh
yarn build:landing:timeline
```

## Local dev

```sh
yarn build:landing:timeline
cd landing-worker
npx wrangler dev
```

## Deploy

```sh
yarn build:landing:timeline
cd landing-worker
npx wrangler deploy
```
