import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import ts from "typescript";
import readWorkbook from "read-excel-file/node";

const temporary = await mkdtemp(path.join(tmpdir(), "rail-wear-import-test-"));
for (const name of ["railWearLocations", "railWearImport", "railWearImportServer", "auditLog", "requestContext"]) {
  const source = await readFile(new URL(`../app/lib/${name}.ts`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  const code = compiled.outputText.replace(/from "\.\/(\w+)"/g, 'from "./$1.mjs"').replace('"read-excel-file/node"', JSON.stringify(import.meta.resolve("read-excel-file/node")));
  await writeFile(path.join(temporary, `${name}.mjs`), code);
}
const { parseWearImportSheets: parse, planWearImport: plan, normalizeWearImportDate } = await import(pathToFileURL(path.join(temporary, "railWearImport.mjs")));
const { getRailWearLocation } = await import(pathToFileURL(path.join(temporary, "railWearLocations.mjs")));
const { handleRailWearImport } = await import(pathToFileURL(path.join(temporary, "railWearImportServer.mjs")));
after(() => rm(temporary, { recursive: true, force: true }));
const options = { scope: "latest", inspector: "測試量測人員", today: "2026-11-10" };
const errors = (result) => result.issues.filter((issue) => issue.severity === "error");

function fixture() {
  return ["up", "down"].map((direction) => {
    const data = [["區間", "項次", "里程(Km)", "曲線半徑(m)", "左/右軌", "量測項目", "起始日", null, "量測數值及說明"]];
    for (let point = 1; point <= (direction === "up" ? 15 : 16); point++) {
      const location = getRailWearLocation(direction, point);
      data.push(
        [`Y99${location.from}至Y98${location.to}`, point, "日期"],
        [null, null, null, null, null, null, null, null, "115/07/30", "115/08/30"],
        [null, null, "累計天數"],
        [null, null, location.mileage, 100, "左軌", "內緣磨耗(A點)", 7, 0, 2.3, 2.4],
        [null, null, null, null, null, "踏面磨耗(B點)", 3, 0, 1.3, 1.4],
        [null, null, null, null, null, "流潰厚度(C點)", 2, 0, 0.2, 0.3],
        [null, null, null, null, null, "波狀磨耗波深"],
        [null, null, null, null, "右軌", "內緣磨耗(A點)", 7, 0, 2.5, 2.6],
        [null, null, null, null, null, "踏面磨耗(B點)", 3, 0, 1.5, 1.6],
        [null, null, null, null, null, "流潰厚度(C點)"],
        [null, null, null, null, null, "波狀磨耗波深"],
        [null, null, "備註", null, null, null, null, null, "手工工具量測", "手工工具量測"],
      );
    }
    return { sheet: `Y7-Y20${direction === "up" ? "上行" : "下行"}`, data };
  });
}

test("maps 31 locations × two rails × A/B using headings, mileage and station names", () => {
  const result = parse(fixture(), options);
  assert.deepEqual(errors(result), []);
  assert.equal(result.records.length, 124);
  assert.equal(result.ignoredMeasurementRows, 124);
  assert.deepEqual(result.selectedDates, ["2026-08-30"]);
  assert.deepEqual(result.records.slice(0, 4).map((r) => [r.direction, r.pointNumber, r.side, r.mode, r.wear]), [["up", 1, "left", "side", 2.4], ["up", 1, "left", "tread", 1.4], ["up", 1, "right", "side", 2.6], ["up", 1, "right", "tread", 1.6]]);
  assert.equal(parse(fixture(), { ...options, scope: "all" }).records.length, 248);
  assert.match(result.records[0].note, /Y7-Y20上行!J5/);
  const rearranged = fixture();
  // Swapping labeled identity columns is safe: row values travel with their headers.
  for (const sheet of rearranged) for (const row of sheet.data) [row[2], row[3]] = [row[3], row[2]];
  assert.deepEqual(parse(rearranged, options).records, result.records);
});

test("rejects missing, duplicate or unknown identities and incorrect mileage/direction", () => {
  for (const mutate of [
    (s) => s.pop(),
    (s) => { s[0].data[0][5] = "未知項目"; },
    (s) => { s[0].data[4][2] = "999K+999m"; },
    (s) => { s[0].data[1][0] = "秀朗橋至十四張"; },
    (s) => { s[0].data[13][1] = 1; },
    (s) => { s[0].data[4][4] = "不明軌別"; },
    (s) => { s[0].data[5][5] = "內緣磨耗(B點)"; },
    (s) => { s[0].data[4][3] = 201; },
    (s) => { s[0].data[1][1] = true; },
  ]) {
    const sheets = fixture(); mutate(sheets);
    assert.ok(errors(parse(sheets, options)).length > 0);
  }
});

test("latest scope keeps each point's actual date and never substitutes an older value for a blank latest cell", () => {
  const sheets = fixture();
  sheets[0].data[2][9] = "115/08/24";
  sheets[0].data[4][9] = null;
  const result = parse(sheets, options);
  assert.deepEqual(errors(result), []);
  assert.deepEqual(result.selectedDates, ["2026-08-24", "2026-08-30"]);
  assert.equal(result.records.length, 123);
  assert.equal(result.skippedBlankCount, 1);
  assert.equal(result.records.find((r) => r.direction === "up" && r.pointNumber === 1 && r.mode === "tread").measuredAt, "2026-08-24");
  assert.ok(!result.records.some((r) => r.direction === "up" && r.pointNumber === 1 && r.mode === "side" && r.side === "left"));
  sheets[0].data[2][9] = "115/08/0˙4";
  assert.ok(errors(parse(sheets, options)).some((issue) => issue.source === "Y7-Y20上行!J3"));
});

test("rejects bad numeric input without stripping text, rounding or interpreting blanks as zero", () => {
  for (const value of [-1, 21, Infinity, NaN, true, "3mm", "1,200", "=2+2", "--", 2.345]) {
    const sheets = fixture(); sheets[0].data[4][9] = value;
    assert.ok(errors(parse(sheets, options)).some((issue) => issue.source === "Y7-Y20上行!J5"), String(value));
  }
  const sheets = fixture(); sheets[0].data[4][9] = null;
  const result = parse(sheets, options);
  assert.equal(result.records.length, 123);
  assert.equal(result.skippedBlankCount, 1);
  assert.ok(result.issues.some((issue) => issue.message.includes("空白")));
  sheets[0].data[4][9] = 0;
  const zero = parse(sheets, options);
  assert.equal(zero.records[0].wear, 0);
  assert.ok(zero.issues.some((issue) => issue.message.includes("磨耗為 0")));
});

test("validates ROC/Gregorian dates, future dates and values lacking a date", () => {
  assert.equal(normalizeWearImportDate("115/08/30"), "2026-08-30");
  assert.equal(normalizeWearImportDate("2024-02-29"), "2024-02-29");
  assert.equal(normalizeWearImportDate("115/02/30"), null);
  assert.equal(normalizeWearImportDate(46000), null);
  for (const value of ["115/02/30", "116/01/01", null, "115年8月", "115/07/30"]) {
    const sheets = fixture(); sheets[0].data[2][9] = value;
    assert.ok(errors(parse(sheets, options)).length > 0);
  }
});

test("flags threshold values, abrupt changes and maintenance notes without inventing replacement events", () => {
  const sheets = fixture();
  sheets[0].data[4][9] = 8;
  sheets[0].data[5][9] = 0.2;
  sheets[0].data[12][9] = "115/08/11施作降踏面處理，銑削深度1mm(右軌)";
  const result = parse(sheets, options);
  assert.deepEqual(errors(result), []);
  for (const word of ["維修值", "下降", "增加", "維護"]) assert.ok(result.issues.some((issue) => issue.message.includes(word)), word);
  assert.ok(result.records.every((record) => record.recordType === "measurement"));
  assert.match(result.records[0].note, /銑削深度1mm/);
});

test("skips equal measurements but blocks conflicts, deleted records and replacement events", () => {
  const parsed = parse(fixture(), options);
  const existing = { ...parsed.records[0], id: "stored", revisionNo: 0, deletion: null };
  const duplicate = plan(parsed, [existing]);
  assert.equal(duplicate.duplicateCount, 1);
  assert.equal(duplicate.newRecords.length, 123);
  assert.deepEqual(errors(duplicate), []);
  for (const change of [{ wear: 4 }, { deletion: { deletedAt: "2026-11-01" } }, { recordType: "replacement" }]) assert.ok(errors(plan(parsed, [{ ...existing, ...change }])).length);
  const repeated = { ...parsed, records: [...parsed.records, parsed.records[0]] };
  assert.ok(errors(plan(repeated, [])).some((issue) => issue.message.includes("重複")));
});

const samplePath = new URL("../../1150830  正線軌道鋼軌磨耗檢測位置磨耗量測表(R200以下).xlsx", import.meta.url);
const sampleAvailable = await access(samplePath).then(() => true, () => false);

test("reads the user's actual workbook: 124 latest values, known spot checks, no identity/format errors", { skip: !sampleAvailable }, async () => {
  const sheets = await readWorkbook(await readFile(samplePath));
  const result = parse(sheets, options);
  assert.deepEqual(errors(result), []);
  assert.equal(result.records.length, 124);
  assert.equal(result.records[0].wear, 3.7);
  assert.equal(result.records[1].wear, 2.7);
  assert.equal(result.records[0].source, "Y7-Y20上行!Y5");
  const historical = parse(sheets, { ...options, scope: "all" });
  // U-column dates (previously "115/05/0˙7") were corrected to 115/05/07 on 2026-12-14.
  assert.ok(!historical.issues.some((issue) => issue.source === "Y7-Y20上行!U27"));
  assert.ok(historical.records.some((record) => record.source === "Y7-Y20上行!U29" && record.measuredAt === "2026-05-07" && record.wear === 3.4));
  assert.ok(errors(historical).some((issue) => issue.message.includes("重複日期")));
  assert.ok(historical.records.length > 124);
  console.log(JSON.stringify({ actualWorkbook: { latestCount: result.records.length, warningCount: result.issues.length, historicalCount: historical.records.length, historicalWarningCount: historical.issues.length } }));
});

async function testStore() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE users (id TEXT PRIMARY KEY)");
  for (const migration of ["0011_cultured_stick.sql", "0012_secret_beast.sql"]) sqlite.exec((await readFile(new URL(`../drizzle/${migration}`, import.meta.url), "utf8")).replaceAll("--> statement-breakpoint", ""));
  const database = {
    prepare(sql) { return { sql, args: [], bind(...args) { return { sql, args }; } }; },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try { for (const statement of statements) sqlite.prepare(statement.sql).run(...statement.args); sqlite.exec("COMMIT"); }
      catch (error) { sqlite.exec("ROLLBACK"); throw error; }
      return [];
    },
  };
  const store = { database, listRecords: async () => sqlite.prepare("SELECT * FROM rail_wear_records").all().map((row) => ({ id: row.id, mode: row.mode, direction: row.direction, pointNumber: row.point_number, side: row.rail_side, measuredAt: row.measured_at, wear: row.wear, inspector: row.inspector, method: row.method, recordType: row.record_type, note: row.note, revisionNo: 0, deletion: null })) };
  return { sqlite, store, count: () => sqlite.prepare("SELECT COUNT(*) AS n FROM rail_wear_records").get().n };
}

