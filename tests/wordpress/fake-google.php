<?php
// Fake Google: waits, then answers like generateContent. ?delay=seconds, ?status=429 for an error.
$delay = (int) ($_GET['delay'] ?? 0);
$status = (int) ($_GET['status'] ?? 200);
$body = file_get_contents('php://input');
file_put_contents(__DIR__ . '/google.log', date('H:i:s') . " got " . strlen($body) . " bytes key=" . ($_SERVER['HTTP_X_GOOG_API_KEY'] ?? '-') . "\n", FILE_APPEND);
for ($i = 0; $i < $delay * 10; $i++) { usleep(100000); }
http_response_code($status);
header('Content-Type: application/json');
if ($status !== 200) { echo json_encode(['error' => ['code' => $status, 'message' => 'Your prepayment credits are depleted.', 'status' => 'RESOURCE_EXHAUSTED']]); exit; }
$image = base64_encode(random_bytes(6 * 1024 * 1024));
echo json_encode(['candidates' => [['content' => ['parts' => [['inlineData' => ['mimeType' => 'image/png', 'data' => 'thought'], 'thought' => true], ['inlineData' => ['mimeType' => 'image/png', 'data' => $image]]]], 'finishReason' => 'STOP']]]);
file_put_contents(__DIR__ . '/google.log', date('H:i:s') . " answered\n", FILE_APPEND);
