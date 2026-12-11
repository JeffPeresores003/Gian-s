/**
 * Receipt & Kitchen Order Slip print helper for Gian's Foodhouse.
 * Supports Vozzy P50 (58mm thermal) via:
 *  - Direct ESC/POS (Serial / USB / Bluetooth)
 *  - Fixed offscreen 58mm HTML iframe printing (for OS printer drivers)
 */

import { loadPrinterSettings, resolvePrinterProfile } from './printerSettings';
import {
  buildReceiptEscPos,
  buildKitchenSlipEscPos,
  sendEscPosToPrinter,
} from './thermalEscPos';

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getThermalDimensions(paperWidth = '58mm') {
  if (paperWidth === 'a4') {
    return {
      pageSize: 'A4 portrait',
      contentWidth: '80mm',
      fontSize: '12px',
      headerSize: '15px',
      gridCols: '1fr 34px 66px',
    };
  }
  if (paperWidth === '80mm') {
    // Explicit two-length @page size required by Chromium (single length + 'auto' is invalid and falls back to A4/Letter)
    return {
      pageSize: '80mm 297mm',
      contentWidth: '70mm',
      fontSize: '11px',
      headerSize: '14px',
      gridCols: '1fr 30px 58px',
    };
  }
  // Standard 58mm thermal printer (POS-58 / Vozzy P50, printable width ~48mm)
  return {
    pageSize: '58mm 210mm',
    contentWidth: '48mm',
    fontSize: '10px',
    headerSize: '12px',
    gridCols: '1fr 24px 48px',
  };
}

function buildThermalStyles(paperWidth = '58mm') {
  const dim = getThermalDimensions(paperWidth);
  return `
    @page {
      size: ${dim.pageSize};
      margin: 1mm 2mm;
    }
    *, *::before, *::after {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    html, body {
      background: #fff;
      color: #000;
      margin: 0 auto;
      padding: 1mm;
      width: ${dim.contentWidth};
      max-width: ${dim.contentWidth};
      font-family: 'Courier New', Courier, monospace;
      font-size: ${dim.fontSize};
      line-height: 1.25;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .receipt-paper, .kitchen-slip {
      background: #fff !important;
      border: none !important;
      box-shadow: none !important;
      padding: 0 !important;
      width: ${dim.contentWidth} !important;
      max-width: ${dim.contentWidth} !important;
      margin: 0 auto !important;
      page-break-inside: avoid !important;
    }
    .receipt-header, .kitchen-header {
      text-align: center;
      margin-bottom: 5px;
    }
    .receipt-logo, .kitchen-title {
      font-size: ${dim.headerSize};
      font-weight: bold;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      margin-top: 2px;
    }
    .receipt-sub {
      font-size: 9px;
      color: #222;
      line-height: 1.25;
    }
    .receipt-divider {
      color: #333;
      margin: 4px 0;
      text-align: center;
      overflow: hidden;
      white-space: nowrap;
      font-size: 9px;
    }
    .receipt-meta, .kitchen-meta {
      font-size: 9.5px;
      line-height: 1.3;
    }
    .receipt-meta div, .kitchen-meta div {
      display: flex;
      justify-content: space-between;
      gap: 4px;
      margin-bottom: 1px;
      word-break: break-word;
    }
    .receipt-items-table {
      display: flex;
      flex-direction: column;
      gap: 3px;
      margin: 4px 0;
    }
    .receipt-table-header {
      display: grid;
      grid-template-columns: ${dim.gridCols};
      font-weight: bold;
      font-size: 9.5px;
      border-bottom: 1px dashed #444;
      padding-bottom: 2px;
    }
    .receipt-item-row {
      display: grid;
      grid-template-columns: ${dim.gridCols};
      font-size: 9.5px;
      line-height: 1.25;
    }
    .receipt-item-title {
      white-space: normal;
      word-break: break-word;
      padding-right: 2px;
    }
    .receipt-totals {
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 9.5px;
      margin-top: 3px;
    }
    .receipt-total-row {
      display: flex;
      justify-content: space-between;
      gap: 4px;
    }
    .receipt-total-row.final {
      font-weight: bold;
      font-size: 11px;
      border-top: 1px dashed #222;
      border-bottom: 1px dashed #222;
      padding: 3px 0;
      margin: 2px 0;
    }
    .receipt-footer {
      text-align: center;
      font-size: 9px;
      color: #222;
      margin-top: 5px;
      line-height: 1.25;
    }
    .kitchen-items {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin: 5px 0;
    }
    .kitchen-item-line {
      font-size: 11px;
      font-weight: bold;
      line-height: 1.3;
      word-break: break-word;
    }
    .kitchen-notes {
      font-size: 10px;
      border-top: 1px dashed #333;
      padding-top: 4px;
      margin-top: 4px;
      word-break: break-word;
    }
    img {
      max-width: 32px;
      height: auto;
      margin: 0 auto 3px auto;
      display: block;
    }
  `;
}

