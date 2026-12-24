/**
 * MASA // PH Student Budget Vault — Drop-In Feature Module (masa-updates.js)
 * Loaded by index.html via:
 *   <script type="module" src="masa-updates.js"></script>
 *
 * Mobile App, Responsive Card & Auto-Sync Suite (v5):
 *   1. Pre-Compression Receipt Auto-OCR (lazy-loaded Tesseract.js v5):
 *      - New uploads in Receipt Vault & Sister-in-Law "+ Log Payback": scans the
 *        ORIGINAL full-resolution screenshot BEFORE compression and auto-fills
 *        Payment Channel, Payment Date, Day/Time badge, Reference #, and Amount.
 *      - Existing uploaded proofs: auto-scans on modal open when Ref # is empty,
 *        persists & syncs live to Firebase via window.__masaVaultApi without closing
 *        the modal, plus adds an "⚡ Auto-Scan Proofs" button on the Sister-in-Law card
 *        and an "⚡ Re-Scan" + "Show Raw OCR Text" drawer inside the Receipt Vault.
 *   2. Safe Top Bar / Timeline Compatibility:
 *      - Automatically detects if index.html already has #due-timeline-section and
 *        #btn-footer-vault so it never duplicates UI elements or overrides handlers.
 *
 * 60fps mobile-optimized: zero filter:blur repaints, lazy OCR load on demand only.
 */

