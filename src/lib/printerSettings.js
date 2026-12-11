/**
 * Printer settings persistence & resolution for Cashier POS.
 * Supports Vozzy P50 (58mm thermal) via Direct ESC/POS (Serial / USB / Bluetooth)
 * or Browser 58mm print fallback.
 */

export const PRINTER_SETTINGS_STORAGE_KEY = 'gians_pos_printer_settings';

export const BUILTIN_BROWSER_PRINTER = {
  id: 'browser-default',
  name: 'Browser Print (OS Print Dialog)',
  transport: 'browser',
  paperWidth: '58mm',
  isBuiltIn: true,
};

export const DEFAULT_PRINTER_SETTINGS = {
  paperWidth: '58mm',
  bridgeUrl: 'http://127.0.0.1:9123',
  defaultPrinterId: BUILTIN_BROWSER_PRINTER.id,
  receiptPrinterId: 'use_default',
  kitchenPrinterId: 'use_default',
  autoPrintKitchen: true,
  serialBaudRate: 9600,
  feedLines: 3,
  printers: [BUILTIN_BROWSER_PRINTER],
};

/**
 * Load persisted printer settings from localStorage, merged safely with defaults.
 */
export function loadPrinterSettings() {
  try {
    const raw = localStorage.getItem(PRINTER_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PRINTER_SETTINGS, printers: [BUILTIN_BROWSER_PRINTER] };
    const parsed = JSON.parse(raw);

    const savedPrinters = Array.isArray(parsed.printers) ? parsed.printers : [];
    const hasBuiltIn = savedPrinters.some(
      (p) => p && (p.id === BUILTIN_BROWSER_PRINTER.id || p.id === 'browser-58mm')
    );
    const normalizedPrinters = savedPrinters
      .filter(Boolean)
      .map((p) => (p.id === 'browser-58mm' ? { ...BUILTIN_BROWSER_PRINTER, paperWidth: p.paperWidth || '58mm' } : p));
    const printers = hasBuiltIn
      ? normalizedPrinters
      : [BUILTIN_BROWSER_PRINTER, ...normalizedPrinters];

    const defaultPrinterId =
      parsed.defaultPrinterId === 'browser-58mm'
        ? BUILTIN_BROWSER_PRINTER.id
        : parsed.defaultPrinterId || BUILTIN_BROWSER_PRINTER.id;
    const receiptPrinterId =
      parsed.receiptPrinterId === 'browser-58mm'
        ? BUILTIN_BROWSER_PRINTER.id
        : parsed.receiptPrinterId || 'use_default';
    const kitchenPrinterId =
      parsed.kitchenPrinterId === 'browser-58mm'
        ? BUILTIN_BROWSER_PRINTER.id
        : parsed.kitchenPrinterId || 'use_default';

    return {
      ...DEFAULT_PRINTER_SETTINGS,
      ...parsed,
      defaultPrinterId,
      receiptPrinterId,
      kitchenPrinterId,
      printers,
    };
  } catch {
    return { ...DEFAULT_PRINTER_SETTINGS, printers: [BUILTIN_BROWSER_PRINTER] };
  }
}

/**
 * Persist printer settings to localStorage.
 */
export function savePrinterSettings(settings) {
  try {
    localStorage.setItem(PRINTER_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota / private mode failures
  }
  return settings;
}

/**
 * Resolve which printer profile should handle a given job ('receipt' | 'kitchen').
 * Falls back to defaultPrinterId, then BUILTIN_BROWSER_PRINTER.
 */
export function resolvePrinterProfile(settings, jobType = 'receipt') {
  const safeSettings = settings || loadPrinterSettings();
  const printers = safeSettings.printers || [BUILTIN_BROWSER_PRINTER];

  const targetId =
    jobType === 'kitchen' ? safeSettings.kitchenPrinterId : safeSettings.receiptPrinterId;

  const effectiveId =
    !targetId || targetId === 'use_default' ? safeSettings.defaultPrinterId : targetId;

  return (
    printers.find((p) => p.id === effectiveId) ||
    printers.find((p) => p.id === safeSettings.defaultPrinterId) ||
    BUILTIN_BROWSER_PRINTER
  );
}
