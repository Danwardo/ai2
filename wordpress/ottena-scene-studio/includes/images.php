<?php
/**
 * Product images: storing generated photos, putting chosen ones on products, taking images off products
 * and putting everything back.
 *
 * Rules this file keeps:
 * - Every generated photo is stored the moment it is made, as its own media-library item. Making a photo
 *   again adds a version; nothing replaces or deletes an earlier one.
 * - A product's own images are never deleted. Replacing an image, or taking one off, only unlinks it from
 *   the product (main image, gallery, variations). It stays in the media library and can be put back.
 * - The only thing ever deleted is a generated photo awaiting review, and only when asked ("Delete").
 * - Every change to a product records its images before and after, so Restore can put them back.
 *
 * A generated photo is an attachment of its product with these meta:
 *   _oss_generated  pending (awaiting review, hidden from the media library), approved (put on the
 *                   product) or kept (reviewed, not used: an ordinary media-library image)
 *   _oss_source     the product image it was made from (and would replace)
 *   _oss_variant    main (as photographed) or wide (the model's whole wider frame)
 *   _oss_main       for a wide one: its main one
 */

if (!defined('ABSPATH')) {
	exit;
}

const OSS_GENERATED = '_oss_generated';
const OSS_HISTORY = '_oss_history';
/** Product meta used by 3.1 and 3.2 for photos awaiting review; moved to attachment meta when read. */
const OSS_LEGACY_PENDING = '_oss_pending';

// ---- Pure helpers (tested without WordPress) ----------------------------------------------------

/**
 * Swaps one image id for another in a featured image and gallery, keeping its position.
 * Returns [featured, gallery, changed].
 */
function oss_swap_ids($featured, array $gallery, $from, $to) {
	$from = (int) $from;
	$to = (int) $to;
	$changed = false;
	if ((int) $featured === $from) {
		$featured = $to;
		$changed = true;
	}
	$gallery = array_map('intval', array_values($gallery));
	foreach ($gallery as $index => $id) {
		if ($id === $from) {
			$gallery[$index] = $to;
			$changed = true;
		}
	}
	return array((int) $featured, $gallery, $changed);
}

/**
 * Takes images off a featured image and gallery. If the main image goes, the first gallery image that is
 * left becomes the main image. Returns [featured, gallery].
 */
function oss_remove_ids($featured, array $gallery, array $remove) {
	$remove = array_map('intval', $remove);
	$featured = (int) $featured;
	$gallery = array_values(array_filter(array_map('intval', $gallery), function ($id) use ($remove) {
		return !in_array($id, $remove, true);
	}));
	if ($featured && in_array($featured, $remove, true)) {
		$featured = $gallery ? array_shift($gallery) : 0;
	}
	return array($featured, $gallery);
}

/**
 * Groups generated photos into versions per source image, oldest first. $rows: arrays with id, source,
 * variant and main. A wide photo joins the version of its main photo.
 */
function oss_group_versions(array $rows) {
	$versions = array();
	$wides = array();
	foreach ($rows as $row) {
		if ($row['variant'] === 'wide') {
			$wides[(int) $row['main']] = (int) $row['id'];
			continue;
		}
		$versions[(int) $row['source']][] = array('main' => (int) $row['id'], 'wide' => 0,
			'description' => isset($row['description']) ? $row['description'] : '', 'model' => isset($row['model']) ? $row['model'] : '',
			'created' => isset($row['created']) ? (int) $row['created'] : 0);
	}
	foreach ($versions as $source => $list) {
		usort($list, function ($a, $b) {
			return $a['main'] - $b['main'];
		});
		foreach ($list as $index => $version) {
			if (isset($wides[$version['main']])) {
				$list[$index]['wide'] = $wides[$version['main']];
			}
		}
		$versions[$source] = $list;
	}
	ksort($versions);
	return $versions;
}

// ---- Product images -----------------------------------------------------------------------------

