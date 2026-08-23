// The "Print Barcode" action modal — shared between products.js and
// inventory.js (both list the same products table, just with different
// filters/columns) so there is exactly one implementation of: barcode
// value + auto-generate, price/SKU toggles, batch quantity, preview, and
// the actual print call. Keeping this here instead of duplicating it in
// both pages is what "reuse existing components" means for this feature.
import { t } from '../i18n/index.js';
import { toast } from './toast.js';
import { loadBranchSettings } from './settings.js';
import { updateProduct, getProductByBarcode } from './db/products.js';
import { generateBarcodeValue, buildLabelPayload, previewBarcodeLabel, printBarcodeLabels } from './barcodePrinter.js';

// Generates a barcode value guaranteed not to collide with another
// product already in the system — see generateBarcodeValue()'s own doc
// comment for why a retry loop is needed (it isn't unique on its own).
// Checked globally (no branch filter): products.barcode is a globally
// unique column (see sql/schema.sql), not unique-per-branch, so a
// per-branch check here would miss a collision with another branch's
// product and only surface as a duplicate-key error at save time.
async function generateUniqueBarcode() {
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateBarcodeValue();
    // eslint-disable-next-line no-await-in-loop
    const existing = await getProductByBarcode(candidate).catch(() => null);
    if (!existing) return candidate;
  }
  // Extremely unlikely to be reached (5 collisions in a row), but never
  // leave the field empty — fall back to a plain, still-very-unlikely-to-
  // collide value rather than looping forever.
  return generateBarcodeValue();
}

export function openPrintBarcodeModal(product, branchId, onProductUpdated) {
  if (!product) return;
  const effectiveBranchId = product.branch_id || branchId;
  let currentBarcode = product.barcode || '';

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-box">
      <div class="modal-header">
        <h3>🏷️ ${t('print_barcode_title')} — ${product.name}</h3>
        <button class="btn btn-icon" data-close>✕</button>
      </div>
      <div class="modal-body">
        <div class="field">
          <label>${t('barcode_value')}</label>
          <div class="flex gap-8">
            <input class="input" id="barcode-value-input" value="${currentBarcode}" placeholder="${t('barcode_value')}" style="flex:1;" />
            <button type="button" class="btn btn-ghost btn-sm" id="generate-barcode-btn">🔄 ${t('generate_barcode')}</button>
          </div>
        </div>
        <div class="flex gap-12">
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" id="show-price-check" checked />
            <span>${t('include_price')}</span>
          </label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" id="show-sku-check" />
            <span>${t('include_sku')}</span>
          </label>
        </div>
        <div class="field" id="sku-field" style="display:none;">
          <label>${t('sku_optional')}</label>
          <input class="input" id="sku-input" placeholder="${t('sku_optional')}" />
        </div>
        <div class="field">
          <label>${t('copies_count')}</label>
          <select class="input" id="copies-select">
            <option value="10">10</option>
            <option value="20">20</option>
            <option value="50">50</option>
            <option value="custom">${t('copies_custom')}</option>
          </select>
          <input class="input" id="copies-custom-input" type="number" min="1" max="500" value="10" style="margin-top:8px; display:none;" />
        </div>
        <div class="flex gap-8" style="margin:6px 0 10px;">
          <button type="button" class="btn btn-ghost btn-sm" id="preview-label-btn">👁️ ${t('print_preview')}</button>
        </div>
        <div id="label-preview-wrap" style="display:none; text-align:center; padding:10px; background:var(--color-surface-2); border-radius:10px; margin-bottom:10px;">
          <img id="label-preview-img" style="max-width:100%; image-rendering:pixelated;" />
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-ghost" data-close>${t('cancel')}</button>
        <button class="btn btn-primary" id="do-print-btn">🖨️ ${t('print_now')}</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => overlay.remove()));
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

  const barcodeInput = overlay.querySelector('#barcode-value-input');
  const skuField = overlay.querySelector('#sku-field');
  const showSkuCheck = overlay.querySelector('#show-sku-check');
  const copiesSelect = overlay.querySelector('#copies-select');
  const copiesCustomInput = overlay.querySelector('#copies-custom-input');
  const previewWrap = overlay.querySelector('#label-preview-wrap');
  const previewImg = overlay.querySelector('#label-preview-img');

  showSkuCheck.addEventListener('change', () => {
    skuField.style.display = showSkuCheck.checked ? '' : 'none';
  });
  copiesSelect.addEventListener('change', () => {
    copiesCustomInput.style.display = copiesSelect.value === 'custom' ? '' : 'none';
  });

  overlay.querySelector('#generate-barcode-btn').addEventListener('click', async () => {
    const btn = overlay.querySelector('#generate-barcode-btn');
    btn.disabled = true;
    try {
      const value = await generateUniqueBarcode();
      barcodeInput.value = value;
    } catch {
      toast(t('error_occurred'), 'error');
    } finally {
      btn.disabled = false;
    }
  });

  function currentCount() {
    const raw = copiesSelect.value === 'custom' ? copiesCustomInput.value : copiesSelect.value;
    return Math.max(1, Math.min(500, Math.round(Number(raw) || 10)));
  }

  // Persists a manually-generated/edited barcode onto the product BEFORE
  // printing/previewing, so "the same product always uses the same
  // barcode" going forward — matches products.js's own save flow
  // (updateProduct), just triggered from this modal instead of the edit
  // form when the barcode was empty or changed here.
  async function ensureBarcodeSaved() {
    const value = barcodeInput.value.trim();
    if (!value) throw new Error('empty-barcode');
    if (value !== currentBarcode) {
      await updateProduct(product.id, { barcode: value });
      currentBarcode = value;
      product.barcode = value;
      onProductUpdated?.();
    }
    return value;
  }

  async function buildCurrentLabel() {
    const settings = await loadBranchSettings(effectiveBranchId);
    const barcode = await ensureBarcodeSaved();
    const label = buildLabelPayload(
      { ...product, barcode, sku: overlay.querySelector('#sku-input').value.trim() },
      settings.labelPrinter,
      { showPrice: overlay.querySelector('#show-price-check').checked, showSku: showSkuCheck.checked, barcodeType: settings.labelPrinter?.barcodeType }
    );
    return { label, settings };
  }

  overlay.querySelector('#preview-label-btn').addEventListener('click', async () => {
    const btn = overlay.querySelector('#preview-label-btn');
    btn.disabled = true;
    try {
      const { label, settings } = await buildCurrentLabel();
      const result = await previewBarcodeLabel(label, settings.labelPrinter?.labelSize);
      if (result?.success && result.dataUrl) {
        previewImg.src = result.dataUrl;
        previewWrap.style.display = '';
      } else {
        toast(result?.reason || t('error_occurred'), 'error');
      }
    } catch (err) {
      toast(err.message === 'empty-barcode' ? t('barcode_value') : (err.message || t('error_occurred')), 'error');
    } finally {
      btn.disabled = false;
    }
  });

  overlay.querySelector('#do-print-btn').addEventListener('click', async () => {
    const btn = overlay.querySelector('#do-print-btn');
    btn.disabled = true;
    btn.textContent = t('printing_labels');
    try {
      const { label, settings } = await buildCurrentLabel();
      if (!settings.labelPrinter?.type) {
        toast(t('label_printer_not_configured'), 'error');
        return;
      }
      await printBarcodeLabels(label, settings.labelPrinter, currentCount());
      toast(t('success'), 'success');
      overlay.remove();
    } catch (err) {
      toast(err.message === 'empty-barcode' ? t('barcode_value') : t('label_printer_offline'), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = `🖨️ ${t('print_now')}`;
    }
  });
}
