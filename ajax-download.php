<?php
/**
 * NEXO - Royalnet Telecomunicaciones v16.5 - AJAX Download Endpoint
 * 
 * Descarga un tipo de datos de Wispro via AJAX (NO abre popup).
 * Llamado por el modal multi-bar del dashboard.
 * 
 * v18.6: FIX barras de progreso progresivas para TODAS las descargas.
 *         Contratos, Planes, Pagos ahora usan descarga chunked (5 pag/AJAX)
 *         con respuesta partial/downloaded para actualizar barra en tiempo real.
 *         Enrich_clients tiene progreso simulado en frontend.
 * v18.5: FIX paginacion Wispro en fetchAllPaginated() - ceil(total_records/per_page)
 *         El bug de Wispro (total_pages = total_records) afecta TODOS los endpoints.
 * v18.3: FIX Wispro timeout - probe rapido (1 reg, 10s) antes de descargar.
 *         Si Wispro no responde el probe, falla inmediatamente sin esperar 30s+.
 *         Reduccion de CONNECTTIMEOUT a 8s, mejor deteccion de timeouts.
 * v18.2: FIX Clientes timeout - descarga chunked (5 pag/AJAX) + enrich_clients
 *         separado como paso independiente para evitar timeout del proxy
 * v18.1: FIX 502 proxy timeout - reducir per_page a 200, timeout 30s,
 *         retry delays mas cortos, diagnostico estres mejorado
 * v16.6: FIX paginacion Wispro (total_pages = total_records bug),
 *         reanudacion de descarga parcial, facturas primero,
 *         10 paginas/lote, detencion temprana en paginas vacias
 * v16.4: per_page adaptativo (1000 para endpoints pesados), delay entre paginas,
 *         timeout 120s, total_billed como metrica, delay entre endpoints (frontend)
 * 
 * POST params:
 *   type = clients|contracts|plans|invoices|payments|all
 * 
 * Compatible con PHP 5.4+ (sin ??, sin ?->, sin [], sin closures)
 */

// v16.4: Suprimir errores PHP para que nunca se mezclen con el JSON
@ini_set('display_errors', '0');
@error_reporting(0);

// v16.4: Capturar errores fatales y devolver JSON en vez de HTML de error del servidor
function ajaxDownloadFatalHandler() {
    $err = error_get_last();
    if ($err !== null && in_array($err['type'], array(E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_USER_ERROR))) {
        http_response_code(500);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(array(
            'error' => true,
            'message' => 'Error fatal PHP: ' . $err['message'],
            'file' => basename($err['file']),
            'line' => $err['line'],
            'type' => $err['type']
        ), JSON_UNESCAPED_UNICODE);
        exit;
    }
}
register_shutdown_function('ajaxDownloadFatalHandler');

header('Content-Type: application/json; charset=utf-8');
// v1.3.21: CORS configurable via includes/security.php — RUTA CORREGIDA
$secFile = __DIR__ . '/includes/security.php';
if (file_exists($secFile)) { require_once $secFile; }
// v1.3.21: function_exists guard previene Fatal si security.php no cargo
if (function_exists('nexo_set_cors_headers')) { nexo_set_cors_headers(); }
else { header('Access-Control-Allow-Origin: *'); }

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

// v1.3.19: Rate limiting
if (function_exists('nexo_check_rate_limit') && nexo_check_rate_limit(30, 60)) {
    header('HTTP/1.1 429 Too Many Requests');
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(array('error' => true, 'message' => 'Rate limit excedido.'), JSON_UNESCAPED_UNICODE);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    echo json_encode(array('error' => true, 'message' => 'Metodo no permitido. Use POST.'), JSON_UNESCAPED_UNICODE);
    exit;
}

@set_time_limit(900);
@ini_set('max_execution_time', '900');

// v1.3.21: Token loaded from config.php — RUTA CORREGIDA
$configFile = __DIR__ . '/config.php';
if (file_exists($configFile)) { require_once $configFile; }
if (!defined('WISPRO_TOKEN')) define('WISPRO_TOKEN', '');
if (!defined('WISPRO_BASE')) define('WISPRO_BASE', 'https://www.cloud.wispro.co/api/v1');
if (!defined('CACHE_DIR')) define('CACHE_DIR', __DIR__ . '/data');
if (!defined('CACHE_FRESH_SECONDS')) define('CACHE_FRESH_SECONDS', 7200);

if (!is_dir(CACHE_DIR)) {
    mkdir(CACHE_DIR, 0755, true);
}

// v18.1: Configuracion adaptativa por tipo de endpoint
// v18.1 FIX: Reducido per_page y timeout para evitar 502 de proxy nginx/php-fpm.
// El proxy del servidor tiene timeout ~60-90s. Si PHP tarda mas, el proxy mata
// la conexion y devuelve 502 al navegador sin que PHP termine.
// Solucion: timeouts cortos (30s), per_page pequenos (200), mas paginas.
$ENDPOINT_CONFIG = array(
    'clients'   => array('per_page' => 500,  'timeout' => 30,  'delay_ms' => 500,  'max_retries' => 3),
    'contracts' => array('per_page' => 500,  'timeout' => 30,  'delay_ms' => 500,  'max_retries' => 3),
    'plans'     => array('per_page' => 1000, 'timeout' => 30,  'delay_ms' => 0,    'max_retries' => 3),
    'invoices'  => array('per_page' => 200,  'timeout' => 30,  'delay_ms' => 1000, 'max_retries' => 2),
    'payments'  => array('per_page' => 200,  'timeout' => 30,  'delay_ms' => 1000, 'max_retries' => 2),
);

// Helper: safe array access
function nv($arr, $key, $default = '') {
    return isset($arr[$key]) ? $arr[$key] : $default;
}

// Helper: log message (accumulated, returned at end)
$dlLogs = array();
function dlLog($msg, $type = 'INFO') {
    global $dlLogs;
    $dlLogs[] = array('msg' => $msg, 'type' => $type, 'time' => date('H:i:s'));
}

// Helper: check if cache file is fresh
function isCacheFresh($file) {
    if (!file_exists($file)) return false;
    return (time() - filemtime($file)) < CACHE_FRESH_SECONDS;
}

/**
 * v16.4: HTTP request to Wispro with adaptive timeout and retry
 * 
 * @param string $endpoint  API endpoint path (e.g. '/clients')
 * @param int    $timeout   cURL timeout in seconds
 * @param int    $maxRetries Max retry attempts for 5xx errors
 * @return array  {error, data/http/message/time}
 */