const actor = { username: "admin", name: "admin", role: "admin", sessionVersion: 1, expiresAt: 9999999999 };
async function request(extra = {}) {
  const form = new FormData();
  form.set("file", new File([await readFile(samplePath)], "mainline.xlsx"));
  for (const [key, value] of Object.entries({ action: "preview", scope: "latest", inspector: "原表未記載", ...extra })) form.set(key, value);
  return new Request("http://localhost/api/rail-wear", { method: "POST", body: form });
}

test("server revalidates, requires review, writes atomically and safely skips a second import", { skip: !sampleAvailable }, async () => {
  const { sqlite, store, count } = await testStore();
  try {
    assert.equal((await handleRailWearImport(await request(), { ...actor, role: "user" }, store)).status, 403);
    const previewResponse = await handleRailWearImport(await request(), actor, store);
    assert.equal(previewResponse.status, 200);
    const preview = await previewResponse.json();
    assert.equal(preview.newCount, 124);
    assert.equal(count(), 0);
    assert.equal((await handleRailWearImport(await request({ action: "commit" }), actor, store)).status, 409);
    assert.equal((await handleRailWearImport(await request({ action: "commit", previewId: preview.previewId }), actor, store)).status, 422);
    assert.equal(count(), 0);
    const saved = await handleRailWearImport(await request({ action: "commit", previewId: preview.previewId, warningsReviewed: "yes", reviewReason: "測試環境已核對全部原表資料" }), actor, store);
    assert.equal(saved.status, 201);
    assert.equal((await saved.json()).insertedCount, 124);
    assert.equal(count(), 124);
    const metadata = JSON.parse(sqlite.prepare("SELECT metadata_json FROM audit_events").get().metadata_json);
    assert.equal(metadata.mappingVersion, "mainline-r200-v1");
    assert.match(metadata.fileHash, /^[a-f0-9]{64}$/);
    const repeat = await (await handleRailWearImport(await request(), actor, store)).json();
    assert.equal(repeat.newCount, 0);
    assert.equal(repeat.duplicateCount, 124);
    assert.equal(errors(repeat).length, 0);
  } finally { sqlite.close(); }
});

