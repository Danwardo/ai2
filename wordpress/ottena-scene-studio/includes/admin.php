<?php
/**
 * Admin: the Scene Studio page (Products, Scene Studio), its settings page (Settings, Scene Studio) and
 * keeping generated images that are still awaiting review out of the media library.
 */

if (!defined('ABSPATH')) {
	exit;
}

/** Models the studio asks for, checked on the settings page. */
const OSS_MODELS = array(
	'gemini-3-pro-image'         => 'Nano Banana Pro',
	'gemini-3-pro-image-preview' => 'Nano Banana Pro (preview id, used if the first is missing)',
	'gemini-nano-banana-2.1'     => 'Nano Banana 2.1',
	'gemini-4-hydrogen'          => 'Text model (scene descriptions and file names)',
);

add_action('admin_menu', 'oss_admin_menu');

function oss_admin_menu() {
	if (class_exists('WooCommerce')) {
		$hook = add_submenu_page('edit.php?post_type=product', 'Scene Studio', 'Scene Studio', 'edit_products', 'ottena-scene-studio', '__return_null');
		if ($hook) {
			add_action('load-' . $hook, 'oss_render_studio');
		}
	}
	add_options_page('Scene Studio', 'Scene Studio', 'manage_options', 'ottena-scene-studio-settings', 'oss_render_settings');
}

add_action('admin_notices', function () {
	if (!class_exists('WooCommerce') && current_user_can('activate_plugins')) {
		echo '<div class="notice notice-error"><p>Ottena Scene Studio needs WooCommerce to be active.</p></div>';
	}
});

add_filter('plugin_action_links_' . plugin_basename(OSS_FILE), function ($links) {
	array_unshift($links,
		'<a href="' . esc_url(admin_url('edit.php?post_type=product&page=ottena-scene-studio')) . '">Open Scene Studio</a>',
		'<a href="' . esc_url(admin_url('options-general.php?page=ottena-scene-studio-settings')) . '">Settings</a>'
	);
	return $links;
});

/**
 * The studio gets a page of its own, outside the admin chrome, so its styles and WordPress's do not
 * collide. It is the same app as in AI Studio, with this config.
 */
function oss_render_studio() {
	if (!oss_can_use()) {
		wp_die('You need permission to edit products and upload files to use Scene Studio.');
	}
	$head = OSS_DIR . 'app/head.html';
	$script = OSS_DIR . 'app/scene-studio.js';
	if (!file_exists($head) || !file_exists($script)) {
		wp_die('Scene Studio\'s app files are missing. Install the plugin from its zip file, which includes them.');
	}
	$config = array(
		'rest'        => esc_url_raw(rest_url('ottena-scene/v1/')),
		'nonce'       => wp_create_nonce('wp_rest'),
		'adminUrl'    => admin_url('edit.php?post_type=product'),
		'settingsUrl' => admin_url('options-general.php?page=ottena-scene-studio-settings'),
		'siteName'    => get_bloginfo('name'),
		'hasKey'      => oss_gemini_key() !== '',
		'version'     => OSS_VERSION,
		'maxRequests' => oss_max_requests(),
	);
	nocache_headers();
	header('Content-Type: text/html; charset=utf-8');
	?><!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Scene Studio · <?php echo esc_html(get_bloginfo('name')); ?></title>
<?php
	// The app's own <head> (fonts, styles), copied from its index.html when the plugin is built.
	echo file_get_contents($head); // phpcs:ignore WordPress.Security.EscapeOutput
?>
<script>window.SceneStudioWP = <?php echo wp_json_encode($config); ?>;</script>
</head>
<body>
<div id="root"></div>
<script type="module" src="<?php echo esc_url(OSS_URL . 'app/scene-studio.js?ver=' . rawurlencode(OSS_VERSION . '-' . filemtime($script))); ?>"></script>
</body>
</html>
<?php
	exit;
}

/** Bytes for a php.ini size such as 256M; -1 (no limit) as PHP_INT_MAX. */
function oss_ini_bytes($name) {
	$value = trim((string) ini_get($name));
	if ($value === '' || $value === '-1') {
		return PHP_INT_MAX;
	}
	return (int) wp_convert_hr_to_bytes($value);
}

