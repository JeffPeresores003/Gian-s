/**
 * Direct ESC/POS 58mm thermal printer formatting & transport layer.
 * Compatible with Vozzy P50 (58mm / 32-column Font A) over:
 *  - Web Serial (USB-to-Serial / Virtual COM / Bluetooth SPP COM)
 *  - WebUSB (Direct USB ESC/POS bulk endpoint)
 *  - Web Bluetooth (BLE thermal GATT characteristics)
 */

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

const CMD = {
  INIT: [ESC, 0x40],
  ALIGN_LEFT: [ESC, 0x61, 0x00],
  ALIGN_CENTER: [ESC, 0x61, 0x01],
  ALIGN_RIGHT: [ESC, 0x61, 0x02],
  BOLD_ON: [ESC, 0x45, 0x01],
  BOLD_OFF: [ESC, 0x45, 0x00],
  SIZE_NORMAL: [GS, 0x21, 0x00],
  SIZE_DOUBLE_H: [GS, 0x21, 0x01],
  SIZE_DOUBLE_HW: [GS, 0x21, 0x11],
  CUT_PARTIAL: [GS, 0x56, 0x42, 0x03],
};

// Keep in-memory handles for active Bluetooth devices & open Serial ports
const cachedBtDevices = new Map();
const openSerialPorts = new Map();

/**
 * Normalize text for ESC/POS single-byte printers (Vozzy P50).
 * Replaces Peso sign and Unicode punctuation that render garbled on CP437/GBK printers.
 */
function sanitizeEscPosText(value) {
  return String(value ?? '')
    .replace(/₱/g, 'P')
    .replace(/[•·]/g, '*')
    .replace(/[—–]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E\n]/g, ' ');
}

function textToBytes(str) {
  const clean = sanitizeEscPosText(str);
  const bytes = [];
  for (let i = 0; i < clean.length; i += 1) {
    bytes.push(clean.charCodeAt(i) & 0x7f);
  }
  return bytes;
}

function lineToBytes(str = '') {
  return [...textToBytes(str), LF];
}

function getLineCols(paperWidth = '58mm') {
  return paperWidth === '80mm' ? 48 : 32;
}

function padLeftRight(left, right, cols = 32) {
  const l = sanitizeEscPosText(left);
  const r = sanitizeEscPosText(right);
  const spaceCount = cols - l.length - r.length;
  if (spaceCount >= 1) {
    return `${l}${' '.repeat(spaceCount)}${r}`;
  }
  const maxLeft = Math.max(1, cols - r.length - 1);
  return `${l.slice(0, maxLeft)} ${r}`;
}