(() => {
  if (window.__MASA_UPDATES_LOADED__) return;
  window.__MASA_UPDATES_LOADED__ = true;

  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

  let pendingReceiptTime = '';
  let ocrScriptPromise = null;
  let ocrWorkerPromise = null;
  let activeScanToken = 0;
  let bulkScanRunning = false;

  // -------------------------------------------------------------------------
  // UTILITIES
  // -------------------------------------------------------------------------
  function formatDayBadge(dateStr, timeStr = '') {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return timeStr || '';
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    if (Number.isNaN(dt.getTime())) return timeStr || '';
    const dayPart = `${DAY_NAMES[dt.getDay()]} · ${MONTH_NAMES[m - 1].toUpperCase()} ${d}`;
    return timeStr ? `${dayPart} · ${timeStr}` : dayPart;
  }

  function flashField(el) {
    if (!el) return;
    el.classList.add('masa-ocr-flash');
    setTimeout(() => el.classList.remove('masa-ocr-flash'), 1200);
  }

  function injectStyles() {
    if (document.getElementById('masa-updates-styles')) return;
    const style = document.createElement('style');
    style.id = 'masa-updates-styles';
    style.textContent = `
      .masa-ocr-flash {
        border-color: #39FF14 !important;
        box-shadow: 0 0 0 2px rgba(57, 255, 20, 0.45), 0 0 14px rgba(57, 255, 20, 0.3) !important;
      }
    `;
    document.head.appendChild(style);
  }

  // -------------------------------------------------------------------------
  // TOP BAR FALLBACK (Only runs if older index.html still has #btn-open-vault)
  // -------------------------------------------------------------------------
  function ensureTopBarClean() {
    const legacyVaultBtn = document.getElementById('btn-open-vault');
    if (legacyVaultBtn) {
      legacyVaultBtn.classList.add('hidden');
      legacyVaultBtn.setAttribute('aria-hidden', 'true');
      legacyVaultBtn.setAttribute('tabindex', '-1');
    }
    if (!document.getElementById('btn-footer-vault')) {
      const cloudPill = document.getElementById('top-right-cloud-pill');
      if (cloudPill && !cloudPill.dataset.masaVaultWired) {
        cloudPill.dataset.masaVaultWired = '1';
        cloudPill.addEventListener(
          'click',
          (e) => {
            e.preventDefault();
            e.stopImmediatePropagation();
            if (legacyVaultBtn) legacyVaultBtn.click();
            else document.getElementById('modal-vault')?.classList.remove('hidden');
          },
          true
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // RECEIPT MODAL & SISTER-IN-LAW OCR UI ENHANCEMENTS
  // -------------------------------------------------------------------------
  function setupReceiptOcrUI() {
    const dateInput = document.getElementById('receipt-date');
    if (dateInput && !document.getElementById('masa-receipt-day-badge')) {
      const parent = dateInput.parentElement;
      const lbl = parent?.querySelector('label');
      if (lbl) {
        const row = document.createElement('div');
        row.className = 'flex items-center justify-between gap-1 mb-1';
        lbl.classList.remove('mb-1');
        const badge = document.createElement('span');
        badge.id = 'masa-receipt-day-badge';
        badge.className = 'text-[10px] font-mono text-slime truncate';
        parent.insertBefore(row, lbl);
        row.appendChild(lbl);
        row.appendChild(badge);
      }
      dateInput.addEventListener('change', () => {
        updateReceiptDayBadge(dateInput.value, pendingReceiptTime);
      });
    }

    const previewWrap = document.getElementById('receipt-preview-wrap');
    if (previewWrap && !document.getElementById('masa-ocr-status')) {
      const statusBox = document.createElement('div');
      statusBox.id = 'masa-ocr-status';
      statusBox.className =
        'hidden rounded-lg bg-obsidian border border-slime/30 px-3 py-2 text-[11px] text-slime flex items-center justify-between gap-2';
      statusBox.innerHTML = '<span id="masa-ocr-status-text">⚡ Scanning receipt...</span>';

      const debugWrap = document.createElement('details');
      debugWrap.id = 'masa-ocr-debug-wrap';
      debugWrap.className = 'hidden text-[10px] text-ash';
      debugWrap.innerHTML =
        '<summary class="cursor-pointer hover:text-slime select-none">Show Raw OCR Text</summary>' +
        '<pre id="masa-ocr-debug" class="mt-1.5 p-2 rounded bg-obsidian border border-slime/15 whitespace-pre-wrap break-all font-mono text-[10px] text-ash max-h-28 overflow-y-auto"></pre>';

      previewWrap.parentElement.insertBefore(statusBox, previewWrap);
      previewWrap.parentElement.insertBefore(debugWrap, previewWrap);
    }

    const dlBtn = document.getElementById('btn-download-receipt-img');
    if (dlBtn && !document.getElementById('btn-masa-rescan')) {
      const rescanBtn = document.createElement('button');
      rescanBtn.id = 'btn-masa-rescan';
      rescanBtn.type = 'button';
      rescanBtn.className =
        'px-2.5 py-1 rounded bg-slime/15 hover:bg-slime/25 border border-slime/40 text-[11px] font-semibold text-slime transition';
      rescanBtn.textContent = '⚡ Re-Scan';
      dlBtn.insertAdjacentElement('afterend', rescanBtn);

      rescanBtn.addEventListener('click', () => {
        const imgSrc = document.getElementById('receipt-preview-img')?.getAttribute('src') || '';
        if (!imgSrc || !imgSrc.startsWith('data:image')) return;
        scanAndFillReceiptModal(imgSrc, { isExistingCompressed: true, autoSave: true });
      });
    }

    // Add 1-click "⚡ Auto-Scan Proofs" button on the Sister-in-Law Payback card
    const copySilBtn = document.getElementById('btn-copy-sil');
    if (copySilBtn && !document.getElementById('btn-masa-scan-all-proofs')) {
      const scanAllBtn = document.createElement('button');
      scanAllBtn.id = 'btn-masa-scan-all-proofs';
      scanAllBtn.type = 'button';
      scanAllBtn.className =
        'px-3 py-1.5 rounded-lg bg-void hover:bg-surface border border-slime/35 hover:border-slime text-xs font-semibold text-slime transition';
      scanAllBtn.textContent = '⚡ Auto-Scan Proofs';
      copySilBtn.insertAdjacentElement('beforebegin', scanAllBtn);
      scanAllBtn.addEventListener('click', runBulkProofScan);
    }
  }

  function updateReceiptDayBadge(dateStr, timeStr = '') {
    const badge = document.getElementById('masa-receipt-day-badge');
    if (badge) badge.textContent = formatDayBadge(dateStr, timeStr);
    const dateInput = document.getElementById('receipt-date');
    if (dateInput) dateInput.dataset.paidTime = timeStr || '';
  }

  function setOcrStatus(text, tone = 'slime') {
    const box = document.getElementById('masa-ocr-status');
    const lbl = document.getElementById('masa-ocr-status-text');
    if (!box || !lbl) return;
    if (!text) {
      box.classList.add('hidden');
      return;
    }
    lbl.textContent = text;
    box.classList.remove('hidden', 'border-slime/30', 'text-slime', 'border-acid/45', 'text-acid');
    if (tone === 'acid') {
      box.classList.add('border-acid/45', 'text-acid');
    } else {
      box.classList.add('border-slime/30', 'text-slime');
    }
  }

  // -------------------------------------------------------------------------
  // LAZY TESSERACT.JS v5 OCR ENGINE + MULTI-PASS PREPROCESSOR
  // -------------------------------------------------------------------------
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (ocrScriptPromise) return ocrScriptPromise;
    ocrScriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      s.async = true;
      s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('Tesseract missing')));
      s.onerror = () => reject(new Error('Could not load Tesseract.js'));
      document.head.appendChild(s);
    });
    return ocrScriptPromise;
  }

  async function getOcrWorker() {
    if (ocrWorkerPromise) return ocrWorkerPromise;
    ocrWorkerPromise = (async () => {
      const T = await loadTesseract();
      return await T.createWorker('eng', 1, { workerBlobURL: true });
    })();
    return ocrWorkerPromise;
  }

  function loadImageFromSource(source) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Invalid image'));
      if (typeof source === 'string') {
        img.src = source;
      } else {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('File read failed'));
        reader.onload = (ev) => {
          img.src = String(ev.target?.result || '');
        };
        reader.readAsDataURL(source);
      }
    });
  }

  function preprocessForOcr(img, pass = 1) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const isTall = ih / Math.max(1, iw) > 1.45;

    let sx = 0, sw = iw, sy = 0, sh = ih;
    if (pass === 1 && isTall) {
      sy = Math.round(ih * 0.08);
      sh = Math.round(ih * 0.80);
    } else if (pass === 2) {
      sx = Math.round(iw * 0.03);
      sw = Math.round(iw * 0.94);
      sy = isTall ? Math.round(ih * 0.14) : 0;
      sh = isTall ? Math.round(ih * 0.66) : ih;
    } else if (pass === 3) {
      // Tight zoom on the central Amount / Date & Time / Reference Number area
      sx = Math.round(iw * 0.02);
      sw = Math.round(iw * 0.96);
      sy = isTall ? Math.round(ih * 0.28) : Math.round(ih * 0.18);
      sh = isTall ? Math.round(ih * 0.46) : Math.round(ih * 0.66);
    }

    const minTargetW = pass === 3 ? 1600 : pass === 2 ? 1400 : 1200;
    const maxTargetW = 1900;
    const scale = Math.min(maxTargetW / Math.max(1, sw), Math.max(1.5, minTargetW / Math.max(1, sw)));
    const cw = Math.max(1, Math.round(sw * scale));
    const ch = Math.max(1, Math.round(sh * scale));

    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, cw, ch);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);

    const imgData = ctx.getImageData(0, 0, cw, ch);
    const d = imgData.data;
    const gray = new Uint8Array(cw * ch);
    let minL = 255;
    let maxL = 0;

    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      const l = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      gray[p] = l;
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }

    const span = Math.max(1, maxL - minL);
    if (pass === 1) {
      for (let i = 0, p = 0; i < d.length; i += 4, p++) {
        const v = Math.min(255, Math.max(0, Math.round(((gray[p] - minL) / span) * 255)));
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    } else {
      // Otsu adaptive threshold
      const hist = new Uint32Array(256);
      for (let p = 0; p < gray.length; p++) {
        const v = Math.min(255, Math.max(0, Math.round(((gray[p] - minL) / span) * 255)));
        gray[p] = v;
        hist[v]++;
      }
      let sum = 0;
      for (let t = 0; t < 256; t++) sum += t * hist[t];
      let sumB = 0, wB = 0, maxVar = 0, thresh = 175;
      const total = gray.length;
      for (let t = 0; t < 256; t++) {
        wB += hist[t];
        if (!wB) continue;
        const wF = total - wB;
        if (!wF) break;
        sumB += t * hist[t];
        const mB = sumB / wB;
        const mF = (sum - sumB) / wF;
        const between = wB * wF * (mB - mF) * (mB - mF);
        if (between > maxVar) {
          maxVar = between;
          thresh = t;
        }
      }
      const cut = Math.min(220, Math.max(110, pass === 3 ? thresh + 12 : thresh));
      for (let i = 0, p = 0; i < d.length; i += 4, p++) {
        const v = gray[p] > cut ? 255 : 0;
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    }

    ctx.putImageData(imgData, 0, 0);
    return canvas;
  }

  function normalizeOcrDigits(str) {
    return String(str || '')
      .replace(/[OoQq]/g, '0')
      .replace(/[Il|!]/g, '1')
      .replace(/[Ss]/g, '5')
      .replace(/B/g, '8')
      .replace(/Z/g, '2')
      .replace(/G/g, '6');
  }

  function parseReceiptText(rawText) {
    const text = String(rawText || '').replace(/\r/g, '\n');
    const lower = text.toLowerCase();
    const res = { channel: '', paidDate: '', paidTime: '', refNo: '', amount: 0 };

    // 1. Payment Channel
    if (lower.includes('instapay')) res.channel = 'GCash InstaPay';
    else if (lower.includes('maya') || lower.includes('paymaya')) res.channel = 'Maya';
    else if (/(bdo|bpi|unionbank|metrobank|seabank|gotyme|landbank|pnb|rcbc)/.test(lower)) res.channel = 'Bank Transfer';
    else if (
      lower.includes('gcash') ||
      lower.includes('transfer from') ||
      lower.includes('express send') ||
      lower.includes('send money') ||
      lower.includes('transaction details')
    ) {
      res.channel = 'GCash Express Send';
    }

    // 2. Date
    const monthMap = {
      jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
      jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
    };
    const dateText = text.replace(/\bN0v\b/gi, 'Nov').replace(/\b0ct\b/gi, 'Oct');

    let m = dateText.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s.,-]+(\d{1,2})[\s,.-]+(20\d{2})\b/i);
    if (m) {
      const mo = monthMap[m[1].slice(0, 3).toLowerCase()];
      const dy = Number(m[2]);
      if (mo && dy >= 1 && dy <= 31) {
        res.paidDate = `${m[3]}-${String(mo).padStart(2, '0')}-${String(dy).padStart(2, '0')}`;
      }
    }
    if (!res.paidDate) {
      m = dateText.match(/\b(\d{1,2})[\s.,-]+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,.-]+(20\d{2})\b/i);
      if (m) {
        const dy = Number(m[1]);
        const mo = monthMap[m[2].slice(0, 3).toLowerCase()];
        if (mo && dy >= 1 && dy <= 31) {
          res.paidDate = `${m[3]}-${String(mo).padStart(2, '0')}-${String(dy).padStart(2, '0')}`;
        }
      }
    }
    if (!res.paidDate) {
      m = dateText.match(/\b(20\d{2})[-\/.](\d{1,2})[-\/.](\d{1,2})\b/);
      if (m) {
        res.paidDate = `${m[1]}-${String(Number(m[2])).padStart(2, '0')}-${String(Number(m[3])).padStart(2, '0')}`;
      }
    }
    if (!res.paidDate) {
      m = dateText.match(/\b(\d{1,2})[-\/.](\d{1,2})[-\/.](20\d{2})\b/);
      if (m) {
        const a = Number(m[1]), b = Number(m[2]);
        const mo = a > 12 ? b : a;
        const dy = a > 12 ? a : b;
        if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
          res.paidDate = `${m[3]}-${String(mo).padStart(2, '0')}-${String(dy).padStart(2, '0')}`;
        }
      }
    }

    // 3. Time
    const tm = text.match(/\b(\d{1,2}:\d{2}\s*(?:AM|PM))\b/i);
    if (tm) res.paidTime = tm[1].replace(/\s+/g, ' ').toUpperCase();

    // 4. Blacklist PH mobile numbers so we never grab them as Ref #
    const phoneSet = new Set();
    (normalizeOcrDigits(text).match(/\b(?:09\d{9}|639\d{9})\b/g) || []).forEach((p) => phoneSet.add(p));

    function cleanRef(rawChunk) {
      const withoutIcon = String(rawChunk || '')
        .trim()
        .replace(/\s+[A-Za-z0-9\[\]\(\)©®@■□oO0]{1,2}$/, '');
      const digits = normalizeOcrDigits(withoutIcon).replace(/\D/g, '');
      if (digits.length < 8 || digits.length > 20) return '';
      if (phoneSet.has(digits) || /^09\d{9}$/.test(digits) || /^639\d{9}$/.test(digits)) return '';
      if ((res.channel.startsWith('GCash') || lower.includes('transfer from')) && digits.length === 14 && /[08]$/.test(digits)) {
        return digits.slice(0, 13);
      }
      return digits;
    }

    const refMatch = text.match(/(?:reference\s*(?:number|no\.?|#)?|ref\.?\s*(?:number|no\.?|#)?)\s*[:\-]?\s*([^\n]{6,34})/i);
    if (refMatch) {
      const picked = cleanRef(refMatch[1]);
      if (picked) res.refNo = picked;
    }

    if (!res.refNo) {
      const lines = text.split('\n');
      for (const line of lines) {
        if (/transfer\s+from|^\s*to\s+09/i.test(line)) continue;
        const chunks = line.match(/[A-Za-z0-9][A-Za-z0-9\s\-]{8,22}/g) || [];
        for (const ch of chunks) {
          const cand = cleanRef(ch);
          if (cand && cand.length >= 9 && cand.length <= 16) {
            res.refNo = cand;
            break;
          }
        }
        if (res.refNo) break;
      }
    }

    // 5. Amount
    const amtMatch = text.match(/(?:amount|total)[^\d-]{0,16}-?\s*(?:₱|php|p)?\s*([\d,]+(?:\.\d{2})?)/i);
    if (amtMatch) {
      const val = Math.round(Number(amtMatch[1].replace(/,/g, '')));
      if (val > 0 && val < 10000000) res.amount = val;
    }

    return res;
  }

  async function runMultiPassOcr(source, isExistingCompressed = false) {
    const img = await loadImageFromSource(source);
    const worker = await getOcrWorker();

    const merged = { channel: '', paidDate: '', paidTime: '', refNo: '', amount: 0, rawText: '' };
    const passes = isExistingCompressed ? [1, 2, 3] : [1, 2];
    const logs = [];

    for (const p of passes) {
      const canvas = preprocessForOcr(img, p);
      const out = await worker.recognize(canvas);
      const txt = out?.data?.text || '';
      logs.push(`--- PASS ${p} ---\n${txt.trim()}`);
      const parsed = parseReceiptText(txt);
      if (!merged.channel && parsed.channel) merged.channel = parsed.channel;
      if (!merged.paidDate && parsed.paidDate) merged.paidDate = parsed.paidDate;
      if (!merged.paidTime && parsed.paidTime) merged.paidTime = parsed.paidTime;
      if (!merged.refNo && parsed.refNo) merged.refNo = parsed.refNo;
      if (!merged.amount && parsed.amount) merged.amount = parsed.amount;
      if (merged.refNo && merged.paidDate) break;
    }

    merged.rawText = logs.join('\n\n');
    return merged;
  }

  async function scanAndFillReceiptModal(source, opts = {}) {
    const { isExistingCompressed = false, autoSave = false } = opts;
    const token = ++activeScanToken;
    const modal = document.getElementById('modal-receipt');
    const targetType = document.getElementById('receipt-target-type')?.value || 'expense';
    const expIdAtStart = document.getElementById('receipt-exp-id')?.value || '';

    setOcrStatus('⚡ Scanning receipt for Date, Day & Reference #...');
    try {
      const ocr = await runMultiPassOcr(source, isExistingCompressed);

      if (
        token !== activeScanToken ||
        modal?.classList.contains('hidden') ||
        (document.getElementById('receipt-exp-id')?.value || '') !== expIdAtStart
      ) {
        return;
      }

      const debugWrap = document.getElementById('masa-ocr-debug-wrap');
      const debugPre = document.getElementById('masa-ocr-debug');
      if (debugWrap && debugPre && ocr.rawText) {
        debugPre.textContent = ocr.rawText;
        debugWrap.classList.remove('hidden');
      }

      const filled = [];
      const chanEl = document.getElementById('receipt-channel');
      const dateEl = document.getElementById('receipt-date');
      const refEl = document.getElementById('receipt-ref');

      if (ocr.channel && chanEl) {
        chanEl.value = ocr.channel;
        flashField(chanEl);
        filled.push('Channel');
      }
      if (ocr.paidDate && dateEl) {
        dateEl.value = ocr.paidDate;
        flashField(dateEl);
        filled.push('Date');
      }
      if (ocr.paidTime) {
        pendingReceiptTime = ocr.paidTime;
        filled.push('Time');
      }
      if (ocr.refNo && refEl) {
        refEl.value = ocr.refNo;
        flashField(refEl);
        filled.push('Ref #');
      }

      const finalDate = dateEl?.value || '';
      updateReceiptDayBadge(finalDate, pendingReceiptTime);

      const subEl = document.getElementById('modal-receipt-sub');
      if (subEl && finalDate) {
        const prefix = subEl.textContent.split('•')[0].trim();
        subEl.textContent = `${prefix} • ${formatDayBadge(finalDate, pendingReceiptTime)}`;
      }

      if (filled.length > 0) {
        const api = window.__masaVaultApi;
        if (autoSave && api && expIdAtStart && (ocr.refNo || ocr.paidDate)) {
          const patch = {
            channel: chanEl?.value || 'GCash InstaPay',
            paidDate: finalDate,
            paidTime: pendingReceiptTime || '',
            refNo: refEl?.value.trim() || '',
            notes: document.getElementById('receipt-notes')?.value.trim() || '',
          };
          api.updateReceiptFields(
            targetType,
            expIdAtStart,
            patch,
            `Auto-scanned receipt${patch.refNo ? ` (Ref #${patch.refNo})` : ''}`
          );
          setOcrStatus(`✓ Auto-extracted & synced: ${filled.join(', ')}`, 'slime');
        } else {
          setOcrStatus(`✓ Auto-filled: ${filled.join(', ')} — click Save Receipt to sync.`, 'slime');
        }
      } else if (isExistingCompressed) {
        setOcrStatus(
          'Old compressed proof is too blurry for OCR — tap 📷 Upload Photo with the original screenshot once to auto-fill.',
          'acid'
        );
      } else {
        setOcrStatus(
          'Could not detect Ref # or Date automatically — check "Show Raw OCR Text" or enter manually.',
          'acid'
        );
      }
    } catch (err) {
      console.warn('MASA OCR scan error:', err);
      setOcrStatus('Auto-scan unavailable right now — enter details manually.', 'acid');
    }
  }

  async function runBulkProofScan() {
    if (bulkScanRunning) return;
    const api = window.__masaVaultApi;
    if (!api) return;

    const st = api.getState();
    const queue = [];

    (st.sisterInLaw?.payments || []).forEach((p) => {
      if (p.receipt?.imageData && (!p.receipt.refNo || !p.receipt.paidDate)) {
        queue.push({ targetType: 'sil', id: p.id, label: p.note || 'Payback', receipt: p.receipt });
      }
    });

    const activeM = (st.months || []).find((m) => m.id === st.activeMonth);
    (activeM?.expenses || []).forEach((e) => {
      if (e.receipt?.imageData && (!e.receipt.refNo || !e.receipt.paidDate)) {
        queue.push({ targetType: 'expense', id: e.id, label: e.name, receipt: e.receipt });
      }
    });

    if (!queue.length) {
      api.toast('All uploaded proofs already have their Date & Ref # filled ✓');
      return;
    }

    bulkScanRunning = true;
    const btn = document.getElementById('btn-masa-scan-all-proofs');
    if (btn) btn.textContent = `⚡ Scanning 0/${queue.length}...`;

    let updatedCount = 0;
    let blurryCount = 0;

    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      if (btn) btn.textContent = `⚡ Scanning ${i + 1}/${queue.length}...`;
      try {
        const ocr = await runMultiPassOcr(item.receipt.imageData, true);
        const patch = {};
        if (ocr.channel && !item.receipt.channel) patch.channel = ocr.channel;
        if (ocr.paidDate && !item.receipt.paidDate) patch.paidDate = ocr.paidDate;
        if (ocr.paidTime && !item.receipt.paidTime) patch.paidTime = ocr.paidTime;
        if (ocr.refNo && !item.receipt.refNo) patch.refNo = ocr.refNo;

        if (Object.keys(patch).length > 0) {
          api.updateReceiptFields(
            item.targetType,
            item.id,
            patch,
            `Auto-scanned "${item.label}"${patch.refNo ? ` (Ref #${patch.refNo})` : ''}`
          );
          updatedCount++;
        } else {
          blurryCount++;
        }
      } catch (_) {
        blurryCount++;
      }
    }

    bulkScanRunning = false;
    if (btn) btn.textContent = '⚡ Auto-Scan Proofs';

    if (updatedCount > 0) {
      api.toast(`Auto-updated ${updatedCount} proof(s) & synced live!`);
    } else if (blurryCount > 0) {
      api.toast('Old compressed proof(s) were too blurry — re-upload original screenshot once to auto-fill.');
    }
  }

  function setupReceiptCaptureHooks() {
    // Capture-phase intercept: grabs the ORIGINAL full-res File BEFORE index.html compresses or clears input.value
    document.addEventListener(
      'change',
      (e) => {
        const target = e.target;
        if (!target || target.tagName !== 'INPUT' || target.type !== 'file') return;
        const file = target.files?.[0];
        if (!file) return;

        if (target.id === 'receipt-file-input') {
          setTimeout(() => {
            scanAndFillReceiptModal(file, { isExistingCompressed: false, autoSave: false });
          }, 60);
        } else if (target.id === 'sil-inline-file') {
          const statusEl = document.getElementById('sil-inline-img-status');
          if (statusEl) statusEl.textContent = '⚡ Scanning receipt...';
          runMultiPassOcr(file, false)
            .then((ocr) => {
              const amtEl = document.getElementById('sil-amount');
              const dateEl = document.getElementById('sil-date');
              const refEl = document.getElementById('sil-inline-ref');
              const noteEl = document.getElementById('sil-note');
              if (ocr.amount && amtEl && !amtEl.value) {
                amtEl.value = ocr.amount;
                flashField(amtEl);
              }
              if (ocr.paidDate && dateEl) {
                dateEl.value = ocr.paidDate;
                flashField(dateEl);
              }
              if (ocr.refNo && refEl) {
                refEl.value = ocr.refNo;
                flashField(refEl);
              }
              if (ocr.channel && noteEl && !noteEl.value) {
                noteEl.value = ocr.channel;
                flashField(noteEl);
              }
              if (statusEl) {
                statusEl.textContent = ocr.refNo
                  ? `✓ Scanned Ref #${ocr.refNo}`
                  : ocr.paidDate
                  ? `✓ Scanned ${ocr.paidDate}`
                  : 'Screenshot attached ✓';
              }
            })
            .catch(() => {
              if (statusEl) statusEl.textContent = 'Screenshot attached ✓';
            });
        }
      },
      true
    );

    // Watch #modal-receipt opening: display saved Day/Time badge & auto-scan existing proofs missing Ref #
    const modal = document.getElementById('modal-receipt');
    if (modal && !modal.dataset.masaOcrObserved) {
      modal.dataset.masaOcrObserved = '1';
      let wasHidden = modal.classList.contains('hidden');

      new MutationObserver(() => {
        const isHidden = modal.classList.contains('hidden');
        if (wasHidden && !isHidden) {
          const targetType = document.getElementById('receipt-target-type')?.value || 'expense';
          const id = document.getElementById('receipt-exp-id')?.value || '';
          const savedReceipt = window.__masaVaultApi?.getReceipt(targetType, id);
          pendingReceiptTime = savedReceipt?.paidTime || '';

          setOcrStatus('');
          document.getElementById('masa-ocr-debug-wrap')?.classList.add('hidden');
          const dateVal = document.getElementById('receipt-date')?.value || '';
          updateReceiptDayBadge(dateVal, pendingReceiptTime);

          const refVal = (document.getElementById('receipt-ref')?.value || '').trim();
          const imgSrc = document.getElementById('receipt-preview-img')?.getAttribute('src') || '';
          if (!refVal && imgSrc && imgSrc.startsWith('data:image')) {
            scanAndFillReceiptModal(imgSrc, { isExistingCompressed: true, autoSave: true });
          }
        } else if (!wasHidden && isHidden) {
          activeScanToken++;
        }
        wasHidden = isHidden;
      }).observe(modal, { attributes: true, attributeFilter: ['class'] });
    }
  }


  // -------------------------------------------------------------------------
  // 4. ANDROID PWA INSTALL, SERVICE WORKER, SHARE-FROM-GCASH & STEALTH MODE
  // -------------------------------------------------------------------------
  const STEALTH_KEY = 'masa_stealth_privacy_v1';
  const SHARE_CACHE_NAME = 'masa-shared-receipt-v1';
  let deferredInstallPrompt = null;
  let pendingSharedFile = null;

  function ensurePwaHeadTags() {
    if (!document.querySelector('link[rel="manifest"]')) {
      const link = document.createElement('link');
      link.rel = 'manifest';
      link.href = './manifest.json';
      document.head.appendChild(link);
    }
    if (!document.querySelector('meta[name="theme-color"]')) {
      const meta = document.createElement('meta');
      meta.name = 'theme-color';
      meta.content = '#040504';
      document.head.appendChild(meta);
    }
    if (!document.querySelector('link[rel="icon"]')) {
      const icon = document.createElement('link');
      icon.rel = 'icon';
      icon.type = 'image/png';
      icon.href = './icon-192.png';
      document.head.appendChild(icon);
    }
    if (!document.querySelector('link[rel="apple-touch-icon"]')) {
      const apple = document.createElement('link');
      apple.rel = 'apple-touch-icon';
      apple.href = './icon-192.png';
      document.head.appendChild(apple);
    }
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      return;
    }
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((err) => {
      console.warn('MASA SW registration skipped:', err);
    });
  }

  function isRunningStandalone() {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true
    );
  }

  function setupInstallButton() {
    if (isRunningStandalone()) return;

    const createOrShowInstallBtn = () => {
      let btn = document.getElementById('btn-masa-install-app');
      if (!btn) {
        const lockBtn = document.getElementById('btn-header-lock');
        if (!lockBtn || !lockBtn.parentElement) return;
        btn = document.createElement('button');
        btn.id = 'btn-masa-install-app';
        btn.type = 'button';
        btn.className =
          'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slime/15 hover:bg-slime/25 border border-slime/55 text-slime text-xs font-semibold transition slime-glow-sm';
        btn.innerHTML = '<span>📲</span><span>Install App</span>';
        lockBtn.insertAdjacentElement('afterend', btn);

        btn.addEventListener('click', async () => {
          if (!deferredInstallPrompt) return;
          deferredInstallPrompt.prompt();
          try {
            const choice = await deferredInstallPrompt.userChoice;
            if (choice?.outcome === 'accepted') {
              btn.classList.add('hidden');
              window.__masaVaultApi?.toast('Installing MASA Vault to your home screen!');
            }
          } catch (_) {}
          deferredInstallPrompt = null;
        });
      }
      btn.classList.remove('hidden');
    };

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      createOrShowInstallBtn();
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      document.getElementById('btn-masa-install-app')?.classList.add('hidden');
      window.__masaVaultApi?.toast('MASA Vault installed on your device!');
    });
  }

  // Inject a shared File directly into an <input type="file"> so existing compression + OCR hooks run cleanly
  function dispatchFileToInput(inputEl, file) {
    if (!inputEl || !file) return false;
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      inputEl.files = dt.files;
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch (err) {
      console.warn('Could not attach shared file to input:', err);
      return false;
    }
  }

  function renderSharedReceiptDrawer(file) {
    if (!file) return;
    document.getElementById('masa-shared-drawer')?.remove();

    const st = window.__masaVaultApi?.getState();
    const activeM = st?.months?.find((m) => m.id === st.activeMonth);
    const expenses = activeM?.expenses || [];

    const optionsHtml = expenses
      .map((e) => {
        const safeName = String(e.name || 'Expense')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        const tag = e.status === 'paid' ? 'Paid' : 'Pending';
        return `<option value="${e.id}">${safeName} (${tag})</option>`;
      })
      .join('');

    const drawer = document.createElement('div');
    drawer.id = 'masa-shared-drawer';
    drawer.className =
      'fixed bottom-4 inset-x-3 sm:left-auto sm:right-5 sm:w-[390px] z-[80] rounded-xl bg-obsidian border border-slime/55 p-4 shadow-2xl slime-glow space-y-3';
    drawer.innerHTML = `
      <div class="flex items-start justify-between gap-2">
        <div>
          <div class="text-[10px] font-tour uppercase tracking-widest text-slime">📲 Shared From Android</div>
          <div class="text-xs font-semibold text-stark mt-0.5">GCash / Receipt Screenshot Ready</div>
        </div>
        <button id="btn-close-shared-drawer" type="button" class="text-ash hover:text-stark text-lg leading-none">&times;</button>
      </div>
      <div class="space-y-2">
        <div class="flex items-center gap-2">
          <select id="masa-shared-exp-select" class="flex-1 min-w-0 px-2.5 py-2 rounded-lg bg-void border border-slime/25 text-xs text-stark focus:outline-none focus:border-slime">
            ${optionsHtml || '<option value="">No expenses in active month</option>'}
          </select>
          <button id="btn-shared-to-expense" type="button" class="px-3 py-2 rounded-lg bg-slime hover:bg-slimeMid text-void text-xs font-bold whitespace-nowrap transition">
            Attach Bill
          </button>
        </div>
        <button id="btn-shared-to-sil" type="button" class="w-full py-2 rounded-lg bg-void hover:bg-surface border border-slime/35 text-xs font-semibold text-slime transition">
          + Log as Sister-in-Law Payback (Auto-OCR)
        </button>
      </div>
    `;

    document.body.appendChild(drawer);

    const closeDrawer = () => {
      drawer.remove();
      pendingSharedFile = null;
    };

    document.getElementById('btn-close-shared-drawer')?.addEventListener('click', closeDrawer);

    document.getElementById('btn-shared-to-expense')?.addEventListener('click', () => {
      const selId = document.getElementById('masa-shared-exp-select')?.value;
      if (!selId) return;
      const fileToUse = file;
      closeDrawer();

      if (window.innerWidth < 768) setMobileTab('ledger', false);
      // If expense is currently pending, flip it to Paid so its Receipt button exists, then open Receipt Vault
      let receiptBtn = document.querySelector(`#expense-tbody [data-open-receipt="${CSS.escape(selId)}"]`);
      if (!receiptBtn) {
        const toggleBtn = document.querySelector(`#expense-tbody [data-toggle-status="${CSS.escape(selId)}"]`);
        if (toggleBtn) toggleBtn.click();
      }
      setTimeout(() => {
        receiptBtn = document.querySelector(`#expense-tbody [data-open-receipt="${CSS.escape(selId)}"]`);
        if (receiptBtn) {
          receiptBtn.click();
          setTimeout(() => {
            const fileInput = document.getElementById('receipt-file-input');
            dispatchFileToInput(fileInput, fileToUse);
          }, 90);
        }
      }, 90);
    });

    document.getElementById('btn-shared-to-sil')?.addEventListener('click', () => {
      const fileToUse = file;
      closeDrawer();
      if (window.innerWidth < 768) setMobileTab('payback', false);
      const silForm = document.getElementById('form-sil-payback');
      if (silForm?.classList.contains('hidden')) {
        document.getElementById('btn-toggle-sil-form')?.click();
      }
      silForm?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => {
        const silFileInput = document.getElementById('sil-inline-file');
        dispatchFileToInput(silFileInput, fileToUse);
      }, 120);
    });
  }

  async function checkIncomingSharedReceipt() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('shared_receipt') !== '1' || !('caches' in window)) return;

    // Clean ?shared_receipt=1 from URL while preserving any #sync=... hash
    try {
      const cleanUrl = window.location.pathname + (window.location.hash || '');
      history.replaceState(null, '', cleanUrl);
    } catch (_) {}

    try {
      const cache = await caches.open(SHARE_CACHE_NAME);
      const res = await cache.match('./__shared_receipt__');
      if (!res) return;
      const blob = await res.blob();
      const rawName = decodeURIComponent(res.headers.get('X-Shared-Filename') || 'shared-receipt.jpg');
      await cache.delete('./__shared_receipt__');

      pendingSharedFile = new File([blob], rawName, { type: blob.type || 'image/jpeg' });

      const appMain = document.getElementById('app-main');
      if (appMain && !appMain.classList.contains('hidden')) {
        renderSharedReceiptDrawer(pendingSharedFile);
      } else if (appMain) {
        // Wait until user unlocks the 4-digit PIN screen
        const obs = new MutationObserver(() => {
          if (!appMain.classList.contains('hidden') && pendingSharedFile) {
            obs.disconnect();
            setTimeout(() => renderSharedReceiptDrawer(pendingSharedFile), 200);
          }
        });
        obs.observe(appMain, { attributes: true, attributeFilter: ['class'] });
      }
    } catch (err) {
      console.warn('Could not read shared receipt:', err);
    }
  }

  function setupStealthPrivacyMode() {
    // Pure CSS zero-blur stealth masking (60fps mobile safe)
    const styleEl = document.getElementById('masa-updates-styles');
    if (styleEl && !styleEl.textContent.includes('masa-stealth-on')) {
      styleEl.textContent += `
        body.masa-stealth-on #kpi-funds,
        body.masa-stealth-on #kpi-budget,
        body.masa-stealth-on #kpi-unpaid,
        body.masa-stealth-on #kpi-balance,
        body.masa-stealth-on #pp-carryover-in,
        body.masa-stealth-on #pp-transfers-logged,
        body.masa-stealth-on #pp-unpaid-summary,
        body.masa-stealth-on #pp-carryover-out,
        body.masa-stealth-on #sil-total-given,
        body.masa-stealth-on #sil-target-display,
        body.masa-stealth-on #sil-remaining-label,
        body.masa-stealth-on #inspector-day-total,
        body.masa-stealth-on #expense-tbody td.tabular-nums,
        body.masa-stealth-on #transfers-list .tabular-nums,
        body.masa-stealth-on #sil-history-list .tabular-nums {
          color: transparent !important;
          text-shadow: 0 0 10px rgba(57, 255, 20, 0.55) !important;
          user-select: none;
        }
      `;
    }

    const clockEl = document.getElementById('live-clock');
    const clockPill = clockEl?.parentElement;
    if (!clockPill || document.getElementById('btn-masa-stealth')) return;

    const btn = document.createElement('button');
    btn.id = 'btn-masa-stealth';
    btn.type = 'button';
    btn.title = 'Toggle Stealth Privacy Mask (Hide Amounts)';
    btn.className =
      'ml-1 pl-2 border-l border-slime/25 text-ash hover:text-slime text-xs leading-none transition cursor-pointer';
    btn.textContent = '👁';
    clockPill.appendChild(btn);

    const applyStealth = (enabled) => {
      document.body.classList.toggle('masa-stealth-on', enabled);
      btn.textContent = enabled ? '🙈' : '👁';
      btn.classList.toggle('text-slime', enabled);
      btn.classList.toggle('text-ash', !enabled);
      try {
        localStorage.setItem(STEALTH_KEY, enabled ? '1' : '0');
      } catch (_) {}
    };

    try {
      applyStealth(localStorage.getItem(STEALTH_KEY) === '1');
    } catch (_) {}

    btn.addEventListener('click', () => {
      const next = !document.body.classList.contains('masa-stealth-on');
      applyStealth(next);
    });
  }


  // -------------------------------------------------------------------------
  // 5. THUMB-FRIENDLY MOBILE BOTTOM NAV BAR + FLOATING QUICK-ADD SHEET
  // -------------------------------------------------------------------------
  const MOBILE_TAB_KEY = 'masa_mobile_active_tab_v1';
  let activeMobileTab = 'home';

  function tagMainSectionsForMobileTabs() {
    const main = document.getElementById('app-main');
    if (!main) return;
    const sections = Array.from(main.children).filter((el) => el.tagName === 'SECTION');
    // Section layout in index.html:
    // [0] Month Tabs (always visible)
    // [1] KPI Cards -> home
    // [2] Partial Payments -> home
    // [3] Sister-in-Law Payback -> payback
    // [4] Due-Date Timeline (#due-timeline-section) -> ledger
    // [5] Expense Ledger -> ledger
    // [6] Charts Row 1 -> charts
    // [7] Charts Row 2 -> charts
    sections.forEach((sec, idx) => {
      if (idx === 0) {
        sec.dataset.masaTab = 'always';
      } else if (idx === 1 || idx === 2) {
        sec.dataset.masaTab = 'home';
      } else if (idx === 3) {
        sec.dataset.masaTab = 'payback';
      } else if (sec.id === 'due-timeline-section' || idx === 4 || idx === 5) {
        sec.dataset.masaTab = 'ledger';
      } else {
        sec.dataset.masaTab = 'charts';
      }
    });
  }

  function setMobileTab(tabName, scrollToTop = true) {
    const valid = ['home', 'ledger', 'payback', 'charts'];
    if (!valid.includes(tabName)) return;
    activeMobileTab = tabName;
    document.body.dataset.masaMobileTab = tabName;
    try {
      sessionStorage.setItem(MOBILE_TAB_KEY, tabName);
    } catch (_) {}

    document.querySelectorAll('#masa-mobile-nav [data-nav-tab]').forEach((btn) => {
      const isMatch = btn.getAttribute('data-nav-tab') === tabName;
      btn.classList.toggle('masa-nav-active', isMatch);
    });

    if (tabName === 'charts') {
      requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
      });
    }

    if (scrollToTop && window.innerWidth < 768) {
      const mainTop = document.getElementById('app-main')?.offsetTop || 0;
      if (window.scrollY > mainTop + 80) {
        window.scrollTo({ top: Math.max(0, mainTop - 8), behavior: 'smooth' });
      }
    }
  }

  function setupMobileBottomNav() {
    tagMainSectionsForMobileTabs();

    const styleEl = document.getElementById('masa-updates-styles');
    if (styleEl && !styleEl.textContent.includes('masa-mobile-nav')) {
      styleEl.textContent += `
        @media (max-width: 767px) {
          body.masa-nav-visible {
            padding-bottom: calc(78px + env(safe-area-inset-bottom, 0px));
          }
          body[data-masa-mobile-tab="home"] #app-main > section[data-masa-tab]:not([data-masa-tab="always"]):not([data-masa-tab="home"]),
          body[data-masa-mobile-tab="ledger"] #app-main > section[data-masa-tab]:not([data-masa-tab="always"]):not([data-masa-tab="ledger"]),
          body[data-masa-mobile-tab="payback"] #app-main > section[data-masa-tab]:not([data-masa-tab="always"]):not([data-masa-tab="payback"]),
          body[data-masa-mobile-tab="charts"] #app-main > section[data-masa-tab]:not([data-masa-tab="always"]):not([data-masa-tab="charts"]) {
            display: none !important;
          }
        }
        #masa-mobile-nav {
          background-color: rgba(8, 11, 8, 0.97);
          border-top: 1px solid rgba(57, 255, 20, 0.24);
          padding-bottom: env(safe-area-inset-bottom, 0px);
          box-shadow: 0 -6px 24px rgba(0, 0, 0, 0.72);
        }
        .masa-nav-btn {
          color: #9CA3AF;
          transition: color 0.14s ease, transform 0.1s ease;
        }
        .masa-nav-btn:active {
          transform: scale(0.92);
        }
        .masa-nav-btn.masa-nav-active {
          color: #39FF14;
        }
        .masa-nav-btn.masa-nav-active .masa-nav-pill {
          background: rgba(57, 255, 20, 0.14);
          border-color: rgba(57, 255, 20, 0.4);
        }
        #masa-mobile-fab {
          bottom: calc(74px + env(safe-area-inset-bottom, 0px));
          box-shadow: 0 6px 22px rgba(57, 255, 20, 0.42), 0 0 0 2px rgba(4, 5, 4, 0.9);
          transition: transform 0.14s ease;
        }
        #masa-mobile-fab:active {
          transform: scale(0.92);
        }
      `;
    }

    if (!document.getElementById('masa-mobile-nav')) {
      const nav = document.createElement('nav');
      nav.id = 'masa-mobile-nav';
      nav.setAttribute('aria-label', 'Mobile Navigation');
      nav.className = 'hidden md:hidden fixed bottom-0 inset-x-0 z-[55] select-none';
      nav.innerHTML = `
        <div class="grid grid-cols-5 h-16 max-w-lg mx-auto px-1">
          <button type="button" data-nav-tab="home" class="masa-nav-btn flex flex-col items-center justify-center gap-0.5">
            <span class="masa-nav-pill px-3 py-0.5 rounded-full border border-transparent text-base leading-none">🏠</span>
            <span class="text-[10px] font-tour uppercase tracking-wider">Home</span>
          </button>
          <button type="button" data-nav-tab="ledger" class="masa-nav-btn flex flex-col items-center justify-center gap-0.5">
            <span class="masa-nav-pill px-3 py-0.5 rounded-full border border-transparent text-base leading-none">📋</span>
            <span class="text-[10px] font-tour uppercase tracking-wider">Ledger</span>
          </button>
          <button type="button" data-nav-tab="payback" class="masa-nav-btn flex flex-col items-center justify-center gap-0.5">
            <span class="masa-nav-pill px-3 py-0.5 rounded-full border border-transparent text-base leading-none">🤝</span>
            <span class="text-[10px] font-tour uppercase tracking-wider">Payback</span>
          </button>
          <button type="button" id="btn-nav-gallery" class="masa-nav-btn flex flex-col items-center justify-center gap-0.5">
            <span class="masa-nav-pill px-3 py-0.5 rounded-full border border-transparent text-base leading-none">🧾</span>
            <span class="text-[10px] font-tour uppercase tracking-wider">Gallery</span>
          </button>
          <button type="button" data-nav-tab="charts" class="masa-nav-btn flex flex-col items-center justify-center gap-0.5">
            <span class="masa-nav-pill px-3 py-0.5 rounded-full border border-transparent text-base leading-none">📊</span>
            <span class="text-[10px] font-tour uppercase tracking-wider">Charts</span>
          </button>
        </div>
      `;
      document.body.appendChild(nav);

      nav.addEventListener('click', (e) => {
        const tabBtn = e.target.closest('[data-nav-tab]');
        if (tabBtn) {
          setMobileTab(tabBtn.getAttribute('data-nav-tab'), true);
          return;
        }
        if (e.target.closest('#btn-nav-gallery')) {
          openReceiptGalleryModal();
        }
      });
    }

    // Floating Quick-Add FAB + Action Sheet (Mobile only)
    if (!document.getElementById('masa-mobile-fab')) {
      const fab = document.createElement('button');
      fab.id = 'masa-mobile-fab';
      fab.type = 'button';
      fab.setAttribute('aria-label', 'Quick Add');
      fab.className =
        'hidden md:hidden fixed right-4 z-[56] w-12 h-12 rounded-full bg-slime text-void font-tour text-2xl font-bold flex items-center justify-center';
      fab.textContent = '+';
      document.body.appendChild(fab);

      const sheet = document.createElement('div');
      sheet.id = 'masa-quick-sheet';
      sheet.className = 'hidden fixed inset-0 z-[75] bg-black/75 flex items-end justify-center p-3';
      sheet.innerHTML = `
        <div class="w-full max-w-md rounded-2xl bg-obsidian border border-slime/40 p-4 space-y-2.5 shadow-2xl">
          <div class="flex items-center justify-between border-b border-slime/15 pb-2">
            <span class="font-tour text-sm uppercase tracking-widest text-slime">Quick Action</span>
            <button type="button" data-close-quick-sheet class="text-ash hover:text-stark text-xl leading-none">&times;</button>
          </div>
          <div class="grid grid-cols-2 gap-2.5">
            <button type="button" id="qa-add-expense" class="p-3 rounded-xl bg-slime text-void font-bold text-xs flex items-center justify-center gap-1.5">+ Add Expense</button>
            <button type="button" id="qa-log-transfer" class="p-3 rounded-xl bg-void border border-slime/30 text-stark font-semibold text-xs flex items-center justify-center gap-1.5">+ Log Transfer</button>
            <button type="button" id="qa-log-payback" class="p-3 rounded-xl bg-void border border-slime/30 text-slime font-semibold text-xs flex items-center justify-center gap-1.5">+ Log SIL Payback</button>
            <button type="button" id="qa-share-card" class="p-3 rounded-xl bg-void border border-acid/35 text-acid font-semibold text-xs flex items-center justify-center gap-1.5">🖼️ Share Dad Card</button>
          </div>
        </div>
      `;
      document.body.appendChild(sheet);

      const closeSheet = () => sheet.classList.add('hidden');
      fab.addEventListener('click', () => sheet.classList.remove('hidden'));
      sheet.addEventListener('click', (e) => {
        if (e.target === sheet || e.target.closest('[data-close-quick-sheet]')) closeSheet();
      });

      document.getElementById('qa-add-expense')?.addEventListener('click', () => {
        closeSheet();
        document.getElementById('btn-header-add-expense')?.click();
      });
      document.getElementById('qa-log-transfer')?.addEventListener('click', () => {
        closeSheet();
        setMobileTab('home', false);
        setTimeout(() => document.getElementById('btn-header-log-transfer')?.click(), 40);
      });
      document.getElementById('qa-log-payback')?.addEventListener('click', () => {
        closeSheet();
        setMobileTab('payback', false);
        setTimeout(() => {
          const form = document.getElementById('form-sil-payback');
          if (form?.classList.contains('hidden')) document.getElementById('btn-toggle-sil-form')?.click();
          form?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 40);
      });
      document.getElementById('qa-share-card')?.addEventListener('click', () => {
        closeSheet();
        generateAndShareDaddyCard();
      });
    }

    // Keep mobile nav synced with lock/unlock state
    const appMain = document.getElementById('app-main');
    const syncNavVisibility = () => {
      const unlocked = Boolean(appMain && !appMain.classList.contains('hidden'));
      const nav = document.getElementById('masa-mobile-nav');
      const fab = document.getElementById('masa-mobile-fab');
      nav?.classList.toggle('hidden', !unlocked);
      fab?.classList.toggle('hidden', !unlocked);
      document.body.classList.toggle('masa-nav-visible', unlocked);
      if (unlocked) {
        updateVaultStorageMeters();
        updateRentBufferSweepButton();
      }
    };

    try {
      const savedTab = sessionStorage.getItem(MOBILE_TAB_KEY);
      setMobileTab(savedTab || 'home', false);
    } catch (_) {
      setMobileTab('home', false);
    }

    syncNavVisibility();
    if (appMain && !appMain.dataset.masaNavObserved) {
      appMain.dataset.masaNavObserved = '1';
      new MutationObserver(syncNavVisibility).observe(appMain, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }

    // Auto-switch tabs if top-bar buttons are tapped on mobile
    document.getElementById('btn-header-log-transfer')?.addEventListener(
      'click',
      () => {
        if (window.innerWidth < 768) setMobileTab('home', false);
      },
      true
    );
  }

  // -------------------------------------------------------------------------
  // 6. ANDROID BIOMETRIC QUICK-UNLOCK (FINGERPRINT / FACE VIA WEBAUTHN)
  // -------------------------------------------------------------------------
  const BIO_STORAGE_KEY = 'masa_bio_unlock_v1';
  let pinCaptureBuf = '';
  let lastVerifiedPin = '';

  function bytesToB64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function b64ToBytes(b64) {
    const bin = atob(String(b64 || ''));
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  function xorPinWithKey(pin4, keyBytes) {
    const out = new Uint8Array(4);
    for (let i = 0; i < 4; i++) {
      out[i] = pin4.charCodeAt(i) ^ (keyBytes[i % keyBytes.length] || 0x5a);
    }
    return bytesToB64(out);
  }

  function unxorPinWithKey(maskedB64, keyBytes) {
    const enc = b64ToBytes(maskedB64);
    if (enc.length !== 4) return '';
    let pin = '';
    for (let i = 0; i < 4; i++) {
      pin += String.fromCharCode(enc[i] ^ (keyBytes[i % keyBytes.length] || 0x5a));
    }
    return /^\d{4}$/.test(pin) ? pin : '';
  }

  function getSavedBioConfig() {
    try {
      const raw = localStorage.getItem(BIO_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.credIdB64 && parsed.maskedPin ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function replayPinUnlock(pin4) {
    if (!/^\d{4}$/.test(pin4)) return;
    document.getElementById('btn-pin-clear')?.click();
    pin4.split('').forEach((digit, idx) => {
      setTimeout(() => {
        document.querySelector(`[data-pin-key="${digit}"]`)?.click();
      }, 45 * (idx + 1));
    });
  }

  async function triggerBiometricUnlock() {
    const cfg = getSavedBioConfig();
    if (!cfg || !window.PublicKeyCredential || !navigator.credentials?.get) return;

    const btn = document.getElementById('btn-masa-bio-unlock');
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) btn.innerHTML = '<span>⏳</span><span>Verifying Biometrics...</span>';

    try {
      const credIdBytes = b64ToBytes(cfg.credIdB64);
      const challenge = new Uint8Array(32);
      crypto.getRandomValues(challenge);

      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge,
          rpId: location.hostname,
          allowCredentials: [{ type: 'public-key', id: credIdBytes }],
          userVerification: 'required',
          timeout: 60000,
        },
      });

      if (assertion) {
        const rawId = new Uint8Array(assertion.rawId);
        const decodedPin = unxorPinWithKey(cfg.maskedPin, rawId);
        if (decodedPin) {
          replayPinUnlock(decodedPin);
        } else {
          const errEl = document.getElementById('pin-error-msg');
          if (errEl) errEl.textContent = 'BIOMETRIC TOKEN EXPIRED — ENTER PIN';
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError' && err?.name !== 'NotAllowedError') {
        const errEl = document.getElementById('pin-error-msg');
        if (errEl) errEl.textContent = 'BIOMETRIC FAILED — USE 4-DIGIT PIN';
      }
    } finally {
      if (btn) btn.innerHTML = origHtml;
    }
  }

  async function enableBiometricUnlock() {
    const api = window.__masaVaultApi;
    if (!window.PublicKeyCredential || !navigator.credentials?.create) {
      api?.toast('Fingerprint unlock is not supported in this browser.');
      return;
    }
    if (location.protocol !== 'https:' && location.hostname !== 'localhost') {
      api?.toast('Fingerprint unlock requires your live HTTPS GitHub Pages link.');
      return;
    }

    let pinToSave = lastVerifiedPin;
    if (!/^\d{4}$/.test(pinToSave)) {
      const entered = window.prompt('Confirm your current 4-digit vault PIN to bind Fingerprint Unlock on this phone:');
      if (!entered || !/^\d{4}$/.test(entered.trim())) {
        api?.toast('Cancelled — valid 4-digit PIN required.');
        return;
      }
      pinToSave = entered.trim();
    }

    try {
      const challenge = new Uint8Array(32);
      const userId = new Uint8Array(16);
      crypto.getRandomValues(challenge);
      crypto.getRandomValues(userId);

      const cred = await navigator.credentials.create({
        publicKey: {
          challenge,
          rp: { name: 'MASA Budget Vault', id: location.hostname },
          user: {
            id: userId,
            name: 'masa-vault-owner',
            displayName: 'MASA Vault Owner',
          },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
          ],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
          },
          timeout: 60000,
        },
      });

      if (!cred) return;
      const rawId = new Uint8Array(cred.rawId);
      const payload = {
        credIdB64: bytesToB64(rawId),
        maskedPin: xorPinWithKey(pinToSave, rawId),
      };
      localStorage.setItem(BIO_STORAGE_KEY, JSON.stringify(payload));
      refreshBiometricUI();
      api?.toast('👆 Fingerprint Quick-Unlock enabled on this device!');
    } catch (err) {
      console.warn('Biometric setup error:', err);
      api?.toast('Fingerprint setup cancelled or unavailable on this device.');
    }
  }

  function disableBiometricUnlock() {
    try {
      localStorage.removeItem(BIO_STORAGE_KEY);
    } catch (_) {}
    refreshBiometricUI();
    window.__masaVaultApi?.toast('Fingerprint Quick-Unlock disabled on this device.');
  }

  function refreshBiometricUI() {
    const enabled = Boolean(getSavedBioConfig());
    const lockBtn = document.getElementById('btn-masa-bio-unlock');
    if (lockBtn) {
      lockBtn.classList.toggle('hidden', !enabled);
    }

    const badge = document.getElementById('masa-bio-badge');
    const toggleBtn = document.getElementById('btn-masa-bio-toggle');
    if (badge) {
      badge.textContent = enabled ? 'Enabled ✓' : 'Off';
      badge.className = enabled
        ? 'px-2 py-0.5 rounded bg-slime/15 border border-slime/35 text-[10px] font-bold text-slime'
        : 'px-2 py-0.5 rounded bg-surface border border-slime/20 text-[10px] font-semibold text-ash';
    }
    if (toggleBtn) {
      toggleBtn.textContent = enabled ? 'Disable Fingerprint' : '👆 Enable Fingerprint Unlock';
      toggleBtn.className = enabled
        ? 'px-3 py-1.5 rounded-lg bg-obsidian hover:bg-acid/15 border border-acid/35 text-xs font-semibold text-acid transition'
        : 'px-3.5 py-1.5 rounded-lg bg-slime hover:bg-slimeMid text-void text-xs font-bold transition slime-glow-sm';
    }
  }

  function setupBiometricQuickUnlock() {
    // 1. Quietly capture digits typed on lock screen so verified PIN is ready if user enables Fingerprint
    document.addEventListener(
      'click',
      (e) => {
        const keyBtn = e.target.closest('[data-pin-key]');
        if (keyBtn) {
          if (pinCaptureBuf.length < 4) pinCaptureBuf += keyBtn.getAttribute('data-pin-key');
          return;
        }
        if (e.target.closest('#btn-pin-clear')) {
          pinCaptureBuf = '';
        } else if (e.target.closest('#btn-pin-back')) {
          pinCaptureBuf = pinCaptureBuf.slice(0, -1);
        }
      },
      true
    );
    document.addEventListener(
      'keydown',
      (e) => {
        const lockEl = document.getElementById('pin-lock-screen');
        if (!lockEl || lockEl.classList.contains('hidden')) return;
        if (/^\d$/.test(e.key) && pinCaptureBuf.length < 4) pinCaptureBuf += e.key;
        else if (e.key === 'Backspace') pinCaptureBuf = pinCaptureBuf.slice(0, -1);
        else if (e.key === 'Escape') pinCaptureBuf = '';
      },
      true
    );

    const appMain = document.getElementById('app-main');
    if (appMain && !appMain.dataset.masaBioObserved) {
      appMain.dataset.masaBioObserved = '1';
      new MutationObserver(() => {
        if (!appMain.classList.contains('hidden')) {
          if (/^\d{4}$/.test(pinCaptureBuf)) {
            lastVerifiedPin = pinCaptureBuf;
          }
          pinCaptureBuf = '';
        } else {
          pinCaptureBuf = '';
          refreshBiometricUI();
        }
      }).observe(appMain, { attributes: true, attributeFilter: ['class'] });
    }

    // Re-wrap biometric token automatically if user updates their 4-digit PIN
    document.getElementById('btn-save-pin')?.addEventListener(
      'click',
      () => {
        const val = String(document.getElementById('input-new-pin')?.value || '').trim();
        if (/^\d{4}$/.test(val)) {
          lastVerifiedPin = val;
          const cfg = getSavedBioConfig();
          if (cfg) {
            try {
              const rawId = b64ToBytes(cfg.credIdB64);
              cfg.maskedPin = xorPinWithKey(val, rawId);
              localStorage.setItem(BIO_STORAGE_KEY, JSON.stringify(cfg));
            } catch (_) {}
          }
        }
      },
      true
    );

    // 2. Inject "👆 Unlock with Fingerprint" button right under the PIN keypad
    const lockScreen = document.getElementById('pin-lock-screen');
    const keypadContainer = lockScreen?.querySelector('.grid.grid-cols-3');
    if (keypadContainer && !document.getElementById('btn-masa-bio-unlock')) {
      const bioBtn = document.createElement('button');
      bioBtn.id = 'btn-masa-bio-unlock';
      bioBtn.type = 'button';
      bioBtn.className =
        'hidden mt-1 w-full max-w-[272px] py-2.5 px-4 rounded-xl bg-slime/12 hover:bg-slime/22 border border-slime/45 text-slime text-xs font-semibold tracking-wider uppercase inline-flex items-center justify-center gap-2 transition slime-glow-sm';
      bioBtn.innerHTML = '<span>👆</span><span>Unlock with Fingerprint</span>';
      keypadContainer.insertAdjacentElement('afterend', bioBtn);
      bioBtn.addEventListener('click', triggerBiometricUnlock);
    }

    // 3. Inject Biometric Settings row inside #modal-vault under the PIN panel
    const pinBadge = document.getElementById('pin-status-badge');
    const pinPanel = pinBadge?.closest('.rounded-xl');
    if (pinPanel && !document.getElementById('masa-bio-settings-row')) {
      const row = document.createElement('div');
      row.id = 'masa-bio-settings-row';
      row.className = 'pt-3 mt-2 border-t border-slime/15 space-y-2';
      row.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-tour uppercase tracking-widest text-stark">Fingerprint / Biometric Quick-Unlock</span>
          <span id="masa-bio-badge" class="px-2 py-0.5 rounded bg-surface border border-slime/20 text-[10px] font-semibold text-ash">Off</span>
        </div>
        <p class="text-[11px] text-ash leading-snug">
          Uses your Android phone's hardware fingerprint/face sensor to unlock this device instantly (stored locally on this phone only, never synced to cloud).
        </p>
        <div class="flex items-center gap-2">
          <button type="button" id="btn-masa-bio-toggle" class="px-3.5 py-1.5 rounded-lg bg-slime hover:bg-slimeMid text-void text-xs font-bold transition slime-glow-sm">👆 Enable Fingerprint Unlock</button>
        </div>
      `;
      pinPanel.appendChild(row);

      document.getElementById('btn-masa-bio-toggle')?.addEventListener('click', () => {
        if (getSavedBioConfig()) disableBiometricUnlock();
        else enableBiometricUnlock();
      });
    }

    refreshBiometricUI();
  }

  // -------------------------------------------------------------------------
  // 7. UNIFIED RECEIPT GALLERY + LIVE FIRESTORE CLOUD STORAGE METER
  // -------------------------------------------------------------------------
  let galleryFilter = 'all';
  let galleryQuery = '';

  function computeVaultStorageStats() {
    const st = window.__masaVaultApi?.getState();
    if (!st) return { usedKb: 0, capKb: 880, pct: 0, photoCount: 0, photoKb: 0 };
    const totalBytes = JSON.stringify(st).length;
    const usedKb = Math.max(1, Math.round(totalBytes / 1024));
    const capKb = 880;
    const pct = Math.min(100, Math.round((usedKb / capKb) * 100));

    let photoCount = 0;
    let photoBytes = 0;
    (st.months || []).forEach((m) => {
      (m.expenses || []).forEach((e) => {
        if (e.receipt?.imageData) {
          photoCount++;
          photoBytes += e.receipt.imageData.length;
        }
      });
    });
    (st.sisterInLaw?.payments || []).forEach((p) => {
      if (p.receipt?.imageData) {
        photoCount++;
        photoBytes += p.receipt.imageData.length;
      }
    });
    const photoKb = Math.round((photoBytes * 3) / 4 / 1024);
    return { usedKb, capKb, pct, photoCount, photoKb };
  }

  function updateVaultStorageMeters() {
    const stats = computeVaultStorageStats();
    const toneBar = stats.pct >= 88 ? 'bg-red-500' : stats.pct >= 70 ? 'bg-acid' : 'bg-slime';
    const toneTxt = stats.pct >= 88 ? 'text-red-400' : stats.pct >= 70 ? 'text-acid' : 'text-slime';

    document.querySelectorAll('[data-masa-storage-text]').forEach((el) => {
      el.textContent = `${stats.usedKb} KB / ${stats.capKb} KB (${stats.pct}%)`;
      el.className = `text-[11px] font-bold tabular-nums ${toneTxt}`;
    });
    document.querySelectorAll('[data-masa-storage-sub]').forEach((el) => {
      el.textContent = `${stats.photoCount} receipt photo${stats.photoCount === 1 ? '' : 's'} (~${stats.photoKb} KB) · Firestore 1 MB safety meter`;
    });
    document.querySelectorAll('[data-masa-storage-bar]').forEach((el) => {
      el.style.width = `${stats.pct}%`;
      el.className = `h-full ${toneBar} transition-all duration-300`;
    });
  }

  function collectAllReceipts() {
    const st = window.__masaVaultApi?.getState();
    if (!st) return [];
    const items = [];

    (st.sisterInLaw?.payments || []).forEach((p) => {
      const r = p.receipt || {};
      if (r.refNo || r.imageData || r.notes || r.paidDate) {
        items.push({
          targetType: 'sil',
          id: p.id,
          monthId: null,
          badge: 'SIL PAYBACK',
          title: p.note || 'Payback Entry',
          amount: Number(p.amount) || 0,
          paidDate: r.paidDate || p.date || '',
          paidTime: r.paidTime || '',
          channel: r.channel || 'GCash InstaPay',
          refNo: r.refNo || '',
          imageData: r.imageData || '',
          imgKb: r.imageData ? Math.max(1, Math.round((r.imageData.length * 3) / 4 / 1024)) : 0,
        });
      }
    });

    (st.months || []).forEach((m) => {
      (m.expenses || []).forEach((e) => {
        const r = e.receipt || {};
        if (r.refNo || r.imageData || r.notes || r.paidDate) {
          items.push({
            targetType: 'expense',
            id: e.id,
            monthId: m.id,
            badge: m.label,
            title: e.name || 'Expense',
            amount: Number(e.amount) || 0,
            paidDate: r.paidDate || '',
            paidTime: r.paidTime || '',
            channel: r.channel || 'GCash InstaPay',
            refNo: r.refNo || '',
            imageData: r.imageData || '',
            imgKb: r.imageData ? Math.max(1, Math.round((r.imageData.length * 3) / 4 / 1024)) : 0,
          });
        }
      });
    });

    return items.sort((a, b) => String(b.paidDate || '').localeCompare(String(a.paidDate || '')));
  }

  function openLightbox(imgSrc, titleText) {
    let lb = document.getElementById('masa-receipt-lightbox');
    if (!lb) {
      lb = document.createElement('div');
      lb.id = 'masa-receipt-lightbox';
      lb.className = 'hidden fixed inset-0 z-[95] bg-black/95 flex flex-col items-center justify-center p-4 gap-3';
      lb.innerHTML = `
        <div class="w-full max-w-lg flex items-center justify-between text-xs">
          <span id="masa-lb-title" class="font-tour uppercase tracking-wider text-slime truncate">Receipt Preview</span>
          <button type="button" id="masa-lb-close" class="px-3 py-1 rounded-lg bg-obsidian border border-slime/35 text-stark font-semibold">Close &times;</button>
        </div>
        <img id="masa-lb-img" src="" alt="Full Receipt" class="max-h-[82vh] max-w-full rounded-xl border border-slime/30 object-contain" />
      `;
      document.body.appendChild(lb);
      lb.addEventListener('click', (e) => {
        if (e.target === lb || e.target.closest('#masa-lb-close')) lb.classList.add('hidden');
      });
    }
    const imgEl = document.getElementById('masa-lb-img');
    const titleEl = document.getElementById('masa-lb-title');
    if (imgEl) imgEl.src = imgSrc;
    if (titleEl) titleEl.textContent = titleText || 'Receipt Proof';
    lb.classList.remove('hidden');
  }

  function renderReceiptGalleryList() {
    updateVaultStorageMeters();
    const grid = document.getElementById('masa-gallery-grid');
    if (!grid) return;

    const all = collectAllReceipts();
    const q = galleryQuery.trim().toLowerCase();
    const filtered = all.filter((item) => {
      if (galleryFilter === 'expenses' && item.targetType !== 'expense') return false;
      if (galleryFilter === 'sil' && item.targetType !== 'sil') return false;
      if (galleryFilter === 'photo' && !item.imageData) return false;
      if (galleryFilter === 'missing-ref' && item.refNo) return false;
      if (q) {
        const hay = `${item.title} ${item.badge} ${item.refNo} ${item.paidDate} ${item.channel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const countEl = document.getElementById('masa-gallery-count');
    if (countEl) countEl.textContent = `${filtered.length} of ${all.length} receipt${all.length === 1 ? '' : 's'}`;

    if (!filtered.length) {
      grid.innerHTML =
        '<div class="col-span-full py-10 text-center text-xs text-ash">No matching receipts found. Upload a GCash screenshot on any Paid bill or Sister-in-Law payback to see it here.</div>';
      return;
    }

    const esc = (s) =>
      String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    const peso = (n) => '₱' + Math.abs(Math.round(Number(n) || 0)).toLocaleString('en-PH');

    grid.innerHTML = filtered
      .map((it) => {
        const dateLabel = it.paidDate ? formatDayBadge(it.paidDate, it.paidTime) : 'No date';
        const thumbHtml = it.imageData
          ? `<button type="button" data-gal-zoom="${esc(it.targetType)}|${esc(it.id)}" class="w-full h-36 bg-black rounded-lg overflow-hidden border border-slime/20 flex items-center justify-center relative group cursor-pointer">
               <img src="${it.imageData}" alt="${esc(it.title)}" class="max-h-36 w-auto object-contain" loading="lazy" />
               <span class="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/80 border border-slime/35 text-[9px] font-mono text-slime">${it.imgKb} KB · 🔍</span>
             </button>`
          : `<div class="w-full h-20 rounded-lg bg-obsidian border border-dashed border-slime/15 flex items-center justify-center text-[11px] text-ash">Text-only receipt (no photo)</div>`;

        return `
          <div class="rounded-xl bg-void border border-slime/20 p-3 flex flex-col justify-between gap-2.5">
            <div class="space-y-2">
              <div class="flex items-center justify-between gap-1.5">
                <span class="px-2 py-0.5 rounded text-[9px] font-tour uppercase tracking-wider ${
                  it.targetType === 'sil'
                    ? 'bg-slime/15 border border-slime/35 text-slime'
                    : 'bg-surface border border-slime/20 text-ash'
                }">${esc(it.badge)}</span>
                <span class="text-xs font-bold tabular-nums text-stark">${peso(it.amount)}</span>
              </div>
              ${thumbHtml}
              <div class="min-w-0">
                <div class="text-xs font-semibold text-stark truncate">${esc(it.title)}</div>
                <div class="text-[10px] text-ash mt-0.5">${esc(dateLabel)} &bull; ${esc(it.channel)}</div>
                <div class="mt-1 flex items-center justify-between gap-1.5">
                  <span class="text-[10px] font-mono ${it.refNo ? 'text-slime' : 'text-acid'} truncate">
                    ${it.refNo ? `Ref #${esc(it.refNo)}` : 'Missing Ref #'}
                  </span>
                  ${
                    it.refNo
                      ? `<button type="button" data-gal-copy="${esc(it.refNo)}" class="px-1.5 py-0.5 rounded bg-surface hover:bg-slime/15 border border-slime/25 text-[9px] font-semibold text-slime shrink-0">Copy</button>`
                      : ''
                  }
                </div>
              </div>
            </div>
            <div class="pt-2 border-t border-slime/10 flex items-center justify-between gap-2">
              <button type="button" data-gal-open="${esc(it.targetType)}|${esc(it.id)}|${esc(it.monthId || '')}"
                class="flex-1 py-1.5 rounded-lg bg-slime/15 hover:bg-slime/25 border border-slime/35 text-[11px] font-semibold text-slime transition">
                Open Vault
              </button>
              ${
                it.imageData
                  ? `<button type="button" data-gal-delimg="${esc(it.targetType)}|${esc(it.id)}|${esc(it.monthId || '')}"
                       title="Remove screenshot only to free Firestore space (keeps Ref # & Date)"
                       class="px-2.5 py-1.5 rounded-lg bg-obsidian hover:bg-acid/15 border border-acid/30 text-[11px] font-medium text-acid transition">
                       Free ${it.imgKb}KB
                     </button>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');
  }

  function openReceiptGalleryModal() {
    ensureReceiptGalleryModal();
    renderReceiptGalleryList();
    document.getElementById('modal-masa-gallery')?.classList.remove('hidden');
  }

  function ensureReceiptGalleryModal() {
    if (document.getElementById('modal-masa-gallery')) return;

    const modal = document.createElement('div');
    modal.id = 'modal-masa-gallery';
    modal.className = 'hidden fixed inset-0 z-[70] bg-black/85 flex items-center justify-center p-3 sm:p-4';
    modal.innerHTML = `
      <div class="w-full max-w-3xl rounded-xl bg-obsidian border border-slime/35 p-4 sm:p-6 space-y-4 shadow-2xl max-h-[92vh] flex flex-col">
        <div class="flex items-start justify-between gap-2 border-b border-slime/15 pb-3 shrink-0">
          <div>
            <div class="inline-flex items-center gap-1.5 text-[10px] font-tour uppercase tracking-widest text-slime">
              <span>🧾</span>
              <span>Unified Receipt Gallery &amp; Cloud Meter</span>
            </div>
            <h3 class="font-tour text-lg uppercase tracking-wider text-stark mt-0.5">All Stored Proofs</h3>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" id="btn-gal-scan-all" class="px-2.5 py-1.5 rounded-lg bg-slime/15 hover:bg-slime/25 border border-slime/40 text-[11px] font-bold text-slime transition">⚡ Scan Missing</button>
            <button type="button" id="btn-gal-close" class="text-ash hover:text-stark text-2xl leading-none px-1">&times;</button>
          </div>
        </div>

        <!-- Live Cloud Storage Meter -->
        <div class="rounded-xl bg-void border border-slime/20 p-3 space-y-1.5 shrink-0">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[10px] font-tour uppercase tracking-widest text-ash">Cloud Vault Storage</span>
            <span data-masa-storage-text class="text-[11px] font-bold tabular-nums text-slime">0 KB / 880 KB</span>
          </div>
          <div class="w-full h-2 bg-obsidian border border-slime/15 rounded-full overflow-hidden">
            <div data-masa-storage-bar class="h-full bg-slime transition-all duration-300" style="width: 0%"></div>
          </div>
          <div data-masa-storage-sub class="text-[10px] text-ash">0 receipt photos</div>
        </div>

        <!-- Filter Pills + Search -->
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 shrink-0">
          <div id="masa-gal-filters" class="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
            <button type="button" data-gal-filter="all" class="px-2.5 py-1 rounded-full bg-slime text-void text-[11px] font-bold whitespace-nowrap">All</button>
            <button type="button" data-gal-filter="expenses" class="px-2.5 py-1 rounded-full bg-void border border-slime/20 text-ash text-[11px] font-medium whitespace-nowrap">Expenses</button>
            <button type="button" data-gal-filter="sil" class="px-2.5 py-1 rounded-full bg-void border border-slime/20 text-ash text-[11px] font-medium whitespace-nowrap">Sister-in-Law</button>
            <button type="button" data-gal-filter="photo" class="px-2.5 py-1 rounded-full bg-void border border-slime/20 text-ash text-[11px] font-medium whitespace-nowrap">With Photo</button>
            <button type="button" data-gal-filter="missing-ref" class="px-2.5 py-1 rounded-full bg-void border border-acid/30 text-acid text-[11px] font-medium whitespace-nowrap">Missing Ref #</button>
          </div>
          <div class="flex items-center gap-2">
            <input id="masa-gal-search" type="text" placeholder="Search Ref #, bill, date..." class="w-full sm:w-52 px-3 py-1.5 rounded-lg bg-void border border-slime/20 text-xs text-stark placeholder-ash focus:outline-none focus:border-slime" />
            <span id="masa-gallery-count" class="text-[10px] text-ash whitespace-nowrap tabular-nums"></span>
          </div>
        </div>

        <!-- Scrollable Receipt Grid -->
        <div id="masa-gallery-grid" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 overflow-y-auto pr-1 flex-1"></div>
      </div>
    `;
    document.body.appendChild(modal);

    const closeGal = () => modal.classList.add('hidden');
    modal.addEventListener('click', (e) => {
      if (e.target === modal || e.target.closest('#btn-gal-close')) closeGal();
    });

    document.getElementById('btn-gal-scan-all')?.addEventListener('click', async () => {
      await runBulkProofScan();
      renderReceiptGalleryList();
    });

    document.getElementById('masa-gal-filters')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-gal-filter]');
      if (!btn) return;
      galleryFilter = btn.getAttribute('data-gal-filter');
      document.querySelectorAll('#masa-gal-filters [data-gal-filter]').forEach((b) => {
        const active = b.getAttribute('data-gal-filter') === galleryFilter;
        b.className = active
          ? 'px-2.5 py-1 rounded-full bg-slime text-void text-[11px] font-bold whitespace-nowrap'
          : 'px-2.5 py-1 rounded-full bg-void border border-slime/20 text-ash hover:text-stark text-[11px] font-medium whitespace-nowrap';
      });
      renderReceiptGalleryList();
    });

    document.getElementById('masa-gal-search')?.addEventListener('input', (e) => {
      galleryQuery = e.target.value || '';
      renderReceiptGalleryList();
    });

    document.getElementById('masa-gallery-grid')?.addEventListener('click', (e) => {
      const copyRef = e.target.closest('[data-gal-copy]')?.getAttribute('data-gal-copy');
      if (copyRef) {
        const ta = document.createElement('textarea');
        ta.value = copyRef;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy');
          window.__masaVaultApi?.toast(`Copied Ref # ${copyRef}!`);
        } catch (_) {}
        document.body.removeChild(ta);
        return;
      }

      const zoomKey = e.target.closest('[data-gal-zoom]')?.getAttribute('data-gal-zoom');
      if (zoomKey) {
        const [tType, id] = zoomKey.split('|');
        const found = collectAllReceipts().find((x) => x.targetType === tType && x.id === id);
        if (found?.imageData) openLightbox(found.imageData, `${found.title} (${found.badge})`);
        return;
      }

      const openKey = e.target.closest('[data-gal-open]')?.getAttribute('data-gal-open');
      if (openKey) {
        const [tType, id, monthId] = openKey.split('|');
        closeGal();
        if (tType === 'sil') {
          if (window.innerWidth < 768) setMobileTab('payback', false);
          setTimeout(() => {
            document.querySelector(`#sil-history-list [data-open-sil-receipt="${CSS.escape(id)}"]`)?.click();
          }, 50);
        } else {
          if (window.innerWidth < 768) setMobileTab('ledger', false);
          const st = window.__masaVaultApi?.getState();
          if (monthId && st && st.activeMonth !== monthId) {
            document.querySelector(`#month-tabs [data-select-month="${CSS.escape(monthId)}"]`)?.click();
          }
          // Reset any active filters if the button isn't currently visible
          setTimeout(() => {
            let btn = document.querySelector(`#expense-tbody [data-open-receipt="${CSS.escape(id)}"]`);
            if (!btn) {
              const cat = document.getElementById('filter-category');
              const stat = document.getElementById('filter-status');
              const srch = document.getElementById('search-input');
              if (cat) cat.value = 'all';
              if (stat) stat.value = 'all';
              if (srch) srch.value = '';
              cat?.dispatchEvent(new Event('change'));
              btn = document.querySelector(`#expense-tbody [data-open-receipt="${CSS.escape(id)}"]`);
            }
            btn?.click();
          }, 60);
        }
        return;
      }

      const delKey = e.target.closest('[data-gal-delimg]')?.getAttribute('data-gal-delimg');
      if (delKey) {
        const [tType, id, monthId] = delKey.split('|');
        const api = window.__masaVaultApi;
        if (!api) return;
        const st = api.getState();
        const prevMonth = st?.activeMonth;
        if (tType === 'expense' && monthId && prevMonth !== monthId) {
          document.querySelector(`#month-tabs [data-select-month="${CSS.escape(monthId)}"]`)?.click();
        }
        setTimeout(() => {
          api.updateReceiptFields(tType, id, { imageData: '' }, 'Freed receipt photo space (kept Ref # & Date)');
          if (tType === 'expense' && monthId && prevMonth && prevMonth !== monthId) {
            document.querySelector(`#month-tabs [data-select-month="${CSS.escape(prevMonth)}"]`)?.click();
          }
          setTimeout(renderReceiptGalleryList, 40);
          api.toast('Removed photo to free Firestore space (Ref # & Date kept)!');
        }, 40);
      }
    });
  }

  function setupGalleryAndStorageMeterUI() {
    ensureReceiptGalleryModal();

    // 1. Add compact "🧾 Gallery" button to the top utility bar (useful on desktop & mobile)
    const lockBtn = document.getElementById('btn-header-lock');
    if (lockBtn && !document.getElementById('btn-header-gallery')) {
      const galBtn = document.createElement('button');
      galBtn.id = 'btn-header-gallery';
      galBtn.type = 'button';
      galBtn.className =
        'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-obsidian hover:bg-surface border border-slime/25 hover:border-slime text-stark text-xs font-medium transition';
      galBtn.innerHTML = '<span>🧾</span><span>Receipt Gallery</span>';
      lockBtn.insertAdjacentElement('beforebegin', galBtn);
      galBtn.addEventListener('click', openReceiptGalleryModal);
    }

    // 2. Add Live Cloud Storage Meter inside #modal-vault right above Recent Sync Log
    const actList = document.getElementById('modal-activity-list');
    const actCard = actList?.closest('.rounded-xl');
    if (actCard && !document.getElementById('masa-vault-storage-card')) {
      const card = document.createElement('div');
      card.id = 'masa-vault-storage-card';
      card.className = 'rounded-xl bg-void border border-slime/20 p-4 space-y-2';
      card.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-tour uppercase tracking-widest text-slime">Cloud Vault Storage Meter</span>
          <span data-masa-storage-text class="text-[11px] font-bold tabular-nums text-slime">0 KB / 880 KB</span>
        </div>
        <div class="w-full h-2 bg-obsidian border border-slime/15 rounded-full overflow-hidden">
          <div data-masa-storage-bar class="h-full bg-slime transition-all duration-300" style="width: 0%"></div>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <span data-masa-storage-sub class="text-[10px] text-ash">0 receipt photos</span>
          <button type="button" id="btn-vault-open-gallery" class="text-[11px] font-semibold text-slime hover:underline">Manage in Receipt Gallery &rarr;</button>
        </div>
      `;
      actCard.parentElement.insertBefore(card, actCard);
      document.getElementById('btn-vault-open-gallery')?.addEventListener('click', () => {
        document.getElementById('modal-vault')?.classList.add('hidden');
        openReceiptGalleryModal();
      });
    }

    // Refresh meter whenever Vault Settings modal opens
    const vaultModal = document.getElementById('modal-vault');
    if (vaultModal && !vaultModal.dataset.masaMeterObserved) {
      vaultModal.dataset.masaMeterObserved = '1';
      new MutationObserver(() => {
        if (!vaultModal.classList.contains('hidden')) {
          updateVaultStorageMeters();
          refreshBiometricUI();
        }
      }).observe(vaultModal, { attributes: true, attributeFilter: ['class'] });
    }
  }

  // -------------------------------------------------------------------------
  // 8. RENT-BUFFER ONE-TAP SWEEP (+₱5,000 -> SISTER-IN-LAW PAYBACK)
  // -------------------------------------------------------------------------
  function updateRentBufferSweepButton() {
    const pill = document.getElementById('sil-rent-buffer-pill');
    const st = window.__masaVaultApi?.getState();
    if (!pill || !st) return;

    let btn = document.getElementById('btn-masa-sweep-buffer');
    const activeM = (st.months || []).find((m) => m.id === st.activeMonth);
    if (!activeM) return;

    let bufferAmt = 0;
    (activeM.expenses || []).forEach((e) => {
      const req = e.dadRequestAmount !== undefined ? Number(e.dadRequestAmount) || 0 : Number(e.amount) || 0;
      const act = Number(e.amount) || 0;
      if (req > act) bufferAmt += req - act;
    });

    if (bufferAmt <= 0 || pill.classList.contains('hidden')) {
      btn?.classList.add('hidden');
      return;
    }

    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'btn-masa-sweep-buffer';
      btn.type = 'button';
      pill.insertAdjacentElement('afterend', btn);

      btn.addEventListener('click', () => {
        const curSt = window.__masaVaultApi?.getState();
        const curM = (curSt?.months || []).find((m) => m.id === curSt.activeMonth);
        if (!curM) return;
        let amt = 0;
        (curM.expenses || []).forEach((e) => {
          const req = e.dadRequestAmount !== undefined ? Number(e.dadRequestAmount) || 0 : Number(e.amount) || 0;
          const act = Number(e.amount) || 0;
          if (req > act) amt += req - act;
        });
        if (amt <= 0) return;

        const sweepNote = `${curM.label} Rent Buffer Sweep`;
        const alreadySwept = (curSt.sisterInLaw?.payments || []).some(
          (p) => String(p.note || '').toLowerCase() === sweepNote.toLowerCase()
        );
        if (alreadySwept) {
          window.__masaVaultApi?.toast(`${curM.label} Rent buffer is already swept to Payback ✓`);
          return;
        }

        const form = document.getElementById('form-sil-payback');
        const amtInp = document.getElementById('sil-amount');
        const dateInp = document.getElementById('sil-date');
        const noteInp = document.getElementById('sil-note');
        const refInp = document.getElementById('sil-inline-ref');
        if (!form || !amtInp || !dateInp || !noteInp) return;

        amtInp.value = String(amt);
        dateInp.value = new Date().toISOString().slice(0, 10);
        noteInp.value = sweepNote;
        if (refInp) refInp.value = '';
        form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        setTimeout(updateRentBufferSweepButton, 80);
      });
    }

    const sweepNote = `${activeM.label} Rent Buffer Sweep`;
    const alreadySwept = (st.sisterInLaw?.payments || []).some(
      (p) => String(p.note || '').toLowerCase() === sweepNote.toLowerCase()
    );

    btn.classList.remove('hidden');
    if (alreadySwept) {
      btn.textContent = '✓ Buffer Swept';
      btn.className =
        'px-2.5 py-0.5 rounded-full bg-surface border border-slime/30 text-[10px] font-semibold text-slime/80 transition cursor-default';
    } else {
      btn.textContent = `⚡ Sweep +₱${bufferAmt.toLocaleString('en-PH')} → Payback`;
      btn.className =
        'px-2.5 py-0.5 rounded-full bg-slime hover:bg-slimeMid text-void text-[10px] font-bold transition slime-glow-sm cursor-pointer';
    }
  }

  function setupRentBufferSweepObserver() {
    updateRentBufferSweepButton();
    const silList = document.getElementById('sil-history-list');
    if (silList && !silList.dataset.masaSweepObserved) {
      silList.dataset.masaSweepObserved = '1';
      new MutationObserver(() => {
        updateRentBufferSweepButton();
        updateVaultStorageMeters();
      }).observe(silList, { childList: true });
    }
    const pill = document.getElementById('sil-rent-buffer-pill');
    if (pill && !pill.dataset.masaSweepObserved) {
      pill.dataset.masaSweepObserved = '1';
      new MutationObserver(updateRentBufferSweepButton).observe(pill, {
        attributes: true,
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 9. 1-TAP PHONE CALENDAR BILL REMINDERS (.ICS EXPORT)
  // -------------------------------------------------------------------------
  function exportBillRemindersIcs() {
    const api = window.__masaVaultApi;
    const st = api?.getState();
    const m = (st?.months || []).find((x) => x.id === st.activeMonth);
    if (!m) return;

    const dueBills = (m.expenses || []).filter((e) => Number(e.dueDay) >= 1 && Number(e.dueDay) <= 31);
    if (!dueBills.length) {
      api?.toast(`No bills with a Due Day in ${m.label} yet — tap "+ Due Day" on a bill first.`);
      return;
    }

    const [yrStr, moStr] = String(m.id).split('-');
    const year = Number(yrStr) || new Date().getFullYear();
    const monthNum = Number(moStr) || new Date().getMonth() + 1;
    const maxDay = new Date(year, monthNum, 0).getDate();
    const pad2 = (n) => String(n).padStart(2, '0');
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';

    const escapeIcs = (s) =>
      String(s || '')
        .replace(/\\/g, '\\\\')
        .replace(/;/g, '\\;')
        .replace(/,/g, '\\,')
        .replace(/\n/g, '\\n');

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//MASA PH Student Budget Vault//Bill Reminders//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
    ];

    dueBills.forEach((b) => {
      const day = Math.min(Math.max(1, Number(b.dueDay)), maxDay);
      const dtStart = `${year}${pad2(monthNum)}${pad2(day)}T090000`;
      const dtEnd = `${year}${pad2(monthNum)}${pad2(day)}T093000`;
      const amtStr = '₱' + Math.round(Number(b.amount) || 0).toLocaleString('en-PH');
      const desc = `${b.category}${b.dueLabel ? ' — ' + b.dueLabel : ''} (${amtStr})`;

      lines.push(
        'BEGIN:VEVENT',
        `UID:masa-${m.id}-${b.id}@masavault.app`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${dtStart}`,
        `DTEND:${dtEnd}`,
        `SUMMARY:${escapeIcs(`MASA Bill Due: ${b.name} (${amtStr})`)}`,
        `DESCRIPTION:${escapeIcs(desc)}`
      );
      if (b.recurring) {
        lines.push('RRULE:FREQ=MONTHLY');
      }
      lines.push(
        'BEGIN:VALARM',
        'TRIGGER:-P1D',
        'ACTION:DISPLAY',
        `DESCRIPTION:${escapeIcs(`Tomorrow: ${b.name} (${amtStr})`)}`,
        'END:VALARM',
        'BEGIN:VALARM',
        'TRIGGER:PT0M',
        'ACTION:DISPLAY',
        `DESCRIPTION:${escapeIcs(`Due Today: ${b.name} (${amtStr})`)}`,
        'END:VALARM',
        'END:VEVENT'
      );
    });

    lines.push('END:VCALENDAR');
    const icsContent = lines.join('\r\n');
    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `masa-bill-alarms-${m.id}.ics`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    api?.toast(`Exported ${dueBills.length} bill alarm${dueBills.length === 1 ? '' : 's'} — tap file to add to Phone Calendar!`);
  }

  function setupCalendarAlarmButton() {
    const clearBtn = document.getElementById('btn-clear-timeline-day');
    if (!clearBtn || document.getElementById('btn-masa-export-ics')) return;
    const btn = document.createElement('button');
    btn.id = 'btn-masa-export-ics';
    btn.type = 'button';
    btn.title = 'Export recurring due-date alarms to your phone Calendar (.ics)';
    btn.className =
      'px-2.5 py-1 rounded-lg bg-void hover:bg-surface border border-slime/30 hover:border-slime text-[11px] font-semibold text-slime transition whitespace-nowrap';
    btn.textContent = '📅 Calendar Alarms';
    clearBtn.insertAdjacentElement('beforebegin', btn);
    btn.addEventListener('click', exportBillRemindersIcs);
  }

  // -------------------------------------------------------------------------
  // 10. VISUAL "SEND TO DADDY" SUMMARY CARD (SHAREABLE PNG IMAGE)
  // -------------------------------------------------------------------------
  async function generateAndShareDaddyCard() {
    const api = window.__masaVaultApi;
    const st = api?.getState();
    if (!st) return;

    const sortedMonths = [...(st.months || [])].sort((a, b) => a.id.localeCompare(b.id));
    let runningCarry = 0;
    let info = null;

    sortedMonths.forEach((m) => {
      const carryIn = st.carryoverEnabled ? runningCarry : 0;
      const transfers = (m.transfers || []).reduce((s, t) => s + (Number(t.amount) || 0), 0);
      const funds = carryIn + transfers;
      let totalActual = 0;
      let immPending = 0;
      let schPending = 0;
      const immItems = [];
      const schItems = [];

      (m.expenses || []).forEach((e) => {
        const amt = Number(e.amount) || 0;
        const dadReq = e.dadRequestAmount !== undefined ? Number(e.dadRequestAmount) || 0 : amt;
        totalActual += amt;
        if (e.status !== 'paid') {
          if (e.scheduled) {
            schPending += dadReq;
            schItems.push({ ...e, dadReq });
          } else {
            immPending += dadReq;
            immItems.push({ ...e, dadReq });
          }
        }
      });

      const fullPending = immPending + schPending;
      const remNeeded = Math.max(0, fullPending - funds);
      const bal = funds - totalActual;
      if (m.id === st.activeMonth) {
        info = { m, carryIn, transfers, funds, immPending, schPending, fullPending, remNeeded, immItems, schItems };
      }
      runningCarry = bal;
    });

    if (!info) return;
    if (!info.immItems.length && !info.schItems.length) {
      api?.toast(`No pending items left in ${info.m.label}!`);
      return;
    }

    const peso = (n) => {
      const num = Math.round(Number(n) || 0);
      return num < 0 ? `-₱${Math.abs(num).toLocaleString('en-PH')}` : `₱${num.toLocaleString('en-PH')}`;
    };
    const ord = (d) => {
      const n = Number(d);
      if (n >= 11 && n <= 13) return `${n}th`;
      return n % 10 === 1 ? `${n}st` : n % 10 === 2 ? `${n}nd` : n % 10 === 3 ? `${n}rd` : `${n}th`;
    };

    const W = 1080;
    const rowH = 54;
    const headerH = 210;
    const immH = info.immItems.length ? 56 + info.immItems.length * rowH : 0;
    const schH = info.schItems.length ? 68 + info.schItems.length * rowH : 0;
    const footerH = 290;
    const H = headerH + immH + schH + footerH;

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    // Background + emerald top glow
    ctx.fillStyle = '#040504';
    ctx.fillRect(0, 0, W, H);
    const rad = ctx.createRadialGradient(W / 2, 0, 20, W / 2, 0, 620);
    rad.addColorStop(0, 'rgba(57, 255, 20, 0.22)');
    rad.addColorStop(1, 'rgba(4, 5, 4, 0)');
    ctx.fillStyle = rad;
    ctx.fillRect(0, 0, W, 520);

    // Outer neon border frame
    ctx.strokeStyle = 'rgba(57, 255, 20, 0.42)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(26, 26, W - 52, H - 52, 28);
    ctx.stroke();

    // Header
    ctx.fillStyle = '#39FF14';
    ctx.font = '700 24px Inter, sans-serif';
    ctx.fillText('MASA // PH STUDENT BUDGET VAULT', 68, 92);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 48px Oswald, Impact, sans-serif';
    ctx.fillText(`BUDGET REQUEST — ${info.m.label.toUpperCase()}`, 68, 152);

    ctx.fillStyle = '#9CA3AF';
    ctx.font = '500 22px Inter, sans-serif';
    ctx.fillText(`Generated ${new Date().toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' })}`, 68, 188);

    ctx.strokeStyle = 'rgba(57, 255, 20, 0.28)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(68, 208);
    ctx.lineTo(W - 68, 208);
    ctx.stroke();

    let y = 248;

    const drawSection = (label, color, list) => {
      ctx.fillStyle = color;
      ctx.font = '700 20px Inter, sans-serif';
      ctx.fillText(label, 68, y);
      y += 24;

      list.forEach((item, idx) => {
        if (idx % 2 === 0) {
          ctx.fillStyle = 'rgba(17, 22, 17, 0.9)';
          ctx.beginPath();
          ctx.roundRect(58, y, W - 116, rowH - 8, 10);
          ctx.fill();
        }
        const dueStr = item.dueDay ? ` (Due ${ord(item.dueDay)})` : item.dueNote ? ` (${item.dueNote})` : '';
        let nameTxt = `${item.name}${dueStr}`;
        if (nameTxt.length > 48) nameTxt = nameTxt.slice(0, 47) + '…';

        ctx.fillStyle = '#FFFFFF';
        ctx.font = '500 24px Inter, sans-serif';
        ctx.fillText(nameTxt, 78, y + 31);

        ctx.fillStyle = color;
        ctx.font = '700 25px Inter, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(peso(item.dadReq), W - 78, y + 31);
        ctx.textAlign = 'left';
        y += rowH;
      });
    };

    if (info.immItems.length) {
      drawSection('DUE NOW (PENDING)', '#FACC15', info.immItems);
      y += 14;
    }
    if (info.schItems.length) {
      drawSection('SCHEDULED LATER IN MONTH', '#39FF14', info.schItems);
      y += 14;
    }

    // Summary Box
    const boxY = y + 12;
    const boxH = H - boxY - 62;
    ctx.fillStyle = '#0B0E0B';
    ctx.strokeStyle = 'rgba(57, 255, 20, 0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(58, boxY, W - 116, boxH, 18);
    ctx.fill();
    ctx.stroke();

    let sy = boxY + 46;
    const drawSummaryLine = (lbl, val, valColor = '#FFFFFF', big = false) => {
      ctx.fillStyle = big ? '#FFFFFF' : '#9CA3AF';
      ctx.font = big ? '700 30px Oswald, Impact, sans-serif' : '500 22px Inter, sans-serif';
      ctx.fillText(lbl, 86, sy);
      ctx.fillStyle = valColor;
      ctx.font = big ? '700 38px Inter, sans-serif' : '700 24px Inter, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(val, W - 86, sy);
      ctx.textAlign = 'left';
      sy += big ? 48 : 38;
    };

    drawSummaryLine('Total Due Now', peso(info.immPending), '#FACC15');
    if (info.schPending > 0) {
      drawSummaryLine('Full Month Pending Total', peso(info.fullPending), '#FFFFFF');
    }
    if (info.transfers > 0) {
      drawSummaryLine('Already Received This Month', `-${peso(info.transfers)}`, '#39FF14');
    }
    if (st.carryoverEnabled && info.carryIn !== 0) {
      drawSummaryLine('Carryover Adjustment', info.carryIn > 0 ? `+${peso(info.carryIn)}` : peso(info.carryIn), info.carryIn > 0 ? '#39FF14' : '#FACC15');
    }

    sy += 8;
    drawSummaryLine('REMAINING BALANCE NEEDED', peso(info.remNeeded), '#39FF14', true);

    canvas.toBlob(async (blob) => {
      if (!blob) return;
      const filename = `masa-budget-request-${info.m.id}.png`;
      const pngFile = new File([blob], filename, { type: 'image/png' });

      if (navigator.canShare && navigator.canShare({ files: [pngFile] })) {
        try {
          await navigator.share({
            files: [pngFile],
            title: `Budget Request — ${info.m.label}`,
            text: `Pending Budget Request for ${info.m.label}: ${peso(info.remNeeded)}`,
          });
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return;
        }
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      api?.toast(`Saved ${filename} — ready to send to Daddy!`);
    }, 'image/png');
  }

  function setupShareCardButton() {
    const ledgerCopy = document.getElementById('btn-ledger-copy-pending');
    if (ledgerCopy && !document.getElementById('btn-masa-share-card')) {
      const btn = document.createElement('button');
      btn.id = 'btn-masa-share-card';
      btn.type = 'button';
      btn.className =
        'px-3 py-1.5 rounded-lg bg-void hover:bg-surface border border-slime/35 hover:border-slime text-xs font-semibold text-slime transition';
      btn.textContent = '🖼️ Share Card';
      ledgerCopy.insertAdjacentElement('afterend', btn);
      btn.addEventListener('click', generateAndShareDaddyCard);
    }
  }


  // -------------------------------------------------------------------------
  // 11. MOBILE-ONLY APP LAYOUT POLISH (< 768px — DESKTOP 100% UNTOUCHED)
  // -------------------------------------------------------------------------
  function setupMobileLayoutPolish() {
    // Tag specific containers cleanly so CSS targets only the intended blocks
    const kpiFundsCard = document.getElementById('kpi-funds')?.closest('section');
    if (kpiFundsCard) kpiFundsCard.classList.add('masa-mobile-kpi-grid');

    const ppCarryIn = document.getElementById('pp-carryover-in')?.closest('.grid');
    if (ppCarryIn) ppCarryIn.classList.add('masa-mobile-pp-grid');

    const ledgerSection = document.getElementById('ledger-title')?.closest('section');
    if (ledgerSection) ledgerSection.classList.add('masa-mobile-ledger');

    const ledgerBtnWrap = document.getElementById('btn-mark-all-paid')?.parentElement;
    if (ledgerBtnWrap) ledgerBtnWrap.classList.add('masa-mobile-ledger-actions');

    const filterSelectWrap = document.getElementById('filter-category')?.parentElement;
    if (filterSelectWrap) filterSelectWrap.classList.add('masa-mobile-filter-selects');

    const headerActionWrap = document.getElementById('btn-header-add-expense')?.parentElement;
    if (headerActionWrap) headerActionWrap.classList.add('masa-mobile-header-actions');

    const headerInner = document.querySelector('#app-header > .relative.z-10');
    if (headerInner) headerInner.classList.add('masa-mobile-header-inner');

    const silBtnWrap = document.getElementById('btn-toggle-sil-form')?.parentElement;
    if (silBtnWrap) silBtnWrap.classList.add('masa-mobile-sil-actions');

    const styleEl = document.getElementById('masa-updates-styles');
    if (styleEl && !styleEl.textContent.includes('masa-mobile-ledger')) {
      styleEl.textContent += `
        @media (max-width: 767px) {
          /* 1. Compact Native App Header & Horizontal Swipeable Action Strip */
          .masa-mobile-header-inner {
            padding-top: 3.15rem !important;
            padding-bottom: 1rem !important;
            padding-left: 0.75rem !important;
            padding-right: 0.75rem !important;
          }
          .masa-mobile-header-inner > div:first-child {
            width: 142px !important;
          }
          .masa-mobile-header-actions {
            width: 100% !important;
            flex-wrap: nowrap !important;
            justify-content: flex-start !important;
            overflow-x: auto !important;
            -webkit-overflow-scrolling: touch;
            padding: 2px 2px 4px 2px;
            scrollbar-width: none;
          }
          .masa-mobile-header-actions::-webkit-scrollbar {
            display: none;
          }
          .masa-mobile-header-actions > button {
            flex: 0 0 auto !important;
            white-space: nowrap !important;
          }

          /* 2. Tighter Mobile Page Spacing */
          #app-main {
            padding-left: 0.75rem !important;
            padding-right: 0.75rem !important;
            padding-top: 0.85rem !important;
            padding-bottom: 1rem !important;
          }
          #app-main > section.masa-card {
            padding: 0.875rem !important;
          }
          .masa-mobile-ledger {
            padding: 0 !important;
          }
          .masa-mobile-ledger > div:first-child {
            padding: 0.875rem !important;
          }

          /* 3. 2x2 Compact KPI Cards & Partial Payment Stat Pills */
          .masa-mobile-kpi-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
            gap: 0.625rem !important;
          }
          .masa-mobile-kpi-grid > .masa-card {
            padding: 0.75rem !important;
          }
          .masa-mobile-kpi-grid .text-2xl {
            font-size: 1.25rem !important;
            line-height: 1.65rem !important;
            margin-top: 0.35rem !important;
          }
          .masa-mobile-pp-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
            gap: 0.5rem !important;
          }
          .masa-mobile-pp-grid > div {
            padding: 0.65rem !important;
          }

          /* 4. Ledger Filters (Full-Width 2-Col Selects) & 2x2 Action Buttons */
          .masa-mobile-filter-selects {
            display: grid !important;
            grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
            gap: 0.5rem !important;
            width: 100% !important;
          }
          .masa-mobile-filter-selects select {
            width: 100% !important;
            min-width: 0 !important;
            min-height: 38px !important;
          }
          #search-input {
            min-height: 38px !important;
          }
          .masa-mobile-ledger-actions {
            display: grid !important;
            grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
            gap: 0.5rem !important;
            width: 100% !important;
          }
          .masa-mobile-ledger-actions > button {
            width: 100% !important;
            justify-content: center !important;
            text-align: center !important;
            padding-top: 0.5rem !important;
            padding-bottom: 0.5rem !important;
          }
          .masa-mobile-sil-actions {
            width: 100% !important;
            display: flex !important;
            flex-wrap: wrap !important;
            gap: 0.45rem !important;
          }
          .masa-mobile-sil-actions > button {
            flex: 1 1 auto !important;
            text-align: center !important;
            justify-content: center !important;
          }

          /* 5. Expense Ledger Table -> Zero-Horizontal-Scroll Native Bill Cards */
          .masa-mobile-ledger .overflow-x-auto {
            overflow-x: visible !important;
            padding: 0.625rem 0.75rem 0.875rem !important;
          }
          .masa-mobile-ledger table,
          .masa-mobile-ledger tbody {
            display: block !important;
            width: 100% !important;
          }
          .masa-mobile-ledger thead {
            display: none !important;
          }
          .masa-mobile-ledger #expense-tbody {
            display: flex !important;
            flex-direction: column !important;
            gap: 0.625rem !important;
            border: 0 !important;
          }
          .masa-mobile-ledger #expense-tbody > tr {
            display: grid !important;
            grid-template-columns: minmax(0, 1fr) auto !important;
            column-gap: 0.65rem !important;
            row-gap: 0.45rem !important;
            align-items: start !important;
            padding: 0.85rem !important;
            border-radius: 0.85rem !important;
            background-color: #040504 !important;
            border: 1px solid rgba(57, 255, 20, 0.18) !important;
          }
          .masa-mobile-ledger #expense-tbody > tr > td {
            display: block !important;
            padding: 0 !important;
            border: 0 !important;
          }
          /* Empty-state row stays centered across full card */
          .masa-mobile-ledger #expense-tbody > tr > td[colspan] {
            grid-column: 1 / -1 !important;
            text-align: center !important;
            padding: 1.25rem 0.5rem !important;
          }
          /* Cell 1 (Top-Left): Name, Due Countdown, Dad Req, Payment Note */
          .masa-mobile-ledger #expense-tbody > tr > td:nth-child(1) {
            grid-column: 1 !important;
            grid-row: 1 !important;
            min-width: 0 !important;
          }
          .masa-mobile-ledger #expense-tbody > tr > td:nth-child(1) > .font-medium {
            font-size: 0.9rem !important;
            line-height: 1.3 !important;
            font-weight: 600 !important;
          }
          /* Cell 4 (Top-Right): Bold Peso Amount immediately visible */
          .masa-mobile-ledger #expense-tbody > tr > td:nth-child(4) {
            grid-column: 2 !important;
            grid-row: 1 !important;
            text-align: right !important;
            font-size: 0.98rem !important;
            line-height: 1.3 !important;
            white-space: nowrap !important;
            padding-top: 1px !important;
          }
          /* Cell 2 (Middle): Category chip + full-width subtle divider above action row */
          .masa-mobile-ledger #expense-tbody > tr > td:nth-child(2) {
            grid-column: 1 / -1 !important;
            grid-row: 2 !important;
            padding-bottom: 0.5rem !important;
            border-bottom: 1px solid rgba(57, 255, 20, 0.12) !important;
          }
          .masa-mobile-ledger #expense-tbody > tr > td:nth-child(2) > span {
            font-size: 10px !important;
            padding: 2px 8px !important;
          }
          /* Bottom Action Row: Status + Receipt (Left) & Delete (Right) */
          .masa-mobile-ledger #expense-tbody > tr > td:nth-child(3) {
            grid-column: 1 !important;
            grid-row: 3 !important;
            padding-top: 0.25rem !important;
            align-self: center !important;
          }
          .masa-mobile-ledger #expense-tbody > tr > td:nth-child(5) {
            grid-column: 2 !important;
            grid-row: 3 !important;
            padding-top: 0.25rem !important;
            justify-self: end !important;
            align-self: center !important;
          }

          /* 6. Keep Toasts & Shared-Receipt Drawer Above Mobile Bottom Nav Bar */
          #toast {
            left: 0.75rem !important;
            right: 0.75rem !important;
            bottom: calc(80px + env(safe-area-inset-bottom, 0px)) !important;
            max-width: none !important;
          }
          #masa-shared-drawer {
            bottom: calc(80px + env(safe-area-inset-bottom, 0px)) !important;
          }
        }
      `;
    }
  }


  // -------------------------------------------------------------------------
  // 12. AUTO-CONNECT ON PLAIN URL + URL-ENCODED #sync= LINK REPAIR
  // -------------------------------------------------------------------------
  const CLOUD_CONFIG_STORAGE_KEY = 'masa_ph_cloud_config_v1';
  const MANUAL_DISCONNECT_KEY = 'masa_manual_disconnect_v1';
  const AUTO_CONN_RELOAD_KEY = 'masa_auto_conn_reload_v1';

  const DEFAULT_CLOUD_ROOM = 'masa-personal-vault';
  const DEFAULT_CLOUD_CONFIG = {
    apiKey: 'AIzaSyDMEdZpWIq806f4kUMAa1QIRsIQ-svwROI',
    authDomain: 'masa-budget.firebaseapp.com',
    projectId: 'masa-budget',
    storageBucket: 'masa-budget.firebasestorage.app',
    messagingSenderId: '865011847244',
    appId: '1:865011847244:web:d541d3d3e362e8bf6064e9',
  };

  function tryDecodeAnySyncHash() {
    try {
      const hash = window.location.hash || '';
      const rawMatch = hash.match(/#sync=([^&]+)/);
      if (!rawMatch || !rawMatch[1]) return null;
      const cleanB64 = decodeURIComponent(rawMatch[1]).replace(/\s+/g, '');
      const jsonStr = decodeURIComponent(escape(atob(cleanB64)));
      const parsed = JSON.parse(jsonStr);
      if (parsed && parsed.config && parsed.config.apiKey && parsed.config.projectId) {
        const cleanRoom =
          String(parsed.room || DEFAULT_CLOUD_ROOM).replace(/[^a-zA-Z0-9_-]/g, '') ||
          DEFAULT_CLOUD_ROOM;
        return { config: parsed.config, room: cleanRoom, cleanB64 };
      }
    } catch (_) {}
    return null;
  }

  // Runs synchronously at module evaluation so index.html's DOMContentLoaded init()
  // picks up the saved cloud config on the very first load (pull-first, zero overwrite).
  function seedDefaultCloudConfigSync() {
    try {
      const hashPayload = tryDecodeAnySyncHash();
      if (hashPayload) {
        localStorage.removeItem(MANUAL_DISCONNECT_KEY);
        localStorage.setItem(
          CLOUD_CONFIG_STORAGE_KEY,
          JSON.stringify({ config: hashPayload.config, room: hashPayload.room })
        );
        if (window.location.hash !== '#sync=' + hashPayload.cleanB64) {
          try {
            history.replaceState(null, '', '#sync=' + hashPayload.cleanB64);
          } catch (_) {}
        }
        return true;
      }

      if (localStorage.getItem(MANUAL_DISCONNECT_KEY) === '1') {
        return false;
      }

      const existing = localStorage.getItem(CLOUD_CONFIG_STORAGE_KEY);
      if (!existing && DEFAULT_CLOUD_CONFIG.apiKey && DEFAULT_CLOUD_CONFIG.projectId) {
        localStorage.setItem(
          CLOUD_CONFIG_STORAGE_KEY,
          JSON.stringify({ config: DEFAULT_CLOUD_CONFIG, room: DEFAULT_CLOUD_ROOM })
        );
        return true;
      }
    } catch (_) {}
    return false;
  }

  // Seed immediately before DOMContentLoaded fires
  seedDefaultCloudConfigSync();

  function setupCloudAutoConnectHooks() {
    // Respect intentional Disconnect inside Vault Settings
    document.getElementById('btn-disconnect-cloud')?.addEventListener(
      'click',
      () => {
        try {
          localStorage.setItem(MANUAL_DISCONNECT_KEY, '1');
          sessionStorage.removeItem(AUTO_CONN_RELOAD_KEY);
        } catch (_) {}
      },
      true
    );

    // Clicking "Connect & Go Online" clears manual disconnect and auto-fills default config if left blank
    document.getElementById('btn-connect-cloud')?.addEventListener(
      'click',
      () => {
        try {
          localStorage.removeItem(MANUAL_DISCONNECT_KEY);
        } catch (_) {}
        const cfgInput = document.getElementById('cloud-config-input');
        const roomInput = document.getElementById('cloud-room-id');
        if (cfgInput && !cfgInput.value.trim()) {
          cfgInput.value = JSON.stringify(DEFAULT_CLOUD_CONFIG);
        }
        if (roomInput && !roomInput.value.trim()) {
          roomInput.value = DEFAULT_CLOUD_ROOM;
        }
      },
      true
    );

    // Fallback: if index.html's init() already ran before masa-updates.js loaded on a brand-new device,
    // trigger a single clean reload so index.html boots straight into pull-first cloud sync.
    setTimeout(() => {
      try {
        if (navigator.onLine === false) return;
        if (localStorage.getItem(MANUAL_DISCONNECT_KEY) === '1') return;
        if (!localStorage.getItem(CLOUD_CONFIG_STORAGE_KEY)) return;

        const badgeTxt = (document.getElementById('cloud-sync-badge')?.textContent || '').trim();
        const pillTxt = (document.getElementById('top-right-cloud-label')?.textContent || '').trim();
        const stillLocalOnly =
          pillTxt === 'OFFLINE' && (badgeTxt === 'Local Only' || badgeTxt === 'Not Connected');

        if (stillLocalOnly && !sessionStorage.getItem(AUTO_CONN_RELOAD_KEY)) {
          sessionStorage.setItem(AUTO_CONN_RELOAD_KEY, '1');
          window.location.reload();
        } else if (pillTxt !== 'OFFLINE') {
          sessionStorage.removeItem(AUTO_CONN_RELOAD_KEY);
        }
      } catch (_) {}
    }, 350);
  }

  // -------------------------------------------------------------------------
  // BOOTSTRAP
  // -------------------------------------------------------------------------
  function initUpdates() {
    injectStyles();
    ensurePwaHeadTags();
    registerServiceWorker();
    setupCloudAutoConnectHooks();
    ensureTopBarClean();
    setupInstallButton();
    setupStealthPrivacyMode();
    setupReceiptOcrUI();
    setupReceiptCaptureHooks();
    setupGalleryAndStorageMeterUI();
    setupBiometricQuickUnlock();
    setupRentBufferSweepObserver();
    setupCalendarAlarmButton();
    setupShareCardButton();
    setupMobileLayoutPolish();
    setupMobileBottomNav();
    checkIncomingSharedReceipt();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(initUpdates, 0));
  } else {
    setTimeout(initUpdates, 0);
  }
})();
/* ==========================================================================
   MASA VAULT — v7.4 PATCH: FULL-WIDTH DARK GLASS LEDGER EXCESS + 3-LAYER OCR
   - Mounts full-width ABOVE the Expense Ledger <table> (zero column squish)
   - Luminous dark-glass UI matching MASA Vault aesthetic + sleek row pills
   - 3-layer proof scanner: deep localStorage -> IndexedDB -> live Ref # viewer
   - Leaves Sister-in-Law Payback Tracker 100% untouched
   - Preserves v5 cloud sync & v6.1 Remaining From Dad math
   ========================================================================== */
