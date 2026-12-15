<?php
/**
 * Product images: saving generated images, swapping them onto products and putting the old ones back.
 *
 * Rules this file keeps:
 * - A product's own images are never deleted. Replacing one only unlinks it from the product (featured
 *   image, gallery and any variation using it); it stays in the media library and can be put back.
 * - The only images ever deleted are generated ones that were never approved (flagged "pending").
 */

if (!defined('ABSPATH')) {
	exit;
}

/** Product meta: generated images awaiting review, keyed by the id of the image they would replace. */
const OSS_PENDING = '_oss_pending';
/** Product meta: replacements made, newest first, so they can be undone. */
const OSS_HISTORY = '_oss_history';
/** Attachment meta on generated images: "pending" until approved, then "approved". */
const OSS_GENERATED = '_oss_generated';

/**
 * Swaps one image id for another in a featured image and gallery, keeping its position.
 * Returns [featured, gallery, changed]. Pure, so it can be tested without WordPress.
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

/**
 * Puts image $to where image $from is on the product: featured image, gallery and variation images.
 * Variations are saved here; the caller saves the product.
 */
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

function oss_get_pending($product_id) {
	$pending = get_post_meta($product_id, OSS_PENDING, true);
	return is_array($pending) ? $pending : array();
}

function oss_set_pending($product_id, array $pending) {
	if ($pending) {
		update_post_meta($product_id, OSS_PENDING, $pending);
	} else {
		delete_post_meta($product_id, OSS_PENDING);
	}
}

