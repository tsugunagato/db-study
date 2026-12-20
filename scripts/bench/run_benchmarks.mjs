import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import mysql from 'mysql2/promise';
import pg from 'pg';
import {
  SCENARIO_DEFINITIONS,
  formatBytes,
  median,
  parseMysqlExplainAnalyze,
  parsePgExplain,
  round1,
  round2,
  validateScenarioInvariants,
} from './scenarios.mjs';

const ROWS = Number(process.env.BENCH_ROWS ?? 200_000);
const BULK_ROWS = Number(process.env.BENCH_BULK_ROWS ?? 5_000);
const ITERATIONS = 5;
const OUTPUT_DIR = path.resolve(process.cwd(), 'public/data/benchmarks');

function getDef(id) {
  const def = SCENARIO_DEFINITIONS.find((s) => s.id === id);
  if (!def) throw new Error(`Unknown scenario id: ${id}`);
  return def;
}

async function measurePgExplain(client, sql, pgVersion, extraMetrics = {}) {
  await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`);

  const runs = [];
  for (let i = 0; i < ITERATIONS; i += 1) {
    const res = await client.query(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`,
    );
    const rawJson = res.rows[0]['QUERY PLAN'];
    const parsed = parsePgExplain(rawJson);
    runs.push({ rawJson, parsed });
  }

  runs.sort((a, b) => a.parsed.executionTimeMs - b.parsed.executionTimeMs);
  const medianRun = runs[Math.floor(runs.length / 2)];
  const medianExecMs = round2(
    median(runs.map((r) => r.parsed.executionTimeMs)),
  );
  const medianPlanMs =
    medianRun.parsed.planningTimeMs !== undefined
      ? round2(median(runs.map((r) => r.parsed.planningTimeMs ?? 0)))
      : undefined;

  const snapshot = {
    engine: 'postgres',
    version: pgVersion,
    provenance: 'docker-measured',
    executionTimeMs: medianExecMs,
    pagesOrRowsSummary: medianRun.parsed.pagesOrRowsSummary,
    primaryBottleneck: medianRun.parsed.primaryBottleneck,
    rawExplain: JSON.stringify(medianRun.rawJson, null, 2),
    nodes: medianRun.parsed.nodes,
  };
  if (medianPlanMs !== undefined) {
    snapshot.planningTimeMs = medianPlanMs;
  }
  if (Object.keys(extraMetrics).length > 0) {
    snapshot.metrics = extraMetrics;
  }
  return snapshot;
}

async function measureMysqlExplain(conn, sql, mysqlVersion, extraMetrics = {}) {
  await conn.query(`EXPLAIN ANALYZE ${sql}`);

  const runs = [];
  for (let i = 0; i < ITERATIONS; i += 1) {
    const [rows] = await conn.query(`EXPLAIN ANALYZE ${sql}`);
    const rawText = String(rows[0].EXPLAIN);
    const parsed = parseMysqlExplainAnalyze(rawText);
    runs.push({ rawText, parsed });
  }

  runs.sort((a, b) => a.parsed.executionTimeMs - b.parsed.executionTimeMs);
  const medianRun = runs[Math.floor(runs.length / 2)];
  const medianExecMs = round2(
    median(runs.map((r) => r.parsed.executionTimeMs)),
  );

  const snapshot = {
    engine: 'mysql',
    version: mysqlVersion,
    provenance: 'docker-measured',
    executionTimeMs: medianExecMs,
    pagesOrRowsSummary: medianRun.parsed.pagesOrRowsSummary,
    primaryBottleneck: medianRun.parsed.primaryBottleneck,
    rawExplain: medianRun.rawText,
    nodes: medianRun.parsed.nodes,
  };
  if (Object.keys(extraMetrics).length > 0) {
    snapshot.metrics = extraMetrics;
  }
  return snapshot;
}

