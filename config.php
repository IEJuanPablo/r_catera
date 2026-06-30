<?php
/**
 * NEXO Cartera v1.3.19 — Configuración Centralizada
 * Royalnet Telecomunicaciones
 *
 * Archivo de configuración central. Todos los archivos PHP y JS leen
 * la configuración desde aquí. NO debes incluir este archivo en el
 * repositorio público ni compartirlo.
 *
 * IMPORTANTE: Cambia el WISPRO_TOKEN si el actual es revocado.
 *
 * v1.3.21: Configuración centralizada para NEXO Cartera.
 */

// ============================================================================
// WISPRO API
// ============================================================================
define('WISPRO_TOKEN', 'd9b0cc7c-732e-401c-a795-5f02daddad40');
define('WISPRO_BASE', 'https://www.cloud.wispro.co/api/v1');

// ============================================================================
// CORS — Orígenes permitidos
// ============================================================================
// Cambia esto por el dominio real de tu despliegue.
// '*' permite cualquier origen (menos seguro).
// Ejemplo: 'https://cartera.royalnet.com.co,https://www.royalnet.com.co'
define('CORS_ALLOWED_ORIGINS', '*');

// ============================================================================
// SSL VERIFICATION
// ============================================================================
// true = verifica certificados SSL (recomendado en producción)
// false = desactiva verificación (solo para debugging)
define('SSL_VERIFY_PEER', true);

// ============================================================================
// RATE LIMITING
// ============================================================================
// Máximo de peticiones por IP en la ventana de tiempo.
// 0 = sin límite (comportamiento original)
define('RATE_LIMIT_MAX', 30);
define('RATE_LIMIT_WINDOW', 60); // segundos

// ============================================================================
// CACHE
// ============================================================================
define('CACHE_FRESH_SECONDS', 7200); // 2 horas

// ============================================================================
// SEGURIDAD
// ============================================================================
// Lista de IPs permitidas para endpoints de descarga (vacía = sin restricción)
define('ALLOWED_IPS', ''); // Ejemplo: '192.168.1.100,10.0.0.1'
