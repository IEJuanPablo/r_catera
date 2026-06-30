<?php
/**
 * NEXO Cartera v1.3.19 — Rate Limiter Helper
 * Royalnet Telecomunicaciones
 *
 * Funciones reutilizables de rate limiting y seguridad.
 * Compatible con PHP 5.4+ (sin ??, sin []).
 */

if (!function_exists('nexo_check_rate_limit')) {
    /**
     * Verifica rate limiting basado en IP.
     * Retorna true si la petición debe ser bloqueada.
     */
    function nexo_check_rate_limit($maxRequests = 0, $windowSeconds = 60) {
        if ($maxRequests <= 0) return false;

        $ip = isset($_SERVER['REMOTE_ADDR']) ? $_SERVER['REMOTE_ADDR'] : 'unknown';
        $rateFile = sys_get_temp_dir() . '/nexo_rate_' . md5($ip) . '.json';
        $now = time();

        $rateData = array('requests' => array(), 'window_start' => $now);

        if (file_exists($rateFile)) {
            $raw = @file_get_contents($rateFile);
            if ($raw) {
                $decoded = @json_decode($raw, true);
                if (is_array($decoded)) {
                    $rateData = $decoded;
                }
            }
        }

        if ($now - $rateData['window_start'] > $windowSeconds) {
            $rateData = array('requests' => array(), 'window_start' => $now);
        }

        $rateData['requests'][] = $now;
        $requestCount = count($rateData['requests']);

        @file_put_contents($rateFile, json_encode($rateData), LOCK_EX);

        return ($requestCount > $maxRequests);
    }
}

if (!function_exists('nexo_set_cors_headers')) {
    /**
     * Establece headers CORS basados en la configuración.
     */
    function nexo_set_cors_headers() {
        $origin = isset($_SERVER['HTTP_ORIGIN']) ? $_SERVER['HTTP_ORIGIN'] : '';

        if (defined('CORS_ALLOWED_ORIGINS') && CORS_ALLOWED_ORIGINS === '*') {
            header('Access-Control-Allow-Origin: *');
        } elseif (defined('CORS_ALLOWED_ORIGINS') && CORS_ALLOWED_ORIGINS !== '') {
            $allowedList = array_map('trim', explode(',', CORS_ALLOWED_ORIGINS));
            if (in_array($origin, $allowedList)) {
                header('Access-Control-Allow-Origin: ' . $origin);
            }
        } else {
            header('Access-Control-Allow-Origin: *');
        }

        header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
        header('Access-Control-Allow-Headers: Content-Type');
    }
}

if (!function_exists('nexo_check_ip_whitelist')) {
    /**
     * Verifica si la IP actual está en la lista blanca.
     * Retorna true si el acceso es permitido.
     */
    function nexo_check_ip_whitelist() {
        if (!defined('ALLOWED_IPS') || ALLOWED_IPS === '') {
            return true;
        }

        $ip = isset($_SERVER['REMOTE_ADDR']) ? $_SERVER['REMOTE_ADDR'] : '';
        $allowedIps = array_map('trim', explode(',', ALLOWED_IPS));

        if ($ip === '') return true;
        return in_array($ip, $allowedIps);
    }
}

if (!function_exists('nexo_load_config')) {
    /**
     * Carga config.php desde la raíz del proyecto.
     * Retorna true si se cargó correctamente.
     */
    function nexo_load_config() {
        $configPaths = array(
            dirname(__DIR__) . '/config.php',
            __DIR__ . '/config.php',
        );

        foreach ($configPaths as $path) {
            if (file_exists($path)) {
                require_once $path;
                return true;
            }
        }
        return false;
    }
}

if (!function_exists('nexo_curl_setopt_ssl')) {
    /**
     * Configura SSL para cURL según la configuración.
     */
    function nexo_curl_setopt_ssl($ch) {
        $verify = defined('SSL_VERIFY_PEER') ? SSL_VERIFY_PEER : true;
        curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, $verify);
        if ($verify && file_exists('/etc/ssl/certs/ca-certificates.crt')) {
            curl_setopt($ch, CURLOPT_CAINFO, '/etc/ssl/certs/ca-certificates.crt');
        }
    }
}
