<?php
declare(strict_types=1);

use PixflowDesign\WordPress\Admin\WpAdminPairingService;
use PixflowDesign\WordPress\License\CentralEntitlements;

define('ABSPATH', __DIR__);
require dirname(__DIR__) . '/src/autoload.php';

final class WP_REST_Request {
    public function __construct(private string $token, private bool $probe = false) {}
    public function get_header(string $name): string { if ($name === 'x-pixflow-pairing-check' && $this->probe) return '1'; return $name === 'authorization' ? 'Bearer ' . $this->token : ''; }
}
function get_current_user_id(): int { return $GLOBALS['user_id']; }
function wp_set_current_user(int $id): void { $GLOBALS['user_id'] = $id; }
function is_user_logged_in(): bool { return get_current_user_id() > 0; }
function current_user_can(string $capability): bool { return in_array($capability, $GLOBALS['capabilities'][get_current_user_id()] ?? [], true); }
function apply_filters(string $name, string $value): string { return $GLOBALS['launcher_capability'] ?? $value; }
function sanitize_key(string $value): string { return $value; }
function home_url(): string { return $GLOBALS['site_url'] ?? 'https://example.test/'; }
function untrailingslashit(string $value): string { return rtrim($value, '/'); }
function wp_generate_uuid4(): string { return bin2hex(random_bytes(16)); }
function get_user_meta(int $id, string $key, bool $single): mixed { return $GLOBALS['meta'][$id][$key] ?? ''; }
require __DIR__ . '/fixtures/pairing-option-store.php';
function check(bool $ok, string $message): void { if (!$ok) throw new RuntimeException($message); }

$user_id = 8;
$capabilities = [8 => ['edit_posts']];
$service = new WpAdminPairingService();
$request = new WP_REST_Request($service->issue()['token']);
$central = new CentralEntitlements();

wp_set_current_user(0);
check($service->authenticate_request($request) && get_current_user_id() === 8, 'A valid pairing must select the issuing user.');
$launcher_capability = 'manage_options';
wp_set_current_user(0);
$records_before = $site_options;
check(!$service->authenticate_request($request), 'Existing tokens must honor the current launcher capability.');
check(get_current_user_id() === 0 && $site_options === $records_before, 'Rejected authentication must preserve the caller identity and credential record.');
unset($launcher_capability);
$capabilities[8] = ['read'];
check(!$service->authenticate_request($request), 'A demoted account must lose paired WP Admin access.');

$capabilities[8] = ['edit_posts'];
wp_set_current_user(0);
check(!$central->can_deliver_to_bridge($request), 'A contributor pairing must not authorize delivery of the site Bridge grant.');
$capabilities[8][] = 'manage_options';
wp_set_current_user(0);
check($central->can_deliver_to_bridge($request), 'An administrator pairing must still authorize grant delivery.');

$probe = $service->issue();
$probe_request = new WP_REST_Request($probe['token'], true);
wp_set_current_user(0);
$unchanged = $site_options;
check($central->can_deliver_to_bridge($probe_request), 'A paired admin can check the credential.');
check($site_options === $unchanged, 'Checking a credential must not update the database.');
wp_set_current_user(8);
check($service->revoke($probe['tokenId']), 'Admin can revoke a credential.');
wp_set_current_user(0);
check(!$central->can_deliver_to_bridge($probe_request), 'A revoked credential fails the same lightweight check.');
wp_set_current_user(8);
$first = $service->issue();
$second = $service->issue();
$before_replace = static function () use ($service, $first): void {
    check($service->revoke($first['tokenId']), 'A concurrent revocation should succeed.');
};
$service->authenticate_token($first['token']);
check($service->authenticate_token($first['token']) === null, 'Authentication telemetry must never resurrect a revoked token.');
check($service->authenticate_token($second['token']) !== null, 'An independent token should remain valid.');
$before_replace = static function () use ($service, $second): void {
    check($service->revoke($second['tokenId']), 'Revocation should survive a concurrent issuance.');
};
$third = $service->issue();
check($service->authenticate_token($second['token']) === null && $service->authenticate_token($third['token']) !== null,
    'An issuance retry must preserve the independent revocation.');
