<?php
/**
 * NEXO Cartera v1.3.21 — Installer
 * Royalnet Telecomunicaciones
 *
 * Creates required directories, validates permissions, checks PHP extensions,
 * generates .htaccess if missing, and runs a full diagnostic.
 *
 * Execute: http://tuservidor.com/Cartera/install.php
 * After installation, DELETE this file for security.
 *
 * Compatible with PHP 5.4+, PHP 7.x, PHP 8.x
 */

header('Content-Type: text/html; charset=utf-8');

$baseDir = __DIR__;
$uploadDir = $baseDir . '/uploads/agencia_externa/';
$results = array();
$errors = array();
$success = array();

// ============================================================================
// STEP 1: PHP Version Check
// ============================================================================
$phpVer = phpversion();
$phpOk = version_compare($phpVer, '5.4.0', '>=');
$results[] = array(
    'name' => 'Version PHP',
    'ok' => $phpOk,
    'detail' => 'PHP ' . $phpVer . ($phpOk ? ' — OK' : ' — FALLO (requiere >= 5.4)')
);
if (!$phpOk) { $errors[] = 'PHP version ' . $phpVer . ' no es compatible. Se requiere PHP 5.4 o superior.'; }

// ============================================================================
// STEP 2: Required Extensions
// ============================================================================
$extensions = array(
    'ZipArchive' => array('class' => 'ZipArchive', 'required' => true, 'reason' => 'Para procesar archivos .xlsx'),
    'SimpleXML' => array('class' => 'SimpleXMLElement', 'required' => true, 'reason' => 'Para parsear XML dentro de xlsx'),
    'JSON' => array('function' => 'json_encode', 'required' => true, 'reason' => 'Para codificar datos'),
    'mbstring' => array('function' => 'mb_strlen', 'required' => false, 'reason' => 'Para caracteres Unicode'),
    'curl' => array('function' => 'curl_init', 'required' => false, 'reason' => 'Para APIs externas (Wispro)'),
);

foreach ($extensions as $name => $ext) {
    $available = false;
    if (isset($ext['class'])) {
        $available = class_exists($ext['class']);
    } elseif (isset($ext['function'])) {
        $available = function_exists($ext['function']);
    }
    $results[] = array(
        'name' => 'Extension: ' . $name,
        'ok' => $available,
        'detail' => $available ? 'Disponible' : 'NO DISPONIBLE' . ($ext['required'] ? ' — REQUERIDA: ' . $ext['reason'] : ' (opcional: ' . $ext['reason'] . ')')
    );
    if (!$available && $ext['required']) {
        $errors[] = 'Extension requerida faltante: ' . $name . '. Instala: php-' . strtolower($name);
    }
}

// ============================================================================
// STEP 3: Create Upload Directory
// ============================================================================
$dirsToCreate = array(
    $baseDir . '/uploads' => 'uploads/',
    $uploadDir => 'uploads/agencia_externa/',
    $baseDir . '/cache' => 'cache/',
);

foreach ($dirsToCreate as $dirPath => $dirLabel) {
    if (!is_dir($dirPath)) {
        $created = @mkdir($dirPath, 0755, true);
        if ($created) {
            $results[] = array('name' => 'Directorio: ' . $dirLabel, 'ok' => true, 'detail' => 'Creado exitosamente: ' . $dirPath);
            $success[] = 'Directorio ' . $dirLabel . ' creado.';
        } else {
            $results[] = array('name' => 'Directorio: ' . $dirLabel, 'ok' => false, 'detail' => 'NO se pudo crear: ' . $dirPath . '. Verifica permisos.');
            $errors[] = 'No se pudo crear el directorio ' . $dirLabel . ' en ' . $dirPath;
        }
    } else {
        $writable = is_writable($dirPath);
        $results[] = array('name' => 'Directorio: ' . $dirLabel, 'ok' => $writable, 'detail' => 'Existe' . ($writable ? ' — escribible' : ' — NO escribible. Ejecuta: chmod 755 ' . $dirPath));
        if (!$writable) {
            $errors[] = 'Directorio ' . $dirLabel . ' no es escribible. Cambia permisos: chmod 755 ' . $dirPath;
        }
    }
}