function wisproFetch($endpoint, $timeout = 30, $maxRetries = 2) {
    $url = WISPRO_BASE . $endpoint;
    $retryDelay = 3;

    for ($attempt = 1; $attempt <= $maxRetries; $attempt++) {
        $ch = curl_init();
        curl_setopt($ch, CURLOPT_URL, $url);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_HTTPHEADER, array(
            'Authorization: ' . WISPRO_TOKEN,
            'Accept: application/json',
        ));
        curl_setopt($ch, CURLOPT_TIMEOUT, $timeout);
        curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 8); // v18.3: 8s para detectar rapido si hay connectivity
        // v1.3.19: SSL configurable
        $sslVerify = defined('SSL_VERIFY_PEER') ? SSL_VERIFY_PEER : true;
        curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, $sslVerify);
        if ($sslVerify && file_exists('/etc/ssl/certs/ca-certificates.crt')) {
            curl_setopt($ch, CURLOPT_CAINFO, '/etc/ssl/certs/ca-certificates.crt');
        }
        curl_setopt($ch, CURLOPT_FOLLOWLOCATION, true);
        curl_setopt($ch, CURLOPT_ENCODING, '');
        $response = curl_exec($ch);
        $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        $totalTime = curl_getinfo($ch, CURLINFO_TOTAL_TIME);
        $contentType = curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
        curl_close($ch);

        if ($error) {
            $isTimeout = (strpos($error, 'timed out') !== false || strpos($error, 'Operation timed out') !== false);
            if ($attempt < $maxRetries) {
                if ($isTimeout) {
                    dlLog("Timeout cURL (intento $attempt/$maxRetries) tras {$totalTime}s: $error - reintentando en {$retryDelay}s...", 'WARN');
                } else {
                    dlLog("cURL error (intento $attempt/$maxRetries): $error - reintentando en {$retryDelay}s...", 'WARN');
                }
                sleep($retryDelay);
                $retryDelay = min($retryDelay + 3, 10);
                continue;
            }
            $errMsg = "cURL error: $error";
            if ($isTimeout) {
                $errMsg .= " (TIMEOUT: Wispro API no respondio en {$timeout}s. La API puede estar sobrecargada o en mantenimiento. Intenta de nuevo en 5-10 minutos.)";
            }
            return array('error' => true, 'message' => $errMsg, 'http' => $httpCode, 'time' => $totalTime, 'is_timeout' => $isTimeout);
        }

        // Retry on 5xx server errors (502, 503, 504) with detailed logging
        if ($httpCode >= 500 && $httpCode < 600) {
            $bodySnippet = '';
            if (strlen($response) > 0) {
                $bodySnippet = substr($response, 0, 800);
            }
            if ($attempt < $maxRetries) {
                dlLog("HTTP $httpCode (intento $attempt/$maxRetries) en $endpoint - reintentando en {$retryDelay}s...", 'WARN');
                if ($bodySnippet) {
                    dlLog("  Respuesta parcial: " . substr($bodySnippet, 0, 150), 'WARN');
                } else {
                    dlLog("  Respuesta vacia del servidor", 'WARN');
                }
                sleep($retryDelay);
                $retryDelay = min($retryDelay + 3, 10); // v18.1: Linear backoff
                continue;
            }
            // Final attempt failed
            $isTimeout5xx = ($httpCode === 504 || (strpos($bodySnippet, 'timeout') !== false && strpos($bodySnippet, 'gateway') !== false));
            $detailMsg = "HTTP $httpCode en $endpoint tras $maxRetries intentos";
            if ($isTimeout5xx) {
                $detailMsg .= ' (Wispro gateway timeout - API sobrecargada)';
            }
            if ($bodySnippet) {
                if (stripos($response, '<html') !== false || stripos($response, '<!doctype') !== false) {
                    $detailMsg .= '. Wispro retorno pagina HTML de error.';
                    if (preg_match('/<title>(.*?)<\/title>/is', $response, $m)) {
                        $detailMsg .= ' Titulo: ' . trim(strip_tags($m[1]));
                    }
                } else {
                    $detailMsg .= '. Body: ' . substr($bodySnippet, 0, 200);
                }
            } else {
                $detailMsg .= '. Respuesta vacia (timeout de gateway).';
            }
            dlLog($detailMsg, 'ERROR');
            return array('error' => true, 'message' => $detailMsg, 'http' => $httpCode, 'time' => $totalTime, 'body_snippet' => $bodySnippet, 'is_timeout' => $isTimeout5xx);
        }

        if ($httpCode !== 200) {
            return array('error' => true, 'message' => "HTTP $httpCode", 'http' => $httpCode, 'time' => $totalTime);
        }

        $json = json_decode($response, true);
        if (!$json) {
            $jsonErr = json_last_error();
            $jsonMsg = 'Error desconocido';
            if ($jsonErr === JSON_ERROR_SYNTAX) $jsonMsg = 'Sintaxis JSON invalida';
            elseif ($jsonErr === JSON_ERROR_UTF8) $jsonMsg = 'Error codificacion UTF8';
            $bodySnippet = substr($response, 0, 300);
            dlLog("JSON parse error ($jsonMsg). Content-Type: $contentType. Body: " . substr($bodySnippet, 0, 150), 'ERROR');
            return array('error' => true, 'message' => "JSON invalido ($jsonMsg). Content-Type: $contentType", 'http' => $httpCode, 'time' => $totalTime, 'body_snippet' => $bodySnippet);
        }

        return array('error' => false, 'data' => $json, 'http' => $httpCode, 'time' => $totalTime);
    }
}

/**
 * v18.3: Quick probe - test if Wispro endpoint responds with 1 record.
 * Uses a very short timeout (10s) to fail fast if Wispro is down/slow.
 * Returns {error, message, time, is_timeout}.
 */
function wisproProbe($endpoint, $timeout = 10) {
    $url = WISPRO_BASE . $endpoint . '?page=1&per_page=1';
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HTTPHEADER, array(
        'Authorization: ' . WISPRO_TOKEN,
        'Accept: application/json',
    ));
    curl_setopt($ch, CURLOPT_TIMEOUT, $timeout);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
    // v1.3.19: SSL configurable
    $sslVerifyProbe = defined('SSL_VERIFY_PEER') ? SSL_VERIFY_PEER : true;
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, $sslVerifyProbe);
    if ($sslVerifyProbe && file_exists('/etc/ssl/certs/ca-certificates.crt')) {
        curl_setopt($ch, CURLOPT_CAINFO, '/etc/ssl/certs/ca-certificates.crt');
    }
    curl_setopt($ch, CURLOPT_FOLLOWLOCATION, true);
    curl_setopt($ch, CURLOPT_ENCODING, '');
    $response = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $error = curl_error($ch);
    $totalTime = curl_getinfo($ch, CURLINFO_TOTAL_TIME);
    curl_close($ch);

    if ($error) {
        $isTimeout = (strpos($error, 'timed out') !== false || strpos($error, 'Operation timed out') !== false);
        return array(
            'error' => true,
            'message' => $isTimeout
                ? "Probe timeout: Wispro no respondio en {$timeout}s. La API esta sobrecargada o en mantenimiento."
                : "Probe error: $error",
            'http' => $httpCode,
            'time' => $totalTime,
            'is_timeout' => $isTimeout,
        );
    }

    if ($httpCode !== 200) {
        return array(
            'error' => true,
            'message' => "Probe HTTP $httpCode",
            'http' => $httpCode,
            'time' => $totalTime,
            'is_timeout' => ($httpCode === 504),
        );
    }

    return array('error' => false, 'message' => 'OK', 'http' => $httpCode, 'time' => $totalTime, 'is_timeout' => false);
}

/**
 * v16.4: Fetch all pages for an endpoint with adaptive config
 * 
 * @param string $endpoint  API endpoint path
 * @param string $label     Human-readable label for logs
 * @param string $type      Endpoint type key (clients/contracts/plans/invoices/payments)
 * @return array  Collected data items
 */
