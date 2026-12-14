<?php

declare(strict_types=1);

define('ABSPATH', __DIR__ . '/fixture/');
define('PIXFLOW_DESIGN_PLUGIN_DIR', dirname(__DIR__) . '/');

final class WP_Error {}

final class WP_Post
{
    public string $post_status = 'draft';
    public string $post_password = '';
    public string $post_date_gmt = '2026-08-30 00:00:00';
    public string $post_excerpt = '';
    public string $post_modified_gmt = '2026-08-30 00:00:00';
    public int $post_author = 2;
    public int $post_parent = 0;
    public string $post_name;
    public string $post_content = '';

    public function __construct(
        public int $ID,
        public string $post_type,
        public string $post_title,
    ) {
        $this->post_name = strtolower(str_replace(' ', '-', $post_title));
    }
}

final class WP_Post_Type
{
    public bool $show_ui = true;
    public object $cap;

    public function __construct(public string $name)
    {
        $this->cap = (object) ['edit_posts' => 'edit_posts', 'create_posts' => 'edit_posts', 'publish_posts' => 'publish_posts'];
    }
}

$GLOBALS['pixflow_inventory_posts'] = [
    new WP_Post(10, 'post', 'Services Update'),
    new WP_Post(20, 'page', 'Services New'),
];
$GLOBALS['pixflow_inventory_last_query'] = [];

function sanitize_key(string $value): string { return preg_replace('/[^a-z0-9_-]/', '', strtolower($value)) ?? ''; }
function sanitize_text_field(string $value): string { return trim(strip_tags($value)); }
function sanitize_textarea_field(string $value): string { return trim(strip_tags($value)); }
function sanitize_title(string $value): string { return trim(preg_replace('/[^a-z0-9-]+/', '-', strtolower($value)) ?? '', '-'); }
function esc_url_raw(string $value): string { return $value; }
function wp_kses_post(string $value): string { return $value; }
function wp_json_encode(mixed $value): string|false { return json_encode($value); }
function current_user_can(string $capability, mixed ...$args): bool {
    if (in_array($capability, $GLOBALS['denied_caps'] ?? [], true)) return false;
    if ($capability === 'read_post' && ($args[0] ?? 0) === ($GLOBALS['hidden_attachment'] ?? -1)) return false;
    return $capability !== 'edit_post' || ($GLOBALS['can_edit_target'] ?? true);
}
function get_post_type($id) { return get_post($id)->post_type ?? false; }
function get_site_option($key, $fallback = false) { return $fallback; }
function get_template() { return 'fixture'; }
function get_stylesheet() { return 'fixture'; }
function get_bloginfo($key) { return 'test'; }
function is_wp_error($value) { return $value instanceof WP_Error; }
function post_password_required(WP_Post $post): bool { return $post->post_password !== '' && empty($GLOBALS['has_post_password_cookie']); }
function get_post(int $id): ?WP_Post {
    foreach ($GLOBALS['pixflow_inventory_posts'] as $post) if ($post->ID === $id) return $post;
    return null;
}
function post_type_supports(string $type, string $feature): bool { return true; }
function parse_blocks(string $content): array { return []; }
function wp_check_invalid_utf8(string $value): string { return $value; }
function wp_generate_uuid4(): string { return '5ef2466e-a9e2-49d5-9f74-e23607dc2d91'; }
function home_url(): string { return 'https://example.test/'; }
function untrailingslashit(string $value): string { return rtrim($value, '/'); }
function get_current_user_id(): int { return 7; }
function get_option(string $key, mixed $default = false): mixed { return $GLOBALS['test_options'][$key] ?? $default; }
function set_transient(string $key, mixed $value, int $ttl): void { $GLOBALS['test_transients'][$key] = $value; }
function get_transient(string $key): mixed { return $GLOBALS['test_transients'][$key] ?? false; }
function get_post_thumbnail_id(int $post_id): int { return 0; }
function get_permalink(WP_Post $post): string { return 'http://example.test/?p=' . $post->ID; }
function get_post_meta(int $post_id, string $key, bool $single = true): string { return ''; }
function get_object_taxonomies(string $post_type, string $output): array { return []; }
function wp_get_post_terms(int $post_id, string $taxonomy, array $args = []): array { return []; }
function get_post_stati(array $args, string $output): array { return ['publish', 'draft', 'pending', 'private', 'future']; }
function get_post_type_object(string $post_type): ?WP_Post_Type
{
    return in_array($post_type, ['post', 'page', 'bricks_template'], true) ? new WP_Post_Type($post_type) : null;
}
function get_post_types(array $args, string $output): array
{
    return [
        'post' => new WP_Post_Type('post'),
        'page' => new WP_Post_Type('page'),
        'bricks_template' => new WP_Post_Type('bricks_template'),
    ];
}
function get_posts(array $query): array
{
    $GLOBALS['pixflow_inventory_last_query'] = $query;
    $types = (array) ($query['post_type'] ?? 'post');
    $search = strtolower((string) ($query['s'] ?? ''));
    return array_values(array_filter(
        $GLOBALS['pixflow_inventory_posts'],
        static fn(WP_Post $post): bool => in_array($post->post_type, $types, true)
            && ($search === '' || str_contains(strtolower($post->post_title), $search)),
    ));
}

