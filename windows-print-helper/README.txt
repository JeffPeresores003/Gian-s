Gian's Foodhouse — Windows Local Print Helper (Vozzy P50 58mm)
================================================================

Why this helper exists:
- Your Vozzy P50 58mm thermal printer is connected via USB to a Windows laptop.
- Browser printing (`window.print()`) opens a bond-paper Print Preview and sends
  GDI graphics that cause "Printer Error" on many 58mm thermal drivers.
- This helper runs locally on http://127.0.0.1:9123 so the web POS can:
  1. List your real Windows printers inside Cashier Settings.
  2. Print directly & silently (no Print Preview dialog) using raw 58mm ESC/POS.

How to use on the Cashier laptop:
1. Make sure your Vozzy P50 USB cable is plugged in and installed in Windows
   (test print from Windows Printer Properties works).
2. Double-click `start-printer-helper.bat` (keep the console window open), OR
   double-click `install-autostart.bat` once so it starts automatically in the
   background every time Windows turns on.
3. Open Gian's Cashier POS in Chrome/Edge -> click "Settings" -> select your
   Vozzy P50 Windows printer as Default / Receipt / Kitchen printer -> Save.
