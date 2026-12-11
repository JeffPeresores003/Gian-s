import { useState, useEffect, useCallback } from 'react';
import {
  Printer,
  Settings,
  Usb,
  Bluetooth,
  Cable,
  Trash2,
  CheckCircle2,
  X,
  Loader2,
  Play,
  RefreshCw,
  Monitor,
  Plus,
  AlertCircle,
} from 'lucide-react';
import {
  BUILTIN_BROWSER_PRINTER,
  savePrinterSettings,
} from '../lib/printerSettings';
import {
  getHardwarePrintSupport,
  pairHardwarePrinter,
  fetchWindowsBridgePrinters,
} from '../lib/thermalEscPos';
import { printTestSlip } from '../lib/printReceipt';

/**
 * Modal for configuring Cashier POS printers (Vozzy P50 58mm via Windows Local Print Helper,
 * Direct ESC/POS Serial / USB / Bluetooth, Default Printer, Custom Receipt & Kitchen printers,
 * and Kitchen Auto-Print).
 */
export default function PrinterSettingsModal({
  settings,
  onSave,
  onClose,
  addToast,
}) {
  const [draft, setDraft] = useState(() => ({
    ...settings,
    printers: [...(settings?.printers || [BUILTIN_BROWSER_PRINTER])],
  }));
  const [customPrinterName, setCustomPrinterName] = useState('');
  const [pairingTransport, setPairingTransport] = useState(null);
  const [testingId, setTestingId] = useState(null);

  // Windows Local Print Helper discovery state
  const [bridgeStatus, setBridgeStatus] = useState({
    checking: true,
    connected: false,
    printers: [],
    error: '',
  });
  const [selectedWinPrinter, setSelectedWinPrinter] = useState('');

  const support = getHardwarePrintSupport();

  const checkWindowsHelper = useCallback(async (url) => {
    setBridgeStatus((prev) => ({ ...prev, checking: true }));
    const res = await fetchWindowsBridgePrinters(url || 'http://127.0.0.1:9123');
    setBridgeStatus({
      checking: false,
      connected: res.connected,
      printers: res.printers || [],
      error: res.error || '',
    });

    if (res.connected && res.printers?.length > 0) {
      // Automatically merge all detected Windows printers into Available Printers
      // so the cashier can immediately choose any printer installed on the laptop.
      setDraft((prev) => {
        const nextPrinters = [...prev.printers];
        for (const wp of res.printers) {
          const id = `win-${wp.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
          const inferredWidth = /58|pos-?58|vozzy/i.test(wp.name)
            ? '58mm'
            : /80/i.test(wp.name)
            ? '80mm'
            : prev.paperWidth || '58mm';

          if (!nextPrinters.some((p) => p.id === id)) {
            nextPrinters.push({
              id,
              name: wp.name,
              transport: 'windows-bridge',
              paperWidth: inferredWidth,
              meta: {
                windowsPrinterName: wp.name,
                portName: wp.portName || '',
                isWindowsDefault: Boolean(wp.isDefault),
              },
            });
          }
        }
        return { ...prev, printers: nextPrinters };
      });

      const thermalGuess =
        res.printers.find((p) => /pos-?58|vozzy|p50|58mm|thermal|xp-?58/i.test(p.name)) ||
        res.printers.find((p) => p.isDefault) ||
        res.printers[0];
      setSelectedWinPrinter((prev) => prev || thermalGuess?.name || '');
    }
  }, []);

  useEffect(() => {
    checkWindowsHelper(draft.bridgeUrl);
  }, [checkWindowsHelper, draft.bridgeUrl]);

  const handleAddWindowsPrinter = () => {
    const winName = selectedWinPrinter.trim();
    if (!winName) {
      addToast('Please select a Windows printer first.', 'error');
      return;
    }

    const id = `win-${winName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const profile = {
      id,
      name: customPrinterName.trim() || winName,
      transport: 'windows-bridge',
      paperWidth: draft.paperWidth || '58mm',
      meta: { windowsPrinterName: winName },
    };

    setDraft((prev) => {
      const exists = prev.printers.some((p) => p.id === profile.id);
      const nextPrinters = exists
        ? prev.printers.map((p) => (p.id === profile.id ? profile : p))
        : [...prev.printers, profile];

      const shouldAutoDefault =
        prev.defaultPrinterId === BUILTIN_BROWSER_PRINTER.id &&
        prev.printers.length === 1;

      return {
        ...prev,
        printers: nextPrinters,
        defaultPrinterId: shouldAutoDefault ? profile.id : prev.defaultPrinterId,
      };
    });

    setCustomPrinterName('');
    addToast(`Added Windows printer "${profile.name}"!`, 'success');
  };

  const handlePair = async (transport) => {
    setPairingTransport(transport);
    try {
      const profile = await pairHardwarePrinter(transport, customPrinterName);
      profile.paperWidth = draft.paperWidth || '58mm';

      setDraft((prev) => {
        const exists = prev.printers.some((p) => p.id === profile.id);
        const nextPrinters = exists
          ? prev.printers.map((p) => (p.id === profile.id ? profile : p))
          : [...prev.printers, profile];

        const shouldAutoDefault =
          prev.defaultPrinterId === BUILTIN_BROWSER_PRINTER.id &&
          prev.printers.length === 1;

        return {
          ...prev,
          printers: nextPrinters,
          defaultPrinterId: shouldAutoDefault ? profile.id : prev.defaultPrinterId,
        };
      });

      setCustomPrinterName('');
      addToast(`Paired "${profile.name}"!`, 'success');
    } catch (err) {
      if (err?.name !== 'NotFoundError') {
        addToast(err?.message || `Failed to pair ${transport} printer.`, 'error');
      }
    } finally {
      setPairingTransport(null);
    }
  };

  const handleRemovePrinter = (printerId) => {
    if (printerId === BUILTIN_BROWSER_PRINTER.id) return;
    setDraft((prev) => {
      const nextPrinters = prev.printers.filter((p) => p.id !== printerId);
      return {
        ...prev,
        printers: nextPrinters,
        defaultPrinterId:
          prev.defaultPrinterId === printerId
            ? BUILTIN_BROWSER_PRINTER.id
            : prev.defaultPrinterId,
        receiptPrinterId:
          prev.receiptPrinterId === printerId ? 'use_default' : prev.receiptPrinterId,
        kitchenPrinterId:
          prev.kitchenPrinterId === printerId ? 'use_default' : prev.kitchenPrinterId,
      };
    });
  };

  const handleTestPrint = async (printerProfile) => {
    setTestingId(printerProfile.id);
    try {
      await printTestSlip(printerProfile, draft);
      addToast(`Test print sent to "${printerProfile.name}".`, 'success');
    } catch (err) {
      addToast(err?.message || 'Test print failed.', 'error');
    } finally {
      setTestingId(null);
    }
  };

  const handleSave = () => {
    const updated = {
      ...draft,
      printers: draft.printers.map((p) =>
        p.id === BUILTIN_BROWSER_PRINTER.id
          ? { ...p, paperWidth: draft.paperWidth }
          : p
      ),
    };
    savePrinterSettings(updated);
    onSave(updated);
    addToast('Printer settings saved.', 'success');
    onClose();
  };

  const transportBadge = (transport) => {
    if (transport === 'windows-bridge') return 'Windows USB / Silent ESC/POS';
    if (transport === 'serial') return 'Serial / COM';
    if (transport === 'usb') return 'Direct WebUSB';
    if (transport === 'bluetooth') return 'Bluetooth';
    return 'Browser Print Dialog';
  };

  return (
    <div
      className="modal-overlay"
      onClick={onClose}
      style={{ zIndex: 1200 }}
    >
      <div
        className="modal-card"
        style={{ maxWidth: '580px', width: '100%', padding: '22px', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header" style={{ marginBottom: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <Settings size={20} color="var(--color-brand)" />
            <div>
              <h3 className="modal-title" style={{ margin: 0, fontSize: '1.15rem' }}>
                Cashier Printer Settings
              </h3>
              <p style={{ margin: '2px 0 0 0', fontSize: '0.8rem', color: 'var(--color-muted)' }}>
                Choose any connected Windows, Serial, USB, or Bluetooth printer
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn-pos-clear"
            onClick={onClose}
            aria-label="Close printer settings"
            style={{ padding: '4px 8px' }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Section 1: Windows Local Print Helper (Recommended for Windows USB Vozzy P50) */}
        <div
          style={{
            background: bridgeStatus.connected ? '#F0FDF4' : '#FFFBEB',
            border: `1px solid ${bridgeStatus.connected ? '#86EFAC' : '#FCD34D'}`,
            borderRadius: '10px',
            padding: '14px',
            marginBottom: '16px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {bridgeStatus.checking ? (
                <Loader2 className="spinner" size={16} color="#0369A1" />
              ) : bridgeStatus.connected ? (
                <Monitor size={16} color="#15803D" />
              ) : (
                <AlertCircle size={16} color="#B45309" />
              )}
              <strong style={{ fontSize: '0.84rem', color: bridgeStatus.connected ? '#166534' : '#92400E' }}>
                {bridgeStatus.checking
                  ? 'Checking Windows Print Helper...'
                  : bridgeStatus.connected
                  ? `Windows Print Helper Connected (${bridgeStatus.printers.length} printers found)`
                  : 'Windows Print Helper Not Detected'}
              </strong>
            </div>
            <button
              type="button"
              className="btn-pos-aux"
              onClick={() => checkWindowsHelper(draft.bridgeUrl)}
              style={{ padding: '4px 10px', fontSize: '0.76rem' }}
              disabled={bridgeStatus.checking}
            >
              <RefreshCw size={12} />
              <span>Detect</span>
            </button>
          </div>

          {bridgeStatus.connected ? (
            <>
              <p style={{ margin: '0 0 8px 0', fontSize: '0.76rem', color: '#166534' }}>
                All Windows printers on this laptop have been loaded below. Select your printer in Default / Receipt / Kitchen Printer, or pick one here to add a custom label:
              </p>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <select
                  className="search-input"
                  style={{ flex: 1, background: '#fff' }}
                  value={selectedWinPrinter}
                  onChange={(e) => setSelectedWinPrinter(e.target.value)}
                  id="windows-printer-picker"
                >
                  {bridgeStatus.printers.map((wp) => (
                    <option key={wp.name} value={wp.name}>
                      {wp.name}{wp.isDefault ? ' (Windows Default)' : ''}{wp.portName ? ` — ${wp.portName}` : ''}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn-save"
                  style={{ padding: '8px 12px', fontSize: '0.8rem', whiteSpace: 'nowrap' }}
                  onClick={handleAddWindowsPrinter}
                  id="add-windows-printer-btn"
                >
                  <Plus size={14} />
                  <span>Add Printer</span>
                </button>
              </div>
            </>
          ) : (
            <div style={{ fontSize: '0.76rem', color: '#92400E', lineHeight: 1.5 }}>
              <strong>Why your laptop&apos;s printers aren&apos;t listed yet:</strong> Browsers block websites from reading Windows printers or skipping the print preview dialog directly.
              <br />
              &bull; <strong>To show all laptop printers &amp; print silently (no preview):</strong> Run <code>windows-print-helper\start-printer-helper.bat</code> (or <code>install-autostart.bat</code> once for auto-start), then click <strong>Detect</strong>.
              <br />
              &bull; <strong>Without running a helper:</strong> Keep <em>Browser Print</em>, set <strong>POS 58</strong> as your Windows Default Printer, and launch Chrome with <code>--kiosk-printing</code> to skip the preview dialog.
            </div>
          )}
        </div>

        {/* Section 2: Direct Browser Hardware Pairing (Serial / USB / Bluetooth) */}
        <div
          style={{
            background: 'var(--color-cream)',
            border: '1px solid var(--color-border)',
            borderRadius: '10px',
            padding: '14px',
            marginBottom: '16px',
          }}
        >
          <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--color-brand)', marginBottom: '8px' }}>
            Optional: Direct Browser Pairing (COM Serial / WebUSB / Bluetooth)
          </div>
          <input
            type="text"
            className="order-form-input"
            placeholder="Optional Custom Label (e.g. Counter Printer, Kitchen Printer)"
            value={customPrinterName}
            onChange={(e) => setCustomPrinterName(e.target.value)}
            style={{ width: '100%', height: '36px', fontSize: '0.82rem', marginBottom: '10px' }}
          />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
            <button
              type="button"
              className="btn-pos-aux"
              disabled={!support.serial || pairingTransport !== null}
              onClick={() => handlePair('serial')}
              title={support.serial ? 'Pair via Serial / COM Port' : 'Requires Chrome/Edge over HTTPS'}
              style={{ justifyContent: 'center', padding: '8px 6px', fontSize: '0.8rem' }}
              id="pair-serial-printer-btn"
            >
              {pairingTransport === 'serial' ? <Loader2 className="spinner" size={14} /> : <Cable size={14} />}
              <span>Pair Serial</span>
            </button>
            <button
              type="button"
              className="btn-pos-aux"
              disabled={!support.usb || pairingTransport !== null}
              onClick={() => handlePair('usb')}
              title={support.usb ? 'Pair via Direct WebUSB' : 'Requires Chrome/Edge over HTTPS'}
              style={{ justifyContent: 'center', padding: '8px 6px', fontSize: '0.8rem' }}
              id="pair-usb-printer-btn"
            >
              {pairingTransport === 'usb' ? <Loader2 className="spinner" size={14} /> : <Usb size={14} />}
              <span>Pair USB</span>
            </button>
            <button
              type="button"
              className="btn-pos-aux"
              disabled={!support.bluetooth || pairingTransport !== null}
              onClick={() => handlePair('bluetooth')}
              title={support.bluetooth ? 'Pair via Bluetooth' : 'Requires Chrome/Edge over HTTPS'}
              style={{ justifyContent: 'center', padding: '8px 6px', fontSize: '0.8rem' }}
              id="pair-bt-printer-btn"
            >
              {pairingTransport === 'bluetooth' ? <Loader2 className="spinner" size={14} /> : <Bluetooth size={14} />}
              <span>Pair Bluetooth</span>
            </button>
          </div>
        </div>

        {/* Saved Printers List */}
        <div style={{ marginBottom: '16px' }}>
          <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--color-brand)', marginBottom: '8px' }}>
            Saved Printers ({draft.printers.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {draft.printers.map((printer) => {
              const isDefault = draft.defaultPrinterId === printer.id;
              return (
                <div
                  key={printer.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: isDefault ? '1.5px solid var(--color-brand)' : '1px solid var(--color-border)',
                    background: isDefault ? '#FFFBF5' : '#fff',
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <Printer size={14} color="var(--color-brand)" />
                      <strong style={{ fontSize: '0.85rem' }}>{printer.name}</strong>
                      {isDefault && (
                        <span
                          style={{
                            fontSize: '0.68rem',
                            fontWeight: 700,
                            background: 'var(--color-brand)',
                            color: '#fff',
                            padding: '1px 7px',
                            borderRadius: '10px',
                          }}
                        >
                          Default
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-muted)', marginTop: '2px' }}>
                      {transportBadge(printer.transport)} &bull; {printer.paperWidth || draft.paperWidth}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <button
                      type="button"
                      className="btn-pos-aux"
                      style={{ padding: '5px 10px', fontSize: '0.76rem' }}
                      disabled={testingId === printer.id}
                      onClick={() => handleTestPrint(printer)}
                      title="Send 58mm test slip"
                    >
                      {testingId === printer.id ? <Loader2 className="spinner" size={12} /> : <Play size={12} />}
                      <span>Test</span>
                    </button>

                    {!printer.isBuiltIn && (
                      <button
                        type="button"
                        className="btn-pos-clear"
                        style={{ padding: '5px 8px', color: '#B91C1C' }}
                        onClick={() => handleRemovePrinter(printer.id)}
                        title="Remove saved printer"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Printer Assignment & Default Printer */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '12px', marginBottom: '16px' }}>
          <div>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: '4px' }}>
              Default Printer
            </label>
            <select
              className="search-input"
              style={{ width: '100%' }}
              value={draft.defaultPrinterId}
              onChange={(e) => setDraft((p) => ({ ...p, defaultPrinterId: e.target.value }))}
              id="settings-default-printer"
            >
              {draft.printers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({transportBadge(p.transport)})
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: '4px' }}>
                Receipt Printer (Custom)
              </label>
              <select
                className="search-input"
                style={{ width: '100%' }}
                value={draft.receiptPrinterId}
                onChange={(e) => setDraft((p) => ({ ...p, receiptPrinterId: e.target.value }))}
                id="settings-receipt-printer"
              >
                <option value="use_default">Use Default Printer</option>
                {draft.printers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: '4px' }}>
                Kitchen Order Printer
              </label>
              <select
                className="search-input"
                style={{ width: '100%' }}
                value={draft.kitchenPrinterId}
                onChange={(e) => setDraft((p) => ({ ...p, kitchenPrinterId: e.target.value }))}
                id="settings-kitchen-printer"
              >
                <option value="use_default">Use Default Printer</option>
                {draft.printers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Auto-print Kitchen Order Slip toggle */}
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '10px 12px',
              borderRadius: '8px',
              border: '1px solid var(--color-border)',
              cursor: 'pointer',
              background: '#fff',
            }}
          >
            <div>
              <div style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                Auto-print Kitchen Order Slip on Place Order
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--color-muted)' }}>
                Automatically prints the order item list for the kitchen right after placing an order.
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(draft.autoPrintKitchen)}
              onChange={(e) => setDraft((p) => ({ ...p, autoPrintKitchen: e.target.checked }))}
              id="settings-auto-print-kitchen"
              style={{ width: '18px', height: '18px', accentColor: 'var(--color-brand)' }}
            />
          </label>

          {/* Paper Size & Serial Baud Rate */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: '4px' }}>
                Paper Size / Roll Width
              </label>
              <select
                className="search-input"
                style={{ width: '100%' }}
                value={draft.paperWidth}
                onChange={(e) => setDraft((p) => ({ ...p, paperWidth: e.target.value }))}
                id="settings-paper-width"
              >
                <option value="58mm">58mm Thermal (POS-58 / 58mm)</option>
                <option value="80mm">80mm Thermal Roll</option>
                <option value="a4">A4 / Bond Paper</option>
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: '4px' }}>
                Serial Baud Rate
              </label>
              <select
                className="search-input"
                style={{ width: '100%' }}
                value={draft.serialBaudRate}
                onChange={(e) => setDraft((p) => ({ ...p, serialBaudRate: Number(e.target.value) }))}
                id="settings-serial-baud"
              >
                <option value={9600}>9600 (Standard Thermal)</option>
                <option value={19200}>19200</option>
                <option value={38400}>38400</option>
                <option value={115200}>115200</option>
              </select>
            </div>
          </div>
        </div>

        {/* Actions */}
        <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-save" onClick={handleSave} id="save-printer-settings-btn">
            <CheckCircle2 size={15} />
            <span>Save Settings</span>
          </button>
        </div>
      </div>
    </div>
  );
}
