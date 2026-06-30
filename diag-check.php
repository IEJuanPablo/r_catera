<?php
/**
 * NEXO - Royalnet Telecomunicaciones v18.7 - AJAX Diagnostic Endpoint
 * 
 * Retorna JSON con diagnostico completo de comunicacion Wispro.
 * Llamado por el modal unificado "Diagnostico + Actualizar Cache".
 * 
 * v1.3.23: FIX Constant WISPRO_BASE already defined — added defined() guards.
 *         Added display_errors=0 to suppress PHP warnings from breaking JSON.
 * v18.7: Token/CORS/SSL loaded from config; no more hardcoded secrets.
 * v18.2: Stress test para Clientes tambien (50 regs, 45s timeout)
 * v18.1: Prueba de estres para endpoints pesados (50 regs en vez de 2)
 * v16.1: Diagnostic endpoint
 */

// v16.2: Fatal error protection
function diagFatalHandler() {
    $error = error_get_last();
    if ($error !== null && ($error['type'] === E_ERROR || $error['type'] === E_PARSE || $error['type'] === E_COMPILE_ERROR)) {
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(array(
            'ok' => false,
            'api_pass' => false,
            'api_failing_count' => 5,
            'recommendation' => 'Error fatal de PHP en el servidor: ' . $error['message'] . ' en ' . $error['file'] . ':' . $error['line'],
            'diag_time' => 0,
            'php_version' => phpversion(),
            'php_checks' => array(
                array('name' => 'Estado PHP', 'ok' => false, 'detail' => 'PHP FATAL ERROR: ' . $error['message'] . ' en linea ' . $error['line']),
            ),
            'api_tests' => array(),
            'cache_status' => array(),
            'cache_files_exist' => 0,
            'cache_files_total' => 8,
            'critical_errors' => array(
                array('label' => 'PHP Fatal Error', 'error' => $error['message'], 'detail' => 'Tipo: ' . $error['type'] . ', Archivo: ' . $error['file'] . ':' . $error['line'] . '. Contacta al administrador del servidor.'),
            ),
            'timestamp' => date('Y-m-d H:i:s'),
        ), JSON_UNESCAPED_UNICODE);
    }
}
register_shutdown_function('diagFatalHandler');

// v1.3.23: Suppress PHP warnings from breaking JSON output
@ini_set('display_errors', '0');
@error_reporting(0);

header('Content-Type: application/json; charset=utf-8');
// v1.3.21: CORS configurable — RUTA CORREGIDA
$secFile = __DIR__ . '/includes/security.php';
if (file_exists($secFile)) { require_once $secFile; }
if (function_exists('nexo_set_cors_headers')) { nexo_set_cors_headers(); }

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

@set_time_limit(60);
@ini_set('max_execution_time', '60');

// v1.3.21: Token loaded from config.php — RUTA CORREGIDA
$configFile = __DIR__ . '/config.php';
if (file_exists($configFile)) { require_once $configFile; }
if (!defined('WISPRO_TOKEN')) define('WISPRO_TOKEN', '');
if (!defined('WISPRO_BASE')) define('WISPRO_BASE', 'https://www.cloud.wispro.co/api/v1');
if (!defined('CACHE_DIR')) define('CACHE_DIR', __DIR__ . '/data');

function nv($arr, $key, $default = '') {
    return isset($arr[$key]) ? $arr[$key] : $default;
}

/**
 * v18.7: Quick pulse check - DNS resolve + TCP connect to Wispro.
 * Returns {ok, detail, time} in under 5 seconds if Wispro is unreachable.
 * This avoids waiting 45s+ for individual endpoint timeouts.
 */
function pulseCheck($host, $port, $timeout = 5) {
    $start = microtime(true);
    
    // 1. DNS resolve
    $ip = @gethostbyname($host);
    $dnsTime = round(microtime(true) - $start, 3);
    
    if ($ip === $host) {
        // DNS failed to resolve
        return array(
            'ok' => false,
            'dns_resolved' => false,
            'ip' => '',
            'tcp_connected' => false,
            'time' => round(microtime(true) - $start, 3),
            'detail' => "DNS no resuelve $host despues de {$dnsTime}s. El servidor no puede encontrar cloud.wispro.co. Posibles causas: DNS del servidor caido, problema de red, o dominio incorrecto.",
        );
    }
    
    // 2. TCP connect
    $fp = @fsockopen($host, $port, $errno, $errstr, $timeout);
    $tcpTime = round(microtime(true) - $start, 3);
    
    if ($fp === false) {
        return array(
            'ok' => false,
            'dns_resolved' => true,
            'ip' => $ip,
            'tcp_connected' => false,
            'time' => $tcpTime,
            'detail' => "DNS resuelve $host a $ip ($dnsTime s), pero no se puede conectar al puerto $port despues de {$tcpTime}s. Error: $errstr ($errno). El firewall puede estar bloqueando la salida o Wispro esta caido.",
        );
    }
    
    fclose($fp);
    $totalTime = round(microtime(true) - $start, 3);
    
    return array(
        'ok' => true,
        'dns_resolved' => true,
        'ip' => $ip,
        'tcp_connected' => true,
        'time' => $totalTime,
        'detail' => "Wispro accesible: $host -> $ip:$port ($totalTime s). DNS y TCP OK.",
    );
}