require dirname(__DIR__) . '/src/autoload.php';

use PixflowDesign\WordPress\Admin\WpAdminWordPressCapabilityService;
use PixflowDesign\WordPress\Admin\Gutenberg\GutenbergDocumentRepository;
use PixflowDesign\WordPress\Admin\WpAdminCapabilitySafetyPlane;

function expect_inventory(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

$service = new WpAdminWordPressCapabilityService();
$all_types = $service->list_posts(['search' => 'Services New', 'status' => 'any']);
expect_inventory(is_array($all_types) && count($all_types) === 1, 'An omitted postType must search all editable content types.');
expect_inventory(($all_types[0]['id'] ?? 0) === 20, 'The cross-type inventory must surface the matching page.');
expect_inventory(($GLOBALS['pixflow_inventory_last_query']['post_type'] ?? null) === ['post', 'page'], 'Builder/system types must remain excluded from the all-type inventory.');

$posts_only = $service->list_posts(['postType' => 'post', 'search' => 'Services', 'status' => 'any']);
expect_inventory(is_array($posts_only) && count($posts_only) === 1 && ($posts_only[0]['id'] ?? 0) === 10, 'An explicit postType must remain a strict filter.');

$post = get_post(10);
$post->post_status = 'publish';
$post->post_excerpt = 'Member announcement';
$post->post_content = 'Meeting minutes';
$GLOBALS['can_edit_target'] = false;
$documents = new GutenbergDocumentRepository();
expect_inventory($documents->read(10)['contentRaw'] === $post->post_content, 'Public posts must remain readable by a non-editor.');

$post->post_password = 'protected';
expect_inventory($documents->read(10) instanceof WP_Error, 'Protected Gutenberg source must require the password or editing permission.');
expect_inventory($service->get_post(10) instanceof WP_Error && $service->get_post_metadata(10) instanceof WP_Error, 'Protected content and manual excerpts require access.');
expect_inventory($service->list_posts(['postType' => 'post']) === [], 'The inventory must omit inaccessible posts.');

$GLOBALS['has_post_password_cookie'] = true;
expect_inventory($documents->read(10)['contentRaw'] === $post->post_content, 'A valid WordPress post password must permit reading.');
$post->post_content = str_repeat('a', 100 * 1024);
$binding = ['sessionId' => 'session', 'conversationId' => 'chat', 'sourceMessageId' => 'message', 'tabId' => 'tab'];
$snapshot = $documents->read(10, [], $binding);
$chunk = ['snapshotId' => $snapshot['snapshotId'], 'cursor' => 0];
expect_inventory($documents->read(10, $chunk, $binding)['contentFragment'] !== '', 'Authorized chunk reads must still work.');
$GLOBALS['has_post_password_cookie'] = false;
expect_inventory($documents->read(10, $chunk, $binding) instanceof WP_Error, 'A snapshot cannot outlive the readerâ€™s password access.');

$journalKey = 'pixflow_design_wp_admin_operations_v1';
$GLOBALS['test_options'][$journalKey]['op_read'] = ['operationId' => 'op_read', 'userId' => '7', 'handler' => 'gutenberg_read_document',
    'arguments' => ['postId' => 10], 'result' => ['schema' => 'pixflow.wp-admin.gutenberg-read.v2', 'contentRaw' => 'Meeting minutes']];
$GLOBALS['test_options'][$journalKey]['op_list'] = ['operationId' => 'op_list', 'userId' => '7', 'handler' => 'list_posts',
    'arguments' => [], 'result' => [['id' => 10, 'excerpt' => 'Member announcement']]];
$site = hash('sha256', untrailingslashit(home_url()));
$ops = &$GLOBALS['test_options'][$journalKey];
$ops['op_read'] += ['siteId' => $site, 'capabilityId' => 'pixflow/wp-admin/get-post'];
$ops['op_list'] += ['siteId' => $site, 'capabilityId' => 'pixflow/wp-admin/list-posts'];
$site = hash('sha256', untrailingslashit(home_url()));
$ops = &$GLOBALS['test_options'][$journalKey];
$ops['op_read'] += ['siteId' => $site, 'capabilityId' => 'pixflow/wp-admin/get-post'];
$ops['op_list'] += ['siteId' => $site, 'capabilityId' => 'pixflow/wp-admin/list-posts'];
$plane = new WpAdminCapabilitySafetyPlane();
expect_inventory($plane->operation('op_read') instanceof WP_Error, 'Historical reads must check current content access.');
expect_inventory($plane->operation('op_list')['result'] === [], 'Historical inventory must omit protected excerpts.');
$ops['settings'] = ['userId'=>'7','siteId'=>$site,'capabilityId'=>'pixflow/wp-admin/read-settings','handler'=>'settings_read','result'=>['settings'=>[]]];
$GLOBALS['denied_caps'] = ['manage_options'];
expect_inventory($plane->operation('settings') instanceof WP_Error, 'Demoted users cannot retrieve old administrator results.');
$GLOBALS['denied_caps'] = [];
$GLOBALS['pixflow_inventory_posts'][] = new WP_Post(40, 'attachment', 'Visible');
$GLOBALS['pixflow_inventory_posts'][] = new WP_Post(41, 'attachment', 'Restricted');
$GLOBALS['hidden_attachment'] = 41;
$ops['media'] = ['userId'=>'7','siteId'=>$site,'capabilityId'=>'pixflow/wp-admin/list-media','handler'=>'list_media','result'=>['items'=>[['attachmentId'=>40],['attachmentId'=>41]]]];
expect_inventory($plane->operation('media')['result']['items'] === [['attachmentId'=>40]], 'Historic media lists must omit restricted attachments.');
$ops['attachment'] = ['userId'=>'7','siteId'=>$site,'capabilityId'=>'pixflow/wp-admin/get-media','handler'=>'get_media','arguments'=>['attachmentId'=>41],'result'=>['attachmentId'=>41]];
expect_inventory($plane->operation('attachment') instanceof WP_Error, 'Historic attachment details must require current access.');
$ops['media']['rollback'] = ['supported'=>true, 'beforeDocument'=>['private'=>'private']];
expect_inventory($plane->operation('media')['rollback']['beforeDocument'] === ['redacted'=>true], 'A rollback journal must not expose private document data.');
$GLOBALS['can_edit_target'] = true;
expect_inventory($documents->read(10, $chunk, $binding)['contentFragment'] !== '', 'A post editor can read protected chunks without a password cookie.');
expect_inventory($service->list_posts(['postType' => 'post'])[0]['excerpt'] === $post->post_excerpt, 'A post editor can still read the manual excerpt.');

echo "wp-admin list-posts inventory regression tests passed\n";