function wrapText(text, cols = 32) {
  const clean = sanitizeEscPosText(text).trim();
  if (!clean) return [''];
  const words = clean.split(/\s+/);
  const lines = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      if (word.length <= cols) {
        current = word;
      } else {
        for (let i = 0; i < word.length; i += cols) {
          lines.push(word.slice(i, i + cols));
        }
      }
    } else if (current.length + 1 + word.length <= cols) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      if (word.length <= cols) {
        current = word;
      } else {
        current = '';
        for (let i = 0; i < word.length; i += cols) {
          const chunk = word.slice(i, i + cols);
          if (chunk.length === cols) lines.push(chunk);
          else current = chunk;
        }
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function formatMoney(val) {
  return `P${Number(val || 0).toFixed(2)}`;
}

function formatOrderType(orderType) {
  if (orderType === 'dine-in') return 'DINE IN';
  if (orderType === 'online') return 'ONLINE DELIVERY';
  return 'TAKE OUT';
}

function resolveItemTitle(item) {
  const base = item.name || item.product_name || 'Item';
  if (item.flavor && !String(base).endsWith(`(${item.flavor})`)) {
    return `${base} (${item.flavor})`;
  }
  return base;
}

/**
 * Build ESC/POS byte buffer for a customer receipt (58mm default = 32 columns).
 */
export function buildReceiptEscPos(order, options = {}) {
  const cols = getLineCols(options.paperWidth || '58mm');
  const feedLines = Math.max(1, Number(options.feedLines ?? 3));
  const divider = '-'.repeat(cols);
  const bytes = [];

  const push = (...arrs) => {
    for (const a of arrs) bytes.push(...a);
  };

  push(CMD.INIT);

  // Header
  push(CMD.ALIGN_CENTER, CMD.BOLD_ON, CMD.SIZE_DOUBLE_H);
  push(lineToBytes("Gian's Foodhouse"));
  push(CMD.SIZE_NORMAL, CMD.BOLD_OFF);
  push(lineToBytes('Poblacion, San Miguel, Bohol'));
  push(lineToBytes('Tel: 0928 984 2688'));
  push(lineToBytes(divider));

  // Metadata
  push(CMD.ALIGN_LEFT);
  const dateStr = new Date(order.created_at || Date.now()).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  push(lineToBytes(padLeftRight('Order #:', order.order_number || '-', cols)));
  push(lineToBytes(padLeftRight('Date:', dateStr, cols)));
  push(lineToBytes(padLeftRight('Customer:', order.customer_name || 'Guest', cols)));
  push(lineToBytes(padLeftRight('Type:', formatOrderType(order.order_type), cols)));
  if (order.delivery_address) {
    for (const ln of wrapText(`Addr: ${order.delivery_address}`, cols)) {
      push(lineToBytes(ln));
    }
  }
  if (order.contact_number) {
    push(lineToBytes(padLeftRight('Contact:', order.contact_number, cols)));
  }
  if (order.rider_name) {
    push(lineToBytes(padLeftRight('Rider:', order.rider_name, cols)));
  }
  push(lineToBytes(padLeftRight('Cashier:', order.cashier_name || options.cashierName || 'Staff', cols)));
  push(lineToBytes(divider));

  // Items header
  push(CMD.BOLD_ON);
  push(lineToBytes(padLeftRight('ITEM / QTY', 'AMOUNT', cols)));
  push(CMD.BOLD_OFF);

  const items = Array.isArray(order.items) ? order.items : [];
  for (const item of items) {
    const qty = Number(item.quantity || 1);
    const unitPrice = Number(item.price ?? item.unit_price ?? 0);
    const lineAmt = formatMoney(unitPrice * qty);
    const title = `${resolveItemTitle(item)}${item.is_updated ? ' (Upsale)' : ''}`;
    const singleLine = `${qty}x ${title}`;

    if (singleLine.length + 1 + lineAmt.length <= cols) {
      push(lineToBytes(padLeftRight(singleLine, lineAmt, cols)));
    } else {
      for (const ln of wrapText(title, cols)) {
        push(lineToBytes(ln));
      }
      push(lineToBytes(padLeftRight(`  ${qty} x ${formatMoney(unitPrice)}`, lineAmt, cols)));
    }
  }

  push(lineToBytes(divider));

  // Totals & Discounts
  if (order.discountActive && Number(order.discountAmount) > 0) {
    push(lineToBytes(padLeftRight('Subtotal:', formatMoney(order.subtotal), cols)));
    push(
      lineToBytes(
        padLeftRight(`Disc (${order.discountLabel || 'Promo'}):`, `-${formatMoney(order.discountAmount)}`, cols)
      )
    );
  } else if (order.notes && order.notes.includes('[') && (order.notes.includes('Discount') || order.notes.includes('OFF'))) {
    const tag = order.notes.match(/\[(.*?)\]/)?.[1];
    if (tag) push(lineToBytes(tag.slice(0, cols)));
  }

  if (Number(order.refund_amount) > 0) {
    push(lineToBytes(padLeftRight('Refunded:', `-${formatMoney(order.refund_amount)}`, cols)));
  }

  const netTotal = Math.max(0, Number(order.total_amount || 0) - (Number(order.refund_amount) || 0));

  push(CMD.BOLD_ON);
  push(lineToBytes(padLeftRight('TOTAL DUE:', formatMoney(netTotal), cols)));
  push(CMD.BOLD_OFF);

  if (order.amount_paid !== undefined && order.amount_paid !== null) {
    push(lineToBytes(padLeftRight('Cash Tendered:', formatMoney(order.amount_paid), cols)));
  }
  if (order.change_amount !== undefined && order.change_amount !== null) {
    push(lineToBytes(padLeftRight('CHANGE:', formatMoney(order.change_amount), cols)));
  }
  if (order.payment_method) {
    push(lineToBytes(padLeftRight('Payment:', String(order.payment_method).toUpperCase(), cols)));
  }

  push(lineToBytes(divider));

  // Footer
  push(CMD.ALIGN_CENTER);
  push(lineToBytes("Thank you for dining at Gian's!"));
  push(lineToBytes('Please keep this receipt.'));

  for (let i = 0; i < feedLines; i += 1) bytes.push(LF);
  push(CMD.CUT_PARTIAL);

  return new Uint8Array(bytes);
}

/**
 * Build ESC/POS byte buffer for a Kitchen Order Slip (no prices, high legibility).
 */
export function buildKitchenSlipEscPos(order, options = {}) {
  const cols = getLineCols(options.paperWidth || '58mm');
  const feedLines = Math.max(1, Number(options.feedLines ?? 3));
  const eqLine = '='.repeat(cols);
  const divider = '-'.repeat(cols);
  const bytes = [];

  const push = (...arrs) => {
    for (const a of arrs) bytes.push(...a);
  };

  push(CMD.INIT);

  push(CMD.ALIGN_CENTER, CMD.BOLD_ON);
  push(lineToBytes(eqLine));
  push(CMD.SIZE_DOUBLE_H);
  push(lineToBytes('KITCHEN ORDER'));
  push(CMD.SIZE_NORMAL);
  push(lineToBytes(eqLine));
  push(CMD.BOLD_OFF);

  push(CMD.ALIGN_LEFT);
  const timeStr = new Date(order.created_at || Date.now()).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });

  push(CMD.BOLD_ON);
  push(lineToBytes(padLeftRight('Order #:', order.order_number || '-', cols)));
  push(lineToBytes(padLeftRight('Type:', formatOrderType(order.order_type), cols)));
  push(CMD.BOLD_OFF);
  push(lineToBytes(padLeftRight('Time:', timeStr, cols)));
  push(lineToBytes(padLeftRight('Customer:', order.customer_name || 'Guest', cols)));
  push(lineToBytes(divider));

  const items = Array.isArray(order.items) ? order.items : [];
  for (const item of items) {
    const qty = Number(item.quantity || 1);
    const title = resolveItemTitle(item);
    push(CMD.BOLD_ON);
    const lines = wrapText(`${qty}x ${title}`, cols);
    for (const ln of lines) {
      push(lineToBytes(ln));
    }
    push(CMD.BOLD_OFF);
  }

  const rawNotes = order.orderNotes || (order.notes ? String(order.notes).replace(/\[.*?\]\s*/g, '').trim() : '');
  if (rawNotes) {
    push(lineToBytes(divider));
    push(CMD.BOLD_ON);
    push(lineToBytes('NOTES:'));
    push(CMD.BOLD_OFF);
    for (const ln of wrapText(rawNotes, cols)) {
      push(lineToBytes(ln));
    }
  }

  push(lineToBytes(eqLine));

  for (let i = 0; i < feedLines; i += 1) bytes.push(LF);
  push(CMD.CUT_PARTIAL);

  return new Uint8Array(bytes);
}

