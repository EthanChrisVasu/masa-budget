/**
 * MASA // PH Student Budget Vault — Drop-In Feature Module (masa-updates.js)
 * Loaded by index.html via:
 *   <script type="module" src="masa-updates.js"></script>
 *
 * Smart-integrated features:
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
  // BOOTSTRAP
  // -------------------------------------------------------------------------
  function initUpdates() {
    injectStyles();
    ensureTopBarClean();
    setupReceiptOcrUI();
    setupReceiptCaptureHooks();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(initUpdates, 0));
  } else {
    setTimeout(initUpdates, 0);
  }
})();
