<?php
// Tests the plugin's image rules without WordPress: replacing unlinks old images and never deletes them,
// only unapproved generated images are ever deleted, and restore puts the old images back in place.
// Run: php tests/wordpress/images.test.php

define('ABSPATH', __DIR__ . '/');

// ---- Minimal stand-ins for the WordPress and WooCommerce functions the file uses ----------------
$GLOBALS['meta'] = array();     // [post id][key] => value
$GLOBALS['posts'] = array();    // post id => true
$GLOBALS['deleted'] = array();  // attachment ids deleted
$GLOBALS['products'] = array();

class WP_Error {
	public $message;
	public function __construct($code = '', $message = '', $data = null) { $this->message = $message; }
}
function is_wp_error($thing) { return $thing instanceof WP_Error; }
function get_post_meta($id, $key, $single = false) { return isset($GLOBALS['meta'][$id][$key]) ? $GLOBALS['meta'][$id][$key] : ''; }
function update_post_meta($id, $key, $value) { $GLOBALS['meta'][$id][$key] = $value; return true; }
function delete_post_meta($id, $key) { unset($GLOBALS['meta'][$id][$key]); return true; }
function get_post($id) { return !empty($GLOBALS['posts'][$id]) ? (object) array('ID' => $id) : null; }
function wp_delete_attachment($id, $force = false) { $GLOBALS['deleted'][] = (int) $id; unset($GLOBALS['posts'][$id]); return true; }
function wp_generate_uuid4() { return uniqid('h', true); }
function get_current_user_id() { return 1; }
$GLOBALS['sized'] = array();   // attachments given their remaining sizes
function wp_update_image_subsizes($id) { $GLOBALS['sized'][] = (int) $id; return array(); }
function wc_get_product($id) { return isset($GLOBALS['products'][$id]) ? $GLOBALS['products'][$id] : null; }

class FakeProduct {
	public $id; public $image = 0; public $gallery = array(); public $type = 'simple'; public $children = array(); public $saves = 0;
	public function __construct($id, $image, $gallery) { $this->id = $id; $this->image = $image; $this->gallery = $gallery; }
	public function get_id() { return $this->id; }
	public function get_image_id() { return $this->image; }
	public function set_image_id($id) { $this->image = $id; }
	public function get_gallery_image_ids() { return $this->gallery; }
	public function set_gallery_image_ids($ids) { $this->gallery = $ids; }
	public function is_type($type) { return $this->type === $type; }
	public function get_children() { return $this->children; }
	public function save() { $this->saves++; }
}

require __DIR__ . '/../../wordpress/ottena-scene-studio/includes/images.php';

$failures = 0;
function check($name, $condition) {
	global $failures;
	echo ($condition ? 'ok   ' : 'FAIL ') . $name . "\n";
	if (!$condition) $failures++;
}

// oss_swap_ids keeps positions.
list($featured, $gallery, $changed) = oss_swap_ids(10, array(11, 12, 13), 12, 99);
check('swap in gallery keeps position', $featured === 10 && $gallery === array(11, 99, 13) && $changed);
list($featured, , $changed) = oss_swap_ids(10, array(11), 10, 98);
check('swap featured', $featured === 98 && $changed);
list(, , $changed) = oss_swap_ids(10, array(11), 55, 98);
check('no change for an image not on the product', !$changed);

// A product with a featured image (10), a gallery (11, 12) and a variation using 12.
foreach (array(10, 11, 12, 30, 31, 32, 33, 34) as $id) $GLOBALS['posts'][$id] = true;
$product = new FakeProduct(1, 10, array(11, 12));
$product->type = 'variable';
$product->children = array(2);
$variation = new FakeProduct(2, 12, array());
$GLOBALS['products'] = array(1 => $product, 2 => $variation);

