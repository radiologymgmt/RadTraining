/* ========================================================================= */
/* 1. GLOBAL APPLICATION STATE                                               */
/* ========================================================================= */
var currentUser = { email: '', role: 'End User', completedSections: [] };
var isEditorModeActive = false;
var currentSection = "";
var currentExam = null;
var pendingDeleteInfo = null;
var expandedDomains = {};
var expandedSubDomains = {};
var activeTaxonomyQuery = "";
var _ebQuestionCounter = 0;

/* Native In-Browser WebRTC Screen & Mic Recorder State */
var nativeCaptureStream = null;
var nativeMicStream = null;
var nativeMediaRecorder = null;
var nativeRecordedChunks = [];
var nativeRecTimerInterval = null;
var nativeRecSeconds = 0;

/* Media Studio & Timeline Splicer State */
var originalMediaBlob = null;
var recordedMediaBlob = null;
var spliceSegments = [];

/* Built-In Quick Drill Simulator State */
var currentSimScenarioKey = "ct_contrast";
var simStepIndex = 0;
var simScore = 0;

/* Global App State & UI Copy Storage */
window.appUiText = {};
window.hubState = {
  taxonomy: {},
  pathways: [],
  exams: [],
  assignments: [],
  aiKb: [],
  dops: [],
  restorePoints: [],
  systemSettings: {},
  simulatorUrl: "/simulator",
  cloudRunUrl: ""
};

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(url) {
  if (!url || typeof url !== 'string') return '#';
  var trimmed = url.trim();
  if (/^(\/api\/media\/|https?:\/\/)/i.test(trimmed)) return trimmed;
  return '#';
}

/* ========================================================================= */
/* 2. CLOUD RUN RPC & MULTIPART STREAMING BRIDGE                             */
/* ========================================================================= */
var backendBridge = {
  call: function(fnName, args) {
    args = args || [];
    return fetch('/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fnName: fnName, args: args })
    })
    .then(function(res) {
      if (res.status === 401) {
        window.location.href = '/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
        throw new Error('Authentication required');
      }
      return res.json().catch(function() {
        throw new Error('Server returned HTTP ' + res.status);
      }).then(function(payload) {
        if (!res.ok || payload.error) throw new Error(payload.error || ('HTTP ' + res.status));
        return payload.result;
      });
    });
  },

  uploadFileToGcs: function(fileOrBlob, fileName, folder) {
    var formData = new FormData();
    formData.append('folder', folder || 'media');
    formData.append('file', fileOrBlob, fileName || ('media_' + Date.now() + '.webm'));

    return fetch('/api/upload-media', {
      method: 'POST',
      body: formData
    })
    .then(function(res) {
      if (res.status === 401) {
        window.location.href = '/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
        throw new Error('Authentication required');
      }
      return res.json().catch(function() {
        throw new Error('Upload failed with HTTP ' + res.status);
      }).then(function(payload) {
        if (!res.ok || payload.error) throw new Error(payload.error || ('HTTP ' + res.status));
        return payload;
      });
    });
  }
};

/* ========================================================================= */
/* 3. ROLE & AUTHORIZATION HELPERS                                           */
/* ========================================================================= */
function isAdmin() { return currentUser.role === 'Admin'; }
function isManager() { return currentUser.role === 'Manager'; }
function isAdminOrManager() { return isAdmin() || isManager(); }
function isEditorActive() { return isAdmin() && isEditorModeActive; }

function toggleEditorMode() {
  if (!isAdmin()) return showToast("Editor Mode is restricted to Administrators", "error");
  isEditorModeActive = !isEditorModeActive;
  updateEditorModeUI();
  renderSidebarTree();
  if (currentSection) loadSectionData(currentSection);
  showToast("Editor Mode turned " + (isEditorModeActive ? "ON" : "OFF"), "info");
}

function updateEditorModeUI() {
  var userIsAdmin = isAdmin();
  var userIsAdminOrManager = isAdminOrManager();
  var editorActive = isEditorActive();

  var toggleContainer = document.getElementById('editorModeToggleContainer');
  var toggleBtn = document.getElementById('btnEditorModeToggle');
  var btnEditAppText = document.getElementById('btnEditAppText');

  if (toggleContainer) toggleContainer.classList.toggle('hidden', !userIsAdmin);
  if (toggleBtn) {
    toggleBtn.textContent = isEditorModeActive ? "ON" : "OFF";
    toggleBtn.className = isEditorModeActive
      ? "px-2 py-0.5 rounded text-[10px] font-tech font-bold uppercase transition bg-amber-500 text-black shadow-sm"
      : "px-2 py-0.5 rounded text-[10px] font-tech font-bold uppercase transition bg-[#112542] text-slate-300 hover:text-white border border-[#1e3f66]";
  }
  if (btnEditAppText) btnEditAppText.classList.toggle('hidden', !editorActive);

  var roleBadge = document.getElementById('userRoleBadge');
  if (roleBadge) {
    roleBadge.textContent = currentUser.role || 'End User';
    roleBadge.className = userIsAdmin
      ? 'text-xs font-bold text-amber-300'
      : (isManager() ? 'text-xs font-bold text-emerald-300' : 'text-xs font-bold text-cyan-400');
  }

  var navRecorder = document.getElementById('nav-recorder');
  var navDashboard = document.getElementById('nav-dashboard');
  var mnavRecorder = document.getElementById('mnav-recorder');
  var mnavDashboard = document.getElementById('mnav-dashboard');
  if (navRecorder) navRecorder.classList.toggle('hidden', !userIsAdmin);
  if (navDashboard) navDashboard.classList.toggle('hidden', !userIsAdminOrManager);
  if (mnavRecorder) mnavRecorder.classList.toggle('hidden', !userIsAdmin);
  if (mnavDashboard) mnavDashboard.classList.toggle('hidden', !userIsAdminOrManager);

  var dashTabUsers = document.getElementById('dash-tab-users');
  var dashTabMedia = document.getElementById('dash-tab-media');
  var dashTabRestore = document.getElementById('dash-tab-restore');
  var dashTabSettings = document.getElementById('dash-tab-settings');
  var btnSyncFirestore = document.getElementById('btnSyncFirestore');
  if (dashTabUsers) dashTabUsers.classList.toggle('hidden', !userIsAdmin);
  if (dashTabMedia) dashTabMedia.classList.toggle('hidden', !userIsAdmin);
  if (dashTabRestore) dashTabRestore.classList.toggle('hidden', !userIsAdmin);
  if (dashTabSettings) dashTabSettings.classList.toggle('hidden', !userIsAdmin);
  if (btnSyncFirestore) btnSyncFirestore.classList.toggle('hidden', !userIsAdmin);

  document.querySelectorAll('.editor-ctrl').forEach(function(el) { el.classList.toggle('hidden', !editorActive); });
  var btnAddDomain = document.getElementById('btnAddDomainHeader');
  if (btnAddDomain) btnAddDomain.classList.toggle('hidden', !editorActive);
}

function toggleMobileNavDrawer(forceState) {
  var drawer = document.getElementById('mobileNavDrawer');
  if (!drawer) return;
  if (typeof forceState === 'boolean') drawer.classList.toggle('hidden', !forceState);
  else drawer.classList.toggle('hidden');
}

function toggleKnowledgeSidebar(forceState) {
  var sidebar = document.getElementById('knowledgeSidebar');
  var backdrop = document.getElementById('knowledgeSidebarBackdrop');
  if (!sidebar) return;
  var willShow = typeof forceState === 'boolean' ? forceState : sidebar.classList.contains('hidden');
  sidebar.classList.toggle('hidden', !willShow);
  sidebar.classList.toggle('flex', willShow);
  if (backdrop) backdrop.classList.toggle('hidden', !willShow);
}

/* ========================================================================= */
/* 4. MAIN VIEW NAVIGATION                                                   */
/* ========================================================================= */
function switchMainView(viewName) {
  if (viewName === 'recorder' && !isAdmin()) {
    showToast('Access restricted: Only Administrators can access Media Studio', 'error');
    viewName = 'knowledge';
  }
  if (viewName === 'dashboard' && !isAdminOrManager()) {
    showToast('Access restricted: Manager or Admin authorization required for Management Suite', 'error');
    viewName = 'knowledge';
  }

  document.querySelectorAll('.view-panel').forEach(function(el) { el.classList.add('hidden'); });
  document.querySelectorAll('.nav-btn').forEach(function(btn) { btn.classList.remove('active'); });

  var targetView = document.getElementById('view-' + viewName);
  var targetNav = document.getElementById('nav-' + viewName);
  var targetMobileNav = document.getElementById('mnav-' + viewName);
  if (targetView) targetView.classList.remove('hidden');
  if (targetNav) targetNav.classList.add('active');
  if (targetMobileNav) targetMobileNav.classList.add('active');

  if (viewName === 'pathways') loadPathwaysView();
  if (viewName === 'exams') loadUserAssignedExams();
  if (viewName === 'credentials' && typeof window.loadMyCredentialsView === 'function') window.loadMyCredentialsView();
  if (viewName === 'simulator') loadBuiltInSimScenario(currentSimScenarioKey);
  if (viewName === 'recorder') populateRecorderSectionSelect();
  if (viewName === 'dashboard') loadDashboardView();
  if (window.lucide) lucide.createIcons();
}

function switchDashTab(tabName) {
  document.querySelectorAll('.dash-panel').forEach(function(p) { p.classList.add('hidden'); });
  var target = document.getElementById('dash-panel-' + tabName);
  if (target) target.classList.remove('hidden');

  document.querySelectorAll('.dash-tab-btn').forEach(function(b) {
    b.classList.remove('text-white', 'bg-cyan-600', 'shadow', 'font-bold');
    b.classList.add('text-slate-200', 'hover:text-cyan-300');
  });

  var active = document.getElementById('dash-tab-' + tabName);
  if (active) {
    active.classList.remove('text-slate-200', 'hover:text-cyan-300');
    active.classList.add('text-white', 'bg-cyan-600', 'shadow', 'font-bold');
  }

  if (tabName === 'analytics' && typeof window.loadComplianceAnalyticsTab === 'function') window.loadComplianceAnalyticsTab();
  if (tabName === 'assessments') renderAdminExamsList();
  if (tabName === 'pathways') renderAdminPathwaysList();
  if (tabName === 'dops') renderDopsTable();
  if (tabName === 'media' && typeof window.loadMediaLibraryTab === 'function') window.loadMediaLibraryTab();
  if (tabName === 'audit' && typeof window.loadAuditLogsTab === 'function') window.loadAuditLogsTab();
  if (tabName === 'restore') renderRestorePointsList();
  if (tabName === 'settings') populateSystemSettingsForm();
}

/* ========================================================================= */
/* 5. CLINICAL SIMULATOR SANDBOX & UNIFIED /simulator LAUNCHER               */
/* ========================================================================= */
var SIMULATOR_SCENARIOS = {
  ct_contrast: {
    title: "CT Chest/Abd/Pelvis w/ IV Contrast — Technologist MWL & eGFR Safety",
    patient: "DOE, JANE (MRN: 8849201 | DOB: 04/12/1964)",
    accession: "ACC-2026-99412",
    clinicalNote: "Ordered w/ IV Omnipaque 350. Latest Lab: eGFR = 27 mL/min (2 days ago). Active Medication: Metformin 500mg BID.",
    steps: [
      {
        prompt: "Step 1 (INFINITT MWL): You open the CT scanner Modality Worklist and see ACC-2026-99412. Before starting the scan, what safety check must be performed first?",
        options: [
          "Proceed directly to power-inject 100mL Omnipaque 350",
          "Review eGFR (<30 mL/min) and obtain written Radiologist clearance + hold Metformin",
          "Change the accession number in PACS to match the MRN"
        ],
        correct: 1,
        feedback: "Correct! Per ACR Contrast Guidelines, an eGFR < 30 mL/min requires attending radiologist clearance and Metformin must be held at the time of administration."
      },
      {
        prompt: "Step 2 (Onco EMR & RIS Reconciliation): Radiologist approves low-osmolar contrast with IV hydration. After image acquisition, what is required in INFINITT PACS?",
        options: [
          "Verify DICOM tag (0008,0050) Accession Number matches RIS and confirm all series arrived in PACS",
          "Delete the localizer series from PACS to save storage",
          "Leave study in 'Arrived' status so billing holds the claim"
        ],
        correct: 0,
        feedback: "Correct! Reconciling the accession tag and verifying series completeness prevents unbilled or orphaned studies."
      }
    ]
  },
  onco_intake: {
    title: "Onco EMR STAT Order Intake & Insurance Pre-Authorization",
    patient: "SMITH, ROBERT (MRN: 7710294 | DOB: 11/03/1958)",
    accession: "ACC-2026-99488",
    clinicalNote: "STAT MRI Brain w/ & w/o Contrast ordered by Medical Oncology. Insurance: Commercial PPO requiring prior auth.",
    steps: [
      {
        prompt: "Step 1 (Onco EMR Order Review): The provider placed a STAT MRI Brain order, but clinical indication is blank. What is your required clerical workflow?",
        options: [
          "Schedule immediately and type 'Routine checkup' in the indication field",
          "Contact ordering oncology clinic for ICD-10 diagnosis/clinical indication before submitting STAT auth",
          "Cancel the order in Onco EMR without notifying the provider"
        ],
        correct: 1,
        feedback: "Correct! Accurate ICD-10 diagnosis and clinical symptoms are mandatory for STAT insurance authorization and radiologist protocoling."
      },
      {
        prompt: "Step 2 (INFINITT RIS Clerical Workqueue): Authorization is approved. The order appears in the RIS 'Unscheduled / Auth Pending' workqueue. How do you clear it?",
        options: [
          "Enter the Auth Reference # and expiration date in Onco EMR Cadence so HL7 ORM updates RIS",
          "Delete the workqueue row manually",
          "Ask the patient to bring a paper copy next month"
        ],
        correct: 0,
        feedback: "Correct! Updating the authorization fields in Onco EMR triggers an outbound HL7 ORM message that automatically clears the RIS workqueue."
      }
    ]
  },
  pacs_reconcile: {
    title: "INFINITT PACS Accession Mismatch & Broken Study Repair",
    patient: "GARCIA, ELENA (MRN: 6620193 | DOB: 08/22/1971)",
    accession: "ACC-2026-99510",
    clinicalNote: "Tech manually typed '9951' instead of 'ACC-2026-99510' at the ultrasound console. Images landed in PACS Unassigned/Broken folder.",
    steps: [
      {
        prompt: "Step 1 (PACS Administration): Radiologist reports the ultrasound images are missing from the reading worklist. Where do you locate the study?",
        options: [
          "Inspect the INFINITT PACS Unmatched / Orphaned Studies queue and match Patient MRN & DOB",
          "Tell the technologist to re-scan the patient",
          "Restart the hospital HL7 interface engine"
        ],
        correct: 0,
        feedback: "Correct! Studies with mistyped accession numbers route to the PACS Unmatched/Orphaned queue where they can be safely merged."
      },
      {
        prompt: "Step 2 (Study Merge): You verify the MRN (6620193) and DOB match the scheduled RIS order ACC-2026-99510. What action completes the repair?",
        options: [
          "Bind/Merge the orphaned DICOM series onto the scheduled RIS order ACC-2026-99510",
          "Export images to a CD and upload them as a scanned PDF",
          "Change the patient's MRN to 9951"
        ],
        correct: 0,
        feedback: "Correct! Binding the orphaned DICOM series to the valid RIS order restores hanging protocols, prior comparisons, and ORU report routing."
      }
    ]
  }
};

function loadBuiltInSimScenario(scenarioKey) {
  currentSimScenarioKey = scenarioKey || "ct_contrast";
  simStepIndex = 0;
  simScore = 0;
  renderBuiltInSimulator();
}

function resetBuiltInSimulator() {
  loadBuiltInSimScenario(currentSimScenarioKey);
  showToast("Simulator scenario reset", "info");
}

function renderBuiltInSimulator() {
  var container = document.getElementById('builtInSimulatorWorkspace');
  if (!container) return;

  var scen = SIMULATOR_SCENARIOS[currentSimScenarioKey] || SIMULATOR_SCENARIOS.ct_contrast;
  var isComplete = simStepIndex >= scen.steps.length;

  var chartCard =
    '<div class="p-4 bg-[#081426] rounded-xl border border-[#1e3f66] space-y-3">' +
      '<div class="flex items-center justify-between border-b border-[#1e3f66] pb-2">' +
        '<span class="font-tech text-[11px] uppercase font-bold text-cyan-400 flex items-center gap-1.5"><i data-lucide="file-spreadsheet" class="w-3.5 h-3.5"></i> Onco EMR / RIS Chart</span>' +
        '<span class="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-950 text-cyan-300 border border-cyan-500/40">' + scen.accession + '</span>' +
      '</div>' +
      '<div class="space-y-1.5 text-xs">' +
        '<div class="font-bold text-white">' + scen.patient + '</div>' +
        '<div class="p-2.5 rounded-lg bg-[#0b192e] border border-[#1e3f66] text-slate-200 leading-relaxed">' + scen.clinicalNote + '</div>' +
      '</div>' +
      '<div class="pt-2 border-t border-[#1e3f66] flex items-center justify-between text-[11px] font-mono text-slate-300">' +
        '<span>Progress: Step ' + Math.min(simStepIndex + 1, scen.steps.length) + ' of ' + scen.steps.length + '</span>' +
        '<span class="text-emerald-400 font-bold">Score: ' + simScore + '/' + scen.steps.length + '</span>' +
      '</div>' +
    '</div>';

  var actionCard = "";
  if (isComplete) {
    var pct = Math.round((simScore / scen.steps.length) * 100);
    actionCard =
      '<div class="lg:col-span-2 p-6 bg-[#081426] rounded-xl border border-emerald-500/40 flex flex-col items-center justify-center text-center space-y-3">' +
        '<div class="w-12 h-12 rounded-full bg-emerald-950 border border-emerald-500/40 text-emerald-400 flex items-center justify-center">' +
          '<i data-lucide="check-circle-2" class="w-6 h-6"></i>' +
        '</div>' +
        '<h4 class="text-base font-bold text-white">Clinical Simulation Drill Complete!</h4>' +
        '<p class="text-xs text-slate-300 max-w-md">You completed <strong>' + scen.title + '</strong> with an accuracy score of <strong class="text-emerald-400">' + pct + '%</strong>.</p>' +
        '<button onclick="resetBuiltInSimulator()" class="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white font-bold text-xs rounded-xl shadow">Run Scenario Again</button>' +
      '</div>';
  } else {
    var step = scen.steps[simStepIndex];
    actionCard =
      '<div class="lg:col-span-2 p-5 bg-[#081426] rounded-xl border border-[#1e3f66] space-y-4">' +
        '<div class="space-y-1">' +
          '<span class="text-[10px] font-tech uppercase font-bold text-amber-400">Active Clinical Decision Point</span>' +
          '<h4 class="text-sm font-bold text-white leading-snug">' + step.prompt + '</h4>' +
        '</div>' +
        '<div class="space-y-2">' +
          step.options.map(function(opt, idx) {
            return '<button onclick="submitBuiltInSimStep(' + idx + ')" class="w-full text-left p-3 rounded-xl bg-[#0f213b] hover:bg-[#112542] border border-[#1e3f66] hover:border-cyan-400 text-xs text-slate-100 flex items-center gap-2.5 transition">' +
              '<span class="w-5 h-5 rounded-full bg-[#081426] border border-cyan-500/40 text-cyan-300 font-mono text-[10px] flex items-center justify-center shrink-0">' + String.fromCharCode(65 + idx) + '</span>' +
              '<span>' + opt + '</span>' +
            '</button>';
          }).join('') +
        '</div>' +
        '<div id="simStepFeedback" class="hidden p-3 rounded-xl text-xs"></div>' +
      '</div>';
  }

  container.innerHTML = chartCard + actionCard;
  if (window.lucide) lucide.createIcons();
}

function submitBuiltInSimStep(selectedIdx) {
  var scen = SIMULATOR_SCENARIOS[currentSimScenarioKey];
  if (!scen || simStepIndex >= scen.steps.length) return;

  var step = scen.steps[simStepIndex];
  var fbBox = document.getElementById('simStepFeedback');
  var isRight = (selectedIdx === step.correct);

  if (isRight) {
    simScore++;
    if (fbBox) {
      fbBox.className = "p-3 rounded-xl text-xs bg-emerald-950/60 border border-emerald-500/50 text-emerald-200 flex items-center justify-between gap-2";
      fbBox.innerHTML = '<span>' + step.feedback + '</span><button onclick="advanceBuiltInSimStep()" class="px-3 py-1 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg shrink-0">Next Step &rarr;</button>';
      fbBox.classList.remove('hidden');
    }
  } else {
    if (fbBox) {
      fbBox.className = "p-3 rounded-xl text-xs bg-rose-950/60 border border-rose-500/50 text-rose-200";
      fbBox.innerHTML = '<strong>Clinical Safety Alert:</strong> That action violates department SOP. Review the patient chart on the left and select the compliant clinical action.';
      fbBox.classList.remove('hidden');
    }
  }
}

function advanceBuiltInSimStep() {
  simStepIndex++;
  renderBuiltInSimulator();
}

function launchFullClinicalSimulator(scenarioId) {
  var targetUrl = '/simulator' + (scenarioId ? ('?scenario=' + encodeURIComponent(scenarioId)) : '');
  window.location.href = targetUrl;
}

/* ========================================================================= */
/* 6. ACR CONTRAST & EGFR QUICK CALCULATOR                                   */
/* ========================================================================= */
function openContrastCalcModal() {
  document.getElementById('contrastCalcModal').classList.remove('hidden');
}

function closeContrastCalcModal() {
  document.getElementById('contrastCalcModal').classList.add('hidden');
}