/** The product's images in order: featured first, then the gallery. Each id once. */
function oss_product_image_ids($product) {
	$list = array();
	$seen = array();
	$featured = (int) $product->get_image_id();
	if ($featured) {
		$list[] = array('id' => $featured, 'role' => 'featured');
		$seen[$featured] = true;
	}
	foreach ($product->get_gallery_image_ids() as $id) {
		$id = (int) $id;
		if ($id && empty($seen[$id])) {
			$list[] = array('id' => $id, 'role' => 'gallery');
			$seen[$id] = true;
		}
	}
	return $list;
}

function oss_product_has_image($product, $image_id) {
	foreach (oss_product_image_ids($product) as $entry) {
		if ($entry['id'] === (int) $image_id) {
			return true;
		}
	}
	return false;
}

/** The product's images now: main image, gallery and each variation's image. */
function oss_snapshot($product) {
	$variations = array();
	if ($product->is_type('variable')) {
		foreach ($product->get_children() as $child_id) {
			$variation = wc_get_product($child_id);
			if ($variation) {
				$variations[(int) $child_id] = (int) $variation->get_image_id();
			}
		}
	}
	return array(
		'featured'   => (int) $product->get_image_id(),
		'gallery'    => array_map('intval', $product->get_gallery_image_ids()),
		'variations' => $variations,
	);
}

/** Sets the product's images to a snapshot, leaving out any image that no longer exists. */
function oss_apply_snapshot($product, array $snapshot) {
	$exists = function ($id) {
		return $id && get_post((int) $id);
	};
	$product->set_image_id($exists($snapshot['featured']) ? (int) $snapshot['featured'] : 0);
	$product->set_gallery_image_ids(array_values(array_filter(array_map('intval', $snapshot['gallery']), $exists)));
	foreach (isset($snapshot['variations']) ? $snapshot['variations'] : array() as $child_id => $image_id) {
		$variation = wc_get_product($child_id);
		if ($variation && (int) $variation->get_image_id() !== (int) $image_id) {
			$variation->set_image_id($exists($image_id) ? (int) $image_id : 0);
			$variation->save();
		}
	}
	$product->save();
}

/** Puts image $to where image $from is: main image, gallery and variations. Variations are saved here. */
function oss_swap_on_product($product, $from, $to) {
	list($featured, $gallery, $changed) = oss_swap_ids($product->get_image_id(), $product->get_gallery_image_ids(), $from, $to);
	if ($changed) {
		$product->set_image_id($featured);
		$product->set_gallery_image_ids($gallery);
	}
	if ($product->is_type('variable')) {
		foreach ($product->get_children() as $child_id) {
			$variation = wc_get_product($child_id);
			if ($variation && (int) $variation->get_image_id() === (int) $from) {
				$variation->set_image_id((int) $to);
				$variation->save();
				$changed = true;
			}
		}
	}
	return $changed;
}

/** Takes images off the product (main image, gallery, variations). Variations are saved here. */
function oss_remove_from_product($product, array $remove) {
	list($featured, $gallery) = oss_remove_ids($product->get_image_id(), $product->get_gallery_image_ids(), $remove);
	$product->set_image_id($featured);
	$product->set_gallery_image_ids($gallery);
	if ($product->is_type('variable')) {
		foreach ($product->get_children() as $child_id) {
			$variation = wc_get_product($child_id);
			if ($variation && in_array((int) $variation->get_image_id(), array_map('intval', $remove), true)) {
				$variation->set_image_id(0);
				$variation->save();
			}
		}
	}
}

/** URLs of one image: medium and large previews, and the original upload (what the model is sent). */
function oss_image_urls($id) {
	$id = (int) $id;
	if (!$id || !get_post($id)) {
		return null;
	}
	$url = function_exists('wp_get_original_image_url') ? wp_get_original_image_url($id) : wp_get_attachment_url($id);
	if (!$url) {
		return null;
	}
	$thumb = wp_get_attachment_image_src($id, 'medium');
	$large = wp_get_attachment_image_src($id, 'large');
	$meta = wp_get_attachment_metadata($id);
	return array(
		'id'     => $id,
		'thumb'  => $thumb ? $thumb[0] : $url,
		'large'  => $large ? $large[0] : $url,
		'url'    => $url,
		'width'  => isset($meta['width']) ? (int) $meta['width'] : null,
		'height' => isset($meta['height']) ? (int) $meta['height'] : null,
	);
}