function fetchAllPaginated($endpoint, $label, $type) {
    global $dlLogs, $ENDPOINT_CONFIG;
    
    $config = isset($ENDPOINT_CONFIG[$type]) ? $ENDPOINT_CONFIG[$type] : $ENDPOINT_CONFIG['plans'];
    $perPage = $config['per_page'];
    $timeout = $config['timeout'];
    $delayMs = $config['delay_ms'];
    $maxRetries = $config['max_retries'];

    $all = array();
    $page = 1;
    $totalPages = 1;
    $startTime = microtime(true);
    $consecutiveErrors = 0;
    $maxConsecutiveErrors = 5; // v18.1: Reduced from 8 to fail faster
    $lastError = '';
    $lastErrorCode = 0;
    $lastBodySnippet = '';
    $totalAttempts = 0;
    $total5xxErrors = 0;

    dlLog("$label: $perPage registros/pagina, timeout {$timeout}s, delay entre paginas " . round($delayMs/1000, 1) . "s", 'INFO');

    while ($page <= $totalPages) {
        $totalAttempts++;
        $result = wisproFetch("$endpoint?page=$page&per_page=" . $perPage, $timeout, $maxRetries);

        if ($result['error']) {
            $consecutiveErrors++;
            $lastError = isset($result['message']) ? $result['message'] : 'Desconocido';
            $lastErrorCode = isset($result['http']) ? $result['http'] : 0;
            if (isset($result['body_snippet'])) {
                $lastBodySnippet = $result['body_snippet'];
            }
            if ($lastErrorCode >= 500 && $lastErrorCode < 600) {
                $total5xxErrors++;
            }

            if ($consecutiveErrors >= $maxConsecutiveErrors) {
                $elapsed = round(microtime(true) - $startTime, 1);
                dlLog("$maxConsecutiveErrors errores consecutivos en $label pagina $page. Abortando tras $totalAttempts intentos y $elapsed s.", 'ERROR');
                dlLog("  Errores 5xx: $total5xxErrors. Ultimo: HTTP $lastErrorCode", 'ERROR');
                if ($lastBodySnippet) {
                    $snippet = substr($lastBodySnippet, 0, 200);
                    dlLog("  Respuesta Wispro: $snippet", 'ERROR');
                }
                break;
            }
            dlLog("Error en $label pagina $page: {$result['message']} (error $consecutiveErrors/$maxConsecutiveErrors)", 'ERROR');
            // v18.1: Progressive backoff: 3s, 6s, 9s, 12s, 15s (reduced from 8-30s)
            $backoff = min(3 + ($consecutiveErrors * 3), 15);
            dlLog("  Esperando {$backoff}s antes de reintentar pagina $page...", 'WARN');
            sleep($backoff);
            // Retry same page, do NOT increment $page
            continue;
        }

        // Reset consecutive error counter on success
        $consecutiveErrors = 0;

        $data = $result['data'];
        $items = isset($data['data']) ? $data['data'] : array();
        $all = array_merge($all, $items);

        $pagination = isset($data['meta']['pagination']) ? $data['meta']['pagination'] : array();
        $totalPages = isset($pagination['total_pages']) ? intval($pagination['total_pages']) : (count($items) < $perPage ? $page : $page + 1);
        $totalRecords = isset($pagination['total_records']) ? intval($pagination['total_records']) : count($all);

        // v18.5 FIX CRITICO: Wispro bug - devuelve total_records como total_pages
        // Calcular paginas reales: ceil(total_records / per_page)
        if ($totalRecords > 0 && $perPage > 0) {
            $realTotalPages = (int)ceil($totalRecords / $perPage);
            if ($realTotalPages < $totalPages) {
                dlLog("$label: CORRECCION PAGINACION - Wispro reporto $totalPages paginas, pero con $totalRecords registros y per_page=$perPage son realmente $realTotalPages paginas", 'WARN');
                $totalPages = $realTotalPages;
            }
        }

        // Progress log every 5 pages for heavy endpoints
        if ($totalPages > 10 && $page % 5 === 0) {
            $pct = round(($page / $totalPages) * 100);
            $elapsed = round(microtime(true) - $startTime, 1);
            dlLog("$label: pagina $page/$totalPages ($pct%) - " . count($all) . " registros - {$elapsed}s", 'INFO');
        }

        $page++;
        
        // v16.4: Delay entre paginas para no saturar Wispro API
        if ($page <= $totalPages && $delayMs > 0) {
            usleep($delayMs * 1000); // convertir ms a microsegundos
        }
    }

    $elapsed = round(microtime(true) - $startTime, 1);
    dlLog("$label: " . count($all) . " registros descargados ($elapsed s, $totalAttempts intentos)", 'OK');

    return $all;
}

// ==========================================
// MAIN: Determine type and download
// ==========================================

$input = json_decode(file_get_contents('php://input'), true);
$type = isset($input['type']) ? $input['type'] : '';

if (!$type) {
    $type = isset($_POST['type']) ? $_POST['type'] : '';
}

$validTypes = array('clients', 'contracts', 'plans', 'invoices', 'payments', 'enrich_clients');

if (!in_array($type, $validTypes)) {
    echo json_encode(array(
        'error' => true,
        'message' => 'Tipo no valido: ' . $type,
        'valid_types' => $validTypes
    ), JSON_UNESCAPED_UNICODE);
    exit;
}

$startTime = microtime(true);
dlLog("Iniciando descarga de: $type", 'INFO');

// Check smart cache freshness
$cacheFile = CACHE_DIR . '/' . $type . '.json';
if ($type !== 'clients' && $type !== 'enrich_clients' && isCacheFresh($cacheFile)) {
    $age = round((time() - filemtime($cacheFile)) / 60);
    $count = 0;
    $raw = file_get_contents($cacheFile);
    $decoded = json_decode($raw, true);
    if (is_array($decoded)) {
        $count = count($decoded);
    }
    dlLog("Cache fresco ($age min antiguos). Se reutilizaron $count registros.", 'SKIP');

    echo json_encode(array(
        'error' => false,
        'type' => $type,
        'status' => 'skipped',
        'count' => $count,
        'age_minutes' => $age,
        'time' => round(microtime(true) - $startTime, 2),
        'logs' => $dlLogs
    ), JSON_UNESCAPED_UNICODE);
    exit;
}

// For clients, we need special enrichment. For others, direct download.
$endpointMap = array(
    'clients' => '/clients',
    'contracts' => '/contracts',
    'plans' => '/plans',
    'invoices' => '/invoicing/invoices',
    'payments' => '/invoicing/payments',
    'enrich_clients' => null,  // v18.2: No direct endpoint, uses cached data
);

$endpoint = $endpointMap[$type];

