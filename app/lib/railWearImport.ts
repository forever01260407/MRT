import type { RailDirection, RailSide, RailWearMode, RailWearRecordFields } from "./railWear";
import { getRailWearLocation } from "./railWearLocations";

export type WearImportIssue = { severity: "error" | "warning"; source: string; message: string };
export type WearImportRecord = RailWearRecordFields & { source: string; section: string; mileage: string };
/** "latest": each point's newest date; "year:YYYY": every date in that calendar year; "all": every date. */
export type WearImportScope = "latest" | "all" | `year:${number}`;
export type WearImportOptions = { scope: WearImportScope; inspector: string; today: string };

export function isWearImportScope(value: unknown): value is WearImportScope {
  return value === "latest" || value === "all" || (typeof value === "string" && /^year:(19[1-9]\d|20\d\d|2100)$/.test(value));
}

/** The Gregorian year selected by a "year:YYYY" scope, or null for the other scopes. */
export function wearImportScopeYear(scope: WearImportScope): number | null {
  return scope.startsWith("year:") ? Number(scope.slice(5)) : null;
}
export type WearImportSheet = { sheet: string; data: unknown[][] };
export type WearImportResult = {
  records: WearImportRecord[];
  issues: WearImportIssue[];
  dates: string[];
  selectedDates: string[];
  skippedBlankCount: number;
  ignoredMeasurementRows: number;
};
export type WearImportExisting = RailWearRecordFields & { id: string; deletion: unknown; revisionNo: number };
export type WearImportPlan = WearImportResult & { newRecords: WearImportRecord[]; duplicateCount: number };
export type WearImportPreview = Omit<WearImportPlan, "newRecords"> & { newCount: number; previewId: string };

export const MAX_WEAR_IMPORT_RECORDS = 3000;
export const wearImportRules = {
  tread: { maximum: 30, management: 15.5, maintenance: 17 },
  side: { maximum: 20, management: 6.5, maintenance: 8 },
} as const;

const compact = (value: unknown) => String(value ?? "").trim().replace(/\s/g, "").replace(/（/g, "(").replace(/）/g, ")");
const blank = (value: unknown) => value === null || value === undefined || (typeof value === "string" && value.trim() === "");

export function wearImportKey(record: Pick<RailWearRecordFields, "direction" | "pointNumber" | "side" | "mode" | "measuredAt">) {
  return `${record.direction}|${record.pointNumber}|${record.side}|${record.mode}|${record.measuredAt}`;
}

export function normalizeWearImportDate(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getUTCFullYear() >= 1912 && value.getUTCFullYear() <= 2100 ? value.toISOString().slice(0, 10) : null;
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{2,4})[/.\-](\d{1,2})[/.\-](\d{1,2})$/);
  if (!match) return null;
  let year = Number(match[1]);
  if (match[1].length <= 3) year += 1911;
  const month = Number(match[2]), day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1912 || year > 2100 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

function cellAddress(row: number, column: number) {
  let letters = "";
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + (n - 1) % 26) + letters;
  return `${letters}${row + 1}`;
}

function normalizeWear(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value.trim())) return null;
  const number = Number(value.trim());
  return Number.isFinite(number) ? number : null;
}

