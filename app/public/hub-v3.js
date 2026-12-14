/**
 * ============================================================================
 * Radiology Enterprise Training Hub v3.0.0 — Enterprise UI & Governance Module
 * (hub-v3.js)
 * ============================================================================
 */
(function () {
  'use strict';

  var _activeUploadXhr = null;
  var _lastAnalyticsData = null;
  var _lastAuditLogs = [];
  var _searchDebounceTimer = null;

  function _esc(s) {
    return typeof window.escapeHtml === 'function'
      ? window.escapeHtml(s)
      : String(s || '').replace(/[&<>"']/g, function (c) {
          return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
  }

  function _csvCell(v) {
    var s = String(v === null || v === undefined ? '' : v).replace(/"/g, '""');
    return '"' + s + '"';
  }

  function _downloadCsv(filename, headers, rows) {
    var lines = [headers.map(_csvCell).join(',')];
    rows.forEach(function (r) { lines.push(r.map(_csvCell).join(',')); });
    var blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  function _formatBytes(bytes) {
    var b = Number(bytes || 0);
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(2) + ' MB';
  }

  // ==========================================================================
  // 1. DIRECT-TO-GCS V4 SIGNED RESUMABLE UPLOAD WITH PROGRESS & CANCEL
  // ==========================================================================
  function setUploadProgressUI(pct, label) {
    var recWrap = document.getElementById('recUploadProgressWrap');
    var recBar = document.getElementById('recUploadProgressBar');
    var recLbl = document.getElementById('recUploadProgressLabel');
    var veWrap = document.getElementById('veUploadProgressWrap');
    var veBar = document.getElementById('veUploadProgressBar');
    var vePct = document.getElementById('veUploadProgressPct');

    if (pct === null) {
      if (recWrap) recWrap.classList.add('hidden');
      if (veWrap) veWrap.classList.add('hidden');
      return;
    }
    var p = Math.max(0, Math.min(100, Math.round(pct)));
    if (recWrap && recBar) {
      recWrap.classList.remove('hidden');
      recBar.style.width = p + '%';
      if (recLbl) recLbl.textContent = (label || 'Uploading directly to GCS...') + ' (' + p + '%)';
    }
    if (veWrap && veBar) {
      veWrap.classList.remove('hidden');
      veBar.style.width = p + '%';
      if (vePct) vePct.textContent = p + '%';
    }
  }

  window.cancelActiveGcsUpload = function () {
    if (_activeUploadXhr) {
      _activeUploadXhr.abort();
      _activeUploadXhr = null;
      setUploadProgressUI(null);
      if (typeof showToast === 'function') showToast('Upload cancelled.', 'info');
    }
  };

  function uploadViaSignedUrl(fileOrBlob, fileName, folder) {
    var contentType = (fileOrBlob && fileOrBlob.type)
      ? String(fileOrBlob.type).split(';')[0].trim().toLowerCase()
      : 'video/webm';
    var safeName = fileName || ('media_' + Date.now() + '.webm');

    return fetch('/api/media/upload-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: safeName,
        contentType: contentType,
        folder: folder || 'media',
        fileSize: fileOrBlob.size || 0
      })
    })
      .then(function (r) {
        if (r.status === 401) {
          window.location.href = '/login?next=' + encodeURIComponent(window.location.pathname);
          throw new Error('Authentication required');
        }
        return r.json().then(function (d) {
          if (!r.ok || d.error) throw new Error(d.error || 'Signed URL request failed');
          return d;
        });
      })
      .then(function (signed) {
        return new Promise(function (resolve, reject) {
          var xhr = new XMLHttpRequest();
          _activeUploadXhr = xhr;
          setUploadProgressUI(2, 'Uploading directly to GCS...');
          xhr.open('PUT', signed.uploadUrl, true);
          xhr.setRequestHeader('Content-Type', signed.contentType);
          xhr.upload.onprogress = function (ev) {
            if (ev.lengthComputable && ev.total > 0) {
              setUploadProgressUI((ev.loaded / ev.total) * 95, 'Uploading to GCS...');
            }
          };
          xhr.onload = function () {
            _activeUploadXhr = null;
            if (xhr.status >= 200 && xhr.status < 300) {
              setUploadProgressUI(98, 'Verifying file signature...');
              resolve(signed);
            } else {
              setUploadProgressUI(null);
              reject(new Error('Direct GCS upload failed (HTTP ' + xhr.status + ')'));
            }
          };
          xhr.onerror = function () {
            _activeUploadXhr = null;
            setUploadProgressUI(null);
            reject(new Error('Network/CORS error during direct GCS upload'));
          };
          xhr.onabort = function () {
            _activeUploadXhr = null;
            setUploadProgressUI(null);
            reject(new Error('Upload cancelled by user'));
          };
          xhr.send(fileOrBlob);
        });
      })
      .then(function (signed) {
        return fetch('/api/media/complete-upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            objectPath: signed.objectPath,
            contentType: signed.contentType
          })
        }).then(function (r) {
          setUploadProgressUI(null);
          return r.json().then(function (d) {
            if (!r.ok || d.error) throw new Error(d.error || 'Upload verification failed');
            return d;
          });
        });
      });
  }

  function uploadViaMultipartFallback(fileOrBlob, fileName, folder) {
    return new Promise(function (resolve, reject) {
      var formData = new FormData();
      formData.append('folder', folder || 'media');
      formData.append('file', fileOrBlob, fileName || ('media_' + Date.now() + '.webm'));
      var xhr = new XMLHttpRequest();
      _activeUploadXhr = xhr;
      setUploadProgressUI(5, 'Streaming via Cloud Run...');
      xhr.open('POST', '/api/upload-media', true);
      xhr.upload.onprogress = function (ev) {
        if (ev.lengthComputable && ev.total > 0) {
          setUploadProgressUI((ev.loaded / ev.total) * 95, 'Streaming media...');
        }
      };
      xhr.onload = function () {
        _activeUploadXhr = null;
        setUploadProgressUI(null);
        try {
          var parsed = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300 && !parsed.error) return resolve(parsed);
          return reject(new Error(parsed.error || ('Upload failed HTTP ' + xhr.status)));
        } catch (_) {
          return reject(new Error('Upload failed HTTP ' + xhr.status));
        }
      };
      xhr.onerror = function () {
        _activeUploadXhr = null;
        setUploadProgressUI(null);
        reject(new Error('Network error during upload'));
      };
      xhr.onabort = function () {
        _activeUploadXhr = null;
        setUploadProgressUI(null);
        reject(new Error('Upload cancelled by user'));
      };
      xhr.send(formData);
    });
  }

  if (window.backendBridge) {
    window.backendBridge.uploadFileToGcs = function (fileOrBlob, fileName, folder) {
      return uploadViaSignedUrl(fileOrBlob, fileName, folder).catch(function (err) {
        if (err && /cancelled/i.test(err.message)) throw err;
        if (err && /signature|unsupported/i.test(err.message)) throw err;
        // Fallback to multipart streaming if signed URL unavailable in dev or CORS blocked
        return uploadViaMultipartFallback(fileOrBlob, fileName, folder);
      });
    };
  }

  // ==========================================================================
  // 2. INLINE PDF SOP UPLOAD & VIEWER + VIDEO CHAPTER SEEKING
  // ==========================================================================
  window.handleSopPdfUpload = async function (e) {
    var file = e.target && e.target.files && e.target.files[0];
    if (!file) return;
    var statusEl = document.getElementById('scPdfUploadStatus');
    if (statusEl) {
      statusEl.textContent = 'Uploading ' + file.name + ' to Cloud Storage...';
      statusEl.classList.remove('hidden');
    }
    try {
      var res = await window.backendBridge.uploadFileToGcs(file, file.name, 'sop_docs');
      var urlInput = document.getElementById('scSecondaryInput');
      var titleInput = document.getElementById('scTitleInput');
      if (urlInput) urlInput.value = res.url;
      if (titleInput && !titleInput.value.trim()) titleInput.value = file.name;
      if (statusEl) statusEl.textContent = '✓ PDF uploaded & verified! Click Save Item below.';
      showToast('SOP PDF uploaded to Cloud Storage!', 'success');
    } catch (err) {
      if (statusEl) statusEl.textContent = 'Upload failed: ' + (err.message || err);
      showToast('PDF upload failed: ' + (err.message || err), 'error');
    }
  };

  window.openInlinePdfViewer = function (encodedTitle, encodedUrl) {
    var title = decodeURIComponent(encodedTitle || 'SOP Manual');
    var url = decodeURIComponent(encodedUrl || '');
    var safe = window.safeUrl ? window.safeUrl(url) : url;
    if (!safe || safe === '#') return showToast('Invalid document URL.', 'error');
    document.getElementById('pdfViewerTitle').textContent = title;
    document.getElementById('pdfViewerFrame').src = safe;
    document.getElementById('pdfViewerOpenNewTab').href = safe;
    document.getElementById('pdfViewerModal').classList.remove('hidden');
    if (window.lucide) lucide.createIcons();
  };

  window.closePdfViewerModal = function () {
    document.getElementById('pdfViewerFrame').src = 'about:blank';
    document.getElementById('pdfViewerModal').classList.add('hidden');
  };

  window.seekSectionVideo = function (videoElId, seconds) {
    var vid = document.getElementById(videoElId);
    if (!vid) return showToast('Video element not available.', 'info');
    try {
      vid.currentTime = Number(seconds) || 0;
      vid.play().catch(function () {});
    } catch (_) {}
  };

  // ==========================================================================
  // 3. READING-ROOM DARK / LIGHT THEME TOGGLE
  // ==========================================================================
  function applySavedTheme() {
    var saved = localStorage.getItem('radtraining_theme') || 'dark';
    document.documentElement.classList.toggle('theme-light', saved === 'light');
  }

  window.toggleReadingRoomTheme = function () {
    var isLight = document.documentElement.classList.toggle('theme-light');
    localStorage.setItem('radtraining_theme', isLight ? 'light' : 'dark');
    showToast('Switched to ' + (isLight ? 'High-Contrast Light' : 'Reading-Room Dark') + ' theme', 'info');
  };

  // ==========================================================================
  // 4. GLOBAL FULL-TEXT KNOWLEDGE SEARCH OVERLAY (SHORTCUT: /)
  // ==========================================================================
  window.openGlobalSearchModal = function () {
    var modal = document.getElementById('globalSearchModal');
    if (!modal) return;
    modal.classList.remove('hidden');
    var inp = document.getElementById('globalSearchInput');
    if (inp) {
      inp.focus();
      inp.select();
    }
    if (window.lucide) lucide.createIcons();
  };

  window.closeGlobalSearchModal = function () {
    var modal = document.getElementById('globalSearchModal');
    if (modal) modal.classList.add('hidden');
  };

  window.runGlobalKnowledgeSearch = function (query) {
    var box = document.getElementById('globalSearchResults');
    if (!box) return;
    var q = String(query || '').trim();
    if (q.length < 2) {
      box.innerHTML = '<div class="p-6 text-center text-slate-400 italic">Type at least 2 characters to search across the entire Radiology Enterprise Knowledge Base.</div>';
      return;
    }
    if (_searchDebounceTimer) clearTimeout(_searchDebounceTimer);
    box.innerHTML = '<div class="p-4 text-center text-cyan-300 font-mono animate-pulse">Searching clinical SOPs, videos, and manuals...</div>';
    _searchDebounceTimer = setTimeout(function () {
      window.backendBridge.call('searchKnowledgeBase', [q]).then(function (results) {
        if (!results || !results.length) {
          box.innerHTML = '<div class="p-6 text-center text-slate-400 italic">No matching clinical protocols found for "' + _esc(q) + '".</div>';
          return;
        }
        box.innerHTML = results.map(function (r) {
          return '<button type="button" onclick="openSearchResultSection(\'' + encodeURIComponent(r.sectionKey) + '\')" class="w-full text-left p-3 rounded-xl bg-[#081426] hover:bg-[#18355c] border border-[#1e3f66] hover:border-cyan-400 transition space-y-1">' +
            '<div class="flex items-center justify-between gap-2">' +
              '<span class="font-bold text-xs text-white">' + _esc(r.title) + '</span>' +
              '<span class="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-950 text-cyan-300 border border-cyan-500/30">' + _esc(r.matchType) + '</span>' +
            '</div>' +
            '<div class="text-[10px] font-tech text-cyan-400">' + _esc(r.domain) + ' • SOP v' + _esc(r.version || '1.0') + '</div>' +
            '<p class="text-[11px] text-slate-300 line-clamp-2">' + _esc(r.snippet) + '</p>' +
          '</button>';
        }).join('');
      }).catch(function (err) {
        box.innerHTML = '<div class="p-4 text-center text-rose-300">Search error: ' + _esc(err.message || err) + '</div>';
      });
    }, 220);
  };

  window.openSearchResultSection = function (encodedSecKey) {
    var secKey = decodeURIComponent(encodedSecKey || '');
    window.closeGlobalSearchModal();
    if (typeof window.switchMainView === 'function') window.switchMainView('knowledge');
    if (typeof window.loadSectionData === 'function') window.loadSectionData(secKey);
  };

  // ==========================================================================
  // 5. MY CREDENTIALS & TRANSCRIPT + PRINTABLE CERTIFICATE
  // ==========================================================================
  window._myCertificatesCache = [];

  window.loadMyCredentialsView = function () {
    var container = document.getElementById('myCredentialsContent');
    if (!container) return;
    container.innerHTML = '<div class="grid grid-cols-1 md:grid-cols-3 gap-4"><div class="h-28 rounded-2xl skeleton-shimmer"></div><div class="h-28 rounded-2xl skeleton-shimmer"></div><div class="h-28 rounded-2xl skeleton-shimmer"></div></div>';

    window.backendBridge.call('getMyCredentials', []).then(function (data) {
      var certs = data.certificates || [];
      window._myCertificatesCache = certs;
      var assignments = data.assignments || [];
      var dops = data.dopsEvaluations || [];
      var pathways = data.pathways || [];
      var pwMap = {};
      pathways.forEach(function (p) { pwMap[p.id] = p; });
      var completedSecs = (data.user && data.user.completedSections) || [];

      var summaryHtml =
        '<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">' +
          '<div class="glass-card p-4 rounded-2xl border border-[#1e3f66]"><div class="text-[10px] font-tech uppercase text-slate-400">Active Certificates</div><div class="text-2xl font-extrabold text-emerald-400 mt-1">' + certs.length + '</div></div>' +
          '<div class="glass-card p-4 rounded-2xl border border-[#1e3f66]"><div class="text-[10px] font-tech uppercase text-slate-400">Assigned Pathways</div><div class="text-2xl font-extrabold text-cyan-400 mt-1">' + assignments.length + '</div></div>' +
          '<div class="glass-card p-4 rounded-2xl border border-[#1e3f66]"><div class="text-[10px] font-tech uppercase text-slate-400">SOP Sections Reviewed</div><div class="text-2xl font-extrabold text-white mt-1">' + completedSecs.length + '</div></div>' +
          '<div class="glass-card p-4 rounded-2xl border border-[#1e3f66]"><div class="text-[10px] font-tech uppercase text-slate-400">DOPS Sign-Offs</div><div class="text-2xl font-extrabold text-amber-300 mt-1">' + dops.length + '</div></div>' +
        '</div>';

      var certsHtml =
        '<div class="glass-card p-5 rounded-2xl space-y-4 border border-[#1e3f66]">' +
          '<h3 class="font-tech text-xs uppercase font-bold text-emerald-400 flex items-center gap-2"><i data-lucide="award" class="w-4 h-4"></i> Verified Clinical Certificates (Radiology Management LLC)</h3>' +
          (certs.length ? (
            '<div class="grid grid-cols-1 md:grid-cols-2 gap-4">' +
              certs.map(function (c, idx) {
                var expDate = c.expirationDate ? new Date(c.expirationDate) : null;
                var daysLeft = expDate ? Math.ceil((expDate.getTime() - Date.now()) / 86400000) : null;
                var expBadge = daysLeft === null ? '' : (
                  daysLeft <= 0
                    ? '<span class="px-2 py-0.5 rounded bg-rose-950 text-rose-300 border border-rose-500/40 text-[10px] font-mono">Expired</span>'
                    : (daysLeft <= 60
                      ? '<span class="px-2 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-500/40 text-[10px] font-mono">Expires in ' + daysLeft + 'd</span>'
                      : '<span class="px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/40 text-[10px] font-mono">Valid (' + daysLeft + 'd left)</span>')
                );
                return '<div class="p-4 rounded-xl bg-[#081426] border border-[#1e3f66] space-y-2.5 flex flex-col justify-between">' +
                  '<div class="space-y-1">' +
                    '<div class="flex items-start justify-between gap-2"><div class="font-bold text-sm text-white">' + _esc(c.examTitle) + '</div>' + expBadge + '</div>' +
                    '<div class="text-[11px] text-cyan-400 font-tech">' + _esc(c.pathwayTitle) + '</div>' +
                    '<div class="text-[11px] font-mono text-slate-300">Score: <strong class="text-emerald-400">' + _esc(c.score) + '</strong> • ID: ' + _esc(c.certificateId) + '</div>' +
                    '<div class="text-[10px] font-mono text-slate-400">Issued: ' + _esc(c.issuedAt ? new Date(c.issuedAt).toLocaleDateString() : 'N/A') + (expDate ? (' • Expires: ' + _esc(expDate.toLocaleDateString())) : '') + '</div>' +
                  '</div>' +
                  '<div class="flex items-center gap-2 pt-2 border-t border-[#1e3f66]/60">' +
                    '<button type="button" onclick="openCertificateModal(' + idx + ')" class="flex-1 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-lg flex items-center justify-center gap-1.5"><i data-lucide="printer" class="w-3.5 h-3.5"></i> Certificate PDF</button>' +
                    (c.verifyUrl ? '<a href="' + _esc(c.verifyUrl) + '" target="_blank" rel="noopener noreferrer" class="px-3 py-1.5 bg-[#112542] hover:bg-[#18355c] border border-[#1e3f66] text-cyan-300 font-bold text-xs rounded-lg">Verify JSON</a>' : '') +
                  '</div>' +
                '</div>';
              }).join('') +
            '</div>'
          ) : '<div class="p-6 text-center text-xs text-slate-400 italic">Complete an accredited assessment or clinical simulation to earn your first Radiology Management LLC certificate.</div>') +
        '</div>';

      var progressHtml =
        '<div class="glass-card p-5 rounded-2xl space-y-3 border border-[#1e3f66]">' +
          '<h3 class="font-tech text-xs uppercase font-bold text-cyan-400 flex items-center gap-2"><i data-lucide="git-merge" class="w-4 h-4"></i> Pathway Progress &amp; Due Dates</h3>' +
          (assignments.length ? assignments.map(function (a) {
            var pw = pwMap[a.pathwayId];
            var secs = (pw && Array.isArray(pw.sections)) ? pw.sections : [];
            var done = secs.filter(function (s) { return completedSecs.indexOf(s) >= 0; }).length;
            var pct = secs.length ? Math.round((done / secs.length) * 100) : (a.status === 'completed' ? 100 : 0);
            var isOverdue = a.status !== 'completed' && a.dueDate && Date.parse(a.dueDate) < Date.now();
            return '<div class="p-3.5 rounded-xl bg-[#081426] border border-[#1e3f66] space-y-2">' +
              '<div class="flex flex-wrap items-center justify-between gap-2">' +
                '<span class="font-bold text-xs text-white">' + _esc(pw ? pw.title : a.pathwayId) + '</span>' +
                '<div class="flex items-center gap-2">' +
                  (a.dueDate ? '<span class="text-[10px] font-mono ' + (isOverdue ? 'text-rose-300' : 'text-slate-300') + '">Due: ' + _esc(a.dueDate) + '</span>' : '') +
                  '<span class="px-2 py-0.5 rounded text-[10px] font-mono ' + (a.status === 'completed' ? 'bg-emerald-950 text-emerald-300 border border-emerald-500/40' : (isOverdue ? 'bg-rose-950 text-rose-300 border border-rose-500/40' : 'bg-cyan-950 text-cyan-300 border border-cyan-500/40')) + '">' + _esc(isOverdue ? 'Overdue' : a.status) + '</span>' +
                '</div>' +
              '</div>' +
              '<div class="w-full h-2 bg-[#0f213b] rounded-full overflow-hidden"><div class="h-full bg-gradient-to-r from-cyan-500 to-emerald-400" style="width:' + pct + '%"></div></div>' +
              '<div class="text-[10px] font-mono text-slate-400">' + done + ' of ' + secs.length + ' SOP sections reviewed (' + pct + '%)</div>' +
            '</div>';
          }).join('') : '<div class="text-xs text-slate-400 italic">No pathways assigned yet.</div>') +
        '</div>';

      container.innerHTML = summaryHtml + certsHtml + progressHtml;
      if (window.lucide) lucide.createIcons();
    }).catch(function (err) {
      container.innerHTML = '<div class="p-6 text-center text-rose-300 text-xs">Failed to load credentials: ' + _esc(err.message || err) + '</div>';
    });
  };

  window.openCertificateModal = function (idx) {
    var cert = (window._myCertificatesCache || [])[idx];
    if (!cert) return;
    var sheet = document.getElementById('certificatePrintableSheet');
    if (!sheet) return;
    var issuedStr = cert.issuedAt ? new Date(cert.issuedAt).toLocaleDateString() : new Date().toLocaleDateString();
    var expStr = cert.expirationDate ? new Date(cert.expirationDate).toLocaleDateString() : 'N/A';

    sheet.innerHTML =
      '<div class="flex items-center justify-center gap-3">' +
        '<img src="/assets/favicon.svg" alt="Radiology Management LLC" class="w-12 h-12 rounded-xl">' +
        '<div class="text-left">' +
          '<div class="text-xs font-mono uppercase tracking-widest text-cyan-800 font-bold">Radiology Management LLC</div>' +
          '<div class="text-base font-extrabold text-slate-900">Radiology Enterprise Training Hub</div>' +
        '</div>' +
      '</div>' +
      '<div class="border-t border-b border-cyan-200 py-5 space-y-2">' +
        '<div class="text-xs uppercase tracking-[0.2em] text-slate-500 font-bold">Certificate of Clinical Competency</div>' +
        '<div class="text-xs text-slate-600">This certifies that</div>' +
        '<div class="text-2xl font-extrabold text-slate-950 font-mono">' + _esc((window.currentUser && window.currentUser.email) || '') + '</div>' +
        '<div class="text-xs text-slate-600">has successfully met all clinical accreditation standards for</div>' +
        '<div class="text-xl font-bold text-cyan-800">' + _esc(cert.examTitle) + '</div>' +
        '<div class="text-xs text-slate-700 font-semibold">' + _esc(cert.pathwayTitle) + ' • Achieved Score: <strong>' + _esc(cert.score) + '</strong></div>' +
      '</div>' +
      '<div class="grid grid-cols-3 gap-4 pt-2 text-[11px] font-mono text-slate-700">' +
        '<div><div class="text-slate-400 uppercase text-[9px]">Certificate ID</div><div class="font-bold">' + _esc(cert.certificateId) + '</div></div>' +
        '<div><div class="text-slate-400 uppercase text-[9px]">Issued Date</div><div class="font-bold">' + _esc(issuedStr) + '</div></div>' +
        '<div><div class="text-slate-400 uppercase text-[9px]">Valid Through</div><div class="font-bold">' + _esc(expStr) + '</div></div>' +
      '</div>' +
      '<div class="text-[10px] text-slate-500 pt-2">Verify authenticity at <span class="font-mono text-cyan-800">' + _esc(cert.verifyUrl || 'https://radtraining.org') + '</span></div>';

    document.getElementById('certificatePreviewModal').classList.remove('hidden');
    if (window.lucide) lucide.createIcons();
  };

  window.closeCertificateModal = function () {
    document.getElementById('certificatePreviewModal').classList.add('hidden');
  };

  // ==========================================================================
  // 6. ENTERPRISE USER LIFECYCLE, CSV IMPORT & MASKED SET PASSWORD MODAL
  // ==========================================================================
  window.copyLastActivationLink = function () {
    var link = window._lastActivationUrl || 'https://radtraining.org/login?tab=activate';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(function () {
        showToast('1-click activation link copied to clipboard!', 'success');
      }).catch(function () {
        showToast('Activation link: ' + link, 'info');
      });
    } else {
      showToast('Activation link: ' + link, 'info');
    }
  };

  window.renderFilteredUsersTable = function () {
    var tbody = document.getElementById('usersTableBody');
    if (!tbody) return;
    var users = window.hubState.roles || {};
    var q = String((document.getElementById('userSearchFilter') || {}).value || '').trim().toLowerCase();
    var roleF = (document.getElementById('userRoleFilter') || {}).value || 'all';
    var statusF = (document.getElementById('userStatusFilter') || {}).value || 'all';

    var emails = Object.keys(users).sort().filter(function (email) {
      var u = users[email] || {};
      var role = typeof u === 'object' ? (u.role || 'End User') : u;
      var disabled = Boolean(u && u.disabled);
      var hasPwd = Boolean(u && u.hasPassword);
      if (q) {
        var hay = (email + ' ' + (u.facility || '') + ' ' + (u.department || '') + ' ' + role).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      if (roleF !== 'all' && role !== roleF) return false;
      if (statusF === 'suspended' && !disabled) return false;
      if (statusF === 'active' && (disabled || !hasPwd)) return false;
      if (statusF === 'pending' && (disabled || hasPwd)) return false;
      return true;
    });

    if (!emails.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="p-4 text-center text-slate-400 italic">No matching user accounts.</td></tr>';
      return;
    }

    tbody.innerHTML = emails.map(function (email) {
      var u = users[email] || {};
      var role = typeof u === 'object' ? (u.role || 'End User') : u;
      var disabled = Boolean(u && u.disabled);
      var hasPwd = Boolean(u && u.hasPassword);
      var hasInv = Boolean(u && u.hasPendingInvite);
      var siteInfo = [u.facility, u.department].filter(Boolean).join(' • ');
      var statusBadge = disabled
        ? '<span class="px-2 py-0.5 rounded text-[10px] bg-rose-950 text-rose-300 border border-rose-500/40">Suspended</span>'
        : (hasPwd
          ? '<span class="px-2 py-0.5 rounded text-[10px] bg-emerald-950 text-emerald-300 border border-emerald-500/40">Active</span>'
          : (hasInv
            ? '<span class="px-2 py-0.5 rounded text-[10px] bg-amber-950 text-amber-300 border border-amber-500/40">Invite Pending</span>'
            : '<span class="px-2 py-0.5 rounded text-[10px] bg-slate-800 text-slate-300 border border-slate-600/40">Needs Activation</span>'));

      var encEmail = encodeURIComponent(email);
      var isSelf = window.currentUser && window.currentUser.email === email;
      var lastAct = u.lastActive && u.lastActive !== 'N/A' ? new Date(u.lastActive).toLocaleDateString() : (u.createdDate || 'N/A');

      return '<tr class="border-b border-[#1e3f66]">' +
        '<td class="p-2 font-medium text-white">' + _esc(email) + '</td>' +
        '<td class="p-2"><div class="text-cyan-400 font-tech uppercase text-[11px]">' + _esc(role) + '</div>' + (siteInfo ? '<div class="text-[10px] text-slate-400">' + _esc(siteInfo) + '</div>' : '') + '</td>' +
        '<td class="p-2">' + statusBadge + '</td>' +
        '<td class="p-2 text-slate-300 font-mono text-[11px]">' + _esc(lastAct) + '</td>' +
        '<td class="p-2 text-right space-x-1 whitespace-nowrap">' +
          '<button type="button" onclick="generateInviteForEmail(\'' + encEmail + '\', \'' + encodeURIComponent(role) + '\')" class="px-2 py-1 rounded bg-emerald-950/70 hover:bg-emerald-900 text-emerald-300 border border-emerald-500/40 text-[10px] font-bold">Invite</button>' +
          '<button type="button" onclick="openAdminSetPasswordModal(\'' + encEmail + '\')" class="px-2 py-1 rounded bg-[#112542] hover:bg-[#18355c] text-cyan-300 border border-[#1e3f66] text-[10px] font-bold">Password</button>' +
          '<button type="button" onclick="forceSignOutUserAction(\'' + encEmail + '\')" class="px-2 py-1 rounded bg-[#112542] hover:bg-amber-900/60 text-amber-300 border border-amber-500/30 text-[10px] font-bold" title="Revoke Active Sessions">Sign Out</button>' +
          (!isSelf ? '<button type="button" onclick="toggleUserSuspend(\'' + encEmail + '\', ' + (!disabled) + ')" class="px-2 py-1 rounded ' + (disabled ? 'bg-emerald-950/60 text-emerald-300 border-emerald-500/40' : 'bg-rose-950/60 text-rose-300 border-rose-500/40') + ' border text-[10px] font-bold">' + (disabled ? 'Reactivate' : 'Suspend') + '</button>' : '') +
          (!isSelf ? '<button type="button" onclick="deleteUserAccountAction(\'' + encEmail + '\')" class="px-2 py-1 rounded bg-rose-950/70 hover:bg-rose-900 text-rose-300 border border-rose-500/40 text-[10px] font-bold" title="Delete Account">Delete</button>' : '') +
        '</td>' +
      '</tr>';
    }).join('');
  };

  window.openAdminSetPasswordModal = function (encodedEmail) {
    var email = decodeURIComponent(encodedEmail || '');
    document.getElementById('adminSetPwdTargetEmail').value = email;
    document.getElementById('adminSetPwdTargetLabel').textContent = 'Target Account: ' + email;
    document.getElementById('adminSetPwdInput').value = '';
    document.getElementById('adminSetPwdConfirm').value = '';
    document.getElementById('adminSetPasswordModal').classList.remove('hidden');
    setTimeout(function () { document.getElementById('adminSetPwdInput').focus(); }, 60);
    if (window.lucide) lucide.createIcons();
  };

  window.closeAdminSetPasswordModal = function () {
    document.getElementById('adminSetPasswordModal').classList.add('hidden');
  };

  window.submitAdminSetPassword = function () {
    var email = document.getElementById('adminSetPwdTargetEmail').value;
    var p1 = document.getElementById('adminSetPwdInput').value;
    var p2 = document.getElementById('adminSetPwdConfirm').value;
    if (p1.length < 10) return showToast('Password must be at least 10 characters.', 'error');
    if (p1 !== p2) return showToast('Passwords do not match.', 'error');
    window.backendBridge.call('setUserPassword', [email, p1]).then(function () {
      window.closeAdminSetPasswordModal();
      showToast('Password updated & active sessions revoked for ' + email, 'success');
      window.loadDashboardView();
    }).catch(function (err) {
      showToast('Set password failed: ' + (err.message || err), 'error');
    });
  };

  window.toggleUserSuspend = function (encodedEmail, shouldDisable) {
    var email = decodeURIComponent(encodedEmail);
    window.backendBridge.call('setUserStatus', [email, Boolean(shouldDisable)]).then(function () {
      showToast((shouldDisable ? 'Suspended ' : 'Reactivated ') + email, 'success');
      window.loadDashboardView();
    }).catch(function (err) {
      showToast('Status update failed: ' + (err.message || err), 'error');
    });
  };

  window.forceSignOutUserAction = function (encodedEmail) {
    var email = decodeURIComponent(encodedEmail);
    window.backendBridge.call('forceSignOutUser', [email]).then(function () {
      showToast('Active sessions revoked for ' + email, 'success');
      window.loadDashboardView();
    }).catch(function (err) {
      showToast('Force sign-out failed: ' + (err.message || err), 'error');
    });
  };

  window.deleteUserAccountAction = function (encodedEmail) {
    var email = decodeURIComponent(encodedEmail);
    if (!window.confirm('Permanently delete user account "' + email + '"? Historical compliance transcripts remain archived.')) return;
    window.backendBridge.call('deleteUserAccount', [email]).then(function () {
      showToast('Deleted account ' + email, 'info');
      window.loadDashboardView();
    }).catch(function (err) {
      showToast('Delete account failed: ' + (err.message || err), 'error');
    });
  };

  window.openBulkUserImportModal = function () {
    document.getElementById('bulkCsvUsersText').value = '';
    var resBox = document.getElementById('bulkCsvResultBox');
    if (resBox) resBox.classList.add('hidden');
    document.getElementById('bulkUserImportModal').classList.remove('hidden');
    if (window.lucide) lucide.createIcons();
  };

  window.closeBulkUserImportModal = function () {
    document.getElementById('bulkUserImportModal').classList.add('hidden');
  };

  window.submitBulkCsvUsers = function () {
    var raw = String((document.getElementById('bulkCsvUsersText') || {}).value || '').trim();
    var genInvites = Boolean((document.getElementById('bulkCsvGenInvites') || {}).checked);
    if (!raw) return showToast('Paste at least one CSV user line.', 'error');

    var rows = raw.split(/\r?\n/).map(function (line) {
      var parts = line.split(',').map(function (s) { return s.trim(); });
      return {
        email: parts[0] || '',
        role: parts[1] || 'End User',
        facility: parts[2] || '',
        department: parts[3] || '',
        generateInvite: genInvites
      };
    }).filter(function (r) { return r.email && r.email.indexOf('@') > 0; });

    if (!rows.length) return showToast('No valid email addresses found in CSV.', 'error');

    window.backendBridge.call('bulkImportUsersCsv', [rows, false]).then(function (res) {
      var resBox = document.getElementById('bulkCsvResultBox');
      if (resBox) {
        resBox.classList.remove('hidden');
        var invLines = (res.invites || []).map(function (i) {
          return _esc(i.email) + ' → ' + _esc(i.inviteCode) + ' (' + _esc(i.activationUrl) + ')';
        }).join('<br>');
        resBox.innerHTML = '<div><strong>Imported:</strong> ' + res.imported + ' | <strong>Updated:</strong> ' + res.updated + ' | <strong>Skipped:</strong> ' + (res.skipped || []).length + '</div>' + (invLines ? ('<div class="mt-2 pt-2 border-t border-emerald-500/30">' + invLines + '</div>') : '');
      }
      showToast('Bulk CSV user import complete!', 'success');
      window.loadDashboardView();
    }).catch(function (err) {
      showToast('Bulk import failed: ' + (err.message || err), 'error');
    });
  };

  // ==========================================================================
  // 7. ENHANCED STAFF ASSIGNMENTS TABLE (DUE DATES, OVERDUE, DELETE, REASSIGN)
  // ==========================================================================
  window.renderFilteredAssignmentsTable = function () {
    var tbody = document.getElementById('assignmentsTableBody');
    if (!tbody) return;
    var assignments = window.hubState.assignments || [];
    var pathways = window.hubState.pathways || [];
    var q = String((document.getElementById('assignFilterSearch') || {}).value || '').trim().toLowerCase();
    var statusF = (document.getElementById('assignFilterStatus') || {}).value || 'all';
    var now = Date.now();

    var filtered = assignments.filter(function (a) {
      var pw = pathways.find(function (p) { return p.id === a.pathwayId; });
      var pwTitle = pw ? pw.title : a.pathwayId;
      var isOverdue = a.status !== 'completed' && a.dueDate && Date.parse(a.dueDate) < now;
      if (q && (String(a.userEmail || '') + ' ' + pwTitle).toLowerCase().indexOf(q) < 0) return false;
      if (statusF === 'overdue' && !isOverdue) return false;
      if (statusF === 'completed' && a.status !== 'completed') return false;
      if (statusF === 'in_progress' && (a.status === 'completed' || isOverdue)) return false;
      return true;
    });

    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="p-4 text-center text-slate-400 italic">No matching assignments.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(function (a) {
      var pw = pathways.find(function (p) { return p.id === a.pathwayId; });
      var isOverdue = a.status !== 'completed' && a.dueDate && Date.parse(a.dueDate) < now;
      var badgeCls = a.status === 'completed'
        ? 'bg-emerald-950 text-emerald-300 border border-emerald-500/40'
        : (isOverdue ? 'bg-rose-950 text-rose-300 border border-rose-500/40' : 'bg-cyan-950 text-cyan-300 border border-cyan-500/40');
      return '<tr class="border-b border-[#1e3f66]">' +
        '<td class="p-2 font-medium text-white">' + _esc(a.userEmail) + '</td>' +
        '<td class="p-2 text-cyan-400">' + _esc(pw ? pw.title : a.pathwayId) + '</td>' +
        '<td class="p-2 font-mono text-[11px] ' + (isOverdue ? 'text-rose-300 font-bold' : 'text-slate-300') + '">' + _esc(a.dueDate || '—') + '</td>' +
        '<td class="p-2"><span class="px-2 py-0.5 rounded text-[10px] ' + badgeCls + '">' + _esc(isOverdue ? 'Overdue' : a.status) + '</span></td>' +
        '<td class="p-2 text-slate-300">' + _esc(a.assignedDate || '') + '</td>' +
        '<td class="p-2 text-right"><button type="button" onclick="deleteAssignmentAction(\'' + _esc(a.id) + '\')" class="px-2 py-0.5 rounded bg-rose-950/60 hover:bg-rose-900 text-rose-300 border border-rose-500/40 text-[10px] font-bold">Unassign</button></td>' +
      '</tr>';
    }).join('');
  };

  window.deleteAssignmentAction = function (assignId) {
    if (!assignId) return;
    window.backendBridge.call('deleteAssignment', [assignId]).then(function () {
      showToast('Assignment removed.', 'info');
      window.loadDashboardView();
    }).catch(function (err) {
      showToast('Unable to remove assignment: ' + (err.message || err), 'error');
    });
  };

  window.submitBulkReassign = function () {
    var raw = (document.getElementById('bulkUserEmails') || {}).value.trim();
    var pwId = (document.getElementById('bulkPathwaySelect') || {}).value;
    var dueDate = (document.getElementById('bulkAssignDueDate') || {}).value || '';
    if (!raw || !pwId) return showToast('Enter emails and select pathway for recertification.', 'error');
    var list = raw.split(/[\n,]+/).map(function (e) { return e.trim(); }).filter(Boolean);
    window.backendBridge.call('bulkReassignPathway', [list, pwId, dueDate]).then(function (res) {
      showToast('Re-assigned ' + (res.count || list.length) + ' staff member(s) for recertification!', 'success');
      document.getElementById('bulkUserEmails').value = '';
      window.loadDashboardView();
    }).catch(function (err) {
      showToast('Re-assign failed: ' + (err.message || err), 'error');
    });
  };

  // ==========================================================================
  // 8. COMPLIANCE ANALYTICS, AUDIT LOGS & GCS MEDIA LIBRARY TABS
  // ==========================================================================
  window.loadComplianceAnalyticsTab = function () {
    var body = document.getElementById('complianceAnalyticsBody');
    if (!body) return;
    body.innerHTML = '<div class="grid grid-cols-2 lg:grid-cols-5 gap-3"><div class="h-24 rounded-xl skeleton-shimmer"></div><div class="h-24 rounded-xl skeleton-shimmer"></div><div class="h-24 rounded-xl skeleton-shimmer"></div><div class="h-24 rounded-xl skeleton-shimmer"></div><div class="h-24 rounded-xl skeleton-shimmer"></div></div>';

    window.backendBridge.call('getComplianceAnalytics', []).then(function (data) {
      _lastAnalyticsData = data;
      var k = data.kpis || {};
      var overdue = data.overdueList || [];
      var expiring = data.expiringCredentials || [];
      var misses = data.questionMissRates || [];

      body.innerHTML =
        '<div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">' +
          '<div class="p-3.5 bg-[#081426] rounded-xl border border-[#1e3f66]"><div class="text-[10px] font-tech text-slate-400 uppercase">Completion Rate</div><div class="text-2xl font-extrabold text-emerald-400 mt-1">' + _esc(k.completionRate) + '%</div><div class="text-[10px] text-slate-400">' + _esc(k.completedAssignments) + '/' + _esc(k.totalAssignments) + ' done</div></div>' +
          '<div class="p-3.5 bg-[#081426] rounded-xl border border-[#1e3f66]"><div class="text-[10px] font-tech text-slate-400 uppercase">Overdue</div><div class="text-2xl font-extrabold ' + (k.overdueAssignments > 0 ? 'text-rose-400' : 'text-emerald-400') + ' mt-1">' + _esc(k.overdueAssignments) + '</div><div class="text-[10px] text-slate-400">past due date</div></div>' +
          '<div class="p-3.5 bg-[#081426] rounded-xl border border-[#1e3f66]"><div class="text-[10px] font-tech text-slate-400 uppercase">Expiring ≤ 30d</div><div class="text-2xl font-extrabold text-amber-300 mt-1">' + _esc(k.expiring30) + '</div><div class="text-[10px] text-slate-400">60d: ' + _esc(k.expiring60) + ' | 90d: ' + _esc(k.expiring90) + '</div></div>' +
          '<div class="p-3.5 bg-[#081426] rounded-xl border border-[#1e3f66]"><div class="text-[10px] font-tech text-slate-400 uppercase">Avg Exam Score</div><div class="text-2xl font-extrabold text-cyan-400 mt-1">' + _esc(k.averageExamScore) + '%</div><div class="text-[10px] text-slate-400">all attempts</div></div>' +
          '<div class="p-3.5 bg-[#081426] rounded-xl border border-[#1e3f66]"><div class="text-[10px] font-tech text-slate-400 uppercase">Sim Accuracy</div><div class="text-2xl font-extrabold text-purple-300 mt-1">' + _esc(k.simulatorAccuracy) + '%</div><div class="text-[10px] text-slate-400">sandbox steps</div></div>' +
          '<div class="p-3.5 bg-[#081426] rounded-xl border border-[#1e3f66]"><div class="text-[10px] font-tech text-slate-400 uppercase">Active Staff</div><div class="text-2xl font-extrabold text-white mt-1">' + _esc(k.activeUsers) + '</div><div class="text-[10px] text-slate-400">of ' + _esc(k.totalUsers) + ' total</div></div>' +
        '</div>' +

        '<div class="grid grid-cols-1 lg:grid-cols-2 gap-4">' +
          '<div class="p-4 bg-[#081426] rounded-xl border border-[#1e3f66] space-y-2">' +
            '<h4 class="font-tech text-[11px] uppercase font-bold text-rose-300">Overdue Assignments (' + overdue.length + ')</h4>' +
            (overdue.length ? overdue.map(function (o) {
              return '<div class="flex items-center justify-between text-xs py-1.5 border-b border-[#1e3f66]/50"><div><div class="font-semibold text-white">' + _esc(o.userEmail) + '</div><div class="text-[10px] text-cyan-300">' + _esc(o.pathwayTitle) + '</div></div><span class="font-mono text-[10px] text-rose-300">' + _esc(o.daysOverdue) + 'd overdue</span></div>';
            }).join('') : '<div class="text-xs text-slate-400 italic py-2">No overdue assignments.</div>') +
          '</div>' +
          '<div class="p-4 bg-[#081426] rounded-xl border border-[#1e3f66] space-y-2">' +
            '<h4 class="font-tech text-[11px] uppercase font-bold text-amber-300">Credentials Expiring Within 90 Days (' + expiring.length + ')</h4>' +
            (expiring.length ? expiring.map(function (e) {
              return '<div class="flex items-center justify-between text-xs py-1.5 border-b border-[#1e3f66]/50"><div><div class="font-semibold text-white">' + _esc(e.userEmail) + '</div><div class="text-[10px] text-cyan-300">' + _esc(e.examTitle) + '</div></div><span class="font-mono text-[10px] ' + (e.daysLeft <= 0 ? 'text-rose-300' : 'text-amber-300') + '">' + (e.daysLeft <= 0 ? 'Expired' : (e.daysLeft + 'd left')) + '</span></div>';
            }).join('') : '<div class="text-xs text-slate-400 italic py-2">All active credentials are valid beyond 90 days.</div>') +
          '</div>' +
        '</div>' +

        '<div class="p-4 bg-[#081426] rounded-xl border border-[#1e3f66] space-y-2">' +
          '<h4 class="font-tech text-[11px] uppercase font-bold text-cyan-300">Most Frequently Missed Assessment Questions (SOP Improvement Hotspots)</h4>' +
          (misses.length ? misses.map(function (m) {
            return '<div class="flex items-center justify-between gap-3 text-xs py-1.5 border-b border-[#1e3f66]/50"><div class="min-w-0"><div class="text-white truncate">' + _esc(m.questionPrompt) + '</div><div class="text-[10px] text-slate-400">' + _esc(m.examTitle) + (m.remediationSection ? (' • SOP: ' + _esc(m.remediationSection)) : '') + '</div></div><span class="px-2 py-0.5 rounded bg-rose-950 text-rose-300 border border-rose-500/30 font-mono text-[10px] shrink-0">' + _esc(m.misses) + ' misses</span></div>';
          }).join('') : '<div class="text-xs text-slate-400 italic py-2">No question miss telemetry recorded yet.</div>') +
        '</div>';
    }).catch(function (err) {
      body.innerHTML = '<div class="p-4 text-rose-300 text-xs">Failed to compute analytics: ' + _esc(err.message || err) + '</div>';
    });
  };

  window.exportComplianceCsv = function () {
    if (!_lastAnalyticsData) return showToast('Load Compliance Analytics first.', 'info');
    var rows = [];
    (_lastAnalyticsData.overdueList || []).forEach(function (o) {
      rows.push(['OVERDUE', o.userEmail, o.pathwayTitle, o.dueDate, o.daysOverdue + ' days overdue']);
    });
    (_lastAnalyticsData.expiringCredentials || []).forEach(function (e) {
      rows.push(['EXPIRING_CREDENTIAL', e.userEmail, e.examTitle, (e.expirationDate || '').slice(0, 10), e.daysLeft + ' days left']);
    });
    if (!rows.length) {
      var k = _lastAnalyticsData.kpis || {};
      rows.push(['SUMMARY', 'All Scoped Users', 'Completion ' + k.completionRate + '%', new Date().toISOString().slice(0, 10), '0 overdue / 0 expiring']);
    }
    _downloadCsv('Radiology_Management_Compliance_Report_' + Date.now() + '.csv', ['Type', 'User Email', 'Item', 'Date', 'Detail'], rows);
    showToast('Compliance CSV report downloaded!', 'success');
  };

  window.loadAuditLogsTab = function () {
    var tbody = document.getElementById('auditLogsTableBody');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="6" class="p-4 text-center text-cyan-300 font-mono">Loading audit trail...</td></tr>';
    var filters = {
      actor: (document.getElementById('auditFilterActor') || {}).value || '',
      action: (document.getElementById('auditFilterAction') || {}).value || '',
      dateFrom: (document.getElementById('auditFilterFrom') || {}).value || ''
    };
    window.backendBridge.call('listAuditLogs', [filters]).then(function (logs) {
      _lastAuditLogs = logs || [];
      if (!_lastAuditLogs.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="p-4 text-center text-slate-400 italic">No audit entries match current filters.</td></tr>';
        return;
      }
      tbody.innerHTML = _lastAuditLogs.map(function (l) {
        var stCls = (l.status === 'FAILED' || l.status === 'BLOCKED' || l.status === 'DENIED')
          ? 'bg-rose-950 text-rose-300 border-rose-500/40'
          : 'bg-emerald-950 text-emerald-300 border-emerald-500/40';
        return '<tr class="border-b border-[#1e3f66]">' +
          '<td class="p-2 font-mono text-[10px] text-slate-300 whitespace-nowrap">' + _esc(l.timestamp ? new Date(l.timestamp).toLocaleString() : '') + '</td>' +
          '<td class="p-2 text-white font-medium">' + _esc(l.actor) + '</td>' +
          '<td class="p-2 font-mono text-[11px] text-cyan-300">' + _esc(l.action) + '</td>' +
          '<td class="p-2 text-slate-300 max-w-[200px] truncate">' + _esc(l.target) + '</td>' +
          '<td class="p-2"><span class="px-1.5 py-0.5 rounded text-[10px] border ' + stCls + '">' + _esc(l.status) + '</span></td>' +
          '<td class="p-2 font-mono text-[10px] text-slate-400">' + _esc(l.ip || '') + '</td>' +
        '</tr>';
      }).join('');
    }).catch(function (err) {
      tbody.innerHTML = '<tr><td colspan="6" class="p-4 text-center text-rose-300">Audit load failed: ' + _esc(err.message || err) + '</td></tr>';
    });
  };

  window.exportAuditLogsCsv = function () {
    if (!_lastAuditLogs.length) return showToast('No audit entries loaded to export.', 'info');
    var rows = _lastAuditLogs.map(function (l) {
      return [l.timestamp, l.actor, l.actorRole, l.action, l.target, l.status, l.ip];
    });
    _downloadCsv('Radiology_Management_Audit_Log_' + Date.now() + '.csv', ['Timestamp', 'Actor', 'Role', 'Action', 'Target', 'Status', 'IP'], rows);
    showToast('Audit Log CSV downloaded!', 'success');
  };

  window.loadMediaLibraryTab = function () {
    var box = document.getElementById('mediaLibraryContainer');
    if (!box) return;
    box.innerHTML = '<div class="p-4 text-center text-cyan-300 font-mono animate-pulse">Scanning Cloud Storage bucket & SOP references...</div>';
    window.backendBridge.call('listMediaObjects', []).then(function (data) {
      var objects = (data && data.objects) || [];
      if (!objects.length) {
        box.innerHTML = '<div class="p-6 text-center text-slate-400 italic">No media files stored in bucket yet.</div>';
        return;
      }
      box.innerHTML = objects.map(function (o) {
        var encName = encodeURIComponent(o.name);
        return '<div class="p-3 bg-[#081426] rounded-xl border border-[#1e3f66] flex flex-col sm:flex-row sm:items-center justify-between gap-2">' +
          '<div class="space-y-0.5 min-w-0">' +
            '<div class="flex items-center gap-2 flex-wrap">' +
              '<a href="' + _esc(o.url) + '" target="_blank" rel="noopener noreferrer" class="font-mono text-xs font-bold text-white hover:text-cyan-300 truncate">' + _esc(o.name) + '</a>' +
              (o.orphaned
                ? '<span class="px-2 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-500/40 text-[10px] font-mono">Orphaned (0 refs)</span>'
                : '<span class="px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/40 text-[10px] font-mono">In Use (' + o.referenceCount + ')</span>') +
            '</div>' +
            '<div class="text-[10px] font-mono text-slate-400">' + _esc(o.contentType) + ' • ' + _esc(_formatBytes(o.size)) + ' • Uploaded by: ' + _esc(o.uploadedBy) + '</div>' +
            (o.references && o.references.length ? '<div class="text-[10px] text-cyan-300 truncate">Referenced in: ' + _esc(o.references.join(', ')) + '</div>' : '') +
          '</div>' +
          '<div class="flex items-center gap-2 shrink-0">' +
            '<button type="button" onclick="deleteMediaObjectAction(\'' + encName + '\', ' + Boolean(o.orphaned) + ')" class="px-2.5 py-1 rounded bg-rose-950/70 hover:bg-rose-900 text-rose-300 border border-rose-500/40 text-[10px] font-bold">Delete</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }).catch(function (err) {
      box.innerHTML = '<div class="p-4 text-rose-300 text-xs">Failed to list media library: ' + _esc(err.message || err) + '</div>';
    });
  };

  window.deleteMediaObjectAction = function (encodedName, isOrphaned) {
    var name = decodeURIComponent(encodedName);
    var msg = isOrphaned
      ? 'Delete unreferenced storage object "' + name + '"?'
      : 'WARNING: "' + name + '" is still referenced in active SOP/Simulator content. Delete anyway?';
    if (!window.confirm(msg)) return;
    window.backendBridge.call('deleteMediaObject', [name]).then(function () {
      showToast('Deleted ' + name + ' from Cloud Storage.', 'info');
      window.loadMediaLibraryTab();
    }).catch(function (err) {
      showToast('Delete failed: ' + (err.message || err), 'error');
    });
  };

  window.triggerComplianceRemindersNow = function () {
    showToast('Scanning overdue assignments & expiring credentials...', 'info');
    fetch('/api/internal/run-reminders', { method: 'POST', headers: { 'Content-Type': 'application/json' } })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.d.error || 'Reminder trigger failed');
        showToast('Reminders complete — Overdue sent: ' + res.d.overdueSent + ', Expiring sent: ' + res.d.expiringSent, 'success');
      })
      .catch(function (err) {
        showToast(err.message || 'Reminder trigger failed', 'error');
      });
  };

  // ==========================================================================
  // 9. MODAL ACCESSIBILITY (ESCAPE KEY, BACKDROP CLICK, ARIA) & `/` SHORTCUT
  // ==========================================================================
  function initAccessibilityAndShortcuts() {
    applySavedTheme();

    // Ensure every modal backdrop has ARIA dialog roles and closes on backdrop click
    document.querySelectorAll('div[id$="Modal"]').forEach(function (modal) {
      if (!modal.getAttribute('role')) modal.setAttribute('role', 'dialog');
      if (!modal.getAttribute('aria-modal')) modal.setAttribute('aria-modal', 'true');
      modal.addEventListener('click', function (e) {
        if (e.target === modal) {
          modal.classList.add('hidden');
          if (modal.id === 'pdfViewerModal') {
            var frame = document.getElementById('pdfViewerFrame');
            if (frame) frame.src = 'about:blank';
          }
          if (modal.id === 'examModal' && typeof window.closeExamModal === 'function') {
            window.closeExamModal();
          }
        }
      });
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        document.querySelectorAll('div[id$="Modal"]:not(.hidden)').forEach(function (modal) {
          modal.classList.add('hidden');
          if (modal.id === 'pdfViewerModal') {
            var frame = document.getElementById('pdfViewerFrame');
            if (frame) frame.src = 'about:blank';
          }
          if (modal.id === 'examModal' && typeof window.closeExamModal === 'function') {
            window.closeExamModal();
          }
        });
      } else if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        var tag = (document.activeElement && document.activeElement.tagName) || '';
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault();
          window.openGlobalSearchModal();
        }
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAccessibilityAndShortcuts);
  } else {
    initAccessibilityAndShortcuts();
  }
})();