function evaluateContrastProtocol() {
  var val = parseFloat(document.getElementById('calcEgfrInput').value);
  var onMetformin = document.getElementById('calcMetforminCheck').checked;
  var hasAllergy = document.getElementById('calcAllergyCheck').checked;
  var resBox = document.getElementById('calcProtocolResult');

  if (isNaN(val)) {
    resBox.innerHTML = "Enter a valid numeric eGFR value to evaluate ACR contrast guidelines.";
    return;
  }

  var lines = [];
  if (val >= 45) {
    lines.push('<div class="text-emerald-300 font-bold">✓ Standard IV Contrast Approved (eGFR &ge; 45)</div>');
    lines.push('<div>• No routine IV hydration prophylaxis required.</div>');
    if (onMetformin) lines.push('<div>• <strong>Metformin:</strong> No need to discontinue Metformin prior to or following IV iodinated contrast (eGFR &ge; 30 and no AKI).</div>');
  } else if (val >= 30 && val < 45) {
    lines.push('<div class="text-amber-300 font-bold">⚠ Caution Zone (eGFR 30–44 mL/min)</div>');
    lines.push('<div>• Review for Acute Kidney Injury (AKI). Consider IV hydration if additional risk factors exist.</div>');
    if (onMetformin) lines.push('<div>• <strong>Metformin:</strong> Per ACR guidelines, may continue if no AKI, or hold 48h per institutional oncology protocol.</div>');
  } else {
    lines.push('<div class="text-rose-300 font-bold">⛔ CRITICAL THRESHOLD (eGFR &lt; 30 mL/min)</div>');
    lines.push('<div>• <strong>Attending Radiologist written/documented clearance required</strong> prior to IV contrast injection.</div>');
    lines.push('<div>• Consider non-contrast study or alternative modality (MRI/US) if clinically appropriate.</div>');
    if (onMetformin) lines.push('<div>• <strong>Metformin Hold Mandatory:</strong> Hold Metformin at time of procedure and re-evaluate renal function 48 hours post-procedure before restarting.</div>');
  }

  if (hasAllergy) {
    lines.push('<div class="pt-1.5 mt-1.5 border-t border-[#1e3f66] text-amber-300 font-semibold">• Prior Contrast Reaction: Verify 13-hour or 5-hour ACR corticosteroid + diphenhydramine pre-medication completion before injection.</div>');
  }

  resBox.innerHTML = lines.join('');
}

/* ========================================================================= */
/* 7. GLOBAL UI TEXT & BRANDING CUSTOMIZATION                                */
/* ========================================================================= */
function loadAndApplyUiText() {
  return backendBridge.call('getUiTextConfig').then(function(labels) {
    window.appUiText = labels || {};
    applyUiTextToDom(window.appUiText);
  });
}

function applyUiTextToDom(labels) {
  if (!labels) return;
  document.querySelectorAll('[data-ui-key]').forEach(function(el) {
    var key = el.getAttribute('data-ui-key');
    if (labels[key] !== undefined) {
      el.textContent = labels[key];
    }
  });
}