test("database changes invalidate review; any mid-batch database failure rolls back every record", { skip: !sampleAvailable }, async () => {
  const { sqlite, store, count } = await testStore();
  try {
    const preview = await (await handleRailWearImport(await request(), actor, store)).json();
    const commit = { action: "commit", previewId: preview.previewId, warningsReviewed: "yes", reviewReason: "測試環境核對原表" };
    assert.equal((await handleRailWearImport(await request({ ...commit, inspector: "已更改人員" }), actor, store)).status, 409);
    const changedStore = { ...store, listRecords: async () => [{ ...preview.records[0], id: "concurrent-record", wear: 9, revisionNo: 0, deletion: null }] };
    assert.equal((await handleRailWearImport(await request(commit), actor, changedStore)).status, 409);
    assert.equal(count(), 0);
    sqlite.exec("CREATE TRIGGER test_failure BEFORE INSERT ON rail_wear_records WHEN NEW.point_number = 10 BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    assert.equal((await handleRailWearImport(await request(commit), actor, store)).status, 409);
    assert.equal(count(), 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_events").get().n, 0);
  } finally { sqlite.close(); }
});

test("year scope imports every date in that calendar year only and blocks bad dates inside it", () => {
  assert.equal(parse(fixture(), { ...options, scope: "year:2026" }).records.length, 248);
  assert.ok(parse(fixture(), { ...options, scope: "year:2025" }).issues.some((issue) => issue.severity === "error" && issue.message.includes("沒有可匯入")));
  assert.ok(errors(parse(fixture(), { ...options, scope: "year:abc" })).some((issue) => issue.source === "匯入範圍"));
  const sheets = fixture();
  sheets[0].data[2][8] = "115/07/3˙0"; // first (non-latest) date column of up #1, inside 2026
  assert.ok(errors(parse(sheets, { ...options, scope: "year:2026" })).some((issue) => issue.source === "Y7-Y20上行!I3"));
  assert.ok(!errors(parse(sheets, options)).some((issue) => issue.source === "Y7-Y20上行!I3"));
});

test("year 2026 scope reads all 988 A/B values of 115 from the user's workbook", { skip: !sampleAvailable }, async () => {
  const result = parse(await readWorkbook(await readFile(samplePath)), { ...options, scope: "year:2026", today: "2026-12-14" });
  assert.deepEqual(errors(result), []);
  assert.equal(result.records.length, 988);
  assert.ok(result.records.every((record) => record.measuredAt.startsWith("2026-")));
  assert.ok(result.records.some((record) => record.source === "Y7-Y20上行!U29" && record.measuredAt === "2026-05-07" && record.wear === 3.4));
});

test("server accepts a year scope and rejects malformed scopes", { skip: !sampleAvailable }, async () => {
  const { sqlite, store } = await testStore();
  try {
    const preview = await (await handleRailWearImport(await request({ scope: "year:2026" }), actor, store)).json();
    assert.equal(preview.newCount, 988);
    assert.equal(errors(preview).length, 0);
    assert.equal((await handleRailWearImport(await request({ scope: "year:20x6" }), actor, store)).status, 400);
  } finally { sqlite.close(); }
});