(function initMasaLedgerProofExcessV74() {
  if (window.__MASA_SURPLUS_SWEEP_V7__) return;
  window.__MASA_SURPLUS_SWEEP_V7__ = true;

  const PANEL_ID = 'masa-v7-surplus-panel';
  const STORAGE_PREFIX = 'masa_surplus_v7_';
  const ROW_BADGE_CLASS = 'v74-row-excess-wrap';
  const MODAL_BTN_ID = 'v74-modal-scan-btn';

  let isRendering = false;
  let isScanningAll = false;
  let scanProgressPct = 0;
  let lastRenderSig = '';
  let lastClickedBill = null;
  let statusNotice = '';

  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const fmtPHP = (n) => {
    const val = Number(n) || 0;
    const abs = Math.abs(val);
    const hasCents = Math.round(abs * 100) % 100 !== 0;
    const formatted = abs.toLocaleString('en-PH', {
      minimumFractionDigits: hasCents ? 2 : 0,
      maximumFractionDigits: 2
    });
    return (val < 0 ? '-₱' : '₱') + formatted;
  };

  const parsePHP = (str) => {
    if (typeof str === 'number') return Number.isFinite(str) ? str : 0;
    const cleaned = String(str || '').replace(/[^0-9.-]/g, '');
    const val = parseFloat(cleaned);
    return Number.isFinite(val) ? val : 0;
  };

  function slugify(name, fallbackIdx) {
    return (
      String(name || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || `bill_${fallbackIdx}`
    );
  }

  function getActiveMonthKey() {
    const activeTab = document.querySelector(
      '[data-month].active, .month-tab.active, button[aria-selected="true"]'
    );
    const raw = activeTab
      ? activeTab.dataset.month || activeTab.textContent || 'default'
      : 'default';
    return raw.replace(/active/i, '').trim().toLowerCase().replace(/\s+/g, '_') || 'default';
  }

  function findVaultState() {
    const candidates = [
      window.vaultData,
      window.appData,
      window.budgetData,
      window.state,
      window.data,
      window.DB
    ].filter((obj) => obj && typeof obj === 'object');

    for (const obj of candidates) {
      if (obj.months || obj.expenses || obj.items || obj.transfers) {
        return { obj, storageKey: null };
      }
    }

    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || key.startsWith(STORAGE_PREFIX) || /firebase/i.test(key)) continue;
        const raw = localStorage.getItem(key);
        if (!raw || raw[0] !== '{') continue;
        try {
          const parsed = JSON.parse(raw);
          if (parsed && (parsed.months || parsed.expenses || parsed.items || parsed.transfers)) {
            return { obj: parsed, storageKey: key };
          }
        } catch (_) {}
      }
    } catch (_) {}
    return { obj: null, storageKey: null };
  }

  function loadV7Store(monthKey) {
    const { obj } = findVaultState();
    let store = null;
    if (obj && obj.surplusV7 && obj.surplusV7[monthKey]) {
      store = obj.surplusV7[monthKey];
    } else {
      try {
        const raw = localStorage.getItem(STORAGE_PREFIX + monthKey);
        if (raw) store = JSON.parse(raw);
      } catch (_) {}
    }
    if (!store || typeof store !== 'object') store = {};
    if (!store.askedBaseline || typeof store.askedBaseline !== 'object') store.askedBaseline = {};
    if (!store.ocrActuals || typeof store.ocrActuals !== 'object') store.ocrActuals = {};
    if (!store.overrides || typeof store.overrides !== 'object') store.overrides = {};
    return store;
  }

  function saveV7Store(monthKey, data, skipCloud) {
    try {
      localStorage.setItem(STORAGE_PREFIX + monthKey, JSON.stringify(data));
    } catch (_) {}

    const { obj, storageKey } = findVaultState();
    if (obj) {
      if (!obj.surplusV7 || typeof obj.surplusV7 !== 'object') obj.surplusV7 = {};
      obj.surplusV7[monthKey] = data;
      if (storageKey) {
        try { localStorage.setItem(storageKey, JSON.stringify(obj)); } catch (_) {}
      }
      if (!skipCloud) triggerCloudSync();
    }
  }

  function triggerCloudSync() {
    const syncFns = [
      window.saveToCloud,
      window.syncToCloud,
      window.pushToCloud,
      window.saveVault,
      window.saveState,
      window.saveData
    ];
    for (const fn of syncFns) {
      if (typeof fn === 'function') {
        try { fn(); break; } catch (_) {}
      }
    }
  }

  function ensureTesseract() {
    if (window.Tesseract && typeof window.Tesseract.recognize === 'function') {
      return Promise.resolve(window.Tesseract);
    }
    return new Promise((resolve, reject) => {
      const existing = document.getElementById('masa-v74-tesseract-cdn');
      if (existing) {
        const check = setInterval(() => {
          if (window.Tesseract) {
            clearInterval(check);
            resolve(window.Tesseract);
          }
        }, 200);
        setTimeout(() => { clearInterval(check); reject(new Error('OCR load timeout')); }, 15000);
        return;
      }
      const s = document.createElement('script');
      s.id = 'masa-v74-tesseract-cdn';
      s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('No Tesseract')));
      s.onerror = () => reject(new Error('Failed to load Tesseract'));
      document.head.appendChild(s);
    });
  }

  // Smart OCR parser for PH utility bills (Meralco/Water/GFiber) & GCash/Maya/Bank receipts
  function extractPaidAmountFromOcr(rawText, askedBudget) {
    if (!rawText || typeof rawText !== 'string') return 0;

    // Strip ads, account numbers, reference numbers, and phone numbers
    const cleaned = rawText
      .split(/\r?\n/)
      .filter(
        (line) =>
          !/extra\s+bilis|extra\s+p|maya\s+easy\s+credit|up\s+to\s+p|get\s+extra|ref(?:erence)?\s*(?:no|#|num)|account\s*(?:no|#)|customer\s+account|meter\s+no/i.test(
            line
          )
      )
      .join('\n');

    const maxReasonable = askedBudget > 0 ? Math.max(askedBudget * 2.5, askedBudget + 5000) : 250000;
    const isPlausible = (val) => val >= 10 && val <= maxReasonable;

    // Priority 1: Explicitly labeled total/paid lines
    const labeledPatterns = [
      /(?:total\s+amount\s+due|please\s+pay|amount\s+paid|total\s+paid|you\s+paid|amount\s+sent|total\s+amount\s+sent|total\s+payment|charges\s+for\s+this\s+billing\s+period|total\s+due|amount\s+due|successfully\s+paid|successfully\s+sent|transfer\s+amount)\s*[:\-]?\s*(?:PHP|Php|₱|P)?\s*([\d,]+(?:\.\d{2})?)/gi,
      /(?:^|\n)\s*(?:amount|total)\s*[:\-]?\s*(?:PHP|Php|₱|P)?\s*([\d,]+(?:\.\d{2})?)/gi
    ];

    for (const regex of labeledPatterns) {
      let match;
      while ((match = regex.exec(cleaned)) !== null) {
        const val = round2(parsePHP(match[1]));
        if (isPlausible(val)) return val;
      }
    }

    // Priority 2: Currency-prefixed amounts with exact cents (e.g. ₱5,101.18, PHP 1,499.00)
    const currencyMatches = [];
    const currRegex = /(?:₱|PHP|Php|\bP)\s*([\d,]+\.\d{2})\b/g;
    let m;
    while ((m = currRegex.exec(cleaned)) !== null) {
      const val = round2(parsePHP(m[1]));
      if (isPlausible(val)) currencyMatches.push(val);
    }
    if (currencyMatches.length) {
      if (askedBudget > 0) {
        currencyMatches.sort((a, b) => Math.abs(a - askedBudget) - Math.abs(b - askedBudget));
        return currencyMatches[0];
      }
      return Math.max(...currencyMatches);
    }

    // Priority 3: Standalone decimal amounts (GCash/Maya big centered total without ₱ read cleanly)
    const decMatches = [];
    const decRegex = /\b(\d{1,3}(?:,\d{3})+\.\d{2}|\d{3,5}\.\d{2})\b/g;
    while ((m = decRegex.exec(cleaned)) !== null) {
      const val = round2(parsePHP(m[1]));
      if (isPlausible(val)) decMatches.push(val);
    }
    if (decMatches.length) {
      if (askedBudget > 0) {
        decMatches.sort((a, b) => Math.abs(a - askedBudget) - Math.abs(b - askedBudget));
        return decMatches[0];
      }
      return Math.max(...decMatches);
    }

    return 0;
  }

  function findLiveDomBillRows() {
    const deleteEls = Array.from(document.querySelectorAll('button, a, span, td, div')).filter((el) => {
      if (el.closest('#' + PANEL_ID)) return false;
      return el.children.length === 0 && (el.textContent || '').trim() === 'Delete';
    });

    const rows = [];
    const seen = new Set();

    for (const delEl of deleteEls) {
      let row = delEl.parentElement;
      for (let depth = 0; depth < 4 && row; depth++) {
        const txt = row.textContent || '';
        const hasPeso = /₱[\d,]+/.test(txt);
        const hasStatus = /\b(Paid|Pending|Scheduled)\b/i.test(txt);
        const delCount = Array.from(row.querySelectorAll('button, a, span, td, div')).filter(
          (n) => n.children.length === 0 && (n.textContent || '').trim() === 'Delete'
        ).length;

        if (hasPeso && hasStatus && delCount === 1) {
          if (!seen.has(row)) {
            seen.add(row);
            rows.push(row);
          }
          break;
        }
        row = row.parentElement;
      }
    }
    return rows;
  }

  function findRowRefButton(row) {
    if (!row) return null;
    const candidates = Array.from(row.querySelectorAll('button, a, span, div')).filter((el) => {
      if (el.closest('.' + ROW_BADGE_CLASS)) return false;
      const t = (el.textContent || '').trim();
      return t.length < 40 && (/Ref\s*#[A-Za-z0-9_-]+/i.test(t) || (/receipt|proof/i.test(t) && /📷/.test(t)));
    });
    // Prefer the innermost clickable button/element
    const btn = candidates.find((el) => el.tagName === 'BUTTON' || el.tagName === 'A');
    return btn || candidates[candidates.length - 1] || null;
  }

  function parseBillFromRow(row, idx) {
    const leaves = Array.from(row.querySelectorAll('*')).filter((el) => {
      if (el.closest('.' + ROW_BADGE_CLASS)) return false;
      return el.children.length === 0 && (el.textContent || '').trim().length > 0;
    });

    const pesoLeaves = leaves.filter((el) => /^₱[\d,]+(?:\.\d+)?$/.test(el.textContent.trim()));
    if (!pesoLeaves.length) return null;
    const domAmt = parsePHP(pesoLeaves[pesoLeaves.length - 1].textContent);
    if (domAmt <= 0) return null;

    const titleLeaf = leaves.find((el) => {
      const t = el.textContent.trim();
      if (t.length < 2) return false;
      if (/^₱[\d,]+(?:\.\d+)?$/.test(t)) return false;
      if (/^(Delete|Paid|Pending|Scheduled|\+ Due Day|Due |OVERDUE|Ref #|Dad Req)/i.test(t)) return false;
      if (
        /^(Housing & Rent|Utilities & WiFi|Food & Groceries|Water & Laundry|Transport & Travel|Health & Personal|Rent|Insurance|Medical|Personal|Transport|Utilities|Food)$/i.test(
          t
        )
      ) {
        return false;
      }
      return true;
    });

    const name = titleLeaf ? titleLeaf.textContent.trim() : `Bill ${idx + 1}`;
    const rowText = row.textContent || '';
    const refMatch = rowText.match(/Ref\s*#([A-Za-z0-9_-]+)/i);
    const dadReqMatch = rowText.match(/Dad\s+Req\s*₱([\d,]+(?:\.\d+)?)/i);
    const isSilBuffer = /Dad\s+Req.*\+\s*₱[\d,]+\s*SIL/i.test(rowText);
    const refBtn = findRowRefButton(row);

    return {
      row,
      titleLeaf,
      refBtn,
      id: slugify(name, idx),
      name,
      domAmt,
      ref: refMatch ? refMatch[1] : '',
      hasProofPill: Boolean(refMatch || refBtn),
      nativeDadReq: dadReqMatch ? parsePHP(dadReqMatch[1]) : 0,
      isSilBuffer
    };
  }

  function getActiveStateItems(obj, monthKey) {
    if (!obj) return [];
    if (obj.months && typeof obj.months === 'object') {
      const keys = Object.keys(obj.months);
      const chosen =
        obj.activeMonth ||
        obj.currentMonth ||
        keys.find((k) => monthKey.includes(k.toLowerCase())) ||
        keys[keys.length - 1];
      const m = obj.months[chosen] || {};
      return m.expenses || m.items || m.rows || [];
    }
    return obj.expenses || obj.items || obj.rows || [];
  }

  function extractBills(monthKey) {
    const { obj } = findVaultState();
    const v7 = loadV7Store(monthKey);
    const domRows = findLiveDomBillRows();
    const stateItems = getActiveStateItems(obj, monthKey);
    const bills = [];
    let baselineDirty = false;

    domRows.forEach((row, idx) => {
      const parsed = parseBillFromRow(row, idx);
      if (!parsed) return;

      const stateMatch = Array.isArray(stateItems)
        ? stateItems.find((it) => {
            const sName = String(it.name || it.title || it.label || '').trim().toLowerCase();
            return (
              sName === parsed.name.toLowerCase() ||
              slugify(sName, -1) === parsed.id ||
              (parsed.ref && JSON.stringify(it).includes(parsed.ref))
            );
          })
        : null;

      const id = stateMatch?.id ? String(stateMatch.id) : parsed.id;
      const ledgerAmt = parsed.domAmt;

      let inferredAsked = parsed.nativeDadReq > 0 ? parsed.nativeDadReq : ledgerAmt;
      if (stateMatch) {
        const explicitAsked =
          stateMatch.dadRequest ??
          stateMatch.dadAmount ??
          stateMatch.requestAmount ??
          stateMatch.budgeted ??
          stateMatch.asked;
        if (explicitAsked !== undefined && explicitAsked !== null && explicitAsked !== '') {
          inferredAsked = Number(explicitAsked) || inferredAsked;
        } else if (Number(stateMatch.buffer || stateMatch.rentBuffer) > 0 && inferredAsked === ledgerAmt) {
          inferredAsked = ledgerAmt + Number(stateMatch.buffer || stateMatch.rentBuffer);
        }
      }
      if (/rent/i.test(parsed.name) && ledgerAmt === 20000 && inferredAsked === 20000) {
        inferredAsked = 25000;
      }

      if (v7.askedBaseline[id] === undefined && inferredAsked > 0) {
        v7.askedBaseline[id] = round2(inferredAsked);
        baselineDirty = true;
      }

      const lockedAsked = v7.askedBaseline[id] !== undefined ? Number(v7.askedBaseline[id]) : inferredAsked;
      const proofPaid = v7.ocrActuals[id] !== undefined ? Number(v7.ocrActuals[id]) : null;
      const ov = v7.overrides[id];

      const asked = round2(ov && ov.asked !== undefined ? Number(ov.asked) : lockedAsked);
      const hasManualActual = ov && ov.actual !== undefined;
      const actual = round2(
        hasManualActual ? Number(ov.actual) : proofPaid !== null ? proofPaid : ledgerAmt
      );

      bills.push({
        id,
        name: parsed.name,
        row: parsed.row,
        titleLeaf: parsed.titleLeaf,
        refBtn: parsed.refBtn,
        ref: parsed.ref,
        hasProofPill: parsed.hasProofPill,
        isSilBuffer: parsed.isSilBuffer || (/rent/i.test(parsed.name) && asked === 25000 && actual === 20000),
        stateItem: stateMatch,
        asked,
        actual,
        proofPaid,
        hasProofScan: proofPaid !== null || hasManualActual,
        surplus: round2(asked - actual)
      });
    });

    if (baselineDirty) {
      saveV7Store(monthKey, v7, true);
    }
    return { bills, v7, obj };
  }

  // Layer 1 & 2: Deep recursive search across ALL localStorage, window state, and IndexedDB
  function isImageString(val) {
    return (
      typeof val === 'string' &&
      (val.startsWith('data:image/') ||
        val.startsWith('blob:') ||
        /^https?:\/\/.*(firebasestorage|googleusercontent|\.(png|jpe?g|webp|gif))/i.test(val))
    );
  }

  function matchContextToBill(contextStr, bills, proofMap) {
    const ctx = String(contextStr || '').toLowerCase();
    if (!ctx) return null;
    for (const b of bills) {
      if (proofMap.has(b.id)) continue;
      if (b.ref && b.ref.length >= 4 && ctx.includes(b.ref.toLowerCase())) return b;
      if (b.id && b.id.length >= 3 && ctx.includes(b.id.toLowerCase())) return b;
      const shortName = b.name.toLowerCase().replace(/\(.*?\)/g, '').trim();
      if (shortName.length >= 4 && ctx.includes(shortName)) return b;
    }
    return null;
  }

  function deepWalkForProofs(node, ctxPath, bills, proofMap, visited, depth) {
    if (!node || depth > 8) return;
    if (isImageString(node) || node instanceof Blob) {
      const matched = matchContextToBill(ctxPath, bills, proofMap);
      if (matched) proofMap.set(matched.id, node);
      return;
    }
    if (typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    // Check if this object itself holds an image + identifying metadata
    const objKeys = Object.keys(node);
    let directImg = null;
    let metaBits = [ctxPath];

    for (const k of objKeys) {
      const v = node[k];
      if (!directImg && (isImageString(v) || v instanceof Blob)) {
        directImg = v;
      } else if (typeof v === 'string' && v.length < 180) {
        metaBits.push(k, v);
      } else if (typeof v === 'number') {
        metaBits.push(String(v));
      }
    }

    if (directImg) {
      const matched = matchContextToBill(metaBits.join(' '), bills, proofMap);
      if (matched) proofMap.set(matched.id, directImg);
    }

    for (const k of objKeys) {
      const v = node[k];
      if (v && typeof v === 'object') {
        deepWalkForProofs(v, `${ctxPath} ${k}`, bills, proofMap, visited, depth + 1);
      } else if (isImageString(v)) {
        deepWalkForProofs(v, `${ctxPath} ${k}`, bills, proofMap, visited, depth + 1);
      }
    }
  }

  async function collectStoredProofMap(bills, stateObj) {
    const proofMap = new Map();
    const visited = new WeakSet();

    // 1. Check state object & window globals recursively
    if (stateObj) deepWalkForProofs(stateObj, 'state', bills, proofMap, visited, 0);
    [window.vaultData, window.appData, window.budgetData, window.state, window.receipts, window.proofs]
      .filter(Boolean)
      .forEach((g, idx) => deepWalkForProofs(g, `win_${idx}`, bills, proofMap, visited, 0));

    // 2. Scan ALL localStorage entries recursively
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || key.startsWith(STORAGE_PREFIX) || /firebase:authUser/i.test(key)) continue;
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        if (isImageString(raw)) {
          const m = matchContextToBill(key, bills, proofMap);
          if (m) proofMap.set(m.id, raw);
        } else if ((raw[0] === '{' || raw[0] === '[') && (raw.includes('data:image/') || raw.includes('firebasestorage') || /receipt|proof|masa|budget|vault/i.test(key))) {
          try {
            const parsed = JSON.parse(raw);
            deepWalkForProofs(parsed, key, bills, proofMap, visited, 0);
          } catch (_) {}
        }
      }
    } catch (_) {}

    // 3. Scan IndexedDB stores recursively
    const remainingNeeded = bills.filter((b) => b.hasProofPill && !b.isSilBuffer && !proofMap.has(b.id));
    if (remainingNeeded.length > 0 && window.indexedDB && typeof indexedDB.databases === 'function') {
      try {
        const dbs = await indexedDB.databases();
        for (const dbInfo of dbs) {
          if (!dbInfo.name || /firebaseLocalStorageDb/i.test(dbInfo.name)) continue;
          await new Promise((resolve) => {
            const req = indexedDB.open(dbInfo.name);
            req.onerror = () => resolve();
            req.onsuccess = () => {
              const db = req.result;
              const storeNames = Array.from(db.objectStoreNames || []);
              if (!storeNames.length) { db.close(); return resolve(); }
              let pending = storeNames.length;
              storeNames.forEach((sName) => {
                try {
                  const tx = db.transaction(sName, 'readonly');
                  const cursorReq = tx.objectStore(sName).openCursor();
                  cursorReq.onsuccess = (ev) => {
                    const cursor = ev.target.result;
                    if (cursor) {
                      deepWalkForProofs(cursor.value, `${sName} ${cursor.key}`, bills, proofMap, visited, 0);
                      cursor.continue();
                    } else if (--pending <= 0) {
                      db.close();
                      resolve();
                    }
                  };
                  cursorReq.onerror = () => { if (--pending <= 0) { db.close(); resolve(); } };
                } catch (_) {
                  if (--pending <= 0) { db.close(); resolve(); }
                }
              });
            };
          });
        }
      } catch (_) {}
    }

    return proofMap;
  }

  // Layer 3: Live Proof-Viewer Reader (works even when proofs live in Firestore or private closures)
  function getVisibleProofImages() {
    return Array.from(document.querySelectorAll('img')).filter((img) => {
      if (!img.src || img.closest('#' + PANEL_ID)) return false;
      if (!isImageString(img.src)) return false;
      const st = window.getComputedStyle(img);
      if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
      const rect = img.getBoundingClientRect();
      return rect.width >= 90 && rect.height >= 90;
    });
  }

  function closeOpenProofModal(proofImg) {
    let container = proofImg ? proofImg.parentElement : null;
    for (let i = 0; i < 6 && container && container !== document.body; i++) {
      const closeBtn = Array.from(container.querySelectorAll('button, a, [role="button"]')).find((el) => {
        if (el.id === MODAL_BTN_ID) return false;
        const txt = (el.textContent || '').trim();
        const aria = (el.getAttribute('aria-label') || '').toLowerCase();
        return /^(×|✕|✖|x|close|done|back)$/i.test(txt) || aria.includes('close');
      });
      if (closeBtn) {
        closeBtn.click();
        return;
      }
      container = container.parentElement;
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    if (proofImg) {
      const fixedOverlay = proofImg.closest('[class*="fixed"], [class*="modal"], [class*="overlay"]');
      if (fixedOverlay) fixedOverlay.click();
    }
  }

  async function captureProofViaRefClick(bill) {
    if (!bill || !bill.refBtn) return null;
    const beforeSet = new Set(getVisibleProofImages().map((i) => i.src));

    // Trigger the app's own Ref # proof viewer
    bill.refBtn.click();

    let foundImg = null;
    const deadline = Date.now() + 2600;
    while (Date.now() < deadline) {
      const visible = getVisibleProofImages();
      const fresh = visible.find((img) => !beforeSet.has(img.src)) || visible[visible.length - 1];
      if (fresh && fresh.complete && fresh.naturalWidth > 40) {
        foundImg = fresh;
        break;
      }
      await sleep(90);
    }

    let capturedSrc = null;
    if (foundImg) {
      capturedSrc = foundImg.src;
      closeOpenProofModal(foundImg);
      await sleep(220);
    } else {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      await sleep(150);
    }

    return capturedSrc;
  }

  async function scanProofForBill(bill, imageSource) {
    if (!bill || !imageSource) return 0;
    const tess = await ensureTesseract();
    const res = await tess.recognize(imageSource, 'eng');
    const text = res?.data?.text || res?.text || '';
    const detected = extractPaidAmountFromOcr(text, bill.asked);

    if (detected > 0) {
      const monthKey = getActiveMonthKey();
      const store = loadV7Store(monthKey);
      store.ocrActuals[bill.id] = detected;
      if (!store.askedBaseline[bill.id] && bill.asked > 0) {
        store.askedBaseline[bill.id] = bill.asked;
      }
      if (store.overrides[bill.id] && store.overrides[bill.id].actual !== undefined) {
        delete store.overrides[bill.id].actual;
        if (Object.keys(store.overrides[bill.id]).length === 0) delete store.overrides[bill.id];
      }
      const asked = store.overrides[bill.id]?.asked ?? store.askedBaseline[bill.id] ?? bill.asked;
      const diff = round2(asked - detected);
      statusNotice = `Scanned ${bill.name}: Proof ${fmtPHP(detected)} vs Asked ${fmtPHP(asked)} → Excess ${
        diff >= 0 ? '+' : ''
      }${fmtPHP(diff)}`;
      saveV7Store(monthKey, store);
      lastRenderSig = '';
      renderLedgerExcess();
      return detected;
    }
    return 0;
  }

  async function scanAllUploadedProofs() {
    if (isScanningAll) return;
    isScanningAll = true;
    scanProgressPct = 8;
    statusNotice = 'Checking uploaded proofs across storage & receipts...';
    lastRenderSig = '';
    renderLedgerExcess();

    try {
      const monthKey = getActiveMonthKey();
      const { bills, obj } = extractBills(monthKey);
      const nonSilProofBills = bills.filter((b) => !b.isSilBuffer && (b.hasProofPill || b.ref));

      if (!nonSilProofBills.length) {
        statusNotice = 'No uploaded proof receipts found on bills yet — upload a screenshot on any bill to auto-calculate excess.';
        return;
      }

      // Layer 1 & 2: Deep storage / IndexedDB lookup
      const proofMap = await collectStoredProofMap(nonSilProofBills, obj);

      let scannedCount = 0;
      const total = nonSilProofBills.length;

      for (let i = 0; i < total; i++) {
        const b = nonSilProofBills[i];
        scanProgressPct = Math.round(((i + 0.3) / total) * 100);
        statusNotice = `Scanning proof ${i + 1}/${total}: ${b.name}...`;
        lastRenderSig = '';
        renderLedgerExcess();

        let imgSrc = proofMap.get(b.id);
        // Layer 3 fallback: read directly from the Ref # proof viewer if not in local storage
        if (!imgSrc && b.refBtn) {
          imgSrc = await captureProofViaRefClick(b);
        }

        if (imgSrc) {
          try {
            const val = await scanProofForBill(b, imgSrc);
            if (val > 0) scannedCount++;
          } catch (_) {}
        }
        scanProgressPct = Math.round(((i + 1) / total) * 100);
      }

      statusNotice =
        scannedCount > 0
          ? `Scanned ${scannedCount}/${total} uploaded proof${scannedCount > 1 ? 's' : ''} — row badges & Expected Bill Excess updated.`
          : 'Found uploaded proofs but OCR could not read a clear peso total — tap ✎ on any bill to set exact Paid amount.';
    } finally {
      isScanningAll = false;
      scanProgressPct = 0;
      lastRenderSig = '';
      renderLedgerExcess();
    }
  }

  function installUploadAndClickTrackers() {
    if (window.__MASA_V74_TRACKERS__) return;
    window.__MASA_V74_TRACKERS__ = true;

    document.addEventListener(
      'click',
      (ev) => {
        if (isScanningAll) return;
        const target = ev.target && ev.target.closest ? ev.target.closest('button, label, a, span, div') : null;
        if (!target || target.closest('#' + PANEL_ID)) return;

        const liveRows = findLiveDomBillRows();
        const matchedRow = liveRows.find((r) => r.contains(target));
        if (!matchedRow) return;

        const parsed = parseBillFromRow(matchedRow, 0);
        if (!parsed) return;

        const monthKey = getActiveMonthKey();
        const { bills } = extractBills(monthKey);
        const matched = bills.find((b) => b.id === parsed.id || b.name.toLowerCase() === parsed.name.toLowerCase());

        lastClickedBill = {
          id: matched ? matched.id : parsed.id,
          name: matched ? matched.name : parsed.name,
          asked: matched ? matched.asked : parsed.domAmt,
          ref: parsed.ref,
          ts: Date.now()
        };
      },
      true
    );

    document.addEventListener(
      'change',
      (ev) => {
        const input = ev.target;
        if (!input || input.tagName !== 'INPUT' || input.type !== 'file') return;
        const file = input.files && input.files[0];
        if (!file || !/^image\//i.test(file.type)) return;

        const active =
          lastClickedBill && Date.now() - lastClickedBill.ts < 120000 ? { ...lastClickedBill } : null;
        if (!active) return;

        statusNotice = `Scanning newly uploaded proof for ${active.name}...`;
        lastRenderSig = '';
        renderLedgerExcess();
        scanProofForBill(active, file).catch(() => {});
      },
      true
    );
  }

  function hookNativeTesseract() {
    const tess = window.Tesseract;
    if (!tess || typeof tess.recognize !== 'function' || tess.recognize.__v74Hooked) return;

    const origRecognize = tess.recognize.bind(tess);
    tess.recognize = function (...args) {
      const active =
        !isScanningAll && lastClickedBill && Date.now() - lastClickedBill.ts < 120000
          ? { ...lastClickedBill }
          : null;
      const p = origRecognize(...args);
      if (p && typeof p.then === 'function' && active) {
        p.then((res) => {
          const text = res?.data?.text || res?.text || '';
          if (!text) return;
          const detected = extractPaidAmountFromOcr(text, active.asked);
          if (detected > 0) {
            const monthKey = getActiveMonthKey();
            const store = loadV7Store(monthKey);
            store.ocrActuals[active.id] = detected;
            if (!store.askedBaseline[active.id] && active.asked > 0) {
              store.askedBaseline[active.id] = active.asked;
            }
            const asked = store.overrides[active.id]?.asked ?? store.askedBaseline[active.id] ?? active.asked;
            const diff = round2(asked - detected);
            statusNotice = `Auto-scanned ${active.name}: Proof ${fmtPHP(detected)} → Excess ${
              diff >= 0 ? '+' : ''
            }${fmtPHP(diff)}`;
            saveV7Store(monthKey, store);
            lastRenderSig = '';
            renderLedgerExcess();
          }
        }).catch(() => {});
      }
      return p;
    };
    tess.recognize.__v74Hooked = true;
  }

  function watchOpenProofModal() {
    if (isScanningAll) return;
    if (!lastClickedBill || Date.now() - lastClickedBill.ts > 300000) return;

    const modalImgs = getVisibleProofImages().filter((img) => {
      const rect = img.getBoundingClientRect();
      return rect.width >= 180 && rect.height >= 180;
    });

    const existingBtn = document.getElementById(MODAL_BTN_ID);
    if (!modalImgs.length) {
      if (existingBtn) existingBtn.remove();
      return;
    }

    const activeImg = modalImgs[modalImgs.length - 1];
    if (existingBtn && existingBtn.dataset.billId === lastClickedBill.id) return;
    if (existingBtn) existingBtn.remove();

    const btn = document.createElement('button');
    btn.id = MODAL_BTN_ID;
    btn.type = 'button';
    btn.dataset.billId = lastClickedBill.id;
    btn.textContent = `⚡ Scan Proof for ${lastClickedBill.name} → Calc Excess`;
    btn.style.cssText =
      'position:fixed;bottom:22px;left:50%;transform:translateX(-50%);z-index:999999;background:linear-gradient(135deg,#39ff14,#16d947);color:#041206;border:none;border-radius:999px;padding:10px 20px;font-weight:700;font-size:13px;cursor:pointer;box-shadow:0 8px 28px rgba(57,255,20,0.35);';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Scanning proof...';
      try {
        const val = await scanProofForBill(lastClickedBill, activeImg.src);
        btn.textContent = val > 0 ? `✓ Saved Proof ${fmtPHP(val)} — Excess Updated!` : 'Could not detect amount (use ✎ in Ledger)';
        setTimeout(() => btn.remove(), 2200);
      } catch (_) {
        btn.textContent = 'Scan failed — use ✎ in Ledger';
        setTimeout(() => btn.remove(), 2200);
      }
    });
    document.body.appendChild(btn);
  }

  function injectStyles() {
    const oldStyle = document.getElementById('masa-v7-styles');
    if (oldStyle) oldStyle.remove();
    if (document.getElementById('masa-v74-styles')) return;

    const style = document.createElement('style');
    style.id = 'masa-v74-styles';
    style.textContent = `
      #${PANEL_ID} {
        position: relative;
        width: 100%;
        margin: 0 0 14px 0;
        padding: 14px 18px;
        border-radius: 14px;
        background: radial-gradient(120% 140% at 12% 0%, rgba(57, 255, 20, 0.08), rgba(10, 15, 11, 0.94) 52%, rgba(8, 11, 9, 0.98) 100%);
        border: 1px solid rgba(57, 255, 20, 0.2);
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(160, 255, 140, 0.14);
        color: #e8f5e9;
        font-family: inherit;
        box-sizing: border-box;
        overflow: hidden;
      }
      #${PANEL_ID}::before {
        content: '';
        position: absolute;
        top: 0;
        left: 24px;
        right: 24px;
        height: 1px;
        background: linear-gradient(90deg, transparent, rgba(57, 255, 20, 0.65), rgba(251, 191, 36, 0.35), transparent);
        pointer-events: none;
      }
      #${PANEL_ID} .v74-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
      }
      #${PANEL_ID} .v74-stats {
        display: flex;
        flex-wrap: wrap;
        align-items: stretch;
        gap: 10px;
        flex: 1 1 520px;
      }
      #${PANEL_ID} .v7-stat {
        flex: 1 1 135px;
        background: linear-gradient(180deg, rgba(255, 255, 255, 0.045), rgba(255, 255, 255, 0.015));
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 10px;
        padding: 9px 13px;
        transition: border-color 0.2s ease, transform 0.2s ease;
      }
      #${PANEL_ID} .v7-stat:hover {
        border-color: rgba(57, 255, 20, 0.28);
      }
      #${PANEL_ID} .v7-stat.highlight-excess {
        background: linear-gradient(180deg, rgba(57, 255, 20, 0.11), rgba(14, 28, 16, 0.55));
        border-color: rgba(57, 255, 20, 0.32);
      }
      #${PANEL_ID} .v7-stat-label {
        font-size: 9.5px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: #8ea490;
      }
      #${PANEL_ID} .v7-stat-val {
        font-size: 17px;
        font-weight: 800;
        margin-top: 3px;
        letter-spacing: -0.01em;
        font-variant-numeric: tabular-nums;
      }
      #${PANEL_ID} .v7-green { color: #39ff14; text-shadow: 0 0 14px rgba(57, 255, 20, 0.32); }
      #${PANEL_ID} .v7-amber { color: #fbbf24; text-shadow: 0 0 12px rgba(251, 191, 36, 0.25); }
      #${PANEL_ID} .v7-red { color: #f87171; }
      #${PANEL_ID} .v7-muted { color: #9ab09c; }
      #${PANEL_ID} .v74-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      #${PANEL_ID} .v74-btn {
        cursor: pointer;
        border-radius: 9px;
        font-size: 12px;
        font-weight: 700;
        padding: 9px 14px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: rgba(255, 255, 255, 0.04);
        color: #dbe8dc;
        transition: all 0.16s ease;
        white-space: nowrap;
      }
      #${PANEL_ID} .v74-btn:hover:not(:disabled) {
        border-color: rgba(57, 255, 20, 0.45);
        background: rgba(57, 255, 20, 0.1);
        color: #ffffff;
      }
      #${PANEL_ID} .v74-btn.primary {
        background: linear-gradient(135deg, #39ff14 0%, #19d949 100%);
        color: #041305;
        border-color: rgba(140, 255, 120, 0.65);
        box-shadow: 0 4px 18px rgba(57, 255, 20, 0.22);
      }
      #${PANEL_ID} .v74-btn.primary:hover:not(:disabled) {
        filter: brightness(1.06);
        box-shadow: 0 6px 22px rgba(57, 255, 20, 0.34);
        color: #031004;
      }
      #${PANEL_ID} .v74-btn:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
      #${PANEL_ID} .v74-progress-track {
        margin-top: 10px;
        height: 4px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.07);
        overflow: hidden;
      }
      #${PANEL_ID} .v74-progress-fill {
        height: 100%;
        border-radius: 999px;
        background: linear-gradient(90deg, #39ff14, #fbbf24);
        transition: width 0.25s ease;
      }
      #${PANEL_ID} .v74-notice {
        margin-top: 10px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        font-size: 11.5px;
        color: #c8f7c4;
        background: rgba(57, 255, 20, 0.07);
        border: 1px solid rgba(57, 255, 20, 0.22);
        border-radius: 8px;
        padding: 7px 11px;
      }
      #${PANEL_ID} .v74-notice-close {
        background: none;
        border: none;
        color: #8ea490;
        cursor: pointer;
        font-size: 14px;
        line-height: 1;
        padding: 0 2px;
      }
      #${PANEL_ID} .v74-notice-close:hover { color: #ffffff; }
      #${PANEL_ID} .v7-editor {
        margin-top: 12px;
        padding-top: 12px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
        display: none;
      }
      #${PANEL_ID} .v7-editor.open { display: block; }
      #${PANEL_ID} .v7-ed-row {
        display: grid;
        grid-template-columns: 1.8fr 1fr 1fr 92px;
        gap: 8px;
        align-items: center;
        margin-bottom: 6px;
        font-size: 12px;
      }
      #${PANEL_ID} .v7-ed-row input {
        width: 100%;
        box-sizing: border-box;
        background: rgba(0, 0, 0, 0.45);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 7px;
        color: #fff;
        padding: 5px 8px;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
      }
      #${PANEL_ID} .v7-ed-row input:focus {
        outline: none;
        border-color: rgba(57, 255, 20, 0.55);
      }

      /* Sleek inline per-row Expense Ledger badges */
      .${ROW_BADGE_CLASS} {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        margin-top: 6px;
      }
      .v74-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10.5px;
        font-weight: 600;
        padding: 2px 8px;
        border-radius: 6px;
        font-variant-numeric: tabular-nums;
        line-height: 1.4;
      }
      .v74-pill-asked {
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.12);
        color: #b7c9b8;
      }
      .v74-pill-proof {
        background: rgba(56, 189, 248, 0.1);
        border: 1px solid rgba(56, 189, 248, 0.3);
        color: #bae6fd;
      }
      .v74-pill-excess {
        background: rgba(57, 255, 20, 0.14);
        border: 1px solid rgba(57, 255, 20, 0.42);
        color: #39ff14;
      }
      .v74-pill-over {
        background: rgba(248, 113, 113, 0.13);
        border: 1px solid rgba(248, 113, 113, 0.42);
        color: #fca5a5;
      }
      .v74-pill-exact {
        background: rgba(148, 163, 184, 0.08);
        border: 1px solid rgba(148, 163, 184, 0.22);
        color: #94a3b8;
      }
      .v74-pill-edit {
        cursor: pointer;
        background: transparent;
        border: 1px solid rgba(255, 255, 255, 0.12);
        color: #829984;
        padding: 2px 6px;
      }
      .v74-pill-edit:hover {
        border-color: rgba(57, 255, 20, 0.5);
        color: #39ff14;
      }
    `;
    document.head.appendChild(style);
  }

  function updateRowInlineBadges(bills, monthKey) {
    bills.forEach((b) => {
      if (!b.row) return;
      // Clean up any older v7.3 badges if present
      const oldV73 = b.row.querySelector('.v73-row-excess-wrap');
      if (oldV73) oldV73.remove();

      if (b.isSilBuffer) {
        const old = b.row.querySelector('.' + ROW_BADGE_CLASS);
        if (old) old.remove();
        return;
      }

      const leftCol = b.titleLeaf?.parentElement || b.row.firstElementChild;
      if (!leftCol) return;

      let wrap = b.row.querySelector('.' + ROW_BADGE_CLASS);
      if (!wrap) {
        wrap = document.createElement('div');
        wrap.className = ROW_BADGE_CLASS;
        leftCol.appendChild(wrap);
      }

      const rowSig = `${b.asked}|${b.actual}|${b.hasProofScan}|${b.surplus}`;
      if (wrap.dataset.sig === rowSig) return;
      wrap.dataset.sig = rowSig;

      let excessHtml = '';
      if (b.hasProofScan || Math.abs(b.surplus) >= 0.01) {
        if (b.surplus > 0.009) {
          excessHtml = `<span class="v74-pill v74-pill-excess">Excess +${fmtPHP(b.surplus)}</span>`;
        } else if (b.surplus < -0.009) {
          excessHtml = `<span class="v74-pill v74-pill-over">Over ${fmtPHP(b.surplus)}</span>`;
        } else {
          excessHtml = `<span class="v74-pill v74-pill-exact">Excess ₱0</span>`;
        }
      }

      const proofHtml = b.hasProofScan
        ? `<span class="v74-pill v74-pill-proof">🧾 Paid ${fmtPHP(b.actual)}</span>`
        : '';

      wrap.innerHTML = `
        <span class="v74-pill v74-pill-asked">Asked ${fmtPHP(b.asked)}</span>
        ${proofHtml}
        ${excessHtml}
        <button type="button" class="v74-pill v74-pill-edit" title="Edit Asked or Proof Paid">✎</button>
      `;

      wrap.querySelector('.v74-pill-edit')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const askedInput = prompt(`${b.name} — Amount Asked from Dad (₱):`, String(b.asked));
        if (askedInput === null) return;
        const paidInput = prompt(`${b.name} — Actual Paid on Proof (₱):`, String(b.actual));
        if (paidInput === null) return;

        const newAsked = round2(parsePHP(askedInput));
        const newPaid = round2(parsePHP(paidInput));
        if (newAsked <= 0 || newPaid < 0) return;

        const store = loadV7Store(monthKey);
        store.overrides[b.id] = { asked: newAsked, actual: newPaid };
        const diff = round2(newAsked - newPaid);
        statusNotice = `Updated ${b.name}: Asked ${fmtPHP(newAsked)} · Paid ${fmtPHP(newPaid)} → Excess ${
          diff >= 0 ? '+' : ''
        }${fmtPHP(diff)}`;
        saveV7Store(monthKey, store);
        lastRenderSig = '';
        renderLedgerExcess();
      });
    });
  }

  // Always mount ABOVE the <table> (or its horizontal scroll wrapper) so it spans 100% full width
  function findFullWidthMountPoint(firstRow) {
    const tableEl = firstRow.closest('table');
    if (tableEl) {
      let anchor = tableEl;
      const parent = tableEl.parentElement;
      if (parent && parent !== document.body) {
        const ovX = window.getComputedStyle(parent).overflowX;
        if ((ovX === 'auto' || ovX === 'scroll') && parent.parentElement) {
          anchor = parent;
        }
      }
      return { parent: anchor.parentElement, before: anchor };
    }
    return { parent: firstRow.parentElement, before: firstRow };
  }

  function renderLedgerExcess() {
    if (isRendering) return;
    hookNativeTesseract();
    watchOpenProofModal();

    const lockVisible = Array.from(document.querySelectorAll('div, section')).some((el) => {
      const st = window.getComputedStyle(el);
      return (
        st.display !== 'none' &&
        st.visibility !== 'hidden' &&
        st.position === 'fixed' &&
        /enter\s+pin|unlock\s+vault/i.test(el.textContent || '')
      );
    });
    if (lockVisible) return;

    const monthKey = getActiveMonthKey();
    const { bills } = extractBills(monthKey);
    if (!bills.length) return;

    const firstRow = bills[0].row;
    const mount = findFullWidthMountPoint(firstRow);
    if (!mount.parent) return;

    const totalAsked = round2(bills.reduce((s, b) => s + b.asked, 0));
    const totalSpent = round2(bills.reduce((s, b) => s + b.actual, 0));
    const nonSilBills = bills.filter((b) => !b.isSilBuffer);
    const billsExcess = round2(nonSilBills.reduce((s, b) => s + b.surplus, 0));
    const rentSilBuffer = round2(bills.filter((b) => b.isSilBuffer).reduce((s, b) => s + b.surplus, 0));
    const proofCount = nonSilBills.filter((b) => b.hasProofPill).length;

    const sig = JSON.stringify({
      monthKey,
      totalAsked,
      totalSpent,
      billsExcess,
      rentSilBuffer,
      proofCount,
      isScanningAll,
      scanProgressPct,
      statusNotice,
      rows: bills.map((b) => [b.id, b.asked, b.actual, b.hasProofScan])
    });

    isRendering = true;
    try {
      injectStyles();
      updateRowInlineBadges(bills, monthKey);

      let panel = document.getElementById(PANEL_ID);
      if (panel && (panel.parentElement !== mount.parent || panel.nextSibling !== mount.before)) {
        panel.remove();
        panel = null;
      }

      if (sig === lastRenderSig && panel) return;
      lastRenderSig = sig;

      const wasEditorOpen = panel?.querySelector('.v7-editor')?.classList.contains('open');

      if (!panel) {
        panel = document.createElement('div');
        panel.id = PANEL_ID;
        mount.parent.insertBefore(panel, mount.before);
      }

      const editorRowsHtml = nonSilBills
        .map(
          (b) => `
          <div class="v7-ed-row" data-bill-id="${b.id}">
            <span>${b.name}${b.hasProofScan ? ' 🧾' : ''}</span>
            <input type="number" step="0.01" class="v7-in-asked" value="${b.asked}" />
            <input type="number" step="0.01" class="v7-in-actual" value="${b.actual}" />
            <span class="${b.surplus >= 0 ? 'v7-green' : 'v7-red'}" style="text-align:right;">
              ${b.surplus >= 0 ? '+' : ''}${fmtPHP(b.surplus)}
            </span>
          </div>`
        )
        .join('');

      panel.innerHTML = `
        <div class="v74-bar">
          <div class="v74-stats">
            <div class="v7-stat">
              <div class="v7-stat-label">Total Asked</div>
              <div class="v7-stat-val">${fmtPHP(totalAsked)}</div>
            </div>
            <div class="v7-stat">
              <div class="v7-stat-label">Proof / Actual Paid</div>
              <div class="v7-stat-val">${fmtPHP(totalSpent)}</div>
            </div>
            <div class="v7-stat ${billsExcess > 0 ? 'highlight-excess' : ''}">
              <div class="v7-stat-label">Expected Bill Excess</div>
              <div class="v7-stat-val ${billsExcess > 0 ? 'v7-green' : billsExcess < 0 ? 'v7-red' : 'v7-amber'}">
                ${billsExcess >= 0 ? '+' : ''}${fmtPHP(billsExcess)}
              </div>
            </div>
            ${
              rentSilBuffer > 0
                ? `<div class="v7-stat">
                     <div class="v7-stat-label">Rent Buffer (In SIL)</div>
                     <div class="v7-stat-val v7-muted">+${fmtPHP(rentSilBuffer)}</div>
                   </div>`
                : ''
            }
          </div>

          <div class="v74-actions">
            <button type="button" class="v74-btn primary" id="v74-scan-all" ${isScanningAll ? 'disabled' : ''}>
              ${isScanningAll ? `Scanning (${scanProgressPct}%)...` : `⚡ Scan Uploaded Proofs${proofCount ? ` (${proofCount})` : ''}`}
            </button>
            <button type="button" class="v74-btn" id="v74-toggle-editor">
              ${wasEditorOpen ? 'Close Edit' : '✎ Edit Asked / Paid'}
            </button>
          </div>
        </div>

        ${
          isScanningAll
            ? `<div class="v74-progress-track"><div class="v74-progress-fill" style="width:${scanProgressPct}%"></div></div>`
            : ''
        }

        ${
          statusNotice
            ? `<div class="v74-notice">
                 <span>🧾 ${statusNotice}</span>
                 <button type="button" class="v74-notice-close" id="v74-dismiss-notice" title="Dismiss">×</button>
               </div>`
            : ''
        }

        <div class="v7-editor ${wasEditorOpen ? 'open' : ''}">
          <div class="v7-ed-row" style="font-weight:700;color:#8ea490;font-size:10px;text-transform:uppercase;">
            <span>Bill</span>
            <span>Asked (₱)</span>
            <span>Proof Paid (₱)</span>
            <span style="text-align:right;">Excess</span>
          </div>
          ${editorRowsHtml}
          <div style="margin-top:10px;display:flex;gap:8px;">
            <button type="button" class="v74-btn primary" id="v74-save-bills">Save Asked vs. Paid</button>
            <button type="button" class="v74-btn" id="v74-reset-bills">Reset Scans & Edits</button>
          </div>
        </div>
      `;

      panel.querySelector('#v74-scan-all')?.addEventListener('click', () => {
        scanAllUploadedProofs();
      });

      panel.querySelector('#v74-toggle-editor')?.addEventListener('click', () => {
        const ed = panel.querySelector('.v7-editor');
        const open = ed.classList.toggle('open');
        panel.querySelector('#v74-toggle-editor').textContent = open ? 'Close Edit' : '✎ Edit Asked / Paid';
      });

      panel.querySelector('#v74-dismiss-notice')?.addEventListener('click', () => {
        statusNotice = '';
        lastRenderSig = '';
        renderLedgerExcess();
      });

      panel.querySelector('#v74-save-bills')?.addEventListener('click', () => {
        const store = loadV7Store(monthKey);
        panel.querySelectorAll('.v7-ed-row[data-bill-id]').forEach((row) => {
          const id = row.dataset.billId;
          const asked = round2(parsePHP(row.querySelector('.v7-in-asked')?.value));
          const actual = round2(parsePHP(row.querySelector('.v7-in-actual')?.value));
          store.overrides[id] = { asked, actual };
        });
        statusNotice = 'Saved Asked vs. Proof Paid values.';
        saveV7Store(monthKey, store);
        lastRenderSig = '';
        renderLedgerExcess();
      });

      panel.querySelector('#v74-reset-bills')?.addEventListener('click', () => {
        const store = loadV7Store(monthKey);
        store.overrides = {};
        store.ocrActuals = {};
        statusNotice = '';
        saveV7Store(monthKey, store);
        lastRenderSig = '';
        renderLedgerExcess();
      });
    } finally {
      isRendering = false;
    }
  }

  const observer = new MutationObserver((mutations) => {
    const insideOwn = mutations.every(
      (m) =>
        m.target &&
        m.target.closest &&
        (m.target.closest('#' + PANEL_ID) || m.target.closest('.' + ROW_BADGE_CLASS))
    );
    if (!insideOwn) renderLedgerExcess();
  });

  function startV74() {
    installUploadAndClickTrackers();
    hookNativeTesseract();
    renderLedgerExcess();
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }
    setInterval(renderLedgerExcess, 1800);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startV74);
  } else {
    startV74();
  }
})();
/* ==========================================================================
   MASA VAULT — v6.1 PATCH: TRUE FULL-MONTH "REMAINING FROM DAD" MATH FIX
   Syncs with v7.2 Asked baselines so actual bill savings (e.g. Meralco
   ₱5,101.18 vs ₱7,000 asked) stay as buffer instead of shrinking Dad's balance.
   Formula: Remaining From Dad = Max(0, Full-Month Asked - Total Received)
   ========================================================================== */