function openUiTextModal() {
  var container = document.getElementById('uiTextFormFields');
  if (!container) return;

  var groups = {
    "Brand Identity & Header": ["brand_title", "brand_suffix", "brand_badge", "brand_subtitle"],
    "Navigation Tabs": ["nav_knowledge", "nav_pathways", "nav_exams", "nav_simulator", "nav_recorder", "nav_dashboard"],
    "View Headers & Descriptions": [
      "hdr_pathways_title", "hdr_pathways_desc",
      "hdr_exams_title", "hdr_exams_desc",
      "hdr_recorder_title", "hdr_recorder_desc",
      "hdr_dash_title", "hdr_dash_desc"
    ]
  };

  var html = "";
  Object.keys(groups).forEach(function(groupName) {
    html += '<div class="pt-3 first:pt-0 space-y-2">';
    html += '<h4 class="font-tech text-amber-400 font-bold text-xs uppercase">' + groupName + '</h4>';
    groups[groupName].forEach(function(key) {
      var val = (window.appUiText[key] || "").replace(/"/g, '&quot;');
      var isDesc = key.indexOf('_desc') !== -1 || key.indexOf('_subtitle') !== -1;
      html += '<div class="space-y-1">';
      html += '<label class="text-[10px] font-mono text-slate-300 font-semibold">' + key + '</label>';
      if (isDesc) {
        html += '<textarea class="w-full input-field rounded-lg p-2 text-xs ui-text-input font-sans" data-key="' + key + '">' + val + '</textarea>';
      } else {
        html += '<input type="text" class="w-full input-field rounded-lg p-2 text-xs ui-text-input font-sans" data-key="' + key + '" value="' + val + '">';
      }
      html += '</div>';
    });
    html += '</div>';
  });

  container.innerHTML = html;
  document.getElementById('uiTextModal').classList.remove('hidden');
  if (window.lucide) lucide.createIcons();
}

function closeUiTextModal() {
  document.getElementById('uiTextModal').classList.add('hidden');
}

function saveUiTextSubmit() {
  var updated = {};
  document.querySelectorAll('.ui-text-input').forEach(function(input) {
    updated[input.getAttribute('data-key')] = input.value.trim();
  });

  showToast("Updating application labels...", "info");
  backendBridge.call('saveUiTextConfig', [updated]).then(function(savedLabels) {
    window.appUiText = savedLabels;
    applyUiTextToDom(savedLabels);
    closeUiTextModal();
    showToast("Global text updated successfully!", "success");
  }).catch(function(err) {
    showToast("Error updating labels: " + (err.message || err), "error");
  });
}

/* ========================================================================= */
/* 8. KNOWLEDGE WORKSPACE, VIDEO PLAYER & SECTION COMPLETION                 */
/* ========================================================================= */
function extractGoogleDriveFileId(url) {
  if (!url || typeof url !== 'string') return null;
  var match = url.match(/(?:file\/d\/|open\?id=|uc\?export=download&id=|id=)([a-zA-Z0-9_-]{15,})/);
  return match ? match[1] : null;
}

function toggleCurrentSectionComplete() {
  if (!currentSection) return;
  backendBridge.call('toggleUserSectionCompletion', [currentSection]).then(function(updatedList) {
    currentUser.completedSections = updatedList || [];
    updateSectionCompleteButtonState();
    renderSidebarTree();
    renderPathwaySidebar(window.hubState.assignments, window.hubState.pathways);
    var isDone = currentUser.completedSections.indexOf(currentSection) !== -1;
    showToast(isDone ? "Section marked as Reviewed!" : "Section review status cleared", "success");
  }).catch(function(err) {
    showToast("Failed to update review status: " + (err.message || err), "error");
  });
}

function updateSectionCompleteButtonState() {
  var btn = document.getElementById('btnMarkSectionComplete');
  if (!btn) return;
  if (!currentSection) {
    btn.classList.add('hidden');
    return;
  }
  btn.classList.remove('hidden');
  var isDone = (currentUser.completedSections || []).indexOf(currentSection) !== -1;
  btn.className = isDone
    ? "px-3 py-1.5 bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-500/50 rounded-lg text-xs font-bold text-emerald-300 flex items-center gap-1.5 transition"
    : "px-3 py-1.5 bg-[#112542] hover:bg-[#18355c] border border-[#1e3f66] rounded-lg text-xs font-semibold text-slate-200 flex items-center gap-1.5 transition";
  btn.innerHTML = isDone
    ? '<i data-lucide="check-circle-2" class="w-3.5 h-3.5 text-emerald-400"></i> <span>Reviewed</span>'
    : '<i data-lucide="circle" class="w-3.5 h-3.5 text-slate-400"></i> <span>Mark Reviewed</span>';
  if (window.lucide) lucide.createIcons();
}

function loadSectionData(secKey) {
  var container = document.getElementById('contentDisplayArea');
  if (!container) return;

  if (!secKey) {
    currentSection = "";
    updateSectionCompleteButtonState();
    var breadcrumbEl = document.getElementById('breadcrumbText');
    if (breadcrumbEl) breadcrumbEl.textContent = 'Radiology Management LLC > Welcome';
    var titleEl = document.getElementById('activeSectionTitle');
    if (titleEl) titleEl.textContent = 'Radiology Enterprise Training Hub';

    container.innerHTML =
      '<div class="radmgmt-hero-banner rounded-2xl shadow-2xl">' +
        '<div class="relative z-10 grid grid-cols-1 xl:grid-cols-12 items-center gap-6 p-6 lg:p-8">' +
          '<div class="xl:col-span-7 space-y-4">' +
            '<div class="space-y-2">' +
              '<div class="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-cyan-950/75 border border-cyan-400/35 text-[10px] font-tech uppercase tracking-widest text-[#5ce1ef] font-bold">' +
                '<span class="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse"></span>' +
                'Radiology Management LLC' +
              '</div>' +
              '<div class="text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-white leading-tight">' +
                'Radiology Enterprise <span class="text-[#34b6c4]">Training Hub</span>' +
              '</div>' +
              '<div class="text-xs sm:text-sm text-slate-200/90 font-medium">Enterprise Clinical Training, Accredited Assessments &amp; Workflow Simulation</div>' +
            '</div>' +
            '<p class="text-xs text-slate-300 leading-relaxed max-w-2xl border-t border-[#1e3f66]/80 pt-3">' +
              'Unified Cloud Run clinical training and SOP governance platform by <strong class="text-white">Radiology Management LLC</strong> for <strong class="text-white">Onco EMR</strong>, <strong class="text-white">INFINITT RIS</strong>, <strong class="text-white">INFINITT PACS</strong>, and <strong class="text-white">INFINITT Dictation</strong>. Select a clinical domain from the Knowledge Taxonomy on the left or launch a guided module below.' +
            '</p>' +
          '</div>' +
          '<div class="xl:col-span-5 relative rounded-2xl overflow-hidden border border-[#34b6c4]/40 bg-[#041224] h-56 sm:h-64 shadow-xl">' +
            '<div id="heroCyberBrainLogo" class="w-full h-full"></div>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">' +
        '<div onclick="switchMainView(\'pathways\')" class="glass-card p-4 rounded-2xl hover:border-cyan-400 cursor-pointer transition space-y-1.5">' +
          '<div class="font-tech text-xs text-cyan-400 font-bold flex items-center gap-1.5"><i data-lucide="git-merge" class="w-4 h-4"></i> Training Pathways</div>' +
          '<p class="text-[11px] text-slate-300">Gated competency curricula with real-time section progress tracking.</p>' +
        '</div>' +
        '<div onclick="switchMainView(\'exams\')" class="glass-card p-4 rounded-2xl hover:border-emerald-400 cursor-pointer transition space-y-1.5">' +
          '<div class="font-tech text-xs text-emerald-400 font-bold flex items-center gap-1.5"><i data-lucide="file-check-2" class="w-4 h-4"></i> Assessments</div>' +
          '<p class="text-[11px] text-slate-300">Complete accredited competency exams and earn verified credentials.</p>' +
        '</div>' +
        '<div onclick="launchFullClinicalSimulator()" class="glass-card p-4 rounded-2xl hover:border-purple-400 cursor-pointer transition space-y-1.5">' +
          '<div class="font-tech text-xs text-purple-300 font-bold flex items-center gap-1.5"><i data-lucide="cpu" class="w-4 h-4"></i> Clinical Sandbox</div>' +
          '<p class="text-[11px] text-slate-300">Multi-image interactive Onco EMR, INFINITT RIS MWL, and PACS studio.</p>' +
        '</div>' +
        '<div onclick="openContrastCalcModal()" class="glass-card p-4 rounded-2xl hover:border-amber-400 cursor-pointer transition space-y-1.5">' +
          '<div class="font-tech text-xs text-amber-300 font-bold flex items-center gap-1.5"><i data-lucide="calculator" class="w-4 h-4"></i> eGFR &amp; Contrast Tool</div>' +
          '<p class="text-[11px] text-slate-300">Instant ACR renal threshold, Metformin hold, and pre-medication reference.</p>' +
        '</div>' +
      '</div>';

    if (window.mountCyberBrainLogo) {
      window.mountCyberBrainLogo('#heroCyberBrainLogo', {
        interactive: true,
        showControls: false,
        fastMode: false,
        autoPulseSeconds: 3,
        ariaLabel: 'Radiology Management LLC — Radiology Enterprise Training Hub Interactive Emblem'
      });
    }

    updateEditorModeUI();
    if (window.lucide) lucide.createIcons();
    return;
  }

  currentSection = secKey;
  updateSectionCompleteButtonState();
  expandParentsOfSection(secKey);
  renderSidebarTree();
  if (window.innerWidth < 768) toggleKnowledgeSidebar(false);
  var verBadge = document.getElementById('activeSectionVersionBadge');
  if (verBadge) verBadge.classList.add('hidden');
  container.innerHTML =
    '<div class="space-y-4">' +
      '<div class="h-24 rounded-2xl skeleton-shimmer border border-[#1e3f66]"></div>' +
      '<div class="grid grid-cols-1 md:grid-cols-2 gap-4">' +
        '<div class="h-52 rounded-2xl skeleton-shimmer border border-[#1e3f66]"></div>' +
        '<div class="h-52 rounded-2xl skeleton-shimmer border border-[#1e3f66]"></div>' +
      '</div>' +
    '</div>';

  backendBridge.call('getHubData', [secKey]).then(function(data) {
    window.activeSectionData = data || {};
    document.getElementById('breadcrumbText').textContent = data.breadcrumb || ('Sections > ' + secKey);
    document.getElementById('activeSectionTitle').textContent = data.title || secKey;

    if (verBadge) {
      var vNum = data.version || '1.0';
      var nextRev = data.nextReviewDate || '';
      var isReviewDue = nextRev && (Date.parse(nextRev) < Date.now() + 30 * 86400000);
      verBadge.textContent = 'SOP v' + vNum + (nextRev ? (' • Review ' + nextRev) : '');
      verBadge.className = isReviewDue
        ? 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-950 text-amber-300 border border-amber-500/40'
        : 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-cyan-950 text-cyan-300 border border-cyan-500/40';
    }

    var editorActive = isEditorActive();
    var videos = data.videos || [];
    var docs = data.documents || [];
    var links = data.links || [];
    var steps = data.textSections || [];
    var revisions = Array.isArray(data.revisions) ? data.revisions : [];

    var highlightsHtml =
      '<div class="glass-card p-4 rounded-xl border-l-4 border-l-cyan-400 space-y-2">' +
        '<div class="flex justify-between items-center gap-2">' +
          '<span class="font-tech text-xs uppercase font-bold text-cyan-400 flex items-center gap-1.5"><i data-lucide="target" class="w-4 h-4"></i> Clinical Objectives &amp; Highlights</span>' +
          (editorActive ? '<button onclick="openEditHighlightsModal()" class="text-slate-300 hover:text-amber-400 text-xs flex items-center gap-1"><i data-lucide="pencil" class="w-3 h-3"></i> Edit</button>' : '') +
        '</div>' +
        '<p class="text-xs text-slate-200 leading-relaxed">' + escapeHtml(data.highlights || ('Clinical directives for ' + secKey)) + '</p>' +
        (revisions.length ? (
          '<details class="pt-1.5 border-t border-[#1e3f66]/60 text-[10px] text-slate-400">' +
            '<summary class="cursor-pointer hover:text-cyan-300 font-mono">SOP Revision History (' + revisions.length + ')</summary>' +
            '<div class="mt-1.5 space-y-1 font-mono">' +
              revisions.slice(0, 5).map(function(rev) {
                return '<div>v' + escapeHtml(rev.version) + ' • ' + escapeHtml((rev.updatedAt || '').slice(0, 10)) + ' • ' + escapeHtml(rev.updatedBy || '') + ' — ' + escapeHtml(rev.note || '') + '</div>';
              }).join('') +
            '</div>' +
          '</details>'
        ) : '') +
      '</div>';

    var renderScriptStepWithChapters = function(stepText, videoElId) {
      var raw = String(stepText || '');
      var m = raw.match(/\[(\d{1,2}):(\d{2})\]/);
      if (!m) return '<span>' + escapeHtml(raw) + '</span>';
      var secs = (parseInt(m[1], 10) * 60) + parseInt(m[2], 10);
      return '<button type="button" onclick="seekSectionVideo(\'' + videoElId + '\', ' + secs + ')" class="px-1.5 py-0.5 rounded bg-cyan-950 hover:bg-cyan-600 text-cyan-300 hover:text-white border border-cyan-500/40 font-mono text-[10px] font-bold shrink-0 transition">' + escapeHtml(m[0]) + '</button><span>' + escapeHtml(raw.replace(m[0], '').trim()) + '</span>';
    };

    var videosHtml =
      '<div class="space-y-3">' +
        '<div class="flex justify-between items-center">' +
          '<span class="font-tech text-xs uppercase font-bold text-slate-200 flex items-center gap-1.5"><i data-lucide="video" class="w-4 h-4 text-cyan-400"></i> Clinical Walkthrough Videos</span>' +
          (editorActive ? '<button onclick="openVideoEditorModal(\'create\')" class="px-2.5 py-1 bg-cyan-600 hover:bg-cyan-500 text-white rounded text-[11px] font-bold flex items-center gap-1"><i data-lucide="plus" class="w-3 h-3"></i> Add / Upload Video</button>' : '') +
        '</div>' +
        '<div class="grid grid-cols-1 md:grid-cols-2 gap-4">' +
          videos.map(function(v, vIdx) {
            var videoElId = 'secVideoPlayer_' + vIdx;
            var isExpiredBlob = v.url && v.url.indexOf('blob:') === 0;
            var driveId = extractGoogleDriveFileId(v.url);
            var safeVideoUrl = safeUrl(v.url);

            var playerHtml = "";
            if (isExpiredBlob) {
              playerHtml =
                '<div class="aspect-video bg-[#081426] border border-amber-500/40 rounded-xl p-4 flex flex-col items-center justify-center text-center space-y-2">' +
                  '<i data-lucide="alert-triangle" class="w-8 h-8 text-amber-400"></i>' +
                  '<div class="text-xs font-bold text-white">Temporary Session Recording Expired</div>' +
                  '<p class="text-[11px] text-slate-300 max-w-xs">Upload the video file to Cloud Storage or attach a permanent URL.</p>' +
                  (editorActive ? '<button onclick="deleteSectionVideo(' + vIdx + ')" class="px-3 py-1 bg-rose-600 hover:bg-rose-500 text-white rounded text-xs font-bold">Remove Link</button>' : '') +
                '</div>';
            } else if (driveId) {
              playerHtml =
                '<div class="aspect-video bg-black rounded-xl overflow-hidden border border-[#1e3f66]">' +
                  '<iframe src="https://drive.google.com/file/d/' + encodeURIComponent(driveId) + '/preview" class="w-full h-full border-0" allow="autoplay; fullscreen"></iframe>' +
                '</div>';
            } else if (safeVideoUrl !== '#') {
              var mediaFrag = (v.startTime || v.endTime) ? ('#t=' + (Number(v.startTime) || 0) + (Number(v.endTime) > Number(v.startTime) ? ',' + Number(v.endTime) : '')) : '';
              playerHtml =
                '<div class="aspect-video bg-black relative flex items-center justify-center rounded-xl overflow-hidden border border-[#1e3f66]">' +
                  '<video id="' + videoElId + '" src="' + escapeHtml(safeVideoUrl) + mediaFrag + '" controls playsinline preload="metadata" class="w-full h-full object-contain"></video>' +
                '</div>';
            } else {
              playerHtml =
                '<div class="aspect-video bg-[#081426] border border-[#1e3f66] rounded-xl flex items-center justify-center text-slate-400 text-xs italic">' +
                  'No video stream configured' +
                '</div>';
            }

            var scriptLines = (v.steps && v.steps.length) ? v.steps : (v.script ? String(v.script).split(/\n+/).filter(Boolean) : []);

            return '<div class="glass-card rounded-xl overflow-hidden border border-[#1e3f66] flex flex-col justify-between p-3.5 space-y-3">' +
              playerHtml +
              '<div class="space-y-2 flex-1 flex flex-col justify-between">' +
                '<div class="space-y-1">' +
                  '<div class="flex justify-between items-start gap-1">' +
                    '<h4 class="font-bold text-xs text-white">' + escapeHtml(v.title || 'Clinical Walkthrough') + '</h4>' +
                    '<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-cyan-950 text-cyan-300 border border-cyan-500/40">' + (driveId ? 'Google Drive' : 'Cloud Storage') + '</span>' +
                  '</div>' +
                  '<p class="text-[11px] text-slate-300">' + escapeHtml(v.desc || '') + '</p>' +
                  (scriptLines.length ?
                    ('<details class="pt-2 text-xs border-t border-[#1e3f66]/60 mt-2">' +
                      '<summary class="cursor-pointer text-cyan-300 font-bold hover:underline select-none flex items-center gap-1.5 text-[11px] py-1">' +
                        '<i data-lucide="scroll-text" class="w-3.5 h-3.5"></i> Walkthrough Chapters &amp; Script (' + scriptLines.length + ' Steps)' +
                      '</summary>' +
                      '<div class="mt-2 p-2.5 bg-[#081426] rounded-xl border border-cyan-500/30 space-y-1.5 max-h-48 overflow-y-auto">' +
                        scriptLines.map(function(st, stIdx) {
                          return '<div class="p-2 bg-[#0f213b] rounded-lg border border-[#1e3f66] text-[11px] text-slate-200 flex items-start gap-2 leading-relaxed">' +
                            '<span class="font-mono text-cyan-300 font-bold shrink-0 text-[10px] bg-cyan-950 px-1 rounded">#' + (stIdx + 1) + '</span>' +
                            renderScriptStepWithChapters(st, videoElId) +
                          '</div>';
                        }).join('') +
                      '</div>' +
                    '</details>') : '') +
                '</div>' +
                (editorActive ?
                  '<div class="flex justify-end gap-1.5 pt-2 border-t border-[#1e3f66]">' +
                    '<button onclick="openVideoEditorModal(\'edit\', ' + vIdx + ')" class="px-2 py-0.5 bg-[#112542] hover:bg-[#18355c] text-cyan-300 rounded text-[10px] font-semibold flex items-center gap-1"><i data-lucide="pencil" class="w-3 h-3"></i> Edit</button>' +
                    '<button onclick="deleteSectionVideo(' + vIdx + ')" class="px-2 py-0.5 bg-rose-950/50 hover:bg-rose-900 text-rose-300 rounded text-[10px] font-semibold flex items-center gap-1"><i data-lucide="trash-2" class="w-3 h-3"></i> Delete</button>' +
                  '</div>' : '') +
              '</div>' +
            '</div>';
          }).join('') +
        '</div>' +
      '</div>';

    var stepsHtml =
      '<div class="space-y-3">' +
        '<div class="flex justify-between items-center">' +
          '<span class="font-tech text-xs uppercase font-bold text-slate-200 flex items-center gap-1.5"><i data-lucide="list-checks" class="w-4 h-4 text-emerald-400"></i> Standard Operating Guidelines</span>' +
          (editorActive ? '<button onclick="openSectionContentModal(\'step\', \'create\')" class="px-2.5 py-1 bg-cyan-600 hover:bg-cyan-500 text-white rounded text-[11px] font-bold flex items-center gap-1"><i data-lucide="plus" class="w-3 h-3"></i> Add Guideline</button>' : '') +
        '</div>' +
        '<div class="space-y-2.5">' +
          steps.map(function(s, sIdx) {
            return '<div class="p-3.5 bg-[#081426] rounded-xl border border-[#1e3f66] space-y-1.5">' +
              '<div class="flex justify-between items-center">' +
                '<h4 class="font-bold text-xs text-cyan-400">' + escapeHtml(s.title) + '</h4>' +
                (editorActive ?
                  '<div class="flex gap-1">' +
                    '<button onclick="openSectionContentModal(\'step\', \'edit\', ' + sIdx + ')" class="text-slate-300 hover:text-amber-400"><i data-lucide="pencil" class="w-3 h-3"></i></button>' +
                    '<button onclick="deleteSectionItem(\'step\', ' + sIdx + ')" class="text-slate-300 hover:text-rose-400"><i data-lucide="trash-2" class="w-3 h-3"></i></button>' +
                  '</div>' : '') +
              '</div>' +
              '<p class="text-xs text-slate-200 whitespace-pre-line leading-relaxed">' + escapeHtml(s.content) + '</p>' +
            '</div>';
          }).join('') +
        '</div>' +
      '</div>';

    var docsHtml =
      '<div class="grid grid-cols-1 md:grid-cols-2 gap-4">' +
        '<div class="space-y-2.5">' +
          '<div class="flex justify-between items-center">' +
            '<span class="font-tech text-xs uppercase font-bold text-slate-200 flex items-center gap-1"><i data-lucide="file-text" class="w-3.5 h-3.5 text-cyan-400"></i> SOP Manuals &amp; PDFs</span>' +
            (editorActive ? '<button onclick="openSectionContentModal(\'doc\', \'create\')" class="text-xs text-cyan-400 hover:underline font-semibold">+ Add / Upload PDF</button>' : '') +
          '</div>' +
          '<div class="space-y-1.5">' +
            docs.map(function(d, dIdx) {
              var docSafeUrl = safeUrl(d.url);
              var isInlinePdf = docSafeUrl.indexOf('/api/media/') === 0 || /\.pdf(\?|$)/i.test(docSafeUrl);
              return '<div class="p-2.5 bg-[#081426] rounded-xl border border-[#1e3f66] flex items-center justify-between gap-2">' +
                '<div class="space-y-0.5 min-w-0">' +
                  (isInlinePdf && docSafeUrl !== '#'
                    ? '<button type="button" onclick="openInlinePdfViewer(\'' + encodeURIComponent(d.title || 'SOP Manual') + '\', \'' + encodeURIComponent(docSafeUrl) + '\')" class="text-xs font-semibold text-white hover:text-cyan-400 flex items-center gap-1.5 text-left"><i data-lucide="file-text" class="w-3.5 h-3.5 text-cyan-400 shrink-0"></i> <span class="truncate">' + escapeHtml(d.title) + '</span></button>'
                    : '<a href="' + escapeHtml(docSafeUrl) + '" target="_blank" rel="noopener noreferrer" class="text-xs font-semibold text-white hover:text-cyan-400 flex items-center gap-1.5"><i data-lucide="file" class="w-3.5 h-3.5 text-cyan-400 shrink-0"></i> <span class="truncate">' + escapeHtml(d.title) + '</span></a>') +
                  '<p class="text-[10px] text-slate-300">' + escapeHtml(d.desc || '') + '</p>' +
                '</div>' +
                '<div class="flex items-center gap-1.5 shrink-0">' +
                  (isInlinePdf && docSafeUrl !== '#' ? '<button type="button" onclick="openInlinePdfViewer(\'' + encodeURIComponent(d.title || 'SOP Manual') + '\', \'' + encodeURIComponent(docSafeUrl) + '\')" class="px-2 py-0.5 rounded bg-cyan-950 hover:bg-cyan-800 text-cyan-300 border border-cyan-500/30 text-[10px] font-bold">View PDF</button>' : '') +
                  (editorActive ?
                    '<button onclick="openSectionContentModal(\'doc\', \'edit\', ' + dIdx + ')" class="text-slate-300 hover:text-amber-400"><i data-lucide="pencil" class="w-3 h-3"></i></button>' +
                    '<button onclick="deleteSectionItem(\'doc\', ' + dIdx + ')" class="text-slate-300 hover:text-rose-400"><i data-lucide="trash-2" class="w-3 h-3"></i></button>' : '') +
                '</div>' +
              '</div>';
            }).join('') +
          '</div>' +
        '</div>' +
        '<div class="space-y-2.5">' +
          '<div class="flex justify-between items-center">' +
            '<span class="font-tech text-xs uppercase font-bold text-slate-200 flex items-center gap-1"><i data-lucide="link-2" class="w-3.5 h-3.5 text-sky-400"></i> Portal Links</span>' +
            (editorActive ? '<button onclick="openSectionContentModal(\'link\', \'create\')" class="text-xs text-cyan-400 hover:underline font-semibold">+ Add Link</button>' : '') +
          '</div>' +
          '<div class="space-y-1.5">' +
            links.map(function(l, lIdx) {
              return '<div class="p-2.5 bg-[#081426] rounded-xl border border-[#1e3f66] flex items-center justify-between">' +
                '<div class="space-y-0.5">' +
                  '<a href="' + escapeHtml(safeUrl(l.url)) + '" target="_blank" rel="noopener noreferrer" class="text-xs font-semibold text-white hover:text-cyan-400 flex items-center gap-1.5"><i data-lucide="external-link" class="w-3.5 h-3.5 text-sky-400"></i> ' + escapeHtml(l.title) + '</a>' +
                  '<p class="text-[10px] text-slate-300">' + escapeHtml(l.desc || '') + '</p>' +
                '</div>' +
                (editorActive ?
                  '<div class="flex gap-1.5">' +
                    '<button onclick="openSectionContentModal(\'link\', \'edit\', ' + lIdx + ')" class="text-slate-300 hover:text-amber-400"><i data-lucide="pencil" class="w-3 h-3"></i></button>' +
                    '<button onclick="deleteSectionItem(\'link\', ' + lIdx + ')" class="text-slate-300 hover:text-rose-400"><i data-lucide="trash-2" class="w-3 h-3"></i></button>' +
                  '</div>' : '') +
              '</div>';
            }).join('') +
          '</div>' +
        '</div>' +
      '</div>';

    container.innerHTML = highlightsHtml + videosHtml + stepsHtml + docsHtml;
    updateEditorModeUI();
    if (window.lucide) lucide.createIcons();
  }).catch(function(err) {
    container.innerHTML = '<div class="p-8 text-center text-xs text-rose-300">Failed to load section data: ' + escapeHtml(err.message || err) + '</div>';
  });
}

/* ========================================================================= */
/* 9. REAL-TIME TAXONOMY SEARCH & INDEX-SAFE TREE RENDERER                   */
/* ========================================================================= */
function toggleDomainCollapse(domainName) {
  expandedDomains[domainName] = !expandedDomains[domainName];
  renderSidebarTree();
}

function toggleSubDomainCollapse(domainName, subName) {
  var key = domainName + ':::' + subName;
  expandedSubDomains[key] = !expandedSubDomains[key];
  renderSidebarTree();
}

function expandParentsOfSection(secKey) {
  if (!secKey) return;
  var tree = window.hubState.taxonomy || {};
  var domainOrder = tree._domainOrder || Object.keys(tree).filter(function(k) { return k !== '_domainOrder'; });
  domainOrder.forEach(function(d) {
    var dData = tree[d];
    if (Array.isArray(dData)) {
      if (dData.indexOf(secKey) !== -1) expandedDomains[d] = true;
    } else if (dData && typeof dData === 'object') {
      Object.keys(dData).forEach(function(sub) {
        var subList = dData[sub];
        if (Array.isArray(subList) && subList.indexOf(secKey) !== -1) {
          expandedDomains[d] = true;
          expandedSubDomains[d + ':::' + sub] = true;
        }
      });
    }
  });
}

function filterTaxonomyTree(query) {
  activeTaxonomyQuery = (query || '').trim();
  var clearBtn = document.getElementById('btnClearTaxonomySearch');
  if (clearBtn) clearBtn.classList.toggle('hidden', activeTaxonomyQuery.length === 0);
  renderSidebarTree();
}

function clearTaxonomySearch() {
  var input = document.getElementById('taxonomySearchInput');
  if (input) input.value = '';
  activeTaxonomyQuery = '';
  var clearBtn = document.getElementById('btnClearTaxonomySearch');
  if (clearBtn) clearBtn.classList.add('hidden');
  renderSidebarTree();
}

function renderSidebarTree() {
  var container = document.getElementById('taxonomyTreeContainer');
  var metaBanner = document.getElementById('taxonomySearchMeta');
  if (!container) return;

  var tree = window.hubState.taxonomy || {};
  var editorActive = isEditorActive();
  var domainOrder = tree._domainOrder || Object.keys(tree).filter(function(k) { return k !== '_domainOrder'; });
  var q = activeTaxonomyQuery.toLowerCase();
  var isFiltering = q.length > 0;
  var matchCount = 0;

  var html = "";
  domainOrder.forEach(function(domainName, dIdx) {
    var domainData = tree[domainName];
    if (!domainData) return;

    var domainMatches = isFiltering && domainName.toLowerCase().indexOf(q) !== -1;

    if (typeof domainData === 'object' && !Array.isArray(domainData)) {
      var subKeys = Object.keys(domainData);
      var visibleSubBlocks = [];

      subKeys.forEach(function(subName, sIdx) {
        var allSubSecs = domainData[subName] || [];
        var subMatches = isFiltering && subName.toLowerCase().indexOf(q) !== -1;

        var indexedSecs = allSubSecs.map(function(sec, origIdx) { return { name: sec, origIdx: origIdx }; });
        var filteredSecs = (!isFiltering || domainMatches || subMatches)
          ? indexedSecs
          : indexedSecs.filter(function(item) { return item.name.toLowerCase().indexOf(q) !== -1; });

        if (isFiltering && !domainMatches && !subMatches && filteredSecs.length === 0) return;

        matchCount += filteredSecs.length;
        var subKey = domainName + ':::' + subName;
        var isSubExpanded = isFiltering ? true : !!expandedSubDomains[subKey];
        var subChevron = isSubExpanded ? 'chevron-down' : 'chevron-right';
        var subDisplayClass = isSubExpanded ? 'block' : 'hidden';

        var subBlock = '<div class="pl-2 border-l border-[#1e3f66] ml-1.5 space-y-1 my-1">';
        subBlock += '<div data-domain="' + encodeURIComponent(domainName) + '" data-sub="' + encodeURIComponent(subName) + '" onclick="toggleSubDomainCollapse(decodeURIComponent(this.dataset.domain), decodeURIComponent(this.dataset.sub))" class="flex items-center justify-between text-[11px] font-semibold text-slate-200 cursor-pointer select-none hover:text-white py-0.5">';
        subBlock += '<span class="flex items-center gap-1 text-cyan-300 truncate">';
        subBlock += '<i data-lucide="' + subChevron + '" class="w-3.5 h-3.5 text-slate-300 shrink-0"></i>';
        subBlock += '<i data-lucide="folder-git-2" class="w-3 h-3 shrink-0"></i> <span class="truncate">' + escapeHtml(subName) + '</span></span>';

        if (editorActive && !isFiltering) {
          subBlock += '<div class="flex items-center gap-1 shrink-0" onclick="event.stopPropagation()" data-domain="' + encodeURIComponent(domainName) + '" data-sub="' + encodeURIComponent(subName) + '">';
          subBlock += '<button onclick="moveSubDomain(decodeURIComponent(this.parentElement.dataset.domain), decodeURIComponent(this.parentElement.dataset.sub), -1)" ' + (sIdx === 0 ? 'disabled' : '') + ' class="text-slate-300 hover:text-white disabled:opacity-30 p-0.5"><i data-lucide="chevron-up" class="w-2.5 h-2.5"></i></button>';
          subBlock += '<button onclick="moveSubDomain(decodeURIComponent(this.parentElement.dataset.domain), decodeURIComponent(this.parentElement.dataset.sub), 1)" ' + (sIdx === subKeys.length - 1 ? 'disabled' : '') + ' class="text-slate-300 hover:text-white disabled:opacity-30 p-0.5"><i data-lucide="chevron-down" class="w-2.5 h-2.5"></i></button>';
          subBlock += '<button onclick="openAddSectionModal(decodeURIComponent(this.parentElement.dataset.domain), decodeURIComponent(this.parentElement.dataset.sub))" class="text-cyan-400 p-0.5" title="Add Section"><i data-lucide="plus" class="w-2.5 h-2.5"></i></button>';
          subBlock += '<button onclick="openRenameSubDomainModal(decodeURIComponent(this.parentElement.dataset.domain), decodeURIComponent(this.parentElement.dataset.sub))" class="text-amber-400 p-0.5" title="Rename Sub-Category"><i data-lucide="pencil" class="w-2.5 h-2.5"></i></button>';
          subBlock += '<button onclick="promptDeleteSubDomain(decodeURIComponent(this.parentElement.dataset.domain), decodeURIComponent(this.parentElement.dataset.sub))" class="text-rose-400 p-0.5" title="Delete Sub-Category"><i data-lucide="trash-2" class="w-2.5 h-2.5"></i></button>';
          subBlock += '</div>';
        }
        subBlock += '</div>';

        subBlock += '<div class="' + subDisplayClass + ' pl-1 space-y-0.5">';
        filteredSecs.forEach(function(secObj) {
          var sec = secObj.name;
          var origIdx = secObj.origIdx;
          var isSelected = (currentSection === sec);
          var isReviewed = (currentUser.completedSections || []).indexOf(sec) !== -1;
          var rowClass = isSelected
            ? 'bg-cyan-600/30 text-white font-bold border border-cyan-400/50'
            : (isFiltering ? 'search-match-pill text-white border border-transparent' : 'text-slate-200 hover:text-white hover:bg-[#112542]/60');

          subBlock += '<div class="flex items-center justify-between pl-2 py-1 rounded-lg ' + rowClass + '" data-domain="' + encodeURIComponent(domainName) + '" data-sub="' + encodeURIComponent(subName) + '" data-sec="' + encodeURIComponent(sec) + '" data-idx="' + origIdx + '">';
          subBlock += '<span onclick="loadSectionData(decodeURIComponent(this.parentElement.dataset.sec))" class="cursor-pointer truncate flex-1 text-[11px] flex items-center gap-1.5">';
          if (isReviewed) subBlock += '<i data-lucide="check-circle-2" class="w-3 h-3 text-emerald-400 shrink-0"></i>';
          subBlock += '<span class="truncate">' + escapeHtml(sec) + '</span></span>';

          if (editorActive && !isFiltering) {
            subBlock += '<div class="flex items-center gap-0.5 shrink-0 ml-1">';
            subBlock += '<button onclick="moveSectionByIndex(decodeURIComponent(this.closest(\'[data-domain]\').dataset.domain), parseInt(this.closest(\'[data-idx]\').dataset.idx, 10), -1, decodeURIComponent(this.closest(\'[data-sub]\').dataset.sub))" ' + (origIdx === 0 ? 'disabled' : '') + ' class="text-slate-300 hover:text-white disabled:opacity-30 p-0.5"><i data-lucide="chevron-up" class="w-2.5 h-2.5"></i></button>';
            subBlock += '<button onclick="moveSectionByIndex(decodeURIComponent(this.closest(\'[data-domain]\').dataset.domain), parseInt(this.closest(\'[data-idx]\').dataset.idx, 10), 1, decodeURIComponent(this.closest(\'[data-sub]\').dataset.sub))" ' + (origIdx === allSubSecs.length - 1 ? 'disabled' : '') + ' class="text-slate-300 hover:text-white disabled:opacity-30 p-0.5"><i data-lucide="chevron-down" class="w-2.5 h-2.5"></i></button>';
            subBlock += '<button onclick="promptDeleteSectionByIndex(decodeURIComponent(this.closest(\'[data-domain]\').dataset.domain), parseInt(this.closest(\'[data-idx]\').dataset.idx, 10), decodeURIComponent(this.closest(\'[data-sec]\').dataset.sec), decodeURIComponent(this.closest(\'[data-sub]\').dataset.sub))" class="text-rose-400 p-0.5" title="Delete Section"><i data-lucide="trash-2" class="w-2.5 h-2.5"></i></button>';
            subBlock += '</div>';
          }
          subBlock += '</div>';
        });
        subBlock += '</div></div>';
        visibleSubBlocks.push(subBlock);
      });

      if (isFiltering && !domainMatches && visibleSubBlocks.length === 0) return;

      var isExpanded = isFiltering ? true : !!expandedDomains[domainName];
      var chevronIcon = isExpanded ? 'chevron-down' : 'chevron-right';
      var childDisplayClass = isExpanded ? 'block' : 'hidden';

      html += '<div class="space-y-1 bg-[#112542]/75 p-2 rounded-xl border border-[#1e3f66]">';
      html += '<div data-domain="' + encodeURIComponent(domainName) + '" onclick="toggleDomainCollapse(decodeURIComponent(this.dataset.domain))" class="flex items-center justify-between text-xs font-bold text-white py-1 cursor-pointer select-none">';
      html += '<div class="flex items-center gap-1.5 truncate">';
      html += '<i data-lucide="' + chevronIcon + '" class="w-3.5 h-3.5 text-slate-300 shrink-0"></i>';
      html += '<i data-lucide="folder" class="w-3.5 h-3.5 text-cyan-400 shrink-0"></i>';
      html += '<span class="truncate">' + escapeHtml(domainName) + '</span></div>';

      if (editorActive && !isFiltering) {
        html += '<div class="flex items-center gap-1 shrink-0" onclick="event.stopPropagation()" data-domain="' + encodeURIComponent(domainName) + '">';
        html += '<button onclick="moveDomain(decodeURIComponent(this.parentElement.dataset.domain), -1)" ' + (dIdx === 0 ? 'disabled' : '') + ' class="text-slate-300 hover:text-white disabled:opacity-30 p-0.5"><i data-lucide="chevron-up" class="w-3 h-3"></i></button>';
        html += '<button onclick="moveDomain(decodeURIComponent(this.parentElement.dataset.domain), 1)" ' + (dIdx === domainOrder.length - 1 ? 'disabled' : '') + ' class="text-slate-300 hover:text-white disabled:opacity-30 p-0.5"><i data-lucide="chevron-down" class="w-3 h-3"></i></button>';
        html += '<button onclick="openAddSubDomainModal(decodeURIComponent(this.parentElement.dataset.domain))" class="text-cyan-300 hover:text-cyan-200 p-0.5" title="Add Sub-Category"><i data-lucide="folder-plus" class="w-3 h-3"></i></button>';
        html += '<button onclick="openRenameDomainModal(decodeURIComponent(this.parentElement.dataset.domain))" class="text-amber-400 hover:text-amber-300 p-0.5" title="Rename Domain"><i data-lucide="pencil" class="w-3 h-3"></i></button>';
        html += '<button onclick="promptDeleteDomain(decodeURIComponent(this.parentElement.dataset.domain))" class="text-rose-400 hover:text-rose-300 p-0.5" title="Delete Domain"><i data-lucide="trash-2" class="w-3 h-3"></i></button>';
        html += '</div>';
      }
      html += '</div>';
      html += '<div class="' + childDisplayClass + ' pt-1">' + visibleSubBlocks.join('') + '</div></div>';

    } else if (Array.isArray(domainData)) {
      var indexedFlatSecs = domainData.map(function(sec, origIdx) { return { name: sec, origIdx: origIdx }; });
      var filteredFlatSecs = (!isFiltering || domainMatches)
        ? indexedFlatSecs
        : indexedFlatSecs.filter(function(item) { return item.name.toLowerCase().indexOf(q) !== -1; });

      if (isFiltering && !domainMatches && filteredFlatSecs.length === 0) return;

      matchCount += filteredFlatSecs.length;
      var isFlatExpanded = isFiltering ? true : !!expandedDomains[domainName];
      var flatChevron = isFlatExpanded ? 'chevron-down' : 'chevron-right';
      var flatDisplayClass = isFlatExpanded ? 'block' : 'hidden';

      html += '<div class="space-y-1 bg-[#112542]/75 p-2 rounded-xl border border-[#1e3f66]">';
      html += '<div data-domain="' + encodeURIComponent(domainName) + '" onclick="toggleDomainCollapse(decodeURIComponent(this.dataset.domain))" class="flex items-center justify-between text-xs font-bold text-white py-1 cursor-pointer select-none">';
      html += '<div class="flex items-center gap-1.5 truncate">';
      html += '<i data-lucide="' + flatChevron + '" class="w-3.5 h-3.5 text-slate-300 shrink-0"></i>';
      html += '<i data-lucide="folder" class="w-3.5 h-3.5 text-cyan-400 shrink-0"></i>';
      html += '<span class="truncate">' + escapeHtml(domainName) + '</span></div>';

      if (editorActive && !isFiltering) {
        html += '<div class="flex items-center gap-1 shrink-0" onclick="event.stopPropagation()" data-domain="' + encodeURIComponent(domainName) + '">';
        html += '<button onclick="moveDomain(decodeURIComponent(this.parentElement.dataset.domain), -1)" ' + (dIdx === 0 ? 'disabled' : '') + ' class="text-slate-300 hover:text-white disabled:opacity-30 p-0.5"><i data-lucide="chevron-up" class="w-3 h-3"></i></button>';
        html += '<button onclick="moveDomain(decodeURIComponent(this.parentElement.dataset.domain), 1)" ' + (dIdx === domainOrder.length - 1 ? 'disabled' : '') + ' class="text-slate-300 hover:text-white disabled:opacity-30 p-0.5"><i data-lucide="chevron-down" class="w-3 h-3"></i></button>';
        html += '<button onclick="openAddSectionModal(decodeURIComponent(this.parentElement.dataset.domain))" class="text-cyan-400 hover:text-cyan-300 p-0.5" title="Add Section"><i data-lucide="plus" class="w-3 h-3"></i></button>';
        html += '<button onclick="openRenameDomainModal(decodeURIComponent(this.parentElement.dataset.domain))" class="text-amber-400 hover:text-amber-300 p-0.5" title="Rename Domain"><i data-lucide="pencil" class="w-3 h-3"></i></button>';
        html += '<button onclick="promptDeleteDomain(decodeURIComponent(this.parentElement.dataset.domain))" class="text-rose-400 hover:text-rose-300 p-0.5" title="Delete Domain"><i data-lucide="trash-2" class="w-3 h-3"></i></button>';
        html += '</div>';
      }
      html += '</div>';

      html += '<div class="' + flatDisplayClass + ' pt-1 space-y-0.5">';
      filteredFlatSecs.forEach(function(secObj) {
        var sec = secObj.name;
        var origIdx = secObj.origIdx;
        var isSelected = (currentSection === sec);
        var isReviewed = (currentUser.completedSections || []).indexOf(sec) !== -1;
        var rowClass = isSelected
          ? 'bg-cyan-600/30 text-white font-bold border border-cyan-400/50'
          : (isFiltering ? 'search-match-pill text-white border border-transparent' : 'text-slate-200 hover:text-white hover:bg-[#112542]/60');

        html += '<div class="flex items-center justify-between pl-2 py-1 rounded-lg ' + rowClass + '" data-domain="' + encodeURIComponent(domainName) + '" data-sec="' + encodeURIComponent(sec) + '" data-idx="' + origIdx + '">';
        html += '<span onclick="loadSectionData(decodeURIComponent(this.parentElement.dataset.sec))" class="cursor-pointer truncate flex-1 text-xs flex items-center gap-1.5">';
        if (isReviewed) html += '<i data-lucide="check-circle-2" class="w-3 h-3 text-emerald-400 shrink-0"></i>';
        html += '<span class="truncate">' + escapeHtml(sec) + '</span></span>';

        if (editorActive && !isFiltering) {
          html += '<div class="flex items-center gap-0.5 shrink-0 ml-1">';
          html += '<button onclick="moveSectionByIndex(decodeURIComponent(this.closest(\'[data-domain]\').dataset.domain), parseInt(this.closest(\'[data-idx]\').dataset.idx, 10), -1)" ' + (origIdx === 0 ? 'disabled' : '') + ' class="text-slate-300 hover:text-white disabled:opacity-30 p-0.5"><i data-lucide="chevron-up" class="w-2.5 h-2.5"></i></button>';
          html += '<button onclick="moveSectionByIndex(decodeURIComponent(this.closest(\'[data-domain]\').dataset.domain), parseInt(this.closest(\'[data-idx]\').dataset.idx, 10), 1)" ' + (origIdx === domainData.length - 1 ? 'disabled' : '') + ' class="text-slate-300 hover:text-white disabled:opacity-30 p-0.5"><i data-lucide="chevron-down" class="w-2.5 h-2.5"></i></button>';
          html += '<button onclick="promptDeleteSectionByIndex(decodeURIComponent(this.closest(\'[data-domain]\').dataset.domain), parseInt(this.closest(\'[data-idx]\').dataset.idx, 10), decodeURIComponent(this.closest(\'[data-sec]\').dataset.sec))" class="text-rose-400 p-0.5" title="Delete Section"><i data-lucide="trash-2" class="w-2.5 h-2.5"></i></button>';
          html += '</div>';
        }
        html += '</div>';
      });
      html += '</div></div>';
    }
  });

  if (metaBanner) {
    if (isFiltering) {
      metaBanner.classList.remove('hidden');
      metaBanner.innerHTML = '<span>Matches found: <strong>' + matchCount + '</strong></span><button onclick="clearTaxonomySearch()" class="underline hover:text-white">Reset</button>';
    } else {
      metaBanner.classList.add('hidden');
    }
  }

  if (!html && isFiltering) {
    html = '<div class="p-4 text-center text-slate-300 italic bg-[#081426] rounded-xl border border-[#1e3f66]">No protocols matching "' + escapeHtml(activeTaxonomyQuery) + '".</div>';
  }

  container.innerHTML = html;
  if (window.lucide) lucide.createIcons();
}

/* ========================================================================= */
/* 10. INDEX-SAFE TAXONOMY REORDERING & CRUD ACTIONS                         */
/* ========================================================================= */
function moveDomain(domainName, direction) {
  var tree = window.hubState.taxonomy;
  var order = tree._domainOrder || Object.keys(tree).filter(function(k) { return k !== '_domainOrder'; });
  var idx = order.indexOf(domainName);
  if (idx < 0) return;
  var newIdx = idx + direction;
  if (newIdx < 0 || newIdx >= order.length) return;
  order.splice(idx, 1);
  order.splice(newIdx, 0, domainName);
  tree._domainOrder = order;
  saveTaxonomyTree();
}

function moveSubDomain(domainName, subName, direction) {
  var tree = window.hubState.taxonomy;
  var parent = tree[domainName];
  if (!parent || typeof parent !== 'object' || Array.isArray(parent)) return;
  var keys = Object.keys(parent);
  var idx = keys.indexOf(subName);
  if (idx < 0) return;
  var newIdx = idx + direction;
  if (newIdx < 0 || newIdx >= keys.length) return;
  var newObj = {};
  keys.splice(idx, 1);
  keys.splice(newIdx, 0, subName);
  keys.forEach(function(k) { newObj[k] = parent[k]; });
  tree[domainName] = newObj;
  saveTaxonomyTree();
}

function moveSectionByIndex(domainName, idx, direction, subName) {
  var tree = window.hubState.taxonomy;
  var arr = subName ? tree[domainName][subName] : tree[domainName];
  if (!Array.isArray(arr) || idx < 0 || idx >= arr.length) return;
  var newIdx = idx + direction;
  if (newIdx < 0 || newIdx >= arr.length) return;
  var item = arr.splice(idx, 1)[0];
  arr.splice(newIdx, 0, item);
  saveTaxonomyTree();
}

function saveTaxonomyTree() {
  backendBridge.call('saveKnowledgeTree', [window.hubState.taxonomy]).then(function() {
    renderSidebarTree();
    showToast("Knowledge taxonomy updated", "success");
  }).catch(function(err) {
    showToast("Failed to save taxonomy: " + (err.message || err), "error");
  });
}

function openAddDomainModal() {
  document.getElementById('dmActionType').value = 'add_domain';
  document.getElementById('dmModalTitle').innerText = 'Add Knowledge Domain';
  document.getElementById('dmInputLabel').innerText = 'Domain Name';
  document.getElementById('dmNameInput').value = '';
  document.getElementById('domainManageModal').classList.remove('hidden');
}

function openAddSubDomainModal(domainName) {
  document.getElementById('dmActionType').value = 'add_subdomain';
  document.getElementById('dmTargetDomain').value = domainName;
  document.getElementById('dmModalTitle').innerText = 'Add Sub-Category to ' + domainName;
  document.getElementById('dmInputLabel').innerText = 'Sub-Category Name';
  document.getElementById('dmNameInput').value = '';
  document.getElementById('domainManageModal').classList.remove('hidden');
}

function openAddSectionModal(domainName, subName) {
  document.getElementById('dmActionType').value = 'add_section';
  document.getElementById('dmTargetDomain').value = domainName;
  document.getElementById('dmTargetSubDomain').value = subName || '';
  document.getElementById('dmModalTitle').innerText = 'Add Section to ' + (subName ? subName : domainName);
  document.getElementById('dmInputLabel').innerText = 'Section Title';
  document.getElementById('dmNameInput').value = '';
  document.getElementById('domainManageModal').classList.remove('hidden');
}

function openRenameDomainModal(domainName) {
  document.getElementById('dmActionType').value = 'rename_domain';
  document.getElementById('dmTargetDomain').value = domainName;
  document.getElementById('dmTargetOldName').value = domainName;
  document.getElementById('dmModalTitle').innerText = 'Rename Domain';
  document.getElementById('dmInputLabel').innerText = 'Domain Name';
  document.getElementById('dmNameInput').value = domainName;
  document.getElementById('domainManageModal').classList.remove('hidden');
}

function openRenameSubDomainModal(domainName, subName) {
  document.getElementById('dmActionType').value = 'rename_subdomain';
  document.getElementById('dmTargetDomain').value = domainName;
  document.getElementById('dmTargetSubDomain').value = subName;
  document.getElementById('dmTargetOldName').value = subName;
  document.getElementById('dmModalTitle').innerText = 'Rename Sub-Category';
  document.getElementById('dmInputLabel').innerText = 'Sub-Category Name';
  document.getElementById('dmNameInput').value = subName;
  document.getElementById('domainManageModal').classList.remove('hidden');
}

function openEditSectionTitleModal() {
  document.getElementById('dmActionType').value = 'edit_section_title';
  document.getElementById('dmModalTitle').innerText = 'Edit Section Title';
  document.getElementById('dmInputLabel').innerText = 'Title';
  document.getElementById('dmNameInput').value = (window.activeSectionData && window.activeSectionData.title) ? window.activeSectionData.title : currentSection;
  document.getElementById('domainManageModal').classList.remove('hidden');
}

function openEditSectionBreadcrumbModal() {
  document.getElementById('dmActionType').value = 'edit_section_breadcrumb';
  document.getElementById('dmModalTitle').innerText = 'Edit Breadcrumb';
  document.getElementById('dmInputLabel').innerText = 'Breadcrumb Path';
  document.getElementById('dmNameInput').value = document.getElementById('breadcrumbText').textContent;
  document.getElementById('domainManageModal').classList.remove('hidden');
}

function closeDomainManageModal() {
  document.getElementById('domainManageModal').classList.add('hidden');
}

function saveDomainManageAction() {
  var action = document.getElementById('dmActionType').value;
  var name = document.getElementById('dmNameInput').value.trim();
  var targetDom = document.getElementById('dmTargetDomain').value;
  var targetSub = document.getElementById('dmTargetSubDomain').value;
  var oldName = document.getElementById('dmTargetOldName').value;

  if (!name) return showToast("Name cannot be empty", "error");

  if (action === 'edit_section_title' || action === 'edit_section_breadcrumb') {
    if (!currentSection) return;
    var secData = window.activeSectionData || {};
    if (action === 'edit_section_title') secData.title = name;
    if (action === 'edit_section_breadcrumb') secData.breadcrumb = name;
    backendBridge.call('saveFullSectionData', [currentSection, secData]).then(function() {
      closeDomainManageModal();
      loadSectionData(currentSection);
      showToast("Section updated", "success");
    }).catch(function(err) {
      showToast("Failed to update section: " + (err.message || err), "error");
    });
    return;
  }

  var tree = window.hubState.taxonomy;
  if (!tree._domainOrder) tree._domainOrder = Object.keys(tree).filter(function(k) { return k !== '_domainOrder'; });

  if (action === 'add_domain') {
    if (tree[name]) return showToast("Domain already exists", "error");
    tree[name] = [];
    tree._domainOrder.push(name);
    expandedDomains[name] = true;
  } else if (action === 'add_subdomain') {
    if (!tree[targetDom] || Array.isArray(tree[targetDom])) tree[targetDom] = {};
    tree[targetDom][name] = [];
    expandedDomains[targetDom] = true;
    expandedSubDomains[targetDom + ':::' + name] = true;
  } else if (action === 'add_section') {
    if (targetSub) {
      if (!tree[targetDom][targetSub]) tree[targetDom][targetSub] = [];
      tree[targetDom][targetSub].push(name);
      expandedDomains[targetDom] = true;
      expandedSubDomains[targetDom + ':::' + targetSub] = true;
    } else {
      if (!Array.isArray(tree[targetDom])) tree[targetDom] = [];
      tree[targetDom].push(name);
      expandedDomains[targetDom] = true;
    }
  } else if (action === 'rename_domain') {
    if (name !== oldName) {
      tree[name] = tree[oldName];
      delete tree[oldName];
      var idx = tree._domainOrder.indexOf(oldName);
      if (idx >= 0) tree._domainOrder[idx] = name;
    }
  } else if (action === 'rename_subdomain') {
    if (name !== oldName && tree[targetDom] && tree[targetDom][oldName]) {
      tree[targetDom][name] = tree[targetDom][oldName];
      delete tree[targetDom][oldName];
    }
  }

  closeDomainManageModal();
  saveTaxonomyTree();
}

function promptDeleteDomain(domainName) {
  pendingDeleteInfo = { type: 'taxonomy_domain', name: domainName };
  document.getElementById('deleteConfirmMessage').innerText = 'Delete domain "' + domainName + '" and all contained sections?';
  document.getElementById('deleteConfirmModal').classList.remove('hidden');
}

function promptDeleteSubDomain(domainName, subName) {
  pendingDeleteInfo = { type: 'taxonomy_subdomain', domain: domainName, sub: subName };
  document.getElementById('deleteConfirmMessage').innerText = 'Delete sub-category "' + subName + '"?';
  document.getElementById('deleteConfirmModal').classList.remove('hidden');
}

function promptDeleteSectionByIndex(domainName, secIdx, secName, subName) {
  pendingDeleteInfo = {
    type: 'taxonomy_section_index',
    domain: domainName,
    sub: subName || null,
    index: secIdx,
    sec: secName
  };
  document.getElementById('deleteConfirmMessage').innerText = 'Delete section "' + secName + '"?';
  document.getElementById('deleteConfirmModal').classList.remove('hidden');
}

/* ========================================================================= */
/* 11. PATHWAYS CURRICULUM & LEARNER PROGRESS                                */
/* ========================================================================= */
function loadPathwaysView() {
  backendBridge.call('getTrainingPathways').then(function(pathways) {
    window.hubState.pathways = pathways || [];
    var container = document.getElementById('pathwaysCatalogGrid');
    if (!container) return;
    if (!pathways || !pathways.length) {
      container.innerHTML = '<div class="col-span-full p-8 text-center text-xs text-slate-300 italic">No training pathways created.</div>';
      return;
    }
    var completed = currentUser.completedSections || [];
    container.innerHTML = pathways.map(function(pw) {
      var isGated = pw.prerequisites && pw.prerequisites.length > 0;
      var secs = pw.sections || [];
      var doneCount = secs.filter(function(s) { return completed.indexOf(s) !== -1; }).length;
      var pct = secs.length > 0 ? Math.round((doneCount / secs.length) * 100) : 0;

      return '<div class="glass-card p-5 rounded-2xl space-y-4 border border-[#1e3f66] flex flex-col justify-between">' +
        '<div class="space-y-2.5">' +
          '<div class="flex justify-between items-start gap-2">' +
            '<h3 class="font-bold text-sm text-white">' + escapeHtml(pw.title) + '</h3>' +
            '<span class="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-950 text-cyan-300 border border-cyan-500/40 shrink-0">' + pct + '% Complete</span>' +
          '</div>' +
          '<div class="w-full bg-[#081426] rounded-full h-1.5 overflow-hidden">' +
            '<div class="bg-cyan-400 h-1.5 rounded-full transition-all" style="width:' + pct + '%"></div>' +
          '</div>' +
          '<p class="text-xs text-slate-300 line-clamp-2">' + escapeHtml(pw.description || 'Clinical curriculum track') + '</p>' +
          (isGated ? '<div class="text-[10px] text-amber-300 font-mono flex items-center gap-1"><i data-lucide="lock" class="w-3 h-3"></i> Requires: ' + escapeHtml(pw.prerequisites.join(', ')) + '</div>' : '') +
          '<div class="space-y-1.5 pt-2 border-t border-[#1e3f66]/60">' +
            '<span class="text-[10px] font-tech text-slate-300 uppercase font-bold">Curriculum Sections (' + doneCount + '/' + secs.length + ')</span>' +
            '<ul class="space-y-1 text-xs text-slate-200">' +
              secs.map(function(s) {
                var sDone = completed.indexOf(s) !== -1;
                return '<li class="flex items-center gap-1.5" data-sec="' + encodeURIComponent(s) + '"><i data-lucide="' + (sDone ? 'check-circle-2' : 'circle') + '" class="w-3.5 h-3.5 ' + (sDone ? 'text-emerald-400' : 'text-cyan-400') + '"></i> <span onclick="switchMainView(\'knowledge\'); loadSectionData(decodeURIComponent(this.parentElement.dataset.sec))" class="hover:underline cursor-pointer">' + escapeHtml(s) + '</span></li>';
              }).join('') +
            '</ul>' +
          '</div></div>' +
        '<button onclick="switchMainView(\'exams\')" class="w-full py-2 bg-[#112542] hover:bg-[#18355c] border border-[#1e3f66] text-cyan-300 font-bold text-xs rounded-xl transition flex items-center justify-center gap-1.5">' +
          '<i data-lucide="file-check-2" class="w-3.5 h-3.5"></i> Launch Associated Exam' +
        '</button></div>';
    }).join('');
    if (window.lucide) lucide.createIcons();
  });
}

function renderAdminPathwaysList() {
  var container = document.getElementById('adminPathwaysList');
  if (!container) return;
  var pathways = window.hubState.pathways || [];
  var exams = window.hubState.exams || [];
  if (!pathways.length) {
    container.innerHTML = '<div class="col-span-full p-4 bg-[#081426] rounded-xl text-slate-300 text-xs italic">No training pathways created.</div>';
    return;
  }
  container.innerHTML = pathways.map(function(pw) {
    var linkedExam = exams.find(function(e) { return e.id === pw.examId || e.pathwayId === pw.id; });
    return '<div class="p-3.5 bg-[#081426] rounded-xl border border-[#1e3f66] space-y-2 flex flex-col justify-between">' +
      '<div class="space-y-1">' +
        '<div class="flex justify-between items-start gap-1">' +
          '<h4 class="font-bold text-xs text-white">' + escapeHtml(pw.title) + '</h4>' +
          '<span class="text-[9px] bg-cyan-950 text-cyan-300 border border-cyan-500/40 px-1.5 py-0.5 rounded font-mono">' + (pw.sections ? pw.sections.length : 0) + ' Sections</span>' +
        '</div>' +
        '<p class="text-[10px] text-slate-300 line-clamp-2">' + escapeHtml(pw.description || 'Clinical curriculum pathway') + '</p>' +
        (pw.prerequisites && pw.prerequisites.length ? '<div class="text-[10px] text-amber-300 font-tech">Gated: ' + pw.prerequisites.length + ' Prereq(s)</div>' : '') +
        '<div class="text-[10px] text-emerald-400 font-tech pt-1">Exam: ' + escapeHtml(linkedExam ? linkedExam.title : 'None / Standalone') + '</div>' +
      '</div>' +
      '<div class="flex justify-end gap-1.5 pt-2 border-t border-[#1e3f66]">' +
        '<button onclick="openPathwayBuilder(\'edit\', \'' + pw.id + '\')" class="px-2.5 py-1 bg-[#112542] hover:bg-[#18355c] text-cyan-300 rounded text-[11px] font-semibold flex items-center gap-1"><i data-lucide="pencil" class="w-3 h-3"></i> Edit</button>' +
        '<button onclick="promptDeletePathway(\'' + pw.id + '\', \'' + encodeURIComponent(pw.title) + '\')" class="px-2.5 py-1 bg-rose-950/50 hover:bg-rose-900 text-rose-300 rounded text-[11px] font-semibold flex items-center gap-1"><i data-lucide="trash-2" class="w-3 h-3"></i> Delete</button>' +
      '</div></div>';
  }).join('');
  if (window.lucide) lucide.createIcons();
}

function openPathwayBuilder(mode, pathwayId) {
  var editIdEl = document.getElementById('pwEditId');
  var titleEl = document.getElementById('pwTitle');
  var descEl = document.getElementById('pwDesc');
  var examSel = document.getElementById('pwExamSelect');
  var headerEl = document.getElementById('pwModalHeader');
  var prereqContainer = document.getElementById('pwPrereqSelector');
  var exams = window.hubState.exams || [];
  var allPathways = window.hubState.pathways || [];

  examSel.innerHTML = '<option value="">None / Standalone Curriculum</option>' + exams.map(function(e) {
    return '<option value="' + e.id + '">' + e.title + '</option>';
  }).join('');

  var tree = window.hubState.taxonomy || {};
  var allSecs = [];
  Object.keys(tree).forEach(function(k) {
    if (k === '_domainOrder') return;
    var v = tree[k];
    if (Array.isArray(v)) allSecs = allSecs.concat(v);
    else if (v && typeof v === 'object') {
      Object.keys(v).forEach(function(sk) {
        if (Array.isArray(v[sk])) allSecs = allSecs.concat(v[sk]);
      });
    }
  });
  allSecs = Array.from(new Set(allSecs));
  var selContainer = document.getElementById('multiSectionSelector');
  var existing = (mode === 'edit' && pathwayId) ? allPathways.find(function(p) { return p.id === pathwayId; }) : null;

  if (existing) {
    editIdEl.value = existing.id;
    titleEl.value = existing.title || '';
    descEl.value = existing.description || '';
    examSel.value = existing.examId || '';
    headerEl.innerText = 'Edit Clinical Pathway';
    var assignedSecs = existing.sections || [];
    selContainer.innerHTML = allSecs.map(function(s) {
      var checked = assignedSecs.includes(s) ? 'checked' : '';
      return '<label class="flex items-center gap-2 text-xs text-slate-200 cursor-pointer"><input type="checkbox" value="' + s + '" ' + checked + ' class="pw-sec-check rounded accent-cyan-500"><span>' + s + '</span></label>';
    }).join('');

    var existingPrereqs = existing.prerequisites || [];
    prereqContainer.innerHTML = allPathways.filter(function(p) { return p.id !== existing.id; }).map(function(p) {
      var pChecked = existingPrereqs.includes(p.id) ? 'checked' : '';
      return '<label class="flex items-center gap-2 text-xs text-slate-200 cursor-pointer"><input type="checkbox" value="' + p.id + '" ' + pChecked + ' class="pw-prereq-check rounded accent-amber-500"><span>' + p.title + '</span></label>';
    }).join('') || '<div class="text-[11px] text-slate-400 italic">No other pathways available to gate.</div>';
  } else {
    editIdEl.value = '';
    titleEl.value = '';
    descEl.value = '';
    examSel.value = '';
    headerEl.innerText = 'Create Clinical Pathway';
    selContainer.innerHTML = allSecs.map(function(s) {
      return '<label class="flex items-center gap-2 text-xs text-slate-200 cursor-pointer"><input type="checkbox" value="' + s + '" class="pw-sec-check rounded accent-cyan-500"><span>' + s + '</span></label>';
    }).join('');
    prereqContainer.innerHTML = allPathways.map(function(p) {
      return '<label class="flex items-center gap-2 text-xs text-slate-200 cursor-pointer"><input type="checkbox" value="' + p.id + '" class="pw-prereq-check rounded accent-amber-500"><span>' + p.title + '</span></label>';
    }).join('') || '<div class="text-[11px] text-slate-400 italic">No existing pathways to gate.</div>';
  }
  document.getElementById('pathwayModal').classList.remove('hidden');
}

function closePathwayModal() {
  document.getElementById('pathwayModal').classList.add('hidden');
}

function savePathwaySubmit() {
  var editId = document.getElementById('pwEditId').value;
  var title = document.getElementById('pwTitle').value.trim();
  var desc = document.getElementById('pwDesc').value.trim();
  var examId = document.getElementById('pwExamSelect').value;
  var selectedSecs = [];
  document.querySelectorAll('.pw-sec-check:checked').forEach(function(el) { selectedSecs.push(el.value); });
  var selectedPrereqs = [];
  document.querySelectorAll('.pw-prereq-check:checked').forEach(function(el) { selectedPrereqs.push(el.value); });

  if (!title) return showToast('Please enter a pathway title', 'error');

  backendBridge.call('saveTrainingPathway', [{
    id: editId || ('pw_' + Date.now()),
    title: title,
    description: desc,
    sections: selectedSecs,
    prerequisites: selectedPrereqs,
    examId: examId
  }]).then(function(allPw) {
    window.hubState.pathways = allPw;
    closePathwayModal();
    loadPathwaysView();
    renderAdminPathwaysList();
    showToast('Training pathway saved successfully!', 'success');
  }).catch(function(err) {
    showToast('Failed to save pathway: ' + (err.message || err), 'error');
  });
}

function promptDeletePathway(pwId, encodedTitle) {
  pendingDeleteInfo = { type: 'pathway', id: pwId };
  document.getElementById('deleteConfirmMessage').innerHTML = 'Are you sure you want to delete pathway <strong class="text-rose-300">"' + escapeHtml(decodeURIComponent(encodedTitle)) + '"</strong>?';
  document.getElementById('deleteConfirmModal').classList.remove('hidden');
}

/* ========================================================================= */
/* 12. ASSESSMENTS GOVERNANCE & LEARNER EXAMS                                */
/* ========================================================================= */
function renderAdminExamsList() {
  var container = document.getElementById('adminExamsList');
  if (!container) return;
  var exams = window.hubState.exams || [];
  var pathways = window.hubState.pathways || [];
  if (!exams.length) {
    container.innerHTML = '<div class="col-span-full p-4 bg-[#081426] rounded-xl text-slate-300 text-xs italic">No assessments created.</div>';
    return;
  }
  container.innerHTML = exams.map(function(exam) {
    var pw = pathways.find(function(p) { return p.id === exam.pathwayId; });
    return '<div class="p-3.5 bg-[#081426] rounded-xl border border-[#1e3f66] space-y-2 flex flex-col justify-between">' +
      '<div class="space-y-1">' +
        '<div class="flex justify-between items-start gap-1">' +
          '<h4 class="font-bold text-xs text-white">' + escapeHtml(exam.title) + '</h4>' +
          '<span class="text-[9px] bg-emerald-950 text-emerald-300 border border-emerald-500/40 px-1.5 py-0.5 rounded font-mono">' + (exam.passingScore || 85) + '% Pass</span>' +
        '</div>' +
        '<div class="text-[10px] text-cyan-400 font-tech">Pathway: ' + escapeHtml(pw ? pw.title : (exam.pathwayId || 'Standalone')) + '</div>' +
        '<p class="text-[10px] text-slate-300">' + (exam.questions ? exam.questions.length : 0) + ' Questions</p>' +
      '</div>' +
      '<div class="flex justify-end gap-1.5 pt-2 border-t border-[#1e3f66]">' +
        '<button onclick="openExamBuilder(\'edit\', \'' + exam.id + '\')" class="px-2.5 py-1 bg-[#112542] hover:bg-[#18355c] text-cyan-300 rounded text-[11px] font-semibold flex items-center gap-1"><i data-lucide="pencil" class="w-3 h-3"></i> Edit</button>' +
        '<button onclick="promptDeleteExam(\'' + exam.id + '\', \'' + encodeURIComponent(exam.title) + '\')" class="px-2.5 py-1 bg-rose-950/50 hover:bg-rose-900 text-rose-300 rounded text-[11px] font-semibold flex items-center gap-1"><i data-lucide="trash-2" class="w-3 h-3"></i> Delete</button>' +
      '</div></div>';
  }).join('');
  if (window.lucide) lucide.createIcons();
}

function openExamBuilder(mode, examId) {
  var sel = document.getElementById('ebPathwaySelect');
  sel.innerHTML = '<option value="">None / Standalone Assessment</option>' + (window.hubState.pathways || []).map(function(p) {
    return '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.title) + '</option>';
  }).join('');

  document.getElementById('ebQuestionsContainer').innerHTML = '';
  if (mode === 'edit' && examId) {
    var existing = (window.hubState.exams || []).find(function(e) { return e.id === examId; });
    if (existing) {
      document.getElementById('ebEditExamId').value = examId;
      document.getElementById('ebExamTitle').value = existing.title || '';
      document.getElementById('ebPathwaySelect').value = existing.pathwayId || '';
      document.getElementById('ebPassingScore').value = existing.passingScore || 85;
      if (document.getElementById('ebTimeLimitMinutes')) document.getElementById('ebTimeLimitMinutes').value = existing.timeLimitMinutes || 0;
      if (document.getElementById('ebMaxAttempts')) document.getElementById('ebMaxAttempts').value = existing.maxAttempts || 0;
      if (document.getElementById('ebCooldownHours')) document.getElementById('ebCooldownHours').value = existing.cooldownHours || 0;
      if (document.getElementById('ebShuffleQuestions')) document.getElementById('ebShuffleQuestions').checked = Boolean(existing.shuffleQuestions);
      if (document.getElementById('ebShuffleOptions')) document.getElementById('ebShuffleOptions').checked = Boolean(existing.shuffleOptions);
      document.getElementById('examBuilderHeader').innerText = 'Edit Assessment';
      (existing.questions || []).forEach(function(q) { addExamBuilderQuestion(q.q, q.options || [], q.correct || 0, q.remediationSection || ''); });
    }
  } else {
    document.getElementById('ebEditExamId').value = '';
    document.getElementById('ebExamTitle').value = '';
    document.getElementById('ebPassingScore').value = 85;
    if (document.getElementById('ebTimeLimitMinutes')) document.getElementById('ebTimeLimitMinutes').value = 0;
    if (document.getElementById('ebMaxAttempts')) document.getElementById('ebMaxAttempts').value = 0;
    if (document.getElementById('ebCooldownHours')) document.getElementById('ebCooldownHours').value = 0;
    if (document.getElementById('ebShuffleQuestions')) document.getElementById('ebShuffleQuestions').checked = false;
    if (document.getElementById('ebShuffleOptions')) document.getElementById('ebShuffleOptions').checked = false;
    document.getElementById('ebPathwaySelect').value = '';
    document.getElementById('examBuilderHeader').innerText = 'Create Assessment';
    addExamBuilderQuestion();
  }
  document.getElementById('examBuilderModal').classList.remove('hidden');
  if (window.lucide) lucide.createIcons();
}

function closeExamBuilder() {
  document.getElementById('examBuilderModal').classList.add('hidden');
}

function addExamBuilderQuestion(qText, optionsArray, correctIndex, remediationSection) {
  var c = document.getElementById('ebQuestionsContainer');
  var displayNum = c.children.length + 1;
  var qUid = ++_ebQuestionCounter;
  var opts = optionsArray && optionsArray.length ? optionsArray : ['', '', '', ''];
  var correct = (typeof correctIndex === 'number') ? correctIndex : 0;
  var div = document.createElement('div');
  div.className = "p-3.5 bg-[#081426] rounded-xl border border-[#1e3f66] space-y-2.5 eb-question-block";

  var optionsHtml = ['A', 'B', 'C', 'D'].map(function(letter, optIdx) {
    var isChecked = (optIdx === correct) ? 'checked' : '';
    return '<div class="flex items-center gap-2">' +
      '<label class="flex items-center gap-1.5 cursor-pointer text-slate-300 font-tech font-bold text-[10px] shrink-0">' +
      '<input type="radio" name="eb_correct_' + qUid + '" value="' + optIdx + '" ' + isChecked + ' class="accent-cyan-500"><span>' + letter + '</span></label>' +
      '<input type="text" placeholder="Option ' + letter + ' text..." class="w-full input-field p-1.5 rounded text-xs eb-opt" value="' + escapeHtml(opts[optIdx] || '') + '">' +
      '</div>';
  }).join('');

  div.innerHTML =
    '<div class="flex justify-between items-center text-[10px] text-slate-300 font-semibold border-b border-[#1e3f66] pb-1.5">' +
    '<span class="font-tech text-cyan-400 uppercase font-bold">Question ' + displayNum + '</span>' +
    '<button onclick="this.closest(\'.eb-question-block\').remove()" class="text-rose-400 hover:underline flex items-center gap-1"><i data-lucide="trash-2" class="w-3 h-3"></i> Remove</button>' +
    '</div>' +
    '<div><label class="text-[10px] text-slate-300 font-semibold">Question Prompt</label><textarea placeholder="Enter clinical question prompt..." class="w-full input-field p-2 rounded text-xs eb-q mt-0.5 h-16">' + escapeHtml(qText || '') + '</textarea></div>' +
    '<div class="space-y-1.5"><div class="text-[10px] text-slate-300 font-semibold flex items-center justify-between"><span>Multiple Choice Options</span><span class="text-[9px] text-emerald-400 font-tech">Select radio button for correct answer</span></div>' + optionsHtml + '</div>' +
    '<div><label class="text-[10px] text-slate-300 font-semibold">Remediation SOP Section (Optional — shown if missed)</label><input type="text" placeholder="e.g., eGFR Screening & Metformin Holds" class="w-full input-field p-1.5 rounded text-xs eb-rem mt-0.5" value="' + escapeHtml(remediationSection || '') + '"></div>';

  c.appendChild(div);
  if (window.lucide) lucide.createIcons();
}

function saveExamSubmit() {
  var title = document.getElementById('ebExamTitle').value.trim();
  var pwId = document.getElementById('ebPathwaySelect').value;
  var passing = parseInt(document.getElementById('ebPassingScore').value, 10) || 85;
  var timeLimitMinutes = parseInt((document.getElementById('ebTimeLimitMinutes') || {}).value, 10) || 0;
  var maxAttempts = parseInt((document.getElementById('ebMaxAttempts') || {}).value, 10) || 0;
  var cooldownHours = parseInt((document.getElementById('ebCooldownHours') || {}).value, 10) || 0;
  var shuffleQuestions = Boolean((document.getElementById('ebShuffleQuestions') || {}).checked);
  var shuffleOptions = Boolean((document.getElementById('ebShuffleOptions') || {}).checked);
  var editId = document.getElementById('ebEditExamId').value;
  var container = document.getElementById('ebQuestionsContainer');
  var questions = [];

  for (var i = 0; i < container.children.length; i++) {
    var card = container.children[i];
    var qText = card.querySelector('.eb-q').value.trim();
    var optInputs = card.querySelectorAll('.eb-opt');
    var options = [];
    for (var j = 0; j < optInputs.length; j++) {
      var val = optInputs[j].value.trim();
      if (val) options.push(val);
    }
    var radioSelected = card.querySelector('input[type="radio"]:checked');
    var correctIdx = radioSelected ? parseInt(radioSelected.value, 10) : 0;
    var remInput = card.querySelector('.eb-rem');
    var remediationSection = remInput ? remInput.value.trim() : '';
    if (qText && options.length >= 2) {
      questions.push({
        q: qText,
        options: options,
        correct: (correctIdx < options.length) ? correctIdx : 0,
        remediationSection: remediationSection
      });
    }
  }

  if (!title) return showToast('Please enter an assessment title', 'error');
  if (!questions.length) return showToast('Add at least one question with at least two options', 'error');

  backendBridge.call('saveExam', [{
    id: editId || ('exam_' + Date.now()),
    title: title,
    pathwayId: pwId,
    passingScore: passing,
    timeLimitMinutes: timeLimitMinutes,
    maxAttempts: maxAttempts,
    cooldownHours: cooldownHours,
    shuffleQuestions: shuffleQuestions,
    shuffleOptions: shuffleOptions,
    questions: questions
  }]).then(function(updatedExams) {
    window.hubState.exams = updatedExams;
    closeExamBuilder();
    renderAdminExamsList();
    loadUserAssignedExams();
    showToast('Assessment saved!', 'success');
  }).catch(function(err) {
    showToast('Failed to save assessment: ' + (err.message || err), 'error');
  });
}

function promptDeleteExam(examId, encodedTitle) {
  pendingDeleteInfo = { type: 'exam', id: examId };
  document.getElementById('deleteConfirmMessage').innerHTML = 'Are you sure you want to delete assessment <strong class="text-rose-300">"' + escapeHtml(decodeURIComponent(encodedTitle)) + '"</strong>?';
  document.getElementById('deleteConfirmModal').classList.remove('hidden');
}

function loadUserAssignedExams() {
  backendBridge.call('getUserAssignedExams').then(function(assignedList) {
    var container = document.getElementById('userAssignedExamsGrid');
    if (!container) return;
    if (!assignedList || !assignedList.length) {
      container.innerHTML = '<div class="col-span-full p-8 text-center text-xs text-slate-300 italic">No assessments currently assigned to your enrolled pathways.</div>';
      return;
    }
    container.innerHTML = assignedList.map(function(item) {
      var exam = item.exam;
      var isLocked = item.unlocked === false || Boolean(item.attemptsExhausted) || Boolean(item.cooldownUntil);
      var statusColor = isLocked ? 'bg-amber-950 text-amber-300 border-amber-500/40' : ((item.status === 'Passed') ? 'bg-emerald-950 text-emerald-300 border-emerald-500/40' : (item.status === 'Retake Required' ? 'bg-rose-950 text-rose-300 border-rose-500/40' : 'bg-cyan-950 text-cyan-300 border-cyan-500/40'));
      return '<div class="glass-card p-5 rounded-2xl space-y-4 border border-[#1e3f66] flex flex-col justify-between ' + (isLocked ? 'opacity-75' : '') + '">' +
        '<div class="space-y-2">' +
          '<div class="flex justify-between items-start gap-2"><h3 class="font-bold text-sm text-white">' + escapeHtml(exam.title) + '</h3><span class="text-[10px] font-mono px-2 py-0.5 rounded border shrink-0 ' + statusColor + '">' + escapeHtml(item.status) + '</span></div>' +
          '<div class="text-[11px] text-cyan-400 font-tech">Pathway: ' + escapeHtml(item.pathway.title) + '</div>' +
          (item.unlocked === false ? '<div class="text-[11px] text-amber-300 font-mono flex items-center gap-1"><i data-lucide="lock" class="w-3.5 h-3.5"></i> Locked: Complete ' + escapeHtml(item.missingPrerequisites.join(', ')) + '</div>' : '') +
          (item.cooldownUntil ? '<div class="text-[11px] text-amber-300 font-mono">Cooldown active until ' + escapeHtml(new Date(item.cooldownUntil).toLocaleString()) + '</div>' : '') +
          '<p class="text-xs text-slate-300">' + (exam.questions ? exam.questions.length : 0) + ' Questions | Pass: ' + (exam.passingScore || 85) + '%' + (exam.timeLimitMinutes ? (' | ' + exam.timeLimitMinutes + ' min') : '') + '</p>' +
          (item.latestScore !== null ? '<div class="text-xs font-mono text-slate-200">Previous Score: <strong class="' + (item.passed ? 'text-emerald-400' : 'text-rose-400') + '">' + escapeHtml(item.latestScore) + '</strong></div>' : '') +
        '</div>' +
        '<button onclick="' + (isLocked ? 'showToast(\'Assessment is currently locked\', \'error\')' : 'launchExamModal(\'' + escapeHtml(exam.id) + '\', \'' + escapeHtml(item.pathway.id) + '\')') + '" ' + (isLocked ? 'disabled' : '') + ' class="w-full py-2.5 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs rounded-xl shadow flex items-center justify-center gap-1.5 transition"><i data-lucide="' + (isLocked ? 'lock' : 'play') + '" class="w-3.5 h-3.5"></i> ' + (item.status === 'Passed' ? 'Review / Retake Assessment' : 'Launch Assessment') + '</button></div>';
    }).join('');
    if (window.lucide) lucide.createIcons();
  }).catch(function(err) {
    showToast('Failed to load assessments: ' + (err.message || err), 'error');
  });
}

var _activeExamTimerId = null;

function _shuffleIdxArray(len) {
  var arr = [];
  for (var i = 0; i < len; i++) arr.push(i);
  for (var j = arr.length - 1; j > 0; j--) {
    var k = Math.floor(Math.random() * (j + 1));
    var tmp = arr[j]; arr[j] = arr[k]; arr[k] = tmp;
  }
  return arr;
}

function launchExamModal(examId, pathwayId) {
  var exam = (window.hubState.exams || []).find(function(e) { return e.id === examId; });
  if (!exam) return showToast('Exam not found', 'error');
  if (_activeExamTimerId) { clearInterval(_activeExamTimerId); _activeExamTimerId = null; }

  var origQuestions = exam.questions || [];
  var questionOrder = exam.shuffleQuestions ? _shuffleIdxArray(origQuestions.length) : origQuestions.map(function(_, i) { return i; });
  var optionMaps = questionOrder.map(function(origIdx) {
    var opts = (origQuestions[origIdx] && origQuestions[origIdx].options) || [];
    return exam.shuffleOptions ? _shuffleIdxArray(opts.length) : opts.map(function(_, i) { return i; });
  });

  currentExam = { exam: exam, pathwayId: pathwayId, questionOrder: questionOrder, optionMaps: optionMaps };
  document.getElementById('modalExamTitle').innerText = exam.title;
  document.getElementById('modalExamSubtitle').innerText = 'Passing Threshold: ' + (exam.passingScore || 85) + '% | ' + origQuestions.length + ' Questions';

  var timerBadge = document.getElementById('modalExamTimerBadge');
  if (timerBadge) {
    if (Number(exam.timeLimitMinutes || 0) > 0) {
      var remainingSec = Number(exam.timeLimitMinutes) * 60;
      timerBadge.classList.remove('hidden');
      var updateTimer = function() {
        var m = Math.floor(remainingSec / 60);
        var s = remainingSec % 60;
        timerBadge.textContent = (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
        if (remainingSec <= 0) {
          clearInterval(_activeExamTimerId);
          _activeExamTimerId = null;
          showToast('Time limit reached — submitting assessment.', 'info');
          submitActiveExamAnswers(true);
        }
        remainingSec--;
      };
      updateTimer();
      _activeExamTimerId = setInterval(updateTimer, 1000);
    } else {
      timerBadge.classList.add('hidden');
    }
  }

  var container = document.getElementById('modalExamQuestions');
  container.classList.remove('hidden');
  document.getElementById('btnSubmitExam').classList.remove('hidden');
  document.getElementById('modalExamResultCard').classList.add('hidden');

  container.innerHTML = questionOrder.map(function(origQIdx, displayIdx) {
    var q = origQuestions[origQIdx];
    var optMap = optionMaps[displayIdx];
    return '<div class="p-3.5 bg-[#081426] rounded-xl border border-[#1e3f66] space-y-2.5">' +
      '<div class="font-bold text-xs text-white">' + (displayIdx + 1) + '. ' + escapeHtml(q.q) + '</div>' +
      '<div class="space-y-1.5">' + optMap.map(function(origOptIdx, displayOptIdx) {
        return '<label class="flex items-center gap-2 p-2 rounded-lg bg-[#0f213b] hover:bg-[#112542] cursor-pointer text-xs text-slate-200 border border-[#1e3f66]"><input type="radio" name="modal_q_' + displayIdx + '" value="' + displayOptIdx + '" class="accent-cyan-500"><span>' + escapeHtml((q.options || [])[origOptIdx]) + '</span></label>';
      }).join('') + '</div></div>';
  }).join('');

  document.getElementById('examModal').classList.remove('hidden');
  if (window.lucide) lucide.createIcons();
}

function closeExamModal() {
  if (_activeExamTimerId) { clearInterval(_activeExamTimerId); _activeExamTimerId = null; }
  document.getElementById('examModal').classList.add('hidden');
}

function submitActiveExamAnswers(forceTimeout) {
  if (!currentExam || !currentExam.exam) return;
  var exam = currentExam.exam;
  var questions = exam.questions || [];
  var selectedAnswers = [];

  for (var i = 0; i < questions.length; i++) {
    var sel = document.querySelector('input[name="modal_q_' + i + '"]:checked');
    if (!sel) {
      if (forceTimeout) selectedAnswers.push(0);
      else return showToast('Please answer all questions before submitting', 'error');
    } else {
      selectedAnswers.push(parseInt(sel.value, 10));
    }
  }

  if (_activeExamTimerId) { clearInterval(_activeExamTimerId); _activeExamTimerId = null; }
  var submitBtn = document.getElementById('btnSubmitExam');
  if (submitBtn) submitBtn.disabled = true;

  var meta = { questionOrder: currentExam.questionOrder, optionMaps: currentExam.optionMaps };
  backendBridge.call('submitExamResult', [currentExam.pathwayId, exam.id, selectedAnswers, meta]).then(function(record) {
    var score = (record && typeof record.numericScore === 'number') ? record.numericScore : 0;
    var passed = Boolean(record && record.passed);
    var missed = (record && Array.isArray(record.missedQuestions)) ? record.missedQuestions : [];
    document.getElementById('modalExamQuestions').classList.add('hidden');
    if (submitBtn) {
      submitBtn.classList.add('hidden');
      submitBtn.disabled = false;
    }
    var resultCard = document.getElementById('modalExamResultCard');
    resultCard.classList.remove('hidden');
    resultCard.className = "p-5 rounded-2xl space-y-3 " + (passed ? "bg-emerald-950/50 border border-emerald-500/50" : "bg-rose-950/50 border border-rose-500/50");
    var certHtml = record && record.certificateId
      ? '<div class="inline-block px-3 py-1 rounded-lg bg-cyan-950 text-cyan-300 border border-cyan-500/40 font-mono text-[11px]">Certificate ID: ' + escapeHtml(record.certificateId) + '</div>'
      : '';
    var remHtml = missed.filter(function(m) { return m.remediationSection; }).length
      ? '<div class="text-left p-3 rounded-xl bg-[#081426] border border-[#1e3f66] space-y-1.5"><div class="text-[11px] font-bold text-amber-300">Recommended SOP Sections to Review:</div>' +
          missed.filter(function(m) { return m.remediationSection; }).map(function(m) {
            return '<button type="button" onclick="closeExamModal(); switchMainView(\'knowledge\'); loadSectionData(\'' + escapeHtml(m.remediationSection) + '\');" class="block text-left text-xs text-cyan-300 hover:underline">&rarr; ' + escapeHtml(m.remediationSection) + '</button>';
          }).join('') +
        '</div>'
      : '';
    resultCard.innerHTML =
      '<div class="text-center space-y-2"><div class="text-lg font-bold ' + (passed ? 'text-emerald-300' : 'text-rose-300') + '">' + (passed ? 'Clinical Accreditation Passed!' : 'Retake Required') + '</div>' +
      '<div class="font-mono text-2xl font-bold text-white">' + score + '%</div>' + certHtml +
      '<p class="text-xs text-slate-200">' + (passed ? 'Congratulations! Your accredited completion & certificate have been logged to Cloud Firestore.' : 'Minimum passing threshold was not met. Please review the SOP directives and retake.') + '</p>' +
      remHtml +
      (passed ? '<div><button type="button" onclick="closeExamModal(); switchMainView(\'credentials\');" class="mt-2 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs">View Printable Certificate</button></div>' : '') +
      '</div>';
    loadUserAssignedExams();
    if (window.lucide) lucide.createIcons();
  }).catch(function(err) {
    if (submitBtn) submitBtn.disabled = false;
    showToast('Failed to grade assessment: ' + (err.message || err), 'error');
  });
}

/* ========================================================================= */
/* 13. NATIVE IN-BROWSER SCREEN RECORDER, TIMELINE SPLICER & GCS STREAMING    */
/* ========================================================================= */
function populateRecorderSectionSelect() {
  var sel = document.getElementById('recSectionSelect');
  if (!sel) return;
  var tree = window.hubState.taxonomy || {};
  var allSecs = [];
  Object.keys(tree).forEach(function(k) {
    if (k === '_domainOrder') return;
    var v = tree[k];
    if (Array.isArray(v)) allSecs = allSecs.concat(v);
    else if (v && typeof v === 'object') {
      Object.keys(v).forEach(function(sk) {
        if (Array.isArray(v[sk])) allSecs = allSecs.concat(v[sk]);
      });
    }
  });
  sel.innerHTML = '<option value="">Select Target Module...</option>' + Array.from(new Set(allSecs)).map(function(s) {
    return '<option value="' + escapeHtml(s) + '" ' + (currentSection === s ? 'selected' : '') + '>' + escapeHtml(s) + '</option>';
  }).join('');
}

function autoLoadSectionScript(secName) {
  if (!secName) return;
  backendBridge.call('getHubData', [secName]).then(function(secData) {
    if (!secData) return;
    var scriptBox = document.getElementById('recAiScript');
    if (scriptBox && !scriptBox.value.trim()) {
      scriptBox.value = (secData.textSections || []).map(function(s, idx) {
        return "Step " + (idx + 1) + ": " + s.title + ". " + s.content.replace(/\n/g, ' ') + " [pause 4s]";
      }).join("\n");
    }
  });
}

function generateScriptFromActiveSop() {
  var targetSec = document.getElementById('recSectionSelect').value || currentSection;
  if (!targetSec) return showToast("Select a Target Knowledge Section first", "error");
  showToast("Drafting narration script with Gemini...", "info");
  backendBridge.call('getHubData', [targetSec]).then(function(secData) {
    var rawDirectives = (secData.textSections || []).map(function(s) { return s.title + ": " + s.content; }).join("\n");
    backendBridge.call('generateScriptWithGemini', [targetSec, rawDirectives]).then(function(geminiScript) {
      document.getElementById('recAiScript').value = geminiScript;
      showToast("Gemini narration script drafted!", "success");
    }).catch(function(err) {
      showToast("Script generation error: " + (err.message || err), "error");
    });
  }).catch(function(err) {
    showToast("Failed to load section for script: " + (err.message || err), "error");
  });
}

function previewAiVoiceover() {
  var text = document.getElementById('recAiScript').value.trim();
  var voice = document.getElementById('recGoogleVoiceSelect').value;
  if (!text) return showToast("Enter script text first", "error");
  showToast("Synthesizing Google Cloud AI voice...", "info");
  backendBridge.call('synthesizeGoogleAiVoice', [text, voice]).then(function(dataUri) {
    var audio = new Audio(dataUri);
    audio.play().catch(function() {});
  }).catch(function(err) {
    showToast("TTS notice: " + (err.message || err), "error");
  });
}

async function startNativeScreenCapture() {
  try {
    nativeRecordedChunks = [];
    nativeCaptureStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 30 },
      audio: true
    });

    var tracks = [].concat(nativeCaptureStream.getVideoTracks(), nativeCaptureStream.getAudioTracks());

    var includeMic = document.getElementById('recIncludeMicCheck') && document.getElementById('recIncludeMicCheck').checked;
    if (includeMic) {
      try {
        nativeMicStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        nativeMicStream.getAudioTracks().forEach(function(t) { tracks.push(t); });
      } catch (micErr) {
        console.warn("Mic capture skipped:", micErr);
      }
    }

    var combinedStream = new MediaStream(tracks);
    var videoEl = document.getElementById('recVideoPreview');
    var placeholder = document.getElementById('recEmptyPlaceholder');

    placeholder.classList.add('hidden');
    videoEl.classList.remove('hidden');
    videoEl.muted = true;
    videoEl.srcObject = combinedStream;
    videoEl.play().catch(function() {});

    nativeMediaRecorder = new MediaRecorder(combinedStream, { mimeType: 'video/webm' });
    nativeMediaRecorder.ondataavailable = function(e) {
      if (e.data && e.data.size > 0) nativeRecordedChunks.push(e.data);
    };

    nativeMediaRecorder.onstop = function() {
      clearInterval(nativeRecTimerInterval);
      var liveDot = document.getElementById('recLiveDot');
      if (liveDot) liveDot.className = "w-2.5 h-2.5 rounded-full bg-slate-500";

      var finalBlob = new Blob(nativeRecordedChunks, { type: 'video/webm' });
      var blobUrl = URL.createObjectURL(finalBlob);

      videoEl.srcObject = null;
      videoEl.muted = false;

      var title = document.getElementById('recVideoTitle').value.trim() || "Clinical Screen Walkthrough";
      recordedMediaBlob = { url: blobUrl, file: finalBlob, title: title + ".webm" };
      originalMediaBlob = Object.assign({}, recordedMediaBlob);
      spliceSegments = [];
      renderSpliceSegmentList();
      setupMediaPreview(blobUrl, recordedMediaBlob.title + " (" + (finalBlob.size / (1024 * 1024)).toFixed(1) + " MB)", "Recording Ready");
      showToast("Screen capture finished and loaded into preview!", "success");
    };

    /* Handle user clicking Chrome's native "Stop sharing" floating bar */
    nativeCaptureStream.getVideoTracks()[0].onended = function() {
      stopNativeScreenCapture();
    };

    nativeMediaRecorder.start(250);

    document.getElementById('btnStartNativeRec').disabled = true;
    document.getElementById('btnStopNativeRec').disabled = false;
    var liveDot = document.getElementById('recLiveDot');
    if (liveDot) liveDot.className = "w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping";

    nativeRecSeconds = 0;
    document.getElementById('recTimerLabel').innerText = "00:00";
    nativeRecTimerInterval = setInterval(function() {
      nativeRecSeconds++;
      var m = Math.floor(nativeRecSeconds / 60);
      var s = nativeRecSeconds % 60;
      document.getElementById('recTimerLabel').innerText = String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    }, 1000);

    showToast("Screen capture started! Perform your clinical workflow.", "info");
  } catch (err) {
    showToast("Screen capture cancelled or unavailable: " + err.message, "error");
  }
}

