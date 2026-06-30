<?php
/**
 * upload_agencia.php — v3.6
 * Handles file upload, storage, listing, and data retrieval for Agencia Externa.
 *
 * v3.6: CORS configurable via config.php, PHP 5.4 compat fix (??),
 *        reemplazo bubble sort por usort(), version unificada v1.3.19
 *
 * v3.5 Changes (DEFINITIVE Content-Type fix):
 *   - CRITICAL: jsonResponse() now cleans ALL output buffer levels, starts fresh,
 *     and forces Content-Type with header('Content-Type: ...', true) to REPLACE
 *     any earlier header. Adds X-Content-Type-Options: nosniff and Content-Length.
 *   - CRITICAL: Added header('Content-Type: application/json; charset=utf-8', true)
 *     with replace=true right after the initial header to prevent Apache/server
 *     from overwriting it with text/html.
 *   - NEW: action=ping endpoint — minimal test with zero dependencies to
 *     verify PHP is executing independently.
 *   - NEW: action=read_log endpoint — read server-side error log.
 *   - NEW: _log_error() function — logs all errors to uploads/agencia_error.log.
 *   - NEW: Error/exception/shutdown handlers now also call _log_error().
 *   - FIX: Removed ALL php_value from .htaccess (causes Apache 500 on CGI/FPM).
 *
 * v3.4 Changes (retained):
 *   - register_shutdown_function() catches FATAL PHP errors.
 *   - Boost memory_limit to 512M and max_execution_time to 300s during upload.
 *   - Check post_max_size before processing.
 *   - Improved error handler to also catch E_RECOVERABLE_ERROR.
 *
 * v3.2 Changes (retained):
 *   - FIX Bug 1-5: ultimoPago/Obs/trim/list_months/get_data fixes.
 *
 * v3.0 Changes (retained):
 *   - Ultra-robust error suppression (display_errors=0 BEFORE ob_start)
 *   - Custom error/exception handler -> always returns JSON, never HTML
 *   - Dynamic column detection by header names (not hardcoded indices)
 *   - Flexible status matching (I, i, Instalado, INSTALADO, "I ", etc.)
 *   - Auto-detect data start row (skip header rows intelligently)
 *   - Debug info in responses for troubleshooting
 *   - Doble validacion: server-side + client-side compatibility
 *
 * Endpoints (via GET parameter "action"):
 *   ping           (GET)  - Minimal PHP execution test (zero dependencies)
 *   read_log       (GET)  - Read server-side error log
 *   list_months   (GET)  - List uploaded months with metadata
 *   upload        (POST) - Upload and parse an XLSX file
 *   get_data      (GET)  - Retrieve parsed JSON data for a month
 *   delete_month  (POST) - Delete files for a given month
 *   debug_info    (GET)  - Return server environment info (for troubleshooting)
 *   diagnostico   (GET)  - Full diagnostic check (ROYALNET/WINBOX style)
 *
 * Compatible with PHP 5.4+, PHP 7.x, PHP 8.x
 */

// ============================================================================
// STEP 0: CRITICAL — Suppress ALL PHP error output BEFORE anything else
// This prevents HTML error leaks like "<br /><b>Warning</b>..." that break JSON
// ============================================================================
@ini_set('display_errors', '0');
@ini_set('display_startup_errors', '0');
@error_reporting(E_ALL & ~E_NOTICE & ~E_DEPRECATED & ~E_STRICT);

// ============================================================================
// STEP 1: Custom error handler — convert ANY PHP error to JSON response
// Uses regular function (not closure) for max PHP 5.3 compat
// ============================================================================
function _log_error($msg) {
    $logFile = __DIR__ . '/uploads/agencia_error.log';
    $dir = dirname($logFile);
    if (!is_dir($dir)) @mkdir($dir, 0755, true);
    @file_put_contents($logFile, date('Y-m-d H:i:s') . ' | ' . $msg . "\n", FILE_APPEND);
}

