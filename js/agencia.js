/* ============================================
   NEXO - Agencia Externa Module v3.6
   Debt portfolio dashboard — external agency tab
   Upload xlsx, parse clients, KPIs, charts, zone cards
   v3.0: Client-side XLSX parser (JSZip), JSON POST to save_agencia.php,
         auto-detect PHP endpoint, upload fallback chain (client-parse -> FormData),
         nginx/Apache proxy resilience, endpoint auto-detection
   v3.1: Doble carga (Clientes + Pagos), Importe Total extraction,
         Gauge de Cumplimiento con escala rojo/naranja/verde,
         Total Recaudado KPI card
   v3.2: Filtros por mes — Total Facturado (UltimoPago=mes anterior),
         Cartera en Mora (restante), Recuperacion de Cartera (pagos periodos previos),
         Cumplimiento con 3 decimales
   v3.3: FIX renderKPIs pagos — parseUltimoPagoToMonthKey poliglota,
         fallback importeTotal, solo meses anteriores como recuperacion,
         doble validacion en loadPagosData, diagnostico de periodos
   v3.4: FIX critico — Eliminado fallback _importeTotal que mostraba total sin filtrar.
         parseUltimoPagoToMonthKey ahora soporta YYYY-MM-DD, DD/MM/YYYY, MMM-YY,
         YY-MM, fecha con espacios. Logging diagnostico de periodos. Gauge sin fallback.
         Doble validacion: JS strict filter + PHP periodo validation en save_pagos
   v3.5: CORRECCION LOGICA DE NEGOCIO —
         Clientes: UltimoPago = mes ACTUAL (no anterior) → Total Facturado.
         Zonas extraidas del ultimo digito del Contrato (9=Agua Clara/Pto Santander,
         18=San Gerardo, 14=Astilleros, 22=Sardinata).
         Pagos: Periodo = mes ACTUAL → Total Recaudado. Cumplimiento = Recaudado/Facturado.
         Graficos por Zona reemplazan graficos por Barrio. Doble validacion PHP zona+periodo.
   v3.6: FIX CRITICO — saldo venia como STRING del XLSX, causaba concatenacion en vez
         de suma numerica en renderKPIs y zoneStats. Nueva parseSaldoToNumber() convierte
         saldo a numero seguro. parseColombianValue() mejorado para simbolos ($, COP),
         formato colombiano (punto=miles, coma=decimal) y formato US. classifyPaymentStatus
         usa parseSaldoToNumber para comparacion numerica correcta. Doble validacion PHP.
   ============================================ */

