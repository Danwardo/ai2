<?php
/**
 * REST routes used by the Scene Studio app (namespace ottena-scene/v1). Every route needs a logged-in user
 * who can edit products and upload files, and the REST nonce the studio page passes to the app.
 */

if (!defined('ABSPATH')) {
	exit;
}

add_action('rest_api_init', 'oss_register_routes');

function oss_register_routes() {
	$namespace = 'ottena-scene/v1';
	$product_route = '/products/(?P<id>\d+)/';
	$routes = array(
		array('/gemini', 'POST', 'oss_rest_gemini'),
		array('/categories', 'GET', 'oss_rest_categories'),
		array('/products', 'GET', 'oss_rest_products'),
		array('/pending', 'GET', 'oss_rest_pending'),
		array('/results', 'POST', 'oss_rest_save_result'),
		array($product_route . 'replace', 'POST', 'oss_rest_replace'),
		array($product_route . 'discard', 'POST', 'oss_rest_discard'),
		array($product_route . 'restore', 'POST', 'oss_rest_restore'),
	);
	foreach ($routes as $route) {
		register_rest_route($namespace, $route[0], array(
			'methods'             => $route[1],
			'callback'            => $route[2],
			'permission_callback' => 'oss_can_use',
		));
	}
}

/** Saving a 4K image and making its preview sizes needs more time and memory than a normal request. */
function oss_long_request() {
	if (function_exists('set_time_limit')) {
		@set_time_limit(300);
	}
	wp_raise_memory_limit('image');
}

/**
 * One Gemini generateContent call with the key added here. The body (Gemini REST format, sent as plain
 * text so WordPress does not parse it) goes to Google untouched and the answer streams straight back:
 * see includes/proxy.php.
 */
function oss_rest_gemini(WP_REST_Request $request) {
	$key = oss_gemini_key();
	if ($key === '') {
		return new WP_Error('oss_no_key', 'Add your Gemini API key in WordPress first: Settings, Scene Studio.', array('status' => 400));
	}
	$model = (string) $request->get_param('model');
	$body = $request->get_body();
	if (!preg_match('/^gemini-[a-z0-9.\-]+$/', $model) || $body === '' || $body[0] !== '{') {
		return new WP_Error('oss_request', 'That request is not one the studio sends.', array('status' => 400));
	}
	$slot = oss_take_slot(oss_slot_dir(), oss_max_requests());
	if (!$slot) {
		return new WP_Error('oss_busy', 'Waiting for a free slot.', array('status' => 503));
	}
	$GLOBALS['oss_slot'] = $slot; // Held until this request ends.
	$url = 'https://generativelanguage.googleapis.com/v1beta/models/' . $model . ':generateContent';
	if (function_exists('curl_init')) {
		oss_stream_gemini($url, $key, $body);
		exit;
	}
	// Without curl: one buffered copy, still never decoded.
	if (function_exists('set_time_limit')) {
		@set_time_limit(320);
	}
	$response = wp_remote_post($url, array(
		'timeout' => 290,
		'headers' => array('Content-Type' => 'application/json', 'x-goog-api-key' => $key),
		'body'    => $body,
	));
	unset($body);
	header('Content-Type: application/json; charset=utf-8');
	if (is_wp_error($response)) {
		echo wp_json_encode(array('error' => array('code' => 502, 'message' => 'Google could not be reached from your server: ' . $response->get_error_message())));
	} else {
		echo wp_remote_retrieve_body($response);
	}
	exit;
}

function oss_rest_categories() {
	$terms = get_terms(array('taxonomy' => 'product_cat', 'hide_empty' => true));
	if (is_wp_error($terms)) {
		return array('categories' => array());
	}
	$by_id = array();
	foreach ($terms as $term) {
		$by_id[$term->term_id] = $term;
	}
	$categories = array();
	foreach ($terms as $term) {
		// "Parent › Child", so same-named categories can be told apart.
		$names = array($term->name);
		$parent = $term->parent;
		while ($parent && isset($by_id[$parent]) && count($names) < 5) {
			array_unshift($names, $by_id[$parent]->name);
			$parent = $by_id[$parent]->parent;
		}
		$categories[] = array('id' => $term->term_id, 'name' => implode(' › ', $names), 'count' => (int) $term->count, 'parent' => (int) $term->parent);
	}
	usort($categories, function ($a, $b) {
		return strcasecmp($a['name'], $b['name']);
	});
	return array('categories' => $categories);
}

function oss_product_query(array $extra) {
	return new WP_Query(array_merge(array(
		'post_type'           => 'product',
		'post_status'         => array('publish', 'draft', 'pending', 'private', 'future'),
		'orderby'             => 'title',
		'order'               => 'ASC',
		'fields'              => 'ids',
		'ignore_sticky_posts' => true,
	), $extra));
}

