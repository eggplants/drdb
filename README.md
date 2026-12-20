# <img src="./public/og-image.png" alt="logo" width="48" align="top"> <ins>drdb</ins>

[![CI](https://github.com/eggplants/drdb/actions/workflows/ci.yml/badge.svg)](https://github.com/eggplants/drdb/actions/workflows/ci.yml)

English | [日本語](./README.ja.md)

A search site for doujin voice works on DLsite

- Site: <https://drdb.egpl.dev/>
- API docs (development): <http://localhost:4321/api/docs>

## API

```sh
curl 'https://drdb.egpl.dev/api/works?genre=ASMR&genre=耳かき&exclude_genre=中出し&sort=downloads'
```

Genres are DLsite's tags, in Japanese.

| Endpoint                                           | Description                                                    |
| -------------------------------------------------- | -------------------------------------------------------------- |
| `GET /api/works`                                   | Search works                                                   |
| `GET /api/works/{id}`                              | A work's details, with the scores and URLs of its reviews      |
| `GET /api/facets`                                  | The tags, voice actors and circles common among matching works |
| `GET /api/genres`, `/api/creators`, `/api/circles` | Lists of tags, creators and circles                            |
| `GET /api/stats`                                   | The number of works and when the data was fetched              |

## Stack

Cloudflare Workers + Astro + Hono API + Cloudflare D1

## Development

Requires [mise](https://mise.jdx.dev/).

```sh
mise install
mise run install
mise run db:fetch       # Download the snapshot into .data/
mise run db:seed-local  # Load it into the local D1
mise run dev            # http://localhost:4321/
mise run apm:sync       # Update the skills from apm.yml
```

## Deployment

Assumes the [Workers Paid plan](https://developers.cloudflare.com/workers/platform/pricing/).

```bash
cf auth login

# Create the D1 database and update DATABASE_ID
cf d1 create --name drdb
$EDITOR cloudflare.config.ts

# Create an account API token with Edit permission for Workers Scripts and D1
# https://dash.cloudflare.com/?to=/:account/settings/api-tokens
gh secret set CLOUDFLARE_API_TOKEN
$EDITOR mise.toml     # env.CLOUDFLARE_ACCOUNT_ID
$EDITOR gh-infra.yaml # variables[name=CLOUDFLARE_ACCOUNT_ID].value
gh extension install babarot/gh-infra
gh apply

# Load the data and deploy
mise run db:import
mise run deploy
```

## License

[MIT](./LICENSE)

The rights to the information and images of the works belong to their circles and [DLsite](https://www.dlsite.com).
