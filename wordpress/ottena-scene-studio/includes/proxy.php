<?php
/**
 * The Gemini proxy, kept light on the server:
 *
 * - The request body is forwarded as it arrives, never decoded. The answer (a 4K image is 20 MB or more of
 *   base64) is streamed straight back to the browser as it comes in, never decoded or re-encoded, so PHP
 *   uses almost no CPU or memory. The browser reads Google's answer itself.
 * - Only so many requests run at once across the whole site (Settings, Scene Studio). A request that finds
 *   every slot taken is answered "busy" at once, and the browser waits and tries again: no PHP process sits
 *   waiting for a slot.
 * - While waiting for Google, a space is sent every 10 seconds (valid before JSON). That keeps proxies from
 *   timing out, and it is how PHP notices a closed tab: the request to Google is then dropped.
 */

if (!defined('ABSPATH')) {
	exit;
}

/** How many requests to Google may run at once, site-wide. */
function oss_max_requests() {
	return max(1, min(3, (int) get_option('oss_max_requests', 2)));
}

/**
 * Takes one of the request slots: an exclusive lock on a small file, released when the request ends,
 * even if PHP is killed. Returns the lock handle (keep it open), null when every slot is taken, or true
 * when the server cannot lock files (then there is no cap rather than no service).
 */
function oss_take_slot($dir, $max) {
	if (!is_dir($dir)) {
		@mkdir($dir, 0755, true);
		@file_put_contents($dir . '/index.php', "<?php\n// Silence is golden.\n");
	}
	for ($i = 1; $i <= $max; $i++) {
		$handle = @fopen($dir . '/slot-' . $i . '.lock', 'c');
		if (!$handle) {
			return true;
		}
		$would_block = 0;
		if (flock($handle, LOCK_EX | LOCK_NB, $would_block)) {
			return $handle;
		}
		fclose($handle);
		if (!$would_block) {
			return true;
		}
	}
	return null;
}

function oss_slot_dir() {
	$uploads = wp_upload_dir(null, false);
	return trailingslashit($uploads['basedir']) . 'oss-slots';
}

/**
 * Sends $body to Google and streams the answer to the browser as it arrives, then exits. Errors before
 * anything was sent go out as a Gemini-style {"error": {...}} body; Google's own errors pass through as
 * they are. The HTTP status is 200 either way: the browser reads the error from the body.
 */
function oss_stream_gemini($url, $key, $body) {
	while (ob_get_level() > 0) {
		ob_end_clean();
	}
	ignore_user_abort(true);
	if (function_exists('set_time_limit')) {
		@set_time_limit(320);
	}
	if (!headers_sent()) {
		header('Content-Type: application/json; charset=utf-8');
		header('Cache-Control: no-store');
		header('X-Accel-Buffering: no');
		header('X-LiteSpeed-Cache-Control: no-cache');
	}
	$sent = false;
	$last_space = time();
	$aborted = false;
	$curl = curl_init($url);
	$options = array(
		CURLOPT_POST           => true,
		CURLOPT_POSTFIELDS     => $body,
		CURLOPT_HTTPHEADER     => array('Content-Type: application/json', 'x-goog-api-key: ' . $key, 'Expect:'),
		CURLOPT_CONNECTTIMEOUT => 20,
		CURLOPT_TIMEOUT        => 300,
		CURLOPT_WRITEFUNCTION  => function ($curl, $chunk) use (&$sent, &$aborted) {
			echo $chunk;
			flush();
			$sent = true;
			if (connection_aborted()) {
				$aborted = true;
				return 0;
			}
			return strlen($chunk);
		},
		CURLOPT_NOPROGRESS       => false,
		CURLOPT_XFERINFOFUNCTION => function () use (&$sent, &$last_space, &$aborted) {
			if (!$sent && time() - $last_space >= 10) {
				echo ' ';
				flush();
				$last_space = time();
			}
			if (connection_aborted()) {
				$aborted = true;
				return 1;
			}
			return 0;
		},
	);
	if (defined('ABSPATH') && defined('WPINC') && file_exists(ABSPATH . WPINC . '/certificates/ca-bundle.crt')) {
		$options[CURLOPT_CAINFO] = ABSPATH . WPINC . '/certificates/ca-bundle.crt';
	}
	curl_setopt_array($curl, $options);
	$ok = curl_exec($curl);
	if ($ok === false && !$sent && !$aborted) {
		echo json_encode(array('error' => array(
			'code'    => 502,
			'message' => 'Google could not be reached from your server: ' . curl_error($curl),
		)));
	}
	curl_close($curl);
	return $aborted ? 'aborted' : ($ok === false ? 'failed' : 'done');
}