// ============================================================================
// STEP 4: Create/Guard .htaccess
// ============================================================================
$htaccessPath = $baseDir . '/.htaccess';
if (!file_exists($htaccessPath)) {
    $htaccessContent = "# NEXO Cartera - Security & CORS\n";
    $htaccessContent .= "# display_errors y display_startup_errors se configuran via PHP ini_set()\n\n";
    $htaccessContent .= "# CORS headers\n";
    $htaccessContent .= "<IfModule mod_headers.c>\n";
    $htaccessContent .= "    # CORS: Configurar dominio permitido (ver config.php CORS_ALLOWED_ORIGINS)\n";
    $htaccessContent .= "    # Header set Access-Control-Allow-Origin \"*\"\n";
    $htaccessContent .= "    Header set Access-Control-Allow-Methods \"GET, POST, OPTIONS\"\n";
    $htaccessContent .= "    Header set Access-Control-Allow-Headers \"Content-Type\"\n";
    $htaccessContent .= "</IfModule>\n\n";
    $htaccessContent .= "# Upload limit: 50 MB\n";
    $htaccessContent .= "LimitRequestBody 52428800\n";
    $htaccessContent .= "# upload_max_filesize y post_max_size se configuran en .user.ini o php.ini\n";

    $written = @file_put_contents($htaccessPath, $htaccessContent);
    if ($written !== false) {
        $results[] = array('name' => 'Archivo .htaccess', 'ok' => true, 'detail' => 'Creado con display_errors=0, CORS y limite 50MB');
        $success[] = '.htaccess creado con configuracion de seguridad.';
    } else {
        $results[] = array('name' => 'Archivo .htaccess', 'ok' => false, 'detail' => 'NO se pudo crear. Crea manualmente o verifica permisos.');
        $errors[] = 'No se pudo crear .htaccess. Verifica permisos de escritura en ' . $baseDir;
    }
} else {
    $results[] = array('name' => 'Archivo .htaccess', 'ok' => true, 'detail' => 'Ya existe');
}

// ============================================================================
// STEP 5: Create index.html guard for directories
// ============================================================================
$indexFiles = array(
    $baseDir . '/uploads/index.html' => 'uploads/',
    $uploadDir . 'index.html' => 'uploads/agencia_externa/',
);
foreach ($indexFiles as $indexPath => $dirLabel) {
    if (!file_exists($indexPath)) {
        @file_put_contents($indexPath, '<!-- NEXO - Acceso denegado -->');
    }
}

// ============================================================================
// STEP 6: Write Permission Test
// ============================================================================
$testFile = $uploadDir . '.install_test_' . time() . '.tmp';
$testWrite = @file_put_contents($testFile, 'NEXO_INSTALL_TEST');
$testRead = $testWrite !== false ? @file_get_contents($testFile) : false;
$testDelete = @unlink($testFile);
$writeOk = $testWrite !== false && $testRead === 'NEXO_INSTALL_TEST' && $testDelete;
$results[] = array(
    'name' => 'Test de escritura',
    'ok' => $writeOk,
    'detail' => $writeOk ? 'Escritura, lectura y borrado exitosos en ' . $uploadDir : 'FALLO. El directorio no permite escritura.'
);
if (!$writeOk) {
    $errors[] = 'Test de escritura fallo en ' . $uploadDir . '. Verifica permisos del directorio.';
}

// ============================================================================
// STEP 7: Disk Space
// ============================================================================
$diskFree = @disk_free_space($baseDir);
$diskTotal = @disk_total_space($baseDir);
$diskFreeMB = $diskFree !== false ? round($diskFree / 1048576) : 0;
$diskTotalMB = $diskTotal !== false ? round($diskTotal / 1048576) : 0;
$diskOk = $diskFreeMB > 50;
$results[] = array(
    'name' => 'Espacio en disco',
    'ok' => $diskOk,
    'detail' => 'Libre: ' . $diskFreeMB . ' MB de ' . $diskTotalMB . ' MB' . ($diskOk ? '' : ' — POCO ESPACIO')
);
if (!$diskOk) {
    $errors[] = 'Solo ' . $diskFreeMB . ' MB libres en disco. Se recomienda al menos 50 MB.';
}

