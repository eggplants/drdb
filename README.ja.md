# <img src="./public/og-image.png" alt="logo" width="48" align="top"> <ins>drdb</ins>

[![CI](https://github.com/eggplants/drdb/actions/workflows/ci.yml/badge.svg)](https://github.com/eggplants/drdb/actions/workflows/ci.yml)

[English](./README.md) | 日本語

DLsite 同人音声作品検索サイト

- サイト: <https://drdb.egpl.dev/>
- 開発環境 API Doc: <http://localhost:4321/api/docs>

## API

```sh
curl 'https://drdb.egpl.dev/api/works?genre=ASMR&genre=耳かき&exclude_genre=中出し&sort=downloads'
```

| エンドポイント                                     | 内容                                               |
| -------------------------------------------------- | -------------------------------------------------- |
| `GET /api/works`                                   | 作品の検索                                         |
| `GET /api/works/{id}`                              | 作品の詳細とレビュー記事の点数・URL                |
| `GET /api/facets`                                  | 検索条件に当てはまる作品に多いタグ・声優・サークル |
| `GET /api/genres`, `/api/creators`, `/api/circles` | タグ、クリエイター、サークルの一覧                 |
| `GET /api/stats`                                   | 収録件数とデータの取得日時                         |

## 構成

Cloudflare Workers + Astro + Hono API + Cloudflare D1

## 開発

[mise](https://mise.jdx.dev/) が必要。

```sh
mise install
mise run install
mise run db:fetch       # スナップショットを .data/ に取得
mise run db:seed-local  # ローカルの D1 に投入
mise run dev            # http://localhost:4321/
mise run apm:sync       # apm.yml を元にSkillを更新
```

## デプロイ

[Workers Paid プラン](https://developers.cloudflare.com/workers/platform/pricing/) を前提としている。

```bash
cf auth login

# D1 データベースを作成し DATABASE_ID を更新
cf d1 create --name drdb
$EDITOR cloudflare.config.ts

# Workers Script / D1 の Edit 権限を持つアカウント API トークンを発行
# https://dash.cloudflare.com/?to=/:account/settings/api-tokens
gh secret set CLOUDFLARE_API_TOKEN
$EDITOR mise.toml     # env.CLOUDFLARE_ACCOUNT_ID
$EDITOR gh-infra.yaml # variables[name=CLOUDFLARE_ACCOUNT_ID].value
gh extension install babarot/gh-infra
gh apply

# データ投入しデプロイ
mise run db:import
mise run deploy
```

## ライセンス

[MIT](./LICENSE)

作品情報と画像の権利は各サークルと [DLsite](https://www.dlsite.com) に帰属する。
