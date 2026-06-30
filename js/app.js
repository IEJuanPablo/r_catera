/* ============================================
   NEXO - Royalnet Telecomunicaciones
   Comparativa + Cumplimiento + Cobradores
   v18.7: Eliminacion de token hardcoded (cargado desde config.php),
         correccion de seguridad SSL, version unificada v1.3.19
   v18.7: Fix progress bars - add enrich_clients bar, total bar updates during chunks,
         fix double-parentheses selectors in dlOpenModalDiag, pagination fix
   v18.3: Fix Wispro timeout - smart probe (10s) antes de descargar, diagnostico rapido,
   v18.2: Fix Clientes timeout - chunked download (5 pag/AJAX) + enrich_clients separado
   v18.1: Fix theme toggle (robust binding), fix 502 error messages (clean output)
   v18.0: Branding NEXO + ARKEA, dark/light mode toggle, timer fix, continue fix
   v17.0: Refactor estetico tab Cumplimiento (filtros mensuales, cobradores tarjetas)
   v16.6: FIX Wispro pagination bug (total_pages = total_records), invoices first, resume support
   v16.5: Show Continue button between endpoints
   v16.4: Adaptive per_page (1000 heavy), 2s delay, 120s timeout, 5s between endpoints
   v16.3: Fix Wispro API pagination (per_page vs limit), PER_PAGE 500, timeout 60s
   v16.2: Fix diag-check.php HTML response handling, enhanced error display
   v16.1: Unified Diag+Update button, detailed error diagnostics
   v16.0: Multi-bar AJAX modal para "Actualizar Datos" (no popup)
   v14.0: Fix diagnostic.php PHP 5.4 error, HTML progress popup, cumplimiento layout
   v13.0: Diagnostic file, fix syntax error, enhanced payment capture
   v12.0: Cache update via popup (fix Failed to fetch), payment field diagnostics
   v11.0: Fix recaudo (credit_amount), single cache URL, remove cache-next-update
   v10.0: Elimina filtro razón social, fix recaudo (solo credit_amount)
   v9.0: Fix recaudo (credit_amount), limpia server filter, panel cobradores
   v7.0: Cache-only, sin fallback a API en vivo
   v4.0: Cache server-side con actualización automática diaria
   ============================================ */