/**
 * Test a Wispro endpoint and return detailed result.
 */
function testEndpoint($endpoint, $label, $timeout = 15) {
    $url = WISPRO_BASE . $endpoint;
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HTTPHEADER, array(
        'Authorization: ' . WISPRO_TOKEN,
        'Accept: application/json',
    ));
    curl_setopt($ch, CURLOPT_TIMEOUT, $timeout);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 8);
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

    $result = array(
        'label' => $label,
        'endpoint' => $endpoint,
        'ok' => false,
        'http_code' => $httpCode,
        'time' => round($totalTime, 3),
        'content_type' => $contentType,
        'error' => '',
        'detail' => '',
        'body_snippet' => '',
        'is_timeout' => false,
    );

    if ($error) {
        $isTimeout = (strpos($error, 'timed out') !== false || strpos($error, 'Operation timed out') !== false);
        $result['ok'] = false;
        $result['is_timeout'] = $isTimeout;
        $result['error'] = "cURL: $error";
        if ($isTimeout) {
            $result['detail'] = "Wispro API no respondio en {$timeout}s al consultar $endpoint. La API de Wispro puede estar sobrecargada o en mantenimiento. Intenta de nuevo en 5-10 minutos.";
        } else {
            $result['detail'] = "Error de conexion cURL al llamar $url. Verifica que el servidor tenga salida a internet y que el firewall permita conexiones a cloud.wispro.co (puerto 443). El error exacto fue: $error";
        }
        return $result;
    }

    if ($httpCode === 0) {
        $result['ok'] = false;
        $result['error'] = 'Sin respuesta HTTP';
        $result['detail'] = "El servidor no recibio respuesta HTTP de Wispro.";
        return $result;
    }

    // 5xx errors
    if ($httpCode >= 500 && $httpCode < 600) {
        $bodySnippet = '';
        if (strlen($response) > 0) {
            $bodySnippet = substr($response, 0, 500);
            if (stripos($response, '<html') !== false || stripos($response, '<!doctype') !== false) {
                if (preg_match('/<title>(.*?)<\/title>/is', $response, $m)) {
                    $result['detail'] = "Wispro retorno pagina de error HTML. Titulo: " . trim(strip_tags($m[1]));
                } else {
                    $result['detail'] = "Wispro retorno HTML en vez de JSON (codigo HTTP $httpCode).";
                }
            } else {
                $result['detail'] = "Error HTTP $httpCode del servidor Wispro. Respuesta: " . substr($response, 0, 200);
            }
        } else {
            $result['detail'] = "Error HTTP $httpCode sin cuerpo de respuesta.";
        }
        $result['body_snippet'] = $bodySnippet;
        $result['error'] = "HTTP $httpCode (Server Error)";
        return $result;
    }

    if ($httpCode === 401 || $httpCode === 403) {
        $result['ok'] = false;
        $result['error'] = "HTTP $httpCode";
        $result['detail'] = "Token de autenticacion rechazado (HTTP $httpCode).";
        if (strlen($response) > 0) {
            $result['body_snippet'] = substr($response, 0, 300);
        }
        return $result;
    }

    if ($httpCode === 404) {
        $result['ok'] = false;
        $result['error'] = "HTTP 404";
        $result['detail'] = "Endpoint no encontrado: $endpoint";
        return $result;
    }

    if ($httpCode === 429) {
        $result['ok'] = false;
        $result['error'] = "HTTP 429 (Rate Limit)";
        $result['detail'] = "Wispro ha limitado la tasa de peticiones. Espera unos minutos.";
        return $result;
    }

    if ($httpCode !== 200) {
        $result['ok'] = false;
        $result['error'] = "HTTP $httpCode";
        $result['detail'] = "Respuesta inesperada HTTP $httpCode.";
        return $result;
    }

    $data = json_decode($response, true);
    if (!$data) {
        $jsonError = json_last_error();
        $jsonMsg = 'Desconocido';
        if ($jsonError === JSON_ERROR_SYNTAX) $jsonMsg = 'Sintaxis JSON invalida';
        elseif ($jsonError === JSON_ERROR_UTF8) $jsonMsg = 'Error codificacion UTF8';

        $result['ok'] = false;
        $result['error'] = "JSON invalido ($jsonMsg)";
        $result['detail'] = "Wispro retorno HTTP 200 pero cuerpo no es JSON valido. Content-Type: $contentType";
        $result['body_snippet'] = substr($response, 0, 300);
        return $result;
    }

    $result['ok'] = true;
    $result['error'] = '';
    $result['detail'] = 'Conexion exitosa';
    
    $meta = nv($data, 'meta', array());
    $pagination = nv($meta, 'pagination', array());
    $totalRecords = nv($pagination, 'total_records', 0);
    $totalPages = nv($pagination, 'total_pages', 0);
    
    if ($totalRecords > 0) {
        $result['detail'] = "OK - $totalRecords registros totales, $totalPages paginas";
    } else {
        $items = nv($data, 'data', array());
        $itemCount = is_array($items) ? count($items) : 0;
        $result['detail'] = "OK - $itemCount registros en la primera pagina";
    }

    return $result;
}