function formatUtcTimestamp(baseMs, offsetSeconds) {
  const d = new Date(baseMs + offsetSeconds * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

function formatUtcDate(baseMs, offsetDays) {
  const d = new Date(baseMs + offsetDays * 86400 * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

async function seedOrdersPg(client, rows) {
  const stepSec = Math.max(1, Math.floor((365 * 86400) / rows));
  await client.query(`
    DROP TABLE IF EXISTS orders;
    CREATE TABLE orders (
      id INT PRIMARY KEY,
      tenant_id INT NOT NULL,
      status TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL,
      amount INT NOT NULL,
      payload TEXT NOT NULL
    );

    INSERT INTO orders (id, tenant_id, status, created_at, amount, payload)
    SELECT
      g AS id,
      CASE
        WHEN (g % 10) < 8 THEN (g % 5) + 1
        ELSE 6 + ((g / 10) % 45)
      END AS tenant_id,
      CASE
        WHEN (g % 10) < 7 THEN 'paid'
        WHEN (g % 10) < 9 THEN 'pending'
        ELSE 'cancelled'
      END AS status,
      TIMESTAMP '2025-01-01 00:00:00' + ((g::bigint * ${stepSec}) || ' seconds')::interval AS created_at,
      100 + ((g * 37) % 9900) AS amount,
      repeat('p', 180) || lpad(g::text, 10, '0') AS payload
    FROM generate_series(1, ${rows}) AS g;
  `);
}

async function seedOrdersMysql(conn, rows) {
  const stepSec = Math.max(1, Math.floor((365 * 86400) / rows));
  const baseMs = Date.UTC(2025, 0, 1, 0, 0, 0);
  const pad = 'p'.repeat(180);

  await conn.query('DROP TABLE IF EXISTS orders;');
  await conn.query(`
    CREATE TABLE orders (
      id INT PRIMARY KEY,
      tenant_id INT NOT NULL,
      status VARCHAR(16) NOT NULL,
      created_at DATETIME NOT NULL,
      amount INT NOT NULL,
      payload VARCHAR(255) NOT NULL
    ) ENGINE=InnoDB;
  `);

  const batchSize = 2000;
  await conn.query('START TRANSACTION;');
  for (let start = 1; start <= rows; start += batchSize) {
    const end = Math.min(rows, start + batchSize - 1);
    const tuples = [];
    for (let g = start; g <= end; g += 1) {
      const tenantId =
        g % 10 < 8 ? (g % 5) + 1 : 6 + (Math.floor(g / 10) % 45);
      const status =
        g % 10 < 7 ? 'paid' : g % 10 < 9 ? 'pending' : 'cancelled';
      const ts = formatUtcTimestamp(baseMs, g * stepSec);
      const amount = 100 + ((g * 37) % 9900);
      const payload = `${pad}${String(g).padStart(10, '0')}`;
      tuples.push(`(${g},${tenantId},'${status}','${ts}',${amount},'${payload}')`);
    }
    await conn.query(
      `INSERT INTO orders (id, tenant_id, status, created_at, amount, payload) VALUES ${tuples.join(',')};`,
    );
  }
  await conn.query('COMMIT;');
}

async function runPaginationScenario(pgClient, mysqlConn, pgVer, mysqlVer) {
  const def = getDef('pagination-offset-vs-keyset');
  const deepOffset = Math.floor(ROWS * 0.8);

  await pgClient.query(`
    DROP INDEX IF EXISTS idx_orders_created_id;
    CREATE INDEX idx_orders_created_id ON orders (created_at DESC, id DESC);
  `);
  await pgClient.query('VACUUM ANALYZE orders;');
  await mysqlConn.query(`
    CREATE INDEX idx_orders_created_id ON orders (created_at DESC, id DESC);
  `);
  await mysqlConn.query('ANALYZE TABLE orders;');

  const cursorRes = await pgClient.query(`
    SELECT to_char(created_at, 'YYYY-MM-DD HH24:MI:SS') AS ts, id
    FROM orders
    ORDER BY created_at DESC, id DESC
    LIMIT 1 OFFSET ${deepOffset - 1};
  `);
  const cursorTs = cursorRes.rows[0].ts;
  const cursorId = cursorRes.rows[0].id;

  const beforeSql = `SELECT id, tenant_id, status, amount, created_at
FROM orders
ORDER BY created_at DESC, id DESC
LIMIT 20 OFFSET ${deepOffset};`;

  const afterSqlPg = `SELECT id, tenant_id, status, amount, created_at
FROM orders
WHERE created_at <= TIMESTAMP '${cursorTs}'
  AND (created_at < TIMESTAMP '${cursorTs}' OR id < ${cursorId})
ORDER BY created_at DESC, id DESC
LIMIT 20;`;

  const afterSqlMysql = `SELECT id, tenant_id, status, amount, created_at
FROM orders
WHERE created_at <= '${cursorTs}'
  AND (created_at < '${cursorTs}' OR id < ${cursorId})
ORDER BY created_at DESC, id DESC
LIMIT 20;`;

  const pgBefore = await measurePgExplain(pgClient, beforeSql, pgVer, {
    offsetRows: deepOffset,
  });
  const pgAfter = await measurePgExplain(pgClient, afterSqlPg, pgVer, {
    offsetRows: 0,
    cursorId,
  });

  const mysqlBefore = await measureMysqlExplain(mysqlConn, beforeSql, mysqlVer, {
    offsetRows: deepOffset,
  });
  const mysqlAfter = await measureMysqlExplain(
    mysqlConn,
    afterSqlMysql,
    mysqlVer,
    { offsetRows: 0, cursorId },
  );

  await pgClient.query('DROP INDEX IF EXISTS idx_orders_created_id;');
  await mysqlConn.query('DROP INDEX idx_orders_created_id ON orders;');

  return {
    id: def.id,
    title: def.title,
    category: def.category,
    chapterId: def.chapterId,
    datasetSummary: `orders ${ROWS.toLocaleString()} 行（偏りあり: 上位5テナントに80%集中）、ページ深度 OFFSET ${deepOffset.toLocaleString()} / LIMIT 20`,
    before: {
      label: def.beforeLabel,
      sql: beforeSql,
      causalSummary: def.beforeCausalSummary,
      postgres: pgBefore,
      mysql: mysqlBefore,
    },
    after: {
      label: def.afterLabel,
      sql: afterSqlPg,
      causalSummary: def.afterCausalSummary,
      postgres: pgAfter,
      mysql: mysqlAfter,
    },
    takeaways: def.takeaways,
  };
}

async function runCompositeIndexScenario(pgClient, mysqlConn, pgVer, mysqlVer) {
  const def = getDef('composite-index-order');
  const queryPg = `SELECT id, tenant_id, status, amount, created_at
FROM orders
WHERE tenant_id = 42
  AND created_at >= TIMESTAMP '2025-09-01 00:00:00'
ORDER BY created_at DESC
LIMIT 50;`;

  const queryMysql = `SELECT id, tenant_id, status, amount, created_at
FROM orders
WHERE tenant_id = 42
  AND created_at >= '2025-09-01 00:00:00'
ORDER BY created_at DESC
LIMIT 50;`;

  await pgClient.query(
    'CREATE INDEX idx_orders_range_first ON orders (created_at, tenant_id);',
  );
  await pgClient.query('VACUUM ANALYZE orders;');
  await mysqlConn.query(
    'CREATE INDEX idx_orders_range_first ON orders (created_at, tenant_id);',
  );
  await mysqlConn.query('ANALYZE TABLE orders;');

  const pgBefore = await measurePgExplain(pgClient, queryPg, pgVer, {
    indexDefinition: '(created_at, tenant_id)',
  });
  const mysqlBefore = await measureMysqlExplain(
    mysqlConn,
    queryMysql,
    mysqlVer,
    { indexDefinition: '(created_at, tenant_id)' },
  );

  await pgClient.query(`
    DROP INDEX idx_orders_range_first;
    CREATE INDEX idx_orders_eq_first ON orders (tenant_id, created_at DESC);
  `);
  await pgClient.query('VACUUM ANALYZE orders;');
  await mysqlConn.query('DROP INDEX idx_orders_range_first ON orders;');
  await mysqlConn.query(
    'CREATE INDEX idx_orders_eq_first ON orders (tenant_id, created_at DESC);',
  );
  await mysqlConn.query('ANALYZE TABLE orders;');

  const pgAfter = await measurePgExplain(pgClient, queryPg, pgVer, {
    indexDefinition: '(tenant_id, created_at DESC)',
  });
  const mysqlAfter = await measureMysqlExplain(mysqlConn, queryMysql, mysqlVer, {
    indexDefinition: '(tenant_id, created_at DESC)',
  });

  await pgClient.query('DROP INDEX idx_orders_eq_first;');
  await mysqlConn.query('DROP INDEX idx_orders_eq_first ON orders;');

  return {
    id: def.id,
    title: def.title,
    category: def.category,
    chapterId: def.chapterId,
    datasetSummary: `orders ${ROWS.toLocaleString()} 行（希少テナント tenant_id=42 は約0.44%、期間条件は直近約33%）`,
    before: {
      label: def.beforeLabel,
      sql: `-- Index: CREATE INDEX idx_orders_range_first ON orders (created_at, tenant_id);\n${queryPg}`,
      causalSummary: def.beforeCausalSummary,
      postgres: pgBefore,
      mysql: mysqlBefore,
    },
    after: {
      label: def.afterLabel,
      sql: `-- Index: CREATE INDEX idx_orders_eq_first ON orders (tenant_id, created_at DESC);\n${queryPg}`,
      causalSummary: def.afterCausalSummary,
      postgres: pgAfter,
      mysql: mysqlAfter,
    },
    takeaways: def.takeaways,
  };
}

async function runCoveringIndexScenario(pgClient, mysqlConn, pgVer, mysqlVer) {
  const def = getDef('covering-index-only');
  const querySql = `SELECT status, COUNT(*) AS order_count, SUM(amount) AS total_amount
FROM orders
WHERE tenant_id = 1
  AND status = 'paid'
GROUP BY status;`;

  await pgClient.query(
    'CREATE INDEX idx_orders_tenant_status ON orders (tenant_id, status);',
  );
  await pgClient.query('VACUUM ANALYZE orders;');
  await mysqlConn.query(
    'CREATE INDEX idx_orders_tenant_status ON orders (tenant_id, status);',
  );
  await mysqlConn.query('ANALYZE TABLE orders;');

  const pgBefore = await measurePgExplain(pgClient, querySql, pgVer, {
    indexDefinition: '(tenant_id, status)',
  });
  const mysqlBefore = await measureMysqlExplain(mysqlConn, querySql, mysqlVer, {
    indexDefinition: '(tenant_id, status)',
  });

  await pgClient.query(`
    DROP INDEX idx_orders_tenant_status;
    CREATE INDEX idx_orders_covering ON orders (tenant_id, status) INCLUDE (amount);
  `);
  await pgClient.query('VACUUM ANALYZE orders;');
  await mysqlConn.query('DROP INDEX idx_orders_tenant_status ON orders;');
  await mysqlConn.query(
    'CREATE INDEX idx_orders_covering ON orders (tenant_id, status, amount);',
  );
  await mysqlConn.query('ANALYZE TABLE orders;');

  const pgAfter = await measurePgExplain(pgClient, querySql, pgVer, {
    indexDefinition: '(tenant_id, status) INCLUDE (amount)',
  });
  const mysqlAfter = await measureMysqlExplain(mysqlConn, querySql, mysqlVer, {
    indexDefinition: '(tenant_id, status, amount)',
  });

  await pgClient.query('DROP INDEX idx_orders_covering;');
  await mysqlConn.query('DROP INDEX idx_orders_covering ON orders;');

  return {
    id: def.id,
    title: def.title,
    category: def.category,
    chapterId: def.chapterId,
    datasetSummary: `orders ${ROWS.toLocaleString()} 行（payload 約190B/行、対象 tenant_id=1 & status='paid' は約11%）`,
    before: {
      label: def.beforeLabel,
      sql: `-- Index: CREATE INDEX idx_orders_tenant_status ON orders (tenant_id, status);\n${querySql}`,
      causalSummary: def.beforeCausalSummary,
      postgres: pgBefore,
      mysql: mysqlBefore,
    },
    after: {
      label: def.afterLabel,
      sql: `-- PG: CREATE INDEX idx_orders_covering ON orders (tenant_id, status) INCLUDE (amount);\n-- MySQL: CREATE INDEX idx_orders_covering ON orders (tenant_id, status, amount);\n${querySql}`,
      causalSummary: def.afterCausalSummary,
      postgres: pgAfter,
      mysql: mysqlAfter,
    },
    takeaways: def.takeaways,
  };
}

async function runMvccBloatScenario(pgClient, mysqlConn, pgVer, mysqlVer) {
  const def = getDef('mvcc-update-bloat');
  const bloatRows = Math.min(ROWS, 20_000);
  const querySql = `SELECT COUNT(*) AS row_count, SUM(counter) AS total_updates
FROM bloat_demo
WHERE counter > 0;`;

  // PostgreSQL setup & bloat
  await pgClient.query(`
    DROP TABLE IF EXISTS bloat_demo;
    CREATE TABLE bloat_demo (
      id INT PRIMARY KEY,
      counter INT NOT NULL,
      status TEXT NOT NULL,
      payload TEXT NOT NULL
    ) WITH (autovacuum_enabled = false);

    INSERT INTO bloat_demo (id, counter, status, payload)
    SELECT g, 1, 'active', repeat('a', 180) || lpad(g::text, 10, '0')
    FROM generate_series(1, ${bloatRows}) AS g;
  `);

  for (let round = 0; round < 4; round += 1) {
    await pgClient.query(`
      UPDATE bloat_demo
      SET counter = counter + 1,
          payload = md5(id::text || '-' || counter::text) || repeat('x', 158);
    `);
  }
  await pgClient.query('ANALYZE bloat_demo;');

  const pgBeforeBytes = Number(
    (await pgClient.query(`SELECT pg_relation_size('bloat_demo')::bigint AS b`))
      .rows[0].b,
  );
  const pgBefore = await measurePgExplain(pgClient, querySql, pgVer, {
    tableBytes: pgBeforeBytes,
    tableSize: formatBytes(pgBeforeBytes),
    updateRounds: 4,
  });

  await pgClient.query('VACUUM FULL ANALYZE bloat_demo;');
  const pgAfterBytes = Number(
    (await pgClient.query(`SELECT pg_relation_size('bloat_demo')::bigint AS b`))
      .rows[0].b,
  );
  const pgAfter = await measurePgExplain(pgClient, querySql, pgVer, {
    tableBytes: pgAfterBytes,
    tableSize: formatBytes(pgAfterBytes),
    reclaimedBytes: pgBeforeBytes - pgAfterBytes,
  });
  await pgClient.query('DROP TABLE IF EXISTS bloat_demo;');

  // MySQL setup & updates
  await mysqlConn.query('DROP TABLE IF EXISTS bloat_demo;');
  await mysqlConn.query(`
    CREATE TABLE bloat_demo (
      id INT PRIMARY KEY,
      counter INT NOT NULL,
      status VARCHAR(16) NOT NULL,
      payload VARCHAR(255) NOT NULL
    ) ENGINE=InnoDB;
  `);
  const pad = 'a'.repeat(180);
  await mysqlConn.query('START TRANSACTION;');
  for (let start = 1; start <= bloatRows; start += 2000) {
    const end = Math.min(bloatRows, start + 1999);
    const tuples = [];
    for (let g = start; g <= end; g += 1) {
      tuples.push(`(${g},1,'active','${pad}${String(g).padStart(10, '0')}')`);
    }
    await mysqlConn.query(
      `INSERT INTO bloat_demo (id, counter, status, payload) VALUES ${tuples.join(',')};`,
    );
  }
  await mysqlConn.query('COMMIT;');

  for (let round = 0; round < 4; round += 1) {
    await mysqlConn.query(`
      UPDATE bloat_demo
      SET counter = counter + 1,
          payload = CONCAT(MD5(CONCAT(id, '-', counter)), REPEAT('x', 158));
    `);
  }
  await mysqlConn.query('ANALYZE TABLE bloat_demo;');

  const [mBeforeSize] = await mysqlConn.query(`
    SELECT (DATA_LENGTH + INDEX_LENGTH) AS bytes
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bloat_demo';
  `);
  const mysqlBeforeBytes = Number(mBeforeSize[0].bytes ?? 0);
  const mysqlBefore = await measureMysqlExplain(mysqlConn, querySql, mysqlVer, {
    tableBytes: mysqlBeforeBytes,
    tableSize: formatBytes(mysqlBeforeBytes),
    updateRounds: 4,
  });

  await mysqlConn.query('OPTIMIZE TABLE bloat_demo;');
  await mysqlConn.query('ANALYZE TABLE bloat_demo;');
  const [mAfterSize] = await mysqlConn.query(`
    SELECT (DATA_LENGTH + INDEX_LENGTH) AS bytes
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bloat_demo';
  `);
  const mysqlAfterBytes = Number(mAfterSize[0].bytes ?? 0);
  const mysqlAfter = await measureMysqlExplain(mysqlConn, querySql, mysqlVer, {
    tableBytes: mysqlAfterBytes,
    tableSize: formatBytes(mysqlAfterBytes),
  });
  await mysqlConn.query('DROP TABLE IF EXISTS bloat_demo;');

  return {
    id: def.id,
    title: def.title,
    category: def.category,
    chapterId: def.chapterId,
    datasetSummary: `bloat_demo ${bloatRows.toLocaleString()} 行に対し全件 UPDATE を4回連続実行（PG: ${formatBytes(pgBeforeBytes)} → ${formatBytes(pgAfterBytes)} / MySQL: ${formatBytes(mysqlBeforeBytes)} → ${formatBytes(mysqlAfterBytes)}）`,
    before: {
      label: def.beforeLabel,
      sql: `-- 4 rounds of full-table UPDATE without VACUUM / OPTIMIZE\n${querySql}`,
      causalSummary: def.beforeCausalSummary,
      postgres: pgBefore,
      mysql: mysqlBefore,
    },
    after: {
      label: def.afterLabel,
      sql: `-- PG: VACUUM FULL ANALYZE bloat_demo; / MySQL: OPTIMIZE TABLE bloat_demo;\n${querySql}`,
      causalSummary: def.afterCausalSummary,
      postgres: pgAfter,
      mysql: mysqlAfter,
    },
    takeaways: def.takeaways,
  };
}

async function runPartitionPruningScenario(pgClient, mysqlConn, pgVer, mysqlVer) {
  const def = getDef('partition-pruning');

  const pgPartDdls = [];
  const mysqlPartDefs = [];
  for (let month = 1; month <= 12; month += 1) {
    const mm = String(month).padStart(2, '0');
    const start = `2025-${mm}-01`;
    const end =
      month === 12
        ? '2026-01-01'
        : `2025-${String(month + 1).padStart(2, '0')}-01`;
    pgPartDdls.push(
      `CREATE TABLE events_part_2025_${mm} PARTITION OF events_part FOR VALUES FROM ('${start}') TO ('${end}');`,
    );
    mysqlPartDefs.push(
      `PARTITION p2025_${mm} VALUES LESS THAN ('${end}')`,
    );
  }

  await pgClient.query(`
    DROP TABLE IF EXISTS events_unpart;
    DROP TABLE IF EXISTS events_part;

    CREATE TABLE events_unpart (
      id INT NOT NULL,
      event_date DATE NOT NULL,
      tenant_id INT NOT NULL,
      amount INT NOT NULL,
      payload TEXT NOT NULL
    );

    CREATE TABLE events_part (
      id INT NOT NULL,
      event_date DATE NOT NULL,
      tenant_id INT NOT NULL,
      amount INT NOT NULL,
      payload TEXT NOT NULL
    ) PARTITION BY RANGE (event_date);

    ${pgPartDdls.join('\n')}

    INSERT INTO events_unpart (id, event_date, tenant_id, amount, payload)
    SELECT
      g,
      DATE '2025-01-01' + (g % 365),
      (g % 50) + 1,
      100 + ((g * 29) % 5000),
      repeat('e', 160) || lpad(g::text, 10, '0')
    FROM generate_series(1, ${ROWS}) AS g;

    INSERT INTO events_part (id, event_date, tenant_id, amount, payload)
    SELECT id, event_date, tenant_id, amount, payload FROM events_unpart;
  `);
  await pgClient.query('VACUUM ANALYZE events_unpart;');
  await pgClient.query('VACUUM ANALYZE events_part;');

  await mysqlConn.query('DROP TABLE IF EXISTS events_unpart;');
  await mysqlConn.query('DROP TABLE IF EXISTS events_part;');
  await mysqlConn.query(`
    CREATE TABLE events_unpart (
      id INT NOT NULL,
      event_date DATE NOT NULL,
      tenant_id INT NOT NULL,
      amount INT NOT NULL,
      payload VARCHAR(255) NOT NULL
    ) ENGINE=InnoDB;
  `);
  await mysqlConn.query(`
    CREATE TABLE events_part (
      id INT NOT NULL,
      event_date DATE NOT NULL,
      tenant_id INT NOT NULL,
      amount INT NOT NULL,
      payload VARCHAR(255) NOT NULL
    ) ENGINE=InnoDB
    PARTITION BY RANGE COLUMNS (event_date) (
      ${mysqlPartDefs.join(',\n      ')}
    );
  `);

  const baseMs = Date.UTC(2025, 0, 1, 0, 0, 0);
  const pad = 'e'.repeat(160);
  await mysqlConn.query('START TRANSACTION;');
  for (let start = 1; start <= ROWS; start += 2000) {
    const end = Math.min(ROWS, start + 1999);
    const tuples = [];
    for (let g = start; g <= end; g += 1) {
      const dt = formatUtcDate(baseMs, g % 365);
      const amount = 100 + ((g * 29) % 5000);
      tuples.push(
        `(${g},'${dt}',${(g % 50) + 1},${amount},'${pad}${String(g).padStart(10, '0')}')`,
      );
    }
    await mysqlConn.query(
      `INSERT INTO events_unpart (id, event_date, tenant_id, amount, payload) VALUES ${tuples.join(',')};`,
    );
  }
  await mysqlConn.query('COMMIT;');
  await mysqlConn.query(
    'INSERT INTO events_part (id, event_date, tenant_id, amount, payload) SELECT id, event_date, tenant_id, amount, payload FROM events_unpart;',
  );
  await mysqlConn.query('ANALYZE TABLE events_unpart, events_part;');

  const beforeSql = `SELECT COUNT(*) AS event_count, SUM(amount) AS total_amount
FROM events_unpart
WHERE event_date >= '2025-06-01'
  AND event_date < '2025-07-01';`;

  const afterSql = `SELECT COUNT(*) AS event_count, SUM(amount) AS total_amount
FROM events_part
WHERE event_date >= '2025-06-01'
  AND event_date < '2025-07-01';`;

  const pgBefore = await measurePgExplain(pgClient, beforeSql, pgVer, {
    partitionsScanned: '1 (unpartitioned, 12 months)',
  });
  const pgAfter = await measurePgExplain(pgClient, afterSql, pgVer, {
    partitionsScanned: 1,
    partitionsPruned: 11,
  });

  const mysqlBefore = await measureMysqlExplain(mysqlConn, beforeSql, mysqlVer, {
    partitionsScanned: '1 (unpartitioned, 12 months)',
  });
  const mysqlAfter = await measureMysqlExplain(mysqlConn, afterSql, mysqlVer, {
    partitionsScanned: 1,
    partitionsPruned: 11,
  });

  await pgClient.query('DROP TABLE IF EXISTS events_unpart, events_part;');
  await mysqlConn.query('DROP TABLE IF EXISTS events_unpart, events_part;');

  return {
    id: def.id,
    title: def.title,
    category: def.category,
    chapterId: def.chapterId,
    datasetSummary: `2025年1月〜12月の12ヶ月イベントログ ${ROWS.toLocaleString()} 行から 2025-06 の1ヶ月分を集計`,
    before: {
      label: def.beforeLabel,
      sql: beforeSql,
      causalSummary: def.beforeCausalSummary,
      postgres: pgBefore,
      mysql: mysqlBefore,
    },
    after: {
      label: def.afterLabel,
      sql: afterSql,
      causalSummary: def.afterCausalSummary,
      postgres: pgAfter,
      mysql: mysqlAfter,
    },
    takeaways: def.takeaways,
  };
}

function buildBatchInsertSql(startId, count) {
  const values = [];
  for (let i = 0; i < count; i += 1) {
    const id = startId + i;
    values.push(
      `(${id}, ${(id % 50) + 1}, ${100 + ((id * 17) % 5000)}, '2025-06-01 00:00:00', 'bulk_payload_${id}')`,
    );
  }
  return `INSERT INTO bulk_staging (id, tenant_id, amount, created_at, payload) VALUES ${values.join(', ')};`;
}

async function runBulkLoadScenario(pgClient, mysqlConn, pgVer, mysqlVer) {
  const def = getDef('bulk-load-throughput');
  const batchSize = 500;
  const batchStatements = Math.ceil(BULK_ROWS / batchSize);

  // PostgreSQL
  await pgClient.query(`
    DROP TABLE IF EXISTS bulk_staging;
    CREATE TABLE bulk_staging (
      id INT NOT NULL,
      tenant_id INT NOT NULL,
      amount INT NOT NULL,
      created_at TIMESTAMP NOT NULL,
      payload TEXT NOT NULL
    );
  `);

  const runPgSingle = async () => {
    await pgClient.query('TRUNCATE bulk_staging;');
    const t0 = performance.now();
    for (let i = 1; i <= BULK_ROWS; i += 1) {
      await pgClient.query(
        `INSERT INTO bulk_staging (id, tenant_id, amount, created_at, payload) VALUES ($1, $2, $3, '2025-06-01 00:00:00', $4)`,
        [i, (i % 50) + 1, 100 + ((i * 17) % 5000), `bulk_payload_${i}`],
      );
    }
    return performance.now() - t0;
  };

  const runPgBatch = async () => {
    await pgClient.query('TRUNCATE bulk_staging;');
    const t0 = performance.now();
    await pgClient.query('BEGIN;');
    for (let start = 1; start <= BULK_ROWS; start += batchSize) {
      const count = Math.min(batchSize, BULK_ROWS - start + 1);
      await pgClient.query(buildBatchInsertSql(start, count));
    }
    await pgClient.query('COMMIT;');
    return performance.now() - t0;
  };

  await runPgSingle();
  const pgSingleTimes = [];
  for (let i = 0; i < ITERATIONS; i += 1) pgSingleTimes.push(await runPgSingle());
  const pgSingleMs = round2(median(pgSingleTimes));
  const pgSingleRps = Math.round((BULK_ROWS / pgSingleMs) * 1000);
  const pgSingleExplain = (
    await pgClient.query(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) INSERT INTO bulk_staging (id, tenant_id, amount, created_at, payload) VALUES (999999, 1, 500, '2025-06-01 00:00:00', 'sample');`,
    )
  ).rows[0]['QUERY PLAN'];
  const pgSingleParsed = parsePgExplain(pgSingleExplain);

  await runPgBatch();
  const pgBatchTimes = [];
  for (let i = 0; i < ITERATIONS; i += 1) pgBatchTimes.push(await runPgBatch());
  const pgBatchMs = round2(median(pgBatchTimes));
  const pgBatchRps = Math.round((BULK_ROWS / pgBatchMs) * 1000);
  await pgClient.query('TRUNCATE bulk_staging;');
  const pgBatchExplain = (
    await pgClient.query(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${buildBatchInsertSql(1, Math.min(batchSize, BULK_ROWS))}`,
    )
  ).rows[0]['QUERY PLAN'];
  const pgBatchParsed = parsePgExplain(pgBatchExplain);
  await pgClient.query('DROP TABLE IF EXISTS bulk_staging;');

  // MySQL
  await mysqlConn.query('DROP TABLE IF EXISTS bulk_staging;');
  await mysqlConn.query(`
    CREATE TABLE bulk_staging (
      id INT NOT NULL,
      tenant_id INT NOT NULL,
      amount INT NOT NULL,
      created_at DATETIME NOT NULL,
      payload VARCHAR(255) NOT NULL
    ) ENGINE=InnoDB;
  `);

  const runMysqlSingle = async () => {
    await mysqlConn.query('TRUNCATE TABLE bulk_staging;');
    const t0 = performance.now();
    for (let i = 1; i <= BULK_ROWS; i += 1) {
      await mysqlConn.query(
        `INSERT INTO bulk_staging (id, tenant_id, amount, created_at, payload) VALUES (?, ?, ?, '2025-06-01 00:00:00', ?)`,
        [i, (i % 50) + 1, 100 + ((i * 17) % 5000), `bulk_payload_${i}`],
      );
    }
    return performance.now() - t0;
  };

  const runMysqlBatch = async () => {
    await mysqlConn.query('TRUNCATE TABLE bulk_staging;');
    const t0 = performance.now();
    await mysqlConn.query('START TRANSACTION;');
    for (let start = 1; start <= BULK_ROWS; start += batchSize) {
      const count = Math.min(batchSize, BULK_ROWS - start + 1);
      await mysqlConn.query(buildBatchInsertSql(start, count));
    }
    await mysqlConn.query('COMMIT;');
    return performance.now() - t0;
  };

  await runMysqlSingle();
  const mysqlSingleTimes = [];
  for (let i = 0; i < ITERATIONS; i += 1) {
    mysqlSingleTimes.push(await runMysqlSingle());
  }
  const mysqlSingleMs = round2(median(mysqlSingleTimes));
  const mysqlSingleRps = Math.round((BULK_ROWS / mysqlSingleMs) * 1000);

  await runMysqlBatch();
  const mysqlBatchTimes = [];
  for (let i = 0; i < ITERATIONS; i += 1) {
    mysqlBatchTimes.push(await runMysqlBatch());
  }
  const mysqlBatchMs = round2(median(mysqlBatchTimes));
  const mysqlBatchRps = Math.round((BULK_ROWS / mysqlBatchMs) * 1000);
  await mysqlConn.query('DROP TABLE IF EXISTS bulk_staging;');

  const pgBefore = {
    engine: 'postgres',
    version: pgVer,
    provenance: 'docker-measured',
    executionTimeMs: pgSingleMs,
    pagesOrRowsSummary: `${BULK_ROWS.toLocaleString()} rows in ${BULK_ROWS.toLocaleString()} statements (${pgSingleRps.toLocaleString()} rows/sec)`,
    primaryBottleneck: `Auto-commit 1-row INSERT × ${BULK_ROWS.toLocaleString()} — ${pgSingleMs} ms (100%)`,
    rawExplain: JSON.stringify(pgSingleExplain, null, 2),
    nodes: [
      {
        id: '0',
        operation: `Auto-commit INSERT Loop (×${BULK_ROWS.toLocaleString()})`,
        relation: 'bulk_staging',
        actualTimeMs: pgSingleMs,
        selfTimeMs: pgSingleMs,
        pctOfTotal: 100,
        estimatedRows: BULK_ROWS,
        actualRows: BULK_ROWS,
        isBottleneck: true,
        badges: [`${BULK_ROWS.toLocaleString()} commits`, `${pgSingleRps.toLocaleString()} rows/s`],
        children: pgSingleParsed.nodes.map((n) => ({
          ...n,
          id: '0.0',
          isBottleneck: false,
        })),
      },
    ],
    metrics: {
      rowsLoaded: BULK_ROWS,
      statements: BULK_ROWS,
      rowsPerSec: pgSingleRps,
    },
  };

  const pgAfter = {
    engine: 'postgres',
    version: pgVer,
    provenance: 'docker-measured',
    executionTimeMs: pgBatchMs,
    pagesOrRowsSummary: `${BULK_ROWS.toLocaleString()} rows in ${batchStatements} batched statements (${pgBatchRps.toLocaleString()} rows/sec)`,
    primaryBottleneck: `Batched Multi-Row INSERT (${batchSize} rows/stmt) — ${pgBatchMs} ms (100%)`,
    rawExplain: JSON.stringify(pgBatchExplain, null, 2),
    nodes: [
      {
        id: '0',
        operation: `Single-TX Batched INSERT (${batchStatements} × ${batchSize} rows)`,
        relation: 'bulk_staging',
        actualTimeMs: pgBatchMs,
        selfTimeMs: pgBatchMs,
        pctOfTotal: 100,
        estimatedRows: BULK_ROWS,
        actualRows: BULK_ROWS,
        isBottleneck: true,
        badges: ['1 commit', `${pgBatchRps.toLocaleString()} rows/s`],
        children: pgBatchParsed.nodes.map((n) => ({
          ...n,
          id: '0.0',
          isBottleneck: false,
        })),
      },
    ],
    metrics: {
      rowsLoaded: BULK_ROWS,
      statements: batchStatements,
      rowsPerSec: pgBatchRps,
      speedupRatio: round1(pgSingleMs / Math.max(pgBatchMs, 0.01)),
    },
  };

  const mysqlBefore = {
    engine: 'mysql',
    version: mysqlVer,
    provenance: 'docker-measured',
    executionTimeMs: mysqlSingleMs,
    pagesOrRowsSummary: `${BULK_ROWS.toLocaleString()} rows in ${BULK_ROWS.toLocaleString()} statements (${mysqlSingleRps.toLocaleString()} rows/sec)`,
    primaryBottleneck: `Auto-commit 1-row INSERT × ${BULK_ROWS.toLocaleString()} — ${mysqlSingleMs} ms (100%)`,
    rawExplain: `Measured ${BULK_ROWS} individual auto-commit INSERT statements (5-run median: ${mysqlSingleMs} ms, ${mysqlSingleRps.toLocaleString()} rows/sec).`,
    nodes: [
      {
        id: '0',
        operation: `Auto-commit INSERT Loop (×${BULK_ROWS.toLocaleString()})`,
        relation: 'bulk_staging',
        actualTimeMs: mysqlSingleMs,
        selfTimeMs: mysqlSingleMs,
        pctOfTotal: 100,
        estimatedRows: BULK_ROWS,
        actualRows: BULK_ROWS,
        isBottleneck: true,
        badges: [`${BULK_ROWS.toLocaleString()} commits`, `${mysqlSingleRps.toLocaleString()} rows/s`],
        children: [],
      },
    ],
    metrics: {
      rowsLoaded: BULK_ROWS,
      statements: BULK_ROWS,
      rowsPerSec: mysqlSingleRps,
    },
  };

  const mysqlAfter = {
    engine: 'mysql',
    version: mysqlVer,
    provenance: 'docker-measured',
    executionTimeMs: mysqlBatchMs,
    pagesOrRowsSummary: `${BULK_ROWS.toLocaleString()} rows in ${batchStatements} batched statements (${mysqlBatchRps.toLocaleString()} rows/sec)`,
    primaryBottleneck: `Batched Multi-Row INSERT (${batchSize} rows/stmt) — ${mysqlBatchMs} ms (100%)`,
    rawExplain: `Measured ${BULK_ROWS} rows in ${batchStatements} multi-row INSERT statements inside 1 transaction (5-run median: ${mysqlBatchMs} ms, ${mysqlBatchRps.toLocaleString()} rows/sec).`,
    nodes: [
      {
        id: '0',
        operation: `Single-TX Batched INSERT (${batchStatements} × ${batchSize} rows)`,
        relation: 'bulk_staging',
        actualTimeMs: mysqlBatchMs,
        selfTimeMs: mysqlBatchMs,
        pctOfTotal: 100,
        estimatedRows: BULK_ROWS,
        actualRows: BULK_ROWS,
        isBottleneck: true,
        badges: ['1 commit', `${mysqlBatchRps.toLocaleString()} rows/s`],
        children: [],
      },
    ],
    metrics: {
      rowsLoaded: BULK_ROWS,
      statements: batchStatements,
      rowsPerSec: mysqlBatchRps,
      speedupRatio: round1(mysqlSingleMs / Math.max(mysqlBatchMs, 0.01)),
    },
  };

  return {
    id: def.id,
    title: def.title,
    category: def.category,
    chapterId: def.chapterId,
    datasetSummary: `bulk_staging へ ${BULK_ROWS.toLocaleString()} 行投入（個別自動コミット INSERT vs ${batchSize}行/文の単一トランザクションバッチ）`,
    before: {
      label: def.beforeLabel,
      sql: `-- Executed ${BULK_ROWS.toLocaleString()} times individually (auto-commit)\nINSERT INTO bulk_staging (id, tenant_id, amount, created_at, payload)\nVALUES (?, ?, ?, '2025-06-01 00:00:00', ?);`,
      causalSummary: def.beforeCausalSummary,
      postgres: pgBefore,
      mysql: mysqlBefore,
    },
    after: {
      label: def.afterLabel,
      sql: `BEGIN;\n-- ${batchStatements} statements × ${batchSize} rows per INSERT\nINSERT INTO bulk_staging (id, tenant_id, amount, created_at, payload)\nVALUES (...), (...), ...;\nCOMMIT;`,
      causalSummary: def.afterCausalSummary,
      postgres: pgAfter,
      mysql: mysqlAfter,
    },
    takeaways: def.takeaways,
  };
}

async function main() {
  const startAll = performance.now();

  const pgClient = new pg.Client({
    host: process.env.PGHOST ?? '127.0.0.1',
    port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER ?? 'bench',
    password: process.env.PGPASSWORD ?? 'bench',
    database: process.env.PGDATABASE ?? 'bench',
  });
  await pgClient.connect();

  const mysqlConn = await mysql.createConnection({
    host: process.env.MYSQL_HOST ?? '127.0.0.1',
    port: Number(process.env.MYSQL_PORT ?? 3306),
    user: process.env.MYSQL_USER ?? 'bench',
    password: process.env.MYSQL_PASSWORD ?? 'bench',
    database: process.env.MYSQL_DATABASE ?? 'bench',
  });

  try {
    const pgVer = `PostgreSQL ${(await pgClient.query('SHOW server_version;')).rows[0].server_version}`;
    const [mVerRows] = await mysqlConn.query('SELECT VERSION() AS v;');
    const mysqlVer = `MySQL ${mVerRows[0].v}`;

    console.log(`[bench:docker] Connected: ${pgVer} & ${mysqlVer}`);
    console.log(
      `[bench:docker] Seeding ${ROWS.toLocaleString()} skewed rows into both engines...`,
    );

    await seedOrdersPg(pgClient, ROWS);
    await seedOrdersMysql(mysqlConn, ROWS);

    const scenarios = [];
    scenarios.push(
      await runPaginationScenario(pgClient, mysqlConn, pgVer, mysqlVer),
    );
    scenarios.push(
      await runCompositeIndexScenario(pgClient, mysqlConn, pgVer, mysqlVer),
    );
    scenarios.push(
      await runCoveringIndexScenario(pgClient, mysqlConn, pgVer, mysqlVer),
    );
    scenarios.push(
      await runMvccBloatScenario(pgClient, mysqlConn, pgVer, mysqlVer),
    );
    scenarios.push(
      await runPartitionPruningScenario(pgClient, mysqlConn, pgVer, mysqlVer),
    );
    scenarios.push(
      await runBulkLoadScenario(pgClient, mysqlConn, pgVer, mysqlVer),
    );

    const allErrors = [];
    for (const scenario of scenarios) {
      allErrors.push(...validateScenarioInvariants(scenario));
    }
    if (allErrors.length > 0) {
      throw new Error(`Invariant failures:\n${allErrors.join('\n')}`);
    }

    await mkdir(OUTPUT_DIR, { recursive: true });
    for (const scenario of scenarios) {
      await writeFile(
        path.join(OUTPUT_DIR, `${scenario.id}.json`),
        `${JSON.stringify(scenario, null, 2)}\n`,
        'utf8',
      );
    }

    const index = {
      generatedAt: new Date().toISOString(),
      datasetRows: ROWS,
      scenarios: scenarios.map((s) => {
        const def = getDef(s.id);
        return {
          id: s.id,
          title: s.title,
          category: s.category,
          chapterId: s.chapterId,
          summary: def.summary,
          pgProvenance: s.before.postgres.provenance,
          mysqlProvenance: s.before.mysql.provenance,
        };
      }),
    };

    await writeFile(
      path.join(OUTPUT_DIR, 'index.json'),
      `${JSON.stringify(index, null, 2)}\n`,
      'utf8',
    );

    const elapsedSec = round1((performance.now() - startAll) / 1000);
    console.log(
      `[bench:docker] Wrote ${scenarios.length} scenarios + index.json to ${OUTPUT_DIR} in ${elapsedSec}s (0 errors)`,
    );
  } finally {
    await pgClient.end();
    await mysqlConn.end();
  }
}

main().catch((err) => {
  console.error('[bench:docker] Fatal error:', err);
  process.exit(1);
});