function oss_rest_products(WP_REST_Request $request) {
	$page = max(1, (int) $request->get_param('page'));
	$args = array('posts_per_page' => 20, 'paged' => $page);
	$search = trim((string) $request->get_param('search'));
	if ($search !== '') {
		$args['s'] = $search;
	}
	$category = (int) $request->get_param('category');
	if ($category) {
		$args['tax_query'] = array(array('taxonomy' => 'product_cat', 'field' => 'term_id', 'terms' => $category, 'include_children' => true));
	}
	$status = (string) $request->get_param('status');
	if ($status === 'pending' || $status === 'replaced') {
		$args['meta_query'] = array(array('key' => $status === 'pending' ? OSS_PENDING : OSS_HISTORY, 'compare' => 'EXISTS'));
	}
	$query = oss_product_query($args);
	$ids = array_map('intval', $query->posts);
	// A search that is exactly a SKU puts that product first.
	if ($search !== '' && $page === 1 && function_exists('wc_get_product_id_by_sku')) {
		$sku_id = (int) wc_get_product_id_by_sku($search);
		if ($sku_id && get_post_type($sku_id) === 'product_variation') {
			$sku_id = (int) wp_get_post_parent_id($sku_id);
		}
		if ($sku_id && get_post_type($sku_id) === 'product' && !in_array($sku_id, $ids, true)) {
			array_unshift($ids, $sku_id);
		}
	}
	$products = array();
	foreach ($ids as $id) {
		$product = wc_get_product($id);
		if ($product) {
			$products[] = oss_product_data($product);
		}
	}
	return array('products' => $products, 'total' => (int) $query->found_posts, 'pages' => (int) $query->max_num_pages);
}

function oss_rest_pending() {
	$query = oss_product_query(array('posts_per_page' => 200, 'meta_query' => array(array('key' => OSS_PENDING, 'compare' => 'EXISTS'))));
	$products = array();
	foreach ($query->posts as $id) {
		$product = wc_get_product($id);
		if ($product) {
			$data = oss_product_data($product);
			if ($data['pending']) {
				$products[] = $data;
			}
		}
	}
	return array('products' => $products);
}

/** The product from the route, or an error the app can show. */
function oss_route_product(WP_REST_Request $request) {
	$product = wc_get_product((int) $request->get_param('id'));
	if (!$product || $product->get_type() === 'variation') {
		return new WP_Error('oss_product', 'That product no longer exists.', array('status' => 404));
	}
	if (!current_user_can('edit_post', $product->get_id())) {
		return new WP_Error('oss_forbidden', 'You cannot edit this product.', array('status' => 403));
	}
	return $product;
}

/**
 * Saves one generated image for review. The image arrives as the raw request body (JPEG, PNG or WebP
 * bytes), the details as query parameters: no base64 and no JSON to decode.
 */
function oss_rest_save_result(WP_REST_Request $request) {
	$request->set_param('id', (int) $request->get_param('productId'));
	$product = oss_route_product($request);
	if (is_wp_error($product)) {
		return $product;
	}
	$source_id = (int) $request->get_param('sourceId');
	$variant = $request->get_param('variant') === 'wide' ? 'wide' : 'main';
	if (!oss_product_has_image($product, $source_id)) {
		return new WP_Error('oss_source', 'That image is no longer on this product, so its new version was not saved.', array('status' => 409));
	}
	oss_long_request();
	$description = (string) $request->get_param('description');
	$model = (string) $request->get_param('model');
	$attachment_id = oss_save_generated($product, $source_id, $request->get_body(), (string) $request->get_param('name'), $description, $model);
	if (is_wp_error($attachment_id)) {
		return $attachment_id;
	}
	$added = oss_add_pending($product->get_id(), $source_id, $variant, $attachment_id, $description, $model);
	if (is_wp_error($added)) {
		oss_delete_generated($attachment_id);
		return $added;
	}
	return array('id' => $attachment_id);
}

function oss_rest_replace(WP_REST_Request $request) {
	$product = oss_route_product($request);
	if (is_wp_error($product)) {
		return $product;
	}
	$items = $request->get_param('items');
	$replaced = oss_replace($product, is_array($items) ? $items : array());
	return array('product' => oss_product_data(wc_get_product($product->get_id())), 'replaced' => $replaced);
}

function oss_rest_discard(WP_REST_Request $request) {
	$product = oss_route_product($request);
	if (is_wp_error($product)) {
		return $product;
	}
	$sources = $request->get_param('sourceIds');
	$discarded = oss_discard($product, is_array($sources) ? $sources : array());
	return array('product' => oss_product_data($product), 'discarded' => $discarded);
}

function oss_rest_restore(WP_REST_Request $request) {
	$product = oss_route_product($request);
	if (is_wp_error($product)) {
		return $product;
	}
	$restored = oss_restore($product);
	return array('product' => oss_product_data(wc_get_product($product->get_id())), 'restored' => $restored);
}