// ==========================================
// RUN DIAGNOSTICS
// ==========================================
$diagStart = microtime(true);
$diagnostics = array();
$allOk = true;
$criticalErrors = array();

// 1. PHP Environment
$phpChecks = array();

$phpVer = phpversion();
$phpChecks[] = array(
    'name' => 'Version PHP',
    'ok' => version_compare($phpVer, '5.4.0', '>='),
    'detail' => "PHP $phpVer" . (version_compare($phpVer, '5.4.0', '>=') ? '' : ' (REQUIERE >= 5.4)'),
);

$curlOk = function_exists('curl_init');
$phpChecks[] = array(
    'name' => 'Extension cURL',
    'ok' => $curlOk,
    'detail' => $curlOk ? 'Disponible' : 'NO DISPONIBLE - requerida para conectar con Wispro',
);
if (!$curlOk) $allOk = false;

$jsonOk = function_exists('json_encode') && function_exists('json_decode');
$phpChecks[] = array(
    'name' => 'Extension JSON',
    'ok' => $jsonOk,
    'detail' => $jsonOk ? 'Disponible' : 'NO DISPONIBLE',
);

// 2. Cache directory
$cacheWritable = is_writable(CACHE_DIR);
if (!is_dir(CACHE_DIR)) {
    $cacheWritable = false;
    @mkdir(CACHE_DIR, 0755, true);
    $cacheWritable = is_writable(CACHE_DIR);
}
$phpChecks[] = array(
    'name' => 'Directorio cache',
    'ok' => $cacheWritable,
    'detail' => $cacheWritable ? CACHE_DIR . ' (escribible)' : CACHE_DIR . ' (NO ESCRIBIBLE!)',
);
if (!$cacheWritable) $allOk = false;

$memoryLimit = ini_get('memory_limit');
$maxExec = ini_get('max_execution_time');
$phpChecks[] = array(
    'name' => 'Limites PHP',
    'ok' => true,
    'detail' => "memory_limit=$memoryLimit, max_execution_time={$maxExec}s",
);

// ==========================================
// v18.7: PULSE CHECK - Quick DNS+TCP test FIRST
// ==========================================
$pulseResult = pulseCheck('www.cloud.wispro.co', 443, 5);
$phpChecks[] = array(
    'name' => 'Conexion Wispro (DNS+TCP)',
    'ok' => $pulseResult['ok'],
    'detail' => $pulseResult['detail'],
);