function stopNativeScreenCapture() {
  if (nativeMediaRecorder && nativeMediaRecorder.state !== 'inactive') {
    nativeMediaRecorder.stop();
  }
  if (nativeCaptureStream) {
    nativeCaptureStream.getTracks().forEach(function(t) { t.stop(); });
    nativeCaptureStream = null;
  }
  if (nativeMicStream) {
    nativeMicStream.getTracks().forEach(function(t) { t.stop(); });
    nativeMicStream = null;
  }
  document.getElementById('btnStartNativeRec').disabled = false;
  document.getElementById('btnStopNativeRec').disabled = true;
}

function setupMediaPreview(sourceUrl, filename, statusLabel) {
  var videoEl = document.getElementById('recVideoPreview');
  var placeholder = document.getElementById('recEmptyPlaceholder');
  var saveBtn = document.getElementById('btnSaveRecToSection');
  var statusBadge = document.getElementById('recStatusBadge');
  var fileInfo = document.getElementById('recFileSizeInfo');
  var cutPanel = document.getElementById('cutSplicePanel');
  var downloadBtn = document.getElementById('btnDownloadMedia');

  placeholder.classList.add('hidden');
  saveBtn.disabled = false;
  videoEl.src = sourceUrl;
  videoEl.classList.remove('hidden');
  if (downloadBtn) downloadBtn.disabled = false;
  if (cutPanel) cutPanel.classList.remove('hidden');

  videoEl.onloadedmetadata = function() {
    var duration = videoEl.duration || 0;
    document.getElementById('trimStartInput').value = "0.0";
    document.getElementById('trimEndInput').value = isFinite(duration) ? duration.toFixed(1) : "0.0";
    updatePlaybackTimecode();
  };
  videoEl.ontimeupdate = updatePlaybackTimecode;

  statusBadge.innerText = statusLabel || 'Media Loaded';
  statusBadge.className = 'text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/40';
  fileInfo.innerText = filename || 'Clinical Walkthrough Video';
}