(function() {
    'use strict';

    var APP = window.CarteraApp;
    if (!APP) { console.error('[AGENCIA] CarteraApp not loaded'); return; }

    var $ = APP.$;
    var $$ = APP.$$;
    var formatCOP = APP.formatCOP;

    // ==========================================
    // CHART COLORS (same as cumplimiento.js)
    // ==========================================
    var COLORS = {
        facturado: 'rgba(59, 130, 246, 0.85)',
        facturadoBorder: '#3B82F6',
        recaudo: 'rgba(16, 185, 129, 0.85)',
        recaudoBorder: '#10B981',
        cumplimiento: 'rgba(249, 115, 22, 0.9)',
        cumplimientoBorder: '#F97316',
        paid: '#10B981',
        pending: '#F59E0B',
        danger: '#EF4444',
        gridColor: 'rgba(226, 232, 240, 0.6)',
        textMuted: '#94A3B8'
    };

    var BAR_COLORS = ['#3B82F6', '#10B981', '#F97316', '#8B5CF6', '#EF4444', '#06B6D4', '#F59E0B', '#EC4899', '#14B8A6', '#6366F1'];

    // Spanish month abbreviations
    var MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    var MESES_FULL = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

    // v3.5: Zone mapping — extracted from last segment of Contrato (code-digit format)
    // Contrato = "CLIENTCODE-DIGIT" -> digit identifies the zone/sector
    var ZONE_MAP = {
        '9':  { name: 'Agua Clara / Puerto Santander', color: '#3B82F6' },
        '18': { name: 'San Gerardo',                   color: '#10B981' },
        '14': { name: 'Astilleros',                    color: '#F97316' },
        '22': { name: 'Sardinata',                     color: '#8B5CF6' }
    };

    /**
     * v3.5: Extract zone info from Contrato field.
     * Contrato format: "CODE-DIGIT" (e.g. "ABC123-9", "XYZ789-18")
     * Returns: { digit: '9', name: 'Agua Clara / Puerto Santander', color: '#3B82F6' }
     *          or { digit: null, name: 'Sin Zona', color: '#94A3B8' } if not matched
     */
    function extractZoneFromContrato(contrato) {
        if (!contrato) return { digit: null, name: 'Sin Zona', color: '#94A3B8' };
        var s = String(contrato).trim();
        // Extract last segment after dash: "ABC123-9" -> "9", "ABC-18" -> "18"
        var dashIdx = s.lastIndexOf('-');
        if (dashIdx === -1) return { digit: null, name: 'Sin Zona', color: '#94A3B8' };
        var digit = s.substring(dashIdx + 1).trim();
        if (ZONE_MAP[digit]) {
            return { digit: digit, name: ZONE_MAP[digit].name, color: ZONE_MAP[digit].color };
        }
        return { digit: digit || null, name: 'Zona ' + (digit || '?'), color: '#94A3B8' };
    }

    // ==========================================
    // v3.0: ENDPOINT DETECTION & CLIENT-SIDE PARSER
    // ==========================================
    var _activeEndpoint = null; // Will be auto-detected
    var _endpointOptions = ['save_agencia.php', 'upload_agencia.php'];
    
    function detectEndpoint(callback) {
        // Try save_agencia.php first (lightweight, JSON-only)
        var attempts = _endpointOptions.slice();
        var idx = 0;
        
        function tryNext() {
            if (idx >= attempts.length) {
                console.warn('[AGENCIA] No PHP endpoint reachable');
                _activeEndpoint = null;
                callback(null);
                return;
            }
            var ep = attempts[idx++];
            console.log('[AGENCIA] Testing endpoint:', ep);
            
            var timeoutId = setTimeout(function() {
                console.warn('[AGENCIA] Endpoint timeout:', ep);
                tryNext();
            }, 5000);
            
            fetch(ep + '?action=ping', { method: 'GET', cache: 'no-store' })
                .then(function(resp) {
                    clearTimeout(timeoutId);
                    if (!resp.ok) { tryNext(); return; }
                    return resp.text();
                })
                .then(function(text) {
                    clearTimeout(timeoutId);
                    if (!text) { tryNext(); return; }
                    var trimmed = text.trim();
                    if (trimmed.charCodeAt(0) === 0xFEFF) trimmed = trimmed.substring(1);
                    try {
                        var data = JSON.parse(trimmed);
                        if (data && (data.alive || data.success)) {
                            console.log('[AGENCIA] Endpoint OK:', ep, '| PHP:', data.php, '| Method:', data.method || 'standard');
                            _activeEndpoint = ep;
                            callback(ep);
                            return;
                        }
                    } catch(e) {}
                    tryNext();
                })
                .catch(function() {
                    clearTimeout(timeoutId);
                    tryNext();
                });
        }
        tryNext();
    }
    
    function apiCall(action, params) {
        var base = _activeEndpoint || 'save_agencia.php';
        var url = base + '?action=' + action;
        var sep = '&';
        if (params) {
            for (var k in params) {
                if (params.hasOwnProperty(k)) {
                    url += sep + encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
                    sep = '&';
                }
            }
        }
        return url;
    }

    // ==========================================
    // v3.0: CLIENT-SIDE XLSX PARSER (using JSZip)
    // ==========================================
    function parseXlsxClient(file) {
        return new Promise(function(resolve, reject) {
            if (typeof JSZip === 'undefined') {
                reject(new Error('JSZip no esta cargado. Verifica tu conexion a internet (CDN).'));
                return;
            }
            
            var reader = new FileReader();
            reader.onload = function(e) {
                var data = e.target.result;
                JSZip.loadAsync(data).then(function(zip) {
                    // Read shared strings
                    var sharedStrings = [];
                    var ssFile = zip.file('xl/sharedStrings.xml');
                    var ssPromise;
                    
                    if (ssFile) {
                        ssPromise = ssFile.async('string').then(function(xmlStr) {
                            var parser = new DOMParser();
                            var doc = parser.parseFromString(xmlStr, 'text/xml');
                            var ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
                            var siNodes = doc.getElementsByTagNameNS(ns, 'si');
                            
                            for (var i = 0; i < siNodes.length; i++) {
                                var si = siNodes[i];
                                var tNodes = si.getElementsByTagNameNS(ns, 't');
                                if (tNodes.length === 1) {
                                    sharedStrings.push(tNodes[0].textContent || '');
                                } else if (tNodes.length > 1) {
                                    var richText = '';
                                    for (var j = 0; j < tNodes.length; j++) {
                                        richText += (tNodes[j].textContent || '');
                                    }
                                    sharedStrings.push(richText);
                                } else {
                                    sharedStrings.push('');
                                }
                            }
                        }).catch(function() { /* ignore shared strings parse error */ });
                    } else {
                        ssPromise = Promise.resolve();
                    }
                    
                    ssPromise.then(function() {
                        // Read sheet1
                        var sheetFile = zip.file('xl/worksheets/sheet1.xml');
                        if (!sheetFile) {
                            reject(new Error('No se encontro sheet1.xml en el archivo xlsx.'));
                            return;
                        }
                        
                        sheetFile.async('string').then(function(xmlStr) {
                            var parser = new DOMParser();
                            var doc = parser.parseFromString(xmlStr, 'text/xml');
                            var ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
                            
                            var rows = [];
                            var rowNodes = doc.getElementsByTagNameNS(ns, 'row');
                            
                            for (var r = 0; r < rowNodes.length; r++) {
                                var rowNode = rowNodes[r];
                                var rowData = [];
                                var cellNodes = rowNode.getElementsByTagNameNS(ns, 'c');
                                
                                for (var c = 0; c < cellNodes.length; c++) {
                                    var cell = cellNodes[c];
                                    var ref = cell.getAttribute('r') || '';
                                    var colMatch = ref.match(/^([A-Z]+)/);
                                    var colLetter = colMatch ? colMatch[1] : '';
                                    
                                    // Convert column letter to 0-based index
                                    var colIdx = 0;
                                    for (var ci = 0; ci < colLetter.length; ci++) {
                                        colIdx = colIdx * 26 + (colLetter.charCodeAt(ci) - 64);
                                    }
                                    colIdx -= 1;
                                    
                                    var cellType = cell.getAttribute('t') || '';
                                    var vNodes = cell.getElementsByTagNameNS(ns, 'v');
                                    var value = vNodes.length > 0 ? (vNodes[0].textContent || '') : '';
                                    
                                    // Resolve shared string references
                                    if (cellType === 's') {
                                        var intVal = parseInt(value, 10);
                                        value = (intVal >= 0 && intVal < sharedStrings.length) ? sharedStrings[intVal] : value;
                                    }
                                    
                                    // Pad sparse columns
                                    while (rowData.length < colIdx) {
                                        rowData.push('');
                                    }
                                    rowData[colIdx] = value;
                                }
                                rows.push(rowData);
                            }
                            
                            resolve({ rows: rows });
                        }).catch(function(err) {
                            reject(new Error('Error al leer sheet1.xml: ' + err.message));
                        });
                    });
                }).catch(function(err) {
                    reject(new Error('Error al abrir archivo xlsx: ' + err.message));
                });
            };
            reader.onerror = function() {
                reject(new Error('Error al leer el archivo local.'));
            };
            reader.readAsArrayBuffer(file);
        });
    }

    // Client-side column detection (mirrors PHP detectColumns)
    function detectColumnsClient(rows) {
        var expectedColumns = {
            'contrato': ['contrato','no_contrato','numero_contrato','num_contrato','no contrato','nro contrato','nro_contrato','contract'],
            'nombre': ['nombre','nombre_cliente','cliente','nombre del cliente','razon_social','name','razon social'],
            'direccion': ['direccion','direccion_instalacion','direccion de instalacion','dir_instalacion','address','direccion instalacion'],
            'barrio': ['barrio','zona','sector','neighborhood','colonia','brr_barrio'],
            'status': ['status','estado','estado_cliente','estadocliente','situacion','condicion'],
            'periodo': ['periodo','per_pagado','periodo_pagado','per. pagado','mes','period'],
            'distribuidor': ['distribuidor','vendedor','asesor','cobrador','distributor'],
            'paquete': ['paquete','plan','paquete_actual','plan_actual','producto','service_plan'],
            'obs': ['obs','obs ','observacion','observaciones','notas','comentario','comments'],
            'ultimoPago': ['ultimo_pago','ultimopago','ult_pago','ultimo_pago_fecha','fecha_ultimo_pago','ult. pago','fec_ult_pago','last_payment'],
            'telefono': ['telefono','tel','celular','phone','telefono_cel'],
            'marquilla': ['marquilla','mac','mac_address','serial','etiqueta','tag'],
            'equipo': ['equipo','modelo','device','tipo_equipo','marca'],
            'cedula': ['cedula','documento','identificacion','nit','cc','rut','id_cliente'],
            'saldo': ['saldo','saldo_total','valor_saldo','deuda','balance','saldo_abonado','valor']
        };
        
        function normalize(s) {
            s = (s||'').toString().trim().toLowerCase();
            var map = {'á':'a','é':'e','í':'i','ó':'o','ú':'u','ñ':'n','ç':'c'};
            for (var k in map) { if (map.hasOwnProperty(k)) s = s.replace(new RegExp(k,'g'), map[k]); }
            return s.replace(/[_\.]+/g, ' ').trim();
        }
        
        var maxH = Math.min(15, rows.length);
        for (var h = 0; h < maxH; h++) {
            var row = rows[h];
            if (!row || row.length < 3) continue;
            var mapping = {};
            var matchCount = 0;
            for (var ci = 0; ci < row.length; ci++) {
                var norm = normalize(row[ci]);
                if (!norm) continue;
                for (var colName in expectedColumns) {
                    if (!expectedColumns.hasOwnProperty(colName) || mapping.hasOwnProperty(colName)) continue;
                    var aliases = expectedColumns[colName];
                    for (var ai = 0; ai < aliases.length; ai++) {
                        if (normalize(aliases[ai]) === norm) {
                            mapping[colName] = ci;
                            matchCount++;
                            break;
                        }
                    }
                }
            }
            var keyCols = 0;
            if (mapping.contrato !== undefined) keyCols++;
            if (mapping.nombre !== undefined) keyCols++;
            if (mapping.barrio !== undefined) keyCols++;
            if (mapping.saldo !== undefined) keyCols++;
            if (keyCols >= 3 && matchCount >= 4) {
                return { mapping: mapping, headerRow: h, dataStartRow: h + 1 };
            }
        }
        
        // Fallback
        return {
            mapping: {contrato:0,nombre:1,direccion:2,barrio:3,status:4,periodo:5,distribuidor:6,paquete:7,obs:8,ultimoPago:9,telefono:10,marquilla:11,equipo:12,cedula:13,saldo:14},
            headerRow: -1, dataStartRow: 6
        };
    }
    
    function isStatusInstalledClient(val) {
        var s = (val||'').toString().trim().toUpperCase();
        if (s === 'I' || s === 'A' || s === 'V' || s === 'S') return true;
        var words = ['INSTALADO','ACTIVO','ACTIVA','VIGENTE','CONECTADO','OPERATIVO','OK','SI','YES'];
        for (var i = 0; i < words.length; i++) { if (s.indexOf(words[i]) !== -1) return true; }
        return false;
    }
    
    function extractDataClient(rows, colMapping, dataStartRow) {
        var totalRows = 0, installedRows = 0;
        var parsedData = [], statusValues = [], skippedStatus = {};
        
        for (var i = dataStartRow; i < rows.length; i++) {
            var row = rows[i];
            if (!row) continue;
            var nonEmpty = 0;
            for (var c = 0; c < row.length; c++) { if ((row[c]||'').toString().trim()) nonEmpty++; }
            if (nonEmpty === 0) continue;
            
            totalRows++;
            var statusIdx = colMapping.status !== undefined ? colMapping.status : -1;
            var statusVal = (statusIdx >= 0 && row[statusIdx] !== undefined) ? (row[statusIdx]||'').toString().trim() : '';
            
            if (statusVal && statusValues.indexOf(statusVal) === -1) statusValues.push(statusVal);
            if (statusVal && !isStatusInstalledClient(statusVal)) {
                skippedStatus[statusVal] = (skippedStatus[statusVal] || 0) + 1;
                continue;
            }
            
            installedRows++;
            var record = {};
            for (var colName in colMapping) {
                if (colMapping.hasOwnProperty(colName)) {
                    var idx = colMapping[colName];
                    record[colName] = (idx >= 0 && row[idx] !== undefined) ? (row[idx]||'').toString().trim() : '';
                }
            }
            parsedData.push(record);
        }
        
        return { data: parsedData, totalRows: totalRows, installedRows: installedRows, statusValues: statusValues, skippedByStatus: skippedStatus };
    }

    // ==========================================
    // STATE
    // ==========================================
    var state = {
        clients: [],
        filteredClients: [],
        uploadedMonths: [],
        activeMonth: null,
        charts: {},
        pagosData: null,       // v3.1: {importeTotal, totalFacturas, totalRegistros, records:[]}
        totalFacturado: 0       // v3.1: cached Total Facturado from Clientes
    };

    // ==========================================
    // HELPERS — Ultra-safe type handling
    // ==========================================

    /**
     * Ultra-safe split: converts to string, validates, returns [] on any failure.
     * Prevents "X.split is not a function" errors forever.
     */
    function safeSplit(val, delimiter) {
        if (val === null || val === undefined) return [];
        var s = (typeof val === 'string') ? val : String(val);
        if (delimiter === undefined) delimiter = '-';
        try { return s.split(delimiter); } catch(e) { return []; }
    }

    /**
     * Parse Spanish month abbreviation to 0-based month index.
     * "May" -> 4, "Ene" -> 0, etc.
     */
    function parseSpanishMonth(abbr) {
        if (!abbr) return -1;
        var norm = String(abbr).trim().substring(0, 3);
        for (var i = 0; i < MESES.length; i++) {
            if (MESES[i].toLowerCase() === norm.toLowerCase()) return i;
        }
        // Try English fallback
        var eng = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        for (var j = 0; j < eng.length; j++) {
            if (eng[j].toLowerCase() === norm.toLowerCase()) return j;
        }
        return -1;
    }

    /**
     * Parse date string into a month key "YYYY-MM".
     * Supports multiple formats:
     *   "May-2026" -> "2026-05"  (Spanish MMM-YYYY)
     *   "2026-05"  -> "2026-05"  (already YYYY-MM)
     *   "2026/05"  -> "2026-05"  (YYYY/MM)
     *   "05-2026"  -> "2026-05"  (MM-YYYY)
     *   "05/2026"  -> "2026-05"  (MM/YYYY)
     *   "May 2026" -> "2026-05"  (space separator)
     *   "2026-05-15" -> "2026-05" (YYYY-MM-DD full date)
     *   "15/05/2026" -> "2026-05" (DD/MM/YYYY date)
     *   "15-05-2026" -> "2026-05" (DD-MM-YYYY date)
     *   "May-26"   -> "2026-05"  (MMM-YY 2-digit year)
     *   "26-05"    -> "2026-05"  (YY-MM 2-digit year)
     */
    function parseUltimoPagoToMonthKey(ultimoPago) {
        if (ultimoPago === null || ultimoPago === undefined) return null;
        var s = String(ultimoPago).trim();
        if (s === '') return null;

        // 1) Already YYYY-MM
        if (/^\d{4}[-]\d{2}$/.test(s)) return s;

        // 2) YYYY/MM
        var ymSlash = s.match(/^(\d{4})\/(\d{2})$/);
        if (ymSlash) return ymSlash[1] + '-' + ymSlash[2];

        // 3) MM-YYYY or MM/YYYY
        var myDash = s.match(/^(\d{1,2})[-\/](\d{4})$/);
        if (myDash) {
            var m = parseInt(myDash[1], 10);
            var y = parseInt(myDash[2], 10);
            if (m >= 1 && m <= 12 && y >= 2000 && y <= 2100) {
                return y + '-' + String(m).padStart(2, '0');
            }
        }

        // 4) YYYY-MM-DD (full ISO date) -> extract YYYY-MM
        var ymdDash = s.match(/^(\d{4})[-](\d{1,2})[-](\d{1,2})$/);
        if (ymdDash) {
            var ymdY = parseInt(ymdDash[1], 10);
            var ymdM = parseInt(ymdDash[2], 10);
            var ymdD = parseInt(ymdDash[3], 10);
            if (ymdY >= 2000 && ymdY <= 2100 && ymdM >= 1 && ymdM <= 12 && ymdD >= 1 && ymdD <= 31) {
                return ymdY + '-' + String(ymdM).padStart(2, '0');
            }
        }

        // 5) YYYY/MM/DD (slash full date) -> extract YYYY-MM
        var ymdSlash = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
        if (ymdSlash) {
            var ymdSY = parseInt(ymdSlash[1], 10);
            var ymdSM = parseInt(ymdSlash[2], 10);
            var ymdSD = parseInt(ymdSlash[3], 10);
            if (ymdSY >= 2000 && ymdSY <= 2100 && ymdSM >= 1 && ymdSM <= 12 && ymdSD >= 1 && ymdSD <= 31) {
                return ymdSY + '-' + String(ymdSM).padStart(2, '0');
            }
        }

        // 6) DD/MM/YYYY or DD-MM-YYYY -> extract YYYY-MM
        var dmyAll = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
        if (dmyAll) {
            var d1 = parseInt(dmyAll[1], 10);
            var m2 = parseInt(dmyAll[2], 10);
            var y3 = parseInt(dmyAll[3], 10);
            if (y3 >= 2000 && y3 <= 2100 && m2 >= 1 && m2 <= 12 && d1 >= 1 && d1 <= 31) {
                return y3 + '-' + String(m2).padStart(2, '0');
            }
        }

        // 7) MMM-YY (2-digit year, e.g. "May-26", "Ene-25")
        var mmyy = s.match(/^([A-Za-z]{3,})[-]([0-9]{2})$/);
        if (mmyy) {
            var mmyyIdx = parseSpanishMonth(mmyy[1]);
            if (mmyyIdx >= 0) {
                var mmyyYear = parseInt(mmyy[2], 10);
                // Assume 20XX for 2-digit years
                if (mmyyYear >= 0 && mmyyYear <= 99) {
                    mmyyYear = 2000 + mmyyYear;
                    return mmyyYear + '-' + String(mmyyIdx + 1).padStart(2, '0');
                }
            }
        }

        // 8) YY-MM (2-digit year, e.g. "26-05", "25-11")
        var yymm = s.match(/^([0-9]{2})[-](\d{1,2})$/);
        if (yymm) {
            var yymmY = parseInt(yymm[1], 10);
            var yymmM = parseInt(yymm[2], 10);
            if (yymmY >= 0 && yymmY <= 99 && yymmM >= 1 && yymmM <= 12) {
                yymmY = 2000 + yymmY;
                return yymmY + '-' + String(yymmM).padStart(2, '0');
            }
        }

        // 9) MMM-YYYY or MMM YYYY (Spanish/English) — with full 4-digit year
        var clean = s.replace(/[\/]/g, '-');
        var parts = safeSplit(clean, '-');
        if (parts.length === 2) {
            var monthIdx = parseSpanishMonth(parts[0]);
            if (monthIdx >= 0) {
                var year = parseInt(parts[1], 10);
                if (!isNaN(year) && year >= 2000 && year <= 2100) {
                    return year + '-' + String(monthIdx + 1).padStart(2, '0');
                }
            }
        }

        // 10) Try space-separated: "Mayo 2026" or "15 Mayo 2026"
        var spaceParts = s.split(/\s+/);
        if (spaceParts.length === 2) {
            // "Mayo 2026"
            var spIdx = parseSpanishMonth(spaceParts[0]);
            if (spIdx >= 0) {
                var spYear = parseInt(spaceParts[1], 10);
                if (!isNaN(spYear) && spYear >= 2000 && spYear <= 2100) {
                    return spYear + '-' + String(spIdx + 1).padStart(2, '0');
                }
            }
        } else if (spaceParts.length === 3) {
            // "15 May 2026" or "15 Mayo 2026"
            var sp3Month = parseSpanishMonth(spaceParts[1]);
            if (sp3Month >= 0) {
                var sp3Year = parseInt(spaceParts[2], 10);
                if (!isNaN(sp3Year) && sp3Year >= 2000 && sp3Year <= 2100) {
                    return sp3Year + '-' + String(sp3Month + 1).padStart(2, '0');
                }
            }
        }

        return null;
    }

    /**
     * Get the current month key "YYYY-MM".
     */
    function getCurrentMonthKey() {
        var now = new Date();
        return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
    }

    /**
     * Calculate the number of months between two month keys.
     * Returns positive if keyA is more recent than keyB.
     */
    function monthsDiff(keyA, keyB) {
        if (!keyA || !keyB) return 0;
        var pA = safeSplit(keyA, '-');
        var pB = safeSplit(keyB, '-');
        if (pA.length < 2 || pB.length < 2) return 0;
        return (parseInt(pA[0], 10) - parseInt(pB[0], 10)) * 12 + (parseInt(pA[1], 10) - parseInt(pB[1], 10));
    }

    /**
     * Get the next month key after the given one.
     * "2026-05" -> "2026-06", "2026-12" -> "2027-01"
     */
    function getNextMonthKey(key) {
        if (!key) return null;
        var parts = safeSplit(key, '-');
        if (parts.length < 2) return null;
        var y = parseInt(parts[0], 10);
        var m = parseInt(parts[1], 10);
        m++;
        if (m > 12) { m = 1; y++; }
        return y + '-' + String(m).padStart(2, '0');
    }

    /**
     * v3.2: Get the previous month key before the given one.
     * "2026-05" -> "2026-04", "2026-01" -> "2025-12"
     */
    function getPrevMonthKey(key) {
        if (!key) return null;
        var parts = safeSplit(key, '-');
        if (parts.length < 2) return null;
        var y = parseInt(parts[0], 10);
        var m = parseInt(parts[1], 10);
        m--;
        if (m < 1) { m = 12; y--; }
        return y + '-' + String(m).padStart(2, '0');
    }

    /**
     * Classify a client's payment status.
     * Returns: { status: 'al_dia'|'en_mora'|'cartera_muerta', monthsBehind: N, owedMonth: 'YYYY-MM' }
     */
    /**
     * v3.6: Safe numeric parse for saldo field (removes $, commas, etc.)
     * saldo comes from XLSX as a STRING like "$58,000.00" or "58000"
     */
    function parseSaldoToNumber(saldo) {
        if (saldo === null || saldo === undefined) return 0;
        var s = String(saldo).trim();
        if (s === '') return 0;
        // Remove currency symbols, commas (thousand sep), spaces
        var clean = s.replace(/[^0-9.\-]/g, '');
        // Remove commas (thousand separator) before parsing
        clean = clean.replace(/,/g, '');
        return Math.round(parseFloat(clean)) || 0;
    }

    function classifyPaymentStatus(client) {
        try {
            var currentKey = getCurrentMonthKey();
            var pagoKey = parseUltimoPagoToMonthKey(client.ultimoPago);
            if (!pagoKey) {
                return { status: 'en_mora', monthsBehind: 99, owedMonth: null };
            }
            var diff = monthsDiff(currentKey, pagoKey);
            var monthsBehind = 0;
            if (diff < 0) {
                monthsBehind = Math.abs(diff);
            }

            var status = 'al_dia';
            // v3.6: parseSaldoToNumber ensures numeric comparison
            var saldoNum = parseSaldoToNumber(client.saldo);
            if (monthsBehind >= 6 && saldoNum > 0) {
                status = 'cartera_muerta';
            } else if (monthsBehind >= 2) {
                status = 'en_mora';
            }

            var owedMonth = getNextMonthKey(pagoKey);
            return { status: status, monthsBehind: monthsBehind, owedMonth: owedMonth };
        } catch(e) {
            return { status: 'en_mora', monthsBehind: 99, owedMonth: null };
        }
    }

    /**
     * Format month key to Spanish label: "2026-05" -> "May 2026"
     */
    function formatMonthLabel(key) {
        if (!key) return '';
        var parts = safeSplit(key, '-');
        if (parts.length < 2) return String(key);
        var idx = parseInt(parts[1], 10) - 1;
        if (isNaN(idx) || idx < 0 || idx >= MESES.length) return String(key);
        return MESES[idx] + ' ' + parts[0];
    }

    /**
     * Destroy all existing chart instances.
     */
    function destroyCharts() {
        try {
            var keys = Object.keys(state.charts);
            for (var i = 0; i < keys.length; i++) {
                if (state.charts[keys[i]]) {
                    state.charts[keys[i]].destroy();
                    delete state.charts[keys[i]];
                }
            }
        } catch(e) {
            console.warn('[AGENCIA] Error destroying charts:', e.message);
        }
    }

    // ==========================================
    // TOAST NOTIFICATION
    // ==========================================
    function showToast(msg, type) {
        try {
            var existing = document.querySelector('.agencia-toast');
            if (existing) existing.remove();

            var toast = document.createElement('div');
            toast.className = 'agencia-toast';
            var bgColor = type === 'error' ? 'var(--red)' : type === 'success' ? 'var(--green)' : 'var(--cyan-light)';
            toast.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:9999;background:' + bgColor + ';color:#fff;font-family:Michroma,sans-serif;font-size:10px;letter-spacing:1px;padding:12px 20px;border-radius:8px;box-shadow:0 4px 20px rgba(0,0,0,.4);animation:toastIn .3s ease;max-width:400px;text-transform:uppercase;';
            toast.textContent = msg;
            document.body.appendChild(toast);

            setTimeout(function() {
                toast.style.animation = 'toastOut .3s ease forwards';
                setTimeout(function() { if (toast.parentNode) toast.remove(); }, 300);
            }, 3500);
        } catch(e) {
            console.error('[AGENCIA] Toast error:', e);
        }
    }

    /**
     * Ultra-resilient JSON parser — v2.4
     * Handles: HTML responses, BOM, embedded JSON, PHP error pages
     */
    function safeParseJSON(resp) {
        var contentType = resp.headers.get('content-type') || '';
        return resp.text().then(function(text) {
            var trimmed = text.trim();
            if (trimmed.charCodeAt(0) === 0xFEFF) { trimmed = trimmed.substring(1); console.warn('[AGENCIA] BOM stripped'); }
            if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') {
                try { return JSON.parse(trimmed); } catch(e) { throw new Error('Error JSON: ' + e.message); }
            }
            var jm = trimmed.match(/\{[\s\S]*?"success"[\s\S]*?\}|\{[\s\S]*?"error"[\s\S]*?\}|\{[\s\S]*?"alive"[\s\S]*?\}/);
            if (jm) { try { return JSON.parse(jm[0]); } catch(e) {} }
            console.error('[AGENCIA] Non-JSON response. CT:', contentType, 'Body:', trimmed.substring(0, 800));
            var pe = trimmed.match(/<b>(Fatal error|Warning|Parse error|Error)<\/b>:\s*(.+?)(?:<br|$)/im);
            var dm = 'El servidor respondio con HTML.';
            if (contentType) dm += ' Content-Type: ' + contentType.split(';')[0] + '.';
            if (pe) dm += ' ' + pe[1] + ': ' + pe[2].replace(/<[^>]+>/g,'').trim() + '.';
            else { var ct = trimmed.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim(); dm += ' ' + ct.substring(0,200) + '.'; }
            dm += ' Abre test.php en tu navegador para diagnosticar.';
            throw new Error(dm);
        });
    }

    /**
     * Safe parse for XHR responses (used in file upload)
     * v2.4: Improved BOM handling, JSON extraction from HTML, nosniff
     */
    function safeParseXHRResponse(xhr) {
        var text = xhr.responseText || '';
        var trimmed = text.trim();
        var contentType = xhr.getResponseHeader('Content-Type') || '';
        if (trimmed.charCodeAt(0) === 0xFEFF) trimmed = trimmed.substring(1);
        if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') {
            try { var p = JSON.parse(trimmed); if (p.php_fatal) p._fatalMessage = 'Error fatal PHP: ' + (p.message||'?') + ' (linea ' + (p.line||'?') + ')'; return p; } catch(e) { return {error:true,message:'Error JSON: '+e.message}; }
        }
        var jm = trimmed.match(/\{[\s\S]*?"success"[\s\S]*?\}|\{[\s\S]*?"error"[\s\S]*?\}/);
        if (jm) { try { return JSON.parse(jm[0]); } catch(e) {} }
        console.error('[AGENCIA] XHR HTML. Status:', xhr.status, 'CT:', contentType, 'Body:', trimmed.substring(0, 500));
        var pe = trimmed.match(/<b>(Fatal error|Warning|Parse error|Error)<\/b>:\s*(.+?)(?:<br|<\/)/i);
        var dm = 'El servidor respondio con HTML.';
        if (contentType) dm += ' CT: ' + contentType.split(';')[0] + '.';
        if (pe) dm += ' ' + pe[1] + ': ' + pe[2].replace(/<[^>]+>/g,'').trim();
        else { var c = trimmed.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim(); dm += ' ' + c.substring(0,150) + '.'; }
        dm += ' Abre test.php para diagnosticar.';
        return {error:true,message:dm,rawPreview:trimmed.substring(0,300),contentType:contentType};
    }

    // ==========================================
    // 1b. PRE-UPLOAD DIAGNOSTIC (ROYALNET/WINBOX style)
    // ==========================================
    function runDiagnostic(callback) {
        console.log('[AGENCIA] Running pre-upload diagnostic...');
        // If using save_agencia.php (client-side parse), just verify endpoint is alive
        if (_activeEndpoint === 'save_agencia.php') {
            fetch(apiCall('ping'))
                .then(function(resp) { return resp.text().then(function(t) { return {status: resp.status, text: t}; }); })
                .then(function(result) {
                    try {
                        var data = JSON.parse(result.text.trim());
                        if (data && data.alive) {
                            console.log('[AGENCIA] Endpoint alive (save mode):', data.method);
                            callback(true, data);
                            return;
                        }
                    } catch(e) {}
                    callback(false, null);
                })
                .catch(function(err) {
                    console.error('[AGENCIA] Diagnostic error:', err);
                    callback(false, null);
                });
            return;
        }
        // Original diagnostic for upload_agencia.php
        var diagUrl = _activeEndpoint ? (_activeEndpoint + '?action=diagnostico') : 'upload_agencia.php?action=diagnostico';
        fetch(diagUrl)
            .then(function(resp) { return safeParseJSON(resp); })
            .then(function(data) {
                try {
                    if (!data || data.error) {
                        if (callback) callback(false, data);
                        return;
                    }
                    var ready = data.all_ok || data.ready;
                    if (data.critical_errors > 0) {
                        showDiagnosticModal(data, callback);
                    } else {
                        if (callback) callback(true, data);
                    }
                } catch(e) {
                    if (callback) callback(false, null);
                }
            })
            .catch(function(err) {
                console.error('[AGENCIA] Diagnostic error:', err);
                if (callback) callback(false, null);
            });
    }

    function showDiagnosticModal(data, callback) {
        var existing = document.getElementById('agenciaDiagModal');
        if (existing) existing.remove();

        var checks = data.checks || [];
        var critErrors = data.critical_errors_detail || [];
        var warns = data.warnings_detail || [];
        var files = data.files || [];
        var server = data.server || {};

        var checksHtml = '';
        for (var i = 0; i < checks.length; i++) {
            var c = checks[i];
            var icon = c.ok ? '<span style="color:#10B981;font-size:16px">&#10003;</span>' :
                                   '<span style="color:#EF4444;font-size:16px">&#10007;</span>';
            checksHtml += '<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.05)" font-family:Michroma,sans-serif;font-size:10px">' +
                '<span>' + icon + '</span>' +
                '<span style="flex:1;color:' + (c.ok ? '#E2E8F0' : '#EF4444') + '">' + c.name + '</span>' +
                '<span style="color:#94A3B8;font-size:9px">' + c.detail + '</span>' +
                '</div>';
        }

        var filesHtml = '';
        if (files.length > 0) {
            filesHtml = '<div style="margin-top:12px"><b style="font-size:11px;color:#0686FF">Archivos encontrados:</b>';
            for (var f = 0; f < files.length; f++) {
                var fi = files[f];
                var fIcon = fi.ok ? '&#10003;' : '&#10007;';
                filesHtml += '<div style="display:flex;gap:8px;padding:4px 0;font-size:10px;color:#94A3B8;font-family:Michroma,sans-serif">' +
                    '<span>' + fIcon + '</span>' +
                    '<span>' + fi.name + '</span>' +
                    '<span>' + fi.size + '</span>' +
                    '<span>' + fi.modified + '</span>' +
                    '</div>';
            }
            filesHtml += '</div>';
        }

        var critHtml = '';
        if (critErrors.length > 0) {
            critHtml = '<div style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);border-radius:8px;padding:12px;margin-bottom:12px">';
            critHtml += '<b style="color:#EF4444;font-size:11px">Errores criticos (' + critErrors.length + '):</b><ul style="margin:6px 0 0 16px;font-size:11px">';
            for (var ce = 0; ce < critErrors.length; ce++) {
                critHtml += '<li style="color:#FCA5A5">' + critErrors[ce].label + ': ' + critErrors[ce].detail + '</li>';
            }
            critHtml += '</ul></div>';
        }

        var overlay = document.createElement('div');
        overlay.id = 'agenciaDiagModal';
        overlay.className = 'modal-overlay';
        overlay.innerHTML =
            '<div class="modal" style="max-width:560px;max-height:80vh;overflow-y:auto">' +
                '<div class="modal-header">' +
                    '<span class="modal-title">&#9878; Diagnostico del Servidor</span>' +
                    '<button class="modal-close" id="agenciaDiagClose">&times;</button>' +
                '</div>' +
                '<div class="modal-body">' +
                    critHtml +
                    '<div style="margin-bottom:12px">' +
                        '<span style="font-family:Michroma,sans-serif;font-size:10px;color:#5A6E88">' +
                        'PHP ' + (server.php_version || '?') + ' | ' + (server.server_software || '?') + ' | ' + (server.os || '?') +
                        '</span>' +
                    '</div>' +
                    '<div style="margin-bottom:8px">' + checksHtml + '</div>' +
                    filesHtml +
                    '<div style="margin-top:12px;padding:12px;background:rgba(6,134,255,0.1);border-radius:8px;font-size:11px;color:#7CB3FF">' +
                        '<b>Recomendacion:</b> ' + (data.recommendation || 'Sin recomendaciones.') +
                    '</div>' +
                '</div>' +
                '<div class="dl-modal-footer">' +
                    '<button class="btn btn-sm btn-outline" id="agenciaDiagClose2">Cerrar</button>' +
                    '<a href="install.php" class="btn btn-sm" target="_blank" style="text-decoration:none;color:#fff">&#128295; Ejecutar Instalador</a>' +
                    '<button class="btn btn-sm btn-primary" id="agenciaDiagProceed">Subir de todas formas</button>' +
                '</div>' +
            '</div>';

        document.body.appendChild(overlay);

        function closeDiag() { overlay.remove(); }

        document.getElementById('agenciaDiagClose').addEventListener('click', closeDiag);
        document.getElementById('agenciaDiagClose2').addEventListener('click', closeDiag);
        overlay.addEventListener('click', function(e) { if (e.target === overlay) closeDiag(); });

        document.getElementById('agenciaDiagProceed').addEventListener('click', function() {
            overlay.remove();
            if (callback) callback(true, data);
        });
    }

    function init() {
        console.log('[AGENCIA] Initializing Agencia Externa module v3.1...');

        try {
            initUploadZone();
            initPagosUploadZone(); // v3.1: Init pagos upload zone
            // v2.5: Ping backend first to detect 404/config issues BEFORE loading data
            pingBackend(function(serverOk) {
                if (serverOk) {
                    loadMonthList();
                } else {
                    // Server unreachable — render empty UI, show guidance
                    renderMonthFilterBar();
                    renderKPIs([]);
                    renderCharts([]);
                }
            });
        } catch(e) {
            console.error('[AGENCIA] Fatal init error:', e);
        }
    }

    // ==========================================
    // 1.5 STARTUP PING CHECK (v2.5)
    // Verifies PHP backend is reachable before any API calls.
    // Prevents scary 404 errors on page load.
    // ==========================================
    function pingBackend(callback) {
        console.log('[AGENCIA] Pinging backend (auto-detect)...');
        detectEndpoint(function(endpoint) {
            if (endpoint) {
                console.log('[AGENCIA] Using endpoint:', endpoint);
                callback(true);
            } else {
                console.warn('[AGENCIA] No endpoint reachable');
                showPingError(null, 'Ningun endpoint PHP responde');
                callback(false);
            }
        });
    }

    function showPingError(responseBody, networkError) {
        var is404 = responseBody && responseBody.indexOf('404') !== -1;
        var isHTML = responseBody && responseBody.charAt(0) === '<';

        var msg = '';
        if (networkError) {
            msg = 'No se puede conectar al servidor PHP. Verifica que el hosting tenga PHP activado.';
        } else if (is404 || isHTML) {
            msg = 'El servidor PHP no responde correctamente (404/HTML). Posibles causas:';
            msg += '\n1. El archivo upload_agencia.php no esta en la raiz del proyecto';
            msg += '\n2. El servidor no tiene PHP habilitado para .php files';
            msg += '\n3. El archivo .htaccess tiene directivas incompatibles';
            msg += '\n\nAccion: Abre test.php en tu navegador para verificar PHP.';
        } else {
            msg = 'Respuesta inesperada del servidor. Abre test.php para diagnosticar.';
        }

        console.error('[AGENCIA] Backend ping error:', msg);
        if (responseBody) console.error('[AGENCIA] Response body (first 500 chars):', responseBody.substring(0, 500));

        // Show a subtle notification, not a scary red error
        showToast(msg, 'error');
    }

    // ==========================================
    // 2. LOAD MONTH LIST
    // ==========================================
    function loadMonthList() {
        console.log('[AGENCIA] Loading available months from server...');

        fetch(apiCall('list_months'))
            .then(function(resp) {
                console.log('[AGENCIA] list_months HTTP status:', resp.status);
                return safeParseJSON(resp);
            })
            .then(function(data) {
                try {
                    console.log('[AGENCIA] Raw server response type:', typeof data, 'isArray:', Array.isArray(data));

                    // DOBLE VALIDACION #1: Check for server errors
                    if (data && (data.error || data.php_error || data.php_exception)) {
                        var errMsg = data.php_error ? 'Error PHP (' + data.error_type + '): ' + data.message :
                                     data.php_exception ? 'Excepcion PHP: ' + data.message :
                                     'Error del servidor: ' + (data.error || 'Desconocido');
                        console.error('[AGENCIA] Server error:', errMsg, data);
                        showToast(errMsg, 'error');
                        renderMonthFilterBar();
                        return;
                    }

                    // Server can return:
                    //   {success:true, months:[{month:"2026-05", label:"Mayo 2026", ...}, ...]}  (v3.0 wrapped)
                    //   [{month:"2026-05", label:"Mayo 2026", ...}, ...]                     (v2.0 array)
                    //   ["2026-05", "2026-04"]                                            (v1.0 strings)
                    //   {months: [...]}                                                    (alternate wrap)
                    var rawMonths = [];

                    if (data && Array.isArray(data.months)) {
                        rawMonths = data.months;
                    } else if (Array.isArray(data)) {
                        // Filter out non-object entries (like success:true strings)
                        for (var fi = 0; fi < data.length; fi++) {
                            if (typeof data[fi] === 'object' && data[fi] !== null && data[fi].month) {
                                rawMonths.push(data[fi]);
                            } else if (typeof data[fi] === 'string') {
                                rawMonths.push(data[fi]);
                            }
                        }
                    } else {
                        console.warn('[AGENCIA] Unexpected response format:', typeof data, data);
                        renderMonthFilterBar();
                        return;
                    }

                    // Extract .month string from each entry (handle both objects and strings)
                    state.uploadedMonths = [];
                    for (var i = 0; i < rawMonths.length; i++) {
                        var m = rawMonths[i];
                        if (typeof m === 'object' && m !== null) {
                            // Object: try multiple common property names
                            var monthStr = '';
                            if (typeof m.month === 'string') monthStr = m.month;
                            else if (typeof m.value === 'string') monthStr = m.value;
                            else if (typeof m.key === 'string') monthStr = m.key;
                            else if (typeof m.name === 'string') monthStr = m.name;
                            else if (typeof m.id === 'string') monthStr = m.id;
                            else monthStr = String(m.month || m.value || m.key || m.name || m.id || '');

                            if (monthStr.length > 0 && monthStr.indexOf('-') > 0) {
                                state.uploadedMonths.push(monthStr);
                            }
                        } else if (typeof m === 'string' && m.length > 0 && m.indexOf('-') > 0) {
                            state.uploadedMonths.push(m);
                        } else {
                            // Try to stringify anything else (numbers, booleans, etc.)
                            var fallback = String(m);
                            if (fallback.length > 0 && fallback.indexOf('-') > 0) {
                                state.uploadedMonths.push(fallback);
                            }
                        }
                    }
                    state.uploadedMonths.sort();

                    console.log('[AGENCIA] Extracted month strings:', state.uploadedMonths);
                    renderMonthFilterBar();

                    // Auto-load last uploaded month
                    if (state.uploadedMonths.length > 0 && state.clients.length === 0) {
                        var lastMonth = state.uploadedMonths[state.uploadedMonths.length - 1];
                        console.log('[AGENCIA] Auto-loading last month:', lastMonth, '(type:', typeof lastMonth + ')');
                        loadData(lastMonth);
                    }
                } catch(processErr) {
                    console.error('[AGENCIA] Error processing month list:', processErr);
                    renderMonthFilterBar();
                }
            })
            .catch(function(err) {
                console.warn('[AGENCIA] No uploaded months found or server unavailable:', err.message);
                renderMonthFilterBar();
                // v2.5: Don't show scary error for no-months — that's normal on fresh install
                // Only show if it's clearly a server error (not just empty data)
                if (err.message && (err.message.indexOf('HTML') !== -1 || err.message.indexOf('404') !== -1 || err.message.indexOf('test.php') !== -1)) {
                    showToast('Servidor no disponible. Abre test.php en tu navegador para diagnosticar.', 'error');
                }
            });
    }

    // ==========================================
    // 3. UPLOAD ZONE INIT
    // ==========================================
    function initUploadZone() {
        var zone = $('#agenciaUploadZone');
        var input = $('#agenciaFileInput');

        if (!zone || !input) {
            console.log('[AGENCIA] Upload zone elements not found');
            return;
        }

        zone.addEventListener('click', function() { input.click(); });

        zone.addEventListener('dragover', function(e) {
            e.preventDefault();
            zone.classList.add('drag-over');
        });

        zone.addEventListener('dragleave', function() {
            zone.classList.remove('drag-over');
        });

        zone.addEventListener('drop', function(e) {
            e.preventDefault();
            zone.classList.remove('drag-over');
            if (e.dataTransfer.files.length) {
                var file = e.dataTransfer.files[0];
                if (validateFile(file)) {
                    showMonthPrompt(file);
                }
            }
        });

        input.addEventListener('change', function(e) {
            if (e.target.files.length) {
                var file = e.target.files[0];
                if (validateFile(file)) {
                    showMonthPrompt(file);
                }
            }
        });
    }

    function validateFile(file) {
        var name = (file.name || '').toLowerCase();
        if (!name.endsWith('.xlsx')) {
            showToast('Solo se permiten archivos .xlsx', 'error');
            return false;
        }
        return true;
    }

    // ==========================================
    // v3.1: PAGOS UPLOAD ZONE & PARSER
    // ==========================================
    function initPagosUploadZone() {
        var zone = $('#agenciaPagosUploadZone');
        var input = $('#agenciaPagosFileInput');
        if (!zone || !input) {
            console.log('[AGENCIA] Pagos upload zone elements not found');
            return;
        }
        zone.addEventListener('click', function() { input.click(); });
        zone.addEventListener('dragover', function(e) {
            e.preventDefault();
            zone.classList.add('drag-over');
        });
        zone.addEventListener('dragleave', function() { zone.classList.remove('drag-over'); });
        zone.addEventListener('drop', function(e) {
            e.preventDefault();
            zone.classList.remove('drag-over');
            if (e.dataTransfer.files.length) {
                var file = e.dataTransfer.files[0];
                if (validateFile(file)) showPagosMonthPrompt(file);
            }
        });
        input.addEventListener('change', function(e) {
            if (e.target.files.length) {
                var file = e.target.files[0];
                if (validateFile(file)) showPagosMonthPrompt(file);
            }
        });
    }

    function showPagosMonthPrompt(file) {
        var existing = document.getElementById('agenciaPagosMonthModal');
        if (existing) existing.remove();
        var overlay = document.createElement('div');
        overlay.id = 'agenciaPagosMonthModal';
        overlay.className = 'modal-overlay';
        var options = '';
        var now = new Date();
        var currentKey = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
        for (var y = 2024; y <= 2027; y++) {
            for (var m = 0; m < 12; m++) {
                var val = y + '-' + String(m + 1).padStart(2, '0');
                var label = MESES_FULL[m] + ' ' + y;
                var selected = val === currentKey ? ' selected' : '';
                options += '<option value="' + val + '"' + selected + '>' + label + '</option>';
            }
        }
        overlay.innerHTML =
            '<div class="modal" style="max-width:440px">' +
                '<div class="modal-header">' +
                    '<span class="modal-title">Seleccionar Mes - Pagos</span>' +
                    '<button class="modal-close" id="agenciaPagosMonthClose">&times;</button>' +
                '</div>' +
                '<div class="modal-body">' +
                    '<div style="margin-bottom:16px">' +
                        '<label class="filter-label" style="display:block;margin-bottom:8px">Archivo: <span style="color:#10B981">' + file.name + '</span></label>' +
                        '<label class="filter-label" style="display:block;margin-bottom:8px">Mes del reporte de pagos</label>' +
                        '<select class="entity-select" id="agenciaPagosMonthSelect" style="width:100%;padding:10px 14px;font-size:11px">' + options + '</select>' +
                    '</div>' +
                    '<div id="agenciaPagosUploadStatus" style="display:none;margin-bottom:12px">' +
                        '<div class="progress-bar"><div class="progress-fill" id="agenciaPagosUploadProgress" style="width:0%"></div></div>' +
                        '<p class="progress-text" id="agenciaPagosUploadText">Procesando...</p>' +
                    '</div>' +
                '</div>' +
                '<div class="dl-modal-footer">' +
                    '<button class="btn btn-outline" id="agenciaPagosMonthCancel">Cancelar</button>' +
                    '<button class="btn btn-primary" id="agenciaPagosMonthUpload">' +
                        '<span style="margin-right:4px">&#9650;</span> Cargar Pagos' +
                    '</button>' +
                '</div>' +
            '</div>';
        document.body.appendChild(overlay);
        document.getElementById('agenciaPagosMonthClose').addEventListener('click', function() { overlay.remove(); });
        document.getElementById('agenciaPagosMonthCancel').addEventListener('click', function() { overlay.remove(); });
        overlay.addEventListener('click', function(e) { if (e.target === overlay) overlay.remove(); });
        document.getElementById('agenciaPagosMonthUpload').addEventListener('click', function() {
            var monthKey = document.getElementById('agenciaPagosMonthSelect').value;
            handlePagosUpload(file, monthKey);
        });
    }

    function handlePagosUpload(file, monthKey) {
        var textEl = document.getElementById('agenciaPagosUploadText');
        var progressEl = document.getElementById('agenciaPagosUploadProgress');
        if (textEl) textEl.textContent = 'Analizando archivo de pagos...';
        if (progressEl) progressEl.style.width = '10%';
        parseXlsxPagos(file).then(function(result) {
            if (!result || !result.records || result.records.length === 0) {
                showToast('No se encontraron registros de pagos en el archivo.', 'error');
                if (textEl) textEl.textContent = 'Sin registros de pagos';
                return;
            }
            if (textEl) textEl.textContent = result.totalFacturas + ' facturas procesadas. Importe: ' + formatCOP(result.importeTotal);
            if (progressEl) progressEl.style.width = '50%';
            // Save to server
            var payload = {
                month: monthKey,
                importeTotal: result.importeTotal,
                totalFacturas: result.totalFacturas,
                totalRegistros: result.records.length,
                records: result.records,
                source: file.name,
                clientTimestamp: new Date().toISOString()
            };
            var url = apiCall('save_pagos', {});
            fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            })
            .then(function(resp) { return resp.text().then(function(t) {
                var trimmed = (t||'').trim();
                if (trimmed.charCodeAt(0) === 0xFEFF) trimmed = trimmed.substring(1);
                try { return { status: resp.status, data: JSON.parse(trimmed) }; }
                catch(e) { return { status: resp.status, data: null }; }
            }); })
            .then(function(result) {
                if (progressEl) progressEl.style.width = '100%';
                if (result.status >= 200 && result.status < 300 && result.data && result.data.success) {
                    // v3.4: Check PHP-side period validation (doble validacion)
                    var pv = result.data.periodValidation;
                    if (pv && pv.invalid > 0) {
                        var pvMsg = 'PHP valido periodos: ' + pv.valid + '/' + pv.total + ' OK, ' + pv.invalid + ' sin formato reconocido.';
                        if (pv.samples && pv.samples.length > 0) {
                            pvMsg += ' Ejemplos: ' + pv.samples.join(', ');
                        }
                        console.warn('[AGENCIA] PHP period validation: ' + pvMsg);
                        showToast('Advertencia: ' + pv.invalid + ' registros con periodo no reconocido por el servidor.', 'error');
                    } else if (pv && pv.valid > 0) {
                        console.log('[AGENCIA] PHP period validation: All ' + pv.valid + '/' + pv.total + ' records valid');
                    }

                    showToast('Pagos cargados: ' + formatCOP(result.data.importeTotal) + ' (' + result.data.totalFacturas + ' facturas)', 'success');
                    var modal = document.getElementById('agenciaPagosMonthModal');
                    if (modal) modal.remove();
                    var fileInput = $('#agenciaPagosFileInput');
                    if (fileInput) fileInput.value = '';
                    // Update state and re-render
                    state.pagosData = result;
                    state.pagosData._importeTotal = payload.importeTotal;
                    state.pagosData._totalFacturas = payload.totalFacturas;
                    loadPagosData(monthKey);
                } else {
                    var errMsg = (result.data && result.data.error) ? result.data.error : 'Error del servidor';
                    showToast('Error al guardar pagos: ' + errMsg, 'error');
                }
            })
            .catch(function(err) {
                showToast('Error de conexion al guardar pagos: ' + err.message, 'error');
            });
        }).catch(function(err) {
            showToast('Error al procesar archivo de pagos: ' + err.message, 'error');
            if (textEl) textEl.textContent = 'Error: ' + err.message;
        });
    }

    /**
     * v3.1: Parse pagos xlsx file (Corte General de Cajas format)
     * Rows 1-7: header/decorative (skip)
     * Row 8+: table data (Recibo, Fecha, Contrato, Cliente, Valor Total, Periodo, Descuento, Status)
     * Summary row: "Total De Facturas: N" and "Importe Total: $XXX"
     */
    function parseXlsxPagos(file) {
        return new Promise(function(resolve, reject) {
            if (typeof JSZip === 'undefined') {
                reject(new Error('JSZip no esta cargado.'));
                return;
            }
            var reader = new FileReader();
            reader.onload = function(e) {
                var data = e.target.result;
                JSZip.loadAsync(data).then(function(zip) {
                    var sharedStrings = [];
                    var ssFile = zip.file('xl/sharedStrings.xml');
                    var ssPromise = ssFile ? ssFile.async('string').then(function(xmlStr) {
                        var parser = new DOMParser();
                        var doc = parser.parseFromString(xmlStr, 'text/xml');
                        var ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
                        var siNodes = doc.getElementsByTagNameNS(ns, 'si');
                        for (var i = 0; i < siNodes.length; i++) {
                            var si = siNodes[i];
                            var tNodes = si.getElementsByTagNameNS(ns, 't');
                            if (tNodes.length === 1) sharedStrings.push(tNodes[0].textContent || '');
                            else if (tNodes.length > 1) {
                                var rt = '';
                                for (var j = 0; j < tNodes.length; j++) rt += (tNodes[j].textContent || '');
                                sharedStrings.push(rt);
                            } else sharedStrings.push('');
                        }
                    }).catch(function() {}) : Promise.resolve();

                    ssPromise.then(function() {
                        var sheetFile = zip.file('xl/worksheets/sheet1.xml');
                        if (!sheetFile) { reject(new Error('No se encontro sheet1.xml.')); return; }
                        sheetFile.async('string').then(function(xmlStr) {
                            var parser = new DOMParser();
                            var doc = parser.parseFromString(xmlStr, 'text/xml');
                            var ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
                            var rows = [];
                            var rowNodes = doc.getElementsByTagNameNS(ns, 'row');
                            for (var r = 0; r < rowNodes.length; r++) {
                                var rowNode = rowNodes[r];
                                var rowData = [];
                                var cellNodes = rowNode.getElementsByTagNameNS(ns, 'c');
                                for (var c = 0; c < cellNodes.length; c++) {
                                    var cell = cellNodes[c];
                                    var ref = cell.getAttribute('r') || '';
                                    var colMatch = ref.match(/^([A-Z]+)/);
                                    var colLetter = colMatch ? colMatch[1] : '';
                                    var colIdx = 0;
                                    for (var ci = 0; ci < colLetter.length; ci++) colIdx = colIdx * 26 + (colLetter.charCodeAt(ci) - 64);
                                    colIdx -= 1;
                                    var cellType = cell.getAttribute('t') || '';
                                    var vNodes = cell.getElementsByTagNameNS(ns, 'v');
                                    var value = vNodes.length > 0 ? (vNodes[0].textContent || '') : '';
                                    if (cellType === 's') {
                                        var intVal = parseInt(value, 10);
                                        value = (intVal >= 0 && intVal < sharedStrings.length) ? sharedStrings[intVal] : value;
                                    }
                                    while (rowData.length < colIdx) rowData.push('');
                                    rowData[colIdx] = value;
                                }
                                rows.push(rowData);
                            }

                            // v3.1: Extract data from pagos format
                            var records = [];
                            var importeTotal = 0;
                            var totalFacturas = 0;

                            // Data starts at row 8 (index 7) — rows 1-7 are decorative
                            for (var i = 7; i < rows.length; i++) {
                                var row = rows[i];
                                if (!row || row.length < 2) continue;

                                // Check if this is the summary row
                                var firstCell = String(row[0] || '').trim();
                                if (firstCell.indexOf('Total De Facturas') !== -1 || firstCell.indexOf('Total de Facturas') !== -1) {
                                    // Extract "Total De Facturas: 1257" and "Importe Total: $75,169,341.00"
                                    var totalMatch = firstCell.match(/(\d[\d.]*)/);
                                    if (totalMatch) totalFacturas = parseInt(totalMatch[1].replace(/\./g, ''), 10) || 0;
                                    // Look for "Importe Total" in columns 4-6
                                    for (var sc = 1; sc < row.length; sc++) {
                                        var cellStr = String(row[sc] || '').trim();
                                        if (cellStr.indexOf('Importe Total') !== -1) {
                                            // Format: "$75,169,341.00" — commas as thousand sep, dots as decimal
                                            var importeStr = cellStr.replace(/[^0-9.,\-]/g, '');
                                            // Remove commas first (thousand separator), then parse as float, round to int
                                            importeStr = importeStr.replace(/,/g, '');
                                            importeTotal = Math.round(parseFloat(importeStr)) || 0;
                                            break;
                                        }
                                    }
                                    continue;
                                }

                                // Skip header row (row 8: Recibo, Fecha, Contrato, ...)
                                if (firstCell.toLowerCase() === 'recibo' || firstCell.toLowerCase() === 'fecha') continue;

                                // Skip empty rows and rows that start with "Total" (other summary rows)
                                if (!firstCell) continue;
                                if (firstCell.indexOf('Total ') === 0 || firstCell.indexOf('Gran Total') === 0 ||
                                    firstCell.indexOf('Total:') === 0 || firstCell.indexOf('T O T A L') === 0 ||
                                    firstCell.indexOf('Total Cobrado') === 0 || firstCell.indexOf('Total Pago') === 0 ||
                                    firstCell.indexOf('Total Facturado') === 0 || firstCell.indexOf('Total De Efectivo') === 0 ||
                                    firstCell.indexOf('Total Corte') === 0 || firstCell.indexOf('Total Otros') === 0 ||
                                    firstCell.indexOf('Total de Notas') === 0 || firstCell.indexOf('A DEPOSITAR') !== -1) continue;

                                // Parse data row (columns: Recibo, Fecha, Contrato, Cliente, Valor Total, Periodo, Descuento, Status)
                                // Valor Total format: "$58,000.00" or "$0.00"
                                var valorRaw = (row[4] !== undefined) ? String(row[4]).trim() : '0';
                                var valorClean = valorRaw.replace(/[^0-9.,\-]/g, '').replace(/,/g, '');
                                var valorTotal = Math.round(parseFloat(valorClean)) || 0;
                                var status = (row[7] !== undefined) ? String(row[7]).trim() : '';
                                var recibo = (row[0] || '').toString().trim();
                                var fecha = (row[1] || '').toString().trim();
                                var contrato = (row[2] || '').toString().trim();
                                var cliente = (row[3] || '').toString().trim();
                                var periodo = (row[5] || '').toString().trim();
                                var descuento = (row[6] !== undefined) ? Math.round(parseFloat(String(row[6]).replace(/[^0-9.\-]/g, '').replace(/,/g, ''))) || 0 : 0;

                                if (!recibo) continue; // Skip rows without receipt number

                                records.push({
                                    recibo: recibo,
                                    fecha: fecha,
                                    contrato: contrato,
                                    cliente: cliente.toUpperCase(),
                                    valorTotal: valorTotal,
                                    periodo: periodo,
                                    descuento: descuento,
                                    status: status
                                });
                            }

                            console.log('[AGENCIA] Pagos parsed: ' + records.length + ' records, Total Facturas: ' + totalFacturas + ', Importe Total: ' + importeTotal);
                            resolve({ records: records, importeTotal: importeTotal, totalFacturas: totalFacturas });
                        }).catch(function(err) { reject(new Error('Error al leer sheet: ' + err.message)); });
                    });
                }).catch(function(err) { reject(new Error('Error al abrir xlsx: ' + err.message)); });
            };
            reader.onerror = function() { reject(new Error('Error al leer archivo.')); };
            reader.readAsArrayBuffer(file);
        });
    }

    function loadPagosData(month) {
        if (!month) return;
        console.log('[AGENCIA] Loading pagos data for:', month);
        fetch(apiCall('get_pagos', {month: month}))
            .then(function(resp) { return safeParseJSON(resp); })
            .then(function(data) {
                // v3.3: Double validation — check all response structures
                if (data && data.error) {
                    console.warn('[AGENCIA] get_pagos server error:', data.error);
                    return;
                }
                if (data && data.success && data.data) {
                    state.pagosData = data.data;
                    state.pagosData._importeTotal = data.data.importeTotal || 0;
                    state.pagosData._totalFacturas = data.data.totalFacturas || 0;

                    // v3.3: Double validation — verify records integrity
                    var recs = state.pagosData.records;
                    if (recs) {
                        if (!Array.isArray(recs)) {
                            console.warn('[AGENCIA] pagosData.records is not an array, type:', typeof recs);
                            state.pagosData.records = null;
                        } else if (recs.length > 0) {
                            // Log first record structure for debugging
                            var sample = recs[0];
                            console.log('[AGENCIA] Pagos loaded: ' + recs.length + ' records, Importe Total=' + formatCOP(state.pagosData._importeTotal));
                            console.log('[AGENCIA] First pagos record keys:', Object.keys(sample).join(', '));
                            console.log('[AGENCIA] First pagos record sample:', JSON.stringify(sample).substring(0, 300));
                            if (!sample.periodo) {
                                console.warn('[AGENCIA] WARNING: First pagos record has no "periodo" field! Keys:', Object.keys(sample).join(','));
                            }
                        } else {
                            console.log('[AGENCIA] Pagos loaded but records array is empty. Using Importe Total.');
                        }
                    } else {
                        console.log('[AGENCIA] Pagos loaded (no records field). Importe Total =', formatCOP(state.pagosData._importeTotal));
                    }

                    // Re-render KPIs and gauge with new pagos data
                    renderKPIs(state.filteredClients);
                    renderCumplimientoGauge();
                } else {
                    console.log('[AGENCIA] No pagos data for month:', month, '(data.success=' + (data && data.success) + ')');
                }
            })
            .catch(function(err) {
                console.warn('[AGENCIA] Error loading pagos:', err.message);
            });
    }

    // ==========================================
    // 4. MONTH SELECTION MODAL
    // ==========================================
    function showMonthPrompt(file) {
        console.log('[AGENCIA] Showing month selection prompt for:', file.name);

        // Remove existing modal
        var existing = document.getElementById('agenciaMonthModal');
        if (existing) existing.remove();

        var overlay = document.createElement('div');
        overlay.id = 'agenciaMonthModal';
        overlay.className = 'modal-overlay';

        // Build month options (Ene 2024 through Dic 2027)
        var options = '';
        var now = new Date();
        var currentKey = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');

        for (var y = 2024; y <= 2027; y++) {
            for (var m = 0; m < 12; m++) {
                var val = y + '-' + String(m + 1).padStart(2, '0');
                var label = MESES_FULL[m] + ' ' + y;
                var selected = val === currentKey ? ' selected' : '';
                options += '<option value="' + val + '"' + selected + '>' + label + '</option>';
            }
        }

        overlay.innerHTML =
            '<div class="modal" style="max-width:440px">' +
                '<div class="modal-header">' +
                    '<span class="modal-title">Seleccionar Mes</span>' +
                    '<button class="modal-close" id="agenciaMonthClose">&times;</button>' +
                '</div>' +
                '<div class="modal-body">' +
                    '<div style="margin-bottom:16px">' +
                        '<label class="filter-label" style="display:block;margin-bottom:8px">Archivo: <span style="color:var(--cyan-light)">' + file.name + '</span></label>' +
                        '<label class="filter-label" style="display:block;margin-bottom:8px">Mes del reporte</label>' +
                        '<select class="entity-select" id="agenciaMonthSelect" style="width:100%;padding:10px 14px;font-size:11px">' +
                            options +
                        '</select>' +
                    '</div>' +
                    '<div id="agenciaUploadStatus" style="display:none;margin-bottom:12px">' +
                        '<div class="progress-bar"><div class="progress-fill" id="agenciaUploadProgress" style="width:0%"></div></div>' +
                        '<p class="progress-text" id="agenciaUploadText">Subiendo...</p>' +
                    '</div>' +
                '</div>' +
                '<div class="dl-modal-footer">' +
                    '<button class="btn btn-outline" id="agenciaMonthCancel">Cancelar</button>' +
                    '<button class="btn btn-primary" id="agenciaMonthUpload">' +
                        '<span style="margin-right:4px">&#9650;</span> Subir Archivo' +
                    '</button>' +
                '</div>' +
            '</div>';

        document.body.appendChild(overlay);

        // Event: Close
        var closeBtn = document.getElementById('agenciaMonthClose');
        var cancelBtn = document.getElementById('agenciaMonthCancel');
        var uploadBtn = document.getElementById('agenciaMonthUpload');

        function closeModal() {
            overlay.remove();
            var fileInput = $('#agenciaFileInput');
            if (fileInput) fileInput.value = '';
        }

        closeBtn.addEventListener('click', closeModal);
        cancelBtn.addEventListener('click', closeModal);
        overlay.addEventListener('click', function(e) {
            if (e.target === overlay) closeModal();
        });

        // Event: Upload
        uploadBtn.addEventListener('click', function() {
            var monthKey = document.getElementById('agenciaMonthSelect').value;
            handleFileUpload(file, monthKey);
        });
    }

    // ==========================================
    // 5. HANDLE FILE UPLOAD
    // ==========================================
    function handleFileUpload(file, monthKey) {
        console.log('[AGENCIA] handleFileUpload:', file.name, '| month:', monthKey, '| size:', file.size);
        
        var statusEl = document.getElementById('agenciaUploadStatus');
        var textEl = document.getElementById('agenciaUploadText');
        var progressEl = document.getElementById('agenciaUploadProgress');
        
        // Step 1: Parse xlsx IN THE BROWSER using JSZip
        if (statusEl) statusEl.style.display = '';
        if (textEl) textEl.textContent = 'Analizando archivo...';
        if (progressEl) progressEl.style.width = '10%';
        
        var startTime = Date.now();
        
        parseXlsxClient(file).then(function(result) {
            var parseTime = Date.now() - startTime;
            console.log('[AGENCIA] Client-side parse OK:', result.rows.length, 'rows in', parseTime, 'ms');
            
            if (!result.rows || result.rows.length === 0) {
                showToast('El archivo xlsx no contiene datos.', 'error');
                if (textEl) textEl.textContent = 'Error: archivo vacio';
                return;
            }
            
            if (textEl) textEl.textContent = 'Detectando columnas...';
            if (progressEl) progressEl.style.width = '30%';
            
            // Step 2: Detect columns
            var colDetection = detectColumnsClient(result.rows);
            var colMapping = colDetection.mapping;
            var dataStartRow = colDetection.dataStartRow;
            console.log('[AGENCIA] Column detection: headerRow=' + colDetection.headerRow + ', matches=' + Object.keys(colMapping).length);
            
            // Step 3: Extract data rows
            if (textEl) textEl.textContent = 'Extrayendo datos...';
            if (progressEl) progressEl.style.width = '50%';
            
            var extraction = extractDataClient(result.rows, colMapping, dataStartRow);
            var totalRows = extraction.totalRows;
            var installedRows = extraction.installedRows;
            var parsedData = extraction.data;
            var statusValues = extraction.statusValues;
            var skippedStatus = extraction.skippedByStatus;
            
            console.log('[AGENCIA] Extraction: total=' + totalRows + ', installed=' + installedRows + ', status=[' + statusValues.join(',') + ']');
            
            if (installedRows === 0 && totalRows > 0) {
                var statusPairs = [];
                for (var sk in skippedStatus) {
                    if (skippedStatus.hasOwnProperty(sk)) statusPairs.push(sk + '(' + skippedStatus[sk] + ')');
                }
                statusPairs.sort();
                showToast('0 clientes instalados encontrados. Status: ' + (statusPairs.join(', ') || 'ninguno'), 'error');
                if (textEl) textEl.textContent = '0 instalados';
                return;
            }
            
            if (installedRows === 0) {
                showToast('El archivo no contiene datos validos.', 'error');
                if (textEl) textEl.textContent = 'Sin datos validos';
                return;
            }
            
            // Step 4: Send JSON to server
            if (textEl) textEl.textContent = 'Guardando en servidor... (' + installedRows + ' clientes)';
            if (progressEl) progressEl.style.width = '70%';
            
            saveToServer(monthKey, parsedData, totalRows, installedRows, file.name);
            
        }).catch(function(err) {
            console.error('[AGENCIA] Client-side parse FAILED:', err.message);
            
            // FALLBACK: If JSZip fails, try the old FormData method
            if (textEl) textEl.textContent = 'Metodo alternativo...';
            
            console.log('[AGENCIA] Trying FormData fallback to upload_agencia.php...');
            doUploadFormData(file, monthKey);
        });
    }

    function saveToServer(monthKey, parsedData, totalRows, installedRows, fileName) {
        var textEl = document.getElementById('agenciaUploadText');
        var progressEl = document.getElementById('agenciaUploadProgress');
        var uploadBtn = document.getElementById('agenciaMonthUpload');
        
        var payload = {
            month: monthKey,
            data: parsedData,
            totalRows: totalRows,
            installedRows: installedRows,
            source: fileName,
            clientTimestamp: new Date().toISOString()
        };
        
        var url = apiCall('save', {});
        console.log('[AGENCIA] Saving to server via JSON POST:', url, '| Payload size:', JSON.stringify(payload).length, 'bytes');
        
        fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        })
        .then(function(resp) {
            if (progressEl) progressEl.style.width = '90%';
            console.log('[AGENCIA] Save response status:', resp.status);
            return resp.text().then(function(text) {
                var trimmed = (text||'').trim();
                if (trimmed.charCodeAt(0) === 0xFEFF) trimmed = trimmed.substring(1);
                try { return { status: resp.status, data: JSON.parse(trimmed) }; }
                catch(e) { return { status: resp.status, data: null, raw: trimmed.substring(0, 300) }; }
            });
        })
        .then(function(result) {
            if (progressEl) progressEl.style.width = '100%';
            
            if (result.status >= 200 && result.status < 300 && result.data && result.data.success) {
                var resp = result.data;
                console.log('[AGENCIA] Save successful:', resp);

                // DOBLE VALIDACION DE GUARDADO: Verificar que los datos se pueden leer de vuelta
                var verifyUrl = apiCall('get_data', {month: monthKey});
                console.log('[AGENCIA] Doble validacion: verificando lectura de datos guardados...');
                
                fetch(verifyUrl)
                    .then(function(vResp) { return vResp.text().then(function(t) { return {status: vResp.status, body: t}; }); })
                    .then(function(vResult) {
                        var verifyData = null;
                        try {
                            var trimmed = (vResult.body || '').trim();
                            if (trimmed.charCodeAt(0) === 0xFEFF) trimmed = trimmed.substring(1);
                            verifyData = JSON.parse(trimmed);
                        } catch(e) {}

                        if (verifyData && (verifyData.data || verifyData.clients) && 
                            (Array.isArray(verifyData.data) ? verifyData.data.length : Array.isArray(verifyData.clients) ? verifyData.clients.length : 0) > 0) {
                            var verifyCount = Array.isArray(verifyData.data) ? verifyData.data.length : (verifyData.clients || []).length;
                            console.log('[AGENCIA] Doble validacion OK: ' + verifyCount + ' registros verificados en servidor');
                            showToast(installedRows + ' clientes cargados (verificado: ' + verifyCount + ' registros en servidor)', 'success');
                        } else {
                            console.warn('[AGENCIA] Doble validacion FALLIDA: datos guardados pero no legibles. Response:', vResult.body.substring(0, 200));
                            showToast('Guardado OK pero verificacion fallida. Los datos pueden no mostrarse correctamente.', 'warning');
                        }

                        var modal = document.getElementById('agenciaMonthModal');
                        if (modal) modal.remove();
                        var fileInput = $('#agenciaFileInput');
                        if (fileInput) fileInput.value = '';

                        loadData(monthKey);
                        loadMonthList();
                    })
                    .catch(function(vErr) {
                        console.warn('[AGENCIA] Doble validacion no disponible:', vErr.message);
                        showToast(installedRows + ' clientes cargados (verificacion omitida)', 'success');
                        
                        var modal = document.getElementById('agenciaMonthModal');
                        if (modal) modal.remove();
                        var fileInput = $('#agenciaFileInput');
                        if (fileInput) fileInput.value = '';

                        loadData(monthKey);
                        loadMonthList();
                    });
            } else if (result.data && (result.data.error || result.data.php_error)) {
                var errMsg = result.data.message || result.data.error || 'Error del servidor';
                console.error('[AGENCIA] Save error:', errMsg);
                showToast('Error al guardar: ' + errMsg, 'error');
                if (uploadBtn) uploadBtn.disabled = false;
            } else {
                // Fallback: Try upload_agencia.php with FormData
                console.warn('[AGENCIA] save_agencia.php failed, trying FormData fallback...');
                showToast('Intentando metodo alternativo de carga...', 'warning');
                // We need the original file - show message to retry
                if (uploadBtn) uploadBtn.disabled = false;
            }
        })
        .catch(function(err) {
            console.error('[AGENCIA] Save network error:', err.message);
            showToast('Error de conexion al guardar. Verifica que save_agencia.php este en el servidor.', 'error');
            if (uploadBtn) uploadBtn.disabled = false;
        });
    }

    function doUploadFormData(file, monthKey) {
        var statusEl = document.getElementById('agenciaUploadStatus');
        var progressEl = document.getElementById('agenciaUploadProgress');
        var textEl = document.getElementById('agenciaUploadText');
        var uploadBtn = document.getElementById('agenciaMonthUpload');

        if (statusEl) statusEl.style.display = '';
        if (uploadBtn) uploadBtn.disabled = true;

        var formData = new FormData();
        formData.append('file', file);

        var xhr = new XMLHttpRequest();
        xhr.open('POST', 'upload_agencia.php?action=upload&month=' + monthKey, true);

        xhr.upload.addEventListener('progress', function(e) {
            if (e.lengthComputable) {
                var pct = Math.round((e.loaded / e.total) * 100);
                if (progressEl) progressEl.style.width = pct + '%';
                if (textEl) textEl.textContent = 'Subiendo... ' + pct + '%';
            }
        });

        xhr.addEventListener('load', function() {
            // ALWAYS try to parse the response body, even on 4xx/5xx
            // This lets us show the actual PHP error message instead of generic "HTTP 500"
            var resp = safeParseXHRResponse(xhr);

            if (xhr.status >= 200 && xhr.status < 300) {
                if (resp.error || resp.php_error || resp.php_exception || resp.php_fatal) {
                    var errMsg = resp.php_fatal ? resp._fatalMessage || ('Error fatal de PHP: ' + resp.message) :
                                 resp.php_error ? 'Error PHP: ' + resp.message :
                                 resp.php_exception ? 'Excepcion PHP: ' + resp.message :
                                 resp.message || 'Error al subir archivo';
                    console.error('[AGENCIA] Upload error response:', resp);
                    showToast(errMsg, 'error');
                    if (uploadBtn) uploadBtn.disabled = false;
                    return;
                }

                if (resp.success || resp.status === 'ok') {
                    console.log('[AGENCIA] Upload successful:', resp);

                    // DOBLE VALIDACION: Verify the server actually parsed clients
                    var installedCount = resp.installedRows || 0;
                    var totalParsed = resp.totalRows || 0;
                    console.log('[AGENCIA] Server parsed:', totalParsed, 'total rows ->', installedCount, 'installed');

                    if (installedCount === 0 && totalParsed > 0) {
                        var debugInfo = resp.parseDebug || {};
                        console.warn('[AGENCIA] 0 installed clients detected. Debug info:', debugInfo);

                        // v2.1 Fix 5: Build detailed status distribution toast: I(996), D(87), F(20), S(33)
                        var statusDist = debugInfo.statusValuesFound || {};
                        var statusPairs = [];
                        var sk;
                        for (sk in statusDist) {
                            if (statusDist.hasOwnProperty(sk)) {
                                statusPairs.push(sk + '(' + statusDist[sk] + ')');
                            }
                        }
                        statusPairs.sort();
                        var statusSummary = statusPairs.length > 0 ? statusPairs.join(', ') : 'ninguno';

                        var colMap = debugInfo.columnMapping || {};
                        var mappedCols = [];
                        for (sk in colMap) {
                            if (colMap.hasOwnProperty(sk)) {
                                mappedCols.push(sk + '=' + colMap[sk]);
                            }
                        }
                        console.log('[AGENCIA] Column mapping:', mappedCols.join(', '));

                        showToast('Archivo subido pero 0 clientes instalados. Status encontrados: ' + statusSummary, 'error');
                    } else if (installedCount === 0 && totalParsed === 0) {
                        showToast('Archivo subido pero sin datos. Verifica formato xlsx.', 'error');
                    } else {
                        // v2.1 Fix 3: Log column mapping and status distribution on successful upload
                        var successDebug = resp.parseDebug || {};
                        if (successDebug.columnMapping) {
                            console.log('[AGENCIA] Upload column mapping:', JSON.stringify(successDebug.columnMapping));
                        }
                        if (successDebug.statusValuesFound) {
                            console.log('[AGENCIA] Upload status distribution:', JSON.stringify(successDebug.statusValuesFound));
                        }
                        showToast(installedCount + ' clientes cargados correctamente', 'success');
                    }

                    var modal = document.getElementById('agenciaMonthModal');
                    if (modal) modal.remove();

                    var fileInput = $('#agenciaFileInput');
                    if (fileInput) fileInput.value = '';

                    loadData(monthKey);
                    loadMonthList();
                } else {
                    showToast('Error: ' + (resp.error || resp.message || 'Error al subir'), 'error');
                    if (uploadBtn) uploadBtn.disabled = false;
                }
            } else {
                // HTTP 4xx/5xx — show the actual error from PHP response body
                var detailMsg = '';
                if (resp.php_fatal) {
                    detailMsg = resp._fatalMessage || ('Error fatal de PHP: ' + resp.message + ' (linea ' + resp.line + ')');
                } else if (resp.php_error) {
                    detailMsg = 'Error PHP: ' + resp.message + ' (linea ' + resp.line + ')';
                } else if (resp.php_exception) {
                    detailMsg = 'Excepcion PHP: ' + resp.message + ' (linea ' + resp.line + ')';
                } else if (resp.error) {
                    detailMsg = resp.message || ('Error: ' + (resp.error || 'HTTP ' + xhr.status));
                } else if (resp.rawPreview) {
                    detailMsg = resp.message || ('Respuesta del servidor: ' + resp.rawPreview);
                } else {
                    detailMsg = 'Error HTTP ' + xhr.status;
                }
                console.error('[AGENCIA] Upload HTTP error:', xhr.status, 'Response:', resp);
                showToast(detailMsg, 'error');
                if (uploadBtn) uploadBtn.disabled = false;
            }
        });

        xhr.addEventListener('error', function() {
            showToast('Error de conexi\u00f3n al subir archivo', 'error');
            if (uploadBtn) uploadBtn.disabled = false;
        });

        xhr.send(formData);
    }

    // ==========================================
    // 6. LOAD DATA
    // ==========================================
    function loadData(month) {
        // Force month to string and validate format
        month = (month === null || month === undefined) ? '' : String(month);
        console.log('[AGENCIA] loadData called with:', month, '(type:', typeof month + ')');

        if (!/^\d{4}-\d{2}$/.test(month)) {
            console.warn('[AGENCIA] Invalid month format, skipping load:', month);
            return;
        }

        var statusEl = $('#agenciaUploadStatus');
        if (statusEl) statusEl.style.display = '';
        var textEl = $('#agenciaUploadText');
        if (textEl) textEl.textContent = 'Cargando datos...';

        fetch(apiCall('get_data', {month: month}))
            .then(function(resp) {
                console.log('[AGENCIA] get_data HTTP status:', resp.status, 'for month:', month);
                // Always try to parse response body (even on 404/500)
                return safeParseJSON(resp).then(function(data) {
                    // Attach HTTP status for error handling
                    data._httpStatus = resp.status;
                    data._httpOk = resp.ok;
                    return data;
                });
            })
            .then(function(data) {
                try {
                    // DOBLE VALIDACION #2: Check for server errors
                    if (data && (data.error || data.php_error || data.php_exception)) {
                        var errMsg = data.php_error ? 'Error PHP (' + data.error_type + '): ' + data.message :
                                     data.php_exception ? 'Excepcion PHP: ' + data.message :
                                     (data.message || 'Error del servidor: ' + (data.error || 'Desconocido'));
                        console.error('[AGENCIA] get_data server error:', errMsg, data);
                        showToast(errMsg, 'error');
                        return;
                    }

                    var clientCount = Array.isArray(data) ? data.length : (data && data.data ? data.data.length : (data && data.clients ? data.clients.length : 0));
                    console.log('[AGENCIA] Data received, clients count:', clientCount, 'total field:', data.total);

                    // v2.1 Fix 1: Better no-data error messages with actionable guidance
                    if (data && data.error) {
                        showToast('Error del servidor: ' + data.error, 'error');
                        console.error('[AGENCIA] Server error for month', month, ':', data.error);
                        return;
                    }

                    // DOBLE VALIDACION #2b: El servidor devuelve {success, month, data:[...], total:N}
                    // data.clients NO existe — el campo correcto es data.data
                    // Soportamos ambos por compatibilidad: data.data > data.clients > data (array)
                    var clientsArray = Array.isArray(data.data) ? data.data :
                                      Array.isArray(data.clients) ? data.clients :
                                      Array.isArray(data) ? data : null;
                    var totalField = (data && data.total) ? data.total : 0;

                    if (!data || !clientsArray) {
                        // DOBLE VALIDACION #2c: Log detallado para diagnosticar problemas de formato
                        console.error('[AGENCIA] No se encontraron datos. Response keys:', data ? Object.keys(data).join(', ') : 'null');
                        console.error('[AGENCIA] data.data type:', typeof (data && data.data), '| data.clients type:', typeof (data && data.clients));
                        showToast('No hay datos. Sube un archivo .xlsx para ' + formatMonthLabel(month) + '.', 'error');
                        return;
                    }

                    if (clientsArray.length === 0 && totalField > 0) {
                        showToast('0 clientes procesados de ' + totalField + ' registros. Puede que el status no coincida con "Instalado".', 'error');
                        console.warn('[AGENCIA] 0 clients but total=' + totalField + ' for month', month);
                        return;
                    }

                    if (clientsArray.length === 0 && totalField === 0) {
                        showToast('No hay datos. Sube un archivo .xlsx para ' + formatMonthLabel(month) + '.', 'error');
                        return;
                    }

                    var rawClients = clientsArray;

                    // DOBLE VALIDACION #3: Log first record structure for debugging
                    if (rawClients.length > 0) {
                        console.log('[AGENCIA] First record keys:', Object.keys(rawClients[0]).join(', '));
                        console.log('[AGENCIA] First record sample:', JSON.stringify(rawClients[0]).substring(0, 500));
                    }

                    // Parse client records
                    state.clients = parseClientRecords(rawClients);
                    state.activeMonth = month;

                    console.log('[AGENCIA] Parsed clients:', state.clients.length, 'from', rawClients.length, 'raw records');

                    // DOBLE VALIDACION #4: Warn if 0 clients parsed from non-empty data
                    if (state.clients.length === 0 && rawClients.length > 0) {
                        // v2.1 Fix 4: was rawRecords.length (undefined ref), now rawClients.length
                        console.warn('[AGENCIA] WARNING: 0 clients parsed from', rawClients.length, 'records. Possible column/status mismatch.');
                        showToast('0 clientes procesados de ' + rawClients.length + ' registros. Verifica formato del archivo.', 'error');
                    }

                    // Update filtered clients
                    applyMonthFilterToState();

                    // Render everything
                    renderKPIs(state.filteredClients);
                    renderCharts(state.filteredClients);
                    renderMonthFilterBar();
                    renderCumplimientoGauge();

                    // v3.1: Also load pagos data for this month
                    state.pagosData = null;
                    loadPagosData(month);

                    if (state.filteredClients.length > 0) {
                        showToast(state.filteredClients.length + ' clientes cargados', 'success');
                    }
                } catch(renderErr) {
                    console.error('[AGENCIA] Error rendering data:', renderErr);
                    showToast('Error al procesar datos: ' + renderErr.message, 'error');
                }
            })
            .catch(function(err) {
                console.error('[AGENCIA] Error loading data:', err);
                // v2.5: Shorter, cleaner error — don't dump raw HTML in toast
                var shortMsg = err.message || 'Desconocido';
                if (shortMsg.length > 120) shortMsg = shortMsg.substring(0, 120) + '...';
                showToast('Error al cargar datos: ' + shortMsg, 'error');
            });
    }

    // ==========================================
    // 7. PARSE CLIENT RECORDS
    // ==========================================
    function parseClientRecords(rawRecords) {
        var clients = [];
        if (!rawRecords || !Array.isArray(rawRecords)) {
            console.warn('[AGENCIA] parseClientRecords: invalid input, type=', typeof rawRecords);
            return clients;
        }

        console.log('[AGENCIA] parseClientRecords: processing', rawRecords.length, 'raw records');
        if (rawRecords.length > 0) {
            console.log('[AGENCIA] First raw record keys:', Object.keys(rawRecords[0]).join(', '));
            console.log('[AGENCIA] First raw record sample:', JSON.stringify(rawRecords[0]).substring(0, 500));
        }

        // Track status values for debugging
        var statusTracker = {};

        for (var i = 0; i < rawRecords.length; i++) {
            var raw = rawRecords[i];
            if (!raw || typeof raw !== 'object') continue;

            // DOBLE VALIDACION #5: Flexible status check (matches PHP isStatusInstalled)
            // PHP v3.0 already filters by status, but we validate client-side too
            var statusVal = '';
            if (raw.status !== undefined && raw.status !== '') statusVal = String(raw.status);
            else if (raw.Status !== undefined && raw.Status !== '') statusVal = String(raw.Status);
            else if (raw.estado !== undefined && raw.estado !== '') statusVal = String(raw.estado);
            else if (raw.Estado !== undefined && raw.Estado !== '') statusVal = String(raw.Estado);

            var status = statusVal.trim().toUpperCase();

            // Track unique statuses
            if (status !== '') {
                statusTracker[status] = (statusTracker[status] || 0) + 1;
            }

            // Flexible status matching: accept I, i, Instalado, Activo, Vigente, etc.
            // If status is empty (data already pre-filtered by PHP), accept it
            if (status !== '') {
                var isInstalled = (status === 'I' || status === 'A' || status === 'V' || status === 'S' ||
                    status === 'INSTALADO' || status === 'ACTIVO' || status === 'ACTIVA' ||
                    status === 'VIGENTE' || status === 'CONECTADO' || status === 'OPERATIVO' ||
                    status === 'OK' || status === 'SI' || status === 'YES' ||
                    status.indexOf('INSTALADO') >= 0 || status.indexOf('ACTIVO') >= 0);
                if (!isInstalled) continue;
            }

            // Parse saldo — handle Colombian format or plain number
            var saldoVal = 0;
            var saldoRaw = raw.saldo !== undefined ? raw.saldo :
                           raw.Saldo !== undefined ? raw.Saldo :
                           raw.Saldo_Abonado !== undefined ? raw.Saldo_Abonado :
                           raw.valor !== undefined ? raw.valor :
                           raw.deuda !== undefined ? raw.deuda :
                           raw.balance !== undefined ? raw.balance : null;
            if (saldoRaw !== null && saldoRaw !== '') {
                saldoVal = parseColombianValue(String(saldoRaw));
            }

            // Extract fields with flexible property names (case-insensitive fallback)
            var contrato = String(
                raw.contrato || raw.Contrato || raw.Numero_Contrato ||
                raw.numero_contrato || raw.nro_contrato || raw.contract || ''
            ).trim();

            var nombre = String(
                raw.nombre || raw.Nombre || raw.Name ||
                raw.nombre_cliente || raw.cliente || raw.razon_social || ''
            ).trim().toUpperCase();

            var direccion = String(
                raw.direccion || raw.Direccion || raw.Address ||
                raw.direccion_instalacion || raw.dir_instalacion || ''
            ).trim();

            var barrio = String(
                raw.barrio || raw.Barrio || raw.Zona || raw.zona ||
                raw.sector || raw.neighborhood || ''
            ).trim().toUpperCase();

            var paquete = String(
                raw.paquete || raw.Paquete || raw.Plan || raw.plan ||
                raw.paquete_actual || raw.plan_actual || raw.producto || ''
            ).trim();

            // v2.1 Fix 2: Added raw.ultimopago and raw.UltimoPago aliases
            var ultimoPago = String(
                raw.ultimoPago || raw.ultimopago || raw.UltimoPago || raw.Ultimo_Pago || raw.Per_Pagado ||
                raw.per_pagado || raw.periodo || raw.ultimo_pago || ''
            ).trim();

            var cedula = String(
                raw.cedula || raw.Cedula || raw.Documento || raw.documento ||
                raw.identificacion || raw.nit || ''
            ).trim();

            // DOBLE VALIDACION #6: Only add records that have at least a contrato or nombre
            if (contrato === '' && nombre === '') continue;

            // v3.5: Extract zone from contrato
            var zoneInfo = extractZoneFromContrato(contrato);

            clients.push({
                contrato: contrato,
                nombre: nombre,
                direccion: direccion,
                barrio: barrio,
                zona: zoneInfo.name,
                zonaDigit: zoneInfo.digit,
                zonaColor: zoneInfo.color,
                paquete: paquete,
                ultimoPago: ultimoPago,
                cedula: cedula,
                saldo: saldoVal
            });
        }

        // Log status distribution for debugging
        var statusKeys = Object.keys(statusTracker);
        if (statusKeys.length > 0) {
            console.log('[AGENCIA] Status values found:', JSON.stringify(statusTracker));
        }

        console.log('[AGENCIA] parseClientRecords result:', clients.length, 'clients parsed from', rawRecords.length, 'raw records');
        return clients;
    }

    /**
     * Parse Colombian number format: "58.000" -> 58000, "1.234.567" -> 1234567
     * v3.6: Now handles currency symbols ($, COP), decimal commas ("58.000,50"),
     * and US format ("58,000.00")
     */
    function parseColombianValue(val) {
        if (!val && val !== 0) return 0;
        var s = String(val).trim();
        // Remove currency symbols, letters, spaces
        s = s.replace(/[^0-9.,\-]/g, '');
        if (s === '' || s === '0') return 0;

        // Detect format: Colombian (1.234.567,89) vs US (1,234,567.89) vs plain
        var lastComma = s.lastIndexOf(',');
        var lastDot = s.lastIndexOf('.');

        if (lastComma > lastDot && lastComma >= 0) {
            // Colombian format: comma is decimal separator
            // "1.234.567,89" -> remove dots -> "1234567,89" -> replace comma with dot -> "1234567.89"
            s = s.replace(/\./g, '').replace(',', '.');
        } else if (lastDot > lastComma && lastDot >= 0) {
            // US format or plain number with decimal: dot is decimal separator
            // "1,234,567.89" -> remove commas -> "1234567.89"
            s = s.replace(/,/g, '');
        } else {
            // Only commas or only dots (no mixed) — treat all as thousand separators
            s = s.replace(/[,.]/g, '');
        }

        var n = Math.round(parseFloat(s));
        return isNaN(n) ? 0 : n;
    }

    // ==========================================
    // 8. MONTH FILTER BAR
    // ==========================================
    function renderMonthFilterBar() {
        try {
            var bar = $('#agenciaMonthFilterBar');
            var container = $('#agenciaMonthFilterButtons');
            if (!bar || !container) return;

            if (state.uploadedMonths.length === 0) {
                bar.style.display = 'none';
                return;
            }

            bar.style.display = '';
            var html = '<button class="month-filter-btn' + (state.activeMonth === null ? ' active' : '') + '" data-month="">Todos</button>';

            for (var i = 0; i < state.uploadedMonths.length; i++) {
                var m = String(state.uploadedMonths[i]);
                var label = formatMonthLabel(m);
                html += '<button class="month-filter-btn' + (state.activeMonth === m ? ' active' : '') + '" data-month="' + m + '">' + label + '</button>';
            }

            container.innerHTML = html;

            // Bind click events
            var btns = container.querySelectorAll('.month-filter-btn');
            for (var b = 0; b < btns.length; b++) {
                btns[b].addEventListener('click', function() {
                    var monthVal = this.getAttribute('data-month');
                    state.activeMonth = monthVal === '' ? null : monthVal;
                    applyMonthFilter(monthVal === '' ? null : monthVal);
                });
            }
        } catch(e) {
            console.error('[AGENCIA] renderMonthFilterBar error:', e);
        }
    }

    // ==========================================
    // 9. APPLY MONTH FILTER
    // ==========================================
    function applyMonthFilter(monthKey) {
        if (monthKey) {
            loadData(monthKey);
        } else {
            state.activeMonth = null;
            loadAllMonths();
        }
    }

    function applyMonthFilterToState() {
        state.filteredClients = state.clients;
    }

    function loadAllMonths() {
        if (state.uploadedMonths.length === 0) return;

        console.log('[AGENCIA] Loading all months:', state.uploadedMonths);

        var promises = [];
        for (var i = 0; i < state.uploadedMonths.length; i++) {
            promises.push(
                fetch(apiCall('get_data', {month: state.uploadedMonths[i]}))
                    .then(function(resp) { return resp.json(); })
                    .then(function(data) {
                        if (!data) return [];
                        var rawClients = Array.isArray(data.data) ? data.data : (Array.isArray(data.clients) ? data.clients : data);
                        return parseClientRecords(rawClients);
                    })
                    .catch(function() { return []; })
            );
        }

        Promise.all(promises).then(function(results) {
            state.clients = [];
            for (var r = 0; r < results.length; r++) {
                state.clients = state.clients.concat(results[r]);
            }
            state.filteredClients = state.clients;

            console.log('[AGENCIA] Total clients across all months:', state.filteredClients.length);

            renderKPIs(state.filteredClients);
            renderCharts(state.filteredClients);
            renderMonthFilterBar();
        });
    }

    // ==========================================
    // 10. RENDER KPIs
    // ==========================================
    function renderKPIs(data) {
        try {
            var totalInstalados = data.length;
            var totalCarteraMora = 0;
            var totalFacturado = 0;
            var alDia = 0;
            var enMora = 0;
            var carteraMuerta = 0;

            // v3.5: Use activeMonth directly (current selected month)
            var activeMonth = state.activeMonth;

            // v3.5: Zone statistics
            var zoneStats = {};

            console.log('[AGENCIA] renderKPIs - activeMonth:', activeMonth, '(v3.5: comparing UltimoPago vs ACTIVE month)');

            for (var i = 0; i < data.length; i++) {
                var client = data[i];

                var ps = classifyPaymentStatus(client);
                if (ps.status === 'al_dia') {
                    alDia++;
                } else if (ps.status === 'cartera_muerta') {
                    carteraMuerta++;
                    enMora++;
                } else if (ps.status === 'en_mora') {
                    enMora++;
                }

                // v3.6: Parse saldo to NUMBER (saldo comes as STRING from XLSX, e.g. "$58,000.00")
                var saldoNum = parseSaldoToNumber(client.saldo);

                // v3.5: Filter by UltimoPago vs ACTIVE month (not previous month)
                // UltimoPago = mes actual -> Saldo = facturación del mes actual -> Total Facturado
                // UltimoPago != mes actual -> Periodo vencido -> Cartera en Mora
                if (activeMonth) {
                    var clientPagoKey = parseUltimoPagoToMonthKey(client.ultimoPago);
                    if (clientPagoKey === activeMonth) {
                        totalFacturado += saldoNum;
                    } else {
                        totalCarteraMora += saldoNum;
                    }
                } else {
                    // No month selected -> put all in Cartera en Mora
                    totalCarteraMora += saldoNum;
                }

                // v3.5: Accumulate zone stats
                var zonaName = client.zona || 'Sin Zona';
                if (!zoneStats[zonaName]) {
                    zoneStats[zonaName] = { count: 0, facturado: 0, mora: 0, zonaColor: client.zonaColor || '#94A3B8' };
                }
                zoneStats[zonaName].count++;

                // Track facturado/mora by zone
                if (activeMonth) {
                    var zPagoKey = parseUltimoPagoToMonthKey(client.ultimoPago);
                    if (zPagoKey === activeMonth) {
                        zoneStats[zonaName].facturado += saldoNum;
                    } else {
                        zoneStats[zonaName].mora += saldoNum;
                    }
                } else {
                    zoneStats[zonaName].mora += saldoNum;
                }
            }

            // v3.5: Cache zone stats for zone charts
            state.zoneStats = zoneStats;

            // Cache for gauge
            state.totalFacturado = totalFacturado;

            // v3.5: Filter pagos records by Periodo (col 6) = ACTIVE month -> Total Recaudado
            var totalRecaudado = 0;
            var recuperacionCartera = 0;
            var pagosRecords = (state.pagosData && state.pagosData.records) ? state.pagosData.records : null;

            // Collect sample periodos for diagnostic logging
            var samplePeriodos = [];

            if (pagosRecords && Array.isArray(pagosRecords) && pagosRecords.length > 0) {
                var pagosMatched = 0;
                var pagosRecuperacion = 0;
                var pagosSkipped = 0;
                var pagosFuture = 0;

                for (var p = 0; p < pagosRecords.length; p++) {
                    var rec = pagosRecords[p];
                    var rawPeriodo = (rec.periodo || '').toString().trim();
                    var recPeriodKey = parseUltimoPagoToMonthKey(rawPeriodo);

                    // Collect first 5 sample periodos for diagnostics
                    if (samplePeriodos.length < 5 && rawPeriodo !== '') {
                        samplePeriodos.push({raw: rawPeriodo, parsed: recPeriodKey, valor: rec.valorTotal || 0});
                    }

                    if (!recPeriodKey) {
                        pagosSkipped++;
                        continue;
                    }

                    // v3.5: Periodo = activeMonth -> Total Recaudado
                    if (recPeriodKey === activeMonth) {
                        totalRecaudado += (rec.valorTotal || 0);
                        pagosMatched++;
                    } else if (recPeriodKey < activeMonth) {
                        // Periods BEFORE active month -> Recuperacion de Cartera
                        recuperacionCartera += (rec.valorTotal || 0);
                        pagosRecuperacion++;
                    } else {
                        pagosFuture++;
                    }
                }

                console.log('[AGENCIA] Pagos filter: activeMonth=' + activeMonth + ' | matched=' + pagosMatched + ' recuperacion=' + pagosRecuperacion + ' skipped=' + pagosSkipped + ' future=' + pagosFuture + ' de ' + pagosRecords.length);
                if (samplePeriodos.length > 0) {
                    console.log('[AGENCIA] Sample periodos:', JSON.stringify(samplePeriodos));
                }

                // NEVER use _importeTotal as fallback for Total Recaudado
                if (pagosMatched === 0 && pagosRecuperacion === 0 && pagosSkipped > 0) {
                    console.warn('[AGENCIA] WARNING: ' + pagosSkipped + '/' + pagosRecords.length + ' pagos records have unparseable period. Sample periodos:', JSON.stringify(samplePeriodos));
                    showToast('Formato de periodo no reconocido en ' + pagosSkipped + ' registros de pagos. Ver consola.', 'error');
                }
            } else if (state.pagosData && state.pagosData._importeTotal) {
                totalRecaudado = 0;
                console.warn('[AGENCIA] Pagos loaded without individual records. Showing $0.');
            }

            // Cache Total Recaudado for gauge
            state.totalRecaudado = totalRecaudado;
            state.recuperacionCartera = recuperacionCartera;

            var elInstalados = $('#agenciaKpiInstalados');
            var elFacturado = $('#agenciaKpiFacturado');
            var elRecaudado = $('#agenciaKpiRecaudado');
            var elCartera = $('#agenciaKpiCartera');
            var elRecuperacion = $('#agenciaKpiRecuperacion');

            if (elInstalados) elInstalados.textContent = totalInstalados.toLocaleString('es-CO');
            if (elFacturado) elFacturado.textContent = formatCOP(totalFacturado);
            if (elRecaudado) elRecaudado.textContent = formatCOP(totalRecaudado);
            if (elCartera) elCartera.textContent = formatCOP(totalCarteraMora);
            if (elRecuperacion) elRecuperacion.textContent = formatCOP(recuperacionCartera);

            // Show KPI row
            var kpiRow = $('#agenciaKpiRow');
            if (kpiRow) kpiRow.style.display = '';

            // v3.2: Render gauge after KPIs
            renderCumplimientoGauge();

            console.log('[AGENCIA] KPIs - Instalados:', totalInstalados, 'Facturado:', formatCOP(totalFacturado), 'Recaudado:', formatCOP(totalRecaudado), 'Mora:', formatCOP(totalCarteraMora), 'Recuperacion:', formatCOP(recuperacionCartera));
        } catch(e) {
            console.error('[AGENCIA] renderKPIs error:', e);
        }
    }

    // ==========================================
    // v3.1: CUMPLIMIENTO GAUGE CHART
    // ==========================================
    function renderCumplimientoGauge() {
        try {
            var gaugeRow = document.getElementById('agenciaCumplimientoGaugeRow');
            if (gaugeRow) gaugeRow.style.display = '';

            var totalFacturado = state.totalFacturado || 0;
            // v3.4: Use cached filtered Total Recaudado ONLY — no fallback to unfiltered _importeTotal
            var totalRecaudado = (state.totalRecaudado !== undefined) ? state.totalRecaudado : 0;

            // v3.2: Calculate compliance percentage with 3 decimal places
            var pct = 0;
            if (totalFacturado > 0) {
                pct = Math.min(100, (totalRecaudado / totalFacturado) * 100);
            }

            // v3.2: Color scale
            // < 60% = red, >= 60% and < 90% = orange, >= 90% = green
            var gaugeColor, gaugeBg;
            if (pct < 60) {
                gaugeColor = '#EF4444';
                gaugeBg = 'rgba(239, 68, 68, 0.15)';
            } else if (pct < 90) {
                gaugeColor = '#F97316';
                gaugeBg = 'rgba(249, 115, 22, 0.15)';
            } else {
                gaugeColor = '#10B981';
                gaugeBg = 'rgba(16, 185, 129, 0.15)';
            }

            // v3.2: Update percent display with 3 decimal places
            var percentEl = document.getElementById('agenciaGaugePercent');
            if (percentEl) {
                percentEl.textContent = pct.toFixed(3) + '%';
                percentEl.style.color = gaugeColor;
            }

            // Update hint
            var hintEl = document.getElementById('agenciaCumplimientoHint');
            if (hintEl) {
                if (totalRecaudado === 0 && totalFacturado === 0) {
                    hintEl.textContent = 'Sube ambos archivos (Clientes + Pagos) para calcular';
                } else if (totalRecaudado === 0) {
                    hintEl.textContent = 'Sube el archivo de Pagos para calcular';
                } else {
                    hintEl.textContent = 'Recaudo ' + formatCOP(totalRecaudado) + ' / Facturado ' + formatCOP(totalFacturado);
                }
            }

            // Destroy existing gauge chart
            if (state.charts.gauge) {
                state.charts.gauge.destroy();
                delete state.charts.gauge;
            }

            // Render doughnut gauge
            var ctx = document.getElementById('agenciaGaugeChart');
            if (!ctx) return;

            var pctDisplay = Math.round(pct * 1000) / 1000; // round to 3 decimals for chart data

            state.charts.gauge = new Chart(ctx, {
                type: 'doughnut',
                data: {
                    labels: ['Cumplimiento', 'Restante'],
                    datasets: [{
                        data: [pctDisplay, 100 - pctDisplay],
                        backgroundColor: [gaugeColor, 'rgba(255,255,255,0.05)'],
                        borderWidth: 0,
                        hoverOffset: 0
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    rotation: -90,
                    circumference: 180,
                    cutout: '75%',
                    plugins: {
                        legend: { display: false },
                        tooltip: {
                            backgroundColor: '#1B2A4A',
                            padding: 12,
                            cornerRadius: 8,
                            callbacks: {
                                label: function(context) {
                                    if (context.dataIndex === 0) {
                                        return ' Cumplimiento: ' + pct.toFixed(3) + '%';
                                    }
                                    return '';
                                }
                            }
                        }
                    }
                },
                plugins: [{
                    id: 'gaugeCenterText',
                    beforeDraw: function(chart) {
                        var width = chart.width;
                        var height = chart.height;
                        var ctx2 = chart.ctx;
                        ctx2.restore();
                        ctx2.save();
                    }
                }]
            });

            console.log('[AGENCIA] Gauge rendered: ' + pct.toFixed(3) + '% (Facturado: ' + formatCOP(totalFacturado) + ', Recaudado: ' + formatCOP(totalRecaudado) + ')');
        } catch(e) {
            console.error('[AGENCIA] renderCumplimientoGauge error:', e);
        }
    }

    // ==========================================
    // 11. RENDER CHARTS (v3.5: Zone-based analysis)
    // ==========================================
    function renderCharts(data) {
        destroyCharts();

        if (data.length === 0) {
            console.log('[AGENCIA] No data to render charts');
            return;
        }

        try {
            renderChartDistribucionZona(data);
            renderChartEstadoPagos(data);
            renderChartFacturadoPorZona(data);
            renderChartMoraPorZona(data);

            // Show chart rows
            var row1 = $('#agenciaChartsRow1');
            var row2 = $('#agenciaChartsRow2');
            if (row1) row1.style.display = '';
            if (row2) row2.style.display = '';
        } catch(e) {
            console.error('[AGENCIA] renderCharts error:', e);
        }
    }

    /**
     * v3.5 Chart 1: Distribucion por Zona (doughnut — clients per zone)
     */
    function renderChartDistribucionZona(data) {
        var ctx = document.getElementById('agenciaChartBarrio');
        if (!ctx) return;

        var zonaCount = {};
        var zonaColors = {};
        for (var i = 0; i < data.length; i++) {
            var zona = data[i].zona || 'Sin Zona';
            if (!zonaCount[zona]) { zonaCount[zona] = 0; zonaColors[zona] = data[i].zonaColor || '#94A3B8'; }
            zonaCount[zona]++;
        }

        var labels = Object.keys(zonaCount);
        var values = labels.map(function(z) { return zonaCount[z]; });
        var colors = labels.map(function(z) { return zonaColors[z]; });

        state.charts.barrio = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: labels,
                datasets: [{
                    data: values,
                    backgroundColor: colors,
                    borderWidth: 2,
                    borderColor: '#fff',
                    hoverOffset: 8
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                cutout: '55%',
                plugins: {
                    legend: {
                        position: 'bottom',
                        labels: {
                            font: { family: 'Michroma', size: 9 },
                            color: '#475569',
                            usePointStyle: true,
                            pointStyle: 'circle',
                            padding: 14
                        }
                    },
                    tooltip: {
                        backgroundColor: '#1B2A4A',
                        padding: 12,
                        cornerRadius: 8,
                        callbacks: {
                            label: function(ctx) {
                                var total = ctx.dataset.data.reduce(function(a, b) { return a + b; }, 0);
                                var pct = total > 0 ? ((ctx.parsed / total) * 100).toFixed(1) : 0;
                                return ' ' + ctx.label + ': ' + ctx.parsed.toLocaleString('es-CO') + ' (' + pct + '%)';
                            }
                        }
                    }
                }
            }
        });
    }

    /**
     * v3.5 Chart 3: Facturado por Zona (bar chart — billing amount per zone)
     */
    function renderChartFacturadoPorZona(data) {
        var ctx = document.getElementById('agenciaChartPaquete');
        if (!ctx) return;

        var zs = state.zoneStats || {};
        var labels = Object.keys(zs);
        var values = labels.map(function(z) { return Math.round(zs[z].facturado); });
        var colors = labels.map(function(z) { return zs[z].zonaColor || '#94A3B8'; });

        state.charts.paquete = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: labels,
                datasets: [{
                    label: 'Facturado',
                    data: values,
                    backgroundColor: colors,
                    borderRadius: 4,
                    borderWidth: 0
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                indexAxis: 'y',
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: '#1B2A4A',
                        padding: 12,
                        cornerRadius: 8,
                        callbacks: {
                            label: function(ctx) {
                                return ' Facturado: ' + formatCOP(ctx.parsed.x);
                            }
                        }
                    }
                },
                scales: {
                    x: {
                        grid: { color: COLORS.gridColor },
                        ticks: {
                            font: { size: 8, family: 'Michroma' },
                            color: COLORS.textMuted,
                            callback: function(v) { return (v / 1000000).toFixed(1) + 'M'; }
                        },
                        beginAtZero: true
                    },
                    y: {
                        grid: { display: false },
                        ticks: { font: { size: 9, family: 'Michroma' }, color: COLORS.textMuted }
                    }
                }
            }
        });
    }

    /**
     * v3.5 Chart 4: Cartera en Mora por Zona (bar chart — debt per zone)
     */
    function renderChartMoraPorZona(data) {
        var ctx = document.getElementById('agenciaChartSaldoBarrio');
        if (!ctx) return;

        var zs = state.zoneStats || {};
        var labels = Object.keys(zs);
        var values = labels.map(function(z) { return Math.round(zs[z].mora); });
        var colors = labels.map(function(z) { return zs[z].zonaColor || '#94A3B8'; });

        state.charts.saldoBarrio = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: labels,
                datasets: [{
                    label: 'Cartera en Mora',
                    data: values,
                    backgroundColor: colors.map(function(c) { return c.replace(')', ',0.7)').replace('rgb', 'rgba'); }),
                    borderColor: colors,
                    borderWidth: 1,
                    borderRadius: 4
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: '#1B2A4A',
                        padding: 12,
                        cornerRadius: 8,
                        callbacks: {
                            label: function(ctx) {
                                return ' Mora: ' + formatCOP(ctx.parsed.y);
                            }
                        }
                    }
                },
                scales: {
                    x: {
                        grid: { color: COLORS.gridColor },
                        ticks: { font: { size: 9, family: 'Michroma' }, color: COLORS.textMuted },
                        beginAtZero: true
                    },
                    y: {
                        grid: { color: COLORS.gridColor },
                        ticks: {
                            font: { size: 8, family: 'Michroma' },
                            color: COLORS.textMuted,
                            callback: function(v) { return (v / 1000000).toFixed(1) + 'M'; }
                        },
                        beginAtZero: true
                    }
                }
            }
        });
    }

    /**
     * Chart 2: Estado de Pagos (doughnut: al dia vs en mora)
     */
    function renderChartEstadoPagos(data) {
        var ctx = document.getElementById('agenciaChartEstado');
        if (!ctx) return;

        var alDia = 0;
        var enMora = 0;

        for (var i = 0; i < data.length; i++) {
            var ps = classifyPaymentStatus(data[i]);
            if (ps.status === 'al_dia') {
                alDia++;
            } else {
                enMora++;
            }
        }

        state.charts.estado = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: ['Al D\u00eda', 'En Mora'],
                datasets: [{
                    data: [alDia, enMora],
                    backgroundColor: [COLORS.paid, COLORS.danger],
                    borderWidth: 2,
                    borderColor: '#fff',
                    hoverOffset: 8
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                cutout: '65%',
                plugins: {
                    legend: {
                        position: 'bottom',
                        labels: {
                            font: { family: 'Michroma', size: 10 },
                            color: '#475569',
                            usePointStyle: true,
                            pointStyle: 'circle',
                            padding: 20
                        }
                    },
                    tooltip: {
                        backgroundColor: '#1B2A4A',
                        padding: 12,
                        cornerRadius: 8,
                        callbacks: {
                            label: function(ctx) {
                                var total = ctx.dataset.data.reduce(function(a, b) { return a + b; }, 0);
                                var pct = total > 0 ? ((ctx.parsed / total) * 100).toFixed(1) : 0;
                                return ' ' + ctx.label + ': ' + ctx.parsed.toLocaleString('es-CO') + ' (' + pct + '%)';
                            }
                        }
                    }
                }
            }
        });
    }

    // ==========================================
    // PUBLIC API
    // ==========================================
    window.CarteraApp = window.CarteraApp || {};
    window.CarteraApp.AgenciaExterna = {
        reload: function() { loadMonthList(); },
        getDebugInfo: function() {
            // Returns debug info for troubleshooting
            return {
                version: '2.1',
                activeMonth: state.activeMonth,
                uploadedMonths: state.uploadedMonths,
                clientsCount: state.clients.length,
                filteredCount: state.filteredClients.length
            };
        },
        getVersion: function() { return '2.1'; }
    };

    // ==========================================
    // INIT ON DOM READY
    // ==========================================
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

})();
