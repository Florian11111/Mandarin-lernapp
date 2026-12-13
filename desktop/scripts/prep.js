// Kopiert die Weboberfläche samt mitgelieferten Daten (web/) nach dist/
const fs = require('fs'), path = require('path');
const src = path.join(__dirname, '..', '..', 'web'), dst = path.join(__dirname, '..', 'dist');
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
console.log('dist/ aktualisiert');