// Generated results: 30 (main) and 31 (wide) for image 10; 32 for image 12; 33 for image 11.
foreach (array(30, 31, 32, 33) as $id) update_post_meta($id, OSS_GENERATED, 'pending');
oss_add_pending(1, 10, 'main', 30, 'garden one', 'gemini-3-pro-image');
oss_add_pending(1, 10, 'wide', 31, 'garden one', 'gemini-3-pro-image');
oss_add_pending(1, 12, 'main', 32, 'garden one', 'gemini-3-pro-image');
oss_add_pending(1, 11, 'main', 33, 'garden one', 'gemini-3-pro-image');
check('three images pending', count(oss_get_pending(1)) === 3);

// A re-run of image 11 replaces its unapproved result.
$GLOBALS['posts'][35] = true;
update_post_meta(35, OSS_GENERATED, 'pending');
oss_add_pending(1, 11, 'main', 35, 'garden two', 'gemini-3-pro-image');
check('a re-run deletes the previous unapproved result', in_array(33, $GLOBALS['deleted'], true));
check('a re-run keeps one entry', count(oss_get_pending(1)) === 3);

// Approve: image 10 with the wider version, image 12 as photographed. Image 11 is left for later.
$replaced = oss_replace($product, array(array('sourceId' => 10, 'variant' => 'wide'), array('sourceId' => 12, 'variant' => 'main')));
check('two replaced', $replaced === 2);
check('featured is now the wide version', $product->image === 31);
check('gallery position kept', $product->gallery === array(11, 32));
check('variation image followed', $variation->image === 32);
check('the unused alternative was deleted', in_array(30, $GLOBALS['deleted'], true));
check('approved images are marked approved', get_post_meta(31, OSS_GENERATED) === 'approved' && get_post_meta(32, OSS_GENERATED) === 'approved');
check('old images never deleted', !array_intersect(array(10, 11, 12), $GLOBALS['deleted']));
check('old images still exist', get_post(10) && get_post(12));
check('image 11 still pending', array_keys(oss_get_pending(1)) === array(11));
check('history recorded', count(oss_get_history(1)) === 1);
check('remaining sizes made for the approved images only', $GLOBALS['sized'] === array(31, 32));

// oss_delete_generated refuses anything that is not an unapproved generated image.
check('refuses to delete an original', !oss_delete_generated(10));
check('refuses to delete an approved image', !oss_delete_generated(31));

// Restore puts the old images back where they were; the new ones stay in the library.
$restored = oss_restore($product);
check('two restored', $restored === 2);
check('featured back', $product->image === 10);
check('gallery back', $product->gallery === array(11, 12));
check('variation back', $variation->image === 12);
check('new images kept after restore', get_post(31) && get_post(32));
check('restore marked in history', !empty(oss_get_history(1)[0]['restored']));
check('nothing more to restore', oss_restore($product) === 0);

// Discard deletes the remaining unapproved result only.
$discarded = oss_discard($product, array());
check('one discarded', $discarded === 1 && in_array(35, $GLOBALS['deleted'], true));
check('nothing pending after discard', oss_get_pending(1) === array() && !isset($GLOBALS['meta'][1][OSS_PENDING]));
check('originals untouched at the end', $product->image === 10 && get_post(11));

// Replacing an image that has since been taken off the product does nothing.
update_post_meta(34, OSS_GENERATED, 'pending');
oss_add_pending(1, 77, 'main', 34, 'x', 'y');
check('no replacement for an image no longer on the product', oss_replace($product, array(array('sourceId' => 77, 'variant' => 'main'))) === 0);

// The image type is read from the bytes, not trusted from the request.
check('jpeg recognised', oss_image_type("\xFF\xD8\xFF\xE0rest") === 'jpeg');
check('png recognised', oss_image_type("\x89PNG\r\n\x1A\nrest") === 'png');
check('webp recognised', oss_image_type('RIFF1234WEBPrest') === 'webp');
check('anything else refused', oss_image_type('<?php echo 1;') === null);
check('only the Review sizes while pending', array_keys(oss_only_review_sizes(array('thumbnail' => 1, 'medium' => 2, 'large' => 3, 'woocommerce_single' => 4))) === array('medium', 'large'));

echo $failures ? "\n$failures failed\n" : "\nall passed\n";
exit($failures ? 1 : 0);
