// Excel export of the NCR register. ExcelJS is large, so it loads only when asked (vendor/exceljs.min.js).
/* global NCRS, TYPE_NAME, isClosed, overdue, nextDue, allChains, closedOn, today, ExcelJS */
let loading = null;
const loadExcel = () => loading || (loading = new Promise((ok, no) => {
  const s = document.createElement('script');
  s.src = 'vendor/exceljs.min.js';
  s.onload = ok;
  s.onerror = () => { loading = null; no(new Error('Could not load the Excel library')); };
  document.head.appendChild(s);
}));

const CHAR = 'FF1A1819';
function sheet(wb, name, cols, rows) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map(([header, key, width]) => ({ header, key, width }));
  rows.forEach((r) => ws.addRow(r));
  const head = ws.getRow(1);
  head.height = 22;
  head.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CHAR } };
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, name: 'Montserrat' };
    cell.alignment = { vertical: 'middle', wrapText: true };
    cell.border = { bottom: { style: 'medium', color: { argb: 'FFE30414' } } };
  });
  ws.eachRow((row, i) => { if (i > 1) row.alignment = { vertical: 'top', wrapText: true }; });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return ws;
}

export async function exportExcel(owner) {
  await loadExcel();
  const wb = new ExcelJS.Workbook();
  wb.creator = owner || 'Aletek NCM';
  wb.created = new Date();
  const list = NCRS();
  sheet(wb, 'NCR register', [
    ['NCR no.', 'ncr', 20], ['Title', 'title', 40], ['Method', 'method', 16], ['Severity', 'sev', 11], ['Status', 'status', 22], ['Site', 'site', 20],
    ['Source', 'source', 26], ['Customer', 'customer', 18], ['Part / drawing', 'part', 16], ['Job / SO', 'job', 14], ['Date found', 'found', 12],
    ['Responsible dept', 'dept', 18], ['Owner', 'owner', 16], ['Root cause(s)', 'roots', 44], ['Actions', 'acts', 9], ['Open actions', 'open', 9],
    ['Overdue actions', 'over', 9], ['Next action due', 'next', 13], ['Effectiveness', 'eff', 16], ['Closed by', 'closedBy', 16], ['Closed on', 'closedOn', 12],
  ], list.map((c) => {
    const acts = c.d5.actions.filter((a) => a.action);
    return {
      ncr: c.meta.ncr, title: c.meta.title, method: TYPE_NAME[c.type], sev: c.sev.level || 'Not rated', status: c.meta.status, site: c.meta.site,
      source: c.meta.source, customer: c.meta.customer, part: c.meta.part, job: c.meta.job, found: c.meta.found, dept: c.nc.respDept, owner: c.meta.owner,
      roots: allChains(c).map((x) => x.w.root).filter(Boolean).join('\n'), acts: acts.length, open: acts.filter((a) => !/Implemented|Verified/.test(a.status)).length,
      over: overdue(c).length, next: nextDue(c), eff: c.d6.result, closedBy: isClosed(c) ? c.nc.closed.by : '', closedOn: closedOn(c),
    };
  }));
  sheet(wb, 'Actions', [
    ['NCR no.', 'ncr', 20], ['NCR title', 'title', 34], ['CAPA', 'capa', 12], ['Action', 'action', 48], ['Type', 'type', 24], ['Owner', 'owner', 16],
    ['Due', 'due', 12], ['Status', 'status', 16], ['How verified', 'verify', 30], ['Evidence', 'evidence', 30], ['Photos', 'photos', 8],
  ], list.flatMap((c) => c.d5.actions.filter((a) => a.action).map((a) => ({
    ncr: c.meta.ncr, title: c.meta.title, capa: a.capa, action: a.action, type: a.type, owner: a.owner, due: a.due, status: a.status, verify: a.verify, evidence: a.evidence, photos: (a.photos || []).length,
  }))));
  const buf = await wb.xlsx.writeBuffer();
  return { name: `NCR_register_${today()}.xlsx`, blob: new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }) };
}
