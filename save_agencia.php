<?php
/**
 * save_agencia.php — v18.7
 * v18.7: CORS configurable via config.php, version unificada v1.3.19
 * Endpoint LIGERO que recibe datos JSON parseados del cliente.
 * NO requiere multipart/form-data ni subida de archivos.
 * El xlsx se parsea en el navegador usando JSZip.
 *
 * v1.3.17: Creado como alternativa a upload_agencia.php cuando el servidor
 * bloquea o no soporta multipart/form-data (causa 404/500).
 *
 * Input (POST JSON body):
 *   month     — YYYY-MM
 *   data      — array de registros de clientes
 *   totalRows — int (opcional, para estadisticas)
 *   installedRows — int (opcional)
 *   parseDebug — array (opcional, info de diagnostico del parse)
 *
 * Response: JSON {success, month, totalRows, installedRows, dataFile}
 */

// ============================================================================
// STEP 0: Suppress errors — NEVER output HTML
// ============================================================================
@ini_set('display_errors', '0');
@ini_set('display_startup_errors', '0');
@error_reporting(E_ALL & ~E_NOTICE & ~E_DEPRECATED & ~E_STRICT);

// ============================================================================
// STEP 1: Error handler — always JSON, never HTML
// ============================================================================
function _save_log($msg) {
    $logFile = __DIR__ . '/uploads/agencia_error.log';
    $dir = dirname($logFile);
    if (!is_dir($dir)) @mkdir($dir, 0755, true);
    @file_put_contents($logFile, date('Y-m-d H:i:s') . ' [save] ' . $msg . "\n", FILE_APPEND);
}

function _save_error_handler($errno, $errstr, $errfile, $errline) {
    if (!(error_reporting() & $errno)) return false;
    _save_log($errstr . ' in ' . $errfile . ':' . $errline);
    while (ob_get_level() > 0) ob_end_clean();
    http_response_code(500);
    if (!headers_sent()) header('Content-Type: application/json; charset=utf-8');
    echo json_encode(array('error'=>true,'php_error'=>true,'message'=>$errstr,'file'=>basename($errfile),'line'=>$errline), JSON_UNESCAPED_UNICODE);
    exit;
}
set_error_handler('_save_error_handler');

function _save_exception_handler($e) {
    _save_log('EXCEPTION: ' . $e->getMessage());
    while (ob_get_level() > 0) ob_end_clean();
    http_response_code(500);
    if (!headers_sent()) header('Content-Type: application/json; charset=utf-8');
    echo json_encode(array('error'=>true,'php_exception'=>true,'message'=>$e->getMessage()), JSON_UNESCAPED_UNICODE);
    exit;
}
set_exception_handler('_save_exception_handler');

ob_start();

function _save_shutdown_handler() {
    $error = error_get_last();
    if ($error === null) return;
    $fatalTypes = array(E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_USER_ERROR);
    if (!in_array($error['type'], $fatalTypes)) return;
    _save_log('FATAL: ' . $error['message']);
    while (ob_get_level() > 0) ob_end_clean();
    http_response_code(500);
    if (!headers_sent()) header('Content-Type: application/json; charset=utf-8');
    echo json_encode(array('error'=>true,'php_fatal'=>true,'message'=>'Error fatal: '.$error['message']), JSON_UNESCAPED_UNICODE);
    exit;
}
register_shutdown_function('_save_shutdown_handler');

// ============================================================================
// CORS headers
// ============================================================================
header('Content-Type: application/json; charset=utf-8', true);
// v1.3.19: CORS configurable
$secFile = __DIR__ . '/includes/security.php';
if (file_exists($secFile)) { require_once $secFile; }
// v1.3.21: function_exists guard previene Fatal si security.php no cargo
if (function_exists('nexo_set_cors_headers')) { nexo_set_cors_headers(); }
else { header('Access-Control-Allow-Origin: *'); header('Access-Control-Allow-Methods: GET, POST, OPTIONS'); header('Access-Control-Allow-Headers: Content-Type'); }

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    ob_end_flush();
    exit;
}