function handleDirectVideoUpload(e) {
  var file = e.target.files && e.target.files[0];
  if (!file) return;
  var url = URL.createObjectURL(file);
  recordedMediaBlob = { url: url, file: file, title: file.name };
  originalMediaBlob = Object.assign({}, recordedMediaBlob);
  spliceSegments = [];
  renderSpliceSegmentList();
  setupMediaPreview(url, file.name + ' (' + (file.size / (1024 * 1024)).toFixed(1) + ' MB)', 'Uploaded Video Ready');
}

function updatePlaybackTimecode() {
  var videoEl = document.getElementById('recVideoPreview');
  var timeDisplay = document.getElementById('videoPlaybackTime');
  if (!videoEl || !timeDisplay) return;
  timeDisplay.innerText = formatSeconds(videoEl.currentTime || 0) + ' / ' + formatSeconds(isFinite(videoEl.duration) ? videoEl.duration : 0);
}

function formatSeconds(sec) {
  sec = Math.max(0, sec);
  var m = Math.floor(sec / 60);
  var s = (sec % 60).toFixed(1);
  return String(m).padStart(2, '0') + ':' + (s < 10 ? '0' : '') + s;
}

function markCurrentTimeToIn() {
  var v = document.getElementById('recVideoPreview');
  if (v) document.getElementById('trimStartInput').value = (v.currentTime || 0).toFixed(1);
}