/** Parses the supplied mainline form. Column headings and block identities must agree. */
export function parseWearImportSheets(sheets: WearImportSheet[], options: WearImportOptions): WearImportResult {
  const result: WearImportResult = { records: [], issues: [], dates: [], selectedDates: [], skippedBlankCount: 0, ignoredMeasurementRows: 0 };
  const issue = (severity: WearImportIssue["severity"], source: string, message: string) => result.issues.push({ severity, source, message });
  if (!options.inspector.trim() || options.inspector.length > 100) issue("error", "量測人員", "請填寫 1～100 字的量測人員；原表未記載時請明確填寫「原表未記載」。");
  if (!isWearImportScope(options.scope)) issue("error", "匯入範圍", "匯入範圍必須為最新量測、指定年度或所有歷史。");
  const scopeYear = isWearImportScope(options.scope) ? wearImportScopeYear(options.scope) : null;
  // Whether an observation date falls inside a whole-period scope ("all" or one year).
  const inPeriod = (date: string | null) => options.scope === "all" || (scopeYear !== null && date !== null && date.startsWith(`${scopeYear}-`));
  // An unparseable date cell belongs to the selected year when its own year prefix says so (ROC or Gregorian).
  const rawInYear = (value: unknown) => scopeYear !== null && new RegExp(`^\\s*(${scopeYear - 1911}|${scopeYear})[/.\\-]`).test(String(value ?? ""));
  const expectedSheets = ["Y7-Y20上行", "Y7-Y20下行"];
  for (const sheet of sheets) if (!expectedSheets.includes(sheet.sheet)) issue("error", sheet.sheet, "不支援的工作表；請使用正線 R200 以下量測表的上行、下行兩張工作表。");
  const allRecords: WearImportRecord[] = [];
  const blanks: Array<{ source: string; selected: boolean }> = [];
  const dateSet = new Set<string>();
  const latestByPoint = new Map<string, string>();
  for (const [index, name] of expectedSheets.entries()) {
    const matches = sheets.filter((sheet) => sheet.sheet === name);
    if (matches.length !== 1) { issue("error", name, "必須包含且只能有一張此名稱的工作表。"); continue; }
    const rows = matches[0].data;
    const direction: RailDirection = index === 0 ? "up" : "down";
    if (rows.length > 300 || rows.some((row) => row.length > 60)) { issue("error", name, "工作表超過支援的 300 列／60 欄，請檢查格式。"); continue; }
    const headers = (rows[0] ?? []).map((value) => compact(value).toLowerCase());
    const labels = ["區間", "項次", "里程(km)", "曲線半徑(m)", "左/右軌", "量測項目"];
    const cols = labels.map((label) => headers.indexOf(label));
    const dataStart = headers.findIndex((header) => /^量測數值[及與]說明$/.test(header));
    if (cols.some((col, i) => col < 0 || headers.lastIndexOf(labels[i]) !== col) || dataStart < 0 || cols.some((col) => col >= dataStart)) {
      issue("error", `${name}!第1列`, "必要欄位缺失、重複或位置錯誤：區間、項次、里程(Km)、曲線半徑(m)、左/右軌、量測項目、量測數值及說明。"); continue;
    }
    const [sectionCol, itemCol, mileageCol, radiusCol, sideCol, modeCol] = cols;
    const starts = rows.flatMap((row, r) => r > 0 && !blank(row[itemCol]) ? [r] : []);
    const seenItems = new Set<number>();
    let previousSection = "";
    for (const [blockIndex, start] of starts.entries()) {
      const end = starts[blockIndex + 1] ?? rows.length;
      const pointNumber = Number(rows[start][itemCol]);
      const location = getRailWearLocation(direction, pointNumber);
      const source = `${name}!${cellAddress(start, itemCol)}`;
      if (!/^\d+$/.test(String(rows[start][itemCol]).trim()) || !location) { issue("error", source, "項次不在網站已知監測點範圍內。"); continue; }
      if (seenItems.has(pointNumber)) issue("error", source, `監測點 ${pointNumber} 重複，不能猜測對應位置。`);
      seenItems.add(pointNumber);
      // The supplied form merges one interval over multiple item blocks. Reuse
      // that interval only while the independently checked item/mileage agrees.
      if (!blank(rows[start][sectionCol])) previousSection = compact(rows[start][sectionCol]).replace(/Y\d+/gi, "");
      const section = previousSection;
      if (section !== `${location.from}至${location.to}`) issue("error", source, `項次 ${pointNumber} 的區間應為「${location.from}至${location.to}」，請核對上下行與站名。`);
      if (compact(rows[start][mileageCol]) !== "日期") issue("error", source, "每個項次開頭必須有日期標籤。");
      const datesRow = rows[start + 1] ?? [];
      const dates = new Map<number, string>();
      const blockDates = new Set<string>();
      const lastDateColumn = datesRow.reduce<number>((last, value, c) => c >= dataStart && !blank(value) ? c : last, -1);
      for (let c = dataStart; c < Math.max(datesRow.length, ...rows.slice(start, end).map((row) => row.length)); c++) {
        if (blank(datesRow[c])) continue;
        const date = normalizeWearImportDate(datesRow[c]);
        if (!date || date > options.today) {
          const blocking = (options.scope === "latest" && c === lastDateColumn) || options.scope === "all" || inPeriod(date) || (date === null && rawInYear(datesRow[c])) || (date !== null && date > options.today);
          issue(blocking ? "error" : "warning", `${name}!${cellAddress(start + 1, c)}`, `${blocking ? "" : "未選取的歷史欄："}日期「${String(datesRow[c])}」無效或晚於今天；不會猜測修正或匯入此欄。`); continue;
        }
        if (blockDates.has(date)) {
          const blocking = inPeriod(date) || (options.scope === "latest" && c === lastDateColumn);
          issue(blocking ? "error" : "warning", `${name}!${cellAddress(start + 1, c)}`, `同一監測點出現重複日期 ${date}${blocking ? "" : "，此歷史欄不在選取的匯入範圍"}。`);
        }
        blockDates.add(date); dates.set(c, date); dateSet.add(date);
      }
      const latestDate = [...dates.values()].sort().at(-1);
      if (latestDate) latestByPoint.set(`${direction}|${pointNumber}`, latestDate);
      if (!dates.size) issue("error", source, "此監測點沒有有效量測日期。");
      const modeRows = new Set<string>();
      let side: RailSide | null = null;
      const notesRow = rows.slice(start, end).find((row) => compact(row[mileageCol]) === "備註");
      for (let r = start + 2; r < end; r++) {
        const row = rows[r];
        if (!blank(row[sideCol])) {
          side = compact(row[sideCol]) === "左軌" ? "left" : compact(row[sideCol]) === "右軌" ? "right" : null;
          if (!side) issue("error", `${name}!${cellAddress(r, sideCol)}`, "軌別必須為左軌或右軌。");
        }
        const label = compact(row[modeCol]);
        if (!label) continue;
        const mode: RailWearMode | null = label === "內緣磨耗(A點)" ? "side" : label === "踏面磨耗(B點)" ? "tread" : null;
        if (!mode) {
          if (["流潰厚度(C點)", "波狀磨耗波深", "降踏面後側磨耗"].includes(label)) result.ignoredMeasurementRows++;
          else issue("error", `${name}!${cellAddress(r, modeCol)}`, `無法辨識量測項目「${label}」，不能自動判定正面或側面。`);
          continue;
        }
        if (!side) { issue("error", `${name}!${cellAddress(r, sideCol)}`, "量測列缺少可辨識的左右軌，不能沿用上一個項次。"); continue; }
        if (modeRows.has(`${side}|${mode}`)) issue("error", `${name}!${cellAddress(r, modeCol)}`, "同項次、同軌別、同量測項目重複。");
        modeRows.add(`${side}|${mode}`);
        if (side === "left" && mode === "side") {
          const mileage = compact(row[mileageCol]).match(/^(\d+)K\+(\d{1,3})m$/i);
          if (!mileage || Number(mileage[1]) * 1000 + Number(mileage[2]) !== location.meters) issue("error", `${name}!${cellAddress(r, mileageCol)}`, `項次 ${pointNumber} 的里程應為 ${location.mileage}；位置不符，停止匯入。`);
          const radius = normalizeWear(row[radiusCol]);
          if (radius === null || radius <= 0 || radius > 200) issue("error", `${name}!${cellAddress(r, radiusCol)}`, "曲線半徑必須大於 0 且不超過 200 m。");
        }
        for (let c = dataStart; c < Math.max(row.length, datesRow.length); c++) {
          const source = `${name}!${cellAddress(r, c)}`;
          const date = dates.get(c);
          if (!date) {
            if (!blank(row[c]) && blank(datesRow[c])) issue(options.scope === "all" || c >= lastDateColumn ? "error" : "warning", source, "此磨耗數值沒有對應的有效日期，不會匯入。");
            continue;
          }
          const selected = options.scope === "latest" ? date === latestDate : inPeriod(date);
          if (blank(row[c])) { blanks.push({ source, selected }); continue; }
          const wear = normalizeWear(row[c]);
          const maximum = wearImportRules[mode].maximum;
          if (wear === null || wear < 0 || wear > maximum || Math.abs(wear * 100 - Math.round(wear * 100)) > 1e-7) {
            issue(selected ? "error" : "warning", source, `${selected ? "" : "未選取的歷史欄："}磨耗必須是 0～${maximum} mm、最多兩位小數的數字；不接受單位文字、負值或不明符號。`); continue;
          }
          const note = String(notesRow?.[c] ?? "").trim();
          if (note.length > 250) issue("error", source, "原表備註超過 250 字，請先整理後再匯入。");
          allRecords.push({ direction, pointNumber, side, mode, measuredAt: date, wear, inspector: options.inspector.trim(), method: "Excel 原表量測", recordType: "measurement", source, section: `${location.from}－${location.to}`, mileage: location.mileage, note: `來源：${source}；${location.mileage}${note ? `；原表備註：${note}` : ""}` });
        }
      }
      if (modeRows.size !== 4) issue("error", source, "每個監測點必須能辨識左／右軌各一列 A點與 B點，共四列。");
    }
    const expectedCount = direction === "up" ? 15 : 16;
    for (let point = 1; point <= expectedCount; point++) if (!seenItems.has(point)) issue("error", name, `缺少監測點 ${point}，請檢查項次欄與工作表是否完整。`);
  }
  result.dates = [...dateSet].sort();
  result.selectedDates = options.scope === "latest" ? [...new Set(latestByPoint.values())].sort() : result.dates.filter((date) => inPeriod(date));
  const isSelected = (record: WearImportRecord) => options.scope === "latest" ? record.measuredAt === latestByPoint.get(`${record.direction}|${record.pointNumber}`) : inPeriod(record.measuredAt);
  result.records = allRecords.filter(isSelected);
  const selectedSources = new Set(result.records.map((record) => record.source));
  const selectedBlank = blanks.filter((entry) => entry.selected);
  result.skippedBlankCount = selectedBlank.length;
  for (const entry of selectedBlank) issue("warning", entry.source, "選取日期的數值空白，將略過；不會當作 0。");
  // Compare only with real earlier observations in the workbook, never generated demo history.
  const history = new Map<string, WearImportRecord[]>();
  for (const record of allRecords) {
    const key = `${record.direction}|${record.pointNumber}|${record.side}|${record.mode}`;
    history.set(key, [...(history.get(key) ?? []), record]);
  }
  for (const list of history.values()) {
    list.sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));
    for (const [i, record] of list.entries()) {
      if (!selectedSources.has(record.source)) continue;
      const rules = wearImportRules[record.mode];
      if (record.wear >= rules.management) issue("warning", record.source, `${record.wear} mm 已達${record.wear >= rules.maintenance ? "維修" : "管理"}值，請核對原表。`);
      const previous = list[i - 1];
      if (record.wear === 0) issue("warning", record.source, "磨耗為 0，請確認確實量測為零，沒有將缺值填成 0。");
      if (previous && previous.wear - record.wear >= 0.5) issue("warning", record.source, `較 ${previous.measuredAt} 下降 ${(previous.wear - record.wear).toFixed(2)} mm，請核對整修／換軌或輸入錯誤；不會自動建立換軌事件。`);
      if (previous && record.wear - previous.wear >= 2) issue("warning", record.source, `較 ${previous.measuredAt} 增加 ${(record.wear - previous.wear).toFixed(2)} mm，請核對是否誤植。`);
      if (/整修|換軌|降踏面|銑削|有誤|確認/.test(record.note ?? "")) issue("warning", record.source, `原表有維護或待確認備註：${record.note}`);
    }
  }
  if (!result.records.length) issue("error", "量測資料", "沒有可匯入的 A點／B點數值。");
  if (result.records.length > MAX_WEAR_IMPORT_RECORDS) issue("error", "量測資料", `單次最多 ${MAX_WEAR_IMPORT_RECORDS} 筆。`);
  return result;
}

