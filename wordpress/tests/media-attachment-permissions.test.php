<?php
declare(strict_types=1);
define('ABSPATH', __DIR__ . '/');
$read = false; $edit = false; $writes = []; $checks = 0;
class WP_Error { public function __construct(public string $code, public string $message, public array $data) {} }
class WP_Query {
    public array $posts = [17];
    public int $found_posts = 0;
    public function __construct(array $args) {
        if (!isset($args['paged'])) return;
        $GLOBALS['queries'][] = $args;
        $ids = $args['post__in'] ?? [16, 17];
        $ids = array_values(array_filter($ids, static fn($id) => $id >= 16 && $id <= $GLOBALS['max_id']));
        rsort($ids);
        if (($args['s'] ?? '') === 'private') $ids = array_values(array_filter($ids, static fn($id) => $id % 2 === 0));
        if (($args['s'] ?? '') === 'absent') $ids = [];
        $this->found_posts = !empty($args['no_found_rows']) ? 0 : count($ids);
        $this->posts = array_map(static function ($id) { $p = new WP_Post(); $p->ID = $id; return $p; }, $ids);
    }
}
$wpdb = new class {
    public string $last_error = '';
    public string $posts = 'wp_posts';
    public function get_col($query) { return ['audio/mpeg', 'application/pdf']; }
    public function get_var($query) { ++$GLOBALS['high_reads']; return $GLOBALS['max_id']; }
};
$max_id = 17; $high_reads = 0; $queries = []; $permissions = 0; $admin = false;
function wp_get_mime_types() { return ['mp3'=>'audio/mpeg','pdf'=>'application/pdf']; }
function __($text) { return $text; }
function is_wp_error($value) { return $value instanceof WP_Error; }
function current_user_can($cap, $id = 0) {
    if ($cap === 'manage_options') return $GLOBALS['admin'];
    ++$GLOBALS['permissions'];
    return $id % 2 === 1 && $id <= $GLOBALS['max_id'] && ($cap === 'read_post' ? $GLOBALS['read'] : ($cap === 'edit_post' && $GLOBALS['edit']));
}
function get_post_type($id) { return $id >= 16 && $id <= $GLOBALS['max_id'] ? 'attachment' : 'post'; }
function get_post_mime_type($id) { return 'audio/mpeg'; }
function get_attached_file($id) { return __FILE__; }
function sanitize_file_name($v) { return basename($v); }
function sanitize_mime_type($v) { return $v; }
function sanitize_key($v) { return $v; }
function sanitize_text_field($v) { return $v; }
function sanitize_textarea_field($v) { return $v; }
function esc_url_raw($v) { return $v; }
function admin_url($path = '') { return 'https://site.test/wp-admin/' . $path; }
function add_query_arg($key, $value, $url) { return $url . '?' . urlencode($key) . '=' . urlencode((string) $value); }
function update_post_meta($id, $key, $value) { $GLOBALS['writes'][] = [$id, $key, $value]; }
class WP_Post { public int $ID = 17; public string $post_excerpt = ''; public string $post_content = ''; public string $post_status = 'inherit'; public string $post_date_gmt = '2026-10-13'; public string $post_modified_gmt = '2026-10-13'; }
function get_post($id) { return new WP_Post(); }
function wp_get_attachment_url($id) { return 'https://site.test/test.mp3'; }
function wp_get_attachment_metadata($id) { return []; }
function get_the_title($id) { return 'Test'; }
function get_post_meta($id, $key, $single = false) { return ''; }
function delete_post_meta($id, $key) { $GLOBALS['writes'][] = [$id, $key, null]; }
function wp_update_post($value) { $GLOBALS['writes'][] = $value; }
function mysql_to_rfc3339($value) { return $value; }
function verify($ok, $message) { ++$GLOBALS['checks']; if (!$ok) throw new RuntimeException($message); }
require __DIR__ . '/../src/Media/MediaLibraryService.php';
$service = new \PixflowDesign\WordPress\Media\MediaLibraryService();
$result = $service->read_attachment_content(17);
verify($result instanceof WP_Error && $result->data['status'] === 403, 'Attachment bytes leaked without read_post');
$read = true;
$result = $service->read_attachment_content(17);
verify(is_array($result) && base64_decode($result['contentBase64']) === file_get_contents(__FILE__), 'Authorized bytes changed');
verify($service->read_attachment_content(99) instanceof WP_Error, 'Non-attachment accepted');
$result = $service->save_generated(['filename' => 'test.mp3', 'mimeType' => 'audio/mpeg', 'contentBase64' => base64_encode('known bytes'), 'title' => 'Replacement']);
verify($result instanceof WP_Error && $result->data['status'] === 403, 'Duplicate reuse bypassed edit_post');
verify($writes === [], 'Denied duplicate modified attachment metadata');
verify($service->import_wp_attachments([17]) === [] && $writes === [], 'Import modified an inaccessible attachment');
$edit = true;
$service->import_wp_attachments([17]);
verify(count($writes) === 2, 'Authorized import no longer marks the attachment');
$result = $service->save_generated(['filename' => 'test.mp3', 'mimeType' => 'audio/mpeg', 'contentBase64' => base64_encode('known bytes'), 'title' => 'Replacement']);
verify(is_array($result) && $result['reused'] === true && $result['attachmentId'] === 17, 'Authorized duplicate reuse must preserve attachment identity');
verify(in_array(['ID' => 17, 'post_title' => 'Replacement'], $writes, true), 'Authorized duplicate metadata was not updated');
$inventory = $service->list(['cursor' => 0]);
verify($inventory['total'] === null && $inventory['nextCursor'] === null && array_column($inventory['items'], 'attachmentId') === [17], 'Restricted inventory protects object and aggregate visibility.');
verify(array_column($inventory['availableTypes'], 'value') === ['audio', 'pdf'], 'Restricted filters reflect supported MIME types.');
$max_id = 1000000;
$permissions = 0; $queries = []; $high_reads = 0;
$private = $service->list(['cursor'=>0, 'search'=>'private']);
$absent = $service->list(['cursor'=>0, 'search'=>'absent']);
verify($private === $absent && $private['nextCursor'] === 999488, 'Restricted search metadata must be independent of hidden matches.');
verify(count($queries) === 2 && $high_reads === 2 && $permissions <= 512, 'Large libraries must do bounded permission and query work.');
foreach ($queries as $args) verify(count($args['post__in']) === 512 && $args['no_found_rows'] && !$args['cache_results'], 'Each restricted query must be bounded and avoid shared result caches.');
$first = $service->list(['cursor'=>0, 'perPage'=>2]);
$second = $service->list(['cursor'=>$first['nextCursor'], 'perPage'=>2]);
verify(array_column(array_merge($first['items'], $second['items']), 'attachmentId') === [999999, 999997, 999995, 999993], 'Dense windows cannot skip or repeat authorized rows between pages.');
$legacy = $service->list(['page'=>2, 'perPage'=>2]);
verify(array_column($legacy['items'], 'attachmentId') === [999997], 'Legacy numbered pages retain bounded forward progress.');
$wpdb->last_error = 'Inventory temporarily unavailable';
$failed_scan = $service->list(['cursor' => 0]);
verify($failed_scan instanceof WP_Error && $failed_scan->data['status'] === 503, 'An inventory read failure must not look like an empty library.');
$wpdb->last_error = '';
$max_id = 17; $admin = true;
$site_inventory = $service->list();
verify($site_inventory['total'] === 2 && count($site_inventory['items']) === 1, 'The site administrator retains site-level totals and per-object body checks.');
echo "Media attachment permissions: $checks checks passed\n";
