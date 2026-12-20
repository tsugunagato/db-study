/**
 * Shared benchmark scenario metadata, EXPLAIN parsers (PostgreSQL JSON & MySQL EXPLAIN ANALYZE),
 * and invariant assertions. Output strictly matches src/types/domain.ts.
 */

export const SCENARIO_DEFINITIONS = [
  {
    id: 'pagination-offset-vs-keyset',
    title: 'ページネーション: OFFSET vs キーセット (Cursor)',
    category: 'インデックスと実行計画',
    chapterId: 'ch2-indexes',
    summary:
      '深いページに対する OFFSET は先頭から全件を読み捨てるため O(N) で劣化する。複合キーのタプル比較によるキーセットページネーションは B-Tree を直接シークし O(log N) に抑える。',
    beforeLabel: 'OFFSET 深ページ走査',
    afterLabel: 'キーセット (Seek) ページネーション',
    beforeCausalSummary:
      'OFFSET 指定行数分をインデックス経由で順に辿って読み捨てるため、ページが深くなるほど読み取りページ数と実行時間が線形に増加する。',
    afterCausalSummary:
      '直前ページ末尾の (created_at, id) を展開した範囲条件 (created_at <= ? AND (created_at < ? OR id < ?)) で指定することで、PostgreSQL・MySQL の両方で B-Tree の該当リーフへ直接レンジシークし必要な 20 行だけを読み取る。',
    takeaways: [
      'OFFSET はスキップ対象の行もすべて走査・破棄するため、深ページほど共有バッファアクセスとレイテンシが悪化する。',
      'PostgreSQL ではタプル比較 (created_at, id) < (?, ?) がそのまま Index Cond になるが、MySQL 8.4/9.x の DESC 複合インデックスでは全件寄りの Index scan + Filter に落ちる。created_at <= ? AND (created_at < ? OR id < ?) に展開すると両 DB で O(log N) シークになる。',
      'ORDER BY の降順・昇順とインデックスの向きを揃えることで、追加の Sort ノードを回避できる。',
    ],
  },
  {
    id: 'composite-index-order',
    title: '複合インデックス列順: Range先行 vs Equality先行',
    category: 'インデックスと実行計画',
    chapterId: 'ch2-indexes',
    summary:
      '複合 B-Tree インデックスでは等価条件 (Equality) 列を先頭、範囲・ソート条件 (Range/Order) 列を後続に置くと探索範囲が劇的に狭まる。',
    beforeLabel: 'Range 先行インデックス (created_at, tenant_id)',
    afterLabel: 'Equality 先行インデックス (tenant_id, created_at DESC)',
    beforeCausalSummary:
      '先頭列 created_at の範囲条件で広いリーフ区間を走査してから tenant_id でフィルタするため、不要なエントリ・ヒープ参照が大量に発生する。',
    afterCausalSummary:
      '先頭列 tenant_id の等価条件で希少テナントの狭い区間へ直接絞り込み、そのまま created_at DESC 順に LIMIT 件数だけ取得できる。',
    takeaways: [
      'B-Tree は左端プレフィックス順に整列されているため、先頭列で範囲検索を行うと後続列の順序が絞り込みに効かない。',
      'Equality → Range / Sort (ESR) の原則に従い、選択性の高い等価条件列を複合インデックスの先頭に配置する。',
      'ORDER BY created_at DESC と一致する順序で後続列を定義すると、ソート処理も不要になる。',
    ],
  },
  {
    id: 'covering-index-only',
    title: 'カバリングインデックス: Heap Fetch あり vs Index-Only Scan',
    category: 'インデックスと実行計画',
    chapterId: 'ch2-indexes',
    summary:
      'クエリが参照する列をすべてインデックスに含める（PostgreSQL は INCLUDE + VACUUM、MySQL は複合インデックス）ことで、テーブル本体（ヒープ／クラスタ索引）へのランダム参照を排除できる。',
    beforeLabel: '非カバリングインデックス (tenant_id, status)',
    afterLabel: 'カバリングインデックス (tenant_id, status) INCLUDE (amount)',
    beforeCausalSummary:
      'amount 列がインデックスに含まれないため、一致行ごとにテーブル本体（ヒープページ）へアクセスして値を取得する必要がある。',
    afterCausalSummary:
      'amount をリーフに格納し Visibility Map を整備することで、ヒープへ一切戻らず Index-Only Scan で集計を完結できる。',
    takeaways: [
      'PostgreSQL では INCLUDE 句で非キー列をリーフページに付加し、VACUUM による Visibility Map 更新と組み合わせて Heap Fetches = 0 を実現する。',
      'MySQL InnoDB のセカンダリインデックスは末尾に主キーを自動保持するが、集計対象列を追加することでクラスタ索引へのブックマークルックアップを省ける。',
      'ワイドなペイロード列を持つテーブルほど、ヒープページ参照の回避によるバッファ削減効果が大きい。',
    ],
  },
  {
    id: 'mvcc-update-bloat',
    title: 'MVCC肥大化: 大量UPDATE直後 (Dead Tuples) vs VACUUM後',
    category: 'MVCCと肥大化',
    chapterId: 'ch3-mvcc',
    summary:
      'PostgreSQL の追記型 MVCC では UPDATE ごとに新タプルが書き込まれ旧タプルが Dead Tuple として残留する。テーブル肥大化がスキャンページ数とレイテンシに与える影響を実測する。',
    beforeLabel: '連続 UPDATE 直後（Dead Tuples 蓄積・肥大化状態）',
    afterLabel: 'VACUUM FULL / OPTIMIZE 実行後（コンパクト化）',
    beforeCausalSummary:
      '複数回の全件 UPDATE により旧バージョンのタプルがヒープ上に蓄積し、実効行数に対して物理ページ数が数倍に膨れ上がる。',
    afterCausalSummary:
      'テーブル再構築により Dead Tuples が回収され物理ページ数が最小化されるため、同一クエリの走査コストが大幅に減少する。',
    takeaways: [
      'PostgreSQL はヒープ内に旧バージョンを保持する設計のため、autovacuum が追いつかない大量 UPDATE はテーブル肥大化を招く。',
      '通常の VACUUM は空き領域を FSM に登録して再利用可能にするが OS への容量返却は限定的なため、極端な肥大化には VACUUM FULL や pg_repack が必要になる。',
      'MySQL InnoDB は Undo ログへ旧版を退避しインプレース更新するため、同一行の連続 UPDATE によるテーブル本体肥大化の挙動が PostgreSQL と異なる。',
    ],
  },
  {
    id: 'partition-pruning',
    title: 'パーティションプルーニング: 非パーティション全走査 vs 月次レンジパーティション',
    category: 'パーティショニングとバルク',
    chapterId: 'ch4-partition-bulk',
    summary:
      '日付レンジで月次パーティション分割を行うと、WHERE 句の期間条件から対象外のパーティションが実行計画段階で除外（プルーニング）され、走査量が 1/12 近くに縮小する。',
    beforeLabel: '非パーティションテーブル（12ヶ月全走査）',
    afterLabel: '月次レンジパーティション（対象1ヶ月のみ走査）',
    beforeCausalSummary:
      '12ヶ月分のデータが単一テーブルに混在しているため、1ヶ月分の集計であっても全ページをシーケンシャルスキャンする必要がある。',
    afterCausalSummary:
      'パーティションキー event_date の範囲条件により 11 パーティションが除外され、該当月 (2025-06) のパーティションだけを走査する。',
    takeaways: [
      'パーティションプルーニングは条件式がパーティションキーに対して直接評価できる場合（関数で包まない範囲条件）に有効になる。',
      '時系列データの月次・日次分割は、検索範囲の削減だけでなく古い期間の DROP PARTITION による高速パージにも直結する。',
      'パーティション数が多すぎるとプランニング時間が増えるため、保持期間とクエリ粒度に合わせた適切な分割単位を選ぶ必要がある。',
    ],
  },
  {
    id: 'bulk-load-throughput',
    title: 'バルクロード: 1件ずつINSERT vs バッチINSERT',
    category: 'パーティショニングとバルク',
    chapterId: 'ch4-partition-bulk',
    summary:
      '1行ごとの個別 INSERT はステートメントごとのパース・プラン・WAL 同期オーバーヘッドが支配的になる。単一トランザクション内のマルチロウバッチ INSERT にまとめることでスループットが桁違いに向上する。',
    beforeLabel: '1件ずつ個別 INSERT（自動コミット）',
    afterLabel: 'マルチロウバッチ INSERT（単一トランザクション）',
    beforeCausalSummary:
      '1行挿入するたびに SQL 解析・実行計画・トランザクションコミットが発生し、実データ書き込み以外のオーバーヘッドが大半を占める。',
    afterCausalSummary:
      '複数行を1ステートメントにまとめて単一トランザクションで投入することで、パース・往復・コミット回数を激減させる。',
    takeaways: [
      '大量データ投入では 1行ずつの INSERT を避け、マルチロウ INSERT や PostgreSQL COPY / MySQL LOAD DATA INFILE を使用する。',
      'トランザクション境界をバッチ単位にまとめるだけでも WAL/Redo ログのフラッシュ回数が大幅に削減される。',
      'さらに高速化する場合は、投入前に不要なセカンダリインデックスを外し、ロード完了後に一括構築する手法が有効。',
    ],
  },
];

