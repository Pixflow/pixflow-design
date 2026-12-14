<?php
declare(strict_types=1);
namespace PixflowDesign\WordPress\Admin {
    class WpAdminCapabilityRegistry { public function find(string $id): ?array { return $GLOBALS['capability']; } }
    class WpAdminPairingService { public function site_id(): string { return 'site'; } }
}
namespace {
define('ABSPATH', __DIR__ . '/');
class WP_Error { public function __construct(public string $code, public string $message, public array $data) {} }
function get_current_user_id() { return 7; }
function current_user_can($cap, $id = 0) { return ($GLOBALS['permissions'][$cap] ?? false) && $id !== 14; }
function get_post_type($id) { return 'attachment'; }
function wp_json_encode($value) { return json_encode($value); }
function sanitize_textarea_field($value) { return $value; }

function get_option($name, $default = false) { return ['op_1' => $GLOBALS['operation']]; }
function sanitize_key($s) { return $s; }
function get_post($id) { return (object) ['post_type' => 'attachment']; }
function verify($ok, $message) { if (!$ok) throw new \RuntimeException($message); }
require __DIR__ . '/../src/Admin/WpAdminCapabilitySafetyPlane.php';
require_once __DIR__ . '/../src/autoload.php';
\PixflowDesign\WordPress\Modules\FeatureContributions::add('advanced-site-tools', static fn(): string => 'qa-advanced-tools');
\PixflowDesign\WordPress\Modules\FeatureContributions::authorize_using(static fn(): bool => true);
$type = new \ReflectionClass(\PixflowDesign\WordPress\Admin\WpAdminCapabilitySafetyPlane::class);
$plane = $type->newInstanceWithoutConstructor();
$type->getProperty('registry')->setValue($plane, new \PixflowDesign\WordPress\Admin\WpAdminCapabilityRegistry());
$type->getProperty('pairing')->setValue($plane, new \PixflowDesign\WordPress\Admin\WpAdminPairingService());
$operation = ['operationId' => 'op_1', 'siteId' => 'site', 'userId' => '7', 'status' => 'committed', 'capabilityId' => 'code-write', 'arguments' => [], 'rollback' => ['supported' => false]];
$capability = ['permission' => ['required' => ['manage_options', 'edit_theme_options'], 'targetType' => 'site']];
$permissions = ['manage_options' => true, 'edit_theme_options' => false];
$before = $operation;
verify($plane->rollback(['operationId' => 'op_1']) instanceof WP_Error && $operation === $before, 'A demoted owner passed the rollback permission boundary');
$permissions['edit_theme_options'] = true;
verify($plane->rollback(['operationId' => 'op_1'])['status'] === 'unavailable', 'Authorized rollback did not reach normal handler selection');
$capability = null;
verify($plane->rollback(['operationId' => 'op_1']) instanceof WP_Error, 'Removed integration remained callable');
$capability = ['permission' => ['required' => ['read_post', 'edit_post'], 'targetType' => 'media']];
$operation['arguments'] = ['attachmentId' => 13];
$permissions = ['read_post' => true];
verify($plane->rollback(['operationId' => 'op_1']) instanceof WP_Error, 'Read-only media permission allowed rollback');
$permissions['edit_post'] = true;
verify($plane->rollback(['operationId' => 'op_1'])['status'] === 'unavailable', 'Authorized media target was rejected');
$capability = ['permission' => ['required' => ['upload_files'], 'targetType' => 'site']];
$operation['handler'] = 'list_media';
$operation['arguments'] = [];
$operation['result'] = ['total'=>2, 'availableTypes'=>['audio'], 'items'=>[['attachmentId'=>13], ['attachmentId'=>14]]];
$operation['rollback'] = ['supported'=>true, 'beforeDocument'=>'private fixture'];
verify($plane->operation('op_1') instanceof WP_Error, 'A historical operation must recheck the current capability.');
$permissions['upload_files'] = true;
$public = $plane->operation('op_1');
verify($public['result']['items'] === [['attachmentId'=>13]] && $public['result']['total'] === null && !isset($public['result']['availableTypes']), 'Historical media views must recheck the attachment and aggregate permissions.');
verify($public['rollback']['beforeDocument'] === ['redacted'=>true], 'Historical operation metadata must redact private rollback content.');
$operation['siteId'] = 'other';
verify($plane->operation('op_1') instanceof WP_Error, 'Historical operations must remain site-bound.');
echo "Rollback and historical-read boundaries: 9 checks passed\n";
}