function oss_get_history($product_id) {
	$history = get_post_meta($product_id, OSS_HISTORY, true);
	return is_array($history) ? $history : array();
}

// ---- Generated photos ---------------------------------------------------------------------------

/** Moves 3.1/3.2's product meta for photos awaiting review onto the photos themselves. */
function oss_migrate_legacy($product_id) {
	$legacy = get_post_meta($product_id, OSS_LEGACY_PENDING, true);
	if (!is_array($legacy)) {
		return;
	}
	foreach ($legacy as $source => $entry) {
		if (!empty($entry['main'])) {
			update_post_meta((int) $entry['main'], '_oss_variant', 'main');
			update_post_meta((int) $entry['main'], '_oss_source', (int) $source);
		}
		if (!empty($entry['wide'])) {
			update_post_meta((int) $entry['wide'], '_oss_variant', 'wide');
			update_post_meta((int) $entry['wide'], '_oss_main', (int) $entry['main']);
			update_post_meta((int) $entry['wide'], '_oss_source', (int) $source);
		}
	}
	delete_post_meta($product_id, OSS_LEGACY_PENDING);
}

/** Ids of the product's generated photos with this status. */
function oss_generated_ids($product_id, $status) {
	return array_map('intval', get_posts(array(
		'post_type'      => 'attachment',
		'post_status'    => 'inherit',
		'post_parent'    => (int) $product_id,
		'posts_per_page' => -1,
		'orderby'        => 'ID',
		'order'          => 'ASC',
		'fields'         => 'ids',
		'meta_query'     => array(array('key' => OSS_GENERATED, 'value' => $status)),
	)));
}

/** The product's photos awaiting review: [source id => [version, ...]], oldest version first. */
function oss_pending_versions($product_id) {
	oss_migrate_legacy($product_id);
	$rows = array();
	foreach (oss_generated_ids($product_id, 'pending') as $id) {
		$post = get_post($id);
		$rows[] = array(
			'id'          => $id,
			'source'      => (int) get_post_meta($id, '_oss_source', true),
			'variant'     => get_post_meta($id, '_oss_variant', true) === 'wide' ? 'wide' : 'main',
			'main'        => (int) get_post_meta($id, '_oss_main', true),
			'description' => (string) get_post_meta($id, '_oss_description', true),
			'model'       => (string) get_post_meta($id, '_oss_model', true),
			'created'     => $post ? (int) strtotime($post->post_date_gmt . ' UTC') : 0,
		);
	}
	return oss_group_versions($rows);
}

/** Ids of products with photos awaiting review. */
function oss_products_with_pending() {
	$parents = get_posts(array(
		'post_type'      => 'attachment',
		'post_status'    => 'inherit',
		'posts_per_page' => -1,
		'fields'         => 'id=>parent',
		'meta_query'     => array(array('key' => OSS_GENERATED, 'value' => 'pending')),
	));
	$ids = array_values(array_unique(array_filter(array_map('intval', $parents))));
	// Products still holding 3.1/3.2's list.
	$legacy = get_posts(array('post_type' => 'product', 'post_status' => 'any', 'posts_per_page' => -1, 'fields' => 'ids',
		'meta_query' => array(array('key' => OSS_LEGACY_PENDING, 'compare' => 'EXISTS'))));
	return array_values(array_unique(array_merge($ids, array_map('intval', $legacy))));
}

