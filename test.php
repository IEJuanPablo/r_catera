<?php
/**
 * test.php — v1.3.21
 * Diagnostico del servidor para NEXO Cartera.
 * Abre este archivo en tu navegador para verificar la configuracion.
 * v1.3.21: Also tests save_agencia.php endpoint.
 */
@ini_set('display_errors','0');
header('Content-Type: application/json; charset=utf-8');
// v1.3.21: CORS configurable via security.php
$secFile = __DIR__ . '/includes/security.php';
if (file_exists($secFile)) { require_once $secFile; }
if (function_exists('nexo_set_cors_headers')) { nexo_set_cors_headers(); }
else { header('Access-Control-Allow-Origin: *'); }

$dir = __DIR__;
$uploadDir = $dir . '/uploads/agencia_externa/';

$r = array(
    'test' => 'NEXO Cartera PHP Test v2.1',
    'version' => '1.3.20',
    'php' => phpversion(),
    'sapi' => php_sapi_name(),
    'server' => isset($_SERVER['SERVER_SOFTWARE']) ? $_SERVER['SERVER_SOFTWARE'] : 'N/A',
    'is_nginx' => isset($_SERVER['SERVER_SOFTWARE']) && strpos($_SERVER['SERVER_SOFTWARE'], 'nginx') !== false,
    'docroot' => isset($_SERVER['DOCUMENT_ROOT']) ? $_SERVER['DOCUMENT_ROOT'] : 'N/A',
    'script' => isset($_SERVER['SCRIPT_FILENAME']) ? $_SERVER['SCRIPT_FILENAME'] : 'N/A',
    'dir' => $dir,
    'memory' => ini_get('memory_limit'),
    'post_max' => ini_get('post_max_size'),
    'upload_max' => ini_get('upload_max_filesize'),
    'max_exec' => ini_get('max_execution_time'),
    'display_err' => ini_get('display_errors'),
    'disabled' => ini_get('disable_functions'),
    'openbasedir' => ini_get('open_basedir'),
    'time' => date('Y-m-d H:i:s'),
    'ext' => array(
        'zip' => class_exists('ZipArchive'),
        'json' => function_exists('json_encode'),
        'simplexml' => class_exists('SimpleXMLElement'),
        'mbstring' => function_exists('mb_strlen'),
        'curl' => function_exists('curl_init')
    )
);

// Check upload directory
if (is_dir($uploadDir)) {
    $testFile = $uploadDir . '.test_' . time() . '.tmp';
    $w = @file_put_contents($testFile, 'OK') !== false;
    $rd = $w && @file_get_contents($testFile) === 'OK';
    $dl = $rd && @unlink($testFile);
    $r['upload_exists'] = true;
    $r['upload_writable'] = $w && $rd && $dl;
    $r['upload_dir'] = $uploadDir;
} else {
    $r['upload_exists'] = false;
    $r['upload_dir'] = $uploadDir;
    $r['mkdir'] = @mkdir($uploadDir, 0755, true);
    $r['upload_writable'] = false;
}

// Check required files
$required = array('save_agencia.php', 'upload_agencia.php', 'index.html', 'js/agencia.js');
$requiredOk = true;
$missing = array();
foreach ($required as $f) {
    if (!file_exists($dir . '/' . $f)) {
        $requiredOk = false;
        $missing[] = $f;
    }
}
$r['required_files_ok'] = $requiredOk;
$r['missing_files'] = $missing;

// Check .htaccess
$r['htaccess_exists'] = file_exists($dir . '/.htaccess');
if ($r['is_nginx']) {
    $r['htaccess_note'] = 'INFO: nginx ignora .htaccess. No afecta la operacion.';
}

// Check save_agencia.php specifically
$r['save_php_exists'] = file_exists($dir . '/save_agencia.php');
$r['save_php_readable'] = is_readable($dir . '/save_agencia.php');
$r['save_php_size'] = $r['save_php_exists'] ? filesize($dir . '/save_agencia.php') : 0;

// Check upload_agencia.php
$r['upload_php_exists'] = file_exists($dir . '/upload_agencia.php');
$r['upload_php_readable'] = is_readable($dir . '/upload_agencia.php');
$r['upload_php_size'] = $r['upload_php_exists'] ? filesize($dir . '/upload_agencia.php') : 0;

// Status
$issues = array();
if (!$r['upload_exists'] && empty($r['mkdir'])) {
    $issues[] = 'No se puede crear uploads/agencia_externa/. Verifica permisos.';
}
if (!$r['upload_writable'] && $r['upload_exists']) {
    $issues[] = 'No se puede escribir en uploads/agencia_externa/. Verifica permisos.';
}
if (!$r['save_php_exists']) {
    $issues[] = 'save_agencia.php NO encontrado. El metodo principal de carga no funcionara.';
}
if (!$r['upload_php_exists']) {
    $issues[] = 'upload_agencia.php NO encontrado. El metodo fallback no funcionara.';
}
if (count($missing) > 0) {
    $issues[] = 'Archivos faltantes: ' . implode(', ', $missing);
}

$r['issues'] = $issues;
$r['status'] = count($issues) === 0 ? 'OK' : (in_array('save_agencia.php NO encontrado', $issues) ? 'ERROR' : 'WARNING');

echo json_encode($r, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