function oss_get_history($product_id) {
	$history = get_post_meta($product_id, OSS_HISTORY, true);
	return is_array($history) ? $history : array();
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
	foreach (oss_get_pending($id) as $source => $entry) {
		$main = !empty($entry['main']) ? oss_image_urls($entry['main']) : null;
		if (!$main) {
			continue;
		}
		$pending[] = array(
			'sourceId'    => (int) $source,
			'source'      => oss_product_has_image($product, $source) ? oss_image_urls($source) : null,
			'main'        => $main,
			'wide'        => !empty($entry['wide']) ? oss_image_urls($entry['wide']) : null,
			'description' => isset($entry['description']) ? (string) $entry['description'] : '',
			'model'       => isset($entry['model']) ? (string) $entry['model'] : '',
			'created'     => isset($entry['created']) ? (int) $entry['created'] : 0,
		);
	}
	$history = array();
	foreach (oss_get_history($id) as $entry) {
		$history[] = array(
			'id'       => (string) $entry['id'],
			'time'     => (int) $entry['time'],
			'changes'  => count($entry['changes']),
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

/** Image sizes made while an image awaits review: only the two the Review screen shows. */
const OSS_REVIEW_SIZES = array('medium', 'large');

function oss_only_review_sizes($sizes) {
	return array_intersect_key($sizes, array_flip(OSS_REVIEW_SIZES));
}

/**
 * Saves one generated image (raw bytes) to the media library, flagged as pending (hidden from the
 * library). Only the Review sizes are made now; the rest are made if it is approved (oss_replace), so
 * images that are discarded never cost the server their thumbnails.
 */
function oss_save_generated($product, $source_id, $bytes, $name, $description, $model) {
	$type = is_string($bytes) && strlen($bytes) > 1000 ? oss_image_type($bytes) : null;
	if (!$type) {
		return new WP_Error('oss_image', 'The image must be a JPEG, PNG or WebP.', array('status' => 400));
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
	require_once ABSPATH . 'wp-admin/includes/image.php';
	add_filter('intermediate_image_sizes_advanced', 'oss_only_review_sizes', 99);
	wp_update_attachment_metadata($attachment_id, wp_generate_attachment_metadata($attachment_id, $upload['file']));
	remove_filter('intermediate_image_sizes_advanced', 'oss_only_review_sizes', 99);
	update_post_meta($attachment_id, OSS_GENERATED, 'pending');
	update_post_meta($attachment_id, '_oss_source', (int) $source_id);
	update_post_meta($attachment_id, '_oss_description', sanitize_textarea_field($description));
	update_post_meta($attachment_id, '_oss_model', sanitize_text_field($model));
	$alt = (string) get_post_meta($source_id, '_wp_attachment_image_alt', true);
	update_post_meta($attachment_id, '_wp_attachment_image_alt', $alt !== '' ? $alt : $product->get_name());
	return (int) $attachment_id;
}

/** Makes the image sizes an approved image still lacks (the shop's thumbnails), one image at a time. */
function oss_complete_sizes($attachment_id) {
	if (!function_exists('wp_update_image_subsizes')) {
		require_once ABSPATH . 'wp-admin/includes/image.php';
	}
	if (function_exists('wp_update_image_subsizes')) {
		wp_update_image_subsizes($attachment_id);
	}
}

/** Deletes a generated image that was never approved. Anything else is left alone. */
function oss_delete_generated($attachment_id) {
	$attachment_id = (int) $attachment_id;
	if (!$attachment_id || get_post_meta($attachment_id, OSS_GENERATED, true) !== 'pending') {
		return false;
	}
	return (bool) wp_delete_attachment($attachment_id, true);
}

/** Records a saved image as pending review for $source_id. A new main image starts a fresh entry. */
function oss_add_pending($product_id, $source_id, $variant, $attachment_id, $description, $model) {
	$pending = oss_get_pending($product_id);
	$entry = isset($pending[$source_id]) ? $pending[$source_id] : array();
	if ($variant === 'main') {
		// A new run for this image: the previous unapproved results go.
		foreach (array('main', 'wide') as $old) {
			if (!empty($entry[$old])) {
				oss_delete_generated($entry[$old]);
			}
		}
		$entry = array('main' => (int) $attachment_id, 'wide' => 0, 'description' => (string) $description,
			'model' => (string) $model, 'created' => time());
	} else {
		if (empty($entry['main'])) {
			return new WP_Error('oss_order', 'Save the main image before its wider version.', array('status' => 400));
		}
		if (!empty($entry['wide'])) {
			oss_delete_generated($entry['wide']);
		}
		$entry['wide'] = (int) $attachment_id;
	}
	$pending[$source_id] = $entry;
	oss_set_pending($product_id, $pending);
	return true;
}

/**
 * Puts approved images on the product. $items: [['sourceId' => id, 'variant' => 'main'|'wide'], ...].
 * The old images are unlinked, never deleted. Returns how many were replaced.
 */
function oss_replace($product, array $items) {
	$product_id = $product->get_id();
	$pending = oss_get_pending($product_id);
	$changes = array();
	foreach ($items as $item) {
		$source = isset($item['sourceId']) ? (int) $item['sourceId'] : 0;
		$variant = isset($item['variant']) && $item['variant'] === 'wide' ? 'wide' : 'main';
		if (!$source || empty($pending[$source])) {
			continue;
		}
		$entry = $pending[$source];
		$chosen = !empty($entry[$variant]) ? (int) $entry[$variant] : (int) $entry['main'];
		if (!$chosen || !get_post($chosen)) {
			continue;
		}
		// The old image may have been taken off the product since: then there is nothing to replace.
		if (!oss_swap_on_product($product, $source, $chosen)) {
			continue;
		}
		update_post_meta($chosen, OSS_GENERATED, 'approved');
		oss_complete_sizes($chosen);
		foreach (array('main', 'wide') as $other) {
			if (!empty($entry[$other]) && (int) $entry[$other] !== $chosen) {
				oss_delete_generated($entry[$other]);
			}
		}
		unset($pending[$source]);
		$changes[] = array('old' => $source, 'new' => $chosen);
	}
	if ($changes) {
		$product->save();
		oss_set_pending($product_id, $pending);
		$history = oss_get_history($product_id);
		array_unshift($history, array(
			'id'       => wp_generate_uuid4(),
			'time'     => time(),
			'user'     => get_current_user_id(),
			'changes'  => $changes,
			'restored' => null,
		));
		update_post_meta($product_id, OSS_HISTORY, array_slice($history, 0, 30));
	}
	return count($changes);
}

/** Deletes unapproved generated images (all of them, or those for the given source images). */
function oss_discard($product, array $source_ids) {
	$product_id = $product->get_id();
	$pending = oss_get_pending($product_id);
	$only = array_map('intval', $source_ids);
	$count = 0;
	foreach ($pending as $source => $entry) {
		if ($only && !in_array((int) $source, $only, true)) {
			continue;
		}
		foreach (array('main', 'wide') as $variant) {
			if (!empty($entry[$variant])) {
				oss_delete_generated($entry[$variant]);
			}
		}
		unset($pending[$source]);
		$count++;
	}
	oss_set_pending($product_id, $pending);
	return $count;
}

/**
 * Puts the previous images back: undoes the latest replacement not yet undone. The new images stay in
 * the media library. Returns how many images were put back.
 */
function oss_restore($product) {
	$product_id = $product->get_id();
	$history = oss_get_history($product_id);
	foreach ($history as $index => $entry) {
		if (!empty($entry['restored'])) {
			continue;
		}
		$count = 0;
		foreach ($entry['changes'] as $change) {
			if (get_post((int) $change['old']) && oss_swap_on_product($product, $change['new'], $change['old'])) {
				$count++;
			}
		}
		$product->save();
		$history[$index]['restored'] = time();
		update_post_meta($product_id, OSS_HISTORY, $history);
		return $count;
	}
	return 0;
}