/** [label, value shown, ok, what to do] rows for the server check. */
function oss_server_checks() {
	$rows = array();
	$where = 'On Krystal: cPanel, Software, Select PHP Version, Options.';
	$rows[] = array('WooCommerce', class_exists('WooCommerce') ? 'Active' : 'Not active', class_exists('WooCommerce'), 'Activate WooCommerce.');
	$rows[] = array('PHP version', PHP_VERSION, version_compare(PHP_VERSION, '7.4', '>='), 'Use PHP 7.4 or later. ' . $where);
	$rows[] = array('cURL', function_exists('curl_init') ? 'Available' : 'Missing', function_exists('curl_init'), 'Ask Krystal to enable the PHP curl extension: it lets Google\'s answers stream through without being held in memory.');
	$memory = oss_ini_bytes('memory_limit');
	$rows[] = array('memory_limit', ini_get('memory_limit'), $memory >= 256 * MB_IN_BYTES, 'Set to 256M: saving a 4K image and making its sizes needs it. ' . $where);
	$post = oss_ini_bytes('post_max_size');
	$rows[] = array('post_max_size', ini_get('post_max_size'), $post >= 64 * MB_IN_BYTES, 'Set to 64M or more: each request carries full-size photos. ' . $where);
	$time = (int) ini_get('max_execution_time');
	$rows[] = array('max_execution_time', $time === 0 ? 'No limit' : $time . ' seconds', $time === 0 || $time >= 300, 'Set to 300: a 4K image can take a minute or two to come back. ' . $where);
	$editor = wp_image_editor_supports(array('mime_type' => 'image/jpeg'));
	$rows[] = array('Image editor', $editor ? (extension_loaded('imagick') ? 'Imagick' : 'GD') : 'None', $editor, 'Ask Krystal to enable Imagick or GD, so WordPress can make the smaller image sizes.');
	return $rows;
}

/** Which of the studio's models the key can use (an empty array with an error when the key fails). */
function oss_check_key($key) {
	$response = wp_remote_get('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', array(
		'timeout' => 20,
		'headers' => array('x-goog-api-key' => $key),
	));
	if (is_wp_error($response)) {
		return array('error' => 'Google could not be reached from your server: ' . $response->get_error_message());
	}
	$code = (int) wp_remote_retrieve_response_code($response);
	$json = json_decode(wp_remote_retrieve_body($response), true);
	if ($code >= 400) {
		return array('error' => isset($json['error']['message']) ? $json['error']['message'] : 'Google answered with HTTP ' . $code . '.');
	}
	$names = array();
	foreach (isset($json['models']) ? $json['models'] : array() as $model) {
		$names[] = preg_replace('#^models/#', '', $model['name']);
	}
	$available = array();
	foreach (OSS_MODELS as $id => $label) {
		$available[$id] = in_array($id, $names, true);
	}
	return array('models' => $available);
}