/** Everything the app shows for one product. */
function oss_product_data($product) {
	$id = $product->get_id();
	$images = array();
	foreach (oss_product_image_ids($product) as $entry) {
		$urls = oss_image_urls($entry['id']);
		if (!$urls) {
			continue;
		}
		$file = get_attached_file($entry['id']);
		$images[] = $urls + array(
			'role'     => $entry['role'],
			'filename' => $file ? wp_basename($file) : '',
		);
	}
	$pending = array();
	foreach (oss_pending_versions($id) as $source => $versions) {
		$list = array();
		foreach ($versions as $version) {
			$main = oss_image_urls($version['main']);
			if (!$main) {
				continue;
			}
			$list[] = array(
				'id'          => $version['main'],
				'main'        => $main,
				'wide'        => $version['wide'] ? oss_image_urls($version['wide']) : null,
				'description' => $version['description'],
				'model'       => $version['model'],
				'created'     => $version['created'],
			);
		}
		if ($list) {
			$pending[] = array(
				'sourceId' => (int) $source,
				'source'   => oss_product_has_image($product, $source) ? oss_image_urls($source) : null,
				'versions' => $list,
			);
		}
	}
	$history = array();
	foreach (oss_get_history($id) as $entry) {
		$history[] = array(
			'id'       => (string) $entry['id'],
			'time'     => (int) $entry['time'],
			'changes'  => isset($entry['summary']) ? (string) $entry['summary'] : count(isset($entry['changes']) ? $entry['changes'] : array()) . ' replaced',
			'restored' => !empty($entry['restored']) ? (int) $entry['restored'] : null,
		);
	}
	$categories = wp_get_post_terms($id, 'product_cat', array('fields' => 'names'));
	return array(
		'id'         => $id,
		'name'       => $product->get_name(),
		'slug'       => $product->get_slug(),
		'sku'        => (string) $product->get_sku(),
		'status'     => $product->get_status(),
		'editUrl'    => (string) get_edit_post_link($id, 'raw'),
		'permalink'  => (string) get_permalink($id),
		'categories' => is_wp_error($categories) ? array() : array_values($categories),
		'images'     => $images,
		'pending'    => $pending,
		'history'    => $history,
	);
}

/** The image type from its first bytes: jpeg, png or webp, or null. */
function oss_image_type($bytes) {
	if (strncmp($bytes, "\xFF\xD8\xFF", 3) === 0) {
		return 'jpeg';
	}
	if (strncmp($bytes, "\x89PNG\r\n\x1A\n", 8) === 0) {
		return 'png';
	}
	if (strncmp($bytes, 'RIFF', 4) === 0 && substr($bytes, 8, 4) === 'WEBP') {
		return 'webp';
	}
	return null;
}

/** Image sizes made while a photo awaits review: only the two the Review screen shows. */
const OSS_REVIEW_SIZES = array('medium', 'large');

function oss_only_review_sizes($sizes) {
	return array_intersect_key($sizes, array_flip(OSS_REVIEW_SIZES));
}

/**
 * Stores one generated photo (raw bytes) in the media library, awaiting review (hidden from the library
 * until then). Only the Review sizes are made now; the rest when it is put on the product.
 * $variant: main, or wide with $main_id its main photo.
 */
