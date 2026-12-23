/* Lazy-loaded, self-hosted OCR module using bundled Tesseract.js v5.
 * Nothing in vendor/tesseract/ is fetched until the user actually runs Photo Translate.
 */
(function (global) {
  'use strict';

  var libPromise = null;
  var worker = null;
  var workerLang = null;
  var progressCb = null;

  function abs(rel) {
    return new URL(rel, location.href).href;
  }

  function loadLib() {
    if (global.Tesseract) return Promise.resolve(global.Tesseract);
    if (libPromise) return libPromise;
    libPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = abs('./vendor/tesseract/tesseract.min.js');
      s.async = true;
      s.onload = function () {
        if (global.Tesseract) resolve(global.Tesseract);
        else reject(new Error('OCR library failed to initialize'));
      };
      s.onerror = function () {
        libPromise = null;
        reject(new Error('Could not load OCR engine'));
      };
      document.head.appendChild(s);
    });
    return libPromise;
  }

  // Downscale large phone photos (12MP/48MP iPhone shots can OOM Safari WASM)
  // and apply gentle grayscale contrast normalization for printed notices & labels.
  function preprocessImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var maxDim = 1600;
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          if (!w || !h) { URL.revokeObjectURL(url); reject(new Error('Empty image')); return; }
          var scale = Math.min(1, maxDim / Math.max(w, h));
          var cw = Math.max(1, Math.round(w * scale));
          var ch = Math.max(1, Math.round(h * scale));
          var canvas = document.createElement('canvas');
          canvas.width = cw;
          canvas.height = ch;
          var ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, cw, ch);
          ctx.drawImage(img, 0, 0, cw, ch);
          URL.revokeObjectURL(url);

          // Gentle grayscale + mild contrast stretch (1.2x around 128)
          try {
            var id = ctx.getImageData(0, 0, cw, ch);
            var d = id.data;
            for (var i = 0; i < d.length; i += 4) {
              var g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
              g = (g - 128) * 1.2 + 128;
              if (g < 0) g = 0; else if (g > 255) g = 255;
              d[i] = d[i + 1] = d[i + 2] = g;
            }
            ctx.putImageData(id, 0, 0);
          } catch (e) { /* keep raw resized canvas if getImageData fails */ }

          resolve(canvas);
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('Could not read that image'));
      };
      img.src = url;
    });
  }

  function ensureWorker(lang, onProgress) {
    progressCb = onProgress || null;
    if (worker && workerLang === lang) return Promise.resolve(worker);
    var closeOld = worker
      ? worker.terminate().catch(function () {}).then(function () { worker = null; workerLang = null; })
      : Promise.resolve();
    return closeOld.then(function () {
      if (progressCb) progressCb('Loading OCR engine…', 0.08);
      return loadLib();
    }).then(function (Tesseract) {
      if (progressCb) progressCb('Loading ' + (lang === 'spa' ? 'Spanish' : 'English') + ' language data…', 0.2);
      return Tesseract.createWorker(lang, 1, {
        workerPath: abs('./vendor/tesseract/worker.min.js'),
        corePath: abs('./vendor/tesseract/'),
        langPath: abs('./vendor/tesseract/lang'),
        gzip: true,
        logger: function (m) {
          if (!progressCb || !m) return;
          if (m.status === 'recognizing text') {
            progressCb('Reading text… ' + Math.round((m.progress || 0) * 100) + '%', 0.35 + (m.progress || 0) * 0.65);
          } else if (m.status && m.status.indexOf('loading') === 0) {
            progressCb('Preparing OCR…', 0.25);
          }
        }
      });
    }).then(function (w) {
      worker = w;
      workerLang = lang;
      return w;
    });
  }

  function cleanOcrText(raw) {
    return String(raw || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function recognize(file, lang, onProgress) {
    var tessLang = (lang === 'es' || lang === 'spa') ? 'spa' : 'eng';
    if (onProgress) onProgress('Preparing photo…', 0.04);
    return preprocessImage(file).then(function (canvas) {
      return ensureWorker(tessLang, onProgress).then(function (w) {
        if (onProgress) onProgress('Reading text…', 0.35);
        return w.recognize(canvas);
      });
    }).then(function (res) {
      var text = cleanOcrText(res && res.data && res.data.text);
      return { text: text, confidence: res && res.data ? res.data.confidence : 0 };
    });
  }

  function dispose() {
    if (!worker) return Promise.resolve();
    var w = worker;
    worker = null;
    workerLang = null;
    return w.terminate().catch(function () {});
  }

  global.SpanslatorOCR = {
    recognize: recognize,
    dispose: dispose
  };
})(window);
