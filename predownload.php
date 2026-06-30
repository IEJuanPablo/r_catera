<?php
// v1.3.21: Security helpers — RUTA CORREGIDA
$secFile = __DIR__ . '/includes/security.php';
if (file_exists($secFile)) { require_once $secFile; }
/**
 * NEXO - Royalnet Telecomunicaciones — Pre-descarga de datos Wispro v18.7
 * 
 * v18.7: Security hardening - config-based token, SSL verification, CORS, rate limiting
 * 
 * Descarga TODOS los clientes, contratos, planes, facturas y pagos
 * de Wispro Cloud y los guarda en archivos JSON para acceso instantaneo.
 * 
 * Web: GET cache/predownload.php?action=run
 * SSH: php cache/predownload.php
 * 
 * Compatible con PHP 5.4+ (sin ??, sin ?->, sin [], sin closures)
 * 
 * v14.0: HTML progress UI in browser popup, PHP 5.4 safe
 */

// v1.3.21: Token loaded from config.php — RUTA CORREGIDA
if (!defined('WISPRO_TOKEN')) {
    $configFile = __DIR__ . '/config.php';
    if (file_exists($configFile)) { require_once $configFile; }
    if (!defined('WISPRO_TOKEN')) define('WISPRO_TOKEN', '');
}
if (!defined('WISPRO_BASE')) define('WISPRO_BASE', 'https://www.cloud.wispro.co/api/v1');
if (!defined('CACHE_DIR')) define('CACHE_DIR', __DIR__ . '/data');
if (!defined('PER_PAGE')) define('PER_PAGE', 50);

$isCLI = (php_sapi_name() === 'cli');
$isIncluded = isset($_SERVER['SCRIPT_FILENAME']) && basename($_SERVER['SCRIPT_FILENAME']) !== 'predownload.php';
$isWeb = !$isCLI && !$isIncluded && isset($_GET['action']) && $_GET['action'] === 'run';

