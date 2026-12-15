<?php
// Tests the plugin's image rules without WordPress:
// - every generated photo is kept as its own version; nothing is replaced or deleted by a new one
// - saving changes replaces chosen images, takes off others, keeps unused versions, never deletes
// - only photos awaiting review can be deleted, and only when asked
// - restore puts the product's images back exactly as they were
// Run: php tests/wordpress/images.test.php

define('ABSPATH', __DIR__ . '/');

$GLOBALS['meta'] = array();     // [post id][key] => value
$GLOBALS['posts'] = array();    // post id => ['parent' => id, 'type' => 'attachment'|'product']
$GLOBALS['deleted'] = array();  // attachment ids deleted
$GLOBALS['sized'] = array();    // attachments given their remaining sizes
$GLOBALS['products'] = array();

class WP_Error {
	public $message;
	public function __construct($code = '', $message = '', $data = null) { $this->message = $message; }
}
function is_wp_error($thing) { return $thing instanceof WP_Error; }
function get_post_meta($id, $key, $single = false) { return isset($GLOBALS['meta'][$id][$key]) ? $GLOBALS['meta'][$id][$key] : ''; }
function update_post_meta($id, $key, $value) { $GLOBALS['meta'][$id][$key] = $value; return true; }
function delete_post_meta($id, $key) { unset($GLOBALS['meta'][$id][$key]); return true; }
function get_post($id) { return !empty($GLOBALS['posts'][$id]) ? (object) array('ID' => $id, 'post_date_gmt' => '2026-12-15 09:00:00') : null; }
function wp_get_post_parent_id($id) { return isset($GLOBALS['posts'][$id]['parent']) ? $GLOBALS['posts'][$id]['parent'] : 0; }
function wp_delete_attachment($id, $force = false) { $GLOBALS['deleted'][] = (int) $id; unset($GLOBALS['posts'][$id]); return true; }
function wp_generate_uuid4() { return uniqid('h', true); }
function get_current_user_id() { return 1; }
function wc_get_product($id) { return isset($GLOBALS['products'][$id]) ? $GLOBALS['products'][$id] : null; }
function wp_update_image_subsizes($id) { $GLOBALS['sized'][] = (int) $id; return array(); }
function get_posts($args) {
	$out = array();
	foreach ($GLOBALS['posts'] as $id => $post) {
		if ($post['type'] !== $args['post_type']) continue;
		if (isset($args['post_parent']) && $post['parent'] !== $args['post_parent']) continue;
		$ok = true;
		foreach ($args['meta_query'] as $q) {
			$value = get_post_meta($id, $q['key']);
			if (isset($q['compare']) && $q['compare'] === 'EXISTS') $ok = $ok && $value !== '';
			elseif (isset($q['value'])) $ok = $ok && $value === $q['value'];
		}
		if (!$ok) continue;
		if ($args['fields'] === 'id=>parent') $out[$id] = $post['parent']; else $out[] = $id;
	}
	return $out;
}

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
/** A generated photo, as oss_save_generated leaves it. */
function generated($id, $product, $source, $variant = 'main', $main = 0) {
	$GLOBALS['posts'][$id] = array('parent' => $product, 'type' => 'attachment');
	update_post_meta($id, OSS_GENERATED, 'pending');
	update_post_meta($id, '_oss_source', $source);
	update_post_meta($id, '_oss_variant', $variant);
	if ($main) update_post_meta($id, '_oss_main', $main);
}

// ---- Pure helpers
list($featured, $gallery, $changed) = oss_swap_ids(10, array(11, 12, 13), 12, 99);
check('swap in gallery keeps position', $featured === 10 && $gallery === array(11, 99, 13) && $changed);
list($featured, $gallery) = oss_remove_ids(10, array(11, 12, 13), array(12));
check('take a gallery image off', $featured === 10 && $gallery === array(11, 13));
list($featured, $gallery) = oss_remove_ids(10, array(11, 12), array(10));
check('taking the main image off makes the first gallery image the main one', $featured === 11 && $gallery === array(12));
list($featured, $gallery) = oss_remove_ids(10, array(), array(10));
check('taking the only image off leaves none', $featured === 0 && $gallery === array());
$v = oss_group_versions(array(
	array('id' => 31, 'source' => 10, 'variant' => 'main', 'main' => 0),
	array('id' => 32, 'source' => 10, 'variant' => 'wide', 'main' => 31),
	array('id' => 40, 'source' => 10, 'variant' => 'main', 'main' => 0),
	array('id' => 33, 'source' => 12, 'variant' => 'main', 'main' => 0),
));
check('versions grouped per image, oldest first, wide joined to its main', $v[10][0]['main'] === 31 && $v[10][0]['wide'] === 32 && $v[10][1]['main'] === 40 && $v[10][1]['wide'] === 0 && $v[12][0]['main'] === 33);

// ---- A variable product: main image 10, gallery 11 and 12, a variation using 12.
foreach (array(10, 11, 12) as $id) $GLOBALS['posts'][$id] = array('parent' => 1, 'type' => 'attachment');
$product = new FakeProduct(1, 10, array(11, 12));
$product->type = 'variable';
$product->children = array(2);
$variation = new FakeProduct(2, 12, array());
$GLOBALS['products'] = array(1 => $product, 2 => $variation);