function oss_render_settings() {
	if (!current_user_can('manage_options')) {
		return;
	}
	$from_config = defined('OTTENA_SCENE_STUDIO_GEMINI_KEY') && OTTENA_SCENE_STUDIO_GEMINI_KEY;
	$notice = '';
	$check = null;
	if (isset($_POST['oss_action'])) {
		check_admin_referer('oss_settings');
		$action = sanitize_key(wp_unslash($_POST['oss_action']));
		if ($action === 'save' && !$from_config) {
			$key = isset($_POST['oss_key']) ? trim(sanitize_text_field(wp_unslash($_POST['oss_key']))) : '';
			if (!empty($_POST['oss_remove'])) {
				delete_option('oss_gemini_key');
				$notice = 'The key was removed.';
			} elseif ($key !== '') {
				update_option('oss_gemini_key', $key, false);
				$notice = 'The key was saved.';
				$check = oss_check_key($key);
			}
		} elseif ($action === 'check' && oss_gemini_key() !== '') {
			$check = oss_check_key(oss_gemini_key());
		} elseif ($action === 'requests') {
			$requests = isset($_POST['oss_requests']) ? (int) $_POST['oss_requests'] : 2;
			update_option('oss_max_requests', max(1, min(3, $requests)), false);
			$notice = 'Saved.';
		}
	}
	$key = oss_gemini_key();
	?>
	<div class="wrap">
		<h1>Scene Studio</h1>
		<?php if ($notice) : ?>
			<div class="notice notice-success"><p><?php echo esc_html($notice); ?></p></div>
		<?php endif; ?>
		<?php if ($check && isset($check['error'])) : ?>
			<div class="notice notice-error"><p><?php echo esc_html('The key did not work: ' . $check['error']); ?></p></div>
		<?php endif; ?>

		<p><a class="button button-primary" href="<?php echo esc_url(admin_url('edit.php?post_type=product&page=ottena-scene-studio')); ?>">Open Scene Studio</a></p>

		<h2>Gemini API key</h2>
		<p>The key stays on your server: the studio's requests to Google go through WordPress, which adds it.</p>
		<?php if ($from_config) : ?>
			<p>The key is set in <code>wp-config.php</code> (<code>OTTENA_SCENE_STUDIO_GEMINI_KEY</code>).</p>
			<form method="post">
				<?php wp_nonce_field('oss_settings'); ?>
				<input type="hidden" name="oss_action" value="check">
				<?php submit_button('Check the key', 'secondary', 'submit', false); ?>
			</form>
		<?php else : ?>
			<form method="post">
				<?php wp_nonce_field('oss_settings'); ?>
				<input type="hidden" name="oss_action" value="save">
				<table class="form-table" role="presentation">
					<tr>
						<th scope="row"><label for="oss_key">Key</label></th>
						<td>
							<input type="password" id="oss_key" name="oss_key" class="regular-text" autocomplete="off"
								placeholder="<?php echo $key ? esc_attr('Saved: ends in ' . substr($key, -4)) : 'Paste your key from Google AI Studio'; ?>">
							<p class="description">From Google AI Studio: Get API key. Saving checks which of the studio's models it can use.
								To keep it out of the database instead, add <code>define('OTTENA_SCENE_STUDIO_GEMINI_KEY', 'your key');</code> to <code>wp-config.php</code>.</p>
							<?php if ($key) : ?>
								<p><label><input type="checkbox" name="oss_remove" value="1"> Remove the saved key</label></p>
							<?php endif; ?>
						</td>
					</tr>
				</table>
				<?php submit_button($key ? 'Save' : 'Save the key'); ?>
			</form>
			<?php if ($key) : ?>
				<form method="post">
					<?php wp_nonce_field('oss_settings'); ?>
					<input type="hidden" name="oss_action" value="check">
					<?php submit_button('Check the key', 'secondary', 'submit', false); ?>
				</form>
			<?php endif; ?>
		<?php endif; ?>

		<?php if ($check && isset($check['models'])) : ?>
			<h3>Models this key can use</h3>
			<table class="widefat striped" style="max-width:48rem">
				<thead><tr><th>Model</th><th>Used for</th><th>Available</th></tr></thead>
				<tbody>
				<?php foreach ($check['models'] as $id => $ok) : ?>
					<tr><td><code><?php echo esc_html($id); ?></code></td><td><?php echo esc_html(OSS_MODELS[$id]); ?></td>
						<td><?php echo $ok ? 'Yes' : '<strong>No</strong>'; ?></td></tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		<?php endif; ?>

		<h2>Requests to Google at once</h2>
		<p>Each request keeps one PHP process open on your server while Google makes the image, about a minute at 4K.
			This is the most that run at once across the whole site, whatever the number of tabs or batches; the rest wait their turn.
			Lower it if your hosting reports hitting its process limits.</p>
		<form method="post">
			<?php wp_nonce_field('oss_settings'); ?>
			<input type="hidden" name="oss_action" value="requests">
			<label for="oss_requests" class="screen-reader-text">Requests to Google at once</label>
			<select id="oss_requests" name="oss_requests">
				<?php foreach (array(1 => '1 (lightest on the server, slowest)', 2 => '2 (recommended)', 3 => '3 (fastest)') as $value => $label) : ?>
					<option value="<?php echo esc_attr($value); ?>" <?php selected(oss_max_requests(), $value); ?>><?php echo esc_html($label); ?></option>
				<?php endforeach; ?>
			</select>
			<?php submit_button('Save', 'secondary', 'submit', false); ?>
		</form>

		<h2>Server check</h2>
		<p>What the studio needs from your hosting. Anything marked "Change" can stop large photos going through.</p>
		<table class="widefat striped" style="max-width:48rem">
			<thead><tr><th>Setting</th><th>Now</th><th></th><th>What to do</th></tr></thead>
			<tbody>
			<?php foreach (oss_server_checks() as $row) : ?>
				<tr>
					<td><?php echo esc_html($row[0]); ?></td>
					<td><?php echo esc_html($row[1]); ?></td>
					<td><?php echo $row[2] ? 'OK' : '<strong>Change</strong>'; ?></td>
					<td><?php echo $row[2] ? '' : esc_html($row[3]); ?></td>
				</tr>
			<?php endforeach; ?>
			</tbody>
		</table>
	</div>
	<?php
}

// ---- Media library ------------------------------------------------------------------------------
// Generated images awaiting review are hidden, so a batch does not fill the library with images that may
// be discarded. Once approved they appear like any other image.

function oss_hide_pending_meta_query($meta_query) {
	$meta_query = is_array($meta_query) ? $meta_query : array();
	$meta_query[] = array(
		'relation' => 'OR',
		array('key' => OSS_GENERATED, 'compare' => 'NOT EXISTS'),
		array('key' => OSS_GENERATED, 'value' => 'pending', 'compare' => '!='),
	);
	return $meta_query;
}

add_filter('ajax_query_attachments_args', function ($query) {
	$query['meta_query'] = oss_hide_pending_meta_query(isset($query['meta_query']) ? $query['meta_query'] : array());
	return $query;
});

add_action('pre_get_posts', function ($query) {
	global $pagenow;
	if (is_admin() && $query->is_main_query() && $pagenow === 'upload.php') {
		$query->set('meta_query', oss_hide_pending_meta_query($query->get('meta_query')));
	}
});
