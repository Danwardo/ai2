<?php
// The plugin's proxy functions outside WordPress. ?max=slots, ?target=fake Google query string.
define('ABSPATH', __DIR__ . '/');
function get_option($name, $default = false) { return isset($_GET['max']) ? (int) $_GET['max'] : $default; }
function wp_upload_dir() { return ['basedir' => __DIR__ . '/uploads']; }
function trailingslashit($s) { return rtrim($s, '/') . '/'; }
require __DIR__ . '/../../wordpress/ottena-scene-studio/includes/proxy.php';
$started = microtime(true);
$slot = oss_take_slot(oss_slot_dir(), oss_max_requests());
if (!$slot) { http_response_code(503); echo json_encode(['code' => 'oss_busy']); exit; }
$port = $_GET['port'] ?? '8901';
$result = oss_stream_gemini("http://127.0.0.1:$port/?" . ($_GET['target'] ?? ''), 'test-key', file_get_contents('php://input'));
file_put_contents(__DIR__ . '/proxy.log', sprintf("%s %s after %.1fs, peak memory %.1f MB\n", date('H:i:s'), $result, microtime(true) - $started, memory_get_peak_usage(true) / 1048576), FILE_APPEND);
