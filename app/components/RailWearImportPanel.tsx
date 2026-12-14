"use client";

import { useState } from "react";
import type { WearImportPreview } from "../lib/railWearImport";

const pageSize = 20;
// Offer the current and previous Taipei calendar years as whole-year import scopes.
const taipeiYear = Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric" }).format(new Date()));
const scopeYears = [taipeiYear, taipeiYear - 1];

export default function RailWearImportPanel({ onImported }: { onImported: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [scope, setScope] = useState("latest");
  const [inspector, setInspector] = useState("原表未記載");
  const [preview, setPreview] = useState<WearImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [success, setSuccess] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [reviewReason, setReviewReason] = useState("");
  const [page, setPage] = useState(0);
  const [issuePage, setIssuePage] = useState(0);
  const [issueFilter, setIssueFilter] = useState("all");
  const errors = preview?.issues.filter((issue) => issue.severity === "error") ?? [];
  const warnings = preview?.issues.filter((issue) => issue.severity === "warning") ?? [];
  const visibleIssues = preview?.issues.filter((issue) => issueFilter === "all" || issue.severity === issueFilter) ?? [];
  const warningSources = new Set(warnings.map((issue) => issue.source));

  function invalidate() {
    setPreview(null); setReviewed(false); setReviewReason(""); setFeedback(""); setSuccess(false); setPage(0); setIssuePage(0);
  }

  async function submit(action: "preview" | "commit") {
    if (!file || busy) return;
    setBusy(true); setFeedback(""); setSuccess(false);
    const form = new FormData();
    form.set("file", file); form.set("scope", scope); form.set("inspector", inspector); form.set("action", action);
    if (action === "commit" && preview) {
      form.set("previewId", preview.previewId); form.set("warningsReviewed", reviewed ? "yes" : "no"); form.set("reviewReason", reviewReason);
    }
    try {
      const response = await fetch("/api/rail-wear", { method: "POST", body: form });
      const payload = await response.json();
      if (!response.ok) {
        if (response.status === 409) { setPreview(null); setReviewed(false); setReviewReason(""); }
        throw new Error(payload.error || "匯入檢查失敗，請稍後再試。");
      }
      if (action === "preview") {
        setPreview(payload as WearImportPreview); setReviewed(false); setReviewReason(""); setPage(0); setIssuePage(0); setIssueFilter("all");
      } else {
        setPreview(null); setReviewed(false); setReviewReason(""); setSuccess(true);
        setFeedback(`${payload.message} 略過 ${payload.duplicateCount} 筆已有的相同量測。`);
        onImported();
      }
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "匯入失敗，請重新預覽。");
    } finally { setBusy(false); }
  }

  return <details className="panel wear-import-panel">
    <summary><span>Excel 整批匯入</span><small>先預覽與檢查，再確認儲存</small></summary>
    <div className="wear-import-body">
      <p>支援正線 R200 以下量測表。一次處理上下行與左右軌：<strong>B點踏面 → 正面；A點內緣 → 側面</strong>。C點、波狀磨耗等項目會列為未匯入項目。</p>
      <div className="wear-import-fields">
        <label>量測表（.xlsx，2 MB 以下）<input type="file" accept=".xlsx" disabled={busy} onChange={(event) => { invalidate(); setFile(event.target.files?.[0] ?? null); }} /></label>
        <label>匯入範圍<select value={scope} disabled={busy} onChange={(event) => { invalidate(); setScope(event.target.value); }}><option value="latest">各測點最新一期</option>{scopeYears.map((year) => <option key={year} value={`year:${year}`}>民國 {year - 1911} 年全部日期</option>)}<option value="all">匯入所有歷史日期</option></select></label>
        <label>量測人員<input value={inspector} maxLength={100} disabled={busy} onChange={(event) => { invalidate(); setInspector(event.target.value); }} /></label>
      </div>
      <p className="wear-import-hint">原表沒有量測人員欄，請填寫實際人員，或保留「原表未記載」。「最新一期」保留各測點各自的最新量測日期，「年度」匯入該年所有實際量測日；空白不會轉成零，整修備註不會自動轉成換軌。</p>
      <button type="button" className="wear-import-button" disabled={!file || !inspector.trim() || busy} onClick={() => void submit("preview")}>{busy ? "處理中…" : "解析並預覽"}</button>
      {feedback ? <p className={`wear-import-feedback ${success ? "success" : "error"}`} role={success ? "status" : "alert"}>{feedback}</p> : null}
      {preview ? <div className="wear-import-preview">
        <div className="wear-import-summary" aria-live="polite"><strong>{preview.newCount} 筆待新增</strong><span>{preview.duplicateCount} 筆已有相同量測</span><span>{errors.length} 項阻擋錯誤</span><span>{warnings.length} 項待核對</span></div>
        <p>量測日期：{preview.selectedDates.join("、")}。略過 {preview.skippedBlankCount} 個空白；{preview.ignoredMeasurementRows} 列 C點／波狀磨耗等非 A、B 點項目未匯入。</p>
        <p className="wear-import-hint">每筆會核對項次、里程、區間、上下行與左右軌。相同數值已存在時略過；內容衝突或垃圾桶紀錄會擋下整批，保留原紀錄。</p>
        {preview.issues.length ? <section className="wear-import-issues" aria-label="匯入異常檢查">
          <div className="wear-import-toolbar"><h4>異常與待確認項目</h4><label>顯示<select value={issueFilter} onChange={(event) => { setIssueFilter(event.target.value); setIssuePage(0); }}><option value="all">全部</option><option value="error">阻擋錯誤</option><option value="warning">待核對</option></select></label></div>
          <ul>{visibleIssues.slice(issuePage * pageSize, (issuePage + 1) * pageSize).map((issue, index) => <li key={`${issue.source}-${issuePage}-${index}`} className={issue.severity}><b>{issue.severity === "error" ? "阻擋" : "待核對"} · {issue.source}</b><span>{issue.message}</span></li>)}</ul>
          <div className="wear-import-pagination"><button type="button" disabled={issuePage === 0} onClick={() => setIssuePage((value) => value - 1)}>上一頁異常</button><span>{issuePage + 1} / {Math.max(1, Math.ceil(visibleIssues.length / pageSize))}</span><button type="button" disabled={(issuePage + 1) * pageSize >= visibleIssues.length} onClick={() => setIssuePage((value) => value + 1)}>下一頁異常</button></div>
        </section> : null}
        <div className="wear-import-table-scroll"><table>
          <caption>欄位與數值對應預覽（含已有相同量測）</caption>
          <thead><tr><th>原表儲存格</th><th>網站軌道</th><th>區間／里程</th><th>項目</th><th>量測日期</th><th>磨耗 mm</th></tr></thead>
          <tbody>{preview.records.slice(page * pageSize, (page + 1) * pageSize).map((record, index) => <tr key={`${record.source}-${record.measuredAt}-${index}`} className={warningSources.has(record.source) ? "needs-review" : undefined}>
            <td>{record.source}</td><td>{record.direction === "up" ? "上行" : "下行"} {record.side === "left" ? "L" : "R"}{record.pointNumber}</td><td>{record.section}<small>{record.mileage}</small></td><td>{record.mode === "tread" ? "正面 · B點踏面" : "側面 · A點內緣"}</td><td>{record.measuredAt}</td><td>{record.wear.toFixed(2)}</td>
          </tr>)}</tbody>
        </table></div>
        <div className="wear-import-pagination"><button type="button" disabled={page === 0} onClick={() => setPage((value) => value - 1)}>上一頁數值</button><span>{page + 1} / {Math.max(1, Math.ceil(preview.records.length / pageSize))}</span><button type="button" disabled={(page + 1) * pageSize >= preview.records.length} onClick={() => setPage((value) => value + 1)}>下一頁數值</button></div>
        {warnings.length ? <div className="wear-import-review">
          <label><input type="checkbox" checked={reviewed} disabled={busy || errors.length > 0} onChange={(event) => setReviewed(event.target.checked)} />我已核對全部 {warnings.length} 項待確認內容，確認原表數值與對應位置正確。</label>
          <label>核對說明（5～500 字，會保留於匯入紀錄）<textarea value={reviewReason} minLength={5} maxLength={500} disabled={busy || errors.length > 0} onChange={(event) => setReviewReason(event.target.value)} placeholder="請說明如何確認零值、磨耗變化或整修備註。" /></label>
        </div> : null}
        {errors.length ? <p className="wear-import-feedback error" role="alert">請先修正原表的 {errors.length} 項阻擋錯誤，再重新預覽。本次尚未儲存任何量測。</p> : null}
        <button type="button" className="wear-import-button" disabled={busy || errors.length > 0 || preview.newCount === 0 || (warnings.length > 0 && (!reviewed || reviewReason.trim().length < 5))} onClick={() => void submit("commit")}>{busy ? "處理中…" : `確認整批儲存 ${preview.newCount} 筆`}</button>
      </div> : null}
    </div>
  </details>;
}