// ==========================================
// WEB MODE: Output HTML with progress bar
// ==========================================
if ($isWeb) {
    // v1.3.19: Rate limiting
    if (function_exists('nexo_check_rate_limit') && nexo_check_rate_limit(30, 60)) {
        header('HTTP/1.1 429 Too Many Requests');
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(array('error' => true, 'message' => 'Rate limit excedido. Intenta de nuevo en 60s.'), JSON_UNESCAPED_UNICODE);
        exit;
    }
    header('Content-Type: text/html; charset=utf-8');
    header('X-Content-Type-Options: nosniff');
// v1.3.21: function_exists guard previene Fatal si security.php no cargo
    if (function_exists('nexo_set_cors_headers')) { nexo_set_cors_headers(); }
    else { header('Access-Control-Allow-Origin: *'); }
    @set_time_limit(600);
    @ini_set('max_execution_time', '600');
    @ini_set('output_buffering', 'off');
    @ini_set('implicit_flush', '1');
    if (ob_get_level()) ob_end_flush();
    ?>
<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>Actualizando Cache Wispro...</title>
<style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:'Inter',-apple-system,BlinkMacSystemFont,sans-serif;background:#F1F5F9;color:#334155;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px}
    .container{width:100%;max-width:600px}
    .card{background:#fff;border-radius:16px;padding:32px;box-shadow:0 4px 20px rgba(0,0,0,0.1)}
    .logo{width:48px;height:48px;border-radius:12px;background:linear-gradient(135deg,#1B2A4A,#2D4A7A);display:flex;align-items:center;justify-content:center;margin:0 auto 16px}
    .logo svg{width:28px;height:28px}
    h1{font-size:20px;font-weight:700;color:#1B2A4A;text-align:center;margin-bottom:4px}
    .sub{font-size:13px;color:#94A3B8;text-align:center;margin-bottom:24px}
    .progress-wrap{margin:20px 0}
    .progress-bar{width:100%;height:8px;background:#E2E8F0;border-radius:4px;overflow:hidden}
    .progress-fill{height:100%;width:0%;background:linear-gradient(90deg,#F97316,#FB923C);border-radius:4px;transition:width 0.4s ease}
    .progress-label{display:flex;justify-content:space-between;margin-top:8px;font-size:12px;color:#64748B}
    .log-box{background:#0F172A;border-radius:10px;padding:16px;max-height:300px;overflow-y:auto;font-family:'Fira Code','Courier New',monospace;font-size:11px;line-height:1.8;color:#CBD5E1;margin-top:16px}
    .log-box .log-ok{color:#10B981}
    .log-box .log-warn{color:#F59E0B}
    .log-box .log-error{color:#EF4444}
    .log-box .log-info{color:#3B82F6}
    .done-icon{text-align:center;margin-top:20px;font-size:48px}
    .done-text{text-align:center;font-size:16px;font-weight:600;margin-top:8px}
    .done-sub{text-align:center;font-size:13px;color:#64748B;margin-top:4px}
    .btn-close{display:block;margin:16px auto 0;padding:10px 32px;background:#1B2A4A;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit}
    .btn-close:hover{background:#2D4A7A}
    .spinner{display:inline-block;width:16px;height:16px;border:2px solid #94A3B8;border-top-color:#F97316;border-radius:50%;animation:spin 0.8s linear infinite;vertical-align:middle;margin-right:6px}
    @keyframes spin{to{transform:rotate(360deg)}}
</style>
</head>
<body>
<div class="container">
    <div class="card">
        <div class="logo">
            <svg viewBox="0 0 24 24" fill="none"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6" stroke="#F97316" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </div>
        <h1 id="title">Actualizando Cache Wispro</h1>
        <p class="sub" id="subtitle">Descargando datos de clientes, contratos, facturas y pagos...</p>

        <div class="progress-wrap">
            <div class="progress-bar"><div class="progress-fill" id="progressFill"></div></div>
            <div class="progress-label">
                <span id="progressStep">Iniciando...</span>
                <span id="progressPct">0%</span>
            </div>
        </div>

        <div class="log-box" id="logBox"></div>
    </div>
</div>

<script>
var logBox = document.getElementById('logBox');
function appendLog(msg, type) {
    var cls = type ? ' log-' + type : '';
    logBox.innerHTML += '<div class="' + cls + '">' + msg + '</div>';
    logBox.scrollTop = logBox.scrollHeight;
}
function setProgress(pct, step) {
    document.getElementById('progressFill').style.width = pct + '%';
    document.getElementById('progressPct').textContent = pct + '%';
    document.getElementById('progressStep').textContent = step;
}
function showDone(msg) {
    document.getElementById('title').textContent = 'Cache Actualizado';
    document.getElementById('subtitle').textContent = msg || 'Datos descargados exitosamente';
    setProgress(100, 'Completado');
    var btn = document.createElement('button');
    btn.className = 'btn-close';
    btn.textContent = 'Cerrar Ventana';
    btn.onclick = function() { window.close(); };
    document.querySelector('.card').appendChild(btn);
}
function showError(msg) {
    document.getElementById('title').textContent = 'Error en la Descarga';
    document.getElementById('subtitle').textContent = msg;
    document.getElementById('progressFill').style.background = '#EF4444';
    var btn = document.createElement('button');
    btn.className = 'btn-close';
    btn.textContent = 'Cerrar Ventana';
    btn.onclick = function() { window.close(); };
    document.querySelector('.card').appendChild(btn);
}
</script>
</body>
</html>
<?php
    flush();

    // Define web-safe log functions that output HTML
    // We use output buffering to inject into the log-box
    function webLog($msg, $type = 'INFO') {
        $time = date('H:i:s');
        $icons = array('INFO' => '*', 'OK' => '[OK]', 'WARN' => '[!]', 'ERROR' => '[X]');
        $icon = isset($icons[$type]) ? $icons[$type] : '*';
        $safeMsg = htmlspecialchars($msg, ENT_QUOTES, 'UTF-8');
        echo "<script>appendLog('[" . $time . "] " . $icon . " [" . $type . "] " . str_replace("'", "\\'", $safeMsg) . "', '" . strtolower($type) . "');</script>\n";
        flush();
    }

    function webProgress($pct, $step) {
        echo "<script>setProgress(" . $pct . ", '" . str_replace("'", "\\'", $step) . "');</script>\n";
        flush();
    }

} else {
    // CLI mode log function
    function webLog($msg, $type = 'INFO') {
        $time = date('H:i:s');
        $icons = array('INFO' => '*', 'OK' => '[OK]', 'WARN' => '[!]', 'ERROR' => '[X]');
        $icon = isset($icons[$type]) ? $icons[$type] : '*';
        echo "[" . $time . "] " . $icon . " [" . $type . "] " . $msg . "\n";
        if (ob_get_level()) ob_flush();
        flush();
    }

    function webProgress($pct, $step) {
        // No-op in CLI
    }
}

function nv($arr, $key, $default = '') {
    return isset($arr[$key]) ? $arr[$key] : $default;
}

function wisproFetch($endpoint, $timeout = 30) {
    $url = WISPRO_BASE . $endpoint;
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HTTPHEADER, array(
        'Authorization: ' . WISPRO_TOKEN,
        'Accept: application/json',
    ));
    curl_setopt($ch, CURLOPT_TIMEOUT, $timeout);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 15);
    // v1.3.19: SSL verification configurable via config.php (defaults to true)
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, defined('SSL_VERIFY_PEER') ? SSL_VERIFY_PEER : true);
    if (defined('SSL_VERIFY_PEER') && SSL_VERIFY_PEER && file_exists('/etc/ssl/certs/ca-certificates.crt')) {
        curl_setopt($ch, CURLOPT_CAINFO, '/etc/ssl/certs/ca-certificates.crt');
    }
    curl_setopt($ch, CURLOPT_FOLLOWLOCATION, true);
    $response = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $error = curl_error($ch);
    $totalTime = curl_getinfo($ch, CURLINFO_TOTAL_TIME);
    curl_close($ch);

    if ($error) {
        return array('error' => true, 'message' => "cURL error: $error", 'http' => $httpCode, 'time' => $totalTime);
    }
    if ($httpCode !== 200) {
        return array('error' => true, 'message' => "HTTP $httpCode", 'http' => $httpCode, 'time' => $totalTime, 'body' => $response);
    }

    $json = json_decode($response, true);
    if (!$json) {
        return array('error' => true, 'message' => 'JSON parse error', 'http' => $httpCode, 'time' => $totalTime);
    }

    return array('error' => false, 'data' => $json, 'http' => $httpCode, 'time' => $totalTime);
}

function fetchAllPaginated($endpoint, $label, $startPct, $endPct) {
    $all = array();
    $page = 1;
    $totalPages = 1;
    $startTime = microtime(true);

    while ($page <= $totalPages) {
        $result = wisproFetch("$endpoint?page=$page&limit=" . PER_PAGE);

        if ($result['error']) {
            webLog("Error en $label pagina $page: {$result['message']}", 'ERROR');
            sleep(2);
            $result = wisproFetch("$endpoint?page=$page&limit=" . PER_PAGE);
            if ($result['error']) {
                webLog("Reintento fallido en $label pagina $page. Abortando.", 'ERROR');
                break;
            }
        }

        $data = $result['data'];
        $items = isset($data['data']) ? $data['data'] : array();
        $all = array_merge($all, $items);

        $pagination = isset($data['meta']['pagination']) ? $data['meta']['pagination'] : array();
        $totalPages = isset($pagination['total_pages']) ? intval($pagination['total_pages']) : (count($items) < PER_PAGE ? $page : $page + 1);
        $totalRecords = isset($pagination['total_records']) ? intval($pagination['total_records']) : count($all);

        // v18.7 FIX CRITICO: Wispro bug - devuelve total_records como total_pages
        // Calcular paginas reales: ceil(total_records / PER_PAGE)
        if ($totalRecords > 0 && PER_PAGE > 0) {
            $realTotalPages = (int)ceil($totalRecords / PER_PAGE);
            if ($realTotalPages < $totalPages) {
                webLog("$label: CORRECCION PAGINACION - Wispro reporto $totalPages paginas, pero con $totalRecords registros y per_page=" . PER_PAGE . " son realmente $realTotalPages paginas", 'WARN');
                $totalPages = $realTotalPages;
            }
        }

        $elapsed = round(microtime(true) - $startTime, 1);
        $speed = round(count($all) / max($elapsed, 0.1));
        webLog("$label: pagina $page/$totalPages - " . count($all) . "/$totalRecords ($speed items/s)");

        $pct = $startPct + (($page / max($totalPages, 1)) * ($endPct - $startPct));
        webProgress(round($pct), "$label: " . count($all) . " de ~$totalRecords");

        $page++;
    }

    return $all;
}

// ==========================================
// MAIN DOWNLOAD LOGIC
// ==========================================
webLog("=== PRE-DESCARGA WISPRO CACHE v18.7 ===");
webLog("Cache dir: " . CACHE_DIR);
webLog("Fecha: " . date('Y-m-d H:i:s'));
webLog("PHP version: " . phpversion());

webProgress(2, 'Preparando...');
if (!is_dir(CACHE_DIR)) {
    mkdir(CACHE_DIR, 0755, true);
    webLog("Directorio cache creado.", 'OK');
}

webProgress(5, 'Probando conexion...');
webLog("Probando conexion con Wispro Cloud...");
$connTest = wisproFetch('/clients?page=1&limit=1');
if ($connTest['error']) {
    webLog("FALLO de conexion: {$connTest['message']}", 'ERROR');
    if ($isWeb) {
        echo "<script>showError('Fallo de conexion: " . str_replace("'", "\\'", $connTest['message']) . "');</script>\n";
    }
    exit(1);
}
webLog("Conexion OK (HTTP {$connTest['http']}, {$connTest['time']}s)", 'OK');
webProgress(10, 'Conexion establecida');

// -- 1. CLIENTES (10-30%) --
webLog("");
webLog("-- Descargando CLIENTES --");
webProgress(12, 'Descargando clientes...');
$clients = fetchAllPaginated('/clients', 'Clientes', 10, 30);
$clientCount = count($clients);
webLog("Total clientes descargados: $clientCount", 'OK');

// -- 2. CONTRATOS (30-45%) --
webLog("");
webLog("-- Descargando CONTRATOS --");
webProgress(32, 'Descargando contratos...');
$contracts = fetchAllPaginated('/contracts', 'Contratos', 30, 45);
$contractCount = count($contracts);
webLog("Total contratos descargados: $contractCount", 'OK');

// -- 3. PLANES (45-55%) --
webLog("");
webLog("-- Descargando PLANES --");
webProgress(47, 'Descargando planes...');
$plans = fetchAllPaginated('/plans', 'Planes', 45, 55);
$planCount = count($plans);
webLog("Total planes descargados: $planCount", 'OK');

// -- 4. FACTURAS (55-70%) --
webLog("");
webLog("-- Descargando FACTURAS --");
webProgress(57, 'Descargando facturas...');
$invoices = array();
$invoiceCount = 0;
$invoices = fetchAllPaginated('/invoicing/invoices', 'Facturas', 55, 70);
$invoiceCount = count($invoices);
webLog("Total facturas descargadas: $invoiceCount", 'OK');

// -- 5. PAGOS (70-85%) --
webLog("");
webLog("-- Descargando PAGOS --");
webProgress(72, 'Descargando pagos...');
$payments = array();
$paymentCount = 0;
$payments = fetchAllPaginated('/invoicing/payments', 'Pagos', 70, 85);
$paymentCount = count($payments);
webLog("Total pagos descargados: $paymentCount", 'OK');

// -- 6. BUILD LOOKUP MAPS --
webProgress(86, 'Construyendo indices...');
webLog("");
webLog("-- Construyendo indices de busqueda --");

$planLookup = array();
foreach ($plans as $plan) {
    $planLookup[$plan['id']] = array(
        'id' => $plan['id'],
        'name' => nv($plan, 'name', ''),
        'price' => floatval(nv($plan, 'price', 0)),
    );
}

$contractsByClient = array();
foreach ($contracts as $contract) {
    $cid = nv($contract, 'client_id', '');
    if (!$cid) continue;
    if (!isset($contractsByClient[$cid])) $contractsByClient[$cid] = array();
    $contractsByClient[$cid][] = $contract;
}

webLog("Indice de planes: " . count($planLookup) . " entradas");
webLog("Indice de contratos: " . count($contractsByClient) . " clientes con contratos");

// -- 7. ENRICH CLIENTS --
webProgress(88, 'Enriqueciendo clientes...');
webLog("");
webLog("-- Enriqueciendo datos de clientes --");

$enrichedClients = array();
foreach ($clients as $client) {
    $nid = trim(nv($client, 'national_identification_number', ''));
    $cedulaNorm = preg_replace('/[.\s\-]/', '', preg_replace('/^PREC:\s*/i', '', $nid));
    $customId = trim(nv($client, 'custom_id', ''));
    $customIdNorm = ltrim($customId, '0') ? ltrim($customId, '0') : '0';
    $clientId = $client['id'];
    $clientContracts = isset($contractsByClient[$clientId]) ? $contractsByClient[$clientId] : array();

    $internetPlanValue = 0;
    $internetPlanName = '';
    $tvPlanValue = 0;
    $tvPlanName = '';
    $enabledCount = 0;

    foreach ($clientContracts as $contract) {
        if (nv($contract, 'state', '') === 'enabled') {
            $enabledCount++;
            $planId = nv($contract, 'plan_id', '');
            if ($planId && isset($planLookup[$planId])) {
                $pPrice = $planLookup[$planId]['price'];
                $pName = nv($planLookup[$planId], 'name', '');
                $pNameUpper = strtoupper($pName);

                if ($internetPlanValue === 0 && $pPrice > 0) {
                    $internetPlanValue = $pPrice;
                    $internetPlanName = $pName;
                }
                if (strpos($pNameUpper, 'TV') !== false || strpos($pNameUpper, 'TELEVISION') !== false) {
                    if ($tvPlanValue === 0) {
                        $tvPlanValue = $pPrice;
                        $tvPlanName = $pName;
                    }
                } elseif ($internetPlanValue > 0 && $enabledCount > 1 && $tvPlanValue === 0) {
                    $tvPlanValue = $pPrice;
                    $tvPlanName = $pName;
                }
            }
        }
    }

    $totalPlanValue = $internetPlanValue + $tvPlanValue;

    $razonSocial = '';
    $razonCandidates = array('legal_name', 'company_name', 'trade_name', 'razon_social', 'business_name', 'fiscal_name');
    foreach ($razonCandidates as $rcField) {
        $rcVal = nv($client, $rcField, '');
        if ($rcVal) {
            $razonSocial = $rcVal;
            break;
        }
    }

    $enrichedClients[] = array(
        'id' => $clientId,
        'cedula' => $nid,
        'cedula_norm' => $cedulaNorm,
        'name' => nv($client, 'name', ''),
        'custom_id' => $customId,
        'custom_id_norm' => $customIdNorm,
        'address' => nv($client, 'address', ''),
        'street' => nv($client, 'street', ''),
        'number' => nv($client, 'number', ''),
        'city' => nv($client, 'city', ''),
        'state' => nv($client, 'state', ''),
        'phone' => nv($client, 'phone', ''),
        'phone_mobile' => nv($client, 'phone_mobile', ''),
        'email' => nv($client, 'email', ''),
        'zone_name' => nv($client, 'zone_name', ''),
        'kind_person' => nv($client, 'kind_person', ''),
        'contract_count' => $enabledCount,
        'internet_plan_value' => $internetPlanValue,
        'internet_plan_name' => $internetPlanName,
        'tv_plan_value' => $tvPlanValue,
        'tv_plan_name' => $tvPlanName,
        'total_plan_value' => $totalPlanValue,
        'server_id' => '',
        'server_name' => '',
        'razon_social' => $razonSocial,
    );
}

webLog("Clientes enriquecidos: " . count($enrichedClients), 'OK');

// -- 8. SAVE CACHE FILES --
webProgress(90, 'Guardando archivos cache...');
webLog("");
webLog("-- Guardando archivos cache --");

$jsonClients = json_encode($enrichedClients, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
file_put_contents(CACHE_DIR . '/clients.json', $jsonClients);
webLog("clients.json: " . number_format(strlen($jsonClients) / 1024, 0) . " KB", 'OK');

$jsonPlans = json_encode($planLookup, JSON_UNESCAPED_UNICODE);
file_put_contents(CACHE_DIR . '/plans.json', $jsonPlans);
webLog("plans.json: " . number_format(strlen($jsonPlans) / 1024, 0) . " KB", 'OK');

$jsonContracts = json_encode($contractsByClient, JSON_UNESCAPED_UNICODE);
file_put_contents(CACHE_DIR . '/contracts_by_client.json', $jsonContracts);
webLog("contracts_by_client.json: " . number_format(strlen($jsonContracts) / 1024, 0) . " KB", 'OK');

if ($invoiceCount > 0) {
    $slimInvoices = array();
    foreach ($invoices as $inv) {
        $slimInvoices[] = array(
            'id' => nv($inv, 'id', null),
            'contract_id' => nv($inv, 'contract_id', null),
            'from' => nv($inv, 'from', null),
            'to' => nv($inv, 'to', null),
            'issued_at' => nv($inv, 'issued_at', null),
            'state' => nv($inv, 'state', ''),
            'amount' => floatval(nv($inv, 'amount', 0)),
            'net_amount' => floatval(nv($inv, 'net_amount', 0)),
            'balance' => floatval(nv($inv, 'balance', 0)),
            'client_name' => nv($inv, 'client_name', ''),
        );
    }
    $jsonInvoices = json_encode($slimInvoices, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    file_put_contents(CACHE_DIR . '/invoices.json', $jsonInvoices);
    webLog("invoices.json: " . number_format(strlen($jsonInvoices) / 1024, 0) . " KB ($invoiceCount facturas)", 'OK');
}

// Save payments with ALL fields for diagnostics
if ($paymentCount > 0) {
    $slimPayments = array();
    $diagAmount = 0;
    $diagCredit = 0;
    $diagTotal = 0;
    $diagBalance = 0;
    foreach ($payments as $pay) {
        $pAmount = floatval(nv($pay, 'amount', 0));
        $pCredit = floatval(nv($pay, 'credit_amount', 0));
        $pTotal = floatval(nv($pay, 'total', 0));
        $pBalance = floatval(nv($pay, 'balance', 0));
        $diagAmount += $pAmount;
        $diagCredit += $pCredit;
        $diagTotal += $pTotal;
        $diagBalance += $pBalance;
        $slimPayments[] = array(
            'id' => nv($pay, 'id', null),
            'amount' => $pAmount,
            'credit_amount' => $pCredit,
            'total' => $pTotal,
            'balance' => $pBalance,
            'state' => nv($pay, 'state', ''),
            'payment_date' => nv($pay, 'payment_date', null),
            'created_at' => nv($pay, 'created_at', null),
            'client_name' => nv($pay, 'client_name', ''),
            'client_id' => nv($pay, 'client_id', null),
            'contract_id' => nv($pay, 'contract_id', null),
            'transaction_kind' => nv($pay, 'transaction_kind', 'No identificado'),
            'transaction_code' => nv($pay, 'transaction_code', ''),
            'name_collector' => nv($pay, 'name_collector', ''),
            'email_collector' => nv($pay, 'email_collector', ''),
            'name_user' => nv($pay, 'name_user', ''),
            'email_user' => nv($pay, 'email_user', ''),
            'comment' => nv($pay, 'comment', ''),
            'user_id' => nv($pay, 'user_id', null),
            'collector_id' => nv($pay, 'collector_id', null),
        );
    }
    $jsonPayments = json_encode($slimPayments, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    file_put_contents(CACHE_DIR . '/payments.json', $jsonPayments);
    webLog("payments.json: " . number_format(strlen($jsonPayments) / 1024, 0) . " KB ($paymentCount pagos)", 'OK');

    // Payment field diagnostics
    webLog("");
    webLog("-- DIAGNOSTICO DE CAMPOS DE PAGO --");
    webLog("  SUM amount:        \$" . number_format($diagAmount, 2));
    webLog("  SUM credit_amount: \$" . number_format($diagCredit, 2));
    webLog("  SUM total:         \$" . number_format($diagTotal, 2));
    webLog("  SUM balance:       \$" . number_format($diagBalance, 2));
    // v1.3.19: Usar el total más alto como referencia dinámica (en vez de valor hardcoded)
    $refTotal = max($diagAmount, $diagCredit, $diagTotal, $diagBalance);
    $bestField = 'amount';
    $bestVal = $diagAmount;
    if (abs($diagCredit - $refTotal) < abs($bestVal - $refTotal)) { $bestField = 'credit_amount'; $bestVal = $diagCredit; }
    if (abs($diagTotal - $refTotal) < abs($bestVal - $refTotal)) { $bestField = 'total'; $bestVal = $diagTotal; }
    if (abs($diagBalance - $refTotal) < abs($bestVal - $refTotal)) { $bestField = 'balance'; $bestVal = $diagBalance; }
    webLog("  Referencia Wispro UI: \$" . number_format($refTotal, 2), 'INFO');
    webLog("  Campo mas cercano: $bestField (\$" . number_format($bestVal, 2) . ")", 'OK');

    // Save diagnostic.json for diagnostic.php
    $diagnosticData = array(
        'timestamp' => date('Y-m-d H:i:s'),
        'total_payments_raw' => $paymentCount,
        'field_totals' => array(
            'amount' => $diagAmount,
            'credit_amount' => $diagCredit,
            'total' => $diagTotal,
            'balance' => $diagBalance,
        ),
        'best_field' => $bestField,
        'best_value' => $bestVal,
        'reference_wispro_ui' => $refTotal,
        'collectors_found' => array(),
        'states_count' => array(),
    );
    $collectorTotals = array();
    $stateCounts = array();
    foreach ($slimPayments as $sp) {
        $colName = nv($sp, 'name_collector', '(vacio)');
        if (!isset($collectorTotals[$colName])) $collectorTotals[$colName] = array('total' => 0, 'count' => 0);
        $collectorTotals[$colName]['total'] += $sp['amount'];
        $collectorTotals[$colName]['count']++;
        $st = nv($sp, 'state', 'unknown');
        if (!isset($stateCounts[$st])) $stateCounts[$st] = 0;
        $stateCounts[$st]++;
    }
    arsort($collectorTotals);
    $diagnosticData['collectors_found'] = $collectorTotals;
    $diagnosticData['states_count'] = $stateCounts;
    file_put_contents(CACHE_DIR . '/diagnostic.json', json_encode($diagnosticData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT));
    webLog("diagnostic.json: Diagnostico guardado", 'OK');
}

// Save cache_info.json
webProgress(93, 'Guardando metadatos...');
$cacheInfo = json_encode(array(
    'generated_at' => date('Y-m-d H:i:s'),
    'generated_ts' => time(),
    'wispro_url' => WISPRO_BASE,
    'version' => '14.0',
    'client_count' => $clientCount,
    'contract_count' => $contractCount,
    'plan_count' => $planCount,
    'invoice_count' => $invoiceCount,
    'payment_count' => $paymentCount,
), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
file_put_contents(CACHE_DIR . '/cache_info.json', $cacheInfo);
webLog("cache_info.json guardado", 'OK');

$statusData = json_encode(array(
    'last_update' => date('Y-m-d H:i:s'),
    'timestamp' => time(),
    'clients' => $clientCount,
    'contracts' => $contractCount,
    'plans' => $planCount,
    'invoices' => $invoiceCount,
    'payments' => $paymentCount,
    'status' => 'ok',
));
file_put_contents(CACHE_DIR . '/status.json', $statusData);

// -- SUMMARY --
$grandTime = round(microtime(true) - $_SERVER['REQUEST_TIME_FLOAT'], 1);
$totalSize = 0;
$files = glob(CACHE_DIR . '/*.json');
if ($files) {
    foreach ($files as $f) {
        $totalSize += filesize($f) / 1024;
    }
}

webLog("");
webLog("=== RESUMEN ===");
webLog("Clientes: $clientCount");
webLog("Contratos: $contractCount");
webLog("Planes: $planCount");
webLog("Facturas: $invoiceCount");
webLog("Pagos: $paymentCount");
webLog("Tiempo total: {$grandTime}s");
webLog("Tamano cache: " . number_format($totalSize, 0) . " KB");
webLog("=== PRE-DESCARGA COMPLETADA v18.7 ===", 'OK');

webProgress(100, 'Completado');

if ($isWeb) {
    $summary = "$clientCount clientes, $contractCount contratos, $invoiceCount facturas, $paymentCount pagos ($grandTime s)";
    echo "<script>showDone('" . str_replace("'", "\\'", $summary) . "');</script>\n";
}
