# db-study

MySQL 8.4 (InnoDB) と PostgreSQL 17 の内部構造および大量データ処理を、実測の実行計画 (`EXPLAIN ANALYZE`) と図解で学ぶ静的 Web アプリ (PWA / GitHub Pages 対応) です。

## 構成

- **学ぶ (`#/chapters`)**: クラスタ化インデックス vs ヒープ + TID、Undo ログ型 MVCC vs タプル追記 + VACUUM を軸とした全 5 章と SVG 図解 6 種。
- **比較 (`#/compare`)**: 6 シナリオの実行計画を因果サマリ + 構造化ツリー + 折りたたみ生ログで比較。
- **実験 (`#/lab`)**: クリック時のみ `@electric-sql/pglite` (PostgreSQL WASM) を読み込み、ブラウザ内で 5 万行テーブルに対して `EXPLAIN (ANALYZE, BUFFERS)` を実行。
- **調べる (`#/glossary`)**: 用語集 24 語、MySQL 8.4 / PostgreSQL 17 公式一次資料 13 件、調査コマンド早見表。
- **クイズ (`#/quiz`)**: 実行計画と設計から原因を診断する 15 問 (`localStorage` に進捗保存)。

## 開発とビルド

```bash
npm install
npm run dev      # http://localhost:5173/db-study/
npm run build    # tsc -b && vite build -> dist/
npm run preview  # http://localhost:4173/db-study/
```

## ベンチマークデータの再生成

### 1. GitHub Actions で MySQL 8.4 / PostgreSQL 17 を実測する (推奨)

リポジトリを GitHub に push し、Actions タブから **Run MySQL 8.4 & PostgreSQL 17 Benchmarks** (`.github/workflows/benchmark.yml`) を手動実行 (`workflow_dispatch`) してください。`postgres:17` と `mysql:8.4` のサービスコンテナで全 6 シナリオを実測し、`public/data/benchmarks/*.json` を更新できます。

### 2. ローカルの Docker で実測する

```bash
docker compose up -d
npm run bench:docker
docker compose down -v
```

### 3. PGlite で PostgreSQL ベースラインのみ再生成する

```bash
npm run bench:pglite
```
