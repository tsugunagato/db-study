import type { QuizQuestion } from '@/types/domain';

export const QUIZ_QUESTIONS: QuizQuestion[] = [
  // Chapter 1: 物理構造 (3 questions)
  {
    id: 'q-ch1-1',
    chapterId: 'ch1-storage',
    engine: 'mysql',
    prompt:
      'MySQL（InnoDB）の大規模テーブルで主キーを BIGINT から CHAR(36) の UUIDv4 に変更し、セカンダリインデックスを5本貼ったところ、書き込み性能が大幅に低下し、全インデックスの合計サイズも急増しました。直接の原因として最も適切なものはどれですか？',
    choices: [
      'UUIDv4はランダム挿入によりクラスタ化インデックスのページ分割を頻発させ、かつ36バイトの主キー値が5本すべてのセカンダリインデックスのリーフにコピーされるため',
      'InnoDBはCHAR型の主キーに対してB+Treeを構築できず、ハッシュインデックスにフォールバックするため',
      'UUIDv4を使うとInnoDBのページサイズが16KBから8KBに縮小され、ページ数が倍増するため',
      'セカンダリインデックスのリーフにヒープのCTID（6バイト）とCHAR(36)の両方が重複保存されるため',
    ],
    correctIndex: 0,
    explanation:
      'InnoDBではテーブル本体が主キー順のクラスタ化インデックスであり、ランダムなUUIDv4は既存ページの中央への割り込みによるページ分割・断片化を引き起こします。さらに、すべてのセカンダリインデックスのリーフに主キー値がそのまま格納されるため、主キーの肥大化が全インデックスへ波及します。',
  },
  {
    id: 'q-ch1-2',
    chapterId: 'ch1-storage',
    engine: 'both',
    prompt:
      'セカンダリインデックス経由で1行を取得するときの「テーブル本体への引き戻し」の仕組みについて、PostgreSQLとMySQL（InnoDB）の違いを正しく説明しているのはどれですか？',
    choices: [
      '両方ともセカンダリインデックスのリーフに主キー値を持ち、主キーインデックスを再探索する',
      'PostgreSQLはセカンダリインデックスからCTID（物理位置）を得てヒープページを直接参照し、InnoDBは主キー値を得てクラスタ化B+Treeを再度探索する',
      'InnoDBはセカンダリインデックスに物理ページ番号を持ち、PostgreSQLは主キー値でクラスタ化ヒープを再探索する',
      'PostgreSQLではセカンダリインデックスのリーフに行の全カラムが必ずコピーされるため本体参照は発生しない',
    ],
    correctIndex: 1,
    explanation:
      'PostgreSQLのインデックスリーフにはヒープ上の物理位置（CTID）が入るため直接ヒープページへアクセスします。InnoDBのセカンダリインデックスリーフには主キー値が入り、その主キーでクラスタ化B+Treeをもう一度たどる（ダブルルックアップ）構造です。',
  },
  {
    id: 'q-ch1-3',
    chapterId: 'ch1-storage',
    engine: 'both',
    prompt:
      '分散システムで衝突しないIDを主キーにしたいが、B+Treeのページ分割とキャッシュ効率低下を最小限に抑えたい場合、実務で最も適した設計はどれですか？',
    choices: [
      'ランダム生成のUUIDv4をVARCHAR(36)で主キーにする',
      '時刻プレフィックスを持つUUIDv7（またはULID）をバイナリ型（PostgreSQLのuuid型 / MySQLのBINARY(16)）で主キーにする',
      '主キーを一切定義せず、全検索をセカンダリインデックスだけで行う',
      '主キーをMD5ハッシュ文字列にして全ページへ均等に分散書き込みする',
    ],
    correctIndex: 1,
    explanation:
      'UUIDv7やULIDは上位ビットにタイムスタンプを持つため、新規挿入がほぼ単調増加となりB+Treeの右端ページへ集中します。さらに16バイトのバイナリ型で格納することで、文字列（36バイト）よりインデックスサイズとメモリ消費を大きく抑えられます。',
  },

  // Chapter 2: インデックスと実行計画 (3 questions)
  {
    id: 'q-ch2-1',
    chapterId: 'ch2-indexes',
    engine: 'both',
    prompt:
      '次のSQLを高速化するために1本だけ複合インデックスを作成します。最も探索範囲を狭くでき、追加のソート（Sort / filesort）も回避できるインデックス定義はどれですか？',
    code: `SELECT id, total_amount
FROM orders
WHERE status = 'paid'
  AND created_at >= '2025-04-01'
ORDER BY created_at DESC
LIMIT 50;`,
    choices: [
      '(created_at, status)',
      '(status, created_at)',
      '(total_amount, status, created_at)',
      '(id, status, created_at)',
    ],
    correctIndex: 1,
    explanation:
      '等価条件（status = \'paid\'）を左、範囲条件かつORDER BY対象の列（created_at）を右に置いた `(status, created_at)` が最適です。`status = \'paid\'` の区画内で `created_at` が既にソートされているため、後ろから50件読むだけでソートなしに完了します。',
  },
  {
    id: 'q-ch2-2',
    chapterId: 'ch2-indexes',
    engine: 'postgres',
    prompt:
      'PostgreSQLでカバリングインデックスを作成し、EXPLAIN (ANALYZE, BUFFERS) で `Index Only Scan` が選ばれました。しかし `Heap Fetches: 120000` と表示され、期待したほど速くなりません。最も可能性が高い原因と対策はどれですか？',
    choices: [
      'PostgreSQLはIndex Only Scanでも常に全行のヒープを読む仕様なので高速化できない',
      'テーブルのVisibility Mapが未更新（VACUUMが追いついていない）のため可視性確認でヒープ参照が発生している。VACUUM実行とautovacuum調整を行う',
      'shared_buffersが大きすぎるためOSキャッシュと競合している。shared_buffersを16MBまで減らす',
      'ORDER BY句にDESCを指定すると必ずHeap Fetchesが発生するためASCに変更する',
    ],
    correctIndex: 1,
    explanation:
      'PostgreSQLのインデックスにはMVCCの可視性情報が含まれないため、Visibility MapでAll-Visibleになっていないページはヒープを確認しに行きます（Heap Fetches）。VACUUMによってVisibility Mapが更新されるとHeap Fetchesが0に近づき、本来のIndex Only Scanの速度が出ます。',
  },
  {
    id: 'q-ch2-3',
    chapterId: 'ch2-indexes',
    engine: 'both',
    prompt:
      '1,000万行の記事テーブルで `ORDER BY created_at DESC, id DESC LIMIT 20 OFFSET 500000` が数秒かかっています。最も根本的な改善策はどれですか？',
    choices: [
      'OFFSETの上限を500000に固定してクエリキャッシュに期待する',
      '前ページ末尾の (created_at, id) をWHERE条件に渡すKeysetページネーションへ書き換える',
      'LIMITを20から200に増やして1回あたりの取得効率を上げる',
      'created_atにハッシュインデックスを貼る',
    ],
    correctIndex: 1,
    explanation:
      'OFFSET 500000は先頭から500,020件を実際に読み捨てるためページが深くなるほど線形に遅くなります。前ページ末尾のキーで `WHERE (created_at, id) < (?, ?)` と絞るKeysetページネーションにすれば、B-Treeから直接目的位置へシークでき、深いページでも数ミリ秒で返ります。',
  },

  // Chapter 3: MVCC・肥大化・ロック (3 questions)
  {
    id: 'q-ch3-1',
    chapterId: 'ch3-mvcc',
    engine: 'postgres',
    prompt:
      'PostgreSQLで10万行しかないジョブ状態テーブルが、高頻度のUPDATEを続けた結果10GB以上に肥大し、単純なSELECTまで極端に遅くなりました。さらに長時間アイドル状態のまま開いたトランザクション（idle in transaction）が1本残っています。何が起きていますか？',
    choices: [
      '古いスナップショットを持つ長時間トランザクションがxminを固定し、autovacuumがデッドタプルを回収できなくなっている',
      'PostgreSQLのUndoログが10GBの上限に達し、ヒープファイルへ溢れ出している',
      'idle in transactionがテーブル全体にACCESS EXCLUSIVEロックを保持しているため',
      'HOT更新が効きすぎてページ内の空き領域がゼロになったため',
    ],
    correctIndex: 0,
    explanation:
      'PostgreSQLのMVCCはUPDATEのたびに新タプルを追記します。古いトランザクションが1本でも残っていると、それより新しいデッドタプルをVACUUMが回収できず、テーブル肥大（Bloat）が止まらなくなります。`idle_in_transaction_session_timeout` の設定が有効です。',
  },
  {
    id: 'q-ch3-2',
    chapterId: 'ch3-mvcc',
    engine: 'postgres',
    prompt:
      'PostgreSQLで頻繁にUPDATEされる `retry_count` 列があり、この列にはインデックスを貼っていません。更新負荷とインデックス肥大を抑えるHOT更新（Heap-Only Tuple）を発動させやすくする設定はどれですか？',
    choices: [
      'retry_countにB-Treeインデックスを追加する',
      'テーブルの fillfactor を 70〜85 程度に設定し、各ヒープページに新タプル用の空き領域を残す',
      '分離レベルを SERIALIZABLE に変更する',
      'autovacuumを無効化してページ分割を防ぐ',
    ],
    correctIndex: 1,
    explanation:
      'HOT更新は「インデックス列を変更しない」かつ「同一ヒープページ内に新タプルを置く空きがある」ときに発動します。既定のfillfactor=100ではページが満杯になりやすくHOTが失敗するため、更新頻度の高いテーブルではfillfactorを下げて余白を確保します。',
  },
  {
    id: 'q-ch3-3',
    chapterId: 'ch3-mvcc',
    engine: 'mysql',
    prompt:
      'MySQL（InnoDB、既定のREPEATABLE READ）で、存在しないキー範囲に対する `SELECT ... FOR UPDATE` を複数セッションが同時実行した直後に、別キーの `INSERT` を実行したらデッドロックが頻発しました。主な原因はどれですか？',
    choices: [
      'InnoDBのREPEATABLE READではギャップロックがかかり、複数セッションが同じ隙間を共有ロックした後、互いのギャップロック解放を待ちながらINSERTインテンションロックを取ろうとしたため',
      'InnoDBはSELECT文でも必ずテーブル全体のロックを取得するため',
      'MySQLはデッドロック検知機能を持たず、常にランダムにトランザクションを失敗させるため',
      'Undoログが満杯になりINSERTが書き込めなくなったため',
    ],
    correctIndex: 0,
    explanation:
      'InnoDBのREPEATABLE READではファントム防止のためギャップロックが取得されます。ギャップロック同士は互いに両立しますが、その隙間へのINSERTはブロックされるため、複数セッションがギャップロックを取った後にINSERTすると典型的なデッドロックが起きます。業務要件が許せば `READ COMMITTED` の採用が有効です。',
  },

  // Chapter 4: パーティショニング・バルク・DDL (3 questions)
  {
    id: 'q-ch4-1',
    chapterId: 'ch4-partition-bulk',
    engine: 'both',
    prompt:
      '`created_at` で月別レンジパーティショニングされたイベントテーブルに対し、2025年4月分だけを集計したいと考えています。パーティションプルーニングが確実に効くクエリはどれですか？',
    choices: [
      "SELECT count(*) FROM events WHERE TO_CHAR(created_at, 'YYYY-MM') = '2025-04';",
      "SELECT count(*) FROM events WHERE created_at >= '2025-04-01' AND created_at < '2025-05-01';",
      "SELECT count(*) FROM events WHERE EXTRACT(YEAR FROM created_at) = 2025 AND EXTRACT(MONTH FROM created_at) = 4;",
      "SELECT count(*) FROM events WHERE DATE_ADD(created_at, INTERVAL 1 DAY) >= '2025-04-02';",
    ],
    correctIndex: 1,
    explanation:
      'パーティションプルーニングはパーティションキー列をそのまま定数・パラメータと範囲比較したときに効きます。`TO_CHAR` や `EXTRACT` などの関数で列を加工するとオプティマイザが対象パーティションを特定できず、全パーティション走査になります。',
  },
  {
    id: 'q-ch4-2',
    chapterId: 'ch4-partition-bulk',
    engine: 'both',
    prompt:
      '初期移行で500万件のCSVデータを新規テーブルへ最速で投入したい場合、最も効率のよい手順の組み合わせはどれですか？',
    choices: [
      '先にセカンダリインデックスを5本すべて作成し、オートコミットONで1行ずつINSERTする',
      'セカンダリインデックスを張る前に `COPY` / `LOAD DATA INFILE`（またはチャンク化したバルクINSERT）で投入し、完了後にインデックスを作成する',
      '1行INSERTのたびに `VACUUM` / `OPTIMIZE TABLE` を実行する',
      'パーティションを1日ごとに3,650個作成してから1行ずつINSERTする',
    ],
    correctIndex: 1,
    explanation:
      '1行ごとのオートコミットINSERTは毎回パースとWAL/Redoのfsyncが発生して極端に遅くなります。専用バルクロード（`COPY` / `LOAD DATA`）でデータ本体を一括投入し、最後にソートベースでセカンダリインデックスを一括構築するのが最速です。',
  },
  {
    id: 'q-ch4-3',
    chapterId: 'ch4-partition-bulk',
    engine: 'both',
    prompt:
      '本番DBで `ALTER TABLE` やDDLを実行した際、DDL自体は軽量なはずなのに、数秒後にサイト全体の通常SELECT/UPDATEがすべてタイムアウトし始めました。何が起きた可能性が最も高いですか？',
    choices: [
      'DDLが開始時に必要な強いロック（排他MDL / ACCESS EXCLUSIVE）の取得で、先行する長時間SELECTの完了待ちに入り、その後続の通常クエリがすべてDDLの後ろに並んだ（ロック待ち連鎖）',
      'DDL実行中は自動的にバッファプールが0MBにクリアされるため',
      'DDLを実行すると必ずテーブル全体が再パーティショニングされるため',
      'レプリカ側からの問い合わせがプライマリのDDLを無限ループさせたため',
    ],
    correctIndex: 0,
    explanation:
      'メタデータロック（MDL）や `ACCESS EXCLUSIVE` ロックは、先行する長時間クエリが終わるまで待機します。その間、後続の通常クエリもロック待ちキューの後ろに並ぶため、サービス全体が詰まります。本番DDLでは必ず `lock_timeout` / `lock_wait_timeout` を短く設定してリトライ設計にします。',
  },

  // Chapter 5: 運用・チューニング (3 questions)
  {
    id: 'q-ch5-1',
    chapterId: 'ch5-ops',
    engine: 'postgres',
    prompt:
      'RAM 32GBのPostgreSQL専用サーバーで、ソートを速くしようと `work_mem = 2GB`、最大接続数 `max_connections = 200` に設定したところ、ピーク時にOSのOOM KillerでPostgreSQLが落ちました。原因として正しいものはどれですか？',
    choices: [
      'shared_buffersが32GBを超えていたため',
      'work_memはサーバー全体の上限ではなく「1クエリ内のソート/ハッシュ操作ごと」に確保されるため、同時実行数が増えるとメモリ使用量が急増しRAMを超過した',
      'work_memを2GBにするとWALファイルがすべてメモリ上に展開されるため',
      'PostgreSQLではwork_memの上限が64MBにハードコードされているため',
    ],
    correctIndex: 1,
    explanation:
      '`work_mem` は接続単位ですらなく、1クエリ内の各ソート・ハッシュノードごとに確保されます。複雑なクエリが数十並列で走ると、`work_mem × 操作数 × 同時クエリ数` が一気にRAMを食い潰します。通常は数十MB程度に抑え、重いバッチだけセッション単位で `SET LOCAL work_mem` します。',
  },
  {
    id: 'q-ch5-2',
    chapterId: 'ch5-ops',
    engine: 'both',
    prompt:
      'データベースがコミット時にデータファイル（ランダムなページ）を直接ディスクへ書き戻さず、まずWAL / Redo Logへ書き込む最大の理由はどれですか？',
    choices: [
      'WAL / Redo Logはシーケンシャル書き込みで高速に永続化でき、クラッシュ時もログ再生でコミット済みデータを復元できるため',
      'WAL / Redo Logに書けばデータファイルへの反映は永久に不要になるため',
      'WAL / Redo Logはメモリ上だけに置かれディスクI/Oが発生しないため',
      'セカンダリインデックスの検索をWAL経由で行うほうが速いため',
    ],
    correctIndex: 0,
    explanation:
      'ランダムなデータページをコミットのたびにディスクへ同期するとI/Oが破綻します。変更差分だけをシーケンシャルにWAL/Redoへ書き出して永続性（Durability）を担保し、ダーティページ本体はチェックポイントでまとめて非同期フラッシュするのが現代RDBMSの基本設計です。',
  },
  {
    id: 'q-ch5-3',
    chapterId: 'ch5-ops',
    engine: 'both',
    prompt:
      '読み取り負荷分散のためリードレプリカを導入したところ、「ユーザーが設定を保存した直後の画面遷移で、変更前の古い設定が表示される」という不具合が時折発生します。最も適切な対処はどれですか？',
    choices: [
      'レプリカのバッファプールを2倍に増やす',
      '更新直後の自ユーザー参照など強い整合性（Read-Your-Writes）が必要な読み取りはプライマリへ向けるようルーティングを分ける',
      'レプリカに対して毎回 `ANALYZE` を実行してからSELECTする',
      'すべてのSELECTに `FOR UPDATE` を付けてレプリカで実行する',
    ],
    correctIndex: 1,
    explanation:
      '非同期レプリケーションではプライマリへのコミットとレプリカへの反映の間に必ず遅延が生じます。更新直後の読み取りや在庫・残高確認など最新値が必要なクエリはプライマリへ向け、数秒の遅延を許容できる参照だけをレプリカへ逃がすのが定石です。',
  },
];
