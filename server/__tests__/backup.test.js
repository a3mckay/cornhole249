// The nightly backup must read every table, including ones whose primary key
// isn't `id`. It used to run `SELECT * FROM <table> ORDER BY id` for every
// table, which failed for join_codes (keyed by `code`) and silently left it out
// of every backup.

const { dumpTables, TABLES, EXCLUDED_TABLES } = require('../lib/backup');

// A minimal stand-in for pg's Pool: answers the two catalog queries from a
// table spec and records every SELECT it is asked to run.
function fakePool(spec) {
  const queries = [];
  return {
    queries,
    async query(sql) {
      queries.push(sql);
      if (sql.includes('information_schema.tables')) {
        return { rows: Object.keys(spec).map((table_name) => ({ table_name })) };
      }
      if (sql.includes('information_schema.table_constraints')) {
        const rows = [];
        for (const [table_name, { pk = [] }] of Object.entries(spec)) {
          for (const column_name of pk) rows.push({ table_name, column_name });
        }
        return { rows };
      }
      const m = sql.match(/^SELECT \* FROM "([^"]+)"/);
      if (!m) throw new Error(`unexpected query: ${sql}`);
      const t = spec[m[1]];
      if (t.fail) throw new Error(t.fail);
      if (/ORDER BY "id"/.test(sql) && !(t.pk || []).includes('id')) {
        throw new Error('column "id" does not exist');
      }
      return { rows: t.rows || [] };
    },
  };
}

function fullSpec(overrides = {}) {
  const spec = {};
  for (const t of TABLES) spec[t] = { pk: ['id'], rows: [{ id: 1 }] };
  spec.join_codes = { pk: ['code'], rows: [{ code: 'ABC123' }, { code: 'XYZ789' }] };
  spec.user_sport_ratings = { pk: ['user_id', 'sport'], rows: [{ user_id: 1, sport: 'pool', rating: 1000 }] };
  spec.kv_store = { pk: ['key'], rows: [{ key: 'k', value: 'v' }] };
  spec.session = { pk: ['sid'], rows: [{ sid: 'secret' }] };
  spec._migrations = { pk: ['name'], rows: [{ name: '001_initial_schema' }] };
  return { ...spec, ...overrides };
}

let warn;
beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => warn.mockRestore());

describe('dumpTables', () => {
  test('backs up join_codes, ordered by its real primary key', async () => {
    const pool = fakePool(fullSpec());
    const { tables, skipped } = await dumpTables(pool);
    expect(skipped).toEqual([]);
    expect(tables.join_codes).toEqual([{ code: 'ABC123' }, { code: 'XYZ789' }]);
    expect(pool.queries).toContain('SELECT * FROM "join_codes" ORDER BY "code"');
    expect(pool.queries).toContain('SELECT * FROM "user_sport_ratings" ORDER BY "user_id", "sport"');
  });

  test('no table in the order list is skipped when the schema is complete', async () => {
    const { tables, skipped } = await dumpTables(fakePool(fullSpec()));
    expect(skipped).toEqual([]);
    for (const t of TABLES) expect(tables[t].length).toBeGreaterThan(0);
    expect(warn).not.toHaveBeenCalled();
  });

  test('leaves out login sessions and the migrations log', async () => {
    const { tables } = await dumpTables(fakePool(fullSpec()));
    for (const t of EXCLUDED_TABLES) expect(tables).not.toHaveProperty(t);
  });

  test('a table missing from the order list is still backed up, with a warning', async () => {
    const pool = fakePool(fullSpec({ brand_new: { pk: ['id'], rows: [{ id: 7 }] } }));
    const { tables, skipped } = await dumpTables(pool);
    expect(tables.brand_new).toEqual([{ id: 7 }]);
    expect(skipped).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('brand_new'));
  });

  test('a table with no primary key is read without ORDER BY', async () => {
    const pool = fakePool(fullSpec({ loose: { pk: [], rows: [{ a: 1 }] } }));
    const { tables } = await dumpTables(pool);
    expect(tables.loose).toEqual([{ a: 1 }]);
    expect(pool.queries).toContain('SELECT * FROM "loose"');
  });

  test('a failing or missing table is reported in skipped instead of failing the backup', async () => {
    const spec = fullSpec({ comments: { pk: ['id'], fail: 'permission denied' } });
    delete spec.matches;
    const { tables, skipped } = await dumpTables(fakePool(spec));
    expect(skipped).toEqual([
      { table: 'matches', reason: 'table does not exist' },
      { table: 'comments', reason: 'permission denied' },
    ]);
    expect(tables.comments).toEqual([]);
    expect(tables.leagues).toEqual([{ id: 1 }]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Skipping table "comments"'));
  });
});
