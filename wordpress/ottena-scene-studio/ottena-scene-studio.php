<?php
/**
 * Plugin Name:       Ottena Scene Studio
 * Description:       Recreates product photos in new garden scenes with Nano Banana Pro, in batches, and puts the approved ones on your products. The old images are kept in the media library and can be put back.
 * Version:           3.2.0
 * Requires at least: 6.2
 * Requires PHP:      7.4
 * Author:            Ottena
 * License:           Proprietary
 * Text Domain:       ottena-scene-studio
 */

if (!defined('ABSPATH')) {
	exit;
}

define('OSS_VERSION', '3.2.0');
define('OSS_FILE', __FILE__);
define('OSS_DIR', plugin_dir_path(__FILE__));
define('OSS_URL', plugin_dir_url(__FILE__));

require_once OSS_DIR . 'includes/images.php';
require_once OSS_DIR . 'includes/proxy.php';
require_once OSS_DIR . 'includes/rest.php';
require_once OSS_DIR . 'includes/admin.php';

/** The Gemini API key: a wp-config.php constant if set, otherwise the one saved in Settings, Scene Studio. */
function oss_gemini_key() {
	if (defined('OTTENA_SCENE_STUDIO_GEMINI_KEY') && OTTENA_SCENE_STUDIO_GEMINI_KEY) {
		return (string) OTTENA_SCENE_STUDIO_GEMINI_KEY;
	}
	return (string) get_option('oss_gemini_key', '');
}

/** Who may use the studio and change product images. */
function oss_can_use() {
	return current_user_can('edit_products') && current_user_can('upload_files');
}
