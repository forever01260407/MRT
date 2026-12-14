import readXlsxFile from "read-excel-file/node";
import type { AuthSession } from "./auth";
import type { RailWearRecord } from "./railWear";
import { ensureAuditEventsTable, prepareAuditEvent } from "./auditLog";
import { getRequestAuditContext } from "./requestContext";
import { isWearImportScope, parseWearImportSheets, planWearImport } from "./railWearImport";

type ImportStore = {
  database: D1Database;
  listRecords: () => Promise<RailWearRecord[]>;
};

async function digest(value: BufferSource) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", value)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function handleRailWearImport(request: Request, actor: AuthSession, store: ImportStore) {
  if (!["userpro", "supervisor", "admin", "root"].includes(actor.role)) return Response.json({ error: "只有 AD USER、POWER USER、ADMIN 或 ROOT 可以整批匯入。" }, { status: 403 });
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return Response.json({ error: "匯入請求來源不符。" }, { status: 403 });
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > 2_200_000) return Response.json({ error: "檔案過大，單次只支援 2 MB 以下的 .xlsx。" }, { status: 413 });
  const form = await request.formData();
  const action = form.get("action");
  const file = form.get("file");
  const scope = form.get("scope");
  const inspector = String(form.get("inspector") ?? "").trim();
  if ((action !== "preview" && action !== "commit") || !isWearImportScope(scope)) return Response.json({ error: "請先選擇匯入範圍並執行預覽。" }, { status: 400 });
  if (!(file instanceof File) || !file.name.toLowerCase().endsWith(".xlsx") || file.size === 0 || file.size > 2_000_000 || file.name.length > 160) return Response.json({ error: "請選擇有效的 .xlsx 檔案（2 MB 以下，檔名最多 160 字）。" }, { status: 400 });
  const bytes = new Uint8Array(await file.arrayBuffer());
  let sheets;
  try {
    sheets = await readXlsxFile(Buffer.from(bytes));
  } catch {
    return Response.json({ error: "無法讀取 Excel，請確認檔案未損毀、未加密且確實是 .xlsx。" }, { status: 400 });
  }
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const parsed = parseWearImportSheets(sheets, { scope, inspector, today });
  const existing = await store.listRecords();
  const plan = planWearImport(parsed, existing);
  const fileHash = await digest(bytes);
  // A changed file, mapping options or database state invalidates the previous preview.
  const previewId = await digest(new TextEncoder().encode(JSON.stringify({ fileHash, fileName: file.name, scope, inspector, actor: actor.username, plan, existing })));
  const { newRecords, ...publicPlan } = plan;
  const preview = { ...publicPlan, newCount: newRecords.length, previewId };
  if (action === "preview") return Response.json(preview, { headers: { "Cache-Control": "no-store" } });
  if (form.get("previewId") !== previewId) return Response.json({ error: "檔案、選項或資料庫內容已改變，請重新預覽後再匯入。" }, { status: 409 });
  if (plan.issues.some((issue) => issue.severity === "error")) return Response.json({ error: "仍有阻擋錯誤，本批未寫入任何量測紀錄。", issues: plan.issues }, { status: 422 });
  const warnings = plan.issues.filter((issue) => issue.severity === "warning");
  const reviewReason = String(form.get("reviewReason") ?? "").trim();
  if (warnings.length && (form.get("warningsReviewed") !== "yes" || reviewReason.length < 5 || reviewReason.length > 500)) return Response.json({ error: "請核對所有待確認項目，勾選確認並填寫 5～500 字的核對說明。" }, { status: 422 });
  if (!newRecords.length) return Response.json({ insertedCount: 0, duplicateCount: plan.duplicateCount, message: "全部為已有的相同量測，本次沒有新增。" });
  const database = store.database;
  await ensureAuditEventsTable(database);
  const context = getRequestAuditContext(request);
  const batchId = `WEAR-IMPORT-${crypto.randomUUID().toUpperCase()}`;
  const createdAt = new Date().toISOString();
  const entries = newRecords.map((record) => ({ id: `WEAR-${crypto.randomUUID().toUpperCase()}`, record }));
  const statements: D1PreparedStatement[] = [];
  // Keep each statement below D1's bound-parameter limit; one batch is one transaction.
  for (let index = 0; index < entries.length; index += 6) {
    const group = entries.slice(index, index + 6);
    statements.push(database.prepare(`INSERT INTO rail_wear_records
      (id, mode, direction, point_number, rail_side, measured_at, wear, inspector, method, record_type, note, created_by, created_ip, created_at)
      VALUES ${group.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`)
      .bind(...group.flatMap(({ id, record }) => [id, record.mode, record.direction, record.pointNumber, record.side, record.measuredAt, record.wear, record.inspector, record.method, record.recordType, record.note, actor.username, context.sourceIp, createdAt])));
  }
  statements.push(prepareAuditEvent(database, {
    actorUsername: actor.username, actorRole: actor.role, ...context,
    action: "rail_wear.excel_imported", resourceType: "rail_wear_import", resourceId: batchId,
    resourceLabel: file.name, originType: "rail_wear_import", originId: batchId,
    reason: warnings.length ? reviewReason : null,
    after: { insertedCount: entries.length, duplicateCount: plan.duplicateCount, recordIds: entries.map((entry) => entry.id) },
    metadata: { fileName: file.name, fileHash, scope, selectedDates: plan.selectedDates, inspector, warningCount: warnings.length, warningsReviewed: warnings.length > 0, reviewReason: warnings.length ? reviewReason : null, mappingVersion: "mainline-r200-v1" },
    occurredAt: createdAt,
  }));
  try {
    // No INSERT OR IGNORE: a concurrent collision must roll the whole batch back.
    await database.batch(statements);
  } catch {
    return Response.json({ error: "整批寫入未完成，交易已取消；可能有同日期紀錄新增，請重新預覽後再試。" }, { status: 409 });
  }
  return Response.json({ insertedCount: entries.length, duplicateCount: plan.duplicateCount, batchId, message: `已匯入 ${entries.length} 筆正面／側面實測紀錄。` }, { status: 201 });
}