// ============================================================================
// STEP 8: Upload limits
// ============================================================================
$maxUpload = ini_get('upload_max_filesize');
$maxPost = ini_get('post_max_size');
$maxExec = ini_get('max_execution_time');
$memoryLimit = ini_get('memory_limit');
$results[] = array('name' => 'upload_max_filesize', 'ok' => true, 'detail' => $maxUpload);
$results[] = array('name' => 'post_max_size', 'ok' => true, 'detail' => $maxPost);
$results[] = array('name' => 'max_execution_time', 'ok' => true, 'detail' => $maxExec . 's');
$results[] = array('name' => 'memory_limit', 'ok' => true, 'detail' => $memoryLimit);

// ============================================================================
// RENDER HTML REPORT
// ============================================================================
$allOk = (count($errors) === 0);
$passCount = 0;
foreach ($results as $r) { if ($r['ok']) $passCount++; }
$totalCount = count($results);
?>
<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>NEXO Cartera v1.3.21 — Instalador</title>
<style>
    * { margin:0; padding:0; box-sizing:border-box; }
    body { font-family:'Segoe UI',system-ui,-apple-system,sans-serif; background:#040E1A; color:#E2E8F0; line-height:1.6; min-height:100vh; }
    .container { max-width:800px; margin:0 auto; padding:30px 20px; }
    .header { text-align:center; padding:40px 20px; margin-bottom:30px; }
    .header h1 { font-size:28px; font-weight:800; background:linear-gradient(135deg,#0686FF,#7C3AED); -webkit-background-clip:text; -webkit-text-fill-color:transparent; margin-bottom:8px; }
    .header p { color:#5A6E88; font-size:14px; }
    .card { background:rgba(15,23,42,0.8); border:1px solid rgba(6,134,255,0.15); border-radius:12px; padding:24px; margin-bottom:20px; }
    .card h2 { font-size:18px; margin-bottom:16px; color:#0686FF; }
    .check-row { display:flex; align-items:center; padding:10px 0; border-bottom:1px solid rgba(255,255,255,0.05); }
    .check-row:last-child { border-bottom:none; }
    .check-icon { width:24px; height:24px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:14px; font-weight:bold; margin-right:12px; flex-shrink:0; }
    .check-ok { background:rgba(16,185,129,0.2); color:#10B981; }
    .check-fail { background:rgba(239,68,68,0.2); color:#EF4444; }
    .check-name { font-weight:600; flex:1; }
    .check-detail { font-size:12px; color:#94A3B8; margin-top:2px; }
    .summary { text-align:center; padding:24px; border-radius:12px; margin-bottom:20px; }
    .summary-ok { background:rgba(16,185,129,0.1); border:1px solid rgba(16,185,129,0.3); }
    .summary-fail { background:rgba(239,68,68,0.1); border:1px solid rgba(239,68,68,0.3); }
    .summary h2 { font-size:24px; margin-bottom:8px; }
    .summary-ok h2 { color:#10B981; }
    .summary-fail h2 { color:#EF4444; }
    .actions { text-align:center; margin-top:24px; }
    .btn { display:inline-block; padding:12px 28px; border-radius:8px; font-size:14px; font-weight:600; text-decoration:none; margin:6px; cursor:pointer; border:none; }
    .btn-primary { background:linear-gradient(135deg,#0686FF,#7C3AED); color:#fff; }
    .btn-primary:hover { opacity:0.9; }
    .btn-outline { background:transparent; border:1px solid #0686FF; color:#0686FF; }
    .btn-danger { background:transparent; border:1px solid #EF4444; color:#EF4444; }
    .warn-box { background:rgba(245,158,11,0.1); border:1px solid rgba(245,158,11,0.3); border-radius:8px; padding:16px; margin:12px 0; color:#F59E0B; font-size:13px; }
    .error-box { background:rgba(239,68,68,0.1); border:1px solid rgba(239,68,68,0.3); border-radius:8px; padding:16px; margin:12px 0; color:#EF4444; font-size:13px; }
    .error-box li { margin-left:20px; margin-top:4px; }
    .footer { text-align:center; padding:20px; color:#5A6E88; font-size:12px; margin-top:30px; border-top:1px solid rgba(255,255,255,0.05); }
</style>
</head>
<body>
<div class="container">

<div class="header">
    <h1>NEXO Cartera — Instalador</h1>
    <p>Royalnet Telecomunicaciones &bull; v1.3.21 &bull; <?php echo date('Y-m-d H:i:s'); ?></p>
</div>

<!-- SUMMARY -->
<div class="summary <?php echo $allOk ? 'summary-ok' : 'summary-fail'; ?>">
    <h2><?php echo $allOk ? '&#10003; Instalacion Completa' : '&#10007; Se Encontraron Errores'; ?></h2>
    <p><?php echo $passCount . ' de ' . $totalCount . ' checks pasaron' . (count($errors) > 0 ? ' — ' . count($errors) . ' errores criticos' : ''); ?></p>
</div>

<?php if (count($errors) > 0): ?>
<div class="error-box">
    <strong>Errores criticos:</strong>
    <ul>
    <?php foreach ($errors as $e): ?>
        <li><?php echo htmlspecialchars($e); ?></li>
    <?php endforeach; ?>
    </ul>
</div>
<?php endif; ?>

<?php if (count($success) > 0): ?>
<div style="background:rgba(16,185,129,0.1);border:1px solid rgba(16,185,129,0.3);border-radius:8px;padding:16px;margin:12px 0;color:#10B981;font-size:13px;">
    <strong>Acciones completadas:</strong>
    <ul>
    <?php foreach ($success as $s): ?>
        <li><?php echo htmlspecialchars($s); ?></li>
    <?php endforeach; ?>
    </ul>
</div>
<?php endif; ?>

<!-- CHECKS DETAIL -->
<div class="card">
    <h2>&#9881; Resultados de la Verificacion</h2>
    <?php foreach ($results as $r): ?>
    <div class="check-row">
        <div class="check-icon <?php echo $r['ok'] ? 'check-ok' : 'check-fail'; ?>">
            <?php echo $r['ok'] ? '&#10003;' : '&#10007;'; ?>
        </div>
        <div style="flex:1">
            <div class="check-name"><?php echo htmlspecialchars($r['name']); ?></div>
            <div class="check-detail"><?php echo htmlspecialchars($r['detail']); ?></div>
        </div>
    </div>
    <?php endforeach; ?>
</div>

<!-- ACTIONS -->
<div class="actions">
    <?php if ($allOk): ?>
        <a href="index.html" class="btn btn-primary">&#9654; Ir al Dashboard</a>
    <?php else: ?>
        <a href="install.php" class="btn btn-primary">&#8635; Reintentar Instalacion</a>
    <?php endif; ?>
    <a href="upload_agencia.php?action=diagnostico" class="btn btn-outline">&#9878; Ver Diagnostico JSON</a>
</div>

<?php if ($allOk): ?>
<div class="warn-box">
    &#9888; <strong>SEGURIDAD:</strong> Despues de verificar que todo funciona, <strong>elimina</strong> el archivo <code>install.php</code> del servidor. No es necesario conservarlo despues de la instalacion.
    <br><br>
    <button class="btn btn-danger" onclick="if(confirm('Eliminar install.php? Esta accion no se puede deshacer.')){window.location.href='install.php?action=delete_self';}">&#128465; Eliminar install.php</button>
</div>
<?php endif; ?>

<div class="footer">
    NEXO Cartera v1.3.21 &bull; Royalnet Telecomunicaciones &bull; IONIC v22.0
</div>

</div>

<?php
// v1.3.21: Self-delete action with lock file protection
if (isset($_GET['action']) && $_GET['action'] === 'delete_self') {
    // Verify installation is complete before allowing deletion
    $lockFile = $baseDir . '/.install_lock';
    if (file_exists($lockFile)) {
        @unlink(__FILE__);
        @unlink($lockFile);
        header('Location: index.html');
        exit;
    } else {
        die('Accion no permitida. La instalacion no esta completa.');
    }
}

// v1.3.21: Create lock file after successful installation
if ($allOk) {
    $lockContent = json_encode(array(
        'installed_at' => date('Y-m-d H:i:s'),
        'php_version' => phpversion(),
        'version' => '1.3.19',
    ));
    @file_put_contents($baseDir . '/.install_lock', $lockContent);
}
?>
</body>
</html>
