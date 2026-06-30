<?php
/**
 * NEXO - Royalnet Telecomunicaciones — Load cached Wispro data v18.7
 * 
 * Returns cached data as JSON for the frontend.
 * Supports: clients, invoices, payments, plans, cache_info, status
 * v18.7: CORS configurable via config.php, version unificada v1.3.19
 * 
 * Usage:
 *   load.php                      → clients.json (default)
 *   load.php?file=invoices        → invoices.json
 *   load.php?file=payments        → payments.json
 *   load.php?file=plans           → plans.json
 *   load.php?file=cache_info      → cache_info.json
 *   load.php?file=status          → status.json (quick cache status)
 */

header('Content-Type: application/json; charset=utf-8');
// v1.3.21: CORS configurable — RUTA CORREGIDA (dirname(__DIR__) subia fuera del proyecto)
$secFile = __DIR__ . '/includes/security.php';
if (file_exists($secFile)) { require_once $secFile; }
// v1.3.21: function_exists guard previene Fatal si security.php no cargo
if (function_exists('nexo_set_cors_headers')) { nexo_set_cors_headers(); }
else { header('Access-Control-Allow-Origin: *'); }
header('Cache-Control: public, max-age=300');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

// v1.3.19: Config endpoint for frontend token loading + healthcheck
if (isset($_GET['action']) && $_GET['action'] === 'config') {
    $configFile = __DIR__ . '/config.php';
    if (file_exists($configFile)) {
        // Load config but only expose the token (not all config)
        $token = defined('WISPRO_TOKEN') ? WISPRO_TOKEN : '';
        echo json_encode(array('token' => $token, 'loaded' => true), JSON_UNESCAPED_UNICODE);
    } else {
        echo json_encode(array('token' => '', 'loaded' => false, 'message' => 'config.php not found'), JSON_UNESCAPED_UNICODE);
    }
    exit;
}

// v1.3.19: Health check endpoint for dual validation
if (isset($_GET['action']) && $_GET['action'] === 'health') {
    $healthChecks = array(
        'config_php' => file_exists(__DIR__ . '/config.php'),
        'security_php' => file_exists(__DIR__ . '/includes/security.php'),
        'data_dir' => is_dir(__DIR__ . '/data') && is_writable(__DIR__ . '/data'),
        'uploads_dir' => is_dir(__DIR__ . '/../uploads'),
        'load_php' => true,
        'curl_ext' => function_exists('curl_init'),
        'json_ext' => function_exists('json_encode'),
        'zip_ext' => class_exists('ZipArchive'),
        'php_version' => phpversion(),
        'sapi' => php_sapi_name(),
    );
    $dataDir = __DIR__ . '/data';
    $healthChecks['cache_files'] = array();
    $expectedFiles = array('clients.json', 'plans.json', 'contracts_by_client.json', 'invoices.json', 'payments.json', 'cache_info.json', 'status.json', 'diagnostic.json');
    foreach ($expectedFiles as $ef) {
        $path = $dataDir . '/' . $ef;
        $healthChecks['cache_files'][$ef] = file_exists($path) && filesize($path) > 100;
    }
    echo json_encode(array('status' => 'ok', 'checks' => $healthChecks, 'timestamp' => date('Y-m-d H:i:s'), 'version' => '1.3.21'), JSON_UNESCAPED_UNICODE);
    exit;
}

$validFiles = array('clients', 'invoices', 'payments', 'plans', 'cache_info', 'status', 'contracts_by_client', 'diagnostic');
$requested = isset($_GET['file']) ? $_GET['file'] : 'clients';

if (!in_array($requested, $validFiles)) {
    http_response_code(400);
    echo json_encode(array('error' => 'Archivo no válido. Opciones: ' . implode(', ', $validFiles)), JSON_UNESCAPED_UNICODE);
    exit;
}

$cacheFile = __DIR__ . '/data/' . $requested . '.json';

if (file_exists($cacheFile)) {
    $mtime = filemtime($cacheFile);
    $size = filesize($cacheFile);
    $age = time() - $mtime;

    $json = file_get_contents($cacheFile);

    $data = json_decode($json, true);
    $count = is_array($data) ? count($data) : 1;

    header('X-Cache-Status: HIT');
    header('X-Cache-File: ' . $requested);
    header('X-Cache-Age: ' . $age);
    header('X-Cache-Size: ' . $size);
    header('X-Record-Count: ' . $count);
    header('X-Last-Modified: ' . gmdate('D, d M Y H:i:s', $mtime) . ' GMT');

    echo $json;
} else {
    header('X-Cache-Status: MISS');
    http_response_code(503);
    echo json_encode(array(
        'error'   => true,
        'message' => "Cache '{$requested}' no disponible. Ejecuta: php predownload.php o usa el boton 'Actualizar Cache'.",
        'hint'    => 'Para actualizacion automatica diaria, configura el cron: php predownload.php',
        'hint'    => 'Para actualizacion automatica diaria, configura el cron: php predownload.php',
    ), JSON_UNESCAPED_UNICODE);
}