(function initMasaDadRemainingFixV6() {
  if (window.__MASA_DAD_FIX_V6__) return;
  window.__MASA_DAD_FIX_V6__ = true;

  const V7_PANEL_ID = 'masa-v7-surplus-panel';
  const V7_STORAGE_PREFIX = 'masa_surplus_v7_';

  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

  const fmtPHP = (n) => {
    const val = Math.max(0, round2(n));
    const hasCents = Math.round(val * 100) % 100 !== 0;
    return '₱' + val.toLocaleString('en-PH', {
      minimumFractionDigits: hasCents ? 2 : 0,
      maximumFractionDigits: 2
    });
  };

  const parsePHP = (str) => {
    if (typeof str === 'number') return Number.isFinite(str) ? str : 0;
    const cleaned = String(str || '').replace(/[^0-9.-]/g, '');
    const val = parseFloat(cleaned);
    return Number.isFinite(val) ? val : 0;
  };

  function slugify(name, fallbackIdx) {
    return (
      String(name || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || `bill_${fallbackIdx}`
    );
  }

  function getActiveMonthKey() {
    const activeTab = document.querySelector(
      '[data-month].active, .month-tab.active, button[aria-selected="true"]'
    );
    const raw = activeTab
      ? activeTab.dataset.month || activeTab.textContent || 'default'
      : 'default';
    return raw.replace(/active/i, '').trim().toLowerCase().replace(/\s+/g, '_') || 'default';
  }

  function getActiveMonthLabel() {
    const activeTab = document.querySelector(
      '[data-month].active, .month-tab.active, button[aria-selected="true"]'
    );
    return activeTab
      ? (activeTab.textContent || activeTab.dataset.month || '').replace(/active/i, '').trim()
      : 'Current Month';
  }

  function findVaultState() {
    const candidates = [
      window.vaultData,
      window.appData,
      window.budgetData,
      window.state,
      window.data,
      window.DB
    ].filter((obj) => obj && typeof obj === 'object');

    for (const obj of candidates) {
      if (obj.months || obj.expenses || obj.items || obj.transfers) return obj;
    }

    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || key.startsWith(V7_STORAGE_PREFIX) || /firebase/i.test(key)) continue;
        const raw = localStorage.getItem(key);
        if (!raw || raw[0] !== '{') continue;
        try {
          const parsed = JSON.parse(raw);
          if (parsed && (parsed.months || parsed.expenses || parsed.items || parsed.transfers)) {
            return parsed;
          }
        } catch (_) {}
      }
    } catch (_) {}
    return null;
  }

  function getV7Store(store, monthKey) {
    if (store && store.surplusV7 && store.surplusV7[monthKey]) {
      return store.surplusV7[monthKey];
    }
    try {
      const raw = localStorage.getItem(V7_STORAGE_PREFIX + monthKey);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return null;
  }

  function getActiveMonthArrays(store, monthKey) {
    if (!store) return { items: [], transfers: [] };

    if (store.months && typeof store.months === 'object') {
      const monthKeys = Object.keys(store.months);
      let chosenKey = store.activeMonth || store.currentMonth;
      if (!chosenKey || !store.months[chosenKey]) {
        chosenKey =
          monthKeys.find((k) => {
            const m = store.months[k];
            const label = String(m?.label || m?.name || k).toLowerCase().replace(/\s+/g, '_');
            return monthKey && (label.includes(monthKey) || monthKey.includes(label));
          }) || monthKeys[monthKeys.length - 1];
      }
      const mObj = store.months[chosenKey] || {};
      return {
        items: Array.isArray(mObj.expenses || mObj.items || mObj.rows)
          ? mObj.expenses || mObj.items || mObj.rows
          : [],
        transfers: Array.isArray(mObj.transfers || mObj.inflows || mObj.funds)
          ? mObj.transfers || mObj.inflows || mObj.funds
          : []
      };
    }

    return {
      items: Array.isArray(store.expenses || store.items || store.rows)
        ? store.expenses || store.items || store.rows
        : [],
      transfers: Array.isArray(store.transfers || store.inflows || store.funds)
        ? store.transfers || store.inflows || store.funds
        : []
    };
  }

  function readV7PanelTotalAsked() {
    const panel = document.getElementById(V7_PANEL_ID);
    if (!panel) return 0;
    const stats = Array.from(panel.querySelectorAll('.v7-stat'));
    const askedStat = stats.find((s) => /total\s+asked/i.test(s.textContent || ''));
    const valEl = askedStat?.querySelector('.v7-stat-val');
    return valEl ? round2(parsePHP(valEl.textContent)) : 0;
  }

  function computeDadMetrics() {
    const store = findVaultState();
    const monthKey = getActiveMonthKey();
    const v7 = getV7Store(store, monthKey);
    const { items, transfers } = getActiveMonthArrays(store, monthKey);

    let fullDadRequest = readV7PanelTotalAsked();

    if (fullDadRequest <= 0 && items.length > 0) {
      let sumAsked = 0;
      items.forEach((item, idx) => {
        const name = String(item.name || item.title || item.label || `Bill ${idx + 1}`).trim();
        const id = String(item.id || slugify(name, idx));
        const actual = Number(item.amount ?? item.cost ?? item.actual ?? 0) || 0;

        const v7OverrideAsked = v7?.overrides?.[id]?.asked;
        const v7BaseAsked = v7?.askedBaseline?.[id];

        let dadAmt;
        if (v7OverrideAsked !== undefined && v7OverrideAsked !== null) {
          dadAmt = Number(v7OverrideAsked) || 0;
        } else if (v7BaseAsked !== undefined && v7BaseAsked !== null) {
          dadAmt = Number(v7BaseAsked) || 0;
        } else {
          const explicitDad =
            item.dadRequest ?? item.dadAmount ?? item.requestAmount ?? item.budgeted ?? item.asked;
          dadAmt =
            explicitDad !== undefined && explicitDad !== null && explicitDad !== ''
              ? Number(explicitDad) || 0
              : actual;

          const itemBuffer = Number(item.buffer ?? item.rentBuffer ?? 0) || 0;
          if (dadAmt === actual && itemBuffer > 0) {
            dadAmt = actual + itemBuffer;
          } else if (dadAmt === actual && /rent/i.test(name) && actual === 20000) {
            dadAmt = actual + (Number(store?.rentBuffer) > 0 ? Number(store.rentBuffer) : 5000);
          }
        }
        sumAsked += dadAmt;
      });
      fullDadRequest = round2(sumAsked);
    }

    const allCards = Array.from(document.querySelectorAll('div, section, article')).filter(
      (el) => !el.closest('#' + V7_PANEL_ID)
    );

    if (fullDadRequest <= 0) {
      const budgetCard = allCards.find((el) => {
        if (el.children.length > 6) return false;
        const txt = (el.textContent || '').trim();
        return /^TOTAL MONTH BUDGET/i.test(txt) && txt.includes('₱');
      });
      if (budgetCard) {
        const amtEl = Array.from(budgetCard.querySelectorAll('*')).find((el) =>
          /^₱[\d,]+(?:\.\d+)?$/.test((el.textContent || '').trim())
        );
        const domBudget = amtEl ? parsePHP(amtEl.textContent) : 0;
        if (domBudget > 0) {
          const has20kRent = Array.from(document.querySelectorAll('tr, .ledger-row, .expense-row, .expense-card')).some(
            (r) => /rent/i.test(r.textContent || '') && /20,000/.test(r.textContent || '')
          );
          fullDadRequest = round2(domBudget + (has20kRent ? 5000 : 0));
        }
      }
    }

    let domFunds = 0;
    const fundsCard = allCards.find((el) => {
      if (el.children.length > 6) return false;
      const txt = (el.textContent || '').trim();
      return /^FUNDS AVAILABLE/i.test(txt) && txt.includes('₱');
    });
    if (fundsCard) {
      const amtEl = Array.from(fundsCard.querySelectorAll('*')).find((el) =>
        /^₱[\d,]+(?:\.\d+)?$/.test((el.textContent || '').trim())
      );
      if (amtEl) domFunds = round2(parsePHP(amtEl.textContent));
    }

    const arrayFunds = round2(
      transfers.reduce((sum, t) => sum + (Number(t.amount ?? t.php ?? t.value ?? 0) || 0), 0)
    );
    const totalReceived = transfers.length > 0 ? Math.max(arrayFunds, domFunds) : domFunds;
    const remainingFromDad = round2(Math.max(0, fullDadRequest - totalReceived));

    return { fullDadRequest, totalReceived, remainingFromDad };
  }

  let isPatching = false;
  function applyDadCardFix() {
    if (isPatching) return;
    const metrics = computeDadMetrics();
    if (metrics.fullDadRequest <= 0) return;

    const cards = Array.from(document.querySelectorAll('div, section, article')).filter(
      (el) => !el.closest('#' + V7_PANEL_ID)
    );
    const dadCard = cards.find((el) => {
      if (el.children.length > 6) return false;
      const txt = (el.textContent || '').trim();
      return /^REMAINING FROM DAD/i.test(txt) && txt.includes('₱');
    });
    if (!dadCard) return;

    isPatching = true;
    try {
      const leafEls = Array.from(dadCard.querySelectorAll('*')).filter(
        (el) => el.children.length === 0 && (el.textContent || '').trim().length > 0
      );

      const valueEl = leafEls.find((el) => /^₱[\d,]+(?:\.\d+)?$/.test(el.textContent.trim()));
      const targetVal = fmtPHP(metrics.remainingFromDad);
      if (valueEl && valueEl.textContent.trim() !== targetVal) {
        valueEl.textContent = targetVal;
      }

      const subEl = leafEls.find(
        (el) => el !== valueEl && !/^REMAINING FROM DAD$/i.test(el.textContent.trim()) && el.textContent.includes('₱')
      );
      if (subEl) {
        const targetSub =
          metrics.remainingFromDad === 0 && metrics.totalReceived > 0
            ? `${fmtPHP(metrics.fullDadRequest)} asked − ${fmtPHP(metrics.totalReceived)} received · Settled ✓`
            : `${fmtPHP(metrics.fullDadRequest)} asked − ${fmtPHP(metrics.totalReceived)} received`;
        if (subEl.textContent.trim() !== targetSub) {
          subEl.textContent = targetSub;
        }
      }
    } finally {
      isPatching = false;
    }
  }

  function hookClipboardAndShareCard() {
    if (typeof window.copyPendingRequest === 'function' && !window.copyPendingRequest.__v6Wrapped) {
      const origCopy = window.copyPendingRequest;
      window.copyPendingRequest = function (...args) {
        const m = computeDadMetrics();
        const res = origCopy.apply(this, args);
        if (m.fullDadRequest > 0 && navigator.clipboard && navigator.clipboard.writeText) {
          setTimeout(() => {
            navigator.clipboard
              .readText()
              .then((existing) => {
                if (!existing) {
                  navigator.clipboard.writeText(
                    [
                      `MASA BUDGET SUMMARY (${getActiveMonthLabel()})`,
                      `• Full Month Request: ${fmtPHP(m.fullDadRequest)}`,
                      `• Received So Far: ${fmtPHP(m.totalReceived)}`,
                      `• Remaining From Dad: ${fmtPHP(m.remainingFromDad)}`
                    ].join('\n')
                  );
                  return;
                }
                const updated = existing
                  .replace(
                    /Remaining(?:\s+From\s+Dad|\s+Balance)?\s*:\s*₱[\d,]+(?:\.\d+)?/i,
                    `Remaining From Dad: ${fmtPHP(m.remainingFromDad)}`
                  )
                  .replace(
                    /Total\s+Pending\s*:\s*₱[\d,]+(?:\.\d+)?/i,
                    `Remaining From Dad: ${fmtPHP(m.remainingFromDad)} (${fmtPHP(m.fullDadRequest)} asked − ${fmtPHP(m.totalReceived)} received)`
                  );
                if (updated !== existing) {
                  navigator.clipboard.writeText(updated);
                }
              })
              .catch(() => {});
          }, 60);
        }
        return res;
      };
      window.copyPendingRequest.__v6Wrapped = true;
    }

    if (!CanvasRenderingContext2D.prototype.__v6FillTextHooked) {
      const origFillText = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
        let out = text;
        if (typeof text === 'string' && /^₱0(?:\.00)?$/.test(text.trim())) {
          const m = computeDadMetrics();
          if (this.canvas && this.canvas.width >= 600 && m.totalReceived > 0 && m.remainingFromDad > 0) {
            out = fmtPHP(m.remainingFromDad);
          }
        }
        return origFillText.call(this, out, x, y, maxWidth);
      };
      CanvasRenderingContext2D.prototype.__v6FillTextHooked = true;
    }
  }

  const observer = new MutationObserver(() => {
    applyDadCardFix();
    hookClipboardAndShareCard();
  });

  function startV6() {
    applyDadCardFix();
    hookClipboardAndShareCard();
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
    setInterval(applyDadCardFix, 1500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startV6);
  } else {
    startV6();
  }
})();
/* ==========================================================================
   MASA VAULT — v10 UNIFIED UPDATE
   Preserves 100% of v5 sync, v6.1 Dad math, and v7.4 Ledger Excess OCR.
   Includes:
   1. Shared Firebase Auth & Room Session helper (zero MutationObserver loops)
   2. Inbuilt Calorie & PH Barcode Tracker with LIVE Phone <-> PC Firestore Sync
      (collection: `masa_calories/{vaultId}` with smart cross-device merging)
   3. Removes unused "PARTIAL PAYMENTS & RUNNING BALANCE" card completely
   4. Cleans "GO 100% ONLINE & PIN SETTINGS" modal behind "Advanced Setup"
   5. 1 GB Sharded Receipt Storage (`masa_receipts`) + IndexedDB thumbnail cache
   6. Bottom-left "v10 ✓" badge (tap to clear stale PWA cache & pull updates)
   ========================================================================== */
