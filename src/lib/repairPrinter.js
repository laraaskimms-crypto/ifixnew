import { t } from '../i18n/index.js';
import { getSettings } from './settings.js';

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('ar-EG', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

const RECEIPT_STYLE = `
  * { box-sizing: border-box; font-family: 'Tajawal', Arial, sans-serif; }
  body { width: 80mm; margin: 0; padding: 10px 10px 16px; font-size: 12px; color: #111; }
  .center { text-align: center; }
  .logo { max-width: 60px; max-height: 60px; margin: 0 auto 6px; display: block; object-fit: contain; }
  .store-name { margin: 2px 0 0; font-size: 18px; font-weight: 800; letter-spacing: .3px; }
  .store-meta { margin: 1px 0; font-size: 10.5px; color: #444; }
  .divider { border: none; border-top: 1.5px dashed #333; margin: 8px 0; }
  .divider.solid { border-top: 2px solid #111; }
  .meta-row { display: flex; justify-content: space-between; font-size: 11px; margin: 2px 0; }
  .meta-row b { font-weight: 700; }
  .badge-invoice { display: inline-block; border: 1.5px solid #111; border-radius: 4px; padding: 3px 10px; font-weight: 800; font-size: 12.5px; letter-spacing: .5px; margin: 4px 0 2px; }
  .section-title { font-weight: 800; font-size: 12px; margin: 8px 0 3px; }
  .box { border: 1px dashed #999; border-radius: 4px; padding: 6px 8px; font-size: 11px; margin: 4px 0; white-space: pre-wrap; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; margin-top: 4px; }
  thead th { border-bottom: 1.5px solid #111; padding: 4px 2px; text-align: center; font-size: 10.5px; font-weight: 800; background: #f2f2f2; }
  thead th.col-item { text-align: right; }
  tbody td { padding: 5px 2px; vertical-align: top; text-align: center; }
  tbody td.col-item { text-align: right; font-weight: 600; }
  tbody tr:not(:last-child) { border-bottom: 1px dotted #ccc; }
  .totals { margin-top: 6px; }
  .totals div { display: flex; justify-content: space-between; margin: 3px 0; font-size: 11.5px; }
  .totals .grand { font-weight: 800; font-size: 15px; border-top: 2px solid #111; border-bottom: 2px solid #111; padding: 6px 0; margin: 6px 0; }
  .footer { text-align: center; margin-top: 14px; }
  .footer .thanks { font-size: 12px; font-weight: 800; margin-bottom: 3px; }
  .footer .tagline { font-size: 10px; color: #666; }
`;

function headerHTML(settings) {
  return `
    <div class="center">
      ${settings.storeLogo ? `<img class="logo" src="${settings.storeLogo}" />` : ''}
      <div class="store-name">${settings.storeName || ''}</div>
      ${settings.storeAddress ? `<div class="store-meta">${settings.storeAddress}</div>` : ''}
      ${settings.storePhone ? `<div class="store-meta">${settings.storePhone}</div>` : ''}
    </div>
    <hr class="divider solid" />`;
}

export function buildRepairReceivingReceiptHTML(repair, branchId) {
  const settings = getSettings(branchId) || {};
  return `
  <html dir="rtl" lang="ar">
  <head><meta charset="UTF-8" /><style>${RECEIPT_STYLE}</style></head>
  <body>
    ${headerHTML(settings)}
    <div class="center"><span class="badge-invoice">${t('repair_receiving_receipt')}</span></div>
    <div class="meta-row"><span>${t('repair_number')}</span><b>${repair.repair_number}</b></div>
    <div class="meta-row"><span>${t('invoice_date')}</span><span>${formatDate(repair.created_at)}</span></div>
    <div class="meta-row"><span>${t('customer_name')}</span><span>${repair.customer_name || repair.customers?.name || '—'}</span></div>
    <div class="meta-row"><span>${t('customer_phone')}</span><span>${repair.customer_phone || repair.customers?.phone || '—'}</span></div>
    <hr class="divider" />
    <div class="meta-row"><span>${t('device_type')}</span><b>${repair.device_type}${repair.device_model ? ' - ' + repair.device_model : ''}</b></div>
    <div class="meta-row"><span>${t('serial_number')}</span><span>${repair.serial_number || '—'}</span></div>
    <div class="section-title">${t('reported_issue')}</div>
    <div class="box">${repair.reported_issue || '—'}</div>
    <div class="section-title">${t('device_condition')}</div>
    <div class="box">${repair.device_condition || '—'}</div>
    <div class="section-title">${t('accessories_received')}</div>
    <div class="box">${repair.accessories_received || '—'}</div>
    ${repair.notes ? `<div class="section-title">${t('repair_notes')}</div><div class="box">${repair.notes}</div>` : ''}
    <hr class="divider" />
    <div class="footer">
      <div class="thanks">${t('repair_receiving_receipt')}</div>
      <div class="tagline">${settings.storeName || ''}</div>
    </div>
  </body>
  </html>`;
}

export function buildRepairDeliveryInvoiceHTML(repair, parts, payments, branchId) {
  const settings = getSettings(branchId) || {};
  const partRows = (parts || [])
    .map((p) => `<tr><td class="col-item">${p.product_name}</td><td>${p.quantity}</td><td>${Number(p.unit_price).toFixed(2)}</td><td>${Number(p.total).toFixed(2)}</td></tr>`)
    .join('');
  const paymentRows = (payments || [])
    .map((p) => `<div><span>${p.payment_type === 'deposit' ? t('payment_type_deposit') : t('payment_type_payment')} - ${formatDate(p.created_at)}</span><span>${Number(p.amount).toFixed(2)}</span></div>`)
    .join('');

  return `
  <html dir="rtl" lang="ar">
  <head><meta charset="UTF-8" /><style>${RECEIPT_STYLE}</style></head>
  <body>
    ${headerHTML(settings)}
    <div class="center"><span class="badge-invoice">${t('repair_delivery_invoice')}</span></div>
    <div class="meta-row"><span>${t('repair_number')}</span><b>${repair.repair_number}</b></div>
    <div class="meta-row"><span>${t('invoice_date')}</span><span>${formatDate(repair.delivered_at || repair.updated_at)}</span></div>
    <div class="meta-row"><span>${t('customer_name')}</span><span>${repair.customer_name || repair.customers?.name || '—'}</span></div>
    <div class="meta-row"><span>${t('device_type')}</span><span>${repair.device_type}${repair.device_model ? ' - ' + repair.device_model : ''}</span></div>
    <div class="meta-row"><span>${t('serial_number')}</span><span>${repair.serial_number || '—'}</span></div>
    <div class="meta-row"><span>${t('technician')}</span><span>${repair.technicians?.name || '—'}</span></div>
    <hr class="divider" />
    ${repair.diagnosis ? `<div class="section-title">${t('diagnosis')}</div><div class="box">${repair.diagnosis}</div>` : ''}
    ${parts && parts.length ? `
    <table>
      <thead><tr><th class="col-item">${t('required_parts_notes')}</th><th>${t('quantity') || 'كمية'}</th><th>${t('unit_price')}</th><th>${t('line_total') || 'الإجمالي'}</th></tr></thead>
      <tbody>${partRows}</tbody>
    </table>` : ''}
    <div class="totals">
      <div><span>${t('parts_cost')}</span><span>${Number(repair.parts_cost || 0).toFixed(2)}</span></div>
      <div><span>${t('labor_cost')}</span><span>${Number(repair.labor_cost || 0).toFixed(2)}</span></div>
      ${Number(repair.discount) > 0 ? `<div><span>${t('discount')}</span><span>-${Number(repair.discount).toFixed(2)}</span></div>` : ''}
      <div class="grand"><span>${t('repair_total')}</span><span>${Number(repair.total || 0).toFixed(2)}</span></div>
      ${paymentRows ? `<div class="section-title">${t('paid_amount')}</div>${paymentRows}` : ''}
      <div><span>${t('paid_amount')}</span><span>${Number(repair.paid_amount || 0).toFixed(2)}</span></div>
      <div><span>${t('remaining_amount')}</span><span>${Number(repair.remaining_amount || 0).toFixed(2)}</span></div>
    </div>
    ${repair.warranty_days > 0 ? `
    <hr class="divider" />
    <div class="meta-row"><span>${t('warranty_days')}</span><b>${repair.warranty_days}</b></div>
    <div class="meta-row"><span>${t('warranty_expiry_date')}</span><b>${repair.warranty_expiry_date || '—'}</b></div>` : ''}
    <hr class="divider" />
    <div class="footer">
      <div class="thanks">${t('thanks_message') || 'شكرًا لثقتكم'}</div>
      <div class="tagline">${settings.storeName || ''}</div>
    </div>
  </body>
  </html>`;
}

// Generic preview+print modal — shows the HTML in an iframe and prints via
// the standard browser print dialog (frame.contentWindow.print()), so it
// works without any new IPC surface and lets the user pick paper/printer
// themselves, same as any other document print in a desktop app.
export function openRepairDocumentPreview(title, html) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-box modal-lg receipt-preview-modal">
      <div class="modal-header">
        <h3>${title}</h3>
        <button class="btn btn-icon" data-close>✕</button>
      </div>
      <div class="modal-body receipt-preview-body">
        <iframe title="${title}" class="receipt-preview-frame"></iframe>
      </div>
      <div class="modal-footer">
        <button class="btn btn-ghost" data-close>${t('close')}</button>
        <button class="btn btn-primary" data-print>🖨️ ${t('print') || 'طباعة'}</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  const frame = overlay.querySelector('.receipt-preview-frame');
  frame.srcdoc = html;
  overlay.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => overlay.remove()));
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelector('[data-print]').addEventListener('click', () => {
    try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch { /* ignore */ }
  });
}