// ============================================================================
// Config
// ============================================================================
define('SAVE_DIR', __DIR__ . '/uploads/agencia_externa/');

// ============================================================================
// Response helper
// ============================================================================
function jsonResponse($data, $code = 200) {
    while (ob_get_level() > 0) ob_end_clean();
    ob_start();
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8', true);
    header('X-Content-Type-Options: nosniff', true);
    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    header('Content-Length: ' . strlen($json));
    echo $json;
    ob_end_flush();
    exit;
}

function jsonError($msg, $code = 400) {
    jsonResponse(array('error' => $msg, 'success' => false), $code);
}

// ============================================================================
// v1.3.28: PHP-side periodo parser (mirrors JS parseUltimoPagoToMonthKey)
// Used for double validation of pagos records on save
// ============================================================================
function _parsePeriodoToMonthKey($periodo) {
    if ($periodo === null || $periodo === '') return null;
    $s = trim(strval($periodo));

    // 1) YYYY-MM
    if (preg_match('/^\d{4}-\d{2}$/', $s)) return $s;

    // 2) YYYY/MM
    if (preg_match('/^(\d{4})\/(\d{2})$/', $s, $m)) return $m[1] . '-' . $m[2];

    // 3) MM-YYYY or MM/YYYY
    if (preg_match('/^(\d{1,2})[-\/](\d{4})$/', $s, $m)) {
        $mn = intval($m[1]); $yr = intval($m[2]);
        if ($mn >= 1 && $mn <= 12 && $yr >= 2000 && $yr <= 2100) {
            return $yr . '-' . str_pad($mn, 2, '0', STR_PAD_LEFT);
        }
    }

    // 4) YYYY-MM-DD -> YYYY-MM
    if (preg_match('/^(\d{4})-(\d{1,2})-(\d{1,2})$/', $s, $m)) {
        $yr = intval($m[1]); $mn = intval($m[2]); $dy = intval($m[3]);
        if ($yr >= 2000 && $yr <= 2100 && $mn >= 1 && $mn <= 12 && $dy >= 1 && $dy <= 31) {
            return $yr . '-' . str_pad($mn, 2, '0', STR_PAD_LEFT);
        }
    }

    // 5) YYYY/MM/DD -> YYYY-MM
    if (preg_match('/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/', $s, $m)) {
        $yr = intval($m[1]); $mn = intval($m[2]); $dy = intval($m[3]);
        if ($yr >= 2000 && $yr <= 2100 && $mn >= 1 && $mn <= 12 && $dy >= 1 && $dy <= 31) {
            return $yr . '-' . str_pad($mn, 2, '0', STR_PAD_LEFT);
        }
    }

    // 6) DD/MM/YYYY or DD-MM-YYYY -> YYYY-MM
    if (preg_match('/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/', $s, $m)) {
        $d = intval($m[1]); $mn = intval($m[2]); $yr = intval($m[3]);
        if ($yr >= 2000 && $yr <= 2100 && $mn >= 1 && $mn <= 12 && $d >= 1 && $d <= 31) {
            return $yr . '-' . str_pad($mn, 2, '0', STR_PAD_LEFT);
        }
    }

    // 7) MMM-YY (e.g. "May-26") -> YYYY-MM
    $meses = array('ene'=>1,'feb'=>2,'mar'=>3,'abr'=>4,'may'=>5,'jun'=>6,
                   'jul'=>7,'ago'=>8,'sep'=>9,'oct'=>10,'nov'=>11,'dic'=>12,
                   'jan'=>1,'apr'=>4,'aug'=>8,'dec'=>12);
    if (preg_match('/^([a-zA-Z]{3,})-(\d{2})$/', $s, $m)) {
        $key = strtolower($m[1]);
        if (isset($meses[$key])) {
            $yr = 2000 + intval($m[2]);
            return $yr . '-' . str_pad($meses[$key], 2, '0', STR_PAD_LEFT);
        }
    }

    // 8) YY-MM (e.g. "26-05") -> YYYY-MM
    if (preg_match('/^(\d{2})-(\d{1,2})$/', $s, $m)) {
        $yr = 2000 + intval($m[1]); $mn = intval($m[2]);
        if ($mn >= 1 && $mn <= 12) {
            return $yr . '-' . str_pad($mn, 2, '0', STR_PAD_LEFT);
        }
    }

    // 9) MMM-YYYY (e.g. "May-2026")
    if (preg_match('/^([a-zA-Z]{3,})-(\d{4})$/', $s, $m)) {
        $key = strtolower($m[1]);
        if (isset($meses[$key])) {
            $yr = intval($m[2]);
            if ($yr >= 2000 && $yr <= 2100) {
                return $yr . '-' . str_pad($meses[$key], 2, '0', STR_PAD_LEFT);
            }
        }
    }

    // 10) Space-separated: "Mayo 2026" or "15 May 2026"
    $parts = preg_split('/\s+/', $s);
    if (count($parts) === 2) {
        $key = strtolower($parts[0]);
        if (isset($meses[$key])) {
            $yr = intval($parts[1]);
            if ($yr >= 2000 && $yr <= 2100) {
                return $yr . '-' . str_pad($meses[$key], 2, '0', STR_PAD_LEFT);
            }
        }
    } elseif (count($parts) === 3) {
        $key = strtolower($parts[1]);
        if (isset($meses[$key])) {
            $yr = intval($parts[2]);
            if ($yr >= 2000 && $yr <= 2100) {
                return $yr . '-' . str_pad($meses[$key], 2, '0', STR_PAD_LEFT);
            }
        }
    }

    return null;
}