function markCurrentTimeToOut() {
  var v = document.getElementById('recVideoPreview');
  if (v) document.getElementById('trimEndInput').value = (v.currentTime || 0).toFixed(1);
}

function addSpliceSegment() {
  var v = document.getElementById('recVideoPreview');
  var dur = (v && isFinite(v.duration)) ? v.duration : 9999;
  var start = parseFloat(document.getElementById('trimStartInput').value) || 0;
  var end = parseFloat(document.getElementById('trimEndInput').value) || 0;
  if (start >= end) return showToast("End mark must exceed Start mark", "error");
  spliceSegments.push({ start: start, end: Math.min(end, dur) });
  spliceSegments.sort(function(a, b) { return a.start - b.start; });
  renderSpliceSegmentList();
}

function removeSpliceSegment(idx) {
  spliceSegments.splice(idx, 1);
  renderSpliceSegmentList();
}

function renderSpliceSegmentList() {
  var l = document.getElementById('spliceSegmentList');
  if (!l) return;
  if (!spliceSegments.length) {
    l.innerHTML = '<span class="text-slate-400 italic text-[11px]">No segments queued.</span>';
    return;
  }
  l.innerHTML = spliceSegments.map(function(s, idx) {
    return '<div class="flex items-center gap-1.5 bg-[#112542] border border-[#1e3f66] px-2 py-1 rounded text-amber-300 font-mono text-[11px]">' +
      '<span>Seg ' + (idx + 1) + ': ' + formatSeconds(s.start) + ' → ' + formatSeconds(s.end) + '</span>' +
      '<button onclick="removeSpliceSegment(' + idx + ')" class="text-rose-400"><i data-lucide="x" class="w-3 h-3"></i></button></div>';
  }).join('');
  if (window.lucide) lucide.createIcons();
}

async function runExecuteCutAndSplice() {
  if (!recordedMediaBlob || !recordedMediaBlob.url) return showToast("No active media to splice", "error");
  var v = document.getElementById('recVideoPreview');
  var segs = spliceSegments.slice();
  if (!segs.length) {
    var s = parseFloat(document.getElementById('trimStartInput').value) || 0;
    var e = parseFloat(document.getElementById('trimEndInput').value) || (v ? v.duration : 0);
    if (s >= e) return showToast("Set valid In/Out points", "error");
    segs.push({ start: s, end: e });
  }

  showToast("Splicing retained segments...", "info");
  try {
    var hiddenVid = document.createElement('video');
    hiddenVid.src = recordedMediaBlob.url;
    await new Promise(function(res, rej) { hiddenVid.onloadedmetadata = res; hiddenVid.onerror = rej; });

    var canvas = document.createElement('canvas');
    canvas.width = hiddenVid.videoWidth || 1280;
    canvas.height = hiddenVid.videoHeight || 720;
    var ctx = canvas.getContext('2d');

    var stream = canvas.captureStream(30);
    var rec = new MediaRecorder(stream, { mimeType: "video/webm" });
    var splChunks = [];
    rec.ondataavailable = function(e) { if (e.data.size > 0) splChunks.push(e.data); };
    rec.start(250);

    var painting = true;
    function paint() { if (painting) { ctx.drawImage(hiddenVid, 0, 0, canvas.width, canvas.height); requestAnimationFrame(paint); } }
    paint();

    for (var i = 0; i < segs.length; i++) {
      hiddenVid.currentTime = segs[i].start;
      await new Promise(function(r) { hiddenVid.onseeked = r; });
      await hiddenVid.play();
      await new Promise(function(resolve) {
        function check() {
          if (hiddenVid.currentTime >= segs[i].end || hiddenVid.ended) {
            hiddenVid.pause();
            hiddenVid.removeEventListener('timeupdate', check);
            resolve();
          }
        }
        hiddenVid.addEventListener('timeupdate', check);
      });
    }

    painting = false;
    rec.stop();
    var finalBlob = await new Promise(function(r) { rec.onstop = function() { r(new Blob(splChunks, { type: "video/webm" })); }; });
    var newUrl = URL.createObjectURL(finalBlob);
    recordedMediaBlob = { url: newUrl, file: finalBlob, title: (recordedMediaBlob.title || "Clip") + "_spliced.webm" };
    setupMediaPreview(newUrl, recordedMediaBlob.title, 'Spliced Video Ready');
    document.getElementById('btnRevertSplice').disabled = false;
    showToast("Video spliced successfully!", "success");
  } catch (err) {
    showToast("Splice error: " + err.message, "error");
  }
}

function revertToOriginalVideo() {
  if (!originalMediaBlob) return;
  recordedMediaBlob = Object.assign({}, originalMediaBlob);
  spliceSegments = [];
  renderSpliceSegmentList();
  setupMediaPreview(originalMediaBlob.url, originalMediaBlob.title, 'Reverted');
  document.getElementById('btnRevertSplice').disabled = true;
}

