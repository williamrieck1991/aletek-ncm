// Printable report: one self-contained HTML page (logo, diagrams and photos embedded as data: URLs),
// built from the same report sections as the tool's PDF export. Shown in the in-app viewer (Print / PDF, Share).
/* global sections, typeName, fishSVG, treeFor, capSVG, spcCharts, phFull, shrinkImg */
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nl = (s) => h(s).replace(/\n/g, '<br>');

let logo = null;
async function logoData() {
  if (logo) return logo;
  const b = await (await fetch('aletek-logo.png')).blob();
  logo = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(b); });
  return logo;
}

const CSS = `*{box-sizing:border-box}body{margin:0;font:13px/1.45 Montserrat,"Segoe UI",Arial,sans-serif;color:#1a1819;background:#fff}
.band{background:#1a1819;color:#fff;display:flex;align-items:center;gap:16px;padding:14px 22px;border-bottom:4px solid #e30414}
.band img{height:34px}.band .t{margin-left:auto;text-align:right}.band small{display:block;color:#c9c4c5;font-size:11px;letter-spacing:.04em;text-transform:uppercase}
.band b{font-size:17px}main{padding:16px 22px 30px}
h2{background:#1a1819;color:#fff;border-left:6px solid #e30414;font-size:14px;padding:6px 10px;margin:22px 0 10px;break-after:avoid}
h3{color:#e30414;font-size:12.5px;text-transform:uppercase;letter-spacing:.03em;margin:14px 0 6px;break-after:avoid}
table{border-collapse:collapse;width:100%;margin:6px 0 10px}td,th{border:1px solid #d9d4d5;padding:5px 7px;text-align:left;vertical-align:top}
th{background:#f1eeee;font-weight:600}table.meta td:nth-child(odd){background:#f6f4f4;font-weight:600;width:16%}
tr{break-inside:avoid}.gaps{background:#fdecea;border-left:4px solid #b42318;padding:8px 12px;margin:8px 0}.gaps ul{margin:4px 0 0;padding-left:18px}
.ai{color:#5a3fb5;font-style:italic}.fig{margin:8px 0;break-inside:avoid}.fig svg{max-width:100%;height:auto;display:block}
.photos{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.photos figure{margin:0;break-inside:avoid}.photos img{width:100%;max-height:340px;object-fit:contain;background:#f6f4f4;border:1px solid #ddd}
.photos figcaption{font-size:11px;color:#5c5c5c}.bad{color:#b42318;font-weight:600}footer{color:#5c5c5c;font-size:11px;border-top:1px solid #ddd;padding:8px 22px}
@media print{@page{margin:12mm}.band,h2{-webkit-print-color-adjust:exact;print-color-adjust:exact}}`;

export async function buildReport(c) {
  const blocks = sections(c);
  let body = '';
  for (const b of blocks) {
    if (b.meta) {
      const m = b.meta.filter((x) => x && x[0]);
      let rows = '';
      for (let i = 0; i < m.length; i += 2) rows += `<tr><td>${h(m[i][0])}</td><td>${h(m[i][1] || '-')}</td>${m[i + 1] ? `<td>${h(m[i + 1][0])}</td><td>${h(m[i + 1][1] || '-')}</td>` : '<td></td><td></td>'}</tr>`;
      body += `<table class="meta">${rows}</table>`;
    } else if (b.gaps) {
      if (b.gaps.length) body += `<div class="gaps"><b>Open evidence gaps (${b.gaps.length})</b><ul>${b.gaps.slice(0, 30).map((g) => `<li>${h(g)}</li>`).join('')}</ul></div>`;
      if (b.ai) body += `<p class="ai">${b.ai} item(s) were drafted by AI and are marked [AI]. Review them before relying on this report.</p>`;
    } else if (b.h) body += `<h2>${h(b.h)}</h2>`;
    else if (b.h3) body += `<h3>${h(b.h3)}</h3>`;
    else if (b.spc !== undefined) { for (const g of spcCharts(c.spc.sets[b.spc], true)) body += `<div class="fig">${g.svg}</div>`; }
    else if (b.fish) body += `<div class="fig">${fishSVG(c, true)}</div>`;
    else if (b.tree) { let svg = ''; try { svg = b.tree === 'cap' ? capSVG(c, true) : treeFor(c, b.tree, true); } catch (e) { console.warn(e); } if (String(svg).startsWith('<svg')) body += `<div class="fig">${svg}</div>`; }
    else if (b.photos) {
      let f = '';
      for (const x of b.photos) {
        let src = '';
        try { const full = await phFull(x); const r = full ? await shrinkImg(full, 1400, 0.8) : null; src = r ? r.img : full; } catch { src = x.thumb || ''; }
        if (src) f += `<figure><img src="${src}" alt="${h(x.name)}"><figcaption>${h(x.name)}${x.taken ? ` · taken ${h(x.taken.slice(0, 16).replace('T', ' '))}` : ''}${x.by ? ` · ${h(x.by)}` : ''}</figcaption></figure>`;
      }
      body += `<div class="photos">${f}</div>`;
    } else if (b.p !== undefined) body += `<p>${b.l ? `<b>${h(b.l)}:</b> ` : ''}${b.strong ? `<b>${nl(b.p)}</b>` : nl(b.p)}</p>`;
    else if (b.table) {
      body += `<table><tr>${b.table.head.map((x) => `<th>${h(x)}</th>`).join('')}</tr>${b.table.rows.map((r) => `<tr>${r.map((x) => { const s = String(x ?? ''); return `<td class="${/\[AI\]/.test(s) ? 'ai' : /^(NO|OPEN)/.test(s) ? 'bad' : ''}">${nl(s)}</td>`; }).join('')}</tr>`).join('')}</table>`;
    }
  }
  const kind = c.type === 'toc' || c.type === 'lesson' ? typeName(c) : `${typeName(c)} – non-conformance report`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(c.meta.ncr || c.meta.title)}</title><style>${CSS}</style></head><body>
<div class="band"><img src="${await logoData()}" alt="Aletek"><div class="t"><small>${h(kind)}</small><b>${h(c.meta.title)}</b>${c.meta.ncr ? `<small>${h(c.meta.ncr)}</small>` : ''}</div></div>
<main>${body}</main><footer>Aletek · Non-Conformance Management · generated ${h(new Date().toLocaleString('en-AU'))}</footer></body></html>`;
}
