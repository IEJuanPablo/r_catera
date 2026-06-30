<?php
/**
 * NEXO Cartera v1.3.19 — Wispro API Proxy
 * Royalnet Telecomunicaciones
 *
 * Proxy PHP que reenvía peticiones a Wispro API.
 * Resuelve problemas de CORS cuando el navegador no puede
 * conectarse directamente a Wispro.
 *
 * GET params:
 *   endpoint — ruta de la API (ej: /clients?page=1&limit=50)
 *   token    — token de autenticación Wispro
 *
 * v1.3.19: Creado para resolver la referencia al proxy inexistente.
 */

// Cargar configuración centralizada
// v1.3.21: RUTA CORREGIDA — api/ es subdirectorio, dirname(__DIR__) va a la raíz del proyecto
$configFile = dirname(__DIR__) . '/config.php';
if (file_exists($configFile)) {
    require_once $configFile;
} else {
    http_response_code(500);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(array('error' => true, 'message' => 'config.php no encontrado.'), JSON_UNESCAPED_UNICODE);
    exit;
}

header('Content-Type: application/json; charset=utf-8');

// CORS
$origin = isset($_SERVER['HTTP_ORIGIN']) ? $_SERVER['HTTP_ORIGIN'] : '*';
if (defined('CORS_ALLOWED_ORIGINS') && CORS_ALLOWED_ORIGINS === '*') {
    header('Access-Control-Allow-Origin: *');
} elseif (defined('CORS_ALLOWED_ORIGINS')) {
    $allowedList = array_map('trim', explode(',', CORS_ALLOWED_ORIGINS));
    if (in_array($origin, $allowedList)) {
        header('Access-Control-Allow-Origin: ' . $origin);
    }
}
header('Access-Control-Allow-Methods: GET, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

// Rate limiting básico
if (defined('RATE_LIMIT_MAX') && RATE_LIMIT_MAX > 0) {
    $ip = isset($_SERVER['REMOTE_ADDR']) ? $_SERVER['REMOTE_ADDR'] : 'unknown';
    $rateFile = sys_get_temp_dir() . '/nexo_rate_' . md5($ip) . '.json';
    $now = time();
    $rateData = array('requests' => array(), 'window_start' => $now);

    if (file_exists($rateFile)) {
        $raw = @file_get_contents($rateFile);
        if ($raw) {
            $decoded = @json_decode($raw, true);
            if (is_array($decoded)) $rateData = $decoded;
        }
    }

    if ($now - $rateData['window_start'] > (defined('RATE_LIMIT_WINDOW') ? RATE_LIMIT_WINDOW : 60)) {
        $rateData = array('requests' => array(), 'window_start' => $now);
    }

    $rateData['requests'][] = $now;
    $requestCount = count($rateData['requests']);

    @file_put_contents($rateFile, json_encode($rateData), LOCK_EX);

    if ($requestCount > RATE_LIMIT_MAX) {
        http_response_code(429);
        echo json_encode(array(
            'error' => true,
            'message' => 'Rate limit excedido. Intenta de nuevo en ' . RATE_LIMIT_WINDOW . 's.',
            'retry_after' => RATE_LIMIT_WINDOW
        ), JSON_UNESCAPED_UNICODE);
        exit;
    }
}

// IP whitelist
if (defined('ALLOWED_IPS') && ALLOWED_IPS !== '') {
    $ip = isset($_SERVER['REMOTE_ADDR']) ? $_SERVER['REMOTE_ADDR'] : '';
    $allowedIps = array_map('trim', explode(',', ALLOWED_IPS));
    if (!in_array($ip, $allowedIps) && $ip !== '') {
        http_response_code(403);
        echo json_encode(array('error' => true, 'message' => 'Acceso denegado.'), JSON_UNESCAPED_UNICODE);
        exit;
    }
}

// Obtener parámetros
$endpoint = isset($_GET['endpoint']) ? $_GET['endpoint'] : '';
$token = isset($_GET['token']) ? $_GET['token'] : WISPRO_TOKEN;

if (empty($endpoint)) {
    http_response_code(400);
    echo json_encode(array('error' => true, 'message' => 'Parametro "endpoint" requerido.'), JSON_UNESCAPED_UNICODE);
    exit;
}

// Hacer petición a Wispro
$url = WISPRO_BASE . $endpoint;
$ch = curl_init();
curl_setopt($ch, CURLOPT_URL, $url);
curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
curl_setopt($ch, CURLOPT_HTTPHEADER, array(
    'Authorization: ' . $token,
    'Accept: application/json',
));
curl_setopt($ch, CURLOPT_TIMEOUT, 30);
curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, defined('SSL_VERIFY_PEER') ? SSL_VERIFY_PEER : true);
curl_setopt($ch, CURLOPT_FOLLOWLOCATION, true);
curl_setopt($ch, CURLOPT_ENCODING, '');

$response = curl_exec($ch);
$httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
$error = curl_error($ch);
curl_close($ch);

if ($error) {
    http_response_code(502);
    echo json_encode(array('error' => true, 'message' => 'Proxy error: ' . $error), JSON_UNESCAPED_UNICODE);
    exit;
}

http_response_code($httpCode);
echo $response;