(function initMasaUnifiedV10() {
  if (window.__MASA_UNIFIED_V10__) return;
  window.__MASA_UNIFIED_V10__ = true;

  const HIDDEN_CLASS = 'masa-v10-hidden';
  const BADGE_ID = 'masa-v10-live-badge';
  const SECTION_ID = 'masa-v10-calorie-section';
  const SCANNER_EL_ID = 'masa-v10-qr-reader';

  const CAL_STORAGE_KEY = 'masa_calorie_vault_v8'; // Reuses existing phone logs automatically
  const CAL_COLLECTION = 'masa_calories';
  const SHARD_COLLECTION = 'masa_receipts';
  const SHARD_PREFIX = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" data-masa-shard="';
  const SHARD_SUFFIX = '"></svg>';
  const IDB_NAME = 'masa_receipt_shards_v9';
  const IDB_STORE = 'shards';
  const SHARD_META_KEY = 'masa_shard_meta_v9';

  const PH_QUICK_STAPLES = [
    { name: 'White Rice (1 cup cooked)', cal: 205, p: 4.3, c: 44.5, f: 0.4, serving: '1 cup (158g)' },
    { name: 'Boiled Egg (1 large)', cal: 78, p: 6.3, c: 0.6, f: 5.3, serving: '1 egg' },
    { name: 'Chicken Breast (100g cooked)', cal: 165, p: 31, c: 0, f: 3.6, serving: '100g' },
    { name: 'Rolled Oats (50g dry)', cal: 190, p: 6.5, c: 34, f: 3.5, serving: '50g' },
    { name: 'Century Tuna Flakes in Oil (1 can)', cal: 220, p: 24, c: 2, f: 13, serving: '155g can' },
    { name: 'Samyang Buldak Carbonara (1 pack)', cal: 550, p: 8, c: 84, f: 20, serving: '130g pack' }
  ];

  // Shared Firebase session cache
  let cachedProjectInfo = null;

  // Calorie tracker state
  let activeDate = getLocalDateStr(new Date());
  let isCollapsed = false;
  let activeChipTab = 'staples';
  let scannerInstance = null;
  let isScannerRunning = false;
  let scanCooldown = false;
  let toastMsg = '';
  let lastLoggedEntryId = null;
  let pendingUnknownBarcode = null;
  let previewItem = null;
  let searchResults = [];
  let isSearching = false;
  let calSyncState = 'Connecting...'; // 'Synced' | 'Syncing...' | 'Local only' | error
  let calSyncedRoom = '';
  let isCalSyncing = false;
  let deferredCalRender = false;

  // Storage & settings state
  let showAdvancedSetup = false;
  let isShardingNow = false;
  let shardStatusMsg = '';
  const memoryShardCache = new Map();
  const inFlightFetches = new Map();

  // --------------------------------------------------------------------------
  // 0. General Utilities
  // --------------------------------------------------------------------------
  const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

  function getLocalDateStr(d) {
    const dt = d instanceof Date ? d : new Date(d);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }

  function shiftDate(dateStr, deltaDays) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return getLocalDateStr(new Date(y, m - 1, d + deltaDays));
  }

  function formatDisplayDate(dateStr) {
    const today = getLocalDateStr(new Date());
    if (dateStr === today) return 'Today';
    if (dateStr === shiftDate(today, -1)) return 'Yesterday';
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function formatShortDay(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short' });
  }

  function escHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function setHidden(el, shouldHide) {
    if (!el) return;
    if (shouldHide) {
      if (!el.classList.contains(HIDDEN_CLASS)) el.classList.add(HIDDEN_CLASS);
    } else if (el.classList.contains(HIDDEN_CLASS)) {
      el.classList.remove(HIDDEN_CLASS);
    }
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isLockScreenVisible() {
    const nodes = document.querySelectorAll('div, section');
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.id === SECTION_ID) continue;
      const st = window.getComputedStyle(el);
      if (st.position === 'fixed' && st.display !== 'none' && st.visibility !== 'hidden') {
        if (/vault\s+locked|enter\s+pin|unlock\s+vault/i.test(el.textContent || '')) return true;
      }
    }
    return false;
  }

  // --------------------------------------------------------------------------
  // 1. Shared Firebase Session & Active Room Discovery
  // --------------------------------------------------------------------------
  function detectActiveVaultRoomId() {
    // 1. Check live DOM online badge ("100% Online · masa-personal-vault")
    const badges = document.querySelectorAll('span, div, button');
    for (let i = 0; i < badges.length; i++) {
      const el = badges[i];
      if (el.children.length > 1) continue;
      const txt = (el.textContent || '').trim();
      const m = txt.match(/100%\s*Online\s*[·•\-|]\s*([a-zA-Z0-9_-]{3,60})/i);
      if (m) return m[1];
    }

    // 2. Check VAULT ROOM ID input field in Settings modal
    const inputs = document.querySelectorAll('input[type="text"], input:not([type])');
    for (let i = 0; i < inputs.length; i++) {
      const inp = inputs[i];
      const val = (inp.value || '').trim();
      if (/^masa-[a-z0-9_-]{3,50}$/i.test(val)) return val;
    }

    // 3. Check localStorage keys for saved room/vault ID
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        const v = (localStorage.getItem(k) || '').trim();
        if (/room|vault/i.test(k || '') && /^[a-z0-9_-]{3,60}$/i.test(v)) return v;
        if (v.includes('masa-personal-vault')) return 'masa-personal-vault';
      }
    } catch (_) {}

    return 'masa-personal-vault';
  }

  async function getFirebaseAuthSession() {
    let authUser = null;

    if (window.indexedDB) {
      try {
        authUser = await new Promise((resolve) => {
          const req = indexedDB.open('firebaseLocalStorageDb');
          req.onerror = () => resolve(null);
          req.onsuccess = () => {
            const db = req.result;
            const stores = Array.from(db.objectStoreNames || []);
            if (!stores.length) {
              db.close();
              return resolve(null);
            }
            const storeName = stores.includes('firebaseLocalStorage') ? 'firebaseLocalStorage' : stores[0];
            try {
              const tx = db.transaction(storeName, 'readonly');
              const cursorReq = tx.objectStore(storeName).openCursor();
              cursorReq.onsuccess = (ev) => {
                const cursor = ev.target.result;
                if (cursor) {
                  const val = cursor.value?.value || cursor.value;
                  if (val?.stsTokenManager?.accessToken) {
                    db.close();
                    return resolve(val);
                  }
                  cursor.continue();
                } else {
                  db.close();
                  resolve(null);
                }
              };
              cursorReq.onerror = () => { db.close(); resolve(null); };
            } catch (_) {
              db.close();
              resolve(null);
            }
          };
        });
      } catch (_) {}
    }

    if (!authUser) {
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('firebase:authUser:')) {
            const parsed = JSON.parse(localStorage.getItem(k) || 'null');
            if (parsed?.stsTokenManager?.accessToken) {
              authUser = parsed;
              break;
            }
          }
        }
      } catch (_) {}
    }

    if (!cachedProjectInfo || !cachedProjectInfo.projectId) {
      let projectId = window.firebase?.apps?.[0]?.options?.projectId || '';
      let apiKey = authUser?.apiKey || window.firebase?.apps?.[0]?.options?.apiKey || '';

      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          const v = localStorage.getItem(k) || '';
          if (!projectId && v.includes('projectId')) {
            const pm = v.match(/"?projectId"?\s*:\s*"([^"]+)"/);
            if (pm) projectId = pm[1];
          }
          if (!apiKey && v.includes('apiKey')) {
            const am = v.match(/"?apiKey"?\s*:\s*"(AIza[^"]+)"/);
            if (am) apiKey = am[1];
          }
        }
      } catch (_) {}

      // Fallback: inspect loaded scripts/HTML for embedded Firebase config
      if (!projectId || !apiKey) {
        const sources = ['./masa-updates.js', './index.html'];
        for (const srcUrl of sources) {
          if (projectId && apiKey) break;
          try {
            const txt = await fetch(srcUrl).then((r) => (r.ok ? r.text() : ''));
            if (!projectId) {
              const pm = txt.match(/["']?projectId["']?\s*:\s*["']([a-z0-9-]+)["']/i);
              if (pm) projectId = pm[1];
            }
            if (!apiKey) {
              const am = txt.match(/["']?apiKey["']?\s*:\s*["'](AIza[0-9A-Za-z_-]+)["']/);
              if (am) apiKey = am[1];
            }
          } catch (_) {}
        }
      }

      if (projectId) cachedProjectInfo = { projectId, apiKey };
    }

    const projectId = cachedProjectInfo?.projectId || '';
    const apiKey = cachedProjectInfo?.apiKey || authUser?.apiKey || '';
    const vaultId = detectActiveVaultRoomId();

    let token = authUser?.stsTokenManager?.accessToken || '';
    const exp = Number(authUser?.stsTokenManager?.expirationTime || 0);
    const refreshToken = authUser?.stsTokenManager?.refreshToken || '';

    if (refreshToken && apiKey && (!token || (exp > 0 && Date.now() > exp - 60000))) {
      try {
        const resp = await fetch(
          `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(refreshToken)}`
          }
        );
        if (resp.ok) {
          const data = await resp.json();
          if (data.id_token) token = data.id_token;
        }
      } catch (_) {}
    }

    return { projectId, apiKey, token, vaultId };
  }

  // --------------------------------------------------------------------------
  // 2. Calorie Store + Real-Time Cross-Device Firestore Sync (Phone <-> PC)
  // --------------------------------------------------------------------------
  function normalizeCalStore(raw) {
    const data = raw && typeof raw === 'object' ? { ...raw } : {};
    if (!data.goals || typeof data.goals !== 'object') {
      data.goals = { cal: 2000, p: 130, c: 220, f: 65 };
    }
    if (typeof data.autoLog !== 'boolean') data.autoLog = true;
    if (!data.logs || typeof data.logs !== 'object') data.logs = {};
    if (!data.customBarcodes || typeof data.customBarcodes !== 'object') data.customBarcodes = {};
    if (!Array.isArray(data.deletedIds)) data.deletedIds = [];
    if (!Array.isArray(data.deletedBarcodes)) data.deletedBarcodes = [];
    data.goalsUpdatedAt = Number(data.goalsUpdatedAt) || 0;
    data.updatedAt = Number(data.updatedAt) || 0;
    return data;
  }

  function loadCalStore() {
    try {
      const raw = localStorage.getItem(CAL_STORAGE_KEY);
      if (raw) return normalizeCalStore(JSON.parse(raw));
    } catch (_) {}
    return normalizeCalStore({});
  }

  function saveCalStoreLocal(data) {
    const normalized = normalizeCalStore(data);
    try {
      localStorage.setItem(CAL_STORAGE_KEY, JSON.stringify(normalized));
    } catch (_) {}
    return normalized;
  }

  function mergeCalStores(localRaw, remoteRaw) {
    const local = normalizeCalStore(localRaw);
    if (!remoteRaw) {
      const hasLocalData =
        Object.keys(local.logs).some((k) => Array.isArray(local.logs[k]) && local.logs[k].length > 0) ||
        Object.keys(local.customBarcodes).length > 0 ||
        local.goalsUpdatedAt > 0;
      return { merged: local, localChanged: false, remoteNeedsPush: hasLocalData };
    }

    const remote = normalizeCalStore(remoteRaw);
    const delIdSet = new Set([...remote.deletedIds, ...local.deletedIds]);
    const delBarcodeSet = new Set([...remote.deletedBarcodes, ...local.deletedBarcodes]);

    // Merge logs per day by unique entry ID (excluding tombstoned IDs)
    const allDates = new Set([...Object.keys(remote.logs), ...Object.keys(local.logs)]);
    const mergedLogs = {};
    allDates.forEach((ds) => {
      const byId = new Map();
      const rList = Array.isArray(remote.logs[ds]) ? remote.logs[ds] : [];
      const lList = Array.isArray(local.logs[ds]) ? local.logs[ds] : [];
      rList.forEach((it) => {
        if (it && it.id && !delIdSet.has(it.id)) byId.set(it.id, it);
      });
      lList.forEach((it) => {
        if (it && it.id && !delIdSet.has(it.id)) byId.set(it.id, it);
      });
      const arr = Array.from(byId.values()).sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
      if (arr.length > 0) mergedLogs[ds] = arr;
    });

    // Merge saved PH pantry barcodes
    const mergedBarcodes = {};
    Object.entries(remote.customBarcodes).forEach(([k, v]) => {
      if (v && !delBarcodeSet.has(k)) mergedBarcodes[k] = v;
    });
    Object.entries(local.customBarcodes).forEach(([k, v]) => {
      if (v && !delBarcodeSet.has(k)) mergedBarcodes[k] = v;
    });

    const useLocalGoals =
      local.goalsUpdatedAt > remote.goalsUpdatedAt ||
      (local.goalsUpdatedAt === remote.goalsUpdatedAt && local.updatedAt > remote.updatedAt);

    const merged = normalizeCalStore({
      goals: useLocalGoals ? { ...local.goals } : { ...remote.goals },
      goalsUpdatedAt: Math.max(local.goalsUpdatedAt, remote.goalsUpdatedAt),
      autoLog: local.updatedAt >= remote.updatedAt ? local.autoLog : remote.autoLog,
      logs: mergedLogs,
      customBarcodes: mergedBarcodes,
      deletedIds: Array.from(delIdSet).slice(-250),
      deletedBarcodes: Array.from(delBarcodeSet).slice(-150),
      updatedAt: Math.max(local.updatedAt, remote.updatedAt)
    });

    const sig = (s) => JSON.stringify({ g: s.goals, l: s.logs, b: s.customBarcodes, d: s.deletedIds, db: s.deletedBarcodes });
    const mergedSig = sig(merged);
    return {
      merged,
      localChanged: mergedSig !== sig(local),
      remoteNeedsPush: mergedSig !== sig(remote)
    };
  }

  async function pushCalStoreToCloud(store) {
    const session = await getFirebaseAuthSession();
    if (!session.projectId || !session.token) {
      calSyncState = 'Waiting for auth...';
      updateCalSyncBadgeOnly();
      return false;
    }

    const docId = session.vaultId.replace(/[^a-zA-Z0-9_-]/g, '_');
    calSyncedRoom = docId;
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      session.projectId
    )}/databases/(default)/documents/${CAL_COLLECTION}/${encodeURIComponent(docId)}`;

    const resp = await fetch(url, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          payload: { stringValue: JSON.stringify(store) },
          vaultId: { stringValue: docId },
          updatedAt: { stringValue: new Date().toISOString() }
        }
      })
    });

    if (!resp.ok) {
      calSyncState = `Sync error (${resp.status})`;
      updateCalSyncBadgeOnly();
      return false;
    }

    calSyncState = 'Synced';
    updateCalSyncBadgeOnly();
    return true;
  }

  async function syncCalorieWithCloud(forcePush) {
    if (isCalSyncing) return;
    isCalSyncing = true;
    if (forcePush) {
      calSyncState = 'Syncing...';
      updateCalSyncBadgeOnly();
    }

    try {
      const session = await getFirebaseAuthSession();
      if (!session.projectId || !session.token) {
        calSyncState = 'Waiting for auth...';
        updateCalSyncBadgeOnly();
        return;
      }

      const docId = session.vaultId.replace(/[^a-zA-Z0-9_-]/g, '_');
      calSyncedRoom = docId;
      const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        session.projectId
      )}/databases/(default)/documents/${CAL_COLLECTION}/${encodeURIComponent(docId)}`;

      let remoteData = null;
      const resp = await fetch(url, { headers: { Authorization: `Bearer ${session.token}` } });
      if (resp.ok) {
        const json = await resp.json();
        const payloadStr = json?.fields?.payload?.stringValue;
        if (payloadStr) {
          try { remoteData = JSON.parse(payloadStr); } catch (_) {}
        }
      } else if (resp.status !== 404) {
        calSyncState = `Sync error (${resp.status})`;
        updateCalSyncBadgeOnly();
        return;
      }

      const local = loadCalStore();
      const { merged, localChanged, remoteNeedsPush } = mergeCalStores(local, remoteData);

      if (localChanged) {
        saveCalStoreLocal(merged);
      }

      if (forcePush || remoteNeedsPush) {
        if (!merged.updatedAt) merged.updatedAt = Date.now();
        saveCalStoreLocal(merged);
        await pushCalStoreToCloud(merged);
      } else {
        calSyncState = 'Synced';
        updateCalSyncBadgeOnly();
      }

      if (localChanged) {
        safeBackgroundRenderCalSection();
      }
    } catch (_) {
      calSyncState = 'Offline (saved locally)';
      updateCalSyncBadgeOnly();
    } finally {
      isCalSyncing = false;
    }
  }

  function commitCalStoreChange(mutatorFn) {
    const store = loadCalStore();
    mutatorFn(store);
    store.updatedAt = Date.now();
    saveCalStoreLocal(store);
    renderCalSection();
    // Push to Firestore immediately so other devices see it within seconds
    syncCalorieWithCloud(true);
  }

  function safeBackgroundRenderCalSection() {
    const sec = document.getElementById(SECTION_ID);
    if (!sec || isScannerRunning) return;
    const active = document.activeElement;
    if (active && sec.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
      deferredCalRender = true;
      return;
    }
    renderCalSection();
  }

  function updateCalSyncBadgeOnly() {
    const el = document.getElementById('v10-cal-sync-btn');
    if (!el) return;
    const isOk = calSyncState === 'Synced';
    const roomTxt = calSyncedRoom ? ` · ${calSyncedRoom}` : '';
    el.textContent = isOk ? `☁ Cloud Synced${roomTxt}` : `☁ ${calSyncState}`;
    el.style.borderColor = isOk ? 'rgba(57,255,20,0.42)' : 'rgba(251,191,36,0.45)';
    el.style.color = isOk ? '#39ff14' : '#fbbf24';
  }

  function getDayEntries(store, dateStr) {
    return Array.isArray(store.logs[dateStr]) ? store.logs[dateStr] : [];
  }

  function getDayTotals(store, dateStr) {
    return getDayEntries(store, dateStr).reduce(
      (acc, it) => ({
        cal: Math.round(acc.cal + (Number(it.cal) || 0)),
        p: round1(acc.p + (Number(it.p) || 0)),
        c: round1(acc.c + (Number(it.c) || 0)),
        f: round1(acc.f + (Number(it.f) || 0))
      }),
      { cal: 0, p: 0, c: 0, f: 0 }
    );
  }

  function addEntryToDay(item, servings = 1) {
    const mult = Number(servings) > 0 ? Number(servings) : 1;
    const now = Date.now();
    const entry = {
      id: 'cal_' + now + '_' + Math.floor(Math.random() * 10000),
      createdAt: now,
      time: new Date(now).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
      name: item.name || 'Scanned Item',
      brand: item.brand || '',
      barcode: item.barcode || '',
      serving: mult === 1 ? (item.serving || '1 serving') : `${mult} × ${item.serving || '1 serving'}`,
      cal: Math.round((Number(item.cal) || 0) * mult),
      p: round1((Number(item.p) || 0) * mult),
      c: round1((Number(item.c) || 0) * mult),
      f: round1((Number(item.f) || 0) * mult)
    };

    lastLoggedEntryId = entry.id;
    toastMsg = `Logged ${entry.name} (+${entry.cal} kcal) — syncing to cloud...`;
    commitCalStoreChange((store) => {
      if (!Array.isArray(store.logs[activeDate])) store.logs[activeDate] = [];
      store.logs[activeDate].unshift(entry);
    });
  }

  function deleteEntry(entryId) {
    if (lastLoggedEntryId === entryId) lastLoggedEntryId = null;
    commitCalStoreChange((store) => {
      store.logs[activeDate] = getDayEntries(store, activeDate).filter((e) => e.id !== entryId);
      if (!store.deletedIds.includes(entryId)) store.deletedIds.push(entryId);
      store.deletedIds = store.deletedIds.slice(-250);
    });
  }

  function deletePantryBarcode(code) {
    toastMsg = `Removed #${code} from Saved PH Pantry.`;
    commitCalStoreChange((store) => {
      delete store.customBarcodes[code];
      if (!store.deletedBarcodes.includes(code)) store.deletedBarcodes.push(code);
      store.deletedBarcodes = store.deletedBarcodes.slice(-150);
    });
  }

  // Lazy-loaded scanner & OCR helpers
  function ensureHtml5QrCode() {
    if (window.Html5Qrcode) return Promise.resolve(window.Html5Qrcode);
    return new Promise((resolve, reject) => {
      const existing = document.getElementById('masa-v10-html5qr-cdn');
      if (existing) {
        const timer = setInterval(() => {
          if (window.Html5Qrcode) { clearInterval(timer); resolve(window.Html5Qrcode); }
        }, 150);
        setTimeout(() => { clearInterval(timer); reject(new Error('Scanner load timeout')); }, 15000);
        return;
      }
      const s = document.createElement('script');
      s.id = 'masa-v10-html5qr-cdn';
      s.src = 'https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js';
      s.onload = () => (window.Html5Qrcode ? resolve(window.Html5Qrcode) : reject(new Error('No Html5Qrcode')));
      s.onerror = () => reject(new Error('Failed to load barcode scanner library'));
      document.head.appendChild(s);
    });
  }

  function ensureTesseract() {
    if (window.Tesseract && typeof window.Tesseract.recognize === 'function') {
      return Promise.resolve(window.Tesseract);
    }
    return new Promise((resolve, reject) => {
      const existing = document.getElementById('masa-v10-tesseract-cdn') || document.getElementById('masa-v74-tesseract-cdn');
      if (existing) {
        const timer = setInterval(() => {
          if (window.Tesseract) { clearInterval(timer); resolve(window.Tesseract); }
        }, 200);
        setTimeout(() => { clearInterval(timer); reject(new Error('OCR timeout')); }, 15000);
        return;
      }
      const s = document.createElement('script');
      s.id = 'masa-v10-tesseract-cdn';
      s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('No Tesseract')));
      s.onerror = () => reject(new Error('Failed to load OCR'));
      document.head.appendChild(s);
    });
  }

  function normalizeOffProduct(barcode, prod) {
    if (!prod || typeof prod !== 'object') return null;
    const n = prod.nutriments || {};
    const kcalServing = Number(n['energy-kcal_serving']);
    const kcal100 =
      Number(n['energy-kcal_100g']) ||
      (Number(n['energy-kj_100g']) > 0 ? Number(n['energy-kj_100g']) / 4.184 : 0) ||
      (Number(n.energy_100g) > 0 ? Number(n.energy_100g) / 4.184 : 0);

    const servingQty = Number(prod.serving_quantity) || 0;
    let cal = 0, p = 0, c = 0, f = 0;
    let servingLabel = prod.serving_size || (servingQty > 0 ? `${servingQty}g` : '100g');

    if (kcalServing > 0) {
      cal = Math.round(kcalServing);
      p = round1(Number(n.proteins_serving) || (servingQty > 0 ? (Number(n.proteins_100g) || 0) * (servingQty / 100) : 0));
      c = round1(Number(n.carbohydrates_serving) || (servingQty > 0 ? (Number(n.carbohydrates_100g) || 0) * (servingQty / 100) : 0));
      f = round1(Number(n.fat_serving) || (servingQty > 0 ? (Number(n.fat_100g) || 0) * (servingQty / 100) : 0));
    } else if (kcal100 > 0) {
      const factor = servingQty > 0 ? servingQty / 100 : 1;
      cal = Math.round(kcal100 * factor);
      p = round1((Number(n.proteins_100g) || 0) * factor);
      c = round1((Number(n.carbohydrates_100g) || 0) * factor);
      f = round1((Number(n.fat_100g) || 0) * factor);
      if (servingQty <= 0) servingLabel = '100g';
    }

    const name = String(prod.product_name || prod.generic_name || '').trim();
    if (!name && cal <= 0) return null;

    return {
      barcode: String(barcode || prod.code || ''),
      name: name || `Product ${barcode}`,
      brand: String(prod.brands || '').split(',')[0].trim(),
      serving: servingLabel,
      cal, p, c, f
    };
  }

  async function lookupBarcode(rawCode) {
    const code = String(rawCode || '').replace(/[^0-9A-Za-z]/g, '').trim();
    if (!code) return;

    const store = loadCalStore();
    if (store.customBarcodes[code]) {
      handleFoundProduct({ ...store.customBarcodes[code], barcode: code }, store.autoLog);
      return;
    }

    toastMsg = `Looking up barcode ${code}...`;
    renderCalSection();

    try {
      const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(
        code
      )}?fields=code,product_name,generic_name,brands,serving_size,serving_quantity,nutriments`;
      const resp = await fetch(url);
      const json = await resp.json();

      if (json && json.status === 1 && json.product) {
        const normalized = normalizeOffProduct(code, json.product);
        if (normalized && normalized.cal > 0) {
          commitCalStoreChange((s) => {
            s.customBarcodes[code] = normalized;
            s.deletedBarcodes = s.deletedBarcodes.filter((c) => c !== code);
          });
          handleFoundProduct(normalized, loadCalStore().autoLog);
          return;
        }
      }

      previewItem = null;
      pendingUnknownBarcode = {
        barcode: code,
        name: json?.product?.product_name || '',
        brand: json?.product?.brands ? String(json.product.brands).split(',')[0].trim() : '',
        serving: json?.product?.serving_size || '1 serving',
        cal: '', p: '', c: '', f: ''
      };
      toastMsg = `Barcode ${code} isn't in Open Food Facts yet — snap its Nutrition Label or enter once to sync across all your devices.`;
      renderCalSection();
    } catch (_) {
      toastMsg = `Offline or lookup failed for ${code} — save it below so it works offline and syncs later.`;
      pendingUnknownBarcode = { barcode: code, name: '', brand: '', serving: '1 serving', cal: '', p: '', c: '', f: '' };
      renderCalSection();
    }
  }

  function handleFoundProduct(item, autoLog) {
    pendingUnknownBarcode = null;
    if (navigator.vibrate) {
      try { navigator.vibrate(70); } catch (_) {}
    }
    if (autoLog) {
      previewItem = null;
      addEntryToDay(item, 1);
    } else {
      previewItem = item;
      toastMsg = `Found: ${item.name} (${item.cal} kcal / ${item.serving})`;
      renderCalSection();
    }
  }

  async function searchOffByName(query) {
    const q = String(query || '').trim();
    if (q.length < 2) return;
    isSearching = true;
    searchResults = [];
    renderCalSection();

    try {
      const url = `https://ph.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(
        q
      )}&search_simple=1&action=process&json=1&page_size=8&fields=code,product_name,brands,serving_size,serving_quantity,nutriments`;
      const resp = await fetch(url);
      const json = await resp.json();
      const prods = Array.isArray(json?.products) ? json.products : [];
      searchResults = prods
        .map((p) => normalizeOffProduct(p.code, p))
        .filter((item) => item && item.cal > 0)
        .slice(0, 6);
      if (!searchResults.length) {
        toastMsg = `No Open Food Facts PH matches for "${q}" — try scanning the barcode or adding a Custom Food.`;
      }
    } catch (_) {
      toastMsg = 'Search failed — check internet connection.';
    } finally {
      isSearching = false;
      renderCalSection();
    }
  }

  async function scanNutritionLabelFile(file) {
    if (!file) return;
    toastMsg = 'Scanning Nutrition Facts label...';
    renderCalSection();
    try {
      const tess = await ensureTesseract();
      const res = await tess.recognize(file, 'eng');
      const text = res?.data?.text || res?.text || '';

      const calMatch = text.match(/(?:calories|energy)\s*[:\-]?\s*(\d{1,4})\s*(?:kcal)?/i);
      const proMatch = text.match(/protein\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*g/i);
      const carbMatch = text.match(/(?:total\s+)?carb(?:ohydrate)?s?\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*g/i);
      const fatMatch = text.match(/(?:total\s+)?fat\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*g/i);

      if (!pendingUnknownBarcode) {
        pendingUnknownBarcode = { barcode: '', name: '', brand: '', serving: '1 serving', cal: '', p: '', c: '', f: '' };
      }
      if (calMatch) pendingUnknownBarcode.cal = Number(calMatch[1]);
      if (proMatch) pendingUnknownBarcode.p = Number(proMatch[1]);
      if (carbMatch) pendingUnknownBarcode.c = Number(carbMatch[1]);
      if (fatMatch) pendingUnknownBarcode.f = Number(fatMatch[1]);

      toastMsg = calMatch
        ? `Label OCR read ${calMatch[1]} kcal — confirm name & click Save & Log.`
        : 'Label OCR finished — verify or fill in any missed fields.';
      renderCalSection();
    } catch (_) {
      toastMsg = 'Label OCR could not read image — type the numbers directly.';
      renderCalSection();
    }
  }

  function updateScannerButtons() {
    const startBtn = document.getElementById('v10-start-cam');
    const stopBtn = document.getElementById('v10-stop-cam');
    const box = document.getElementById('v10-cam-wrap');
    if (startBtn) startBtn.style.display = isScannerRunning ? 'none' : 'inline-flex';
    if (stopBtn) stopBtn.style.display = isScannerRunning ? 'inline-flex' : 'none';
    if (box) box.style.display = isScannerRunning ? 'block' : 'none';
  }

  function updateToastOnly() {
    const el = document.getElementById('v10-live-toast');
    if (el) {
      el.style.display = toastMsg ? 'flex' : 'none';
      const txt = el.querySelector('.v10-toast-txt');
      if (txt) txt.textContent = toastMsg;
    }
  }

  async function startCameraScanner() {
    if (isScannerRunning) return;
    const camWrap = document.getElementById('v10-cam-wrap');
    if (camWrap) camWrap.style.display = 'block';
    const targetEl = document.getElementById(SCANNER_EL_ID);
    if (!targetEl) return;

    toastMsg = 'Starting rear camera scanner...';
    updateToastOnly();

    try {
      const Html5Qrcode = await ensureHtml5QrCode();
      const formats = window.Html5QrcodeSupportedFormats
        ? [
            window.Html5QrcodeSupportedFormats.EAN_13,
            window.Html5QrcodeSupportedFormats.EAN_8,
            window.Html5QrcodeSupportedFormats.UPC_A,
            window.Html5QrcodeSupportedFormats.UPC_E,
            window.Html5QrcodeSupportedFormats.CODE_128
          ]
        : undefined;

      scannerInstance = new Html5Qrcode(SCANNER_EL_ID, {
        formatsToSupport: formats,
        experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        verbose: false
      });

      isScannerRunning = true;
      updateScannerButtons();
      await scannerInstance.start(
        { facingMode: 'environment' },
        { fps: 12, qrbox: { width: 260, height: 120 }, aspectRatio: 1.7 },
        async (decodedText) => {
          if (scanCooldown) return;
          scanCooldown = true;
          await stopCameraScanner();
          await lookupBarcode(decodedText);
          setTimeout(() => { scanCooldown = false; }, 1400);
        },
        () => {}
      );
      toastMsg = 'Point camera at any grocery barcode (480... PH EAN-13 / UPC)';
      updateToastOnly();
    } catch (err) {
      isScannerRunning = false;
      if (camWrap) camWrap.style.display = 'none';
      toastMsg = `Camera unavailable (${err?.message || 'check permission'}). Use Barcode Photo or type the digits below.`;
      renderCalSection();
    }
  }

  async function stopCameraScanner() {
    if (scannerInstance && isScannerRunning) {
      try { await scannerInstance.stop(); } catch (_) {}
      try { await scannerInstance.clear(); } catch (_) {}
    }
    scannerInstance = null;
    isScannerRunning = false;
    updateScannerButtons();
  }

  async function scanBarcodeFromPhoto(file) {
    if (!file) return;
    try {
      await stopCameraScanner();
      const Html5Qrcode = await ensureHtml5QrCode();
      const tempId = 'masa-v10-photo-scan-tmp';
      let tmp = document.getElementById(tempId);
      if (!tmp) {
        tmp = document.createElement('div');
        tmp.id = tempId;
        tmp.style.display = 'none';
        document.body.appendChild(tmp);
      }
      const qr = new Html5Qrcode(tempId, { verbose: false });
      const decoded = await qr.scanFile(file, false);
      try { qr.clear(); } catch (_) {}
      if (decoded) await lookupBarcode(decoded);
    } catch (_) {
      toastMsg = 'Could not read a barcode from that photo — try a closer shot or type the barcode digits.';
      renderCalSection();
    }
  }

  // --------------------------------------------------------------------------
  // 3. Styles & Inbuilt Calorie Section Renderer
  // --------------------------------------------------------------------------
  function injectStyles() {
    if (document.getElementById('masa-v10-styles')) return;
    const style = document.createElement('style');
    style.id = 'masa-v10-styles';
    style.textContent = `
      .${HIDDEN_CLASS} { display: none !important; }
      #${BADGE_ID} {
        position: fixed;
        left: 14px;
        bottom: 14px;
        z-index: 99950;
        padding: 5px 10px;
        border-radius: 999px;
        background: rgba(8, 16, 10, 0.9);
        border: 1px solid rgba(57, 255, 20, 0.35);
        color: #39ff14;
        font-family: inherit;
        font-size: 10.5px;
        font-weight: 700;
        letter-spacing: 0.04em;
        cursor: pointer;
        opacity: 0.8;
        transition: opacity 0.15s ease, border-color 0.15s ease;
      }
      #${BADGE_ID}:hover { opacity: 1; border-color: #39ff14; }

      #${SECTION_ID} {
        position: relative;
        width: 100%;
        margin: 22px auto 34px;
        padding: 20px 22px;
        border-radius: 16px;
        background: radial-gradient(120% 100% at 12% 0%, rgba(57, 255, 20, 0.08), rgba(9, 14, 10, 0.96) 52%, #070a08 100%);
        border: 1px solid rgba(57, 255, 20, 0.24);
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(160, 255, 140, 0.12);
        color: #e8f5e9;
        font-family: inherit;
        box-sizing: border-box;
      }
      #${SECTION_ID}::before {
        content: '';
        position: absolute;
        top: 0;
        left: 28px;
        right: 28px;
        height: 1px;
        background: linear-gradient(90deg, transparent, rgba(57, 255, 20, 0.6), rgba(56, 189, 248, 0.3), transparent);
        pointer-events: none;
      }
      #${SECTION_ID} .v10-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      #${SECTION_ID} .v10-title-wrap {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px;
      }
      #${SECTION_ID} .v10-badge {
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        padding: 3px 8px;
        border-radius: 6px;
        background: rgba(57, 255, 20, 0.14);
        border: 1px solid rgba(57, 255, 20, 0.35);
        color: #39ff14;
      }
      #${SECTION_ID} .v10-sync-pill {
        cursor: pointer;
        font-size: 10.5px;
        font-weight: 700;
        padding: 3px 9px;
        border-radius: 999px;
        background: rgba(57, 255, 20, 0.08);
        border: 1px solid rgba(57, 255, 20, 0.38);
        color: #39ff14;
      }
      #${SECTION_ID} .v10-title {
        font-size: 18px;
        font-weight: 800;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: #ffffff;
      }
      #${SECTION_ID} .v10-nav { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
      #${SECTION_ID} .v10-btn {
        cursor: pointer;
        border-radius: 9px;
        font-size: 12px;
        font-weight: 700;
        padding: 8px 13px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: rgba(255, 255, 255, 0.04);
        color: #dbe8dc;
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      #${SECTION_ID} .v10-btn:hover { border-color: rgba(57, 255, 20, 0.48); background: rgba(57, 255, 20, 0.09); color: #fff; }
      #${SECTION_ID} .v10-btn.primary {
        background: linear-gradient(135deg, #39ff14, #17d646);
        color: #041305;
        border-color: #39ff14;
      }
      #${SECTION_ID} .v10-btn.sm { padding: 5px 10px; font-size: 11px; }
      #${SECTION_ID} .v10-body { margin-top: 16px; }
      #${SECTION_ID} .v10-top-grid {
        display: grid;
        grid-template-columns: 2fr 1fr;
        gap: 12px;
        margin-bottom: 14px;
      }
      @media (max-width: 820px) { #${SECTION_ID} .v10-top-grid { grid-template-columns: 1fr; } }
      #${SECTION_ID} .v10-summary { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
      @media (max-width: 580px) { #${SECTION_ID} .v10-summary { grid-template-columns: repeat(2, 1fr); } }
      #${SECTION_ID} .v10-card {
        background: rgba(255, 255, 255, 0.035);
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 11px;
        padding: 10px 12px;
      }
      #${SECTION_ID} .v10-card-lbl { font-size: 9.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.07em; color: #8ea490; }
      #${SECTION_ID} .v10-card-val { font-size: 17px; font-weight: 800; margin-top: 3px; font-variant-numeric: tabular-nums; }
      #${SECTION_ID} .v10-bar-bg { height: 5px; border-radius: 999px; background: rgba(255, 255, 255, 0.08); margin-top: 7px; overflow: hidden; }
      #${SECTION_ID} .v10-bar-fill { height: 100%; border-radius: 999px; }
      #${SECTION_ID} .v10-week {
        background: rgba(255, 255, 255, 0.025);
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 11px;
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
      }
      #${SECTION_ID} .v10-week-bars { display: grid; grid-template-columns: repeat(7, 1fr); gap: 6px; align-items: end; height: 44px; margin-top: 8px; }
      #${SECTION_ID} .v10-wcol { display: flex; flex-direction: column; align-items: center; gap: 3px; cursor: pointer; }
      #${SECTION_ID} .v10-wtrack { width: 100%; max-width: 18px; height: 30px; border-radius: 4px; background: rgba(255, 255, 255, 0.07); display: flex; align-items: flex-end; overflow: hidden; }
      #${SECTION_ID} .v10-wfill { width: 100%; border-radius: 4px; }
      #${SECTION_ID} .v10-wlbl { font-size: 9px; color: #8ea490; }
      #${SECTION_ID} .v10-wcol.active .v10-wlbl { color: #39ff14; font-weight: 800; }
      #${SECTION_ID} .v10-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 10px; }
      #${SECTION_ID} .v10-toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #b7c9b8; margin-left: auto; cursor: pointer; }
      #${SECTION_ID} .v10-cam-wrap { display: none; max-width: 480px; margin: 0 auto 12px; border-radius: 12px; overflow: hidden; border: 1px solid rgba(57, 255, 20, 0.42); background: #000; }
      #${SECTION_ID} .v10-input-row { display: flex; gap: 8px; margin-bottom: 10px; }
      #${SECTION_ID} input[type="text"],
      #${SECTION_ID} input[type="number"] {
        background: rgba(0, 0, 0, 0.45);
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 9px;
        color: #fff;
        padding: 8px 11px;
        font-size: 12.5px;
        box-sizing: border-box;
      }
      #${SECTION_ID} input:focus { outline: none; border-color: #39ff14; }
      #${SECTION_ID} .v10-toast {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 12px;
        padding: 8px 12px;
        border-radius: 9px;
        background: rgba(57, 255, 20, 0.09);
        border: 1px solid rgba(57, 255, 20, 0.3);
        color: #c8ffc0;
        margin-bottom: 12px;
      }
      #${SECTION_ID} .v10-box { background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(57, 255, 20, 0.25); border-radius: 11px; padding: 12px 14px; margin-bottom: 12px; }
      #${SECTION_ID} .v10-form-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 8px 0; }
      @media (max-width: 560px) { #${SECTION_ID} .v10-form-grid { grid-template-columns: repeat(2, 1fr); } }
      #${SECTION_ID} .v10-tabs { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
      #${SECTION_ID} .v10-tab { cursor: pointer; font-size: 11px; font-weight: 700; padding: 4px 10px; border-radius: 999px; border: 1px solid rgba(255, 255, 255, 0.14); background: transparent; color: #93a893; }
      #${SECTION_ID} .v10-tab.active { background: rgba(57, 255, 20, 0.16); border-color: rgba(57, 255, 20, 0.45); color: #39ff14; }
      #${SECTION_ID} .v10-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
      #${SECTION_ID} .v10-chip { cursor: pointer; font-size: 11.5px; padding: 5px 10px; border-radius: 999px; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.12); color: #cbd5cb; display: inline-flex; align-items: center; gap: 6px; }
      #${SECTION_ID} .v10-chip:hover { border-color: #39ff14; color: #39ff14; }
      #${SECTION_ID} .v10-list { display: flex; flex-direction: column; gap: 7px; }
      #${SECTION_ID} .v10-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 13px; border-radius: 10px; background: rgba(255, 255, 255, 0.025); border: 1px solid rgba(255, 255, 255, 0.07); }
      #${SECTION_ID} .v10-row-title { font-size: 13.5px; font-weight: 700; color: #f1f8f1; }
      #${SECTION_ID} .v10-row-sub { font-size: 11px; color: #8ea490; margin-top: 2px; }
      #${SECTION_ID} .v10-row-right { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
      #${SECTION_ID} .v10-kcal { font-size: 14.5px; font-weight: 800; color: #39ff14; font-variant-numeric: tabular-nums; }
      #${SECTION_ID} .v10-icon-btn { background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.12); color: #9bb09b; border-radius: 6px; cursor: pointer; font-size: 11px; font-weight: 700; padding: 3px 7px; }
      #${SECTION_ID} .v10-icon-btn:hover { border-color: #39ff14; color: #39ff14; }
      #${SECTION_ID} .v10-icon-btn.del:hover { border-color: #f87171; color: #f87171; }
    `;
    document.head.appendChild(style);
  }

  function findDashboardMountPoint() {
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, div, span')).filter((el) => {
      if (el.closest('#' + SECTION_ID)) return false;
      const t = (el.textContent || '').trim();
      return t.length < 60 && /SISTER[- ]?IN[- ]?LAW\s+PAYBACK/i.test(t);
    });

    for (const h of headings) {
      let card = h.parentElement;
      for (let d = 0; d < 6 && card && card !== document.body; d++) {
        const cls = String(card.className || '');
        const hasHistory = /PAYBACK HISTORY|TOTAL GIVEN SO FAR/i.test(card.textContent || '');
        if (hasHistory && card.parentElement && card.parentElement !== document.body && (cls.includes('rounded') || cls.includes('border') || card.tagName === 'SECTION')) {
          return { parent: card.parentElement, after: card };
        }
        card = card.parentElement;
      }
    }

    const table = document.querySelector('table');
    if (table) {
      let card = table.parentElement;
      for (let d = 0; d < 4 && card && card !== document.body; d++) {
        if (card.parentElement && card.parentElement !== document.body && card.clientWidth > 500) {
          return { parent: card.parentElement, after: card };
        }
        card = card.parentElement;
      }
    }

    const mainEl = document.querySelector('main, #app, .max-w-7xl, .max-w-6xl, .container');
    return { parent: mainEl || document.body, after: null };
  }

  function ensureCalMounted() {
    if (isLockScreenVisible()) return null;
    injectStyles();

    // Clean up any older v8.2 section if present
    const oldV82 = document.getElementById('masa-v82-calorie-section');
    if (oldV82) oldV82.remove();

    let sec = document.getElementById(SECTION_ID);
    if (sec && sec.isConnected) return sec;

    const mount = findDashboardMountPoint();
    if (!mount.parent) return null;

    sec = document.createElement('section');
    sec.id = SECTION_ID;
    if (mount.after && mount.after.parentNode === mount.parent) {
      mount.parent.insertBefore(sec, mount.after.nextSibling);
    } else {
      mount.parent.appendChild(sec);
    }
    return sec;
  }

  function renderCalSection() {
    const sec = ensureCalMounted();
    if (!sec) return;
    deferredCalRender = false;

    const store = loadCalStore();
    const totals = getDayTotals(store, activeDate);
    const entries = getDayEntries(store, activeDate);
    const calPct = Math.min(100, Math.round((totals.cal / Math.max(1, store.goals.cal)) * 100));
    const pPct = Math.min(100, Math.round((totals.p / Math.max(1, store.goals.p)) * 100));
    const cPct = Math.min(100, Math.round((totals.c / Math.max(1, store.goals.c)) * 100));
    const fPct = Math.min(100, Math.round((totals.f / Math.max(1, store.goals.f)) * 100));
    const calLeft = store.goals.cal - totals.cal;

    const todayStr = getLocalDateStr(new Date());
    const last7 = [];
    let weekSum = 0, weekDaysWithData = 0;
    for (let i = 6; i >= 0; i--) {
      const ds = shiftDate(todayStr, -i);
      const t = getDayTotals(store, ds);
      if (t.cal > 0) { weekSum += t.cal; weekDaysWithData++; }
      last7.push({
        date: ds,
        day: formatShortDay(ds),
        cal: t.cal,
        pct: Math.min(100, Math.round((t.cal / Math.max(1, store.goals.cal)) * 100))
      });
    }
    const weekAvg = weekDaysWithData > 0 ? Math.round(weekSum / weekDaysWithData) : 0;
    const savedPantryItems = Object.values(store.customBarcodes || {});

    const previewHtml = previewItem
      ? `<div class="v10-box">
          <div style="font-size:13.5px;font-weight:700;color:#39ff14;">${escHtml(previewItem.name)} ${
            previewItem.brand ? `<span style="color:#8ea490;font-weight:500;">· ${escHtml(previewItem.brand)}</span>` : ''
          }</div>
          <div style="font-size:12px;color:#b7c9b8;margin:4px 0 9px;">
            ${previewItem.cal} kcal · P ${previewItem.p}g · C ${previewItem.c}g · F ${previewItem.f}g (${escHtml(previewItem.serving)})
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <span style="font-size:11.5px;color:#8ea490;">Servings:</span>
            <input type="number" id="v10-preview-servings" value="1" step="0.5" min="0.25" style="width:76px;padding:6px 8px;" />
            <button type="button" class="v10-btn primary sm" id="v10-confirm-preview">+ Add to ${formatDisplayDate(activeDate)}</button>
            <button type="button" class="v10-btn sm" id="v10-cancel-preview">Cancel</button>
          </div>
        </div>`
      : '';

    const unknownHtml = pendingUnknownBarcode
      ? `<div class="v10-box">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
            <strong style="font-size:12.5px;color:#fbbf24;">Save PH Food Item ${
              pendingUnknownBarcode.barcode ? `(Barcode #${escHtml(pendingUnknownBarcode.barcode)})` : ''
            }</strong>
            <label class="v10-btn sm" style="cursor:pointer;">
              📷 Scan Nutrition Label (OCR)
              <input type="file" id="v10-label-ocr-input" accept="image/*" capture="environment" style="display:none;" />
            </label>
          </div>
          <div style="display:grid;grid-template-columns:1.6fr 1fr;gap:8px;">
            <input type="text" id="v10-new-name" placeholder="Food name (e.g. Lucky Me Pancit Canton)" value="${escHtml(pendingUnknownBarcode.name)}" />
            <input type="text" id="v10-new-serving" placeholder="Serving (e.g. 1 pack)" value="${escHtml(pendingUnknownBarcode.serving)}" />
          </div>
          <div class="v10-form-grid">
            <input type="number" id="v10-new-cal" placeholder="Calories (kcal)" value="${escHtml(pendingUnknownBarcode.cal)}" />
            <input type="number" id="v10-new-p" step="0.1" placeholder="Protein (g)" value="${escHtml(pendingUnknownBarcode.p)}" />
            <input type="number" id="v10-new-c" step="0.1" placeholder="Carbs (g)" value="${escHtml(pendingUnknownBarcode.c)}" />
            <input type="number" id="v10-new-f" step="0.1" placeholder="Fat (g)" value="${escHtml(pendingUnknownBarcode.f)}" />
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" class="v10-btn primary sm" id="v10-save-new-item">Save & Log Now</button>
            <button type="button" class="v10-btn sm" id="v10-cancel-new-item">Cancel</button>
          </div>
        </div>`
      : '';

    const searchHtml = searchResults.length
      ? `<div class="v10-box">
          <div style="font-size:10.5px;font-weight:700;text-transform:uppercase;color:#8ea490;margin-bottom:8px;">Open Food Facts PH Results</div>
          <div class="v10-list">
            ${searchResults
              .map(
                (item, idx) => `
              <div class="v10-row">
                <div>
                  <div class="v10-row-title">${escHtml(item.name)}</div>
                  <div class="v10-row-sub">${escHtml(item.brand || 'PH Product')} · ${escHtml(item.serving)} · P ${item.p}g · C ${item.c}g · F ${item.f}g</div>
                </div>
                <div class="v10-row-right">
                  <span class="v10-kcal">${item.cal} kcal</span>
                  <button type="button" class="v10-btn primary sm v10-add-search" data-idx="${idx}">+ Add</button>
                </div>
              </div>`
              )
              .join('')}
          </div>
        </div>`
      : '';

    const chipsHtml =
      activeChipTab === 'staples'
        ? PH_QUICK_STAPLES.map(
            (st, idx) =>
              `<button type="button" class="v10-chip v10-quick-staple" data-idx="${idx}">+ ${escHtml(st.name)} <span style="color:#39ff14;">${st.cal}</span></button>`
          ).join('')
        : savedPantryItems.length
          ? savedPantryItems
              .map(
                (it) => `
              <span class="v10-chip v10-pantry-item" data-code="${escHtml(it.barcode)}">
                <span>+ ${escHtml(it.name)} <strong style="color:#39ff14;">${it.cal}</strong></span>
                <button type="button" class="v10-pantry-del" data-del-code="${escHtml(it.barcode)}" title="Remove from Pantry" style="background:none;border:none;color:#8ea490;cursor:pointer;padding:0 2px;font-size:12px;">×</button>
              </span>`
              )
              .join('')
          : `<span style="font-size:11.5px;color:#8ea490;">No scanned PH barcodes cached yet — every barcode you scan syncs here for 1-tap logging across phone & PC.</span>`;

    const entriesHtml = entries.length
      ? entries
          .map(
            (e, idx) => `
          <div class="v10-row">
            <div>
              <div class="v10-row-title">${escHtml(e.name)}</div>
              <div class="v10-row-sub">${escHtml(e.time)} · ${escHtml(e.serving)} · P ${e.p}g · C ${e.c}g · F ${e.f}g${
                e.barcode ? ` · #${escHtml(e.barcode)}` : ''
              }</div>
            </div>
            <div class="v10-row-right">
              <span class="v10-kcal">${e.cal} kcal</span>
              <button type="button" class="v10-icon-btn v10-dup" data-idx="${idx}" title="Log another serving">+1</button>
              <button type="button" class="v10-icon-btn del v10-del" data-del-id="${escHtml(e.id)}" title="Delete">×</button>
            </div>
          </div>`
          )
          .join('')
      : `<div style="text-align:center;padding:18px;font-size:12px;color:#8ea490;border:1px dashed rgba(255,255,255,0.1);border-radius:10px;">
          No food logged for ${formatDisplayDate(activeDate)} yet — tap <strong>📷 Scan Barcode</strong> or pick a Quick PH Staple above.
        </div>`;

    sec.innerHTML = `
      <div class="v10-head">
        <div class="v10-title-wrap">
          <span class="v10-badge">INBUILT TRACKER</span>
          <div class="v10-title">🔥 CALORIE & PH BARCODE TRACKER</div>
          <span style="font-size:12px;color:#39ff14;font-weight:700;font-variant-numeric:tabular-nums;">
            ${totals.cal.toLocaleString()} / ${store.goals.cal.toLocaleString()} kcal
          </span>
          <button type="button" class="v10-sync-pill" id="v10-cal-sync-btn" title="Tap to force sync between phone & PC now">
            ☁ ${escHtml(calSyncState)}
          </button>
        </div>
        <div class="v10-nav">
          <button type="button" class="v10-btn sm" id="v10-prev-day">‹</button>
          <span style="font-size:12px;font-weight:700;min-width:74px;text-align:center;">${formatDisplayDate(activeDate)}</span>
          <button type="button" class="v10-btn sm" id="v10-next-day">›</button>
          <button type="button" class="v10-btn sm" id="v10-edit-goals">⚙ Goals</button>
          <button type="button" class="v10-btn sm" id="v10-toggle-collapse">${isCollapsed ? 'Expand ▾' : 'Minimize ▴'}</button>
        </div>
      </div>

      <div class="v10-body" style="display:${isCollapsed ? 'none' : 'block'};">
        <div class="v10-top-grid">
          <div class="v10-summary">
            <div class="v10-card">
              <div class="v10-card-lbl">Calories (${calLeft >= 0 ? `${calLeft} left` : `${Math.abs(calLeft)} over`})</div>
              <div class="v10-card-val" style="color:${calLeft >= 0 ? '#39ff14' : '#f87171'};">
                ${totals.cal.toLocaleString()} <span style="font-size:11px;color:#8ea490;">/ ${store.goals.cal}</span>
              </div>
              <div class="v10-bar-bg"><div class="v10-bar-fill" style="width:${calPct}%;background:${calLeft >= 0 ? '#39ff14' : '#f87171'};"></div></div>
            </div>
            <div class="v10-card">
              <div class="v10-card-lbl">Protein</div>
              <div class="v10-card-val">${totals.p}g <span style="font-size:11px;color:#8ea490;">/ ${store.goals.p}g</span></div>
              <div class="v10-bar-bg"><div class="v10-bar-fill" style="width:${pPct}%;background:#38bdf8;"></div></div>
            </div>
            <div class="v10-card">
              <div class="v10-card-lbl">Carbs</div>
              <div class="v10-card-val">${totals.c}g <span style="font-size:11px;color:#8ea490;">/ ${store.goals.c}g</span></div>
              <div class="v10-bar-bg"><div class="v10-bar-fill" style="width:${cPct}%;background:#fbbf24;"></div></div>
            </div>
            <div class="v10-card">
              <div class="v10-card-lbl">Fat</div>
              <div class="v10-card-val">${totals.f}g <span style="font-size:11px;color:#8ea490;">/ ${store.goals.f}g</span></div>
              <div class="v10-bar-bg"><div class="v10-bar-fill" style="width:${fPct}%;background:#c084fc;"></div></div>
            </div>
          </div>

          <div class="v10-week">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span class="v10-card-lbl">7-Day Intake</span>
              <span style="font-size:10.5px;color:#b7c9b8;font-variant-numeric:tabular-nums;">Avg: <strong style="color:#39ff14;">${weekAvg}</strong> kcal</span>
            </div>
            <div class="v10-week-bars">
              ${last7
                .map(
                  (d) => `
                <div class="v10-wcol ${d.date === activeDate ? 'active' : ''}" data-pick-date="${d.date}" title="${d.date}: ${d.cal} kcal">
                  <div class="v10-wtrack"><div class="v10-wfill" style="height:${d.pct}%;background:${d.cal > store.goals.cal ? '#f87171' : '#39ff14'};"></div></div>
                  <span class="v10-wlbl">${d.day}</span>
                </div>`
                )
                .join('')}
            </div>
          </div>
        </div>

        <div class="v10-toolbar">
          <button type="button" class="v10-btn primary" id="v10-start-cam">📷 Scan Barcode</button>
          <button type="button" class="v10-btn" id="v10-stop-cam" style="display:none;border-color:#f87171;color:#fca5a5;">■ Stop Camera</button>
          <label class="v10-btn" style="cursor:pointer;">
            🖼 Barcode Photo
            <input type="file" id="v10-photo-barcode" accept="image/*" style="display:none;" />
          </label>
          <button type="button" class="v10-btn" id="v10-manual-add">+ Custom / Label OCR</button>
          <label class="v10-toggle">
            <input type="checkbox" id="v10-autolog-chk" ${store.autoLog ? 'checked' : ''} />
            ⚡ Auto-Log on Scan
          </label>
        </div>

        <div class="v10-cam-wrap" id="v10-cam-wrap">
          <div id="${SCANNER_EL_ID}" style="width:100%;"></div>
        </div>

        <div class="v10-input-row">
          <input type="text" id="v10-search-input" placeholder="Enter PH barcode (480...) or search food name (e.g. Century Tuna, Gardenia, Rolled Oats)" style="flex:1;" />
          <button type="button" class="v10-btn" id="v10-search-btn">${isSearching ? 'Searching...' : 'Lookup'}</button>
        </div>

        <div class="v10-toast" id="v10-live-toast" style="display:${toastMsg ? 'flex' : 'none'};">
          <span class="v10-toast-txt">${escHtml(toastMsg)}</span>
          <div style="display:flex;gap:6px;align-items:center;">
            ${lastLoggedEntryId ? `<button type="button" class="v10-btn sm" id="v10-undo-last">Undo</button>` : ''}
            <button type="button" class="v10-icon-btn del" id="v10-clear-toast">×</button>
          </div>
        </div>

        ${previewHtml}
        ${unknownHtml}
        ${searchHtml}

        <div class="v10-tabs">
          <button type="button" class="v10-tab ${activeChipTab === 'staples' ? 'active' : ''}" id="v10-tab-staples">Quick PH Staples</button>
          <button type="button" class="v10-tab ${activeChipTab === 'pantry' ? 'active' : ''}" id="v10-tab-pantry">Saved PH Pantry (${savedPantryItems.length})</button>
        </div>
        <div class="v10-chips">${chipsHtml}</div>

        <div style="font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#8ea490;margin-bottom:7px;">
          Logged for ${formatDisplayDate(activeDate)} (${entries.length})
        </div>
        <div class="v10-list">${entriesHtml}</div>
      </div>
    `;

    updateScannerButtons();
    updateCalSyncBadgeOnly();

    sec.querySelector('#v10-cal-sync-btn')?.addEventListener('click', () => {
      syncCalorieWithCloud(true);
    });
    sec.querySelector('#v10-toggle-collapse')?.addEventListener('click', () => {
      if (!isCollapsed && isScannerRunning) stopCameraScanner();
      isCollapsed = !isCollapsed;
      renderCalSection();
    });
    sec.querySelector('#v10-prev-day')?.addEventListener('click', () => {
      activeDate = shiftDate(activeDate, -1);
      renderCalSection();
    });
    sec.querySelector('#v10-next-day')?.addEventListener('click', () => {
      activeDate = shiftDate(activeDate, 1);
      renderCalSection();
    });
    sec.querySelectorAll('.v10-wcol[data-pick-date]').forEach((col) => {
      col.addEventListener('click', () => {
        activeDate = col.dataset.pickDate;
        renderCalSection();
      });
    });
    sec.querySelector('#v10-edit-goals')?.addEventListener('click', () => {
      const s = loadCalStore();
      const cal = prompt('Daily Calorie Goal (kcal):', String(s.goals.cal));
      if (cal === null) return;
      const p = prompt('Daily Protein Goal (g):', String(s.goals.p));
      const c = prompt('Daily Carbs Goal (g):', String(s.goals.c));
      const f = prompt('Daily Fat Goal (g):', String(s.goals.f));
      commitCalStoreChange((st) => {
        if (Number(cal) > 0) st.goals.cal = Math.round(Number(cal));
        if (Number(p) > 0) st.goals.p = Math.round(Number(p));
        if (Number(c) > 0) st.goals.c = Math.round(Number(c));
        if (Number(f) > 0) st.goals.f = Math.round(Number(f));
        st.goalsUpdatedAt = Date.now();
      });
    });

    sec.querySelector('#v10-start-cam')?.addEventListener('click', startCameraScanner);
    sec.querySelector('#v10-stop-cam')?.addEventListener('click', stopCameraScanner);
    sec.querySelector('#v10-photo-barcode')?.addEventListener('change', (e) => {
      if (e.target.files?.[0]) scanBarcodeFromPhoto(e.target.files[0]);
    });
    sec.querySelector('#v10-autolog-chk')?.addEventListener('change', (e) => {
      commitCalStoreChange((st) => { st.autoLog = Boolean(e.target.checked); });
    });
    sec.querySelector('#v10-manual-add')?.addEventListener('click', () => {
      previewItem = null;
      pendingUnknownBarcode = { barcode: '', name: '', brand: '', serving: '1 serving', cal: '', p: '', c: '', f: '' };
      renderCalSection();
    });

    const runLookupOrSearch = () => {
      const val = (sec.querySelector('#v10-search-input')?.value || '').trim();
      if (!val) return;
      if (/^\d{7,14}$/.test(val)) lookupBarcode(val);
      else searchOffByName(val);
    };
    sec.querySelector('#v10-search-btn')?.addEventListener('click', runLookupOrSearch);
    sec.querySelector('#v10-search-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runLookupOrSearch();
    });
    sec.querySelectorAll('input').forEach((inp) => {
      inp.addEventListener('blur', () => {
        if (deferredCalRender) safeBackgroundRenderCalSection();
      });
    });

    sec.querySelector('#v10-undo-last')?.addEventListener('click', () => {
      if (lastLoggedEntryId) {
        const id = lastLoggedEntryId;
        toastMsg = 'Undid last food log.';
        deleteEntry(id);
      }
    });
    sec.querySelector('#v10-clear-toast')?.addEventListener('click', () => {
      toastMsg = '';
      lastLoggedEntryId = null;
      renderCalSection();
    });

    sec.querySelector('#v10-confirm-preview')?.addEventListener('click', () => {
      const mult = Number(sec.querySelector('#v10-preview-servings')?.value) || 1;
      const item = previewItem;
      previewItem = null;
      if (item) addEntryToDay(item, mult);
    });
    sec.querySelector('#v10-cancel-preview')?.addEventListener('click', () => {
      previewItem = null;
      renderCalSection();
    });

    sec.querySelector('#v10-label-ocr-input')?.addEventListener('change', (e) => {
      if (e.target.files?.[0]) scanNutritionLabelFile(e.target.files[0]);
    });
    sec.querySelector('#v10-save-new-item')?.addEventListener('click', () => {
      const name = (sec.querySelector('#v10-new-name')?.value || '').trim();
      const serving = (sec.querySelector('#v10-new-serving')?.value || '1 serving').trim();
      const cal = Math.round(Number(sec.querySelector('#v10-new-cal')?.value) || 0);
      const p = round1(Number(sec.querySelector('#v10-new-p')?.value) || 0);
      const c = round1(Number(sec.querySelector('#v10-new-c')?.value) || 0);
      const f = round1(Number(sec.querySelector('#v10-new-f')?.value) || 0);
      if (!name || cal <= 0) {
        alert('Please enter at least a food name and calories.');
        return;
      }
      const code = pendingUnknownBarcode?.barcode || '';
      const newItem = { barcode: code, name, brand: pendingUnknownBarcode?.brand || '', serving, cal, p, c, f };
      pendingUnknownBarcode = null;
      if (code) {
        commitCalStoreChange((st) => {
          st.customBarcodes[code] = newItem;
          st.deletedBarcodes = st.deletedBarcodes.filter((k) => k !== code);
        });
      }
      addEntryToDay(newItem, 1);
    });
    sec.querySelector('#v10-cancel-new-item')?.addEventListener('click', () => {
      pendingUnknownBarcode = null;
      renderCalSection();
    });

    sec.querySelector('#v10-tab-staples')?.addEventListener('click', () => {
      activeChipTab = 'staples';
      renderCalSection();
    });
    sec.querySelector('#v10-tab-pantry')?.addEventListener('click', () => {
      activeChipTab = 'pantry';
      renderCalSection();
    });

    sec.querySelectorAll('.v10-add-search').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = searchResults[Number(btn.dataset.idx)];
        if (item) { searchResults = []; addEntryToDay(item, 1); }
      });
    });

    sec.querySelectorAll('.v10-quick-staple').forEach((btn) => {
      btn.addEventListener('click', () => {
        const st = PH_QUICK_STAPLES[Number(btn.dataset.idx)];
        if (st) addEntryToDay(st, 1);
      });
    });

    sec.querySelectorAll('.v10-pantry-item').forEach((chip) => {
      chip.addEventListener('click', (e) => {
        if (e.target.closest('.v10-pantry-del')) return;
        const item = loadCalStore().customBarcodes[chip.dataset.code];
        if (item) addEntryToDay(item, 1);
      });
    });
    sec.querySelectorAll('.v10-pantry-del').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        deletePantryBarcode(btn.dataset.delCode);
      });
    });

    sec.querySelectorAll('.v10-dup').forEach((btn) => {
      btn.addEventListener('click', () => {
        const orig = entries[Number(btn.dataset.idx)];
        if (orig) addEntryToDay(orig, 1);
      });
    });
    sec.querySelectorAll('.v10-del[data-del-id]').forEach((btn) => {
      btn.addEventListener('click', () => deleteEntry(btn.dataset.delId));
    });
  }

  // --------------------------------------------------------------------------
  // 4. Remove "PARTIAL PAYMENTS & RUNNING BALANCE" Card
  // --------------------------------------------------------------------------
  function hidePartialPaymentsCard() {
    const candidates = document.querySelectorAll('h1, h2, h3, h4, div, span, p');
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (el.classList.contains(HIDDEN_CLASS)) continue;
      const t = (el.textContent || '').trim();
      if (t.length > 65 || !/PARTIAL\s+PAYMENTS\s*&\s*RUNNING\s+BALANCE/i.test(t)) continue;

      let card = el.parentElement;
      let targetCard = null;
      for (let d = 0; d < 8 && card && card !== document.body; d++) {
        const txt = card.textContent || '';
        const hasOwnMarkers =
          /INCOMING\s+TRANSFERS\s+LOG|CARRYOVER\s+TO\s+NEXT\s+MONTH|Funding\s+Progress/i.test(txt);
        const containsOtherSections =
          /EXPENSE\s+LEDGER|SISTER[- ]?IN[- ]?LAW|TOTAL\s+MONTH\s+BUDGET|CALORIE\s*&\s*PH\s+BARCODE/i.test(txt);

        if (containsOtherSections) break;
        if (hasOwnMarkers) targetCard = card;
        card = card.parentElement;
      }

      if (targetCard) {
        setHidden(targetCard, true);
        return;
      }
    }
  }

  // --------------------------------------------------------------------------
  // 5. Clean "GO 100% ONLINE & PIN SETTINGS" Modal
  // --------------------------------------------------------------------------
  function cleanOnlineSettingsModal() {
    const allTextareas = document.querySelectorAll('textarea');
    let cfgTextarea = null;
    for (let i = 0; i < allTextareas.length; i++) {
      const ta = allTextareas[i];
      const sample = (ta.getAttribute('placeholder') || '') + ' ' + (ta.value || '');
      if (/apiKey|projectId|authDomain|firebase/i.test(sample)) {
        cfgTextarea = ta;
        break;
      }
    }
    if (!cfgTextarea) return;

    let syncCard = cfgTextarea.parentElement;
    for (let i = 0; i < 6 && syncCard && syncCard !== document.body; i++) {
      const txt = syncCard.textContent || '';
      if (/100%\s*ONLINE\s+REAL-TIME\s+CLOUD\s+SYNC/i.test(txt) && /VAULT\s+ROOM\s+ID/i.test(txt)) {
        break;
      }
      syncCard = syncCard.parentElement;
    }
    if (!syncCard || syncCard === document.body) return;

    const walker = document.createTreeWalker(syncCard, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue && node.nodeValue.includes('(&gear;)')) {
        node.nodeValue = node.nodeValue.replace('(&gear;)', '(⚙)');
      }
    }

    const isConnected = /100%\s*Online\b(?!\s+REAL-TIME)/i.test(syncCard.textContent || '');
    const shouldHide = isConnected && !showAdvancedSetup;

    syncCard.querySelectorAll('p, div').forEach((el) => {
      if (el === syncCard) return;
      const t = (el.textContent || '').trim();
      if (/^Connect a free Firebase Firestore project once/i.test(t) && t.length < 280) {
        setHidden(el, shouldHide);
      }
    });

    setHidden(cfgTextarea, shouldHide);
    const prev = cfgTextarea.previousElementSibling;
    if (prev && /FIREBASE\s+WEB\s+CONFIG/i.test(prev.textContent || '')) setHidden(prev, shouldHide);
    syncCard.querySelectorAll('label, div, span').forEach((el) => {
      if (el === syncCard || el.children.length > 0) return;
      if (/^FIREBASE\s+WEB\s+CONFIG/i.test((el.textContent || '').trim())) setHidden(el, shouldHide);
    });
    const taParent = cfgTextarea.parentElement;
    if (
      taParent &&
      taParent !== syncCard &&
      /FIREBASE\s+WEB\s+CONFIG/i.test(taParent.textContent || '') &&
      !taParent.querySelector('input') &&
      !taParent.querySelector('button')
    ) {
      setHidden(taParent, shouldHide);
    }

    let disconnectBtn = null;
    syncCard.querySelectorAll('button').forEach((btn) => {
      if (btn.id === 'masa-v10-toggle-setup') return;
      const t = (btn.textContent || '').trim();
      if (/Connect\s*&\s*Go\s*Online/i.test(t) || /Copy\s*Synced\s*Device\s*Link/i.test(t)) {
        setHidden(btn, shouldHide);
      } else if (/^Disconnect$/i.test(t)) {
        disconnectBtn = btn;
      }
    });

    const detailsEl = syncCard.querySelector('details');
    if (detailsEl && /How to make your sheet 100% online/i.test(detailsEl.textContent || '')) {
      setHidden(detailsEl, shouldHide);
      const p = detailsEl.parentElement;
      if (p && p !== syncCard && !p.querySelector('input, textarea, button')) setHidden(p, shouldHide);
    } else {
      const guideNodes = syncCard.querySelectorAll('div, section, summary, p');
      for (let i = 0; i < guideNodes.length; i++) {
        const el = guideNodes[i];
        if (el === syncCard) continue;
        const t = (el.textContent || '').trim();
        if (/How to make your sheet 100% online/i.test(t) && !/VAULT\s+ROOM\s+ID/i.test(t)) {
          let box = el;
          while (
            box.parentElement &&
            box.parentElement !== syncCard &&
            !/VAULT\s+ROOM\s+ID|Disconnect/i.test(box.parentElement.textContent || '')
          ) {
            box = box.parentElement;
          }
          setHidden(box, shouldHide);
          break;
        }
      }
    }

    if (disconnectBtn && isConnected) {
      let toggleBtn = syncCard.querySelector('#masa-v10-toggle-setup');
      if (!toggleBtn) {
        toggleBtn = document.createElement('button');
        toggleBtn.id = 'masa-v10-toggle-setup';
        toggleBtn.type = 'button';
        toggleBtn.style.cssText =
          'cursor:pointer;border-radius:8px;padding:8px 12px;font-size:12px;font-weight:600;background:transparent;border:1px solid rgba(255,255,255,0.18);color:#94a394;margin-left:8px;';
        toggleBtn.addEventListener('click', () => {
          showAdvancedSetup = !showAdvancedSetup;
          cleanOnlineSettingsModal();
        });
        disconnectBtn.parentElement?.appendChild(toggleBtn);
      }
      setHidden(toggleBtn, false);
      const desired = showAdvancedSetup ? 'Hide Setup' : 'Advanced Setup';
      if (toggleBtn.textContent !== desired) toggleBtn.textContent = desired;
    }
  }

  // --------------------------------------------------------------------------
  // 6. 1 GB Sharded Receipt Storage (IndexedDB + `masa_receipts` Docs)
  // --------------------------------------------------------------------------
  function openShardDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('No IndexedDB'));
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGetShard(id) {
    if (memoryShardCache.has(id)) return memoryShardCache.get(id);
    try {
      const db = await openShardDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(id);
        req.onsuccess = () => {
          db.close();
          if (req.result) memoryShardCache.set(id, req.result);
          resolve(req.result || null);
        };
        req.onerror = () => { db.close(); resolve(null); };
      });
    } catch (_) {
      return null;
    }
  }

  async function idbPutShard(id, dataUrl) {
    memoryShardCache.set(id, dataUrl);
    try {
      const db = await openShardDb();
      await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(dataUrl, id);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); resolve(); };
      });
    } catch (_) {}
  }

  function loadShardMeta() {
    try {
      const raw = localStorage.getItem(SHARD_META_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return { shards: {} };
  }

  function saveShardMeta(meta) {
    try { localStorage.setItem(SHARD_META_KEY, JSON.stringify(meta)); } catch (_) {}
  }

  function extractShardId(src) {
    if (!src || typeof src !== 'string' || !src.includes('data-masa-shard')) return null;
    let decoded = src;
    try { decoded = decodeURIComponent(src); } catch (_) {}
    const m = decoded.match(/data-masa-shard=["']?([a-zA-Z0-9_-]+)/);
    return m ? m[1] : null;
  }

  function makeShardPointer(shardId) {
    return `${SHARD_PREFIX}${shardId}${SHARD_SUFFIX}`;
  }

  function hashString(str) {
    let h1 = 0xdeadbeef ^ str.length;
    let h2 = 0x41c6ce57 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  async function uploadShardToFirestore(shardId, dataUrl, session) {
    const { projectId, token, vaultId } = session;
    if (!projectId || !token) throw new Error('Missing active Firebase session');

    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/databases/(default)/documents/${SHARD_COLLECTION}/${encodeURIComponent(shardId)}`;

    const resp = await fetch(url, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          dataUrl: { stringValue: dataUrl },
          vaultId: { stringValue: vaultId },
          bytes: { integerValue: String(dataUrl.length) },
          updatedAt: { stringValue: new Date().toISOString() }
        }
      })
    });

    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      throw new Error(`Shard upload failed (${resp.status}) ${errTxt.slice(0, 70)}`);
    }
    await idbPutShard(shardId, dataUrl);
    return true;
  }

  async function fetchShardFromFirestore(shardId) {
    const cached = await idbGetShard(shardId);
    if (cached) return cached;
    if (inFlightFetches.has(shardId)) return inFlightFetches.get(shardId);

    const job = (async () => {
      try {
        const session = await getFirebaseAuthSession();
        if (!session.projectId || !session.token) return null;
        const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
          session.projectId
        )}/databases/(default)/documents/${SHARD_COLLECTION}/${encodeURIComponent(shardId)}`;
        const resp = await fetch(url, { headers: { Authorization: `Bearer ${session.token}` } });
        if (!resp.ok) return null;
        const json = await resp.json();
        const dataUrl = json?.fields?.dataUrl?.stringValue || null;
        if (dataUrl) {
          await idbPutShard(shardId, dataUrl);
          const meta = loadShardMeta();
          meta.shards[shardId] = dataUrl.length;
          saveShardMeta(meta);
        }
        return dataUrl;
      } catch (_) {
        return null;
      } finally {
        inFlightFetches.delete(shardId);
      }
    })();

    inFlightFetches.set(shardId, job);
    return job;
  }

  function hydrateShardedImages() {
    const imgs = document.querySelectorAll('img[src*="data-masa-shard"]');
    imgs.forEach((img) => {
      const shardId = extractShardId(img.getAttribute('src') || img.src || '');
      if (!shardId || img.dataset.v10Hydrating === shardId) return;
      img.dataset.v10Hydrating = shardId;
      fetchShardFromFirestore(shardId).then((dataUrl) => {
        if (dataUrl && img.isConnected) {
          img.src = dataUrl;
          img.dataset.v10Hydrated = shardId;
        }
      });
    });
  }

  function findLargeInlineImages(node, outList, visited) {
    if (!node || typeof node !== 'object' || visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      node.forEach((val, idx) => {
        if (typeof val === 'string' && val.startsWith('data:image/') && !val.includes('data-masa-shard') && val.length >= 1800) {
          outList.push({ parent: node, key: idx, dataUrl: val });
        } else if (val && typeof val === 'object') {
          findLargeInlineImages(val, outList, visited);
        }
      });
      return;
    }

    Object.keys(node).forEach((k) => {
      const val = node[k];
      if (typeof val === 'string' && val.startsWith('data:image/') && !val.includes('data-masa-shard') && val.length >= 1800) {
        outList.push({ parent: node, key: k, dataUrl: val });
      } else if (val && typeof val === 'object') {
        findLargeInlineImages(val, outList, visited);
      }
    });
  }

  function triggerVaultCloudSave() {
    const fns = [
      window.saveToCloud,
      window.syncToCloud,
      window.pushToCloud,
      window.saveVault,
      window.saveState,
      window.saveData
    ];
    for (const fn of fns) {
      if (typeof fn === 'function') {
        try { fn(); return true; } catch (_) {}
      }
    }
    return false;
  }

  async function offloadAllReceiptsTo1GBShards() {
    if (isShardingNow) return;
    isShardingNow = true;
    shardStatusMsg = 'Connecting to Firebase 1 GB shard storage...';
    enhanceReceiptGalleryMeter(true);

    try {
      const session = await getFirebaseAuthSession();
      if (!session.projectId || !session.token) {
        shardStatusMsg = 'Active Firebase session not ready yet — wait 2 seconds and try again.';
        return;
      }

      const targets = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || key === SHARD_META_KEY || key === CAL_STORAGE_KEY || /firebase/i.test(key)) continue;
        const raw = localStorage.getItem(key);
        if (!raw || raw[0] !== '{' || !raw.includes('data:image/')) continue;
        try {
          const parsed = JSON.parse(raw);
          const refs = [];
          findLargeInlineImages(parsed, refs, new WeakSet());
          if (refs.length > 0) targets.push({ storageKey: key, parsedObj: parsed, refs });
        } catch (_) {}
      }

      const winRefs = [];
      [window.vaultData, window.appData, window.budgetData, window.state, window.data]
        .filter((o) => o && typeof o === 'object')
        .forEach((o) => findLargeInlineImages(o, winRefs, new WeakSet()));

      const totalFound = targets.reduce((s, t) => s + t.refs.length, 0) + winRefs.length;
      if (totalFound === 0) {
        shardStatusMsg = 'All receipt photos are already in 1 GB sharded storage ✓';
        return;
      }

      const uniqueMap = new Map();
      const prefix = session.vaultId.replace(/[^a-z0-9]/gi, '').slice(0, 12);
      targets.forEach((t) =>
        t.refs.forEach((r) => {
          const sid = `sh_${prefix}_${hashString(r.dataUrl)}`;
          if (!uniqueMap.has(sid)) uniqueMap.set(sid, r.dataUrl);
          r.shardId = sid;
        })
      );
      winRefs.forEach((r) => {
        const sid = `sh_${prefix}_${hashString(r.dataUrl)}`;
        if (!uniqueMap.has(sid)) uniqueMap.set(sid, r.dataUrl);
        r.shardId = sid;
      });

      const entries = Array.from(uniqueMap.entries());
      const meta = loadShardMeta();
      let savedBytes = 0;

      for (let i = 0; i < entries.length; i++) {
        const [shardId, dataUrl] = entries[i];
        shardStatusMsg = `Uploading receipt ${i + 1}/${entries.length} to 1 GB cloud shards...`;
        enhanceReceiptGalleryMeter(true);
        await uploadShardToFirestore(shardId, dataUrl, session);
        meta.shards[shardId] = dataUrl.length;
        savedBytes += dataUrl.length;
      }

      saveShardMeta(meta);

      targets.forEach((t) => {
        t.refs.forEach((r) => { r.parent[r.key] = makeShardPointer(r.shardId); });
        localStorage.setItem(t.storageKey, JSON.stringify(t.parsedObj));
      });
      winRefs.forEach((r) => {
        r.parent[r.key] = makeShardPointer(r.shardId);
      });

      const pushed = triggerVaultCloudSave();
      const kbFreed = Math.round(savedBytes / 1024);
      shardStatusMsg = pushed
        ? `Moved ${entries.length} photo${entries.length > 1 ? 's' : ''} (~${kbFreed} KB) to 1 GB storage & synced ✓`
        : `Moved ${entries.length} photo${entries.length > 1 ? 's' : ''} (~${kbFreed} KB) to 1 GB storage ✓ Reloading...`;

      enhanceReceiptGalleryMeter(true);
      hydrateShardedImages();
      if (!pushed) setTimeout(() => location.reload(), 1200);
    } catch (err) {
      shardStatusMsg = `Shard upload paused: ${err?.message || 'Unknown error'} (original photos untouched).`;
    } finally {
      isShardingNow = false;
      enhanceReceiptGalleryMeter(true);
    }
  }

  function enhanceReceiptGalleryMeter(forceUpdate) {
    const nodes = document.querySelectorAll('div, span, p, h3, h4, strong, label');
    let meterHeading = null;
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.children.length === 0 && /^CLOUD VAULT STORAGE$/i.test((el.textContent || '').trim()) && isElementVisible(el)) {
        meterHeading = el;
        break;
      }
    }
    if (!meterHeading) return;

    const meterBox = meterHeading.closest('div')?.parentElement || meterHeading.parentElement;
    if (!meterBox) return;

    const meta = loadShardMeta();
    const shardValues = Object.values(meta.shards || {});
    const shardCount = shardValues.length;
    const shardKB = Math.round(shardValues.reduce((s, n) => s + (Number(n) || 0), 0) / 1024);
    const shardMB = (shardKB / 1024).toFixed(2);
    const sig = `${shardCount}|${shardKB}|${isShardingNow}|${shardStatusMsg}`;

    let bar = meterBox.querySelector('#masa-v10-shard-bar');
    if (bar && !forceUpdate && bar.dataset.sig === sig) return;

    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'masa-v10-shard-bar';
      bar.style.cssText =
        'margin-top:10px;padding-top:10px;border-top:1px solid rgba(57,255,20,0.18);display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;font-size:11.5px;color:#b7c9b8;';
      meterBox.appendChild(bar);
    }

    bar.dataset.sig = sig;
    bar.innerHTML = `
      <div>
        <strong style="color:#39ff14;">1 GB Sharded Photo Vault:</strong>
        <span>${shardCount} photo${shardCount === 1 ? '' : 's'} (${shardKB >= 1024 ? shardMB + ' MB' : shardKB + ' KB'} / 1,024 MB free)</span>
        ${shardStatusMsg ? `<div style="color:#c8ffc0;margin-top:3px;">${shardStatusMsg}</div>` : ''}
      </div>
      <button type="button" id="masa-v10-offload-btn" ${isShardingNow ? 'disabled' : ''} style="cursor:pointer;border-radius:8px;padding:7px 13px;font-size:11.5px;font-weight:700;background:linear-gradient(135deg,#39ff14,#18d647);color:#041305;border:none;white-space:nowrap;opacity:${isShardingNow ? '0.6' : '1'};">
        ${isShardingNow ? 'Moving to 1 GB...' : '⚡ Move Photos to 1 GB Storage'}
      </button>
    `;

    bar.querySelector('#masa-v10-offload-btn')?.addEventListener('click', offloadAllReceiptsTo1GBShards);
  }

  // --------------------------------------------------------------------------
  // 7. Live Version Pill (Tap to Clear Stale PWA Cache & Reload)
  // --------------------------------------------------------------------------
  function ensureLiveBadge() {
    if (document.getElementById(BADGE_ID) || !document.body) return;
    const oldBadge = document.getElementById('masa-v94-live-badge');
    if (oldBadge) oldBadge.remove();

    const btn = document.createElement('button');
    btn.id = BADGE_ID;
    btn.type = 'button';
    btn.title = 'v10 active — tap to clear PWA cache and pull latest update';
    btn.textContent = 'v10 ✓';
    btn.addEventListener('click', async () => {
      if (!confirm('Clear cached app files and pull the latest MASA update? (All budget & calorie data stays safe.)')) return;
      btn.textContent = 'Updating...';
      try {
        if (navigator.serviceWorker) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister()));
        }
        if (window.caches) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
      } catch (_) {}
      location.reload();
    });
    document.body.appendChild(btn);
  }

  // --------------------------------------------------------------------------
  // 8. Lightweight Coordinator (Zero MutationObserver on document.body)
  // --------------------------------------------------------------------------
  function runUiPass() {
    if (document.hidden) return;
    injectStyles();
    ensureLiveBadge();
    hidePartialPaymentsCard();
    cleanOnlineSettingsModal();
    hydrateShardedImages();
    enhanceReceiptGalleryMeter(false);
    if (!isLockScreenVisible() && !document.getElementById(SECTION_ID)) {
      renderCalSection();
      syncCalorieWithCloud(false);
    }
  }

  function bootV10() {
    let clickTimer = null;
    document.addEventListener(
      'click',
      () => {
        if (clickTimer) clearTimeout(clickTimer);
        clickTimer = setTimeout(runUiPass, 120);
      },
      true
    );

    window.addEventListener('focus', () => {
      if (!isLockScreenVisible()) syncCalorieWithCloud(false);
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !isLockScreenVisible()) syncCalorieWithCloud(false);
    });

    setTimeout(runUiPass, 300);
    setTimeout(() => { if (!isLockScreenVisible()) syncCalorieWithCloud(false); }, 1500);
    setInterval(runUiPass, 1800);
    setInterval(() => {
      if (!document.hidden && !isLockScreenVisible()) syncCalorieWithCloud(false);
    }, 8000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootV10);
  } else {
    bootV10();
  }
})();