/**
 * Capability flags for browser hardware APIs.
 */
export function getHardwarePrintSupport() {
  return {
    serial: typeof navigator !== 'undefined' && 'serial' in navigator,
    usb: typeof navigator !== 'undefined' && 'usb' in navigator,
    bluetooth: typeof navigator !== 'undefined' && 'bluetooth' in navigator,
  };
}

/**
 * Pair a new Serial / USB / Bluetooth printer via user gesture and return a printer profile object.
 */
export async function pairHardwarePrinter(transport, customLabel = '') {
  if (transport === 'serial') {
    if (!('serial' in navigator)) {
      throw new Error('Web Serial is not supported in this browser. Use Chrome or Edge over HTTPS.');
    }
    const port = await navigator.serial.requestPort();
    const info = port.getInfo?.() || {};
    const suffix = info.usbVendorId
      ? `USB ${info.usbVendorId.toString(16).toUpperCase()}:${(info.usbProductId || 0).toString(16).toUpperCase()}`
      : 'COM Port';
    const id = `serial-${info.usbVendorId || 'port'}-${info.usbProductId || Date.now()}`;
    openSerialPorts.set(id, port);
    return {
      id,
      name: customLabel.trim() || `Serial Printer (${suffix})`,
      transport: 'serial',
      paperWidth: '58mm',
      meta: {
        usbVendorId: info.usbVendorId ?? null,
        usbProductId: info.usbProductId ?? null,
      },
    };
  }

  if (transport === 'usb') {
    if (!('usb' in navigator)) {
      throw new Error('WebUSB is not supported in this browser. Use Chrome or Edge over HTTPS.');
    }
    const device = await navigator.usb.requestDevice({ filters: [] });
    const id = `usb-${device.vendorId}-${device.productId}-${device.serialNumber || 'default'}`;
    return {
      id,
      name: customLabel.trim() || device.productName || `USB Thermal Printer (${device.vendorId.toString(16)})`,
      transport: 'usb',
      paperWidth: '58mm',
      meta: {
        vendorId: device.vendorId,
        productId: device.productId,
        serialNumber: device.serialNumber || null,
      },
    };
  }

  if (transport === 'bluetooth') {
    if (!('bluetooth' in navigator)) {
      throw new Error('Web Bluetooth is not supported in this browser. Use Chrome or Edge over HTTPS.');
    }
    const device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [
        '000018f0-0000-1000-8000-00805f9b34fb',
        'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
        '49535343-fe7d-4ae5-8fa9-9fafd205e455',
        '0000ffe0-0000-1000-8000-00805f9b34fb',
        '0000ae30-0000-1000-8000-00805f9b34fb',
        '0000ff00-0000-1000-8000-00805f9b34fb',
      ],
    });
    const id = `bt-${device.id}`;
    cachedBtDevices.set(id, device);
    return {
      id,
      name: customLabel.trim() || device.name || 'Bluetooth 58mm Printer',
      transport: 'bluetooth',
      paperWidth: '58mm',
      meta: {
        bluetoothId: device.id,
        bluetoothName: device.name || null,
      },
    };
  }

  throw new Error(`Unsupported transport: ${transport}`);
}

