<?php
declare(strict_types=1);

define('ABSPATH', dirname(__DIR__) . '/');
function wp_unslash($value) { return stripslashes($value); }
function wp_parse_url($value, $component) { return parse_url($value, $component); }
function sanitize_text_field($value) { return trim(strip_tags($value)); }
class WP_User { public string $user_login = 'tester'; public string $display_name = 'Tester'; }
class WP_Taxonomy { public function __construct(public bool $show_ui, public object $cap) {} }
class WP_Term { public string $taxonomy = 'team'; public string $name = 'Team'; public string $slug = 'team'; }
function get_taxonomy($name) { return $GLOBALS['taxonomy']; }
function get_term($id,$taxonomy) { return new WP_Term(); }
function get_userdata($id) { return new WP_User(); }
function is_wp_error($value) { return false; }
function get_current_user_id() { return 5; }
function is_multisite() { return true; }
function is_user_member_of_blog($id) { return $id === 7; }
function current_user_can($cap) { return !empty($GLOBALS['caps'][$cap]); }
function sanitize_key($s) { return $s; }
function sanitize_user($s,$strict) { return $s; }
function sanitize_title($s) { return $s; }
require dirname(__DIR__) . '/src/Admin/WpAdminContext.php';
require dirname(__DIR__) . '/src/Admin/WpAdminSurfacePolicy.php';

set_error_handler(static function (int $severity, string $message): never { throw new ErrorException($message, 0, $severity); });
$context = new \PixflowDesign\WordPress\Admin\WpAdminContext();
$resolve = new ReflectionMethod($context, 'resolve_object');
$lookup = static fn(array $hints) => $resolve->invoke($context, null, ['taxonomy' => 'team'], $hints);
$taxonomy = new WP_Taxonomy(true, (object) ['assign_terms' => 'assign_team']);
$caps = ['list_users' => true];
if ($lookup(['termId' => 10]) !== null) throw new RuntimeException('Restricted taxonomy term disclosed.');
$caps['assign_team'] = true;
if ($lookup(['termId' => 10])['name'] !== 'Team') throw new RuntimeException('Permitted taxonomy missing.');
$taxonomy->show_ui = false;
if ($lookup(['termId' => 10]) !== null) throw new RuntimeException('Hidden admin taxonomy disclosed.');
if ($lookup(['userId' => 8]) !== null) throw new RuntimeException('Nonmember profile disclosed.');
if ($lookup(['userId' => 7])['kind'] !== 'user') throw new RuntimeException('Member profile missing.');
$caps = [];
if ($lookup(['userId' => 7]) !== null || $lookup(['userId' => 5])['kind'] !== 'user') throw new RuntimeException('User context permissions incorrect.');
$path = new ReflectionMethod($context, 'request_path');
$positive = new ReflectionMethod($context, 'positive_int');
foreach ([null, [], ['post.php'], new stdClass()] as $invalid) {
    $_SERVER['REQUEST_URI'] = $invalid;
    if ($path->invoke($context) !== '') throw new RuntimeException('Malformed request path was not ignored.');
}
$_SERVER['REQUEST_URI'] = '/wp-admin/post.php?post=42&secret=private';
if ($path->invoke($context) !== '/wp-admin/post.php') throw new RuntimeException('Query parameters leaked into context.');
foreach ([[], ['42'], "42 OR 1=1", new stdClass(), -12] as $invalid) {
    if ($positive->invoke($context, $invalid) !== 0) throw new RuntimeException('Malformed object ID was accepted.');
}
if ($positive->invoke($context, '42') !== 42) throw new RuntimeException('Existing numeric object IDs changed.');
restore_error_handler();
echo "WP admin context request inputs: passed\n";