export function round1(value) {
  return Math.round(value * 10) / 10;
}

export function round2(value) {
  return Math.round(value * 100) / 100;
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) {
    return `${round2(bytes / (1024 * 1024))} MB`;
  }
  if (bytes >= 1024) {
    return `${round1(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

export function flattenNodes(nodes) {
  const result = [];
  const visit = (node) => {
    result.push(node);
    for (const child of node.children ?? []) {
      visit(child);
    }
  };
  for (const node of nodes) {
    visit(node);
  }
  return result;
}

function formatBottleneckLabel(node) {
  const target = node.indexName
    ? `${node.operation} (${node.indexName})`
    : node.relation
      ? `${node.operation} on ${node.relation}`
      : node.operation;
  return `${target} — ${node.selfTimeMs} ms (${node.pctOfTotal}%)`;
}

function buildPgBadges(raw, estimatedRows, actualRows) {
  const badges = [];
  const nodeType = raw['Node Type'];
  const loops = raw['Actual Loops'] ?? 1;

  if (nodeType === 'Seq Scan') {
    badges.push('Seq Scan');
  }
  if (raw['Sort Space Type'] === 'Disk') {
    badges.push('Disk Sort');
  } else if (nodeType === 'Sort' && raw['Sort Method']) {
    badges.push(raw['Sort Method']);
  }
  if ((raw['Hash Batches'] ?? 1) > 1) {
    badges.push(`Hash Spill (${raw['Hash Batches']} batches)`);
  }
  if ((raw['Shared Read Blocks'] ?? 0) > 0) {
    badges.push('Disk Read');
  }
  if ((raw['Heap Fetches'] ?? 0) > 0) {
    badges.push(`Heap Fetches: ${raw['Heap Fetches']}`);
  }
  if ((raw['Rows Removed by Filter'] ?? 0) > 0) {
    badges.push(`Filtered: ${raw['Rows Removed by Filter'].toLocaleString()}`);
  }
  if (loops > 1) {
    badges.push(`Loops ×${loops}`);
  }
  if (raw['Parallel Aware']) {
    badges.push('Parallel');
  }

  const maxRows = Math.max(estimatedRows, actualRows);
  const minRows = Math.max(1, Math.min(estimatedRows, actualRows));
  if (maxRows >= 100 && maxRows / minRows >= 10) {
    badges.push('Row Misestimate');
  }

  return badges;
}

function normalizePgNode(raw, path, rootTotalMs) {
  const loops = raw['Actual Loops'] ?? 1;
  const actualTimeMs = round2((raw['Actual Total Time'] ?? 0) * loops);
  const children = (raw.Plans ?? []).map((child, idx) =>
    normalizePgNode(child, `${path}.${idx}`, rootTotalMs),
  );

  const childrenTotalMs = children.reduce(
    (sum, child) => sum + child.actualTimeMs,
    0,
  );
  const selfTimeMs = round2(Math.max(0, actualTimeMs - childrenTotalMs));
  const denominator = rootTotalMs > 0 ? rootTotalMs : 1;
  const pctOfTotal = round1(Math.min(100, (selfTimeMs / denominator) * 100));

  const estimatedRows = Math.round(raw['Plan Rows'] ?? 0);
  const actualRows = Math.round((raw['Actual Rows'] ?? 0) * loops);

  const node = {
    id: path,
    operation: raw['Node Type'],
    actualTimeMs,
    selfTimeMs,
    pctOfTotal,
    estimatedRows,
    actualRows,
    isBottleneck: false,
    badges: buildPgBadges(raw, estimatedRows, actualRows),
    children,
  };

  if (raw['Relation Name']) node.relation = raw['Relation Name'];
  if (raw['Index Name']) node.indexName = raw['Index Name'];
  if (typeof raw['Shared Hit Blocks'] === 'number') {
    node.buffersHit = raw['Shared Hit Blocks'];
  }
  if (typeof raw['Shared Read Blocks'] === 'number') {
    node.buffersRead = raw['Shared Read Blocks'];
  }

  return node;
}

/**
 * Pure PostgreSQL EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) parser.
 * Mirrors src/lib/planParser.ts.
 */
export function parsePgExplain(input) {
  const parsed = typeof input === 'string' ? JSON.parse(input) : input;
  const candidate = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!candidate || typeof candidate !== 'object' || !candidate.Plan) {
    throw new Error('Invalid PostgreSQL EXPLAIN JSON: missing root Plan node');
  }
  if (typeof candidate.Plan['Node Type'] !== 'string') {
    throw new Error('Invalid PostgreSQL EXPLAIN JSON: missing Node Type');
  }

  const rootPlanTime =
    (candidate.Plan['Actual Total Time'] ?? 0) *
    (candidate.Plan['Actual Loops'] ?? 1);
  const executionTimeMs = round2(candidate['Execution Time'] ?? rootPlanTime);
  const planningTimeMs =
    typeof candidate['Planning Time'] === 'number'
      ? round2(candidate['Planning Time'])
      : undefined;

  const rootTotalMs = Math.max(executionTimeMs, rootPlanTime, 0.01);
  const rootNode = normalizePgNode(candidate.Plan, '0', rootTotalMs);
  const nodes = [rootNode];
  const flat = flattenNodes(nodes);

  let bottleneck = rootNode;
  for (const node of flat) {
    if (node.selfTimeMs > bottleneck.selfTimeMs) {
      bottleneck = node;
    }
  }
  bottleneck.isBottleneck = true;

  const totalSharedHit = rootNode.buffersHit ?? 0;
  const totalSharedRead = rootNode.buffersRead ?? 0;
  const totalBuffers = totalSharedHit + totalSharedRead;
  const pagesOrRowsSummary =
    totalBuffers > 0
      ? `${totalBuffers.toLocaleString()} pages (${totalSharedHit.toLocaleString()} hit, ${totalSharedRead.toLocaleString()} read), ${rootNode.actualRows.toLocaleString()} rows out`
      : `${rootNode.actualRows.toLocaleString()} rows out`;

  const result = {
    executionTimeMs,
    nodes,
    primaryBottleneck: formatBottleneckLabel(bottleneck),
    pagesOrRowsSummary,
    totalSharedHit,
    totalSharedRead,
  };
  if (planningTimeMs !== undefined) {
    result.planningTimeMs = planningTimeMs;
  }
  return result;
}

/**
 * Pure MySQL 8.4 EXPLAIN ANALYZE tree parser.
 * Parses lines of the form:
 *   -> Limit: 20 row(s)  (cost=1.23 rows=20) (actual time=0.12..0.34 rows=20 loops=1)
 */
export function parseMysqlExplainAnalyze(rawText) {
  const lines = String(rawText)
    .split('\n')
    .filter((line) => line.includes('->'));

  if (lines.length === 0) {
    throw new Error('Invalid MySQL EXPLAIN ANALYZE output: no plan nodes found');
  }

  const parsedEntries = lines.map((line) => {
    const arrowIdx = line.indexOf('->');
    const indent = arrowIdx;
    const body = line.slice(arrowIdx + 2).trim();

    const firstParen = body.indexOf('  (');
    const description =
      firstParen >= 0 ? body.slice(0, firstParen).trim() : body.trim();

    const estRowsMatch = body.match(/rows=([0-9.eE+-]+)/);
    const actualMatch = body.match(
      /\(actual time=([0-9.eE+-]+)\.\.([0-9.eE+-]+) rows=([0-9.eE+-]+) loops=(\d+)\)/,
    );
    const neverExecuted = body.includes('(never executed)');

    const estimatedRows = estRowsMatch
      ? Math.round(Number(estRowsMatch[1]))
      : 0;
    const loops = actualMatch ? Number(actualMatch[4]) : 1;
    const actualRows = actualMatch
      ? Math.round(Number(actualMatch[3]) * loops)
      : 0;
    const actualTimeMs = actualMatch
      ? round2(Number(actualMatch[2]) * loops)
      : 0;

    const relationMatch = description.match(/\bon\s+([a-zA-Z0-9_]+)/i);
    const indexMatch = description.match(/\busing\s+([a-zA-Z0-9_]+)/i);

    const badges = [];
    if (/table scan/i.test(description)) badges.push('Table Scan');
    if (/covering index/i.test(description)) badges.push('Covering Index');
    else if (/index\s+(?:lookup|range|scan)/i.test(description)) {
      badges.push('Index Scan');
    }
    if (/sort/i.test(description)) badges.push('Sort');
    if (/filter/i.test(description)) badges.push('Filter');
    if (neverExecuted) badges.push('Never Executed');
    if (loops > 1) badges.push(`Loops ×${loops}`);

    const maxRows = Math.max(estimatedRows, actualRows);
    const minRows = Math.max(1, Math.min(estimatedRows, actualRows));
    if (!neverExecuted && maxRows >= 100 && maxRows / minRows >= 10) {
      badges.push('Row Misestimate');
    }

    const opClean = description.split(':')[0].trim() || description;

    const node = {
      id: '0',
      operation: opClean,
      actualTimeMs,
      selfTimeMs: 0,
      pctOfTotal: 0,
      estimatedRows,
      actualRows,
      isBottleneck: false,
      badges,
      children: [],
    };
    if (relationMatch) node.relation = relationMatch[1];
    if (indexMatch) node.indexName = indexMatch[1];

    return { indent, node };
  });

  const roots = [];
  const stack = [];
  for (const entry of parsedEntries) {
    while (stack.length > 0 && stack[stack.length - 1].indent >= entry.indent) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(entry.node);
    } else {
      stack[stack.length - 1].node.children.push(entry.node);
    }
    stack.push(entry);
  }

  const executionTimeMs = round2(
    roots.reduce((sum, r) => sum + r.actualTimeMs, 0),
  );
  const rootTotalMs = Math.max(executionTimeMs, 0.01);

  const assignMetrics = (node, path) => {
    node.id = path;
    node.children.forEach((child, idx) =>
      assignMetrics(child, `${path}.${idx}`),
    );
    const childrenMs = node.children.reduce(
      (sum, child) => sum + child.actualTimeMs,
      0,
    );
    node.selfTimeMs = round2(Math.max(0, node.actualTimeMs - childrenMs));
    node.pctOfTotal = round1(
      Math.min(100, (node.selfTimeMs / rootTotalMs) * 100),
    );
  };
  roots.forEach((root, idx) => assignMetrics(root, String(idx)));

  const flat = flattenNodes(roots);
  let bottleneck = flat[0];
  for (const node of flat) {
    if (node.selfTimeMs > bottleneck.selfTimeMs) {
      bottleneck = node;
    }
  }
  bottleneck.isBottleneck = true;

  const totalRowsScanned = flat.reduce(
    (max, n) => Math.max(max, n.actualRows),
    0,
  );
  const rootRowsOut = roots[0]?.actualRows ?? 0;

  return {
    executionTimeMs,
    nodes: roots,
    primaryBottleneck: formatBottleneckLabel(bottleneck),
    pagesOrRowsSummary: `${totalRowsScanned.toLocaleString()} max rows examined, ${rootRowsOut.toLocaleString()} rows out`,
  };
}

/**
 * Honest placeholder for MySQL 8.4 when running PGlite-only local baseline.
 * Never fabricates MySQL execution timings.
 */
export function makePendingMysqlSnapshot(variantNote) {
  return {
    engine: 'mysql',
    version: 'MySQL 8.4 (pending Docker/CI run)',
    provenance: 'pending-docker-ci',
    executionTimeMs: 0,
    pagesOrRowsSummary:
      'MySQL 8.4 実測待機中 — GitHub Actions (.github/workflows/benchmark.yml) または docker compose 経由で npm run bench:docker を実行すると実測値が反映されます',
    primaryBottleneck: '未計測 (pending-docker-ci)',
    rawExplain: [
      'MySQL 8.4 EXPLAIN ANALYZE is not yet measured in this local PGlite-only baseline.',
      `Variant: ${variantNote}`,
      'Run `docker compose up -d && npm run bench:docker` or trigger `.github/workflows/benchmark.yml` on GitHub Actions to populate real MySQL 8.4 measurements.',
    ].join('\n'),
    nodes: [],
  };
}

/**
 * Validates benchmark scenario invariants and returns a list of errors.
 */
export function validateScenarioInvariants(scenario) {
  const errors = [];
  const pgBefore = scenario.before.postgres;
  const pgAfter = scenario.after.postgres;

  if (!pgBefore || !pgAfter) {
    errors.push(`${scenario.id}: missing postgres before/after snapshots`);
    return errors;
  }

  if (pgBefore.executionTimeMs <= 0 && pgBefore.nodes.length === 0) {
    errors.push(`${scenario.id}: postgres before snapshot has no measured plan`);
  }
  if (pgAfter.executionTimeMs <= 0 && pgAfter.nodes.length === 0) {
    errors.push(`${scenario.id}: postgres after snapshot has no measured plan`);
  }

  const beforeBuf =
    (pgBefore.nodes[0]?.buffersHit ?? 0) +
    (pgBefore.nodes[0]?.buffersRead ?? 0);
  const afterBuf =
    (pgAfter.nodes[0]?.buffersHit ?? 0) + (pgAfter.nodes[0]?.buffersRead ?? 0);

  switch (scenario.id) {
    case 'pagination-offset-vs-keyset': {
      const bRows = pgBefore.nodes[0]?.actualRows ?? 0;
      const aRows = pgAfter.nodes[0]?.actualRows ?? 0;
      if (bRows !== 20 || aRows !== 20) {
        errors.push(
          `${scenario.id}: expected 20 rows from both before (${bRows}) and after (${aRows})`,
        );
      }
      if (!(afterBuf < beforeBuf / 5)) {
        errors.push(
          `${scenario.id}: expected keyset buffers (${afterBuf}) << offset buffers (${beforeBuf})`,
        );
      }
      if (
        scenario.after.mysql.provenance === 'docker-measured' &&
        !(
          scenario.after.mysql.executionTimeMs <
          scenario.before.mysql.executionTimeMs / 5
        )
      ) {
        errors.push(
          `${scenario.id}: expected MySQL keyset (${scenario.after.mysql.executionTimeMs}ms) << offset (${scenario.before.mysql.executionTimeMs}ms)`,
        );
      }
      break;
    }

    case 'composite-index-order': {
      const bRows = pgBefore.nodes[0]?.actualRows ?? 0;
      const aRows = pgAfter.nodes[0]?.actualRows ?? 0;
      if (bRows <= 0 || bRows !== aRows) {
        errors.push(
          `${scenario.id}: expected >0 matching rows from before (${bRows}) and after (${aRows})`,
        );
      }
      if (!(afterBuf < beforeBuf)) {
        errors.push(
          `${scenario.id}: expected equality-first buffers (${afterBuf}) < range-first buffers (${beforeBuf})`,
        );
      }
      break;
    }

    case 'covering-index-only': {
      const afterFlat = flattenNodes(pgAfter.nodes);
      const hasIndexOnly = afterFlat.some(
        (n) => n.operation === 'Index Only Scan',
      );
      if (!hasIndexOnly) {
        errors.push(
          `${scenario.id}: expected PG after plan to include Index Only Scan`,
        );
      }
      if (!(afterBuf < beforeBuf)) {
        errors.push(
          `${scenario.id}: expected covering buffers (${afterBuf}) < non-covering buffers (${beforeBuf})`,
        );
      }
      break;
    }

    case 'mvcc-update-bloat': {
      const beforeBytes = Number(pgBefore.metrics?.tableBytes ?? 0);
      const afterBytes = Number(pgAfter.metrics?.tableBytes ?? 0);
      if (!(beforeBytes > afterBytes)) {
        errors.push(
          `${scenario.id}: expected bloated tableBytes (${beforeBytes}) > vacuumed tableBytes (${afterBytes})`,
        );
      }
      if (!(beforeBuf > afterBuf)) {
        errors.push(
          `${scenario.id}: expected bloated buffers (${beforeBuf}) > vacuumed buffers (${afterBuf})`,
        );
      }
      break;
    }

    case 'partition-pruning': {
      const afterFlat = flattenNodes(pgAfter.nodes);
      const scannedRelations = afterFlat
        .filter((n) => n.relation)
        .map((n) => n.relation);
      const uniquePartitions = new Set(scannedRelations);
      if (uniquePartitions.size !== 1) {
        errors.push(
          `${scenario.id}: expected exactly 1 pruned partition, saw [${[...uniquePartitions].join(', ')}]`,
        );
      }
      if (!(afterBuf < beforeBuf / 3)) {
        errors.push(
          `${scenario.id}: expected pruned buffers (${afterBuf}) << unpartitioned buffers (${beforeBuf})`,
        );
      }
      break;
    }

    case 'bulk-load-throughput': {
      const bRps = Number(pgBefore.metrics?.rowsPerSec ?? 0);
      const aRps = Number(pgAfter.metrics?.rowsPerSec ?? 0);
      if (!(aRps > bRps)) {
        errors.push(
          `${scenario.id}: expected batch rowsPerSec (${aRps}) > single-row rowsPerSec (${bRps})`,
        );
      }
      if (!(pgAfter.executionTimeMs < pgBefore.executionTimeMs)) {
        errors.push(
          `${scenario.id}: expected batch time (${pgAfter.executionTimeMs}ms) < single-row time (${pgBefore.executionTimeMs}ms)`,
        );
      }
      break;
    }

    default:
      break;
  }

  return errors;
}
