/* pdfview.js - Shows SkillPlayer PDFs with the bundled pdf.js (works offline).
   Chromium's own PDF viewer can't be scrolled from our code, so the controller
   couldn't move through a PDF. Here each page is drawn into the #pdf-viewer box,
   which scrolls like any other part of the page.

   window.pdfViewOpen(url)   show a PDF
   window.pdfViewClose()     hide it and free the pages
   window.pdfViewIsOpen()    true while a PDF is showing
   window.pdfViewScroll(dir) +1 / -1: move about two thirds of a screen down / up */
import * as pdfjsLib from '/static/vendor/pdfjs/pdf.min.js?v=4.10.38';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/static/vendor/pdfjs/pdf.worker.min.js?v=4.10.38';

const box = document.getElementById('pdf-viewer');
const MAX_PAGES = 60;
let loadToken = 0;
let doc = null;

function clear() {
    loadToken++;
    if (doc) { doc.destroy().catch(() => { }); doc = null; }
    box.innerHTML = '';
    box.scrollTop = 0;
}

async function open(url) {
    clear();
    const token = loadToken;
    box.style.display = 'block';
    box.innerHTML = '<div class="pdfv-msg">Loading… <i>/ Chargement…</i></div>';
    try {
        const task = pdfjsLib.getDocument({ url, isEvalSupported: false });
        const pdf = await task.promise;
        if (token !== loadToken) { pdf.destroy(); return; }
        doc = pdf;
        box.innerHTML = '';
        const width = Math.max(320, Math.min(1150, box.clientWidth - 24));
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        const count = Math.min(pdf.numPages, MAX_PAGES);
        for (let n = 1; n <= count; n++) {
            const page = await pdf.getPage(n);
            if (token !== loadToken) return;
            const base = page.getViewport({ scale: 1 });
            const vp = page.getViewport({ scale: (width / base.width) * ratio });
            const canvas = document.createElement('canvas');
            canvas.className = 'pdfv-page';
            canvas.width = Math.floor(vp.width);
            canvas.height = Math.floor(vp.height);
            canvas.style.width = width + 'px';
            box.appendChild(canvas);
            await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
            page.cleanup();
        }
        if (pdf.numPages > MAX_PAGES) {
            box.insertAdjacentHTML('beforeend',
                `<div class="pdfv-msg">Showing the first ${MAX_PAGES} pages <i>/ ${MAX_PAGES} premières pages</i></div>`);
        }
    } catch (err) {
        console.error('PDF load failed', err);
        if (token === loadToken) box.innerHTML = '<div class="pdfv-msg">This PDF could not be opened <i>/ Impossible d\'ouvrir ce PDF</i></div>';
    }
}

window.pdfViewOpen = open;
window.pdfViewClose = () => { clear(); box.style.display = 'none'; };
window.pdfViewIsOpen = () => box.style.display !== 'none';
window.pdfViewScroll = dir => box.scrollBy({ top: dir * box.clientHeight * 0.66, behavior: 'smooth' });
