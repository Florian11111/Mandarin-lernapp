# Chinesisch lernen – Standalone (Windows)

Kleine, eigenständige Version für Unit 1–5 von „Discover China 1“. Kein Server nötig: Wörter, Bilder
(komprimiert) und Audio sind im Programm. Der Lernfortschritt liegt lokal im Programm.

- Installer bauen: GitHub Actions → „Windows-Build“ → Artefakt `chinesisch-windows` (`.exe`).
  Oder lokal auf Windows: `cd desktop && npm ci && npx tauri build`.
- Daten neu erzeugen (braucht den Lernserver): `python tools/make_standalone.py` (Pillow nötig).
- Beim ersten Start zeigt Windows evtl. „Der Computer wurde geschützt“ → „Weitere Informationen“ → „Trotzdem ausführen“.
