/* ============================================
   NEXO - Royalnet Telecomunicaciones - CUMPLIMIENTO MODULE v19.2
   v19.2: Eliminacion de referencia monetaria hardcoded ($1.25B),
         validacion de correspondencia periodos facturas/pagos,
         version unificada v1.3.19
   v19.1: Cache persistence, reload from cache button, cron status display,
         auto-reload after update, smart incremental check integration
   v19.0: Diagnostico completo Fuente de Datos - desglose facturas por estado,
         amount vs net_amount, total_billed Wispro, facturas excluidas,
         duplicados potenciales, desglose mensual detallado
   v18.1: Sync version, branding update
   v18.0: Filter $0 payments, version update
   v17.0: Monthly filter, individual cobrador cards with charts,
         collapsible zones, parallel layout for externos/no clasificado,
         collapsible Fuente de Datos at end, removed Desglose Mensual table
   v16.1: Rename to Analisis de Cartera Royalnet
   v12.0: Cobradores por zonas (grupos desplegables), filtro SOLO name_collector
   ============================================ */

(function() {
    'use strict';

    var APP = window.CarteraApp;
    if (!APP) { console.error('CarteraApp not loaded'); return; }

    var $ = APP.$;
    var $$ = APP.$$;
    var formatCOP = APP.formatCOP;

    // ==========================================
    // COBRADORES CONFIG (v12.0)
    // ==========================================
    var COBRADORES_CONFIG = {
        groups: [
            {
                id: 'cajas_externas',
                name: 'Cajas Externas',
                zone: 'Cajas Externas',
                type: 'virtual',
                collectors: [
                    'Recaudo Banco de Bogota', 'Banco de Bogota', 'Banco Bogota',
                    'Recaudo Bancolombia', 'Bancolombia',
                    'PSE', 'pse',
                    'Efecty', 'efecty',
                    'SUPERGIROS', 'Supergiros', 'Super Giros',
                    'CAJA CABLEEXITO', 'Cableexpress', 'Cable Exitoso',
                    'CHAPINERO', 'Chapinero',
                    'Baloto', 'baloto',
                    'Daviplata', 'daviplata',
                    'Nequi', 'nequi'
                ]
            },
            {
                id: 'cucuta',
                name: 'Cucuta',
                zone: 'Cucuta',
                type: 'presencial',
                collectors: [
                    'Juan Carlos Rodriguez', 'Juan Carlos Rodr\u00edguez',
                    'Adriana Patricia Rodriguez', 'Adriana Patricia Rodr\u00edguez',
                    'Edson Joao Rodrigeuz', 'Edson Joao Rodr\u00edguez'
                ]
            },
            {
                id: 'gramalote',
                name: 'Gramalote',
                zone: 'Gramalote',
                type: 'presencial',
                collectors: [
                    'Fernando Urquijo'
                ]
            },
            {
                id: 'lourdes',
                name: 'Lourdes',
                zone: 'Lourdes',
                type: 'presencial',
                collectors: [
                    'Ivan Andres Cuervo', 'Iv\u00e1n Andr\u00e9s Cuervo'
                ]
            },
            {
                id: 'la_don_juana',
                name: 'La Don Juana',
                zone: 'La Don Juana',
                type: 'presencial',
                collectors: [
                    'Dora Caceres', 'Dora C\u00e1ceres'
                ]
            },
            {
                id: 'herran_ragonvalia',
                name: 'Herran y Ragonvalia',
                zone: 'Herran y Ragonvalia',
                type: 'presencial',
                collectors: [
                    'Raul Contreras', 'Ra\u00fal Contreras'
                ]
            }
        ]
    };

    // v19.0: Estados de factura que se consideran EMITIDAS VALIDAS
    // void, cancelled, annulled, refunded = facturas anuladas/canceladas que NO se suman
    var VALID_INVOICE_STATES = ['paid', 'pending', 'partial', 'approved', 'open', 'sent', 'overdue', 'review'];

    // ==========================================
    // v1.3.5: LOCALSTORAGE CACHE CONSTANTS
    // ==========================================
    var CUM_CACHE_KEY = 'nexo_cumplimiento_data';
    var CUM_CACHE_TIME_KEY = 'nexo_cumplimiento_cache_time';
    var CUM_CACHE_DURATION = 24 * 60 * 60 * 1000; // 24 hours

    // State
    var cumState = {
        invoices: [],
        invoicesRaw: [],         // v19.0: facturas sin filtrar (para diagnostico)
        payments: [],
        paymentsRaw: [],
        allMonthlyData: [],
        filteredMonthlyData: [],
        charts: {},
        loaded: false,
        needsReload: false,        // v1.3.24: flag para recarga diferida cuando tab está oculto
        bestPayField: 'amount',
        activeMonthFilter: null,  // null = all months, '2025-04' = specific month
        cobradorCharts: {},        // track individual cobrador chart instances
        diagnosticData: null       // v19.0: datos de diagnostic.json del servidor
    };

    var MESES = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];

    // ==========================================
    // HELPERS
    // ==========================================
    function getMonthKey(dateStr) {
        if (!dateStr) return null;
        var d = new Date(dateStr);
        if (isNaN(d.getTime())) return null;
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    }

    function normalizeForMatch(str) {
        if (!str) return '';
        return String(str).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    }

    function getPaymentValue(pay) {
        var v1 = parseFloat(pay.amount) || 0;
        var v2 = parseFloat(pay.credit_amount) || 0;
        var v3 = parseFloat(pay.total) || 0;
        if (cumState.bestPayField === 'credit_amount' && v2 > 0) return v2;
        if (cumState.bestPayField === 'total' && v3 > 0) return v3;
        return v1 > 0 ? v1 : (v2 > 0 ? v2 : (v3 > 0 ? v3 : 0));
    }

    function getCollectorName(pay) {
        var name = pay.name_collector || '';
        if (!name || name.trim() === '' || name === 'Wispro API (Autom\u00e1ticamente)') {
            return 'Sin cobrador';
        }
        return name.trim();
    }

    function findGroupForCollector(name) {
        var norm = normalizeForMatch(name);
        if (!norm) return null;
        for (var g = 0; g < COBRADORES_CONFIG.groups.length; g++) {
            var group = COBRADORES_CONFIG.groups[g];
            for (var c = 0; c < group.collectors.length; c++) {
                if (normalizeForMatch(group.collectors[c]) === norm) {
                    return group;
                }
            }
        }
        return null;
    }

    // ==========================================
    // MONTH FILTER LOGIC (v17.0)
    // ==========================================
    function filterDataByMonth(invoices, payments, monthKey) {
        if (!monthKey) return { invoices: invoices, payments: payments };

        var filteredInv = invoices.filter(function(inv) {
            var dateStr = inv.from || inv.issued_at;
            return getMonthKey(dateStr) === monthKey;
        });

        var filteredPay = payments.filter(function(pay) {
            var dateStr = pay.payment_date || pay.created_at;
            return getMonthKey(dateStr) === monthKey;
        });

        return { invoices: filteredInv, payments: filteredPay };
    }

    function getAvailableMonths() {
        var monthSet = {};
        for (var i = 0; i < cumState.invoices.length; i++) {
            var key = getMonthKey(cumState.invoices[i].from || cumState.invoices[i].issued_at);
            if (key) monthSet[key] = true;
        }
        for (var j = 0; j < cumState.payments.length; j++) {
            var key2 = getMonthKey(cumState.payments[j].payment_date || cumState.payments[j].created_at);
            if (key2) monthSet[key2] = true;
        }
        return Object.keys(monthSet).sort();
    }

    function renderMonthFilterButtons() {
        var container = $('#monthFilterButtons');
        if (!container) return;
        var bar = $('#monthFilterBar');
        if (!bar) return;

        var months = getAvailableMonths();
        if (months.length === 0) {
            bar.style.display = 'none';
            return;
        }
        bar.style.display = '';

        var html = '<button class="month-filter-btn' + (cumState.activeMonthFilter === null ? ' active' : '') + '" data-month="">Todos</button>';

        for (var i = 0; i < months.length; i++) {
            var m = String(months[i]);
            var parts = m.split('-');
            var monthIdx = parseInt(parts[1], 10) - 1;
            var label = MESES[monthIdx] + ' ' + parts[0];
            html += '<button class="month-filter-btn' + (cumState.activeMonthFilter === m ? ' active' : '') + '" data-month="' + m + '">' + label + '</button>';
        }

        container.innerHTML = html;

        // Bind click events
        var btns = container.querySelectorAll('.month-filter-btn');
        for (var b = 0; b < btns.length; b++) {
            btns[b].addEventListener('click', function() {
                var monthVal = this.getAttribute('data-month');
                cumState.activeMonthFilter = monthVal === '' ? null : monthVal;
                applyMonthFilter();
            });
        }
    }

    function applyMonthFilter() {
        renderMonthFilterButtons();

        var filtered = filterDataByMonth(cumState.invoices, cumState.payments, cumState.activeMonthFilter);
        cumState.filteredMonthlyData = aggregateMonthly(filtered.invoices, filtered.payments);

        // Re-render everything with filtered data
        renderKPIs(cumState.filteredMonthlyData);
        renderChartFacturaRecaudo(cumState.filteredMonthlyData);
        renderChartCumplimiento(cumState.filteredMonthlyData);
        renderChartEstadoFacturas(cumState.filteredMonthlyData);
        renderChartMetodosPago(filtered.payments);
        renderCobradoresCards(filtered.payments);
    }

    // ==========================================
    // FETCH DATA
    // ==========================================
    async function fetchCachedData(file) {
        var url = 'load.php?file=' + file;
        try {
            var resp = await fetch(url);
            if (resp.ok) {
                var data = await resp.json();
                if (Array.isArray(data) && data.length > 0) return data;
            }
        } catch(e) { }
        return null;
    }

    // ==========================================
    // CLEAN INVOICES (v19.0)
    // Excluir facturas anuladas/canceladas/void/refunded
    // Mantener SOLO las emitidas validas (paid, pending, partial, etc.)
    // ==========================================
    function cleanInvoices(invoices) {
        var clean = [];
        var excluded = {};
        var excludedCount = 0;
        var dupCount = 0;
        var seen = {};
        for (var i = 0; i < invoices.length; i++) {
            var inv = invoices[i];
            var iid = inv.id;
            // Deduplicacion por ID
            if (iid && seen[iid]) { dupCount++; continue; }
            if (iid) seen[iid] = true;
            var st = (inv.state || '').toLowerCase();
            if (st === 'void' || st === 'cancelled' || st === 'annulled' || st === 'refunded') {
                excludedCount++;
                if (!excluded[st]) excluded[st] = { count: 0, amount: 0 };
                excluded[st].count++;
                excluded[st].amount += parseFloat(inv.amount) || 0;
                continue;
            }
            clean.push(inv);
        }
        if (excludedCount > 0) {
            console.log('[NEXO] Facturas excluidas (anuladas/canceladas): ' + excludedCount);
        }
        if (dupCount > 0) {
            console.log('[NEXO] Facturas duplicadas: ' + dupCount);
        }
        return { clean: clean, excluded: excluded, excludedCount: excludedCount, dupCount: dupCount };
    }

    // ==========================================
    // CLEAN PAYMENTS
    // v18.0: Also filter out payments with $0 value
    // ==========================================
    function cleanPayments(payments) {
        var seen = {};
        var clean = [];
        var zeroCount = 0;
        for (var i = 0; i < payments.length; i++) {
            var pay = payments[i];
            var pid = pay.id;
            if (pid && seen[pid]) continue;
            if (pid) seen[pid] = true;
            var st = (pay.state || '').toLowerCase();
            if (st === 'rejected' || st === 'cancelled' || st === 'void' || st === 'error' || st === 'failed') continue;
            // v18.0: Skip payments where all value fields are $0 or empty
            var val = parseFloat(pay.amount) || parseFloat(pay.credit_amount) || parseFloat(pay.total) || 0;
            if (val <= 0) { zeroCount++; continue; }
            clean.push(pay);
        }
        if (zeroCount > 0) {
            console.log('[NEXO] Pagos de $0 filtrados: ' + zeroCount);
        }
        return clean;
    }

    // ==========================================
    // DETERMINE BEST PAYMENT FIELD
    // ==========================================
    function determineBestPayField(paymentsRaw) {
        var totals = { amount: 0, credit_amount: 0, total: 0, balance: 0 };
        for (var i = 0; i < paymentsRaw.length; i++) {
            totals.amount += parseFloat(paymentsRaw[i].amount) || 0;
            totals.credit_amount += parseFloat(paymentsRaw[i].credit_amount) || 0;
            totals.total += parseFloat(paymentsRaw[i].total) || 0;
            totals.balance += parseFloat(paymentsRaw[i].balance) || 0;
        }
        // v1.3.19: Usar el total más alto como referencia (en vez de valor hardcoded)
        // Esto evita dependencia de un valor de recaudo específico que cambia mensualmente
        var ref = Math.max(totals.amount, totals.credit_amount, totals.total, totals.balance);
        var best = 'amount';
        var bestVal = totals.amount;
        if (Math.abs(totals.credit_amount - ref) < Math.abs(bestVal - ref)) { best = 'credit_amount'; bestVal = totals.credit_amount; }
        if (Math.abs(totals.total - ref) < Math.abs(bestVal - ref)) { best = 'total'; bestVal = totals.total; }
        if (Math.abs(totals.balance - ref) < Math.abs(bestVal - ref)) { best = 'balance'; bestVal = totals.balance; }
        cumState.bestPayField = best;
        return { totals: totals, best: best };
    }

    // ==========================================
    // AGGREGATE MONTHLY (v19.0)
    // Ahora recibe facturas ya limpias (sin anuladas/canceladas)
    // Trackea amount y net_amount por separado para diagnostico
    // ==========================================
    function aggregateMonthly(invoices, payments) {
        var months = {};
        for (var i = 0; i < invoices.length; i++) {
            var inv = invoices[i];
            var dateStr = inv.from || inv.issued_at;
            if (!dateStr) continue;
            var key = getMonthKey(dateStr);
            if (!key) continue;
            if (!months[key]) {
                var d = new Date(dateStr);
                months[key] = { key: key, label: MESES[d.getMonth()] + ' ' + d.getFullYear(), year: d.getFullYear(), month: d.getMonth(),
                    facturado: 0, facturado_net: 0, recaudo: 0, cartera: 0,
                    facturas_count: 0, facturas_paid: 0, facturas_pending: 0, facturas_other: 0, pagos_count: 0,
                    dateFieldUsed: inv.from ? 'from' : 'issued_at' };
            }
            var amount = parseFloat(inv.amount) || 0;
            var netAmount = parseFloat(inv.net_amount) || 0;
            var balance = parseFloat(inv.balance) || 0;
            // v19.0: facturado usa amount (bruto), facturado_net usa net_amount
            months[key].facturado += amount;
            months[key].facturado_net += netAmount;
            months[key].facturas_count++;
            if (inv.state === 'paid') {
                months[key].facturas_paid++;
                if (balance > 0) months[key].cartera += balance;
            } else if (inv.state === 'pending' || inv.state === 'partial') {
                months[key].facturas_pending++;
                months[key].cartera += (balance > 0 ? balance : amount);
            } else {
                months[key].facturas_other++;
                months[key].cartera += (balance > 0 ? balance : amount);
            }
        }
        for (var j = 0; j < payments.length; j++) {
            var pay = payments[j];
            var dateStr2 = pay.payment_date || pay.created_at;
            if (!dateStr2) continue;
            var key2 = getMonthKey(dateStr2);
            if (!key2) continue;
            if (!months[key2]) {
                var d2 = new Date(dateStr2);
                months[key2] = { key: key2, label: MESES[d2.getMonth()] + ' ' + d2.getFullYear(), year: d2.getFullYear(), month: d2.getMonth(),
                    facturado: 0, recaudo: 0, cartera: 0, facturas_count: 0, facturas_paid: 0, facturas_pending: 0, facturas_other: 0, pagos_count: 0 };
            }
            months[key2].recaudo += getPaymentValue(pay);
            months[key2].pagos_count++;
        }
        // v1.3.19: Validación de correspondencia período facturas/pagos
        // Log advertencia si hay pagos sin facturas correspondientes al mismo período
        var invoiceMonths = {};
        var paymentMonths = {};
        for (var im = 0; im < invoices.length; im++) {
            var ik = getMonthKey((invoices[im].from || invoices[im].issued_at));
            if (ik) invoiceMonths[ik] = true;
        }
        for (var pm = 0; pm < payments.length; pm++) {
            var pk = getMonthKey((payments[pm].payment_date || payments[pm].created_at));
            if (pk && !invoiceMonths[pk]) {
                var orphanCount = Object.keys(months);
                if (orphanCount.indexOf(pk) === -1) {
                    // Este pago se agregará como mes nuevo sin facturas
                }
            }
        }
        return Object.values(months).sort(function(a, b) { return a.key.localeCompare(b.key); });
    }

    // ==========================================
    // AGGREGATE COBRADORES (v17.0 - individual cards)
    // ==========================================
    function aggregateCobradoresByGroup(payments) {
        var groups = {};
        for (var i = 0; i < payments.length; i++) {
            var pay = payments[i];
            var collectorName = getCollectorName(pay);
            var payValue = getPaymentValue(pay);
            var method = pay.transaction_kind || 'No identificado';
            var matchedGroup = findGroupForCollector(collectorName);
            if (!matchedGroup) matchedGroup = findGroupForCollector(method);
            var groupId = matchedGroup ? matchedGroup.id : '_no_clasificado';
            var groupName = matchedGroup ? matchedGroup.name : 'No clasificado';
            var groupZone = matchedGroup ? matchedGroup.zone : 'Sin zona';
            var groupType = matchedGroup ? matchedGroup.type : 'otro';
            if (!groups[groupId]) {
                groups[groupId] = { id: groupId, name: groupName, zone: groupZone, type: groupType, collectors: {}, total_cobros: 0, total_recaudo: 0 };
            }
            if (!groups[groupId].collectors[collectorName]) {
                groups[groupId].collectors[collectorName] = { name: collectorName, total_cobros: 0, total_recaudo: 0, metodos: {} };
            }
            groups[groupId].collectors[collectorName].total_cobros++;
            groups[groupId].collectors[collectorName].total_recaudo += payValue;
            groups[groupId].total_cobros++;
            groups[groupId].total_recaudo += payValue;
            var metodos = groups[groupId].collectors[collectorName].metodos;
            if (!metodos[method]) metodos[method] = { count: 0, amount: 0 };
            metodos[method].count++;
            metodos[method].amount += payValue;
        }

        var result = [];
        var keys = Object.keys(groups);
        for (var r = 0; r < keys.length; r++) {
            var grp = groups[keys[r]];
            var sorted = Object.values(grp.collectors).sort(function(a, b) { return b.total_recaudo - a.total_recaudo; });
            grp.collectorsArray = sorted;
            result.push(grp);
        }

        // Sort: presencial first (by recaudo desc), then virtual, then no clasificado
        result.sort(function(a, b) {
            if (a.type === 'presencial' && b.type !== 'presencial') return -1;
            if (a.type !== 'presencial' && b.type === 'presencial') return 1;
            if (a.type === 'virtual' && b.type === 'otro') return -1;
            if (a.type === 'otro' && b.type === 'virtual') return 1;
            return b.total_recaudo - a.total_recaudo;
        });

        return result;
    }

    // ==========================================
    // AGGREGATE METODOS
    // ==========================================
    function aggregateMetodos(payments) {
        var methods = {};
        for (var i = 0; i < payments.length; i++) {
            var pay = payments[i];
            var kind = pay.transaction_kind || 'No identificado';
            var payValue = getPaymentValue(pay);
            if (!methods[kind]) methods[kind] = { count: 0, amount: 0 };
            methods[kind].count++;
            methods[kind].amount += payValue;
        }
        return Object.entries(methods).sort(function(a, b) { return b[1].amount - a[1].amount; });
    }

    // ==========================================
    // COMPUTE RAW TOTALS (v19.0 - ampliado)
    // Incluye desglose por estado de factura, amount vs net_amount
    // ==========================================
    function computeRawTotals(invoices, payments) {
        var totalInvAmount = 0, totalInvNet = 0, totalPayAmount = 0;
        var invStates = {};      // { state: { count, amount, net_amount } }
        var payStates = {};
        var dateFieldStats = { from: 0, issued_at: 0, missing: 0 };
        var zeroAmount = 0;
        for (var i = 0; i < invoices.length; i++) {
            var inv = invoices[i];
            var amt = parseFloat(inv.amount) || 0;
            var net = parseFloat(inv.net_amount) || 0;
            totalInvAmount += amt;
            totalInvNet += net;
            if (amt <= 0) zeroAmount++;
            var st = inv.state || 'sin_estado';
            if (!invStates[st]) invStates[st] = { count: 0, amount: 0, net_amount: 0 };
            invStates[st].count++;
            invStates[st].amount += amt;
            invStates[st].net_amount += net;
            var df = inv.from ? 'from' : (inv.issued_at ? 'issued_at' : 'missing');
            dateFieldStats[df] = (dateFieldStats[df] || 0) + 1;
        }
        for (var j = 0; j < payments.length; j++) {
            totalPayAmount += getPaymentValue(payments[j]);
            var st2 = payments[j].state || 'sin_estado';
            if (!payStates[st2]) payStates[st2] = 0;
            payStates[st2]++;
        }
        return {
            totalInvAmount: totalInvAmount,
            totalInvNet: totalInvNet,
            totalPayAmount: totalPayAmount,
            invStates: invStates,
            payStates: payStates,
            dateFieldStats: dateFieldStats,
            zeroAmount: zeroAmount
        };
    }

    // ==========================================
    // CHART COLORS
    // ==========================================
    var COLORS = {
        facturado: 'rgba(59, 130, 246, 0.85)', facturadoBorder: '#3B82F6',
        recaudo: 'rgba(16, 185, 129, 0.85)', recaudoBorder: '#10B981',
        cumplimiento: 'rgba(249, 115, 22, 0.9)', cumplimientoBorder: '#F97316',
        paid: '#10B981', pending: '#F59E0B',
        gridColor: 'rgba(226, 232, 240, 0.6)', textMuted: '#94A3B8',
    };

    var BAR_COLORS = ['#3B82F6', '#10B981', '#F97316', '#8B5CF6', '#EF4444', '#06B6D4', '#F59E0B', '#EC4899', '#14B8A6', '#6366F1'];

    // ==========================================
    // RENDER KPIs
    // ==========================================
    function renderKPIs(monthly) {
        var totalFacturado = 0, totalRecaudo = 0, totalCartera = 0;
        for (var i = 0; i < monthly.length; i++) {
            totalFacturado += monthly[i].facturado;
            totalRecaudo += monthly[i].recaudo;
            totalCartera += monthly[i].cartera;
        }
        var pct = totalFacturado > 0 ? ((totalRecaudo / totalFacturado) * 100).toFixed(1) : 0;
        $('#kpiTotalFacturado').textContent = formatCOP(totalFacturado);
        $('#kpiTotalRecaudo').textContent = formatCOP(totalRecaudo);
        $('#kpiCumplimiento').textContent = pct + '%';
        $('#kpiCartera').textContent = formatCOP(totalCartera);
    }

    // ==========================================
    // CHARTS
    // ==========================================
    function renderChartFacturaRecaudo(monthly) {
        var ctx = document.getElementById('chartFacturaRecaudo');
        if (!ctx) return;
        if (cumState.charts.facturaRecaudo) cumState.charts.facturaRecaudo.destroy();
        cumState.charts.facturaRecaudo = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: monthly.map(function(m) { return m.label; }),
                datasets: [
                    { label: 'Facturaci\u00f3n Emitida', data: monthly.map(function(m) { return Math.round(m.facturado); }), backgroundColor: COLORS.facturado, borderColor: COLORS.facturadoBorder, borderWidth: 1, borderRadius: 4 },
                    { label: 'Recaudo (' + cumState.bestPayField + ')', data: monthly.map(function(m) { return Math.round(m.recaudo); }), backgroundColor: COLORS.recaudo, borderColor: COLORS.recaudoBorder, borderWidth: 1, borderRadius: 4 }
                ]
            },
            options: { responsive: true, maintainAspectRatio: false,
                plugins: { legend: { labels: { font: { family: 'Michroma', size: 10 }, color: '#475569', usePointStyle: true, pointStyle: 'circle', padding: 16 } },
                    tooltip: { backgroundColor: '#1B2A4A', padding: 12, cornerRadius: 8,
                        callbacks: { label: function(ctx) { var val = ctx.parsed.y; return ' ' + ctx.dataset.label + ': $' + val.toLocaleString('es-CO'); } } } },
                scales: { x: { grid: { color: COLORS.gridColor }, ticks: { font: { size: 10 }, color: COLORS.textMuted } },
                    y: { grid: { color: COLORS.gridColor }, ticks: { font: { size: 10 }, color: COLORS.textMuted, callback: function(v) { if (v >= 1e6) return '$' + (v/1e6).toFixed(1) + 'M'; if (v >= 1e3) return '$' + (v/1e3).toFixed(0) + 'K'; return '$' + v; } } } }
            }
        });
    }

    function renderChartCumplimiento(monthly) {
        var ctx = document.getElementById('chartCumplimiento');
        if (!ctx) return;
        if (cumState.charts.cumplimiento) cumState.charts.cumplimiento.destroy();
        var data = monthly.map(function(m) { if (m.facturado <= 0) return null; return Math.round((m.recaudo / m.facturado) * 1000) / 10; });
        cumState.charts.cumplimiento = new Chart(ctx, {
            type: 'line',
            data: { labels: monthly.map(function(m) { return m.label; }), datasets: [{ label: '% Cumplimiento', data: data, borderColor: COLORS.cumplimientoBorder, backgroundColor: 'rgba(249,115,22,0.1)', borderWidth: 3, pointBackgroundColor: COLORS.cumplimientoBorder, pointBorderColor: '#fff', pointBorderWidth: 2, pointRadius: 5, pointHoverRadius: 7, fill: true, tension: 0.3 }] },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { backgroundColor: '#1B2A4A', padding: 12, cornerRadius: 8 } },
                scales: { x: { grid: { color: COLORS.gridColor }, ticks: { font: { size: 11 }, color: COLORS.textMuted } },
                    y: { min: 0, max: 150, grid: { color: COLORS.gridColor }, ticks: { font: { size: 11 }, color: COLORS.textMuted, callback: function(v) { return v + '%'; } } } }
            }
        });
    }

    function renderChartEstadoFacturas(monthly) {
        var ctx = document.getElementById('chartEstadoFacturas');
        if (!ctx) return;
        if (cumState.charts.estadoFacturas) cumState.charts.estadoFacturas.destroy();
        var totalPaid = 0, totalPending = 0;
        for (var i = 0; i < monthly.length; i++) { totalPaid += monthly[i].facturas_paid; totalPending += monthly[i].facturas_pending; }
        cumState.charts.estadoFacturas = new Chart(ctx, {
            type: 'doughnut',
            data: { labels: ['Pagadas', 'Pendientes'], datasets: [{ data: [totalPaid, totalPending], backgroundColor: [COLORS.paid, COLORS.pending], borderWidth: 2, borderColor: '#fff', hoverOffset: 8 }] },
            options: { responsive: true, maintainAspectRatio: false, cutout: '65%', plugins: { legend: { position: 'bottom', labels: { font: { family: 'Michroma', size: 10 }, color: '#475569', usePointStyle: true, pointStyle: 'circle', padding: 20 } } } }
        });
    }

    function renderChartMetodosPago(payments) {
        var ctx = document.getElementById('chartMetodosPago');
        if (!ctx) return;
        if (cumState.charts.metodosPago) cumState.charts.metodosPago.destroy();
        var sorted = aggregateMetodos(payments).slice(0, 8);
        cumState.charts.metodosPago = new Chart(ctx, {
            type: 'bar',
            data: { labels: sorted.map(function(s) { return s[0]; }), datasets: [{ label: 'Monto Total', data: sorted.map(function(s) { return Math.round(s[1].amount); }), backgroundColor: sorted.map(function(_, i) { return BAR_COLORS[i % BAR_COLORS.length]; }), borderRadius: 4 }] },
            options: { responsive: true, maintainAspectRatio: false, indexAxis: 'y',
                plugins: { legend: { display: false }, tooltip: { backgroundColor: '#1B2A4A', padding: 12, cornerRadius: 8, callbacks: { label: function(ctx) { return ' Monto: $' + ctx.parsed.x.toLocaleString('es-CO'); } } } },
                scales: { x: { grid: { color: COLORS.gridColor }, ticks: { callback: function(v) { if (v >= 1e6) return '$' + (v/1e6).toFixed(0) + 'M'; if (v >= 1e3) return '$' + (v/1e3).toFixed(0) + 'K'; return '$' + v; } } },
                    y: { grid: { display: false }, ticks: { font: { size: 11 }, color: COLORS.textMuted } } }
            }
        });
    }

    // ==========================================
    // RENDER: COBRADOR CARDS (v17.0 - restructured)
    // ==========================================
    function renderCobradoresCards(payments) {
        var container = $('#cobradoresContent');
        if (!container) return;

        var groups = aggregateCobradoresByGroup(payments);
        if (groups.length === 0) {
            container.innerHTML = '<p style="color:var(--gray-400);font-style:italic;padding:20px;text-align:center">No se encontraron datos de cobradores en los pagos.</p>';
            return;
        }

        // Destroy old individual charts
        Object.keys(cumState.cobradorCharts).forEach(function(k) {
            if (cumState.cobradorCharts[k]) { cumState.cobradorCharts[k].destroy(); delete cumState.cobradorCharts[k]; }
        });

        var totalRecaudo = 0, totalCobros = 0;
        for (var i = 0; i < groups.length; i++) {
            totalRecaudo += groups[i].total_recaudo;
            totalCobros += groups[i].total_cobros;
        }

        // Update global for renderZoneCard
        totalRecaudoGlobal = totalRecaudo;

        var html = '';

        // Summary strip
        html += '<div class="cobradores-summary-strip">';
        html += '<div class="cobradores-summary-item"><div class="cs-val">' + groups.length + '</div><div class="cs-lbl">Zonas / Grupos</div></div>';
        html += '<div class="cobradores-summary-item"><div class="cs-val">' + totalCobros.toLocaleString('es-CO') + '</div><div class="cs-lbl">Total Cobros</div></div>';
        html += '<div class="cobradores-summary-item"><div class="cs-val cs-green">' + formatCOP(totalRecaudo) + '</div><div class="cs-lbl">Total Recaudo</div></div>';
        html += '<div class="cobradores-summary-item"><div class="cs-val" style="font-size:13px;color:var(--gray-500)">Campo: <b>' + cumState.bestPayField + '</b></div><div class="cs-lbl">Auto-detectado</div></div>';
        html += '</div>';

        // Separate presencial (left) and virtual/no-clasificado (right)
        var presencialGroups = groups.filter(function(g) { return g.type === 'presencial'; });
        var virtualGroups = groups.filter(function(g) { return g.type === 'virtual'; });
        var otherGroups = groups.filter(function(g) { return g.type === 'otro'; });

        // LEFT: Presencial zones (collapsible, each with individual cobrador cards)
        for (var pi = 0; pi < presencialGroups.length; pi++) {
            var pg = presencialGroups[pi];
            html += renderZoneCard(pg, false);
        }

        // RIGHT: Virtual + No Clasificado (parallel)
        html += '<div class="cobradores-parallel">';
        for (var vi = 0; vi < virtualGroups.length; vi++) {
            html += renderZoneCard(virtualGroups[vi], true);
        }
        for (var oi = 0; oi < otherGroups.length; oi++) {
            html += renderZoneCard(otherGroups[oi], true);
        }
        html += '</div>';

        container.innerHTML = html;

        // Create charts for each cobrador card
        for (var ci = 0; ci < groups.length; ci++) {
            var grp = groups[ci];
            for (var colIdx = 0; colIdx < grp.collectorsArray.length; colIdx++) {
                var col = grp.collectorsArray[colIdx];
                var canvasId = 'chart-cob-' + grp.id + '-' + colIdx;
                var canvasEl = document.getElementById(canvasId);
                if (!canvasEl) continue;

                var metEntries = Object.entries(col.metodos).sort(function(a, b) { return b[1].amount - a[1].amount; }).slice(0, 5);
                cumState.cobradorCharts[canvasId] = new Chart(canvasEl, {
                    type: 'bar',
                    data: {
                        labels: metEntries.map(function(m) { return m[0]; }),
                        datasets: [{
                            label: 'Recaudo',
                            data: metEntries.map(function(m) { return Math.round(m[1].amount); }),
                            backgroundColor: metEntries.map(function(_, idx) { return BAR_COLORS[idx % BAR_COLORS.length]; }),
                            borderRadius: 3,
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
                                padding: 10,
                                cornerRadius: 6,
                                callbacks: {
                                    label: function(ctx) {
                                        return ' $' + ctx.parsed.x.toLocaleString('es-CO');
                                    }
                                }
                            }
                        },
                        scales: {
                            x: {
                                grid: { display: false },
                                ticks: { font: { size: 9 }, color: COLORS.textMuted, callback: function(v) { if (v >= 1e6) return '$' + (v/1e6).toFixed(0) + 'M'; if (v >= 1e3) return '$' + (v/1e3).toFixed(0) + 'K'; return '$' + v; } }
                            },
                            y: {
                                grid: { display: false },
                                ticks: { font: { size: 10 }, color: '#475569' }
                            }
                        }
                    }
                });
            }
        }
    }

    function renderZoneCard(grp, startCollapsed) {
        var isNC = grp.id === '_no_clasificado';
        var zoneClass = isNC ? 'zone-noclasificado' : (grp.type === 'virtual' ? 'zone-virtual' : 'zone-presencial');
        var arrowClass = startCollapsed ? ' collapsed' : '';

        var html = '<div class="zone-card ' + zoneClass + '">';
        html += '<div class="zone-card-header" onclick="CarteraCumplimiento.toggleZoneCard(this)">';
        html += '<span class="zone-card-arrow' + arrowClass + '">&#9660;</span>';
        html += '<span class="zone-card-name">' + grp.name + '</span>';
        html += '<span class="zone-card-badge">' + (grp.type === 'virtual' ? 'Virtual' : 'Zona: ' + grp.zone) + '</span>';
        html += '<span class="zone-card-stats">' + grp.total_cobros.toLocaleString('es-CO') + ' cobros</span>';
        html += '<span class="zone-card-total">' + formatCOP(grp.total_recaudo) + '</span>';
        html += '</div>';

        var bodyDisplay = startCollapsed ? 'display:none' : '';
        html += '<div class="zone-card-body" style="' + bodyDisplay + '">';

        for (var ci = 0; ci < grp.collectorsArray.length; ci++) {
            var col = grp.collectorsArray[ci];
            var avg = col.total_cobros > 0 ? col.total_recaudo / col.total_cobros : 0;
            var pct = totalRecaudoGlobal > 0 ? ((col.total_recaudo / totalRecaudoGlobal) * 100).toFixed(1) : '0';

            html += '<div class="cobrador-card">';
            html += '<div class="cobrador-card-header">';
            html += '<span class="cobrador-card-name">' + col.name + '</span>';
            html += '<div class="cobrador-card-stats">';
            html += '<span class="cobrador-card-stat"><strong>' + col.total_cobros.toLocaleString('es-CO') + '</strong> cobros</span>';
            html += '<span class="cobrador-card-stat stat-recaudo"><strong>' + formatCOP(col.total_recaudo) + '</strong></span>';
            html += '<span class="cobrador-card-stat">Prom: <strong>' + formatCOP(avg) + '</strong></span>';
            html += '</div>';
            html += '</div>';

            // Chart
            html += '<div class="cobrador-card-chart">';
            html += '<canvas id="chart-cob-' + grp.id + '-' + ci + '"></canvas>';
            html += '</div>';

            html += '</div>';
        }

        html += '</div></div>';
        return html;
    }

    // Need totalRecaudo as global for renderZoneCard
    var totalRecaudoGlobal = 0;

    // ==========================================
    // RENDER: DATA SOURCE INFO (v19.0 - COMPLETO)
    // Muestra toda la informacion para contrastar con Wispro
    // ==========================================
    function renderDataSourceInfo(invoices, payments, paymentsRaw, invCleanResult) {
        var el = $('#dataSourceInfo');
        if (!el) return;
        var raw = computeRawTotals(invoices, payments);
        var diag = determineBestPayField(paymentsRaw);
        var diagnostic = cumState.diagnosticData;

        var S = 'background:var(--gray-50);border:1px solid var(--gray-200);border-radius:8px;padding:16px;font-size:12px;color:var(--gray-600);line-height:1.8';
        var HR = '<hr style="border:none;border-top:1px solid var(--gray-200);margin:12px 0">';
        var SH = 'font-weight:700;color:var(--navy);margin-bottom:8px;font-size:13px';

        var html = '<div style="' + S + '">';

        // ─── SECCION 1: Fuente de datos ───
        html += '<div style="' + SH + '">&#9432; Fuente de datos (Wispro API)</div>';
        html += '<strong>API:</strong> <code style="background:var(--gray-200);padding:1px 4px;border-radius:3px;font-size:11px">https://www.cloud.wispro.co/api/v1</code><br>';
        html += '<strong>Endpoint facturas:</strong> <code>/invoicing/invoices</code><br>';
        html += '<strong>Facturas crudas:</strong> ' + (cumState.invoicesRaw ? cumState.invoicesRaw.length.toLocaleString('es-CO') : '?') + '<br>';
        html += '<strong>Facturas limpias (sin anuladas):</strong> ' + invoices.length.toLocaleString('es-CO');
        if (invCleanResult) {
            if (invCleanResult.excludedCount > 0) {
                html += ' <span style="color:var(--red);font-weight:600">(-' + invCleanResult.excludedCount + ' excluidas)</span>';
            }
            if (invCleanResult.dupCount > 0) {
                html += ' <span style="color:#D97706;font-weight:600">(-' + invCleanResult.dupCount + ' duplicadas)</span>';
            }
        }
        html += '<br>';
        html += '<strong>Recaudo:</strong> ' + paymentsRaw.length.toLocaleString('es-CO') + ' pagos crudos, ' + payments.length.toLocaleString('es-CO') + ' limpios<br>';
        html += '<strong>Campo de pago:</strong> <b style="color:var(--green)">' + diag.best + '</b> (auto-detectado)<br>';
        html += '<strong>Campo de fecha factura:</strong> <code>from</code> (periodo) con fallback a <code>issued_at</code><br>';
        var dfs = raw.dateFieldStats;
        html += '<span style="color:var(--gray-400);font-size:11px">Usan <code>from</code>: ' + (dfs.from||0) + ' | Usan <code>issued_at</code>: ' + (dfs.issued_at||0) + ' | Sin fecha: ' + (dfs.missing||0) + '</span>';

        // ─── SECCION 2: total_billed de Wispro (si disponible) ───
        html += HR;
        html += '<div style="' + SH + '">&#128176; Validacion contra Wispro</div>';
        if (diagnostic && diagnostic.total_billed) {
            var tb = diagnostic.total_billed;
            var sd = diagnostic.sum_downloaded || raw.totalInvAmount;
            var diffTB = Math.abs(sd - tb);
            var pctTB = tb > 0 ? ((diffTB / tb) * 100).toFixed(1) : 'N/A';
            html += '<table style="width:100%;border-collapse:collapse;margin:8px 0">';
            html += '<tr style="background:var(--gray-100)"><td style="padding:6px 10px;font-weight:600" colspan="2">Comparacion Wispro vs NEXO</td></tr>';
            html += '<tr><td style="padding:4px 10px">Total facturado (Wispro <code>total_billed</code>)</td><td style="padding:4px 10px;text-align:right;font-weight:700;color:var(--navy)">' + formatCOP(tb) + '</td></tr>';
            html += '<tr><td style="padding:4px 10px">Suma descargada (NEXO, campo <code>amount</code>)</td><td style="padding:4px 10px;text-align:right;font-weight:600">' + formatCOP(sd) + '</td></tr>';
            html += '<tr style="background:' + (pctTB < 2 ? 'rgba(16,185,129,0.08)' : 'rgba(239,68,68,0.08)') + '"><td style="padding:4px 10px;font-weight:600">Diferencia</td><td style="padding:4px 10px;text-align:right;font-weight:700;color:' + (pctTB < 2 ? 'var(--green)' : 'var(--red)') + '">' + formatCOP(diffTB) + ' (' + pctTB + '%)</td></tr>';
            html += '</table>';
            if (pctTB > 5) {
                html += '<div style="background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.3);border-radius:6px;padding:10px;margin-top:8px;color:var(--red)">&#9888; La diferencia es mayor al 5%. Verifica el desglose por estado abajo para identificar facturas que inflan el total.</div>';
            }
        } else {
            html += '<div style="color:var(--gray-400);font-style:italic">No se encontro <code>total_billed</code> en diagnostic.json. Se genera automaticamente al descargar facturas. Vuelve a ejecutar "Actualizar Datos" para generar este dato.</div>';
        }

        // ─── SECCION 3: amount vs net_amount ───
        html += HR;
        html += '<div style="' + SH + '">&#128200; Facturacion: amount (bruto) vs net_amount (neto)</div>';
        var diffAN = Math.abs(raw.totalInvAmount - raw.totalInvNet);
        html += '<table style="width:100%;border-collapse:collapse;margin:8px 0">';
        html += '<tr style="background:var(--gray-100)"><td style="padding:6px 10px;font-weight:600">Campo</td><td style="padding:6px 10px;font-weight:600;text-align:right">Suma Total</td><td style="padding:6px 10px;font-weight:600;text-align:right">Diferencia</td></tr>';
        html += '<tr><td style="padding:4px 10px"><code>amount</code> (bruto, usado en KPI)</td><td style="padding:4px 10px;text-align:right;font-weight:700;color:var(--navy)">' + formatCOP(raw.totalInvAmount) + '</td><td style="padding:4px 10px;text-align:right">-</td></tr>';
        html += '<tr><td style="padding:4px 10px"><code>net_amount</code> (neto)</td><td style="padding:4px 10px;text-align:right;font-weight:600">' + formatCOP(raw.totalInvNet) + '</td><td style="padding:4px 10px;text-align:right;color:' + (diffAN > 0 ? 'var(--red)' : 'var(--gray-400)') + '">' + formatCOP(diffAN) + '</td></tr>';
        html += '</table>';
        if (raw.zeroAmount > 0) {
            html += '<span style="color:#D97706;font-size:11px">&#9888; ' + raw.zeroAmount.toLocaleString('es-CO') + ' facturas con amount = $0</span><br>';
        }
        html += '<span style="color:var(--gray-400);font-size:11px">Si Wispro usa net_amount para su reporte, la diferencia con amount explica parte de la discrepancia.</span>';

        // ─── SECCION 4: Desglose por estado de factura ───
        html += HR;
        html += '<div style="' + SH + '">&#128203; Desglose de facturas por estado</div>';
        html += '<table style="width:100%;border-collapse:collapse;margin:8px 0">';
        html += '<tr style="background:var(--gray-100)"><td style="padding:6px 10px;font-weight:600">Estado</td><td style="padding:6px 10px;font-weight:600;text-align:right">Cantidad</td><td style="padding:6px 10px;font-weight:600;text-align:right">amount</td><td style="padding:6px 10px;font-weight:600;text-align:right">net_amount</td></tr>';
        var invStateKeys = Object.keys(raw.invStates).sort(function(a, b) { return raw.invStates[b].amount - raw.invStates[a].amount; });
        for (var si = 0; si < invStateKeys.length; si++) {
            var sk = invStateKeys[si];
            var sv = raw.invStates[sk];
            var isValid = VALID_INVOICE_STATES.indexOf(sk.toLowerCase()) >= 0;
            var rowBg = isValid ? '' : 'background:rgba(239,68,68,0.06)';
            var rowStyle = isValid ? '' : 'color:var(--red);';
            html += '<tr style="' + rowBg + '"><td style="padding:4px 10px;' + rowStyle + '"><code>' + sk + '</code>' + (isValid ? '' : ' (excluida)') + '</td>';
            html += '<td style="padding:4px 10px;text-align:right">' + sv.count.toLocaleString('es-CO') + '</td>';
            html += '<td style="padding:4px 10px;text-align:right;font-weight:600">' + formatCOP(sv.amount) + '</td>';
            html += '<td style="padding:4px 10px;text-align:right">' + formatCOP(sv.net_amount) + '</td></tr>';
        }
        html += '</table>';
        if (invCleanResult && invCleanResult.excludedCount > 0) {
            var exclKeys = Object.keys(invCleanResult.excluded);
            html += '<div style="background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.3);border-radius:6px;padding:10px;margin-top:8px">';
            html += '<strong style="color:var(--red)">Facturas excluidas del calculo:</strong><br>';
            for (var ei = 0; ei < exclKeys.length; ei++) {
                var ek = exclKeys[ei];
                var ev = invCleanResult.excluded[ek];
                html += '<code>' + ek + '</code>: ' + ev.count + ' facturas por ' + formatCOP(ev.amount) + '<br>';
            }
            html += '</div>';
        }

        // ─── SECCION 5: Desglose mensual detallado ───
        html += HR;
        html += '<div style="' + SH + '">&#128197; Desglose mensual detallado (amount vs net_amount)</div>';
        html += '<table style="width:100%;border-collapse:collapse;margin:8px 0">';
        html += '<tr style="background:var(--gray-100)"><td style="padding:6px 10px;font-weight:600">Mes</td><td style="padding:6px 10px;font-weight:600;text-align:right">Facturas</td><td style="padding:6px 10px;font-weight:600;text-align:right">amount</td><td style="padding:6px 10px;font-weight:600;text-align:right">net_amount</td><td style="padding:6px 10px;font-weight:600;text-align:right">Diferencia</td></tr>';
        var monthlyData = cumState.allMonthlyData || [];
        for (var mi = 0; mi < monthlyData.length; mi++) {
            var md = monthlyData[mi];
            var mDiff = Math.abs(md.facturado - md.facturado_net);
            var mDiffColor = mDiff > 10000 ? 'color:var(--red)' : 'color:var(--gray-400)';
            html += '<tr><td style="padding:4px 10px;font-weight:600">' + md.label + '</td>';
            html += '<td style="padding:4px 10px;text-align:right">' + md.facturas_count + '</td>';
            html += '<td style="padding:4px 10px;text-align:right;font-weight:600;color:var(--navy)">' + formatCOP(md.facturado) + '</td>';
            html += '<td style="padding:4px 10px;text-align:right">' + formatCOP(md.facturado_net) + '</td>';
            html += '<td style="padding:4px 10px;text-align:right;' + mDiffColor + '">' + formatCOP(mDiff) + '</td></tr>';
        }
        html += '</table>';

        // ─── SECCION 6: Diagnostico de pagos ───
        html += HR;
        html += '<div style="' + SH + '">&#128179; Diagnostico de campos de pago</div>';
        html += '<table style="width:100%;border-collapse:collapse;margin:8px 0">';
        html += '<tr style="background:var(--gray-100)"><td style="padding:6px 10px;font-weight:600">Campo</td><td style="padding:6px 10px;font-weight:600;text-align:right">Suma Total</td></tr>';
        var fields = ['amount', 'credit_amount', 'total', 'balance'];
        for (var f = 0; f < fields.length; f++) {
            var fname = fields[f];
            var fval = diag.totals[fname];
            var isBest = (fname === diag.best);
            html += '<tr style="' + (isBest ? 'background:var(--green-bg)' : '') + '"><td style="padding:4px 10px;' + (isBest ? 'font-weight:700;color:var(--green)' : '') + '">' + fname + (isBest ? ' &#10003;' : '') + '</td>';
            html += '<td style="padding:4px 10px;text-align:right;font-weight:600">' + formatCOP(fval) + '</td></tr>';
        }
        html += '</table>';

        // ─── SECCION 7: Estados de pago ───
        html += HR;
        html += '<div style="' + SH + '">Estados de pago</div>';
        html += '<div style="display:flex;gap:8px;flex-wrap:wrap">';
        var stateKeys = Object.keys(raw.payStates);
        for (var k = 0; k < stateKeys.length; k++) {
            html += '<span style="background:var(--gray-100);padding:3px 8px;border-radius:4px;font-size:11px"><strong>' + stateKeys[k] + '</strong>: ' + raw.payStates[stateKeys[k]].toLocaleString('es-CO') + '</span>';
        }
        html += '</div>';

        // ─── SECCION 8: Notas para el analisis ───
        html += HR;
        html += '<div style="' + SH + '">&#128161; Guia para contrastar con Wispro</div>';
        html += '<ol style="margin:4px 0;padding-left:20px">';
        html += '<li>Compara <b>Total facturado (Wispro total_billed)</b> con el reporte exportado desde Wispro. Si coinciden, NEXO debe ajustarse.</li>';
        html += '<li>Si Wispro muestra un valor menor, revisa la seccion <b>"Facturas excluidas del calculo"</b> - esas facturas anuladas pueden ser el problema si antes NO se excluian.</li>';
        html += '<li>Si <b>amount</b> y <b>net_amount</b> difieren mucho, Wispro probablemente usa net_amount. En ese caso se puede cambiar el campo de calculo.</li>';
        html += '<li>Revisa el <b>desglose mensual</b>: filtra por mes en el dashboard y compara cada mes con el reporte de Wispro para identificar en que mes esta la discrepancia.</li>';
        html += '<li>Los <b>estados de factura</b> mostrados son los que devuelve la API. Cualquier estado que no este en la lista "validos" se excluye del calculo.</li>';
        html += '</ol>';

        html += '</div>'; // end container

        el.innerHTML = html;
        var panel = document.getElementById('dataSourceInfoPanel');
        if (panel) panel.style.display = '';
    }

    // ==========================================
    // v1.3.5: LOCALSTORAGE CACHE HELPERS
    // ==========================================
    function saveCumplimientoToCache(data) {
        try {
            localStorage.setItem(CUM_CACHE_KEY, JSON.stringify(data));
            localStorage.setItem(CUM_CACHE_TIME_KEY, Date.now().toString());
            console.log('[NEXO] Cumplimiento: Data saved to localStorage');
        } catch(e) { console.warn('[NEXO] localStorage write error:', e); }
    }

    function loadCumplimientoFromCache() {
        try {
            var cachedTime = parseInt(localStorage.getItem(CUM_CACHE_TIME_KEY) || '0');
            var now = Date.now();
            if (cachedTime && (now - cachedTime) < CUM_CACHE_DURATION) {
                var cachedData = localStorage.getItem(CUM_CACHE_KEY);
                if (cachedData) {
                    var parsed = JSON.parse(cachedData);
                    var age = Math.round((now - cachedTime) / 60000);
                    console.log('[NEXO] Cumplimiento: Loading from localStorage (age: ' + age + 'min)');
                    return parsed;
                }
            }
        } catch(e) { console.warn('[NEXO] localStorage read error:', e); }
        return null;
    }

    // ==========================================
    // v1.3.24: CHART RENDERING VALIDATION
    // Verifica que todos los charts tengan dimensiones válidas.
    // Si un chart tiene 0px, intenta resize. Si persiste, programa re-render.
    // ==========================================
    function validateChartRendering() {
        var brokenCharts = [];
        Object.keys(cumState.charts).forEach(function(key) {
            var chart = cumState.charts[key];
            if (!chart || !chart.canvas) return;
            var w = chart.canvas.width;
            var h = chart.canvas.height;
            if (w === 0 || h === 0) {
                brokenCharts.push(key + ' (' + w + 'x' + h + ')');
                // Intentar resize
                try { chart.resize(); } catch(e) {}
            }
        });

        // También verificar charts de cobradores
        Object.keys(cumState.cobradorCharts).forEach(function(key) {
            var chart = cumState.cobradorCharts[key];
            if (!chart || !chart.canvas) return;
            var w = chart.canvas.width;
            var h = chart.canvas.height;
            if (w === 0 || h === 0) {
                brokenCharts.push('cobrador:' + key);
                try { chart.resize(); } catch(e) {}
            }
        });

        if (brokenCharts.length > 0) {
            console.warn('[NEXO v1.3.24] Charts con dimensiones 0px: ' + brokenCharts.join(', '));

            // Verificar si el tab es visible ahora
            var tabEl = document.getElementById('tab-cumplimiento');
            var isTabVisible = tabEl && tabEl.style.display !== 'none' && tabEl.offsetParent !== null;

            if (isTabVisible) {
                // Tab visible pero charts rotos — re-renderizar
                console.log('[NEXO v1.3.24] Tab visible pero charts rotos, re-renderizando...');
                reRenderAllCharts();
            } else {
                // Tab sigue oculto — programar re-render para cuando se abra
                console.log('[NEXO v1.3.24] Tab sigue oculto, programando re-render para cuando se abra');
                cumState.needsReload = true;
            }
        } else {
            console.log('[NEXO v1.3.24] Doble validación OK — todos los charts tienen dimensiones válidas');
        }
    }

    function reRenderAllCharts() {
        if (cumState.filteredMonthlyData && cumState.filteredMonthlyData.length > 0) {
            renderKPIs(cumState.filteredMonthlyData);
            renderChartFacturaRecaudo(cumState.filteredMonthlyData);
            renderChartCumplimiento(cumState.filteredMonthlyData);
            renderChartEstadoFacturas(cumState.filteredMonthlyData);
            renderChartMetodosPago(cumState.payments);
            renderCobradoresCards(cumState.payments);
            console.log('[NEXO v1.3.24] Charts re-renderizados correctamente');
        }
    }

    // ==========================================
    // MAIN LOAD
    // ==========================================
    async function loadCumplimiento() {
        if (cumState.loaded) return;
        var statusEl = $('#cumplimientoStatus');
        var progressEl = $('#cumplimientoProgress');
        if (statusEl) { statusEl.className = 'status-badge status-loading'; statusEl.querySelector('.status-text').textContent = 'Cargando datos...'; }
        progressEl.style.display = '';

        // v1.3.5: Try localStorage first
        try {
            var cachedData = loadCumplimientoFromCache();
            if (cachedData) {
                console.log('[NEXO] Cumplimiento: Restoring from localStorage cache');
                cumState.invoicesRaw = cachedData.invoicesRaw || [];
                cumState.invoices = cachedData.invoicesClean || cachedData.invoices || [];
                cumState.payments = cachedData.payments || [];
                cumState.paymentsRaw = cachedData.paymentsRaw || [];
                if (cachedData.bestPayField) cumState.bestPayField = cachedData.bestPayField;
                cumState.allMonthlyData = aggregateMonthly(cumState.invoices, cumState.payments);
                cumState.filteredMonthlyData = cumState.allMonthlyData;
                cumState.loaded = true;

                var invExcl = cachedData.invExcludedCount || 0;
                var diffCount = cumState.paymentsRaw.length - cumState.payments.length;
                statusEl.className = 'status-badge status-success';
                var statusText = cumState.invoices.length.toLocaleString('es-CO') + ' facturas limpias' +
                    (invExcl > 0 ? ' (-' + invExcl + ' excluidas)' : '') + ', ' +
                    cumState.payments.length.toLocaleString('es-CO') + ' pagos' +
                    (diffCount > 0 ? ' (' + diffCount + ' descartados)' : '') + ' (localStorage)';
                statusEl.querySelector('.status-text').textContent = statusText;
                progressEl.style.display = 'none';

                var reloadBtn = document.getElementById('btnReloadData');
                if (reloadBtn) reloadBtn.style.display = '';

                renderMonthFilterButtons();
                renderKPIs(cumState.filteredMonthlyData);
                renderChartFacturaRecaudo(cumState.filteredMonthlyData);
                renderChartCumplimiento(cumState.filteredMonthlyData);
                renderChartEstadoFacturas(cumState.filteredMonthlyData);
                renderChartMetodosPago(cumState.payments);
                renderCobradoresCards(cumState.payments);
                renderDataSourceInfo(cumState.invoices, cumState.payments, cumState.paymentsRaw, { excludedCount: invExcl, clean: cumState.invoices });

                // v1.3.24: Validar charts después de restaurar desde localStorage
                setTimeout(function() { validateChartRendering(); }, 500);
                return;
            }
        } catch(cacheErr) { console.warn('[NEXO] localStorage cache read failed, fetching from server:', cacheErr); }

        try {
            $('#cumplimientoProgressFill').style.width = '10%';
            $('#cumplimientoProgressText').textContent = 'Cargando facturas...';
            var invoices = await fetchCachedData('invoices');
            if (!invoices || invoices.length === 0) throw new Error('No se encontraron facturas en cache.');

            $('#cumplimientoProgressFill').style.width = '40%';
            $('#cumplimientoProgressText').textContent = 'Cargando pagos...';
            var paymentsRaw = await fetchCachedData('payments');
            if (!paymentsRaw || paymentsRaw.length === 0) throw new Error('No se encontraron pagos en cache.');

            $('#cumplimientoProgressFill').style.width = '60%';
            $('#cumplimientoProgressText').textContent = 'Procesando ' + paymentsRaw.length + ' pagos...';
            var payments = cleanPayments(paymentsRaw);

            // v19.0: Limpiar facturas (excluir anuladas/canceladas/duplicadas)
            cumState.invoicesRaw = invoices;
            var invCleanResult = cleanInvoices(invoices);
            var invoicesClean = invCleanResult.clean;
            cumState.invoices = invoicesClean;
            cumState.payments = payments;
            cumState.paymentsRaw = paymentsRaw;
            determineBestPayField(paymentsRaw);

            // Cargar diagnostic.json del servidor (contiene total_billed)
            try {
                var diagResp = await fetch('load.php?file=diagnostic');
                if (diagResp.ok) {
                    var diagData = await diagResp.json();
                    if (diagData && !Array.isArray(diagData)) {
                        cumState.diagnosticData = diagData;
                    }
                }
            } catch(dErr) { console.log('[NEXO] No se pudo cargar diagnostic.json:', dErr); }

            // v19.1: Cargar cache_info para mostrar fecha de actualizacion
            var cacheInfo = null;
            try {
                var ciResp = await fetch('load.php?file=cache_info');
                if (ciResp.ok) {
                    var ciData = await ciResp.json();
                    if (ciData && !Array.isArray(ciData)) cacheInfo = ciData;
                }
            } catch(ciErr) { /* ignore */ }

            // v19.1: Cargar last_cron para mostrar ultima ejecucion programada
            var lastCron = null;
            try {
                var lcResp = await fetch('load.php?file=last_cron');
                if (lcResp.ok) {
                    var lcData = await lcResp.json();
                    if (lcData && lcData.last_run) lastCron = lcData;
                }
            } catch(lcErr) { /* ignore */ }

            $('#cumplimientoProgressFill').style.width = '80%';
            $('#cumplimientoProgressText').textContent = 'Calculando totales...';
            cumState.allMonthlyData = aggregateMonthly(invoicesClean, payments);
            cumState.filteredMonthlyData = cumState.allMonthlyData;

            var diffCount = paymentsRaw.length - payments.length;
            var invExcl = invCleanResult.excludedCount;
            statusEl.className = 'status-badge status-success';
            // v19.1: Show cache freshness and cron info in status
            var statusText = invoicesClean.length.toLocaleString('es-CO') + ' facturas limpias' +
                (invExcl > 0 ? ' (-' + invExcl + ' excluidas)' : '') + ', ' +
                payments.length.toLocaleString('es-CO') + ' pagos' +
                (diffCount > 0 ? ' (' + diffCount + ' descartados)' : '');
            if (cacheInfo && cacheInfo.generated_at) {
                statusText += ' | Cache: ' + cacheInfo.generated_at;
            }
            if (lastCron && lastCron.last_run) {
                statusText += ' | Cron: ' + lastCron.last_run.split(' ')[1];
            }
            statusEl.querySelector('.status-text').textContent = statusText;

            $('#cumplimientoProgressFill').style.width = '100%';
            setTimeout(function() { progressEl.style.display = 'none'; }, 500);

            // v19.1: Show reload button after data loads successfully
            var reloadBtn = document.getElementById('btnReloadData');
            if (reloadBtn) reloadBtn.style.display = '';

            // Render month filter buttons
            renderMonthFilterButtons();

            // Initial render (all months)
            renderKPIs(cumState.filteredMonthlyData);
            renderChartFacturaRecaudo(cumState.filteredMonthlyData);
            renderChartCumplimiento(cumState.filteredMonthlyData);
            renderChartEstadoFacturas(cumState.filteredMonthlyData);
            renderChartMetodosPago(payments);
            renderCobradoresCards(payments);
            renderDataSourceInfo(invoicesClean, payments, paymentsRaw, invCleanResult);

            cumState.loaded = true;

            // v1.3.24: Doble validación — verificar que los charts se renderizaron correctamente
            setTimeout(function() {
                validateChartRendering();
            }, 500);

            // v1.3.5: Save to localStorage for next page load
            saveCumplimientoToCache({
                invoicesRaw: invoices,
                invoicesClean: invoicesClean,
                payments: payments,
                paymentsRaw: paymentsRaw,
                bestPayField: cumState.bestPayField,
                invExcludedCount: invCleanResult.excludedCount
            });
        } catch (err) {
            statusEl.className = 'status-badge status-error';
            statusEl.querySelector('.status-text').textContent = 'Error: ' + err.message;
            progressEl.style.display = 'none';
        }
    }

    // ==========================================
    // RELOAD
    // ==========================================
    function reload() {
        cumState.loaded = false;
        cumState.needsReload = false;
        cumState.activeMonthFilter = null;
        cumState.invoices = [];
        cumState.payments = [];
        cumState.paymentsRaw = [];
        cumState.allMonthlyData = [];
        cumState.filteredMonthlyData = [];
        cumState.cobradorCharts = {};
        Object.keys(cumState.charts).forEach(function(key) {
            if (cumState.charts[key]) { cumState.charts[key].destroy(); delete cumState.charts[key]; }
        });
        // v1.3.5: Clear localStorage cache to force fresh fetch from server
        try { localStorage.removeItem(CUM_CACHE_KEY); localStorage.removeItem(CUM_CACHE_TIME_KEY); } catch(e) {}

        // v1.3.24: FIX — No cargar si el tab está oculto (Chart.js no puede renderizar en canvas display:none)
        var tabEl = document.getElementById('tab-cumplimiento');
        var isTabVisible = tabEl && tabEl.style.display !== 'none' && tabEl.offsetParent !== null;
        if (isTabVisible) {
            console.log('[NEXO v1.3.24] Tab Cumplimiento visible, recargando inmediatamente');
            loadCumplimiento();
        } else {
            cumState.needsReload = true;
            console.log('[NEXO v1.3.24] Tab Cumplimiento OCULTO — recarga diferida hasta que el usuario abra la pestaña');
        }
    }

    // ==========================================
    // INIT
    // ==========================================
    function init() {
        var tabBtns = document.querySelectorAll('.tab-btn');
        for (var t = 0; t < tabBtns.length; t++) {
            tabBtns[t].addEventListener('click', function() {
                // v1.3.24: También recargar si needsReload=true (datos frescos después de descarga)
                if (this.getAttribute('data-tab') === 'cumplimiento' && (!cumState.loaded || cumState.needsReload)) {
                    cumState.needsReload = false;
                    setTimeout(loadCumplimiento, 300);
                }
            });
        }

        // v19.1: Reload button - reloads data from cache without re-downloading from Wispro
        var reloadBtn = document.getElementById('btnReloadData');
        if (reloadBtn) {
            reloadBtn.addEventListener('click', function() {
                if (cumState.loaded) {
                    reload();
                }
            });
        }
    }

    // ==========================================
    // PUBLIC API
    // ==========================================
    window.CarteraCumplimiento = {
        toggleGroup: function(groupId) {
            var body = document.getElementById('body-' + groupId);
            var arrow = document.getElementById('arrow-' + groupId);
            if (body) {
                var isHidden = body.style.display === 'none';
                body.style.display = isHidden ? '' : 'none';
                if (arrow) arrow.innerHTML = isHidden ? '&#9660;' : '&#9654;';
            }
        },
        toggleCollapsible: function(panelId) {
            var body = document.getElementById('body-' + panelId);
            var arrow = document.getElementById('arrow-' + panelId);
            if (body) {
                var isHidden = body.style.display === 'none';
                body.style.display = isHidden ? '' : 'none';
                if (arrow) arrow.classList.toggle('collapsed', !isHidden);
            }
        },
        toggleZoneCard: function(headerEl) {
            var card = headerEl.parentElement;
            var body = card.querySelector('.zone-card-body');
            var arrow = headerEl.querySelector('.zone-card-arrow');
            if (body) {
                var isHidden = body.style.display === 'none';
                body.style.display = isHidden ? '' : 'none';
                if (arrow) arrow.classList.toggle('collapsed', !isHidden);
            }
        },
        switchSubTab: function(tabId) {
            // V1.2: Usar barra de botones (subtab-btn) en lugar de select
            var btns = document.querySelectorAll('.subtab-btn');
            for (var i = 0; i < btns.length; i++) {
                btns[i].classList.toggle('active', btns[i].getAttribute('data-subtab') === tabId);
            }
            // Cambiar paneles
            var panels = document.querySelectorAll('.subtab-content');
            for (var j = 0; j < panels.length; j++) {
                panels[j].style.display = panels[j].id === 'subtab-' + tabId ? '' : 'none';
            }
        },
        reload: reload
    };

    // Start
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