function oss_save_generated($product, $source_id, $bytes, $name, $description, $model, $variant = 'main', $main_id = 0) {
	$type = is_string($bytes) && strlen($bytes) > 1000 ? oss_image_type($bytes) : null;
	if (!$type) {
		return new WP_Error('oss_image', 'The image must be a JPEG, PNG or WebP.', array('status' => 400));
	}
	if ($variant === 'wide' && (!$main_id || get_post_meta($main_id, '_oss_source', true) != $source_id
		|| (int) wp_get_post_parent_id($main_id) !== $product->get_id())) {
		return new WP_Error('oss_order', 'Store the photo as photographed before its wider version.', array('status' => 400));
	}
	$extension = $type === 'jpeg' ? 'jpg' : $type;
	$base = sanitize_title($name);
	if ($base === '') {
		$base = sanitize_title($product->get_slug() . '-garden');
	}
	$upload = wp_upload_bits(substr($base, 0, 90) . '.' . $extension, null, $bytes);
	unset($bytes);
	if (!empty($upload['error'])) {
		return new WP_Error('oss_upload', 'The image could not be saved: ' . $upload['error'], array('status' => 500));
	}
	$attachment_id = wp_insert_attachment(array(
		'post_mime_type' => 'image/' . $type,
		'post_title'     => $product->get_name(),
		'post_content'   => '',
		'post_status'    => 'inherit',
		'post_parent'    => $product->get_id(),
	), $upload['file'], $product->get_id(), true);
	if (is_wp_error($attachment_id)) {
		@unlink($upload['file']);
		return $attachment_id;
	}
	// The flags first, so a photo is never left visible-but-unlisted if the rest fails.
	update_post_meta($attachment_id, OSS_GENERATED, 'pending');
	update_post_meta($attachment_id, '_oss_source', (int) $source_id);
	update_post_meta($attachment_id, '_oss_variant', $variant === 'wide' ? 'wide' : 'main');
	if ($variant === 'wide') {
		update_post_meta($attachment_id, '_oss_main', (int) $main_id);
	}
	update_post_meta($attachment_id, '_oss_description', sanitize_textarea_field($description));
	update_post_meta($attachment_id, '_oss_model', sanitize_text_field($model));
	$alt = (string) get_post_meta($source_id, '_wp_attachment_image_alt', true);
	update_post_meta($attachment_id, '_wp_attachment_image_alt', $alt !== '' ? $alt : $product->get_name());
	require_once ABSPATH . 'wp-admin/includes/image.php';
	add_filter('intermediate_image_sizes_advanced', 'oss_only_review_sizes', 99);
	wp_update_attachment_metadata($attachment_id, wp_generate_attachment_metadata($attachment_id, $upload['file']));
	remove_filter('intermediate_image_sizes_advanced', 'oss_only_review_sizes', 99);
	return (int) $attachment_id;
}

/** Makes the image sizes a photo put on a product still lacks (the shop's thumbnails). */
function oss_complete_sizes($attachment_id) {
	if (!function_exists('wp_update_image_subsizes')) {
		require_once ABSPATH . 'wp-admin/includes/image.php';
	}
	if (function_exists('wp_update_image_subsizes')) {
		wp_update_image_subsizes($attachment_id);
	}
}

/** Deletes a generated photo awaiting review. Anything else is left alone. */
function oss_delete_generated($attachment_id) {
	$attachment_id = (int) $attachment_id;
	if (!$attachment_id || get_post_meta($attachment_id, OSS_GENERATED, true) !== 'pending') {
		return false;
	}
	return (bool) wp_delete_attachment($attachment_id, true);
}

/** A version's main photo, checked: awaiting review, of this product, made from $source_id. */
function oss_valid_version($product_id, $source_id, $main_id) {
	return $main_id && get_post($main_id)
		&& (int) wp_get_post_parent_id($main_id) === (int) $product_id
		&& get_post_meta($main_id, OSS_GENERATED, true) === 'pending'
		&& (int) get_post_meta($main_id, '_oss_source', true) === (int) $source_id;
}

/**
 * Saves the reviewed changes to a product in one go.
 * $replace: [['sourceId' =>, 'versionId' => main photo id, 'variant' => main|wide], ...]
 * $remove:  image ids to take off the product (they stay in the media library)
 * $seen:    the versions shown in Review; those not used are kept as ordinary media-library images.
 * Returns ['replaced' =>, 'removed' =>, 'kept' =>].
 */
