// Copies the parts of pdf.js the app needs into src/pdfjs. Runs after npm install.
const fs = require('fs'), path = require('path');
const from = path.join(__dirname, '../node_modules/pdfjs-dist'), to = path.join(__dirname, '../src/pdfjs');
fs.mkdirSync(to, { recursive: true });
const copy = (a, b = path.basename(a), filter) => fs.cpSync(path.join(from, a), path.join(to, b), { recursive: true, filter });
copy('build/pdf.min.mjs'); copy('build/pdf.worker.min.mjs'); copy('LICENSE');
copy('cmaps'); copy('standard_fonts', 'fonts'); copy('wasm', 'wasm', (f) => !/quickjs/i.test(f));