(function() {
    'use strict';

    // ==========================================
    // CONFIGURATION
    // ==========================================
    const CONFIG = {
        WISPRO_TOKEN: '', // v1.3.19: Token cargado desde config.php via load.php?action=config
        // Correct Wispro Cloud URL (from ISOMET config)
        WISPRO_BASE: 'https://www.cloud.wispro.co/api/v1',
        WISPRO_PROXY: 'api/proxy.php',
        ROWS_PER_PAGE: 50,
        // Tolerance for plan value comparison
        VALUE_TOLERANCE_PCT: 0.01,  // 1%
        VALUE_TOLERANCE_ABS: 500,    // $500 COP
        // Skip first N rows (metadata)
        SKIP_ROWS: 4,
    };

    // v1.3.19: Load Wispro token from server config
    async function loadServerConfig() {
        try {
            const resp = await fetch('load.php?action=config');
            if (resp.ok) {
                const data = await resp.json();
                if (data && data.token) {
                    CONFIG.WISPRO_TOKEN = data.token;
                    console.log('[NEXO] Token loaded from server config.');
                    return;
                }
            }
        } catch(e) { /* Silent fallback */ }
        console.warn('[NEXO] Token not loaded from config. Direct Wispro calls may fail.');
    }
    loadServerConfig();

    // v1.3.19: Dual validation — server healthcheck on page load
    async function runHealthcheck() {
        try {
            const resp = await fetch('load.php?action=health');
            if (!resp.ok) {
                console.warn('[NEXO HEALTH] Health check endpoint failed (HTTP ' + resp.status + ')');
                return;
            }
            const health = await resp.json();
            if (!health || health.status !== 'ok') return;

            const checks = health.checks;
            const issues = [];

            if (!checks.config_php) issues.push('config.php no encontrado');
            if (!checks.data_dir) issues.push('Directorio data/ no existe o no escribible');
            if (!checks.curl_ext) issues.push('Extension cURL no disponible');
            if (!checks.json_ext) issues.push('Extension JSON no disponible');

            if (issues.length > 0) {
                console.warn('[NEXO HEALTH] Problemas detectados: ' + issues.join(', '));
                addLog('⚠ Advertencia del sistema: ' + issues.join('; '), 'warn');
            } else {
                console.log('[NEXO HEALTH] Todos los checks pasaron. PHP ' + checks.php_version + ' (' + checks.sapi + ')');
            }

            // Cache data status
            const cf = checks.cache_files || {};
            const cachePresent = Object.values(cf).filter(Boolean).length;
            const cacheTotal = Object.keys(cf).length;
            if (cacheTotal > 0 && cachePresent === 0) {
                console.warn('[NEXO HEALTH] Cache vacio — ningun archivo de datos. Presiona "Actualizar Cache".');
                addLog('⚠ Cache vacio. Presiona "Actualizar Cache" para descargar datos de Wispro.', 'warn');
                updateWisproStatus('error', 'Cache vacio — sin datos');
            }
        } catch(e) {
            console.warn('[NEXO HEALTH] No se pudo ejecutar healthcheck:', e.message);
        }
    }
    runHealthcheck();

    // Column indices (0-based) matching the VSoft file structure
    const COL = {
        ROW_NUM:       0,
        AGENCIA:       1,
        GRUPO:         2,
        COD_ABONADO:   3,   // Código Abonado - key for grouping
        COD_INTERNO:   4,
        CEDULA:        5,   // Cédula/Nit
        APE1:          6,
        APE2:          7,
        NOM1:          8,
        NOM2:          9,
        NODO:          10,
        BARRIO:        11,
        DIRECCION:     12,
        TELEFONO:      13,
        TEL_OFICINA:   14,
        TEL_CELULAR:   15,
        PRECINTO:      16,
        ESTADO_ABONADO:17,  // C = Connected
        SALDO_ABONADO: 18,
        SALDO_CORTE:   19,
        F_INGRESO:     20,
        CONTRATO:      21,
        PRECONTRATO:   22,
        PLAN:          23,
        PROMOCION:     24,
        PROMOTOR:      25,
        F_VENTA:       26,
        F_INSTALACION: 27,
        F_CORTE:       28,
        F_RECONEXION:  29,
        F_TERMINACION: 30,
        PER_FACTURADO: 31,
        PER_PAGADO:    32,
        CAUSAL_DESC:   33,
        ESTADO_CONTRATO:34, // C = Connected
        PER_DESCUENTO: 35,
        ID_PLAN:       36,
        TIPO_PLAN:     37,  // I = Internet, T = TV
        ESTADO_PLAN:   38,
        VALOR_PLAN:    39,  // Plan value (Colombian format: 48.000 = $48,000)
        VR_PLAN_SIN_IVA:40,
        CABLEMODEM:    41,
        PLAN_CM:       42,
        ESTADO_CM:     43,
        MARCA_CM:      44,
        MODELO_CM:     45,
        EMAIL:         46,
        VR_PLANES:     47,
        ESTRATO:       48,
        ANALOGO_DIG:   49,
        SERVICIO:      50,
    };

    // ==========================================
    // STATE
    // ==========================================
    let state = {
        vsoftFile: null,
        vsoftClients: [],
        wisproClients: [],
        wisproContracts: {},
        results: [],
        filteredResults: [],
        currentPage: 1,
        sortBy: 'severity',
        sortDir: 'desc',
        activeFilter: 'all',
        searchQuery: '',
        // v8.0 - Razón social filter (internal)
        allWisproEnriched: [],
    };

    // ==========================================
    // DOM REFERENCES
    // ==========================================
    const $ = (sel) => document.querySelector(sel);
    const $$ = (sel) => document.querySelectorAll(sel);

    // ==========================================
    // UTILITY FUNCTIONS
    // ==========================================

    function normalizeCedula(ced) {
        if (!ced) return '';
        return String(ced).replace(/[.\s\-]/g, '').replace(/^PREC:\s*/i, '').replace(/^PREC\.\s*/i, '').trim();
    }

    /**
     * Normalize Código Abonado: strip leading zeros
     * VSoft: "0000067564" → "67564"  to match Wispro custom_id "67564"
     */
    function normalizeAbonado(code) {
        if (!code) return '';
        return String(code).replace(/^0+/, '') || '0';
    }

    function normalizeName(name) {
        if (!name) return '';
        return String(name)
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .trim();
    }

    function parseColombianValue(val) {
        if (!val && val !== 0) return 0;
        let s = String(val).replace(/[.\s,]/g, '');
        if (s === '' || s === '0') return 0;
        let n = parseInt(s, 10);
        return isNaN(n) ? 0 : n;
    }

    function formatCOP(val) {
        if (!val) return '$0';
        return '$' + Number(val).toLocaleString('es-CO');
    }

    function namesMatch(n1, n2) {
        const a = normalizeName(n1);
        const b = normalizeName(n2);
        if (!a || !b) return null;
        if (a === b) return true;

        const wordsA = a.split(' ').filter(w => w.length > 2);
        const wordsB = b.split(' ').filter(w => w.length > 2);
        if (wordsA.length === 0 || wordsB.length === 0) return null;

        const matches = wordsA.filter(wa => wordsB.some(wb => wb.includes(wa) || wa.includes(wb)));
        const score = matches.length / Math.max(wordsA.length, wordsB.length);
        return score >= 0.6;
    }

    function phonesMatch(phones1, phones2) {
        const clean = (p) => String(p || '').replace(/[\s\-\(\)\.]/g, '').replace(/^\+57/, '');
        const list1 = phones1.filter(p => p && clean(p).length >= 7).map(clean);
        const list2 = phones2.filter(p => p && clean(p).length >= 7).map(clean);
        if (list1.length === 0 || list2.length === 0) return null;
        return list1.some(p1 => list2.some(p2 =>
            p1 === p2 || p1.endsWith(p2) || p2.endsWith(p1) ||
            p1.includes(p2) || p2.includes(p1)
        ));
    }

    function valuesMatch(v1, v2) {
        if (!v1 && !v2) return 'ok';
        if (!v1 || !v2) return (v1 || v2) ? 'missing_one' : 'ok';
        const diff = Math.abs(v1 - v2);
        const pct = diff / Math.max(v1, v2, 1);
        if (diff <= CONFIG.VALUE_TOLERANCE_ABS) return 'ok';
        if (pct <= CONFIG.VALUE_TOLERANCE_PCT) return 'ok';
        return 'mismatch';
    }

    function formatFileSize(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / 1048576).toFixed(1) + ' MB';
    }

    // ==========================================
    // STEP MANAGEMENT
    // ==========================================

    function setStep(stepNum) {
        for (let i = 1; i <= 4; i++) {
            const el = $(`#step${i}`);
            el.classList.remove('active', 'completed');
            if (i < stepNum) el.classList.add('completed');
            if (i === stepNum) el.classList.add('active');
        }
        $$('.step-line').forEach((line, idx) => {
            line.classList.toggle('completed', idx < stepNum - 1);
        });
    }

    // ==========================================
    // LOG
    // ==========================================

    function addLog(msg, type = '') {
        const log = $('#processLog');
        const entry = document.createElement('p');
        entry.className = `log-entry ${type ? 'log-' + type : ''}`;
        const time = new Date().toLocaleTimeString('es-CO');
        entry.textContent = `[${time}] ${msg}`;
        log.appendChild(entry);
        log.scrollTop = log.scrollHeight;
    }

    function clearLog() {
        $('#processLog').innerHTML = '';
    }

    // ==========================================
    // FILE UPLOAD
    // ==========================================

    function initUpload() {
        const zone = $('#uploadZone');
        const input = $('#fileInput');

        zone.addEventListener('click', () => input.click());
        zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('drag-over'); });
        zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
        zone.addEventListener('drop', (e) => {
            e.preventDefault();
            zone.classList.remove('drag-over');
            if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
        });
        input.addEventListener('change', (e) => {
            if (e.target.files.length) handleFile(e.target.files[0]);
        });

        $('#removeFile').addEventListener('click', () => {
            state.vsoftFile = null;
            state.vsoftClients = [];
            state.wisproClients = [];
            state.allWisproEnriched = [];
            state.results = [];
            state.filteredResults = [];
            $('#fileInfo').style.display = 'none';
            $('#uploadZone').style.display = '';
            $('#fileInput').value = '';
            $('#panel-results').style.display = 'none';
            $('#panel-nomatch').style.display = 'none';
            setStep(1);
            updateWisproStatus('pending', 'Esperando archivo VSoft...');
            clearLog();
        });
    }

    function handleFile(file) {
        state.vsoftFile = file;
        $('#fileName').textContent = file.name;
        $('#fileSize').textContent = formatFileSize(file.size);
        $('#fileInfo').style.display = 'flex';
        $('#uploadZone').style.display = 'none';
        addLog(`Archivo cargado: ${file.name} (${formatFileSize(file.size)})`, 'info');
        startProcess();
    }

    // ==========================================
    // VSOFT PARSING
    // ==========================================

    async function parseVSoftFile(file) {
        addLog('Leyendo archivo VSoft...', 'info');

        const buffer = await file.arrayBuffer();
        const decoder = new TextDecoder('iso-8859-1');
        const html = decoder.decode(buffer);

        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');
        const table = doc.querySelector('table');
        if (!table) throw new Error('No se encontr&oacute; una tabla v&aacute;lida en el archivo.');

        const rows = table.querySelectorAll('tr');
        addLog(`Total de filas en tabla: ${rows.length}`, 'info');

        const dataRows = Array.from(rows).slice(CONFIG.SKIP_ROWS);
        addLog(`Filas de datos (despu&eacute;s de omitir ${CONFIG.SKIP_ROWS} encabezados): ${dataRows.length}`, 'info');

        const rawRecords = [];
        for (const row of dataRows) {
            const cells = row.querySelectorAll('td');
            if (cells.length < 10) continue;

            const getCell = (idx) => {
                const cell = cells[idx];
                return cell ? cell.textContent.trim() : '';
            };

            rawRecords.push({
                row_num:        getCell(COL.ROW_NUM),
                cod_abonado:    getCell(COL.COD_ABONADO),
                cedula:         getCell(COL.CEDULA),
                ape1:           getCell(COL.APE1),
                ape2:           getCell(COL.APE2),
                nom1:           getCell(COL.NOM1),
                nom2:           getCell(COL.NOM2),
                barrio:         getCell(COL.BARRIO),
                direccion:      getCell(COL.DIRECCION),
                telefono:       getCell(COL.TELEFONO),
                tel_oficina:    getCell(COL.TEL_OFICINA),
                tel_celular:    getCell(COL.TEL_CELULAR),
                email:          getCell(COL.EMAIL),
                estado_abonado: getCell(COL.ESTADO_ABONADO),
                saldo_abonado:  getCell(COL.SALDO_ABONADO),
                estado_contrato:getCell(COL.ESTADO_CONTRATO),
                tipo_plan:      getCell(COL.TIPO_PLAN),
                valor_plan:     getCell(COL.VALOR_PLAN),
                vr_planes:      getCell(COL.VR_PLANES),
                servicio:       getCell(COL.SERVICIO),
                plan_name:      getCell(COL.PLAN),
                per_facturado:  getCell(COL.PER_FACTURADO),
                per_pagado:     getCell(COL.PER_PAGADO),
            });
        }

        addLog(`Registros parseados: ${rawRecords.length}`, 'info');

        // Filter: only active subscribers AND active contracts
        const activeRecords = rawRecords.filter(r =>
            r.estado_abonado === 'C' && r.estado_contrato === 'C'
        );
        addLog(`Registros activos (Abonado=C, Contrato=C): ${activeRecords.length}`, 'ok');

        if (activeRecords.length === 0) {
            throw new Error('No hay registros activos en el archivo.');
        }

        // Group by Código Abonado
        const grouped = {};
        for (const rec of activeRecords) {
            const key = rec.cod_abonado;
            if (!grouped[key]) {
                grouped[key] = {
                    cod_abonado:     rec.cod_abonado,
                    cod_abonado_norm: normalizeAbonado(rec.cod_abonado),
                    cedula:          rec.cedula,
                    cedula_norm:     normalizeCedula(rec.cedula),
                    nombre_completo: buildFullName(rec),
                    barrio:          rec.barrio,
                    direccion:       rec.direccion,
                    telefonos:       [rec.telefono, rec.tel_oficina, rec.tel_celular].filter(Boolean),
                    email:           rec.email,
                    saldo_abonado:   parseColombianValue(rec.saldo_abonado),
                    servicio:        rec.servicio,
                    per_facturado:   rec.per_facturado,
                    per_pagado:      rec.per_pagado,
                    contratos: { internet: null, tv: null },
                };
            }

            const tipo = rec.tipo_plan;
            const valor = parseColombianValue(rec.valor_plan);

            if (tipo === 'I' && valor > 0) {
                grouped[key].contratos.internet = { valor, plan_name: rec.plan_name };
            } else if (tipo === 'T' && valor > 0) {
                grouped[key].contratos.tv = { valor, plan_name: rec.plan_name };
            }
        }

        const clients = Object.values(grouped);
        const withI = clients.filter(c => c.contratos.internet).length;
        const withT = clients.filter(c => c.contratos.tv).length;
        const withBoth = clients.filter(c => c.contratos.internet && c.contratos.tv).length;

        addLog(`Clientes agrupados por abonado: ${clients.length}`, 'ok');
        addLog(`  Internet: ${withI} | TV: ${withT} | Ambos: ${withBoth}`, 'info');

        return clients;
    }

    function buildFullName(rec) {
        return [rec.ape1, rec.ape2, rec.nom1, rec.nom2].filter(Boolean).join(' ').trim();
    }

    // ==========================================
    // WISPRO API  (v2.1 - FIXED)
    // ==========================================

    function updateWisproStatus(type, text) {
        $('#statusBadge').className = `status-badge status-${type}`;
        $('#statusText').textContent = text;
    }

    /**
     * Make a request to Wispro API.
     * Wispro returns: { status: 200, data: [...], meta: { pagination: {...} } }
     * Auth: "Authorization: <token>"  (NO "Token" prefix)
     */
    async function wisproRequest(endpoint) {
        const url = `${CONFIG.WISPRO_BASE}${endpoint}`;
        const headers = {
            'Authorization': CONFIG.WISPRO_TOKEN,   // Token directly, no "Token" prefix
            'Accept': 'application/json',
        };

        // Try direct call first
        try {
            const resp = await fetch(url, { headers, method: 'GET' });
            if (resp.ok) {
                const json = await resp.json();
                // Wispro wraps in { status, data, meta }
                if (json && json.data !== undefined) {
                    return json;
                }
                return json; // fallback
            }
            throw new Error(`HTTP ${resp.status}`);
        } catch (err) {
            // Fallback to proxy
            addLog('CORS detectado, usando proxy PHP...', 'warn');
            try {
                const proxyUrl = `${CONFIG.WISPRO_PROXY}?endpoint=${encodeURIComponent(endpoint)}&token=${encodeURIComponent(CONFIG.WISPRO_TOKEN)}`;
                const resp = await fetch(proxyUrl);
                if (resp.ok) {
                    const json = await resp.json();
                    if (json && json.data !== undefined) return json;
                    return json;
                }
                throw new Error(`Proxy HTTP ${resp.status}`);
            } catch (proxyErr) {
                throw new Error(`No se pudo conectar con Wispro: ${proxyErr.message}`);
            }
        }
    }

    /**
     * Load Wispro clients from SERVER CACHE ONLY.
     * 
     * v7.0: No longer falls back to live API. Data must be pre-downloaded
     * via cache/predownload.php (manual or cron at 3am).
     * This avoids triggering massive API downloads every time the page loads.
     */
    async function fetchWisproClients() {
        setStep(2);
        updateWisproStatus('loading', 'Cargando datos Wispro desde cache...');
        $('#wisproProgress').style.display = '';
        addLog('Cargando datos de Wispro desde cache del servidor...', 'info');

        const cacheStart = performance.now();
        const cacheUrls = [
            'load.php?file=clients',
        ];
        let clients = null;
        let cacheHitUrl = null;

        for (const cacheUrl of cacheUrls) {
            try {
                const cacheResp = await fetch(cacheUrl);
                if (cacheResp.ok) {
                    const data = await cacheResp.json();
                    if (Array.isArray(data) && data.length > 0) {
                        clients = data;
                        cacheHitUrl = cacheUrl;
                        break;
                    }
                }
            } catch(e) { /* try next */ }
        }

        const cacheTime = Math.round(performance.now() - cacheStart);

        if (clients) {
            updateWisproStatus('success', clients.length + ' clientes (cache, ' + cacheTime + 'ms)');
            $('#wisproProgress').style.display = 'none';
            addLog('Cache HIT: ' + clients.length + ' clientes cargados en ' + cacheTime + 'ms', 'ok');
            $('#progressFill').style.width = '100%';
            $('#progressText').textContent = 'Datos cargados desde cache del servidor (instant\u00e1neo).';
            return clients;
        }

        // ── NO CACHE AVAILABLE ──
        updateWisproStatus('error', 'Cache vacio');
        $('#wisproProgress').style.display = 'none';
        addLog('Cache MISS: No se encontraron datos en el servidor.', 'warn');
        addLog('Para cargar datos de Wispro, presiona el boton "Actualizar Cache" en la barra superior.', 'info');
        addLog('Los datos tambien se descargan automaticamente via cron (3:00 AM).', 'info');

        // v19.2: Return empty array instead of throwing — allows the UI to stay functional
        // The Comparativa tab will show "0 clientes" but won't crash
        return [];
    }

    async function fetchWisproContracts() {
        addLog('Obteniendo contratos...', 'info');

        const contracts = [];
        let page = 1;
        let totalPages = 1;

        while (page <= totalPages) {
            $('#progressText').textContent = `Contratos... p&aacute;gina ${page} de ${totalPages}`;

            try {
                const resp = await wisproRequest(`/contracts?page=${page}&limit=20`);
                const pageData = resp.data || [];
                contracts.push(...pageData);

                const pagination = resp.meta && resp.meta.pagination ? resp.meta.pagination : {};
                totalPages = pagination.total_pages || (pageData.length < 20 ? page : page + 1);
            } catch (err) {
                addLog(`Error contratos p&aacute;gina ${page}: ${err.message}`, 'error');
                break;
            }
            page++;
        }

        addLog(`Total contratos Wispro: ${contracts.length}`, 'ok');
        return contracts;
    }

    async function fetchWisproPlans() {
        addLog('Obteniendo planes...', 'info');

        const plans = [];
        let page = 1;
        let totalPages = 1;

        while (page <= totalPages) {
            try {
                const resp = await wisproRequest(`/plans?page=${page}&limit=20`);
                const pageData = resp.data || [];
                plans.push(...pageData);

                const pagination = resp.meta && resp.meta.pagination ? resp.meta.pagination : {};
                totalPages = pagination.total_pages || (pageData.length < 20 ? page : page + 1);
            } catch (err) {
                addLog(`Error planes p&aacute;gina ${page}: ${err.message}`, 'warn');
                break;
            }
            page++;
        }

        addLog(`Total planes Wispro: ${plans.length}`, 'ok');
        return plans;
    }

    /**
     * Enrich Wispro clients with plan values.
     * If data comes from cache, it's already enriched — just return it.
     * If from live API, fetch contracts+plans and enrich.
     */
    async function enrichWisproClients(clients) {
        // Check if already enriched (from cache)
        if (clients.length > 0 && clients[0].cedula_norm !== undefined) {
            addLog('Clientes ya enriquecidos (desde cache).', 'ok');
            return clients;
        }

        // Need to enrich from live API data — fetch contracts + plans
        addLog('Enriqueciendo desde API directa...', 'info');
        const [allContracts, allPlans] = await Promise.all([
            fetchWisproContracts(),
            fetchWisproPlans()
        ]);

        const contractsByClient = {};
        for (const c of allContracts) {
            const cid = c.client_id;
            if (!cid) continue;
            if (!contractsByClient[cid]) contractsByClient[cid] = [];
            contractsByClient[cid].push(c);
        }

        const planLookup = {};
        for (const p of allPlans) {
            planLookup[p.id] = p;
        }

        return clients.map(client => {
            const nid = (client.national_identification_number || '').trim();
            const ced = normalizeCedula(nid);
            const contracts = contractsByClient[client.id] || [];

            let internetPlanValue = 0, internetPlanName = '', contractCount = 0;
            let tvPlanValue = 0, tvPlanName = '';
            for (const contract of contracts) {
                if (contract.state === 'enabled') {
                    contractCount++;
                    const plan = planLookup[contract.plan_id];
                    if (plan && plan.price) {
                        const planPrice = parseFloat(plan.price) || 0;
                        const pName = (plan.name || '').toUpperCase();
                        if (internetPlanValue === 0 && planPrice > 0) {
                            internetPlanValue = planPrice;
                            internetPlanName = plan.name || '';
                        }
                        if (pName.includes('TV') || pName.includes('TELEVISION')) {
                            if (tvPlanValue === 0) {
                                tvPlanValue = planPrice;
                                tvPlanName = plan.name || '';
                            }
                        } else if (internetPlanValue > 0 && contractCount > 1 && tvPlanValue === 0) {
                            tvPlanValue = planPrice;
                            tvPlanName = plan.name || '';
                        }
                    }
                }
            }
            const totalPlanValue = internetPlanValue + tvPlanValue;

            return {
                id:                client.id,
                cedula:            nid,
                cedula_norm:       ced,
                name:              client.name || '',
                custom_id:         (client.custom_id || '').trim(),
                custom_id_norm:    normalizeAbonado(client.custom_id),
                address:           client.address || '',
                street:            client.street || '',
                number:            client.number || '',
                city:              client.city || '',
                state:             client.state || '',
                phone:             client.phone || '',
                phone_mobile:      client.phone_mobile || '',
                email:             client.email || '',
                zone_name:         client.zone_name || '',
                contract_count:    contractCount,
                internet_plan_value: internetPlanValue,
                internet_plan_name: internetPlanName,
                tv_plan_value: tvPlanValue,
                tv_plan_name: tvPlanName,
                total_plan_value: totalPlanValue,
                server_id:         client.server_id || '',
                server_name:       client.server_name || '',
                razon_social:      client.legal_name || client.company_name || client.razon_social || client.trade_name || '',
            };
        });
    }

    // ==========================================
    // COMPARISON ENGINE
    // ==========================================

    function compareData(vsoftClients, wisproClients) {
        addLog('Iniciando comparaci&oacute;n...', 'info');

        // Build Wispro lookup maps
        const wisproByCedula = {};
        const wisproByCustomId = {};

        for (const wc of wisproClients) {
            // By normalized cedula
            if (wc.cedula_norm) {
                if (!wisproByCedula[wc.cedula_norm]) wisproByCedula[wc.cedula_norm] = [];
                wisproByCedula[wc.cedula_norm].push(wc);
            }
            // By normalized custom_id
            if (wc.custom_id_norm) {
                if (!wisproByCustomId[wc.custom_id_norm]) wisproByCustomId[wc.custom_id_norm] = [];
                wisproByCustomId[wc.custom_id_norm].push(wc);
            }
        }

        addLog(`Mapa Wispro: ${Object.keys(wisproByCedula).length} c&eacute;dulas, ${Object.keys(wisproByCustomId).length} IDs personalizados`, 'info');

        const results = [];
        let matchCount = 0, notFoundCount = 0, warnCount = 0, errCount = 0;

        for (const vsc of vsoftClients) {
            const result = {
                severity: 'ok',
                incongruities: [],
                vsoft: vsc,
                wispro: null,
                cod_abonado: vsc.cod_abonado,
                cedula: vsc.cedula,
                nombre_vsoft: vsc.nombre_completo,
                nombre_wispro: '',
                total_vsoft: (vsc.contratos.internet ? vsc.contratos.internet.valor : 0) + (vsc.contratos.tv ? vsc.contratos.tv.valor : 0),
                total_wispro: 0,
            };

            // ── MATCH CLIENT ──
            let wisproMatch = null;
            let matchMethod = '';

            // 1) Custom_id: VSoft "0000067564" → norm "67564" vs Wispro "67564" → norm "67564"
            const abNorm = vsc.cod_abonado_norm;
            if (abNorm && wisproByCustomId[abNorm]) {
                wisproMatch = wisproByCustomId[abNorm][0];
                matchMethod = `ID Abonado: "${vsc.cod_abonado}" → "${abNorm}" = Wispro custom_id "${wisproMatch.custom_id}"`;
            }

            // 2) Cédula (normalized)
            if (!wisproMatch) {
                const cedNorm = vsc.cedula_norm;
                if (cedNorm && wisproByCedula[cedNorm]) {
                    wisproMatch = wisproByCedula[cedNorm][0];
                    matchMethod = `C&eacute;dula: "${vsc.cedula}" → "${cedNorm}" = Wispro "${wisproMatch.cedula}"`;
                }
            }

            // 3) Cédula raw (without PREC: prefix)
            if (!wisproMatch) {
                const cedRaw = String(vsc.cedula || '').replace(/^PREC:\s*/i, '').replace(/^PREC\.\s*/i, '').replace(/[.\s\-]/g, '').trim();
                if (cedRaw && wisproByCedula[cedRaw]) {
                    wisproMatch = wisproByCedula[cedRaw][0];
                    matchMethod = `C&eacute;dula (sin PREC): "${cedRaw}" = Wispro "${wisproMatch.cedula}"`;
                }
            }

            if (!wisproMatch) {
                result.severity = 'critico';
                result.incongruities.push({
                    type: 'critico',
                    field: 'Cliente no encontrado en Wispro',
                    detail: `Abonado ${vsc.cod_abonado} (c&eacute;dula ${vsc.cedula}) no existe en Wispro.`,
                    vsoft_val: vsc.cod_abonado,
                    wispro_val: 'No encontrado'
                });
                notFoundCount++;
                results.push(result);
                continue;
            }

            // ── CLIENT FOUND - COMPARE FIELDS ──
            result.wispro = wisproMatch;
            result.nombre_wispro = wisproMatch.name;
            result.total_wispro = wisproMatch.total_plan_value || 0;

            const incs = [];

            // ── NAME ──
            const nameCheck = namesMatch(vsc.nombre_completo, wisproMatch.name);
            if (nameCheck === false) {
                incs.push({
                    type: 'advertencia',
                    field: 'Nombre',
                    vsoft_val: vsc.nombre_completo,
                    wispro_val: wisproMatch.name,
                    detail: `Los nombres no coinciden suficientemente.`
                });
            }

            // ── PHONES ──
            const vsoftPhones = vsc.telefonos;
            const wisproPhones = [wisproMatch.phone, wisproMatch.phone_mobile].filter(Boolean);
            const phoneCheck = phonesMatch(vsoftPhones, wisproPhones);
            if (phoneCheck === false) {
                incs.push({
                    type: 'advertencia',
                    field: 'Tel&eacute;fonos',
                    vsoft_val: vsoftPhones.join(', '),
                    wispro_val: wisproPhones.join(', '),
                    detail: `Ning&uacute;n tel&eacute;fono de VSoft coincide con los de Wispro.`
                });
            }

            // ── ADDRESS ──
            const vsoftAddr = normalizeName(vsc.direccion);
            const wisproAddr = normalizeName(wisproMatch.address);
            if (vsoftAddr && wisproAddr) {
                const wordsV = vsoftAddr.split(' ').filter(w => w.length > 3);
                const wordsW = wisproAddr.split(' ').filter(w => w.length > 3);
                if (wordsV.length > 0 && wordsW.length > 0) {
                    const addrOverlap = wordsV.filter(w => wordsW.some(ww => ww.includes(w) || w.includes(ww)));
                    if (addrOverlap.length < 2) {
                        incs.push({
                            type: 'advertencia',
                            field: 'Direcci&oacute;n',
                            vsoft_val: vsc.direccion,
                            wispro_val: wisproMatch.address,
                            detail: `Las direcciones no coinciden suficientemente.`
                        });
                    }
                }
            }

            // ── INTERNET PLAN VALUE (most important comparison) ──
            const vscInt = vsc.contratos.internet ? vsc.contratos.internet.valor : 0;
            const wspInt = wisproMatch.internet_plan_value;

            if (vscInt > 0 && wspInt > 0) {
                const intCheck = valuesMatch(vscInt, wspInt);
                if (intCheck === 'mismatch') {
                    const diff = Math.abs(vscInt - wspInt);
                    incs.push({
                        type: 'error',
                        field: 'Valor Plan Internet',
                        vsoft_val: formatCOP(vscInt),
                        wispro_val: formatCOP(wspInt),
                        detail: `Diferencia de ${formatCOP(diff)} entre el valor del plan de Internet en VSoft y Wispro.`
                    });
                }
            } else if (vscInt > 0 && wspInt === 0) {
                incs.push({
                    type: 'error',
                    field: 'Valor Plan Internet',
                    vsoft_val: formatCOP(vscInt),
                    wispro_val: '$0 (sin plan)',
                    detail: `VSoft tiene valor de Internet pero Wispro no tiene plan asignado ($0).`
                });
            } else if (vscInt === 0 && wspInt > 0) {
                incs.push({
                    type: 'advertencia',
                    field: 'Valor Plan Internet',
                    vsoft_val: 'Sin contrato I',
                    wispro_val: formatCOP(wspInt),
                    detail: `Wispro tiene plan de ${formatCOP(wspInt)} pero VSoft no tiene contrato de Internet.`
                });
            }

            // ── TOTAL PLAN VALUE COMPARISON ──
            const vscTV = vsc.contratos.tv ? vsc.contratos.tv.valor : 0;
            // VSoft total = Internet + TV
            const vscTotal = vscInt + vscTV;
            // Wispro total = sum of all enabled contract plan prices
            const wspTotal = wisproMatch.total_plan_value || 0;

            if (vscTotal > 0 && wspTotal > 0) {
                const totalCheck = valuesMatch(vscTotal, wspTotal);
                if (totalCheck === 'mismatch') {
                    const diff = Math.abs(vscTotal - wspTotal);
                    incs.push({
                        type: 'error',
                        field: 'Valor Total Plan',
                        vsoft_val: formatCOP(vscTotal) + ' (I:' + formatCOP(vscInt) + ' + T:' + formatCOP(vscTV) + ')',
                        wispro_val: formatCOP(wspTotal),
                        detail: `Diferencia de ${formatCOP(diff)} en el valor total del plan entre VSoft y Wispro.`
                    });
                }
            } else if (vscTotal > 0 && wspTotal === 0) {
                incs.push({
                    type: 'error',
                    field: 'Valor Total Plan',
                    vsoft_val: formatCOP(vscTotal),
                    wispro_val: '$0 (sin plan)',
                    detail: `VSoft registra ${formatCOP(vscTotal)} pero Wispro no tiene plan asignado.`
                });
            } else if (vscTotal === 0 && wspTotal > 0) {
                incs.push({
                    type: 'advertencia',
                    field: 'Valor Total Plan',
                    vsoft_val: 'Sin contratos',
                    wispro_val: formatCOP(wspTotal),
                    detail: `Wispro tiene plan de ${formatCOP(wspTotal)} pero VSoft no registra contratos activos.`
                });
            }

            // ── SEVERITY ──
            if (incs.length === 0) {
                result.severity = 'ok';
                matchCount++;
            } else {
                const hasError = incs.some(i => i.type === 'error');
                const hasCrit = incs.some(i => i.type === 'critico');
                const hasWarn = incs.some(i => i.type === 'advertencia');
                if (hasCrit) result.severity = 'critico';
                else if (hasError) result.severity = 'error';
                else if (hasWarn) result.severity = 'advertencia';
                else result.severity = 'info';

                if (hasError || hasCrit) errCount++;
                else warnCount++;
            }

            result.incongruities = incs;
            result.match_method = matchMethod;
            results.push(result);
        }

        addLog(`Comparaci&oacute;n completada:`, 'ok');
        addLog(`  Total VSoft activos: ${vsoftClients.length}`, 'info');
        addLog(`  Coincidentes (OK): ${matchCount}`, 'ok');
        addLog(`  Con advertencias: ${warnCount}`, 'warn');
        addLog(`  Con errores: ${errCount}`, 'error');
        addLog(`  No encontrados en Wispro: ${notFoundCount}`, 'error');

        return results;
    }

    // ==========================================
    // DISPLAY RESULTS
    // ==========================================

    function displayResults(results) {
        state.results = results;
        state.currentPage = 1;
        state.sortBy = 'severity';
        state.sortDir = 'desc';
        state.activeFilter = 'all';
        state.searchQuery = '';
        state.filteredResults = [...results];

        $('#totalVSoft').textContent = results.length;
        $('#totalWispro').textContent = state.allWisproEnriched.length;
        $('#totalMatch').textContent = results.filter(r => r.severity === 'ok').length;
        $('#totalWarnings').textContent = results.filter(r => r.severity === 'advertencia').length;
        $('#totalErrors').textContent = results.filter(r => r.severity === 'error').length;
        $('#totalCritical').textContent = results.filter(r => r.severity === 'critico').length;

        if (results.every(r => r.severity === 'ok' || r.severity === 'info')) {
            $('#panel-nomatch').style.display = '';
            $('#panel-results').style.display = 'none';
        } else {
            $('#panel-results').style.display = '';
            $('#panel-nomatch').style.display = 'none';
        }

        applyFilters();
        renderTable();
        setStep(4);
        addLog('Resultados mostrados.', 'ok');
    }

    function applyFilters() {
        let filtered = [...state.results];

        if (state.activeFilter !== 'all') {
            if (state.activeFilter === 'info') {
                filtered = filtered.filter(r => r.severity === 'info' || r.severity === 'ok');
            } else {
                filtered = filtered.filter(r => r.severity === state.activeFilter);
            }
        }

        if (state.searchQuery) {
            const q = state.searchQuery.toLowerCase();
            filtered = filtered.filter(r =>
                (r.cedula || '').toLowerCase().includes(q) ||
                (r.nombre_vsoft || '').toLowerCase().includes(q) ||
                (r.nombre_wispro || '').toLowerCase().includes(q) ||
                (r.cod_abonado || '').toLowerCase().includes(q)
            );
        }

        filtered.sort((a, b) => {
            let va, vb;
            switch (state.sortBy) {
                case 'severity':
                    const order = { critico: 4, error: 3, advertencia: 2, info: 1, ok: 0 };
                    va = order[a.severity] || 0; vb = order[b.severity] || 0; break;
                case 'codigo_abonado': va = a.cod_abonado; vb = b.cod_abonado; break;
                case 'cedula': va = a.cedula; vb = b.cedula; break;
                case 'nombre': va = a.nombre_vsoft; vb = b.nombre_vsoft; break;
                case 'total_vsoft': va = a.total_vsoft; vb = b.total_vsoft; break;
                case 'total_wispro': va = a.total_wispro; vb = b.total_wispro; break;
                case 'incongruities': va = a.incongruities.length; vb = b.incongruities.length; break;
                default: va = a.cod_abonado; vb = b.cod_abonado;
            }
            if (typeof va === 'number') return state.sortDir === 'asc' ? va - vb : vb - va;
            return state.sortDir === 'asc' ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
        });

        state.filteredResults = filtered;
        state.currentPage = 1;
    }

    function renderTable() {
        const tbody = $('#resultsBody');
        const start = (state.currentPage - 1) * CONFIG.ROWS_PER_PAGE;
        const page = state.filteredResults.slice(start, start + CONFIG.ROWS_PER_PAGE);

        tbody.innerHTML = '';

        if (page.length === 0) {
            tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:40px;color:var(--gray-400);">Sin resultados.</td></tr>';
            updatePagination();
            return;
        }

        for (const r of page) {
            const tr = document.createElement('tr');
            tr.className = `severity-${r.severity}`;

            const sevLabels = { ok:'OK', advertencia:'Advertencia', error:'Error', critico:'Cr&iacute;tico', info:'Info' };
            const sevHtml = `<span class="severity-badge severity-${r.severity}">${sevLabels[r.severity] || r.severity}</span>`;

            const totV = r.total_vsoft > 0 ? formatCOP(r.total_vsoft) : '&mdash;';
            const totW = r.total_wispro > 0 ? formatCOP(r.total_wispro) : '&mdash;';
            const totCheck = (r.total_vsoft > 0 && r.total_wispro > 0) ? valuesMatch(r.total_vsoft, r.total_wispro) : 'n/a';
            const totCls = totCheck === 'ok' ? 'val-match' : (totCheck === 'mismatch' ? 'val-mismatch' : 'val-empty');

            const nameCls = namesMatch(r.nombre_vsoft, r.nombre_wispro) === false ? 'val-mismatch' : '';

            const realIncs = r.incongruities.filter(i => i.type !== 'info');
            const incCount = realIncs.length;

            tr.innerHTML = `
                <td>${sevHtml}</td>
                <td style="font-weight:600">${r.cod_abonado}</td>
                <td>${r.cedula}</td>
                <td class="${nameCls}">${r.nombre_vsoft}</td>
                <td class="${nameCls}">${r.nombre_wispro || '<span class="val-empty">No encontrado</span>'}</td>
                <td class="${totCls}">${totV}</td>
                <td class="${totCls}">${totW}</td>
                <td>${incCount > 0
                    ? `<button class="btn-detail" onclick="CarteraApp.showDetail(${start + page.indexOf(r)})">${incCount} detalle${incCount>1?'s':''}</button>`
                    : '<span style="color:var(--green);font-size:11px;">&#10003;</span>'
                }</td>`;
            tbody.appendChild(tr);
        }

        updatePagination();
    }

    function updatePagination() {
        const total = state.filteredResults.length;
        const totalPages = Math.max(1, Math.ceil(total / CONFIG.ROWS_PER_PAGE));
        if (state.currentPage > totalPages) state.currentPage = totalPages;
        const start = (state.currentPage - 1) * CONFIG.ROWS_PER_PAGE + 1;
        const end = Math.min(state.currentPage * CONFIG.ROWS_PER_PAGE, total);

        $('#paginationInfo').textContent = total > 0 ? `Mostrando ${start}-${end} de ${total}` : 'Sin registros';

        const btns = $('#paginationButtons');
        btns.innerHTML = '';

        const prev = document.createElement('button');
        prev.className = 'page-btn'; prev.textContent = '\u2190';
        prev.disabled = state.currentPage <= 1;
        prev.onclick = () => { state.currentPage--; renderTable(); };
        btns.appendChild(prev);

        let pages = [];
        if (totalPages <= 7) {
            for (let i = 1; i <= totalPages; i++) pages.push(i);
        } else {
            pages = [1];
            let s = Math.max(2, state.currentPage - 2);
            let e = Math.min(totalPages - 1, state.currentPage + 2);
            if (s > 2) pages.push('...');
            for (let i = s; i <= e; i++) pages.push(i);
            if (e < totalPages - 1) pages.push('...');
            pages.push(totalPages);
        }
        for (const p of pages) {
            const btn = document.createElement('button');
            btn.className = `page-btn ${p === state.currentPage ? 'active' : ''}`;
            btn.textContent = p;
            if (p !== '...') {
                btn.onclick = () => { state.currentPage = p; renderTable(); };
            } else { btn.disabled = true; }
            btns.appendChild(btn);
        }

        const next = document.createElement('button');
        next.className = 'page-btn'; next.textContent = '\u2192';
        next.disabled = state.currentPage >= totalPages;
        next.onclick = () => { state.currentPage++; renderTable(); };
        btns.appendChild(next);
    }

    // ==========================================
    // DETAIL MODAL  (v2.1 - Enhanced)
    // ==========================================

    function showDetail(idx) {
        const r = state.filteredResults[idx];
        if (!r) return;

        $('#modalTitle').textContent = `Detalle — Abonado ${r.cod_abonado}`;

        const vsc = r.vsoft;
        const wsp = r.wispro;

        let html = '';

        // ── COMPARISON TABLE ──
        html += `<div class="detail-section">
            <div class="detail-section-title"><span style="color:var(--orange);">&#9632;</span> Comparativa de Datos</div>
            <table class="detail-comparison-table">
                <thead>
                    <tr>
                        <th>Campo</th>
                        <th>VSoft</th>
                        <th>Wispro</th>
                        <th>Estado</th>
                    </tr>
                </thead>
                <tbody>`;

        // Row helper
        function cmpRow(label, vVal, wVal, status) {
            const icon = status === 'ok' ? '&#10003;' : (status === 'mismatch' ? '&#10007;' : '&mdash;');
            const cls = status === 'ok' ? 'match' : (status === 'mismatch' ? 'mismatch' : '');
            html += `<tr>
                <td style="font-weight:600">${label}</td>
                <td>${vVal || '<span class="empty">&mdash;</span>'}</td>
                <td>${wVal || '<span class="empty">&mdash;</span>'}</td>
                <td class="detail-value ${cls}">${icon}</td>
            </tr>`;
        }

        // Abonado
        const abMatch = wsp && normalizeAbonado(vsc.cod_abonado) === normalizeAbonado(wsp.custom_id);
        cmpRow('Abonado / ID', vsc.cod_abonado, wsp ? wsp.custom_id : '—', wsp ? (abMatch ? 'ok' : 'mismatch') : 'mismatch');

        // Cédula
        const cedMatch = wsp && normalizeCedula(vsc.cedula) === normalizeCedula(wsp.cedula);
        cmpRow('C&eacute;dula', vsc.cedula, wsp ? wsp.cedula : '—', wsp ? (cedMatch ? 'ok' : 'mismatch') : 'mismatch');

        // Nombre
        const nmCheck = wsp ? namesMatch(vsc.nombre_completo, wsp.name) : null;
        cmpRow('Nombre', vsc.nombre_completo, wsp ? wsp.name : '—', nmCheck === true ? 'ok' : (nmCheck === false ? 'mismatch' : ''));

        // Teléfonos
        const phCheck = wsp ? phonesMatch(vsc.telefonos, [wsp.phone, wsp.phone_mobile].filter(Boolean)) : null;
        cmpRow('Tel&eacute;fonos', vsc.telefonos.join(', ') || '—', wsp ? [wsp.phone, wsp.phone_mobile].filter(Boolean).join(', ') || '—' : '—',
            phCheck === true ? 'ok' : (phCheck === false ? 'mismatch' : ''));

        // Dirección
        const addrMatch = wsp && vsc.direccion && wsp.address ? (() => {
            const wv = normalizeName(vsc.direccion).split(' ').filter(w => w.length > 3);
            const ww = normalizeName(wsp.address).split(' ').filter(w => w.length > 3);
            return wv.filter(w => ww.some(x => x.includes(w) || w.includes(x))).length >= 2;
        })() : null;
        cmpRow('Direcci&oacute;n', vsc.direccion || '—', wsp ? (wsp.address || '—') : '—', addrMatch === true ? 'ok' : (addrMatch === false ? 'mismatch' : ''));

        // Email
        const emailV = vsc.email || '—';
        const emailW = (wsp && wsp.email) || '—';
        const emailMatch = emailV !== '—' && emailW !== '—' && normalizeName(emailV) === normalizeName(emailW);
        cmpRow('Email', emailV, emailW, emailMatch ? 'ok' : (emailV !== '—' && emailW !== '—' ? 'mismatch' : ''));

        // Barrio / Zona
        cmpRow('Barrio / Zona', vsc.barrio || '—', wsp ? (wsp.zone_name || '—') : '—', '');

        // ── PLAN VALUES ──
        html += `<tr class="detail-section-divider"><td colspan="4"><strong>Valores de Planes (Internet + TV = Total)</strong></td></tr>`;

        // Internet
        const intVal = vsc.contratos.internet ? vsc.contratos.internet.valor : 0;
        const intW = wsp ? wsp.internet_plan_value : 0;
        const intSt = (intVal > 0 && intW > 0) ? valuesMatch(intVal, intW) : ((intVal === 0 && intW === 0) ? 'ok' : 'mismatch');
        cmpRow('Plan Internet', intVal > 0 ? formatCOP(intVal) + (vsc.contratos.internet && vsc.contratos.internet.plan_name ? ` (${vsc.contratos.internet.plan_name})` : '') : 'Sin contrato I',
            intW > 0 ? formatCOP(intW) + (wsp.internet_plan_name ? ` (${wsp.internet_plan_name})` : '') : '$0 (sin plan)',
            intSt);

        // TV
        const tvVal = vsc.contratos.tv ? vsc.contratos.tv.valor : 0;
        const tvW = wsp ? wsp.tv_plan_value : 0;
        cmpRow('Plan TV', tvVal > 0 ? formatCOP(tvVal) + (vsc.contratos.tv && vsc.contratos.tv.plan_name ? ` (${vsc.contratos.tv.plan_name})` : '') : 'Sin contrato T',
            tvW > 0 ? formatCOP(tvW) : '$0',
            (tvVal > 0 && tvW > 0) ? valuesMatch(tvVal, tvW) : '');

        // Total
        const vscTotal = intVal + tvVal;
        const wspTotal = wsp ? (wsp.total_plan_value || 0) : 0;
        const totSt = (vscTotal > 0 && wspTotal > 0) ? valuesMatch(vscTotal, wspTotal) : ((vscTotal === 0 && wspTotal === 0) ? 'ok' : 'mismatch');
        cmpRow('<strong>TOTAL PLAN</strong>', formatCOP(vscTotal), formatCOP(wspTotal), totSt);

        // Saldo
        cmpRow('Saldo Abonado', formatCOP(vsc.saldo_abonado), 'N/A', '');

        // Período facturado
        const pf = vsc.per_facturado;
        const pp = vsc.per_pagado;
        const pfFormatted = (pf && pf.length >= 6) ? pf.substring(0,4) + '-' + pf.substring(4,6) : '—';
        const ppFormatted = (pp && pp.length >= 6) ? pp.substring(0,4) + '-' + pp.substring(4,6) : '—';
        cmpRow('Per. Facturado', pfFormatted, '—', '');
        cmpRow('Per. Pagado', ppFormatted, '—', '');

        html += `</tbody></table></div>`;

        // ── MATCH INFO ──
        if (r.match_method) {
            html += `<div class="detail-section">
                <div class="detail-section-title"><span style="color:var(--green);">&#9632;</span> M&eacute;todo de B&uacute;squeda</div>
                <p style="font-size:13px;color:var(--gray-600);">${r.match_method}</p>
            </div>`;
        }

        // ── INCONGRUITIES ──
        const realIncs = r.incongruities.filter(i => i.type !== 'info');
        if (realIncs.length > 0) {
            html += `<div class="detail-section">
                <div class="detail-section-title"><span style="color:var(--red);">&#9632;</span> Incongruidades (${realIncs.length})</div>
                <ul class="incongruity-list">
                    ${realIncs.map(inc => {
                        const cls = inc.type === 'critico' ? 'incongruity-crit' : (inc.type === 'error' ? 'incongruity-err' : 'incongruity-warn');
                        const icon = inc.type === 'critico' ? '!!' : (inc.type === 'error' ? '!' : '?');
                        return `<li class="${cls}">
                            <span class="incongruity-icon">${icon}</span>
                            <div><strong>${inc.field}</strong><br>
                            <span style="font-size:12px;color:var(--gray-500);">${inc.detail}</span><br>
                            <span style="font-size:11px;"><span style="color:var(--orange);">VSoft:</span> ${inc.vsoft_val || '—'} &nbsp;|&nbsp; <span style="color:var(--blue);">Wispro:</span> ${inc.wispro_val || '—'}</span></div>
                        </li>`;
                    }).join('')}
                </ul>
            </div>`;
        }

        // ── WISPRO RAW DATA ──
        if (wsp) {
            html += `<div class="detail-section">
                <div class="detail-section-title"><span style="color:var(--blue);">&#9632;</span> Datos Completos Wispro</div>
                <div class="detail-grid">
                    <div class="detail-item"><span class="detail-label">ID Wispro</span><span class="detail-value">${wsp.id ? wsp.id.substring(0,8) + '...' : '—'}</span></div>
                    <div class="detail-item"><span class="detail-label">ID Personalizable</span><span class="detail-value">${wsp.custom_id}</span></div>
                    <div class="detail-item"><span class="detail-label">C&eacute;dula</span><span class="detail-value">${wsp.cedula}</span></div>
                    <div class="detail-item"><span class="detail-label">Nombre</span><span class="detail-value">${wsp.name}</span></div>
                    <div class="detail-item"><span class="detail-label">Ciudad</span><span class="detail-value">${wsp.city || '—'}</span></div>
                    <div class="detail-item"><span class="detail-label">Departamento</span><span class="detail-value">${wsp.state || '—'}</span></div>
                    <div class="detail-item"><span class="detail-label">Tel&eacute;fono</span><span class="detail-value">${wsp.phone || '—'}</span></div>
                    <div class="detail-item"><span class="detail-label">Celular</span><span class="detail-value">${wsp.phone_mobile || '—'}</span></div>
                    <div class="detail-item"><span class="detail-label">Email</span><span class="detail-value">${wsp.email || '—'}</span></div>
                    <div class="detail-item"><span class="detail-label">Contratos</span><span class="detail-value">${wsp.contract_count || 0}</span></div>
                    <div class="detail-item"><span class="detail-label">Plan Internet</span><span class="detail-value">${wsp.internet_plan_name || '—'}</span></div>
                    <div class="detail-item"><span class="detail-label">Valor Internet</span><span class="detail-value">${wsp.internet_plan_value > 0 ? formatCOP(wsp.internet_plan_value) : '$0'}</span></div>
                    <div class="detail-item"><span class="detail-label">Valor TV</span><span class="detail-value">${wsp.tv_plan_value > 0 ? formatCOP(wsp.tv_plan_value) : '$0'}</span></div>
                    <div class="detail-item"><span class="detail-label">Total Plan</span><span class="detail-value" style="font-weight:700;color:var(--orange)">${wsp.total_plan_value > 0 ? formatCOP(wsp.total_plan_value) : '$0'}</span></div>
                </div>
            </div>`;
        }

        $('#modalBody').innerHTML = html;
        $('#modalOverlay').style.display = 'flex';
    }

    // ==========================================
    // EXPORT
    // ==========================================

    function exportCSV() {
        const headers = ['Severidad','Abonado','Cedula','Nombre VSoft','Nombre Wispro','Total VSoft','Total Wispro','Campo','Detalle'];
        const rows = state.filteredResults.flatMap(r => {
            const realIncs = r.incongruities.filter(i => i.type !== 'info');
            if (realIncs.length === 0) {
                return [[r.severity, r.cod_abonado, r.cedula, r.nombre_vsoft, r.nombre_wispro, r.total_vsoft, r.total_wispro, '—', 'Sin incongruencias']];
            }
            return realIncs.map(i => [r.severity, r.cod_abonado, r.cedula, r.nombre_vsoft, r.nombre_wispro, r.total_vsoft, r.total_wispro, i.field, i.detail]);
        });
        const csv = [headers, ...rows].map(row => row.map(c => `"${String(c).replace(/"/g,'""')}"`).join(',')).join('\n');
        downloadFile(csv, 'incongruities_cartera.csv', 'text/csv;charset=utf-8;');
    }

    function exportExcel() {
        const headers = ['Severidad','Abonado','Cedula','Nombre VSoft','Nombre Wispro','Total VSoft','Total Wispro','Campo','Detalle'];
        let html = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="UTF-8"></head><body><table>';
        html += '<tr>' + headers.map(h => `<th style="background:#1B2A4A;color:#fff;font-weight:bold;padding:5px 8px;">${h}</th>`).join('') + '</tr>';
        for (const r of state.filteredResults) {
            const bg = { ok:'#ECFDF5', advertencia:'#FFFBEB', error:'#FEF2F2', critico:'#FEE2E2', info:'#F8FAFC' }[r.severity] || '#fff';
            const realIncs = r.incongruities.filter(i => i.type !== 'info');
            if (realIncs.length === 0) {
                html += `<tr style="background:${bg}"><td>OK</td><td>${r.cod_abonado}</td><td>${r.cedula}</td><td>${r.nombre_vsoft}</td><td>${r.nombre_wispro}</td><td>${r.total_vsoft}</td><td>${r.total_wispro}</td><td>—</td><td>Sin incongruencias</td></tr>`;
            } else {
                for (const i of realIncs) {
                    html += `<tr style="background:${bg}"><td>${r.severity}</td><td>${r.cod_abonado}</td><td>${r.cedula}</td><td>${r.nombre_vsoft}</td><td>${r.nombre_wispro}</td><td>${r.total_vsoft}</td><td>${r.total_wispro}</td><td>${i.field}</td><td>${i.detail}</td></tr>`;
                }
            }
        }
        html += '</table></body></html>';
        downloadFile(html, 'incongruities_cartera.xls', 'application/vnd.ms-excel');
    }

    function downloadFile(content, filename, mimeType) {
        const blob = new Blob(['\uFEFF' + content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    // ==========================================
    // MAIN PROCESS
    // ==========================================

    async function startProcess() {
        if (!state.vsoftFile) return;
        clearLog();

        try {
            // Step 1: Parse VSoft
            addLog('Paso 1: Parseando archivo VSoft...', 'info');
            setStep(2);
            const vsoftClients = await parseVSoftFile(state.vsoftFile);
            state.vsoftClients = vsoftClients;

            // Step 2: Fetch Wispro clients
            addLog('Paso 2: Conectando con Wispro Cloud...', 'info');
            setStep(3);
            const rawWisproClients = await fetchWisproClients();

            // Step 3: Enrich with contracts + plans
            addLog('Paso 3: Obteniendo contratos y planes...', 'info');
            const enrichedClients = await enrichWisproClients(rawWisproClients);

            // Store ALL enriched clients
            state.allWisproEnriched = enrichedClients;
            state.wisproClients = enrichedClients;
            addLog('Total clientes Wispro para comparar: ' + enrichedClients.length, 'info');

            // Step 4: Compare
            addLog('Paso 4: Comparando datos...', 'info');
            const results = compareData(vsoftClients, enrichedClients);

            // Display
            displayResults(results);

        } catch (err) {
            addLog('Error: ' + err.message, 'error');
            updateWisproStatus('error', 'Error: ' + err.message);
            setStep(2);
            console.error(err);
        }
    }

    // ==========================================
    // EVENT LISTENERS
    // ==========================================

    function initEvents() {
        $$('.filter-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                $$('.filter-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                state.activeFilter = btn.dataset.filter;
                state.currentPage = 1;
                applyFilters();
                renderTable();
            });
        });

        $('#searchInput').addEventListener('input', (e) => {
            state.searchQuery = e.target.value;
            state.currentPage = 1;
            applyFilters();
            renderTable();
        });

        $$('.results-table th[data-sort]').forEach(th => {
            th.addEventListener('click', () => {
                const field = th.dataset.sort;
                if (state.sortBy === field) {
                    state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
                } else {
                    state.sortBy = field;
                    state.sortDir = 'asc';
                }
                $$('.results-table th').forEach(h => h.classList.remove('sort-asc', 'sort-desc'));
                th.classList.add(state.sortDir === 'asc' ? 'sort-asc' : 'sort-desc');
                applyFilters();
                renderTable();
            });
        });

        $('#btnExportCSV').addEventListener('click', exportCSV);
        $('#btnExportExcel').addEventListener('click', exportExcel);

        $('#modalClose').addEventListener('click', () => { $('#modalOverlay').style.display = 'none'; });
        $('#modalOverlay').addEventListener('click', (e) => {
            if (e.target === $('#modalOverlay')) $('#modalOverlay').style.display = 'none';
        });
    }

    // ==========================================
    // TAB SWITCHING
    // ==========================================

    function initTabs() {
        document.querySelectorAll('.tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.dataset.tab;
                document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                document.querySelectorAll('.main-content').forEach(m => m.style.display = 'none');
                const target = document.getElementById('tab-' + tab);
                if (target) target.style.display = '';
            });
        });
    }

    // ==========================================
    // SUB-TAB NAV (V1.3 - CUMPLIMIENTO)
    // Barra de pestañas secundaria - ROBUSTA
    // ==========================================

    function initSubtabs() {
        const btns = document.querySelectorAll('#subtabNav .subtab-btn');
        console.log('[NEXO V1.3] initSubtabs() - botones encontrados:', btns.length);

        if (btns.length === 0) {
            console.warn('[NEXO V1.3] No se encontraron botones .subtab-btn dentro #subtabNav');
            return;
        }

        // Asegurar estado inicial: primer subtab visible
        btns.forEach(b => {
            b.classList.remove('active');
        });
        if (btns[0]) btns[0].classList.add('active');

        document.querySelectorAll('.subtab-content').forEach(panel => {
            if (panel.id === 'subtab-royalnet-wispro') {
                panel.style.display = 'block';
            } else {
                panel.style.display = 'none';
            }
        });

        // Vincular clicks
        btns.forEach(btn => {
            btn.addEventListener('click', function(e) {
                e.preventDefault();
                e.stopPropagation();

                const tabId = this.getAttribute('data-subtab');
                if (!tabId) return;

                console.log('[NEXO V1.3] Subtab clickeado:', tabId);

                // 1) Desactivar todos los botones
                btns.forEach(b => {
                    b.classList.remove('active');
                    b.style.color = 'var(--gray-500)';
                    b.style.fontWeight = '500';
                    b.style.borderBottom = '3px solid transparent';
                });

                // 2) Activar botón clickeado
                this.classList.add('active');
                this.style.color = 'var(--orange)';
                this.style.fontWeight = '600';
                this.style.borderBottom = '3px solid var(--orange)';

                // 3) Mostrar/ocultar paneles
                document.querySelectorAll('.subtab-content').forEach(panel => {
                    if (panel.id === 'subtab-' + tabId) {
                        panel.style.display = 'block';
                    } else {
                        panel.style.display = 'none';
                    }
                });
            });
        });

        console.log('[NEXO V1.3] Subtabs inicializados correctamente');

        // Exponer función global para cumplimiento.js
        window._nexoSwitchSubTab = function(tabId) {
            console.log('[NEXO V1.3] _nexoSwitchSubTab:', tabId);
            // Activar botón correspondiente
            btns.forEach(b => {
                const isTarget = b.getAttribute('data-subtab') === tabId;
                b.classList.toggle('active', isTarget);
                if (isTarget) {
                    b.style.color = 'var(--orange)';
                    b.style.fontWeight = '600';
                    b.style.borderBottom = '3px solid var(--orange)';
                } else {
                    b.style.color = 'var(--gray-500)';
                    b.style.fontWeight = '500';
                    b.style.borderBottom = '3px solid transparent';
                }
            });
            // Mostrar/ocultar paneles
            document.querySelectorAll('.subtab-content').forEach(panel => {
                if (panel.id === 'subtab-' + tabId) {
                    panel.style.display = 'block';
                } else {
                    panel.style.display = 'none';
                }
            });
        };
    }

    // ==========================================
    // INIT
    // ==========================================

    /**
     * Check cache status and update UI indicator.
     * v19.2: Graceful handling — no more 503 errors on every page load.
     * Called on page load to show when cache was last updated.
     */
    async function checkCacheStatus() {
        try {
            const resp = await fetch('load.php?file=status');
            if (resp.ok) {
                const status = await resp.json();
                // v19.2: Handle empty cache gracefully
                if (status.status === 'empty' || !status.last_update) {
                    const indicator = $('#cacheIndicator');
                    if (indicator) {
                        indicator.className = 'cache-indicator cache-stale';
                        indicator.title = 'Cache vacio. Presiona "Actualizar Cache" para descargar datos de Wispro.';
                        indicator.innerHTML = '<span class="cache-dot"></span> Sin datos <small>(presiona Actualizar Cache)</small>';
                    }
                    return;
                }
                updateCacheIndicator(status);
                return;
            }
        } catch(e) {
            console.warn('[NEXO] Error al verificar cache:', e.message);
        }

        // Network error or server unavailable
        const indicator = $('#cacheIndicator');
        if (indicator) {
            indicator.className = 'cache-indicator cache-stale';
            indicator.title = 'No se pudo conectar al servidor de cache.';
            indicator.innerHTML = '<span class="cache-dot"></span> Sin conexion';
        }
    }

    function updateCacheIndicator(status) {
        const indicator = $('#cacheIndicator');
        if (!indicator) return;

        const lastUpdate = status.last_update;
        const timestamp = status.timestamp;
        const ageHours = timestamp ? Math.round((Date.now() / 1000 - timestamp) / 3600) : null;

        let cssClass = 'cache-fresh';
        let label = 'Cache actualizado';

        if (ageHours !== null) {
            if (ageHours > 48) {
                cssClass = 'cache-stale';
                label = 'Cache antiguo (' + ageHours + 'h)';
            } else if (ageHours > 24) {
                cssClass = 'cache-warning';
                label = 'Cache ' + ageHours + 'h';
            } else {
                label = 'Cache ' + (ageHours < 1 ? 'recién' : ageHours + 'h');
            }
        }

        indicator.className = 'cache-indicator ' + cssClass;
        indicator.title = 'Ultima actualizacion: ' + lastUpdate;
        indicator.innerHTML = '<span class="cache-dot"></span> ' + label +
            ' <small>(' + (status.clients || '?') + ' clientes, ' + (status.invoices || '?') + ' facturas, ' + (status.payments || '?') + ' pagos)</small>';


    }

    function init() {
        setStep(1);
        initUpload();
        initEvents();
        initTabs();
        initSubtabs();
        checkCacheStatus();
        // v16.1: Unified diagnostic + cache update button
        initCacheUpdateButton();
        // v18.0: Dark/light mode toggle
        initThemeToggle();
    }

    // ==========================================
    // CACHE UPDATE - MULTI-BAR AJAX MODAL (v16.0)
    // ==========================================

    // Download types in order
    const DL_TYPES = ['invoices', 'clients', 'contracts', 'plans', 'enrich_clients', 'payments'];
    const DL_LABELS = { clients: 'Clientes', contracts: 'Contratos', plans: 'Planes', invoices: 'Facturas', payments: 'Pagos', enrich_clients: 'Enriquecer Clientes' };
    const DL_ICONS = { clients: '#3B82F6', contracts: '#8B5CF6', plans: '#10B981', invoices: '#F59E0B', payments: '#F97316', enrich_clients: '#06B6D4' };
    let dlAbort = false;
    let dlTimerInterval = null;
    let dlTimerStartTime = null;

    // v18.0: Extracted timer functions to avoid double-timer risk
    function dlTimerStart() {
        if (dlTimerInterval) return; // Already running
        dlTimerStartTime = Date.now();
        dlTimerInterval = setInterval(function() {
            var elapsed = Math.floor((Date.now() - dlTimerStartTime) / 1000);
            var mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
            var secs = String(elapsed % 60).padStart(2, '0');
            var timerEl = $('#dlTimer');
            if (timerEl) timerEl.textContent = mins + ':' + secs;
        }, 1000);
    }

    // v18.0: Timer stops cleanly and shows final time
    function dlTimerStop() {
        if (dlTimerInterval) {
            clearInterval(dlTimerInterval);
            dlTimerInterval = null;
        }
        // Show final elapsed time frozen in the timer display
        if (dlTimerStartTime) {
            var elapsed = Math.floor((Date.now() - dlTimerStartTime) / 1000);
            var mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
            var secs = String(elapsed % 60).padStart(2, '0');
            var timerEl = $('#dlTimer');
            if (timerEl) timerEl.textContent = mins + ':' + secs;
        }
    }

    /**
     * Open the multi-bar download modal.
     * Replaces the old window.open popup approach.
     */
    function dlOpenModal() {
        const overlay = $('#dlModalOverlay');
        if (!overlay) return;

        dlAbort = false;

        // Reset all bars
        DL_TYPES.forEach(type => {
            const barEl = $(`#dlBar${type.charAt(0).toUpperCase() + type.slice(1)}`);
            const iconEl = $(`#dlIcon${type.charAt(0).toUpperCase() + type.slice(1)}`);
            const statusEl = $(`#dlStatus${type.charAt(0).toUpperCase() + type.slice(1)}`);
            const fillEl = $(`#dlFill${type.charAt(0).toUpperCase() + type.slice(1)}`);
            if (barEl) barEl.className = 'dl-bar-item';
            if (iconEl) iconEl.innerHTML = '<span class="dl-spinner"></span>';
            if (statusEl) { statusEl.textContent = 'Pendiente'; statusEl.className = 'dl-bar-status'; }
            if (fillEl) fillEl.style.width = '0%';
        });

        // Reset total
        $('#dlTotalBar').style.width = '0%';
        $('#dlTotalStep').textContent = 'Preparando...';
        $('#dlTotalPct').textContent = '0%';
        $('#dlLogArea').innerHTML = '';
        $('#dlFooter').style.display = 'none';
        $('#dlBtnDone').style.display = 'none';

        overlay.style.display = 'flex';

        // v18.0: Use centralized timer function
        dlTimerStart();
    }

    function dlCloseModal() {
        dlAbort = true;
        dlTimerStop();
        const overlay = $('#dlModalOverlay');
        if (overlay) overlay.style.display = 'none';
    }

    function dlAddLog(msg, type) {
        const logEl = $('#dlLogArea');
        if (!logEl) return;
        const typeClass = type ? ' dl-l-' + type : '';
        logEl.innerHTML += '<div class="dl-log-entry' + typeClass + '">[' + new Date().toLocaleTimeString('es-CO') + '] ' + msg + '</div>';
        logEl.scrollTop = logEl.scrollHeight;
    }

    function dlSetBar(type, state, statusText, pct) {
        const capType = type.charAt(0).toUpperCase() + type.slice(1);
        const barEl = $(`#dlBar${capType}`);
        const iconEl = $(`#dlIcon${capType}`);
        const statusEl = $(`#dlStatus${capType}`);
        const fillEl = $(`#dlFill${capType}`);

        if (!barEl) return;

        barEl.className = 'dl-bar-item';
        if (state === 'loading') barEl.classList.add('dl-active');
        else if (state === 'done') barEl.classList.add('dl-done');
        else if (state === 'skipped') barEl.classList.add('dl-skipped');
        else if (state === 'error') barEl.classList.add('dl-error');

        if (iconEl) {
            if (state === 'loading') iconEl.innerHTML = '<span class="dl-spinner"></span>';
            else if (state === 'done') iconEl.innerHTML = '&#10003;';
            else if (state === 'skipped') iconEl.innerHTML = '&#10003;';
            else if (state === 'error') iconEl.innerHTML = '&#10007;';
        }

        if (statusEl) {
            statusEl.textContent = statusText || '';
            statusEl.className = 'dl-bar-status';
            if (state === 'done') statusEl.classList.add('dl-s-ok');
            else if (state === 'skipped') statusEl.classList.add('dl-s-skip');
            else if (state === 'error') statusEl.classList.add('dl-s-err');
            else if (state === 'loading') statusEl.classList.add('dl-s-loading');
        }

        if (fillEl) {
            fillEl.style.width = (pct || 0) + '%';
        }
    }

    /**
     * v18.7: Update total progress bar based on current type index and within-type progress.
     * Distributes the 100% evenly across all types, with sub-progress within each.
     */
    function dlUpdateTotal(typeIndex, totalTypes, typePct) {
        var pctPerType = 100 / totalTypes;
        var total = Math.round(typeIndex * pctPerType + pctPerType * (typePct / 100));
        total = Math.min(total, 100);
        var stepEl = $('#dlTotalStep');
        if (stepEl && stepEl.textContent.indexOf('Descargando') >= 0) {
            // Keep the current step text, just update the percentage
        }
        $('#dlTotalBar').style.width = total + '%';
        $('#dlTotalPct').textContent = total + '%';
    }

    /**
     * v16.5: Helper - validate and parse JSON response from PHP
     * Returns parsed object or throws Error with diagnostic info.
     */
    async function dlFetchJSON(url, options) {
        var resp;
        var controller = new AbortController();
        var fetchTimeout;

        // v18.1: Add 50s timeout to prevent infinite waiting when PHP proxy returns 502
        try {
            fetchTimeout = setTimeout(function() { controller.abort(); }, 50000);
            resp = await fetch(url, Object.assign({}, options, { signal: controller.signal }));
        } catch (fetchErr) {
            clearTimeout(fetchTimeout);
            if (fetchErr.name === 'AbortError') {
                throw new Error('El servidor tardo mas de 50s en responder. El proxy nginx/php-fpm pudo haber agotado su timeout. Intenta nuevamente.');
            }
            throw new Error('Error de conexion con el servidor. Verifica que este en linea y que la URL sea correcta: ' + fetchErr.message);
        }
        clearTimeout(fetchTimeout);

        var contentType = resp.headers.get('content-type') || '';
        var respText = await resp.text();

        // Check for HTTP 5xx errors (server/gateway issues)
        if (resp.status >= 500) {
            var statusText = resp.statusText || '';
            // Detect common server errors and show user-friendly messages
            if (resp.status === 502 || statusText.indexOf('Bad Gateway') >= 0) {
                throw new Error('Error 502 Bad Gateway: El servidor PHP no esta disponible o Wispro API no responde. Intenta nuevamente en unos minutos.');
            } else if (resp.status === 503) {
                throw new Error('Error 503: Servicio no disponible temporalmente. El servidor puede estar sobrecargado. Intenta en unos minutos.');
            } else if (resp.status === 504) {
                throw new Error('Error 504 Gateway Timeout: La conexion con Wispro API agoto el tiempo de espera. Intenta nuevamente.');
            } else {
                throw new Error('Error HTTP ' + resp.status + ': El servidor retorno un error interno. Intenta nuevamente en unos minutos.');
            }
        }

        if (respText.charAt(0) !== '{' && respText.charAt(0) !== '[') {
            // Server returned HTML/error page instead of JSON
            var cleanedSnippet = respText
                .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '') // Remove CSS/style blocks
                .replace(/<[^>]*>/g, ' ') // Strip HTML tags
                .replace(/\/\*[\s\S]*?\*\//g, '') // Remove CSS comments
                .replace(/\s+/g, ' ')
                .trim()
                .substring(0, 200);

            var errMsg = 'El servidor devolvio HTML en vez de JSON.';
            if (cleanedSnippet) errMsg += ' Respuesta: ' + cleanedSnippet;
            if (contentType) errMsg += ' (Content-Type: ' + contentType + ')';
            throw new Error(errMsg);
        }

        return JSON.parse(respText);
    }

    /**
     * v16.5: Show Continue button and wait for user click.
     * Returns a Promise that resolves when user clicks Continue.
     */
    function dlWaitForContinue(label) {
        return new Promise(function(resolve) {
            var footerEl = $('#dlFooter');
            var btnContinue = $('#dlBtnContinue');
            var footerStats = $('#dlFooterStats');

            if (!footerEl || !btnContinue) { resolve(); return; }

            footerStats.innerHTML = '<strong>' + label + '</strong> completado. Haz clic en Continuar para seguir.';
            btnContinue.style.display = '';
            $('#dlBtnDone').style.display = 'none';
            footerEl.style.display = 'flex';

            // Remove previous listener by cloning
            var newBtn = btnContinue.cloneNode(true);
            btnContinue.parentNode.replaceChild(newBtn, btnContinue);

            newBtn.addEventListener('click', function() {
                newBtn.style.display = 'none';
                footerEl.style.display = 'none';
                resolve();
            });
        });
    }

    /**
     * v16.5: Download a single endpoint (non-chunked).
     * Used for enrich_clients (fast local processing).
     * v18.5: Now includes simulated progress animation while AJAX is pending.
     * Returns result object {status, count, message}.
     */
    async function dlDownloadSingle(type, label) {
        // v18.5: Simulated progress animation for enrich_clients
        var simPct = 5;
        var simInterval = setInterval(function() {
            if (simPct < 85) {
                simPct += Math.floor(Math.random() * 8) + 3;
                if (simPct > 85) simPct = 85;
                dlSetBar(type, 'loading', 'Procesando... (' + simPct + '%)', simPct);
            }
        }, 600);

        var data;
        try {
            data = await dlFetchJSON('ajax-download.php', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ type: type }),
            });
        } catch (err) {
            clearInterval(simInterval);
            throw err;
        }
        clearInterval(simInterval);

        // Append server logs
        if (data.logs && data.logs.length > 0) {
            data.logs.forEach(function(log) {
                var logType = 'info';
                if (log.type === 'OK') logType = 'ok';
                else if (log.type === 'SKIP') logType = 'skip';
                else if (log.type === 'ERROR') logType = 'error';
                else if (log.type === 'WARN') logType = 'warn';
                dlAddLog(log.msg, logType);
            });
        }

        if (data.error) {
            var detailMsg = data.message || 'Desconocido';
            if (data.file) detailMsg += ' (Archivo: ' + data.file + ', Linea: ' + data.line + ')';
            dlSetBar(type, 'error', 'Error: ' + detailMsg, 0);
            dlAddLog(label + ': ERROR - ' + detailMsg, 'error');
            return { status: 'error', message: detailMsg };
        } else if (data.status === 'skipped') {
            dlSetBar(type, 'skipped', 'Reutilizado (' + data.count + ' regs, ' + data.age_minutes + ' min)', 100);
            dlAddLog(label + ': Cache fresco (' + data.age_minutes + ' min). ' + data.count + ' registros reutilizados.', 'skip');
            return { status: 'skipped', count: data.count };
        } else {
            dlSetBar(type, 'done', data.count + ' registros (' + data.time + 's)', 100);
            dlAddLog(label + ': ' + data.count + ' registros descargados (' + data.time + 's)', 'ok');
            return { status: 'downloaded', count: data.count };
        }
    }

    /**
     * v18.5: Generic chunked download for contracts, plans, payments.
     * Same pattern as invoices/clients chunked download but for any endpoint type.
     * Backend returns 'partial' with pct/next_page/total_pages for progress updates.
     */
    async function dlDownloadGenericChunked(type, label, typeIndex, totalTypes) {
        var nextPage = 1;
        var totalPages = null;
        var errorRetries = 0;
        var maxErrorRetries = 5;

        while (nextPage !== null) {
            if (dlAbort) {
                dlAddLog('Descarga de ' + label + ' cancelada.', 'warn');
                return { status: 'error', message: 'Cancelada' };
            }

            try {
                // Calculate sub-progress for individual bar and total bar
                var subPct = totalPages ? Math.round((nextPage / totalPages) * 100) : 10;
                dlSetBar(type, 'loading', 'Pag. ' + nextPage + (totalPages ? '/' + totalPages : '') + '...', subPct);
                dlUpdateTotal(typeIndex, totalTypes, subPct);

                var data = await dlFetchJSON('ajax-download.php', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ type: type, start_page: nextPage }),
                });

                // Append server logs
                if (data.logs && data.logs.length > 0) {
                    data.logs.forEach(function(log) {
                        var logType = 'info';
                        if (log.type === 'OK') logType = 'ok';
                        else if (log.type === 'SKIP') logType = 'skip';
                        else if (log.type === 'ERROR') logType = 'error';
                        else if (log.type === 'WARN') logType = 'warn';
                        dlAddLog(log.msg, logType);
                    });
                }

                if (data.error) {
                    errorRetries++;
                    if (errorRetries <= maxErrorRetries && data.next_page) {
                        dlAddLog('Reintentando desde pagina ' + data.next_page + ' (intento ' + errorRetries + '/' + maxErrorRetries + ')...', 'warn');
                        await new Promise(function(resolve) { setTimeout(resolve, 5000); });
                        nextPage = data.next_page;
                        continue;
                    }
                    dlSetBar(type, 'error', 'Error: ' + (data.message || 'Desconocido'), 0);
                    dlAddLog(label + ': ERROR - ' + (data.message || 'Desconocido'), 'error');
                    return { status: 'error', message: data.message || 'Desconocido' };
                }

                errorRetries = 0;

                if (data.status === 'downloaded') {
                    dlSetBar(type, 'done', data.count + ' registros (' + data.time + 's)', 100);
                    dlAddLog(label + ': ' + data.count + ' registros descargados (' + data.time + 's)', 'ok');
                    return { status: 'downloaded', count: data.count };
                } else if (data.status === 'partial') {
                    totalPages = data.total_pages;
                    var pct = data.pct || 0;
                    dlSetBar(type, 'loading', data.downloaded + ' regs (' + pct + '%)', pct);
                    dlUpdateTotal(typeIndex, totalTypes, pct);
                    nextPage = data.next_page;
                    await new Promise(function(resolve) { setTimeout(resolve, 1000); });
                } else if (data.status === 'skipped') {
                    dlSetBar(type, 'skipped', 'Cache (' + data.count + ' regs, ' + data.age_minutes + ' min)', 100);
                    dlAddLog(label + ': Cache fresco (' + data.age_minutes + ' min). ' + data.count + ' registros reutilizados.', 'skip');
                    return { status: 'skipped', count: data.count };
                } else {
                    dlSetBar(type, 'error', 'Respuesta inesperada', 0);
                    return { status: 'error', message: 'Respuesta inesperada del servidor' };
                }

            } catch (err) {
                errorRetries++;
                if (errorRetries <= maxErrorRetries) {
                    dlAddLog('Error de conexion en ' + label + ', reintentando (' + errorRetries + '/' + maxErrorRetries + ')...', 'warn');
                    await new Promise(function(resolve) { setTimeout(resolve, 5000); });
                    continue;
                }
                dlSetBar(type, 'error', 'Error: ' + err.message, 0);
                dlAddLog(label + ': FALLO - ' + err.message, 'error');
                return { status: 'error', message: err.message };
            }
        }

        return { status: 'error', message: 'Descarga incompleta' };
    }

    /**
     * v16.6: Download invoices in chunks (10 pages per AJAX call).
     * v18.7: Now updates total progress bar during chunks.
     * Wispro pagination bug FIXED: real pages = ceil(total_records / per_page), not API's total_pages.
     */
    async function dlDownloadInvoicesChunked(typeIndex, totalTypes) {
        var type = 'invoices';
        var label = 'Facturas';
        var nextPage = 1;
        var totalPages = null;
        var totalRecords = 0;
        var totalCount = 0;
        var errorRetries = 0;
        var maxErrorRetries = 5;

        while (nextPage !== null) {
            if (dlAbort) {
                dlAddLog('Descarga de facturas cancelada.', 'warn');
                return { status: 'error', message: 'Cancelada' };
            }

            try {
                // v18.7: Calculate sub-progress for total bar
                var subPct = totalPages ? Math.round((nextPage / totalPages) * 100) : 10;
                dlSetBar(type, 'loading', 'Pag. ' + nextPage + (totalPages ? '/' + totalPages : '') + '...', subPct);
                dlUpdateTotal(typeIndex, totalTypes, subPct);

                var data = await dlFetchJSON('ajax-download.php', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ type: type, start_page: nextPage }),
                });

                // Append server logs
                if (data.logs && data.logs.length > 0) {
                    data.logs.forEach(function(log) {
                        var logType = 'info';
                        if (log.type === 'OK') logType = 'ok';
                        else if (log.type === 'SKIP') logType = 'skip';
                        else if (log.type === 'ERROR') logType = 'error';
                        else if (log.type === 'WARN') logType = 'warn';
                        dlAddLog(log.msg, logType);
                    });
                }

                if (data.error) {
                    errorRetries++;
                    if (errorRetries <= maxErrorRetries && data.next_page) {
                        dlAddLog('Reintentando desde pagina ' + data.next_page + ' (intento ' + errorRetries + '/' + maxErrorRetries + ')...', 'warn');
                        await new Promise(function(resolve) { setTimeout(resolve, 5000); }); // v18.1: Reduced from 10s to 5s
                        nextPage = data.next_page;
                        continue;
                    }
                    dlSetBar(type, 'error', 'Error: ' + (data.message || 'Desconocido'), 0);
                    dlAddLog(label + ': ERROR - ' + (data.message || 'Desconocido'), 'error');
                    return { status: 'error', message: data.message || 'Desconocido' };
                }

                errorRetries = 0; // Reset on success
                totalCount = data.downloaded || totalCount;

                if (data.status === 'downloaded') {
                    // Complete!
                    dlSetBar(type, 'done', data.count + ' registros', 100);
                    dlAddLog(label + ': ' + data.count + ' registros descargados (completo)', 'ok');
                    return { status: 'downloaded', count: data.count };
                } else if (data.status === 'partial') {
                    // More pages needed
                    totalPages = data.total_pages;
                    totalRecords = data.total_records;
                    var pct = data.pct || 0;
                    dlSetBar(type, 'loading', data.downloaded + ' regs (' + pct + '%)', pct);
                    dlUpdateTotal(typeIndex, totalTypes, pct);
                    nextPage = data.next_page;
                    // v18.1: Delay between chunks - reduced from 2s to 1s
                    await new Promise(function(resolve) { setTimeout(resolve, 1000); });
                } else {
                    // Unknown status
                    dlSetBar(type, 'error', 'Respuesta inesperada', 0);
                    return { status: 'error', message: 'Respuesta inesperada del servidor' };
                }

            } catch (err) {
                errorRetries++;
                if (errorRetries <= maxErrorRetries) {
                    dlAddLog('Error de conexion en facturas, reintentando (' + errorRetries + '/' + maxErrorRetries + ')...', 'warn');
                    await new Promise(function(resolve) { setTimeout(resolve, 5000); }); // v18.1: Reduced from 10s to 5s
                    continue;
                }
                dlSetBar(type, 'error', 'Error: ' + err.message, 0);
                dlAddLog(label + ': FALLO - ' + err.message, 'error');
                return { status: 'error', message: err.message };
            }
        }

        return { status: 'error', message: 'Descarga incompleta' };
    }

    /**
     * v18.2: Download clients in chunks (5 pages per AJAX call).
     * v18.7: Now updates total progress bar during chunks.
     * Same pattern as invoices chunked download to avoid proxy timeout.
     * Client data is downloaded raw; enrichment is a separate step (enrich_clients type).
     */
    async function dlDownloadClientsChunked(typeIndex, totalTypes) {
        var type = 'clients';
        var label = 'Clientes';
        var nextPage = 1;
        var totalPages = null;
        var totalRecords = 0;
        var totalCount = 0;
        var errorRetries = 0;
        var maxErrorRetries = 5;

        while (nextPage !== null) {
            if (dlAbort) {
                dlAddLog('Descarga de clientes cancelada.', 'warn');
                return { status: 'error', message: 'Cancelada' };
            }

            try {
                // v18.7: Calculate sub-progress for total bar
                var subPct = totalPages ? Math.round((nextPage / totalPages) * 100) : 10;
                dlSetBar(type, 'loading', 'Pag. ' + nextPage + (totalPages ? '/' + totalPages : '') + '...', subPct);
                dlUpdateTotal(typeIndex, totalTypes, subPct);

                var data = await dlFetchJSON('ajax-download.php', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ type: type, start_page: nextPage }),
                });

                // Append server logs
                if (data.logs && data.logs.length > 0) {
                    data.logs.forEach(function(log) {
                        var logType = 'info';
                        if (log.type === 'OK') logType = 'ok';
                        else if (log.type === 'SKIP') logType = 'skip';
                        else if (log.type === 'ERROR') logType = 'error';
                        else if (log.type === 'WARN') logType = 'warn';
                        dlAddLog(log.msg, logType);
                    });
                }

                if (data.error) {
                    errorRetries++;
                    if (errorRetries <= maxErrorRetries && data.next_page) {
                        dlAddLog('Reintentando desde pagina ' + data.next_page + ' (intento ' + errorRetries + '/' + maxErrorRetries + ')...', 'warn');
                        await new Promise(function(resolve) { setTimeout(resolve, 5000); });
                        nextPage = data.next_page;
                        continue;
                    }
                    dlSetBar(type, 'error', 'Error: ' + (data.message || 'Desconocido'), 0);
                    dlAddLog(label + ': ERROR - ' + (data.message || 'Desconocido'), 'error');
                    return { status: 'error', message: data.message || 'Desconocido' };
                }

                errorRetries = 0;
                totalCount = data.downloaded || totalCount;

                if (data.status === 'downloaded') {
                    dlSetBar(type, 'done', data.count + ' registros', 100);
                    dlAddLog(label + ': ' + data.count + ' registros descargados (completo)', 'ok');
                    return { status: 'downloaded', count: data.count };
                } else if (data.status === 'partial') {
                    totalPages = data.total_pages;
                    totalRecords = data.total_records;
                    var pct = data.pct || 0;
                    dlSetBar(type, 'loading', data.downloaded + ' regs (' + pct + '%)', pct);
                    dlUpdateTotal(typeIndex, totalTypes, pct);
                    nextPage = data.next_page;
                    await new Promise(function(resolve) { setTimeout(resolve, 1000); });
                } else if (data.status === 'skipped') {
                    dlSetBar(type, 'skipped', 'Cache (' + data.count + ' regs, ' + data.age_minutes + ' min)', 100);
                    dlAddLog(label + ': Cache fresco. ' + data.count + ' registros reutilizados.', 'skip');
                    return { status: 'skipped', count: data.count };
                } else {
                    dlSetBar(type, 'error', 'Respuesta inesperada', 0);
                    return { status: 'error', message: 'Respuesta inesperada del servidor' };
                }

            } catch (err) {
                errorRetries++;
                if (errorRetries <= maxErrorRetries) {
                    dlAddLog('Error de conexion en clientes, reintentando (' + errorRetries + '/' + maxErrorRetries + ')...', 'warn');
                    await new Promise(function(resolve) { setTimeout(resolve, 5000); });
                    continue;
                }
                dlSetBar(type, 'error', 'Error: ' + err.message, 0);
                dlAddLog(label + ': FALLO - ' + err.message, 'error');
                return { status: 'error', message: err.message };
            }
        }

        return { status: 'error', message: 'Descarga incompleta' };
    }

    /**
     * v16.5: Run the sequential download with Continue button between endpoints.
     * v18.5: ALL endpoints now use chunked downloads (progressive progress bars).
     * Only enrich_clients uses single call with simulated progress.
     */
    async function dlRunDownload() {
        dlAddLog('Iniciando descarga de datos Wispro...', 'info');

        // v18.0: Ensure timer is running during download (no double-timer risk)
        if (!dlTimerInterval) {
            dlTimerStart();
        }

        const results = {};
        const totalTypes = DL_TYPES.length;
        let completedTypes = 0;
        let errorCount = 0;
        let skippedCount = 0;

        for (var i = 0; i < DL_TYPES.length; i++) {
            if (dlAbort) {
                dlAddLog('Descarga cancelada por el usuario.', 'warn');
                break;
            }

            var type = DL_TYPES[i];
            var label = DL_LABELS[type];

            // v18.7: Update total bar with starting progress for this type
            $('#dlTotalStep').textContent = 'Descargando ' + label + '... (' + (i + 1) + '/' + totalTypes + ')';
            dlUpdateTotal(i, totalTypes, 5);

            // Set individual bar to loading
            dlSetBar(type, 'loading', 'Descargando...', 5);

            var result;
            try {
                if (type === 'invoices') {
                    // v16.5: Invoices use chunked download to avoid 502
                    result = await dlDownloadInvoicesChunked(i, totalTypes);
                } else if (type === 'clients') {
                    // v18.2: Clients use chunked download to avoid proxy timeout
                    result = await dlDownloadClientsChunked(i, totalTypes);
                } else if (type === 'enrich_clients') {
                    // v18.5: Enrich is a fast local operation - single call with simulated progress
                    result = await dlDownloadSingle(type, label);
                } else {
                    // v18.5: Contracts, Plans, Payments now use chunked download with progressive progress
                    result = await dlDownloadGenericChunked(type, label, i, totalTypes);
                }
            } catch (err) {
                dlSetBar(type, 'error', 'Error: ' + err.message, 0);
                dlAddLog(label + ': FALLO - ' + err.message, 'error');
                result = { status: 'error', message: err.message };
            }

            results[type] = result;
            if (result.status === 'error') {
                errorCount++;
            } else if (result.status === 'skipped') {
                skippedCount++;
            }

            // v18.7: Update total bar to full completion for this type
            completedTypes++;
            dlUpdateTotal(i, totalTypes, 100);

            // v16.5: Show Continue button between endpoints (NOT after the last one)
            if (i < DL_TYPES.length - 1) {
                await dlWaitForContinue(label);
            }
        }

        // Finalize
        // v18.0: Stop timer and show final elapsed time
        dlTimerStop();

        var totalItems = Object.values(results).reduce(function(sum, r) { return sum + (r.count || 0); }, 0);
        var downloaded = Object.values(results).filter(function(r) { return r.status === 'downloaded'; }).length;
        var skipped = Object.values(results).filter(function(r) { return r.status === 'skipped'; }).length;

        $('#dlTotalStep').textContent = errorCount > 0 ? 'Completado con errores' : 'Completado';
        $('#dlTotalBar').style.width = '100%';
        $('#dlTotalPct').textContent = '100%';

        // Show footer
        const footerEl = $('#dlFooter');
        const footerStats = $('#dlFooterStats');
        const btnDone = $('#dlBtnDone');
        if (footerEl && footerStats && btnDone) {
            footerEl.style.display = 'flex';
            footerStats.innerHTML =
                '<strong>' + totalItems.toLocaleString('es-CO') + '</strong> registros totales &bull; ' +
                '<strong>' + downloaded + '</strong> descargados &bull; ' +
                '<strong>' + skipped + '</strong> reutilizados' +
                (errorCount > 0 ? ' &bull; <strong style="color:var(--red)">' + errorCount + '</strong> errores' : '');
            btnDone.style.display = '';
        }

        dlAddLog('Descarga finalizada. Total: ' + totalItems.toLocaleString('es-CO') + ' registros.', errorCount > 0 ? 'warn' : 'ok');

        // v16.4: Detailed error summary when downloads failed
        if (errorCount > 0) {
            var failedTypes = Object.keys(results).filter(function(k) { return results[k].status === 'error'; });
            if (failedTypes.length > 0) {
                dlAddLog('', 'info');
                dlAddLog('========== RESUMEN DE ERRORES ==========', 'error');
                failedTypes.forEach(function(failedType) {
                    var info = results[failedType];
                    var fLabel = DL_LABELS[failedType] || failedType;
                    dlAddLog(fLabel + ': ' + (info.message || 'Error desconocido'), 'error');
                });
                dlAddLog('', 'info');
                dlAddLog('POSIBLES CAUSAS:', 'warn');
                // v18.3: Timeout-specific guidance
                var hasTimeoutErrors = failedTypes.some(function(ft) {
                    var info = results[ft];
                    return info.message && (info.message.indexOf('timeout') !== -1 || info.message.indexOf('TIMEOUT') !== -1 || info.message.indexOf('timed out') !== -1);
                });
                if (hasTimeoutErrors) {
                    dlAddLog('CAUSA PRINCIPAL: Timeout de conexion con Wispro API', 'warn');
                    dlAddLog('Wispro Cloud no respondio a tiempo. Esto NO es un error del servidor', 'info');
                    dlAddLog('de Royalnet, sino de la API de Wispro que esta lenta o caida.', 'info');
                } else {
                    dlAddLog('POSIBLES CAUSAS:', 'warn');
                    dlAddLog('1. Wispro API temporalmente no disponible (HTTP 502/503/504)', 'info');
                    dlAddLog('2. Timeout de conexion - el servidor no respondio a tiempo', 'info');
                    dlAddLog('3. Wispro puede estar saturado por peticiones previas', 'info');
                }
                dlAddLog('', 'info');
                dlAddLog('QUE PUEDES HACER:', 'info');
                dlAddLog('1. Espera 5-10 minutos e intenta de nuevo (cache fresco < 2h se reutiliza)', 'info');
                dlAddLog('2. Si persiste mas de 30 min, Wispro puede estar en mantenimiento', 'info');
                dlAddLog('3. Verifica Wispro directamente: https://www.cloud.wispro.co', 'info');
                dlAddLog('4. Los endpoints que ya se descargaron correctamente se guardan en cache', 'info');
            }
        }

        // v18.0: Show "Cerrar" button that refreshes dashboard data on click
        if (btnDone) {
            var newDoneBtn = btnDone.cloneNode(true);
            btnDone.parentNode.replaceChild(newDoneBtn, btnDone);
            newDoneBtn.addEventListener('click', function() {
                dlCloseModal();
                // Refresh cache status indicator
                checkCacheStatus();
                // v1.3.24: Reload cumplimiento — reload() ahora detecta si el tab está oculto
                // y difiere la carga hasta que el usuario abra la pestaña (fix Chart.js display:none)
                if (window.CarteraCumplimiento && window.CarteraCumplimiento.reload) {
                    window.CarteraCumplimiento.reload();
                }
            });
        }

        // Update cache status
        checkCacheStatus();

        // Note: cumplimiento reload moved to Done button handler (v18.0)
    }

    /**
     * v16.1: Initialize the unified "Diagnostico + Actualizar" button.
     * Flow: Open modal -> Run diagnostics -> Show results -> Proceed or Cancel
     */
    function initCacheUpdateButton() {
        const btn = $('#btnUpdateCache');
        if (!btn) return;

        const BTN_IDLE = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M7 10V3m0 0L4 6m3-3l3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 9v2a2 2 0 002 2h6a2 2 0 002-2V9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg> Diagnostico + Actualizar';
        const BTN_BUSY = '<svg class="spinning" width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M7 10V3m0 0L4 6m3-3l3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 9v2a2 2 0 002 2h6a2 2 0 002-2V9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg> Analizando...';

        btn.addEventListener('click', function() {
            if (btn.classList.contains('cache-updating')) return;
            btn.classList.add('cache-updating');
            btn.innerHTML = BTN_BUSY;

            // Open modal in diagnostic mode
            dlOpenModalDiag();
            dlRunDiagnostic().then(function(diagResult) {
                // Diagnostics done, buttons shown in modal handle next steps
            }).catch(function(err) {
                btn.classList.remove('cache-updating');
                btn.innerHTML = BTN_IDLE;
            });

            // Wire close button
            const closeBtn = $('#dlBtnClose');
            if (closeBtn) closeBtn.onclick = function() { btn.classList.remove('cache-updating'); btn.innerHTML = BTN_IDLE; dlCloseModal(); };
        });
    }

    function initDiagnosticButton() {
        // v16.1: No longer needed - diagnostic is integrated into the unified button
    }

    // ==========================================
    // DIAGNOSTIC PHASE (v16.1)
    // ==========================================

    function dlOpenModalDiag() {
        const overlay = $('#dlModalOverlay');
        if (!overlay) return;
        dlAbort = false;

        // Reset diagnostic section
        $('#dlDiagSection').style.display = '';
        $('#dlDownloadSection').style.display = 'none';
        $('#dlDiagTitle').textContent = 'Ejecutando diagnostico...';
        $('#dlDiagBody').innerHTML = '<div style="text-align:center;padding:16px;color:var(--gray-400)"><span class="dl-spinner" style="width:20px;height:20px;border-width:2px;display:inline-block"></span><p style="margin-top:8px;font-size:13px">Verificando conexion con Wispro API...</p></div>';
        $('#dlDiagActions').style.display = 'none';
        $('#dlBtnProceed').style.display = 'none';
        $('#dlBtnRetry').style.display = 'none';

        // Reset download bars (hidden)
        DL_TYPES.forEach(function(type) {
            const capType = type.charAt(0).toUpperCase() + type.slice(1);
            var barEl = $('#dlBar' + capType);
            var iconEl = $('#dlIcon' + capType);
            var statusEl = $('#dlStatus' + capType);
            var fillEl = $('#dlFill' + capType);
            if (barEl) barEl.className = 'dl-bar-item';
            if (iconEl) iconEl.innerHTML = '<span class="dl-spinner"></span>';
            if (statusEl) { statusEl.textContent = 'Pendiente'; statusEl.className = 'dl-bar-status'; }
            if (fillEl) fillEl.style.width = '0%';
        });
        $('#dlTotalBar').style.width = '0%';
        $('#dlTotalStep').textContent = 'Preparando...';
        $('#dlTotalPct').textContent = '0%';
        $('#dlLogArea').innerHTML = '';
        $('#dlFooter').style.display = 'none';
        $('#dlBtnDone').style.display = 'none';

        overlay.style.display = 'flex';
    }

    async function dlRunDiagnostic() {
        const btn = $('#btnUpdateCache');
        const diagBody = $('#dlDiagBody');
        const diagTitle = $('#dlDiagTitle');
        const diagActions = $('#dlDiagActions');
        const btnProceed = $('#dlBtnProceed');
        const btnRetry = $('#dlBtnRetry');
        const btnCancelDiag = $('#dlBtnCancelDiag');

        try {
            const resp = await fetch('diag-check.php');
            if (!resp.ok) {
                throw new Error('HTTP ' + resp.status + ' al ejecutar diagnostico del servidor');
            }

            // v16.2: Check Content-Type before parsing - server may return HTML on PHP errors
            const contentType = resp.headers.get('Content-Type') || '';
            const responseText = await resp.text();

            if (contentType.indexOf('application/json') === -1 && responseText.charAt(0) !== '{') {
                // Server returned HTML instead of JSON (PHP fatal error, 500 page, etc.)
                var snippet = responseText.substring(0, 500);
                // Try to extract useful info from HTML error pages
                var titleMatch = responseText.match(/<title[^>]*>(.*?)<\/title>/i);
                var errorMatch = responseText.match(/<h1[^>]*>(.*?)<\/h1>/i) || responseText.match(/<h2[^>]*>(.*?)<\/h2>/i);
                var titleInfo = titleMatch ? titleMatch[1].replace(/<[^>]*>/g, '').trim() : '';
                var errorInfo = errorMatch ? errorMatch[1].replace(/<[^>]*>/g, '').trim() : '';
                // Extract body text
                var bodyText = responseText.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                var bodySnippet = bodyText.substring(0, 300);

                var diagMsg = 'El servidor devolvio HTML en vez de JSON.';
                if (titleInfo) diagMsg += '\nTitulo de la pagina: ' + titleInfo;
                if (errorInfo) diagMsg += '\nError detectado: ' + errorInfo;
                diagMsg += '\n\nContenido recibido (primeros 500 caracteres):\n' + snippet;
                diagMsg += '\n\nCausas probables:\n';
                diagMsg += '1. Error fatal de PHP en diag-check.php (version incompatible, extension faltante)\n';
                diagMsg += '2. El servidor no tiene PHP activo para ese directorio\n';
                diagMsg += '3. Archivo .htaccess redirigiendo a una pagina de error\n';
                diagMsg += '4. El archivo diag-check.php no existe o tiene permisos incorrectos\n';
                diagMsg += '\nAccion recomendada: Accede directamente a diag-check.php en el navegador para ver el error completo.';

                throw new Error(diagMsg);
            }

            var data;
            try {
                data = JSON.parse(responseText);
            } catch (parseErr) {
                // v1.3.23: Doble validación — intentar extraer JSON si hay warnings PHP antes
                var jsonStart = responseText.indexOf('{');
                if (jsonStart > 0) {
                    console.warn('[NEXO v1.3.23] JSON.parse falló, intentando extraer desde posicion ' + jsonStart + ' (posible warning PHP antes del JSON)');
                    try {
                        data = JSON.parse(responseText.substring(jsonStart));
                        console.log('[NEXO v1.3.23] JSON extraído exitosamente después de omitir ' + jsonStart + ' caracteres de warning PHP');
                        // Validación doble: verificar que el objeto tiene las keys esperadas
                        if (data && typeof data === 'object' && ('ok' in data) && ('api_pass' in data)) {
                            console.log('[NEXO v1.3.23] Doble validación OK — objeto tiene keys esperadas (ok, api_pass)');
                            addLog('Nota: Se detectaron advertencias PHP antes del JSON del diagnóstico. El servidor necesita revisión (v1.3.23).', 'warn');
                        } else {
                            console.warn('[NEXO v1.3.23] JSON extraído pero no tiene estructura esperada de diag-check');
                            throw new Error('JSON extraído no tiene estructura valida de diagnostico (faltan keys ok/api_pass). Primeros 300 caracteres: ' + responseText.substring(0, 300));
                        }
                    } catch (extractErr) {
                        throw new Error('La respuesta del servidor no es JSON valido. Primeros 300 caracteres: ' + responseText.substring(0, 300));
                    }
                } else {
                    throw new Error('La respuesta del servidor no es JSON valido. Primeros 300 caracteres: ' + responseText.substring(0, 300));
                }
            }

            // v1.3.23: Doble validación — verificar integridad del objeto diagnostic
            if (!data || typeof data !== 'object') {
                throw new Error('El JSON del diagnostico no contiene un objeto valido.');
            }
            var expectedKeys = ['ok', 'api_pass', 'api_failing_count', 'recommendation', 'php_checks', 'api_tests'];
            var missingKeys = expectedKeys.filter(function(k) { return !(k in data); });
            if (missingKeys.length > 0) {
                console.warn('[NEXO v1.3.23] Keys faltantes en diagnostico: ' + missingKeys.join(', '));
                addLog('Advertencia: El diagnóstico no contiene todas las secciones esperadas: ' + missingKeys.join(', '), 'warn');
            }

            // Render diagnostic results
            dlRenderDiagnostic(data);

            // Show actions based on results
            diagActions.style.display = 'flex';

            // v18.3: Detect Wispro timeout patterns
            var allTimeouts = true;
            var timeoutCount = 0;
            if (data.api_tests && data.api_tests.length > 0) {
                data.api_tests.forEach(function(t) {
                    if (!t.ok && (t.is_timeout || (t.error && t.error.indexOf('timed out') !== -1))) {
                        timeoutCount++;
                    } else if (t.ok) {
                        allTimeouts = false;
                    }
                });
                if (timeoutCount < data.api_tests.length) allTimeouts = false;
            }

            // v18.3: Also check pulse_check for DNS/TCP failure
            var pulseFailed = data.pulse_check && !data.pulse_check.ok;

            if (data.api_pass) {
                // All endpoints OK - auto-proceed after a brief pause
                diagTitle.textContent = 'Diagnostico completado - Todos los checks pasaron';
                btnProceed.style.display = '';
                btnRetry.style.display = 'none';
                // Wire proceed button
                btnProceed.onclick = function() {
                    $('#dlDiagSection').style.display = 'none';
                    $('#dlDownloadSection').style.display = '';
                    dlRunDownload().then(function() {
                        btn.classList.remove('cache-updating');
                    }).catch(function() {
                        btn.classList.remove('cache-updating');
                    });
                    // Wire done button
                    var doneBtn = $('#dlBtnDone');
                    if (doneBtn) doneBtn.onclick = function() { btn.classList.remove('cache-updating'); btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M7 10V3m0 0L4 6m3-3l3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 9v2a2 2 0 002 2h6a2 2 0 002-2V9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg> Diagnostico + Actualizar'; dlCloseModal(); };
                };
            } else {
                // Some or all endpoints failed
                const failCount = data.api_failing_count;
                if (pulseFailed) {
                    diagTitle.textContent = 'Wispro no accesible (DNS/TCP fallo)';
                } else if (allTimeouts || timeoutCount >= 3) {
                    diagTitle.textContent = 'Wispro API no responde (' + timeoutCount + ' timeouts)';
                } else if (failCount === 5) {
                    diagTitle.textContent = 'Wispro no disponible (' + failCount + ' errores)';
                } else {
                    diagTitle.textContent = 'Diagnostico completado - ' + failCount + ' errores encontrados';
                }

                // v18.3: When Wispro is clearly down (all timeouts or DNS failure),
                // show Proceed but with strong warning to not waste time
                btnProceed.style.display = '';
                btnRetry.style.display = '';

                if (allTimeouts || pulseFailed) {
                    // Override proceed button text to show warning
                    btnProceed.textContent = 'Ignorar e intentar de todos modos';
                }

                // Wire retry button
                btnRetry.onclick = function() {
                    diagActions.style.display = 'none';
                    $('#dlDiagTitle').textContent = 'Re-ejecutando diagnostico...';
                    $('#dlDiagBody').innerHTML = '<div style="text-align:center;padding:16px;color:var(--gray-400)"><span class="dl-spinner" style="width:20px;height:20px;border-width:2px;display:inline-block"></span><p style="margin-top:8px;font-size:13px">Re-verificando conexion con Wispro API...</p></div>';
                    dlRunDiagnostic().catch(function() { btn.classList.remove('cache-updating'); });
                };

                // Wire proceed button (allow even with errors)
                btnProceed.onclick = function() {
                    $('#dlDiagSection').style.display = 'none';
                    $('#dlDownloadSection').style.display = '';
                    // v18.3: Reset proceed button text
                    btnProceed.textContent = 'Continuar con descarga';
                    dlRunDownload().then(function() {
                        btn.classList.remove('cache-updating');
                    }).catch(function() {
                        btn.classList.remove('cache-updating');
                    });
                    var doneBtn = $('#dlBtnDone');
                    if (doneBtn) doneBtn.onclick = function() { btn.classList.remove('cache-updating'); btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M7 10V3m0 0L4 6m3-3l3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 9v2a2 2 0 002 2h6a2 2 0 002-2V9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg> Diagnostico + Actualizar'; dlCloseModal(); };
                };
            }

            // Wire cancel button
            btnCancelDiag.onclick = function() {
                btn.classList.remove('cache-updating');
                btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M7 10V3m0 0L4 6m3-3l3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 9v2a2 2 0 002 2h6a2 2 0 002-2V9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg> Diagnostico + Actualizar';
                dlCloseModal();
            };

            return data;

        } catch (err) {
            // v16.2: Enhanced error display with detailed diagnostics
            var errorMsg = err.message || 'Error desconocido';
            var isHTML = errorMsg.indexOf('<') !== -1;
            var errorDetail = '';

            if (isHTML) {
                // Error contains HTML from server - show it formatted
                errorDetail = '<div style="margin-top:12px;padding:12px;background:#FEF2F2;border-radius:8px;border:1px solid #FECACA;max-height:300px;overflow-y:auto;font-size:12px;font-family:monospace;white-space:pre-wrap;color:#991B1B">' + errorMsg.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</div>';
            } else if (errorMsg.length > 200) {
                // Long error message - show it in a formatted box
                errorDetail = '<div style="margin-top:12px;padding:12px;background:#FEF2F2;border-radius:8px;border:1px solid #FECACA;max-height:300px;overflow-y:auto;font-size:12px;font-family:monospace;white-space:pre-wrap;color:#991B1B">' + errorMsg + '</div>';
                errorMsg = 'Error al ejecutar diagnostico (ver detalle abajo)';
            }

            var errorIcon = '<svg width="40" height="40" viewBox="0 0 40 40" fill="none" style="margin:8px auto 12px;display:block"><circle cx="20" cy="20" r="18" stroke="#EF4444" stroke-width="2"/><path d="M20 12v10m0 4h.01" stroke="#EF4444" stroke-width="2.5" stroke-linecap="round"/></svg>';

            diagBody.innerHTML = '<div class="dl-diag-body-error">' +
                errorIcon +
                '<strong style="color:#EF4444;font-size:14px">' + errorMsg + '</strong>' +
                errorDetail +
                '<div style="margin-top:16px;padding:12px;background:#FFFBEB;border-radius:8px;font-size:12px;color:#92400E;border:1px solid #FDE68A">' +
                '<strong>Pasos para diagnosticar:</strong><br>' +
                '1. Abre <a href="diag-check.php" target="_blank" style="color:#3B82F6;font-weight:600;text-decoration:underline">diag-check.php</a> directamente en el navegador para ver el error PHP completo.<br>' +
                '2. Abre <a href="load.php?file=status" target="_blank" style="color:#3B82F6;font-weight:600;text-decoration:underline">load.php?file=status</a> para verificar el estado del cache.<br>' +
                '3. Verifica que PHP 5.4+ este instalado con la extension cURL habilitada.<br>' +
                '4. Verifica que el directorio cache/data/ exista y tenga permisos de escritura.<br>' +
                '5. Si ves un error de PHP, copialo y contacta al administrador del servidor portal.royalnet.com.co.' +
                '</div></div>';
            diagTitle.textContent = 'Error en diagnostico';
            diagActions.style.display = 'flex';
            btnProceed.style.display = 'none';
            btnRetry.style.display = '';
            btnRetry.onclick = function() {
                diagActions.style.display = 'none';
                $('#dlDiagTitle').textContent = 'Re-ejecutando diagnostico...';
                $('#dlDiagBody').innerHTML = '<div style="text-align:center;padding:16px;color:var(--gray-400)"><span class="dl-spinner" style="width:20px;height:20px;border-width:2px;display:inline-block"></span><p style="margin-top:8px;font-size:13px">Re-verificando...</p></div>';
                dlRunDiagnostic().catch(function() { btn.classList.remove('cache-updating'); });
            };
            btnCancelDiag.onclick = function() { btn.classList.remove('cache-updating'); btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M7 10V3m0 0L4 6m3-3l3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 9v2a2 2 0 002 2h6a2 2 0 002-2V9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg> Diagnostico + Actualizar'; dlCloseModal(); };
            throw err;
        }
    }

    function dlRenderDiagnostic(data) {
        const body = $('#dlDiagBody');
        let html = '';

        // Summary row
        const passCount = data.api_tests.filter(function(t) { return t.ok; }).length;
        const failCount = data.api_failing_count;
        const cacheExists = data.cache_files_exist;
        const cacheTotal = data.cache_files_total;

        html += '<div class="dl-diag-summary">';
        html += '<div class="dl-diag-summary-item"><div class="diag-val ' + (passCount === 5 ? 'val-ok' : (passCount > 0 ? 'val-warn' : 'val-err')) + '">' + passCount + '/5</div><div class="diag-lbl">API OK</div></div>';
        html += '<div class="dl-diag-summary-item"><div class="diag-val ' + (failCount === 0 ? 'val-ok' : 'val-err') + '">' + failCount + '</div><div class="diag-lbl">Errores</div></div>';
        html += '<div class="dl-diag-summary-item"><div class="diag-val ' + (cacheExists === cacheTotal ? 'val-ok' : 'val-warn') + '">' + cacheExists + '/' + cacheTotal + '</div><div class="diag-lbl">Cache</div></div>';
        html += '</div>';

        // PHP checks
        html += '<div style="margin-bottom:10px;font-size:12px;font-weight:600;color:var(--gray-500)">Entorno del servidor</div>';
        (data.php_checks || []).forEach(function(chk) {
            const icon = chk.ok ? '<span class="php-icon" style="color:var(--green)">&#10003;</span>' : '<span class="php-icon" style="color:var(--red)">&#10007;</span>';
            html += '<div class="dl-diag-php-row">' + icon + ' <strong>' + chk.name + ':</strong> ' + chk.detail + '</div>';
        });

        // API endpoint tests
        html += '<div style="margin:12px 0 10px;font-size:12px;font-weight:600;color:var(--gray-500)">Endpoints Wispro API</div>';
        (data.api_tests || []).forEach(function(test) {
            const cls = test.ok ? 'diag-ok' : 'diag-error';
            const icon = test.ok ? '<span class="diag-icon icon-ok">&#10003;</span>' : '<span class="diag-icon icon-error">&#10007;</span>';
            html += '<div class="dl-diag-card ' + cls + '">';
            html += '<div class="dl-diag-card-title">' + icon + ' ' + test.label + ' <span style="font-weight:400;font-size:11px;color:var(--gray-400)">(' + test.time + 's)</span></div>';
            html += '<div class="dl-diag-card-detail">';
            if (test.ok) {
                html += test.detail;
            } else {
                html += '<strong style="color:var(--red)">' + test.error + '</strong><br>';
                html += test.detail;
                if (test.body_snippet) {
                    const snippet = test.body_snippet.replace(/</g, '&lt;').replace(/>/g, '&gt;');
                    html += '<br><br><strong>Respuesta del servidor:</strong><br><code>' + snippet.substring(0, 200) + '</code>';
                }
            }
            html += '</div></div>';
        });

        // Cache status
        html += '<div style="margin:12px 0 10px;font-size:12px;font-weight:600;color:var(--gray-500)">Estado del cache (' + data.cache_total_size_kb + ' KB)</div>';
        (data.cache_status || []).forEach(function(cf) {
            if (cf.exists) {
                const icon = cf.fresh ? '&#10003;' : '&#9888;';
                const color = cf.fresh ? 'var(--green)' : 'var(--yellow)';
                html += '<div class="dl-diag-cache-row"><span><span style="color:' + color + '">' + icon + '</span> ' + cf.file + '</span><span style="font-size:10px;color:var(--gray-400)">' + cf.size_kb + ' KB &bull; ' + cf.age_text + '</span></div>';
            } else {
                html += '<div class="dl-diag-cache-row"><span><span style="color:var(--red)">&#10007;</span> ' + cf.file + '</span><span style="font-size:10px;color:var(--red)">NO EXISTE</span></div>';
            }
        });

        // Recommendation
        const recClass = data.api_pass ? 'rec-ok' : (failCount === 5 ? 'rec-fail' : 'rec-partial');
        html += '<div class="dl-diag-recommendation ' + recClass + '"><strong>' + (data.api_pass ? '&#10003; ' : '&#9888; ') + 'Recomendacion:</strong><br>' + data.recommendation + '</div>';

        // Timestamp
        html += '<div style="margin-top:10px;font-size:10px;color:var(--gray-400);text-align:right">Diagnostico ejecutado en ' + data.diag_time + 's &bull; PHP ' + data.php_version + ' &bull; ' + data.timestamp + '</div>';

        body.innerHTML = html;
    }

    // ==========================================
    // THEME TOGGLE (v1.3.4 - IONIC COMPLIANT)
    // Uses body.light class as per IONIC Design System
    // ==========================================
    function initThemeToggle() {
        var toggleBtn = document.getElementById('themeToggle') || document.querySelector('.theme-toggle');
        if (!toggleBtn) {
            console.warn('[NEXO] themeToggle button not found in DOM');
            return;
        }

        // Force remove any disabled state
        toggleBtn.removeAttribute('disabled');
        toggleBtn.style.pointerEvents = 'auto';
        toggleBtn.style.cursor = 'pointer';

        // Read saved theme or detect system preference
        var savedTheme = localStorage.getItem('nexo-theme');
        if (!savedTheme) {
            if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
                savedTheme = 'light';
            } else {
                savedTheme = 'dark';
            }
            localStorage.setItem('nexo-theme', savedTheme);
        }

        // IONIC: Apply class 'light' on <body> (CSS uses body.light { ... })
        if (savedTheme === 'light') {
            document.body.classList.add('light');
        } else {
            document.body.classList.remove('light');
        }

        console.log('[NEXO] Theme initialized:', savedTheme);

        function toggleTheme(e) {
            if (e) e.preventDefault();
            if (document.body.classList.contains('light')) {
                document.body.classList.remove('light');
                try { localStorage.setItem('nexo-theme', 'dark'); } catch(ex) {}
            } else {
                document.body.classList.add('light');
                try { localStorage.setItem('nexo-theme', 'light'); } catch(ex) {}
            }
            console.log('[NEXO] Theme toggled:', document.body.classList.contains('light') ? 'light' : 'dark');
        }

        // Remove old listeners by cloning
        var newBtn = toggleBtn.cloneNode(true);
        toggleBtn.parentNode.replaceChild(newBtn, toggleBtn);
        newBtn.addEventListener('click', toggleTheme, false);
        console.log('[NEXO] Theme toggle listener attached (IONIC body.light mode)');
    }

    // Expose shared state and utilities for cumplimiento.js
    window.CarteraApp = {
        showDetail,
        state,
        CONFIG,
        wisproRequest,
        formatCOP,
        parseColombianValue,
        normalizeCedula,
        normalizeAbonado,
        normalizeName,
        $,
        $$,
        checkCacheStatus,
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

})();