function oss_apply($product, array $replace, array $remove, array $seen) {
	$product_id = $product->get_id();
	$versions = oss_pending_versions($product_id);
	$before = oss_snapshot($product);
	$used = array();
	$replaced = 0;
	foreach ($replace as $item) {
		$source = isset($item['sourceId']) ? (int) $item['sourceId'] : 0;
		$main = isset($item['versionId']) ? (int) $item['versionId'] : 0;
		if (!oss_valid_version($product_id, $source, $main) || in_array($source, array_map('intval', $remove), true)) {
			continue;
		}
		$chosen = $main;
		foreach (isset($versions[$source]) ? $versions[$source] : array() as $version) {
			if ($version['main'] === $main && isset($item['variant']) && $item['variant'] === 'wide' && $version['wide']) {
				$chosen = $version['wide'];
			}
		}
		if (!oss_swap_on_product($product, $source, $chosen)) {
			continue; // Its image is no longer on the product.
		}
		update_post_meta($chosen, OSS_GENERATED, 'approved');
		oss_complete_sizes($chosen);
		$used[] = $chosen;
		$replaced++;
	}
	$remove = array_values(array_filter(array_map('intval', $remove), function ($id) use ($product) {
		return oss_product_has_image($product, $id);
	}));
	if ($remove) {
		oss_remove_from_product($product, $remove);
	}
	$product->save();
	// Versions shown but not used stay, as ordinary media-library images (attached to the product).
	$kept = 0;
	$seen = array_map('intval', $seen);
	foreach ($versions as $list) {
		foreach ($list as $version) {
			if (!in_array($version['main'], $seen, true)) {
				continue; // Arrived after Review was opened: still awaiting review.
			}
			foreach (array($version['main'], $version['wide']) as $id) {
				if ($id && !in_array($id, $used, true) && get_post_meta($id, OSS_GENERATED, true) === 'pending') {
					update_post_meta($id, OSS_GENERATED, 'kept');
					$kept++;
				}
			}
		}
	}
	if ($replaced || $remove) {
		$history = oss_get_history($product_id);
		$parts = array();
		if ($replaced) {
			$parts[] = $replaced . ' replaced';
		}
		if ($remove) {
			$parts[] = count($remove) . ' taken off';
		}
		array_unshift($history, array(
			'id'       => wp_generate_uuid4(),
			'time'     => time(),
			'user'     => get_current_user_id(),
			'summary'  => implode(', ', $parts),
			'before'   => $before,
			'after'    => oss_snapshot($product),
			'restored' => null,
		));
		update_post_meta($product_id, OSS_HISTORY, array_slice($history, 0, 30));
	}
	return array('replaced' => $replaced, 'removed' => count($remove), 'kept' => $kept);
}

/** Deletes photos awaiting review: the given versions (main photo ids), or all of the product's. */
function oss_discard($product, array $version_ids) {
	$only = array_map('intval', $version_ids);
	$count = 0;
	foreach (oss_pending_versions($product->get_id()) as $list) {
		foreach ($list as $version) {
			if ($only && !in_array($version['main'], $only, true)) {
				continue;
			}
			oss_delete_generated($version['main']);
			if ($version['wide']) {
				oss_delete_generated($version['wide']);
			}
			$count++;
		}
	}
	return $count;
}

/**
 * Puts the product's images back as they were before the latest change not yet undone. The images used
 * in that change stay in the media library. Returns how many images differ from before the restore.
 */
function oss_restore($product) {
	$product_id = $product->get_id();
	$history = oss_get_history($product_id);
	foreach ($history as $index => $entry) {
		if (!empty($entry['restored'])) {
			continue;
		}
		$now = oss_snapshot($product);
		if (isset($entry['before'])) {
			oss_apply_snapshot($product, $entry['before']);
		} else {
			// 3.1/3.2 recorded pairs of images.
			foreach ($entry['changes'] as $change) {
				if (get_post((int) $change['old'])) {
					oss_swap_on_product($product, $change['new'], $change['old']);
				}
			}
			$product->save();
		}
		$after = oss_snapshot($product);
		$history[$index]['restored'] = time();
		update_post_meta($product_id, OSS_HISTORY, $history);
		$a = array_merge(array($now['featured']), $now['gallery']);
		$b = array_merge(array($after['featured']), $after['gallery']);
		return $a === $b ? 0 : max(1, count(array_unique(array_merge(array_diff($a, $b), array_diff($b, $a)))));
	}
	return 0;
}