if (!$pulseResult['ok']) {
    // Wispro is completely unreachable - skip ALL API tests
    $allOk = false;
    $criticalErrors[] = array(
        'label' => 'Wispro no accesible',
        'error' => $pulseResult['detail'],
        'detail' => 'No se puede conectar con Wispro Cloud. Verifica la conexion a internet del servidor, el DNS, y que el firewall permita salida al puerto 443.',
    );

    // Build empty api tests to show all as unreachable
    $apiResults = array();
    $endpointsLabels = array(
        array('Clientes', '/clients?page=1&limit=2'),
        array('Contratos', '/contracts?page=1&limit=2'),
        array('Planes', '/plans?page=1&limit=2'),
        array('Facturas', '/invoicing/invoices?page=1&limit=2'),
        array('Pagos', '/invoicing/payments?page=1&limit=2'),
    );
    foreach ($endpointsLabels as $ep) {
        $apiResults[] = array(
            'label' => $ep[0],
            'endpoint' => $ep[1],
            'ok' => false,
            'http_code' => 0,
            'time' => 0,
            'error' => 'No probado - Wispro no accesible',
            'detail' => 'Omitido porque Wispro Cloud no es alcanzable (DNS/TCP fallaron).',
            'is_timeout' => true,
        );
    }

    $recommendation = 'WISPRO NO ACCESIBLE. No se pudo resolver DNS ni conectar con cloud.wispro.co:443. No tiene sentido intentar la descarga. Posibles causas: (1) El servidor portal.royalnet.com.co no tiene salida a internet. (2) DNS del servidor no resuelve www.cloud.wispro.co. (3) Firewall bloquea la salida al puerto 443. (4) Wispro Cloud esta caido. Accion: verifica desde SSH con "nslookup www.cloud.wispro.co" y "curl -I https://www.cloud.wispro.co".';

    // Cache status (still useful to show)
    $cacheStatus = array();
    $cacheFiles = array('status.json', 'clients.json', 'plans.json', 'contracts_by_client.json', 'invoices.json', 'payments.json', 'cache_info.json', 'diagnostic.json');
    $cacheExists = 0;
    $cacheTotal = 0;
    foreach ($cacheFiles as $cf) {
        $path = CACHE_DIR . '/' . $cf;
        if (file_exists($path)) {
            $size = filesize($path);
            $mtime = filemtime($path);
            $age = time() - $mtime;
            $cacheExists++;
            $cacheTotal += $size;
            $ageStr = '';
            if ($age < 3600) { $ageStr = floor($age / 60) . ' min'; }
            else { $ageStr = floor($age / 3600) . 'h ' . floor(($age % 3600) / 60) . 'm'; }
            $cacheStatus[] = array('file' => $cf, 'exists' => true, 'size_kb' => round($size / 1024, 1), 'age_seconds' => $age, 'age_text' => $ageStr, 'fresh' => ($age < 7200), 'last_modified' => date('Y-m-d H:i', $mtime));
        } else {
            $cacheStatus[] = array('file' => $cf, 'exists' => false, 'fresh' => false);
        }
    }

    $diagTime = round(microtime(true) - $diagStart, 2);

    echo json_encode(array(
        'ok' => false,
        'api_pass' => false,
        'api_failing_count' => 5,
        'recommendation' => $recommendation,
        'diag_time' => $diagTime,
        'php_version' => $phpVer,
        'php_checks' => $phpChecks,
        'api_tests' => $apiResults,
        'cache_status' => $cacheStatus,
        'cache_files_exist' => $cacheExists,
        'cache_files_total' => count($cacheFiles),
        'cache_total_size_kb' => round($cacheTotal / 1024, 1),
        'critical_errors' => $criticalErrors,
        'pulse_check' => $pulseResult,
        'timestamp' => date('Y-m-d H:i:s'),
    ), JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT);
    exit;
}

// ==========================================
// PULSE OK - Run API endpoint tests
// ==========================================

// v18.7: Use limit=5 instead of limit=50 for stress tests.
// limit=50 was causing 45s timeouts on slow Wispro responses.
// limit=5 is enough to detect timeouts/5xx while keeping the test under 15-20s.
$endpoints = array(
    array('/clients?page=1&limit=5', 'Clientes', 15),
    array('/contracts?page=1&limit=2', 'Contratos', 12),
    array('/plans?page=1&limit=2', 'Planes', 12),
    array('/invoicing/invoices?page=1&limit=5', 'Facturas', 15),
    array('/invoicing/payments?page=1&limit=5', 'Pagos', 15),
);

$apiResults = array();
$consecutiveTimeouts = 0;
$skipRemaining = false;

foreach ($endpoints as $ep) {
    $testEndpoint = $ep[0];
    $testLabel = $ep[1];
    $testTimeout = isset($ep[2]) ? $ep[2] : 12;

    if ($skipRemaining) {
        // v18.7: Early termination - Wispro is clearly down/slow
        $apiResults[] = array(
            'label' => $testLabel,
            'endpoint' => $testEndpoint,
            'ok' => false,
            'http_code' => 0,
            'time' => 0,
            'error' => 'Omitido',
            'detail' => 'Omitido por timeouts consecutivos en endpoints anteriores. Wispro API no responde.',
            'is_timeout' => true,
        );
        $criticalErrors[] = array(
            'label' => $testLabel . ' (omitido)',
            'error' => 'Wispro no responde - prueba omitida',
            'detail' => 'Se omitio la prueba porque endpoints anteriores tambien agotaron timeout. Wispro API esta sobrecargada o caido.',
        );
        $allOk = false;
        continue;
    }

    $testResult = testEndpoint($testEndpoint, $testLabel, $testTimeout);
    $apiResults[] = $testResult;

    if (!$testResult['ok']) {
        $allOk = false;
        $criticalErrors[] = $testResult;

        if (!empty($testResult['is_timeout'])) {
            $consecutiveTimeouts++;
            if ($consecutiveTimeouts >= 2) {
                $skipRemaining = true;
            }
        } else {
            $consecutiveTimeouts = 0;
        }
    } else {
        $consecutiveTimeouts = 0;
    }
}