function downloadCurrentMedia() {
  if (!recordedMediaBlob || !recordedMediaBlob.url) return;
  var a = document.createElement('a');
  a.href = recordedMediaBlob.url;
  var rawName = (recordedMediaBlob.title || "walkthrough").replace(/\s+/g, '_');
  a.download = /\.(webm|mp4|mov|mkv)$/i.test(rawName) ? rawName : (rawName + ".webm");
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

async function saveRecordedVideoToSection() {
  var targetSec = document.getElementById('recSectionSelect').value;
  var title = document.getElementById('recVideoTitle').value.trim() || "Clinical Walkthrough Video";
  var saveBtn = document.getElementById('btnSaveRecToSection');

  if (!targetSec) return showToast("Select a destination knowledge section", "error");
  if (!recordedMediaBlob || !recordedMediaBlob.file) return showToast("No video media loaded", "error");

  saveBtn.disabled = true;
  showToast("Streaming video to Google Cloud Storage...", "info");

  try {
    var extMatch = (recordedMediaBlob.title || '').match(/\.(webm|mp4|mov|mkv)$/i);
    var fileExt = extMatch ? extMatch[0].toLowerCase() : '.webm';
    var safeName = (title + "_" + Date.now()).replace(/[^a-zA-Z0-9_-]/g, "_") + fileExt;
    var gcsResult = await backendBridge.uploadFileToGcs(recordedMediaBlob.file, safeName, 'walkthrough_videos');

    var activeScript = document.getElementById('recAiScript') ? document.getElementById('recAiScript').value.trim() : "";
    var activeSteps = activeScript ? activeScript.split(/\n+/).map(function(s) { return s.trim(); }).filter(function(s) { return s.length > 3; }) : [];

    var secData = await backendBridge.call('getHubData', [targetSec]);
    secData.videos = secData.videos || [];
    secData.videos.push({
      title: title,
      url: gcsResult.url,
      desc: "Recorded in Clinical Media Studio (GCS Stream).",
      script: activeScript,
      steps: activeSteps,
      startTime: 0,
      endTime: 0,
      createdAt: new Date().toISOString()
    });

    await backendBridge.call('saveFullSectionData', [targetSec, secData]);
    showToast("Video uploaded to GCS and attached to " + targetSec + "!", "success");
    switchMainView('knowledge');
    loadSectionData(targetSec);
  } catch (err) {
    console.error("GCS video save error:", err);
    showToast("Upload failed: " + (err.message || err), "error");
  } finally {
    saveBtn.disabled = false;
  }
}

/* Direct Video Upload Inside Section Video Modal */
async function handleVideoModalFileUpload(e) {
  var file = e.target.files && e.target.files[0];
  if (!file) return;
  var statusEl = document.getElementById('veUploadStatus');
  var saveBtn = document.getElementById('btnSaveVideoModal');
  if (statusEl) {
    statusEl.textContent = "Streaming " + file.name + " to Google Cloud Storage...";
    statusEl.classList.remove('hidden');
  }
  if (saveBtn) saveBtn.disabled = true;

  try {
    var gcsResult = await backendBridge.uploadFileToGcs(file, file.name, 'section_videos');
    document.getElementById('veUrlInput').value = gcsResult.url;
    if (!document.getElementById('veTitleInput').value.trim()) {
      document.getElementById('veTitleInput').value = file.name.replace(/\.[^/.]+$/, "");
    }
    if (statusEl) statusEl.textContent = "✓ Uploaded to Google Cloud Storage! Click Save Video below.";
    showToast("Video uploaded to GCS!", "success");
  } catch (err) {
    if (statusEl) statusEl.textContent = "Upload error: " + (err.message || err);
    showToast("Upload error: " + (err.message || err), "error");
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

function openVideoEditorModal(mode, idx) {
  var secData = window.activeSectionData;
  if (!secData) return;
  var vIdxEl = document.getElementById('veVideoIndex');
  var titleEl = document.getElementById('veTitleInput');
  var urlEl = document.getElementById('veUrlInput');
  var descEl = document.getElementById('veDescInput');
  var startEl = document.getElementById('veStartTimeInput');
  var endEl = document.getElementById('veEndTimeInput');
  var statusEl = document.getElementById('veUploadStatus');
  if (statusEl) statusEl.classList.add('hidden');

  if (mode === 'edit' && typeof idx === 'number') {
    var v = secData.videos[idx];
    vIdxEl.value = idx;
    titleEl.value = v.title || '';
    urlEl.value = v.url || '';
    descEl.value = v.desc || '';
    startEl.value = v.startTime || 0;
    endEl.value = v.endTime || 0;
    document.getElementById('veModalHeader').innerText = 'Edit Video Walkthrough';
  } else {
    vIdxEl.value = '';
    titleEl.value = '';
    urlEl.value = '';
    descEl.value = '';
    startEl.value = 0;
    endEl.value = 0;
    document.getElementById('veModalHeader').innerText = 'Add / Upload Walkthrough Video';
  }
  document.getElementById('videoEditorModal').classList.remove('hidden');
}

function closeVideoEditorModal() {
  document.getElementById('videoEditorModal').classList.add('hidden');
}

function saveVideoEditorSubmit() {
  var secData = window.activeSectionData;
  if (!secData || !currentSection) return;
  var idxStr = document.getElementById('veVideoIndex').value;
  var title = document.getElementById('veTitleInput').value.trim();
  var url = document.getElementById('veUrlInput').value.trim();
  var desc = document.getElementById('veDescInput').value.trim();
  var start = parseInt(document.getElementById('veStartTimeInput').value, 10) || 0;
  var end = parseInt(document.getElementById('veEndTimeInput').value, 10) || 0;

  if (!title || !url) return showToast("Title and Video URL are required", "error");
  secData.videos = secData.videos || [];

  var existingV = (idxStr !== '' && secData.videos[parseInt(idxStr, 10)]) ? secData.videos[parseInt(idxStr, 10)] : {};
  var vObj = Object.assign({}, existingV, { title: title, url: url, desc: desc, startTime: start, endTime: end });

  if (idxStr !== '') secData.videos[parseInt(idxStr, 10)] = vObj;
  else secData.videos.push(vObj);

  backendBridge.call('saveFullSectionData', [currentSection, secData]).then(function() {
    closeVideoEditorModal();
    loadSectionData(currentSection);
    showToast("Video saved to section!", "success");
  }).catch(function(err) {
    showToast("Failed to save video: " + (err.message || err), "error");
  });
}

function deleteSectionVideo(idx) {
  var secData = window.activeSectionData;
  if (!secData || !currentSection) return;
  secData.videos.splice(idx, 1);
  backendBridge.call('saveFullSectionData', [currentSection, secData]).then(function() {
    loadSectionData(currentSection);
    showToast("Video removed", "success");
  }).catch(function(err) {
    showToast("Failed to remove video: " + (err.message || err), "error");
  });
}

/* ========================================================================= */
/* 14. MANAGEMENT SUITE, RESTORE POINTS & SYSTEM SETTINGS                    */
/* ========================================================================= */
function loadDashboardView() {
  backendBridge.call('getDashboardData').then(function(dash) {
    var assignments = dash.assignments || [];
    var pathways = dash.pathways || [];
    var users = dash.roles || {};
    var flagged = dash.flaggedUsers || [];

    window.hubState.exams = dash.exams || [];
    window.hubState.pathways = pathways;
    window.hubState.assignments = assignments;
    window.hubState.roles = users;
    window.hubState.dops = dash.dopsEvaluations || [];
    window.hubState.restorePoints = dash.restorePoints || [];
    window.hubState.systemSettings = dash.systemSettings || {};
    window.hubState.simulatorUrl = dash.simulatorUrl || "/simulator";
    window.hubState.cloudRunUrl = dash.cloudRunUrl || "";

    var fPanel = document.getElementById('flaggedUsersPanel');
    var fList = document.getElementById('flaggedUsersList');
    if (fPanel && fList) {
      if (flagged.length > 0) {
        fPanel.classList.remove('hidden');
        fList.innerHTML = flagged.map(function(u) { return '<div>• ' + escapeHtml(u) + ' (2+ assessment failures)</div>'; }).join('');
      } else {
        fPanel.classList.add('hidden');
      }
    }

    if (typeof window.renderFilteredAssignmentsTable === 'function') {
      window.renderFilteredAssignmentsTable();
    }
    if (typeof window.renderFilteredUsersTable === 'function') {
      window.renderFilteredUsersTable();
    }

    var options = pathways.map(function(p) { return '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.title) + '</option>'; }).join('');
    document.getElementById('singlePathwaySelect').innerHTML = options;
    document.getElementById('bulkPathwaySelect').innerHTML = options;

    renderAdminExamsList();
    renderAdminPathwaysList();
    renderDopsTable(window.hubState.dops);
    renderRestorePointsList();
    populateSystemSettingsForm();
    renderPathwaySidebar(assignments, pathways);
  }).catch(function(err) {
    showToast("Failed to load dashboard: " + (err.message || err), "error");
  });
}

function renderRestorePointsList() {
  var container = document.getElementById('restorePointsListContainer');
  if (!container) return;
  var points = window.hubState.restorePoints || [];

  if (!points.length) {
    container.innerHTML = '<div class="p-4 bg-[#081426] rounded-xl text-slate-300 text-xs italic text-center">No restore points created yet. Create a snapshot above before making major taxonomy or curriculum edits.</div>';
    return;
  }

  container.innerHTML = points.map(function(rp) {
    var stats = rp.stats || {};
    var dateStr = rp.createdAt ? new Date(rp.createdAt).toLocaleString() : '';
    return '<div class="p-3.5 bg-[#081426] rounded-xl border border-[#1e3f66] flex flex-col sm:flex-row sm:items-center justify-between gap-3">' +
      '<div class="space-y-1">' +
        '<div class="font-bold text-xs text-white flex items-center gap-2">' +
          '<i data-lucide="archive" class="w-3.5 h-3.5 text-cyan-400"></i> ' + escapeHtml(rp.label) +
        '</div>' +
        '<div class="text-[10px] font-mono text-slate-300">' + escapeHtml(dateStr) + ' • By: ' + escapeHtml(rp.createdBy) + '</div>' +
        '<div class="text-[10px] text-cyan-300 font-mono">Domains: ' + (stats.domains || 0) + ' | Sections: ' + (stats.sections || 0) + ' | Pathways: ' + (stats.pathways || 0) + ' | Exams: ' + (stats.exams || 0) + '</div>' +
      '</div>' +
      '<div class="flex items-center gap-2 shrink-0">' +
        '<button onclick="promptRollbackRestorePoint(\'' + rp.id + '\', \'' + encodeURIComponent(rp.label) + '\')" class="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-black font-bold rounded-lg text-[11px] flex items-center gap-1 shadow">' +
          '<i data-lucide="rotate-ccw" class="w-3 h-3"></i> Restore Snapshot' +
        '</button>' +
        '<button onclick="deleteRestorePointAction(\'' + rp.id + '\')" class="p-1.5 bg-rose-950/50 hover:bg-rose-900 text-rose-300 rounded-lg" title="Delete Snapshot">' +
          '<i data-lucide="trash-2" class="w-3.5 h-3.5"></i>' +
        '</button>' +
      '</div>' +
    '</div>';
  }).join('');
  if (window.lucide) lucide.createIcons();
}

function createRestorePointAction() {
  var label = document.getElementById('restorePointLabelInput').value.trim();
  showToast("Creating full system restore point in Firestore...", "info");
  backendBridge.call('createRestorePoint', [label]).then(function(updatedList) {
    window.hubState.restorePoints = updatedList || [];
    document.getElementById('restorePointLabelInput').value = '';
    renderRestorePointsList();
    showToast("Restore point created successfully!", "success");
  }).catch(function(err) {
    showToast("Restore point error: " + (err.message || err), "error");
  });
}

function promptRollbackRestorePoint(rpId, encodedLabel) {
  pendingDeleteInfo = { type: 'restore_rollback', id: rpId, label: decodeURIComponent(encodedLabel) };
  document.getElementById('deleteConfirmMessage').innerHTML = 'Restore entire system state to <strong class="text-amber-300">"' + escapeHtml(decodeURIComponent(encodedLabel)) + '"</strong>? This will overwrite current taxonomy, pathways, and assessments.';
  document.getElementById('deleteConfirmModal').classList.remove('hidden');
}

function deleteRestorePointAction(rpId) {
  backendBridge.call('deleteRestorePoint', [rpId]).then(function(updatedList) {
    window.hubState.restorePoints = updatedList || [];
    renderRestorePointsList();
    showToast("Restore point deleted", "info");
  }).catch(function(err) {
    showToast("Delete restore point failed: " + (err.message || err), "error");
  });
}

function downloadLocalJsonBackup() {
  showToast("Generating complete sanitized enterprise backup...", "info");
  backendBridge.call('exportFullBackup', []).then(function(backup) {
    var blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = "Radiology_Enterprise_Training_Hub_Full_Backup_" + Date.now() + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showToast("Complete JSON backup downloaded (password hashes excluded).", "success");
  }).catch(function(err) {
    showToast("Backup export failed: " + (err.message || err), "error");
  });
}

function populateSystemSettingsForm() {
  var cfg = window.hubState.systemSettings || {};
  if (document.getElementById('cfgGcpProjectId')) document.getElementById('cfgGcpProjectId').value = cfg.gcpProjectId || 'radmanagement-prod';
  if (document.getElementById('cfgVertexModel')) document.getElementById('cfgVertexModel').value = cfg.vertexModel || 'gemini-2.5-flash';
  if (document.getElementById('cfgAllowedDomains')) document.getElementById('cfgAllowedDomains').value = Array.isArray(cfg.allowedDomains) ? cfg.allowedDomains.join(', ') : (cfg.allowedDomains || '');
  if (document.getElementById('cfgGoogleOAuthClientId')) document.getElementById('cfgGoogleOAuthClientId').value = cfg.googleOAuthClientId || '';
  if (document.getElementById('cfgCloudRunUrl')) document.getElementById('cfgCloudRunUrl').value = cfg.cloudRunUrl || '';
  if (document.getElementById('cfgGcsBucketName')) document.getElementById('cfgGcsBucketName').value = cfg.gcsBucketName || 'radmanagement-prod-radtraining-media';
  if (document.getElementById('cfgCanvasBaseUrl')) document.getElementById('cfgCanvasBaseUrl').value = cfg.canvasBaseUrl || '';
  if (document.getElementById('cfgMinPassingScore')) document.getElementById('cfgMinPassingScore').value = cfg.minPassingScore || 85;
  if (document.getElementById('cfgEscalationEmail')) document.getElementById('cfgEscalationEmail').value = cfg.escalationEmail || '';
  if (document.getElementById('cfgDisableBootstrapPassword')) document.getElementById('cfgDisableBootstrapPassword').checked = Boolean(cfg.disableBootstrapPassword);

  var secBox = document.getElementById('cfgSecretManagerStatusBox');
  if (secBox) {
    var emailSt = cfg.emailProviderStatus || { configured: false, provider: 'none' };
    secBox.innerHTML =
      '<div class="font-tech text-[10px] uppercase font-bold text-slate-300">Managed Runtime Secrets (GCP Secret Manager / IAM)</div>' +
      '<div class="flex items-center justify-between"><span>Vertex AI Gemini</span><span class="font-mono text-emerald-300">IAM ADC Active (Zero Key)</span></div>' +
      '<div class="flex items-center justify-between"><span>Canvas LMS API Token</span><span class="font-mono ' + (cfg.hasCanvasApiToken ? 'text-emerald-300' : 'text-slate-400') + '">' + (cfg.hasCanvasApiToken ? 'Configured via Env/Secret' : 'Not Configured') + '</span></div>' +
      '<div class="flex items-center justify-between"><span>Email Delivery Transport</span><span class="font-mono ' + (emailSt.configured ? 'text-emerald-300' : 'text-slate-400') + '">' + (emailSt.configured ? ('Active (' + escapeHtml(emailSt.provider.toUpperCase()) + ')') : 'In-App Only (Set SMTP_* or SENDGRID_API_KEY)') + '</span></div>';
  }
}

function saveSystemSettingsAction() {
  var payload = {
    gcpProjectId: (document.getElementById('cfgGcpProjectId') || {}).value ? document.getElementById('cfgGcpProjectId').value.trim() : 'radmanagement-prod',
    vertexModel: (document.getElementById('cfgVertexModel') || {}).value ? document.getElementById('cfgVertexModel').value.trim() : 'gemini-2.5-flash',
    allowedDomains: (document.getElementById('cfgAllowedDomains') || {}).value ? document.getElementById('cfgAllowedDomains').value.trim() : '',
    googleOAuthClientId: (document.getElementById('cfgGoogleOAuthClientId') || {}).value ? document.getElementById('cfgGoogleOAuthClientId').value.trim() : '',
    cloudRunUrl: (document.getElementById('cfgCloudRunUrl') || {}).value ? document.getElementById('cfgCloudRunUrl').value.trim() : '',
    gcsBucketName: (document.getElementById('cfgGcsBucketName') || {}).value ? document.getElementById('cfgGcsBucketName').value.trim() : '',
    canvasBaseUrl: (document.getElementById('cfgCanvasBaseUrl') || {}).value ? document.getElementById('cfgCanvasBaseUrl').value.trim() : '',
    minPassingScore: parseInt((document.getElementById('cfgMinPassingScore') || {}).value, 10) || 85,
    escalationEmail: (document.getElementById('cfgEscalationEmail') || {}).value ? document.getElementById('cfgEscalationEmail').value.trim() : '',
    disableBootstrapPassword: Boolean((document.getElementById('cfgDisableBootstrapPassword') || {}).checked)
  };

  showToast("Saving system configuration...", "info");
  backendBridge.call('saveSystemSettings', [payload]).then(function(saved) {
    window.hubState.systemSettings = saved;
    window.hubState.cloudRunUrl = saved.cloudRunUrl || '';
    populateSystemSettingsForm();
    showToast("System & Governance settings saved!", "success");
  }).catch(function(err) {
    showToast("Settings save error: " + (err.message || err), "error");
  });
}

function runTestFirestoreDiagnostics() {
  showToast("Testing Google Cloud Firestore connection...", "info");
  backendBridge.call('testFirestoreConnection').then(function(res) {
    if (res && res.success) showToast("✓ Firestore connected and writable!", "success");
    else showToast("Firestore error", "error");
  }).catch(function(err) {
    showToast("Firestore test failed: " + (err.message || err), "error");
  });
}

/* ========================================================================= */
/* 15. SHARED UTILITY HELPERS (DOPS, RAD-AI, MODALS, TOASTS)                 */
/* ========================================================================= */
function openDopsModal() {
  document.getElementById('dopsTraineeEmail').value = '';
  document.getElementById('dopsNotes').value = '';
  document.getElementById('dopsModal').classList.remove('hidden');
}

function closeDopsModal() {
  document.getElementById('dopsModal').classList.add('hidden');
}

function submitDopsEvaluationForm() {
  var email = document.getElementById('dopsTraineeEmail').value.trim();
  var category = document.getElementById('dopsCategorySelect').value;
  var rating = document.getElementById('dopsRatingSelect').value;
  var notes = document.getElementById('dopsNotes').value.trim();

  if (!email) return showToast("Enter trainee email", "error");
  backendBridge.call('submitDopsEvaluation', [{ traineeEmail: email, category: category, overallRating: rating, evaluatorNotes: notes }]).then(function() {
    closeDopsModal();
    showToast("DOPS sign-off submitted!", "success");
    loadDashboardView();
  }).catch(function(err) {
    showToast("DOPS sign-off failed: " + (err.message || err), "error");
  });
}

function renderDopsTable(dopsList) {
  var tbody = document.getElementById('dopsTableBody');
  if (!tbody) return;
  dopsList = dopsList || window.hubState.dops || [];
  if (!dopsList.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="p-3 text-center text-slate-400 italic">No DOPS evaluations logged.</td></tr>';
    return;
  }
  tbody.innerHTML = dopsList.map(function(d) {
    var passedClass = d.passed ? "bg-emerald-950 text-emerald-300 border-emerald-500/40" : "bg-rose-950 text-rose-300 border-rose-500/40";
    return '<tr class="border-b border-[#1e3f66]"><td class="p-2 font-medium text-white">' + escapeHtml(d.traineeEmail) + '</td><td class="p-2 text-slate-200">' + escapeHtml(d.category) + '</td><td class="p-2"><span class="px-1.5 py-0.5 rounded text-[10px] border ' + passedClass + '">' + escapeHtml(d.overallRating) + '</span></td><td class="p-2 text-slate-300">' + escapeHtml(d.evaluatorEmail) + '</td><td class="p-2 text-slate-300">' + escapeHtml(d.evaluationDate) + '</td></tr>';
  }).join('');
}

function launchRadAiApp() {
  var url = safeUrl(window.hubState.cloudRunUrl || '');
  if (!url || url === '#') {
    showToast("Configure your External RAD-AI Copilot URL in Management Suite → System Settings.", "info");
    return;
  }
  window.open(url, "RadAiAssistant", "width=1120,height=860,menubar=no,toolbar=no,noopener,noreferrer");
}

function copyCurrentSopToClipboard() {
  var data = window.activeSectionData;
  if (!data) return showToast("Select a knowledge section first", "info");
  var text = "MODULE: " + (data.title || currentSection) + "\nOBJECTIVES: " + (data.highlights || "") + "\n\nDIRECTIVES:\n" + (data.textSections || []).map(function(s) {
    return s.title + ": " + s.content;
  }).join("\n\n");
  navigator.clipboard.writeText(text).then(function() {
    showToast("Copied active SOP directives to clipboard!", "success");
  });
}

function openEditHighlightsModal() {
  openSectionContentModal('highlight', 'edit', 0);
}

function openSectionContentModal(type, mode, idx) {
  var secData = window.activeSectionData;
  if (!secData) return;
  document.getElementById('scItemType').value = type;
  document.getElementById('scItemIndex').value = (typeof idx === 'number') ? idx : '';
  var titleInput = document.getElementById('scTitleInput');
  var secInput = document.getElementById('scSecondaryInput');
  var descInput = document.getElementById('scDescInput');

  document.getElementById('scSecondaryFieldGroup').classList.remove('hidden');
  document.getElementById('scDescFieldGroup').classList.remove('hidden');
  var pdfGroup = document.getElementById('scPdfUploadGroup');
  var pdfStatus = document.getElementById('scPdfUploadStatus');
  if (pdfGroup) pdfGroup.classList.toggle('hidden', type !== 'doc');
  if (pdfStatus) pdfStatus.classList.add('hidden');

  if (type === 'highlight') {
    document.getElementById('scModalHeader').innerText = 'Edit Clinical Objectives';
    document.getElementById('scTitleLabel').innerText = 'Summary';
    titleInput.value = secData.highlights || '';
    document.getElementById('scSecondaryFieldGroup').classList.add('hidden');
    document.getElementById('scDescFieldGroup').classList.add('hidden');
  } else if (type === 'step') {
    document.getElementById('scModalHeader').innerText = (mode === 'edit' ? 'Edit' : 'Add') + ' Guideline';
    document.getElementById('scTitleLabel').innerText = 'Title';
    document.getElementById('scDescLabel').innerText = 'Instructions';
    document.getElementById('scSecondaryFieldGroup').classList.add('hidden');
    if (mode === 'edit' && typeof idx === 'number') {
      titleInput.value = (secData.textSections || [])[idx].title || '';
      descInput.value = (secData.textSections || [])[idx].content || '';
    } else {
      titleInput.value = '';
      descInput.value = '';
    }
  } else if (type === 'doc') {
    document.getElementById('scModalHeader').innerText = (mode === 'edit' ? 'Edit' : 'Add') + ' SOP Manual';
    document.getElementById('scTitleLabel').innerText = 'Title';
    document.getElementById('scSecondaryLabel').innerText = 'URL';
    if (mode === 'edit' && typeof idx === 'number') {
      titleInput.value = (secData.documents || [])[idx].title || '';
      secInput.value = (secData.documents || [])[idx].url || '';
      descInput.value = (secData.documents || [])[idx].desc || '';
    } else {
      titleInput.value = '';
      secInput.value = '#';
      descInput.value = '';
    }
  } else if (type === 'link') {
    document.getElementById('scModalHeader').innerText = (mode === 'edit' ? 'Edit' : 'Add') + ' Portal Link';
    document.getElementById('scTitleLabel').innerText = 'Label';
    document.getElementById('scSecondaryLabel').innerText = 'URL';
    if (mode === 'edit' && typeof idx === 'number') {
      titleInput.value = (secData.links || [])[idx].title || '';
      secInput.value = (secData.links || [])[idx].url || '';
      descInput.value = (secData.links || [])[idx].desc || '';
    } else {
      titleInput.value = '';
      secInput.value = 'https://';
      descInput.value = '';
    }
  }
  document.getElementById('sectionContentModal').classList.remove('hidden');
}

function closeSectionContentModal() {
  document.getElementById('sectionContentModal').classList.add('hidden');
}

function saveSectionContentSubmit() {
  var secData = window.activeSectionData;
  if (!secData || !currentSection) return;
  var type = document.getElementById('scItemType').value;
  var idxStr = document.getElementById('scItemIndex').value;
  var title = document.getElementById('scTitleInput').value.trim();
  var secVal = document.getElementById('scSecondaryInput').value.trim();
  var descVal = document.getElementById('scDescInput').value.trim();

  if (!title) return showToast("Title is required", "error");
  if (type === 'highlight') secData.highlights = title;
  else if (type === 'step') {
    secData.textSections = secData.textSections || [];
    var stepObj = { title: title, content: descVal };
    if (idxStr !== '') secData.textSections[parseInt(idxStr, 10)] = stepObj; else secData.textSections.push(stepObj);
  } else if (type === 'doc') {
    secData.documents = secData.documents || [];
    var docObj = { title: title, url: secVal || '#', desc: descVal };
    if (idxStr !== '') secData.documents[parseInt(idxStr, 10)] = docObj; else secData.documents.push(docObj);
  } else if (type === 'link') {
    secData.links = secData.links || [];
    var linkObj = { title: title, url: secVal || 'https://', desc: descVal };
    if (idxStr !== '') secData.links[parseInt(idxStr, 10)] = linkObj; else secData.links.push(linkObj);
  }
  backendBridge.call('saveFullSectionData', [currentSection, secData]).then(function() {
    closeSectionContentModal();
    loadSectionData(currentSection);
    showToast("Item saved", "success");
  }).catch(function(err) {
    showToast("Failed to save item: " + (err.message || err), "error");
  });
}

function deleteSectionItem(type, idx) {
  var secData = window.activeSectionData;
  if (!secData || !currentSection) return;
  if (type === 'step') (secData.textSections || []).splice(idx, 1);
  if (type === 'doc') (secData.documents || []).splice(idx, 1);
  if (type === 'link') (secData.links || []).splice(idx, 1);
  backendBridge.call('saveFullSectionData', [currentSection, secData]).then(function() {
    loadSectionData(currentSection);
    showToast("Item removed", "success");
  }).catch(function(err) {
    showToast("Failed to remove item: " + (err.message || err), "error");
  });
}

function openAiKbModal() {
  backendBridge.call('getAiKnowledgeBase').then(function(kbList) {
    window.hubState.aiKb = kbList || [];
    var c = document.getElementById('aiKbItemsList');
    if (c) {
      c.innerHTML = (kbList || []).map(function(item) {
        return '<div class="p-2.5 bg-[#081426] rounded-xl border border-[#1e3f66] flex items-center justify-between"><div><h4 class="font-bold text-xs text-white">' + escapeHtml(item.title) + '</h4><span class="text-[10px] text-cyan-400 font-mono">' + escapeHtml(item.category) + '</span></div>' + (isAdminOrManager() ? '<button onclick="deleteAiKbItem(\'' + escapeHtml(item.id) + '\')" class="text-rose-400 hover:text-rose-300 p-1"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>' : '') + '</div>';
      }).join('') || '<div class="text-slate-300 text-xs italic">No supplementary documents.</div>';
      if (window.lucide) lucide.createIcons();
    }
    document.getElementById('aiKbModal').classList.remove('hidden');
  }).catch(function(err) {
    showToast("Failed to load Knowledge Base: " + (err.message || err), "error");
  });
}

function closeAiKbModal() {
  document.getElementById('aiKbModal').classList.add('hidden');
}

function submitAiKbItem() {
  var title = document.getElementById('kbNewTitle').value.trim();
  var category = document.getElementById('kbNewCategory').value.trim() || 'General';
  var content = document.getElementById('kbNewContent').value.trim();
  if (!title || !content) return showToast("Title and content are required", "error");

  backendBridge.call('saveAiKnowledgeItem', [{ title: title, category: category, content: content }]).then(function(updatedList) {
    window.hubState.aiKb = updatedList;
    document.getElementById('kbNewTitle').value = '';
    document.getElementById('kbNewCategory').value = '';
    document.getElementById('kbNewContent').value = '';
    openAiKbModal();
    showToast("Added document to AI Knowledge Base", "success");
  }).catch(function(err) {
    showToast("Failed to add KB item: " + (err.message || err), "error");
  });
}

function deleteAiKbItem(id) {
  backendBridge.call('deleteAiKnowledgeItem', [id]).then(function(updatedList) {
    window.hubState.aiKb = updatedList;
    openAiKbModal();
    showToast("Removed document", "success");
  }).catch(function(err) {
    showToast("Failed to delete KB item: " + (err.message || err), "error");
  });
}

function renderPathwaySidebar(assignments, pathways) {
  var c = document.getElementById('pathwaySidebarList');
  var badge = document.getElementById('enrolledCountBadge');
  if (!c) return;
  var myAssignments = (assignments || []).filter(function(a) { return a.userEmail === currentUser.email; });
  if (badge) badge.innerText = myAssignments.length + " Active";
  if (!myAssignments.length) {
    c.innerHTML = '<div class="text-[11px] text-slate-400 italic p-1">No active pathways assigned.</div>';
    return;
  }
  var completed = currentUser.completedSections || [];
  c.innerHTML = myAssignments.map(function(a) {
    var pw = (pathways || []).find(function(p) { return p.id === a.pathwayId; });
    var secs = (pw && pw.sections) ? pw.sections : [];
    var done = secs.filter(function(s) { return completed.indexOf(s) !== -1; }).length;
    var pct = secs.length ? Math.round((done / secs.length) * 100) : 0;
    return '<div onclick="switchMainView(\'pathways\')" class="p-2 bg-[#0f213b] rounded-lg border border-[#1e3f66] cursor-pointer hover:border-cyan-400 transition space-y-1">' +
      '<div class="flex justify-between items-center gap-1"><span class="font-bold text-xs text-white truncate">' + escapeHtml(pw ? pw.title : a.pathwayId) + '</span><span class="text-[10px] font-mono text-cyan-300">' + pct + '%</span></div>' +
      '<div class="w-full bg-[#081426] rounded-full h-1 overflow-hidden"><div class="bg-cyan-400 h-1 rounded-full" style="width:' + pct + '%"></div></div>' +
    '</div>';
  }).join('');
}

function submitSingleAssignment() {
  var email = document.getElementById('singleUserEmail').value.trim();
  var pwId = document.getElementById('singlePathwaySelect').value;
  var dueDate = (document.getElementById('singleAssignDueDate') || {}).value || '';
  if (!email || !pwId) return showToast("Enter email and select pathway", "error");
  backendBridge.call('bulkAssignPathway', [[email], pwId, dueDate, true]).then(function() {
    showToast("Assigned pathway to " + email, "success");
    document.getElementById('singleUserEmail').value = '';
    loadDashboardView();
  }).catch(function(err) {
    showToast("Assignment failed: " + (err.message || err), "error");
  });
}

function submitBulkAssignment() {
  var raw = document.getElementById('bulkUserEmails').value.trim();
  var pwId = document.getElementById('bulkPathwaySelect').value;
  var dueDate = (document.getElementById('bulkAssignDueDate') || {}).value || '';
  if (!raw || !pwId) return showToast("Enter emails and select pathway", "error");
  var list = raw.split(/[\n,]+/).map(function(e) { return e.trim(); }).filter(Boolean);
  backendBridge.call('bulkAssignPathway', [list, pwId, dueDate, true]).then(function(res) {
    showToast("Assigned pathway to " + (res.count || list.length) + " staff members", "success");
    document.getElementById('bulkUserEmails').value = '';
    loadDashboardView();
  }).catch(function(err) {
    showToast("Bulk assignment failed: " + (err.message || err), "error");
  });
}

function submitUserRole() {
  var email = document.getElementById('assignUserEmail').value.trim();
  var role = document.getElementById('assignUserRoleSelect').value;
  var facility = (document.getElementById('assignUserFacility') || {}).value ? document.getElementById('assignUserFacility').value.trim() : '';
  var department = (document.getElementById('assignUserDepartment') || {}).value || '';
  if (!email) return showToast("Enter user email", "error");
  backendBridge.call('updateUserRole', [email, role, { facility: facility, department: department }]).then(function() {
    showToast("Saved " + role + " profile for " + email, "success");
    document.getElementById('assignUserEmail').value = '';
    loadDashboardView();
  }).catch(function(err) {
    showToast("Role update failed: " + (err.message || err), "error");
  });
}

function syncAppDataToFirestore() {
  var payload = { taxonomy: window.hubState.taxonomy, pathways: window.hubState.pathways, exams: window.hubState.exams, sections: {} };
  if (window.activeSectionData && currentSection) payload.sections[currentSection] = window.activeSectionData;
  showToast("Syncing application data to Cloud Firestore...", "info");
  backendBridge.call('syncAllAppDataToFirestore', [payload]).then(function(res) {
    var notice = document.getElementById('firestoreSyncNotice');
    if (notice) { notice.textContent = "Synced " + res.syncedAt; notice.classList.remove('hidden'); }
    showToast("App state successfully synchronized to Firestore!", "success");
  }).catch(function(err) { showToast("Sync failed: " + (err.message || err), "error"); });
}

/* ========================================================================= */
/* 16. CONFIRMATION MODAL & TOAST SYSTEM                                     */
/* ========================================================================= */
function closeDeleteConfirmModal() {
  document.getElementById('deleteConfirmModal').classList.add('hidden');
  pendingDeleteInfo = null;
}

function executeConfirmedDelete() {
  if (!pendingDeleteInfo) return;

  if (pendingDeleteInfo.type === 'restore_rollback') {
    var rpId = pendingDeleteInfo.id;
    closeDeleteConfirmModal();
    showToast("Rolling back system to restore point...", "info");
    backendBridge.call('restoreFromSnapshot', [rpId]).then(function(res) {
      showToast("System restored to '" + res.restoredLabel + "'! Reloading state...", "success");
      setTimeout(function() { window.location.reload(); }, 1200);
    }).catch(function(err) {
      showToast("Rollback failed: " + (err.message || err), "error");
    });
    return;
  }

  if (pendingDeleteInfo.type === 'pathway') {
    backendBridge.call('deleteTrainingPathway', [pendingDeleteInfo.id]).then(function(remaining) {
      window.hubState.pathways = remaining || [];
      closeDeleteConfirmModal();
      loadPathwaysView();
      renderAdminPathwaysList();
      showToast('Pathway removed from curriculum', 'success');
    }).catch(function(err) {
      showToast('Delete pathway failed: ' + (err.message || err), 'error');
    });
    return;
  }

  if (pendingDeleteInfo.type === 'exam') {
    backendBridge.call('deleteExam', [pendingDeleteInfo.id]).then(function(remaining) {
      window.hubState.exams = remaining || [];
      closeDeleteConfirmModal();
      renderAdminExamsList();
      loadUserAssignedExams();
      showToast('Assessment removed', 'success');
    }).catch(function(err) {
      showToast('Delete assessment failed: ' + (err.message || err), 'error');
    });
    return;
  }

  if (pendingDeleteInfo.type === 'taxonomy_domain') {
    var tree = window.hubState.taxonomy;
    delete tree[pendingDeleteInfo.name];
    if (tree._domainOrder) {
      var dIdx = tree._domainOrder.indexOf(pendingDeleteInfo.name);
      if (dIdx >= 0) tree._domainOrder.splice(dIdx, 1);
    }
    closeDeleteConfirmModal();
    saveTaxonomyTree();
    return;
  }

  if (pendingDeleteInfo.type === 'taxonomy_subdomain') {
    var tree = window.hubState.taxonomy;
    if (tree[pendingDeleteInfo.domain]) delete tree[pendingDeleteInfo.domain][pendingDeleteInfo.sub];
    closeDeleteConfirmModal();
    saveTaxonomyTree();
    return;
  }

  if (pendingDeleteInfo.type === 'taxonomy_section_index') {
    var tree = window.hubState.taxonomy;
    var arr = pendingDeleteInfo.sub ? tree[pendingDeleteInfo.domain][pendingDeleteInfo.sub] : tree[pendingDeleteInfo.domain];
    if (Array.isArray(arr) && pendingDeleteInfo.index >= 0 && pendingDeleteInfo.index < arr.length) {
      arr.splice(pendingDeleteInfo.index, 1);
    }
    if (currentSection === pendingDeleteInfo.sec) {
      currentSection = "";
      loadSectionData("");
    }
    closeDeleteConfirmModal();
    saveTaxonomyTree();
    return;
  }
}

function showToast(msg, type) {
  type = type || 'info';
  var container = document.getElementById('toastContainer');
  if (!container) return;

  var borderCol = (type === 'error') ? 'border-rose-500 text-rose-200' : (type === 'success' ? 'border-emerald-400 text-emerald-200' : 'border-cyan-400 text-cyan-200');
  var iconName = (type === 'error') ? 'alert-triangle' : (type === 'success' ? 'check-circle-2' : 'info');

  var toast = document.createElement('div');
  toast.className = 'glass-panel p-3 rounded-xl border-l-4 ' + borderCol + ' text-xs flex items-center gap-2.5 shadow-2xl transition-all duration-300 pointer-events-auto transform translate-y-2 opacity-0';
  toast.innerHTML = '<i data-lucide="' + iconName + '" class="w-4 h-4 shrink-0"></i><span>' + escapeHtml(msg) + '</span>';

  container.appendChild(toast);
  if (window.lucide) lucide.createIcons();

  setTimeout(function() { toast.classList.remove('translate-y-2', 'opacity-0'); }, 10);
  setTimeout(function() {
    toast.classList.add('opacity-0', 'translate-y-2');
    setTimeout(function() { toast.remove(); }, 300);
  }, 3500);
}

/* ========================================================================= */
/* 16B. APP-LEVEL SIGN-IN, PASSWORD, INVITES & BACKUP IMPORT                 */
/* ========================================================================= */
function handleAppSignOut() {
  fetch('/api/auth/logout', { method: 'POST' })
    .finally(function() {
      window.location.href = '/login';
    });
}

function openChangePasswordModal(forcedNotice) {
  var modal = document.getElementById('changePasswordModal');
  if (!modal) return;
  var noticeEl = document.getElementById('changePasswordNotice');
  if (noticeEl) {
    noticeEl.textContent = forcedNotice || 'Choose a strong personal password (minimum 10 characters) for your Radiology Enterprise Training Hub account.';
  }
  var p1 = document.getElementById('newAccountPassword');
  var p2 = document.getElementById('confirmAccountPassword');
  if (p1) p1.value = '';
  if (p2) p2.value = '';
  modal.classList.remove('hidden');
  if (window.lucide) lucide.createIcons();
}

function closeChangePasswordModal() {
  var modal = document.getElementById('changePasswordModal');
  if (modal) modal.classList.add('hidden');
}

function submitChangePassword() {
  var p1 = (document.getElementById('newAccountPassword') || {}).value || '';
  var p2 = (document.getElementById('confirmAccountPassword') || {}).value || '';
  if (p1.length < 10) return showToast('Password must be at least 10 characters.', 'error');
  if (p1 !== p2) return showToast('Passwords do not match.', 'error');

  fetch('/api/auth/change-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ newPassword: p1 })
  })
  .then(function(r) { return r.json().then(function(d) { return { ok: r.ok, data: d }; }); })
  .then(function(res) {
    if (!res.ok) throw new Error(res.data.error || 'Failed to update password.');
    closeChangePasswordModal();
    showToast('Password updated successfully!', 'success');
  })
  .catch(function(err) {
    showToast(err.message || 'Password update failed.', 'error');
  });
}

function generateInviteForInputEmail() {
  var email = (document.getElementById('assignUserEmail') || {}).value || '';
  var role = (document.getElementById('assignUserRoleSelect') || {}).value || 'End User';
  var facility = (document.getElementById('assignUserFacility') || {}).value || '';
  var department = (document.getElementById('assignUserDepartment') || {}).value || '';
  if (!email.trim()) return showToast('Enter a user email first.', 'error');
  generateInviteForEmail(encodeURIComponent(email.trim()), encodeURIComponent(role), facility, department);
}

function generateInviteForEmail(encodedEmail, encodedRole, facility, department) {
  var email = decodeURIComponent(encodedEmail);
  var role = decodeURIComponent(encodedRole || 'End User');
  backendBridge.call('generateUserInvite', [email, role, true, facility || '', department || '']).then(function(res) {
    var banner = document.getElementById('generatedInviteBanner');
    var txt = document.getElementById('generatedInviteText');
    window._lastActivationUrl = (res && res.activationUrl) || ('https://radtraining.org/login?tab=activate&email=' + encodeURIComponent(email) + '&code=' + encodeURIComponent(res.inviteCode || ''));
    if (banner && txt && res && res.inviteCode) {
      txt.textContent = 'Invite for ' + res.email + ': ' + res.inviteCode + (res.emailResult && res.emailResult.sent ? ' (Email Sent)' : ' (Use Copy Activation Link →)');
      banner.classList.remove('hidden');
    }
    showToast('Invitation code generated for ' + email, 'success');
    loadDashboardView();
  }).catch(function(err) {
    showToast('Invite failed: ' + (err.message || err), 'error');
  });
}

function adminResetPasswordPrompt(encodedEmail) {
  if (typeof window.openAdminSetPasswordModal === 'function') {
    window.openAdminSetPasswordModal(encodedEmail);
  }
}

function handleImportBackupFile(inputEl) {
  var file = inputEl && inputEl.files && inputEl.files[0];
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function() {
    try {
      var parsed = JSON.parse(reader.result);
      showToast('Importing JSON backup into Firestore...', 'info');
      backendBridge.call('importFullBackup', [parsed]).then(function(res) {
        var s = (res && res.stats) || {};
        showToast('Backup imported: ' + (s.sections || 0) + ' sections, ' + (s.pathways || 0) + ' pathways, ' + (s.exams || 0) + ' exams, ' + (s.users || 0) + ' users.', 'success');
        setTimeout(function() { window.location.reload(); }, 1200);
      }).catch(function(err) {
        showToast('Backup import failed: ' + (err.message || err), 'error');
      });
    } catch (e) {
      showToast('Invalid JSON backup file.', 'error');
    } finally {
      inputEl.value = '';
    }
  };
  reader.readAsText(file);
}

/* ========================================================================= */
/* 17. SYSTEM BOOTSTRAP INITIALIZER                                          */
/* ========================================================================= */
window.onload = function() {
  if (window.lucide) lucide.createIcons();

  if (window.mountCyberBrainLogo) {
    window.mountCyberBrainLogo('#headerCyberBrainLogo', {
      interactive: true,
      showControls: false,
      fastMode: false,
      ariaLabel: 'Radiology Management LLC Interactive Logo'
    });
  }

  loadAndApplyUiText().then(function() {
    return backendBridge.call('getUserRole');
  }).then(function(user) {
    if (user && user.email) {
      currentUser.email = user.email;
      currentUser.role = user.role || 'End User';
      currentUser.completedSections = user.completedSections || [];
      var emailDisp = document.getElementById('userEmailDisplay');
      if (emailDisp) emailDisp.textContent = user.email;
      var mobileEmailDisp = document.getElementById('mobileUserEmailDisplay');
      if (mobileEmailDisp) mobileEmailDisp.textContent = user.email + ' (' + currentUser.role + ')';
      var roleBadge = document.getElementById('userRoleBadge');
      if (roleBadge) roleBadge.textContent = currentUser.role;
      if (user.mustChangePassword) {
        openChangePasswordModal('You signed in using the temporary bootstrap password. Please set your personal password now.');
      }
    }
    return backendBridge.call('getKnowledgeTree');
  }).then(function(tree) {
    window.hubState.taxonomy = tree || {};
    renderSidebarTree();
    updateEditorModeUI();
    currentSection = "";
    loadSectionData("");
    loadUserAssignedExams();
    return backendBridge.call('getDashboardData');
  }).then(function(dash) {
    if (dash) {
      window.hubState.pathways = dash.pathways || [];
      window.hubState.assignments = dash.assignments || [];
      window.hubState.exams = dash.exams || [];
      window.hubState.dops = dash.dopsEvaluations || [];
      window.hubState.restorePoints = dash.restorePoints || [];
      window.hubState.systemSettings = dash.systemSettings || {};
      window.hubState.simulatorUrl = dash.simulatorUrl || "/simulator";
      window.hubState.cloudRunUrl = dash.cloudRunUrl || window.hubState.cloudRunUrl;
      renderPathwaySidebar(dash.assignments, dash.pathways);
    }
  }).catch(function(err) {
    console.warn("Bootstrap Notice:", err);
    renderSidebarTree();
    updateEditorModeUI();
    loadSectionData("");
  });
};