$key = 'pixflow_design_wp_admin_pairings_v1';
foreach (['', []] as $old) {
    unset($site_options[home_url()]);
    $meta[8][$key] = $old;
    $migrated = $service->issue();
    check($service->authenticate_token($migrated['token']) !== null, 'Pre-existing empty pairing rows must permit a new token.');
}
unset($site_options[home_url()]);
$meta[8][$key] = [];
$overlapping = null;
$before_reserve = static function () use ($service, &$overlapping): void { $overlapping = $service->issue(); };
$migrated = $service->issue();
check($service->authenticate_token($overlapping['token']) !== null && $service->authenticate_token($migrated['token']) !== null,
    'Concurrent empty-row migration must preserve both new issuances.');
$firstSite = $service->issue();
$site_url = 'https://example.test/site-two/';
check($service->list() === [], 'The second site cannot list first-site credentials.');
check(!$service->revoke($firstSite['tokenId']), 'The second site cannot revoke first-site credentials.');
for ($i = 0; $i < 9; $i++) $service->issue();
check(count($service->list()) === 8, 'Each site enforces its pairing limit.');
unset($site_url);
check($service->authenticate_token($firstSite['token']) !== null, 'New pairings on another site cannot evict this siteâ€™s pairing.');
$siteOne = home_url();
$legacyOne = $service->issue();
$site_url = 'https://example.test/site-two/';
$legacyTwo = $service->issue();
$meta[8][$key] = $site_options[$siteOne][$key . '_8'] + $site_options[$site_url][$key . '_8'];
foreach ($meta[8][$key] as &$oldRecord) unset($oldRecord['siteIssued']);
unset($oldRecord);
$site_options = [];
unset($site_url);
$before_reserve = static function () use ($legacyTwo, $service): void {
    $GLOBALS['site_url'] = 'https://example.test/site-two/';
    check($service->revoke($legacyTwo['tokenId']), 'The second blog can independently adopt and revoke its legacy credential.');
    unset($GLOBALS['site_url']);
};
check($service->authenticate_token($legacyOne['token']) !== null, 'A concurrent second-blog migration must preserve first-blog pairings.');
$site_url = 'https://example.test/site-two/';
check($service->authenticate_token($legacyTwo['token']) === null && $service->authenticate_token($legacyOne['token']) === null, 'Neither a spent nor a foreign token may reappear after migration.');
check(!empty($meta[8][$key][$legacyTwo['tokenId']]['revokedAt']) && empty($meta[8][$key][$legacyOne['tokenId']]['revokedAt']),
    'The previous release sees the same revocation and preserves the other blog.');
unset($site_url);
$unrelated = $meta[8][$key][$legacyTwo['tokenId']];
$meta[12][$key] = $meta[8][$key];
$otherUser = $meta[12][$key];
$legacy_unavailable = true;
check(!$service->revoke($legacyOne['tokenId']), 'An unconfirmed legacy revocation must be reported as failed.');
$legacy_unavailable = false;
$before_legacy_update = static function () use ($legacyTwo, $key): void {
    $GLOBALS['meta'][8][$key][$legacyTwo['tokenId']]['lastUsedAt'] = 123;
};
check($service->revoke($legacyOne['tokenId']), 'Retry should finish a pending legacy revocation.');
$unrelated['lastUsedAt'] = 123;
check(!empty($meta[8][$key][$legacyOne['tokenId']]['revokedAt'])
    && $meta[8][$key][$legacyTwo['tokenId']] === $unrelated && $meta[12][$key] === $otherUser,
    'Legacy compare-and-set must preserve concurrent unrelated changes and other users.');
$fresh = $service->issue();
$legacy_unavailable = true;
check($service->revoke($fresh['tokenId']), 'A new site-local grant has no dependency on legacy writes.');
echo "WP Admin pairing permissions passed\n";
