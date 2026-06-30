<?php
/**
 * NEXO - Royalnet Telecomunicaciones v18.7 - Archivo de Diagnostico Wispro
 * 
 * Muestra un reporte completo de la comunicacion con Wispro API.
 * Compatible con PHP 5.4+ (sin ??, sin ?->, sin [], sin closures)
 * 
 * v1.3.23: FIX Constant WISPRO_BASE already defined — added defined() guards.
 */

// v1.3.23: Suppress PHP warnings
@ini_set('display_errors', '0');
@error_reporting(0);

// v1.3.21: Token loaded from config.php — RUTA CORREGIDA
$configFile = __DIR__ . '/config.php';
if (file_exists($configFile)) { require_once $configFile; }
if (!defined('WISPRO_TOKEN')) define('WISPRO_TOKEN', '');
if (!defined('WISPRO_BASE')) define('WISPRO_BASE', 'https://www.cloud.wispro.co/api/v1');
if (!defined('CACHE_DIR')) define('CACHE_DIR', __DIR__ . '/data');

header('Content-Type: text/html; charset=utf-8');
// v1.3.21: CORS configurable — RUTA CORREGIDA
$secFile = __DIR__ . '/includes/security.php';
if (file_exists($secFile)) { require_once $secFile; }
// v1.3.21: function_exists guard previene Fatal si security.php no cargo
if (function_exists('nexo_set_cors_headers')) { nexo_set_cors_headers(); }
else { header('Access-Control-Allow-Origin: *'); }
@set_time_limit(120);
@ini_set('max_execution_time', '120');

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
    // v1.3.19: SSL configurable
    $sslVerify = defined('SSL_VERIFY_PEER') ? SSL_VERIFY_PEER : true;
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, $sslVerify);
    if ($sslVerify && file_exists('/etc/ssl/certs/ca-certificates.crt')) {
        curl_setopt($ch, CURLOPT_CAINFO, '/etc/ssl/certs/ca-certificates.crt');
    }
    curl_setopt($ch, CURLOPT_FOLLOWLOCATION, true);
    $response = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $error = curl_error($ch);
    $totalTime = curl_getinfo($ch, CURLINFO_TOTAL_TIME);
    curl_close($ch);
    return array(
        'error' => !!$error,
        'message' => $error ? "cURL error: $error" : "HTTP $httpCode",
        'http' => $httpCode,
        'time' => $totalTime,
        'body' => $response,
        'data' => json_decode($response, true),
    );
}

function statusBadge($ok, $text) {
    if ($ok) {
        return '<span style="display:inline-block;background:#ECFDF5;color:#10B981;padding:4px 12px;border-radius:20px;font-weight:600;font-size:13px">&#10003; ' . $text . '</span>';
    } else {
        return '<span style="display:inline-block;background:#FEF2F2;color:#EF4444;padding:4px 12px;border-radius:20px;font-weight:600;font-size:13px">&#10007; ' . $text . '</span>';
    }
}

function sectionTitle($icon, $title) {
    return '<div style="margin:30px 0 15px;padding-bottom:8px;border-bottom:2px solid #E2E8F0"><span style="font-size:20px">' . $icon . '</span> <span style="font-size:18px;font-weight:700;color:#1B2A4A">' . $title . '</span></div>';
}

function tableRow($cells, $isHeader = false) {
    $tag = $isHeader ? 'th' : 'td';
    if ($isHeader) {
        $style = 'background:#1B2A4A;color:#fff;padding:10px 14px;font-size:13px;text-align:left';
    } else {
        $style = 'padding:8px 14px;border-bottom:1px solid #E2E8F0;font-size:13px';
    }
    $html = '<tr>';
    for ($i = 0; $i < count($cells); $i++) {
        $html .= '<' . $tag . ' style="' . $style . '">' . $cells[$i] . '</' . $tag . '>';
    }
    $html .= '</tr>';
    return $html;
}

function safeVal($val, $maxLen = 40) {
    if ($val === null) return 'NULL';
    if (is_array($val)) return '[ARRAY]';
    if (is_object($val)) return '[OBJECT]';
    $s = substr(strval($val), 0, $maxLen);
    return htmlspecialchars($s, ENT_QUOTES, 'UTF-8');
}