// 4. Cache status
$cacheStatus = array();
$cacheFiles = array('status.json', 'clients.json', 'plans.json', 'contracts_by_client.json', 'invoices.json', 'payments.json', 'cache_info.json', 'diagnostic.json');
$cacheExists = 0;
$cacheTotal = 0;

foreach ($cacheFiles as $cf) {
    $path = CACHE_DIR . '/' . $cf;
    if (file_exists($path)) {
        $size = filesize($path);
        $mtime = filemtime($path);
        $age = time() - $mtime;
        $cacheExists++;
        $cacheTotal += $size;
        
        $ageStr = '';
        if ($age < 3600) {
            $ageStr = floor($age / 60) . ' min';
        } else {
            $ageStr = floor($age / 3600) . 'h ' . floor(($age % 3600) / 60) . 'm';
        }
        
        $isFresh = ($age < 7200);
        $cacheStatus[] = array(
            'file' => $cf,
            'exists' => true,
            'size_kb' => round($size / 1024, 1),
            'age_seconds' => $age,
            'age_text' => $ageStr,
            'fresh' => $isFresh,
            'last_modified' => date('Y-m-d H:i', $mtime),
        );
    } else {
        $cacheStatus[] = array(
            'file' => $cf,
            'exists' => false,
            'fresh' => false,
        );
    }
}

// 5. Recommendation
$recommendation = '';
$apiFailing = count($criticalErrors);
$timeoutErrors = 0;
foreach ($criticalErrors as $ce) {
    if (!empty($ce['is_timeout'])) $timeoutErrors++;
}

if ($apiFailing === 0) {
    $recommendation = 'TODOS LOS CHECKS PASARON. Puedes proceder con la actualizacion del cache.';
} elseif ($apiFailing === 5 || $timeoutErrors >= 3) {
    $recommendation = 'WISPRO API NO RESPONDE (' . $timeoutErrors . ' de 5 endpoints con timeout). La API de Wispro esta sobrecargada o en mantenimiento. NO intentes actualizar ahora - cada intento consumira tiempo sin lograr descarga alguna. Espera 10-15 minutos e intenta de nuevo. Si persiste por mas de 1 hora, verifica el estado de Wispro en https://www.cloud.wispro.co';
} elseif ($timeoutErrors > 0) {
    $failingLabels = array();
    foreach ($criticalErrors as $ce) {
        $failingLabels[] = $ce['label'] . ' (' . $ce['error'] . ')';
    }
    $recommendation = 'Algunos endpoints tienen timeout: ' . implode(', ', $failingLabels) . '. Wispro esta lento. Puedes intentar pero los endpoints con timeout fallaran. Si solo fallan 1-2 endpoints, los demas se descargaran correctamente y se reutilizaran del cache (< 2h).';
} else {
    $failingLabels = array();
    foreach ($criticalErrors as $ce) {
        $failingLabels[] = $ce['label'] . ' (' . $ce['error'] . ')';
    }
    $recommendation = 'Algunos endpoints fallaron: ' . implode(', ', $failingLabels) . '. Puedes intentar actualizar pero los endpoints fallidos no se podran descargar.';
}

// Build response
$diagTime = round(microtime(true) - $diagStart, 2);

echo json_encode(array(
    'ok' => $allOk,
    'api_pass' => ($apiFailing === 0),
    'api_failing_count' => $apiFailing,
    'recommendation' => $recommendation,
    'diag_time' => $diagTime,
    'php_version' => $phpVer,
    'php_checks' => $phpChecks,
    'api_tests' => $apiResults,
    'cache_status' => $cacheStatus,
    'cache_files_exist' => $cacheExists,
    'cache_files_total' => count($cacheFiles),
    'cache_total_size_kb' => round($cacheTotal / 1024, 1),
    'critical_errors' => $criticalErrors,
    'pulse_check' => $pulseResult,
    'timestamp' => date('Y-m-d H:i:s'),
), JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT);