// Photos made: image 10 twice (31 + wide 32, then a re-run 40), image 12 once (33).
generated(31, 1, 10); generated(32, 1, 10, 'wide', 31); generated(40, 1, 10); generated(33, 1, 12);
$versions = oss_pending_versions(1);
check('a re-run adds a version, the first is kept', count($versions[10]) === 2 && !in_array(31, $GLOBALS['deleted'], true));
check('product listed as awaiting review', oss_products_with_pending() === array(1));

// Review: image 10 gets the first version's wider frame, image 11 comes off, image 12 kept as it is.
$result = oss_apply($product, array(array('sourceId' => 10, 'versionId' => 31, 'variant' => 'wide')), array(11), array(31, 40, 33));
check('one replaced, one taken off', $result['replaced'] === 1 && $result['removed'] === 1);
check('main image is now the wide version', $product->image === 32);
check('image 11 is off the gallery, 12 kept', $product->gallery === array(12));
check('variation untouched (its image was kept)', $variation->image === 12);
check('nothing deleted: originals and unused versions all exist', !$GLOBALS['deleted'] && get_post(10) && get_post(11) && get_post(31) && get_post(40) && get_post(33));
check('the used photo is approved and given its sizes', get_post_meta(32, OSS_GENERATED) === 'approved' && $GLOBALS['sized'] === array(32));
check('unused versions kept as ordinary media', get_post_meta(31, OSS_GENERATED) === 'kept' && get_post_meta(40, OSS_GENERATED) === 'kept' && get_post_meta(33, OSS_GENERATED) === 'kept');
check('nothing left awaiting review', oss_pending_versions(1) === array());
$history = oss_get_history(1);
check('history records before and after', $history[0]['before']['featured'] === 10 && $history[0]['before']['gallery'] === array(11, 12) && $history[0]['summary'] === '1 replaced, 1 taken off');

// A photo arriving while Review was open is not swept up by saving.
generated(50, 1, 12);
oss_apply($product, array(), array(), array());
check('a photo not shown in Review stays awaiting review', get_post_meta(50, OSS_GENERATED) === 'pending');

// Restore: back exactly as before the change.
$restored = oss_restore($product);
check('restore puts the main image and gallery back', $product->image === 10 && $product->gallery === array(11, 12) && $restored >= 1);
check('variation still on its image', $variation->image === 12);
check('photos used in the change stay in the library', get_post(32) !== null);
check('nothing more to restore', oss_restore($product) === 0);

// Taking off an image a variation uses clears the variation's image; restore brings it back.
oss_apply($product, array(), array(12), array());
check('variation image cleared with its image', $variation->image === 0 && $product->gallery === array(11));
oss_restore($product);
check('restore gives the variation its image back', $variation->image === 12 && $product->gallery === array(11, 12));

// Delete: only photos awaiting review, only when asked.
check('refuses to delete an original', !oss_delete_generated(10));
check('refuses to delete a kept photo', !oss_delete_generated(31));
check('refuses to delete an approved photo', !oss_delete_generated(32));
check('delete removes the photo awaiting review', oss_discard($product, array()) === 1 && in_array(50, $GLOBALS['deleted'], true));

// A version for an image no longer on the product is not put on it.
generated(60, 1, 77);
$result = oss_apply($product, array(array('sourceId' => 77, 'versionId' => 60, 'variant' => 'main')), array(), array());
check('no replacement for an image no longer on the product', $result['replaced'] === 0 && get_post_meta(60, OSS_GENERATED) === 'pending');
// A version id that does not belong to the image is refused.
generated(61, 1, 11);
$result = oss_apply($product, array(array('sourceId' => 10, 'versionId' => 61, 'variant' => 'main')), array(), array());
check('a photo made from another image cannot replace this one', $result['replaced'] === 0 && $product->image === 10);

// 3.1/3.2's list of photos awaiting review is moved onto the photos.
$GLOBALS['posts'][70] = array('parent' => 3, 'type' => 'attachment');
$GLOBALS['posts'][71] = array('parent' => 3, 'type' => 'attachment');
$GLOBALS['posts'][3] = array('parent' => 0, 'type' => 'product');
update_post_meta(70, OSS_GENERATED, 'pending'); update_post_meta(71, OSS_GENERATED, 'pending');
update_post_meta(3, OSS_LEGACY_PENDING, array(15 => array('main' => 70, 'wide' => 71)));
$legacy = oss_pending_versions(3);
check('older versions\' photos migrated', $legacy[15][0]['main'] === 70 && $legacy[15][0]['wide'] === 71 && get_post_meta(3, OSS_LEGACY_PENDING) === '');

// The image type is read from the bytes, not trusted from the request.
check('jpeg recognised', oss_image_type("\xFF\xD8\xFF\xE0rest") === 'jpeg');
check('png recognised', oss_image_type("\x89PNG\r\n\x1A\nrest") === 'png');
check('anything else refused', oss_image_type('<?php echo 1;') === null);
check('only the Review sizes while awaiting review', array_keys(oss_only_review_sizes(array('thumbnail' => 1, 'medium' => 2, 'large' => 3, 'woocommerce_single' => 4))) === array('medium', 'large'));

echo $failures ? "\n$failures failed\n" : "\nall passed\n";
exit($failures ? 1 : 0);