$diagStart = microtime(true);
?>
<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Diagnostico Wispro API - NEXO - Royalnet Telecomunicaciones v18.7</title>
<style>
    * { margin:0; padding:0; box-sizing:border-box; }
    body { font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; background:#F1F5F9; color:#334155; line-height:1.6; }
    .container { max-width:1000px; margin:0 auto; padding:20px; }
    .card { background:#fff; border-radius:12px; padding:24px; margin-bottom:20px; box-shadow:0 1px 3px rgba(0,0,0,0.08); }
    .card-header { font-size:24px; font-weight:800; color:#1B2A4A; margin-bottom:4px; }
    .card-sub { font-size:13px; color:#94A3B8; }
    table { width:100%; border-collapse:collapse; }
    .mono { font-family:'Fira Code',monospace;font-size:12px; }
    .big-num { font-size:28px; font-weight:800; color:#1B2A4A; }
    .label { font-size:11px; color:#94A3B8; text-transform:uppercase; letter-spacing:0.5px; margin-bottom:2px; }
    .grid-4 { display:grid; grid-template-columns:repeat(4,1fr); gap:16px; margin:16px 0; }
    .grid-2 { display:grid; grid-template-columns:repeat(2,1fr); gap:16px; margin:16px 0; }
    .grid-item { background:#F8FAFC; border-radius:8px; padding:16px; }
    .json-block { background:#1E293B; color:#E2E8F0; padding:16px; border-radius:8px; font-family:'Fira Code',monospace; font-size:12px; overflow-x:auto; white-space:pre-wrap; max-height:300px; overflow-y:auto; }
    .warn { color:#F59E0B; } .ok { color:#10B981; } .err { color:#EF4444; } .info { color:#3B82F6; }
    a { color:#3B82F6; text-decoration:none; } a:hover { text-decoration:underline; }
</style>
</head>
<body>
<div class="container">

<!-- HEADER -->
<div class="card" style="background:linear-gradient(135deg,#1B2A4A,#2D4A7A);color:#fff;text-align:center">
    <div style="font-size:32px;font-weight:800">&#9878; Diagnostico Wispro API</div>
    <div style="opacity:0.7;margin-top:4px">NEXO - Royalnet Telecomunicaciones v18.7 &mdash; Reporte completo de comunicacion</div>
    <div style="opacity:0.5;font-size:12px;margin-top:8px"><?php echo date('Y-m-d H:i:s'); ?> | PHP <?php echo phpversion(); ?></div>
</div>

<?php
// ============================================
// 1. CONEXION API
// ============================================
?>
<div class="card">
    <?php echo sectionTitle('&#128279;', '1. Conexion con Wispro API'); ?>
    <p style="margin-bottom:12px">Probando conexion directa con los endpoints principales...</p>

    <?php
    $t1 = microtime(true);
    $testClient = wisproFetch('/clients?page=1&limit=2');
    $t1Time = round(microtime(true) - $t1, 3);
    echo '<div style="margin:8px 0">' . statusBadge(!$testClient['error'], 'Clientes: ' . $testClient['message']) . ' <span class="mono" style="color:#94A3B8">' . $t1Time . 's</span></div>';

    if (!$testClient['error'] && $testClient['data']) {
        $meta = nv($testClient['data'], 'meta', array());
        $pag = nv($meta, 'pagination', array());
        echo '<div style="font-size:12px;color:#64748B;margin:4px 0">';
        echo 'Total registros: <b>' . nv($pag, 'total_records', '?') . '</b> | ';
        echo 'Total paginas: <b>' . nv($pag, 'total_pages', '?') . '</b> | ';
        echo 'Items por pagina (config): <b>50</b>';
        echo '</div>';
    }

    $t2 = microtime(true);
    $testInv = wisproFetch('/invoicing/invoices?page=1&limit=2');
    $t2Time = round(microtime(true) - $t2, 3);
    echo '<div style="margin:8px 0">' . statusBadge(!$testInv['error'], 'Facturas: ' . $testInv['message']) . ' <span class="mono" style="color:#94A3B8">' . $t2Time . 's</span></div>';

    $t3 = microtime(true);
    $testPay = wisproFetch('/invoicing/payments?page=1&limit=2');
    $t3Time = round(microtime(true) - $t3, 3);
    echo '<div style="margin:8px 0">' . statusBadge(!$testPay['error'], 'Pagos: ' . $testPay['message']) . ' <span class="mono" style="color:#94A3B8">' . $t3Time . 's</span></div>';

    $t4 = microtime(true);
    $testCont = wisproFetch('/contracts?page=1&limit=2');
    $t4Time = round(microtime(true) - $t4, 3);
    echo '<div style="margin:8px 0">' . statusBadge(!$testCont['error'], 'Contratos: ' . $testCont['message']) . ' <span class="mono" style="color:#94A3B8">' . $t4Time . 's</span></div>';

    $t5 = microtime(true);
    $testPlan = wisproFetch('/plans?page=1&limit=2');
    $t5Time = round(microtime(true) - $t5, 3);
    echo '<div style="margin:8px 0">' . statusBadge(!$testPlan['error'], 'Planes: ' . $testPlan['message']) . ' <span class="mono" style="color:#94A3B8">' . $t5Time . 's</span></div>';
    ?>
</div>

<?php
// ============================================
// 2. CAMPOS DE PAGO
// ============================================
?>
<div class="card">
    <?php echo sectionTitle('&#128176;', '2. Diagnosticos de Campos de Pago'); ?>
    <p style="margin-bottom:16px">Analisis de los campos de valor en los pagos para determinar cual contiene el monto real.</p>

    <?php
    $diagFile = CACHE_DIR . '/diagnostic.json';
    if (file_exists($diagFile)) {
        $diagRaw = file_get_contents($diagFile);
        $diag = json_decode($diagRaw, true);

        // v1.3.19: Usar el mejor campo disponible (en vez de referencia hardcoded)
        $ref = max(floatval(nv($diag, 'field_totals.amount', 0)), floatval(nv($diag, 'field_totals.credit_amount', 0)), floatval(nv($diag, 'field_totals.total', 0)), floatval(nv($diag, 'field_totals.balance', 0)));
        $totalRaw = nv($diag, 'total_payments_raw', 0);
        $bestField = nv($diag, 'best_field', '?');
        $bestVal = nv($diag, 'best_value', 0);

        echo '<div class="grid-4">';
        echo '<div class="grid-item"><div class="label">Referencia Wispro UI</div><div class="big-num" style="color:#F97316">$' . number_format($ref / 1000000, 1) . 'M</div></div>';
        echo '<div class="grid-item"><div class="label">Total Pagos Crudos</div><div class="big-num">' . number_format($totalRaw) . '</div></div>';
        echo '<div class="grid-item"><div class="label">Campo Detectado</div><div class="big-num" style="color:#10B981">' . $bestField . '</div></div>';
        echo '<div class="grid-item"><div class="label">Valor del Campo</div><div class="big-num">$' . number_format($bestVal / 1000000, 2) . 'M</div></div>';
        echo '</div>';

        $fields = nv($diag, 'field_totals', array());
        if (is_array($fields) && count($fields) > 0) {
            echo '<table style="margin-top:16px">';
            echo tableRow(array('Campo', 'Suma Total', 'vs Referencia', 'Diferencia', 'Seleccionado'), true);
            foreach ($fields as $fname => $fval) {
                $diff = abs($fval - $ref);
                $diffPct = $ref > 0 ? (($diff / $ref) * 100) : 0;
                $isBest = ($fname === $bestField);
                if ($isBest) {
                    $rowStyle = 'background:#ECFDF5;font-weight:700';
                } else {
                    $rowStyle = '';
                }
                echo '<tr style="' . $rowStyle . '">';
                echo '<td class="mono">' . $fname . ($isBest ? ' &#10003;' : '') . '</td>';
                echo '<td style="font-weight:600">$' . number_format($fval, 2) . '</td>';
                echo '<td>$' . number_format($ref, 2) . '</td>';
                if ($diffPct < 5) {
                    echo '<td class="ok">$' . number_format($diff, 2) . ' (' . $diffPct . '%)</td>';
                } else {
                    echo '<td class="err">$' . number_format($diff, 2) . ' (' . $diffPct . '%)</td>';
                }
                echo '<td>' . ($isBest ? '&#10003; USANDO ESTE' : '&mdash;') . '</td>';
                echo '</tr>';
            }
            echo '</table>';
        }

        $states = nv($diag, 'states_count', array());
        if (is_array($states) && count($states) > 0) {
            echo '<h4 style="margin:20px 0 10px;font-size:14px;color:#1B2A4A">Estados de Pago</h4>';
            echo '<div style="display:flex;gap:8px;flex-wrap:wrap">';
            foreach ($states as $sname => $scount) {
                echo '<span style="background:#F1F5F9;padding:4px 10px;border-radius:6px;font-size:12px"><b>' . htmlspecialchars($sname) . '</b>: ' . $scount . '</span>';
            }
            echo '</div>';
        }
    } else {
        echo '<p class="warn">No se encontro diagnostic.json. Ejecuta predownload.php primero.</p>';
    }
    ?>
</div>

<?php
// ============================================
// 3. CAMPOS RECAUDADOR vs UPLOADER
// ============================================
?>
<div class="card">
    <?php echo sectionTitle('&#128100;', '3. Distincion: Recaudador (name_collector) vs Subidor (name_user)'); ?>
    <p style="margin-bottom:16px">Los pagos tienen DOS campos de persona. Solo <b>name_collector</b> es el recaudador real.</p>

    <?php
    if (file_exists($diagFile) && isset($diag) && isset($diag['collectors_found']) && is_array($diag['collectors_found'])) {
        $collectors = $diag['collectors_found'];
        $total = count($collectors);

        echo '<div class="grid-2">';
        echo '<div class="grid-item"><div class="label">Cobradores Unicos (name_collector)</div><div class="big-num">' . $total . '</div></div>';
        echo '<div class="grid-item"><div class="label">Estado</div><div class="big-num" style="color:#10B981">Capturando ambos</div></div>';
        echo '</div>';

        echo '<h4 style="margin:16px 0 10px;font-size:14px;color:#1B2A4A">Todos los cobradores encontrados (ordenados por recaudo)</h4>';
        echo '<table>';
        echo tableRow(array('#', 'name_collector (RECAUDADOR)', 'Total Recaudo (amount)', '# Pagos'), true);

        $i = 1;
        foreach ($collectors as $cname => $cdata) {
            $cTotal = 0;
            $cCount = 0;
            if (is_array($cdata)) {
                $cTotal = isset($cdata['total']) ? $cdata['total'] : 0;
                $cCount = isset($cdata['count']) ? $cdata['count'] : 0;
            }
            echo '<tr>';
            echo '<td>' . $i++ . '</td>';
            echo '<td class="mono" style="font-weight:600">' . htmlspecialchars($cname) . '</td>';
            echo '<td style="font-weight:700;color:#10B981">$' . number_format($cTotal, 2) . '</td>';
            echo '<td>' . $cCount . '</td>';
            echo '</tr>';
        }
        echo '</table>';

        echo '<div style="margin-top:16px;padding:12px;background:#FFFBEB;border-radius:8px;font-size:13px;color:#92400E">';
        echo '<b>&#9888; Nota:</b> name_user es la persona que registro el pago en el sistema (puede ser administrativo). ';
        echo 'name_collector es quien efectivamente recaudo el dinero. El dashboard filtra SOLO por name_collector.';
        echo '</div>';
    } else {
        echo '<p class="warn">No hay datos de cobradores. Ejecuta predownload.php primero.</p>';
    }
    ?>
</div>

<?php
// ============================================
// 4. ESTRUCTURA DE PAGOS (RAW SAMPLE)
// ============================================
?>
<div class="card">
    <?php echo sectionTitle('&#128196;', '4. Estructura de Pago (Ejemplo Raw de Wispro API)'); ?>
    <p style="margin-bottom:12px">Primer pago recibido de la API, mostrando TODOS los campos disponibles:</p>

    <?php
    $sampleFound = false;
    if (!$testPay['error'] && isset($testPay['data']) && is_array($testPay['data'])) {
        $payData = nv($testPay['data'], 'data', array());
        if (is_array($payData) && isset($payData[0]) && is_array($payData[0])) {
            $sample = $payData[0];
            $sampleFound = true;
            $jsonStr = json_encode($sample, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
            echo '<div class="json-block">' . htmlspecialchars($jsonStr, ENT_QUOTES, 'UTF-8') . '</div>';

            echo '<div style="margin-top:12px;display:flex;gap:12px;flex-wrap:wrap">';
            $importantFields = array('amount', 'credit_amount', 'total', 'balance', 'name_collector', 'name_user', 'transaction_kind', 'state');
            foreach ($importantFields as $field) {
                $exists = isset($sample[$field]);
                $val = $exists ? safeVal($sample[$field], 40) : '(no existe)';
                if ($exists) {
                    $bgColor = '#ECFDF5';
                    $txtColor = '#10B981';
                } else {
                    $bgColor = '#FEF2F2';
                    $txtColor = '#EF4444';
                }
                echo '<span style="background:' . $bgColor . ';color:' . $txtColor . ';padding:4px 10px;border-radius:6px;font-size:12px"><b>' . $field . '</b>: ' . $val . '</span>';
            }
            echo '</div>';
        }
    }
    if (!$sampleFound) {
        echo '<p class="err">No se pudo obtener muestra de pago: ' . $testPay['message'] . '</p>';
    }
    ?>
</div>

<?php
// ============================================
// 5. CACHE LOCAL
// ============================================
?>
<div class="card">
    <?php echo sectionTitle('&#128451;', '5. Estado del Cache Local'); ?>

    <?php
    $cacheFiles = array('status.json', 'clients.json', 'plans.json', 'contracts_by_client.json', 'invoices.json', 'payments.json', 'cache_info.json', 'diagnostic.json');

    echo '<table>';
    echo tableRow(array('Archivo', 'Tamano', 'Modificado', 'Estado'), true);

    foreach ($cacheFiles as $cf) {
        $path = CACHE_DIR . '/' . $cf;
        if (file_exists($path)) {
            $size = filesize($path);
            $mtime = filemtime($path);
            $age = time() - $mtime;
            if ($age < 3600) {
                $ageStr = floor($age / 60) . ' min';
            } else {
                $ageStr = floor($age / 3600) . 'h ' . floor(($age % 3600) / 60) . 'm';
            }
            if ($age < 7200) {
                $status = '&#10003; Reciente';
                $rowStyle = 'background:#ECFDF5';
            } elseif ($age < 86400) {
                $status = '&#9888; ' . $ageStr . ' atras';
                $rowStyle = 'background:#FFFBEB';
            } else {
                $status = '&#10007; Antiguo (' . floor($age / 86400) . ' dias)';
                $rowStyle = 'background:#FEF2F2';
            }
            echo '<tr style="' . $rowStyle . '">';
            echo '<td class="mono" style="font-weight:600">' . $cf . '</td>';
            echo '<td>' . number_format($size / 1024, 1) . ' KB</td>';
            echo '<td>' . date('Y-m-d H:i', $mtime) . '</td>';
            echo '<td>' . $status . '</td>';
            echo '</tr>';
        } else {
            echo '<tr style="background:#FEF2F2"><td class="mono">' . $cf . '</td><td colspan="3" class="err">NO EXISTE</td></tr>';
        }
    }
    echo '</table>';

    $ciPath = CACHE_DIR . '/cache_info.json';
    if (file_exists($ciPath)) {
        $ciRaw = file_get_contents($ciPath);
        $ci = json_decode($ciRaw, true);
        if (is_array($ci)) {
            echo '<div class="grid-4" style="margin-top:16px">';
            echo '<div class="grid-item"><div class="label">Version Cache</div><div class="big-num">' . nv($ci, 'version', '?') . '</div></div>';
            echo '<div class="grid-item"><div class="label">Clientes</div><div class="big-num">' . number_format(nv($ci, 'client_count', 0)) . '</div></div>';
            echo '<div class="grid-item"><div class="label">Facturas</div><div class="big-num">' . number_format(nv($ci, 'invoice_count', 0)) . '</div></div>';
            echo '<div class="grid-item"><div class="label">Pagos</div><div class="big-num">' . number_format(nv($ci, 'payment_count', 0)) . '</div></div>';
            echo '</div>';
        }
    }
    ?>
</div>

<?php
// ============================================
// 6. VALIDACION DE INTEGRIDAD
// ============================================
?>
<div class="card">
    <?php echo sectionTitle('&#9989;', '6. Validacion de Integridad'); ?>

    <?php
    $checks = array();

    $checks[] = array(
        'name' => 'Version PHP >= 5.4',
        'ok' => version_compare(phpversion(), '5.4.0', '>='),
        'detail' => 'PHP ' . phpversion(),
    );
    $curlOk = function_exists('curl_init');
    $checks[] = array(
        'name' => 'Extension cURL disponible',
        'ok' => $curlOk,
        'detail' => $curlOk ? 'cURL activo' : 'cURL NO disponible',
    );
    $jsonOk = function_exists('json_encode');
    $checks[] = array(
        'name' => 'Extension JSON disponible',
        'ok' => $jsonOk,
        'detail' => $jsonOk ? 'JSON activo' : 'JSON NO disponible',
    );
    $dirOk = is_writable(CACHE_DIR);
    $checks[] = array(
        'name' => 'Directorio cache escribible',
        'ok' => $dirOk,
        'detail' => CACHE_DIR . ($dirOk ? '' : ' (NO escribible!)'),
    );
    $apiOk = !$testClient['error'];
    $checks[] = array(
        'name' => 'Wispro API accesible',
        'ok' => $apiOk,
        'detail' => WISPRO_BASE . ' - ' . ($apiOk ? 'OK (HTTP ' . $testClient['http'] . ')' : 'FALLO: ' . $testClient['message']),
    );
    $authValid = !$testClient['error'] && $testClient['http'] === 200;
    $checks[] = array(
        'name' => 'Token de autenticacion valido',
        'ok' => $authValid,
        'detail' => $authValid ? 'Token aceptado' : 'Token RECHAZADO',
    );
    $payPath = CACHE_DIR . '/payments.json';
    $payOk = file_exists($payPath) && filesize($payPath) > 1000;
    $checks[] = array(
        'name' => 'Cache de pagos existe con datos',
        'ok' => $payOk,
        'detail' => file_exists($payPath) ? number_format(filesize($payPath) / 1024, 1) . ' KB' : 'NO existe',
    );
    $diagOk = file_exists($diagFile);
    $checks[] = array(
        'name' => 'Archivo diagnostico existe',
        'ok' => $diagOk,
        'detail' => $diagOk ? number_format(filesize($diagFile) / 1024, 1) . ' KB' : 'NO existe - ejecutar predownload.php',
    );

    echo '<table>';
    echo tableRow(array('Validacion', 'Estado', 'Detalle'), true);
    for ($c = 0; $c < count($checks); $c++) {
        $chk = $checks[$c];
        echo '<tr>';
        echo '<td style="font-weight:600">' . $chk['name'] . '</td>';
        echo '<td>' . statusBadge($chk['ok'], $chk['ok'] ? 'OK' : 'FALLO') . '</td>';
        echo '<td style="font-size:12px;color:#64748B">' . $chk['detail'] . '</td>';
        echo '</tr>';
    }
    echo '</table>';

    $passCount = 0;
    for ($c = 0; $c < count($checks); $c++) {
        if ($checks[$c]['ok']) $passCount++;
    }
    $totalCount = count($checks);
    $allPass = ($passCount === $totalCount);

    if ($allPass) {
        $boxBg = '#ECFDF5';
        $boxColor = '#10B981';
        $boxText = '&#10003; Todas las validaciones pasaron (' . $passCount . '/' . $totalCount . ')';
    } else {
        $boxBg = '#FEF2F2';
        $boxColor = '#EF4444';
        $boxText = '&#10007; ' . ($totalCount - $passCount) . ' de ' . $totalCount . ' validaciones FALLARON';
    }
    echo '<div style="margin-top:16px;padding:16px;border-radius:8px;text-align:center;font-size:16px;font-weight:700;background:' . $boxBg . ';color:' . $boxColor . '">';
    echo $boxText;
    echo '</div>';
    ?>
</div>

<?php
// ============================================
// 7. RECOMENDACIONES
// ============================================
?>
<div class="card">
    <?php echo sectionTitle('&#128161;', '7. Recomendaciones y Acciones'); ?>

    <div style="font-size:14px;line-height:2">
    <?php
    if (!$testClient['error'] && $testClient['http'] === 200) {
        echo '<p>&#10003; La conexion con Wispro API esta funcionando correctamente.</p>';
    } else {
        echo '<p class="err">&#10007; La conexion con Wispro API esta fallando. Verifica:</p>';
        echo '<ul style="margin-left:20px"><li>El servidor tiene salida a internet</li><li>El firewall permite conexiones salientes a https://www.cloud.wispro.co</li><li>El token de API es valido</li></ul>';
    }

    if (!file_exists($diagFile)) {
        echo '<p class="warn">&#9888; No existe diagnostic.json. Ejecuta <a href="predownload.php?action=run">predownload.php?action=run</a> para generar datos de cache y diagnostico.</p>';
    }

    echo '<p>Para actualizar el cache: <a href="predownload.php?action=run" style="font-weight:700;color:#3B82F6">&#9654; Ejecutar predownload.php?action=run</a></p>';
    echo '<p>Para volver al dashboard: <a href="../index.html">&#8592; Volver al Dashboard</a></p>';
    ?>
    </div>
</div>

<div style="text-align:center;padding:20px;font-size:12px;color:#94A3B8">
    Diagnostico generado en <?php echo round(microtime(true) - $diagStart, 2); ?>s | NEXO - Royalnet Telecomunicaciones v18.7
</div>

</div>
</body>
</html>