if ($type === 'clients') {
    // v18.2: CHUNKED client download to avoid nginx/php-fpm proxy timeout.
    // Previously: clients + contracts + plans + enrichment in ONE AJAX call (>50s = timeout).
    // Now: download clients ONLY in chunks (5 pages/call). Enrichment is a separate step.
    $pagesPerCall = 5;
    $perPage = 500;

    // Temp files for chunked download (same pattern as invoices)
    $metaFile = CACHE_DIR . '/clients_meta.json';
    $partialFile = CACHE_DIR . '/clients_partial.json';
    $finalFile = CACHE_DIR . '/clients.json';

    $startPage = isset($input['start_page']) ? intval($input['start_page']) : 1;
    $forceRestart = isset($input['force']) ? ($input['force'] === true || $input['force'] === 'true') : false;

    if ($forceRestart) {
        if (file_exists($metaFile)) unlink($metaFile);
        if (file_exists($partialFile)) unlink($partialFile);
    }

    // Check if final enriched clients.json is already fresh
    if (isCacheFresh($finalFile)) {
        $age = round((time() - filemtime($finalFile)) / 60);
        $count = 0;
        $raw = file_get_contents($finalFile);
        $decoded = json_decode($raw, true);
        if (is_array($decoded)) {
            $count = count($decoded);
        }
        dlLog("Cache fresco ($age min). $count clientes enriquecidos reutilizados.", 'SKIP');
        echo json_encode(array(
            'error' => false,
            'type' => $type,
            'status' => 'skipped',
            'count' => $count,
            'age_minutes' => $age,
            'time' => round(microtime(true) - $startTime, 2),
            'logs' => $dlLogs
        ), JSON_UNESCAPED_UNICODE);
        exit;
    }

    // Read existing metadata and partial data (for resume support)
    $meta = null;
    $existingItems = array();
    if (file_exists($metaFile)) {
        $metaRaw = file_get_contents($metaFile);
        $meta = json_decode($metaRaw, true);
    }
    if (file_exists($partialFile)) {
        $partialRaw = file_get_contents($partialFile);
        $existingItems = json_decode($partialRaw, true);
        if (!is_array($existingItems)) $existingItems = array();
    }

    if (!$meta || !isset($meta['total_pages'])) {
        // v18.3: Quick probe first (10s timeout) before full 30s request
        dlLog('Probe rapido a Wispro Clients (10s)...', 'INFO');
        $probeResult = wisproProbe('/clients', 10);
        if ($probeResult['error']) {
            dlLog('Probe fallo: ' . $probeResult['message'], 'ERROR');
            echo json_encode(array('error' => true, 'type' => $type, 'message' => $probeResult['message'], 'is_timeout' => !empty($probeResult['is_timeout']), 'logs' => $dlLogs), JSON_UNESCAPED_UNICODE);
            exit;
        }
        dlLog('Probe OK (' . round($probeResult['time'], 1) . 's). Consultando paginacion completa...', 'INFO');

        // Now do the full pagination request
        dlLog('Consultando paginacion de clientes...', 'INFO');
        $firstResult = wisproFetch('/clients?page=1&per_page=1', 30, 2);
        if ($firstResult['error']) {
            dlLog('Error obteniendo paginacion: ' . $firstResult['message'], 'ERROR');
            echo json_encode(array('error' => true, 'type' => $type, 'message' => $firstResult['message'], 'logs' => $dlLogs), JSON_UNESCAPED_UNICODE);
            exit;
        }
        $firstData = $firstResult['data'];
        $pagination = isset($firstData['meta']['pagination']) ? $firstData['meta']['pagination'] : array();
        $totalPages = isset($pagination['total_pages']) ? intval($pagination['total_pages']) : 1;
        $totalRecords = isset($pagination['total_records']) ? intval($pagination['total_records']) : 0;

        // v18.5 FIX: Aplicar correccion de paginacion Wispro tambien para clients
        if ($totalRecords > 0 && $perPage > 0) {
            $realTotalPages = (int)ceil($totalRecords / $perPage);
            if ($realTotalPages < $totalPages) {
                dlLog("Clientes: CORRECCION PAGINACION - Wispro reporto $totalPages paginas, pero con $totalRecords registros y per_page=$perPage son realmente $realTotalPages paginas", 'WARN');
                $totalPages = $realTotalPages;
            }
        }

        $meta = array(
            'total_pages' => $totalPages,
            'total_records' => $totalRecords,
            'per_page' => $perPage,
            'last_page_downloaded' => 0,
        );
        dlLog("Clientes: $totalRecords registros en $totalPages paginas (per_page=$perPage)", 'INFO');
    }

    $totalPages = intval($meta['total_pages']);
    $totalRecords = intval($meta['total_records']);
    $lastDownloaded = intval($meta['last_page_downloaded']);

    // Determine page range for this call
    $fromPage = max($startPage, $lastDownloaded + 1);
    $toPage = min($fromPage + $pagesPerCall - 1, $totalPages);

    dlLog("Descargando clientes: paginas $fromPage a $toPage de $totalPages", 'INFO');

    $isComplete = false;
    $newItems = array();

    // Check if already complete from a previous run
    if ($lastDownloaded >= $totalPages) {
        $isComplete = true;
        dlLog("Clientes: descarga ya completa (" . count($existingItems) . " registros en cache parcial)", 'OK');
    }

    if (!$isComplete) {
        $page = $fromPage;
        while ($page <= $toPage) {
            $result = wisproFetch("/clients?page=$page&per_page=" . $perPage, 30, 2);

            if ($result['error']) {
                // Save progress before failing
                $meta['last_page_downloaded'] = $page - 1;
                file_put_contents($metaFile, json_encode($meta, JSON_UNESCAPED_UNICODE));

                dlLog("Error en pagina $page: " . $result['message'], 'ERROR');
                dlLog("Progreso guardado. Se puede continuar desde pagina $page.", 'WARN');
                echo json_encode(array(
                    'error' => true,
                    'type' => $type,
                    'message' => $result['message'],
                    'next_page' => $page,
                    'total_pages' => $totalPages,
                    'downloaded' => count($existingItems),
                    'total_records' => $totalRecords,
                    'logs' => $dlLogs
                ), JSON_UNESCAPED_UNICODE);
                exit;
            }

            $data = $result['data'];
            $items = isset($data['data']) ? $data['data'] : array();

            // Early termination if empty page
            if (count($items) === 0) {
                dlLog("Pagina $page vacia - descarga completa", 'OK');
                $toPage = $page - 1;
                break;
            }

            $newItems = array_merge($newItems, $items);

            $page++;
            if ($page <= $toPage) {
                usleep(500000); // 0.5s between pages
            }
        }
    }

    // Combine with existing data
    if (count($newItems) > 0) {
        $allItems = array_merge($existingItems, $newItems);
    } else {
        $allItems = $existingItems;
    }
    $downloadedCount = count($allItems);

    // Save partial progress
    file_put_contents($partialFile, json_encode($allItems, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    $meta['last_page_downloaded'] = min($toPage, $totalPages);
    file_put_contents($metaFile, json_encode($meta, JSON_UNESCAPED_UNICODE));

    $elapsed = round(microtime(true) - $startTime, 2);

    if ($isComplete || $toPage >= $totalPages) {
        // All pages downloaded - mark as complete
        dlLog("Clientes: descarga completa. $downloadedCount registros descargados.", 'OK');
        echo json_encode(array(
            'error' => false,
            'type' => 'clients',
            'status' => 'downloaded',
            'count' => $downloadedCount,
            'time' => $elapsed,
            'logs' => $dlLogs
        ), JSON_UNESCAPED_UNICODE);
    } else {
        // Partial - more pages needed
        $nextPage = $toPage + 1;
        $pct = round(($toPage / $totalPages) * 100);
        dlLog("Clientes: $downloadedCount registros descargados ($pct%). Faltan paginas $nextPage-$totalPages.", 'INFO');
        echo json_encode(array(
            'error' => false,
            'type' => 'clients',
            'status' => 'partial',
            'next_page' => $nextPage,
            'total_pages' => $totalPages,
            'downloaded' => $downloadedCount,
            'total_records' => $totalRecords,
            'pct' => $pct,
            'time' => $elapsed,
            'logs' => $dlLogs
        ), JSON_UNESCAPED_UNICODE);
    }

} elseif ($type === 'enrich_clients') {
    // v18.2: Enrich downloaded clients with contracts and plans data.
    // Reads clients_partial.json + contracts.json + plans.json from cache,
    // enriches clients with plan values, then saves final clients.json.
    // This step is FAST since it only reads JSON files and processes in PHP.
    $partialFile = CACHE_DIR . '/clients_partial.json';
    $finalFile = CACHE_DIR . '/clients.json';

    // If final file is already fresh, skip enrichment
    if (isCacheFresh($finalFile)) {
        $age = round((time() - filemtime($finalFile)) / 60);
        $count = 0;
        $raw = file_get_contents($finalFile);
        $decoded = json_decode($raw, true);
        if (is_array($decoded)) {
            $count = count($decoded);
        }
        dlLog("Clientes ya enriquecidos ($age min, $count registros). Saltando.", 'SKIP');
        echo json_encode(array(
            'error' => false, 'type' => $type, 'status' => 'skipped',
            'count' => $count, 'age_minutes' => $age,
            'time' => round(microtime(true) - $startTime, 2),
            'logs' => $dlLogs
        ), JSON_UNESCAPED_UNICODE);
        exit;
    }

    // Read raw clients from partial file
    if (!file_exists($partialFile)) {
        dlLog('No se encontraron datos crudos de clientes (clients_partial.json).', 'ERROR');
        dlLog('Ejecuta la descarga de Clientes primero.', 'ERROR');
        echo json_encode(array(
            'error' => true, 'type' => $type,
            'message' => 'No hay datos de clientes para enriquecer. Descarga los clientes primero.',
            'logs' => $dlLogs
        ), JSON_UNESCAPED_UNICODE);
        exit;
    }

    $clients = json_decode(file_get_contents($partialFile), true);
    if (!is_array($clients)) $clients = array();
    dlLog('Leyendo ' . count($clients) . ' clientes crudos...', 'INFO');

    // Load contracts from cache (or download if missing)
    $contractsFile = CACHE_DIR . '/contracts.json';
    $contracts = array();
    if (file_exists($contractsFile)) {
        $contracts = json_decode(file_get_contents($contractsFile), true);
        if (!is_array($contracts)) $contracts = array();
    }

    if (empty($contracts)) {
        dlLog('Contratos no encontrados en cache. Descargando...', 'WARN');
        sleep(2);
        $contracts = fetchAllPaginated('/contracts', 'Contratos', 'contracts');
        if (!empty($contracts)) {
            $jsonOut = json_encode($contracts, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            file_put_contents($contractsFile, $jsonOut);
            dlLog('contracts.json guardado (' . number_format(strlen($jsonOut) / 1024, 0) . ' KB)', 'OK');
        }
    } else {
        dlLog('Contratos cargados desde cache (' . count($contracts) . ' registros)', 'INFO');
    }

    // Load plans from cache (or download if missing)
    $plansFile = CACHE_DIR . '/plans.json';
    $planLookup = array();
    if (file_exists($plansFile)) {
        $planLookup = json_decode(file_get_contents($plansFile), true);
        if (!is_array($planLookup)) $planLookup = array();
    }

    if (empty($planLookup)) {
        dlLog('Planes no encontrados en cache. Descargando...', 'WARN');
        sleep(2);
        $allPlans = fetchAllPaginated('/plans', 'Planes', 'plans');
        if (!empty($allPlans)) {
            foreach ($allPlans as $plan) {
                $planLookup[$plan['id']] = array(
                    'id' => $plan['id'],
                    'name' => nv($plan, 'name', ''),
                    'price' => floatval(nv($plan, 'price', 0)),
                );
            }
            $jsonOut = json_encode($planLookup, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            file_put_contents($plansFile, $jsonOut);
            dlLog('plans.json guardado (' . number_format(strlen($jsonOut) / 1024, 0) . ' KB)', 'OK');
        }
    } else {
        dlLog('Planes cargados desde cache (' . count($planLookup) . ' registros)', 'INFO');
    }

    // Build contracts-by-client lookup map
    $contractsByClient = array();
    foreach ($contracts as $contract) {
        $cid = nv($contract, 'client_id', '');
        if (!$cid) continue;
        if (!isset($contractsByClient[$cid])) $contractsByClient[$cid] = array();
        $contractsByClient[$cid][] = $contract;
    }
    dlLog('Indice de contratos: ' . count($contractsByClient) . ' clientes con contratos', 'INFO');

    // Enrich each client with contract/plan data
    dlLog('Enriqueciendo ' . count($clients) . ' clientes...', 'INFO');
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

    // Save enriched clients as final file
    $jsonOut = json_encode($enrichedClients, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    file_put_contents($finalFile, $jsonOut);
    dlLog('clients.json guardado (' . count($enrichedClients) . ' clientes enriquecidos, ' . number_format(strlen($jsonOut) / 1024, 0) . ' KB)', 'OK');

    // Clean up temp files
    if (file_exists($partialFile)) unlink($partialFile);
    $metaFile = CACHE_DIR . '/clients_meta.json';
    if (file_exists($metaFile)) unlink($metaFile);
    dlLog('Archivos temporales eliminados.', 'INFO');

    $elapsed = round(microtime(true) - $startTime, 2);
    echo json_encode(array(
        'error' => false,
        'type' => 'enrich_clients',
        'status' => 'downloaded',
        'count' => count($enrichedClients),
        'time' => $elapsed,
        'logs' => $dlLogs
    ), JSON_UNESCAPED_UNICODE);

} elseif (in_array($type, array('payments', 'contracts', 'plans'))) {
    // v18.6: CHUNKED download for payments, contracts, plans.
    // Previously these used fetchAllPaginated() in a single AJAX call (no progress).
    // Now they use the same chunked pattern as invoices/clients with partial responses.
    $labelMap = array('payments' => 'Pagos', 'contracts' => 'Contratos', 'plans' => 'Planes');
    $label = $labelMap[$type];
    $config = $ENDPOINT_CONFIG[$type];
    $perPage = $config['per_page'];
    $pagesPerCall = 5;

    // Temp files for chunked download
    $metaFile = CACHE_DIR . '/' . $type . '_meta.json';
    $partialFile = CACHE_DIR . '/' . $type . '_partial.json';
    $startPage = isset($input['start_page']) ? intval($input['start_page']) : 1;

    // Read existing metadata and partial data (resume support)
    $meta = null;
    $existingItems = array();
    if (file_exists($metaFile)) {
        $metaRaw = file_get_contents($metaFile);
        $meta = json_decode($metaRaw, true);
    }
    if (file_exists($partialFile)) {
        $partialRaw = file_get_contents($partialFile);
        $existingItems = json_decode($partialRaw, true);
        if (!is_array($existingItems)) $existingItems = array();
    }

    if (!$meta || !isset($meta['total_pages'])) {
        // v18.3: Quick probe first (10s timeout) before full request
        dlLog('Probe rapido a Wispro ' . $label . ' (10s)...', 'INFO');
        $probeResult = wisproProbe($endpoint, 10);
        if ($probeResult['error']) {
            dlLog('Probe fallo: ' . $probeResult['message'], 'ERROR');
            echo json_encode(array('error' => true, 'type' => $type, 'message' => $probeResult['message'], 'is_timeout' => !empty($probeResult['is_timeout']), 'logs' => $dlLogs), JSON_UNESCAPED_UNICODE);
            exit;
        }
        dlLog('Probe OK (' . round($probeResult['time'], 1) . 's). Consultando paginacion...', 'INFO');

        // Get pagination info
        $firstResult = wisproFetch($endpoint . '?page=1&per_page=1', 30, 2);
        if ($firstResult['error']) {
            dlLog('Error obteniendo paginacion: ' . $firstResult['message'], 'ERROR');
            echo json_encode(array('error' => true, 'type' => $type, 'message' => $firstResult['message'], 'logs' => $dlLogs), JSON_UNESCAPED_UNICODE);
            exit;
        }
        $pagination = isset($firstResult['data']['meta']['pagination']) ? $firstResult['data']['meta']['pagination'] : array();
        $totalPages = isset($pagination['total_pages']) ? intval($pagination['total_pages']) : 1;
        $totalRecords = isset($pagination['total_records']) ? intval($pagination['total_records']) : 0;

        // v18.5 FIX: Aplicar correccion de paginacion Wispro
        if ($totalRecords > 0 && $perPage > 0) {
            $realTotalPages = (int)ceil($totalRecords / $perPage);
            if ($realTotalPages < $totalPages) {
                dlLog("$label: CORRECCION PAGINACION - Wispro reporto $totalPages paginas, pero con $totalRecords registros y per_page=$perPage son realmente $realTotalPages paginas", 'WARN');
                $totalPages = $realTotalPages;
            }
        }

        $meta = array(
            'total_pages' => $totalPages,
            'total_records' => $totalRecords,
            'per_page' => $perPage,
            'last_page_downloaded' => 0,
        );
        dlLog("$label: $totalRecords registros en $totalPages paginas (per_page=$perPage)", 'INFO');
    }

    $totalPages = intval($meta['total_pages']);
    $totalRecords = intval($meta['total_records']);
    $lastDownloaded = intval($meta['last_page_downloaded']);

    // Determine page range for this call
    $fromPage = max($startPage, $lastDownloaded + 1);
    $toPage = min($fromPage + $pagesPerCall - 1, $totalPages);

    dlLog("Descargando $label: paginas $fromPage a $toPage de $totalPages", 'INFO');

    $isComplete = false;
    $newItems = array();

    // Check if already complete from a previous run
    if ($lastDownloaded >= $totalPages) {
        $isComplete = true;
        dlLog("$label: descarga ya completa (" . count($existingItems) . " registros en cache parcial)", 'OK');
    }

    if (!$isComplete) {
        $page = $fromPage;
        while ($page <= $toPage) {
            $result = wisproFetch("$endpoint?page=$page&per_page=" . $perPage, 30, 2);

            if ($result['error']) {
                // Save progress before failing
                $meta['last_page_downloaded'] = $page - 1;
                file_put_contents($metaFile, json_encode($meta, JSON_UNESCAPED_UNICODE));

                dlLog("Error en pagina $page: " . $result['message'], 'ERROR');
                dlLog("Progreso guardado. Se puede continuar desde pagina $page.", 'WARN');
                echo json_encode(array(
                    'error' => true,
                    'type' => $type,
                    'message' => $result['message'],
                    'next_page' => $page,
                    'total_pages' => $totalPages,
                    'downloaded' => count($existingItems),
                    'total_records' => $totalRecords,
                    'logs' => $dlLogs
                ), JSON_UNESCAPED_UNICODE);
                exit;
            }

            $data = $result['data'];
            $items = isset($data['data']) ? $data['data'] : array();

            // Early termination if empty page
            if (count($items) === 0) {
                dlLog("Pagina $page vacia - descarga completa", 'OK');
                $toPage = $page - 1;
                break;
            }

            $newItems = array_merge($newItems, $items);

            $page++;
            if ($page <= $toPage && $config['delay_ms'] > 0) {
                usleep($config['delay_ms'] * 1000);
            }
        }
    }

    // Combine with existing data
    if (count($newItems) > 0) {
        $allItems = array_merge($existingItems, $newItems);
    } else {
        $allItems = $existingItems;
    }
    $downloadedCount = count($allItems);

    // Save partial progress
    file_put_contents($partialFile, json_encode($allItems, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    $meta['last_page_downloaded'] = min($toPage, $totalPages);
    file_put_contents($metaFile, json_encode($meta, JSON_UNESCAPED_UNICODE));

    $elapsed = round(microtime(true) - $startTime, 2);

    if ($isComplete || $toPage >= $totalPages) {
        // === DOWNLOAD COMPLETE - Post-process and save final file ===
        dlLog("$label: descarga completa. $downloadedCount registros descargados.", 'OK');

        if ($type === 'payments') {
            // Payments: slim down and compute diagnostics
            $slimPayments = array();
            $diagAmount = 0; $diagCredit = 0; $diagTotal = 0; $diagBalance = 0;
            foreach ($allItems as $pay) {
                $pAmount = floatval(nv($pay, 'amount', 0));
                $pCredit = floatval(nv($pay, 'credit_amount', 0));
                $pTotal = floatval(nv($pay, 'total', 0));
                $pBalance = floatval(nv($pay, 'balance', 0));
                $diagAmount += $pAmount; $diagCredit += $pCredit;
                $diagTotal += $pTotal; $diagBalance += $pBalance;
                $slimPayments[] = array(
                    'id' => nv($pay, 'id', null),
                    'amount' => $pAmount, 'credit_amount' => $pCredit,
                    'total' => $pTotal, 'balance' => $pBalance,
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
            $jsonOut = json_encode($slimPayments, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            file_put_contents(CACHE_DIR . '/payments.json', $jsonOut);
            dlLog('payments.json guardado (' . number_format(strlen($jsonOut) / 1024, 0) . ' KB)', 'OK');

            // Save diagnostic data
            $refTotal = 1251612630.18;
            $bestField = 'amount'; $bestVal = $diagAmount;
            if (abs($diagCredit - $refTotal) < abs($bestVal - $refTotal)) { $bestField = 'credit_amount'; $bestVal = $diagCredit; }
            if (abs($diagTotal - $refTotal) < abs($bestVal - $refTotal)) { $bestField = 'total'; $bestVal = $diagTotal; }
            if (abs($diagBalance - $refTotal) < abs($bestVal - $refTotal)) { $bestField = 'balance'; $bestVal = $diagBalance; }
            $collectorTotals = array(); $stateCounts = array();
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
            $diagnosticData = array(
                'timestamp' => date('Y-m-d H:i:s'),
                'total_payments_raw' => count($allItems),
                'field_totals' => array(
                    'amount' => $diagAmount,
                    'credit_amount' => $diagCredit,
                    'total' => $diagTotal,
                    'balance' => $diagBalance,
                ),
                'best_field' => $bestField,
                'best_value' => $bestVal,
                'reference_wispro_ui' => $refTotal,
                'collectors_found' => $collectorTotals,
                'states_count' => $stateCounts,
            );
            file_put_contents(CACHE_DIR . '/diagnostic.json', json_encode($diagnosticData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT));
            dlLog('diagnostic.json guardado', 'OK');

            // Clean up temp files
            if (file_exists($partialFile)) unlink($partialFile);
            if (file_exists($metaFile)) unlink($metaFile);
            dlLog('Archivos temporales eliminados.', 'INFO');

            echo json_encode(array(
                'error' => false,
                'type' => 'payments',
                'status' => 'downloaded',
                'count' => count($slimPayments),
                'time' => round(microtime(true) - $startTime, 2),
                'logs' => $dlLogs
            ), JSON_UNESCAPED_UNICODE);

        } elseif ($type === 'plans') {
            // Plans: build lookup array keyed by plan id
            $planLookup = array();
            foreach ($allItems as $plan) {
                $planLookup[$plan['id']] = array(
                    'id' => $plan['id'],
                    'name' => nv($plan, 'name', ''),
                    'price' => floatval(nv($plan, 'price', 0)),
                );
            }
            $jsonOut = json_encode($planLookup, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            file_put_contents(CACHE_DIR . '/plans.json', $jsonOut);
            dlLog('plans.json guardado (' . count($planLookup) . ' planes, ' . number_format(strlen($jsonOut) / 1024, 0) . ' KB)', 'OK');

            // Clean up temp files
            if (file_exists($partialFile)) unlink($partialFile);
            if (file_exists($metaFile)) unlink($metaFile);
            dlLog('Archivos temporales eliminados.', 'INFO');

            echo json_encode(array(
                'error' => false,
                'type' => 'plans',
                'status' => 'downloaded',
                'count' => count($planLookup),
                'time' => round(microtime(true) - $startTime, 2),
                'logs' => $dlLogs
            ), JSON_UNESCAPED_UNICODE);

        } elseif ($type === 'contracts') {
            // Contracts: save as-is
            $jsonOut = json_encode($allItems, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            file_put_contents(CACHE_DIR . '/contracts.json', $jsonOut);
            dlLog('contracts.json guardado (' . $downloadedCount . ' contratos, ' . number_format(strlen($jsonOut) / 1024, 0) . ' KB)', 'OK');

            // Clean up temp files
            if (file_exists($partialFile)) unlink($partialFile);
            if (file_exists($metaFile)) unlink($metaFile);
            dlLog('Archivos temporales eliminados.', 'INFO');

            echo json_encode(array(
                'error' => false,
                'type' => 'contracts',
                'status' => 'downloaded',
                'count' => $downloadedCount,
                'time' => round(microtime(true) - $startTime, 2),
                'logs' => $dlLogs
            ), JSON_UNESCAPED_UNICODE);
        }

    } else {
        // Partial - more pages needed
        $nextPage = $toPage + 1;
        $pct = round(($toPage / $totalPages) * 100);
        dlLog("$label: $downloadedCount registros descargados ($pct%). Faltan paginas $nextPage-$totalPages.", 'INFO');
        echo json_encode(array(
            'error' => false,
            'type' => $type,
            'status' => 'partial',
            'next_page' => $nextPage,
            'total_pages' => $totalPages,
            'downloaded' => $downloadedCount,
            'total_records' => $totalRecords,
            'pct' => $pct,
            'time' => $elapsed,
            'logs' => $dlLogs
        ), JSON_UNESCAPED_UNICODE);
    }

} elseif ($type === 'invoices') {
    // v16.6: Descarga fragmentada de facturas con paginacion CORREGIDA
    // Wispro bug: devuelve total_records como total_pages.
    // Real total_pages = ceil(total_records / per_page)
    $startPage = isset($input['start_page']) ? intval($input['start_page']) : 1;
    $forceRestart = isset($input['force']) ? ($input['force'] === true || $input['force'] === 'true') : false;
    $pagesPerCall = 5; // v18.1: Reduced from 10 to 5 (each call is faster, less proxy timeout risk)
    $perPage = 200; // v18.1: Reduced from 1000 to 200 (Wispro responds faster per page)

    // Archivos temporales para descarga fragmentada
    $metaFile = CACHE_DIR . '/invoices_meta.json';
    $partialFile = CACHE_DIR . '/invoices_partial.json';
    $finalFile = CACHE_DIR . '/invoices.json';

    // v16.6: Si force=true o no hay parciales, reiniciar descarga
    // Si hay parciales existentes y NO es force, ofrecer reanudar
    if ($forceRestart) {
        if (file_exists($metaFile)) unlink($metaFile);
        if (file_exists($partialFile)) unlink($partialFile);
    }

    // Leer metadata existente o crear nueva (primera llamada descubre total_pages)
    $meta = null;
    $existingItems = array();
    if (file_exists($metaFile)) {
        $metaRaw = file_get_contents($metaFile);
        $meta = json_decode($metaRaw, true);
    }
    if (file_exists($partialFile)) {
        $partialRaw = file_get_contents($partialFile);
        $existingItems = json_decode($partialRaw, true);
        if (!is_array($existingItems)) $existingItems = array();
    }

    if (!$meta || !isset($meta['total_pages'])) {
        // v18.3: Quick probe first (10s) before full 30s pagination request
        dlLog('Probe rapido a Wispro Invoices (10s)...', 'INFO');
        $probeResult = wisproProbe('/invoicing/invoices', 10);
        if ($probeResult['error']) {
            dlLog('Probe fallo: ' . $probeResult['message'], 'ERROR');
            echo json_encode(array('error' => true, 'type' => $type, 'message' => $probeResult['message'], 'is_timeout' => !empty($probeResult['is_timeout']), 'logs' => $dlLogs), JSON_UNESCAPED_UNICODE);
            exit;
        }
        dlLog('Probe OK (' . round($probeResult['time'], 1) . 's). Consultando paginacion completa...', 'INFO');

        // Primera llamada: obtener paginacion desde Wispro
        dlLog('Consultando paginacion de facturas...', 'INFO');
        $firstResult = wisproFetch("$endpoint?page=1&per_page=1", 30, 2);
        if ($firstResult['error']) {
            dlLog('Error obteniendo paginacion: ' . $firstResult['message'], 'ERROR');
            echo json_encode(array('error' => true, 'type' => $type, 'message' => $firstResult['message'], 'logs' => $dlLogs), JSON_UNESCAPED_UNICODE);
            exit;
        }
        $firstData = $firstResult['data'];
        $pagination = isset($firstData['meta']['pagination']) ? $firstData['meta']['pagination'] : array();
        $apiTotalPages = isset($pagination['total_pages']) ? intval($pagination['total_pages']) : 1;
        $totalRecords = isset($pagination['total_records']) ? intval($pagination['total_records']) : 0;

        // v16.6 FIX CRITICO: Wispro devuelve total_records como total_pages
        // Calcular paginas reales: ceil(registros / por_pagina)
        if ($totalRecords > 0 && $perPage > 0) {
            $realTotalPages = (int)ceil($totalRecords / $perPage);
            if ($realTotalPages < $apiTotalPages) {
                dlLog("CORRECCION PAGINACION: Wispro reporto $apiTotalPages paginas, pero con $totalRecords registros y per_page=$perPage son realmente $realTotalPages paginas", 'WARN');
                $totalPages = $realTotalPages;
            } else {
                $totalPages = $apiTotalPages;
            }
        } else {
            $totalPages = $apiTotalPages;
        }

        $meta = array(
            'total_pages' => $totalPages,
            'total_records' => $totalRecords,
            'per_page' => $perPage,
            'last_page_downloaded' => 0,
        );
        dlLog("Facturas: $totalRecords registros en $totalPages paginas reales (per_page=$perPage)", 'INFO');
    }

    $totalPages = intval($meta['total_pages']);
    $totalRecords = intval($meta['total_records']);
    $lastDownloaded = intval($meta['last_page_downloaded']);

    // Determinar rango de paginas a descargar en esta llamada
    $fromPage = max($startPage, $lastDownloaded + 1);
    $toPage = min($fromPage + $pagesPerCall - 1, $totalPages);

    dlLog("Descargando facturas: paginas $fromPage a $toPage de $totalPages", 'INFO');

    $isComplete = false;
    $newItems = array();

    // v16.6: Si ya se descargo todo en un ciclo anterior, completar directamente
    if ($lastDownloaded >= $totalPages) {
        $downloadedCount = count($existingItems);
        $isComplete = true;
        dlLog("Facturas: descarga ya completa ($downloadedCount registros en cache parcial)", 'OK');
    }

    if (!$isComplete) {
        // Descargar las paginas solicitadas
        $page = $fromPage;
        while ($page <= $toPage) {
            $result = wisproFetch("$endpoint?page=$page&per_page=" . $perPage, 30, 2); // v18.1: timeout 30s, 2 retries

            if ($result['error']) {
                // Guardar progreso antes de fallar
                $meta['last_page_downloaded'] = $page - 1;
                file_put_contents($metaFile, json_encode($meta, JSON_UNESCAPED_UNICODE));

                dlLog("Error en pagina $page: " . $result['message'], 'ERROR');
                dlLog("Progreso guardado. Se puede continuar desde pagina $page.", 'WARN');
                echo json_encode(array(
                    'error' => true,
                    'type' => $type,
                    'message' => $result['message'],
                    'next_page' => $page,
                    'total_pages' => $totalPages,
                    'downloaded' => count($existingItems),
                    'total_records' => $totalRecords,
                    'logs' => $dlLogs
                ), JSON_UNESCAPED_UNICODE);
                exit;
            }

            $data = $result['data'];
            $items = isset($data['data']) ? $data['data'] : array();

            // v16.6: Deteccion temprana de fin - si pagina vacia, detener
            if (count($items) === 0) {
                dlLog("Pagina $page vacia - descarga completa (datos parciales ya guardados)", 'OK');
                $toPage = $page - 1;
                break;
            }

            $newItems = array_merge($newItems, $items);

            $page++;
            if ($page <= $toPage) {
                usleep(1000000); // v18.1: 1s entre paginas (reducido de 1.5s)
            }
        }

    } // fin del bloque de descarga (skip si ya estaba completo)

    // Combinar con datos existentes (si se descargo algo nuevo)
    if (isset($newItems)) {
        $allItems = array_merge($existingItems, $newItems);
    } else {
        $allItems = $existingItems;
    }
    $downloadedCount = count($allItems);

    // Guardar progreso parcial
    file_put_contents($partialFile, json_encode($allItems, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    $meta['last_page_downloaded'] = min($toPage, $totalPages);
    file_put_contents($metaFile, json_encode($meta, JSON_UNESCAPED_UNICODE));

    $elapsed = round(microtime(true) - $startTime, 2);

    if ($isComplete) {
        // Descarga completa - procesar y guardar archivo final
        dlLog("Facturas: descarga completa. Procesando $downloadedCount registros...", 'OK');

        // Consultar total_billed como metrica de validacion
        dlLog('Consultando metrica total_billed para validacion...', 'INFO');
        $totalBilledResult = wisproFetch('/invoicing/invoices/total_billed', 60, 2);
        $totalBilledValue = 0;
        if (!$totalBilledResult['error'] && isset($totalBilledResult['data']['data']['total_billed'])) {
            $totalBilledValue = floatval($totalBilledResult['data']['data']['total_billed']);
            dlLog('Total facturado segun Wispro: $' . number_format($totalBilledValue, 2), 'OK');
        } else {
            dlLog('No se pudo obtener total_billed (no critico)', 'WARN');
        }

        // Procesar facturas (slim)
        $slimInvoices = array();
        $sumAmount = 0;
        foreach ($allItems as $inv) {
            $amount = floatval(nv($inv, 'amount', 0));
            $sumAmount += $amount;
            $slimInvoices[] = array(
                'id' => nv($inv, 'id', null),
                'contract_id' => nv($inv, 'contract_id', null),
                'from' => nv($inv, 'from', null),
                'to' => nv($inv, 'to', null),
                'issued_at' => nv($inv, 'issued_at', null),
                'state' => nv($inv, 'state', ''),
                'amount' => $amount,
                'net_amount' => floatval(nv($inv, 'net_amount', 0)),
                'balance' => floatval(nv($inv, 'balance', 0)),
                'client_name' => nv($inv, 'client_name', ''),
            );
        }

        $jsonOut = json_encode($slimInvoices, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        file_put_contents(CACHE_DIR . '/invoices.json', $jsonOut);
        dlLog('invoices.json guardado (' . number_format(strlen($jsonOut) / 1024, 0) . ' KB)', 'OK');

        // Limpiar archivos temporales
        if (file_exists($partialFile)) unlink($partialFile);
        if (file_exists($metaFile)) unlink($metaFile);

        // Validacion
        if ($totalBilledValue > 0) {
            $diff = abs($sumAmount - $totalBilledValue);
            $pct = $totalBilledValue > 0 ? round(($diff / $totalBilledValue) * 100, 2) : 0;
            dlLog('Validacion: suma descargada=$' . number_format($sumAmount, 2) . ' vs total_billed=$' . number_format($totalBilledValue, 2) . ' (diff: ' . $pct . '%)', $pct < 1 ? 'OK' : 'WARN');
        }

        $response = array(
            'error' => false,
            'type' => 'invoices',
            'status' => 'downloaded',
            'count' => count($slimInvoices),
            'time' => $elapsed,
            'logs' => $dlLogs
        );
        if ($totalBilledValue > 0) {
            $response['total_billed'] = $totalBilledValue;
            $response['sum_downloaded'] = $sumAmount;
        }
        echo json_encode($response, JSON_UNESCAPED_UNICODE);

    } else {
        // Descarga parcial - faltan mas paginas
        $nextPage = $toPage + 1;
        $pct = round(($toPage / $totalPages) * 100);
        dlLog("Facturas: $downloadedCount registros descargados ($pct%). Faltan paginas $nextPage-$totalPages.", 'INFO');

        echo json_encode(array(
            'error' => false,
            'type' => 'invoices',
            'status' => 'partial',
            'next_page' => $nextPage,
            'total_pages' => $totalPages,
            'downloaded' => $downloadedCount,
            'total_records' => $totalRecords,
            'pct' => $pct,
            'time' => $elapsed,
            'logs' => $dlLogs
        ), JSON_UNESCAPED_UNICODE);
    }
}