// ============================================================================
// Action router
// ============================================================================
$action = isset($_GET['action']) ? $_GET['action'] : '';

switch ($action) {

    // ---- ping: minimal test ----
    case 'ping':
        jsonResponse(array(
            'alive' => true,
            'php' => phpversion(),
            'endpoint' => 'save_agencia.php',
            'method' => 'JSON POST',
            'time' => date('Y-m-d H:i:s')
        ));
        break;

    // ---- list_months: reuse same logic ----
    case 'list_months':
        if (!is_dir(SAVE_DIR)) {
            @mkdir(SAVE_DIR, 0755, true);
        }
        $files = glob(SAVE_DIR . '*.json');
        $months = array();
        if ($files) {
            foreach ($files as $filepath) {
                $filename = basename($filepath);
                $baseName = pathinfo($filename, PATHINFO_FILENAME);
                if (!preg_match('/^\d{4}-\d{2}$/', $baseName)) continue;

                $jsonData = @json_decode(@file_get_contents($filepath), true);
                $clientCount = is_array($jsonData) ? count($jsonData) : 0;
                $xlsxPath = SAVE_DIR . $baseName . '.xlsx';
                $fileSize = file_exists($xlsxPath) ? @filesize($xlsxPath) : 0;
                $uploadDate = file_exists($xlsxPath) ? date('Y-m-d H:i:s', @filemtime($xlsxPath)) :
                              (file_exists($filepath) ? date('Y-m-d H:i:s', @filemtime($filepath)) : 'desconocido');

                $months[] = array(
                    'month' => $baseName,
                    'label' => monthLabelSave($baseName),
                    'clientCount' => $clientCount,
                    'hasData' => $clientCount,
                    'filesize' => $fileSize,
                    'uploadDate' => $uploadDate,
                    'dataSize' => file_exists($filepath) ? @filesize($filepath) : 0
                );
            }
        }
        jsonResponse(array('success' => true, 'months' => $months, 'total' => count($months)));
        break;

    // ---- get_data: read JSON ----
    case 'get_data':
        $month = isset($_GET['month']) ? $_GET['month'] : '';
        if ($month === '' || !preg_match('/^\d{4}-\d{2}$/', $month)) {
            jsonError('Parametro "month" requerido en formato YYYY-MM.');
        }
        $jsonFile = SAVE_DIR . $month . '.json';
        if (!file_exists($jsonFile)) {
            jsonError('No hay datos para ' . $month . '.', 404);
        }
        $content = @file_get_contents($jsonFile);
        if ($content === false) {
            jsonError('Error al leer datos de ' . $month . '.', 500);
        }
        $data = @json_decode($content, true);
        if (!is_array($data)) {
            jsonError('Datos corruptos para ' . $month . '.', 500);
        }
        jsonResponse(array('success' => true, 'month' => $month, 'data' => $data, 'total' => count($data)));
        break;

    // ---- save: receive parsed JSON data from client ----
    case 'save':
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            jsonError('Metodo no permitido. Use POST.', 405);
        }

        // Read JSON body
        $rawBody = file_get_contents('php://input');
        if (empty($rawBody)) {
            jsonError('No se recibieron datos. Envía JSON en el body del POST.');
        }

        $input = @json_decode($rawBody, true);
        if (!is_array($input)) {
            jsonError('El body no es JSON valido. Error: ' . json_last_error_msg());
        }

        $month = isset($input['month']) ? trim($input['month']) : '';
        if ($month === '' || !preg_match('/^\d{4}-\d{2}$/', $month)) {
            jsonError('Parametro "month" requerido en formato YYYY-MM. Recibido: ' . $month);
        }

        $data = isset($input['data']) ? $input['data'] : null;
        if (!is_array($data) || count($data) === 0) {
            jsonError('No hay datos de clientes para guardar. "data" debe ser un array no vacio.');
        }

        // Ensure directory
        if (!is_dir(SAVE_DIR)) {
            if (!@mkdir(SAVE_DIR, 0755, true)) {
                jsonError('No se pudo crear el directorio de almacenamiento. Verifica permisos.', 500);
            }
        }

        // Save JSON
        $jsonFile = SAVE_DIR . $month . '.json';
        $jsonContent = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
        if ($jsonContent === false) {
            jsonError('Error al codificar datos JSON.', 500);
        }

        $bytesWritten = @file_put_contents($jsonFile, $jsonContent);
        if ($bytesWritten === false) {
            jsonError('Error al guardar archivo JSON. Verifica permisos de escritura en el servidor.', 500);
        }

        _save_log('Saved ' . count($data) . ' clients for ' . $month . ' (' . $bytesWritten . ' bytes)');

        // v1.3.30: Validate zone extraction from contratos (doble validacion)
        $zoneMap = array('9'=>'Agua Clara / Puerto Santander', '18'=>'San Gerardo', '14'=>'Astilleros', '22'=>'Sardinata');
        $zoneStats = array();
        $saldoStats = array('total' => 0, 'numeric' => 0, 'string' => 0, 'zero' => 0, 'sampleStrings' => array());
        foreach ($data as $idx => $rec) {
            // v1.3.30: Validate and normalize saldo to numeric
            $saldoRaw = isset($rec['saldo']) ? $rec['saldo'] : '';
            $saldoNum = 0;
            if (is_numeric($saldoRaw)) {
                $saldoNum = intval($saldoRaw);
                $saldoStats['numeric']++;
            } elseif (is_string($saldoRaw) && $saldoRaw !== '') {
                $saldoStats['string']++;
                // Try to parse: remove currency symbols, parse number
                $clean = preg_replace('/[^0-9.,\-]/', '', strval($saldoRaw));
                $clean = str_replace(',', '', $clean);
                $parsed = floatval($clean);
                if ($parsed > 0) {
                    $saldoNum = intval(round($parsed));
                    // Normalize the record
                    $data[$idx]['saldo'] = $saldoNum;
                } else {
                    $data[$idx]['saldo'] = 0;
                }
                // Collect samples
                if (count($saldoStats['sampleStrings']) < 5) {
                    $saldoStats['sampleStrings'][] = array('raw' => $saldoRaw, 'parsed' => $saldoNum);
                }
            } else {
                $saldoStats['zero']++;
                $data[$idx]['saldo'] = 0;
            }
            $saldoStats['total']++;

            $contrato = isset($rec['contrato']) ? trim(strval($rec['contrato'])) : '';
            $zonaName = 'Sin Zona';
            if ($contrato !== '') {
                $dashPos = strrpos($contrato, '-');
                if ($dashPos !== false) {
                    $digit = trim(substr($contrato, $dashPos + 1));
                    if (isset($zoneMap[$digit])) {
                        $zonaName = $zoneMap[$digit];
                    }
                }
            }
            if (!isset($zoneStats[$zonaName])) $zoneStats[$zonaName] = 0;
            $zoneStats[$zonaName]++;
        }
        // Re-save with normalized saldos
        $jsonContent = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
        @file_put_contents($jsonFile, $jsonContent);
        _save_log('Zone distribution for ' . $month . ': ' . json_encode($zoneStats));
        _save_log('Saldo validation for ' . $month . ': numeric=' . $saldoStats['numeric'] . ' string=' . $saldoStats['string'] . ' zero=' . $saldoStats['zero'] . ' total=' . $saldoStats['total']);
        if (count($saldoStats['sampleStrings']) > 0) {
            _save_log('Saldo string samples: ' . json_encode($saldoStats['sampleStrings']));
        }

        jsonResponse(array(
            'success' => true,
            'month' => $month,
            'totalRows' => isset($input['totalRows']) ? (int)$input['totalRows'] : count($data),
            'installedRows' => isset($input['installedRows']) ? (int)$input['installedRows'] : count($data),
            'dataFile' => $month . '.json',
            'bytesWritten' => $bytesWritten,
            'method' => 'client-side-parse',
            'zoneValidation' => $zoneStats,
            'saldoValidation' => $saldoStats
        ));
        break;

    // ---- save_pagos: receive pagos data from client (v1.3.25, v1.3.28) ----
    case 'save_pagos':
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            jsonError('Metodo no permitido. Use POST.', 405);
        }
        $rawBody = file_get_contents('php://input');
        if (empty($rawBody)) {
            jsonError('No se recibieron datos de pagos.');
        }
        $input = @json_decode($rawBody, true);
        if (!is_array($input)) {
            jsonError('El body no es JSON valido.');
        }
        $month = isset($input['month']) ? trim($input['month']) : '';
        if ($month === '' || !preg_match('/^\d{4}-\d{2}$/', $month)) {
            jsonError('Parametro "month" requerido en formato YYYY-MM.');
        }

        // v1.3.28: DOBLE VALIDACION PHP — Validate periodo format in records
        $records = isset($input['records']) ? $input['records'] : null;
        $periodStats = array('total' => 0, 'valid' => 0, 'invalid' => 0, 'samples' => array());
        if (is_array($records) && count($records) > 0) {
            $periodStats['total'] = count($records);
            foreach ($records as $idx => $rec) {
                $periodo = isset($rec['periodo']) ? trim(strval($rec['periodo'])) : '';
                $parsedMonth = _parsePeriodoToMonthKey($periodo);
                if ($parsedMonth !== null) {
                    $periodStats['valid']++;
                    // Mark the record with parsed month for JS consumption
                    $input['records'][$idx]['_parsedMonth'] = $parsedMonth;
                } else {
                    $periodStats['invalid']++;
                    if (count($periodStats['samples']) < 5 && $periodo !== '') {
                        $periodStats['samples'][] = $periodo;
                    }
                }
            }
            _save_log('Pagos periodo validation for ' . $month . ': valid=' . $periodStats['valid'] . ' invalid=' . $periodStats['invalid'] . ' total=' . $periodStats['total']);
            if (count($periodStats['samples']) > 0) {
                _save_log('Unparseable periodo samples: ' . implode(', ', $periodStats['samples']));
            }
        }

        if (!is_dir(SAVE_DIR)) {
            @mkdir(SAVE_DIR, 0755, true);
        }
        $pagosFile = SAVE_DIR . $month . '_pagos.json';
        $jsonContent = json_encode($input, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
        $bytesWritten = @file_put_contents($pagosFile, $jsonContent);
        if ($bytesWritten === false) {
            jsonError('Error al guardar pagos. Verifica permisos.', 500);
        }
        _save_log('Saved pagos for ' . $month . ' (' . $bytesWritten . ' bytes)');
        jsonResponse(array(
            'success' => true,
            'month' => $month,
            'importeTotal' => isset($input['importeTotal']) ? $input['importeTotal'] : 0,
            'totalFacturas' => isset($input['totalFacturas']) ? $input['totalFacturas'] : 0,
            'totalRegistros' => isset($input['totalRegistros']) ? $input['totalRegistros'] : 0,
            'bytesWritten' => $bytesWritten,
            'periodValidation' => $periodStats
        ));
        break;

    // ---- get_pagos: read pagos data (v1.3.25) ----
    case 'get_pagos':
        $month = isset($_GET['month']) ? $_GET['month'] : '';
        if ($month === '' || !preg_match('/^\d{4}-\d{2}$/', $month)) {
            jsonError('Parametro "month" requerido en formato YYYY-MM.');
        }
        $pagosFile = SAVE_DIR . $month . '_pagos.json';
        if (!file_exists($pagosFile)) {
            jsonError('No hay datos de pagos para ' . $month . '.', 404);
        }
        $content = @file_get_contents($pagosFile);
        if ($content === false) {
            jsonError('Error al leer pagos de ' . $month . '.', 500);
        }
        $data = @json_decode($content, true);
        if (!is_array($data)) {
            jsonError('Datos de pagos corruptos para ' . $month . '.', 500);
        }
        jsonResponse(array('success' => true, 'month' => $month, 'data' => $data));
        break;

    // ---- delete_month ----
    case 'delete_month':
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            jsonError('Metodo no permitido.', 405);
        }
        $month = isset($_POST['month']) ? $_POST['month'] : (isset($_GET['month']) ? $_GET['month'] : '');
        if ($month === '' || !preg_match('/^\d{4}-\d{2}$/', $month)) {
            jsonError('Parametro "month" requerido.');
        }
        $jsonFile = SAVE_DIR . $month . '.json';
        $xlsxFile = SAVE_DIR . $month . '.xlsx';
        $deleted = array();
        if (file_exists($jsonFile)) { @unlink($jsonFile); $deleted[] = 'json'; }
        if (file_exists($xlsxFile)) { @unlink($xlsxFile); $deleted[] = 'xlsx'; }
        jsonResponse(array('success'=>true,'month'=>$month,'deleted'=>$deleted,'message'=>'Mes eliminado correctamente.'));
        break;

    default:
        jsonResponse(array(
            'alive' => true,
            'endpoint' => 'save_agencia.php',
            'php' => phpversion(),
            'actions' => array('ping','list_months','get_data','save','save_pagos','get_pagos','delete_month'),
            'note' => 'Este endpoint recibe JSON POST (datos ya parseados del xlsx en el navegador).'
        ));
        break;
}

function monthLabelSave($month) {
    $parts = explode('-', $month);
    $year = (int)$parts[0];
    $mon = (int)$parts[1];
    $names = array(1=>'Enero',2=>'Febrero',3=>'Marzo',4=>'Abril',5=>'Mayo',6=>'Junio',
                   7=>'Julio',8=>'Agosto',9=>'Septiembre',10=>'Octubre',11=>'Noviembre',12=>'Diciembre');
    return (isset($names[$mon]) ? $names[$mon] : $month) . ' ' . $year;
}