async function sendViaSerial(printerProfile, dataBytes, baudRate = 9600) {
  if (!('serial' in navigator)) {
    throw new Error('Web Serial API is unavailable in this browser.');
  }

  let port = openSerialPorts.get(printerProfile.id);
  if (!port) {
    const ports = await navigator.serial.getPorts();
    const { usbVendorId, usbProductId } = printerProfile.meta || {};
    port =
      ports.find((p) => {
        const info = p.getInfo?.() || {};
        if (usbVendorId != null && usbProductId != null) {
          return info.usbVendorId === usbVendorId && info.usbProductId === usbProductId;
        }
        return false;
      }) || ports[0];
  }

  if (!port) {
    throw new Error('Serial printer not connected. Re-pair it in Cashier Printer Settings.');
  }

  openSerialPorts.set(printerProfile.id, port);

  if (!port.readable && !port.writable) {
    await port.open({ baudRate: Number(baudRate) || 9600 });
  }

  const writer = port.writable.getWriter();
  try {
    await writer.write(dataBytes);
  } finally {
    writer.releaseLock();
  }
}

async function sendViaUsb(printerProfile, dataBytes) {
  if (!('usb' in navigator)) {
    throw new Error('WebUSB API is unavailable in this browser.');
  }

  const devices = await navigator.usb.getDevices();
  const { vendorId, productId, serialNumber } = printerProfile.meta || {};
  const device = devices.find(
    (d) =>
      d.vendorId === vendorId &&
      d.productId === productId &&
      (!serialNumber || d.serialNumber === serialNumber)
  );

  if (!device) {
    throw new Error('USB printer not found. Reconnect USB cable or re-pair in Printer Settings.');
  }

  await device.open();
  try {
    if (!device.configuration) {
      await device.selectConfiguration(1);
    }

    // Prefer USB Printer Class (interfaceClass === 7), fallback to any bulk OUT endpoint
    let targetInterface = null;
    let outEndpoint = null;
    const interfaces = device.configuration?.interfaces || [];

    for (const iface of interfaces) {
      for (const alt of iface.alternates || []) {
        const ep = (alt.endpoints || []).find((e) => e.direction === 'out' && e.type === 'bulk');
        if (ep && (alt.interfaceClass === 7 || !targetInterface)) {
          targetInterface = iface.interfaceNumber;
          outEndpoint = ep;
          if (alt.interfaceClass === 7) break;
        }
      }
      if (targetInterface !== null && outEndpoint) break;
    }

    if (targetInterface === null || !outEndpoint) {
      throw new Error('No bulk OUT print endpoint found on USB device.');
    }

    try {
      await device.claimInterface(targetInterface);
    } catch {
      throw new Error(
        'USB port is locked by the OS printer driver. Use Serial (COM), Bluetooth, or Browser 58mm mode in Settings.'
      );
    }

    try {
      const chunkSize = 512;
      for (let offset = 0; offset < dataBytes.length; offset += chunkSize) {
        const slice = dataBytes.slice(offset, offset + chunkSize);
        await device.transferOut(outEndpoint.endpointNumber, slice);
      }
    } finally {
      await device.releaseInterface(targetInterface).catch(() => {});
    }
  } finally {
    await device.close().catch(() => {});
  }
}