export function planWearImport(parsed: WearImportResult, existing: WearImportExisting[]): WearImportPlan {
  const plan: WearImportPlan = { ...parsed, issues: [...parsed.issues], newRecords: [], duplicateCount: 0 };
  const stored = new Map(existing.map((record) => [wearImportKey(record), record]));
  const seen = new Set<string>();
  for (const record of parsed.records) {
    const key = wearImportKey(record);
    if (seen.has(key)) { plan.issues.push({ severity: "error", source: record.source, message: "檔案內有相同測點、軌別、項目與日期的重複資料。" }); continue; }
    seen.add(key);
    const previous = stored.get(key);
    if (previous) {
      if (previous.deletion || previous.wear !== record.wear || previous.recordType !== "measurement") plan.issues.push({ severity: "error", source: record.source, message: `資料庫同測點、同日期已有${previous.deletion ? "垃圾桶" : "不同數值或換軌"}紀錄（${previous.wear} mm）；請還原或更正原紀錄，本批不覆寫。` });
      else plan.duplicateCount++;
      continue;
    }
    plan.newRecords.push(record);
    const earlier = existing.filter((entry) => !entry.deletion && entry.direction === record.direction && entry.pointNumber === record.pointNumber && entry.side === record.side && entry.mode === record.mode && entry.measuredAt < record.measuredAt).sort((a, b) => b.measuredAt.localeCompare(a.measuredAt))[0];
    if (earlier && (earlier.wear - record.wear >= 0.5 || record.wear - earlier.wear >= 2)) plan.issues.push({ severity: "warning", source: record.source, message: `與資料庫 ${earlier.measuredAt} 的 ${earlier.wear} mm 差異明顯，請核對。` });
  }
  return plan;
}