function waitForFrameImages(doc, timeoutMs = 1500) {
  const imgs = Array.from(doc.querySelectorAll('img'));
  if (imgs.length === 0) return Promise.resolve();

  return Promise.race([
    Promise.all(
      imgs.map(
        (img) =>
          new Promise((resolve) => {
            if (img.complete) {
              resolve();
              return;
            }
            img.addEventListener('load', resolve, { once: true });
            img.addEventListener('error', resolve, { once: true });
          })
      )
    ),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

/**
 * Print an HTML document cleanly via an offscreen (non-0x0, non-hidden) iframe.
 */
async function printHtmlDocument(title, bodyHtml, paperWidth = '58mm') {
  const printFrame = document.createElement('iframe');
  printFrame.setAttribute('aria-hidden', 'true');
  printFrame.setAttribute(
    'style',
    'position:fixed;left:-9999px;top:0;width:58mm;height:auto;border:0;opacity:0;pointer-events:none;'
  );
  document.body.appendChild(printFrame);

  const frameWindow = printFrame.contentWindow;
  const doc = frameWindow?.document || printFrame.contentDocument;

  if (!doc || !frameWindow) {
    if (printFrame.parentNode) printFrame.parentNode.removeChild(printFrame);
    window.print();
    return;
  }

  const baseUrl = window.location?.origin ? `${window.location.origin}/` : '/';

  doc.open();
  doc.write(`
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8" />
        <base href="${escapeHtml(baseUrl)}" />
        <title>${escapeHtml(title)}</title>
        <style>${buildThermalStyles(paperWidth)}</style>
      </head>
      <body>${bodyHtml}</body>
    </html>
  `);
  doc.close();

  await waitForFrameImages(doc);
  await new Promise((resolve) => setTimeout(resolve, 80));

  const cleanup = () => {
    if (printFrame.parentNode) {
      printFrame.parentNode.removeChild(printFrame);
    }
  };

  try {
    frameWindow.addEventListener('afterprint', cleanup, { once: true });
    frameWindow.focus();
    frameWindow.print();
  } catch (err) {
    console.error('Print iframe error, fallback to window.print', err);
    cleanup();
    window.print();
    return;
  }

  // Safety cleanup in case browser doesn't fire afterprint on iframe
  setTimeout(cleanup, 15000);
}

/**
 * Browser HTML receipt printer (backward-compatible signature).
 */
export const printReceiptSlip = (elementId = 'printable-receipt', options = {}) => {
  const receiptElement = document.getElementById(elementId);
  if (!receiptElement) {
    window.print();
    return Promise.resolve();
  }

  const paperWidth = options.paperWidth || loadPrinterSettings().paperWidth || '58mm';
  return printHtmlDocument("Gian's Foodhouse Receipt", receiptElement.outerHTML, paperWidth);
};

function buildKitchenSlipHtml(order) {
  const timeStr = new Date(order.created_at || Date.now()).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const typeLabel =
    order.order_type === 'dine-in'
      ? 'DINE IN'
      : order.order_type === 'online'
      ? 'ONLINE DELIVERY'
      : 'TAKE OUT';

  const itemsHtml = (order.items || [])
    .map((item) => {
      const base = item.name || item.product_name || 'Item';
      const title =
        item.flavor && !String(base).endsWith(`(${item.flavor})`)
          ? `${base} (${item.flavor})`
          : base;
      return `<div class="kitchen-item-line">${escapeHtml(item.quantity)}x ${escapeHtml(title)}</div>`;
    })
    .join('');

  const rawNotes =
    order.orderNotes ||
    (order.notes ? String(order.notes).replace(/\[.*?\]\s*/g, '').trim() : '');

  return `
    <div class="kitchen-slip">
      <div class="kitchen-header">
        <div class="receipt-divider">================================</div>
        <div class="kitchen-title">*** KITCHEN ORDER ***</div>
        <div class="receipt-divider">================================</div>
      </div>
      <div class="kitchen-meta">
        <div><span>Order #:</span> <strong>${escapeHtml(order.order_number || '-')}</strong></div>
        <div><span>Type:</span> <strong>${escapeHtml(typeLabel)}</strong></div>
        <div><span>Time:</span> <span>${escapeHtml(timeStr)}</span></div>
        <div><span>Customer:</span> <span>${escapeHtml(order.customer_name || 'Guest')}</span></div>
      </div>
      <div class="receipt-divider">- - - - - - - - - - - - - - - -</div>
      <div class="kitchen-items">
        ${itemsHtml}
      </div>
      ${
        rawNotes
          ? `<div class="kitchen-notes"><strong>NOTES:</strong> ${escapeHtml(rawNotes)}</div>`
          : ''
      }
      <div class="receipt-divider">================================</div>
    </div>
  `;
}

/**
 * Print Customer Receipt using the configured Receipt Printer (or Default Printer).
 */
export async function printOrderReceipt(
  { order, elementId = 'printable-receipt', cashierName } = {},
  settingsInput
) {
  const settings = settingsInput || loadPrinterSettings();
  const profile = resolvePrinterProfile(settings, 'receipt');
  const paperWidth = profile.paperWidth || settings.paperWidth || '58mm';

  if (profile.transport !== 'browser' && order) {
    const bytes = buildReceiptEscPos(order, {
      paperWidth,
      feedLines: settings.feedLines,
      cashierName,
    });
    await sendEscPosToPrinter(profile, bytes, settings);
    return { mode: profile.transport, printerName: profile.name };
  }

  await printReceiptSlip(elementId, { paperWidth });
  return { mode: 'browser', printerName: profile.name };
}

/**
 * Print Kitchen Order List using the configured Kitchen Printer (or Default Printer).
 */
export async function printKitchenOrderSlip(order, settingsInput) {
  if (!order) return null;
  const settings = settingsInput || loadPrinterSettings();
  const profile = resolvePrinterProfile(settings, 'kitchen');
  const paperWidth = profile.paperWidth || settings.paperWidth || '58mm';

  if (profile.transport !== 'browser') {
    const bytes = buildKitchenSlipEscPos(order, {
      paperWidth,
      feedLines: settings.feedLines,
    });
    await sendEscPosToPrinter(profile, bytes, settings);
    return { mode: profile.transport, printerName: profile.name };
  }

  await printHtmlDocument(
    `Kitchen Order ${order.order_number || ''}`.trim(),
    buildKitchenSlipHtml(order),
    paperWidth
  );
  return { mode: 'browser', printerName: profile.name };
}

/**
 * Send a short test print to verify Vozzy P50 58mm connectivity.
 */
export async function printTestSlip(profile, settingsInput) {
  const settings = settingsInput || loadPrinterSettings();
  const target = profile || resolvePrinterProfile(settings, 'receipt');
  const paperWidth = target.paperWidth || settings.paperWidth || '58mm';

  const sampleOrder = {
    order_number: 'TEST-58MM',
    created_at: new Date().toISOString(),
    customer_name: 'Test Print',
    order_type: 'dine-in',
    cashier_name: 'Cashier',
    payment_method: 'cash',
    total_amount: 120,
    amount_paid: 150,
    change_amount: 30,
    items: [
      { name: 'Iced Latte', flavor: 'Vanilla', quantity: 1, price: 120 },
    ],
  };

  if (target.transport !== 'browser') {
    const bytes = buildReceiptEscPos(sampleOrder, {
      paperWidth,
      feedLines: settings.feedLines,
    });
    await sendEscPosToPrinter(target, bytes, settings);
    return { mode: target.transport, printerName: target.name };
  }

  const testHtml = `
    <div class="receipt-paper">
      <div class="receipt-header">
        <div class="receipt-logo">Gian's Foodhouse</div>
        <div class="receipt-sub">Poblacion, San Miguel, Bohol</div>
        <div class="receipt-sub">Tel: 0928 984 2688</div>
        <div class="receipt-divider">- - - - - - - - - - - - - - - -</div>
      </div>
      <div class="receipt-meta">
        <div><span>Printer:</span> <strong>${escapeHtml(target.name)}</strong></div>
        <div><span>Width:</span> <span>${escapeHtml(paperWidth)}</span></div>
        <div><span>Status:</span> <span>OK</span></div>
      </div>
      <div class="receipt-divider">- - - - - - - - - - - - - - - -</div>
      <div class="receipt-footer">Printer Test Print Successful</div>
    </div>
  `;
  await printHtmlDocument("Gian's Printer Test", testHtml, paperWidth);
  return { mode: 'browser', printerName: target.name };
}

export default printReceiptSlip;