async function findWritableCharacteristic(server) {
  const preferredChars = [
    '00002af1-0000-1000-8000-00805f9b34fb',
    'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f',
    '49535343-8841-43f4-a8d4-ecbe34729bb3',
    '0000ffe1-0000-1000-8000-00805f9b34fb',
    '0000ae01-0000-1000-8000-00805f9b34fb',
    '0000ff02-0000-1000-8000-00805f9b34fb',
  ];

  const services = await server.getPrimaryServices();
  let fallbackChar = null;

  for (const service of services) {
    const chars = await service.getCharacteristics().catch(() => []);
    for (const ch of chars) {
      if (ch.properties.write || ch.properties.writeWithoutResponse) {
        if (preferredChars.includes(ch.uuid)) return ch;
        if (!fallbackChar) fallbackChar = ch;
      }
    }
  }
  return fallbackChar;
}

async function sendViaBluetooth(printerProfile, dataBytes) {
  if (!('bluetooth' in navigator)) {
    throw new Error('Web Bluetooth API is unavailable in this browser.');
  }

  let device = cachedBtDevices.get(printerProfile.id);
  if (!device && typeof navigator.bluetooth.getDevices === 'function') {
    const known = await navigator.bluetooth.getDevices();
    device = known.find((d) => d.id === printerProfile.meta?.bluetoothId);
    if (device) cachedBtDevices.set(printerProfile.id, device);
  }

  if (!device) {
    throw new Error('Bluetooth printer session expired. Click Pair/Reconnect in Printer Settings.');
  }

  if (!device.gatt.connected) {
    await device.gatt.connect();
  }

  const char = await findWritableCharacteristic(device.gatt);
  if (!char) {
    throw new Error('Could not find a writable ESC/POS characteristic on this Bluetooth printer.');
  }

  // Standard BLE MTU safe chunk size (20 bytes)
  const chunkSize = 20;
  for (let offset = 0; offset < dataBytes.length; offset += chunkSize) {
    const slice = dataBytes.slice(offset, offset + chunkSize);
    if (char.properties.writeWithoutResponse && typeof char.writeValueWithoutResponse === 'function') {
      await char.writeValueWithoutResponse(slice);
    } else {
      await char.writeValue(slice);
    }
    await new Promise((r) => setTimeout(r, 12));
  }
}

function bytesToBase64(uint8Array) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < uint8Array.length; i += chunkSize) {
    const chunk = uint8Array.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

/**
 * Query the Windows Local Print Helper (http://127.0.0.1:9123/printers)
 * to discover Windows-installed printers (USB, Bluetooth, Network).
 */
export async function fetchWindowsBridgePrinters(bridgeUrl = 'http://127.0.0.1:9123') {
  const base = String(bridgeUrl || 'http://127.0.0.1:9123').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`${base}/printers`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Helper responded with status ${res.status}`);
    }
    const data = await res.json();
    if (!data?.ok) {
      throw new Error(data?.error || 'Failed to read Windows printers.');
    }
    return {
      connected: true,
      printers: Array.isArray(data.printers) ? data.printers : [],
    };
  } catch (err) {
    return {
      connected: false,
      printers: [],
      error: err?.name === 'AbortError' ? 'Connection timed out' : err?.message || 'Helper offline',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function sendViaWindowsBridge(printerProfile, dataBytes, settings = {}) {
  const base = String(settings.bridgeUrl || 'http://127.0.0.1:9123').replace(/\/+$/, '');
  const windowsPrinterName =
    printerProfile.meta?.windowsPrinterName || printerProfile.name;

  if (!windowsPrinterName) {
    throw new Error('Windows printer name is missing in Printer Settings.');
  }

  let res;
  try {
    res = await fetch(`${base}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        printerName: windowsPrinterName,
        dataBase64: bytesToBase64(dataBytes),
        docName: 'Gians POS Print',
      }),
    });
  } catch {
    throw new Error(
      `Windows Print Helper is not running on ${base}. Start "start-printer-helper.bat" on the cashier laptop.`
    );
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || `Windows Print Helper error (${res.status}).`);
  }
}

/**
 * Send raw ESC/POS bytes to a paired hardware printer profile or Windows Print Helper.
 */
export async function sendEscPosToPrinter(printerProfile, dataBytes, settings = {}) {
  if (!printerProfile) {
    throw new Error('No hardware printer selected.');
  }
  if (printerProfile.transport === 'windows-bridge') {
    return sendViaWindowsBridge(printerProfile, dataBytes, settings);
  }
  if (printerProfile.transport === 'serial') {
    return sendViaSerial(printerProfile, dataBytes, settings.serialBaudRate);
  }
  if (printerProfile.transport === 'usb') {
    return sendViaUsb(printerProfile, dataBytes);
  }
  if (printerProfile.transport === 'bluetooth') {
    return sendViaBluetooth(printerProfile, dataBytes);
  }
  throw new Error(`Printer "${printerProfile.name}" does not use ESC/POS transport.`);
}