function _agencia_error_handler($errno, $errstr, $errfile, $errline) {
    // v3.3 CRITICAL FIX: Respect @ suppression operator.
    // When @ is used (e.g., @filesize()), PHP sets error_reporting() to 0.
    // If the error was suppressed, do NOT treat it as fatal — just return.
    // This prevents @filesize() on missing files from returning HTTP 500.
    if (!(error_reporting() & $errno)) {
        return false; // Error was suppressed with @, let PHP handle it silently
    }
    // v3.5: Log error to file
    _log_error($errstr . ' in ' . $errfile . ':' . $errline);
    // For non-suppressed errors: clean any output buffer and return JSON
    while (ob_get_level() > 0) ob_end_clean();
    http_response_code(500);
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
    }
    echo json_encode(array(
        'error' => true,
        'php_error' => true,
        'message' => $errstr,
        'file' => basename($errfile),
        'line' => $errline
    ), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
set_error_handler('_agencia_error_handler');

function _agencia_exception_handler($e) {
    _log_error('EXCEPTION: ' . $e->getMessage() . ' in ' . $e->getFile() . ':' . $e->getLine());
    while (ob_get_level() > 0) ob_end_clean();
    http_response_code(500);
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
    }
    echo json_encode(array(
        'error' => true,
        'php_exception' => true,
        'message' => $e->getMessage(),
        'file' => basename($e->getFile()),
        'line' => $e->getLine()
    ), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
set_exception_handler('_agencia_exception_handler');

// ============================================================================
// STEP 2: Output buffering — extra safety layer
// ============================================================================
ob_start();

// ============================================================================
// STEP 2.5: CRITICAL FIX v3.4 — Shutdown function
// Catches FATAL errors that set_error_handler CANNOT catch:
//   E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR
// Common causes: memory exhaustion during xlsx parsing, max execution time,
// undefined functions, class not found at runtime.
// Without this, PHP outputs its default HTML error page, breaking JSON.
// ============================================================================
function _agencia_shutdown_handler() {
    $error = error_get_last();
    if ($error === null) return;
    $fatalTypes = array(E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_USER_ERROR);
    if (!in_array($error['type'], $fatalTypes)) return;
    // v3.5: Log fatal error
    _log_error('FATAL: ' . $error['message'] . ' in ' . $error['file'] . ':' . $error['line']);
    while (ob_get_level() > 0) ob_end_clean();
    http_response_code(500);
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
    }
    echo json_encode(array(
        'error' => true,
        'php_fatal' => true,
        'message' => 'Error fatal de PHP: ' . $error['message'],
        'file' => basename($error['file']),
        'line' => $error['line'],
        'type' => $error['type']
    ), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
register_shutdown_function('_agencia_shutdown_handler');

// ============================================================================
// Configuration
// ============================================================================
define('UPLOAD_DIR', __DIR__ . '/uploads/agencia_externa/');
define('MAX_FILE_SIZE', 50 * 1024 * 1024); // 50 MB
define('STATUS_FILTER', 'I');

// Expected column names (used for dynamic detection)
// The parser will look for these names in the header row
// v3.2: Aliases expanded to match real-world xlsx headers like
// "UltimoPago" (no underscore) and "Obs." (with trailing period)
$EXPECTED_COLUMNS = array(
    // contrato column - try multiple common names
    'contrato'   => array('contrato', 'no_contrato', 'numero_contrato', 'num_contrato', 'no contrato', 'nro contrato', 'nro_contrato', 'contract'),
    // nombre column
    'nombre'     => array('nombre', 'nombre_cliente', 'cliente', 'nombre del cliente', 'razon_social', 'name', 'razon social'),
    // direccion column
    'direccion'  => array('direccion', 'direccion_instalacion', 'direccion de instalacion', 'dir_instalacion', 'address', 'direccion instalacion'),
    // barrio column
    'barrio'     => array('barrio', 'zona', 'sector', 'neighborhood', 'colonia', 'brr_barrio'),
    // status column
    'status'     => array('status', 'estado', 'estado_cliente', 'estadocliente', 'situacion', 'condicion'),
    // periodo column
    'periodo'    => array('periodo', 'per_pagado', 'periodo_pagado', 'per. pagado', 'mes', 'period'),
    // distribuidor column
    'distribuidor' => array('distribuidor', 'vendedor', 'asesor', 'cobrador', 'distributor'),
    // paquete column
    'paquete'    => array('paquete', 'plan', 'paquete_actual', 'plan_actual', 'producto', 'service_plan'),
    // obs column — v3.2: added 'obs ' (header "Obs." normalizes to "obs " after dot→space)
    'obs'        => array('obs', 'obs ', 'observacion', 'observaciones', 'notas', 'comentario', 'comments'),
    // ultimoPago column — v3.2: added 'ultimopago' (header "UltimoPago" normalizes to "ultimopago")
    'ultimoPago' => array('ultimo_pago', 'ultimopago', 'ult_pago', 'ultimo_pago_fecha', 'fecha_ultimo_pago', 'ult. pago', 'fec_ult_pago', 'last_payment'),
    // telefono column
    'telefono'   => array('telefono', 'tel', 'celular', 'phone', 'telefono_cel'),
    // marquilla column
    'marquilla'  => array('marquilla', 'mac', 'mac_address', 'serial', 'etiqueta', 'tag'),
    // equipo column
    'equipo'     => array('equipo', 'modelo', 'device', 'tipo_equipo', 'marca'),
    // cedula column
    'cedula'     => array('cedula', 'documento', 'identificacion', 'nit', 'cc', 'rut', 'id_cliente'),
    // saldo column
    'saldo'      => array('saldo', 'saldo_total', 'valor_saldo', 'deuda', 'balance', 'saldo_abonado', 'valor')
);

// ============================================================================
// CORS and JSON headers
// ============================================================================
header('Content-Type: application/json; charset=utf-8', true);
header('Content-Type: application/json; charset=utf-8', true); // v3.5: replace=true — prevent server override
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
// Helper functions (PHP 5.4+ compatible — no type hints, no ??)
// ============================================================================

/**
 * Safe array access
 */
function nv($arr, $key, $default = '') {
    return isset($arr[$key]) ? $arr[$key] : $default;
}

/**
 * v3.5: Send a JSON response and exit. Bulletproof Content-Type forcing.
 */
function jsonResponse($data, $statusCode = 200) {
    while (ob_get_level() > 0) ob_end_clean();
    ob_start();
    http_response_code($statusCode);
    header('Content-Type: application/json; charset=utf-8', true);
    header('X-Content-Type-Options: nosniff', true);
    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    header('Content-Length: ' . strlen($json));
    echo $json;
    ob_end_flush();
    exit;
}

/**
 * Send an error JSON response and exit.
 */
function jsonError($message, $statusCode = 400) {
    jsonResponse(array('error' => $message, 'success' => false), $statusCode);
}

/**
 * Ensure the upload directory exists.
 */
function ensureUploadDir() {
    if (!is_dir(UPLOAD_DIR)) {
        if (!@mkdir(UPLOAD_DIR, 0755, true)) {
            jsonError('No se pudo crear el directorio de uploads. Verifica los permisos del servidor.');
        }
    }
}

/**
 * Validate a month string in "YYYY-MM" format.
 */
function validateMonth($month) {
    if ($month === null || $month === '') {
        jsonError('El parametro "month" es obligatorio.');
    }
    if (!preg_match('/^\d{4}-\d{2}$/', $month)) {
        jsonError('Formato de mes invalido. Use "YYYY-MM".');
    }
    $parts = explode('-', $month);
    $year  = (int)$parts[0];
    $mon   = (int)$parts[1];
    if ($mon < 1 || $mon > 12) {
        jsonError('Mes invalido. Debe estar entre 01 y 12.');
    }
    if ($year < 2000 || $year > 2100) {
        jsonError('Ano invalido. Debe estar entre 2000 y 2100.');
    }
    return $month;
}

/**
 * Build a human-readable label from "YYYY-MM".
 */
function monthLabel($month) {
    $parts = explode('-', $month);
    $year  = (int)$parts[0];
    $mon   = (int)$parts[1];
    $monthNames = array(
        1  => 'Enero',    2  => 'Febrero',  3  => 'Marzo',
        4  => 'Abril',    5  => 'Mayo',      6  => 'Junio',
        7  => 'Julio',    8  => 'Agosto',    9  => 'Septiembre',
        10 => 'Octubre',  11 => 'Noviembre', 12 => 'Diciembre',
    );
    $name = isset($monthNames[$mon]) ? $monthNames[$mon] : $month;
    return $name . ' ' . $year;
}

/**
 * Normalize a string for comparison: lowercase, trim, remove accents, remove extra spaces.
 * v3.2: Added final trim() to remove trailing/leading spaces created by
 * punctuation replacements (e.g., "Obs." → "obs." → "obs " → trim → "obs").
 */
function normalizeStr($str) {
    $str = trim((string)$str);
    $str = strtolower($str);
    // Remove accents
    $map = array(
        'á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u',
        'à' => 'a', 'è' => 'e', 'ì' => 'i', 'ò' => 'o', 'ù' => 'u',
        'ä' => 'a', 'ë' => 'e', 'ï' => 'i', 'ö' => 'o', 'ü' => 'u',
        'ñ' => 'n', 'ç' => 'c',
    );
    $str = strtr($str, $map);
    // Remove underscores, dots, extra spaces — replace with space
    $str = str_replace(array('_', '.', '  '), array(' ', ' ', ' '), $str);
    // v3.2 BUG FIX: Final trim to remove leading/trailing whitespace
    // caused by punctuation replacements (e.g., "Obs." → "obs " → trim → "obs")
    $str = trim($str);
    return $str;
}

/**
 * Parse an XLSX file using ZipArchive + SimpleXML.
 * Returns array with 'rows' (2D array) and 'debug' info.
 */
function parseXlsx($filepath) {
    $debug = array(
        'filepath' => basename($filepath),
        'fileSize' => @filesize($filepath),
        'steps' => array()
    );

    if (!class_exists('ZipArchive')) {
        $debug['steps'][] = 'FAIL: ZipArchive class not available';
        return array('rows' => false, 'debug' => $debug);
    }

    $zip = new ZipArchive();
    $openResult = $zip->open($filepath);
    if ($openResult !== true) {
        $debug['steps'][] = 'FAIL: ZipArchive open returned code ' . $openResult;
        return array('rows' => false, 'debug' => $debug);
    }
    $debug['steps'][] = 'ZIP opened successfully';

    // ---- Read shared strings ----
    $sharedStrings = array();
    $ssXml = $zip->getFromName('xl/sharedStrings.xml');
    if ($ssXml !== false) {
        $debug['steps'][] = 'sharedStrings.xml found, size=' . strlen($ssXml);
        libxml_use_internal_errors(true);
        $ssDoc = @new SimpleXMLElement($ssXml);
        if ($ssDoc !== false) {
            $ssDoc->registerXPathNamespace('s', 'http://schemas.openxmlformats.org/spreadsheetml/2006/main');

            // Try standard <si><t> elements
            $strings = $ssDoc->xpath('//s:si/s:t');
            if ($strings) {
                foreach ($strings as $s) {
                    $sharedStrings[] = (string)$s;
                }
            }
            $debug['steps'][] = 'Shared strings loaded: ' . count($sharedStrings);

            // Handle rich text <si><r><t>
            $siNodes = $ssDoc->xpath('//s:si');
            if ($siNodes) {
                foreach ($siNodes as $idx => $si) {
                    $rNodes = $si->xpath('s:r/s:t');
                    if ($rNodes && count($rNodes) > 1) {
                        $richText = '';
                        foreach ($rNodes as $rt) {
                            $richText .= (string)$rt;
                        }
                        $sharedStrings[$idx] = $richText;
                    }
                }
            }
        }
        libxml_clear_errors();
    } else {
        $debug['steps'][] = 'No sharedStrings.xml (no text cells)';
    }

    // ---- Read sheet1 ----
    $sheetXml = $zip->getFromName('xl/worksheets/sheet1.xml');
    if ($sheetXml === false) {
        $debug['steps'][] = 'FAIL: sheet1.xml not found in xlsx';
        $zip->close();
        return array('rows' => false, 'debug' => $debug);
    }
    $debug['steps'][] = 'sheet1.xml found, size=' . strlen($sheetXml);

    libxml_use_internal_errors(true);
    $doc = @new SimpleXMLElement($sheetXml);
    if ($doc === false) {
        $libErrors = libxml_get_errors();
        $errStr = '';
        foreach ($libErrors as $le) {
            $errStr .= $le->message . '; ';
        }
        $debug['steps'][] = 'FAIL: SimpleXML parse error: ' . $errStr;
        libxml_clear_errors();
        $zip->close();
        return array('rows' => false, 'debug' => $debug);
    }
    $doc->registerXPathNamespace('s', 'http://schemas.openxmlformats.org/spreadsheetml/2006/main');

    $rows = array();
    $sheetData = $doc->xpath('//s:sheetData/s:row');
    if ($sheetData) {
        foreach ($sheetData as $row) {
            $rowData = array();
            $cells = $row->xpath('s:c');
            if ($cells) {
            foreach ($cells as $cell) {
                $ref = (string)$cell['r'];
                preg_match('/^([A-Z]+)/', $ref, $m);
                $colLetter = isset($m[1]) ? $m[1] : '';

                // Convert column letter to 0-based index
                $colIdx = 0;
                $len = strlen($colLetter);
                for ($i = 0; $i < $len; $i++) {
                    $colIdx = $colIdx * 26 + (ord($colLetter[$i]) - ord('A') + 1);
                }
                $colIdx -= 1;

                $cellType = (string)$cell['t'];
                $valueEl  = $cell->xpath('s:v');
                $value    = ($valueEl !== false && count($valueEl) > 0) ? (string)$valueEl[0] : '';

                // Resolve shared string references
                if ($cellType === 's') {
                    $intVal = (int)$value;
                    $value  = isset($sharedStrings[$intVal]) ? $sharedStrings[$intVal] : $value;
                }

                // Pad sparse columns
                while (count($rowData) < $colIdx) {
                    $rowData[] = '';
                }
                $rowData[$colIdx] = $value;
            }
            } // end if ($cells)
            $rows[] = $rowData;
        }
    }

    libxml_clear_errors();
    $zip->close();

    $debug['steps'][] = 'Total rows parsed: ' . count($rows);
    if (count($rows) > 0) {
        $debug['steps'][] = 'First row has ' . count($rows[0]) . ' columns';
        $debug['steps'][] = 'First row sample: ' . substr(json_encode($rows[0]), 0, 300);
    }
    if (count($rows) > 1) {
        $debug['steps'][] = 'Second row sample: ' . substr(json_encode($rows[1]), 0, 300);
    }
    if (count($rows) > 2) {
        $debug['steps'][] = 'Third row sample: ' . substr(json_encode($rows[2]), 0, 300);
    }

    return array('rows' => $rows, 'debug' => $debug);
}

/**
 * Dynamically detect column indices by searching for header names.
 * Scans rows 0-10 to find the header row and maps column names to indices.
 * Returns array: column_name => column_index, or false if not found.
 */
function detectColumns($rows, $expectedColumns) {
    $debug = array('method' => 'dynamic_header_detection', 'checked_rows' => 0);

    // Scan first 15 rows looking for headers
    $maxHeaderRow = 15;
    if (count($rows) < $maxHeaderRow) {
        $maxHeaderRow = count($rows);
    }

    for ($h = 0; $h < $maxHeaderRow; $h++) {
        $row = $rows[$h];
        if (empty($row) || count($row) < 3) continue;

        $debug['checked_rows']++;

        // Try to match column names
        $mapping = array();
        $matchCount = 0;

        foreach ($row as $colIdx => $headerVal) {
            $normalized = normalizeStr($headerVal);
            if ($normalized === '') continue;

            // Check each expected column
            foreach ($expectedColumns as $colName => $aliases) {
                if (isset($mapping[$colName])) continue; // Already mapped

                foreach ($aliases as $alias) {
                    if (normalizeStr($alias) === $normalized) {
                        $mapping[$colName] = $colIdx;
                        $matchCount++;
                        break 2;
                    }
                }
            }
        }

        $debug['row_' . $h . '_matches'] = $matchCount;

        // If we found at least 4 key columns (contrato, nombre, barrio, saldo), use this mapping
        $keyCols = 0;
        if (isset($mapping['contrato'])) $keyCols++;
        if (isset($mapping['nombre'])) $keyCols++;
        if (isset($mapping['barrio'])) $keyCols++;
        if (isset($mapping['saldo'])) $keyCols++;
        if (isset($mapping['ultimoPago'])) $keyCols++;

        if ($keyCols >= 3 && $matchCount >= 4) {
            $debug['header_row'] = $h;
            $debug['data_start_row'] = $h + 1;
            $debug['total_matches'] = $matchCount;
            $debug['mapping'] = $mapping;
            return array(
                'mapping' => $mapping,
                'headerRow' => $h,
                'dataStartRow' => $h + 1,
                'debug' => $debug
            );
        }
    }

    // Fallback: try fixed column mapping (original v2.0 behavior)
    $debug['fallback'] = 'fixed_columns';
    $debug['fallback_mapping'] = array(
        'contrato' => 0, 'nombre' => 1, 'direccion' => 2, 'barrio' => 3,
        'status' => 4, 'periodo' => 5, 'distribuidor' => 6, 'paquete' => 7,
        'obs' => 8, 'ultimoPago' => 9, 'telefono' => 10, 'marquilla' => 11,
        'equipo' => 12, 'cedula' => 13, 'saldo' => 14
    );

    return array(
        'mapping' => array(
            'contrato' => 0, 'nombre' => 1, 'direccion' => 2, 'barrio' => 3,
            'status' => 4, 'periodo' => 5, 'distribuidor' => 6, 'paquete' => 7,
            'obs' => 8, 'ultimoPago' => 9, 'telefono' => 10, 'marquilla' => 11,
            'equipo' => 12, 'cedula' => 13, 'saldo' => 14
        ),
        'headerRow' => -1,
        'dataStartRow' => 6, // Row 7 (1-based) = index 6 (0-based), original default
        'debug' => $debug
    );
}

/**
 * Check if a status value represents "Instalado" (active/installed client).
 * Flexible matching: I, i, "I ", "Instalado", "INSTALADO", "Activo", etc.
 */
function isStatusInstalled($statusVal) {
    $s = trim((string)$statusVal);
    $sUpper = strtoupper($s);

    // Exact match for common single-letter status
    if ($sUpper === 'I' || $sUpper === 'A' || $sUpper === 'V' || $sUpper === 'S') {
        return true;
    }

    // Full word match
    $installedWords = array('INSTALADO', 'ACTIVO', 'ACTIVA', 'VIGENTE', 'CONECTADO', 'OPERATIVO', 'OK', 'SI', 'YES');
    if (in_array($sUpper, $installedWords)) {
        return true;
    }

    // Contains word match
    foreach ($installedWords as $word) {
        if (strpos($sUpper, $word) !== false) {
            return true;
        }
    }

    return false;
}

/**
 * Extract data rows from parsed XLSX rows using column mapping.
 * Shared logic between upload, list_months auto-reparse, and get_data auto-reparse.
 * Returns array('data' => array, 'totalRows' => int, 'installedRows' => int,
 *              'statusValues' => array, 'skippedByStatus' => array).
 */
function extractDataRows($allRows, $colMapping, $dataStartRow) {
    $totalRows     = 0;
    $installedRows = 0;
    $parsedData    = array();
    $skippedStatus = array();
    $statusValues  = array();

    for ($i = $dataStartRow; $i < count($allRows); $i++) {
        $row = $allRows[$i];

        // Skip empty rows
        if (empty($row)) continue;
        $nonEmpty = 0;
        for ($c = 0; $c < count($row); $c++) {
            if (trim((string)$row[$c]) !== '') $nonEmpty++;
        }
        if ($nonEmpty === 0) continue;

        $totalRows++;

        // Check status column (use mapped index)
        $statusIdx = isset($colMapping['status']) ? $colMapping['status'] : -1;
        $statusVal = ($statusIdx >= 0 && isset($row[$statusIdx])) ? trim((string)$row[$statusIdx]) : '';

        // Track unique status values for debugging
        if ($statusVal !== '' && !in_array($statusVal, $statusValues)) {
            $statusValues[] = $statusVal;
        }

        // Flexible status check
        if ($statusVal !== '' && !isStatusInstalled($statusVal)) {
            $skippedStatus[$statusVal] = isset($skippedStatus[$statusVal]) ? $skippedStatus[$statusVal] + 1 : 1;
            continue;
        }

        $installedRows++;

        // Extract fields using dynamic column mapping
        $record = array();
        foreach ($colMapping as $colName => $colIdx) {
            $record[$colName] = ($colIdx >= 0 && isset($row[$colIdx])) ? trim((string)$row[$colIdx]) : '';
        }

        $parsedData[] = $record;
    }

    return array(
        'data' => $parsedData,
        'totalRows' => $totalRows,
        'installedRows' => $installedRows,
        'statusValues' => $statusValues,
        'skippedByStatus' => $skippedStatus
    );
}

// ============================================================================
// Get month from GET or POST (PHP 5.4 compat — no ??)
// ============================================================================
function getMonthParam() {
    if (isset($_GET['month']) && $_GET['month'] !== '') {
        return $_GET['month'];
    }
    if (isset($_POST['month']) && $_POST['month'] !== '') {
        return $_POST['month'];
    }
    return null;
}

// ============================================================================
// Helper: Convert PHP shorthand bytes (50M, 2G) to integer bytes
// ============================================================================
function return_bytes($val) {
    $val = trim((string)$val);
    $last = strtolower($val[strlen($val) - 1]);
    $num = (int)$val;
    switch ($last) {
        case 'g': $num *= 1024; // fall through
        case 'm': $num *= 1024; // fall through
        case 'k': $num *= 1024;
    }
    return $num;
}

// ============================================================================
// Main router
// ============================================================================

$action = isset($_GET['action']) ? $_GET['action'] : '';

try {
    switch ($action) {

        // ====================================================================
        // ACTION: ping (v3.5) — Minimal test with ZERO dependencies
        // If this works, PHP is executing. If it fails, the problem is Apache/server.
        // ====================================================================
        case 'ping':
            jsonResponse(array('alive'=>true,'php'=>phpversion(),'time'=>date('Y-m-d H:i:s'),'memory'=>ini_get('memory_limit'),'post_max'=>ini_get('post_max_size'),'upload_max'=>ini_get('upload_max_filesize'),'display_errors'=>ini_get('display_errors'),'sapi'=>php_sapi_name(),'server'=>isset($_SERVER['SERVER_SOFTWARE']) ? $_SERVER['SERVER_SOFTWARE'] : 'N/A'));
            break;

        // ====================================================================
        // ACTION: read_log (v3.5) — Read server-side error log
        // ====================================================================
        case 'read_log':
            $logFile = __DIR__ . '/uploads/agencia_error.log';
            if (!file_exists($logFile)) { jsonResponse(array('log_exists'=>false,'message'=>'No hay errores registrados')); }
            $content = @file_get_contents($logFile);
            jsonResponse(array('log_exists'=>true,'content'=>$content,'size'=>strlen($content)));
            break;

        // ====================================================================
        // ACTION: list_months
        // ====================================================================
        case 'list_months':
            ensureUploadDir();
            $files  = glob(UPLOAD_DIR . '*.xlsx');
            $months = array();

            if ($files) {
                foreach ($files as $filepath) {
                    $filename = basename($filepath);
                    $baseName = pathinfo($filename, PATHINFO_FILENAME);
                    if (!preg_match('/^\d{4}-\d{2}$/', $baseName)) {
                        continue;
                    }

                    // Check if JSON data exists
                    $jsonFile = UPLOAD_DIR . $baseName . '.json';
                    // v3.3: Guard filesize() with file_exists() to prevent stat failed warnings
                    $hasData = file_exists($jsonFile) && ($jsonFileSize = @filesize($jsonFile)) !== false && $jsonFileSize > 10;

                    // AUTO-REPARSE: If .xlsx exists but .json doesn't, try to generate it
                    if (!$hasData) {
                        $parseResult = parseXlsx($filepath);
                        $allRows = $parseResult['rows'];
                        if ($allRows !== false && count($allRows) > 0) {
                            global $EXPECTED_COLUMNS;
                            $colDetection = detectColumns($allRows, $EXPECTED_COLUMNS);
                            $colMapping = $colDetection['mapping'];
                            $dataStartRow = $colDetection['dataStartRow'];

                            $extraction = extractDataRows($allRows, $colMapping, $dataStartRow);
                            $parsedData = $extraction['data'];

                            $jc = json_encode($parsedData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
                            if ($jc !== false && strlen($jc) > 10) {
                                @file_put_contents($jsonFile, $jc);
                                $hasData = true;
                            }
                        }
                        // v3.2 BUG FIX: Do NOT delete the xlsx file if auto-reparse fails.
                        // Previously the file was silently deleted, causing data loss.
                        // Now we keep it and show it with hasData=false so the user
                        // can see it and try re-uploading.
                    }

                    // v3.3: Guard all stat calls with file_exists()
                    $fileSize   = file_exists($filepath) ? @filesize($filepath) : 0;
                    $uploadDate = file_exists($filepath) ? date('Y-m-d H:i:s', @filemtime($filepath)) : 'desconocido';
                    $dataSize   = file_exists($jsonFile) ? @filesize($jsonFile) : 0;

                    // Read client count from JSON for display
                    $clientCount = 0;
                    $jsonData = @json_decode(@file_get_contents($jsonFile), true);
                    if (is_array($jsonData)) {
                        $clientCount = count($jsonData);
                    }

                    $months[] = array(
                        'month'       => $baseName,
                        'label'       => monthLabel($baseName),
                        'filename'    => $filename,
                        'filesize'    => $fileSize,
                        'uploadDate'  => $uploadDate,
                        'hasData'     => $hasData,
                        'dataSize'    => $dataSize,
                        'clientCount' => $clientCount
                    );
                }
            }

            // v1.3.19: Reemplazado bubble sort O(n²) por usort() — mas eficiente y mantenible
            usort($months, function($a, $b) {
                return strcmp($b['month'], $a['month']);
            });

            jsonResponse(array(
                'success' => true,
                'months'  => $months,
                'total'   => count($months),
                'server_time' => date('Y-m-d H:i:s')
            ));
            break;

        // ====================================================================
        // ACTION: upload
        // ====================================================================
        case 'upload':
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
                jsonError('Metodo no permitido. Use POST para upload.', 405);
            }

            // v3.4 CRITICAL: Boost memory and execution time for large xlsx files
            // Default PHP memory_limit (128M) may be insufficient for files with
            // 10,000+ rows. Boost to 512M temporarily for this request only.
            @ini_set('memory_limit', '512M');
            @ini_set('max_execution_time', '300'); // 5 minutes
            @set_time_limit(300);

            // v3.4 CRITICAL: Check if post_max_size was exceeded.
            // When post_max_size is exceeded, PHP empties $_POST and $_FILES
            // and may not execute the script properly.
            $postMaxSize = @ini_get('post_max_size');
            $postMaxBytes = return_bytes($postMaxSize);
            $contentLength = isset($_SERVER['CONTENT_LENGTH']) ? (int)$_SERVER['CONTENT_LENGTH'] : 0;
            if ($contentLength > 0 && $postMaxBytes > 0 && $contentLength > $postMaxBytes) {
                jsonError('El archivo excede post_max_size del servidor (' . $postMaxSize . '). Solicita al administrador aumentar este valor en php.ini.', 413);
            }
            // Secondary check: if $_FILES is empty but the request was POST,
            // post_max_size or upload_max_filesize may have been exceeded
            if (empty($_FILES) && $_SERVER['REQUEST_METHOD'] === 'POST') {
                jsonError('No se recibio ningun archivo. El archivo puede exceder los limites del servidor (post_max_size=' . $postMaxSize . ', upload_max_filesize=' . @ini_get('upload_max_filesize') . '). Contacta al administrador.', 413);
            }

            $month = validateMonth(getMonthParam());

            // Check file was uploaded
            if (!isset($_FILES['file']) || $_FILES['file']['error'] !== UPLOAD_ERR_OK) {
                $errCode = isset($_FILES['file']['error']) ? $_FILES['file']['error'] : UPLOAD_ERR_NO_FILE;
                $errMessages = array(
                    UPLOAD_ERR_INI_SIZE   => 'El archivo excede el tamano maximo permitido por el servidor (upload_max_filesize).',
                    UPLOAD_ERR_FORM_SIZE  => 'El archivo excede el tamano maximo permitido por el formulario (MAX_FILE_SIZE).',
                    UPLOAD_ERR_PARTIAL    => 'El archivo fue subido parcialmente.',
                    UPLOAD_ERR_NO_FILE    => 'No se subio ningun archivo.',
                    UPLOAD_ERR_NO_TMP_DIR => 'Falta el directorio temporal del servidor.',
                    UPLOAD_ERR_CANT_WRITE => 'Error al escribir el archivo en disco.',
                    UPLOAD_ERR_EXTENSION  => 'Una extension de PHP detuvo la subida del archivo.',
                );
                $msg = isset($errMessages[$errCode]) ? $errMessages[$errCode] : 'Error desconocido al subir el archivo.';
                jsonError($msg, 400);
            }

            $tmpFile = $_FILES['file']['tmp_name'];
            $origName = $_FILES['file']['name'];

            // Validate file extension
            $ext = strtolower(pathinfo($origName, PATHINFO_EXTENSION));
            if ($ext !== 'xlsx') {
                jsonError('Solo se permiten archivos .xlsx. El archivo "' . $origName . '" tiene extension .' . $ext . '.');
            }

            // Validate file size
            if ($_FILES['file']['size'] > MAX_FILE_SIZE) {
                jsonError('El archivo excede el limite de 50 MB. Tamano: ' . round($_FILES['file']['size'] / 1048576, 2) . ' MB.');
            }

            // Validate ZipArchive
            if (!class_exists('ZipArchive')) {
                jsonError('ZipArchive no esta disponible en el servidor. PHP extension "zip" requerida.', 500);
            }

            ensureUploadDir();

            $destFile = UPLOAD_DIR . $month . '.xlsx';

            // Move uploaded file
            if (!@move_uploaded_file($tmpFile, $destFile)) {
                jsonError('Error al guardar el archivo subido. Verifica permisos del directorio.', 500);
            }

            // ---- Parse the XLSX ----
            $parseResult = parseXlsx($destFile);
            $allRows = $parseResult['rows'];
            $parseDebug = $parseResult['debug'];

            if ($allRows === false) {
                @unlink($destFile);
                jsonError('Error al analizar el archivo XLSX. Verifica que el archivo sea un .xlsx valido (no .xls). Debug: ' . json_encode($parseDebug), 422);
            }

            // ---- Detect columns dynamically ----
            global $EXPECTED_COLUMNS;
            $colDetection = detectColumns($allRows, $EXPECTED_COLUMNS);
            $colMapping = $colDetection['mapping'];
            $dataStartRow = $colDetection['dataStartRow'];
            $detectionDebug = $colDetection['debug'];

            // ---- Extract data rows ----
            $extraction = extractDataRows($allRows, $colMapping, $dataStartRow);
            $totalRows     = $extraction['totalRows'];
            $installedRows = $extraction['installedRows'];
            $parsedData    = $extraction['data'];
            $skippedStatus = $extraction['skippedByStatus'];
            $statusValues  = $extraction['statusValues'];

            // Save parsed JSON
            $jsonFile = UPLOAD_DIR . $month . '.json';
            $jsonContent = json_encode($parsedData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
            if ($jsonContent === false) {
                @unlink($destFile);
                jsonError('Error al codificar los datos JSON.', 500);
            }
            if (@file_put_contents($jsonFile, $jsonContent) === false) {
                @unlink($destFile);
                jsonError('Error al guardar el archivo JSON de datos. Verifica permisos.', 500);
            }

            // v3.2: Build sample of first 3 data rows for diagnostics
            $sampleRows = array();
            $sampleLimit = 3;
            for ($sr = 0; $sr < count($parsedData) && $sr < $sampleLimit; $sr++) {
                $sampleRows[] = $parsedData[$sr];
            }

            jsonResponse(array(
                'success'       => true,
                'month'         => $month,
                'totalRows'     => $totalRows,
                'installedRows' => $installedRows,
                'dataFile'      => $month . '.json',
                'parseDebug'    => array(
                    'totalRawRows'      => count($allRows),
                    'headerRow'         => $colDetection['headerRow'],
                    'dataStartRow'      => $dataStartRow,
                    'columnMapping'     => $colMapping,
                    'statusValuesFound' => $statusValues,
                    'skippedByStatus'   => $skippedStatus,
                    'detectionMethod'   => $detectionDebug['method'],
                    'parseSteps'        => $parseDebug['steps'],
                    'detectionSteps'    => $detectionDebug,
                    'sampleRows'        => $sampleRows
                )
            ));
            break;

        // ====================================================================
        // ACTION: get_data
        // ====================================================================
        case 'get_data':
            $month = validateMonth(nv($_GET, 'month', null));

            ensureUploadDir();

            $jsonFile = UPLOAD_DIR . $month . '.json';
            $xlsxFile = UPLOAD_DIR . $month . '.xlsx';

            // v3.2 BUG FIX: Improved auto-reparse with better error diagnostics
            // If .json doesn't exist but .xlsx does, try to re-parse it
            $autoReparseAttempted = false;
            $autoReparseDebug = array();

            if (!file_exists($jsonFile) && file_exists($xlsxFile)) {
                $autoReparseAttempted = true;
                $autoReparseDebug['xlsx_exists'] = true;
                $autoReparseDebug['xlsx_size'] = @filesize($xlsxFile);

                $parseResult = parseXlsx($xlsxFile);
                $allRows = $parseResult['rows'];
                $autoReparseDebug['parse_result'] = $parseResult['debug'];

                if ($allRows !== false && count($allRows) > 0) {
                    global $EXPECTED_COLUMNS;
                    $colDetection = detectColumns($allRows, $EXPECTED_COLUMNS);
                    $colMapping = $colDetection['mapping'];
                    $dataStartRow = $colDetection['dataStartRow'];
                    $autoReparseDebug['column_detection'] = $colDetection['debug'];
                    $autoReparseDebug['column_mapping'] = $colMapping;
                    $autoReparseDebug['data_start_row'] = $dataStartRow;

                    $extraction = extractDataRows($allRows, $colMapping, $dataStartRow);
                    $parsedData = $extraction['data'];
                    $autoReparseDebug['extracted_rows'] = count($parsedData);
                    $autoReparseDebug['total_data_rows'] = $extraction['totalRows'];
                    $autoReparseDebug['installed_rows'] = $extraction['installedRows'];
                    $autoReparseDebug['status_values'] = $extraction['statusValues'];

                    $jsonContent = json_encode($parsedData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
                    if ($jsonContent !== false && strlen($jsonContent) > 10) {
                        @file_put_contents($jsonFile, $jsonContent);
                        $autoReparseDebug['json_saved'] = true;
                    } else {
                        $autoReparseDebug['json_saved'] = false;
                        $autoReparseDebug['json_error'] = json_last_error_msg();
                    }
                } else {
                    $autoReparseDebug['parse_failed'] = true;
                }
            }

            if (!file_exists($jsonFile)) {
                // v3.2 BUG FIX: Return detailed error with debug info instead of generic message
                $errorDetail = 'No se encontraron datos para el mes ' . monthLabel($month) . '.';
                $errorDetail .= ' Sube un archivo .xlsx primero.';

                if ($autoReparseAttempted) {
                    $errorDetail .= ' Se intento regenerar el JSON automaticamente pero fallo.';
                    if (isset($autoReparseDebug['extracted_rows']) && $autoReparseDebug['extracted_rows'] == 0) {
                        $errorDetail .= ' El archivo se parso correctamente pero no se encontraron filas con estado \"Instalado\".';
                        if (!empty($autoReparseDebug['status_values'])) {
                            $errorDetail .= ' Estados encontrados: ' . implode(', ', $autoReparseDebug['status_values']) . '.';
                        }
                        $errorDetail .= ' Posibles causas: las columnas no coinciden con las esperadas, o no hay clientes instalados.';
                    }
                }

                jsonResponse(array(
                    'error' => true,
                    'success' => false,
                    'message' => $errorDetail,
                    'autoReparse' => $autoReparseAttempted,
                    'debug' => $autoReparseDebug,
                    'xlsxExists' => file_exists($xlsxFile),
                    'jsonExists' => file_exists($jsonFile)
                ), 404);
            }

            $content = @file_get_contents($jsonFile);
            if ($content === false) {
                jsonError('Error al leer el archivo de datos para el mes ' . monthLabel($month) . '. Verifica los permisos del servidor.', 500);
            }

            $data = json_decode($content, true);
            if ($data === null && json_last_error() !== JSON_ERROR_NONE) {
                jsonError('Error al decodificar los datos JSON para el mes ' . monthLabel($month) . '. Error: ' . json_last_error_msg() . '. Intenta subir el archivo .xlsx nuevamente.', 500);
            }

            // v3.2 CRITICAL FIX: Detect EMPTY JSON (from old buggy versions) and reparse from xlsx
            $isEmpty = false;
            if (is_array($data) && count($data) === 0) {
                $isEmpty = true;
            } elseif (is_array($data) && isset($data['success']) && !isset($data['clients']) && count($data) <= 2) {
                $isEmpty = true;
            }
            if ($isEmpty && file_exists($xlsxFile) && !$autoReparseAttempted) {
                // Delete the empty JSON and try reparse
                @unlink($jsonFile);
                $parseResult = parseXlsx($xlsxFile);
                $allRows = $parseResult['rows'];
                if ($allRows !== false && count($allRows) > 0) {
                    global $EXPECTED_COLUMNS;
                    $colDetection = detectColumns($allRows, $EXPECTED_COLUMNS);
                    $colMapping = $colDetection['mapping'];
                    $dataStartRow = $colDetection['dataStartRow'];
                    $extraction = extractDataRows($allRows, $colMapping, $dataStartRow);
                    $parsedData = $extraction['data'];
                    if (count($parsedData) > 0) {
                        $jsonContent = json_encode($parsedData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
                        if ($jsonContent !== false && strlen($jsonContent) > 10) {
                            @file_put_contents($jsonFile, $jsonContent);
                            $data = $parsedData;
                        }
                    }
                }
            }

            // Always wrap in {clients: [...]} for clarity on the frontend
            if (isset($data[0]) && !isset($data['clients'])) {
                jsonResponse(array(
                    'success' => true,
                    'clients' => $data,
                    'total'   => count($data),
                    'month'   => $month
                ));
            } else {
                $data['success'] = true;
                if (!isset($data['total'])) {
                    $data['total'] = isset($data['clients']) ? count($data['clients']) : 0;
                }
                jsonResponse($data);
            }
            break;

        // ====================================================================
        // ACTION: delete_month
        // ====================================================================
        case 'delete_month':
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
                jsonError('Metodo no permitido. Use POST para delete_month.', 405);
            }

            $month = validateMonth(getMonthParam());

            $xlsxFile = UPLOAD_DIR . $month . '.xlsx';
            $jsonFile = UPLOAD_DIR . $month . '.json';
            $deleted  = array();

            if (file_exists($xlsxFile)) {
                if (@unlink($xlsxFile)) {
                    $deleted[] = $month . '.xlsx';
                }
            }

            if (file_exists($jsonFile)) {
                if (@unlink($jsonFile)) {
                    $deleted[] = $month . '.json';
                }
            }

            if (empty($deleted)) {
                jsonError('No se encontraron archivos para el mes ' . $month . '.', 404);
            }

            jsonResponse(array(
                'success' => true,
                'month'   => $month,
                'deleted' => $deleted,
                'message' => 'Archivos eliminados correctamente.',
            ));
            break;

        // ====================================================================
        // ACTION: debug_info — Server environment info
        // ====================================================================
        case 'debug_info':
            jsonResponse(array(
                'success'   => true,
                'version'   => '3.2',
                'php_version' => phpversion(),
                'upload_dir' => UPLOAD_DIR,
                'upload_dir_exists' => is_dir(UPLOAD_DIR),
                'upload_dir_writable' => is_writable(UPLOAD_DIR),
                'zip_available' => class_exists('ZipArchive'),
                'simplexml_available' => class_exists('SimpleXMLElement'),
                'max_upload_size' => ini_get('upload_max_filesize'),
                'post_max_size' => ini_get('post_max_size'),
                'memory_limit' => ini_get('memory_limit'),
                'display_errors' => ini_get('display_errors'),
                'server_time' => date('Y-m-d H:i:s'),
                'scandir_upload' => is_dir(UPLOAD_DIR) ? @scandir(UPLOAD_DIR) : 'DIR_NOT_FOUND'
            ));
            break;

        // ====================================================================
        // ACTION: diagnostico (ROYALNET/WINBOX style)
        // Full diagnostic: PHP, extensions, dirs, perms, limits, files, disk
        // ====================================================================
        case 'diagnostico':
            $checks = array();
            $allOk = true;
            $criticalErrors = array();
            $warnings = array();

            // 1. PHP Version
            $phpVer = phpversion();
            $phpOk = version_compare($phpVer, '5.4.0', '>=');
            $checks[] = array('name' => 'Version PHP', 'ok' => $phpOk, 'detail' => 'PHP ' . $phpVer . ($phpOk ? '' : ' (REQUIERE >= 5.4)'), 'category' => 'php');
            if (!$phpOk) { $allOk = false; $criticalErrors[] = array('label' => 'PHP Version', 'detail' => 'PHP ' . $phpVer . ' no es compatible. Se requiere PHP >= 5.4.'); }

            // 2. ZipArchive extension
            $zipOk = class_exists('ZipArchive');
            $checks[] = array('name' => 'Extension ZipArchive', 'ok' => $zipOk, 'detail' => $zipOk ? 'Disponible' : 'NO DISPONIBLE - requerida para procesar archivos .xlsx', 'category' => 'php');
            if (!$zipOk) { $allOk = false; $criticalErrors[] = array('label' => 'ZipArchive', 'detail' => 'La extension ZIP de PHP no esta instalada. Sin ella no se pueden procesar archivos .xlsx. Instala php-zip.'); }

            // 3. JSON extension
            $jsonOk = function_exists('json_encode') && function_exists('json_decode');
            $checks[] = array('name' => 'Extension JSON', 'ok' => $jsonOk, 'detail' => $jsonOk ? 'Disponible' : 'NO DISPONIBLE', 'category' => 'php');
            if (!$jsonOk) { $allOk = false; }

            // 4. SimpleXML extension
            $xmlOk = class_exists('SimpleXMLElement');
            $checks[] = array('name' => 'Extension SimpleXML', 'ok' => $xmlOk, 'detail' => $xmlOk ? 'Disponible' : 'NO DISPONIBLE - requerida para parsear xlsx', 'category' => 'php');
            if (!$xmlOk) { $allOk = false; $criticalErrors[] = array('label' => 'SimpleXML', 'detail' => 'SimpleXML no esta disponible. Requerida para parsear archivos .xlsx.'); }

            // 5. Upload directory
            $uploadDirExists = is_dir(UPLOAD_DIR);
            $uploadDirWritable = false;
            if ($uploadDirExists) {
                $uploadDirWritable = is_writable(UPLOAD_DIR);
            } else {
                $mkdirResult = @mkdir(UPLOAD_DIR, 0755, true);
                if ($mkdirResult) {
                    $uploadDirExists = true;
                    $uploadDirWritable = is_writable(UPLOAD_DIR);
                }
            }
            $checks[] = array('name' => 'Directorio uploads/agencia_externa/', 'ok' => $uploadDirExists && $uploadDirWritable, 'detail' => UPLOAD_DIR . ($uploadDirExists ? ($uploadDirWritable ? ' (OK - escribible)' : ' (EXISTS pero NO escribible)') : ' (NO EXISTE - se intento crear)'), 'category' => 'storage');
            if (!$uploadDirExists) { $allOk = false; $criticalErrors[] = array('label' => 'Directorio Upload', 'detail' => 'No se pudo crear ' . UPLOAD_DIR . '. Verifica permisos del directorio padre.'); }
            elseif (!$uploadDirWritable) { $allOk = false; $criticalErrors[] = array('label' => 'Permisos Upload', 'detail' => UPLOAD_DIR . ' existe pero no es escribible. Cambia permisos con chmod 755.'); }

            // 6. .htaccess check
            $htaccessPath = __DIR__ . '/.htaccess';
            $htaccessExists = file_exists($htaccessPath);
            $htaccessContent = $htaccessExists ? @file_get_contents($htaccessPath) : '';
            $hasDisplayErrors = $htaccessExists && strpos($htaccessContent, 'display_errors') !== false;
            $hasCors = $htaccessExists && strpos($htaccessContent, 'Access-Control') !== false;
            $checks[] = array('name' => 'Archivo .htaccess', 'ok' => $htaccessExists, 'detail' => $htaccessExists ? 'Existe' . ($hasDisplayErrors ? ', display_errors=0 configurado' : ', display_errors NO configurado') . ($hasCors ? ', CORS habilitado' : '') : 'NO EXISTE - se recomienda crearlo para seguridad y CORS', 'category' => 'config');
            if (!$htaccessExists) { $warnings[] = array('label' => '.htaccess', 'detail' => 'No existe .htaccess. Se recomienda crearlo con display_errors=0 y CORS.'); }

            // 7. Upload limits
            $maxUpload = ini_get('upload_max_filesize');
            $maxPost = ini_get('post_max_size');
            $maxExec = ini_get('max_execution_time');
            $memoryLimit = ini_get('memory_limit');
            $maxUploadBytes = return_bytes($maxUpload);
            $checks[] = array('name' => 'upload_max_filesize', 'ok' => $maxUploadBytes >= 52428800, 'detail' => $maxUpload . ($maxUploadBytes >= 52428800 ? '' : ' (recomendado: 50M)'), 'category' => 'limits');
            $checks[] = array('name' => 'post_max_size', 'ok' => true, 'detail' => $maxPost, 'category' => 'limits');
            $checks[] = array('name' => 'max_execution_time', 'ok' => true, 'detail' => $maxExec . 's', 'category' => 'limits');
            $checks[] = array('name' => 'memory_limit', 'ok' => true, 'detail' => $memoryLimit, 'category' => 'limits');

            // 8. Disk free space
            $diskFree = @disk_free_space(__DIR__);
            $diskTotal = @disk_total_space(__DIR__);
            $diskFreeStr = $diskFree !== false ? round($diskFree / 1048576) . ' MB' : 'No disponible';
            $diskTotalStr = $diskTotal !== false ? round($diskTotal / 1048576) . ' MB' : 'No disponible';
            $diskOk = $diskFree !== false && $diskFree > 10485760; // > 10MB
            $checks[] = array('name' => 'Espacio en disco', 'ok' => $diskOk, 'detail' => 'Libre: ' . $diskFreeStr . ' de ' . $diskTotalStr, 'category' => 'storage');
            if (!$diskOk) { $warnings[] = array('label' => 'Espacio en disco', 'detail' => 'Solo ' . $diskFreeStr . ' disponibles. Se recomienda al menos 10 MB libres.'); }

            // 9. Existing files check
            $fileChecks = array();
            if ($uploadDirExists) {
                $files = @glob(UPLOAD_DIR . '*');
                if ($files) {
                    foreach ($files as $f) {
                        $fn = basename($f);
                        $fSize = @filesize($f);
                        $fDate = @filemtime($f);
                        $fReadable = is_readable($f);
                        $fWritable = is_writable($f);
                        $fileChecks[] = array(
                            'name' => $fn,
                            'size' => $fSize !== false ? round($fSize / 1024, 1) . ' KB' : '?',
                            'modified' => $fDate !== false ? date('Y-m-d H:i', $fDate) : '?',
                            'readable' => $fReadable,
                            'writable' => $fWritable,
                            'ok' => $fReadable && $fWritable
                        );
                    }
                }
            }

            // 10. Test write
            $testFile = UPLOAD_DIR . '.diag_test_' . time() . '.tmp';
            $testWrite = @file_put_contents($testFile, 'NEXO_DIAG_TEST_OK');
            $testRead = $testWrite !== false ? @file_get_contents($testFile) : false;
            $testDelete = @unlink($testFile);
            $writeOk = $testWrite !== false && $testRead === 'NEXO_DIAG_TEST_OK' && $testDelete;
            $checks[] = array('name' => 'Test de escritura', 'ok' => $writeOk, 'detail' => $writeOk ? 'Escritura, lectura y borrado exitosos' : 'FALLO al escribir/leer/borrar archivo de prueba', 'category' => 'storage');
            if (!$writeOk) { $allOk = false; $criticalErrors[] = array('label' => 'Escritura', 'detail' => 'No se pudo escribir un archivo de prueba en ' . UPLOAD_DIR . '. El servidor no tiene permisos de escritura.'); }

            // Build recommendation
            $recommendation = '';
            $criticalCount = count($criticalErrors);
            $warningCount = count($warnings);
            if ($criticalCount === 0 && $warningCount === 0) {
                $recommendation = 'TODOS LOS CHECKS PASARON. El servidor esta listo para recibir archivos .xlsx. Puedes proceder con la carga.';
            } else {
                if ($criticalCount > 0) {
                    $recommendation = 'SE ENCONTRARON ' . $criticalCount . ' ERRORES CRITICOS. Debes solucionarlos antes de subir archivos. ';
                    $recommendation .= 'Ejecuta install.php para intentar reparar automaticamente los problemas de directorios y permisos.';
                }
                if ($warningCount > 0) {
                    $recommendation .= ' Hay ' . $warningCount . ' advertencia(s) que se recomienda solucionar.';
                }
            }

            jsonResponse(array(
                'success' => true,
                'ready' => $allOk,
                'all_ok' => $allOk,
                'critical_errors' => $criticalCount,
                'warnings_count' => $warningCount,
                'recommendation' => $recommendation,
                'checks' => $checks,
                'critical_errors_detail' => $criticalErrors,
                'warnings_detail' => $warnings,
                'files' => $fileChecks,
                'server' => array(
                    'php_version' => $phpVer,
                    'upload_dir' => UPLOAD_DIR,
                    'upload_dir_realpath' => realpath(__DIR__),
                    'os' => PHP_OS,
                    'sapi' => php_sapi_name(),
                    'server_software' => isset($_SERVER['SERVER_SOFTWARE']) ? $_SERVER['SERVER_SOFTWARE'] : 'N/A',
                    'document_root' => isset($_SERVER['DOCUMENT_ROOT']) ? $_SERVER['DOCUMENT_ROOT'] : 'N/A'
                ),
                'timestamp' => date('Y-m-d H:i:s')
            ));
            break;

        // ====================================================================
        // Unknown action
        // ====================================================================
        default:
            jsonError('Accion no valida. Acciones disponibles: ping, read_log, list_months, upload, get_data, delete_month, debug_info, diagnostico.', 400);
    }

} catch (Exception $e) {
    // Catch any unhandled exceptions — ALWAYS return JSON, never HTML
    while (ob_get_level() > 0) ob_end_clean();
    http_response_code(500);
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
    }
    echo json_encode(array(
        'error'   => true,
        'success' => false,
        'php_exception' => true,
        'message' => $e->getMessage(),
        'file'    => basename($e->getFile()),
        'line'    => $e->getLine(),
    ), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
